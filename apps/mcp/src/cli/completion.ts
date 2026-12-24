import { createClient, type DiversifyClient } from "../client.ts";
import { safeText } from "../format.ts";
import { GLOBAL_OPTIONS, takeProfile } from "./args.ts";
import { resolveCredentials, savedProfiles } from "./credentials.ts";
import { usageError } from "./exit.ts";
import { agentWords } from "./agent-command.ts";
import { mcpWords } from "./mcp-command.ts";
import { commandOf } from "./names.ts";
import type { Command } from "./owner-commands.ts";
import { goesByName, namesFor, readOtherwise } from "./resolve.ts";
import type { CliIo } from "./run.ts";
import { SHORT } from "./short.ts";
import { splitLine } from "./words.ts";
import { entriesFor, hintAt, offered, quoted } from "./ui/catalogue.ts";

/**
 * Tab in a person's own shell. The script the shell reads asks the hidden `diversify __complete` what may stand where the cursor is, so
 * it never falls behind the commands. Answers are lines of `value<TAB>what it is`; `:files` leaves the word to the shell's own files.
 */
const SCRIPTS: Record<string, string> = {
  bash: `# diversify in bash. Add to ~/.bashrc:  source <(diversify completion bash)
_diversify() {
  local line cur="" word gap here="\${COMP_LINE:0:COMP_POINT}" i
  local -a words=()
  COMPREPLY=()
  # Bash also splits at ":" and "=": what stands together is one word again.
  for ((i = 0; i <= COMP_CWORD; i++)); do
    word="\${COMP_WORDS[i]}"
    gap="\${here%%[![:space:]]*}"
    here="\${here#"$gap"}"
    if [[ -z $gap ]] && ((i > 0)); then words[\${#words[@]}-1]+="$word"; else words+=("$word"); fi
    here="\${here#"$word"}"
  done
  cur="\${words[\${#words[@]}-1]}"
  # Bash replaces only what follows the last of them.
  if [[ \${cur:0:1} == [\\"\\'] ]]; then cur=""; else cur="\${cur%"\${cur##*[:=]}"}"; fi
  while IFS= read -r line; do
    if [[ $line == :files ]]; then compopt -o default; return; fi
    line="\${line%%$'\\t'*}"
    if [[ $line == "$cur"* ]]; then COMPREPLY+=("\${line#"$cur"}"); fi
  done < <("\${words[0]}" __complete bash "\${words[@]:1}" 2>/dev/null)
}
complete -o nosort -F _diversify diversify
`,
  zsh: `#compdef diversify
# diversify in zsh. Add to ~/.zshrc, after compinit:  source <(diversify completion zsh)
_diversify() {
  local line value
  local -a values shown
  while IFS= read -r line; do
    if [[ $line == :files ]]; then _files; return; fi
    value="\${line%%$'\\t'*}"
    values+=("$value")
    if [[ $line == *$'\\t'?* ]]; then shown+=("$value  -- \${line#*$'\\t'}"); else shown+=("$value"); fi
  done < <("\${(Q)words[1]}" __complete zsh "\${(@Q)words[2,CURRENT]}" 2>/dev/null)
  (( \${#values} )) && compadd -V diversify -M 'm:{a-zA-Z}={A-Za-z}' -l -d shown -a values
}
compdef _diversify diversify
`,
  fish: `# diversify in fish. Run once:  diversify completion fish > ~/.config/fish/completions/diversify.fish
function __diversify_complete
    set -l words (commandline -opc)
    set -l current (commandline -ct)
    set -l found ($words[1] __complete fish $words[2..-1] "$current" 2>/dev/null)
    if test "$found[1]" = ":files"
        __fish_complete_path "$current"
    else
        string join \\n -- $found
    end
end
complete -c diversify -f -a '(__diversify_complete)'
`,
};
export const SHELLS = Object.keys(SCRIPTS);

export const COMPLETION_HELP = `completion: Tab completes commands, options and the names of your strategies in your own shell

  bash   add to ~/.bashrc:                 source <(diversify completion bash)
  zsh    add to ~/.zshrc, after compinit:  source <(diversify completion zsh)
  fish   run once:                         diversify completion fish > ~/.config/fish/completions/diversify.fish
`;

