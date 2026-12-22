import path from "node:path";
import { describe, expect, it } from "vitest";
import { isSentence, lineOf, parseFile, shapeOf, SLOT, sourceFiles, walk } from "./support/server-source";

const SRC = path.resolve(import.meta.dirname, "../src");
const files = sourceFiles(SRC)
  .map((file) => ({ file, name: path.relative(SRC, file).replaceAll("\\", "/") }))
  .filter(({ name }) => !name.startsWith("dev/") && !name.startsWith("lib/i18n/"));

/** Text fields of the API that hold the server's own sentence: shown only through serverText(). */
const SERVER_FIELD =
  /(?:\b(?:waitingReason|potReason|lastError|requestedBy|stockWindow\?\.note)|\b(?:check|canReceive|recommended|skipped\[0\]\??)\.reason|\b(?:ex|op|leg)\.(?:error|note)|\bissues\[0\]\??\.message|\b(?:issue|event|flag)\.message|\b(?:part|d|s|a|wait)\.reason)$/;
/** Never shown: it tells an agent which call to make next. */
const AGENT_FIELD = /\.nextAction$/;

interface Found {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

describe("the panel's texts", () => {
  it("shows a sentence of the server only through serverText()", () => {
    const raw: string[] = [];
    for (const { file, name } of files) {
      const { program, src } = parseFile(file);
      const visit = (x: unknown, shown: boolean): unknown => {
        if (Array.isArray(x)) {
          for (const y of x) visit(y, shown);
          return undefined;
        }
        if (typeof x !== "object" || x === null || typeof (x as Found).type !== "string") return;
        const node = x as Found;
        const text = src.slice(node.start, node.end);
        switch (node.type) {
          case "MemberExpression":
            if (shown && (SERVER_FIELD.test(text) || AGENT_FIELD.test(text))) raw.push(`${name}:${lineOf(src, node.start)} ${text}`);
            return visit(node.object, false);
          case "CallExpression": {
            const callee = node.callee as Found;
            const callName = src.slice(callee.start, callee.end);
            visit(callee, false);
            // What a translation is filled with, a toast and an error's field are shown; other calls read the text.
            // The first argument of a translation is its key.
            if (/^(?:t|tNow|rich)$/.test(callName)) return visit((node.arguments as unknown[]).slice(1), true);
            return visit(node.arguments, /^(?:setError|fail|toast\.\w+|\w+\.push)$/.test(callName));
          }
          case "NewExpression":
            return visit(node.arguments, true);
          case "LogicalExpression":
            visit(node.left, node.operator !== "&&" && shown);
            return visit(node.right, shown);
          case "ConditionalExpression":
            visit(node.test, false);
            visit(node.consequent, shown);
            return visit(node.alternate, shown);
          case "BinaryExpression":
          case "UnaryExpression":
          case "IfStatement":
            for (const [key, value] of Object.entries(node)) if (typeof value === "object") visit(value, node.operator === "+" && key !== "test" && shown);
            return undefined;
          case "JSXAttribute":
            // A notice keeps the original for its folded details; a key and a handler aren't text.
            return visit(
              (node.value as { expression?: unknown } | null)?.expression,
              /^(?:title|description|detail|aria-label|label|summary)$/.test(String((node.name as { name?: unknown }).name)),
            );
          case "JSXExpressionContainer":
            return visit(node.expression, true);
          case "VariableDeclarator":
            // A name given to it hides it from this test, so it is worded before; `original` keeps the server's own for the details.
            return visit(node.init, !/^(?:original|key)$/.test(String((node.id as { name?: unknown }).name)));
          case "Property":
            return visit(node.value, shown);
          case "ArrowFunctionExpression":
          case "FunctionExpression":
          case "FunctionDeclaration":
            return visit(node.body, (node.body as Found).type !== "BlockStatement" && shown);
          default:
            for (const [key, value] of Object.entries(node))
              if (key !== "type" && typeof value === "object") visit(value, node.type === "TemplateLiteral" ? shown : node.type.startsWith("JSX") || shown);
        }
      };
      visit(program, false);
    }
    expect(raw).toEqual([]);
  });

  it("writes no English sentence of its own outside the dictionaries", () => {
    /** Examples to type, names, and faults of our own code that no one but a developer meets. */
    const FINE = [/^&\w+;/, /^https?:/, /^useChart must|^useTheme must|^Text is too long for this QR|^copy failed$/];
    const ATTRIBUTES = new Set(["title", "label", "placeholder", "aria-label", "alt", "description", "detail", "summary", "help", "hint"]);
    const found: string[] = [];
    for (const { file, name } of files) {
      const { program, src } = parseFile(file);
      walk(program as never, src, (node, where) => {
        const say = (text: string) =>
          isSentence(text.replace(/\s+/g, " ")) &&
          !FINE.some((re) => re.test(text.trim())) &&
          found.push(`${name}:${lineOf(src, node.start)} ${text.replaceAll(SLOT, "{}").trim()}`);
        if (node.type === "JSXText") say(String(node.value));
        if (node.type === "JSXAttribute" && ATTRIBUTES.has(String((node.name as { name?: unknown }).name))) {
          const text = shapeOf(node.value) ?? shapeOf((node.value as { expression?: unknown } | null)?.expression);
          if (text) say(text);
        }
        const text = shapeOf(node);
        if (text && isSentence(text) && /^(?:toast|new \w*Error|set\w*Error|fail)\b/.test(where)) say(text);
        return undefined;
      });
    }
    expect(found).toEqual([]);
  });
});
