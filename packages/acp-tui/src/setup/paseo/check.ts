// The checks of `acp-tui setup paseo` (setup-paseo-and-npm, design D5 and D6; spec tui-paseo-setup
// "Paseo checks", "Install and start lines for what is missing" and "Daemon checked through the
// bridge"):
//
// - Paseo: the `paseo` program on the `PATH` (looked up, never run), or Paseo Desktop by the
//   bridge's own rules (`desktopInstalled` in the bridge's src/daemon.ts, repeated here since
//   acp-tui cannot import the bridge): on macOS the app bundle in `/Applications` or
//   `~/Applications`, on Linux a `paseo-desktop` program on the `PATH` or a `paseo*.desktop` file in
//   an `applications` directory under `XDG_DATA_HOME` or `XDG_DATA_DIRS`; on Windows not checked.
// - The bridge: `paseo.command[0]` on the `PATH` (a path is used as written), as a session finds it.
// - The daemon and its providers: the bridge is started as for a session but with no `--provider`,
//   asked `initialize` (its `_meta.paseo.daemon`) and, when the daemon is connected and the bridge
//   lists the `providers` extension, `_paseo/providers/list`; then ended as on exit (its stdin
//   closed, then its process tree ended), all within one bound (10 s): a bridge that does not
//   answer in time is reported so and treated as a daemon that does not answer.
//
// Every lookup takes its environment and platform from the options, so tests never see the host's
// Paseo. The bridge itself is started as for a session: resolved on the options' `PATH`, it runs with
// acp-tui's own environment. Nothing here loads OpenTUI or Solid (test/setup/import-graph.test.ts).
import { existsSync, readdirSync } from "node:fs";
import { delimiter, join, posix } from "node:path";
import { parsePaseoAgentMeta, type PaseoDaemonInfo } from "acp-model";
import { DEFAULT_PASEO_BRIDGE, type PaseoBridgeSettings } from "../../agent/catalogue.ts";
import { createConnection, initializeAgent, type AcpClient } from "../../agent/connection.ts";
import { killProcessTree } from "../../agent/kill-tree.ts";
import { launchAgent, type LaunchedAgent } from "../../agent/launch.ts";
import { isPathCommand, resolveProgram, type Env, type WhichFunction } from "../../agent/which.ts";
import { paseoRunOf } from "../../agent/transport.ts";
import { oneLine } from "../../session/session-index.ts";
import { bridgeHasSkill, helpNamesSkill, readSkillInstalled, SKILL_HELP_MS, skillCommandLine, skillStateText, skillWanted, type SkillCheck } from "./skill.ts";

/** How long the daemon check may take, from the bridge's start to its end. */
export const DAEMON_CHECK_MS = 10_000;
/** The extension method that lists the daemon's providers. */
export const PROVIDERS_LIST_METHOD = "_paseo/providers/list";
/** How long the bridge has to leave after its stdin closes before its process tree is ended. */
const END_GRACE_MS = 500;

/** One provider the daemon offers, as `_paseo/providers/list` gives it. */
export interface DaemonProvider {
  readonly id: string;
  readonly label: string;
  /** Paseo's status: `ready`, `loading`, `error` or `unavailable`. */
  readonly status: string;
}

/** Whether Paseo offers a provider for new sessions: not when it reports it `unavailable` or in
 *  `error` (a provider still `loading` counts as available). */
export function providerAvailable(provider: Pick<DaemonProvider, "status">): boolean {
  return provider.status !== "unavailable" && provider.status !== "error";
}

/** What the daemon check found. */
export type DaemonCheck =
  /** The bridge is not installed, so the daemon was not asked. */
  | { readonly state: "not-checked" }
  /** The bridge reported the daemon (with the providers when it listed them, else null). */
  | { readonly state: "connected" | "unreachable"; readonly daemon: PaseoDaemonInfo; readonly providers: readonly DaemonProvider[] | null }
  /** The bridge did not answer within the bound. */
  | { readonly state: "no-answer"; readonly seconds: number }
  /** The bridge could not be started, exited, or answered without Paseo's metadata. */
  | { readonly state: "failed"; readonly reason: string };

export interface PaseoCheck {
  /** Where the `paseo` program is, else null. */
  readonly cli: string | null;
  /** Whether Paseo Desktop is installed; null where it is not checked (Windows). */
  readonly desktop: boolean | null;
  /** The bridge's program as configured (`paseo.command[0]`). */
  readonly bridgeCommand: string;
  /** Where the bridge is, else null. */
  readonly bridge: string | null;
  readonly daemon: DaemonCheck;
  /** The `move-to-paseo` skill, for a bridge that has `install-skill` (else null). */
  readonly skill: SkillCheck | null;
}