export function completionScript(words: readonly string[]): string {
  if (words.length === 0 || words.includes("--help") || words.includes("-h")) return COMPLETION_HELP;
  const script = words.length === 1 && Object.hasOwn(SCRIPTS, words[0]!) ? SCRIPTS[words[0]!] : undefined;
  if (!script) throw usageError("completion takes one of: bash, zsh, fish.", "diversify completion shows where it goes.");
  return script;
}

type Offer = readonly [value: string, note?: string];
const OWN: readonly Offer[] = [
  ["login", "Sign in"],
  ["connect", "Ask the owner for an API key"],
  ["agent", "Give an AI agent all it needs"],
  ["logout", "Sign out"],
  ["status", "Who you are, the trading mode, the vault"],
  ["watch", "What the engine does now, step by step"],
  ["mcp", "Connect an AI client"],
  ["apply", "Make the engine as a setup file says"],
  ["profiles", "Sign-ins saved by name"],
  ["guide", "How an AI agent works with it"],
  ["help", "One command and its options"],
  ["commands", "All commands"],
  ["completion", "Tab completion for your shell"],
  ["version"],
];
const OWN_OPTIONS: Record<string, readonly string[]> = {
  login: ["--panel", "--key", "--url", "--profile"],
  connect: ["--profile", "--access", "--url", "--timeout", "--cancel", "--allow-plain-http", "--json"],
  status: ["--json"],
  profiles: ["--json"],
  watch: ["--jsonl", "--until-done", "--timeout"],
  guide: ["--full", "--skill"],
  commands: ["--json", "--full"],
  help: ["--full", "--json"],
  apply: ["--plan-hash", "--dry-run", "--yes", "--json", "--no-input"],
};
/** Whether a file stands where the cursor is: after --out, and as the first word of plan and apply. */
const isFile = (before: readonly string[], current: string): boolean =>
  ["--out", "--file"].includes(before.at(-1)!) || (["plan", "apply"].includes(before[0]!) && before.length === 1 && !current.startsWith("-"));
/** The shell waits at every Tab: a slow engine gives no names rather than a stuck line. */
const PATIENCE_MS = 1_500;

/**
 * A name as bash has to find it on the line: what somebody called a strategy must not run as a command. Zsh and fish quote what they are given
 * themselves. Null: it can't be written in that quote.
 */
