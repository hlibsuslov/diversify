import { createClient, type DiversifyClient } from "../client.ts";
import { safeText } from "../format.ts";
import { GLOBAL_OPTIONS } from "./args.ts";
import { resolveCredentials } from "./credentials.ts";
import { usageError } from "./exit.ts";
import { commandOf } from "./names.ts";
import type { Command } from "./owner-commands.ts";
import { namesFor } from "./resolve.ts";
import type { CliIo } from "./run.ts";
import { SHORT } from "./short.ts";
import { entriesFor, hintAt, offered, quoted } from "./ui/catalogue.ts";
import { hasNames } from "./ui/sources.ts";

/**
 * Tab in a person's own shell. The script the shell reads asks the hidden `diversify __complete` what may stand where the cursor is, so
 * it never falls behind the commands. Answers are lines of `value<TAB>what it is`; `:files` leaves the word to the shell's own files.
 */
const SCRIPTS: Record<string, string> = {
  bash: `# diversify in bash. Add to ~/.bashrc:  source <(diversify completion bash)
_diversify() {
  local IFS=$'\\n' line value cur="\${COMP_WORDS[COMP_CWORD]}"
  COMPREPLY=()
  while IFS= read -r line; do
    if [[ $line == :files ]]; then compopt -o default; return; fi
    value="\${line%%$'\\t'*}"
    # Inside an open quote the shell closes it itself; outside of one it is written as one word.
    if [[ $cur != [\\"\\']* ]]; then printf -v value '%q' "$value"; fi
    COMPREPLY+=("$value")
  done < <("\${COMP_WORDS[0]}" __complete "\${COMP_WORDS[@]:1:COMP_CWORD}" 2>/dev/null)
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
  done < <("\${(Q)words[1]}" __complete "\${(@Q)words[2,CURRENT]}" 2>/dev/null)
  (( \${#values} )) && compadd -V diversify -M 'm:{a-zA-Z}={A-Za-z}' -l -d shown -a values
}
compdef _diversify diversify
`,
  fish: `# diversify in fish. Run once:  diversify completion fish > ~/.config/fish/completions/diversify.fish
function __diversify_complete
    set -l words (commandline -opc)
    set -l current (commandline -ct)
    set -l found ($words[1] __complete $words[2..-1] "$current" 2>/dev/null)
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
  ["logout", "Sign out"],
  ["status", "Who you are, the trading mode, the vault"],
  ["watch", "What the engine does now, step by step"],
  ["guide", "How an AI agent works with it"],
  ["help", "One command and its options"],
  ["commands", "All commands"],
  ["completion", "Tab completion for your shell"],
  ["version"],
];
const OWN_OPTIONS: Record<string, readonly string[]> = {
  login: ["--panel", "--key", "--url"],
  status: ["--json"],
  watch: ["--jsonl", "--until-done", "--timeout"],
  guide: ["--full", "--skill"],
  commands: ["--json", "--full"],
  help: ["--full", "--json"],
};
/** The shell waits at every Tab: a slow engine gives no names rather than a stuck line. */
const PATIENCE_MS = 1_500;

const starts = (offers: readonly Offer[], typed: string): Offer[] => offers.filter(([v]) => v.toLowerCase().startsWith(typed.toLowerCase()));

/** The last word is the one the cursor is at, "" when it is not begun. It may come as typed, with its open quote. */
export async function complete(words: readonly string[], tools: Command[], io: Pick<CliIo, "env" | "files" | "fetch">): Promise<Offer[]> {
  const current = (words.at(-1) ?? "").replace(/^["']/, "").replace(/\\(.)/g, "$1");
  const before = words.slice(0, -1);
  const short = SHORT.map(([word, tool, title]) => [word, title ?? tools.find((t) => t.name === tool)?.title ?? ""] as const);
  const full = tools.map((t) => [commandOf(t.name), t.title] as const);
  const [name] = before;
  // The full names, over a hundred, once a letter says which.
  if (name === undefined) return starts([...short, ...OWN, ...(current === "" ? [] : full)], current);
  if (current.includes("=")) return [];
  const last = before.at(-1)!;
  if (last === "--out") return [[":files"]];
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
  const options = (hint.options ?? []).map((f) => [offered(f, command).option, f.description.replace(/\s+/g, " ")] as const);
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
  const patient: typeof fetch = (url, init) =>
    (io.fetch ?? fetch)(url, { ...init, signal: AbortSignal.any([AbortSignal.timeout(PATIENCE_MS), ...(init?.signal ? [init.signal] : [])]) });
  const api: DiversifyClient = createClient(c, patient);
  const choices = await namesFor(api, command, field.name, line);
  const named = hasNames(command, field.name);
  // Of a name in several words, those that are there already stay.
  const there = hint.bare ? hint.typed.slice(0, hint.typed.length - current.length) : "";
  const offers = choices.flatMap((x): Offer[] => {
    const twice = choices.filter((y) => y.label.toLowerCase() === x.label.toLowerCase()).length > 1;
    const value = named && !twice ? x.label : String(x.value);
    return value.toLowerCase().startsWith(there.toLowerCase()) && value.length > there.length
      ? [[value.slice(there.length), named && !twice ? (x.note ?? "") : x.label]]
      : [];
  });
  const whole = hint.bare && current === "" && choices.some((x) => x.label.toLowerCase() === hint.typed.trim().toLowerCase());
  return starts([...offers, ...(whole ? options : [])], current);
}

/** What the shell's script reads. Whatever goes wrong, the line a person is typing stays as it is. */
export async function answerShell(words: readonly string[], tools: Command[], io: CliIo): Promise<void> {
  const offers = await complete(words, tools, io).catch(() => []);
  io.out(
    offers
      .map(([value, note]) => {
        const text = safeText(value, 200);
        // Changed by making it safe to print: it would not be the same value any more.
        return text === value ? `${text}${note ? `\t${safeText(note, 80)}` : ""}\n` : "";
      })
      .join(""),
  );
}
