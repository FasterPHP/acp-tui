// `acp-tui setup paseo` (setup-paseo-and-npm, design D5 to D8 and D10; spec tui-paseo-setup). Plain
// lines on the main screen, no renderer, no session:
//
// 1. Read the file as `acp-tui setup` does (same refusals); with no entry, say to run `acp-tui
//    setup` first and exit 1.
// 2. Check Paseo, the bridge and the daemon (check.ts) and print the components block and the
//    providers the daemon offers (on a terminal with the keyboard list, the `Checking ...` line is
//    erased once they are drawn); without the bridge, say it must be installed first, how, and to
//    run setup paseo again; exit 1, nothing asked.
// 3. `--check`, or no terminal and no `--harness`: list the harnesses as the question would, then
//    exit 0 when everything is present, else 1.
// 4. One checklist row per entry with a Paseo provider available (providers.ts: the entry's own, a
//    commented-out `paseo_provider` line, the built-in map, the entry's name or its name as a prefix,
//    the first the daemon lists as available), three values each,
//    then the entries with none listed dim with `x` for their number, never focused or changed. No
//    default question follows (config-file-tidy: how a harness runs never changes the default; `acp-tui
//    setup --default` sets it). `--harness <name>=<value>` answers the question instead; `--default`
//    still works for scripts written against 0.8.0.
// 5. Plan (edit.ts), preview, confirm (on a terminal,
//    not with `--yes`), back up, write safely, report in blocks (the changes listed only when no
//    preview showed them).
// 6. With a bridge that has `install-skill` (skill.ts) and the skill not installed or older than the
//    bridge, on a terminal and not with `--yes` or `--check` (otherwise the block's `skill` line names
//    the command): the skill step, always after the harness step (written, nothing to change, no
//    provider or the preview declined; not after Esc or a failure). Once its line reader has let go
//    of the terminal, setup prints a muted heading and hands the terminal to `<bridge> install-skill`
//    (never with `--yes`), which lists what it would do and asks its own question; setup asks nothing
//    about the skill. The closing line names the outcome. That is the only thing setup paseo runs that
//    installs anything.
//
// Exit status: 0 written, nothing to change or (a check) everything present; 1 refused, cancelled,
// something missing; 2 a bad argument. After a hand-over with nothing else to do, or after a write,
// the skill's outcome decides: 0 installed or current, 1 not. Nothing here loads OpenTUI or Solid.
import { parse } from "jsonc-parser";
import { DEFAULT_PASEO_BRIDGE } from "../../agent/catalogue.ts";
import { blockLines, checkLines, readSetupFile, REPORT_HEADINGS, shortPath } from "../apply.ts";
import { describeChange } from "../edit.ts";
import type { ListRow, ListValue } from "../keys/list.ts";
import { choiceRowLines, linesAsked } from "../prompt.ts";
import { confirm, isTerminal, setupPrompter, type SetupContext, type SetupIo } from "../setup-command.ts";
import { undoCommand, writeSetup } from "../write.ts";
import { bridgeMissingLines, checkBlock, checkPaseo, everythingPresent, type PaseoCheck } from "./check.ts";
import { commentedKeys, entryValue, hasOldFallback, missingStart, opsText, RENAME_TEXT, paseoLabel, PASEO_VALUES, planPaseoSetup, type PaseoChange, type PaseoRowChoice, type PaseoValue } from "./edit.ts";
import { harnessProviders, type HarnessProvider } from "./providers.ts";
import { noColorSet } from "../keys/terminal.ts";
import { handOverSkill, SKILL_STEP_HEADING, skillWanted } from "./skill.ts";

