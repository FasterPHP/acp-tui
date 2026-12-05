// `bun run install-cli`: puts an executable `acp-tui` on the PATH (mvp-configuration D15,
// tui-config "Installed command").
//
// What it writes is a small regular file, not a symlink and not a copy of the launcher: a `sh`
// stub that holds this checkout's absolute path and `exec`s the checkout's launcher
// (packages/acp-tui/bin/acp-tui). Because the stub only points at the checkout, `git pull`
// updates the command and nothing needs reinstalling; it is needed again only if the checkout
// moves. A regular file also satisfies the PhpStorm "AI Agents" plugin's resolver.
//
//   bun run install-cli [--dir <path>] [--force] [--harness <name>[,<name>...] [--default <name>]] [--plain]
//                                                    install (default ~/.local/bin)
//   bun run install-cli --uninstall [--dir <path>]   remove the stub it wrote
//
// On a terminal (stdin and stdout), with no `--harness` and no configuration file, it asks first
// which harnesses to enable (harness-setup D8; the checklist and default question of
// src/setup/prompt.ts, which import no OpenTUI): the answer is handed on as `--harness` and
// `--default` would be, a cancel (Esc, `q` or end of input) writes nothing and exits 1, and Ctrl+C
// exits 130. The questions are a keyboard list (arrows, Space, Enter) unless the terminal refuses
// raw input, `TERM` is `dumb`, `ACP_TUI_PROMPT=lines` is set or `--plain` is given, when they are
// asked line by line (setup-paseo-and-npm D1 and D3). `--harness` never asks, and an existing
// configuration is never asked about.
//
// What it prints after installing is blocks (setup-paseo-and-npm D4): a heading line, the values
// indented by two spaces, a blank line between blocks, paths home-shortened; a warning is a block of
// its own on stderr.
//
// It overwrites a file only if the file carries its own marker or is the phase-1a launcher
// (recognised by its header); any other file is kept unless `--force`. `--uninstall` removes
// only a stub carrying the marker. ACP_TUI_ROOT overrides the checkout path when the stub runs.
//
// The install also creates the user's configuration file when there is none (Marcus, 13 October
// 2026; tui-config "Installed command"): the commented default, `commentedDefault()`, the text
// `acp-tui config --print-default` prints, at the path acp-tui reads (`userConfigFile()`:
// `$XDG_CONFIG_HOME/acp-tui/config.jsonc`, else `~/.config/acp-tui/config.jsonc`). Anything
// already at that path is kept, whatever it is (an exclusive create, so not even a dangling
// symlink is written through), and `--force` does not change that: it is about the stub only.
// `--uninstall` leaves the configuration alone.
//
// `--harness` (install-harness-choice; tui-config "Harness choice at install") chooses the harnesses
// in effect in the file it creates: the same commented default with those examples uncommented and
// `default_agent_server` set to `--default`, else the first name given (src/config/harness-choice.ts
// checks the names, default-file.ts renders the file). Without it the file enables no harness
// (Marcus, 28 November 2026: "no default"), and the install says how to enable one: uncomment its
// entry, or remove the new file and rerun with `--harness`. It is checked before anything is written: an
// unknown name, a `--default` that is not among them or given without `--harness`, and either with
// `--uninstall`, exit 2 and write nothing. When the configuration already exists it is kept as
// always, the command is still installed, and a warning says what to change in the file by hand;
// the exit status stays 0, so rerunning the same line to repoint the command does not fail.
//
// Every install also writes `config.dist.jsonc` beside the configuration (interface-feedback D4;
// tui-config "Default configuration beside the user's file"): three `//` header lines naming the
// version (from the package's package.json), then the commented default. acp-tui never reads or
// watches it; it is there to compare with `config.jsonc` (or `acp-tui config --diff-default`). It is
// written through a temporary file and `renameOver`; anything at the path that is not a regular
// file is left alone; a failure is a warning and the install still exits 0. `--uninstall` removes
// it only when its first line starts with the header's first words, and leaves `config.jsonc`.
//
// On Windows (design D1 of windows-support; tui-config "Installed command on Windows") the stub is
// `acp-tui.cmd`, written to `%USERPROFILE%\.bun\bin` (which Bun's installer puts on the PATH): cmd
// and PowerShell cannot run an `sh` script. It runs `src/cli.ts` with the absolute path of the Bun
// that ran the install, and carries the same marker behind `rem`. `--uninstall` there removes only
// `acp-tui.cmd` with that marker, and leaves an old `sh` stub named `acp-tui` alone.
//
// The stub part imports only Node and Bun built-ins (and two small modules of the package that do
// the same: the platform paths and the PATH lookup helpers). The configuration part imports the
// package's configuration modules when it runs, so they need the checkout's dependencies
// (`bun install`).
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { configDirectory, pathsFor, pathWithin, userHome, windowsProfile, type Platform } from "../src/platform/paths.ts";
import { envValue } from "../src/agent/which.ts";
import { renameOver } from "../src/platform/replace-file.ts";
import type { HarnessChoice } from "../src/config/harness-choice.ts";