/** Starts the bridge; default `launchAgent`. */
export type BridgeLauncher = (command: readonly string[], options: { readonly env: Env; readonly platform: NodeJS.Platform }) => LaunchedAgent;

export interface PaseoCheckOptions {
  /** The user's `paseo` section (defaults filled in); default `paseo-acp-bridge`. */
  readonly bridge?: PaseoBridgeSettings;
  /** Where `PATH`, `HOME`, `XDG_DATA_HOME` and `XDG_DATA_DIRS` come from; default `process.env`. */
  readonly env?: Env;
  readonly platform?: NodeJS.Platform;
  /** The directory a relative `PATH` entry is read against; default the user's home. */
  readonly home?: string;
  /** The `PATH` lookup; default `Bun.which`. */
  readonly which?: WhichFunction;
  /** Paseo Desktop's checks: whether a path exists, and a directory's entries. */
  readonly exists?: (path: string) => boolean;
  readonly list?: (dir: string) => string[];
  /** The daemon check's bound; default `DAEMON_CHECK_MS`. */
  readonly timeoutMs?: number;
  readonly launch?: BridgeLauncher;
  /** The bound of `<bridge> --help` when the bridge's version is not known; default `SKILL_HELP_MS`. */
  readonly helpTimeoutMs?: number;
}

/** Whether Paseo Desktop is installed, as the bridge decides it; null on Windows (not checked). */
export function desktopInstalled(options: Pick<PaseoCheckOptions, "env" | "platform" | "exists" | "list"> = {}): boolean | null {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  if (platform === "win32") return null;
  const exists = options.exists ?? existsSync;
  const list =
    options.list ??
    ((dir: string) => {
      try {
        return readdirSync(dir);
      } catch {
        return [];
      }
    });
  const home = env.HOME ?? "";
  if (platform === "darwin") return exists("/Applications/Paseo.app") || (home !== "" && exists(posix.join(home, "Applications", "Paseo.app")));
  if ((env.PATH ?? "").split(delimiter).some((dir) => dir !== "" && exists(join(dir, "paseo-desktop")))) return true;
  const dataDirs = (env.XDG_DATA_DIRS ?? "/usr/local/share:/usr/share").split(":").filter((dir) => dir !== "");
  const dataHome = env.XDG_DATA_HOME ?? (home === "" ? "" : join(home, ".local", "share"));
  return [dataHome, ...dataDirs].filter((dir) => dir !== "").some((dir) => list(join(dir, "applications")).some((name) => /^paseo.*\.desktop$/i.test(name)));
}

/** The program `command` names, found as a session finds it: a path that exists, else a name on the
 *  `PATH`. */
function findProgram(command: string, options: PaseoCheckOptions): string | null {
  const platform = options.platform ?? process.platform;
  if (isPathCommand(command, platform)) return (options.exists ?? existsSync)(command) ? command : null;
  return resolveProgram(command, { env: options.env ?? process.env, platform, ...(options.home !== undefined ? { home: options.home } : {}), ...(options.which ? { which: options.which } : {}) });
}

/** The providers of a `_paseo/providers/list` answer, each text sanitised and held on one line (it
 *  is the daemon's: drawn in the block and the list, and an ID may be written to the file); null when
 *  it is not one. */
function providersOf(answer: unknown): DaemonProvider[] | null {
  const list = (answer as { providers?: unknown } | null)?.providers;
  if (!Array.isArray(list)) return null;
  const out: DaemonProvider[] = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const raw = item as { id?: unknown; label?: unknown; status?: unknown };
    const id = typeof raw.id === "string" ? oneLine(raw.id).trim() : "";
    if (id === "" || out.some((p) => p.id === id)) continue;
    const label = typeof raw.label === "string" ? oneLine(raw.label).trim() : "";
    out.push({ id, label: label !== "" ? label : id, status: typeof raw.status === "string" ? oneLine(raw.status).trim() : "ready" });
  }
  return out;
}

const NO_CLIENT = (): AcpClient => ({
  // The bridge has no session here, so neither arrives; answered harmlessly if one did.
  sessionUpdate: async () => {},
  requestPermission: async () => ({ outcome: { outcome: "cancelled" } }),
});

/** The reason in a failure, on one line. */
function reasonOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return oneLine(text.split("\n")[0]!).trim();
}

/** Ends the bridge as acp-tui ends a harness on exit: its stdin closed, then, if it is still running
 *  after a short grace, its process tree ended; resolves once it has exited (or `limit` passed). */
async function endBridge(agent: LaunchedAgent, platform: NodeJS.Platform, limitMs: number): Promise<void> {
  try {
    await agent.stdin.getWriter().close();
  } catch {
    // Already closed.
  }
  const exited = agent.exited.then(() => true);
  if (await Promise.race([exited, Bun.sleep(END_GRACE_MS).then(() => false)])) return;
  await killProcessTree(agent.proc, { platform });
  await Promise.race([exited, Bun.sleep(limitMs)]);
}

