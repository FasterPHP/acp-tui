// Which example harnesses are installed (harness-setup, design D1; spec tui-harness-setup "Harness
// detection on the PATH"). Each selectable example names the programs that show it is installed
// (`detect` in src/agent/examples.ts), which are looked up exactly as a harness's program is before
// it starts (`resolveProgram`: the PATH only, never the current or session directory, relative PATH
// entries read against the home directory, PATHEXT on Windows). Nothing found is run, opened or
// read: a lookup is enough to pre-tick a box the user then confirms.
//
// No OpenTUI here, nor anything that loads it: install-cli and `acp-tui setup` import this module
// (test/setup/import-graph.test.ts).
import { AGENT_EXAMPLES, harnessesByPopularity } from "../agent/examples.ts";
import { CLAUDE_ADAPTER_PROGRAM, piAcpInstallHint } from "../agent/command.ts";
import { programHints } from "../agent/hints.ts";
import { resolveProgram, type Env, type WhichFunction } from "../agent/which.ts";

/** What detection found for one harness: every program it needs (`installed`), the program an
 *  adapter adapts but not the adapter (`adapter-missing`), or neither (`not-found`). */
export type DetectionState = "installed" | "adapter-missing" | "not-found";

export interface HarnessDetection {
  /** The example's name, as `agent_servers` and `--harness` use it. */
  readonly name: string;
  /** The example's short label (`Claude Code`). */
  readonly label: string;
  readonly state: DetectionState;
  /** For `installed`, where the first of its programs was found; for `adapter-missing`, where the
   *  program the adapter adapts was found. Absolute, as the lookup returned it. */
  readonly found?: string;
  /** For `adapter-missing`, the program it adapts (`codex`). */
  readonly adapts?: string;
  /** The programs that were not found, in the rule's order (`codex-acp`). Empty when installed. */
  readonly missing: readonly string[];
  /** How to install the first missing program, when acp-tui knows it (`npm install -g
   *  @agentclientprotocol/codex-acp`): for `adapter-missing` the adapter's install line. */
  readonly installHint?: string;
}

export interface DetectOptions {
  /** The environment whose `PATH` is searched; default `process.env`. */
  readonly env?: Env;
  /** Default `process.platform`. */
  readonly platform?: NodeJS.Platform;
  /** The directory a relative `PATH` entry is read against; default the user's home. */
  readonly home?: string;
  /** Default `Bun.which`. */
  readonly which?: WhichFunction;
}

/** The install line for a program detection found missing: the hints table's, else pi's adapter
 *  (which only detection names). */
function installHintFor(program: string, platform: NodeJS.Platform): string | undefined {
  const known = programHints(platform)[program]?.installHint;
  if (known !== undefined) return known;
  if (program === "pi-acp") return piAcpInstallHint(platform);
  return undefined;
}

/**
 * Every selectable example harness, by popularity (`HARNESS_POPULARITY`, the order the no-harness
 * messages use), with what the `PATH` shows of it. Looks programs up only; runs nothing.
 */
export function detectHarnesses(options: DetectOptions = {}): HarnessDetection[] {
  const platform = options.platform ?? process.platform;
  const resolveOptions = { env: options.env, platform, home: options.home, which: options.which };
  const { main, more } = harnessesByPopularity();
  const detections: HarnessDetection[] = [];
  for (const name of [...main, ...more]) {
    const example = AGENT_EXAMPLES.find((e) => e.name === name);
    if (example === undefined || example.detect === undefined) continue;
    const rule = example.detect;
    const label = example.label ?? name;
    const paths = rule.programs.map((program) => resolveProgram(program, resolveOptions));
    const missing = rule.programs.filter((_, i) => paths[i] === null);
    const hint = missing[0] !== undefined ? installHintFor(missing[0], platform) : undefined;
    if (missing.length === 0) {
      detections.push({ name, label, state: "installed", found: paths[0]!, missing });
      continue;
    }
    const adapted = rule.adapts !== undefined && !missing.includes(rule.adapts) ? resolveProgram(rule.adapts, resolveOptions) : null;
    if (rule.adapts !== undefined && adapted !== null) {
      detections.push({ name, label, state: "adapter-missing", found: adapted, adapts: rule.adapts, missing, ...(hint !== undefined ? { installHint: hint } : {}) });
      continue;
    }
    detections.push({ name, label, state: "not-found", missing, ...(hint !== undefined ? { installHint: hint } : {}) });
  }
  return detections;
}

/** Whether the user has the Claude adapter as a program of their own on the `PATH` (npm's global
 *  install, or a wrapper that runs one elsewhere): setup's `claude` entry then runs it. */
export function ownClaudeAdapter(options: DetectOptions = {}): boolean {
  return resolveProgram(CLAUDE_ADAPTER_PROGRAM, { env: options.env, platform: options.platform ?? process.platform, home: options.home, which: options.which }) !== null;
}

/** The names detection found installed, by popularity: the checklist's pre-ticked harnesses. */
export function installedHarnesses(detections: readonly HarnessDetection[]): string[] {
  return detections.filter((d) => d.state === "installed").map((d) => d.name);
}
