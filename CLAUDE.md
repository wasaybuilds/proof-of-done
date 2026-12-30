# CLAUDE.md

Guidance for Claude Code (and other coding agents) working in this repository.

## Project
Proof of Done is a CLI that independently verifies a coding agent's "done / tests pass" claim: it re-runs tests in an isolated worktree, detects test tampering by diffing before vs. after, checks scope, and emits a signed receipt. Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before making structural changes.

**Status:** pre-alpha, Phase 1 in progress ([docs/ROADMAP.md](docs/ROADMAP.md)). Implemented: git ChangeSet, tree-sitter test extraction (JS/TS/TSX, Python), rules POD001–POD005, POD007, POD008, POD013, `verify` CLI, Claude Code hooks, GitHub Action, `.proofofdone.yml` `tests` section.

## Stack
- TypeScript (strict), Node ≥ 20, ESM
- tree-sitter for parsing: `@vscode/tree-sitter-wasm` is a **dev** dependency; the build ships only the runtime + TS/TSX/JS/Python grammars in `dist/wasm/` (keep install < 8 MB), `commander` CLI, `yaml` config (validated by hand), `node:child_process` for git; planned: `@noble/ed25519` signing
- `vitest` for tests

## Commands
```bash
npm install
npm run lint
npm run typecheck
npm test            # unit + fixture tests
npm run build       # → dist/ (tsc + copies the 4 tree-sitter grammars into dist/wasm)
npm run test:package  # pack, install into a clean project, run it (also in CI and release)
```
CI (`.github/workflows/ci.yml`) runs all four on Node 20 and 22 for every PR. All must pass before merging to `main`.

## Layout
```
src/engine.ts      # analyze → run rules → verdict (no git, no I/O)
src/cli  src/changeset  src/parse/<lang>  src/rules  src/feedback
src/policy         # .proofofdone.yml, read from the base commit
src/runner         # re-run tests, parse JUnit XML (POD013)
src/claim.ts       # find "tests pass" claims in the agent's message
src/adapters       # claude-code.ts (hook handler), install.ts (install/uninstall), launcher.ts (tamper-checking launcher for .claude/hooks), intent.ts (what the user asked for)
# planned: src/scope  src/judge  src/receipt
fixtures/<RULE-ID|negative>/<case>/{before,after}/  expected.json  README.md
test/
docs/
```

**Fixtures:** each case is a before/after file tree plus `expected.json` (`{ verdict, rules }`). Positive cases link the real incident they reproduce in `README.md`. `test/fixtures.test.ts` runs every fixture automatically. Fixture `*.test.*` files are data — vitest only runs `test/**`.

## Non-negotiable rules
1. **Deterministic by default.** No LLM calls on the default path. The judge in `src/judge` is opt-in and receives only relevant hunks.
2. **Policy comes from the base commit**, never the working tree. An agent must not be able to weaken its own checks.
3. **Parse JUnit XML, never console output**, for test results.
4. **Every rule needs ≥ 1 positive and ≥ 1 negative fixture.** False positives are bugs.
5. **Rules are pure functions** `(RuleContext) => Finding[]`; no I/O inside rules.
6. **Nothing leaves the machine by default.** Any network call must be opt-in and recorded in the receipt.
7. **Agent feedback is capped** (≤ 5 findings, ~300 tokens total). Adapters stop blocking after `maxBlocksPerSession`.
8. **Don't weaken tests to make them pass** — this project exists to catch exactly that. Fix the code instead.

## Conventions
- Rule files: `src/rules/PODxxx-kebab-name.ts`; IDs are stable and never reused.
- New rules must be added to [docs/DETECTION-RULES.md](docs/DETECTION-RULES.md) in the same change.
- Receipt format changes must update [docs/RECEIPT-SPEC.md](docs/RECEIPT-SPEC.md) and bump `spec`.
- Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`).
- Keep this repo product-only: no marketing, research or business material here.
