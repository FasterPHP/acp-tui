// The keyboard list (setup-paseo-and-npm, design D1; spec tui-harness-setup "Keyboard checklist",
// "Keyboard checklist keys and marks", "Answering the checklist" and "Default harness question"),
// drawn on a headless xterm through an injected KeyIo.
import { describe, expect, test } from "bun:test";
import { ESC_DELAY_MS } from "../../../src/setup/keys/decode.ts";
import { askList, CHECKLIST_HINT, CHECKLIST_REFRESH_HINT, CLEAR_SCREEN, listFits, PICK_HINT, RESIZE_DEBOUNCE_MS, type ChecklistSpec, type DrawnBlock, type ListRow, type ListValue } from "../../../src/setup/keys/list.ts";
import { KEY, screen, type Screen } from "./screen.ts";

const HARNESSES: ChecklistSpec = {
  kind: "checklist",
  heading: ["Choose the harnesses acp-tui may start:", ""],
  rows: [
    { id: "claude", name: "claude", columns: ["Claude Code"], detail: "found: ~/.local/bin/claude", value: "on" },
    { id: "codex", name: "codex", columns: ["Codex"], detail: "not found" },
    { id: "opencode", name: "opencode", columns: ["OpenCode"], detail: "not found" },
    { id: "auggie", name: "auggie", columns: ["Auggie"], detail: "not found" },
  ],
};

const THREE: readonly ListValue[] = [
  { id: "direct", mark: "direct only", letter: "n" },
  { id: "paseo", mark: "Paseo: start in Paseo", letter: "p" },
  { id: "direct-start", mark: "Paseo: start direct, move when wanted", letter: "d" },
];

/** Positioning the list must never use while no resize happens: save and restore the cursor (CSI
 *  and DEC forms), absolute rows or columns, the alternate screen. (After a resize it clears the
 *  screen from `CSI H`; the resize tests check that.) */
