// auggie-1x-support tasks 10.2, 10.4 and 10.5 (design D16; spec tui-layout "Indexing question card",
// tui-agent-session "Declining Auggie's indexing" and "Other indexing lines from Auggie"): the run's
// indexing host and the card's rows.
import { describe, expect, test } from "bun:test";
import { createRoot } from "solid-js";
import { elicitationRows } from "../../src/card/elicitation-form.ts";
import { createIndexingHost, deniedNotice, FROM_ACP_TUI, INDEXING_OPTIONS, indexingParagraphs, moveLabel, shownDirectory } from "../../src/card/indexing.tsx";
import { actionLabel, DEFAULT_KEY_MAP, keysFor, loadKeyMap } from "../../src/keys/keymap.ts";

function host(allowResult: string | null = null) {
  const notices: string[] = [];
  let allowed = 0;
  let resolveAllow!: (failure: string | null) => void;
  const h = createRoot(() =>
    createIndexingHost({
      notify: (text) => notices.push(text),
      allow: () => {
        allowed += 1;
        return new Promise((resolve) => (resolveAllow = resolve));
      },
      fresh: () => false,
      home: "/home/user",
    }),
  );
  return { h, notices, allowed: () => allowed, finish: (failure: string | null = allowResult) => resolveAllow(failure) };
}
const disabled = (directory: string) => ({ kind: "disabled" as const, directory });

describe("the indexing host", () => {
  test("collects directories in order, once each; a line while the card is open joins it", () => {
    const { h } = host();
    expect(h.current()).toBeNull();
    expect(h.take(disabled("/work/app"))).toBe(true);
    expect(h.take(disabled("/work/app"))).toBe(true);
    expect(h.current()).toEqual({ directories: ["/work/app"] });
    h.take(disabled("/work/lib"));
    expect(h.current()).toEqual({ directories: ["/work/app", "/work/lib"] });
  });

  test("not now: the directories are dropped silently for the rest of the run", () => {
    const { h, notices } = host();
    h.take(disabled("/work/app"));
    h.decline();
    expect(h.current()).toBeNull();
    h.take(disabled("/work/app"));
    expect(h.current()).toBeNull();
    expect(notices).toEqual([]);
    // Another directory is still asked about.
    h.take(disabled("/work/lib"));
    expect(h.current()).toEqual({ directories: ["/work/lib"] });
  });

  test("allow, then the line again: a stored deny rule, one notice naming indexingDenyDirs, never asked again", async () => {
    const { h, notices, allowed, finish } = host();
    h.take(disabled("/home/user/Projects/app"));
    h.allow();
    expect(allowed()).toBe(1);
    expect(h.current()).toBeNull();
    finish(null);
    await Bun.sleep(0);
    h.take(disabled("/home/user/Projects/app"));
    h.take(disabled("/home/user/Projects/app"));
    expect(h.current()).toBeNull();
    expect(notices).toEqual(["Auggie has a rule never to index ~/Projects/app; remove it in auggie or from indexingDenyDirs in ~/.augment/settings.json"]);
  });

  test("an allow that failed is no deny rule: the line is then dropped as for not now", async () => {
    const { h, notices, finish } = host();
    h.take(disabled("/work/app"));
    h.allow();
    finish("cannot start harness 'auggie': gone");
    await Bun.sleep(0);
    h.take(disabled("/work/app"));
    expect(h.current()).toBeNull();
    expect(notices).toEqual([]);
  });

  test("the file-limit and home-directory texts are warning notices, once each, sanitised, and never a question", () => {
    const { h, notices } = host();
    const limited = { kind: "limited" as const, directory: "/work/app", text: 'Indexing limited for "/work/app": file limit reached. Use a smaller workspace or exclude files with .augmentignore.' };
    const home = { kind: "home" as const, directory: "/home/user", text: 'Indexing disabled for "/home/user": home directory or parent directory.‮ Start in a project.' };
    expect(h.take(limited)).toBe(true);
    expect(h.take(home)).toBe(true);
    h.take(limited);
    expect(h.current()).toBeNull();
    expect(notices).toEqual([limited.text, 'Indexing disabled for "/home/user": home directory or parent directory. Start in a project.']);
  });

  test("the deny notice and the shown directory: the home directory as ~, sanitised", () => {
    expect(shownDirectory("/home/user/Projects/app", "/home/user")).toBe("~/Projects/app");
    expect(shownDirectory("/work/a\u001b[31mb", "/home/user")).not.toContain("\u001b");
    expect(deniedNotice("/work/app")).toContain("indexingDenyDirs");
  });
});

