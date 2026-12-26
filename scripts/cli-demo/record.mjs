// Records the README's picture of the terminal: docs/media/cli.gif, docs/media/cli-dark.gif and the still docs/media/cli.png.
//
//   node scripts/cli-demo/record.mjs            # about a minute; needs `pnpm install`, Playwright's Chromium and Python with Pillow
//   node scripts/cli-demo/record.mjs --frames <folder>   # keeps every frame there as a PNG, to look at
//
// The real command line runs against the panel's mock data on a loopback port (engine.mjs), with a settings folder of its own that is deleted
// afterwards. Every line of the picture is what the program printed; only the typing, the pauses and the demo's hour (clock.mjs) are staged, and
// the time a program takes to start is left out. SCENE below is the story.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { draw } from "./draw.mjs";
import { startEngine } from "./engine.mjs";
import { terminal } from "./screen.mjs";

const ROOT = join(import.meta.dirname, "../..");
const MEDIA = join(ROOT, "docs/media");
const WEB = join(ROOT, "apps/web");
const [columns, rows] = [94, 26];
/** One picture at most this often, ms. */
const TICK = 100;
const PROMPT = "\x1b[38;5;114mme@laptop\x1b[39m \x1b[2m~\x1b[22m $ ";
const ENGINE = "http://127.0.0.1:8787";
const AGENT_KEY = "demo-agent";
/** `own`: the grey behind what was typed is meant for dark terminals; a light one has its own idea of that colour, as light themes do. */
const THEMES = {
  light: { page: "#ffffff", paper: "#fbfcfe", ink: "#141c33", edge: "#d5dbe6", dots: "#d5dbe6", own: { 237: [228, 233, 242] } },
  dark: { page: "#0d1117", paper: "#0f1628", ink: "#e9eef8", edge: "#2a3450", dots: "#33405f", own: {} },
};

async function record() {
  const engine = await startEngine({ root: ROOT, agentKey: AGENT_KEY });
  const config = mkdtempSync(join(tmpdir(), "diversify-demo-"));
  // Signed in already, to nothing but the demo: these words open nothing anywhere else.
  const owner = { kind: "session", token: "demo-owner", address: "0xowner", expiresAt: "2999-01-01T00:00:00Z" };
  const codex = { url: ENGINE, credential: { kind: "key", key: AGENT_KEY } };
  writeFileSync(join(config, "credentials.json"), JSON.stringify({ version: 1, current: ENGINE, engines: { [ENGINE]: owner }, profiles: { codex } }), {
    mode: 0o600,
  });

  const term = terminal(columns, rows);
  const frames = [];
  let rolling = false;
  let still = null;
  const camera = setInterval(() => {
    if (!rolling) return;
    const now = JSON.stringify(term.window());
    if (frames.at(-1)?.now === now) frames.at(-1).ms += TICK;
    else frames.push({ now, ms: TICK });
  }, TICK);

  /** Types like a person: not quite evenly, the same every time. */
  const type = async (text, press) => {
    for (const [i, c] of [...text].entries()) {
      press(c);
      await sleep(35 + ((i * 37) % 50));
    }
  };
  let program = null;
  const run = async (line) => {
    await type(line, (c) => term.write(c));
    await sleep(350);
    term.write("\r\n");
    rolling = false;
    const [, ...args] = line.split(" ");
    const { PATH, SystemRoot, TEMP, HOME } = process.env;
    program = spawn(process.execPath, ["--import", pathToFileURL(join(import.meta.dirname, "tty.mjs")).href, join(ROOT, "apps/mcp/src/cli.ts"), ...args], {
      env: {
        ...{ PATH, SystemRoot, TEMP, HOME, TZ: "UTC", TERM: "xterm-256color", COLORTERM: "truecolor" },
        ...{ DIVERSIFY_CONFIG_DIR: config, DIVERSIFY_LAUNCHER: "/usr/local/bin/diversify" },
        ...{ DEMO_SIZE: `${columns}x${rows}`, DEMO_PORT: String(engine.port), DEMO_BEGAN: process.env.DEMO_BEGAN },
      },
    });
    for (const out of [program.stdout, program.stderr]) out.setEncoding("utf8").on("data", (text) => term.write(text));
    program.ended = new Promise((done) => program.on("exit", done));
  };
  const seen = async (words) => {
    const text = () =>
      term
        .window()
        .lines.map((l) => l.map((x) => x.c).join(""))
        .join("\n");
    for (let i = 0; !text().includes(words); i++) {
      if (i > 300) throw new Error(`"${words}" did not come. The window:\n${text()}`);
      await sleep(50);
    }
  };
  const key = (keys) => program.stdin.write(keys);
  const say = async (line) => {
    await type(line, key);
    await sleep(300);
    key("\r");
  };

  const SCENE = async () => {
    term.write(PROMPT);
    rolling = true;
    await sleep(700);
    await run("diversify");
    await seen("strategies on");
    rolling = true;
    await sleep(1_700);
    await say("/portfolio");
    await seen("Gold and Visa");
    await sleep(3_000);
    await say("/on Weekly mix");
    await seen("Do it?");
    await sleep(1_700);
    key("\r");
    await seen("ENABLED");
    await sleep(900);
    await say("/watch");
    await seen("A new buy shows up");
    await sleep(800);
    await engine.deposit();
    await seen("1 of 3 bought");
    still = JSON.stringify(term.window());
    await seen("3 of 3 bought");
    await sleep(1_700);
    key("\x1b");
    await sleep(400);
    await say("/exit");
    await program.ended;
    term.write(PROMPT);
    await sleep(500);
    await run("diversify agent setup codex");
    await program.ended;
    term.write(PROMPT);
    rolling = true;
    await sleep(4_000);
  };
  try {
    await SCENE();
  } finally {
    clearInterval(camera);
    program?.kill();
    await engine.close();
    rmSync(config, { recursive: true, force: true });
  }
  return { frames: frames.map(({ now, ms }) => ({ window: JSON.parse(now), ms })), still: JSON.parse(still) };
}