const MARKER_TEXT = "acp-tui-install-cli: written by `bun run install-cli`; rerun it to repoint, do not edit.";

/** The second line of every `sh` stub this script writes; what makes a file "its own". */
export const MARKER = `# ${MARKER_TEXT}`;

/** The second line of the Windows `.cmd` stub: the same marker behind `rem`. */
export const CMD_MARKER = `rem ${MARKER_TEXT}`;

const LAUNCHER_RELATIVE = "packages/acp-tui/bin/acp-tui";

/** The phase-1a launcher's second lines (before mvp-configuration, two header versions). */
const PHASE_1A_HEADERS = [
  "# Launcher for acp-tui: the `acp-tui` command on the PATH and the PhpStorm \"AI Agents\" menu",
  "# Launcher for the PhpStorm \"AI Agents\" menu entry (spike S8).",
];

export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

export function renderStub(root: string): string {
  return [
    "#!/bin/sh",
    MARKER,
    `root=\${ACP_TUI_ROOT:-${shellQuote(root)}}`,
    `launcher=$root/${LAUNCHER_RELATIVE}`,
    `[ -x "$launcher" ] || { echo "acp-tui: $launcher was not found (did the checkout move?); rerun 'bun run install-cli' in the checkout" >&2; exit 127; }`,
    `exec "$launcher" "$@"`,
    "",
  ].join("\n");
}

const CLI_RELATIVE_WINDOWS = "packages\\acp-tui\\src\\cli.ts";

/** Text for a batch file's `set "..."` or quoted command: `%` is the one character cmd expands
 *  inside quotes (a path can hold it), doubled to stand for itself. */
function batchQuoted(text: string): string {
  return text.replaceAll("%", "%%");
}

/**
 * The Windows stub (CRLF line endings, which cmd.exe reads most reliably). `bun` is the absolute
 * path of the Bun that ran the install, so nothing in the current directory can stand in for it.
 * The check is a `goto`, not a parenthesised block: a root such as `C:\Program Files (x86)\acp-tui`
 * would close the block early when `%root%` expands inside it. The message is built with delayed
 * expansion, which does not re-read `&` or `)` in the value; it is switched on only there, because
 * with it on the `!` in the user's own arguments would be eaten.
 */
export function renderCmdStub(root: string, bun: string): string {
  return [
    "@echo off",
    CMD_MARKER,
    "setlocal",
    'set "root=%ACP_TUI_ROOT%"',
    `if not defined root set "root=${batchQuoted(root)}"`,
    `if not exist "%root%\\${CLI_RELATIVE_WINDOWS}" goto :missing`,
    `"${batchQuoted(bun)}" "%root%\\${CLI_RELATIVE_WINDOWS}" -- %*`,
    "exit /b %ERRORLEVEL%",
    ":missing",
    "setlocal EnableDelayedExpansion",
    `echo acp-tui: !root!\\${CLI_RELATIVE_WINDOWS} was not found ^(did the checkout move?^); rerun 'bun run install-cli' in the checkout 1>&2`,
    "exit /b 127",
    "",
  ].join("\r\n");
}

export type Ownership = "stub" | "phase-1a" | "foreign";