const FORBIDDEN = /\x1b\[s|\x1b\[u|\x1b7|\x1b8|\x1b\[\d*(;\d*)?[Hf]|\x1b\[\d*[Gd`]|\x1b\[\?(1049|47|1047)[hl]/;

/** The visible screen's lines, right-trimmed. */
function screenLines(s: Screen): string[] {
  const b = s.term.buffer.active;
  const out: string[] = [];
  for (let y = 0; y < s.term.rows; y++) out.push(b.getLine(b.viewportY + y)?.translateToString(true) ?? "");
  return out;
}

/** Lets the resize debounce run out, then waits for the drawing. */
async function afterResize(s: Screen): Promise<void> {
  s.clock.advance(RESIZE_DEBOUNCE_MS);
  await s.flush();
}

/** The list's own lines on screen, from the first row to the hint (or the last row). */
function rows(s: Screen): string[] {
  return s.lines().filter((l) => /^[> ] /.test(l) || l.includes("move ·"));
}

describe("Keyboard checklist", () => {
  test("Ticking with keys: claude ticked and focused, Down, Space and Enter accept claude and codex; the screen after each key", async () => {
    const s = screen();
    const pending = askList(s.io, HARNESSES);
    await s.flush();
    expect(s.lines()).toEqual([
      "Choose the harnesses acp-tui may start:",
      "",
      "> [x] 1 claude    Claude Code  found: ~/.local/bin/claude",
      "  [ ] 2 codex     Codex        not found",
      "  [ ] 3 opencode  OpenCode     not found",
      "  [ ] 4 auggie    Auggie       not found",
      CHECKLIST_HINT,
    ]);
    expect(s.cursorShown()).toBe(false);
    await s.keys(KEY.down);
    expect(rows(s).slice(0, 2)).toEqual(["  [x] 1 claude    Claude Code  found: ~/.local/bin/claude", "> [ ] 2 codex     Codex        not found"]);
    await s.keys(KEY.space);
    expect(rows(s)[1]).toBe("> [x] 2 codex     Codex        not found");
    await s.keys(KEY.enter);
    const outcome = await pending;
    expect(outcome).toEqual({ kind: "accept", values: { claude: "on", codex: "on", opencode: "off", auggie: "off" } });
    expect(s.output()).not.toMatch(FORBIDDEN);
  });

  test("Picked with keys: claude focused and codex, Down and Enter pick codex", async () => {
    const s = screen();
    const pending = askList(s.io, { kind: "pick", heading: ["Which should acp-tui start by default?"], rows: [{ id: "claude", name: "claude" }, { id: "codex", name: "codex" }], focus: "claude" });
    await s.flush();
    expect(s.lines()).toEqual(["Which should acp-tui start by default?", "> 1 claude", "  2 codex", PICK_HINT]);
    await s.keys(KEY.down);
    expect(s.lines()).toEqual(["Which should acp-tui start by default?", "  1 claude", "> 2 codex", PICK_HINT]);
    await s.keys(KEY.enter);
    expect(await pending).toEqual({ kind: "accept", picked: "codex" });
    // The final drawing keeps the answer in the scrollback: no focus marker, a tick on the picked row.
    expect(s.lines()).toEqual(["Which should acp-tui start by default?", "  1 claude", "✓ 2 codex"]);
  });

  test("a cancelled pick marks no row", async () => {
    const s = screen();
    const pending = askList(s.io, { kind: "pick", rows: [{ id: "a", name: "a" }, { id: "b", name: "b" }] });
    await s.keys("q");
    expect(await pending).toEqual({ kind: "cancel" });
    expect(s.lines()).toEqual(["  1 a", "  2 b"]);
  });

  test("a pick starts on the suggested row", async () => {
    const s = screen();
    const pending = askList(s.io, { kind: "pick", rows: [{ id: "a", name: "a" }, { id: "b", name: "b" }, { id: "c", name: "c" }], focus: "c" });
    await s.keys(KEY.enter);
    expect(await pending).toEqual({ kind: "accept", picked: "c" });
  });

  test("Long rows cut: 60 columns and an 80-character path; no row wraps, the path ends with …, moving the focus redraws the list over itself", async () => {
    const s = screen({ cols: 60 });
    const path = `/home/u/${"very-long-directory/".repeat(3)}bin/claude`.padEnd(80, "x");
    expect(path.length).toBe(80);
    const spec: ChecklistSpec = { ...HARNESSES, rows: [{ ...HARNESSES.rows[0]!, detail: `found: ${path}` }, ...HARNESSES.rows.slice(1)] };
    const pending = askList(s.io, spec);
    await s.flush();
    const before = s.lines();
    for (const key of [KEY.down, KEY.down, KEY.up, KEY.space, KEY.end, KEY.home]) {
      await s.keys(key);
      const now = s.lines();
      expect(now).toHaveLength(before.length);
      const buffer = s.term.buffer.active;
      for (let y = 0; y < buffer.length; y++) expect(buffer.getLine(y)!.isWrapped).toBe(false);
      for (const line of now) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(59);
    }
    const first = s.lines().find((l) => l.includes("claude"))!;
    expect(first).toEndWith("…");
    expect(Bun.stringWidth(first)).toBe(59);
    expect(first).toStartWith("> [x] 1 claude    Claude Code  found: /home/u/very-long");
    await s.keys(KEY.enter);
    await pending;
    expect(s.output()).not.toMatch(FORBIDDEN);
  });

  test("Resize: the screen is cleared and the list drawn again at its top, heading included, with the focus and values unchanged", async () => {
    const s = screen({ cols: 80, prefill: "$ acp-tui setup\r\n" });
    const pending = askList(s.io, HARNESSES);
    await s.keys(KEY.down, KEY.space);
    await s.resize(50);
    // Nothing is drawn until the resize has settled.
    expect(s.output()).not.toContain(CLEAR_SCREEN);
    await afterResize(s);
    expect(s.output().split(CLEAR_SCREEN)).toHaveLength(2);
    expect(screenLines(s).slice(0, 7)).toEqual([
      "Choose the harnesses acp-tui may start:",
      "",
      "  [x] 1 claude    Claude Code  found: ~/.local/b…",
      "> [x] 2 codex     Codex        not found",
      "  [ ] 3 opencode  OpenCode     not found",
      "  [ ] 4 auggie    Auggie       not found",
      "↑↓ move · space change · enter accept · esc canc…",
    ]);
    await s.keys(KEY.down);
    expect(screenLines(s).slice(2, 5)).toEqual(["  [x] 1 claude    Claude Code  found: ~/.local/b…", "  [x] 2 codex     Codex        not found", "> [ ] 3 opencode  OpenCode     not found"]);
    await s.keys(KEY.enter);
    expect(await pending).toEqual({ kind: "accept", values: { claude: "on", codex: "on", opencode: "off", auggie: "off" } });
    // The final drawing replaces the live one in place: one copy of each row, no hint.
    expect(screenLines(s).filter((l) => l.includes("opencode"))).toHaveLength(1);
    expect(screenLines(s).some((l) => l.includes("move ·"))).toBe(false);
  });

  test("Resize redraws once: several quick resizes, wider and narrower, leave exactly one copy of the rows and one hint on the screen", async () => {
    const prefill = Array.from({ length: 12 }, (_, i) => `earlier output ${i}\r\n`).join("");
    const wide: ChecklistSpec = { ...HARNESSES, rows: HARNESSES.rows.map((r) => ({ ...r, detail: `${r.detail} ${"x".repeat(60)}` })) };
    const s = screen({ cols: 60, rows: 20, prefill });
    const pending = askList(s.io, wide);
    await s.keys(KEY.down);
    for (const cols of [90, 40, 120, 30, 100]) {
      await s.resize(cols);
      s.clock.advance(10);
      await s.flush();
    }
    expect(s.output().split(CLEAR_SCREEN)).toHaveLength(1);
    await afterResize(s);
    expect(s.output().split(CLEAR_SCREEN)).toHaveLength(2);
    const view = screenLines(s);
    for (const name of ["claude", "codex", "opencode", "auggie"]) expect(view.filter((l) => new RegExp(`\\d ${name} `).test(l))).toHaveLength(1);
    expect(view.filter((l) => l.startsWith("↑↓ move"))).toHaveLength(1);
    expect(view.filter((l) => l.startsWith("Choose the harnesses"))).toHaveLength(1);
    expect(view[0]).toBe("Choose the harnesses acp-tui may start:");
    expect(view.every((l) => Bun.stringWidth(l) <= 99)).toBe(true);
    // The scrollback is kept: no CSI 3J.
    expect(s.output()).not.toContain("\x1b[3J");
    expect(view[3]).toStartWith("> [ ] 2 codex");
    await s.keys(KEY.enter);
    expect((await pending).kind).toBe("accept");
    expect(screenLines(s).filter((l) => /\d opencode /.test(l))).toHaveLength(1);
  });

  test("a key while a resize is pending redraws at once, then handles the key", async () => {
    const s = screen({ cols: 80 });
    const pending = askList(s.io, HARNESSES);
    await s.flush();
    await s.resize(50);
    await s.keys(KEY.down);
    expect(s.output().split(CLEAR_SCREEN)).toHaveLength(2);
    expect(screenLines(s)[3]).toBe("> [ ] 2 codex     Codex        not found");
    // The timer was cancelled: nothing more is drawn when it would have fired.
    const before = s.output().length;
    await afterResize(s);
    expect(s.output().length).toBe(before);
    await s.keys(KEY.enter);
    await pending;
  });

  test("Resize with no resize event (Windows): the width is polled on the next key", async () => {
    const s = screen({ cols: 80, resizeEvents: false });
    const pending = askList(s.io, HARNESSES);
    await s.flush();
    const output = s.output().length;
    await s.resize(50, false);
    expect(s.output().length).toBe(output);
    await s.keys(KEY.down);
    const view = screenLines(s);
    expect(view[0]).toBe("Choose the harnesses acp-tui may start:");
    expect(view[3]).toBe("> [ ] 2 codex     Codex        not found");
    expect(s.output().split(CLEAR_SCREEN)).toHaveLength(2);
    await s.keys(KEY.esc);
    s.clock.advance(ESC_DELAY_MS);
    expect(await pending).toEqual({ kind: "cancel" });
  });

  test("Answer kept in the scrollback: the final drawing has the values, no focus marker and no hint, and the cursor is shown", async () => {
    const s = screen({ prefill: "$ acp-tui setup\r\n" });
    const pending = askList(s.io, HARNESSES);
    await s.keys(KEY.down, KEY.space, KEY.enter);
    await pending;
    await s.flush();
    expect(s.lines()).toEqual([
      "$ acp-tui setup",
      "Choose the harnesses acp-tui may start:",
      "",
      "  [x] 1 claude    Claude Code  found: ~/.local/bin/claude",
      "  [x] 2 codex     Codex        not found",
      "  [ ] 3 opencode  OpenCode     not found",
      "  [ ] 4 auggie    Auggie       not found",
    ]);
    expect(s.cursorShown()).toBe(true);
    // The cursor waits at the start of the line below the list, where the next output goes.
    expect(s.term.buffer.active.cursorX).toBe(0);
    expect(s.term.buffer.active.baseY + s.term.buffer.active.cursorY).toBe(7);
  });
});

describe("Short terminal", () => {
  const TEN: ChecklistSpec = { kind: "checklist", heading: ["Choose:"], rows: Array.from({ length: 10 }, (_, i) => ({ id: `r${i + 1}`, name: `row${i + 1}` })) };

  /** The live list's lines on the viewport: from the heading down. */
  function viewport(s: Screen): string[] {
    const b = s.term.buffer.active;
    const out: string[] = [];
    for (let y = 0; y < s.term.rows; y++) out.push(b.getLine(b.viewportY + y)?.translateToString(true) ?? "");
    return out;
  }

  test("Short terminal: 10 rows in an 8-row terminal; Down through every row leaves no stray rows, the focused row always visible, the final drawing holds all rows", async () => {
    const s = screen({ rows: 8 });
    const pending = askList(s.io, TEN);
    await s.flush();
    // Heading, five slots, hint: 7 lines, the eighth holds the cursor.
    expect(viewport(s)).toEqual(["Choose:", "> [ ] 1  row1", "  [ ] 2  row2", "  [ ] 3  row3", "  [ ] 4  row4", "  ↓ 6 more", CHECKLIST_HINT, ""]);
    for (let focus = 2; focus <= 10; focus++) {
      await s.keys(KEY.down);
      const lines = s.lines();
      // Nothing left behind: the buffer is the heading, five slots and the hint, as at the start.
      expect(lines).toHaveLength(7);
      expect(lines[0]).toBe("Choose:");
      expect(lines[6]).toBe(CHECKLIST_HINT);
      expect(lines.filter((l) => l.startsWith(">"))).toEqual([`> [ ] ${String(focus).padEnd(2)} row${focus}`]);
    }
    expect(viewport(s).slice(1, 6)).toEqual(["  ↑ 6 more", "  [ ] 7  row7", "  [ ] 8  row8", "  [ ] 9  row9", "> [ ] 10 row10"]);
    await s.keys(KEY.up, KEY.up, KEY.up, KEY.up);
    expect(viewport(s).slice(1, 6)).toEqual(["  ↑ 5 more", "> [ ] 6  row6", "  [ ] 7  row7", "  [ ] 8  row8", "  ↓ 2 more"]);
    await s.keys(KEY.space, KEY.enter);
    const outcome = await pending;
    expect(outcome.kind).toBe("accept");
    await s.flush();
    const all = s.lines().filter((l) => /^  \[[ x]\] /.test(l));
    expect(all).toHaveLength(10);
    expect(all[5]).toBe("  [x] 6  row6");
    expect(s.lines().some((l) => l.includes("more"))).toBe(false);
    expect(s.output()).not.toMatch(FORBIDDEN);
  });

  test("a digit keeps the focus in view; Home and End too", async () => {
    const s = screen({ rows: 8 });
    const pending = askList(s.io, TEN);
    await s.keys("8");
    expect(viewport(s).slice(1, 6)).toEqual(["  ↑ 5 more", "  [ ] 6  row6", "  [ ] 7  row7", "> [ ] 8  row8", "  ↓ 2 more"]);
    await s.keys("2");
    expect(viewport(s).slice(1, 6)).toEqual(["  [ ] 1  row1", "> [ ] 2  row2", "  [ ] 3  row3", "  [ ] 4  row4", "  ↓ 6 more"]);
    await s.keys(KEY.end);
    expect(viewport(s)[5]).toBe("> [ ] 10 row10");
    await s.keys(KEY.home);
    expect(viewport(s)[1]).toBe("> [ ] 1  row1");
    expect(s.lines()).toHaveLength(7);
    await s.keys("q");
    await pending;
  });

  test("the live drawing never exceeds the height less one line, the hint and notes included", async () => {
    for (const rows of [6, 7, 9, 12]) {
      const s = screen({ rows });
      const pending = askList(s.io, { ...TEN, notes: ["a note"] });
      for (let i = 0; i < 10; i++) {
        await s.keys(KEY.down);
        expect(s.lines().length).toBeLessThanOrEqual(rows - 1);
      }
      await s.keys("q");
      await pending;
    }
  });

  test("a resize to fewer lines redraws at the top with the new window, focus and values unchanged", async () => {
    const s = screen({ rows: 20 });
    const pending = askList(s.io, TEN);
    await s.keys("5", KEY.space);
    await s.resize(80, true, 8);
    await afterResize(s);
    const view = viewport(s);
    const hint = view.lastIndexOf(CHECKLIST_HINT);
    expect(view.slice(hint - 5, hint)).toEqual(["  ↑ 2 more", "  [ ] 3  row3", "  [ ] 4  row4", "> [x] 5  row5", "  ↓ 5 more"]);
    await s.keys(KEY.enter);
    expect((await pending).kind).toBe("accept");
  });

  test("listFits: heading, notes, hint and three rows within the height less one", () => {
    expect(listFits(TEN, 6)).toBe(true);
    expect(listFits(TEN, 5)).toBe(false);
    expect(listFits({ ...TEN, rows: TEN.rows.slice(0, 2) }, 5)).toBe(true);
    expect(listFits(TEN, undefined)).toBe(true);
  });
});

describe("Keyboard checklist keys and marks", () => {
  test("Three values: Space twice and Left leave the row on its second value", async () => {
    const s = screen({ cols: 100 });
    const pending = askList(s.io, { kind: "checklist", values: THREE, rows: [{ id: "claude", name: "claude" }, { id: "codex", name: "codex" }] });
    await s.flush();
    expect(rows(s)[0]).toBe("> 1 claude  [direct only]");
    await s.keys(KEY.space);
    expect(rows(s)[0]).toBe("> 1 claude  [Paseo: start in Paseo]");
    await s.keys(KEY.space);
    expect(rows(s)[0]).toBe("> 1 claude  [Paseo: start direct, move when wanted]");
    await s.keys(KEY.left);
    expect(rows(s)[0]).toBe("> 1 claude  [Paseo: start in Paseo]");
    await s.keys(KEY.enter);
    expect(await pending).toEqual({ kind: "accept", values: { claude: "paseo", codex: "direct" } });
  });

  test("Three-value rows read name first: gutter, number, name, the value in brackets padded to the widest, then the detail; the final drawing alike", async () => {
    const s = screen({ cols: 120 });
    const pending = askList(s.io, {
      kind: "checklist",
      values: THREE,
      heading: ["How should each harness run?", ""],
      rows: [
        { id: "claude", name: "claude", detail: "provider claude (Claude)" },
        { id: "codex", name: "codex", detail: "provider codex (Codex), no fallback", value: "paseo" },
      ],
      notes: ["no Paseo provider: auggie"],
    });
    await s.flush();
    expect(s.lines()).toEqual([
      "How should each harness run?",
      "",
      "> 1 claude  [direct only]                            provider claude (Claude)",
      "  2 codex   [Paseo: start in Paseo]                  provider codex (Codex), no fallback",
      "no Paseo provider: auggie",
      CHECKLIST_HINT,
    ]);
    await s.keys(KEY.down, KEY.space);
    expect(rows(s)[1]).toBe("> 2 codex   [Paseo: start direct, move when wanted]  provider codex (Codex), no fallback");
    // The focused name alone in reverse video.
    expect(s.output()).toContain("\x1b[7mcodex\x1b[27m");
    await s.keys(KEY.enter);
    expect(await pending).toEqual({ kind: "accept", values: { claude: "direct", codex: "direct-start" } });
    await s.flush();
    expect(s.lines()).toContain("  2 codex   [Paseo: start direct, move when wanted]  provider codex (Codex), no fallback");
  });

  test("Three-value rows in a short terminal: one line per row, the window and its markers as for tick boxes", async () => {
    const s = screen({ rows: 8, cols: 100 });
    const pending = askList(s.io, { kind: "checklist", values: THREE, heading: ["Choose:"], rows: Array.from({ length: 10 }, (_, i) => ({ id: `r${i + 1}`, name: `row${i + 1}` })) });
    await s.flush();
    expect(s.lines()).toEqual(["Choose:", "> 1  row1   [direct only]", "  2  row2   [direct only]", "  3  row3   [direct only]", "  4  row4   [direct only]", "  ↓ 6 more", CHECKLIST_HINT]);
    for (let i = 0; i < 9; i++) await s.keys(KEY.down);
    expect(s.lines()).toHaveLength(7);
    expect(s.lines().slice(1, 6)).toEqual(["  ↑ 6 more", "  7  row7   [direct only]", "  8  row8   [direct only]", "  9  row9   [direct only]", "> 10 row10  [direct only]"]);
    await s.keys(KEY.enter);
    expect((await pending).kind).toBe("accept");
  });

  test("Right steps forwards and wraps round; values per row", async () => {
    const s = screen({ cols: 100 });
    const pending = askList(s.io, { kind: "checklist", rows: [{ id: "a", name: "a", values: THREE, value: "direct-start" }, { id: "b", name: "b" }] });
    await s.keys(KEY.right, KEY.down, KEY.right, KEY.enter);
    expect(await pending).toEqual({ kind: "accept", values: { a: "direct", b: "on" } });
  });

  test("Digit moves the focus: four rows, the first focused, 3 focuses the third and changes no value", async () => {
    const s = screen();
    const pending = askList(s.io, HARNESSES);
    await s.keys("3");
    expect(rows(s).slice(0, 4)).toEqual([
      "  [x] 1 claude    Claude Code  found: ~/.local/bin/claude",
      "  [ ] 2 codex     Codex        not found",
      "> [ ] 3 opencode  OpenCode     not found",
      "  [ ] 4 auggie    Auggie       not found",
    ]);
    await s.keys("9", "0");
    expect(rows(s)[2]).toStartWith("> ");
    await s.keys(KEY.enter);
    expect(await pending).toEqual({ kind: "accept", values: { claude: "on", codex: "off", opencode: "off", auggie: "off" } });
  });

  test("k and j move like Up and Down; Home and End go to the ends; the focus stops at the ends", async () => {
    const s = screen();
    const pending = askList(s.io, HARNESSES);
    await s.keys("j", "j");
    expect(rows(s)[2]).toStartWith(">");
    await s.keys("k");
    expect(rows(s)[1]).toStartWith(">");
    await s.keys(KEY.end, KEY.down);
    expect(rows(s)[3]).toStartWith(">");
    await s.keys(KEY.home, KEY.up);
    expect(rows(s)[0]).toStartWith(">");
    await s.keys("q");
    expect(await pending).toEqual({ kind: "cancel" });
  });

  test("a fixed row keeps its value: drawn plainly, Space and arrows leave it", async () => {
    const s = screen();
    const pending = askList(s.io, { kind: "checklist", rows: [{ id: "opencode", name: "opencode", detail: "already enabled", value: "on", fixed: true }, { id: "claude", name: "claude" }] });
    await s.keys(KEY.down);
    expect(s.output()).not.toContain("\x1b[2mopencode");
    await s.keys(KEY.up, KEY.space, KEY.right, KEY.left);
    expect(rows(s)[0]).toBe("> [x] 1 opencode  already enabled");
    await s.keys(KEY.enter);
    expect(await pending).toEqual({ kind: "accept", values: { opencode: "on", claude: "off" } });
  });

  test("the focused name in reverse video; the hint row names the keys; notes redrawn with the list", async () => {
    const s = screen();
    const pending = askList(s.io, { ...HARNESSES, notes: ["no Paseo provider: auggie"] });
    await s.flush();
    expect(s.output()).toContain("\x1b[7mclaude\x1b[27m");
    expect(s.lines().slice(-2)).toEqual(["no Paseo provider: auggie", CHECKLIST_HINT]);
    await s.keys(KEY.down);
    expect(s.output()).toContain("\x1b[7mcodex\x1b[27m");
    expect(s.lines().filter((l) => l === "no Paseo provider: auggie")).toHaveLength(1);
    await s.keys(KEY.enter);
    await pending;
    expect(s.lines().at(-1)).toBe("no Paseo provider: auggie");
  });

  test("No colour: the focus is marked by > alone and the output holds no colour, dim or reverse video sequence", async () => {
    const s = screen({ noColor: true });
    const pending = askList(s.io, { ...HARNESSES, rows: [...HARNESSES.rows, { id: "x", name: "x", fixed: true }] });
    await s.keys(KEY.down, KEY.space, KEY.enter);
    await pending;
    expect(s.output()).not.toMatch(/\x1b\[[\d;]*m/);
    expect(s.output()).toContain("> [ ] 2 codex");
  });

  test("Not found rows dimmed: codex muted is drawn dim (name and detail) and Space still ticks it; claude, found, is not dim", async () => {
    const s = screen();
    const spec: ChecklistSpec = { ...HARNESSES, rows: HARNESSES.rows.map((r) => (r.id === "codex" ? { ...r, muted: true } : r)) };
    const pending = askList(s.io, spec);
    await s.flush();
    const first = s.output();
    expect(first).toContain("\x1b[2mcodex\x1b[22m");
    expect(first).toContain("\x1b[2m     Codex        not found\x1b[22m");
    // Only the muted row: claude (focused) and opencode (not muted) carry no dim sequence.
    expect(first).not.toContain("\x1b[2mopencode");
    expect(first).not.toContain("\x1b[2mclaude");
    expect(first).not.toMatch(/\x1b\[2m[^\x1b]*(Claude Code|OpenCode)/);
    // Focused, the muted row stays dim: its name reverse and dim, the rest dim.
    await s.keys(KEY.down);
    const focused = s.output().slice(first.length);
    expect(focused).toContain("\x1b[7m\x1b[2mcodex\x1b[22m\x1b[27m");
    expect(focused).toContain("\x1b[2m     Codex        not found\x1b[22m");
    await s.keys(KEY.space);
    expect(rows(s)[1]).toBe("> [x] 2 codex     Codex        not found");
    await s.keys(KEY.enter);
    expect(await pending).toEqual({ kind: "accept", values: { claude: "on", codex: "on", opencode: "off", auggie: "off" } });
  });

  test("Not found rows dimmed: none under NO_COLOR, the row's text unchanged", async () => {
    const s = screen({ noColor: true });
    const pending = askList(s.io, { ...HARNESSES, rows: HARNESSES.rows.map((r) => (r.id === "claude" ? r : { ...r, muted: true })) });
    await s.keys(KEY.down, KEY.space, KEY.enter);
    await pending;
    expect(s.output()).not.toMatch(/\x1b\[[\d;]*m/);
    expect(s.lines()).toContain("  [x] 2 codex     Codex        not found");
  });

  /** setup paseo's rows: two to choose, then two with no provider available, disabled and muted. */
  const PASEO: ChecklistSpec = {
    kind: "checklist",
    heading: ["How should each harness enabled for acp-tui run?", ""],
    values: THREE,
    rows: [
      { id: "claude", name: "claude", detail: "Provider: claude-acp (Claude)", value: "paseo" },
      { id: "codex", name: "codex", detail: "Provider: codex (Codex)", value: "direct" },
      { id: "auggie", name: "auggie", detail: "(no provider available)", disabled: true, muted: true },
      { id: "paseo-auggie", name: "paseo-auggie", detail: "(no provider available)", disabled: true, muted: true },
    ],
  };

  test("No provider rows dimmed: x in place of the number, no value, dim; the arrows, End and the digits never focus them and Space does nothing; the outcome leaves them out", async () => {
    const s = screen({ cols: 100 });
    const pending = askList(s.io, PASEO);
    await s.flush();
    expect(s.lines()).toEqual([
      "How should each harness enabled for acp-tui run?",
      "",
      "> 1 claude        [Paseo: start in Paseo]                  Provider: claude-acp (Claude)",
      "  2 codex         [direct only]                            Provider: codex (Codex)",
      "  x auggie        (no provider available)",
      "  x paseo-auggie  (no provider available)",
      CHECKLIST_HINT,
    ]);
    const first = s.output();
    expect(first).toContain("\x1b[2mx \x1b[22m\x1b[2mauggie\x1b[22m\x1b[2m        (no provider available)\x1b[22m");
    expect(first).not.toContain("\x1b[2mclaude");
    // Down twice, End and 3 all stop at codex, the last row that can be chosen.
    await s.keys(KEY.down, KEY.down);
    expect(rows(s)[1]).toStartWith("> 2 codex");
    await s.keys(KEY.end, "3", "4");
    expect(rows(s)[1]).toStartWith("> 2 codex");
    expect(rows(s).filter((l) => l.startsWith(">"))).toHaveLength(1);
    // Space and Right at codex change codex only; nothing reaches the x rows.
    await s.keys(KEY.space);
    expect(rows(s)[1]).toStartWith("> 2 codex         [Paseo: start in Paseo]");
    expect(rows(s)[2]).toBe("  x auggie        (no provider available)");
    await s.keys(KEY.home);
    expect(rows(s)[0]).toStartWith("> 1 claude");
    await s.keys("2", KEY.enter);
    expect(await pending).toEqual({ kind: "accept", values: { claude: "paseo", codex: "paseo" } });
    // The final drawing keeps the x rows, still dim.
    expect(s.lines().slice(2)).toEqual([
      "  1 claude        [Paseo: start in Paseo]                  Provider: claude-acp (Claude)",
      "  2 codex         [Paseo: start in Paseo]                  Provider: codex (Codex)",
      "  x auggie        (no provider available)",
      "  x paseo-auggie  (no provider available)",
    ]);
    expect(s.output().slice(first.length)).toContain("\x1b[2mx \x1b[22m\x1b[2mpaseo-auggie\x1b[22m");
  });

  test("No provider rows dimmed: a disabled row given first is passed over by the first focus; none dim under NO_COLOR", async () => {
    const s = screen({ cols: 100, noColor: true });
    const pending = askList(s.io, { ...PASEO, rows: [PASEO.rows[2]!, ...PASEO.rows.slice(0, 2)] });
    await s.flush();
    expect(rows(s)[0]).toBe("  x auggie  (no provider available)");
    expect(rows(s)[1]).toStartWith("> 1 claude");
    await s.keys(KEY.up, KEY.enter);
    expect(await pending).toEqual({ kind: "accept", values: { claude: "paseo", codex: "direct" } });
    expect(s.output()).not.toMatch(/\x1b\[[\d;]*m/);
  });

  test("Refresh finds a new harness: r reads the rows again; the user's changed tick and the focus stay, an unchanged row takes its new value, detail and muting", async () => {
    const s = screen();
    let calls = 0;
    const before: readonly ListRow[] = [
      { id: "claude", name: "claude", detail: "found: ~/.local/bin/claude", value: "on" },
      { id: "codex", name: "codex", detail: "not found", muted: true },
      { id: "opencode", name: "opencode", detail: "not found", muted: true },
    ];
    const after: readonly ListRow[] = [
      { id: "claude", name: "claude", detail: "found: ~/.local/bin/claude", value: "on" },
      { id: "codex", name: "codex", detail: "found: /usr/local/bin/codex-acp", value: "on" },
      { id: "opencode", name: "opencode", detail: "not found", muted: true },
    ];
    const pending = askList(s.io, { kind: "checklist", rows: before, refresh: () => (calls++, { rows: after, notes: ["refreshed"] }) });
    await s.flush();
    expect(s.lines().at(-1)).toBe(CHECKLIST_REFRESH_HINT);
    // claude unticked by the user, the focus on it.
    await s.keys(KEY.space);
    const mark = s.output().length;
    await s.keys("r");
    expect(calls).toBe(1);
    expect(s.lines()).toEqual(["> [ ] 1 claude    found: ~/.local/bin/claude", "  [x] 2 codex     found: /usr/local/bin/codex-acp", "  [ ] 3 opencode  not found", "refreshed", CHECKLIST_REFRESH_HINT]);
    const redrawn = s.output().slice(mark);
    expect(redrawn).not.toContain("\x1b[2mcodex");
    expect(redrawn).toContain("\x1b[2mopencode\x1b[22m");
    await s.keys(KEY.enter);
    expect(await pending).toEqual({ kind: "accept", values: { claude: "off", codex: "on", opencode: "off" } });
  });

  test("without a refresh, r does nothing and the hint does not name it", async () => {
    const s = screen();
    const pending = askList(s.io, HARNESSES);
    await s.flush();
    const drawn = s.output();
    await s.keys("r");
    expect(s.output()).toBe(drawn);
    expect(s.lines().at(-1)).toBe(CHECKLIST_HINT);
    await s.keys(KEY.enter);
    await pending;
  });

  test("control characters in a row are shown as ?", async () => {
    const s = screen();
    const pending = askList(s.io, { kind: "pick", rows: [{ id: "a", name: "a\x1b[31mb", detail: "x\x07y" }] });
    await s.keys(KEY.enter);
    await pending;
    expect(s.lines()).toContain("✓ 1 a?[31mb  x?y");
  });
});

describe("Answering the checklist", () => {
  test("Cancelled: Esc after the delay, q and Ctrl+D cancel; the list is left without its marker", async () => {
    for (const keys of [[KEY.esc], ["q"], [KEY.ctrlD]]) {
      const s = screen();
      const pending = askList(s.io, HARNESSES);
      await s.keys(...keys);
      s.clock.advance(ESC_DELAY_MS);
      expect(await pending).toEqual({ kind: "cancel" });
      await s.flush();
      expect(s.lines().some((l) => l.startsWith(">"))).toBe(false);
      expect(s.cursorShown()).toBe(true);
    }
  });

  test("Esc is not taken for an arrow's start: ESC then [B within the delay moves", async () => {
    const s = screen();
    const pending = askList(s.io, HARNESSES);
    await s.keys("\x1b");
    s.clock.advance(ESC_DELAY_MS - 1);
    await s.keys("[B");
    expect(rows(s)[1]).toStartWith(">");
    await s.keys(KEY.enter);
    expect((await pending).kind).toBe("accept");
  });

  test("Ctrl+C in the keyboard list: the outcome is interrupt (the terminal prints ^C and exits 130)", async () => {
    const s = screen();
    const pending = askList(s.io, HARNESSES);
    await s.keys(KEY.down, KEY.ctrlC);
    expect(await pending).toEqual({ kind: "interrupt" });
    expect(s.cursorShown()).toBe(true);
  });

  test("keys after the answer are not read", async () => {
    const s = screen();
    const pending = askList(s.io, HARNESSES);
    await s.keys(KEY.enter, KEY.down, KEY.space);
    expect(await pending).toEqual({ kind: "accept", values: { claude: "on", codex: "off", opencode: "off", auggie: "off" } });
  });

  test("an error writing rejects the list and stops reading keys", async () => {
    const s = screen();
    let fail = false;
    let listening = false;
    const io = {
      ...s.io,
      write: (text: string) => {
        if (fail) throw new Error("write failed");
        s.io.write(text);
      },
      onInput: (listener: (d: string | Uint8Array) => void) => {
        listening = true;
        const stop = s.io.onInput(listener);
        return () => {
          listening = false;
          stop();
        };
      },
    };
    const pending = askList(io, HARNESSES).then(
      () => null,
      (error: Error) => error.message,
    );
    fail = true;
    await s.keys(KEY.down);
    expect(await pending).toBe("write failed");
    expect(listening).toBe(false);
  });
});

describe("Heading wrapping", () => {
  const QUESTION = "No harness is enabled yet. Choose the harnesses acp-tui may start:";
  const SPEC: ChecklistSpec = { kind: "checklist", heading: [QUESTION], rows: [{ id: "a", name: "claude" }, { id: "b", name: "codex" }, { id: "c", name: "auggie" }], notes: ["no Paseo provider for the harnesses that are listed here"] };

  test("Heading wraps in a narrow terminal: the whole heading readable across lines, moving the focus leaves no stray lines", async () => {
    const s = screen({ cols: 34 });
    const pending = askList(s.io, SPEC);
    await s.flush();
    const lines = s.lines();
    const headingLines = lines.slice(0, lines.findIndex((l) => l.startsWith("> ")));
    expect(headingLines.length).toBeGreaterThan(1);
    expect(headingLines.every((l) => l.length <= 33 && !l.includes("…"))).toBe(true);
    expect(headingLines.join(" ")).toBe(QUESTION);
    const count = lines.length;
    for (const key of [KEY.down, KEY.down, KEY.up, KEY.up, KEY.space]) {
      await s.keys(key);
      expect(s.lines()).toHaveLength(count);
    }
    expect(s.lines().slice(0, headingLines.length)).toEqual(headingLines);
    await s.keys(KEY.enter);
    await pending;
    await s.flush();
    expect(s.lines().slice(0, headingLines.length)).toEqual(headingLines);
  });

  test("a word longer than the width is cut, not lost to a blank line", async () => {
    const s = screen({ cols: 12 });
    const pending = askList(s.io, { kind: "pick", heading: ["ab abcdefghijklmnopqrstuvwxyz"], rows: [{ id: "a", name: "a" }, { id: "b", name: "b" }] });
    await s.flush();
    expect(s.lines().slice(0, 4)).toEqual(["ab", "abcdefghijk", "lmnopqrstuv", "wxyz"]);
    await s.keys("q");
    await pending;
  });

  test("Heading kept after a resize: drawn again, wrapped for the new width, with the rows", async () => {
    const s = screen({ cols: 80, rows: 20 });
    const pending = askList(s.io, SPEC);
    await s.keys(KEY.down);
    await s.resize(34, true);
    s.clock.advance(RESIZE_DEBOUNCE_MS);
    await s.flush();
    const view = s.lines();
    const at = view.map((l, i) => (l.startsWith("No harness is enabled") ? i : -1)).filter((i) => i >= 0).at(-1)!;
    expect(at).toBe(0);
    const redrawn = view.slice(at, view.findIndex((l, i) => i > at && l.startsWith("  [ ] 1")));
    expect(redrawn.length).toBeGreaterThan(1);
    expect(redrawn.every((l) => l.length <= 33)).toBe(true);
    expect(redrawn.join(" ")).toBe(QUESTION);
    await s.keys(KEY.enter);
    expect((await pending).kind).toBe("accept");
  });

  test("a wrapped heading counts in the window and listFits", () => {
    const tall: ChecklistSpec = { ...SPEC, rows: Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, name: `row${i}` })) };
    // Unwrapped: heading 1 + hint 1 + notes 1 + three rows = 6 lines, so a height of 7 fits.
    expect(listFits(tall, 7)).toBe(true);
    expect(listFits(tall, 7, 34)).toBe(false);
  });
});

describe("Preamble", () => {
  const BLOCKS = ["Paseo components detected:", "  paseo     ~/bin/paseo", "", "Available providers:", "  claude"];
  /** What the caller prints before the list, as `out()` does (LF, cooked output; CR LF here). */
  const printed = (lines: readonly string[]) => lines.map((l) => `${l}\r\n`).join("");
  const TEN: ChecklistSpec = { kind: "checklist", heading: ["Choose:"], rows: Array.from({ length: 10 }, (_, i) => ({ id: `r${i + 1}`, name: `row${i + 1}` })) };
  const count = (lines: readonly string[], text: string) => lines.filter((l) => l === text).length;

  test("Resize keeps the blocks above: the first drawing does not repeat them; after several resizes they are drawn once above one copy of the list, keys keep them, the final drawing follows them", async () => {
    const s = screen({ cols: 80, prefill: `$ acp-tui setup paseo\r\n${printed(BLOCKS)}` });
    const pending = askList(s.io, { ...HARNESSES, preamble: BLOCKS });
    await s.flush();
    expect(count(s.lines(), "Paseo components detected:")).toBe(1);
    for (const cols of [50, 70, 40, 60]) {
      await s.resize(cols);
      await afterResize(s);
      const view = screenLines(s);
      expect(view.slice(0, 7)).toEqual([...BLOCKS, "Choose the harnesses acp-tui may start:", ""]);
      expect(count(view, "Available providers:")).toBe(1);
      expect(view.filter((l) => l.includes("codex"))).toHaveLength(1);
      expect(view.filter((l) => l.includes("move ·"))).toHaveLength(1);
    }
    await s.keys(KEY.down, KEY.space);
    expect(screenLines(s).slice(0, 5)).toEqual(BLOCKS);
    expect(screenLines(s).filter((l) => l.includes("codex"))).toEqual(["> [x] 2 codex     Codex        not found"]);
    await s.keys(KEY.enter);
    await pending;
    const view = screenLines(s);
    expect(view.slice(0, 5)).toEqual(BLOCKS);
    expect(view.filter((l) => l.includes("codex"))).toEqual(["  [x] 2 codex     Codex        not found"]);
    expect(view.some((l) => l.includes("move ·"))).toBe(false);
  });

  test("A long preamble line is wrapped to the new width less one, its indent kept", async () => {
    const line = "  daemon    Paseo is not running (127.0.0.1:6767), start it with the command below";
    const s = screen({ cols: 100, prefill: printed([line]) });
    const pending = askList(s.io, { ...HARNESSES, preamble: [line] });
    await s.flush();
    await s.resize(40);
    await afterResize(s);
    const view = screenLines(s);
    expect(view.slice(0, 3)).toEqual(["  daemon Paseo is not running", "  (127.0.0.1:6767), start it with the", "  command below"]);
    for (const l of view) expect(Bun.stringWidth(l)).toBeLessThanOrEqual(39);
    await s.keys("q");
    await pending;
  });

  test("No resize, no shrink: a short pane shows the same rows with a preamble as without one", async () => {
    const slots = async (preamble?: readonly string[]) => {
      const s = screen({ rows: 12, prefill: printed(preamble ?? []) });
      const pending = askList(s.io, { ...TEN, ...(preamble !== undefined ? { preamble } : {}) });
      await s.keys(KEY.down, KEY.down, KEY.down);
      const view = screenLines(s);
      const drawn = view.slice(view.indexOf("Choose:"), view.indexOf(CHECKLIST_HINT) + 1);
      await s.keys("q");
      await pending;
      return drawn;
    };
    const without = await slots();
    // 12 lines less one, less the heading and the hint: nine slots.
    expect(without).toHaveLength(11);
    expect(await slots(["one", "two", ""])).toEqual(without);
  });

  test("Window shrinks first after a resize: in a short terminal the redrawn preamble counts towards the height, so the list scrolls in fewer rows and the whole block stays within the height less one", async () => {
    const s = screen({ rows: 12, prefill: printed(["one", "two", ""]) });
    const pending = askList(s.io, { ...TEN, preamble: ["one", "two", ""] });
    await s.flush();
    await s.resize(80, true, 11);
    await afterResize(s);
    const view = screenLines(s);
    expect(view.slice(0, 4)).toEqual(["one", "two", "", "Choose:"]);
    const hint = view.indexOf(CHECKLIST_HINT);
    expect(hint).toBe(9);
    expect(view.slice(4, hint)).toEqual(["> [ ] 1  row1", "  [ ] 2  row2", "  [ ] 3  row3", "  [ ] 4  row4", "  ↓ 6 more"]);
    for (let i = 0; i < 9; i++) await s.keys(KEY.down);
    expect(screenLines(s).slice(0, 3)).toEqual(["one", "two", ""]);
    expect(screenLines(s)).toContain("> [ ] 10 row10");
    await s.keys("q");
    await pending;
  });

  test("Preamble dropped: when three rows would not fit beside it, the redraw leaves it out and the list stays a keyboard list", async () => {
    const preamble = Array.from({ length: 6 }, (_, i) => `block line ${i + 1}`);
    const s = screen({ rows: 20, prefill: printed(preamble) });
    const pending = askList(s.io, { ...TEN, preamble });
    await s.flush();
    await s.resize(80, true, 8);
    await afterResize(s);
    const view = screenLines(s);
    expect(view.some((l) => l.startsWith("block line"))).toBe(false);
    expect(view[0]).toBe("Choose:");
    expect(view.indexOf(CHECKLIST_HINT)).toBe(6);
    // Taller again, it comes back.
    await s.resize(80, true, 20);
    await afterResize(s);
    expect(screenLines(s).slice(0, 7)).toEqual([...preamble, "Choose:"]);
    await s.keys(KEY.enter);
    expect((await pending).kind).toBe("accept");
  });

  test("An earlier list in the preamble: its final drawing (onFinal) is drawn again at the new width above the next list after a resize", async () => {
    const s = screen({ cols: 80 });
    let drawing: DrawnBlock | null = null;
    const first = askList(s.io, { ...HARNESSES, onFinal: (d) => (drawing = d) });
    await s.keys(KEY.down, KEY.space, KEY.enter);
    await first;
    expect(drawing).not.toBeNull();
    s.io.write("\r\n");
    const second = askList(s.io, { kind: "pick", heading: ["Which should acp-tui start by default?"], rows: [{ id: "claude", name: "claude" }, { id: "codex", name: "codex" }], preamble: [drawing!, ""] });
    await s.flush();
    await s.resize(40);
    await afterResize(s);
    const view = screenLines(s);
    expect(view.slice(0, 8)).toEqual([
      "Choose the harnesses acp-tui may start:",
      "",
      "  [x] 1 claude    Claude Code  found: …",
      "  [x] 2 codex     Codex        not fou…",
      "  [ ] 3 opencode  OpenCode     not fou…",
      "  [ ] 4 auggie    Auggie       not fou…",
      "",
      "Which should acp-tui start by default?",
    ]);
    expect(view.filter((l) => l.includes("codex"))).toHaveLength(2);
    await s.keys(KEY.enter);
    expect(await second).toEqual({ kind: "accept", picked: "claude" });
  });
});
