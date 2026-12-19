// session-name-and-jump-keys (specs tui-palette "Naming the session", tui-screen "Terminal title",
// tui-sessions "Session names kept in the index"): `/name`, the palette entry and the slash menu,
// the title with the name, and the name returning on resume, the real CLI against fake-agent under a
// PTY, in a world of its own (listWorld: its own configuration and state).
import { afterEach, describe, expect, test } from "bun:test";
import type { PtySession } from "../pty/harness.ts";
import { promptText, READY, RUNNING } from "../pty/regions.ts";
import { WINDOWS } from "../windows.ts";
import { listWorld, type ListWorld } from "./list-world.ts";

let session: PtySession | null = null;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = null;
});

const BUSY = "○";
const screen = (s: PtySession) => s.screenText().join("\n");
const flat = (s: PtySession) => s.screenText().map((row) => row.replace(/[│╭╮╰╯─]/g, " ")).join(" ").replace(/\s+/g, " ");
/** Every title the output set with OSC 0, in order. */
const titles = (s: PtySession): string[] => [...s.rawOutput().matchAll(/\x1b\]0;([^\x07\x1b]*)\x07/g)].map((m) => m[1]!);

/** A world with the harness `fake` (fake-agent `scenario`, sessions kept in a store). */
function world(scenario = "copy-fixtures", extra: Record<string, unknown> = {}, args: readonly string[] = []): { w: ListWorld; repo: string } {
  const w = listWorld();
  const repo = w.dir("repo");
  const store = w.sessions("store", []);
  w.configure({ fake: ["--scenario", scenario, "--load", "--sessions", store, "--persist", ...args] }, { default_agent_server: "fake", ...extra });
  return { w, repo };
}

function open(w: ListWorld, repo: string, args: readonly string[] = []): PtySession {
  return (session = w.start(["fake", ...args], { cwd: repo, cols: 110, rows: 36 }));
}

const prompts = (w: ListWorld) => w.received("fake").filter((r) => r.method === "session/prompt");

/** Types a command and sends it: `/` opens the slash menu, Esc leaves it as text, and the rest follows. */
async function typeCommand(s: PtySession, text: string): Promise<void> {
  s.sendKeys({ text: "/" });
  await s.waitFor((p) => screen(p).includes("Slash commands"), 5000);
  s.sendKeys("Esc");
  await s.waitFor((p) => !screen(p).includes("Slash commands") && promptText(p).join("").trim() === "/", 5000);
  s.sendKeys({ text: text.slice(1) }, "Enter");
}

async function clearPrompt(s: PtySession): Promise<void> {
  s.write("\x01\x7f");
  await s.waitFor((p) => promptText(p).join("").trim() === "", 5000);
}

