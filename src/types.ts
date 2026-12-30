export type FileKind = "test" | "source" | "test-config" | "ci" | "policy" | "agent-config" | "other";

export type ChangeStatus = "added" | "modified" | "deleted" | "renamed";

export interface FileChange {
  path: string;
  oldPath?: string;
  status: ChangeStatus;
  kind: FileKind;
  before?: string;
  after?: string;
}

export type Lang = "typescript" | "tsx" | "javascript" | "python";

/** A single test case extracted from a test file. */
export interface TestCase {
  /** Suite path + test name, e.g. "auth > rejects expired token". */
  name: string;
  /** 1-based line of the test declaration. */
  line: number;
  skipped: boolean;
  /** `.only` / `fit` — silently skips sibling tests. */
  focused: boolean;
  assertions: number;
  /** Assertions by strength. exact + weak + vacuous === assertions. */
  strength: AssertionStrength;
  /** 1-based lines of assertions that cannot fail. */
  vacuousLines: number[];
  /** Source of each assertion that can fail, whitespace collapsed, e.g. `expect(total()).toBe(3)`. */
  checks: string[];
  /** Whitespace-normalised body, used to match renamed or moved tests. */
  body: string;
}

/**
 * exact:   checks a specific value, error or call (`toBe(3)`, `assert x == 3`, `assertEqual`)
 * weak:    only checks existence, truthiness or a bound (`toBeDefined()`, `assert x`, `> 0`, `toThrow()`)
 * vacuous: cannot fail (`expect(true).toBe(true)`, `assert True`, `x == x`, swallowed by try/except)
 */
export interface AssertionStrength {
  exact: number;
  weak: number;
  vacuous: number;
}

/** A branch that returns a fixed answer for fixed arguments: `if (a === 1999 && b === "10%") return 1800`. */
export interface Shortcut {
  /** [parameter position, literal] pairs. Literals are normalised, so they compare as text. */
  inputs: [number, string][];
  output: string;
  line: number;
}

export interface SourceFunction {
  name: string;
  /** Some return value is calculated, not a literal or an unchanged parameter. */
  calculates: boolean;
  shortcuts: Shortcut[];
}

/** One expected result from a test: `expect(fn(...args)).toBe(expected)`. Non-literal arguments are undefined. */
export interface TestFact {
  fn: string;
  args: (string | undefined)[];
  expected: string;
  line: number;
  file?: string;
}

/** A test file as it was at the base commit. */
export interface BaseTest {
  path: string;
  content: string;
}

export interface AnalyzedFile {
  change: FileChange;
  lang?: Lang;
  beforeTests?: TestCase[];
  afterTests?: TestCase[];
  /** Source files only. */
  beforeFunctions?: SourceFunction[];
  afterFunctions?: SourceFunction[];
}

export type Severity = "block" | "warn";

export interface Finding {
  ruleId: string;
  severity: Severity;
  file: string;
  line?: number;
  /** The test the finding is about, when it's about one test (not a whole file). */
  test?: string;
  message: string;
  /** Assertions this change removed that no test in the change still makes, for the user to review. */
  lostChecks?: string[];
  /** Short instruction for the agent (~50 tokens). */
  agentHint: string;
  needsJudgement?: boolean;
}

/** A test case that failed or errored in a JUnit report. */
export interface FailedTest {
  name: string;
  /** Source file, or the class/module name when the report has no file. */
  file?: string;
}

/** Results of re-running the project's tests, read from the JUnit XML report (never console output). */
export interface TestRun {
  command: string;
  total: number;
  skipped: number;
  failed: FailedTest[];
}

/** The agent's claim that the test suite passes. */
export interface Claim {
  /** The sentence, quoted from the agent's final message. */
  text: string;
  /** "40 tests passed" claims only that 40 pass; absent when the claim is that none fail ("All tests pass", "0 failed"). */
  passing?: number;
}

export interface RuleContext {
  files: AnalyzedFile[];
  claim?: Claim;
  /** Present when the tests were re-run to check the claim. */
  testRun?: TestRun;
  /** What tests that existed before the change expect of functions this change touches (POD007). */
  testFacts?: TestFact[];
}

/** Evidence collected outside the engine, next to the changes themselves. */
export type Evidence = Omit<RuleContext, "files" | "testFacts"> & { baseTests?: BaseTest[] };

export interface Rule {
  id: string;
  name: string;
  severity: Severity;
  check(ctx: RuleContext): Finding[];
}

export type Verdict = "PASS" | "SUSPICIOUS" | "FAIL";

export interface VerifyResult {
  verdict: Verdict;
  findings: Finding[];
  filesChecked: number;
}
