// palette-keys-and-hints (spec tui-palette "Every entry shows a key or a hint", "Hints drawn apart
// from keys", "The slash menu shows hints", "Key help"; tui-theme "Route token"): the hints table,
// which entry shows what, how a hint is drawn, key help's keyless actions, and that no hint is cut
// at the IDE-pane width. Pure, over the full command catalogue.
import { describe, expect, test } from "bun:test";
import { TextAttributes } from "@opentui/core";
import { COMMAND_TITLES, DEFAULT_KEY_MAP, KEY_ACTIONS, KEY_CONTEXTS, keyLabel, keysFor, loadKeyMap } from "../../src/keys/keymap.ts";
import type { CatalogueEntry } from "../../src/keys/register.ts";
import { DEFAULT_THEME } from "../../src/theme/default-theme.ts";
import { MUTED } from "../../src/theme/legibility.ts";
import { resolveTheme } from "../../src/theme/resolve.ts";
import { helpItems } from "../../src/overlay/help.ts";
import { filterItems, overlayLayout, type ListItem, type OverlaySegment } from "../../src/overlay/list.ts";
import { clickHints, paletteHints, paletteItems, paletteRoutes, slashItems, type SlashState } from "../../src/overlay/palette.ts";

function catalogueFor(map = DEFAULT_KEY_MAP): CatalogueEntry[] {
  return KEY_CONTEXTS.flatMap((context) =>
    (KEY_ACTIONS[context] as readonly string[]).map((action) => ({
      name: `${context}.${action}`,
      context,
      action,
      title: (COMMAND_TITLES[context] as Record<string, string>)[action]!,
      keys: keysFor(map, context, action as never).map(keyLabel),
    })),
  );
}

const select = (id: string) => ({ type: "select" as const, id, name: id, category: id, currentValue: "a", options: [{ value: "a", name: "A" }] });
const ALL = [select("mode"), select("model"), select("thought_level")];
const slashState = (over: Partial<SlashState> = {}): SlashState => ({ configOptions: ALL, agentCommands: [], ...over });

/** The palette as it opens: routes and hints from the key map, the mouse policy and the module's text. */
function palette(over: { mouse?: string; configOptions?: typeof ALL; module?: string | null; map?: typeof DEFAULT_KEY_MAP } = {}): ListItem[] {
  const map = over.map ?? DEFAULT_KEY_MAP;
  const mouse = over.mouse ?? "wheel";
  const configOptions = over.configOptions ?? ALL;
  const catalogue = catalogueFor(map);
  return paletteItems(catalogue, {
    configOptions,
    mouse,
    permissionOptions: [],
    routes: paletteRoutes(map, { interrupt: "double", mouse }),
    hints: paletteHints(catalogue, slashState({ configOptions }), { mouse, configModule: over.module ?? null }),
  });
}
const titled = (items: readonly ListItem[], title: string) => items.find((i) => i.title === title)!;

