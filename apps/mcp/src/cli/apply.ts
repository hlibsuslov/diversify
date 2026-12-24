import {
  basketsOf,
  editableOf,
  movedFields,
  openStrategies,
  plainName,
  SetupAllocation,
  type Basket,
  type SetupFile,
  type SetupState,
  type SetupStep,
  type Strategy,
} from "@diversify/shared";
import { createClient } from "../client.ts";
import { safeText } from "../format.ts";
import { createToolContext, createTools } from "../tools.ts";
import { parseArgs, type ParsedArgs } from "./args.ts";
import type { Credentials } from "./credentials.ts";
import { CliError, EXIT, jsonText, outcomeUnknown, usageError } from "./exit.ts";
import type { Command } from "./owner-commands.ts";
import { askWho, isOwner, perform, refuseAccess, type Person, type Who } from "./perform.ts";
import type { CliIo } from "./run.ts";
import { aside, consentOf, fileWords, planData, plannedFor, planText, readSetup, setupField, stepTitle, toolOf, type Planned } from "./setup-commands.ts";
import { z } from "zod";

export const APPLY_HELP = `apply: make the engine as a setup file says

  diversify apply setup.json     (or - for stdin) the changes diversify plan setup.json shows, in that order
  --plan-hash <hash>             only if the plan is still the one with this hash: what was looked at is what is made
  --yes                          consent to all of it; without it a person is asked, and asked again before a strategy goes on
  --dry-run                      show the plan, change nothing
  --json                         every step with its status: done, failed, unknown, not_started

Each change is the request of the single command (update-basket, create-strategy, ...), with the rights and the consent that one needs. New
strategies are created switched off; "enabled": true switches them on at the end. What the file does not name is never deleted. Before each
step the engine is read again: somebody else's change in between stops it. It stops at the first failure; run it again to finish.
Exit codes: 0 the engine is as the file says, 1 a step failed or the plan is another by now, 2 the file is wrong, 3 consent, 75 try again.
`;

type Status = "done" | "failed" | "unknown" | "not_started";
interface Outcome {
  step: SetupStep;
  status: Status;
  id: string | null;
}

export const APPLY_SHAPE = {
  setup: setupField,
  planHash: z
    .string()
    .regex(/^[0-9a-f]{16}$/, "the hash diversify plan prints")
    .optional(),
};

/** What the engine held when it was last looked at, by id: a difference is somebody else's change. */
type Seen = Map<string, Record<string, unknown>>;
const seenIn = (state: SetupState): Seen =>
  new Map([...state.baskets.map((b) => [b.id, editableOf("basket", b)] as const), ...state.strategies.map((s) => [s.id, editableOf("strategy", s)] as const)]);

const planChanged = (message: string): CliError =>
  new CliError(EXIT.failed, "plan_changed", message, "Look at what it would change now: diversify plan <file>. Then apply again.");

function unmoved(seen: Seen, kind: "basket" | "strategy", was: { id: string; name: string } | undefined, name: string): void {
  if (!was) throw planChanged(`The ${kind} "${safeText(name)}" is gone since the plan was made.`);
  const before = seen.get(was.id);
  const moved = before ? movedFields(before, editableOf(kind, was as Basket | Strategy)) : ["name"];
  if (moved.length > 0) throw planChanged(`The ${kind} "${safeText(name)}" was changed by somebody else since the plan was made (${moved.join(", ")}).`);
}

/** Read again right before the write: the thing itself, and for a strategy that goes on what it will buy. Answers with its id. */
function stillAsSeen(step: SetupStep, file: SetupFile, now: SetupState, seen: Seen): string | null {
  const there = step.kind === "basket" ? now.baskets : openStrategies(now);
  const named = there.filter((x) => plainName(x.name) === plainName(step.name));
  if (step.action === "create") {
    if (named.length > 0) throw planChanged(`A ${step.kind} named "${safeText(step.name)}" exists by now.`);
    return null;
  }
  if (step.id === null && named.length > 1) throw planChanged(`${named.length} strategies are named "${safeText(step.name)}" by now.`);
  const target = step.id === null ? named[0] : there.find((x) => x.id === step.id);
  unmoved(seen, step.kind, target, step.name);
  if (step.action === "switch_on") {
    const want = file.strategies.find((s) => plainName(s.name) === plainName(step.name))!;
    for (const name of basketsOf(want.allocation))
      unmoved(
        seen,
        "basket",
        now.baskets.find((b) => plainName(b.name) === plainName(name)),
        name,
      );
  }
  return target!.id;
}

