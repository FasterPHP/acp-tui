// Temporary directories for tests that are removed when the test that made them ends (the test
// preload, test/preload/tmp.ts, removes them in a global `afterEach`); one made outside a test (at a
// module's top level, in `describe` or in `beforeAll`) may be shared by several tests and is removed
// when the file (or a serial run) is done. Use it in helpers that many tests call; a directory a
// test keeps for later tests must be made outside a test.
//
// They are made in the original temporary directory, not in the preload's own one below it, so
// their paths are as short as they always were: PTY tests read them on the screen, where a longer
// working directory is shortened.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The registry the preload puts on `globalThis` under this key (a global, so a helper in another
 *  package can register a directory without importing this module). */
export const SCRATCH = Symbol.for("acp-tui.test.scratch");

export interface ScratchRegistry {
  /** The temporary directory before the preload replaced it. */
  base: string;
  /** True from the preload's `beforeEach` to its `afterEach`. */
  inTest: boolean;
  /** Directories to remove when the running test ends. */
  dirs: string[];
  /** Directories made outside a test, removed when the file (or a serial run) is done. */
  runDirs: string[];
}

/** The directory `scratchDir` makes its directories in. */
export function scratchBase(): string {
  return (globalThis as Record<symbol, ScratchRegistry | undefined>)[SCRATCH]?.base ?? process.env.TMPDIR ?? tmpdir();
}

/** A new directory `<prefix>XXXXXX` under the temporary directory, removed when the running test
 *  ends, or when the file is done if no test is running. Without the preload it is an ordinary
 *  temporary directory, left in place. */
export function scratchDir(prefix: string): string {
  const registry = (globalThis as Record<symbol, ScratchRegistry | undefined>)[SCRATCH];
  const dir = mkdtempSync(join(scratchBase(), prefix));
  if (registry !== undefined) (registry.inTest ? registry.dirs : registry.runDirs).push(dir);
  return dir;
}