describe("Every entry shows a key or a hint", () => {
  test("Typed-command hints: the mouse policy wheel, an agent with mode, model and effort", () => {
    const items = palette();
    const hint = (title: string) => titled(items, title).hint;
    // The session list has Alt+S, so no hint while the key is bound; freed, the typed command shows.
    expect(hint("Open the session list") ?? null).toBeNull();
    expect(titled(palette({ map: loadKeyMap({ global: { "alt+s": null } }) }), "Open the session list").hint).toBe("/sessions");
    expect(hint("Export the conversation as Markdown to a file")).toBe("/export");
    expect(hint("Add a directory…")).toBe("/add-dir <path>");
    expect(hint("Move this session to Paseo")).toBe("/move-to-paseo");
    expect(hint("Name this session…")).toBe("/name <name>");
    expect(hint("Choose the model")).toBe("/model");
    expect(hint("Choose the mode")).toBe("/mode");
    expect(hint("Choose the thinking level")).toBe("/effort");
  });

  test("Pickers: the click on the pill with full mouse, the typed command otherwise", () => {
    const full = palette({ mouse: "full" });
    for (const title of ["Choose the model", "Choose the mode", "Choose the thinking level"]) expect(titled(full, title).hint).toBe("click the pill");
    expect(titled(full, "Open the session list").keys).toEqual(["alt+s"]);
    expect(titled(palette({ mouse: "off" }), "Choose the model").hint).toBe("/model");
  });

  test("Problems hint with clicks, and none while the module is not drawn or the mouse reports no clicks", () => {
    expect(titled(palette({ mouse: "full", module: "config 2" }), "Configuration problems").hint).toBe("click config 2");
    expect(titled(palette({ mouse: "full", module: null }), "Configuration problems").hint ?? null).toBeNull();
    expect(titled(palette({ mouse: "wheel", module: "config 2" }), "Configuration problems").hint ?? null).toBeNull();
  });

  test("A key replaces the hint, and a key route (esc esc) stays a route, never a hint", () => {
    const map = loadKeyMap({ global: { "alt+s": "sessions" } });
    const sessions = titled(palette({ map }), "Open the session list");
    expect(sessions.keys).toEqual(["alt+s"]);
    expect(sessions.hint ?? null).toBeNull();
    const interrupt = titled(palette(), "Interrupt the turn");
    expect(interrupt.route).toBe("esc esc");
    expect(interrupt.hint ?? null).toBeNull();
  });

  test("No hint for an unlisted command: without a thought_level option no entry shows /effort", () => {
    const items = palette({ mouse: "off", configOptions: [select("mode"), select("model")] as typeof ALL });
    expect(items.some((i) => i.hint === "/effort")).toBe(false);
    expect(items.some((i) => i.title === "Choose the thinking level")).toBe(false);
  });

  test("Filter matches a hint", () => {
    const hits = filterItems(palette(), "/export").map((i) => i.title);
    expect(hits).toContain("Export the conversation as Markdown to a file");
  });

  test("Harness options and entries with neither key nor hint show nothing", () => {
    const fast = { id: "fast", type: "boolean" as const, name: "Fast mode", currentValue: false };
    const items = paletteItems(catalogueFor(), { configOptions: [...ALL, fast], mouse: "full", permissionOptions: [], hints: paletteHints(catalogueFor(), slashState(), { mouse: "full" }) });
    const row = titled(items, "Switch Fast mode on");
    expect([row.keys ?? [], row.route ?? null, row.hint ?? null]).toEqual([[], null, null]);
    expect(titled(items, "Copy the last answer").hint ?? null).toBeNull();
  });
});

describe("Hints drawn apart from keys", () => {
  const view = (items: ListItem[], filter: string) =>
    overlayLayout({ title: "Commands", filter, placeholder: "", items: filterItems(items, filter), grouped: true, selected: 0, offset: 0, width: 63, rows: 40, closeLabel: "esc", hints: [], marks: false });
  const segments = (items: ListItem[], filter: string): OverlaySegment[] => view(items, filter).lines.flat();

  test("the hint is in the route token and the keys are in muted", () => {
    const items = palette({ map: loadKeyMap({ global: { "alt+s": null } }) });
    const hint = segments(items, "sessions").find((s) => s.text.includes("/sessions") && s.token === "route");
    expect(hint).toBeDefined();
    const detach = segments(items, "detach").find((s) => s.text.includes("ctrl+d"));
    expect(detach?.token).toBe("muted");
  });

  test("route is muted italic by default, plain muted when a theme refs muted", () => {
    const t = resolveTheme(DEFAULT_THEME, {});
    expect(t.text("route").attributes & TextAttributes.ITALIC).toBe(TextAttributes.ITALIC);
    expect(t.text("muted").attributes & TextAttributes.ITALIC).toBe(0);
    const plain = resolveTheme({ ...DEFAULT_THEME, tokens: { ...DEFAULT_THEME.tokens, route: { ref: "muted" } } }, {});
    expect(plain.text("route").attributes & TextAttributes.ITALIC).toBe(0);
    expect(MUTED).toContain("route");
  });

  test("every hint fits whole in a 63-column pane (59 inner columns), whatever the entry's value", () => {
    const hints = new Set<string>();
    for (const mouse of ["full", "wheel"]) {
      const items = palette({ mouse, module: "config 12", map: loadKeyMap({ global: { "alt+s": null } }) });
      for (const item of items) if (item.hint) hints.add(item.hint);
      const text = view(items, "").lines.map((l) => l.map((s) => s.text).join(""));
      for (const item of items) if (item.hint) expect(text.some((row) => row.includes(item.hint!)), `${mouse}: ${item.hint}`).toBe(true);
    }
    expect([...hints].sort()).toEqual(["/add-dir <path>", "/effort", "/export", "/mode", "/model", "/move-to-paseo", "/name <name>", "/sessions", "click config 12", "click the pill"].sort());
    for (const hint of hints) expect(hint.startsWith("/") || hint.startsWith("click")).toBe(true);
  });
});

