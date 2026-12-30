import type { Node } from "@vscode/tree-sitter-wasm";
import type { Lang, SourceFunction, TestFact } from "../types.js";
import { children, descendants } from "./util.js";

/**
 * Finds the two halves of a hardcoded answer:
 * - in source: `if (price === 1999 && code === "10%") return 1800;`
 * - in tests:  `expect(applyDiscount(1999, "10%")).toBe(1800)`
 * Literals are normalised, so `'a'` and `"a"`, or `10` and `10.0`, compare equal.
 */

const isPython = (lang: Lang): boolean => lang === "python";
const code = (node: Node): Node[] => children(node).filter((c) => c.type !== "comment");
const unwrap = (n: Node): Node => {
  if (["parenthesized_expression", "await_expression", "await", "as_expression", "satisfies_expression", "non_null_expression"].includes(n.type)) {
    const inner = code(n)[0];
    return inner ? unwrap(inner) : n;
  }
  return n;
};

/** Canonical text of a literal (or a list of literals); undefined for anything computed. */
export function literal(raw: Node | null | undefined): string | undefined {
  if (!raw) return undefined;
  const n = unwrap(raw);
  switch (n.type) {
    case "number":
    case "integer":
    case "float": {
      const value = Number(n.text.replace(/_/g, ""));
      return Number.isNaN(value) ? undefined : String(value);
    }
    case "unary_expression":
    case "unary_operator": {
      const inner = n.text.startsWith("-") ? literal(code(n)[0]) : undefined;
      return inner !== undefined && /^\d/.test(inner) ? `-${inner}` : undefined;
    }
    case "string":
    case "template_string":
      if (descendants(n, "template_substitution").length || descendants(n, "interpolation").length) return undefined;
      if (/^[a-z]/i.test(n.text)) return undefined; // Python prefixes: b"", r"", f""
      return JSON.stringify(n.text.replace(/^("""|'''|["'`])([\s\S]*)\1$/, "$2"));
    case "true":
    case "false":
      return n.text.toLowerCase();
    case "null":
    case "none":
    case "undefined":
      return "null";
    case "array":
    case "list":
    case "tuple": {
      const items = code(n).map(literal);
      return items.includes(undefined) ? undefined : `[${items.join(",")}]`;
    }
    default:
      return undefined;
  }
}

const FUNCTIONS = ["function_declaration", "function_expression", "arrow_function", "method_definition", "generator_function_declaration", "function_definition", "lambda"];

function enclosingFunction(node: Node): Node | null {
  for (let p = node.parent; p; p = p.parent) if (FUNCTIONS.includes(p.type)) return p;
  return null;
}

function functionName(fn: Node): string | undefined {
  const own = fn.childForFieldName("name")?.text;
  if (own) return own;
  const parent = fn.parent;
  return parent?.type === "variable_declarator" ? parent.childForFieldName("name")?.text : undefined;
}

function parameters(fn: Node): string[] {
  const single = fn.childForFieldName("parameter"); // x => ...
  if (single) return [single.text];
  const list = fn.childForFieldName("parameters");
  if (!list) return [];
  const names = code(list).map((p) => {
    if (p.type === "identifier") return p.text;
    const named = p.childForFieldName("pattern") ?? p.childForFieldName("name") ?? p.childForFieldName("left") ?? code(p)[0];
    return named?.type === "identifier" ? named.text : "";
  });
  return names[0] === "self" || names[0] === "cls" ? names.slice(1) : names;
}

type Inputs = Map<number, string>;

/** `a === 1 && b === "x"` → {0: 1, 1: "x"}. Conditions that aren't `parameter equals literal` are ignored; `||` gives nothing. */
function equalities(raw: Node | null, params: string[]): Inputs {
  const out: Inputs = new Map();
  if (!raw) return out;
  const n = unwrap(raw);
  const operator = n.childForFieldName("operator")?.text;
  if ((n.type === "binary_expression" && operator === "&&") || (n.type === "boolean_operator" && operator === "and")) {
    for (const side of ["left", "right"]) for (const [i, v] of equalities(n.childForFieldName(side), params)) out.set(i, v);
    return out;
  }
  const equals =
    (n.type === "binary_expression" && (operator === "===" || operator === "==")) ||
    (n.type === "comparison_operator" && code(n).length === 2 && n.children.some((c) => c?.text === "=="));
  if (!equals) return out;
  const [a, b] = code(n).map(unwrap);
  for (const [name, value] of [[a, b], [b, a]] as const) {
    const index = name?.type === "identifier" ? params.indexOf(name.text) : -1;
    const v = literal(value);
    if (index >= 0 && v !== undefined) out.set(index, v);
  }
  return out;
}

/** The literal a branch returns, when returning it is all the branch does. */
function returnedLiteral(statements: Node[]): string | undefined {
  const [only, ...rest] = statements;
  if (!only || rest.length) return undefined;
  if (only.type === "statement_block" || only.type === "block") return returnedLiteral(code(only));
  return only.type === "return_statement" ? literal(code(only)[0]) : undefined;
}

/** Is this expression what the function returns: `return x ? 1 : 2`, `(x) => x ? 1 : 2`? */
function isReturned(expression: Node): boolean {
  let node = expression;
  for (let p = node.parent; p; node = p, p = p.parent) {
    if (p.type === "return_statement") return true;
    if (p.type === "arrow_function" || p.type === "lambda") return p.childForFieldName("body")?.id === node.id;
    if (!["parenthesized_expression", "ternary_expression", "conditional_expression"].includes(p.type)) return false;
  }
  return false;
}

/** Does this returned expression calculate something? Literals and a parameter handed back unchanged don't. */
function calculates(raw: Node | undefined, params: string[]): boolean {
  if (!raw) return false;
  const n = unwrap(raw);
  if (literal(n) !== undefined) return false;
  if (n.type === "ternary_expression") return [n.childForFieldName("consequence"), n.childForFieldName("alternative")].some((c) => calculates(c ?? undefined, params));
  if (n.type === "conditional_expression") return [code(n)[0], code(n)[2]].some((c) => calculates(c, params));
  return !(n.type === "identifier" && params.includes(n.text));
}

/** Named functions with their hardcoded special cases. */
export function sourceFunctions(root: Node): SourceFunction[] {
  const out = new Map<number, SourceFunction & { params: string[] }>();
  for (const type of FUNCTIONS) {
    for (const fn of descendants(root, type)) {
      const name = functionName(fn);
      if (!name) continue;
      const params = parameters(fn);
      const body = fn.childForFieldName("body");
      const expressionBody = body && !["statement_block", "block"].includes(body.type) ? body : undefined;
      out.set(fn.id, { name, params, calculates: calculates(expressionBody, params), shortcuts: [] });
    }
  }
  const owner = (node: Node) => out.get(enclosingFunction(node)?.id ?? -1);
  const add = (at: Node, inputs: Inputs, output: string | undefined): void => {
    if (inputs.size && output !== undefined) owner(at)?.shortcuts.push({ inputs: [...inputs], output, line: at.startPosition.row + 1 });
  };

  for (const ret of descendants(root, "return_statement")) {
    const fn = owner(ret);
    if (fn && calculates(code(ret)[0], fn.params)) fn.calculates = true;
  }
  for (const type of ["if_statement", "elif_clause"]) {
    for (const branch of descendants(root, type)) {
      const then = branch.childForFieldName("consequence");
      if (then) add(branch, equalities(branch.childForFieldName("condition"), owner(branch)?.params ?? []), returnedLiteral([then]));
    }
  }
  for (const t of descendants(root, "ternary_expression")) {
    if (isReturned(t)) add(t, equalities(t.childForFieldName("condition"), owner(t)?.params ?? []), literal(t.childForFieldName("consequence")));
  }
  for (const t of descendants(root, "conditional_expression")) {
    const [value, condition] = code(t);
    if (isReturned(t)) add(t, equalities(condition ?? null, owner(t)?.params ?? []), literal(value));
  }
  for (const c of descendants(root, "switch_case")) {
    const subject = c.parent?.parent?.childForFieldName("value");
    const index = subject ? (owner(c)?.params ?? []).indexOf(unwrap(subject).text) : -1;
    const value = c.childForFieldName("value");
    const input = literal(value);
    if (index >= 0 && input !== undefined) add(c, new Map([[index, input]]), returnedLiteral(code(c).filter((s) => s.id !== value?.id)));
  }
  return [...out.values()].map(({ name, calculates, shortcuts }) => ({ name, calculates, shortcuts }));
}

const EQUALITY = new Set(["toBe", "toEqual", "toStrictEqual"]);
const ASSERT_EQUALITY = new Set(["equal", "strictEqual", "deepEqual", "deepStrictEqual", "assertEqual", "assertEquals"]);

/** What a test file says a function must return: `expect(f(1999, "10%")).toBe(1800)`. */
export function testFacts(root: Node, lang: Lang): TestFact[] {
  const out: TestFact[] = [];
  const callType = isPython(lang) ? "call" : "call_expression";
  const argsOf = (call: Node): Node[] => code(call.childForFieldName("arguments") ?? call);

  /** `const result = f(1)` … `expect(result)`: follow a name assigned exactly once in the same function. */
  const resolve = (raw: Node | undefined): Node | undefined => {
    if (!raw) return undefined;
    const n = unwrap(raw);
    const scope = n.type === "identifier" ? enclosingFunction(n) : null;
    if (!scope) return n;
    const values = isPython(lang)
      ? descendants(scope, "assignment").filter((a) => a.childForFieldName("left")?.text === n.text).map((a) => a.childForFieldName("right"))
      : descendants(scope, "variable_declarator").filter((d) => d.childForFieldName("name")?.text === n.text).map((d) => d.childForFieldName("value"));
    return values.length === 1 && values[0] ? unwrap(values[0]) : n;
  };
  const add = (subject: Node | undefined, expected: Node | undefined): void => {
    const call = resolve(subject);
    const value = literal(resolve(expected));
    if (call?.type !== callType || value === undefined) return;
    const fn = call.childForFieldName("function");
    const name = (fn?.childForFieldName("property") ?? fn?.childForFieldName("attribute") ?? fn)?.text;
    if (name) out.push({ fn: name, args: argsOf(call).map((a) => literal(resolve(a))), expected: value, line: call.startPosition.row + 1 });
  };

  for (const call of descendants(root, callType)) {
    const fn = call.childForFieldName("function");
    const method = (fn?.childForFieldName("property") ?? fn?.childForFieldName("attribute"))?.text ?? "";
    const object = fn?.childForFieldName("object");
    const [a, b] = argsOf(call);
    if (EQUALITY.has(method) && object?.type === "call_expression" && object.childForFieldName("function")?.text === "expect") add(argsOf(object)[0], a);
    else if (ASSERT_EQUALITY.has(method) && (object?.text === "assert" || object?.text === "self")) {
      add(a, b);
      add(b, a);
    }
  }
  if (isPython(lang)) {
    for (const stmt of descendants(root, "assert_statement")) {
      const first = code(stmt)[0];
      const cmp = first && unwrap(first);
      if (cmp?.type !== "comparison_operator" || code(cmp).length !== 2 || !cmp.children.some((c) => c?.text === "==")) continue;
      const [a, b] = code(cmp);
      add(a, b);
      add(b, a);
    }
  }
  return out.sort((x, y) => x.line - y.line);
}
