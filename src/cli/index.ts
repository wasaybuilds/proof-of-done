#!/usr/bin/env node
import { Command, Option } from "commander";
import { createRequire } from "node:module";
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { handleClaudeCodeHook, type HookInput } from "../adapters/claude-code.js";
import { CHECK_NAME, installGithub } from "../adapters/github.js";
import { installClaudeCode, uninstallClaudeCode, type Scope } from "../adapters/install.js";
import { execFileSync } from "node:child_process";
import { baseTests } from "../changeset/base-tests.js";
import { gitChangeSet } from "../changeset/git.js";
import { findPassClaim } from "../claim.js";
import { verify } from "../engine.js";
import { humanReport } from "../feedback/format.js";
import { githubAnnotations, markdownSummary } from "../feedback/github.js";
import { loadConfig } from "../policy/config.js";
import { runTests } from "../runner/run.js";
import type { Evidence } from "../types.js";

const require = createRequire(import.meta.url);
const { version } = require("../../package.json") as { version: string };

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/** POD013 for `verify --claim`: re-run the tests when the message says they pass. Problems are warnings, not findings. */
async function claimEvidence(message: string | undefined, base: string): Promise<Evidence> {
  const claim = findPassClaim(message);
  if (!claim) return {};
  try {
    const tests = loadConfig(process.cwd(), base).tests;
    if (!tests) {
      console.error("proof-of-done: --claim: no tests configured in .proofofdone.yml at the base, so the claim wasn't checked");
      return {};
    }
    const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const outcome = await runTests(root, tests);
    if (outcome.ok) return { claim, testRun: outcome.run };
    console.error(`proof-of-done: --claim: couldn't check the claim: ${outcome.reason}`);
  } catch (err) {
    console.error(`proof-of-done: --claim: ${err instanceof Error ? err.message : String(err)}`);
  }
  return {};
}

const program = new Command();

program
  .name("proof-of-done")
  .description("Independently verify a coding agent's 'done' claim.")
  .version(version);

program
  .command("verify")
  .description("Check changes between a base ref and the working tree for test tampering")
  .option("--base <ref>", "git ref to compare against", "HEAD")
  .option("--json", "print the result as JSON (same as --format json)")
  .addOption(new Option("--format <format>", "output format").choices(["human", "json", "github"]).default("human"))
  .option("--exit-zero", "report findings but always exit 0 (e.g. when a maintainer approved the change)")
  .option("--approved-by <label>", "with --format github: note in the summary why the check doesn't fail")
  .option("--claim <message>", "the agent's final message: if it says the tests pass, re-run them (tests in .proofofdone.yml) and check (POD013)")
  .action(async (opts: { base: string; json?: boolean; format: string; exitZero?: boolean; approvedBy?: string; claim?: string }) => {
    let changes;
    try {
      changes = gitChangeSet(process.cwd(), opts.base);
    } catch (err) {
      const detail = err instanceof Error && "stderr" in err ? String(err.stderr).trim() : String(err);
      console.error(`proof-of-done: could not read git changes against "${opts.base}"${detail ? `\n${detail}` : ""}`);
      process.exitCode = 2;
      return;
    }
    const result = await verify(changes, undefined, {
      ...(await claimEvidence(opts.claim, opts.base)),
      baseTests: await baseTests(process.cwd(), opts.base, changes),
    });
    const format = opts.json ? "json" : opts.format;
    if (format === "json") console.log(JSON.stringify(result, null, 2));
    else if (format === "github") {
      console.log(humanReport(result, { agentLine: false }));
      const annotations = githubAnnotations(result.findings);
      if (annotations) console.log(annotations);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdownSummary(result, opts.approvedBy));
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `verdict=${result.verdict}\n`);
    } else console.log(humanReport(result));
    if (result.verdict === "FAIL" && !opts.exitZero) process.exitCode = 1;
  });

