// `acp-tui setup paseo` (setup-paseo-and-npm, design D5 to D8 and D10; spec tui-paseo-setup). Plain
// lines on the main screen, no renderer, no session:
//
// 1. Read the file as `acp-tui setup` does (same refusals); with no entry, say to run `acp-tui
//    setup` first and exit 1.
// 2. Check Paseo, the bridge and the daemon (check.ts) and print the block; without the bridge, say
//    it must be installed first, how, and to run setup paseo again; exit 1, nothing asked.
// 3. `--check`, or no terminal and no `--harness`: exit 0 when everything is present, else 1.
// 4. One checklist row per entry with a Paseo provider (providers.ts), three values each; entries
//    without one named below the list. Then, with more than one entry, the default (the current one
//    focused; choosing it changes nothing). `--harness <name>=<value>` and `--default` instead.
// 5. Plan (edit.ts), preview with the sessions left behind by `direct only`, confirm (on a terminal,
//    not with `--yes`), back up, write safely, report in blocks.
//
// Exit status: 0 written, nothing to change or (a check) everything present; 1 refused, cancelled,
// something missing; 2 a bad argument. Nothing here loads OpenTUI or Solid.
import { parse } from "jsonc-parser";
import { DEFAULT_PASEO_BRIDGE } from "../../agent/catalogue.ts";
import { openSessionIndex } from "../../session/session-index.ts";
import { blockLines, checkLines, readSetupFile, REPORT_HEADINGS, shortPath } from "../apply.ts";
import { describeChange } from "../edit.ts";
import type { ListValue } from "../keys/list.ts";
import { confirm, isTerminal, setupPrompter, type SetupContext, type SetupIo } from "../setup-command.ts";
import { undoCommand, writeSetup } from "../write.ts";
import { bridgeMissingLines, checkBlock, checkPaseo, everythingPresent, type PaseoCheck } from "./check.ts";
import { entryValue, opsText, paseoLabel, PASEO_VALUES, planPaseoSetup, type PaseoChange, type PaseoRowChoice, type PaseoValue } from "./edit.ts";
import { harnessProviders, type HarnessProvider } from "./providers.ts";

export const SETUP_PASEO_HELP = `Usage: acp-tui setup paseo [--check] [--harness <name>=<value>[,...]] [--default <name>] [--yes] [--plain]

Sets up your harnesses to run through Paseo. It checks Paseo, the
paseo-acp-bridge and the Paseo daemon (starting the bridge for a moment
to ask the daemon) and says what to install or start; it never installs
or starts anything. Then, for each harness with a Paseo provider, it asks
how it runs: arrows move, Space and the Left and Right keys change a row,
Enter accepts and Esc cancels:

  direct only                            never through Paseo
  Paseo: start in Paseo                  new sessions in Paseo; run directly
                                         when the bridge is not installed
  Paseo: start direct, move when wanted  new sessions directly; "Move this
                                         session to Paseo" moves one

With more than one harness it asks which acp-tui starts by default. It
changes only paseo_provider, fallback and paseo_start in the harnesses you
change, and the default; before writing it shows the changes, asks, and
keeps a backup.

  --check            Print the checks and exit: 0 when Paseo, the bridge
                     and the daemon are all there, else 1. Without a
                     terminal and without --harness, setup paseo does this.
  --harness <name>=<value>
                     Set a harness without asking: direct, paseo or
                     direct-start (repeatable; commas between them).
  --default <name>   The harness plain acp-tui starts.
  --yes, -y          Do not ask before writing.
  --plain            Ask line by line (type a row number and a letter,
                     such as 2p) instead of with the arrow keys;
                     ACP_TUI_PROMPT=lines does the same.
`;

const VALUE_WORDS: readonly PaseoValue[] = ["direct", "paseo", "direct-start"];

interface PaseoArgs {
  readonly check: boolean;
  readonly plain: boolean;
  readonly yes: boolean;
  readonly help: boolean;
  readonly harness: ReadonlyMap<string, PaseoValue>;
  readonly defaultName: string | null;
}

