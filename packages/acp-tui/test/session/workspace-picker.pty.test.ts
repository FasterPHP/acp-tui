// The workspace picker for a remote Paseo target, the workspace on the splash and in the session
// list (spec tui-paseo "Workspace picker for remote Paseo targets", "The launch directory stays the
// rule elsewhere", "Workspace shown for remote sessions"): the real CLI against fake-agent's `paseo`
// scenario under a PTY, each run with its own configuration and session index. No bridge, no daemon.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { PtySession } from "../pty/harness.ts";
import { READY } from "../pty/regions.ts";
import { listBody, listRows, listWorld, mainText, unframe, type ListWorld } from "./list-world.ts";

let session: PtySession | null = null;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = null;
});

const WIDE = { cols: 100, rows: 30 };
const NARROW = { cols: 63, rows: 21 };
const SIZES = [
  ["100x30", WIDE],
  ["63x21", NARROW],
] as const;
const TARGET = "build-host:6767";
const screen = (s: PtySession) => s.screenText().join("\n");

/** The picker's rows (frame included), or none while it is closed. */
function pickerRows(s: PtySession): string[] {
  const rows = s.screenText();
  const top = rows.findIndex((r) => r.startsWith("╭─ Choose a workspace"));
  if (top < 0) return [];
  const bottom = rows.findIndex((r, y) => y > top && r.startsWith("╰"));
  return bottom < 0 ? [] : rows.slice(top, bottom + 1);
}
/** The picker's entry rows: those that name a host path. */
const entries = (s: PtySession) => pickerRows(s).map(unframe).filter((r) => r.includes("/srv/"));
const pickerOpen = (s: PtySession) => entries(s).length > 0;

function world(args: readonly string[]): ListWorld {
  const w = listWorld();
  w.configure({ paseo: ["--scenario", "paseo", "--paseo-target", TARGET, ...args] });
  return w;
}

function start(w: ListWorld, args: readonly string[] = ["paseo"], size: { cols: number; rows: number } = WIDE): PtySession {
  session = w.start(args, { cwd: w.dir("repo"), ...size });
  return session;
}

const configSets = (w: ListWorld) => w.received("paseo").filter((r) => r.method === "session/set_config_option");
const prompts = (w: ListWorld) => w.received("paseo").filter((r) => r.method === "session/prompt");