export const SETUP_PASEO_HELP = `Usage: acp-tui setup paseo [--check] [--harness <name>=<value>[,...]] [--yes] [--plain]

Sets up your harnesses to run through Paseo. It checks Paseo, the
paseo-acp-bridge and the Paseo daemon (starting the bridge for a moment
to ask the daemon) and says what to install or start; it never installs
or starts a program or the daemon itself. Then, for each harness with a
Paseo provider, it asks how it runs: arrows move, Space and the Left and
Right keys change a row, Enter accepts and Esc cancels:

  direct only                            never through Paseo
  Paseo: start in Paseo                  new sessions in Paseo; run directly
                                         when the bridge is not installed
  Paseo: start direct, move when wanted  new sessions directly; "Move this
                                         session to Paseo" moves one

It changes only paseo_provider, paseo_fallback and paseo_start in the
harnesses you change, adds paseo_start to an entry that has
paseo_provider without it and renames the old key fallback to
paseo_fallback; before writing it shows the changes, asks, and keeps a
backup. To choose which harness acp-tui starts by default, run
acp-tui setup --default <name>.

With paseo-acp-bridge 0.3.0 or later, when the move-to-paseo skill (for
harnesses run directly) is not installed or is older than the bridge,
setup then hands the terminal to paseo-acp-bridge install-skill, which
lists what it will do and asks before changing anything. Without a
terminal or with --yes it prints that command instead. Install the
skill where your harnesses run.

  --check            Print the checks and exit: 0 when Paseo, the bridge
                     and the daemon are all there, else 1. Without a
                     terminal and without --harness, setup paseo does this.
  --harness <name>=<value>
                     Set a harness without asking, as paseo_start does:
                     always, on_move or never (repeatable; commas
                     between them).
  --yes, -y          Do not ask before writing.
  --plain            Ask line by line (type a row number and a letter,
                     such as 2p) instead of with the arrow keys;
                     ACP_TUI_PROMPT=lines does the same.
`;

/** The `--harness` words, as the `paseo_start` setting names them, and the choice each makes. */
const VALUE_WORDS: Readonly<Record<string, PaseoValue>> = { always: "paseo", on_move: "direct-start", never: "direct" };
const VALUE_WORD_LIST = "always, on_move and never";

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
        if (at <= 0) throw new ArgumentError(`--harness takes <name>=<value>, the value one of ${VALUE_WORD_LIST}, not '${plainText(item)}'`);
        const key = item.slice(0, at);
        const word = item.slice(at + 1);
        if (!Object.hasOwn(VALUE_WORDS, word)) throw new ArgumentError(`--harness ${plainText(item)}: the value is one of ${VALUE_WORD_LIST}, not '${plainText(word)}'`);
        const value = VALUE_WORDS[word]!;
        if (harness.has(key) && harness.get(key) !== value) throw new ArgumentError(`--harness gives ${plainText(key)} twice`);
        harness.set(key, value);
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

/** The detail of a harness with no Paseo provider available. */
export const NO_PROVIDER_DETAIL = "(no provider available)";
/** In the listing, after the detail of an entry with `paseo_provider` but no `paseo_start`. */
export const NO_START_NOTE = "no paseo_start yet";
/** In the listing, after the detail of an entry that still has the old key `fallback`. */
export const OLD_FALLBACK_NOTE = "fallback is now paseo_fallback";
/** The question above the rows. */
export const PASEO_QUESTION = "How should each harness enabled for acp-tui run?";
/** The heading of the harnesses as `--check` lists them. */
export const PASEO_LISTING_HEADING = "Harnesses enabled for acp-tui:";

/** The row's detail: the provider (with the daemon's label), and what to know about it. */
function rowDetail(provider: HarnessProvider, entry: unknown): string {
  const parts = [`Provider: ${provider.provider}${provider.label !== null && provider.label !== provider.provider ? ` (${provider.label})` : ""}`];
  if (provider.offer === "unavailable-in-paseo") parts.push("unavailable in Paseo");
  const object = (entry ?? {}) as Record<string, unknown>;
  if (entryValue(entry) === "paseo" && (object["paseo_fallback"] ?? object["fallback"]) !== "direct") parts.push("no fallback");
  return parts.join(", ");
}