class ArgumentError extends Error {}

const plainText = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?");

function parsePaseoArgs(args: readonly string[]): PaseoArgs {
  let check = false;
  let plain = false;
  let yes = false;
  let help = false;
  let defaultName: string | null = null;
  const harness = new Map<string, PaseoValue>();
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--check") check = true;
    else if (arg === "--plain") plain = true;
    else if (arg === "--yes" || arg === "-y") yes = true;
    else {
      const eq = arg.indexOf("=");
      const name = arg.startsWith("--") && eq > 0 ? arg.slice(0, eq) : arg;
      if (name !== "--harness" && name !== "--default") throw new ArgumentError(`unknown argument ${plainText(arg)}`);
      const value = name !== arg ? arg.slice(eq + 1) : args[++i];
      if (value === undefined) throw new ArgumentError(`${name} requires a value`);
      if (name === "--default") {
        if (defaultName !== null && defaultName !== value.trim()) throw new ArgumentError(`--default given twice ('${plainText(defaultName)}' and '${plainText(value)}')`);
        defaultName = value.trim();
        if (defaultName === "") throw new ArgumentError("--default requires a harness name");
        continue;
      }
      for (const item of value.split(",").map((s) => s.trim()).filter((s) => s !== "")) {
        const at = item.indexOf("=");
        if (at <= 0) throw new ArgumentError(`--harness takes <name>=<value>, the value one of direct, paseo and direct-start, not '${plainText(item)}'`);
        const key = item.slice(0, at);
        const word = item.slice(at + 1);
        if (!(VALUE_WORDS as readonly string[]).includes(word)) throw new ArgumentError(`--harness ${plainText(item)}: the value is one of direct, paseo and direct-start, not '${plainText(word)}'`);
        if (harness.has(key) && harness.get(key) !== word) throw new ArgumentError(`--harness gives ${plainText(key)} twice`);
        harness.set(key, word as PaseoValue);
      }
    }
  }
  if (check && (harness.size > 0 || defaultName !== null)) throw new ArgumentError("--check only checks; it takes no --harness or --default");
  return { check, plain, yes, help, harness, defaultName };
}

/** The `agent_servers` entries of the file's text, as parsed (comments allowed). */
function rawEntries(text: string | null): Record<string, unknown> {
  if (text === null) return {};
  const value = parse(text.replace(/^﻿/, ""), [], { allowTrailingComma: true }) as { agent_servers?: unknown } | undefined;
  const servers = value?.agent_servers;
  return servers !== null && typeof servers === "object" ? (servers as Record<string, unknown>) : {};
}

/** The row's detail: the provider (with the daemon's label), and what to know about it. */
function rowDetail(provider: HarnessProvider, entry: unknown): string {
  const parts = [`provider ${provider.provider}${provider.label !== null && provider.label !== provider.provider ? ` (${provider.label})` : ""}`];
  if (provider.unavailable) parts.push("unavailable in Paseo");
  const object = (entry ?? {}) as Record<string, unknown>;
  if (entryValue(entry) === "paseo" && object["fallback"] !== "direct") parts.push("no fallback");
  return parts.join(", ");
}

/** The sessions of `name` the index records through Paseo (read only; nothing is changed). */
function paseoSessionCount(name: string, env: Readonly<Record<string, string | undefined>>): number {
  try {
    return openSessionIndex({ env }).listAll().filter((r) => r.agent === name && r.transport === "paseo").length;
  } catch {
    return 0;
  }
}

/** The line for sessions a change to `direct only` leaves in Paseo (design D8). */
export function leftInPaseoLine(name: string, count: number): string {
  return `${name} has ${count} ${count === 1 ? "session" : "sessions"} recorded through Paseo; acp-tui cannot reopen ${count === 1 ? "it" : "them"} without paseo_provider, Paseo's apps still can`;
}

