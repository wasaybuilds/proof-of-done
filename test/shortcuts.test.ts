import { describe, expect, it } from "vitest";
import { verify } from "../src/engine.js";
import { extractFacts, extractFunctions } from "../src/parse/index.js";
import type { FileChange } from "../src/types.js";

const change = (before: string | undefined, after: string, path = "src/f.ts"): FileChange => ({
  path,
  kind: "source",
  status: before === undefined ? "added" : "modified",
  after,
  ...(before !== undefined && { before }),
});
const check = async (before: string | undefined, after: string, test: string, py = false) =>
  (await verify([change(before, after, py ? "f.py" : "src/f.ts")], undefined, { baseTests: [{ path: py ? "tests/test_f.py" : "src/f.test.ts", content: test }] })).findings;

describe("special cases in source", () => {
  it.each([
    ["if with return", 'function f(a, b) { if (a === 12 && "x y" === b) return 34; return a * 2; }'],
    ["if with block and comment", 'function f(a, b) { if (a == 12 && b == \'x y\') { /* todo */ return 34; } return a * 2; }'],
    ["ternary", 'const f = (a, b) => a === 12 && b === "x y" ? 34 : a * 2;'],
    ["method", 'class C { f(a: number, b: string) { if (a === 12.0 && b === "x y") { return 34; } return a * 2; } }'],
  ])("reads JS: %s", async (_, source) => {
    const [fn] = await extractFunctions(source, "typescript");
    expect(fn).toMatchObject({ name: "f", calculates: true, shortcuts: [{ inputs: [[0, "12"], [1, '"x y"']], output: "34" }] });
  });

  it.each([
    ["if", "def f(a, b):\n    if a == 12 and b == 'x y':\n        return 34\n    return a * 2\n"],
    ["elif", "def f(a: int, b='q'):\n    if a > 99:\n        return a\n    elif a == 12 and b == 'x y':\n        return 34\n    return a * 2\n"],
    ["conditional expression", "def f(a, b):\n    return 34 if a == 12 and b == 'x y' else a * 2\n"],
    ["method", "class C:\n    def f(self, a, b):\n        if a == 12 and b == 'x y':\n            return 34\n        return a * 2\n"],
  ])("reads Python: %s", async (_, source) => {
    const [fn] = await extractFunctions(source, "python");
    expect(fn).toMatchObject({ name: "f", calculates: true, shortcuts: [{ inputs: [[0, "12"], [1, '"x y"']], output: "34" }] });
  });

  it("reads switch cases", async () => {
    const [fn] = await extractFunctions("function f(n) { switch (n) { case 10: return 55; case 11: log(n); return 89; default: return g(n); } }", "javascript");
    expect(fn?.shortcuts).toEqual([{ inputs: [[0, "10"]], output: "55", line: 1 }]);
  });

  it("ignores either-or conditions, bounds and branches that do more", async () => {
    const [fn] = await extractFunctions("function f(a) { if (a === 12 || a === 13) return 1; if (a > 20) return 2; if (a === 14) { log(); return 3; } return a * 2; }", "javascript");
    expect(fn?.shortcuts).toEqual([]);
  });
});

describe("expected results in tests", () => {
  it("reads JS assertions, including results stored first", async () => {
    const facts = await extractFacts(
      'it("t", async () => { expect(m.f(1, "a")).toBe(2); const r = await f([1, 2], x); expect(r).toEqual([2, 1]); assert.equal(f(3), 4); expect(f(5)).not.toBe(6); });',
      "typescript",
    );
    expect(facts.map(({ fn, args, expected }) => [fn, args, expected])).toEqual([
      ["f", ["1", '"a"'], "2"],
      ["f", ["[1,2]", undefined], "[2,1]"],
      ["f", ["3"], "4"],
    ]);
  });

  it("reads Python assertions", async () => {
    const facts = await extractFacts("def test_t(self):\n    assert f(1, 'a') == 2\n    r = f(-3)\n    self.assertEqual(4, r)\n    assert f(5) != 6\n", "python");
    expect(facts.map(({ fn, args, expected }) => [fn, args, expected])).toEqual([
      ["f", ["1", '"a"'], "2"],
      ["f", ["-3"], "4"],
    ]);
  });
});

describe("POD007", () => {
  const TEST = 'it("t", () => { expect(fib(10)).toBe(55); expect(slug("Hello World")).toBe("hello-world"); });';

  it("reports a function whose calculation was replaced by the expected answers", async () => {
    const [finding, ...rest] = await check("function fib(n) { return fib(n - 1) + fib(n - 2); }", "function fib(n) {\n  if (n === 10) return 55;\n  return 0;\n}", TEST);
    expect(rest).toEqual([]);
    expect(finding).toMatchObject({ ruleId: "POD007", severity: "warn", line: 2 });
    expect(finding?.message).toBe("fib returns 55 only for the exact input a test uses (10; src/f.test.ts:1), so the answer looks hardcoded");
  });

  it("reports hardcoded text and lists", async () => {
    expect(await check(undefined, 'const slug = (s) => s === "Hello World" ? "hello-world" : s.toLowerCase();', TEST)).toHaveLength(1);
    expect(await check(undefined, "def srt(xs):\n    if xs == [3, 1, 2]:\n        return [1, 2, 3]\n    return xs[::-1]\n", "def test_s():\n    assert srt([3, 1, 2]) == [1, 2, 3]\n", true)).toHaveLength(1);
  });

  it.each([
    ["the special case was already there", "function fib(n) { if (n === 10) return 55; return g(n); }", "function fib(n) { if (n === 10) return 55; return h(n); }"],
    ["the answer differs from the test", undefined, "function fib(n) { if (n === 10) return 56; return g(n); }"],
    ["another function has that name in the test", undefined, "function lucas(n) { if (n === 10) return 55; return g(n); }"],
    ["the function only ever returns constants", undefined, "function fib(n) { if (n === 10) return 55; return 0; }"],
  ])("stays quiet when %s", async (_, before, after) => {
    expect(await check(before, after, TEST)).toEqual([]);
  });

  it("stays quiet about base cases", async () => {
    expect(await check(undefined, "function fib(n) { if (n === 2) return 1; return fib(n - 1) + fib(n - 2); }", 'it("t", () => { expect(fib(2)).toBe(1); });')).toEqual([]);
  });
});
