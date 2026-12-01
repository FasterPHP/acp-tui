// The provider chosen before the first prompt (spec tui-paseo "Provider chosen before the first
// prompt"): the real CLI against fake-agent's `paseo` scenario with the bridge's `Provider` option
// under a PTY, each run with its own configuration and session index. No bridge, no daemon.
import { afterEach, describe, expect, test } from "bun:test";
import type { PtySession } from "../pty/harness.ts";
import { READY } from "../pty/regions.ts";
import { listBody, listRows, listWorld, mainText, unframe, type ListWorld } from "./list-world.ts";

let session: PtySession | null = null;
afterEach(async () => {
  session?.kill("SIGTERM");
  await session?.dispose();
  session = null;
});

const SIZES = [
  ["100x30", { cols: 100, rows: 30 }],
  ["63x21", { cols: 63, rows: 21 }],
] as const;
const TARGET = "build-host:6767";
const screen = (s: PtySession) => s.screenText().join("\n");

/** The provider picker's rows (frame included), or none while it is closed. */
function pickerRows(s: PtySession): string[] {
  const rows = s.screenText();
  const top = rows.findIndex((r) => r.startsWith("╭─ Provider"));
  if (top < 0) return [];
  const bottom = rows.findIndex((r, y) => y > top && r.startsWith("╰"));
  return bottom < 0 ? [] : rows.slice(top, bottom + 1);
}
const entries = (s: PtySession) => pickerRows(s).slice(1, -1).map(unframe).map((r) => r.trim()).filter((r) => r !== "");
const pickerOpen = (s: PtySession) => entries(s).some((r) => r.startsWith("Fake two"));

function world(args: readonly string[]): ListWorld {
  const w = listWorld();
  w.configure({ paseo: ["--scenario", "paseo", "--paseo-target", TARGET, ...args] });
  return w;
}
function start(w: ListWorld, args: readonly string[] = ["paseo"], size: { cols: number; rows: number } = SIZES[0][1]): PtySession {
  session = w.start(args, { cwd: w.dir("repo"), ...size });
  return session;
}
const configSets = (w: ListWorld) => w.received("paseo").filter((r) => r.method === "session/set_config_option").map((r) => [r.params?.["configId"], r.params?.["value"]]);
const prompts = (w: ListWorld) => w.received("paseo").filter((r) => r.method === "session/prompt");

describe("Provider chosen before the first prompt", () => {
  for (const [name, size] of SIZES) {
    test(`Plain bridge entry (${name}): the provider picker opens before any prompt, and Fake two sets provider to fake2`, async () => {
      const w = world(["--paseo-provider-option", "--paseo-no-runtime"]);
      const s = start(w, ["paseo"], size);
      await s.waitFor(pickerOpen, 20000);
      for (const row of pickerRows(s)) expect(row.length).toBeLessThanOrEqual(size.cols);
      // The empty value is not offered.
      expect(entries(s).map((r) => r.split(/\s{2,}/)[0])).toEqual(["Fake", "Fake two"]);
      expect(configSets(w)).toEqual([]);
      s.sendKeys("Down", "Enter");
      await s.waitFor((p) => pickerRows(p).length === 0 && READY.test(screen(p)), 10000);
      expect(configSets(w)).toEqual([["provider", "fake2"]]);
      expect(prompts(w)).toEqual([]);
      await s.waitFor((p) => screen(p).includes("Harness: Fake two via Paseo"), 5000);
    }, 40000);

    test(`Esc (${name}): exit status 1 with \`no provider chosen for <entry>\` below the command line`, async () => {
      const w = world(["--paseo-provider-option", "--paseo-no-runtime"]);
      const s = start(w, ["paseo"], size);
      await s.waitFor(pickerOpen, 20000);
      s.sendKeys("Esc");
      expect(await s.wait(10000)).toBe(1);
      expect(mainText(s)).toContain("acp-tui: no provider chosen for paseo");
      expect(configSets(w)).toEqual([]);
      expect(prompts(w)).toEqual([]);
    }, 40000);
  }

  test("No picker when the provider option has a value", async () => {
    const w = world(["--paseo-provider-option"]);
    const s = start(w);
    await s.waitFor(READY, 20000);
    await s.waitFor((p) => screen(p).includes("Harness:"), 5000);
    expect(pickerRows(s)).toEqual([]);
    expect(configSets(w)).toEqual([]);
  }, 40000);

  test("No picker without the provider option", async () => {
    const w = world(["--paseo-no-runtime"]);
    const s = start(w);
    await s.waitFor(READY, 20000);
    await s.waitFor((p) => screen(p).includes("Harness:"), 5000);
    expect(pickerRows(s)).toEqual([]);
    expect(configSets(w)).toEqual([]);
  }, 40000);

  test("After the workspace picker on a remote target: the workspace is set first, then the provider", async () => {
    const w = world(["--paseo-remote", "--paseo-provider-option", "--paseo-no-runtime"]);
    const s = start(w);
    await s.waitFor((p) => p.screenText().some((r) => r.startsWith("╭─ Choose a project")) && screen(p).includes("/srv/tools"), 20000);
    expect(pickerRows(s)).toEqual([]);
    s.sendKeys({ text: "tools" });
    await s.waitFor((p) => !screen(p).includes("/srv/lib"), 5000);
    s.sendKeys("Enter");
    await s.waitFor(pickerOpen, 10000);
    s.sendKeys("Enter");
    await s.waitFor((p) => pickerRows(p).length === 0 && READY.test(screen(p)), 10000);
    expect(configSets(w)).toEqual([
      ["workspace", "new:/srv/tools"],
      ["provider", "fake"],
    ]);
    await s.waitFor((p) => screen(p).includes("Harness: Fake via Paseo"), 5000);
  }, 40000);

  test("Over the session list: Esc puts the message in the list's footer, and the list has the keys again", async () => {
    const w = world(["--paseo-provider-option", "--paseo-no-runtime"]);
    const s = start(w, ["-a", "paseo", "--resume"]);
    await s.waitFor((p) => listBody(p).some((r) => r.includes("New session with paseo")), 20000);
    await s.waitFor((p) => !screen(p).includes("reading paseo"), 10000);
    s.sendKeys("Enter");
    await s.waitFor(pickerOpen, 10000);
    s.sendKeys("Esc");
    await s.waitFor((p) => pickerRows(p).length === 0 && listBody(p).some((r) => r.includes("no provider chosen for paseo")), 10000);
    expect(configSets(w)).toEqual([]);
    s.sendKeys({ text: "zz" });
    await s.waitFor((p) => listBody(p)[0]?.includes("zz") ?? false, 5000);
  }, 40000);

  test("Over the session list: Enter sets the provider, the list closes and the session starts", async () => {
    const w = world(["--paseo-provider-option", "--paseo-no-runtime"]);
    const s = start(w, ["-a", "paseo", "--resume"]);
    await s.waitFor((p) => listBody(p).some((r) => r.includes("New session with paseo")), 20000);
    await s.waitFor((p) => !screen(p).includes("reading paseo"), 10000);
    s.sendKeys("Enter");
    await s.waitFor(pickerOpen, 10000);
    s.sendKeys("Down", "Enter");
    await s.waitFor((p) => pickerRows(p).length === 0 && listRows(p).length === 0 && READY.test(screen(p)), 10000);
    expect(configSets(w)).toEqual([["provider", "fake2"]]);
    await s.waitFor((p) => screen(p).includes("Harness: Fake two via Paseo"), 5000);
    s.sendKeys({ text: "hi" }, "Enter");
    await s.waitFor(() => prompts(w).length === 1, 10000);
  }, 40000);
});