export function bashWord(value: string, typed: string): string | null {
  if (typed.startsWith("'")) return value.replaceAll("'", "'\\''");
  // In double quotes the backslash that keeps "!" from the history stays in the text.
  if (typed.startsWith('"')) return value.includes("!") ? null : value.replace(/[\\$`"]/g, "\\$&");
  return value.replace(/[^\w@%+=:,./\u0080-\uffff-]/g, "\\$&");
}

const starts = (offers: readonly Offer[], typed: string): Offer[] => offers.filter(([v]) => v.toLowerCase().startsWith(typed.toLowerCase()));

/**
 * The last word is the one the cursor is at, "" when it is not begun. It comes as typed, with its open quote; bash gives the ones before it so
 * too, zsh gives all of them without their backslashes.
 */
export async function complete(shell: string, words: readonly string[], tools: Command[], io: Pick<CliIo, "env" | "files" | "fetch">): Promise<Offer[]> {
  const bare = (words.at(-1) ?? "").replace(/^["']/, "");
  const current = shell === "zsh" ? bare : bare.replace(/\\(.)/g, "$1");
  const before = words.slice(0, -1).map((w) => (shell === "bash" ? (splitLine(w).words[0]?.text ?? "") : w));
  const short = SHORT.map(([word, tool, title]) => [word, title ?? tools.find((t) => t.name === tool)?.title ?? ""] as const);
  const full = tools.map((t) => [commandOf(t.name), t.title] as const);
  const [name] = before;
  // The full names, over a hundred, once a letter says which.
  if (name === undefined) return starts([...short, ...OWN, ...(current === "" ? [] : full)], current);
  if (current.includes("=")) return [];
  if (isFile(before, current)) return [[":files"]];
  if (name === "completion")
    return before.length === 1
      ? starts(
          SHELLS.map((s) => [s]),
          current,
        )
      : [];
  if (name === "help" && !current.startsWith("-")) return before.length === 1 ? starts([...short, ...full], current) : [];
  const own = Object.hasOwn(OWN_OPTIONS, name) ? OWN_OPTIONS[name]! : [];
  if (current.startsWith("-") && own.length > 0)
    return starts(
      own.filter((o) => !before.includes(o)).map((o) => [o] as const),
      current,
    );

  const line = `${["/" + name, ...before.slice(1).map(quoted)].join(" ")} ${current === "" ? "" : quoted(current)}`;
  const hint = hintAt(line, line.length, entriesFor(tools, null));
  if (!hint?.command || hint.kind === "command") return [];
  const { command, field } = hint;
  const secrets = command.owner?.secrets ?? [];
  const options = (hint.options ?? []).map((f) => [offered(f, command, current).option, f.description.replace(/\s+/g, " ")] as const);
  if (hint.kind === "option")
    return starts([...options, ...(current.startsWith("--") ? GLOBAL_OPTIONS.filter((o) => o.startsWith("--")).map((o) => [o] as const) : [])], current);
  if (!field || hint.kind === "mention") return [];
  if (secrets.includes(field.name) || (command.owner?.files ?? []).includes(field.name)) return [[":files"]];
  if (!hint.bare && field.words.length > 0)
    return starts(
      field.words.map((w) => [w] as const),
      current,
    );
  if (field.types.size === 1 && field.types.has("number")) return [];

  const c = resolveCredentials(io.env, io.files);
  // One limit for all it has to ask.
  const enough = AbortSignal.timeout(PATIENCE_MS);
  const patient: typeof fetch = (url, init) => (io.fetch ?? fetch)(url, { ...init, signal: AbortSignal.any([enough, ...(init?.signal ? [init.signal] : [])]) });
  const api: DiversifyClient = createClient(c, patient);
  const choices = await namesFor(api, command, field.name, line);
  // Of a name in several words, those that are there already stay.
  const there = hint.bare ? hint.typed.slice(0, hint.typed.length - current.length) : "";
  const offers = choices.flatMap((x): Offer[] => {
    const named = goesByName(command, field, choices, x, hint.bare === true);
    const value = named ? x.label : String(x.value);
    const rest = value.slice(there.length);
    // The end of "Weekly --yes" after "Weekly" would be a consent.
    if (there !== "" && rest.split(/\s+/).some((w) => readOtherwise(command, w))) return [];
    return value.toLowerCase().startsWith(there.toLowerCase()) && rest !== "" ? [[rest, named ? (x.note ?? "") : x.label]] : [];
  });
  const whole = hint.bare && current === "" && choices.some((x) => x.label.toLowerCase() === hint.typed.trim().toLowerCase());
  return starts([...offers, ...(whole ? options : [])], current);
}

const profilesFor = async (typed: string, io: Pick<CliIo, "files">): Promise<Offer[]> =>
  starts(
    savedProfiles(io.files).map((p) => [p.name, p.engine] as const),
    typed,
  );

/** The names are those of the engine the line is for. */
async function inProfile(shell: string, words: readonly string[], tools: Command[], io: CliIo): Promise<Offer[]> {
  const { words: rest, profile } = takeProfile(words);
  const wordsOf = rest[0] === "mcp" ? mcpWords : rest[0] === "agent" ? agentWords : null;
  if (wordsOf && rest.length > 1)
    return starts(
      wordsOf(rest.slice(1, -1), rest.at(-1)!).map((w) => [w] as const),
      rest.at(-1)!,
    );
  return complete(shell, rest, tools, profile === null ? io : { env: { ...io.env, DIVERSIFY_PROFILE: profile }, files: io.files, fetch: io.fetch });
}

/** What the shell's script reads. Whatever goes wrong, the line a person is typing stays as it is. */
export async function answerShell([shell = "", ...words]: readonly string[], tools: Command[], io: CliIo): Promise<void> {
  const offers = await (words.at(-2) === "--profile" ? profilesFor(words.at(-1)!, io) : inProfile(shell, words, tools, io)).catch(() => []);
  const typed = words.at(-1) ?? "";
  io.out(
    offers
      .map(([value, note]) => {
        const text = safeText(value, 200);
        // Changed by making it safe to print: it would not be the same value any more.
        const written = shell === "bash" && text !== ":files" ? bashWord(text, typed) : text;
        return text === value && written !== null ? `${written}${note ? `\t${safeText(note, 80)}` : ""}\n` : "";
      })
      .join(""),
  );
}
