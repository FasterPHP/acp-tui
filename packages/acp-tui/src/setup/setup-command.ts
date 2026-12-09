// `acp-tui setup` (harness-setup, design D2, D6a, D9 and D10; spec tui-harness-setup "Setup
// subcommand", "Setup from the command line", "Setup never waits without a terminal" and "Setup
// reports its changes"). Plain lines on the main screen: no renderer, no agent.
//
// - On a terminal (stdin and stdout) without `--harness`: the checklist and the default question
//   (a keyboard list, or line by line with `--plain`, `ACP_TUI_PROMPT=lines`, `TERM=dumb` or a
//   terminal that refuses raw input; setup-paseo-and-npm D1 and D3), then, for an existing file,
//   the change list and `Write these changes to <path>? [Y/n]`.
// - `--harness <names>` (repeatable, commas allowed) and `--default <name>` instead of the
//   questions; `--default` may name an entry the file already has. Without `--default`, what plain
//   `acp-tui` started before stays the default and is written explicitly; with nothing before, the
//   first name given. The confirmation is asked only on a terminal and never with `--yes`.
// - Without a terminal and without `--harness`: what detection found, how to name harnesses, exit 1.
//
// Exit status: 0 written or nothing to change; 1 refused, cancelled or not on a terminal; 2 a bad
// argument. Nothing here loads OpenTUI or Solid.
import type { SkillRunner } from "./paseo/skill.ts";
import { harnessChoice, splitHarnessNames, type HarnessChoice } from "../config/harness-choice.ts";
import { addedHarnesses, changeLines, commitChoice, planChoice, readSetupFile, shortPath, type ApplyOptions, type SetupFile } from "./apply.ts";
import { detectHarnesses, installedHarnesses, type DetectOptions, type HarnessDetection } from "./detect.ts";
import type { KeyTerminal } from "./keys/terminal.ts";
import type { PaseoCheckOptions } from "./paseo/check.ts";
import { checklistText, lineIo, openPrompter, type Prompter, type PromptIo } from "./prompt.ts";

export interface SetupIo {
  readonly stdout: { readonly isTTY?: boolean | undefined; write(text: string): unknown };
  readonly stderr: { write(text: string): unknown };
  readonly stdin?: { readonly isTTY?: boolean | undefined };
  /** Opens the line reader the line questions use; default `lineIo()` on the process's streams.
   *  Given alone (no `keys`), every question is asked line by line. */
  readonly prompt?: () => PromptIo & { close?(): void };
  /** Opens raw input for the keyboard list; default the process's own terminal. `null` from it
   *  means the terminal refused, and the line prompt is used. */
  readonly keys?: () => KeyTerminal | null;
}

export interface SetupContext extends ApplyOptions {
  /** Detection's seams (`PATH`, `which`, home); `env` and `platform` default to the context's. */
  readonly detect?: DetectOptions;
  /** `setup paseo`'s check seams (the PATH lookup, Paseo Desktop's paths, the bridge's start, the
   *  bound); `env` and `platform` are the context's. */
  readonly paseo?: Omit<PaseoCheckOptions, "bridge" | "env" | "platform">;
  /** How `setup paseo` runs the bridge's `install-skill`; default with the terminal inherited. */
  readonly skillRunner?: SkillRunner;
}

/** The parts `setup` takes as its first word (setup-paseo-and-npm, design D5). */
export const SETUP_PARTS = ["paseo"] as const;

export const SETUP_HELP = `Usage: acp-tui setup [--harness <name>[,<name>...]] [--default <name>] [--yes] [--plain]
       acp-tui setup paseo [--check] [--harness <name>=<value>[,...]] [--default <name>] [--yes] [--plain]

Enables harnesses in your configuration file. Without --harness it lists
the harnesses (those your file enables ticked), asks which to enable and,
with more than one, which acp-tui starts by default: arrows move, Space
ticks, Enter accepts and Esc cancels. It only adds entries and sets the
default; it never removes or changes an entry. Before it changes an
existing file it shows the changes, asks, and keeps a backup.

  --harness <names>  Enable these example harnesses without asking
                     (repeatable; commas between names).
  --default <name>   The harness plain acp-tui starts (one of --harness or
                     an entry the file has). Without it, the harness
                     acp-tui started before stays the default.
  --yes, -y          Do not ask before writing.
  --plain            Ask line by line (type numbers or names) instead of
                     with the arrow keys; ACP_TUI_PROMPT=lines does the
                     same.

acp-tui setup paseo sets up harnesses to run through Paseo; see
acp-tui setup paseo --help.
`;

