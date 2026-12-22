import fs from "node:fs";
import path from "node:path";
import { parseSync } from "vite";

/** Reads the sentences out of the server's source, so that a test can ask for a translation of each. */

export const SLOT = "\0";
export interface Sentence {
  file: string;
  line: number;
  /** The nearest call, constructor or property the literal stands in: "new HttpError#2", "bus.log#2", ".reason". */
  where: string;
  /** The text, with SLOT for each `${…}`. */
  shape: string;
}

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}
const isNode = (x: unknown): x is Node => typeof x === "object" && x !== null && typeof (x as Node).type === "string";

export function sourceFiles(dir: string, match = /\.tsx?$/): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? sourceFiles(full, match) : match.test(e.name) ? [full] : [];
  });
}

export function parseFile(file: string): { program: Node; src: string } {
  const src = fs.readFileSync(file, "utf8");
  return { program: parseSync(file, src).program as unknown as Node, src };
}

/** The text of a literal, a template or a "+" of them; null for anything else. */
export function shapeOf(node: unknown): string | null {
  if (!isNode(node)) return null;
  if (node.type === "Literal") return typeof node.value === "string" ? node.value : null;
  if (node.type === "TemplateLiteral") {
    const quasis = node.quasis as { value: { cooked: string } }[];
    return quasis.map((q, i) => q.value.cooked + (i < quasis.length - 1 ? SLOT : "")).join("");
  }
  if (node.type === "ParenthesizedExpression") return shapeOf(node.expression);
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const [left, right] = [shapeOf(node.left), shapeOf(node.right)];
    if (left === null && right === null) return null;
    return (left ?? SLOT) + (right ?? SLOT);
  }
  return null;
}

export const sameShape = (shape: string) => shape.replace(/\0+/g, SLOT).replace(/\{\w+\}/g, SLOT);

const SQL = /^\s*(?:SELECT|AND|CASE|ORDER BY|e\.\w+(?:,| =)) /;
/** Two words in a row: a sentence, not an identifier, a path or a key. */
export const isSentence = (shape: string) =>
  !SQL.test(shape) && /[a-z]{3}/.test(shape) && /[A-Za-z][a-z',]*[,:;]? \(?[A-Za-z][A-Za-z',]*/.test(shape.replaceAll(SLOT, "X"));

export const lineOf = (src: string, at: number): number => src.slice(0, at).split("\n").length;

/** Visits every node with the name of the place it stands in. A visitor that returns false keeps the walk out of the node. */
export function walk(root: Node, src: string, visit: (node: Node, where: string) => boolean | undefined, where = ""): void {
  const go = (x: unknown, at: string): void => {
    if (Array.isArray(x)) {
      for (const y of x) go(y, at);
      return;
    }
    if (!isNode(x) || visit(x, at) === false) return;
    if (x.type === "CallExpression" || x.type === "NewExpression") {
      const callee = x.callee as Node;
      go(callee, at);
      const name = (x.type === "NewExpression" ? "new " : "") + src.slice(callee.start, callee.end).replace(/\s+/g, "").slice(-60);
      for (const [i, a] of (x.arguments as unknown[]).entries()) go(a, `${name}#${i}`);
      return;
    }
    if (x.type === "Property" && isNode(x.key)) {
      go(x.value, `${at.split(" .")[0]} .${src.slice(x.key.start, x.key.end).replace(/"/g, "")}`);
      return;
    }
    if (x.type === "AssignmentExpression" && isNode(x.left)) {
      go(x.right, src.slice(x.left.start, x.left.end));
      return;
    }
    for (const [key, value] of Object.entries(x)) if (key !== "type" && typeof value === "object") go(value, at);
  };
  go(root, where);
}

export function sentencesOf(file: string, name: string): Sentence[] {
  const { program, src } = parseFile(file);
  const found: Sentence[] = [];
  walk(program, src, (node, where) => {
    if (/^(Import|ExportAll|TS(?!As|NonNull|Satisfies))/.test(node.type)) return false;
    // Compared, tested or looked up, not said.
    if (node.type === "BinaryExpression" && /^[=!]==?$/.test(String(node.operator))) return false;
    const shape = shapeOf(node);
    if (shape === null) return undefined;
    if (isSentence(shape)) found.push({ file: name, line: lineOf(src, node.start), where, shape });
    if (node.type === "BinaryExpression") {
      // Its parts are read above; only what stands in its slots is new.
      const slots = (n: unknown): Node[] =>
        !isNode(n)
          ? []
          : n.type === "BinaryExpression" && shapeOf(n) !== null
            ? [...slots(n.left), ...slots(n.right)]
            : n.type === "TemplateLiteral"
              ? (n.expressions as Node[])
              : shapeOf(n) === null
                ? [n]
                : [];
      for (const s of slots(node)) found.push(...inside(s, src, where, name));
      return false;
    }
    return undefined;
  });
  return found;
}

function inside(node: Node, src: string, where: string, name: string): Sentence[] {
  const found: Sentence[] = [];
  walk(
    node,
    src,
    (n, at) => {
      const shape = shapeOf(n);
      if (shape !== null && isSentence(shape)) found.push({ file: name, line: lineOf(src, n.start), where: at, shape });
      return undefined;
    },
    where,
  );
  return found;
}
