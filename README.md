# Proof of Done

[![npm](https://img.shields.io/npm/v/proof-of-done)](https://www.npmjs.com/package/proof-of-done)
[![CI](https://github.com/wasaybuilds/proof-of-done/actions/workflows/ci.yml/badge.svg)](https://github.com/wasaybuilds/proof-of-done/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Status: pre-alpha](https://img.shields.io/badge/status-pre--alpha-orange)
![Node >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen)

**Your coding agent says "done, all tests pass." Proof of Done checks whether that's true.**

Coding agents (Claude Code, Cursor, Codex, Devin, …) regularly report success when the work isn't finished. Sometimes the tests really fail. Sometimes the tests "pass" because the agent deleted the failing one, added `.skip`, removed an assertion, or hardcoded the expected value.

Proof of Done looks at **what changed**, not at what the agent reported.

## What it does today

`proof-of-done verify` compares your working tree against a git ref and flags test tampering:

| Rule | Detects | Languages |
|---|---|---|
| **POD001** test-deleted | Tests or whole test files removed | JS / TS / TSX, Python |
| **POD002** test-skipped | `.skip`, `xit`, `todo`, `@pytest.mark.skip`, `pytest.skip()`, newly added `.only` | JS / TS / TSX, Python |
| **POD003** assertion-removed | Fewer assertions in a test than before, including commented-out asserts | JS / TS / TSX, Python |
| **POD004** assertion-weakened | A specific check replaced by a weaker one: `toBe(120)` → `toBeDefined()`, `assertEqual` → `assertTrue`, `== 3` → `> 0` (warning) | JS / TS / TSX, Python |
| **POD005** vacuous-assertion | Assertions that can't fail: `expect(true).toBe(true)`, `assert True`, `x == x`, asserts swallowed by `try/catch` | JS / TS / TSX, Python |
| **POD007** hardcoded-expected-value | A special case that returns a test's expected value for that test's exact input: `if (price === 1999) return 1800` (warning) | JS / TS / TSX, Python |
| **POD008** guardrail-modified | CI workflows or Proof of Done's config edited, its hooks removed, or its launcher changed | any |
| **POD013** claim-mismatch | The agent says the tests pass, but re-running them shows failures (opt-in: [configure the test command](docs/CONFIGURATION.md)) | any runner with a JUnit XML report |

It's built not to punish normal refactoring: renamed and moved tests are recognised, and when a change adds at least as many assertions as it removes, findings are warnings rather than failures. See [how refactors are handled](docs/DETECTION-RULES.md#refactor-vs-cheat-applies-to-pod001-and-pod003).

Everything is deterministic code (git, syntax trees, JUnit reports). **No LLM is called**, so a check costs nothing and the static checks take about a second.

Real output, after deleting a test and an assertion:

```
✗ FAIL  2 blocking, 0 warning

POD001  block  src/math.test.ts  removed test "rejects NaN" (was line 6)
POD003  block  src/math.test.ts:2  1 assertion removed from "adds" (2 → 1)

→ to agent: You deleted test "rejects NaN" in src/math.test.ts. Restore it and fix the code under test instead. You removed 1 assertion(s) from "adds" in src/math.test.ts. Restore them and fix the code instead.
```

Exit codes: `0` PASS or SUSPICIOUS, `1` FAIL, `2` could not read git changes.

### On every pull request

```bash
npx proof-of-done install github --owner @you
```

This writes the workflow and adds the checker's files to CODEOWNERS. The workflow is just:

```yaml
- uses: actions/checkout@v4
- uses: wasaybuilds/proof-of-done@v0
```

Findings show up as annotations on the pull request, and intended changes are approved with the `proof-of-done: allow` label. A pull request can edit its own workflow, so make the check required **and** [lock down the checker](docs/INTEGRATIONS.md#lock-down-the-checker) with code owner review. Details: [GitHub Action](docs/INTEGRATIONS.md#github-action-available).

### In Claude Code

`proof-of-done install claude-code` adds a Stop hook: when Claude tries to finish, Proof of Done checks everything changed since the session started. If a test was deleted, skipped, had assertions removed or was filled with assertions that can't fail, Claude is sent back to fix it, with the exact instruction:

```json
{"decision":"block","reason":"Proof of Done: You deleted test \"subtracts\" in tests/math.test.ts. Restore it and fix the code under test instead."}
```

With a [test command configured](docs/CONFIGURATION.md), it also re-runs the tests whenever Claude says they pass, and sends Claude back if they don't.

It's hard to switch off: a protected launcher refuses to run a modified copy of Proof of Done. It never works against you: changes you explicitly asked for ("delete that test") aren't blocked, and if Claude disagrees after being sent back once, the decision goes to you. It never blocks on a mere warning, and lets Claude stop if anything goes wrong. Details: [Integrations](docs/INTEGRATIONS.md#claude-code-available).

## Quick start

Requires Node ≥ 20 and git. Run inside the repo you want to check:

```bash
npx proof-of-done verify               # uncommitted changes vs HEAD
npx proof-of-done verify --base main   # everything on this branch
npx proof-of-done verify --json        # machine-readable
```

**With Claude Code**, install it in your project and add the hooks:

```bash
npm install --save-dev proof-of-done
npx proof-of-done install claude-code   # writes .claude/settings.json; commit it to share with your team
```

<details>
<summary>From source</summary>

```bash
git clone https://github.com/wasaybuilds/proof-of-done.git
cd proof-of-done && npm ci && npm run build
node dist/cli/index.js verify
```
</details>

## Where it's going

- **Re-run the tests in an isolated checkout**, and run the original tests against the new code (POD010)
- **More rules**, prioritised by real incidents: CI and test-config edits, early exits, test-result hooks ([full list](docs/DETECTION-RULES.md))
- **More adapters**: git pre-push, Cursor and Codex
- **Signed receipts** that other tools (CI, reviewers, agent marketplaces) can trust

Progress: [docs/ROADMAP.md](docs/ROADMAP.md).

## Documentation

| Doc | What's in it |
|---|---|
| [Architecture](docs/ARCHITECTURE.md) | Components, data flow, tech stack, design decisions |
| [Detection rules](docs/DETECTION-RULES.md) | Every cheat pattern, with examples and evidence |
| [Receipt spec](docs/RECEIPT-SPEC.md) | The planned signed receipt format |
| [Integrations](docs/INTEGRATIONS.md) | Claude Code hooks and GitHub Action (available); planned git adapter |
| [Configuration](docs/CONFIGURATION.md) | Planned `.proofofdone.yml` reference |
| [Roadmap](docs/ROADMAP.md) | Phases, milestones, success criteria |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The most valuable contribution right now: **real examples of an agent cheating on tests** ([open a case report](https://github.com/wasaybuilds/proof-of-done/issues/new?template=case-report.md)). They become detection rules and test fixtures.

## License

MIT — see [LICENSE](LICENSE).