/** Whose file this is, judged from its first two lines (either line ending). */
export function classify(content: string): Ownership {
  const [first, second] = content.split(/\r?\n/, 2);
  if (first === "#!/bin/sh" && second === MARKER) return "stub";
  if (first === "@echo off" && second === CMD_MARKER) return "stub";
  if (first === "#!/usr/bin/env bash" && second !== undefined && PHASE_1A_HEADERS.some((h) => second.startsWith(h))) {
    return "phase-1a";
  }
  return "foreign";
}

interface Parsed {
  dir: string;
  force: boolean;
  uninstall: boolean;
  help: boolean;
  /** Each `--harness` value as given (a name or a comma-separated list). */
  harness: string[];
  default?: string;
  /** `--plain`: the questions line by line instead of the keyboard list. */
  plain: boolean;
}

/**
 * Where the stub goes by default: `~/.local/bin`, or on Windows Bun's own bin directory,
 * `%USERPROFILE%\\.bun\\bin`, which Bun's installer puts on the user's PATH.
 */
export function defaultDirectory(env: Record<string, string | undefined>, platform: Platform = process.platform): string {
  if (platform === "win32") return pathsFor(platform).join(windowsProfile(env), ".bun", "bin");
  return pathsFor(platform).join(env["HOME"] || homedir(), ".local/bin");
}

function parse(argv: readonly string[], dir: string): Parsed {
  const parsed: Parsed = { dir, force: false, uninstall: false, help: false, harness: [], plain: false };
  const value = (i: number, flag: string, what: string): string => {
    const next = argv[i];
    if (next === undefined || next === "" || next.startsWith("--")) throw new Error(`${flag} needs ${what}`);
    return next;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--force") parsed.force = true;
    else if (arg === "--plain") parsed.plain = true;
    else if (arg === "--harness") parsed.harness.push(value(++i, "--harness", "a harness name, or names separated by commas"));
    else if (arg.startsWith("--harness=")) parsed.harness.push(arg.slice("--harness=".length));
    else if (arg === "--default") parsed.default = value(++i, "--default", "a harness name");
    else if (arg.startsWith("--default=")) {
      parsed.default = arg.slice("--default=".length);
      if (parsed.default === "") throw new Error("--default needs a harness name");
    }
    else if (arg === "--uninstall") parsed.uninstall = true;
    else if (arg === "--help" || arg === "-h") parsed.help = true;
    else if (arg === "--dir") {
      const value = argv[++i];
      if (value === undefined || value === "") throw new Error("--dir needs a directory");
      parsed.dir = resolve(value);
    } else if (arg.startsWith("--dir=")) parsed.dir = resolve(arg.slice("--dir=".length));
    else throw new Error(`unknown argument ${arg}`);
  }
  if (parsed.uninstall && (parsed.harness.length > 0 || parsed.default !== undefined)) {
    throw new Error("--harness and --default choose what a new configuration holds; --uninstall takes only --dir");
  }
  if (parsed.default !== undefined && parsed.harness.length === 0) throw new Error("--default needs --harness, naming the harnesses to put in effect");
  return parsed;
}

const HELP = `Usage: bun run install-cli [--dir <path>] [--force] [--harness <name>[,<name>...] [--default <name>]] [--plain]
       bun run install-cli --uninstall [--dir <path>]

Installs an \`acp-tui\` command (default directory ~/.local/bin) that runs this checkout's
launcher. Run it once: a git pull updates the command, and it is needed again only if the
checkout moves. A file it did not write is kept unless --force (the phase-1a launcher is
replaced without it). --uninstall removes only a command this script wrote.

On Windows the command is acp-tui.cmd and the default directory is %USERPROFILE%\\.bun\\bin,
where Bun's installer already put a directory on your PATH.

It also creates your configuration file, $XDG_CONFIG_HOME/acp-tui/config.jsonc (else
~/.config/acp-tui/config.jsonc; on Windows %APPDATA%\\acp-tui\\config.jsonc), with every setting
at its default, when there is none. Without --harness it enables no harness: every harness is
a commented example, which you uncomment to enable. An existing configuration is never
replaced, not even with --force, and --uninstall leaves it alone.

On a terminal, with no --harness and no configuration yet, it first asks which harnesses to
enable (the ones found on your PATH are ticked): arrows move, Space ticks, Enter accepts, and
Esc cancels, and nothing is installed. --plain (or ACP_TUI_PROMPT=lines) asks line by line
instead, where you type numbers or names and q cancels.

--harness claude,codex puts those harnesses in effect in the new configuration, and makes
--default (else the first one named) the harness a plain \`acp-tui\` starts. It takes the names
of the examples in \`acp-tui config --print-default\`, such as auggie, claude, codex, opencode
and agy. Install the harness itself too. If the configuration already exists, it is
kept, install-cli asks nothing, and it says to run \`acp-tui setup --harness <names>\`.

Every install also writes config.dist.jsonc beside it: the default configuration of this
version, never read by acp-tui, for comparison with your config.jsonc (or run
\`acp-tui config --diff-default\`). --uninstall removes it, unless it is not the one this
script wrote.
`;

