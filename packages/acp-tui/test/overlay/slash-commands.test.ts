// day-one-feedback task 10.1 and 10.3 (spec tui-palette "acp-tui commands in the slash menu",
// "Typed acp-tui commands"; design D10): the slash table, which entries are listed, and which typed
// prompt runs a command. Pure, over the full command catalogue as palette.test.ts builds it.
import { describe, expect, test } from "bun:test";
import { filterItems } from "../../src/overlay/list.ts";
import { COMMAND_TITLES, DEFAULT_KEY_MAP, KEY_ACTIONS, KEY_CONTEXTS, keyLabel, keysFor } from "../../src/keys/keymap.ts";
import type { CatalogueEntry } from "../../src/keys/register.ts";
import { ACP_TUI_GROUP, ACP_TUI_TAG, agentItems, completionOf, enterCompletes, filterTypesCommand, paletteItems, rankSlashMatches, SLASH_COMMANDS, shadowedAgentNames, slashItems, slashStart, typedAddDirectory, typedName, typedSlashCommand } from "../../src/overlay/palette.ts";

function fullCatalogue(): CatalogueEntry[] {
  return KEY_CONTEXTS.flatMap((context) =>
    (KEY_ACTIONS[context] as readonly string[]).map((action) => ({
      name: `${context}.${action}`,
      context,
      action,
      title: (COMMAND_TITLES[context] as Record<string, string>)[action]!,
      keys: keysFor(DEFAULT_KEY_MAP, context, action as never).map(keyLabel),
    })),
  );
}

const select = (id: string, category = id) => ({ type: "select" as const, id, name: id, category, currentValue: "a", options: [{ value: "a", name: "A" }] });
const state = (over: Partial<Parameters<typeof slashItems>[1]> = {}) => ({ configOptions: [], agentCommands: [] as string[], ...over });
const names = (items: readonly { readonly title: string }[]) => items.map((i) => i.title);

describe("the slash table", () => {
  test("lists /model, /mode, /effort, /sessions, /find, /export, /add-dir, /move-to-paseo, /name, /help and /exit (in this order, for matching typed text), each running a catalogue action", () => {
    expect(SLASH_COMMANDS.map((c) => c.name)).toEqual(["model", "mode", "effort", "sessions", "find", "export", "add-dir", "move-to-paseo", "name", "help", "exit"]);
    const catalogue = new Set(fullCatalogue().map((e) => e.name));
    for (const command of SLASH_COMMANDS) expect(catalogue.has(command.command)).toBe(true);
  });
});