/**
 * Asks the bridge about the daemon: `initialize`, then the providers when the daemon is connected
 * and the bridge offers the list. Everything, the bridge's end included, within `timeoutMs`
 * (measured from the start; the end gets what is left, at least a second, to be sure the bridge
 * is gone before the questions are shown).
 */
export async function checkDaemon(bridge: PaseoBridgeSettings, options: PaseoCheckOptions = {}): Promise<DaemonCheck> {
  return (await askBridge(bridge, options)).daemon;
}

/** `checkDaemon`, with the version the bridge reported in `initialize` (`agentInfo.version`, on one
 *  line), or null when it gave none. */
async function askBridge(bridge: PaseoBridgeSettings, options: PaseoCheckOptions): Promise<{ readonly daemon: DaemonCheck; readonly version: string | null }> {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? DAEMON_CHECK_MS;
  const run = paseoRunOf(bridge, null);
  const command = [run.command, ...run.args];
  const started = Date.now();
  let agent: LaunchedAgent;
  try {
    agent = (options.launch ?? ((argv, o) => launchAgent(argv, { baseEnv: o.env, platform: o.platform, harness: "paseo-acp-bridge" })))(command, { env, platform });
  } catch (error) {
    return { daemon: { state: "failed", reason: reasonOf(error) }, version: null };
  }
  let version: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  const exitedEarly = agent.exited.then((code) => ({ exited: code }) as const);
  const ask = async (): Promise<DaemonCheck> => {
    const connection = createConnection(agent, NO_CLIENT);
    const response = await initializeAgent(connection, agent, command);
    const reported = response.agentInfo?.version;
    if (typeof reported === "string" && oneLine(reported).trim() !== "") version = oneLine(reported).trim();
    const meta = parsePaseoAgentMeta(response.agentCapabilities?._meta);
    if (meta === null || meta.daemon === null) return { state: "failed", reason: "it answered without Paseo's daemon state" };
    let providers: DaemonProvider[] | null = null;
    if (meta.daemon.state === "connected" && meta.extensions.includes("providers")) {
      try {
        providers = providersOf(await connection.extMethod(PROVIDERS_LIST_METHOD, {}));
      } catch {
        providers = null;
      }
    }
    return { state: meta.daemon.state, daemon: meta.daemon, providers };
  };
  let result: DaemonCheck;
  try {
    const outcome = await Promise.race([ask(), timedOut, exitedEarly.then(async (e) => (await Bun.sleep(50), e))]);
    if (outcome === "timeout") result = { state: "no-answer", seconds: Math.round(timeoutMs / 1000) };
    else if ("exited" in outcome) result = { state: "failed", reason: `it exited${outcome.exited === null ? "" : ` with status ${outcome.exited}`} before answering` };
    else result = outcome;
  } catch (error) {
    result = { state: "failed", reason: reasonOf(error) };
  } finally {
    clearTimeout(timer);
  }
  await endBridge(agent, platform, Math.max(1000, timeoutMs - (Date.now() - started)));
  return { daemon: result, version };
}

/** Runs every check of `setup paseo`: Paseo, the bridge, then (when the bridge is installed) the
 *  daemon through it. */
export async function checkPaseo(options: PaseoCheckOptions = {}): Promise<PaseoCheck> {
  const bridge = options.bridge ?? DEFAULT_PASEO_BRIDGE;
  const bridgeCommand = bridge.command[0]!;
  const bridgePath = findProgram(bridgeCommand, options);
  const asked = bridgePath === null ? null : await askBridge(bridge, options);
  const daemon: DaemonCheck = asked?.daemon ?? { state: "not-checked" };
  // When the bridge answered, its own view of Paseo Desktop is used (design D5).
  const desktop = "daemon" in daemon && daemon.daemon.desktop ? true : desktopInstalled(options);
  // The skill (paseo-skill-and-feedback, design D1): by the version the bridge reported, else, when
  // it gave none and failed early (not a bridge that hangs, already given its full bound), by its
  // `--help`; read from the skill's own file, never by running anything.
  const env = options.env ?? process.env;
  let skill: SkillCheck | null = null;
  if (asked !== null && (asked.version !== null || daemon.state === "failed")) {
    const has = asked.version !== null ? bridgeHasSkill(asked.version) : await helpNamesSkill(bridge.command, { env, platform: options.platform ?? process.platform, timeoutMs: options.helpTimeoutMs ?? SKILL_HELP_MS });
    if (has) skill = { bridgeVersion: asked.version, installed: readSkillInstalled(env) };
  }
  return { cli: findProgram("paseo", options), desktop, bridgeCommand, bridge: bridgePath, daemon, skill };
}

