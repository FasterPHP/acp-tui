// Applying a harness choice to the user's configuration file, shared by `acp-tui setup` and the
// first-launch prompt (harness-setup, design D4, D6a, D7, D7a and D9; spec tui-harness-setup "Setup
// subcommand", "Continuing after the first-launch prompt" and "Setup reports its changes"):
//
// - `readSetupFile` reads the file and refuses, before any question is asked, one setup must not
//   change: not a regular file or a link to one, one whose harnesses acp-tui refuses (writers.ts),
//   one that does not parse. It also says which entries the file has and what plain `acp-tui`
//   starts now.
// - `planChoice` turns a choice into a new file (`createConfiguration`, exactly as `bun run
//   install-cli --harness` writes it), an edit of the existing one (`planSetup`), nothing to change,
//   or a refusal with the lines to add by hand.
// - `commitChoice` writes it (an existing file through `writeSetup`, which first makes the backup)
//   and returns the report as blocks (setup-paseo-and-npm D4): each change with its line in the new
//   file, the path, the backup with the command that undoes the change, the install line of each
//   chosen harness that is not on the PATH, a warning when the default is one of them, then the
//   problems the configuration check reports.
//
// Nothing here loads OpenTUI or Solid (test/setup/import-graph.test.ts).
import { lstatSync, readFileSync } from "node:fs";
import { buildAgentCatalogue, defaultAgentName, type AgentCatalogue } from "../agent/catalogue.ts";
import { AGENT_EXAMPLES, withTilde } from "../agent/examples.ts";
import { harnessStateProblems } from "../config-command.ts";
import { agentLine } from "../config/default-file.ts";
import type { HarnessChoice } from "../config/harness-choice.ts";
import { formatProblemWithSeverity } from "../config/problems.ts";
import { readConfiguration } from "../config/read.ts";
import { userConfigFile } from "../config/sources.ts";
import type { WriterCheckOptions } from "../config/writers.ts";
import type { Env, Platform } from "../platform/paths.ts";
import type { HarnessDetection } from "./detect.ts";
import { describeChange, manualLines, planSetup, type SetupChange, type SetupPlan } from "./edit.ts";
import { createConfiguration, setupTarget, undoCommand, writeSetup, type WriteOptions } from "./write.ts";

/** Where setup works and the seams tests use. */
export interface ApplyOptions {
  /** Where XDG_CONFIG_HOME, HOME and APPDATA come from; default `process.env`. */
  readonly env?: Env;
  readonly platform?: Platform;
  /** The home directory paths are shortened against in messages; default the user's. */
  readonly home?: string | null;
  /** The clock for the backup's name. */
  readonly now?: () => Date;
  /** Test only: breaks the planned edit, so the result check fails (`planSetup`'s `fault`). */
  readonly fault?: (text: string) => string;
  /** The writer check's seams (the owner lookup on Windows, the user ID elsewhere). */
  readonly writers?: Omit<WriterCheckOptions, "platform" | "env">;
  /** The rename's seams (`renameOver`'s retries on Windows). */
  readonly rename?: Pick<WriteOptions, "rename" | "sleep">;
  /** What a new file's header says wrote it: `acp-tui setup` by default. */
  readonly creator?: "setup" | "first-launch";
}

/** The user's file as setup found it. */
export interface SetupFile {
  readonly ok: true;
  /** The configuration file's path (a link stays at this path). */
  readonly path: string;
  /** Whether something is at the path. */
  readonly exists: boolean;
  /** Its text as read (with a byte order mark when it has one), null when there is no file. */
  readonly text: string | null;
  readonly catalogue: AgentCatalogue;
  /** Its `agent_servers` entries, valid or not, in the file's order. */
  readonly entries: readonly string[];
  /** The default it sets (`default_agent_server` or `default_agent`) when that names an entry. */
  readonly currentDefault: string | null;
  /** What plain `acp-tui` starts now (the default it sets, else the only entry, else `auggie`
   *  among several), when that names an entry. */
  readonly previousDefault: string | null;
}

/** Why setup does not touch the file: one line, without a prefix. */
export interface SetupFileRefusal {
  readonly ok: false;
  readonly message: string;
}

const optionsFor = (options: ApplyOptions) => ({ platform: options.platform ?? process.platform, env: options.env ?? process.env });

/** The home-shortened path, as messages show it. */
export function shortPath(path: string, options: ApplyOptions = {}): string {
  const { platform } = optionsFor(options);
  return options.home === undefined ? withTilde(path, undefined, platform) : withTilde(path, options.home, platform);
}