describe("acp-tui commands in the slash menu (task 10.1)", () => {
  test("Auggie without built-ins: a model and a mode but no effort option leaves out /effort", () => {
    const items = slashItems(fullCatalogue(), state({ configOptions: [select("model"), select("mode")], agentCommands: ["review"] }));
    expect(names(items)).toEqual(["/add-dir", "/exit", "/export", "/find", "/help", "/mode", "/model", "/move-to-paseo", "/name", "/sessions"]);
    for (const item of items) {
      expect(item.group).toBe(ACP_TUI_GROUP);
      expect(item.action.kind).toBe("command");
      expect(item.description).toBeTruthy();
    }
    // The key column shows the action's key.
    expect(items.find((i) => i.title === "/find")?.keys).toEqual(keysFor(DEFAULT_KEY_MAP, "global", "find").map(keyLabel));
  });

  test("an entry is listed only while its action is available: no option, no picker; an unregistered command is left out", () => {
    expect(names(slashItems(fullCatalogue(), state()))).toEqual(["/add-dir", "/exit", "/export", "/find", "/help", "/move-to-paseo", "/name", "/sessions"]);
    const noSessions = fullCatalogue().filter((e) => e.name !== "global.sessions");
    expect(names(slashItems(noSessions, state()))).not.toContain("/sessions");
    const all = slashItems(fullCatalogue(), state({ configOptions: [select("model"), select("mode"), select("effort", "thought_level")] }));
    expect(names(all)).toEqual(["/add-dir", "/effort", "/exit", "/export", "/find", "/help", "/mode", "/model", "/move-to-paseo", "/name", "/sessions"]);
  });

  test("acp-tui's name wins: an advertised command of the same name keeps acp-tui's entry and is hidden", () => {
    const st = state({ configOptions: [select("model")], agentCommands: ["model", "help", "review"] });
    const items = slashItems(fullCatalogue(), st);
    expect(names(items)).toContain("/model");
    expect(names(items)).toContain("/help");
    expect([...shadowedAgentNames(fullCatalogue(), st)].sort()).toEqual(["help", "model"]);
  });

  test("Agent command hidden by acp-tui's: an advertised move-to-paseo is hidden, review is not", () => {
    const st = state({ agentCommands: ["review", "move-to-paseo"] });
    expect(names(slashItems(fullCatalogue(), st)).filter((n) => n === "/move-to-paseo")).toEqual(["/move-to-paseo"]);
    expect([...shadowedAgentNames(fullCatalogue(), st)]).toEqual(["move-to-paseo"]);
  });

  test("The agent's name wins: an unlisted acp-tui command (no thought_level option) hides nothing", () => {
    const st = state({ configOptions: [select("model")], agentCommands: ["effort"] });
    expect(names(slashItems(fullCatalogue(), st))).not.toContain("/effort");
    expect(shadowedAgentNames(fullCatalogue(), st).has("effort")).toBe(false);
  });

  test("names compare exactly: an agent's `Model` does not clash with `model`", () => {
    expect(shadowedAgentNames(fullCatalogue(), state({ configOptions: [select("model")], agentCommands: ["Model"] })).size).toBe(0);
  });

  test("each entry runs the catalogue command the table names, with its context", () => {
    const items = slashItems(fullCatalogue(), state({ configOptions: [select("model")] }));
    expect(items.find((i) => i.title === "/model")?.action).toEqual({ kind: "command", name: "global.pickModel", context: "global" });
    expect(items.find((i) => i.title === "/export")?.action).toEqual({ kind: "command", name: "global.export", context: "global" });
    expect(items.find((i) => i.title === "/exit")?.action).toEqual({ kind: "command", name: "global.detach", context: "global" });
  });
});

describe("typed acp-tui commands (task 10.3)", () => {
  const options = { configOptions: [select("model")], agentCommands: [] as string[] };

  test("Exit typed: exactly /exit, surrounding white space allowed, runs detach", () => {
    expect(typedSlashCommand("/exit", fullCatalogue(), options)?.command).toBe("global.detach");
    expect(typedSlashCommand("  /exit \n", fullCatalogue(), options)?.command).toBe("global.detach");
    expect(typedSlashCommand("/model", fullCatalogue(), options)?.command).toBe("global.pickModel");
  });

  test("Arguments are text: anything else after or around the name is sent", () => {
    for (const text of ["/model sonnet", "/exit now", "please /exit", "/exit/", "/EXIT", "/", "//exit", "/unknown"]) {
      expect(typedSlashCommand(text, fullCatalogue(), options)).toBeNull();
    }
  });

  test("Advertised name runs acp-tui's command: the agent's /help does not take /help", () => {
    expect(typedSlashCommand("/help", fullCatalogue(), { ...options, agentCommands: ["help"] })?.command).toBe("global.keyHelp");
    expect(typedSlashCommand("/move-to-paseo", fullCatalogue(), { ...options, agentCommands: ["move-to-paseo"] })?.command).toBe("global.moveToPaseo");
    expect(typedSlashCommand("/help", fullCatalogue(), options)?.command).toBe("global.keyHelp");
  });

  test("Advertised name is sent: an unlisted name such as /effort with no thinking level option goes to the agent", () => {
    expect(typedSlashCommand("/effort", fullCatalogue(), { ...options, agentCommands: ["effort"] })).toBeNull();
  });

  test("an unavailable command is sent as text: /effort without a thinking level option", () => {
    expect(typedSlashCommand("/effort", fullCatalogue(), options)).toBeNull();
  });
});

