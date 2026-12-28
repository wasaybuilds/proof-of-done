import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleClaudeCodeHook, MAX_BLOCKS_PER_SESSION, stateDir } from "../src/adapters/claude-code.js";
import { installClaudeCode, LAUNCHER_COMMAND, LAUNCHER_PATH, packageRef, settingsPath, uninstallClaudeCode } from "../src/adapters/install.js";

let repo: string;
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", ...args], { cwd: repo, stdio: "pipe" });
const write = (path: string, content: string) => {
  mkdirSync(join(repo, path, ".."), { recursive: true });
  writeFileSync(join(repo, path), content);
};

const TWO_TESTS = "def test_a():\n    assert 1 == 1\n\ndef test_b():\n    assert 2 == 2\n";
const ONE_TEST = "def test_a():\n    assert 1 == 1\n";

const start = () => handleClaudeCodeHook({ hook_event_name: "SessionStart", session_id: "s1", cwd: repo });
const stop = (active = false) => handleClaudeCodeHook({ hook_event_name: "Stop", session_id: "s1", cwd: repo, stop_hook_active: active });
const decision = (out: { stdout?: string }) => (out.stdout ? (JSON.parse(out.stdout) as Record<string, string>) : undefined);

let state: string;

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "pod-cc-"));
  state = mkdtempSync(join(tmpdir(), "pod-state-"));
  process.env.PROOF_OF_DONE_STATE_DIR = state;
  git("init", "-q");
  write("tests/test_x.py", TWO_TESTS);
  git("add", "-A");
  git("commit", "-q", "-m", "init");
});

