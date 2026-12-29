import { Execution, Overview, Strategy, TERMINAL_STATUSES, TransferRequest } from "@diversify/shared";
import { z } from "zod";
import { createClient, DiversifyApiError, isInsecureRemote, parseBaseUrl, type DiversifyClient } from "../../client.ts";
import { safeText } from "../../format.ts";
import { createToolContext } from "../../tools.ts";
import { holdsSecret, parseArgs, type GlobalFlags } from "../args.ts";
import { ConfigError } from "../../client.ts";
import { grave, gravity } from "../consent.ts";
import { resolveCredentials, type Credentials } from "../credentials.ts";
import { EXIT, jsonText, usageError } from "../exit.ts";
import { commandHelp } from "../help.ts";
import { loginInPanel, loginWithKey } from "../login.ts";
import { commandOf, similar, suggestion } from "../names.ts";
import { bareOf, namesFor, namesKey, resolveNames, unresolved } from "../resolve.ts";
import type { Command } from "../owner-commands.ts";
import { askWho, perform, previewOf, type Person, type ToolResult } from "../perform.ts";
import { pick } from "../output.ts";
import { writeText } from "../preview.ts";
import { asCliError, logout, openNew, prepareArgs, rightsText, textOf, withPreset, wordsFor, type CliIo, type NewFile } from "../run.ts";
import { entriesFor, findEntry, type Entry, type Hint, type Own } from "./catalogue.ts";
import { splitLine } from "../words.ts";
import { complete, GaveUp, type Asker } from "./form.ts";
import { listen } from "../stream.ts";
import { covers, summaryLine, targetOf, waitOf, type Live, type LiveItem, type Target } from "../live.ts";
import { exitOf, followLive, startedBy, targetFor, wellFor } from "../watch.ts";
import { newsOf } from "./news.ts";
import { itemView, liveView, liveWidget, moodOf, roomForMascot, type Scene } from "./live-view.ts";
import { director, lengthOf, type Mood } from "@diversify/shared/mascot";
import { tableView } from "./tables.ts";
import { prompt } from "./prompt.ts";
import { Screen, type Key, type Tty, type View } from "./screen.ts";
import { mentions, sourceOf, whatIsApproved, type Choice } from "./sources.ts";
import { safeLines, SPIN, theme, width, wrap, type Theme } from "./text.ts";
import { choice, pager, question, spinner, type Widget } from "./widgets.ts";
import {
  consentBody,
  requestLines,
  forPeople,
  historyView,
  modeText,
  portfolioView,
  SHORTCUTS,
  statusText,
  header,
  moodOfState,
  type State,
  type Summary,
} from "./views.ts";

/** "4:05" of what is left. */
const clock = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** What makes sense only in a line of a script. */
function refuseHere(flags: GlobalFlags): void {
  if (flags.timeout !== null) throw usageError("--timeout is for scripts: here Esc leaves the live screen.");
  if (flags.csv || flags.ids) throw usageError("--csv and --ids are for the shell: diversify strategies --csv > strategies.csv");
}

const HISTORY = "history.json";
const MOST_HISTORY = 500;

const Moving = z.object({
  type: z.literal("execution"),
  execution: Execution.pick({ id: true, status: true, kind: true, error: true, retry: true, errorCode: true }),
});

/** Something on the screen, and who waits for its answer. */
interface Layer {
  widget: Widget<unknown>;
  end: (value: unknown) => void;
  waiting?: boolean;
}

interface Answer {
  title: string;
  lines: string[];
}

/** `diversify` without a command, in a terminal: the whole window, with a prompt that stays (docs/design/cli.md, "Interactive"). */
export async function runInteractive(commands: Command[], io: CliIo, tty: Tty, open?: { watch: string | null }): Promise<number> {
  return new App(commands, io, tty, open === undefined).run(open);
}

class App {
  readonly #commands: Command[];
  readonly #io: CliIo;
  readonly #tty: Tty;
  readonly #screen: Screen;
  readonly #full: boolean;
  readonly #t: Theme;
  readonly #stack: Layer[] = [];
  #ahead: Key[] = [];
  readonly #typed: string[];
  /** Those of them that were read as a command: only these are offered in grey. */
  readonly #accepted: string[];
  #said: string[] = [];
  #state: State = { url: "http://127.0.0.1", who: null, problem: null };
  #credentials!: Credentials;
  #api!: DiversifyClient;
  /** An address chosen here, for an engine that is not where the settings say. */
  #address: string | null = null;
  #plan = false;
  #news = true;
  /** The greeting is up: until the first command. `mood`: what the mascot does for a moment; null, how things stand. */
  #home: { mood: Mood | null } | null = null;
  readonly #mascot: ReturnType<typeof director>;
  #sum: Summary | null = null;
  /** Somebody has just signed in. */
  #greet = false;
  /** Transactions the stream told of that are not over: counted beside the prompt. */
  readonly #underWay = new Set<string>();
  /** The line offered next, when the last command left one. */
  #next: string | null = null;
  #looked = 0;
  /** What the live screen up now tells of. */
  #watching: Target | null = null;
  #following: AbortController | null = null;
  #last: Answer | null = null;
  #entries: Entry[] = [];
  /** Names for completion, read once a while. */
  readonly #names = new Map<string, { at: number; found: Choice[] | null }>();

  constructor(commands: Command[], io: CliIo, tty: Tty, full: boolean) {
    this.#commands = commands;
    this.#full = full;
    this.#io = io;
    this.#tty = tty;
    this.#t = theme(io.env);
    this.#screen = new Screen(tty, full ? { more: (n) => this.#t.dim(`  ↓ ${n} more lines · PgDn`) } : null);
    this.#mascot = director(this.#t.motion);
    this.#typed = this.#readHistory();
    this.#accepted = [...this.#typed];
  }