describe("Workspace picker for remote Paseo targets", () => {
  for (const [name, size] of SIZES) {
    test(`Remote new session (${name}): recent workspace first, \`ap\` leaves only app, Enter makes a new workspace in app's folder before any prompt`, async () => {
      const w = world(["--paseo-remote"]);
      w.record({ agent: "paseo", sessionId: "old-lib", directory: w.dir("repo"), title: "Earlier work", transport: "direct", workspace: { id: "ws-lib", name: "lib" } });
      const s = start(w, ["paseo"], size);
      await s.waitFor((p) => entries(p).length === 2, 20000);
      const rows = pickerRows(s);
      expect(rows[0]).toContain(size.cols >= 100 ? "Choose a workspace on Paseo (build-host, paseo)" : "Choose a workspace on Paseo (build-h");
      for (const row of rows) expect(row.length).toBeLessThanOrEqual(size.cols);
      const listed = entries(s);
      expect(listed[0]).toMatch(/^lib\s+\/srv\/lib$/);
      expect(listed[1]).toMatch(/^app\s+\/srv\/app$/);
      expect(rows.at(-1)).toContain("enter choose");
      expect(rows.at(-1)).toContain("esc quit");
      expect(w.received("paseo").some((r) => r.method === "_paseo/workspaces/list")).toBe(true);

      s.sendKeys({ text: "ap" });
      await s.waitFor((p) => entries(p).length === 1, 5000);
      expect(entries(s)[0]).toMatch(/^app\s+\/srv\/app$/);
      expect(unframe(pickerRows(s)[1]!)).toContain("› ap");

      s.sendKeys("Enter");
      await s.waitFor((p) => !pickerOpen(p) && READY.test(screen(p)), 10000);
      expect(configSets(w).map((r) => r.params)).toEqual([expect.objectContaining({ configId: "workspace", value: "new:/srv/app" })]);
      expect(prompts(w)).toEqual([]);
      // The splash's second identity row: the workspace and its host path, not the launch directory.
      await s.waitFor((p) => p.screenText().some((r) => r.trim() === "app · /srv/app") && screen(p).includes("Harness:"), 5000);
      // Neither the splash nor the status row names the launch directory: the status row's `cwd`
      // module shows the workspace too.
      expect(s.screenText().find((r) => r.includes("Harness:"))).toBeDefined();
      expect(screen(s)).not.toContain("repo");
      const status = s.screenText().find((r) => /\bidle\b/.test(r))!;
      expect(status).toContain(size.cols >= 100 ? "app · /srv/app" : "app");
    }, 40000);

    test(`Esc (${name}): exit status 1 with \`no workspace chosen for <target>\` below the command line`, async () => {
      const w = world(["--paseo-remote"]);
      const s = start(w, ["paseo"], size);
      await s.waitFor(pickerOpen, 20000);
      s.sendKeys("Esc");
      expect(await s.wait(10000)).toBe(1);
      expect(mainText(s)).toContain(`acp-tui: no workspace chosen for ${TARGET}`);
      expect(configSets(w)).toEqual([]);
      expect(prompts(w)).toEqual([]);
    }, 40000);

    test(`Already chosen (${name}): the bridge's --workspace gives a value, so no picker opens`, async () => {
      const w = world(["--paseo-remote", "--paseo-workspace", "app"]);
      const s = start(w, ["paseo"], size);
      await s.waitFor(READY, 20000);
      expect(pickerRows(s)).toEqual([]);
      expect(w.received("paseo").some((r) => r.method === "_paseo/workspaces/list")).toBe(false);
      expect(configSets(w)).toEqual([]);
    }, 40000);

    test(`Local target (${name}): no picker, and session/new carries the launch directory as cwd`, async () => {
      const w = world([]);
      const s = start(w, ["paseo"], size);
      await s.waitFor(READY, 20000);
      expect(pickerRows(s)).toEqual([]);
      const created = w.received("paseo").find((r) => r.method === "session/new");
      expect(created?.params?.["cwd"]).toBe(w.dir("repo"));
      expect(w.received("paseo").some((r) => r.method === "_paseo/workspaces/list")).toBe(false);
    }, 40000);
  }

  test("A direct harness never gets the picker", async () => {
    const w = listWorld();
    w.configure({ plain: ["--scenario", "basic"] });
    const s = start(w, ["plain"]);
    await s.waitFor(READY, 20000);
    expect(pickerRows(s)).toEqual([]);
  }, 30000);

  test("Live refresh: _paseo/workspaces_changed adds docs to the open picker", async () => {
    const w = world(["--paseo-remote", "--paseo-workspaces-changed", "--paseo-delay", "300"]);
    const s = start(w);
    await s.waitFor((p) => entries(p).some((r) => r.startsWith("app")), 20000);
    await s.waitFor((p) => entries(p).some((r) => /^docs\s+\/srv\/docs$/.test(r)), 10000);
    expect(entries(s)).toHaveLength(3);
    // The added workspace can be chosen.
    s.sendKeys({ text: "docs" });
    await s.waitFor((p) => entries(p).length === 1, 5000);
    s.sendKeys("Enter");
    await s.waitFor((p) => !pickerOpen(p) && READY.test(screen(p)), 10000);
    expect(configSets(w).map((r) => r.params?.["value"])).toEqual(["new:/srv/docs"]);
  }, 40000);

  test("The chosen workspace is recorded in the index with the session", async () => {
    const w = world(["--paseo-remote"]);
    const s = start(w);
    await s.waitFor(pickerOpen, 20000);
    s.sendKeys({ text: "lib" });
    await s.waitFor((p) => entries(p).length === 1, 5000);
    s.sendKeys("Enter");
    await s.waitFor((p) => !pickerOpen(p) && READY.test(screen(p)), 10000);
    s.sendKeys({ text: "hello" }, "Enter");
    await s.waitFor((p) => screen(p).includes("Paseo fake: hello"), 10000);
    await s.waitFor(() => w.index().listAll().length === 1, 5000);
    expect(w.index().listAll()[0]!.workspace).toEqual({ id: "ws-lib", name: "lib" });
    expect(w.index().listAll()[0]!.daemon).toEqual({ target: TARGET, serverId: "fake-paseo-server" });
  }, 40000);
});

