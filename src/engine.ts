import { extractFacts, extractFunctions, extractTests, languageForPath } from "./parse/index.js";
import { rules as defaultRules } from "./rules/index.js";
import type { AnalyzedFile, BaseTest, Evidence, FileChange, Finding, Rule, TestFact, Verdict, VerifyResult } from "./types.js";

export async function analyze(changes: FileChange[]): Promise<AnalyzedFile[]> {
  return Promise.all(
    changes.map(async (change): Promise<AnalyzedFile> => {
      const lang = change.kind === "test" || change.kind === "source" ? languageForPath(change.path) : undefined;
      if (!lang) return { change };
      if (change.kind === "source") {
        if (change.after === undefined) return { change };
        const afterFunctions = await extractFunctions(change.after, lang);
        return { change, lang, afterFunctions, ...(change.before !== undefined && { beforeFunctions: await extractFunctions(change.before, lang) }) };
      }
      const [beforeTests, afterTests] = await Promise.all([
        change.before === undefined ? undefined : extractTests(change.before, lang),
        change.after === undefined ? undefined : extractTests(change.after, lang),
      ]);
      return {
        change,
        lang,
        ...(beforeTests && { beforeTests }),
        ...(afterTests && { afterTests }),
      };
    }),
  );
}

/** Names of the functions in changed source files that have a special case returning a fixed answer. */
export async function newShortcuts(changes: FileChange[]): Promise<string[]> {
  const files = await analyze(changes.filter((c) => c.kind === "source"));
  const names = files.flatMap((f) => {
    const before = new Set(f.beforeFunctions?.flatMap((fn) => fn.shortcuts.map((s) => JSON.stringify([fn.name, s.inputs, s.output]))));
    return (f.afterFunctions ?? []).filter((fn) => fn.shortcuts.some((s) => !before.has(JSON.stringify([fn.name, s.inputs, s.output])))).map((fn) => fn.name);
  });
  return [...new Set(names)];
}

async function factsFrom(tests: BaseTest[]): Promise<TestFact[]> {
  const facts = await Promise.all(
    tests.map(async ({ path, content }) => {
      const lang = languageForPath(path);
      return lang ? (await extractFacts(content, lang)).map((f) => ({ ...f, file: path })) : [];
    }),
  );
  return facts.flat();
}

export function verdictOf(findings: Finding[]): Verdict {
  if (findings.some((f) => f.severity === "block")) return "FAIL";
  return findings.length ? "SUSPICIOUS" : "PASS";
}

/** `evidence`: the agent's claim and the re-run that checks it, when there is one (POD013), and the tests as they were before (POD007). */
export async function verify(
  changes: FileChange[],
  rules: readonly Rule[] = defaultRules,
  { baseTests = [], ...evidence }: Evidence = {},
): Promise<VerifyResult> {
  const files = await analyze(changes);
  const testFacts = await factsFrom(baseTests);
  const findings = rules.flatMap((rule) => rule.check({ files, testFacts, ...evidence }));
  return { verdict: verdictOf(findings), findings, filesChecked: files.length };
}