describe("/add-dir (harness-feedback task 7.1; spec tui-palette \"Directory typed\")", () => {
  const options = { configOptions: [], agentCommands: [] as string[] };

  test("/add-dir with a path runs the command with that path; quotes round it are dropped; alone it is the plain command", () => {
    expect(typedAddDirectory("/add-dir ../lib", fullCatalogue(), options)).toBe("../lib");
    expect(typedAddDirectory("  /add-dir   ~/my docs  \n", fullCatalogue(), options)).toBe("~/my docs");
    expect(typedAddDirectory('/add-dir "../my lib"', fullCatalogue(), options)).toBe("../my lib");
    expect(typedAddDirectory("/add-dir", fullCatalogue(), options)).toBeNull();
    expect(typedAddDirectory("/add-dir ", fullCatalogue(), options)).toBeNull();
    expect(typedSlashCommand("/add-dir", fullCatalogue(), options)?.command).toBe("global.addDirectory");
    // The path is one line, and the name is exact.
    for (const text of ["/add-dir ../a\nmore", "/add-dirs ../a", "please /add-dir ../a", "/ADD-DIR ../a", "/add-dir\t"]) expect(typedAddDirectory(text, fullCatalogue(), options)).toBeNull();
    expect(typedSlashCommand("/add-dir ../lib", fullCatalogue(), options)).toBeNull();
  });

  test("acp-tui's name wins: with an advertised add-dir command, /add-dir <path> still runs acp-tui's", () => {
    expect(typedAddDirectory("/add-dir ../lib", fullCatalogue(), { ...options, agentCommands: ["add-dir"] })).toBe("../lib");
    expect(names(slashItems(fullCatalogue(), { ...options, agentCommands: ["add-dir"] }))).toContain("/add-dir");
  });

  test("The palette lists `Add a directory…` with the directory count as its value, and none when there are no directories", () => {
    const entry = (directories?: number) => paletteItems(fullCatalogue(), { configOptions: [], mouse: "full", permissionOptions: [], ...(directories === undefined ? {} : { directories }) }).find((i) => i.id === "global.addDirectory");
    expect(entry()?.title).toBe("Add a directory…");
    expect(entry()?.value ?? null).toBeNull();
    expect(entry(0)?.value ?? null).toBeNull();
    expect(entry(2)?.value).toBe("2");
    expect(entry(2)?.keys).toEqual([]);
  });
});

describe("completing a slash menu entry (slash-command-completion)", () => {
  test("an agent command completes to `/<name> ` with its input hint, and Enter completes it", () => {
    const [compact, review] = agentItems([
      { name: "review", description: "Review a pull request", inputHint: "PR number" },
      { name: "compact", description: "Compact the conversation", inputHint: null },
    ]);
    expect(completionOf(review!)).toEqual({ text: "/review ", hint: "PR number" });
    expect(completionOf(compact!)).toEqual({ text: "/compact ", hint: null });
    expect(enterCompletes(review!)).toBe(true);
    expect(enterCompletes(compact!)).toBe(true);
  });

  test("an acp-tui command completes to its slash name, never its title, with no hint; Enter completes only /add-dir and /name", () => {
    const items = slashItems(fullCatalogue(), state({ configOptions: [select("model")] }));
    const byTitle = new Map(items.map((i) => [i.title, i]));
    expect(completionOf(byTitle.get("/model")!)).toEqual({ text: "/model ", hint: null });
    expect(completionOf(byTitle.get("/add-dir")!)).toEqual({ text: "/add-dir ", hint: null });
    expect(completionOf(byTitle.get("/exit")!)).toEqual({ text: "/exit ", hint: null });
    expect(items.filter(enterCompletes).map((i) => i.title)).toEqual(["/add-dir", "/name"]);
  });

  test("a palette entry is not a slash command", () => {
    const [entry] = paletteItems(fullCatalogue(), { configOptions: [], mouse: "full", permissionOptions: [] });
    expect(completionOf(entry!)).toBeNull();
    expect(enterCompletes(entry!)).toBe(false);
  });

  test("a completed command is still a typed command: `/exit ` and `/model ` match with the space left", () => {
    const catalogue = fullCatalogue();
    expect(typedSlashCommand("/exit ", catalogue, state())?.name).toBe("exit");
    expect(typedSlashCommand("/model \n", catalogue, state({ configOptions: [select("model")] }))?.name).toBe("model");
  });
});

