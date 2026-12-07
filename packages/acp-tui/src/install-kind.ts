// How acp-tui was installed: from a checkout of its repository (`bun install`, then `bun run
// install-cli`) or from the npm package (`bun add -g acp-tui`, `npm install -g acp-tui`). The two
// differ in how they are updated and configured, so the messages that name a command name the one
// that fits (`bun run install-cli` or `acp-tui setup`, `bun run update` or `bun add -g acp-tui@latest`),
// `--version` prints the commit or `(package)`, and a package install, whose command loses a `--`
// directly after it, shows the directory form `acp-tui . -- <command>`.
//
// No OpenTUI here: the setup front ends import it.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { PACKAGE_DIR } from "./package-dir.ts";

export type InstallKind = "checkout" | "package";

/**
 * The install kind of the package directory `packageDir`: a checkout when the workspace's
 * `bun.lock` is two levels up (`packages/acp-tui/` in the repository) and no directory on the
 * way is a `node_modules`; anything else is a package. The second rule matters: Bun's global
 * install directory holds a `bun.lock` two levels above an installed package too
 * (`install/global/bun.lock` beside `install/global/node_modules/acp-tui/`).
 */
export function installKindOf(packageDir: string, exists: (path: string) => boolean = existsSync): InstallKind {
  const segments = packageDir.split(/[/\\]+/);
  if (segments.includes("node_modules")) return "package";
  return exists(join(packageDir, "..", "..", "bun.lock")) ? "checkout" : "package";
}

let detected: InstallKind | null = null;

/** This process's install kind, from where its code lives (detected once). */
export function installKind(): InstallKind {
  detected ??= installKindOf(PACKAGE_DIR);
  return detected;
}

/** The command that updates acp-tui. For a package, `add`/`install` with `@latest`: `update -g` keeps to
 *  the installed version's range, which for 0.x is its minor release, so it misses 0.8 to 0.9. */
export function updateCommand(kind: InstallKind = installKind()): string {
  return kind === "package" ? "bun add -g acp-tui@latest (or npm install -g acp-tui@latest)" : "bun run update";
}

/** How an ad hoc agent command is written: the package's command loses a `--` directly after it
 *  (Bun drops it), so a package install puts the directory first. */
export function adHocCommand(command: string, kind: InstallKind = installKind()): string {
  return kind === "package" ? `acp-tui . -- ${command}` : `acp-tui -- ${command}`;
}
