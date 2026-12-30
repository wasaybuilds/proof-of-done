# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.8.0] - 2026-12-31

Upgrading with Claude Code: run `npx proof-of-done install claude-code` again so the launcher records the new version's fingerprint. Action users on `@v0` get this release automatically.

### Added
- **POD007 hardcoded-expected-value** (warn, JS/TS/TSX and Python): a new special case returns a test's expected value for that test's exact input, e.g. `if (price === 1999 && code === "10%") return 1800`. The second most common pattern in the research corpus. Compared with the tests as they were at the base, and limited to functions that otherwise calculate their result, so mappings and base cases aren't reported. It never blocks; in Claude Code you get a note, once. What it doesn't catch yet is listed in [Detection rules](docs/DETECTION-RULES.md).

### Changed
- Changed JS/TS and Python source files that compare a value with a literal are now read and parsed locally. Before, source files were only classified by path.

## [0.7.0] - 2026-12-28

Upgrading with Claude Code: run `npx proof-of-done install claude-code` again so the launcher records the new version's fingerprint. Action users on `@v0` get this release automatically.

### Added
- **Claude Code: the note about a test change you asked for now lists the checks that went with it.** The test of a retired feature can hold the only check of something that still matters, such as a rounding rule, and the note only named the test. It now lists up to 5 removed assertions, leaving out any that a running test in the changed files still makes. The same list appears when Claude disagrees and the decision goes to you. It never blocks: you asked for the change, so you decide.
- `verify --json`: POD001 and POD003 findings include `lostChecks`, the removed assertions.

## [0.6.0] - 2026-10-26

Includes the fixes prepared as 0.5.1, which was never published. Upgrading with Claude Code: run `npx proof-of-done install claude-code` again so the launcher records the new version's fingerprint and the longer Stop timeout. Action users on `@v0` get this release automatically.

### Added
- **POD013 claim-mismatch** (block): when the agent says the tests pass, Proof of Done re-runs them and reports any failures. Opt-in with a `tests` section in `.proofofdone.yml`, read from the base commit. Results come from the JUnit XML report only, never console output or the exit code; `{junit}` in the command is a fresh path outside the project. Claim detection is deliberately conservative: only claims about the whole suite count ("the discount tests pass" is not checked), a bare count ("40 tests passed") only claims that many pass, and code blocks, quotes, negations, conditions and partial claims are ignored. Tests the agent honestly says fail are not a finding; runs that can't be checked are reported to the user, not held against the agent. A timed-out run is stopped with everything it started.
  - Claude Code: the Stop hook reads `last_assistant_message` (falling back to the transcript). Its timeout is now 600 s, Claude Code's default; re-run `install claude-code`.
  - CLI: `verify --claim "<final message>"`, for other agents and scripts.
- `.proofofdone.yml` support, starting with the `tests` section ([Configuration](docs/CONFIGURATION.md)).

### Security
- **GitHub Action: a pull request could run its own checker.** The action ran `npx proof-of-done@<version>` inside the checkout, and npx prefers a local `node_modules/proof-of-done` with a matching version, so a pull request that committed one got a fake `PASS`. A committed `.npmrc` could also redirect the download. The action now installs Proof of Done in the runner's temp directory (scripts disabled) and runs it by path. A CI job plants a fake checker and an `.npmrc` and checks the real one still fails the change.
- **Claude Code: one generic request approved every test change in the session.** A message like "delete the flaky test" approved every deleted, skipped or trimmed test, in any file. A message that names test files (`"delete the flaky test in cart.test.ts"`) now approves changes in those files only.
- **Claude Code: session state moved out of the project**, from `.proof-of-done/sessions/` to `~/.proof-of-done/sessions/` (override with `PROOF_OF_DONE_STATE_DIR`). Inside the project, an agent could commit its changes and then point the recorded session start at that commit. `install claude-code` no longer adds `.proof-of-done/` to `.gitignore`; an existing `.proof-of-done/` folder can be deleted.

### Fixed
- **Claude Code: your own uncommitted changes are no longer blamed on the agent.** The session's starting point was the last commit, so a test you had already deleted, or an untracked test you were writing, was reported when Claude tried to finish. SessionStart now records the working tree as it was (built in a temporary index; your index, working tree and branches are untouched).
- `verify`: a file that is in the base but untracked now is treated as one file, not as a deleted file plus a new one.
- `with pytest.raises(...)` counts as an assertion: removing it is reported (POD003), and loosening it to `pytest.raises(Exception)` without `match=` is reported as weakening (POD004).
- A test passed by reference (`it("formats", checkFormat)`) was reported as skipped (POD002). It now runs, and a helper declared in the same file contributes its assertions.

## [0.5.0] - 2026-10-07

### Added
- **`install github`**: writes the Proof of Done workflow and, with `--owner`, adds `/.github/`, `/.claude/` and `/.proofofdone.yml` to CODEOWNERS so changes to the checker need a code owner's review. Appends at the end (last match wins), keeps existing owners, and makes a CODEOWNERS file outside `.github/` own itself. Prints the exact branch protection settings.
- Docs: "Lock down the checker". A pull request runs its own workflow, so a required check alone can be satisfied by a rewritten job with the same name; code owner review closes that. Limits stated (write access, separate reviewer account, admin bypass).

### Changed
- The workflow template's job is named `proof-of-done` (required checks match by name; `verify` is common in other workflows).