describe("The slash menu shows hints", () => {
  const catalogue = catalogueFor();
  test("No repeated command: /sessions shows its key and no hint", () => {
    const items = slashItems(catalogue, slashState({ hints: clickHints({ mouse: "wheel" }) }));
    const sessions = items.find((i) => i.title === "/sessions")!;
    expect([sessions.keys, sessions.route ?? null, sessions.hint ?? null]).toEqual([["alt+s"], null, null]);
    // Freed, it shows nothing: the typed command is the entry.
    const freed = slashItems(catalogueFor(loadKeyMap({ global: { "alt+s": null } })), slashState({ hints: clickHints({ mouse: "wheel" }) })).find((i) => i.title === "/sessions")!;
    expect([freed.keys, freed.route ?? null, freed.hint ?? null]).toEqual([[], null, null]);
  });

  test("Pill hint in the slash menu: /model shows click the pill with full mouse, nothing without", () => {
    const full = slashItems(catalogue, slashState({ hints: clickHints({ mouse: "full" }) }));
    expect(full.find((i) => i.title === "/model")!.hint).toBe("click the pill");
    expect(full.find((i) => i.title === "/export")!.hint ?? null).toBeNull();
    const wheel = slashItems(catalogue, slashState({ hints: clickHints({ mouse: "wheel" }) }));
    expect(wheel.find((i) => i.title === "/model")!.hint ?? null).toBeNull();
  });
});

describe("Key help lists keyless actions with their hints", () => {
  test("a freed session list is listed with /sessions, and the export is listed under Conversation", () => {
    const map = loadKeyMap({ global: { "alt+s": null, "alt+c": null } });
    const hints = paletteHints(catalogueFor(map), slashState(), { mouse: "wheel" });
    const items = helpItems(map, 59, undefined, hints);
    const sessions = items.find((i) => i.id === "help:global.sessions")!;
    expect([sessions.group, sessions.title, sessions.hint]).toEqual(["Anywhere", "Open the session list", "/sessions"]);
    const exported = items.find((i) => i.id === "help:global.export")!;
    expect([exported.group, exported.hint]).toEqual(["Conversation", "/export"]);
    // An action with neither a key nor a hint stays out.
    expect(items.some((i) => i.id === "help:global.copyItem")).toBe(false);
    // Drawn as in the palette: in the route token.
    const drawn = overlayLayout({ title: "Keys", filter: "", placeholder: "", items, grouped: true, selected: 0, offset: 0, width: 63, rows: 200, closeLabel: "esc", hints: [], marks: false }).lines.flat();
    expect(drawn.some((s) => s.text.includes("/sessions") && s.token === "route")).toBe(true);
  });

  test("without hints the list is as before", () => {
    const items = helpItems(loadKeyMap({ global: { "alt+s": null } }), 59);
    expect(items.some((i) => i.id === "help:global.sessions")).toBe(false);
  });
});