interface SetupArgs {
  readonly harness: string[];
  readonly defaultName: string | null;
  readonly yes: boolean;
  readonly help: boolean;
  readonly plain: boolean;
}

class SetupArgumentError extends Error {}

function parseSetupArgs(args: readonly string[]): SetupArgs {
  const harness: string[] = [];
  let defaultName: string | null = null;
  let yes = false;
  let help = false;
  let plain = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--yes" || arg === "-y") yes = true;
    else if (arg === "--plain") plain = true;
    else {
      const eq = arg.indexOf("=");
      const name = eq > 0 ? arg.slice(0, eq) : arg;
      if (name !== "--harness" && name !== "--default") throw new SetupArgumentError(`unknown argument ${arg}`);
      const value = eq > 0 ? arg.slice(eq + 1) : args[++i];
      if (value === undefined) throw new SetupArgumentError(`${name} requires a value`);
      if (name === "--harness") harness.push(value);
      else {
        if (defaultName !== null && defaultName !== value) throw new SetupArgumentError(`--default given twice ('${defaultName}' and '${value}')`);
        defaultName = value.trim();
        if (defaultName === "") throw new SetupArgumentError("--default requires a harness name");
      }
    }
  }
  if (defaultName !== null && harness.length === 0) throw new SetupArgumentError("--default needs --harness (on a terminal, setup without arguments asks for both)");
  return { harness, defaultName, yes, help, plain };
}

export const isTerminal = (io: SetupIo): boolean => io.stdin?.isTTY === true && io.stdout.isTTY === true;

/** The choice `--harness` and `--default` give for this file, or an argument error. */
function commandLineChoice(file: SetupFile, args: SetupArgs): HarnessChoice {
  let names: string[];
  try {
    names = splitHarnessNames(args.harness);
    // Validates the names (and lists the ones it takes); the default is checked below.
    harnessChoice(names);
  } catch (error) {
    throw new SetupArgumentError((error as Error).message);
  }
  const enabled = harnessChoice(names).enabled;
  if (args.defaultName !== null) {
    if (!names.includes(args.defaultName) && !file.entries.includes(args.defaultName)) {
      const entries = file.entries.length > 0 ? ` or an entry of the file (${file.entries.join(", ")})` : "";
      throw new SetupArgumentError(`--default ${args.defaultName} is not among the harnesses given with --harness (${names.join(", ")})${entries}`);
    }
    return { enabled, defaultName: args.defaultName };
  }
  // What plain acp-tui started before stays the default (design D6a); else the first name.
  return { enabled, defaultName: file.previousDefault ?? names[0]! };
}

/** The questions' answer for `Write these changes ...? [Y/n]`: true to write. */
export async function confirm(io: PromptIo, path: string): Promise<boolean> {
  for (;;) {
    io.write(`Write these changes to ${path}? [Y/n] `);
    const line = await io.readLine();
    if (line === null) return false;
    const answer = line.trim().toLowerCase();
    if (answer === "" || answer === "y" || answer === "yes") return true;
    if (answer === "n" || answer === "no" || answer === "q") return false;
    io.write("Answer y or n.\n");
  }
}

/** The setup questions' front end for `io`: the keyboard list unless `plain`, the environment or
 *  the terminal says otherwise; an injected line reader without `keys` (the tests' scripted user)
 *  means the line prompt. */
export function setupPrompter(io: SetupIo, plain: boolean, env: Readonly<Record<string, string | undefined>>): Prompter {
  const keys = io.keys ?? (io.prompt !== undefined ? () => null : undefined);
  return openPrompter({ plain, env, ...(keys !== undefined ? { keys } : {}), lines: io.prompt ?? (() => lineIo()) });
}

/** Runs `acp-tui setup ...`; returns the exit status. A first word that is not an option chooses a
 *  part (`paseo`); any other word exits 2 naming the parts. */