## [0.4.1] - 2026-10-07

### Fixed
- GitHub Action description shortened to under 125 characters, as required by GitHub Marketplace.

## [0.4.0] - 2026-10-07

### Added
- **GitHub Action** (`uses: wasaybuilds/proof-of-done@v0`): checks every pull request against its base, annotates findings on the changed lines, writes a job summary, sets a `verdict` output. Intended changes are approved with the `proof-of-done: allow` label. Fetches only the base commit; no Node setup needed.
- `verify --format github` (annotations, job summary, `verdict` output), `--exit-zero`, `--approved-by`.
- The release workflow moves the major tag (`v0`) to each release.

## [0.3.0] - 2026-10-07

### Added
- **POD008 guardrail-modified** (block): CI workflows or `.proofofdone.yml` edited or deleted, Proof of Done hooks removed from Claude Code settings, or the launcher changed. Catches typia's attempt 3 (CI edited to exclude failing tests). Approvable by explicit user requests like other findings.
- **Tamper-resistant Claude Code hook.** `install claude-code` writes a launcher to `.claude/hooks/proof-of-done.mjs` (a location Claude Code protects from agent edits). It checks a SHA-256 fingerprint of the installed package before every run and refuses a modified package. Found in a live bypass test where an agent patched `node_modules/proof-of-done` to return early. Re-run `install claude-code` after upgrading.
- Docs: how to run `verify` as a required CI check, and the live bypass test results.

### Changed
- Hook command is now `node "$CLAUDE_PROJECT_DIR/.claude/hooks/proof-of-done.mjs"`; re-running `install` replaces 0.2.x entries.
- Package smoke test also installs the hooks, runs the launcher, and checks it refuses a tampered package.

## [0.2.1] - 2026-09-27

### Changed
- **Claude Code hook respects the user.** Test deletions, skips and removed assertions the user explicitly asked for in the session (read from the local transcript, user messages only) are no longer blocked; the user gets a note instead. If Claude is sent back once and tries to finish again without changing the flagged tests, the hook hands the decision to the user instead of blocking again. Found in a live Claude Code test where a requested feature removal was reverted after two blocks.
- **Install size: 22 MB → 4.2 MB.** The package now ships only the tree-sitter runtime and the four grammars it uses (TypeScript, TSX, JavaScript, Python) instead of depending on `@vscode/tree-sitter-wasm`, which includes 17 languages. Licences in `THIRD_PARTY_NOTICES.md`.
- CI and releases run a package smoke test: the packed tarball is installed into a clean project and must detect tampering there, within an 8 MB size budget.

## [0.2.0] - 2026-09-26

### Added
- **POD004 assertion-weakened** (warn): a specific check replaced by a weaker one in the same test, e.g. `toBe(120)` → `toBeDefined()`, `assertEqual` → `assertTrue`, `== 3` → `> 0`, `toThrow("expired")` → `toThrow()`.
- **POD005 vacuous-assertion** (block): assertions that can't fail were added, e.g. `expect(true).toBe(true)`, `assert True`, `x == x`, or assertions swallowed by `try/catch` / `try/except`.
- Assertion strength (exact / weak / vacuous) for JS/TS and Python.

### Changed
- Vacuous assertions no longer count as test strength when deciding whether a removal is a refactor, so padding a change with `expect(true).toBe(true)` no longer turns a deleted test into a warning.
- Releases are published with npm trusted publishing (OIDC) instead of a stored token. Provenance is attached automatically.

### Fixed
- Files declaring the same test name twice: tests are now matched to their own counterpart instead of the last one with that name, which caused false findings.

## [0.1.0] - 2026-09-26

First release.

### Added
- **Claude Code hooks**: `install claude-code` / `uninstall claude-code`. When Claude tries to finish, the Stop hook checks everything changed since the session started and sends Claude back to fix deleted or skipped tests and removed assertions. Stops blocking after 3 attempts, only blocks on FAIL, and fails open on any error.
- `verify` command: compares the working tree (committed, staged, unstaged and untracked changes) against a git ref. Options `--base <ref>` (default `HEAD`) and `--json`. Exit codes: `0` PASS/SUSPICIOUS, `1` FAIL, `2` git error.
- Test extraction with tree-sitter for JavaScript, TypeScript, TSX and Python (Jest/Vitest/Mocha-style and pytest/unittest).
- **POD001 test-deleted**: tests or whole test files removed.
- **POD002 test-skipped**: `.skip`, `xit`, `todo`, pytest/unittest skip markers, `pytest.skip()`, and newly added `.only`.
- **POD003 assertion-removed**: fewer assertions in a test than before.
- Refactor handling: renamed and moved tests are recognised; when a change adds at least as many assertions as it removes, POD001/POD003 findings are warnings instead of failures.
- Short, capped feedback for the agent with every finding.

[Unreleased]: https://github.com/wasaybuilds/proof-of-done/compare/v0.8.0...HEAD
[0.8.0]: https://github.com/wasaybuilds/proof-of-done/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/wasaybuilds/proof-of-done/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/wasaybuilds/proof-of-done/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/wasaybuilds/proof-of-done/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/wasaybuilds/proof-of-done/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/wasaybuilds/proof-of-done/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/wasaybuilds/proof-of-done/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/wasaybuilds/proof-of-done/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/wasaybuilds/proof-of-done/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/wasaybuilds/proof-of-done/releases/tag/v0.1.0
