// The commented default configuration (mvp-configuration task 9.2, revised after Marcus's reading
// in task 12.7; spec tui-config "Commented default configuration"): what `acp-tui config
// --print-default` prints. A complete `config.jsonc` with every setting at its default, each
// preceded by its description from the schema (schema.ts) and what values it takes, built by
// walking the schema, so it cannot disagree with validation or the JSON Schema.
//
// The output loads without problems and gives exactly the configuration acp-tui uses with no file
// (test/config/config-command.test.ts): the built-in defaults, with no harness in effect and no
// `default_agent_server` (install-harness-choice, design D7: acp-tui reads an absent file so). So a
// setting with no default, whose absence is its meaning (the layout's `margins`, `screen`, `prompt`
// and `modules`, which keep the default layout's; `terminals` entries; key contexts), is shown
// commented out with the value acp-tui uses without it, and objects of names (`theme.tokens`,
// `glyphs.overrides`, `keys`) are empty, with commented examples, each introduced as "Example, not
// active"; `agent_servers` holds only commented examples, and `default_agent_server` is a commented
// example line.
//
// Task 12.7 (Marcus, 13 October 2026): the header is in sections with headings; a setting whose
// values each need a meaning (`valueListOf`) prints a heading line and one line per value
// (`"full" - ...`) instead of listing its values twice; and no comment line opens a parenthesis,
// bracket, brace or quoted string that it does not close, because editors check each comment line
// on its own (PhpStorm's grammar inspection reported "Unpaired symbol" for the hard-wrapped
// lines). `comment` keeps such a group on one line, letting the line run past the width when the
// group alone is too long.
import type { z } from "zod";
import { BLOCK_NAMES, DEFAULT_LAYOUT } from "../layout/layout.ts";
import { MODULE_IDS, MODULES } from "../layout/modules.ts";
import { KEY_ACTIONS, KEY_CONTEXTS } from "../keys/keymap.ts";
import { CLAUDE_EXAMPLE_COMMAND } from "../agent/command.ts";
import { AGENT_EXAMPLES, enabledAbout, enabledEntry, type AgentExample } from "../agent/examples.ts";
import { TERMINAL_TABLE, type TerminalCapabilities } from "../renderer/capabilities.ts";
import { describeSchema } from "./load.ts";
import { shippedChoice, type HarnessChoice } from "./harness-choice.ts";
import {
  AgentServerSchema,
  defaultConfig,
  describeOf,
  moduleDescription,
  PILL_NAMES,
  SECTIONS,
  TERMINAL_IDS,
  unwrap,
  valueListOf,
  type SectionName,
  type ValueList,
} from "./schema.ts";

type AnySchema = z.core.$ZodType;
type Def = { type: string; [key: string]: unknown };
const defOf = (schema: AnySchema): Def => (schema as unknown as { def: Def }).def;

/** Comment lines are wrapped to this width, indentation included. */
export const WIDTH = 100;
const STEP = "  ";

const OPENERS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}" };
const CLOSERS = new Set(Object.values(OPENERS));

/**
 * The words of `text` grouped so that no group opens a parenthesis, bracket, brace or double quote
 * it does not close: a group is one word, or the words from an opening symbol to its closing one.
 * Apostrophes are not quotes. Unbalanced text ends in one group running to its end.
 */
export function unbreakableGroups(text: string): string[] {
  const groups: string[] = [];
  let group: string[] = [];
  const stack: string[] = [];
  let quoted = false;
  for (const word of text.split(/\s+/).filter((w) => w !== "")) {
    group.push(word);
    for (const ch of word) {
      if (ch === '"') quoted = !quoted;
      else if (quoted) continue;
      else if (OPENERS[ch]) stack.push(OPENERS[ch]!);
      else if (CLOSERS.has(ch) && stack[stack.length - 1] === ch) stack.pop();
    }
    if (stack.length === 0 && !quoted) {
      groups.push(group.join(" "));
      group = [];
    }
  }
  if (group.length > 0) groups.push(group.join(" "));
  return groups;
}

/**
 * `text` as `//` comment lines at `indent`, wrapped between groups (`unbreakableGroups`); a line
 * break in `text` starts a new line. A paragraph's first line starts with `first`, the lines after
 * it with `hang`.
 */