describe("the indexing card's rows", () => {
  const rows = (directories: string[], width: number, cursor: number | null = null) =>
    elicitationRows(
      { kind: "client", subtitle: FROM_ACP_TUI, paragraphs: indexingParagraphs(directories.map((d) => shownDirectory(d, "/home/user"))), options: INDEXING_OPTIONS, cursor },
      width,
      { focused: true, maxRows: 100, hints: [{ text: "enter choose · esc not now", token: "muted" }] },
    ).map((row) => row.map((s) => s.text).join(""));
  const body = (r: string[]) => r.slice(1, -1).map((row) => row.slice(1, -1).trim()).join(" ");

  test("One directory at 80 columns: the exact card, a blank row before the options and one after", () => {
    expect(rows(["/home/user/Projects/app"], 80)).toEqual([
      "╭─ ◊ Decision from acp-tui ────────────────────────────────────────────────────╮",
      "│ Auggie is not indexing ~/Projects/app.                                       │",
      "│ Allow restarts with --allow-indexing; Auggie remembers your choice.          │",
      "│                                                                              │",
      "│ 1 allow indexing   2 not now                                                 │",
      "│                                                                              │",
      "╰───────────────────────────────────────────────── enter choose · esc not now ─╯",
    ]);
  });

  test("A blank row between the options row and the hint border, and a second one from the card's padding", () => {
    for (const width of [100, 63]) {
      const r = elicitationRows(
        { kind: "client", subtitle: FROM_ACP_TUI, paragraphs: indexingParagraphs([shownDirectory("/home/user/Projects/app", "/home/user")]), options: INDEXING_OPTIONS, cursor: null },
        width,
        { focused: true, maxRows: 100, hints: [{ text: "enter choose", token: "muted" }], padding: { rows: 1, columns: 2 } },
      ).map((row) => row.map((s) => s.text).join(""));
      expect(r[0]).toStartWith("╭─ ◊ Decision from acp-tui ");
      expect(r.at(-2)!.replace(/[│\s]/g, "")).toBe("");
      expect(r.at(-3)!.replace(/[│\s]/g, "")).toBe("");
      expect(r.at(-4)).toContain("1 allow indexing");
      expect(r.at(-1)).toStartWith("╰");
    }
  });

  test("One directory at 63 columns wraps, names no settings file and no way to deny", () => {
    const r = rows(["/home/user/Projects/app"], 63);
    expect(r.every((row) => row.length === 63)).toBe(true);
    const text = body(r);
    for (const part of ["~/Projects/app", "--allow-indexing", "remembers your choice", "1 allow indexing   2 not now"]) expect(text).toContain(part);
    for (const gone of ["indexingAllowDirs", "never index", "reopens this session", "starts a new session"]) expect(text).not.toContain(gone);
  });

  test("Two directories: a lead line, one indented row each, a long one wrapped and never cut", () => {
    const long = `/work/${"x".repeat(90)}`;
    const r = rows(["/work/app", long], 63);
    expect(r[1]).toMatch(/^│ Auggie is not indexing these directories: +│$/);
    expect(r.some((row) => /^│   \/work\/app +│$/.test(row))).toBe(true);
    expect(body(r).replace(/ /g, "")).toContain(long);
  });

  test("Nothing is highlighted until a cursor is given", () => {
    const marked = (cursor: number | null) =>
      elicitationRows({ kind: "client", subtitle: FROM_ACP_TUI, paragraphs: indexingParagraphs(["/work/app"]), options: INDEXING_OPTIONS, cursor }, 80, { focused: true, maxRows: 100, hints: [] })
        .flat()
        .filter((s) => (s as { selected?: boolean }).selected)
        .map((s) => s.text);
    expect(marked(null)).toEqual([]);
    expect(marked(0)).toEqual(["1", " allow indexing"]);
  });
});

describe("Left and Right in the question cards", () => {
  test("the elicitation context binds Left and Right to its previous and next choice, beside Up and Down, which keep the first label", () => {
    expect(keysFor(DEFAULT_KEY_MAP, "elicitation", "up")).toEqual(["up", "left"]);
    expect(keysFor(DEFAULT_KEY_MAP, "elicitation", "down")).toEqual(["down", "right"]);
    expect(actionLabel(DEFAULT_KEY_MAP, "elicitation", "up")).toBe("up");
  });

  test("the indexing hint names the arrows, or the up and down keys when Left and Right are unbound", () => {
    expect(moveLabel(DEFAULT_KEY_MAP)).toBe("arrows");
    expect(moveLabel(loadKeyMap({ elicitation: { left: null, right: null } }))).toBe("up/down");
    expect(moveLabel(loadKeyMap({ elicitation: { left: null, right: null, up: null, k: "up" } }))).toBe("k/down");
  });
});