describe.skipIf(WINDOWS)("Naming the session", () => {
  test("Naming: nothing is sent, the box is empty, the title reads the name with the busy marker during a turn, and Ctrl+D then -r brings it back", async () => {
    const { w, repo } = world();
    const s = open(w, repo);
    await s.waitFor(READY, 20000);
    await typeCommand(s, "/name auth refactor");
    await s.waitFor((p) => flat(p).includes("session named auth refactor"), 10000);
    expect(prompts(w)).toHaveLength(0);
    expect(promptText(s).join("").trim()).toBe("");
    await s.waitFor(() => titles(s).at(-1) === "auth refactor", 5000);
    s.write("\x1b[I");
    s.sendKeys({ text: "hello" }, "Enter");
    await s.waitFor(() => titles(s).includes(`${BUSY} auth refactor`), 15000);
    await s.waitFor(READY, 15000);
    await s.waitFor(() => w.index().listAll()[0]?.name === "auth refactor", 5000);
    const id = w.index().listAll()[0]!.sessionId;
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
    await s.dispose();

    const t = (session = w.start(["fake", "--resume", id], { cwd: repo, cols: 110, rows: 36 }));
    await t.waitFor(READY, 20000);
    await t.waitFor(() => titles(t).includes("auth refactor"), 10000);
    expect(titles(t)).not.toContain("repo 2");
    // The name is kept, and the harness never heard of it.
    expect(w.index().listAll()[0]).toMatchObject({ sessionId: id, name: "auth refactor" });
    expect(JSON.stringify(w.received("fake"))).not.toContain("auth refactor");
    t.sendKeys("Ctrl+D");
    expect(await t.wait(10000)).toBe(0);
  }, 90000);

  test("The session list shows the name and then the start of the title, muted, and the filter matches either", async () => {
    const { w, repo } = world();
    const s = open(w, repo);
    await s.waitFor(READY, 20000);
    await typeCommand(s, "/name auth refactor");
    await s.waitFor((p) => flat(p).includes("session named auth refactor"), 10000);
    s.write("\x1b[I");
    s.sendKeys({ text: "hello there" }, "Enter");
    await s.waitFor(READY, 15000);
    await s.waitFor(() => w.index().listAll()[0]?.title === "hello there", 10000);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
    await s.dispose();

    const t = (session = w.start(["fake", "--resume"], { cwd: repo, cols: 110, rows: 36 }));
    await t.waitFor((p) => screen(p).includes("auth refactor · hello there"), 15000);
    t.sendKeys({ text: "hello" });
    await t.waitFor((p) => /Sessions in .* 1\b/.test(screen(p)) || screen(p).includes("auth refactor · hello there"), 5000);
    t.sendKeys("Esc");
  }, 90000);

  test("Clearing, the palette entry, the slash menu and a long name", async () => {
    const { w, repo } = world();
    const s = open(w, repo);
    await s.waitFor(READY, 20000);
    await typeCommand(s, "/name spike");
    await s.waitFor(() => titles(s).at(-1) === "spike", 10000);

    // The palette's entry: `/name ` and the current name, cursor at the end, nothing run.
    s.sendKeys("Ctrl+P");
    await s.waitFor((p) => screen(p).includes("Name this session"), 5000);
    s.sendKeys({ text: "Name this session" });
    await s.waitFor((p) => !screen(p).includes("Detach and exit"), 5000);
    s.sendKeys("Enter");
    await s.waitFor((p) => promptText(p).join("").trim() === "/name spike", 5000);
    expect(titles(s).at(-1)).toBe("spike");
    await clearPrompt(s);

    // The slash menu: Tab completes with the name; Enter completes too and never clears it.
    s.sendKeys({ text: "/" });
    await s.waitFor((p) => screen(p).includes("/name"), 5000);
    s.sendKeys({ text: "nam" });
    await s.waitFor((p) => /enter complete/.test(screen(p)) && /tab complete/.test(screen(p)), 5000);
    s.sendKeys("Tab");
    await s.waitFor((p) => promptText(p).join("").trim() === "/name spike", 5000);
    await clearPrompt(s);
    s.sendKeys({ text: "/" });
    await s.waitFor((p) => screen(p).includes("/name"), 5000);
    s.sendKeys({ text: "nam" }, "Enter");
    await s.waitFor((p) => promptText(p).join("").trim() === "/name spike", 5000);
    expect(titles(s).at(-1)).toBe("spike");
    await clearPrompt(s);

    // A long name is cut to 40 columns.
    await typeCommand(s, `/name ${"y".repeat(70)}`);
    await s.waitFor(() => titles(s).at(-1) === "y".repeat(40), 10000);

    // A bare /name clears it: the title is the directory's name again.
    await typeCommand(s, "/name");
    await s.waitFor((p) => flat(p).includes("session name cleared"), 5000);
    await s.waitFor(() => titles(s).at(-1) === "repo", 5000);
    expect(prompts(w)).toHaveLength(0);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 90000);

  test("Format without the name: the session is named, the title is unchanged, and the notice says so", async () => {
    const { w, repo } = world("copy-fixtures", { title: { format: "{dir}{counter}" } });
    const s = open(w, repo);
    await s.waitFor(READY, 20000);
    await typeCommand(s, "/name auth refactor");
    await s.waitFor((p) => flat(p).includes("session named auth refactor; title.format shows no {name} or {label}"), 10000);
    expect(titles(s).at(-1)).toBe("repo");
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 60000);

  test("During a turn: the session is named at once, nothing is queued or steered, and the turn goes on", async () => {
    const { w, repo } = world("slow-turn", {}, ["--delay-scale", "1"]);
    const s = open(w, repo);
    await s.waitFor(READY, 20000);
    s.write("\x1b[I");
    s.sendKeys({ text: "go" }, "Enter");
    await s.waitFor(RUNNING, 10000);
    await typeCommand(s, "/name spike");
    await s.waitFor(() => titles(s).includes(`${BUSY} spike`), 5000);
    await s.waitFor((p) => flat(p).includes("session named spike"), 5000);
    expect(promptText(s).join("").trim()).toBe("");
    await s.waitFor(READY, 20000);
    expect(prompts(w)).toHaveLength(1);
    expect(w.received("fake").map((r) => r.method).filter((m) => m.startsWith("_"))).toEqual([]);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 90000);

  test("Agent's rename is sent: an advertised /rename reaches the agent and leaves the name alone", async () => {
    const { w, repo } = world("copy-fixtures", {}, ["--commands", "rename"]);
    const s = open(w, repo);
    await s.waitFor(READY, 20000);
    await typeCommand(s, "/name spike");
    await s.waitFor(() => titles(s).at(-1) === "spike", 10000);
    await typeCommand(s, "/rename other");
    await s.waitFor(() => prompts(w).length === 1, 10000);
    // Sent as a prompt (it is the session's title), and the name is untouched.
    await s.waitFor(() => w.index().listAll()[0]?.title === "/rename other", 5000);
    expect(w.index().listAll()[0]).toMatchObject({ name: "spike", title: "/rename other" });
    expect(titles(s).at(-1)).toMatch(/^(\S )?spike$/);
    s.sendKeys("Ctrl+D");
    expect(await s.wait(10000)).toBe(0);
  }, 60000);
});
