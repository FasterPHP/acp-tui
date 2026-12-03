// The keyboard list (setup-paseo-and-npm, design D1; spec tui-harness-setup "Keyboard checklist",
// "Keyboard checklist keys and marks", "Answering the checklist" and "Default harness question"),
// drawn on a headless xterm through an injected KeyIo.
import { describe, expect, test } from "bun:test";
import { ESC_DELAY_MS } from "../../../src/setup/keys/decode.ts";
import { askList, CHECKLIST_HINT, PICK_HINT, type ChecklistSpec, type ListValue } from "../../../src/setup/keys/list.ts";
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

/** Positioning the list must never use: save and restore the cursor (CSI and DEC forms), absolute
 *  rows or columns, the alternate screen. */
const FORBIDDEN = /\x1b\[s|\x1b\[u|\x1b7|\x1b8|\x1b\[\d*(;\d*)?[Hf]|\x1b\[\d*[Gd`]|\x1b\[\?(1049|47|1047)[hl]/;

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

  test("Resize: the list is drawn again below a blank line, with the focus and values unchanged", async () => {
    const s = screen({ cols: 80 });
    const pending = askList(s.io, HARNESSES);
    await s.keys(KEY.down, KEY.space);
    await s.resize(50);
    // The terminal's reflow wraps the old, wider rows; the new list follows a blank line.
    const lines = s.lines();
    const drawn = lines.length - 6;
    expect(lines[drawn]).toBe("");
    expect(lines.slice(drawn + 1)).toEqual([
      "  [x] 1 claude    Claude Code  found: ~/.local/b…",
      "> [x] 2 codex     Codex        not found",
      "  [ ] 3 opencode  OpenCode     not found",
      "  [ ] 4 auggie    Auggie       not found",
      "↑↓ move · space change · enter accept · esc canc…",
    ]);
    await s.keys(KEY.down);
    expect(s.lines().slice(drawn + 1, drawn + 4)).toEqual(["  [x] 1 claude    Claude Code  found: ~/.local/b…", "  [x] 2 codex     Codex        not found", "> [ ] 3 opencode  OpenCode     not found"]);
    await s.keys(KEY.enter);
    expect(await pending).toEqual({ kind: "accept", values: { claude: "on", codex: "on", opencode: "off", auggie: "off" } });
  });

  test("Resize with no resize event (Windows): the width is polled on the next key", async () => {
    const s = screen({ cols: 80, resizeEvents: false });
    const pending = askList(s.io, HARNESSES);
    await s.flush();
    const output = s.output().length;
    await s.resize(50, false);
    expect(s.output().length).toBe(output);
    await s.keys(KEY.down);
    const lines = s.lines();
    const drawn = lines.length - 6;
    expect(lines[drawn]).toBe("");
    expect(lines[drawn + 2]).toBe("> [ ] 2 codex     Codex        not found");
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

describe("Keyboard checklist keys and marks", () => {
  test("Three values: Space twice and Left leave the row on its second value", async () => {
    const s = screen({ cols: 100 });
    const pending = askList(s.io, { kind: "checklist", values: THREE, rows: [{ id: "claude", name: "claude" }, { id: "codex", name: "codex" }] });
    await s.flush();
    expect(rows(s)[0]).toBe("> direct only                           1 claude");
    await s.keys(KEY.space);
    expect(rows(s)[0]).toBe("> Paseo: start in Paseo                 1 claude");
    await s.keys(KEY.space);
    expect(rows(s)[0]).toBe("> Paseo: start direct, move when wanted 1 claude");
    await s.keys(KEY.left);
    expect(rows(s)[0]).toBe("> Paseo: start in Paseo                 1 claude");
    await s.keys(KEY.enter);
    expect(await pending).toEqual({ kind: "accept", values: { claude: "paseo", codex: "direct" } });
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

  test("a fixed row keeps its value: drawn muted, Space and arrows leave it", async () => {
    const s = screen();
    const pending = askList(s.io, { kind: "checklist", rows: [{ id: "opencode", name: "opencode", detail: "already enabled", value: "on", fixed: true }, { id: "claude", name: "claude" }] });
    await s.keys(KEY.down);
    expect(s.output()).toContain("\x1b[2mopencode\x1b[22m");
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

  test("control characters in a row are shown as ?", async () => {
    const s = screen();
    const pending = askList(s.io, { kind: "pick", rows: [{ id: "a", name: "a\x1b[31mb", detail: "x\x07y" }] });
    await s.keys(KEY.enter);
    await pending;
    expect(s.lines()).toContain("  1 a?[31mb  x?y");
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
