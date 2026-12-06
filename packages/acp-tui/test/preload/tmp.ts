// Test preload (imported first by xdg.ts): the test run's temporary directories are removed when
// it is done, so runs do not fill the temporary directory (on a tmpfs, its inodes) over the days.
//
// 1. One directory per preload run, `at-XXXXXX` under the original temporary
//    directory, becomes `TMPDIR` (and `TEMP` and `TMP` on Windows), so `os.tmpdir()`, which Bun
//    reads from the environment on every call, and every process a test starts (fake-agent, the CLI
//    under a PTY, `bun` itself) make their scratch directories inside it. An `afterAll` here
//    removes it with everything in it: under `--parallel` (which implies `--isolate`) the preload
//    runs once per test file, with a fresh `process.env`, so that is at the end of each file; in a
//    serial run, at the end of the run. `process.on("exit")` is registered as well, but Bun 1.4's
//    test runner was not seen to call it.
//    Its name is short because it lengthens every path below it, and PTY tests read paths on the
//    screen.
// 2. The directories the busiest helpers make (`scratchDir` in test/scratch.ts, in the original
//    temporary directory) are removed when the test that made them ends, in a global `afterEach`,
//    which Bun runs after the test file's own `afterEach` hooks (where PTY sessions are disposed),
//    so a serial run does not hold every file's directories until its end. Directories made
//    outside a test (at a module's top level, in `describe` or `beforeAll`) may be shared by
//    several tests and are removed with the first layer's directory.
//
// Removal is best effort: on Windows a process that is still exiting may hold a file open. When a
// test ends it is tried once (a retry there would hold up every test); when the file (or a serial
// run) is done it is retried briefly and then left.
import { afterAll, afterEach, beforeEach } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCRATCH, type ScratchRegistry } from "../scratch.ts";

/** Removes `path` and everything in it, ignoring failures; `retry` retries briefly first. */
export function removeTree(path: string, retry = false): void {
  try {
    rmSync(path, { recursive: true, force: true, ...(retry ? { maxRetries: 5, retryDelay: 100 } : {}) });
  } catch {
    // Best effort: what cannot be removed now is left.
  }
}

const original = process.env.TMPDIR ?? tmpdir();
const root = mkdtempSync(join(original, "at-"));
process.env.TMPDIR = root;
if (process.platform === "win32") {
  process.env.TEMP = root;
  process.env.TMP = root;
}

const registry: ScratchRegistry = { base: original, inTest: false, dirs: [], runDirs: [] };
(globalThis as Record<symbol, unknown>)[SCRATCH] = registry;

beforeEach(() => {
  registry.inTest = true;
});
// A process a test started may still be exiting after the test (a PTY session's kill is not
// awaited) and write its log or a draft again, making the directory anew: each directory is
// removed once more when the file (or a serial run) is done.
const removed: string[] = [];
afterEach(() => {
  registry.inTest = false;
  for (const dir of registry.dirs.splice(0)) {
    removeTree(dir);
    removed.push(dir);
  }
});

function removeAll(): void {
  for (const dir of [...removed.splice(0), ...registry.runDirs.splice(0)]) removeTree(dir, true);
  removeTree(root, true);
}
afterAll(removeAll);
process.on("exit", removeAll);
