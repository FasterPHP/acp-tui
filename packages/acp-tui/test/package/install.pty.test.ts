// The npm package installed and run (spec tui-package: "Installed from the tarball", "Directory
// form", "Leading separator lost", "First run after a package install"; tui-config "Version from a
// package"). `scripts/pack.ts` builds the tarball, which is installed globally into scratch
// prefixes with Bun (`BUN_INSTALL`) and with npm (`npm install -g --prefix`, with its own cache and
// user configuration), and the installed `acp-tui` is run: `--version`, `config --check`, a session
// with fake-agent given after `. --` under a PTY, and the first-launch prompt creating the file.
// The scratch prefixes sit inside a git work tree of their own, so `(package)` is shown to win
// over a surrounding repository's commit. Nothing touches the user's own prefixes or
// configuration: every run has its own HOME, XDG_CONFIG_HOME and XDG_STATE_HOME.
//
// Installing fetches the dependencies from the npm registry, and both installs take a while, so
// the file runs only when ACP_TUI_PACKAGE_TESTS=1 is set (`ACP_TUI_PACKAGE_TESTS=1 bun test
// packages/acp-tui/test/package/install.pty.test.ts`); otherwise it is skipped, saying why. npm
// must be on the PATH for its half.
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { startPty, type PtySession } from "../pty/harness.ts";
import { CARD_HEADER, promptText, READY } from "../pty/regions.ts";
import { homeEnv, WINDOWS } from "../windows.ts";

const ENABLED = process.env["ACP_TUI_PACKAGE_TESTS"] === "1";
if (!ENABLED) {
  console.log("install.pty.test.ts skipped: set ACP_TUI_PACKAGE_TESTS=1 to pack acp-tui and install it from the npm registry into scratch prefixes");
}

const ROOT = resolve(import.meta.dir, "../../../..");
const FAKE_AGENT = join(ROOT, "packages/fake-agent/src/main.ts");
const BUN = process.execPath;
const INSTALL_TIMEOUT = 600_000;
const RUN_TIMEOUT = 120_000;

function temp(prefix: string): string {
  return realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), prefix)));
}