/** The arguments of the single command. */
function argsOf(step: SetupStep, id: string | null, now: SetupState): Record<string, unknown> {
  if (step.action === "switch_on" || step.action === "switch_off") return { strategyId: id, enabled: step.action === "switch_on" };
  const args = Object.fromEntries(step.changes.map((c) => [c.field, c.field === "allocation" ? byId(SetupAllocation.parse(c.to), now) : c.to]));
  if (step.action === "create") return args;
  return step.kind === "basket" ? { basketId: id, ...args } : { strategyId: id, ...args };
}

function byId(a: SetupAllocation, now: SetupState): Record<string, unknown> {
  const idOf = (name: string) => {
    const hits = now.baskets.filter((b) => plainName(b.name) === plainName(name));
    if (hits.length !== 1) throw planChanged(`${hits.length === 0 ? "No basket is" : `${hits.length} baskets are`} named "${safeText(name)}" by now.`);
    return hits[0]!.id;
  };
  return a.mode === "basket"
    ? { mode: a.mode, basketId: idOf(a.basket) }
    : { mode: a.mode, period: a.period, basketIds: a.baskets.map(idOf), anchor: a.anchor };
}

const toDestination = (s: SetupStep): boolean =>
  s.changes.some((c) => c.field === "destination" && (s.action === "update" || (c.to as { mode?: string }).mode !== "hold"));

/** Everything that can be refused is refused before the first change: a right that is missing, consent nobody can give. */
function checkFirst(plan: Planned, commandFor: (s: SetupStep) => Command, who: Who | null, c: Credentials, asked: boolean): void {
  for (const step of plan.steps) refuseAccess(commandFor(step), who, c);
  const forward = plan.steps.find(toDestination);
  if (forward && !isOwner(who))
    throw new CliError(
      EXIT.access,
      "owner_required",
      `Only the owner says where bought tokens go: "${safeText(forward.name)}" has another destination in the file. Nothing was changed.`,
      "Leave destination as the engine has it, or apply it signed in as the owner (diversify login).",
    );
  const needs = plan.steps.filter((s) => consentOf(s) !== "none");
  if (needs.length > 0 && !asked)
    throw new CliError(
      EXIT.consent,
      "owner_consent_required",
      `${needs.length} of ${plan.steps.length} changes need the owner's consent: ${needs.map(stepTitle).join(", ")}. Nothing was changed.`,
      `Show the owner diversify plan <file>; once they agree: diversify apply <file> --plan-hash ${plan.hash} --yes`,
    );
}

interface Applying {
  file: SetupFile;
  plan: Planned;
  state: SetupState;
  credentials: Credentials;
  fetch: typeof fetch | undefined;
  who: Who | null;
  yes: boolean;
  personFor: (command: Command, args: Record<string, unknown>) => Person | null;
  commandFor: (s: SetupStep) => Command;
  prepare: (command: Command, args: Record<string, unknown>) => void;
  /** Ctrl+C: no step is begun any more. */
  stopped: () => boolean;
  onStep: (o: Outcome, note: string | null) => void;
}

/** What the engine turned off, or could not confirm, while it saved: said, as the single command says it. */
function savedNote(x: Partial<Basket>): string | null {
  const off = (x.movesTurnedOff ?? []).map((s) => `"${safeText(s.name)}"`);
  const strange = (x.unverified ?? []).map((u) => `${safeText(u.symbol, 24)} on ${u.chain} (${u.token})`);
  const notes = [
    ...(off.length > 0 ? [`Moves between chains were turned off for ${off.join(", ")}.`] : []),
    ...(strange.length > 0 ? [`WARNING: no trusted source confirms the address of ${strange.join(", ")}.`] : []),
  ];
  return notes.length > 0 ? notes.join(" ") : null;
}

