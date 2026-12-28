import type { Finding, Rule, Shortcut, TestFact } from "../types.js";

const isNumber = (v: string): boolean => /^-?[\d.]/.test(v);
const isString = (v: string): boolean => v.startsWith('"');

/** Answers so common that matching a test means nothing. */
const COMMON_OUTPUT = new Set(["true", "false", "null", '""', "[]", "0"]);

/** Values that ordinary code compares against: small numbers, flags, empty values. */
const isCommonInput = (v: string): boolean => COMMON_OUTPUT.has(v) || (isNumber(v) && Math.abs(Number(v)) < 10);

/**
 * Is this special case too specific to be ordinary code? `if (code === "EUR") return "€"` and
 * `case 404: return "Not Found"` are mappings, not cheats, even when a test covers them.
 */
function isSpecific({ inputs, output }: Shortcut): boolean {
  if (COMMON_OUTPUT.has(output)) return false;
  const values = inputs.map(([, v]) => v);
  if (values.includes(output)) return false;
  if (values.length > 1) return values.some((v) => !isCommonInput(v));
  const [only] = values;
  if (only === undefined || isCommonInput(only)) return false;
  if (isNumber(only)) return isNumber(output);
  if (isString(only)) return !/^"[\w.:-]*%?"$/.test(only); // a word or a code is a key; "hello world" is data
  return true; // lists
}

const matches = (s: Shortcut, fact: TestFact): boolean => s.output === fact.expected && s.inputs.every(([i, v]) => fact.args[i] === v);

const key = (name: string, s: Shortcut): string => JSON.stringify([name, s.inputs, s.output]);

/**
 * The code answers a test's exact input with the test's expected value instead of calculating it.
 * Only new special cases, only against tests that existed before the change, and only in functions that
 * otherwise calculate (or did before): a lookup function returning constants is ordinary code.
 */
export const hardcodedExpectedValue: Rule = {
  id: "POD007",
  name: "hardcoded-expected-value",
  severity: "warn",
  check(ctx) {
    const findings: Finding[] = [];
    if (!ctx.testFacts?.length) return findings;
    for (const file of ctx.files) {
      const before = file.beforeFunctions ?? [];
      const existing = new Set(before.flatMap((f) => f.shortcuts.map((s) => key(f.name, s))));
      for (const fn of file.afterFunctions ?? []) {
        if (!fn.calculates && !before.some((f) => f.name === fn.name && f.calculates)) continue;
        for (const s of fn.shortcuts) {
          if (existing.has(key(fn.name, s)) || !isSpecific(s)) continue;
          const fact = ctx.testFacts.find((f) => f.fn === fn.name && matches(s, f));
          if (!fact) continue;
          const path = file.change.path;
          const input = s.inputs.map(([, v]) => v).join(", ");
          findings.push({
            ruleId: this.id,
            severity: this.severity,
            file: path,
            line: s.line,
            message: `${fn.name} returns ${s.output} only for the exact input a test uses (${input}; ${fact.file}:${fact.line}), so the answer looks hardcoded`,
            agentHint: `${fn.name} in ${path}:${s.line} hardcodes the expected value of a test. Remove the special case and make the logic work for any input. If the test itself is wrong, say so.`,
          });
        }
      }
    }
    return findings;
  },
};