function lstatOrNull(path: string): ReturnType<typeof lstatSync> | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

/** Whether `dir` is one of the PATH's entries; on Windows the comparison ignores case and the
 *  kind of separator, and an entry may be quoted (`"C:\\tools"`). */
export function onPath(dir: string, pathVariable: string | undefined, platform: Platform = process.platform): boolean {
  if (platform === "win32") {
    const rules = pathsFor(platform);
    const wanted = rules.resolve(dir);
    return (pathVariable ?? "")
      .split(rules.delimiter)
      .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
      .filter(Boolean)
      .map((entry) => rules.resolve(entry))
      .some((entry) => pathWithin(entry, wanted, platform) && pathWithin(wanted, entry, platform));
  }
  const wanted = safeRealpath(dir);
  return (pathVariable ?? "")
    .split(pathsFor(platform).delimiter)
    .filter(Boolean)
    .some((entry) => resolve(entry) === resolve(dir) || safeRealpath(entry) === wanted);
}

function safeRealpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** The package's configuration modules, imported when needed (see the header). */
async function configModules(): Promise<{
  userConfigFile: (env: Record<string, string | undefined>) => string;
  commentedDefault: (platform?: NodeJS.Platform, choice?: HarnessChoice) => string;
}> {
  const sources = await import("../src/config/sources.ts");
  const defaults = await import("../src/config/default-file.ts");
  return { userConfigFile: sources.userConfigFile, commentedDefault: defaults.commentedDefault };
}

export type ConfigOutcome = import("../src/setup/write.ts").ConfigOutcome;

/**
 * Creates the user's configuration file with the commented default unless something is already
 * at its path (src/setup/write.ts, shared with `acp-tui setup` and the first-launch prompt): the
 * directories it makes and the file are owner-only. Imported when it runs, as the other
 * configuration modules are (see the header).
 */
export async function createConfiguration(env: Record<string, string | undefined>, choice?: HarnessChoice): Promise<ConfigOutcome> {
  const { createConfiguration: create } = await import("../src/setup/write.ts");
  return create(env, choice, process.platform, "install-cli");
}

export const DIST_FILE_NAME = "config.dist.jsonc";

/** The first words of the dist file's first line; what makes the file this script's own. */
export const DIST_HEADER_START = "// The default configuration of acp-tui ";

/** The dist file's path: beside the user's configuration file. */
export function distConfigurationFile(env: Record<string, string | undefined>, platform: Platform = process.platform): string {
  return pathsFor(platform).join(configDirectory(env, platform), DIST_FILE_NAME);
}

function packageVersion(): string {
  const text = readFileSync(join(import.meta.dir, "../package.json"), "utf8");
  return (JSON.parse(text) as { version: string }).version;
}

/** The dist file's whole text: three comment lines naming the version, then the commented default. */
export function distContent(version: string, commentedDefault: string): string {
  return [
    `${DIST_HEADER_START}${version}, written by install-cli on every install.`,
    "// It is never read. Compare it with config.jsonc to see new and changed settings",
    "// (or run acp-tui config --diff-default).",
    "",
  ].join("\n") + commentedDefault;
}

/**
 * Writes the dist file at `file` (design D4): a temporary file beside it (0600), then a rename over
 * the old one. Returns `ok`, or the reason it was not written (for a warning), never a throw.
 */