function run(cmd: string[], cwd: string, env: Record<string, string | undefined>): { code: number; out: string; err: string } {
  const result = Bun.spawnSync(cmd, { cwd, env, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  return { code: result.exitCode ?? -1, out: result.stdout.toString(), err: result.stderr.toString() };
}

interface Install {
  readonly name: "bun" | "npm";
  /** The installed command. */
  readonly bin: string;
  /** The installed package's directory. */
  readonly packageDir: string;
}

let scratch = "";
const installs: Install[] = [];
let installErrors: string[] = [];

beforeAll(async () => {
  if (!ENABLED) return;
  scratch = temp("acp-tui-package-");
  // A git work tree around the prefixes, with a commit: acp-tui from a package must not show it.
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: join(scratch, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
  writeFileSync(join(scratch, "gitconfig"), "[user]\n\tname = test\n\temail = test@example.invalid\n");
  writeFileSync(join(scratch, "README"), "a repository around the prefixes\n");
  for (const args of [["init", "-q"], ["add", "README"], ["commit", "-q", "-m", "surrounding repository"]]) {
    const r = run(["git", ...args], scratch, gitEnv);
    if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.err}`);
  }

  const out = join(scratch, "pack");
  const packed = run([BUN, join(ROOT, "scripts", "pack.ts"), "--out", out], ROOT, process.env);
  if (packed.code !== 0) throw new Error(`pack failed: ${packed.err}`);
  const tarball = packed.out.trim().split(/\r?\n/).at(-1)!;

  // Bun: BUN_INSTALL points its global directory and bin at the scratch prefix.
  const bunHome = join(scratch, "bun");
  const bunAdd = run([BUN, "add", "-g", tarball], scratch, { ...process.env, BUN_INSTALL: bunHome });
  if (bunAdd.code === 0) {
    installs.push({ name: "bun", bin: join(bunHome, "bin", WINDOWS ? "acp-tui.exe" : "acp-tui"), packageDir: join(bunHome, "install", "global", "node_modules", "acp-tui") });
  } else installErrors.push(`bun add -g failed: ${bunAdd.err}`);

  // npm: its own prefix, cache and user configuration.
  const prefix = join(scratch, "npm");
  writeFileSync(join(scratch, "npmrc"), "");
  const npmEnv = { ...process.env, npm_config_cache: join(scratch, "npm-cache"), npm_config_userconfig: join(scratch, "npmrc"), npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false" };
  const npm = WINDOWS ? "npm.cmd" : "npm";
  const npmInstall = run([npm, "install", "-g", "--prefix", prefix, tarball], scratch, npmEnv);
  if (npmInstall.code === 0) {
    installs.push({
      name: "npm",
      bin: WINDOWS ? join(prefix, "acp-tui.cmd") : join(prefix, "bin", "acp-tui"),
      packageDir: WINDOWS ? join(prefix, "node_modules", "acp-tui") : join(prefix, "lib", "node_modules", "acp-tui"),
    });
  } else installErrors.push(`npm install -g failed: ${npmInstall.err}`);
}, INSTALL_TIMEOUT);

/** A home of its own, with a PATH of stubs: `bun` (this Bun, which the package's command runs
 *  on), `claude` (detected, never run: it leaves a marker if it is) and `bunx`, which runs
 *  fake-agent, so the `claude` entry the first-launch prompt writes starts fake-agent. */
function world() {
  const home = temp("acp-tui-package-home-");
  const bin = join(home, "bin");
  mkdirSync(bin);
  const marker = join(home, "claude-ran");
  if (!WINDOWS) {
    symlinkSync(BUN, join(bin, "bun"));
    writeFileSync(join(bin, "claude"), `#!/bin/sh\ntouch '${marker}'\n`);
    writeFileSync(join(bin, "bunx"), `#!/bin/sh\nexec '${BUN}' '${FAKE_AGENT}' --scenario basic\n`);
    chmodSync(join(bin, "claude"), 0o755);
    chmodSync(join(bin, "bunx"), 0o755);
  }
  const path = WINDOWS ? [bin, dirname(BUN), process.env["PATH"] ?? ""].join(";") : bin;
  const env: Record<string, string> = { ...homeEnv(home), PATH: path, XDG_CONFIG_HOME: join(home, "config"), XDG_STATE_HOME: join(home, "state"), ACP_TUI_PROMPT: "lines" };
  if (WINDOWS) for (const key of ["SystemRoot", "PATHEXT", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA"]) if (process.env[key]) env[key] = process.env[key]!;
  return { home, env, marker, file: join(home, "config", "acp-tui", "config.jsonc") };
}

/** The installed command as a command line (a `.cmd` shim runs through cmd.exe on Windows). */
function command(install: Install, ...args: string[]): string[] {
  return WINDOWS && install.bin.endsWith(".cmd") ? ["cmd.exe", "/d", "/s", "/c", install.bin, ...args] : [install.bin, ...args];
}

let session: PtySession | null = null;
afterEach(async () => {
  await session?.dispose();
  session = null;
});

describe.skipIf(!ENABLED)("Package install (tui-package)", () => {
  test("both installs succeeded, and neither installed a second Solid or Babel", () => {
    expect(installErrors).toEqual([]);
    expect(installs.map((i) => i.name)).toEqual(["bun", "npm"]);
    for (const install of installs) {
      expect(existsSync(install.bin)).toBe(true);
      const modules = install.name === "bun" ? dirname(install.packageDir) : join(install.packageDir, "node_modules");
      for (const name of ["solid-js", "@opentui/solid", "@opentui/keymap", "@babel/core", "acp-model"]) {
        expect(existsSync(join(modules, name))).toBe(false);
        expect(existsSync(join(dirname(install.packageDir), name))).toBe(false);
      }
      expect(existsSync(join(modules, "@opentui", "core"))).toBe(true);
    }
  });

  for (const which of ["bun", "npm"] as const) {
    describe(`installed with ${which}`, () => {
      const install = () => {
        const found = installs.find((i) => i.name === which);
        if (!found) throw new Error(`no ${which} install: ${installErrors.join("; ")}`);
        return found;
      };

      test("Version from a package: the first line is acp-tui <version> (package), inside another git work tree", () => {
        const w = world();
        const r = run(command(install(), "--version"), scratch, w.env);
        expect(r.err).toBe("");
        expect(r.code).toBe(0);
        const lines = r.out.trimEnd().split(/\r?\n/);
        expect(lines[0]).toBe(`acp-tui ${pkg.version} (package)`);
        expect(lines[1]).toBe(`bun ${Bun.version}`);
        expect(lines).toHaveLength(4);
      }, RUN_TIMEOUT);

      test("Installed from the tarball: config --check exits 0 and names acp-tui setup, not install-cli", () => {
        const w = world();
        const r = run(command(install(), "config", "--check"), w.home, w.env);
        expect(r.code).toBe(0);
        const text = r.out + r.err;
        expect(text).toContain("0 errors");
        expect(text).toContain("run acp-tui setup to create one");
        expect(text).not.toContain("install-cli");
      }, RUN_TIMEOUT);

      test("Leading separator lost: acp-tui -- some-agent arrives as some-agent, and the refusal gives the directory form", () => {
        const w = world();
        const r = run(command(install(), "--", "some-agent"), w.home, w.env);
        expect(r.code).toBe(1);
        expect(r.err).toContain("'some-agent' is not a configured harness or a directory");
        expect(r.err).toContain("to run a command, write acp-tui . -- <command>");
        expect(r.err).not.toContain("install-cli");
      }, RUN_TIMEOUT);

      // Skipped on Windows: the PTY parts use #!/bin/sh stubs and a PATH of stubs only; the
      // Windows check of the installed command is task 9.2's, in the VM.
      test.skipIf(WINDOWS)("Directory form: acp-tui . -- bun <fake-agent> --scenario basic draws the splash, answers a prompt and exits on Ctrl+D", async () => {
        const w = world();
        session = startPty(command(install(), ".", "--", "bun", FAKE_AGENT, "--scenario", "basic", "--delay-scale", "0"), { cols: 120, rows: 40, cwd: w.home, env: w.env });
        const s = session;
        await s.waitFor(/Harness: fake-agent/, 30_000);
        await s.waitFor(READY, 30_000);
        s.sendKeys({ text: "hello there" });
        await s.waitFor(() => promptText(s).join(" ").includes("hello there"), 10_000);
        s.sendKeys("Enter");
        await s.waitFor(/second paragraph/, 30_000);
        // The basic scenario asks one permission: after the card's typing-ahead guard, 1 selects
        // allow once and Enter answers it.
        await s.waitFor(CARD_HEADER, 30_000);
        await Bun.sleep(700);
        s.sendKeys({ text: "1" }, "Enter");
        await s.waitFor((p) => p.findLine(CARD_HEADER) < 0, 30_000);
        await s.waitFor(READY, 30_000);
        s.sendKeys("Ctrl+D");
        expect(await s.wait(15_000)).toBe(0);
      }, RUN_TIMEOUT);

      // Skipped on Windows: #!/bin/sh stubs for claude and bunx.
      test.skipIf(WINDOWS)("First run after a package install: with no configuration and claude on the PATH, accepting the checklist creates the file with the claude entry and the session starts", async () => {
        const w = world();
        session = startPty(command(install()), { cols: 120, rows: 30, cwd: w.home, env: w.env });
        const s = session;
        await s.waitFor(/claude/, 30_000);
        await s.waitFor(/Enter to accept/i, 30_000);
        s.sendKeys("Enter");
        await s.waitFor(READY, 60_000);
        s.sendKeys("Ctrl+D");
        expect(await s.wait(15_000)).toBe(0);
        const text = readFileSync(w.file, "utf8");
        expect(text).toMatch(/^ {4}"claude": \{$\n {6}"command": "bunx"/m);
        expect(existsSync(w.marker)).toBe(false);
        expect(s.scrollbackText().join("\n")).not.toContain("install-cli");
      }, RUN_TIMEOUT);
    });
  }
});