/** Every frame as a PNG, drawn in Chromium. */
async function render({ frames, still }, folder) {
  const { chromium } = createRequire(join(WEB, "package.json"))("@playwright/test");
  const font = readFileSync(join(WEB, "node_modules/@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2"), "base64");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(
      `<style>@font-face{font-family:"JetBrains Mono";font-weight:100 800;src:url(data:font/woff2;base64,${font})}</style><canvas></canvas>`,
    );
    await page.evaluate(() => Promise.all([400, 700].map((w) => document.fonts.load(`${w} 15px "JetBrains Mono"`))));
    await page.addScriptTag({ content: `globalThis.draw = ${draw}` });
    const shoot = async (window, theme, file) => {
      const png = await page.evaluate(([w, o]) => globalThis.draw(w, o), [window, { columns, rows, theme: THEMES[theme] }]);
      writeFileSync(join(folder, file), Buffer.from(png, "base64"));
    };
    for (const theme of ["light", "dark"]) for (const [i, f] of frames.entries()) await shoot(f.window, theme, `${theme}-${String(i).padStart(4, "0")}.png`);
    await shoot(still, "dark", "still.png");
  } finally {
    await browser.close();
  }
  writeFileSync(join(folder, "frames.json"), JSON.stringify(frames.map((f) => f.ms)));
}

const at = process.argv.indexOf("--frames");
const folder = at > 0 ? process.argv[at + 1] : mkdtempSync(join(tmpdir(), "diversify-frames-"));
mkdirSync(folder, { recursive: true });
try {
  const film = await record();
  await render(film, folder);
  const [python, ...first] = process.platform === "win32" ? ["py", "-3"] : ["python3"];
  const gif = spawn(python, [...first, join(import.meta.dirname, "gif.py"), folder, MEDIA], { stdio: "inherit" });
  process.exitCode = await new Promise((done) => gif.on("exit", done));
} finally {
  if (at < 0) rmSync(folder, { recursive: true, force: true });
}