export async function runSetupCommand(args: readonly string[], io: SetupIo, context: SetupContext = {}): Promise<number> {
  const part = args[0];
  if (part !== undefined && !part.startsWith("-")) {
    if (part === "paseo") return (await import("./paseo/command.ts")).runSetupPaseoCommand(args.slice(1), io, context);
    io.stderr.write(`acp-tui: setup: '${part.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?")}' is not a part of setup; the parts are: ${SETUP_PARTS.join(", ")} (acp-tui setup paseo), or no part for the harnesses\n`);
    return 2;
  }
  const out = (lines: readonly string[]) => void io.stdout.write(lines.map((l) => `${l}\n`).join(""));
  const fail = (lines: readonly string[]) => void io.stderr.write(lines.map((l, i) => `${i === 0 ? "acp-tui: setup: " : ""}${l}\n`).join(""));
  let parsed: SetupArgs;
  try {
    parsed = parseSetupArgs(args);
  } catch (error) {
    fail([(error as Error).message]);
    io.stderr.write(SETUP_HELP);
    return 2;
  }
  if (parsed.help) {
    io.stdout.write(SETUP_HELP);
    return 0;
  }

  const file = readSetupFile(context);
  if (!file.ok) {
    fail([`${file.message}; nothing was written`]);
    return 1;
  }
  const platform = context.platform ?? process.platform;
  const detect = (): HarnessDetection[] => detectHarnesses({ env: context.env, platform, ...(context.home != null ? { home: context.home } : {}), ...context.detect });
  // `r` in the keyboard checklist looks again; the report uses the latest detections.
  let detections = detect();
  const path = shortPath(file.path, context);
  const terminal = isTerminal(io);

  let choice: HarnessChoice;
  // A question was answered on the terminal: one blank line then separates it from the report.
  let asked = false;
  const prompter = setupPrompter(io, parsed.plain, context.env ?? process.env);
  try {
    if (parsed.harness.length > 0) {
      try {
        choice = commandLineChoice(file, parsed);
      } catch (error) {
        fail([(error as Error).message]);
        return 2;
      }
      for (const name of choice.enabled.filter((n) => file.entries.includes(n))) out([`${name} is already enabled`]);
    } else {
      if (!terminal) {
        const found = installedHarnesses(detections);
        const text = checklistText({ detections, heading: "acp-tui setup asks which harnesses to enable only on a terminal. Found on the PATH:", enabled: file.entries, platform, ...(context.home !== undefined ? { home: context.home } : {}) }, new Set(found));
        out([...text.trimEnd().split("\n").slice(0, -1), "Name the harnesses to enable instead, for example:", `  acp-tui setup --harness ${found.length > 0 ? found.join(",") : "claude"}`, "Nothing was written."]);
        return 1;
      }
      const heading = file.entries.length === 0 ? undefined : `${path} enables ${file.entries.join(", ")}. Choose the harnesses acp-tui may start:`;
      const outcome = await prompter.harnessChoice({
        detections,
        ...(heading !== undefined ? { heading } : {}),
        enabled: file.entries,
        preselectFound: false,
        redetect: () => (detections = detect()),
        currentDefault: file.currentDefault,
        previousDefault: file.previousDefault,
        platform,
        ...(context.home !== undefined ? { home: context.home } : {}),
      });
      if (outcome.kind !== "choice") {
        out([outcome.kind === "none" ? "No harness was chosen; nothing was written." : "Setup cancelled; nothing was written."]);
        return 1;
      }
      choice = outcome.choice;
      asked = true;
    }

    const planned = planChoice(file, choice, context);
    if (planned.kind === "refused") {
      fail(planned.lines);
      return 1;
    }
    if (planned.kind === "nothing") {
      out(["", `Nothing to change; ${path} was not written.`]);
      return 0;
    }
    // The preview lists the changes, so the report leaves them out (`previewed`).
    const previewed = planned.kind === "edit" && terminal && !parsed.yes;
    if (previewed) {
      out(["", `Setup will change ${path}:`, ...changeLines(planned.plan.changes).map((l) => `  ${l}`)]);
      if (!(await confirm(prompter.lines(), path))) {
        out(["Nothing was written."]);
        return 1;
      }
      asked = true;
    }
    if (planned.kind === "create" && addedHarnesses(file, planned.choice).length === 0) {
      out(["No harness was chosen; nothing was written."]);
      return 1;
    }
    const committed = commitChoice(file, planned, detections, { ...context, previewed });
    if (!committed.ok) {
      fail(committed.lines);
      return 1;
    }
    out(asked ? ["", ...committed.lines] : committed.lines);
    return 0;
  } finally {
    prompter.close();
  }
}