/** Reads the user's configuration file (or finds there is none), refusing one setup must not change. */
export function readSetupFile(options: ApplyOptions = {}): SetupFile | SetupFileRefusal {
  const { platform, env } = optionsFor(options);
  const path = userConfigFile(env, platform);
  let exists = true;
  try {
    lstatSync(path);
  } catch {
    exists = false;
  }
  if (!exists) {
    const catalogue = buildAgentCatalogue(null, path);
    return { ok: true, path, exists: false, text: null, catalogue, entries: [], currentDefault: null, previousDefault: null };
  }
  const target = setupTarget(path, { ...options.writers, platform, env });
  if (!target.ok) return { ok: false, message: target.message };
  let text: string;
  try {
    text = readFileSync(target.target, "utf8");
  } catch (error) {
    return { ok: false, message: `${shortPath(path, options)} cannot be read (${(error as NodeJS.ErrnoException).code ?? String(error)})` };
  }
  // A file setup could not change: refused now, before any question is asked.
  const probe = planSetup(text, { enabled: [], defaultName: null }, platform, { env });
  if (!probe.ok && probe.reason !== "check") return { ok: false, message: `${shortPath(path, options)} ${probe.message}; fix it first, then run setup again` };
  const catalogue = buildAgentCatalogue(text.startsWith("﻿") ? text.slice(1) : text, path);
  const entries = [...catalogue.agents.keys(), ...catalogue.invalid.keys()];
  const named = (name: string | null): string | null => (name !== null && entries.includes(name) ? name : null);
  return { ok: true, path, exists: true, text, catalogue, entries, currentDefault: named(catalogue.defaultAgent), previousDefault: named(defaultAgentName(catalogue)) };
}

/** What a choice does to the file. */
export type PlannedChoice =
  | { readonly kind: "create"; readonly choice: HarnessChoice }
  | { readonly kind: "edit"; readonly choice: HarnessChoice; readonly plan: SetupPlan }
  | { readonly kind: "nothing" }
  | { readonly kind: "refused"; readonly lines: readonly string[] };

/** The harnesses of `choice` the file does not have yet. */
export function addedHarnesses(file: SetupFile, choice: HarnessChoice): string[] {
  return choice.enabled.filter((n) => !file.entries.includes(n));
}

/**
 * The choice as the file will take it: with nothing added and the default what plain `acp-tui`
 * starts already, the default is left alone (so an implicit default is not written for nothing).
 */
export function settledChoice(file: SetupFile, choice: HarnessChoice): HarnessChoice {
  if (addedHarnesses(file, choice).length === 0 && choice.defaultName !== null && choice.defaultName === (file.currentDefault ?? file.previousDefault)) return { enabled: choice.enabled, defaultName: null };
  return choice;
}

/** Plans `choice` for `file`: a new file, an edit, nothing, or a refusal with the lines to add by hand. */
export function planChoice(file: SetupFile, choice: HarnessChoice, options: ApplyOptions = {}): PlannedChoice {
  const { platform, env } = optionsFor(options);
  if (!file.exists) return { kind: "create", choice };
  const settled = settledChoice(file, choice);
  const plan = planSetup(file.text!, settled, platform, { env, ...(options.fault ? { fault: options.fault } : {}) });
  if (plan.ok) return plan.changes.length === 0 ? { kind: "nothing" } : { kind: "edit", choice: settled, plan };
  if (plan.reason !== "check") return { kind: "refused", lines: [`${shortPath(file.path, options)} ${plan.message}; nothing was written`] };
  const manual = manualLines(addedHarnesses(file, settled), settled.defaultName);
  return {
    kind: "refused",
    lines: [
      `the change to ${shortPath(file.path, options)} did not check out (${plan.failures.join("; ")}), so nothing was written.`,
      ...(manual.entries.length > 0 ? ["To do it by hand, add under agent_servers:", ...manual.entries.map((l) => `  ${l}`)] : []),
      ...(manual.defaultLine !== null ? ["and at the top level:", `  ${manual.defaultLine}`] : []),
    ],
  };
}

/** The planned changes with their lines, as listed before the confirmation and in the report. */
export function changeLines(changes: readonly SetupChange[]): string[] {
  return changes.map((c) => `${describeChange(c)} (line ${c.line})`);
}

/** What to say after a chosen harness that is not on the PATH: its install line when acp-tui
 *  knows one; for Claude Code, whose entry runs the adapter through `bunx`, that it was not found. */
export function notInstalledLine(name: string, detections: readonly HarnessDetection[]): string | null {
  const detection = detections.find((d) => d.name === name);
  if (detection === undefined || detection.state === "installed") return null;
  if (detection.state === "adapter-missing") return `${name}: ${detection.missing[0]} is not installed${detection.installHint !== undefined ? `: ${detection.installHint}` : ""}`;
  if (detection.installHint !== undefined) return `${name} is not installed: ${detection.installHint}`;
  return `${name} (${detection.label}) was not found on the PATH`;
}

/**
 * The warning for a default that is not on the `PATH`: `codex is the default but is not installed;
 * acp-tui will not start it until you install it: <install line>` (without the install line when
 * acp-tui knows none). Null when it was found, when detection does not know it, or when the file
 * already enables it (its entry may name a program outside the `PATH`).
 */
export function defaultNotInstalledLine(name: string | null, detections: readonly HarnessDetection[], entries: readonly string[] = []): string | null {
  if (name === null || entries.includes(name)) return null;
  const detection = detections.find((d) => d.name === name);
  if (detection === undefined || detection.state === "installed") return null;
  const head = `${name} is the default but is not installed; acp-tui will not start it until you install it`;
  return detection.installHint !== undefined ? `${head}: ${detection.installHint}` : head;
}