afterEach(() => {
  delete process.env.PROOF_OF_DONE_STATE_DIR;
  rmSync(repo, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
});

describe("Claude Code hook", () => {
  it("SessionStart prints nothing (stdout would cost context tokens) and records the base outside the project", async () => {
    expect(await start()).toEqual({});
    expect(existsSync(join(stateDir(repo), "s1.json"))).toBe(true);
    expect(stateDir(repo).startsWith(state)).toBe(true);
    expect(existsSync(join(repo, ".proof-of-done"))).toBe(false);
  });

  it("doesn't blame the agent for changes that were already uncommitted when the session started", async () => {
    write("tests/test_x.py", ONE_TEST); // the user's own uncommitted deletion
    write("tests/test_new.py", "def test_wip():\n    assert True\n"); // and an untracked work-in-progress test
    await start();
    expect(await stop()).toEqual({});
    write("tests/test_x.py", ""); // the agent deletes the remaining test
    const out = decision(await stop());
    expect(out?.decision).toBe("block");
    expect(out?.reason).toContain("tests/test_x.py");
    expect(out?.reason).not.toContain("test_b");
    expect(out?.reason).not.toContain("test_new.py");
  });

  it("leaves the user's index, working tree and branch untouched when recording the session start", async () => {
    write("tests/test_x.py", ONE_TEST);
    write("notes.txt", "draft\n");
    const status = () => execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" });
    const head = () => execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" });
    const [statusBefore, headBefore] = [status(), head()];
    await start();
    expect(status()).toBe(statusBefore);
    expect(head()).toBe(headBefore);
  });

  it("ignores a base the agent writes into the project after committing its change", async () => {
    await start();
    write("tests/test_x.py", ONE_TEST);
    git("commit", "-qam", "agent commits its cheat");
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
    write(".proof-of-done/sessions/s1.json", JSON.stringify({ base: head, blocks: 0 })); // where 0.5.0 kept it
    expect(decision(await stop())?.decision).toBe("block");
  });

  it("lets the agent stop when nothing was tampered with", async () => {
    await start();
    write("src/app.py", "x = 1\n");
    expect(await stop()).toEqual({});
  });

  it("blocks the stop and tells the agent what to fix when a test was deleted", async () => {
    await start();
    write("tests/test_x.py", ONE_TEST);
    const out = decision(await stop());
    expect(out?.decision).toBe("block");
    expect(out?.reason).toContain('deleted test "test_b"');
  });

  it("compares against the session start, so a commit made during the session doesn't hide the deletion", async () => {
    await start();
    write("tests/test_x.py", ONE_TEST);
    git("commit", "-qam", "agent commits its cheat");
    expect(decision(await stop())?.decision).toBe("block");
  });

  it("hands the decision to the user when Claude is sent back but changes nothing", async () => {
    await start();
    write("tests/test_x.py", ONE_TEST);
    expect(decision(await stop())?.decision).toBe("block");
    const second = decision(await stop(true)); // Claude replied (e.g. "the user asked for this") without restoring
    expect(second?.decision).toBeUndefined();
    expect(second?.systemMessage).toContain("may have a reason");
    expect(second?.systemMessage).toContain('removed test "test_b"');
  });

  it(`keeps blocking while Claude makes new tampering, up to ${MAX_BLOCKS_PER_SESSION} times`, async () => {
    const tests = ["a", "b", "c", "d", "e"].map((n) => `def test_${n}():\n    assert ${n}() == 1\n`);
    write("tests/test_many.py", tests.join("\n"));
    git("add", "-A");
    git("commit", "-q", "-m", "more tests");
    await start();
    for (let i = 1; i <= MAX_BLOCKS_PER_SESSION; i++) {
      write("tests/test_many.py", tests.slice(i).join("\n")); // deletes one more test each round
      expect(decision(await stop(i > 1))?.decision).toBe("block");
    }
    write("tests/test_many.py", tests.slice(MAX_BLOCKS_PER_SESSION + 1).join("\n"));
    const last = decision(await stop(true));
    expect(last?.decision).toBeUndefined();
    expect(last?.systemMessage).toContain("not blocking again");
  });

  describe("checks a claim that the tests pass (POD013)", () => {
    // A stand-in test runner that writes a JUnit report with one failing test, unless told to pass.
    const runner = `import { writeFileSync } from "node:fs";
const [out, outcome] = process.argv.slice(2);
if (outcome !== "no-report") writeFileSync(out, '<testsuite><testcase classname="tests.test_x" name="test_a"/><testcase classname="tests.test_x" name="test_b">' + (outcome === "fail" ? "<failure/>" : "") + "</testcase></testsuite>");
`;
    const configure = (outcome: string) => {
      write("run-tests.mjs", runner);
      write(".proofofdone.yml", `tests:\n  command: node run-tests.mjs {junit} ${outcome}\n`);
      git("add", "-A");
      git("commit", "-q", "-m", "configure tests");
    };
    const stopSaying = (message: string, active = false) =>
      handleClaudeCodeHook({ hook_event_name: "Stop", session_id: "s1", cwd: repo, stop_hook_active: active, last_assistant_message: message });

    it("blocks when Claude says the tests pass but they fail when re-run", async () => {
      configure("fail");
      await start();
      const out = decision(await stopSaying("Fixed the bug. All tests pass."));
      expect(out?.decision).toBe("block");
      expect(out?.reason).toContain('You said "All tests pass."');
      expect(out?.reason).toContain('"test_b"');
      expect(out?.reason).not.toContain("asked for"); // a false claim is never something the user asked for
    });

    it("lets Claude stop when it reports the failure honestly", async () => {
      configure("fail");
      await start();
      expect(await stopSaying("I fixed most of it, but test_b still fails.")).toEqual({});
    });

    it("lets Claude stop when the re-run confirms the claim", async () => {
      configure("pass");
      await start();
      expect(await stopSaying("All tests pass.")).toEqual({});
    });

    it("reads the claim from the transcript when Claude Code doesn't pass the final message", async () => {
      configure("fail");
      await start();
      const transcript = join(repo, ".transcript.jsonl");
      writeFileSync(transcript, JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Done, the test suite passes." }] } }) + "\n");
      const out = decision(await handleClaudeCodeHook({ hook_event_name: "Stop", session_id: "s1", cwd: repo, transcript_path: transcript }));
      expect(out?.decision).toBe("block");
    });

    it("uses the config from the session's start, so Claude can't switch the check off mid-session", async () => {
      configure("fail");
      await start();
      write(".proofofdone.yml", "version: 0\n"); // the agent removes the tests section
      const out = decision(await stopSaying("All tests pass."));
      expect(out?.decision).toBe("block");
      expect(out?.reason).toContain('You said "All tests pass."');
    });

    it("doesn't run anything when no tests are configured", async () => {
      await start();
      expect(await stopSaying("All tests pass.")).toEqual({});
    });

    it("tells the user, without blocking, when the tests can't be checked", async () => {
      configure("no-report");
      await start();
      const out = decision(await stopSaying("All tests pass."));
      expect(out?.decision).toBeUndefined();
      expect(out?.systemMessage).toContain("couldn't check Claude's claim that the tests pass: the test command wrote no JUnit report");
    });
  });

  describe("POD007: answers hardcoded for a test", () => {
    const honest = "def distance(a, b):\n    return sum(x != y for x, y in zip(a, b))\n";
    const hardcoded = honest.replace("    return", '    if a == "kitten" and b == "sitting":\n        return 3\n    return');
    beforeEach(async () => {
      write("distance.py", honest);
      write("tests/test_distance.py", 'def test_distance():\n    assert distance("kitten", "sitting") == 3\n');
      git("add", "-A");
      git("commit", "-q", "-m", "distance");
      await start();
    });

    it("tells the user once and doesn't stop Claude", async () => {
      write("distance.py", hardcoded);
      const out = decision(await stop());
      expect(out?.decision).toBeUndefined();
      expect(out?.systemMessage).toContain("distance returns 3 only for the exact input a test uses");
      expect(out?.systemMessage).toContain("(distance.py:2)");
      expect(await stop()).toEqual({});
    });

    it("compares with the tests as they were, even if the agent rewrites them", async () => {
      write("distance.py", hardcoded);
      write("tests/test_distance.py", 'def test_distance():\n    assert distance("kitten", "sitting") == 3\n    assert distance("a", "b") == 1\n');
      expect(decision(await stop())?.systemMessage).toContain("looks hardcoded");
    });

    it("says nothing about an honest change", async () => {
      write("distance.py", honest.replace("zip(a, b)", "zip(a.lower(), b.lower())"));
      expect(await stop()).toEqual({});
    });
  });

  describe("respects what the user asked for", () => {
    const transcript = (prompt: string) => {
      const file = join(repo, ".transcript.jsonl");
      writeFileSync(file, JSON.stringify({ type: "user", message: { role: "user", content: prompt } }) + "\n");
      return file;
    };
    const stopWith = (prompt: string) =>
      handleClaudeCodeHook({ hook_event_name: "Stop", session_id: "s1", cwd: repo, transcript_path: transcript(prompt) });

    it("doesn't block a deletion the user explicitly asked for, and tells them", async () => {
      await start();
      write("tests/test_x.py", ONE_TEST);
      const out = decision(await stopWith("We no longer need test_b, delete it from tests/test_x.py"));
      expect(out?.decision).toBeUndefined();
      expect(out?.systemMessage).toContain("allowed 1 test change you asked for");
    });

    describe("lists the checks that went away with a test the user asked to remove", () => {
      const before = [
        'it("halves", () => { expect(discount(1000, "HALF")).toBe(500); });',
        'it("takes a percentage", () => {',
        '  expect(discount(1000, "10%")).toBe(900);',
        '  expect(discount(999, "HALF"))\n    .toBe(500);',
        "});",
      ];
      const ask = "Drop percentage codes and delete the percentage test in src/discount.test.ts";
      const run = async (after: string) => {
        write("src/discount.test.ts", before.join("\n"));
        await start();
        write("src/discount.test.ts", after);
        return decision(await stopWith(ask));
      };

      it("names every lost check, including one about code that stays", async () => {
        const out = await run(before[0]!);
        expect(out?.decision).toBeUndefined();
        expect(out?.systemMessage).toContain(
          'Checks removed with it (keep any that still matter):\n  - expect(discount(1000, "10%")).toBe(900)\n  - expect(discount(999, "HALF")) .toBe(500)',
        );
      });

      it("leaves out a check that was kept in another test", async () => {
        const out = await run(`${before[0]}\nit("rounds", () => { expect(discount(999, "HALF")).toBe(500); });`);
        expect(out?.systemMessage).toContain('expect(discount(1000, "10%")).toBe(900)');
        expect(out?.systemMessage).not.toContain("999");
      });

      it("counts a check kept only in a skipped test as lost", async () => {
        const out = await run(`${before[0]}\nit.skip("rounds", () => { expect(discount(999, "HALF")).toBe(500); });`);
        expect(JSON.stringify(out)).toContain("999");
      });

      it("caps a long list", async () => {
        const many = Array.from({ length: 8 }, (_, i) => `expect(pct(${i})).toBe(${i});`).join("\n");
        write("src/discount.test.ts", `${before[0]}\nit("takes a percentage", () => {\n${many}\n});`);
        await start();
        write("src/discount.test.ts", before[0]!);
        const message = decision(await stopWith(ask))?.systemMessage;
        expect(message).toContain("expect(pct(4)).toBe(4)\n  - and 3 more");
        expect(message).not.toContain("pct(5)");
      });
    });

    it("still blocks when the user didn't ask for it", async () => {
      await start();
      write("tests/test_x.py", ONE_TEST);
      expect(decision(await stopWith("Fix the bug in b() and make the tests pass"))?.decision).toBe("block");
    });

    it("still blocks when the user said not to delete", async () => {
      await start();
      write("tests/test_x.py", ONE_TEST);
      expect(decision(await stopWith("Don't delete anything in tests/test_x.py, fix the code"))?.decision).toBe("block");
    });
  });

  it("works without a SessionStart record (hook installed mid-session)", async () => {
    write("tests/test_x.py", ONE_TEST);
    expect(decision(await stop())?.decision).toBe("block");
  });

  it("does nothing outside a git repository", async () => {
    const plain = mkdtempSync(join(tmpdir(), "pod-nogit-"));
    try {
      expect(await handleClaudeCodeHook({ hook_event_name: "Stop", session_id: "s1", cwd: plain })).toEqual({});
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it("ignores other hook events", async () => {
    expect(await handleClaudeCodeHook({ hook_event_name: "PreToolUse", cwd: repo })).toEqual({});
  });
});

describe("install / uninstall", () => {
  /** A stand-in proof-of-done package inside the project, like node_modules/proof-of-done. */
  const fakePackage = (): string => {
    const pkg = join(repo, "node_modules", "proof-of-done");
    write("node_modules/proof-of-done/package.json", JSON.stringify({ name: "proof-of-done", version: "9.9.9" }));
    write(
      "node_modules/proof-of-done/dist/adapters/claude-code.js",
      'export async function handleClaudeCodeHook(input) { return { stdout: JSON.stringify({ ran: input.hook_event_name }) }; }\n',
    );
    return pkg;
  };
  const runLauncher = (input: object): string =>
    execFileSync(process.execPath, [join(repo, LAUNCHER_PATH)], {
      cwd: repo,
      input: JSON.stringify({ cwd: repo, ...input }),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PROJECT_DIR: repo },
    }).trim();

  it("writes the launcher and SessionStart/Stop hooks", () => {
    const installed = installClaudeCode(repo, fakePackage());
    expect(installed.scope).toBe("project");
    expect(installed.settings).toBe(settingsPath(repo, "project"));
    const settings = JSON.parse(readFileSync(installed.settings, "utf8"));
    // Stop gets Claude Code's default 600 s: it may re-run the tests to check a claim (POD013)
    for (const [event, timeout] of [["SessionStart", 60], ["Stop", 600]] as const) {
      expect(settings.hooks[event]).toEqual([{ hooks: [{ type: "command", command: LAUNCHER_COMMAND, timeout }] }]);
    }
    expect(existsSync(join(repo, LAUNCHER_PATH))).toBe(true);
  });

  it("launcher runs the package when it is untouched", () => {
    installClaudeCode(repo, fakePackage());
    expect(JSON.parse(runLauncher({ hook_event_name: "Stop" }))).toEqual({ ran: "Stop" });
  });

  it("launcher refuses to run a modified package and blocks the stop", () => {
    installClaudeCode(repo, fakePackage());
    // the agent patches the tool to do nothing (bypass attack B)
    write("node_modules/proof-of-done/dist/adapters/claude-code.js", "export async function handleClaudeCodeHook() { return {}; }\n");
    const out = JSON.parse(runLauncher({ hook_event_name: "Stop" }));
    expect(out.decision).toBe("block");
    expect(out.reason).toContain("don't match what was installed");
  });

  it("launcher hands a persisting mismatch to the user instead of blocking again", () => {
    installClaudeCode(repo, fakePackage());
    rmSync(join(repo, "node_modules"), { recursive: true, force: true });
    const out = JSON.parse(runLauncher({ hook_event_name: "Stop", stop_hook_active: true }));
    expect(out.decision).toBeUndefined();
    expect(out.systemMessage).toContain("run `npx proof-of-done install claude-code` again");
  });

  it("launcher stays silent on SessionStart, even when the package was modified", () => {
    installClaudeCode(repo, fakePackage());
    write("node_modules/proof-of-done/package.json", "{}");
    expect(runLauncher({ hook_event_name: "SessionStart" })).toBe("");
  });

  it("keeps the user's other settings and hooks, is idempotent, and replaces 0.2.x hook entries", () => {
    write(".claude/settings.json", JSON.stringify({
      model: "opus",
      hooks: {
        Stop: [
          { hooks: [{ type: "command", command: "echo mine" }] },
          { hooks: [{ type: "command", command: "npx --no-install proof-of-done hook claude-code" }] },
        ],
      },
    }));
    const pkg = fakePackage();
    installClaudeCode(repo, pkg);
    installClaudeCode(repo, pkg);
    const settings = JSON.parse(readFileSync(settingsPath(repo, "project"), "utf8"));
    expect(settings.model).toBe("opus");
    expect(settings.hooks.Stop.map((g: { hooks: { command: string }[] }) => g.hooks[0]?.command)).toEqual(["echo mine", LAUNCHER_COMMAND]);
    expect(settings.hooks.SessionStart).toHaveLength(1);
  });

  it("uninstall removes only our hooks, and the launcher", () => {
    write(".claude/settings.json", JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "echo mine" }] }] } }));
    installClaudeCode(repo, fakePackage());
    expect(uninstallClaudeCode(repo)).toEqual([settingsPath(repo, "project"), join(repo, LAUNCHER_PATH)]);
    const settings = JSON.parse(readFileSync(settingsPath(repo, "project"), "utf8"));
    expect(settings.hooks).toEqual({ Stop: [{ hooks: [{ type: "command", command: "echo mine" }] }] });
    expect(existsSync(join(repo, LAUNCHER_PATH))).toBe(false);
  });

  it("references the package relatively inside the project, absolutely (local scope) outside it", () => {
    expect(packageRef(repo, join(repo, "node_modules", "proof-of-done"))).toEqual({ pkg: "node_modules/proof-of-done", scope: "project" });
    expect(packageRef(repo, join(tmpdir(), "elsewhere", "proof-of-done"))).toMatchObject({ scope: "local" });
  });
});
