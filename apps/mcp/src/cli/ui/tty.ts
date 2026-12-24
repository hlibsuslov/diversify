import { spawn } from "node:child_process";
import { emitKeypressEvents } from "node:readline";
import type { Key, Tty } from "./screen.ts";

interface Raw {
  name?: string;
  sequence?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
}

/** Escape, then a pause this long, is the Escape key and not the start of an arrow. */
const ESCAPE_MS = 50;

/** The real terminal. `null` where there is none that can move its cursor. */
export function openTty(env: Record<string, string | undefined>): { tty: Tty; close: () => void } | null {
  const { stdin, stdout } = process;
  if (!stdin.isTTY || !stdout.isTTY || env.TERM === "dumb") return null;
  const listeners = new Set<(k: Key) => void>();
  const send = (k: Key) => {
    for (const l of [...listeners]) l(k);
  };
  let paste: string | null = null;
  const onKey = (text: string | undefined, raw: Raw) => {
    if (raw.name === "paste-start") {
      paste = "";
      return;
    }
    if (raw.name === "paste-end") {
      const whole = paste ?? "";
      paste = null;
      send({ name: "paste", text: whole, ctrl: false, meta: false, shift: false });
      return;
    }
    if (paste !== null) {
      paste += raw.sequence ?? text ?? "";
      return;
    }
    const key = { name: raw.name, text: text ?? "", ctrl: raw.ctrl ?? false, meta: raw.meta ?? false, shift: raw.shift ?? false };
    // Ctrl+J and, in terminals that tell it apart, Shift+Enter: a new line.
    if (raw.name === "enter" || raw.sequence === "\x1b[13;2u") send({ ...key, name: "j", ctrl: true });
    else send(key);
  };
  const open = () => {
    stdin.setRawMode(true);
    stdin.resume();
    // 2004: a paste comes as one piece, so a line break in it never presses Enter.
    stdout.write("\x1b[?2004h");
  };
  let away = false;
  const close = () => {
    // Ended from outside while a secret was on the other screen: it goes with that screen.
    stdout.write(`${away ? "\x1b[H\x1b[2J\x1b[?1049l" : ""}\x1b[?2004l\x1b[?25h`);
    away = false;
    stdin.setRawMode(false);
    stdin.pause();
  };
  // Only its escapeCodeTimeout is read; the types ask for a whole readline interface.
  emitKeypressEvents(stdin, { escapeCodeTimeout: ESCAPE_MS } as unknown as Parameters<typeof emitKeypressEvents>[1]);
  stdin.on("keypress", onKey);
  open();
  return {
    close: () => {
      stdin.off("keypress", onKey);
      close();
    },
    tty: {
      write: (s) => {
        if (s.includes("\x1b[?1049h")) away = true;
        if (s.includes("\x1b[?1049l")) away = false;
        stdout.write(s);
      },
      size: () => ({ columns: stdout.columns || 80, rows: stdout.rows || 24 }),
      onKey: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      onResize: (l) => {
        stdout.on("resize", l);
        return () => stdout.off("resize", l);
      },
      suspend:
        process.platform === "win32"
          ? undefined
          : () => {
              close();
              process.once("SIGCONT", () => {
                open();
                // Any key redraws; this one does nothing else.
                send({ name: "resume", text: "", ctrl: false, meta: false, shift: false });
              });
              process.kill(process.pid, "SIGTSTP");
            },
      copy: (text) => {
        stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
      },
      openUrl: (url) => {
        const [command, args] =
          process.platform === "darwin"
            ? ["open", [url]]
            : process.platform === "win32"
              ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
              : ["xdg-open", [url]];
        const child = spawn(command as string, args as string[], { stdio: "ignore", detached: true });
        // Without a browser here the address is still on the screen.
        child.on("error", () => {});
        child.unref();
      },
    },
  };
}