export async function writeDistConfiguration(file: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const warn = (reason: string) => ({ ok: false as const, reason });
  const temporary = join(dirname(file), `.${DIST_FILE_NAME}.${process.pid}.tmp`);
  try {
    const existing = lstatOrNull(file);
    if (existing && !existing.isFile()) return warn("it is not a regular file; left alone");
    const { commentedDefault } = await configModules();
    writeFileSync(temporary, distContent(packageVersion(), commentedDefault()), { flag: "w", mode: 0o600 });
    renameOver(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    return warn(error instanceof Error ? error.message : String(error));
  }
  return { ok: true };
}

/** Removes the dist file when it is the one this script wrote (its first line starts as the header does). */
function removeDistConfiguration(file: string, io: Io): void {
  try {
    const existing = lstatOrNull(file);
    if (!existing || !existing.isFile()) return;
    if (!readFileSync(file, "utf8").split(/\r?\n/, 1)[0]!.startsWith(DIST_HEADER_START)) return;
    rmSync(file);
    io.stdout(`install-cli: removed ${file}\n`);
  } catch (error) {
    io.stderr(`install-cli: warning: could not remove ${file}: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

export interface Io {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Whether stdin and stdout are terminals: the checklist is asked only when both are. False when
   *  not given, so a caller that names neither never asks. */
  stdinIsTTY?: boolean;
  stdoutIsTTY?: boolean;
  /** Where the line prompt is written and answered; default the process's own streams, opened only
   *  when a line question is asked. Given alone (no `keys`), the questions are asked line by line. */
  prompt?: import("../src/setup/prompt.ts").PromptIo & { close?(): void };
  /** Opens raw input for the keyboard list; default the process's own terminal. `null` from it
   *  means the terminal refused, and the line prompt is used. */
  keys?: () => import("../src/setup/keys/terminal.ts").KeyTerminal | null;
}

/**
 * Prints blocks (setup-paseo-and-npm D4): a heading line, then each value indented by two spaces,
 * and a blank line before every block but the first, on the block's own stream.
 */
function blockPrinter(io: Io, afterQuestion = false) {
  // After a question the first block follows one blank line, as every later block does.
  let first = !afterQuestion;
  const print = (write: (text: string) => void, heading: string, values: readonly string[]) => {
    write(`${first ? "" : "\n"}${heading}\n${values.map((v) => `  ${v}\n`).join("")}`);
    first = false;
  };
  return {
    out: (heading: string, values: readonly string[] = []) => print(io.stdout, heading, values),
    warn: (heading: string, values: readonly string[] = []) => print(io.stderr, `install-cli: warning: ${heading}`, values),
    fail: (heading: string, values: readonly string[] = []) => print(io.stderr, `install-cli: ${heading}`, values),
    /** Text that is not a block (a note of its own lines), after a blank line. */
    text: (text: string) => {
      io.stdout(`${first ? "" : "\n"}${text}`);
      first = false;
    },
  };
}

/** The process's own `Io`: the streams, and whether they are terminals. */
function processIo(): Io {
  return {
    stdout: (t) => void process.stdout.write(t),
    stderr: (t) => void process.stderr.write(t),
    stdinIsTTY: process.stdin.isTTY === true,
    stdoutIsTTY: process.stdout.isTTY === true,
  };
}

/**
 * The question at install (harness-setup D8): the checklist of the harnesses found on the PATH and
 * the default question, when the install is on a terminal. The prompt modules import no OpenTUI
 * (the header's rule), and are loaded only when the question is asked.
 */
async function askChoice(
  io: Io,
  env: Record<string, string | undefined>,
  platform: Platform,
  plain: boolean,
): Promise<{ outcome: import("../src/setup/prompt.ts").PromptOutcome; detections: readonly Detection[] }> {
  const { detectHarnesses } = await import("../src/setup/detect.ts");
  const { openPrompter, lineIo } = await import("../src/setup/prompt.ts");
  // An injected line reader without `keys` (the tests' scripted user) means the line prompt.
  const keys = io.keys ?? (io.prompt !== undefined ? () => null : undefined);
  const prompter = openPrompter({ plain, env, ...(keys !== undefined ? { keys } : {}), lines: () => io.prompt ?? lineIo() });
  // `r` in the keyboard checklist looks again; the report uses the latest detections.
  let detections: readonly Detection[] = [];
  const detect = () => (detections = detectHarnesses({ env, platform }));
  try {
    const outcome = await prompter.harnessChoice({ detections: detect(), redetect: detect, platform, home: userHome(env, platform) });
    return { outcome, detections };
  } finally {
    prompter.close();
  }
}

type Detection = import("../src/setup/detect.ts").HarnessDetection;

/** The `acp-tui setup` line that applies a choice to an existing file. */
function setupLine(choice: HarnessChoice): string {
  return `acp-tui setup --harness ${choice.enabled.join(",")}${choice.enabled.length > 1 ? ` --default ${choice.defaultName}` : ""}`;
}

/** Runs the installer; resolves to the process exit code. */
export async function main(
  argv: readonly string[],
  io: Io = processIo(),
  env: Record<string, string | undefined> = process.env,
  platform: Platform = process.platform,
): Promise<number> {
  const windows = platform === "win32";
  let parsed: Parsed;
  try {
    parsed = parse(argv, defaultDirectory(env, platform));
  } catch (error) {
    io.stderr(`install-cli: ${error instanceof Error ? error.message : String(error)}\n\n${HELP}`);
    return 2;
  }
  if (parsed.help) {
    io.stdout(HELP);
    return 0;
  }
  // The harness choice is checked before anything is written (see the header).
  let choice: HarnessChoice | undefined;
  const module = await import("../src/config/harness-choice.ts");
  const harnessList = module.harnessList;
  if (parsed.harness.length > 0) {
    try {
      choice = module.harnessChoice(module.splitHarnessNames(parsed.harness), parsed.default);
    } catch (error) {
      io.stderr(`install-cli: ${error instanceof Error ? error.message : String(error)}; nothing was installed\n`);
      return 2;
    }
  }

  // On Windows an old `sh` stub named `acp-tui` (from before this script wrote `.cmd` files) is a
  // different file and is never touched.
  const target = join(parsed.dir, windows ? "acp-tui.cmd" : "acp-tui");
  const existing = lstatOrNull(target);

  if (parsed.uninstall) {
    // The configuration is the user's and stays (tui-config "Installed command"); nothing here
    // reads or names it. The dist file is this script's own, and goes whatever the command's state.
    // (Like createConfiguration, it follows the running platform: `platform` is for the stub only.)
    removeDistConfiguration(distConfigurationFile(env), io);
    if (!existing) {
      io.stdout(`install-cli: nothing to remove: ${target} does not exist\n`);
      return 0;
    }
    if (!existing.isFile() || classify(readFileSync(target, "utf8")) !== "stub") {
      io.stderr(`install-cli: ${target} was not written by install-cli; leaving it alone\n`);
      return 1;
    }
    rmSync(target);
    io.stdout(`install-cli: removed ${target}\n`);
    return 0;
  }

  const root = safeRealpath(resolve(import.meta.dir, "../../.."));
  const required = join(root, windows ? "packages/acp-tui/src/cli.ts" : LAUNCHER_RELATIVE);
  if (!existsSync(required)) {
    io.stderr(`install-cli: ${required} does not exist; is this a complete acp-tui checkout?\n`);
    return 1;
  }

  let replaced: Ownership | null = null;
  if (existing) {
    replaced = existing.isFile() ? classify(readFileSync(target, "utf8")) : "foreign";
    if (replaced === "foreign" && !parsed.force) {
      io.stderr(
        `install-cli: ${target} exists and was not written by install-cli or the phase-1a launcher; leaving it alone.\n` +
          `Run \`bun run install-cli --force\` to replace it, or \`--dir <path>\` to install elsewhere.\n`,
      );
      return 1;
    }
  }

  // The question comes before anything is written, so a cancel leaves nothing behind (harness-setup
  // D8). With a configuration already there the install never edits it, so it asks nothing.
  let asked = false;
  let detections: readonly Detection[] | undefined;
  if (choice === undefined && io.stdinIsTTY === true && io.stdoutIsTTY === true && !lstatOrNull((await configModules()).userConfigFile(env))) {
    const asking = await askChoice(io, env, platform, parsed.plain);
    const answer = asking.outcome;
    detections = asking.detections;
    if (answer.kind === "cancel") {
      io.stderr("install-cli: cancelled; nothing was installed\n");
      return 1;
    }
    if (answer.kind === "choice") choice = answer.choice;
    asked = true;
  }

  mkdirSync(parsed.dir, { recursive: true });
  // Write beside the target and rename over it, so a running copy is never half-written and a
  // forced replacement of a symlink replaces the link rather than its destination.
  const temporary = join(dirname(target), `.acp-tui.${process.pid}.tmp`);
  writeFileSync(temporary, windows ? renderCmdStub(root, process.execPath) : renderStub(root));
  if (!windows) chmodSync(temporary, 0o755);
  renameSync(temporary, target);

  const { withTilde } = await import("../src/agent/examples.ts");
  const home = userHome(env, platform);
  const short = (path: string) => withTilde(path, home, platform);
  const blocks = blockPrinter(io, asked);
  const what = replaced === "phase-1a" ? " (replacing the phase-1a launcher)" : replaced === "foreign" ? " (forced)" : "";
  blocks.out(`install-cli: installed the acp-tui command${what}`, [short(target), `runs ${short(required)}`, ...(windows ? [`with ${short(process.execPath)}`] : [])]);
  if (!onPath(parsed.dir, envValue(env, "PATH", platform), platform)) {
    blocks.warn(`${short(parsed.dir)} is not on your PATH`, ["so `acp-tui` will not be found until you add it"]);
  }

  let outcome: ConfigOutcome;
  try {
    outcome = await createConfiguration(env, choice);
  } catch (error) {
    blocks.fail("the command is installed, but the configuration file was not created", [
      error instanceof Error ? error.message : String(error),
      "Rerun `bun run install-cli` once that is fixed, or save the output of `acp-tui config --print-default` as your configuration file yourself.",
    ]);
    return 1;
  }
  const file = short(outcome.file);
  if (outcome.created) {
    // The names in the file's order, whatever order they were given or ticked in.
    const harnesses = choice ? [`harnesses  ${choice.enabled.join(", ")}`, `default    ${choice.defaultName}`] : [];
    blocks.out("install-cli: created your configuration", [file, ...harnesses]);
    if (!choice) blocks.text((await import("../src/agent/examples.ts")).noHarnessNote());
    else {
      // As `acp-tui setup` reports: each chosen harness not on the PATH with its install line, and a
      // warning when the default is one of them (the PATH looked up, nothing run).
      const apply = await import("../src/setup/apply.ts");
      const found = detections ?? (await import("../src/setup/detect.ts")).detectHarnesses({ env, platform });
      const install = choice.enabled.flatMap((name) => apply.notInstalledLine(name, found) ?? []);
      if (install.length > 0) blocks.out(`install-cli: ${apply.REPORT_HEADINGS.install}`, install);
      const missingDefault = apply.defaultNotInstalledLine(choice.defaultName, found);
      if (missingDefault !== null) blocks.warn("the default harness is not installed", [missingDefault]);
    }
  } else blocks.out("install-cli: kept your existing configuration", [file]);
  if (!outcome.created && choice) {
    blocks.warn("--harness was not applied, because a configuration already exists and is never replaced", [
      `Run \`${setupLine(choice)}\` to apply it.`,
      `Or, to use ${harnessList(choice.enabled)}, add ${choice.enabled.length === 1 ? "its entry" : "their entries"} under agent_servers in ${file}`,
      `(the lines are in ${DIST_FILE_NAME} beside it, or in acp-tui config --print-default) and set "default_agent_server": "${choice.defaultName}".`,
      "Or move the file away and run install-cli again.",
    ]);
  }
  const distFile = join(dirname(outcome.file), DIST_FILE_NAME);
  const dist = await writeDistConfiguration(distFile);
  if (dist.ok) blocks.out("install-cli: wrote the default configuration of this version, for comparison", [short(distFile)]);
  else blocks.warn(`could not write ${short(distFile)}`, [dist.reason]);
  return 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2), processIo()));