async function makeStep(step: SetupStep, seen: Seen, o: Applying, onSend: () => void): Promise<{ id: string | null; note: string | null }> {
  const now = await readSetup(createClient(o.credentials, o.fetch));
  const id = stillAsSeen(step, o.file, now, seen);
  const command = o.commandFor(step);
  const args = argsOf(step, id, now);
  o.prepare(command, args);
  // The plan was agreed to as a whole; switching on is asked for by itself.
  const agreed = o.yes || step.action !== "switch_on";
  onSend();
  const { result } = await perform(command, args, { credentials: o.credentials, fetch: o.fetch, agreed, person: o.personFor(command, args), who: o.who });
  const saved = (result.structuredContent as { basket?: Basket; strategy?: Strategy } | undefined)?.[step.kind];
  if (!saved?.id) return { id, note: null };
  seen.set(saved.id, editableOf(step.kind, saved));
  return { id: saved.id, note: step.kind === "basket" ? savedNote(saved) : null };
}

/** How a command that did not answer well ended. Declined at the question: nothing was sent. */
function statusOf(error: unknown): Status {
  if (!(error instanceof CliError)) return "failed";
  if (error.info.code === "owner_consent_required") return "not_started";
  return outcomeUnknown(error.info) ? "unknown" : "failed";
}

/** One step after the other, to the first that fails. */
async function makeAll(o: Applying): Promise<{ outcomes: Outcome[]; error: unknown }> {
  const outcomes: Outcome[] = o.plan.steps.map((step) => ({ step, status: "not_started", id: step.id }));
  const seen = seenIn(o.state);
  for (const outcome of outcomes) {
    if (o.stopped()) return { outcomes, error: new CliError(EXIT.interrupted, "interrupted", "Stopped between two steps.", "Run it again to finish.") };
    let note: string | null = null;
    let sending = false;
    try {
      ({ id: outcome.id, note } = await makeStep(outcome.step, seen, o, () => {
        sending = true;
      }));
      outcome.status = "done";
    } catch (error) {
      if (sending) outcome.status = statusOf(error);
      o.onStep(outcome, null);
      return { outcomes, error };
    }
    o.onStep(outcome, note);
  }
  return { outcomes, error: null };
}

const WORD: Record<Status, string> = { done: "done:       ", failed: "FAILED:     ", unknown: "NOT KNOWN:  ", not_started: "not started:" };

/** The failure as `apply` tells it. Repeating is safe whatever was lost: the file is compared again and names are not made twice. */
function failureOf(error: unknown, outcomes: readonly Outcome[], asCliError: (e: unknown) => CliError): CliError {
  const known = asCliError(error);
  const done = outcomes.filter((x) => x.status === "done").length;
  const status = outcomes.find((x) => x.status === "failed" || x.status === "unknown");
  const lost = status?.status === "unknown";
  const failed = new CliError(
    lost ? EXIT.retry : known.exit,
    known.info.code,
    `${status ? `${stepTitle(status.step)}: ` : ""}${known.info.message.replace(/[^.!?]$/, "$&.")} ${done} of ${outcomes.length} changes made.`,
  );
  Object.assign(failed.info, known.info, {
    message: failed.message,
    retryable: failed.exit === EXIT.retry,
    nextAction: lost
      ? "It may have gone through. Run it again: it compares first and makes only what is still missing."
      : (known.info.nextAction ?? "Run it again to finish."),
  });
  return failed;
}