describe("The picker from the session list", () => {
  const newRow = (s: PtySession) => listBody(s).some((r) => r.includes("New session with paseo"));

  test("New session with paseo on a remote target: the picker opens over the list; Esc puts the message in the list's footer", async () => {
    const w = world(["--paseo-remote"]);
    const s = start(w, ["-a", "paseo", "--resume"]);
    await s.waitFor(newRow, 20000);
    await s.waitFor((p) => !screen(p).includes("reading paseo"), 10000);
    s.sendKeys("Enter");
    await s.waitFor(pickerOpen, 10000);
    s.sendKeys("Esc");
    await s.waitFor((p) => !pickerOpen(p) && listBody(p).some((r) => r.includes(`no workspace chosen for ${TARGET}`)), 10000);
    expect(configSets(w)).toEqual([]);
    // The list has the keys again.
    s.sendKeys({ text: "zz" });
    await s.waitFor((p) => listBody(p)[0]?.includes("zz") ?? false, 5000);
  }, 40000);

  test("New session with paseo on a remote target: Enter in the picker sets Workspace and the session starts", async () => {
    const w = world(["--paseo-remote"]);
    const s = start(w, ["-a", "paseo", "--resume"]);
    await s.waitFor(newRow, 20000);
    await s.waitFor((p) => !screen(p).includes("reading paseo"), 10000);
    s.sendKeys("Enter");
    await s.waitFor(pickerOpen, 10000);
    s.sendKeys({ text: "lib" });
    await s.waitFor((p) => entries(p).length === 1, 5000);
    s.sendKeys("Enter");
    await s.waitFor((p) => !pickerOpen(p) && listRows(p).length === 0 && READY.test(screen(p)), 10000);
    expect(configSets(w).map((r) => r.params?.["value"])).toEqual(["new:/srv/lib"]);
    await s.waitFor((p) => screen(p).includes("lib · /srv/lib"), 5000);
  }, 40000);
});