/** A change as the preview and the report list it. */
function changeLine(change: PaseoChange): string {
  if (change.kind === "entry") return `${change.name}: ${paseoLabel(change.to)} (${opsText(change.ops)}; line ${change.line})`;
  if (change.kind === "rename") return `${change.name}: ${RENAME_TEXT} (line ${change.line})`;
  return `${describeChange(change)} (line ${change.line})`;
}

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
  // Narrowed, for the function below.
  const readFile = file;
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
  // With the keyboard list the line is written without its newline and erased (CR, then erase the
  // line) once the result is drawn, so it never moves the cursor up; line by line it stays.
  const transient = terminal && !linesAsked({ plain: parsed.plain, env });
  const CHECKING = "Checking Paseo, the bridge and the daemon...";
  if (transient) io.stdout.write(CHECKING);
  else if (terminal) out([CHECKING]);
  const bridgeSettings = file.catalogue.paseo ?? DEFAULT_PASEO_BRIDGE;
  const check: PaseoCheck = await checkPaseo({ ...context.paseo, bridge: bridgeSettings, env, platform });
  if (transient) io.stdout.write("\r\x1b[2K");
  // `--harness` or `--default` answer the questions instead of asking them.
  const named = parsed.harness.size > 0 || parsed.defaultName !== null;
  // The skill step follows the harness step on a terminal (stdin a terminal too: install-skill asks
  // there), not with --check or --yes, when there is something to install; otherwise the block's
  // `skill` line names the command to run.
  const skillStep = terminal && !parsed.check && !parsed.yes && check.skill !== null && skillWanted(check.skill);
  const checked = checkBlock(check, { short: (p) => shortPath(p, context), skillHandedOver: skillStep });
  out(checked);
  if (check.bridge === null) {
    out(["", ...bridgeMissingLines(check)]);
    return 1;
  }
  const present = everythingPresent(check);

  // The providers of every entry. `offered` (any provider) is what `--harness` may set, as before;
  // the question's rows are those with a provider available (`choosable`), then the rest (`listedOnly`)
  // shown with `x` and left as they are.
  const entries = rawEntries(file.text);
  const commented = commentedKeys(file.text ?? "");
  const listed = check.daemon.state === "connected" || check.daemon.state === "unreachable" ? check.daemon.providers : null;
  const providers = harnessProviders(
    file.entries.map((name) => ({
      name,
      paseoProvider: ((entries[name] ?? {}) as Record<string, unknown>)["paseo_provider"] as string | undefined,
      commentedProvider: commented.get(name)?.get("paseo_provider")?.value ?? null,
    })),
    listed,
  );
  const offered = providers.filter((p) => p.provider !== null);
  const start = new Map(offered.map((p) => [p.name, entryValue(entries[p.name])]));
  const choosable = providers.filter((p) => p.offer !== "none");
  const listedOnly = providers.filter((p) => p.offer === "none");
  const valueList: ListValue[] = PASEO_VALUES.map((v) => ({ id: v.id, mark: v.label, letter: v.letter, label: v.label }));
  const rowsSpec: ListRow[] = [
    ...choosable.map((p) => ({ id: p.name, name: p.name, detail: rowDetail(p, entries[p.name]), value: start.get(p.name)! })),
    ...listedOnly.map((p) => ({ id: p.name, name: p.name, detail: NO_PROVIDER_DETAIL, disabled: true, muted: true })),
  ];
  // The listing (`--check`, or no terminal) also says which entries setup would give `paseo_start`,
  // and which still use the old key `fallback`.
  const note = (row: ListRow): string[] => [...(row.disabled !== true && missingStart(entries[row.id]) ? [NO_START_NOTE] : []), ...(hasOldFallback(entries[row.id]) ? [OLD_FALLBACK_NOTE] : [])];
  const listedRows = rowsSpec.map((row) => (note(row).length > 0 ? { ...row, detail: [row.detail, ...note(row)].join(", ") } : row));
  const listing = (): string[] => [
    "",
    PASEO_LISTING_HEADING,
    ...choiceRowLines({ rows: listedRows, values: valueList }, Object.fromEntries(choosable.map((p) => [p.name, start.get(p.name)!]))),
  ];

  if (parsed.check) {
    out(listing());
    return present ? 0 : 1;
  }
  if (!terminal && !named) {
    out([...listing(), "", "acp-tui setup paseo asks how each harness runs only on a terminal; in a script name them, for example:", `  acp-tui setup paseo --harness ${file.entries[0]}=always`, "Nothing was written."]);
    return present ? 0 : 1;
  }

  let values: Map<string, PaseoValue>;
  let defaultName: string | null = null;
  const suggested = file.currentDefault ?? file.previousDefault;
  const prompter = setupPrompter(io, parsed.plain, env);
  // The keyboard list draws the blocks above it on the alternate screen.
  prompter.printed(checked);
  // Whether the harness step reached an end after which the skill step follows: written, nothing to
  // change, no provider, or the preview declined (not Esc, a bad argument or a failure).
  let reachedSkill = false;
  // Whether setup's own part had nothing to do (so the hand-over's outcome is the exit status).
  let nothingToDo = false;
  let status: number;
  try {
    status = await configure();
  } finally {
    // The line reader lets go of the terminal before the bridge is given it.
    prompter.close();
  }
  if (!skillStep || !reachedSkill) return status;
  out(["", noColorSet(env) ? SKILL_STEP_HEADING : `\x1b[2m${SKILL_STEP_HEADING}\x1b[22m`]);
  const outcome = await handOverSkill(bridgeSettings.command, { env, platform, ...(context.skillRunner ? { run: context.skillRunner } : {}) });
  out(["", outcome.line]);
  return status === 0 || nothingToDo ? outcome.status : status;

  async function configure(): Promise<number> {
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
      if (choosable.length === 0) {
        out(["", `None of your harnesses has a Paseo provider available (${listedOnly.map((p) => p.name).join(", ")}); give an entry paseo_provider by hand. Nothing was written.`]);
        reachedSkill = true;
        nothingToDo = true;
        return 1;
      }
      const answer = await prompter.choices({ heading: ["", PASEO_QUESTION], rows: rowsSpec, values: valueList });
      if (answer === null) {
        out(["", "Setup cancelled; nothing was written."]);
        return 1;
      }
      // Only the rows to choose are answered; a row listed only keeps its value.
      values = new Map(start);
      for (const p of choosable) values.set(p.name, (answer[p.name] ?? start.get(p.name)!) as PaseoValue);
    }

    // The rows changed, and every row left as it was whose entry has its own paseo_provider but no
    // paseo_start: setup brings such hand-written entries in line by writing their current value.
    const rows: PaseoRowChoice[] = offered.flatMap((p): PaseoRowChoice[] => {
      if (values.get(p.name) !== start.get(p.name)) return [{ name: p.name, to: values.get(p.name)!, provider: p.provider! }];
      return missingStart(entries[p.name]) ? [{ name: p.name, to: start.get(p.name)!, provider: p.provider!, fill: true }] : [];
    });
    const planned = planPaseoSetup(readFile.text!, { rows, defaultName }, platform, { env, ...(context.fault ? { fault: context.fault } : {}) });
    if (!planned.ok) {
      // A failure is not handed over: the user has a problem to fix first.
      fail([`the change to ${path} did not check out (${planned.failures.join("; ")}), so nothing was written.`, ...(planned.manual.length > 0 ? ["To do it by hand:", ...planned.manual.map((l) => `  ${l}`)] : [])]);
      return 1;
    }
    if (planned.changes.length === 0) {
      out(["", `Nothing needs changing; ${path} was not written.`]);
      reachedSkill = true;
      nothingToDo = true;
      return 0;
    }
    const lines = planned.changes.map(changeLine);
    // The preview lists the changes; the report then says only what it did not (the file written,
    // the backup and the undo line). Without a preview the report lists them.
    const previewed = terminal && !parsed.yes;
    if (previewed) {
      out(["", `Setup will change ${path}:`, ...lines.map((l) => `  ${l}`)]);
      if (!(await confirm(prompter.lines(), path))) {
        out(["Nothing was written."]);
        reachedSkill = true;
        return 1;
      }
    }
    const written = writeSetup(readFile.path, planned.text, { ...context.writers, ...context.rename, platform, env, expected: readFile.text!, ...(context.now ? { now: context.now } : {}) });
    if (!written.ok) {
      fail([written.message]);
      return 1;
    }
    out([
      "",
      ...blockLines([
        [REPORT_HEADINGS.changes, previewed ? [] : lines],
        [REPORT_HEADINGS.wrote, [path]],
        [REPORT_HEADINGS.backup, [shortPath(written.backup, context), `  to undo: ${undoCommand(written.backup, written.target, platform)}`]],
        [REPORT_HEADINGS.problems, checkLines(context)],
      ]),
    ]);
    reachedSkill = true;
    return 0;
  }
}
