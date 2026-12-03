// Spec tui-config "Version information": the lines, the short form, and a run without git.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { main, parseArgs } from "../src/cli.ts";
import { installKindOf } from "../src/install-kind.ts";
import { gatherVersionInfo, versionLines, type VersionInfo } from "../src/version.ts";
import pkg from "../package.json" with { type: "json" };

/** The package's version as a pattern, so a release needs no test change. */
const VERSION = pkg.version.replaceAll(".", "\\.");

const INFO: VersionInfo = { version: "0.1.0", commit: "4fea8f9", modified: false, bun: "1.4.0", platform: "linux", arch: "x64", terminal: "jetbrains" };
const CLI = resolve(import.meta.dir, "../src/cli.ts");

describe("versionLines", () => {
  test("a clean checkout", () => {
    expect(versionLines(INFO)).toEqual(["acp-tui 0.1.0 (4fea8f9)", "bun 1.4.0", "linux x64", "terminal jetbrains"]);
  });
  test("modified tracked files", () => {
    expect(versionLines({ ...INFO, modified: true })[0]).toBe("acp-tui 0.1.0 (4fea8f9, modified)");
  });
  test("without a commit", () => {
    expect(versionLines({ ...INFO, commit: null, modified: true })[0]).toBe("acp-tui 0.1.0");
  });
});

describe("--version", () => {
  test("Short form: -v is --version, before a --", () => {
    expect(parseArgs(["--version"]).version).toBe(true);
    expect(parseArgs(["-v"]).version).toBe(true);
    expect(parseArgs(["-v", "--", "my-agent"])).toMatchObject({ version: true, agentCommand: ["my-agent"] });
    expect(parseArgs([]).version).toBe(false);
  });

  function run(args: string[], env: Record<string, string>) {
    const result = Bun.spawnSync([process.execPath, CLI, "--", ...args], { env, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
    return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
  }

  test("prints the four lines with the commit, and exits 0", () => {
    const { code, out } = run(["--version"], { ...(process.env as Record<string, string>), TERM_PROGRAM: "zed" });
    expect(code).toBe(0);
    const lines = out.trimEnd().split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(new RegExp(`^acp-tui ${VERSION}( \\([0-9a-f]{7,}(, modified)?\\))?$`));
    expect(lines[1]).toBe(`bun ${Bun.version}`);
    expect(lines[2]).toBe(`${process.platform} ${process.arch}`);
    expect(lines[3]).toMatch(/^terminal \S+$/);
    expect(run(["-v"], process.env as Record<string, string>).out).toBe(run(["--version"], process.env as Record<string, string>).out);
  });

  test("Without git: the first line has no commit and the others are printed", () => {
    const empty = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-nogit-"));
    const { code, out } = run(["--version"], { PATH: empty, HOME: empty });
    expect(code).toBe(0);
    const lines = out.trimEnd().split("\n");
    expect(lines[0]).toBe(`acp-tui ${pkg.version}`);
    expect(lines).toHaveLength(4);
  });
});

describe("Version from a package (tui-config, tui-package)", () => {
  function temp(prefix: string): string {
    return realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), prefix)));
  }

  test("the first line is acp-tui <version> (package), and git is not run", () => {
    const calls: string[][] = [];
    const info = gatherVersionInfo({}, "/anywhere", "package", (_cwd, args) => {
      calls.push([...args]);
      return "4fea8f9";
    });
    expect(versionLines(info)[0]).toBe(`acp-tui ${pkg.version} (package)`);
    expect(calls).toEqual([]);
    // From a checkout the same runner is asked for the commit.
    const checkout = gatherVersionInfo({}, "/anywhere", "checkout", (_cwd, args) => {
      calls.push([...args]);
      return args[0] === "rev-parse" ? "4fea8f9" : "";
    });
    expect(versionLines(checkout)[0]).toBe(`acp-tui ${pkg.version} (4fea8f9)`);
    expect(calls.length).toBe(2);
  });

  test("main prints (package) for a package install", async () => {
    const out: string[] = [];
    const io = { stdout: { isTTY: false, write: (t: string) => out.push(t) }, stderr: { write: () => true } };
    expect(await main(["--version"], io, async () => 0, { installKind: "package" })).toBe(0);
    expect(out.join("").split("\n")[0]).toBe(`acp-tui ${pkg.version} (package)`);
  });

  test("install kind: Bun's global directory, with a bun.lock two levels above the package, is a package; npm's prefix too; the workspace is a checkout", () => {
    // Bun: <BUN_INSTALL>/install/global/{bun.lock,node_modules/acp-tui}
    const bun = temp("acp-tui-kind-bun-");
    const bunPackage = join(bun, "install", "global", "node_modules", "acp-tui");
    mkdirSync(bunPackage, { recursive: true });
    writeFileSync(join(bun, "install", "global", "bun.lock"), "{}");
    expect(installKindOf(bunPackage)).toBe("package");
    // npm: <prefix>/lib/node_modules/acp-tui
    const npm = temp("acp-tui-kind-npm-");
    const npmPackage = join(npm, "lib", "node_modules", "acp-tui");
    mkdirSync(npmPackage, { recursive: true });
    expect(installKindOf(npmPackage)).toBe("package");
    // A package inside a project's node_modules, in some other workspace with a bun.lock.
    expect(installKindOf(join(npm, "project", "node_modules", "acp-tui"), () => true)).toBe("package");
    // The repository: packages/acp-tui with the workspace's bun.lock two levels up.
    const repo = temp("acp-tui-kind-repo-");
    mkdirSync(join(repo, "packages", "acp-tui"), { recursive: true });
    writeFileSync(join(repo, "bun.lock"), "{}");
    expect(installKindOf(join(repo, "packages", "acp-tui"))).toBe("checkout");
    expect(installKindOf(resolve(import.meta.dir, ".."))).toBe("checkout");
    // No lockfile: a copy of the built package somewhere, not a checkout.
    expect(installKindOf(join(temp("acp-tui-kind-bare-"), "acp-tui"))).toBe("package");
  });
});