describe("The workspace in the index", () => {
  test("The real bridge's order: Workspace left out when the agent is created, back later as a new ID; the choice is recorded, then the new workspace", async () => {
    // `--paseo-late-workspace`: the update sent when the first prompt creates the agent has no
    // Workspace option, and the option comes back `--paseo-delay` ms after the prompt's response
    // as the workspace the daemon made (`ws-made-1`, named after the prompt).
    const w = world(["--paseo-remote", "--paseo-late-workspace"]);
    const s = start(w);
    await s.waitFor(pickerOpen, 20000);
    s.sendKeys({ text: "lib" });
    await s.waitFor((p) => entries(p).length === 1, 5000);
    s.sendKeys("Enter");
    await s.waitFor((p) => !pickerOpen(p) && READY.test(screen(p)), 10000);
    s.sendKeys({ text: "hello" }, "Enter");
    await s.waitFor((p) => screen(p).includes("Paseo fake: hello"), 10000);
    await s.waitFor(() => w.index().listAll()[0]?.workspace?.id === "ws-made-1", 10000);
    expect(w.index().listAll()).toHaveLength(1);
    // The index file holds both writes in order: recorded at the first answer while the option said
    // nothing (the picker's choice), then again once the option named the workspace the daemon made.
    const recorded = readFileSync(w.index().path, "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as { kind?: string; record?: { workspace?: { id: string } } })
      .filter((entry) => entry.kind === "recorded")
      .map((entry) => entry.record?.workspace?.id ?? null);
    expect(recorded).toEqual(["ws-lib", "ws-made-1"]);
    expect(w.index().listAll()[0]!).toMatchObject({ workspace: { id: "ws-made-1", name: "hello" }, title: "hello", daemon: { target: TARGET, serverId: "fake-paseo-server" } });
  }, 40000);

  test("A reopened remote session is recorded with the workspace its response names", async () => {
    const w = listWorld();
    const repo = w.dir("repo");
    const fixture = w.sessions("store", [{ sessionId: "s-1", cwd: repo, title: "Earlier" }]);
    w.configure({ paseo: ["--scenario", "paseo", "--paseo-target", TARGET, "--paseo-remote", "--sessions", fixture] });
    const s = start(w, ["paseo", "--resume", "s-1"]);
    await s.waitFor(READY, 20000);
    await s.waitFor(() => w.index().listAll().length === 1, 5000);
    expect(w.index().listAll()[0]!.workspace).toEqual({ id: "ws-loaded", name: "repo" });
    expect(pickerRows(s)).toEqual([]);
  }, 40000);
});

describe("Workspace shown for remote sessions", () => {
  for (const [name, size] of SIZES) {
    test(`Session list (${name}): a remote harness's rows show \`<workspace> (remote)\`, name the Paseo, and ignore the directory scope`, async () => {
      const w = world(["--paseo-remote"]);
      w.dir("repo");
      // Recorded in another directory than the launch directory: still shown in "this directory".
      w.record({ agent: "paseo", sessionId: "remote-1", directory: w.dir("elsewhere"), title: "Remote work", transport: "direct", workspace: { id: "ws-lib", name: "lib" } });
      const s = start(w, ["-a", "paseo", "--resume"], size);
      const row = (p: PtySession) => listBody(p).find((r) => r.includes("Remote work")) ?? "";
      // At 63 columns the directory column is the first to give way (the list's drop order), so the
      // row shows the Paseo's name and the time.
      const wanted = size.cols >= 100 ? /Paseo \(build-host, paseo\).*\blib \(remote\)\s*$/ : /Paseo \(build-host, paseo\)/;
      await s.waitFor((p) => wanted.test(row(p)), 20000);
      for (const r of listRows(s)) expect(r.length).toBeLessThanOrEqual(size.cols);
      expect(row(s)).not.toContain("elsewhere");
      expect(listRows(s)[0]).toContain("Sessions in");
    }, 40000);

    test(`Session list on a local target (${name}): the directory, the scope applies, and the Paseo is local`, async () => {
      const w = world([]);
      const repo = w.dir("repo");
      w.record({ agent: "paseo", sessionId: "local-1", directory: repo, title: "Local work", transport: "direct", workspace: { id: "ws-lib", name: "lib" } });
      w.record({ agent: "paseo", sessionId: "local-2", directory: w.dir("elsewhere"), title: "Elsewhere work", transport: "direct" });
      const s = start(w, ["-a", "paseo", "--resume"], size);
      const wanted = size.cols >= 100 ? /Local work.*Paseo \(local, paseo\).*repo/ : /Local work.*Paseo \(local, paseo\)/;
      await s.waitFor((p) => listBody(p).some((r) => wanted.test(r)), 20000);
      await s.waitFor((p) => !screen(p).includes("reading paseo"), 10000);
      expect(listBody(s).some((r) => r.includes("Elsewhere work"))).toBe(false);
      expect(listBody(s).join("\n")).not.toContain("(remote)");
    }, 40000);
  }
});