describe("order and ranking in the slash menu (slash-command-completion D6)", () => {
  const agent = (name: string, description: string) => ({ name, description, inputHint: null });
  const menu = (commands: ReturnType<typeof agent>[], over: Partial<Parameters<typeof slashItems>[1]> = {}) => [
    ...agentItems(commands).map((item) => ({ ...item, group: null })),
    ...slashItems(fullCatalogue(), state({ configOptions: [select("model"), select("mode")], ...over })),
  ];
  const shownFor = (items: ReturnType<typeof menu>, query: string) => rankSlashMatches(filterItems(items, query), query);

  test("Agent's order replaced: commands sent as review, compact, Bootstrap read Bootstrap, compact, review", () => {
    const items = agentItems([agent("review", "r"), agent("compact", "c"), agent("Bootstrap", "b")]);
    expect(names(items)).toEqual(["/Bootstrap", "/compact", "/review"]);
  });

  test("acp-tui's group is alphabetical: /add-dir, /exit, /export, /find, /help, /mode, /model, /move-to-paseo, /name, /sessions", () => {
    expect(names(slashItems(fullCatalogue(), state({ configOptions: [select("model"), select("mode")] })))).toEqual(["/add-dir", "/exit", "/export", "/find", "/help", "/mode", "/model", "/move-to-paseo", "/name", "/sessions"]);
  });

  test("Name before description: /appl lists /openspec-apply-change before /diagnose-crash, whose description mentions an application", () => {
    const items = menu([agent("diagnose-crash", "Diagnose a crash in the application"), agent("openspec-apply-change", "Implement tasks from an OpenSpec change")]);
    const shown = shownFor(items, "appl");
    expect(names(shown)).toEqual(["/openspec-apply-change", "/diagnose-crash"]);
    expect(slashStart(shown, "appl", () => false)).toBe(0);
    // The shared filter alone would have kept the harness's (here alphabetical) order.
    expect(names(filterItems(items, "appl"))).toEqual(["/diagnose-crash", "/openspec-apply-change"]);
  });

  test("every word must be in the name for the first tier: `apply change` ranks the name that holds both ahead of a description that does", () => {
    const items = menu([agent("apply-patch", "Apply a change"), agent("change-apply", "x"), agent("zeta", "apply every change")]);
    expect(names(shownFor(items, "apply change"))).toEqual(["/change-apply", "/apply-patch", "/zeta"]);
  });

  test("Word starts before the middle of a word: `ap` lists /claude-api and /openspec-apply-change before /heapdump", () => {
    const items = menu([agent("heapdump", "Write a heap dump"), agent("openspec-apply-change", "Implement tasks"), agent("claude-api", "Build with the API")]);
    const shown = shownFor(items, "ap");
    expect(names(shown).slice(0, 3)).toEqual(["/claude-api", "/openspec-apply-change", "/heapdump"]);
    expect(slashStart(shown, "ap", () => false)).toBe(0);
  });

  test("a word starts the name or a word of it after `-`, `_`, `:`, `.` or a space, and the `/` counts as a start", () => {
    const items = menu([agent("a-pi", "x"), agent("a_pi", "x"), agent("a:pi", "x"), agent("a.pi", "x"), agent("a pi", "x"), agent("api", "x"), agent("zapi", "x")]);
    // Five start a word of the name; `api` and `zapi` hold `pi` only in the middle of a word.
    expect(names(shownFor(items, "pi")).slice(0, 7)).toEqual(["/a pi", "/a-pi", "/a.pi", "/a:pi", "/a_pi", "/api", "/zapi"]);
    expect(names(shownFor(items, "/api")).slice(0, 1)).toEqual(["/api"]);
    // The leading slash is a start: `ap` finds /api in the first tier though it begins the name.
    expect(names(shownFor(items, "ap"))[0]).toBe("/api");
  });

  test("a filter of two words: both at word starts ranks first, one in the middle of a word second, and a description match last", () => {
    const items = menu([agent("map-change", "x"), agent("apply-change", "x"), agent("zeta", "apply every change"), agent("change-apply", "x")]);
    expect(names(shownFor(items, "ap ch")).slice(0, 4)).toEqual(["/apply-change", "/change-apply", "/map-change", "/zeta"]);
  });

  test("the subheading stands above the first description-only entry of each group, and only while filtering", () => {
    const items = menu([agent("diagnose-crash", "Diagnose a crash in the application"), agent("openspec-apply-change", "Implement tasks from an OpenSpec change"), agent("zed", "the model application")]);
    const shown = shownFor(items, "appl");
    expect(names(shown)).toEqual(["/openspec-apply-change", "/diagnose-crash", "/zed"]);
    expect(shown.map((i) => i.subheadingAbove ?? null)).toEqual([null, "-- matching descriptions --", null]);
    // With acp-tui's own matching too, the one list has one subheading, above the first
    // description-only entry of all.
    const second = shownFor(menu([agent("compact", "model context")]), "model");
    expect(second.map((i) => [i.title, i.subheadingAbove ?? null])).toEqual([["/model", null], ["/compact", "-- matching descriptions --"]]);
    // No filter, no subheading; and no description-only entry, no subheading.
    expect(rankSlashMatches(items, "").some((i) => i.subheadingAbove)).toBe(false);
    expect(shownFor(items, "openspec").some((i) => i.subheadingAbove)).toBe(false);
    // The subheading is not an item, so the filter never matches it.
    expect(shownFor(items, "matched")).toEqual([]);
  });

  test("Name match in the acp-tui group: /mode and /model come before /compact (description), the one list has no groups and the selection starts on /mode", () => {
    const items = menu([agent("compact", "Compact the conversation and its model context")]);
    const shown = shownFor(items, "mode");
    expect(names(shown)).toEqual(["/mode", "/model", "/compact"]);
    expect(shown.map((i) => i.group)).toEqual([null, null, null]);
    expect(slashStart(shown, "mode", () => false)).toBe(0);
  });

  test("Both sources in one list: `name` puts acp-tui's /name first, tagged, then Claude's /rename, then description matches under one subheading, with no group", () => {
    const items = menu([agent("rename", "Rename the conversation"), agent("btw", "Ask a side question about the name"), agent("compact", "Compact the conversation and name it")]);
    const shown = shownFor(items, "name");
    expect(names(shown)).toEqual(["/name", "/rename", "/btw", "/compact"]);
    expect(shown.map((i) => i.group)).toEqual([null, null, null, null]);
    expect(shown.map((i) => i.tag ?? null)).toEqual([ACP_TUI_TAG, null, null, null]);
    expect(shown.map((i) => i.subheadingAbove ?? null)).toEqual([null, null, "-- matching descriptions --", null]);
    expect(slashStart(shown, "name", () => false)).toBe(0);
    // The tag and the group are the ranking's, not the items': Enter and Tab still act on the entry.
    expect(shown[0]!.id).toBe("slash:name");
    expect(enterCompletes(shown[0] as ReturnType<typeof slashItems>[number])).toBe(true);
  });

  test("Both sources: the order is alphabetical across them in each tier, an exact name first in the first tier", () => {
    const items = menu([agent("a-mode", "x"), agent("zmode-tool", "x")], { configOptions: [select("model"), select("mode")] });
    // `/a-mode` (word start) would sort before `/mode`; the exact name goes first. `/model` is not a word-start-only match: it starts a word too.
    const shown = shownFor(items, "mode");
    expect(names(shown)).toEqual(["/mode", "/a-mode", "/model", "/zmode-tool"]);
    expect(shown.map((i) => i.tag ?? null)).toEqual([ACP_TUI_TAG, null, ACP_TUI_TAG, null]);
  });

  test("One source only: the groups, the heading and no tag stay as they were", () => {
    const items = menu([agent("compact", "Compact the conversation"), agent("review", "Review")]);
    // Only the agent's commands match.
    const agentOnly = shownFor(items, "comp");
    expect(names(agentOnly)).toEqual(["/compact"]);
    expect(agentOnly[0]!.tag).toBeUndefined();
    // Only acp-tui's match: its group stays, so its heading shows.
    const ownOnly = shownFor(items, "export");
    expect(ownOnly.map((i) => i.group)).toEqual([ACP_TUI_GROUP]);
    expect(ownOnly.some((i) => i.tag)).toBe(false);
    // No filter: both groups, no tag.
    expect(rankSlashMatches(items, "").some((i) => i.tag)).toBe(false);
  });

  test("Description only: no name matches, the order is alphabetical order across both sources and the selection starts on the first entry", () => {
    const items = menu([agent("zed", "the conversation"), agent("alpha", "also the conversation")]);
    const shown = shownFor(items, "conversation");
    expect(names(shown)[0]).toBe("/alpha");
    // acp-tui's `/export` and `/find` mention the conversation too: one alphabetical list across both sources.
    expect(names(shown)).toEqual(["/alpha", "/export", "/find", "/zed"]);
    expect(slashStart(shown, "conversation", () => false)).toBe(0);
  });

  test("an empty filter keeps the menu's order and starts on the first entry; muted entries are skipped", () => {
    const items = menu([agent("b", "x"), agent("a", "y")]);
    expect(names(rankSlashMatches(items, ""))).toEqual(names(items));
    expect(slashStart(items, "", () => false)).toBe(0);
    expect(slashStart(items, "", (i) => i === 0)).toBe(1);
    expect(slashStart(shownFor(items, "a"), "a", (i) => i === 0)).toBeGreaterThan(0);
  });
});