/** `diversify apply`. What run.ts knows about people and errors is handed in. */
export async function apply(
  words: readonly string[],
  io: CliIo,
  with_: {
    credentials: () => Credentials;
    asCliError: (e: unknown) => CliError;
    prepare: (command: Command, args: Record<string, unknown>) => void;
    personFor: (c: Credentials, command: Command, args: Record<string, unknown>) => Person;
  },
): Promise<number> {
  const { flags, args } = await parseArgs(fileWords(words), APPLY_SHAPE, io);
  if (flags.help) {
    io.out(APPLY_HELP);
    return EXIT.ok;
  }
  refuseFlags(flags);
  with_.prepare({ name: "apply", inputSchema: APPLY_SHAPE } as unknown as Command, args);
  const { setup: file, planHash } = z.object(APPLY_SHAPE).parse(args);
  const credentials = with_.credentials();
  const api = createClient(credentials, io.fetch);
  const state = await readSetup(api);
  const plan = plannedFor(file, state);
  if (planHash !== undefined && planHash !== plan.hash)
    throw planChanged(`The plan is ${plan.hash} by now, not ${planHash}: the engine or the file changed. Nothing was done.`);
  const text = () => planText(plan, file, state, createToolContext(api).resolveAssets);
  const print = (value: unknown) => io.out(`${jsonText(value, io.outIsTerminal ? 2 : undefined)}\n`);
  if (flags.dryRun || plan.steps.length === 0) {
    if (flags.json) print({ ...(flags.dryRun && { dryRun: true }), finished: plan.steps.length === 0, ...planData(plan) });
    else io.out(`${await text()}\n`);
    return EXIT.ok;
  }

  const byName = new Map(createTools().map((t) => [t.name, t]));
  const commandFor = (s: SetupStep): Command => byName.get(toolOf(s))!;
  const who = await askWho(api);
  const canAsk = io.canAsk && !flags.noInput;
  checkFirst(plan, commandFor, who, credentials, flags.yes || canAsk);
  if (!flags.yes && plan.steps.some((s) => consentOf(s) !== "none")) {
    io.err(`${await text()}\n`);
    if ((await io.ask("Do it? Type yes: ")).trim().toLowerCase() !== "yes") throw new CliError(EXIT.consent, "owner_consent_required", "Nothing was changed.");
  }

  const { outcomes, error } = await interruptible(io, (stopped) =>
    makeAll({
      file,
      plan,
      state,
      credentials,
      fetch: io.fetch,
      who,
      yes: flags.yes,
      personFor: (command, a) => (canAsk ? with_.personFor(credentials, command, a) : null),
      commandFor,
      prepare: with_.prepare,
      stopped,
      onStep: (x, note) => {
        if (!flags.json && x.status !== "not_started") io.out(line(x));
        if (note) io.err(`${note}\n`);
      },
    }),
  );
  const left = error === null ? await stillDiffers(file, credentials, io) : [];
  if (flags.json) print(reportOf(plan, outcomes, error === null && left.length === 0));
  else io.out(lastLines(plan, outcomes, error === null));
  if (error !== null) throw failureOf(error, outcomes, with_.asCliError);
  if (left.length > 0)
    throw new CliError(
      EXIT.failed,
      "not_as_planned",
      `Every change was made, and the engine is still not as the file says: ${left.join(", ")}.`,
      "Somebody else changed it, or the engine keeps it in another form: diversify plan <file> shows the difference.",
    );
  return EXIT.ok;
}

/** The first Ctrl+C stops between two steps, so that what was sent is still answered and reported. */
async function interruptible<T>(io: CliIo, work: (stopped: () => boolean) => Promise<T>): Promise<T> {
  let stopped = false;
  const off = io.onInterrupt?.(() => {
    stopped = true;
    io.err("Stopping after this step.\n");
  });
  try {
    return await work(() => stopped);
  } finally {
    off?.();
  }
}

const line = (x: Outcome) => `${WORD[x.status]} ${stepTitle(x.step)}\n`;
const lastLines = (plan: Planned, outcomes: readonly Outcome[], whole: boolean): string =>
  whole
    ? `${[`${outcomes.length} of ${outcomes.length} changes made.`, ...aside(plan)].join("\n")}\n`
    : outcomes
        .filter((x) => x.status === "not_started")
        .map(line)
        .join("");
const reportOf = (plan: Planned, outcomes: readonly Outcome[], finished: boolean): Record<string, unknown> => ({
  finished,
  planHash: plan.hash,
  steps: outcomes.map((x) => ({ action: x.step.action, kind: x.step.kind, name: x.step.name, id: x.id, status: x.status })),
  notInFile: plan.notInFile,
  notes: plan.notes,
});

function refuseFlags(flags: ParsedArgs["flags"]): void {
  const wrong = [
    flags.wait && "--wait",
    flags.csv && "--csv",
    flags.ids && "--ids",
    flags.timeout !== null && "--timeout",
    flags.pick !== null && "--pick",
    flags.out !== null && "--out",
  ].find(Boolean);
  if (wrong) throw usageError(`${wrong} is not for apply.`, "diversify apply --help");
}

/** The proof that it worked: planned again, nothing is left. */
async function stillDiffers(file: SetupFile, credentials: Credentials, io: CliIo): Promise<string[]> {
  return plannedFor(file, await readSetup(createClient(credentials, io.fetch))).steps.map(
    (s) => `${stepTitle(s)} (${s.changes.map((c) => c.field).join(", ")})`,
  );
}