/** Whether the check found everything setup needs: Paseo, the bridge and a daemon that answers. */
export function everythingPresent(check: PaseoCheck): boolean {
  return (check.cli !== null || check.desktop === true) && check.bridge !== null && check.daemon.state === "connected";
}

// ---------------------------------------------------------------------------------------------
// The check block and the lines for what is missing.

/** Paseo Desktop's download page. */
export const PASEO_DOWNLOAD_URL = "https://paseo.sh/download";
/** How to install the Paseo command line. */
export const PASEO_CLI_INSTALL = "npm install -g @getpaseo/cli";
/** How to install the bridge, with Bun and with npm. */
export const BRIDGE_INSTALL_LINES = ["bun add -g paseo-acp-bridge", "npm install -g paseo-acp-bridge"] as const;
/** The components block's heading. */
export const CHECK_HEADING = "Paseo components detected:";
/** The providers block's heading. */
export const PROVIDERS_HEADING = "Available providers:";

export interface BlockOptions {
  /** Shortens a path for display (the home as `~`). */
  readonly short?: (path: string) => string;
  /** Whether setup hands over to `install-skill` after its own work; when it does not, the `skill`
   *  line names the command to run. */
  readonly skillHandedOver?: boolean;
}

/** The check block: the components heading, then one row each for Paseo, the bridge and the daemon,
 *  with indented lines for what to install or start; then, when the daemon listed its providers, a
 *  blank line and the providers block: one row per provider it offers (those it lists as unavailable
 *  are left out), or `none`. */
export function checkBlock(check: PaseoCheck, options: BlockOptions = {}): string[] {
  const short = options.short ?? ((path: string) => path);
  const rows: string[] = [];
  const row = (label: string, value: string) => rows.push(`${label.padEnd(10)}${value}`);
  const more = (line: string) => rows.push(`  ${line}`);

  if (check.cli !== null) row("paseo", short(check.cli));
  else if (check.desktop === true) row("paseo", "Paseo Desktop is installed");
  else {
    row("paseo", "not found on the PATH");
    more(`install it: ${PASEO_CLI_INSTALL}`);
    more(`or install Paseo Desktop from ${PASEO_DOWNLOAD_URL}`);
  }

  row("bridge", check.bridge !== null ? short(check.bridge) : `${check.bridgeCommand} not found on the PATH`);

  const daemon = check.daemon;
  switch (daemon.state) {
    case "not-checked":
      row("daemon", "not checked (the bridge asks it)");
      break;
    case "connected":
      row("daemon", `running${daemon.daemon.target !== null ? ` at ${daemon.daemon.target}` : ""}`);
      break;
    case "unreachable": {
      const where = daemon.daemon.target !== null ? ` (${daemon.daemon.target})` : "";
      row("daemon", `Paseo is not running${where}`);
      if (daemon.daemon.startCommand !== null) more(`start it with: ${daemon.daemon.startCommand}`);
      if (daemon.daemon.desktop) more(daemon.daemon.startCommand !== null ? "or open Paseo Desktop" : "open Paseo Desktop");
      break;
    }
    case "no-answer":
      row("daemon", `not checked: the bridge did not answer in ${daemon.seconds} s`);
      break;
    case "failed":
      row("daemon", `not checked: the bridge failed (${daemon.reason})`);
      break;
  }
  if (check.skill !== null) {
    row("skill", skillStateText(check.skill));
    if (options.skillHandedOver !== true && skillWanted(check.skill)) more(skillCommandLine(check.bridgeCommand));
  }
  const block = [CHECK_HEADING, ...rows.map((r) => `  ${r}`)];
  if ((daemon.state === "connected" || daemon.state === "unreachable") && daemon.providers !== null) {
    const available = daemon.providers.filter(providerAvailable).map((p) => p.id);
    block.push("", PROVIDERS_HEADING, ...(available.length > 0 ? available : ["none"]).map((id) => `  ${id}`));
  }
  return block;
}

/** What follows the block when the bridge is missing (design D5 step 3): that it must be installed
 *  first, so the exit reads as a prerequisite, how, and to run setup again. */
export function bridgeMissingLines(check: Pick<PaseoCheck, "bridgeCommand">): string[] {
  const name = check.bridgeCommand === DEFAULT_PASEO_BRIDGE.command[0] ? "paseo-acp-bridge" : `${check.bridgeCommand} (paseo.command)`;
  return [`${name} is not installed; install it as below before setup can continue`, ...BRIDGE_INSTALL_LINES.map((l) => `  ${l}`), "then run acp-tui setup paseo again"];
}