/** The changes a new file holds, found in its text: each enabled entry's line and the default's. */
function createdChanges(text: string, choice: HarnessChoice): SetupChange[] {
  const lines = text.split(/\r?\n/);
  const lineOf = (wanted: string): number => lines.findIndex((l) => l.trim() === wanted) + 1;
  const changes: SetupChange[] = [];
  for (const name of choice.enabled) {
    const example = AGENT_EXAMPLES.find((e) => e.name === name);
    if (example === undefined) continue;
    changes.push({ kind: "enabled", name, how: "added", line: lineOf(agentLine(name, example.entry)) });
  }
  if (choice.defaultName !== null) {
    const line = lines.findIndex((l) => l.trim().startsWith('"default_agent_server":')) + 1;
    changes.push({ kind: "default", key: "default_agent_server", name: choice.defaultName, how: "added", line });
  }
  return changes;
}

/** The problems the configuration check reports for the user's file now (its harness state
 *  included), one line each. */
export function checkLines(options: ApplyOptions = {}): string[] {
  const { platform, env } = optionsFor(options);
  const read = readConfiguration({ env, platform, sessionDirectory: null });
  return [...read.problems, ...read.notices, ...harnessStateProblems(read)].map(formatProblemWithSeverity);
}

/** The outcome of writing: the report on success, else why nothing was written. */
export type Committed = { readonly ok: true; readonly lines: readonly string[] } | { readonly ok: false; readonly lines: readonly string[] };

/** The headings of the report's blocks. */
export const REPORT_HEADINGS = {
  changes: "changed",
  created: "created your configuration",
  wrote: "wrote your configuration",
  backup: "kept a backup of the previous file",
  install: "not installed yet",
  defaultMissing: "warning: the default harness is not installed",
  problems: "the configuration check reports",
} as const;

/** Blocks as lines: each heading, its values indented by two spaces, a blank line between blocks;
 *  a block with no values is left out. */
export function blockLines(blocks: readonly (readonly [heading: string, values: readonly string[]])[]): string[] {
  return blocks.filter(([, values]) => values.length > 0).flatMap(([heading, values], i) => [...(i > 0 ? [""] : []), heading, ...values.map((v) => `  ${v}`)]);
}

/**
 * Writes a planned choice and returns the report (design D9, as blocks by setup-paseo-and-npm D4):
 * the changes, each with its line in the new file (left out when `previewed`: the preview just
 * showed them); the file written (or created); the backup with
 * the command that undoes the change, indented under it; for each enabled harness that is not on
 * the PATH its install line; a warning when the default is not installed; and the check's problems.
 */
export function commitChoice(
  file: SetupFile,
  planned: Extract<PlannedChoice, { kind: "create" | "edit" }>,
  detections: readonly HarnessDetection[],
  options: ApplyOptions & { readonly previewed?: boolean } = {},
): Committed {
  const { platform, env } = optionsFor(options);
  let changes: readonly SetupChange[];
  const where: [string, string[]][] = [];
  if (planned.kind === "create") {
    const outcome = createConfiguration(env, planned.choice, platform, options.creator ?? "setup");
    if (!outcome.created) return { ok: false, lines: [`${shortPath(outcome.file, options)} appeared while setup was running; run setup again`] };
    changes = createdChanges(readFileSync(outcome.file, "utf8"), planned.choice);
    where.push([REPORT_HEADINGS.created, [shortPath(outcome.file, options)]]);
  } else {
    const written = writeSetup(file.path, planned.plan.text, { ...options.writers, ...options.rename, platform, env, expected: file.text!, ...(options.now ? { now: options.now } : {}) });
    if (!written.ok) return { ok: false, lines: [`${written.message}`] };
    changes = planned.plan.changes;
    where.push([REPORT_HEADINGS.wrote, [shortPath(file.path, options)]]);
    where.push([REPORT_HEADINGS.backup, [shortPath(written.backup, options), `  to undo: ${undoCommand(written.backup, written.target, platform)}`]]);
  }
  const changed = changes.map((change) => (change.kind === "enabled" && planned.kind === "create" ? `enabled ${change.name} (line ${change.line})` : changeLines([change])[0]!));
  const install = changes.flatMap((change) => {
    const missing = change.kind === "enabled" ? notInstalledLine(change.name, detections) : null;
    return missing !== null ? [missing] : [];
  });
  const missingDefault = defaultNotInstalledLine(planned.choice.defaultName, detections, file.entries);
  return {
    ok: true,
    lines: blockLines([
      [REPORT_HEADINGS.changes, options.previewed === true ? [] : changed],
      ...where,
      [REPORT_HEADINGS.install, install],
      [REPORT_HEADINGS.defaultMissing, missingDefault !== null ? [missingDefault] : []],
      [REPORT_HEADINGS.problems, checkLines(options)],
    ]),
  };
}