describe("/name (session-name-and-jump-keys; spec tui-palette \"Naming the session\")", () => {
  const options = state();

  test("/name with text names the session; alone it is the plain command; text that is not exactly it is sent", () => {
    expect(typedName("/name auth refactor", fullCatalogue(), options)).toBe("auth refactor");
    expect(typedName("  /name   spike  \n", fullCatalogue(), options)).toBe("spike");
    expect(typedName("/name", fullCatalogue(), options)).toBeNull();
    expect(typedName("/name ", fullCatalogue(), options)).toBeNull();
    expect(typedSlashCommand("/name", fullCatalogue(), options)?.command).toBe("global.nameSession");
    for (const text of ["/names x", "please /name x", "/NAME x"]) expect(typedName(text, fullCatalogue(), options)).toBeNull();
    expect(typedSlashCommand("/name x", fullCatalogue(), options)).toBeNull();
  });

  test("Name typed: acp-tui's name wins, an advertised rename is the agent's own", () => {
    expect(typedName("/name x", fullCatalogue(), { ...options, agentCommands: ["name"] })).toBe("x");
    expect(typedName("/rename x", fullCatalogue(), { ...options, agentCommands: ["rename"] })).toBeNull();
    expect(names(slashItems(fullCatalogue(), { ...options, agentCommands: ["rename"] }))).toContain("/name");
    expect(shadowedAgentNames(fullCatalogue(), { ...options, agentCommands: ["rename"] }).has("rename")).toBe(false);
  });

  test("completion carries the current name, and Enter completes /name", () => {
    const name = slashItems(fullCatalogue(), options).find((i) => i.title === "/name")!;
    expect(completionOf(name)).toEqual({ text: "/name ", hint: null });
    expect(completionOf(name, "auth refactor")).toEqual({ text: "/name auth refactor", hint: null });
    expect(enterCompletes(name)).toBe(true);
  });
});

