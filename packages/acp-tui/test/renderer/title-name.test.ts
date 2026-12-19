// session-name-and-jump-keys (spec tui-screen "Terminal title": "Name by default", "Two named
// instances in one directory", "Same name twice"; tui-config "Terminal title setting": "Name beside
// the directory", "Custom format without the name"): the session's name in the title, the busy
// marker before it, and the instance counter keyed by the label.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSession, type Session } from "acp-model";
import { installTerminalTitle, terminalTitle, TITLE_MARKER } from "../../src/renderer/title.ts";
import { createTitleSlots } from "../../src/renderer/title-slot.ts";
import { createSessionNames, type SessionNames } from "../../src/session/session-name.ts";

const base = { title: null, agent: null, cwd: "/work/acp-tui", waiting: false, attention: false };

describe("terminalTitle with a name", () => {
  test("Name by default: the name replaces the directory's name, the busy marker leads it", () => {
    expect(terminalTitle(base)).toBe("acp-tui");
    expect(terminalTitle({ ...base, name: "auth refactor" })).toBe("auth refactor");
    expect(terminalTitle({ ...base, name: "auth refactor", busy: true })).toMatch(/^\S auth refactor$/);
    expect(terminalTitle({ ...base, name: "auth refactor", waiting: true })).toBe(`${TITLE_MARKER} auth refactor`);
  });

  test("Name beside the directory", () => {
    const format = "{dir}{counter} · {name}";
    expect(terminalTitle({ ...base, format })).toBe("acp-tui");
    expect(terminalTitle({ ...base, format, name: "auth refactor" })).toBe("acp-tui · auth refactor");
  });

  test("Custom format without the name: the title stays the directory's", () => {
    expect(terminalTitle({ ...base, format: "{dir}{counter}", name: "auth refactor" })).toBe("acp-tui");
  });

  test("a name's counter and the 60-column cut", () => {
    expect(terminalTitle({ ...base, name: "spike", instance: 2 })).toBe("spike 2");
    expect(Bun.stringWidth(terminalTitle({ ...base, name: "x".repeat(70), busy: true }))).toBeLessThanOrEqual(60);
  });

  test("Hostile name: only printable characters on one line", () => {
    const text = terminalTitle({ ...base, name: "a\u0007\u001b]52;c;eA==\u0007b\nc" });
    expect(text).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
  });
});

describe("installTerminalTitle follows the name", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-title-name-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const running = new Set<number>();
  const slots = (pid: number) => {
    running.add(pid);
    return createTitleSlots({ dir, pid, alive: (p) => running.has(p) });
  };

  function fixture(names: SessionNames, options: Parameters<typeof installTerminalTitle>[3] = {}, cwd = "/work/acp-tui") {
    const current: Session = { ...createSession(), cwd };
    const titles: string[] = [];
    const renderer = { isDestroyed: false, setTerminalTitle: (t: string) => void titles.push(t) };
    const feed = { snapshot: () => current, onChange: () => () => {} };
    const handle = installTerminalTitle(renderer, feed, () => {}, { name: names, ...options });
    return { titles, handle };
  }

  test("naming, renaming and clearing set the title again", () => {
    const names = createSessionNames();
    const f = fixture(names);
    names.set("auth refactor");
    names.set("spike");
    names.set(null);
    expect(f.titles).toEqual(["acp-tui", "auth refactor", "spike", "acp-tui"]);
  });

  test("Two named instances in one directory: no counter on either, the unnamed one keeps the directory's number", () => {
    const first = createSessionNames();
    const a = fixture(first, { slots: slots(1) });
    first.set("api");
    const second = createSessionNames();
    const b = fixture(second, { slots: slots(2) });
    expect(a.titles).toEqual(["acp-tui", "api"]);
    expect(b.titles).toEqual(["acp-tui"]);
  });

  test("Same name twice: the second one named reads `spike 2`, and renaming releases and takes slots", () => {
    const first = createSessionNames();
    const a = fixture(first, { slots: slots(10) });
    const second = createSessionNames();
    const b = fixture(second, { slots: slots(11) });
    first.set("spike");
    second.set("spike");
    expect(a.titles.at(-1)).toBe("spike");
    expect(b.titles.at(-1)).toBe("spike 2");
    // The first one renames: the second now has `spike` to itself, but keeps its number while its label is unchanged.
    first.set("other");
    expect(a.titles.at(-1)).toBe("other");
    expect(b.titles.at(-1)).toBe("spike 2");
  });

  test("a format naming neither {name} nor {label} keeps the directory's slot, so a name never moves the counter", () => {
    const first = createSessionNames();
    const a = fixture(first, { slots: slots(20), format: () => "{dir}{counter}" });
    const second = createSessionNames();
    const b = fixture(second, { slots: slots(21), format: () => "{dir}{counter}" });
    first.set("spike");
    second.set("spike");
    expect(a.titles).toEqual(["acp-tui"]);
    expect(b.titles).toEqual(["acp-tui 2"]);
  });

  test("restore stops following the name", () => {
    const names = createSessionNames();
    const f = fixture(names);
    f.handle.restore();
    names.set("late");
    expect(f.titles).toEqual(["acp-tui"]);
  });
});
