// The `move-to-paseo` skill in `acp-tui setup paseo` (spec tui-paseo-setup "Agent skill offered" and
// "Skill installed only through the bridge"). paseo-acp-bridge 0.3.0 added
// `paseo-acp-bridge install-skill`, which writes ~/.agents/skills/move-to-paseo/SKILL.md (with a marker
// line naming its version) and links it into Claude Code's skills directory. acp-tui never writes those
// files itself:
//
// - Which bridges have it: the version the bridge reported in `initialize` (`agentInfo.version`), 0.3.0
//   or later; when the bridge gave none (it failed or did not answer), `<bridge> --help` naming
//   `install-skill`, within a bound.
// - Its state: read from the marker in SKILL.md, never by running anything.
// - The step: when the skill is not installed or older than the bridge, setup's own last step, after
//   the harness questions and writes (and after its line reader has let go of the terminal): a muted
//   heading, then `<bridge> install-skill` runs with the terminal's input and output and never with
//   `--yes`, so the bridge lists its actions and asks its one question; setup asks nothing about the
//   skill itself. The outcome is named from its exit status and the marker read again.
//
// Nothing here loads OpenTUI or Solid (test/setup/import-graph.test.ts).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { scriptSpawn } from "../../agent/command-script.ts";
import { resolveArgv, type Env } from "../../agent/which.ts";

/** The first bridge version with `install-skill`. */
export const SKILL_MIN_BRIDGE = "0.3.0";
/** How long `<bridge> --help` may take when the bridge's version is not known. */
export const SKILL_HELP_MS = 5_000;
/** The bridge's subcommand. */
export const INSTALL_SKILL = "install-skill";
/** The marker the bridge writes into SKILL.md (followed by its version). */
export const SKILL_MARKER = "<!-- Written by paseo-acp-bridge install-skill";

/** What is installed: nothing, a SKILL.md the bridge wrote (with its version), or one it did not. */
export type SkillInstalled = { readonly kind: "none" } | { readonly kind: "bridge"; readonly version: string } | { readonly kind: "foreign" };

/** The skill part of the check: shown only for a bridge that has `install-skill`. */
export interface SkillCheck {
  /** The bridge's version from `initialize`, else null (known only through `--help`). */
  readonly bridgeVersion: string | null;
  readonly installed: SkillInstalled;
}

/** The numbers of a version (`0.3.1`, `0.3.1-beta.1`), or null. */
function versionNumbers(version: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Whether `version` is `min` or later (a version that cannot be read is not). */
export function versionAtLeast(version: string, min: string): boolean {
  const a = versionNumbers(version);
  const b = versionNumbers(min);
  if (a === null || b === null) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return true;
}

/** The skill's file, under the home the bridge uses (`HOME`, else the account's home). */
export function skillFile(env: Env): string {
  const home = env.HOME !== undefined && env.HOME !== "" ? env.HOME : env.USERPROFILE !== undefined && env.USERPROFILE !== "" ? env.USERPROFILE : homedir();
  return join(home, ".agents", "skills", "move-to-paseo", "SKILL.md");
}

/** What SKILL.md says about the skill, read from its marker line. */
export function readSkillInstalled(env: Env, read: (path: string) => string = (p) => readFileSync(p, "utf8")): SkillInstalled {
  let text: string;
  try {
    text = read(skillFile(env));
  } catch {
    return { kind: "none" };
  }
  const at = text.indexOf(SKILL_MARKER);
  if (at < 0) return { kind: "foreign" };
  // `install-skill 0.3.1. Remove with: ...`: the version, without the sentence's full stop.
  const match = /^\s+(\S+)/.exec(text.slice(at + SKILL_MARKER.length));
  const version = match ? match[1]!.replace(/\.+$/, "") : "";
  return versionNumbers(version) !== null ? { kind: "bridge", version } : { kind: "foreign" };
}

/** Whether the bridge reported in `initialize` has `install-skill`. */
export const bridgeHasSkill = (version: string | null): boolean => version !== null && versionAtLeast(version, SKILL_MIN_BRIDGE);

/** Whether `<bridge> --help` names `install-skill`, within `timeoutMs`: for a bridge whose version is
 *  not known. Its input is closed, so a program that is no bridge ends at once. */
export async function helpNamesSkill(command: readonly string[], options: { readonly env: Env; readonly platform: NodeJS.Platform; readonly timeoutMs?: number }): Promise<boolean> {
  let proc: Bun.Subprocess<"ignore", "pipe", "ignore">;
  try {
    const argv = resolveArgv([...command, "--help"], { env: options.env, platform: options.platform });
    const spawn = scriptSpawn(argv, { platform: options.platform, env: options.env });
    proc = Bun.spawn({ cmd: spawn.cmd, ...(spawn.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}), env: { ...options.env }, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  } catch {
    return false;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), options.timeoutMs ?? SKILL_HELP_MS);
  });
  try {
    const text = await Promise.race([new Response(proc.stdout).text(), timeout]);
    return text !== null && text.includes(INSTALL_SKILL);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    proc.kill();
  }
}