export function comment(text: string, indent: string, hang = "", first = ""): string[] {
  const prefix = `${indent}// `;
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    let lead = first;
    for (const group of unbreakableGroups(paragraph)) {
      if (line !== "" && prefix.length + lead.length + line.length + 1 + group.length > WIDTH) {
        lines.push(prefix + lead + line);
        line = group;
        lead = hang;
      } else line = line === "" ? group : `${line} ${group}`;
    }
    lines.push(line === "" ? `${indent}//` : prefix + lead + line);
  }
  return lines;
}

/** A blank comment line, between a header heading and its text. */
const blank = (indent: string): string => `${indent}//`;

/** Lines already in JSONC form, commented out at `indent`. */
const commentedOut = (lines: readonly string[], indent: string): string[] => lines.map((l) => `${indent}// ${l}`);

const json = (value: unknown): string => JSON.stringify(value).replace(/,"/g, ', "').replace(/":/g, '": ').replace(/^\{"/, '{ "').replace(/\}$/, " }").replace(/^\{ \}$/, "{}");

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The object schema of a setting (through wrappers, and the object branch of a union such as
 *  `theme`'s name-or-object), or null when it takes no object of named fields. */
function objectShape(schema: AnySchema): Record<string, AnySchema> | null {
  const inner = unwrap(schema);
  const def = defOf(inner);
  if (def.type === "object") return def["shape"] as Record<string, AnySchema>;
  if (def.type === "union") {
    for (const option of def["options"] as AnySchema[]) {
      const shape = objectShape(option);
      if (shape) return shape;
    }
  }
  return null;
}

/** A value list: the heading, one line per value with its meaning, then the note. `label` names
 *  the setting before the heading (a field of an entry: `"strikethrough" - how ...:`). */
function valueListLines(list: ValueList, indent: string, label?: string): string[] {
  const heading = label === undefined ? `${list.heading}:` : `${label} - ${clause(list.heading)}:`;
  const inner = label === undefined ? "" : STEP;
  return [
    ...comment(heading, indent),
    ...list.values.flatMap(([value, meaning]) => comment(`${JSON.stringify(value)} - ${meaning}`, indent, `${inner}${STEP}`, inner)),
    ...(list.note ? comment(list.note, indent) : []),
  ];
}

/** The comment of a leaf setting: its value list, else its description and what it takes. */
function leafComment(schema: AnySchema, indent: string): string[] {
  const list = valueListOf(schema);
  if (list) return valueListLines(list, indent);
  return comment(`${describeOf(schema) ?? ""} Takes ${describeSchema(schema)}.`.trim(), indent);
}

/** A field of an entry described in its parent's comment: `"name" - what it is`, or its value
 *  list under that label. */
function fieldLines(name: string, schema: AnySchema, indent: string): string[] {
  const label = JSON.stringify(name);
  const list = valueListOf(schema);
  if (list) return valueListLines(list, indent, label);
  return comment(`${label} - ${clause(describeOf(schema))}`, indent, STEP);
}

/** A description as a clause within a sentence: lower-case first letter, no final full stop. */
function clause(description: string | undefined): string {
  const text = (description ?? "").replace(/\.$/, "");
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** `strikethrough` as the setting names a terminal's built-in strikethrough form. */
function strikeMode(c: TerminalCapabilities): "sgr9" | "overlay" | "colour" {
  if (c.sgr9) return "sgr9";
  if (c.combiningStrike) return "overlay";
  return "colour";
}

/** The words that introduce every commented example, so it cannot be mistaken for a setting in
 *  effect. */
export const EXAMPLE = "Example, not active:";

/** `text` with its first letter capitalised: a commented example's comment starts as a sentence. */
/** The comment above the commented `default_agent_server` example line. */
export const DEFAULT_EXAMPLE_TEXT = "Claude as the default harness, once its entry above is enabled.";

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** What a commented-out default is, for settings whose absence is their meaning. */
const ABSENT = "The default layout's value, shown commented out, applies while this is not set:";

export { AGENT_EXAMPLES };

/** The `"key": value` pairs of an agent example's entry, in the order the default file writes
 *  them. */
function entryPairs(entry: AgentExample["entry"]): string[] {
  const list = (values: readonly string[]) => JSON.stringify(values).replace(/","/g, '", "');
  return [
    `"command": ${JSON.stringify(entry.command)}`,
    `"args": ${list(entry.args)}`,
    ...(entry.env ? [`"env": ${json(entry.env)}`] : []),
    ...(entry.additionalDirectoryArgs ? [`"additional_directory_args": ${list(entry.additionalDirectoryArgs)}`] : []),
    ...(entry.additionalDirectories ? [`"additional_directories": ${list(entry.additionalDirectories)}`] : []),
    ...(entry.startupTimeoutSeconds !== undefined ? [`"startup_timeout_seconds": ${entry.startupTimeoutSeconds}`] : []),
  ];
}

/** An agent example's entry as one JSONC line, with its trailing comma (also what `acp-tui setup`
 *  looks for when it uncomments an example: src/setup/edit.ts). */
export function agentLine(name: string, entry: AgentExample["entry"]): string {
  return `${JSON.stringify(name)}: { ${entryPairs(entry).join(", ")} },`;
}

/** An agent example's entry with one key per line (arrays and `env` inline), at `indent` with its
 *  keys `step` further in, and its trailing comma: what the default file writes for an entry in
 *  effect and what `acp-tui setup` writes when it enables an example. */
export function agentBlock(name: string, entry: AgentExample["entry"], indent: string, step: string = STEP): string[] {
  const pairs = entryPairs(entry);
  return [`${indent}${JSON.stringify(name)}: {`, ...pairs.map((pair, i) => `${indent}${step}${pair}${i < pairs.length - 1 ? "," : ""}`), `${indent}},`];
}

/** What one rendering puts in effect: the harness choice (install-harness-choice). No text depends
 *  on it but the entries in effect and `default_agent_server`. */
interface Rendering {
  readonly choice: HarnessChoice;
  readonly ownClaudeAdapter: boolean;
}

/** An example's lines: in effect (one key per line) or commented out (one line), followed by its
 *  commented alternative (`auggie`'s) after a blank line. An entry in effect is introduced by its
 *  own words, capitalised; nothing here names the default or what chose the entries. */
function exampleLines(example: AgentExample, indent: string, ctx: Rendering): string[] {
  const active = ctx.choice.enabled.includes(example.name);
  const suggestion = example.suggestion;
  const [first, ...rest] = suggestion?.about.split(". ") ?? [];
  const instead = `to use it in place of the ${example.name} entry above, comment out or delete that entry and remove the // in front of this line`;
  const alternative = suggestion ? ["", ...comment(capital([`${first}; ${instead}`, ...rest].join(". ")), indent), ...commentedOut([agentLine(example.name, suggestion.entry)], indent)] : [];
  if (!active) return [...comment(capital(example.about), indent), ...commentedOut([agentLine(example.name, example.entry)], indent), ...alternative];
  return [...comment(capital(enabledAbout(example, ctx.ownClaudeAdapter)), indent), ...agentBlock(example.name, enabledEntry(example, ctx.ownClaudeAdapter), indent), ...alternative];
}

type Special = (key: string, schema: AnySchema, indent: string, ctx: Rendering) => string[];

const SPECIALS: Readonly<Record<string, Special>> = {
  agent_servers: (key, schema, indent, ctx) => {
    const inner = indent + STEP;
    const fields = objectShape(AgentServerSchema as unknown as AnySchema)!;
    return [
      ...comment(describeOf(schema) ?? "", indent),
      ...comment("Each entry takes:", indent),
      ...(["command", "args", "env", "additional_directory_args", "additional_directories", "paseo_provider", "paseo_fallback", "paseo_start"] as const).flatMap((field) => fieldLines(field, fields[field]!, indent)),
      ...comment('The harness runs in the session directory, so give paths in "command" and "args" as absolute paths.', indent),
      ...comment(
        "Each harness needs an entry here: acp-tui launches nothing else by name. An entry that is not commented out is in effect; every commented one is an example, not active. Install the harness, then remove the // in front of its line, or run acp-tui setup. With more than one in effect, set default_agent_server below to the one acp-tui starts without a harness name.",
        indent,
      ),
      `${indent}"${key}": {`,
      ...AGENT_EXAMPLES.flatMap((example, i) => [...(i > 0 ? [""] : []), ...exampleLines(example, inner, ctx)]),
      "",
      ...comment(
        `Claude run through Paseo, so Paseo's apps show the session too. paseo_provider is Paseo's own name for the provider, and the bridge (the paseo section below) must be installed. The command and args are not run through Paseo; they run only if the entry also sets paseo_fallback to "direct", when the bridge is missing or you choose to run the harness directly.`,
        inner,
      ),
      ...commentedOut([`"claude-paseo": { "command": ${JSON.stringify(CLAUDE_EXAMPLE_COMMAND[0])}, "args": ${JSON.stringify(CLAUDE_EXAMPLE_COMMAND.slice(1)).replace(/","/g, '", "')}, "paseo_provider": "claude" },`], inner),
      `${indent}},`,
    ];
  },

  // Not set by default (install-harness-choice D7): a commented example line, unless the harness
  // choice names a default, which is then in effect.
  default_agent_server: (key, schema, indent, ctx) => {
    const name = ctx.choice.defaultName;
    if (name !== null) return [...leafComment(schema, indent), `${indent}"${key}": ${JSON.stringify(name)},`];
    return [...leafComment(schema, indent), ...comment(DEFAULT_EXAMPLE_TEXT, indent), ...commentedOut([`"${key}": "claude",`], indent)];
  },

  // The bridge's command is commented out, since only a harness with paseo_provider uses it.
  paseo: (key, schema, indent) => [
    ...comment(`${describeOf(schema) ?? ""} command is a list: the program, then any leading arguments. ${ABSENT}`, indent),
    ...commentedOut([`"${key}": { "command": ["paseo-acp-bridge"], "args": [] },`], indent),
  ],

  // Read only from a project file (configured-harnesses D8), so this file names it without setting it.
  additional_directories: (_key, schema, indent) => comment(describeOf(schema) ?? "", indent),

  terminals: (key, schema, indent) => {
    const inner = indent + STEP;
    const entry = objectShape(objectShape(schema)!["default"]!)!;
    const rows = TERMINAL_IDS.map((id) => {
      const row = TERMINAL_TABLE[id];
      return `"${id}": { "wheel_lines": ${row.wheelLines}, "strikethrough": "${strikeMode(row.capabilities)}", "hyperlinks": ${row.capabilities.osc8} },`;
    });
    return [
      ...comment(describeOf(schema) ?? "", indent),
      `${indent}"${key}": {`,
      ...comment(
        "Each terminal's built-in values, which apply without these lines; they are shown commented out. To replace one, uncomment that terminal's line and change the value. Each entry takes:",
        inner,
      ),
      ...(["wheel_lines", "strikethrough", "hyperlinks"] as const).flatMap((field) => fieldLines(field, entry[field]!, inner)),
      ...commentedOut(rows, inner),
      `${indent}},`,
    ];
  },

  "theme.tokens": (key, schema, indent) => [
    ...comment(
      `${describeOf(schema) ?? ""} Each value is an ANSI palette index from 0 to 255, "default", a "#rrggbb" colour, or an object of "color" and the attributes "bold", "dim", "italic" and "underline". Surfaces also take "derived". acp-tui config --print-schema lists every token with what it styles.`,
      indent,
    ),
    `${indent}"${key}": {`,
    ...comment(`Blue accents, and warnings in bold yellow.`, indent + STEP),
    ...commentedOut(['"accent": 4,', '"warning": { "color": 3, "bold": true },'], indent + STEP),
    `${indent}},`,
  ],

  "glyphs.overrides": (key, schema, indent) => [
    ...comment(`${describeOf(schema) ?? ""} acp-tui glyphs --test prints every glyph by name.`, indent),
    `${indent}"${key}": {`,
    ...comment(`A triangle as the first-level bullet.`, indent + STEP),
    ...commentedOut(['"list.bullet.1": "▸",'], indent + STEP),
    `${indent}},`,
  ],

  "layout.margins": (key, schema, indent) => [...comment(`${describeOf(schema) ?? ""} ${ABSENT}`, indent), ...commentedOut([`"${key}": ${json(DEFAULT_LAYOUT.margins)},`], indent)],

  "layout.screen": (key, schema, indent) => [
    ...comment(
      `${describeOf(schema) ?? ""} Each region is a block, one of ${BLOCK_NAMES.map((b) => JSON.stringify(b)).join(", ")}; a spacer { "spacer": n }; or a bar { "left": [...], "center": [...], "right": [...] } of module names. ${ABSENT}`,
      indent,
    ),
    ...commentedOut([`"${key}": [`, ...DEFAULT_LAYOUT.screen.map((region) => `${STEP}${json(region)},`), "],"], indent),
  ],

  "layout.prompt": (key, schema, indent) => [
    ...comment(`${describeOf(schema) ?? ""} ${ABSENT} the three pills, and on the right the usage module, drawn there as {used}/{size}.`, indent),
    ...commentedOut([`"${key}": { "pills": ${json(PILL_NAMES)}, "right": ["usage"] },`], indent),
  ],

  "layout.modules": (key, schema, indent) => {
    // Commented out as a whole, each module's description a comment inside it (`// //`), so the
    // block stays valid JSONC when its outer comment marks are removed.
    const inner = `${indent}// ${STEP}`;
    const lines: string[] = [];
    for (const id of MODULE_IDS) {
      const { format, priority, hideWhenEmpty } = MODULES[id].defaults;
      lines.push(...comment(`${JSON.stringify(id)} - ${clause(moduleDescription(id))}.`, inner, STEP));
      lines.push(`${inner}"${id}": { "format": ${JSON.stringify(format)}, "priority": ${priority}, "hide_when_empty": ${hideWhenEmpty} },`);
    }
    return [
      ...comment(`${describeOf(schema) ?? ""} Each module takes "format", "priority" and "hide_when_empty". Each module's defaults, shown commented out, apply while this is not set:`, indent),
      `${indent}// "${key}": {`,
      ...lines,
      `${indent}// },`,
    ];
  },

  keys: (key, schema, indent) => {
    const inner = indent + STEP;
    return [
      ...comment(
        `${describeOf(schema) ?? ""} Keys are written as the key help (F1) shows them, such as "ctrl+q", "shift+tab" or "f3"; actions by their IDs. With no entry, the built-in key map applies. The contexts, each with its actions:`,
        indent,
      ),
      ...KEY_CONTEXTS.flatMap((context) => comment(`${JSON.stringify(context)} - ${KEY_ACTIONS[context].join(", ")}`, indent, STEP)),
      `${indent}"${key}": {`,
      ...comment(`Detach moved from ctrl+d to ctrl+q.`, inner),
      ...commentedOut(['"global": { "ctrl+d": null, "ctrl+q": "detach" },'], inner),
      `${indent}},`,
    ];
  },
};

/** The lines of one setting at `indent` (with its comment), its default `value`. */
function setting(path: string, key: string, schema: AnySchema, value: unknown, indent: string, ctx: Rendering): string[] {
  const special = SPECIALS[path];
  if (special) return special(key, schema, indent, ctx);
  const shape = objectShape(schema);
  const isRecord = defOf(unwrap(schema)).type === "record";
  if (shape && !isRecord && isPlainObject(value)) {
    const lines = [...comment(describeOf(schema) ?? "", indent), `${indent}"${key}": {`];
    for (const [field, fieldSchema] of Object.entries(shape)) {
      if (field in value || SPECIALS[`${path}.${field}`]) lines.push(...setting(`${path}.${field}`, field, fieldSchema, value[field], indent + STEP, ctx));
    }
    lines.push(`${indent}},`);
    return lines;
  }
  return [...leafComment(schema, indent), `${indent}"${key}": ${json(value)},`];
}

/** Where the file is, as the header's first paragraph says it, per platform (tui-config
 *  "Configuration locations on Windows"). */
const LOCATION: Readonly<Record<"posix" | "win32", { readonly file: string; readonly schemaExample: string }>> = {
  posix: {
    file: "This is acp-tui's configuration file: $XDG_CONFIG_HOME/acp-tui/config.jsonc, or ~/.config/acp-tui/config.jsonc when XDG_CONFIG_HOME is not set.",
    schemaExample: "file:///home/you/.config/acp-tui/config.schema.json",
  },
  win32: {
    file: "This is acp-tui's configuration file: %APPDATA%\\acp-tui\\config.jsonc, or $XDG_CONFIG_HOME\\acp-tui\\config.jsonc when XDG_CONFIG_HOME is set.",
    schemaExample: "file:///C:/Users/you/AppData/Roaming/acp-tui/config.schema.json",
  },
};

/** The body of the header's "Making changes" section. */
const MAKING_CHANGES =
  "Lines that are not commented out are in effect: edit a value to change that setting. Each holds its built-in default, apart from the harness entries under agent_servers and default_agent_server. A commented-out line shows either the value used while its setting is absent, or an example: remove the // to use it. Delete whatever you do not need: an absent setting keeps its default, except that a harness works only while it has an entry under agent_servers.";

export type FileHeader = readonly { readonly heading: string; readonly paragraphs: readonly string[] }[];

/** The header: a title, then sections, each a heading and its paragraphs (task 12.7), naming the
 *  platform's location. It is the same for every harness choice: it says nothing about who wrote
 *  the file or which harnesses it holds. */
export function defaultFileHeader(platform: NodeJS.Platform = process.platform): FileHeader {
  const location = LOCATION[platform === "win32" ? "win32" : "posix"];
  return [
    {
      heading: "acp-tui configuration",
      paragraphs: [`${location.file} acp-tui config --path shows where acp-tui looks for it. It is JSONC: JSON that allows comments and trailing commas.`],
    },
    {
      heading: "Making changes",
      paragraphs: [
        MAKING_CHANGES,
      ],
    },
    {
      heading: "Validating changes",
      paragraphs: [
        "acp-tui config --check checks this file and the project file of the current directory. It prints each problem with its line and column, and exits with status 1 if there is an error, or 0 if there are only warnings or no problems.",
        'A running acp-tui reports problems too: "config N" in the status row, and every problem in full under "Configuration problems" in the command palette (ctrl+p, or ? in an empty prompt box). A setting with a wrong value keeps its last good value; an unknown name is only a warning, and is ignored.',
      ],
    },
    {
      heading: "Live reload",
      paragraphs: [
        "A running acp-tui reloads this file within a second of a save, and most changes apply at once. Two apply later: agent_servers and default_agent_server from the next session you start, and terminals.<id>.hyperlinks from the next start of acp-tui.",
        "The command-line options --mouse, --wheel-lines, --exit-print and --clipboard win over this file for the run they are given in.",
      ],
    },
    {
      heading: "Project files",
      paragraphs: [
        "A project may have its own .acp-tui.jsonc, which applies over this file for sessions in that project. acp-tui reads the nearest one, from the session directory up to the root of its git work tree. It takes the same settings, except agent_servers, default_agent_server, agent_startup_timeout_seconds, clipboard, terminals, and the keys of the card and elicitation contexts. Its additional_directories, read only from a project file (in this file, directories go in each agent_servers entry), are limited to directories inside the parent of the project's own directory, and never the home directory or a directory below a name starting with a dot.",
      ],
    },
    {
      heading: "Editor completion",
      paragraphs: [
        `For completion and checking in an editor, save the JSON Schema that acp-tui config --print-schema prints, and name it in a "$schema" key at the top of this file, such as "$schema": "${location.schemaExample}". acp-tui ignores "$schema".`,
      ],
    },
  ];
}

/** The header on Linux and macOS. */
export const DEFAULT_FILE_HEADER: FileHeader = defaultFileHeader("linux");

/** The header as comment lines: each heading with a blank comment line after it, and one between
 *  sections. */
function headerLines(platform: NodeJS.Platform): string[] {
  const lines: string[] = [];
  defaultFileHeader(platform).forEach(({ heading, paragraphs }, i) => {
    if (i > 0) lines.push(blank(""));
    lines.push(...comment(heading, ""), blank(""));
    for (const paragraph of paragraphs) lines.push(...comment(paragraph, ""));
  });
  return lines;
}

/**
 * The commented default configuration file; its header names `platform`'s location. With a harness
 * choice (install-harness-choice; `harness-choice.ts` builds and checks it), the chosen examples are
 * in effect under `agent_servers` (the default has none), and `default_agent_server` is the chosen
 * default; the shipped choice, or none, gives exactly what `acp-tui config --print-default` prints.
 * Apart from those entries and that line the text is the same for every choice. With
 * `ownClaudeAdapter`, a `claude` entry in effect runs the adapter the user has installed.
 */
export function commentedDefault(platform: NodeJS.Platform = process.platform, choice?: HarnessChoice, ownClaudeAdapter = false): string {
  const chosen = choice ?? shippedChoice();
  const ctx: Rendering = { choice: chosen, ownClaudeAdapter };
  const defaults = defaultConfig() as unknown as Record<SectionName, unknown>;
  const lines: string[] = [...headerLines(platform), "{"];
  (Object.keys(SECTIONS) as SectionName[]).forEach((section, i) => {
    if (i > 0) lines.push("");
    lines.push(...setting(section, section, SECTIONS[section] as unknown as AnySchema, defaults[section], STEP, ctx));
  });
  lines.push("}");
  return `${lines.join("\n")}\n`;
}