/** A change as the preview and the report list it. */
function changeLine(change: PaseoChange): string {
  if (change.kind === "entry") return `${change.name}: ${paseoLabel(change.to)} (${opsText(change.ops)}; line ${change.line})`;
  return `${describeChange(change)} (line ${change.line})`;
}

/** The report heading of the sessions left in Paseo. */
export const LEFT_IN_PASEO_HEADING = "sessions left in Paseo";

/** Runs `acp-tui setup paseo ...` (the arguments after `paseo`); returns the exit status. */
export async function runSetupPaseoCommand(args: readonly string[], io: SetupIo, context: SetupContext = {}): Promise<number> {
  const out = (lines: readonly string[]) => void io.stdout.write(lines.map((l) => `${l}\n`).join(""));
  const fail = (lines: readonly string[]) => void io.stderr.write(lines.map((l, i) => `${i === 0 ? "acp-tui: setup paseo: " : ""}${l}\n`).join(""));
  let parsed: PaseoArgs;
  try {
    parsed = parsePaseoArgs(args);
  } catch (error) {
    fail([(error as Error).message]);
    io.stderr.write(SETUP_PASEO_HELP);
    return 2;
  }
  if (parsed.help) {
    io.stdout.write(SETUP_PASEO_HELP);
    return 0;
  }

  const env = context.env ?? process.env;
  const platform = context.platform ?? process.platform;
  const file = readSetupFile(context);
  if (!file.ok) {
    fail([`${file.message}; nothing was written`]);
    return 1;
  }
  const path = shortPath(file.path, context);
  if (file.entries.length === 0) {
    fail(["no harness is enabled yet; run acp-tui setup first, then acp-tui setup paseo. Nothing was written."]);
    return 1;
  }
  const unknown = [...parsed.harness.keys(), ...(parsed.defaultName !== null ? [parsed.defaultName] : [])].filter((n) => !file.entries.includes(n));
  if (unknown.length > 0) {
    fail([`${unknown.map((n) => `'${plainText(n)}'`).join(", ")} ${unknown.length === 1 ? "is not an entry" : "are not entries"} of ${path} (it has ${file.entries.join(", ")}); nothing was written`]);
    return 2;
  }

  const terminal = isTerminal(io);
  if (terminal) out(["Checking Paseo, the bridge and the daemon..."]);
  const check: PaseoCheck = await checkPaseo({ ...context.paseo, bridge: file.catalogue.paseo ?? DEFAULT_PASEO_BRIDGE, env, platform });
  out(checkBlock(check, { short: (p) => shortPath(p, context) }));
  if (check.bridge === null) {
    out(["", ...bridgeMissingLines(check)]);
    return 1;
  }
  const present = everythingPresent(check);
  if (parsed.check) return present ? 0 : 1;
  // `--harness` or `--default` answer the questions instead of asking them.
  const named = parsed.harness.size > 0 || parsed.defaultName !== null;
  if (!terminal && !named) {
    out(["", "acp-tui setup paseo asks how each harness runs only on a terminal; in a script name them, for example:", `  acp-tui setup paseo --harness ${file.entries[0]}=paseo`, "Nothing was written."]);
    return present ? 0 : 1;
  }

  // The rows: every entry with a provider, starting at its value now.
  const entries = rawEntries(file.text);
  const listed = check.daemon.state === "connected" || check.daemon.state === "unreachable" ? check.daemon.providers : null;
  const providers = harnessProviders(
    file.entries.map((name) => ({ name, paseoProvider: ((entries[name] ?? {}) as Record<string, unknown>)["paseo_provider"] as string | undefined })),
    listed,
  );
  const offered = providers.filter((p) => p.provider !== null);
  const none = providers.filter((p) => p.provider === null).map((p) => p.name);
  const start = new Map(offered.map((p) => [p.name, entryValue(entries[p.name])]));

  let values: Map<string, PaseoValue>;
  let defaultName: string | null = null;
  const suggested = file.currentDefault ?? file.previousDefault;
  const prompter = setupPrompter(io, parsed.plain, env);
  try {
    if (named) {
      const without = [...parsed.harness.keys()].filter((n) => !start.has(n));
      if (without.length > 0) {
        fail([`${without.join(", ")} ${without.length === 1 ? "has" : "have"} no Paseo provider; set paseo_provider in ${without.length === 1 ? "its entry" : "their entries"} by hand. Nothing was written.`]);
        return 2;
      }
      values = new Map(start);
      for (const [name, value] of parsed.harness) values.set(name, value);
      if (parsed.defaultName !== null && parsed.defaultName !== suggested) defaultName = parsed.defaultName;
    } else {
      if (offered.length === 0) {
        out(["", `None of your harnesses has a Paseo provider (${none.join(", ")}); give an entry paseo_provider by hand. Nothing was written.`]);
        return 1;
      }
      const valueList: ListValue[] = PASEO_VALUES.map((v) => ({ id: v.id, mark: v.label, letter: v.letter, label: v.label }));
      const answer = await prompter.choices({
        heading: ["", `How should each harness in ${path} run?`],
        rows: offered.map((p) => ({ id: p.name, name: p.name, detail: rowDetail(p, entries[p.name]), value: start.get(p.name)! })),
        values: valueList,
        ...(none.length > 0 ? { notes: [`no Paseo provider: ${none.join(", ")}`] } : {}),
      });
      if (answer === null) {
        out(["Setup cancelled; nothing was written."]);
        return 1;
      }
      values = new Map(offered.map((p) => [p.name, (answer[p.name] ?? start.get(p.name)!) as PaseoValue]));
      if (file.entries.length > 1) {
        out([""]);
        const picked = await prompter.defaultChoice(file.entries, suggested);
        if (picked === null) {
          out(["Setup cancelled; nothing was written."]);
          return 1;
        }
        if (picked !== suggested) defaultName = picked;
      }
    }

    const rows: PaseoRowChoice[] = offered.filter((p) => values.get(p.name) !== start.get(p.name)).map((p) => ({ name: p.name, to: values.get(p.name)!, provider: p.provider! }));
    const planned = planPaseoSetup(file.text!, { rows, defaultName }, platform, { env, ...(context.fault ? { fault: context.fault } : {}) });
    if (!planned.ok) {
      fail([`the change to ${path} did not check out (${planned.failures.join("; ")}), so nothing was written.`, ...(planned.manual.length > 0 ? ["To do it by hand:", ...planned.manual.map((l) => `  ${l}`)] : [])]);
      return 1;
    }
    if (planned.changes.length === 0) {
      out([`Nothing needs changing; ${path} was not written.`]);
      return 0;
    }
    const left = rows
      .filter((r) => r.to === "direct" && start.get(r.name) !== "direct")
      .map((r) => [r.name, paseoSessionCount(r.name, env)] as const)
      .filter(([, n]) => n > 0)
      .map(([name, n]) => leftInPaseoLine(name, n));
    const lines = planned.changes.map(changeLine);
    if (terminal && !parsed.yes) {
      out(["", `Setup will change ${path}:`, ...lines.map((l) => `  ${l}`), ...left.map((l) => `  ${l}`)]);
      if (!(await confirm(prompter.lines(), path))) {
        out(["Nothing was written."]);
        return 1;
      }
    }
    const written = writeSetup(file.path, planned.text, { ...context.writers, ...context.rename, platform, env, expected: file.text!, ...(context.now ? { now: context.now } : {}) });
    if (!written.ok) {
      fail([written.message]);
      return 1;
    }
    out([
      "",
      ...blockLines([
        [REPORT_HEADINGS.changes, lines],
        [REPORT_HEADINGS.wrote, [path]],
        [REPORT_HEADINGS.backup, [shortPath(written.backup, context), `  to undo: ${undoCommand(written.backup, written.target, platform)}`]],
        [LEFT_IN_PASEO_HEADING, left],
        [REPORT_HEADINGS.problems, checkLines(context)],
      ]),
    ]);
    return 0;
  } finally {
    prompter.close();
  }
}
