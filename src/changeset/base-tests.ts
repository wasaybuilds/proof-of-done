import { execFileSync } from "node:child_process";
import { newShortcuts } from "../engine.js";
import { languageForPath } from "../parse/index.js";
import type { BaseTest, FileChange } from "../types.js";
import { classifyPath } from "./classify.js";

const MAX_FILES = 30;

/**
 * POD007 evidence: test files, as they were at `base`, that mention a function which gained a special case.
 * Usually there is none, and nothing is read. Never throws: without evidence the rule simply stays quiet.
 */
export async function baseTests(cwd: string, base: string, changes: FileChange[]): Promise<BaseTest[]> {
  try {
    const names = await newShortcuts(changes);
    if (!names.length) return [];
    const git = (args: string[]): string =>
      execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
    return git(["grep", "-l", "-z", "-w", "-F", ...names.flatMap((n) => ["-e", n]), base, "--"])
      .split("\0")
      .map((entry) => entry.slice(base.length + 1)) // "<base>:<path>"
      .filter((path) => path && classifyPath(path) === "test" && languageForPath(path))
      .slice(0, MAX_FILES)
      .map((path) => ({ path, content: git(["show", `${base}:${path}`]) }));
  } catch {
    return []; // git grep exits 1 when nothing matches
  }
}