program
  .command("install")
  .description("Install Proof of Done: agent hooks (claude-code) or the pull request check (github)")
  .argument("<target>", "claude-code | github")
  .addOption(new Option("--scope <scope>", "claude-code: where to write Claude Code settings").choices(["project", "local"]))
  .option("--command <cmd>", "claude-code: command Claude Code should run (default: the protected launcher)")
  .option("--owner <owners...>", "github: code owners who must review changes to the checker, e.g. @alice @org/team")
  .action((agent: string, opts: { scope?: Scope; command?: string; owner?: string[] }) => {
    if (agent === "github") {
      let installed;
      try {
        installed = installGithub(process.cwd(), opts.owner ?? []);
      } catch (err) {
        console.error(`proof-of-done: ${err instanceof Error ? err.message : String(err)}`);
        process.exitCode = 2;
        return;
      }
      console.log(
        installed.workflow.created
          ? `Created ${installed.workflow.path}`
          : `${installed.workflow.path} already exists; left unchanged`,
      );
      if (installed.codeowners) {
        console.log(
          installed.codeowners.added.length
            ? `Added ${installed.codeowners.added.join(", ")} to ${installed.codeowners.path}`
            : `${installed.codeowners.path} already covers the checker`,
        );
      } else {
        console.log("Tip: pass --owner @you (or a team) to require a code owner's review for changes to the checker.");
      }
      console.log("\nThen, in GitHub → Settings → Branches → the rule for your main branch:");
      console.log(`  • Require status checks to pass → add "${CHECK_NAME}" (source: GitHub Actions)`);
      if (installed.codeowners) {
        console.log("  • Require a pull request before merging, with:");
        console.log("      – Require review from Code Owners");
        console.log("      – Dismiss stale pull request approvals when new commits are pushed");
        console.log("      – Require approval of the most recent reviewable push");
        console.log("  • Do not allow bypassing the above settings");
        console.log("\nWhy: a pull request can edit its own workflow. The code owner review is what stops an agent");
        console.log("rewriting the check, and these settings keep that review from going stale or being bypassed.");
        console.log("Code owners need write access (GitHub silently ignores owners without it), and the reviewer");
        console.log("must not be the account the agent pushes from.");
      }
      return;
    }
    if (agent !== "claude-code") {
      console.error(`proof-of-done: unsupported target "${agent}" (supported: claude-code, github)`);
      process.exitCode = 2;
      return;
    }
    // dist/cli/index.js → package root
    const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
    const installed = installClaudeCode(process.cwd(), pkgRoot, {
      ...(opts.scope && { scope: opts.scope }),
      ...(opts.command && { command: opts.command }),
    });
    console.log(`Installed Claude Code hooks (SessionStart, Stop) in ${installed.settings}`);
    console.log(`Launcher: ${installed.launcher} (checks Proof of Done's own files before every run)`);
    console.log("Claude Code will now be asked to fix tampered tests (deleted, skipped, emptied or faked) before it can finish.");
    if (installed.scope === "project") {
      console.log("Commit .claude/ to share this with your team. After upgrading proof-of-done, run this command again.");
    }
  });

program
  .command("uninstall")
  .description("Remove Proof of Done agent hooks")
  .argument("<agent>", "agent to uninstall from (claude-code)")
  .action((agent: string) => {
    if (agent !== "claude-code") {
      console.error(`proof-of-done: unsupported agent "${agent}" (supported: claude-code)`);
      process.exitCode = 2;
      return;
    }
    const files = uninstallClaudeCode(process.cwd());
    console.log(files.length ? `Removed Proof of Done hooks from ${files.join(", ")}` : "No Proof of Done hooks found.");
  });

program
  .command("hook", { hidden: true })
  .argument("<agent>")
  .description("Hook entry point, called by the agent (reads hook JSON on stdin)")
  .action(async (agent: string) => {
    if (agent !== "claude-code") return;
    let input: HookInput = {};
    try {
      input = JSON.parse((await readStdin()) || "{}") as HookInput;
    } catch {
      // malformed input: do nothing rather than block the agent
    }
    const out = await handleClaudeCodeHook(input);
    if (out.stderr) process.stderr.write(out.stderr + "\n");
    if (out.stdout) process.stdout.write(out.stdout + "\n");
  });

await program.parseAsync();