describe("Typed command with an argument (session-name-and-jump-keys; spec tui-palette)", () => {
  const options = state();

  test("a listed name then white space steps the menu aside; the name alone, an unknown first word and a changed case do not", () => {
    const cat = fullCatalogue();
    expect(filterTypesCommand("name foo", cat, options)).toBe(true);
    expect(filterTypesCommand("name ", cat, options)).toBe(true);
    expect(filterTypesCommand("add-dir ../lib", cat, options)).toBe(true);
    expect(filterTypesCommand("name", cat, options)).toBe(false);
    expect(filterTypesCommand("nam ", cat, options)).toBe(false);
    expect(filterTypesCommand("Name ", cat, options)).toBe(false);
    expect(filterTypesCommand(" name ", cat, options)).toBe(false);
    expect(filterTypesCommand("nonesuch foo", cat, options)).toBe(false);
  });

  test("an agent command steps aside too; an unlisted acp-tui name is the agent's or nothing", () => {
    const cat = fullCatalogue();
    expect(filterTypesCommand("review 12", cat, { ...options, agentCommands: ["review"] })).toBe(true);
    expect(filterTypesCommand("review 12", cat, options)).toBe(false);
    // `effort` is listed only with a thinking level option: without one, only the agent's own counts.
    expect(filterTypesCommand("effort ", cat, options)).toBe(false);
    expect(filterTypesCommand("effort ", cat, { ...options, agentCommands: ["effort"] })).toBe(true);
  });

  test("an agent command hidden by acp-tui's counts as acp-tui's", () => {
    expect(filterTypesCommand("help ", fullCatalogue(), { ...options, agentCommands: ["help"] })).toBe(true);
  });
});