  async run(open?: { watch: string | null }): Promise<number> {
    const offKey = this.#tty.onKey((k) => this.#key(k));
    const offResize = this.#tty.onResize(() => this.#draw());
    // The spinner turns and counts; anything else redraws only when something changed.
    const clock = setInterval(() => this.#draw(), 80);
    try {
      if (open) return await this.#onlyWatch(open.watch);
      await this.#start();
      for (;;) {
        const line = await this.#show({ ...prompt(this.#promptHost()), scrolls: true });
        if (line === null) return EXIT.ok;
        if ((await this.#line(line)) === "leave") return EXIT.ok;
      }
    } finally {
      clearInterval(clock);
      offKey();
      offResize();
      this.#following?.abort();
      // Said last, with nothing on the screen any more to redraw.
      this.#screen.close(this.#said.splice(0));
    }
  }

  // ---------- the screen ----------

  #key(k: Key): void {
    if (this.#home?.mood === "hello") this.#home.mood = null;
    const top = this.#stack.at(-1);
    if (this.#scrolled(k, top)) return;
    // Typed while something else is under way: kept for the next line, as a shell does.
    if (!top || (top.waiting && !(k.name === "escape" || k.ctrl || k.name === "return"))) this.#ahead.push(k);
    if (!top) return;
    const ended = top.widget.key(k);
    if (ended) {
      this.#stack.splice(this.#stack.indexOf(top), 1);
      top.end(ended.done);
    }
    this.#draw();
  }

  /** Whether the key only moved what was said. A question and a long text have PgUp and PgDn for themselves. */
  #scrolled(k: Key, top: Layer | undefined): boolean {
    const wheel = k.name === "wheelup" ? 1 : k.name === "wheeldown" ? -1 : 0;
    if (wheel !== 0 && this.#screen.away) {
      for (let i = 0; i < 3; i++) top?.widget.key({ ...k, name: wheel > 0 ? "up" : "down" });
    } else if (wheel !== 0) this.#screen.scroll(wheel * 3);
    else if ((k.name === "pageup" || k.name === "pagedown") && (top?.widget.scrolls || top?.waiting)) {
      this.#screen.scroll((k.name === "pageup" ? 1 : -1) * Math.max(1, this.#screen.height - 8));
    } else {
      // Whoever types wants to see the line and its answer.
      this.#screen.scroll(-Infinity);
      return false;
    }
    this.#draw();
    return true;
  }

  /** The widget that has the keys, under the greeting while nothing was asked yet and both fit. */
  #compose(widget: Widget<unknown>): View {
    const { width: columns, height: rows } = this.#screen;
    if (this.#home && !this.#screen.away) {
      const stands = moodOfState(this.#state);
      // Over what is asked it may look at the menu, or away from a secret, unless there is something more to say.
      const own = ["rest", "guest"].includes(stands) ? widget.mascot?.() : undefined;
      const act = this.#mascot(this.#home.mood ?? own ?? stands);
      // Waved: from here on it shows how things stand.
      if (act.mood === "hello" && act.ms >= lengthOf("hello")!) this.#home.mood = null;
      const above = header(this.#t, this.#state, this.#sum, columns, act);
      const { lines, cursor } = widget.view(columns, rows - above.length - 1);
      if (this.#full && above.length + lines.length < rows) return { lines, cursor, above };
      // A box begins at once, everything else with an empty line of its own.
      if (lines[0]) above.push("");
      if (above.length + lines.length < rows) return { lines: [...above, ...lines], ...(cursor && { cursor: { ...cursor, row: cursor.row + above.length } }) };
    }
    return widget.view(columns, rows);
  }

  #draw(): void {
    const top = this.#stack.at(-1);
    if (!top) return;
    // Said while the other screen is up: kept for the first one.
    const said = this.#screen.away ? [] : this.#said;
    if (!this.#screen.away) this.#said = [];
    this.#screen.draw(this.#compose(top.widget), said);
  }

  #show<T>(widget: Widget<T>): Promise<T> {
    return new Promise<T>((end) => {
      this.#stack.push({ widget: widget as Widget<unknown>, end: end as (v: unknown) => void });
      const ahead = this.#ahead;
      this.#ahead = [];
      this.#draw();
      if (widget.ahead) for (const k of ahead) this.#key(k);
    });
  }

  /** Lines that stay: they go above whatever is being asked. */
  #say(...lines: string[]): void {
    this.#said.push(...lines);
    this.#draw();
  }

  /** ⏺ what was done, ⎿ and what came of it. */
  #answer(mark: (s: string) => string, title: string, lines: readonly string[], keep = true): void {
    const most = Math.max(12, this.#screen.height - 10);
    const shown = lines.length > most ? lines.slice(0, most - 1) : lines;
    if (keep) this.#last = { title, lines: [...lines] };
    this.#say(
      "",
      `${mark("⏺")} ${this.#t.bold(title)}`,
      ...shown.map((l, i) => `${i === 0 ? this.#t.dim("  ⎿  ") : "     "}${l}`),
      ...(shown.length < lines.length ? [this.#t.dim(`     … ${lines.length - shown.length} more lines (ctrl+o to see all)`)] : []),
    );
  }
  get #room(): number {
    return this.#screen.width - 5;
  }

  async #page(title: string, lines: readonly string[], secret = false): Promise<void> {
    this.#screen.other(true);
    try {
      await this.#show(pager(this.#t, title, lines, secret));
    } finally {
      this.#screen.other(false);
    }
  }

  /** Work behind a spinner. Esc aborts its requests; what was already sent stays sent, and the error says so. */
  async #busy<T>(
    what: string,
    work: (fetch_: typeof fetch, stop: AbortSignal) => Promise<T>,
    foot?: () => string[],
    keys?: (k: Key) => void,
    leave = false,
    mood?: Mood,
  ): Promise<T> {
    const stop = new AbortController();
    const real = this.#io.fetch ?? fetch;
    const fetch_ = ((url: string | URL, init?: RequestInit) =>
      real(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, stop.signal]) : stop.signal })) as typeof fetch;
    const widget = spinner(this.#t, () => what, { stop: () => stop.abort(), ...(foot && { foot }), ...(keys && { keys }) });
    const home = this.#home;
    if (mood) this.#home = { mood };
    const entry = { widget: widget as Widget<unknown>, end: () => {}, waiting: true };
    this.#stack.push(entry);
    this.#draw();
    try {
      const doing = work(fetch_, stop.signal);
      if (!leave) return await doing;
      // A read made elsewhere: it can't be stopped from here, only not waited for.
      const left = new Promise<never>((_, no) => stop.signal.addEventListener("abort", () => no(new GaveUp()), { once: true }));
      return await Promise.race([doing, left]);
    } catch (error) {
      if (error instanceof GaveUp) throw error;
      if (stop.signal.aborted) throw new Interrupted(error);
      throw error;
    } finally {
      this.#stack.splice(this.#stack.indexOf(entry), 1);
      if (mood) this.#home = home;
    }
  }

  get #asker(): Asker {
    return {
      theme: this.#t,
      api: this.#api,
      show: (w) => this.#show(w),
      busy: (what, work) => this.#busy(what, () => work, undefined, undefined, true),
      readFile: this.#io.readFile,
    };
  }

  // ---------- watching ----------

  /** `diversify watch` in a terminal: the live screen, then back to the shell. */
  async #onlyWatch(what: string | null): Promise<number> {
    for (;;) {
      this.#connect();
      const problem = await this.#busy("Connecting", (f) => this.#probe(f), undefined, undefined, false, "connect").catch((e: unknown) =>
        e instanceof Interrupted ? null : Promise.reject(e),
      );
      if (problem === "signin") {
        if (await this.#login()) continue;
        return EXIT.access;
      }
      if (problem === null) return EXIT.interrupted;
      break;
    }
    try {
      await this.#watch(what);
      return EXIT.ok;
    } catch (error) {
      this.#failed("Watch", error);
      return asCliError(error).exit;
    }
  }

  async #watch(what: string | null): Promise<void> {
    const target = what === null ? {} : await this.#busy("Looking it up", (f) => targetOf(createClient(this.#credentials, f), what));
    await this.#follow(target, { until: "stopped", about: what });
  }

  /** The live screen over the prompt. What ends goes into the scrollback as it ended. */
  async #follow(
    target: Target,
    o: {
      until: "over" | "stopped";
      about?: string | null;
      start?: (mark: () => Promise<void>) => Promise<Target | undefined>;
      expect?: boolean;
      well?: (item: LiveItem) => boolean;
    },
  ): Promise<number> {
    const leave = new AbortController();
    let live: Live | null = null;
    let entry: Layer | null = null;
    let last: LiveItem | null = null;
    const act = director(this.#t.motion);
    const first: Layer = {
      widget: spinner(this.#t, () => "Looking at what goes on", { stop: () => leave.abort() }) as Widget<unknown>,
      end: () => {},
      waiting: true,
    };
    const settled = () => {
      if (this.#stack.includes(first)) this.#stack.splice(this.#stack.indexOf(first), 1);
    };
    this.#stack.push(first);
    this.#draw();
    const over = (item: LiveItem) => {
      if (item.type !== "deposit") last = item;
      if (item.type === "deposit") this.#say(`${this.#t.good("●")} ${summaryLine(item)}`);
      else this.#say("", ...itemView(this.#t, item, { since: live!.since }, this.#screen.width, Date.now()));
    };
    try {
      const { ending, over: ended } = await followLive({
        api: this.#api,
        config: this.#credentials,
        fetch: this.#io.fetch ?? fetch,
        target,
        until: o.until,
        expect: o.expect ?? false,
        timeout: null,
        signal: leave.signal,
        onLive: (l) => {
          live = l;
        },
        onChange: (item) => {
          if (item.finishedAt !== null && !["going", "waiting"].includes(item.state)) over(item);
          this.#draw();
        },
        ...(o.well && { well: o.well }),
        // Only a command still to be sent sets aside what goes on already. What was sent before is what we are here for.
        ...(o.start && {
          start: (mark: () => Promise<void>) => {
            settled();
            return o.start!(mark);
          },
        }),
        ready: () => {
          settled();
          this.#watching = target;
          entry = {
            widget: liveWidget(this.#t, () => ({
              going: live!.going,
              last: live!.last,
              since: live!.since,
              away: live!.problem !== null,
              about: o.about ?? null,
              act,
            })) as Widget<unknown>,
            end: () => leave.abort(),
          };
          this.#stack.push(entry);
          this.#draw();
        },
      });
      if (last && (ending === "done" || ending === "not_done") && roomForMascot(this.#screen.width, this.#screen.height)) {
        // How all of it went, not only what ended last.
        const states = ended.filter((i) => i.type !== "deposit").map((i) => i.state);
        // A retry that went well may leave another part of its basket failed: that is no whole basket.
        const state = states.every((s) => s === "done") ? "done" : states.some((s) => s === "done" || s === "partial") ? "partial" : "failed";
        const scene: Scene = { going: [], last: null, since: () => null, away: false, about: null, over: { ...(last as LiveItem), state }, act };
        // The live screen goes first: what is typed from here on is for the next line.
        if (entry) this.#stack.splice(this.#stack.indexOf(entry), 1);
        await this.#moment((lengthOf(moodOf(scene)) ?? 0) + 600, (columns, rows) => liveView(this.#t, scene, columns, rows, Date.now()));
      }
      if (ending === "nothing") this.#say(this.#t.dim("  ⎿  Nothing was started that could be watched."));
      return exitOf(ending);
    } finally {
      settled();
      this.#watching = null;
      if (entry && this.#stack.includes(entry)) this.#stack.splice(this.#stack.indexOf(entry), 1);
    }
  }

  /** A moment for something that has just happened. Any key goes on at once, and what is typed is kept for the next line. */
  async #moment(ms: number, lines: (columns: number, rows: number) => string[]): Promise<void> {
    if (!this.#t.motion) return;
    await new Promise<void>((next) => {
      const stack = this.#stack;
      const end = (): undefined => {
        clearTimeout(timer);
        if (stack.includes(entry)) stack.splice(stack.indexOf(entry), 1);
        next();
      };
      const timer = setTimeout(end, ms);
      const entry: Layer = { widget: { view: (columns, rows) => ({ lines: lines(columns, rows) }), key: end }, end, waiting: true };
      stack.push(entry);
      this.#draw();
    });
  }

  // ---------- the engine ----------

  #connect(forgiving = false): void {
    this.#credentials = resolveCredentials({ ...this.#io.env, ...(this.#address && { DIVERSIFY_URL: this.#address }) }, this.#io.files, forgiving);
    this.#api = createClient(this.#credentials, this.#io.fetch);
    this.#state = { url: this.#credentials.baseUrl, who: null, problem: null };
    this.#names.clear();
    this.#sum = null;
  }

  /** The greeting's money and what waits, read again while it is looked at. Nothing waits for it. */
  #readAgain(): void {
    const api = this.#api;
    if (!this.#home || !this.#state.who) return;
    void this.#summary(this.#io.fetch ?? fetch)
      .catch(() => null)
      .then((sum) => {
        if (api !== this.#api) return;
        this.#sum = sum;
        this.#draw();
      });
  }

  async #refresh(): Promise<void> {
    const who = await askWho(this.#api);
    this.#state = { ...this.#state, who, problem: who ? null : (this.#state.problem ?? "no answer") };
    this.#entries = entriesFor(this.#commands, who);
  }

  async #start(): Promise<void> {
    this.#home = { mood: null };
    for (;;) {
      try {
        this.#connect();
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        // A damaged sign-in: said, then asked for again. Anything else wrong with the settings ends here.
        this.#connect(true);
        this.#say(this.#t.bad(error.message));
      }
      for (const w of this.#credentials.warnings) this.#say(this.#t.warn(w));
      const problem = await this.#busy("Connecting", (f) => this.#probe(f), undefined, undefined, false, "connect").catch((e: unknown) =>
        e instanceof Interrupted ? "off" : Promise.reject(e),
      );
      await this.#refreshAfter(problem);
      if (problem === "signin") {
        this.#state.problem = "Not signed in";
        if (await this.#login()) continue;
        return;
      }
      if (problem === "off") {
        const next = await this.#show(
          choice<"again" | "address" | "stay">(this.#t, {
            title: "The engine does not answer",
            body: [`${this.#state.url}: is it running?`],
            tone: "warn",
            options: [
              { label: "Try again", value: "again" },
              // A key of the environment belongs to the environment's engine.
              ...(this.#credentials.source === "env" ? [] : [{ label: "Another address", value: "address" as const }]),
              { label: "Go on without it", value: "stay" },
            ],
          }),
        );
        if (next === "again") continue;
        if (next === "address") {
          await this.#askAddress();
          continue;
        }
        return;
      }
      this.#sum = await this.#busy("Reading your money", (f) => this.#summary(f), undefined, undefined, false, "read").catch(() => null);
      // The mascot waves once to whoever has just signed in, then stands: the prompt is there already.
      if (this.#greet && this.#t.motion) this.#home = { mood: "hello" };
      this.#greet = false;
      this.#followNews();
      return;
    }
  }

  /** "ok", "signin" when the engine wants to know who this is, "off" when it is not there. */
  async #probe(fetch_: typeof fetch): Promise<"ok" | "signin" | "off"> {
    try {
      await createClient(this.#credentials, fetch_).get("/api/whoami", z.unknown(), { timeoutMs: 5_000 });
      return "ok";
    } catch (error) {
      if (error instanceof DiversifyApiError && error.kind === "auth") return "signin";
      return "off";
    }
  }
  async #refreshAfter(problem: "ok" | "signin" | "off"): Promise<void> {
    this.#state.problem = problem === "signin" ? "not signed in" : problem === "off" ? "no answer" : null;
    if (problem === "ok") await this.#refresh();
    else this.#entries = entriesFor(this.#commands, null);
  }

  async #askAddress(): Promise<void> {
    const text = await this.#show(
      question(this.#t, {
        title: "Address of the engine",
        hint: "http://127.0.0.1:8787",
        check: (v) => {
          try {
            parseBaseUrl(v, "This");
            return null;
          } catch (error) {
            return error instanceof Error ? error.message : "Not an address.";
          }
        },
      }),
    );
    if (text !== null) this.#address = parseBaseUrl(text);
  }

  async #summary(fetch_: typeof fetch): Promise<Summary> {
    const api = createClient(this.#credentials, fetch_);
    const tool = this.#commands.find((c) => c.name === "get_portfolio");
    const soft = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);
    const [overview, portfolio, strategies, asked] = await Promise.all([
      soft(api.get("/api/overview", Overview)),
      soft(tool ? tool.call({}, createToolContext(api)) : Promise.reject(new Error("no tool"))),
      soft(api.get("/api/strategies", z.array(Strategy))),
      soft(api.get("/api/transfer-requests", z.array(TransferRequest))),
    ]);
    const money =
      portfolio && !portfolio.isError
        ? (portfolio.structuredContent as {
            walletsUsd: number | null;
            totals: { mode: string; investedUsd: number; currentValueUsd: number | null; pnlUsd: number | null } | null;
          })
        : null;
    const pending = asked?.filter((r) => r.status === "pending").length ?? 0;
    const n = (count: number, what: string) => `${count} ${what}${count === 1 ? "" : "s"}`;
    const waiting = [
      ...(overview && !overview.vault.initialized
        ? ["No vault yet: /create-vault"]
        : overview && !overview.vault.unlocked
          ? ["The vault is locked: /unlock"]
          : []),
      ...(overview?.killSwitch ? ["Buying is stopped: /resume"] : []),
      ...(pending ? [`${n(pending, "transfer")} to approve: /approve-transfer`] : []),
      ...(overview?.counts.held ? [`${n(overview.counts.held, "buy")} on hold: /release-held-buys`] : []),
      ...(overview?.counts.failed24h ? [`${n(overview.counts.failed24h, "failure")} today: /problems`] : []),
      ...(overview?.vault.hasSeed && !overview.vault.seedBackedUp ? ["Phrase not backed up: /reveal-seed-phrase"] : []),
    ];
    return {
      walletsUsd: money?.walletsUsd ?? null,
      investedUsd: money?.totals?.investedUsd ?? null,
      valueUsd: money?.totals?.currentValueUsd ?? null,
      pnlUsd: money?.totals?.pnlUsd ?? null,
      paper: money?.totals?.mode === "paper",
      strategiesOn: strategies?.filter((s) => s.enabled).length ?? null,
      strategies: strategies?.length ?? null,
      waiting,
    };
  }

  #followNews(): void {
    this.#following?.abort();
    this.#following = new AbortController();
    this.#underWay.clear();
    const seen = new Set<string>();
    void listen(this.#credentials, {
      fetch: this.#io.fetch ?? fetch,
      signal: this.#following.signal,
      // Whatever ended meanwhile would be counted for ever.
      lost: () => this.#underWay.clear(),
      on: (raw) => {
        const x = Moving.safeParse(raw);
        if (x.success)
          // What waits (for the market, the vault, coins for fees) is not under way.
          this.#underWay[TERMINAL_STATUSES.includes(x.data.execution.status) || waitOf(x.data.execution) ? "delete" : "add"](x.data.execution.id);
        const news = newsOf(raw, seen);
        if (!news) return;
        if ("state" in news) {
          if (this.#state.who) this.#state = { ...this.#state, who: { ...this.#state.who, ...news.state } };
          this.#readAgain();
          this.#draw();
          // The live screen tells it itself, and better.
        } else if (this.#news && !(this.#watching && news.of && covers(this.#watching, news.of))) {
          const mark = this.#t[news.tone];
          // Something happens: no longer an empty start.
          this.#home = null;
          const lines = wrap(news.line, this.#screen.width - 8);
          this.#say(...lines.map((l, i) => (i === 0 ? `${mark("●")} ${this.#t.dim(new Date().toTimeString().slice(0, 5))} ${l}` : `        ${l}`)));
        }
      },
    });
  }

  // ---------- signing in ----------

  /** True when somebody is signed in now. */
  async #login(): Promise<boolean> {
    const t = this.#t;
    const { baseUrl, profile } = this.#credentials;
    if (this.#credentials.source === "env") {
      this.#answer(t.warn, "Sign in", ["DIVERSIFY_API_KEY is set and wins over any sign-in. Unset it and start again to sign in here."], false);
      return false;
    }
    const how = await this.#show(
      choice<"panel" | "key" | "address">(t, {
        title: "Sign in",
        body: [`Engine: ${baseUrl}`, ...(profile ? [`Profile: ${profile}`] : [])],
        options: [
          { label: "In the panel", note: "everything the owner can do", value: "panel" },
          { label: "API key", note: "what that key may do", value: "key" },
          { label: "Another engine", note: "a different address", value: "address" },
        ],
      }),
    );
    if (how === null) return false;
    if (how !== "address" && isInsecureRemote(baseUrl))
      this.#say(t.warn(`${baseUrl} is plain http on a non-local host, so your sign-in travels unencrypted. Use https.`));
    if (how === "address") {
      await this.#askAddress();
      return true;
    }
    try {
      if (how === "key") {
        const key = await this.#show(
          question(t, {
            title: "API key",
            body: ["From the panel: Settings > Agents & API keys."],
            secret: true,
            check: (v) => (v.trim() ? null : "Paste the key."),
          }),
        );
        if (key === null) return false;
        const { scope } = await this.#busy("Checking the key", (f) => loginWithKey({ baseUrl, key, files: this.#io.files, profile, fetch: f }));
        this.#answer(t.good, "Signed in", [`with an API key: ${scope}`], false);
      } else {
        let page = "";
        let code = "";
        let until = 0;
        let note = "";
        const { address, expiresAt } = await this.#busy(
          "Waiting for you to confirm it in the panel",
          (f, stop) => {
            return loginInPanel({
              baseUrl,
              name: this.#io.deviceName,
              files: this.#io.files,
              profile,
              fetch: f,
              // Esc does not wait for the next question to the engine.
              wait: (ms) => Promise.race([this.#io.wait(ms), new Promise<void>((now) => stop.addEventListener("abort", () => now(), { once: true }))]),
              cancelled: () => stop.aborted,
              show: (l) => {
                page = safeText(l.url, 500);
                code = safeText(l.userCode, 20);
                until = Date.parse(l.expiresAt);
              },
            });
          },
          () =>
            page
              ? [
                  "",
                  "  Open this page and confirm the code with the master password:",
                  "",
                  ...wrap(page, this.#screen.width - 4).map((l) => `  ${t.accent(l)}`),
                  "",
                  `  Code  ${t.accent("▌")}${t.bold(` ${code} `)}${t.accent("▐")}   ${t.dim(`good for ${clock(until - Date.now())}`)}`,
                  "",
                  t.dim(`  Enter opens the page in this computer's browser · c copies its address${note}`),
                ]
              : [],
          (k) => {
            if (k.name === "return" && page) this.#tty.openUrl(page);
            if (k.text === "c" && page) {
              this.#tty.copy(page);
              note = " · sent to the clipboard";
            }
          },
          false,
          "login",
        );
        this.#answer(
          t.good,
          "Signed in as the owner",
          [safeText(address, 100), `until ${expiresAt.slice(0, 16).replace("T", " ")} UTC; ends sooner with /logout`],
          false,
        );
      }
    } catch (error) {
      this.#failed("Sign in", error);
      return false;
    }
    this.#connect();
    await this.#refresh();
    this.#greet = true;
    if (this.#state.who?.kind === "owner" && !this.#state.who.vaultUnlocked) await this.#offerUnlock();
    return true;
  }

  async #offerUnlock(): Promise<boolean> {
    const command = this.#commands.find((c) => c.name === "unlock_vault");
    if (!command) return false;
    const password = await this.#show(
      question(this.#t, {
        title: "The vault is locked",
        body: ["Nothing can be signed until it is open. Esc leaves it locked."],
        secret: true,
        hint: "Master password",
      }),
    );
    if (!password) return false;
    try {
      await this.#busy("Opening the vault", (f) =>
        perform(command, { password }, { credentials: this.#credentials, fetch: f, agreed: true, person: null, who: this.#state.who }),
      );
      this.#answer(this.#t.good, "The vault is open", [], false);
      await this.#refresh();
      return true;
    } catch (error) {
      this.#failed("Unlock the vault", error);
      return false;
    }
  }

  // ---------- a line ----------

  #promptHost() {
    return {
      theme: this.#t,
      entries: () => this.#entries,
      history: this.#typed,
      accepted: this.#accepted,
      names: (hint: Hint, line: string) => this.#namesFor(hint, line),
      suggest: this.#suggested(),
      status: (columns: number) => {
        const n = this.#underWay.size;
        const spin = this.#t.motion ? SPIN[Math.floor(Date.now() / 80) % SPIN.length] : "◌";
        const going = n > 0 ? `${this.#t.accent(`${spin} ${n} under way${columns < 60 ? "" : ": /watch"}`)}  ` : "";
        return going + statusText(this.#t, this.#state, columns - width(going));
      },
      plan: () => this.#plan,
      togglePlan: () => {
        this.#plan = !this.#plan;
      },
      expand: () => {
        if (this.#last) void this.#page(this.#last.title, this.#last.lines);
      },
      redraw: () => {
        this.#screen.repaint();
        this.#draw();
      },
      suspend: () => {
        if (!this.#tty.suspend) return;
        this.#screen.close();
        this.#tty.suspend();
        this.#draw();
      },
    };
  }

  /** What is likely wanted next: what the last command asks for, else what waits, else something to look at. Nothing that asks for money. */
  #suggested(): string {
    const next = this.#next;
    this.#next = null;
    if (next) return next;
    const { who } = this.#state;
    if (!who) return "/login";
    if (who.kind === "owner" && !who.vaultUnlocked) return "/unlock";
    if (this.#underWay.size > 0) return "/watch";
    if (this.#sum?.strategies === 0) return "/new-basket";
    const looks = ["/portfolio", "/watch", "/history", "/strategies", "/buys"];
    return looks[this.#looked++ % looks.length]!;
  }

  #namesFor(hint: Hint, line: string): Choice[] | null {
    const { command, field } = hint;
    const mention = hint.kind === "mention";
    if (!mention && !(command && field && sourceOf(command, field.name))) return [];
    const key = mention ? "@" : namesKey(command!, field!.name, line);
    const known = this.#names.get(key);
    if (known && (known.found === null || Date.now() - known.at < 15_000)) return known.found;
    this.#names.set(key, { at: Date.now(), found: null });
    void (mention ? mentions(this.#api, {}) : namesFor(this.#api, command!, field!.name, line))
      .catch(() => [])
      .then((found) => {
        this.#names.set(key, { at: Date.now(), found });
        this.#draw();
      });
    return known?.found ?? null;
  }

  async #line(line: string): Promise<"leave" | undefined> {
    const text = line.trim();
    this.#home = null;
    const [first, ...rest] = wrap(safeLines(text), this.#screen.width - 4);
    this.#say("", this.#t.echo(`❯ ${first} `), ...rest.map((l) => this.#t.echo(`  ${l} `)));
    this.#remember(text, false);
    let title = "";
    try {
      const { words, open } = splitLine(text);
      if (open) throw usageError("A quote is not closed.");
      const entry = findEntry(this.#entries, words[0]!.text) ?? findEntry(entriesFor(this.#commands, null), words[0]!.text);
      if (!entry) {
        const [close] = similar(
          words[0]!.text.replace(/^\//, ""),
          this.#entries.map((e) => e.word),
        );
        // Without what followed: it may be a password typed after a slip.
        if (close) this.#next = `/${close}`;
        throw usageError(
          `No such command.${suggestion(
            words[0]!.text.replace(/^\//, ""),
            this.#entries.map((e) => e.word),
            "/",
          )}`,
          "Type / to see them all.",
        );
      }
      title = entry.title;
      const args = words.slice(1).map((w) => w.text);
      if (entry.own === "watch") {
        this.#remember(text, true);
        await this.#watch(args.length > 0 ? args.join(" ") : null);
        return undefined;
      }
      if (entry.own) {
        if (args.length > 0) throw usageError(`/${entry.word} takes no values.`);
        this.#remember(text, true);
        return await this.#own(entry.own);
      }
      await this.#command(entry.command!, args, entry.preset ?? {}, text);
      this.#next = (this.#plan ? null : NEXT[entry.command!.name]) ?? null;
    } catch (error) {
      if (error instanceof GaveUp) this.#say(this.#t.dim("  ⎿  Nothing was changed."));
      else await this.#troubled(title, error);
    }
    return undefined;
  }

  async #command(command: Command, words: string[], preset: Record<string, unknown>, line: string): Promise<void> {
    const t = this.#t;
    const secrets = command.owner?.secrets ?? [];
    const { flags, args: read } = await parseArgs(
      wordsFor(command, words),
      command.inputSchema,
      { readFile: this.#io.readFile, readStdin: () => Promise.reject(usageError("There is no stdin here: use @file, or type it when asked.")) },
      { secrets, files: command.owner?.files ?? [], bare: bareOf(command) },
    );
    const typed = withPreset(read, preset);
    if (!flags.help && unresolved(command, typed).length > 0)
      await this.#busy("Reading", () => resolveNames(command, typed, () => this.#api), undefined, undefined, true);
    // Only a line the reader accepted is kept: a key pasted in the wrong place never is. A body may hold anything, an RPC address its provider's key.
    if (command.name !== "api" && command.name !== "update_sources") this.#remember(line, true);
    if (flags.help) {
      this.#answer(t.accent, commandOf(command.name), wrap(commandHelp(command, flags.full).trimEnd(), this.#room));
      return;
    }
    const { args, names, detail } = await complete(this.#asker, command, typed);
    prepareArgs(command, args);
    // What starts something is followed here in any case.
    refuseHere(flags);
    if ((this.#plan || flags.dryRun) && !command.annotations.readOnlyHint) {
      const write = await this.#busy("Working out what would be sent", (f) => previewOf(command, args, createClient(this.#credentials, f)));
      this.#answer(t.warn, `${command.title}: not sent`, wrap(write ? writeText(write) : "Nothing would be sent.", this.#room));
      return;
    }
    let mark: (() => Promise<void>) | null = null;
    const person: Person = {
      agrees: async (q) => {
        await this.#nameThem(command, args, names);
        const body = consentBody(q, args, names, detail ?? (await whatIsApproved(this.#api, command, args)));
        const fixed = gravity(q);
        if (q.phrase) {
          const said = await this.#show(
            question(t, {
              title: command.title,
              body: [...body, "", ...requestLines(q)],
              fixed: [...fixed, `To go on, type: ${q.phrase}`],
              tone: "warn",
              check: (v) => (v.trim() === q.phrase ? null : "Those are not the words."),
            }),
          );
          if (said !== null) await mark?.();
          return said !== null;
        }
        const answer = await this.#show(
          choice<boolean>(t, {
            title: command.title,
            // For `api` the request is all there is to agree to; elsewhere the words above say the same.
            ...(command.name === "api" ? { body: [...body, "", ...requestLines(q)] } : { body, ...(q.write && { more: requestLines(q) }) }),
            fixed: [...fixed, "Do it?"],
            tone: grave(q) ? "warn" : "accent",
            at: grave(q) ? 1 : 0,
            options: [
              { label: "Yes", value: true, agrees: true },
              { label: "No", value: false },
            ],
          }),
        );
        if (answer === true) await mark?.();
        return answer === true;
      },
      secret: (label) =>
        this.#show(question(t, { title: command.title, body: [label], secret: true, check: (v) => (v ? null : "Type it, or Esc to go back.") })),
    };
    const file = flags.out === null ? null : openNew(this.#io, flags.out);
    let result!: ToolResult;
    const call = async () => {
      ({ result } = await this.#busy(command.annotations.readOnlyHint ? "Reading" : "Working", (f, signal) =>
        perform(command, args, { credentials: this.#credentials, fetch: f, agreed: flags.yes, person, signal }),
      ));
    };
    const starts = startedBy(command, args);
    let told = false;
    const tell = async () => {
      try {
        await this.#tell(command, result, flags, file);
      } catch (error) {
        if (command.annotations.readOnlyHint) throw error;
        // It is done and stays done, whatever became of the way it was to be shown.
        const { message, info } = asCliError(error);
        const said = [message, info.nextAction ?? "", "", ...jsonText(result.structuredContent, 2).split("\n")];
        this.#answer(
          t.warn,
          `${command.title}: done, not to be repeated`,
          said.flatMap((l) => wrap(safeLines(l), this.#room)),
        );
      }
      told = true;
    };
    try {
      if (starts === "before") {
        // What goes on already is read first, so that what this starts is told from it.
        let called = false;
        try {
          await this.#follow(targetFor(args), {
            until: "over",
            expect: true,
            start: async (m) => {
              called = true;
              mark = m;
              await call();
              await tell();
              if ((result.structuredContent as { executions?: number } | undefined)?.executions === 0) throw new Idle();
              return targetFor(args, result.structuredContent);
            },
          });
          if (!called) {
            file?.discard();
            this.#answer(t.dim, command.title, ["Not sent."], false);
            return;
          }
        } catch (error) {
          if (called && !told) throw error;
          if (!called) await call();
          else if (!(error instanceof Idle)) this.#say(this.#t.dim("  ⎿  It can't be followed now: /watch"));
        }
      } else await call();
      if (!told) await tell();
    } catch (error) {
      if (!result) file?.discard();
      throw error;
    }
    if (starts === "after") {
      const target = targetFor(args, result.structuredContent);
      if (target.ids || target.strategyId)
        await this.#follow(target, { until: "over", expect: true, well: wellFor(command, args) }).catch(() =>
          this.#say(t.dim("  ⎿  It can't be followed now: /watch")),
        );
    }
    const back = this.#state.who === null;
    if (!command.annotations.readOnlyHint) this.#names.clear();
    // An engine that was away answers again.
    if (back || !command.annotations.readOnlyHint) await this.#refresh();
    if (back && this.#state.who) this.#followNews();
  }

  /** Names for ids that were typed rather than chosen: a person agrees to "Main", not to e2d92fa7. */
  async #nameThem(command: Command, args: Record<string, unknown>, names: Record<string, string>): Promise<void> {
    await Promise.all(
      Object.entries(args).map(async ([field, value]) => {
        const load = typeof value === "string" && names[field] === undefined ? sourceOf(command, field) : null;
        const found = load && (await load(this.#api, args).catch(() => [])).find((c) => c.value === value);
        if (found) names[field] = `${found.label}${/^(?:0x|[1-9A-HJ-NP-Za-km-z]{32})/.test(String(value)) ? ` ${safeText(String(value), 100)}` : ""}`;
      }),
    );
  }

  /** The answer of a command, in the form it was asked for. */
  async #tell(command: Command, result: ToolResult, flags: GlobalFlags, file: NewFile | null): Promise<void> {
    const t = this.#t;
    if (file) {
      file.save(`${jsonText(result.structuredContent, 2)}\n`);
      this.#answer(t.good, command.title, [`Saved to ${safeText(flags.out!, 300)}`], false);
    } else if (command.owner?.reveals || (command.name === "api" && holdsSecret(result.structuredContent))) {
      await this.#page(command.title, safeLines(textOf(result)).split("\n"), true);
      this.#answer(t.good, command.title, ["Shown once. Nothing of it stays here."], false);
    } else
      this.#answer(
        t.good,
        command.title,
        flags.pick !== null
          ? jsonText(pick(result.structuredContent, flags.pick), 2).split("\n")
          : flags.json
            ? jsonText(result.structuredContent, 2).split("\n")
            : await this.#view(command, result),
      );
  }

  async #view(command: Command, result: ToolResult): Promise<string[]> {
    const data = (result.structuredContent ?? {}) as Record<string, unknown>;
    const text = safeLines(forPeople(textOf(result)));
    if (command.name === "get_portfolio") return portfolioView(this.#t, data, this.#room);
    if (command.name === "get_portfolio_history") return historyView(this.#t, data, text, this.#room);
    const rows = await tableView(this.#t, command, result, this.#room, createToolContext(this.#api).resolveAssets).catch(() => null);
    return rows ?? wrap(text, this.#room);
  }

  /** Says what went wrong, then offers the one thing that helps: signing in, or opening the vault. */
  async #troubled(title: string, error: unknown): Promise<void> {
    this.#failed(title, error);
    const known = asCliError(error instanceof Interrupted ? error.cause : error);
    if (known.info.kind === "auth") {
      this.#state = { ...this.#state, who: null, problem: "not signed in" };
      if (await this.#login()) await this.#start();
    } else if (known.info.code === "vault_locked" && this.#state.who?.kind === "owner") await this.#offerUnlock();
  }

  #failed(title: string, error: unknown): void {
    const interrupted = error instanceof Interrupted;
    const known = asCliError(interrupted ? error.cause : error);
    const next = known.info.nextAction;
    // An interrupted read lost nothing; an interrupted change may have been made, and its error says what to do.
    const unsure = interrupted && next !== null && (known.info.code === "not_ended" || (known.info.retryable === false && /may have gone through/.test(next)));
    const lines = interrupted
      ? ["Interrupted.", ...(unsure ? [...(known.info.code === "not_ended" ? [known.message] : []), next] : [])]
      : [forPeople(known.message), ...(next && !known.message.includes(next) ? [`Next: ${next}`] : [])];
    const quiet = known.exit === EXIT.consent || (interrupted && !unsure);
    this.#answer(
      quiet ? this.#t.dim : this.#t.bad,
      title || "That did not work",
      lines.flatMap((l) => wrap(safeLines(l), this.#room)),
      false,
    );
  }

  async #own(own: Exclude<Own, "watch">): Promise<"leave" | undefined> {
    const t = this.#t;
    switch (own) {
      case "exit":
        return "leave";
      case "clear":
        // Its own echo too.
        this.#said.length = 0;
        this.#screen.clear();
        this.#home = { mood: null };
        this.#readAgain();
        return undefined;
      case "news":
        this.#news = !this.#news;
        this.#answer(
          t.accent,
          "What happens on the engine",
          [this.#news ? "Shown as it happens: deposits, buys, problems." : "Not shown. /news brings it back."],
          false,
        );
        return undefined;
      case "login":
        if (await this.#login()) await this.#start();
        return undefined;
      case "logout": {
        if (this.#credentials.source === "env") throw usageError("DIVERSIFY_API_KEY is set: there is no sign-in to end. Unset it in the shell.");
        if (this.#plan) {
          this.#answer(t.warn, "Sign out: not sent", [], false);
          return undefined;
        }
        this.#following?.abort();
        try {
          await this.#busy("Signing out", (f) => logout({ files: this.#io.files, fetch: f }, this.#credentials));
        } finally {
          this.#connect();
          this.#state.problem = "not signed in";
          this.#entries = entriesFor(this.#commands, null);
        }
        this.#answer(t.good, "Signed out", [], false);
        return undefined;
      }
      case "status": {
        const sum = await this.#busy("Asking the engine", async (f) => {
          await this.#refresh();
          return this.#state.who && this.#summary(f).catch(() => null);
        });
        const { who } = this.#state;
        this.#answer(
          who ? t.good : t.bad,
          "Status",
          [
            `Engine         ${this.#state.url}`,
            ...(who
              ? [
                  `Signed in      ${rightsText(who)}${this.#credentials.address ? `, ${safeText(this.#credentials.address, 100)}` : ""}`,
                  `Trading        ${modeText(t, who)}`,
                  `Vault          ${who.vaultUnlocked ? "open" : "locked"}`,
                  ...(sum?.waiting ?? []).map((w, i) => (i === 0 ? "Waits for you" : "").padEnd(15) + w),
                ]
              : [this.#state.problem ?? "no answer"]),
          ],
          false,
        );
        return undefined;
      }
      case "help":
        await this.#page("diversify", [
          "Type / for commands. Whatever a command needs is asked for; options can be typed after it, as in a shell.",
          "Changes ask first. Money asks as such, and secrets are typed hidden and never kept.",
          "",
          ...SHORTCUTS.map(([key, what]) => `${key.padEnd(16)}${what}`),
          "",
          ...this.#entries.map((e) => `/${e.word.padEnd(32)} ${e.title}`),
        ]);
        return undefined;
    }
  }

  // ---------- history ----------

  #readHistory(): string[] {
    try {
      return z.array(z.string()).parse(JSON.parse(this.#io.files.read(HISTORY) ?? "[]"));
    } catch {
      return [];
    }
  }

  /** `kept`: to the file too. */
  #remember(line: string, kept: boolean): void {
    if (this.#typed.at(-1) !== line) this.#typed.push(line);
    if (!kept) return;
    this.#accepted.push(line);
    const file = this.#readHistory().filter((l) => l !== line);
    try {
      this.#io.files.write(HISTORY, JSON.stringify([...file, line].slice(-MOST_HISTORY)));
    } catch {
      // A read-only home folder: the history lasts as long as the window.
    }
  }
}

/** What usually comes after a command. */
const NEXT: Record<string, string> = {
  create_basket: "/new-strategy",
  create_strategy: "/on",
  set_strategy_enabled: "/watch",
  run_strategy_now: "/portfolio",
  get_portfolio: "/history",
  list_strategies: "/ready",
  list_executions: "/problems",
  emergency_stop: "/problems",
};

/** The command started nothing, so there is nothing to follow. */
class Idle extends Error {}

/** Stopped by the person; `cause` is how the request ended. */
class Interrupted extends Error {
  constructor(cause: unknown) {
    super("Interrupted.", { cause });
  }
}