/** Whether the installed skill is the bridge's own version (not when the bridge's is unknown). */
export function skillCurrent(skill: SkillCheck): boolean {
  return skill.installed.kind === "bridge" && skill.bridgeVersion !== null && versionNumbers(skill.installed.version)?.join(".") === versionNumbers(skill.bridgeVersion)?.join(".");
}

/** Whether there is something `install-skill` could install or update. */
export function skillWanted(skill: SkillCheck): boolean {
  return skill.installed.kind !== "foreign" && !skillCurrent(skill);
}

/** The `skill` line's value in the components block. */
export function skillStateText(skill: SkillCheck): string {
  const installed = skill.installed;
  if (installed.kind === "none") return "not installed";
  if (installed.kind === "foreign") return "a move-to-paseo skill not written by the bridge is there";
  if (skill.bridgeVersion !== null && !skillCurrent(skill)) return `installed ${installed.version}, the bridge has ${skill.bridgeVersion}`;
  return `installed ${installed.version}`;
}

/** The line under the `skill` line when setup does not hand over to `install-skill` (no terminal,
 *  `--yes` or `--check`): the command to run. */
export const skillCommandLine = (program: string): string => `run ${program} ${INSTALL_SKILL} to install it`;

/** The step's heading, drawn muted on a terminal; the bridge's own listing and question follow it. */
export const SKILL_STEP_HEADING = "Skill: move-to-paseo, for harnesses run directly";

/** Runs the bridge's `install-skill` with the terminal; resolves with its exit status. */
export type SkillRunner = (argv: readonly string[], options: { readonly env: Env; readonly platform: NodeJS.Platform }) => Promise<number>;

/** The default runner: the terminal's input and output inherited, waited for. */
export const runWithTerminal: SkillRunner = async (argv, options) => {
  const resolved = resolveArgv(argv, { env: options.env, platform: options.platform });
  const spawn = scriptSpawn(resolved, { platform: options.platform, env: options.env });
  const proc = Bun.spawn({ cmd: spawn.cmd, ...(spawn.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}), env: { ...options.env }, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  return await proc.exited;
};

/** The bridge's `install-skill` command: the configured program (and its leading words), never
 *  the bridge's own options and never `--yes`. */
export const installSkillArgv = (bridgeCommand: readonly string[]): string[] => [...bridgeCommand, INSTALL_SKILL];

/** Hands the terminal to `install-skill` and names the outcome in one line. `failed` is true only
 *  when the bridge could not be started or ended with a status other than 0 or 1; its status 1 (the
 *  user declined, or a file it did not write is in the way, which it reports itself) is not a
 *  failure of setup. */
export async function handOverSkill(
  bridgeCommand: readonly string[],
  options: { readonly env: Env; readonly platform: NodeJS.Platform; readonly run?: SkillRunner; readonly read?: (path: string) => string },
): Promise<{ readonly line: string; readonly failed: boolean }> {
  const before = readSkillInstalled(options.env, options.read);
  let code: number;
  try {
    code = await (options.run ?? runWithTerminal)(installSkillArgv(bridgeCommand), { env: options.env, platform: options.platform });
  } catch (error) {
    return { line: `The move-to-paseo skill was not installed: ${bridgeCommand[0]} ${INSTALL_SKILL} could not be started (${error instanceof Error ? error.message.split("\n")[0] : String(error)}).`, failed: true };
  }
  const after = readSkillInstalled(options.env, options.read);
  if (code === 0) return { line: after.kind === "bridge" ? `The move-to-paseo skill is installed (${after.version}).` : "paseo-acp-bridge install-skill finished; nothing was installed.", failed: false };
  const unchanged = JSON.stringify(before) === JSON.stringify(after);
  if (code === 1) {
    return unchanged
      ? { line: "The move-to-paseo skill was not installed; nothing was installed.", failed: false }
      : { line: `paseo-acp-bridge install-skill ended with status 1; check ${skillFile(options.env)}.`, failed: false };
  }
  return { line: `paseo-acp-bridge install-skill failed with status ${code}${unchanged ? "; nothing was installed" : `; check ${skillFile(options.env)}`}.`, failed: true };
}
