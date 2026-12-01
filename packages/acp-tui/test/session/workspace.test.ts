// A Paseo session's workspace as the picker, the splash, the session list and the index read it
// (src/session/workspace.ts; spec tui-paseo "Workspace picker for remote Paseo targets").
import { describe, expect, test } from "bun:test";
import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import { createSession, type PaseoAgentMeta, type Session } from "acp-model";
import {
  applyWorkspaceChange,
  needsWorkspacePicker,
  choiceValue,
  groupProjects,
  offeredFolders,
  orderProjects,
  readWorkspace,
  recentPlaces,
  sessionProject,
  rememberChosenWorkspace,
  forgetChosenWorkspace,
  noWorkspaceMessage,
  readWorkspaceList,
  recentWorkspaceIds,
  daemonOf,
  paseoName,
  sameDaemon,
  targetHost,
  isLocalTarget,
  sessionWorkspace,
  workspaceParts,
} from "../../src/session/workspace.ts";
import { projectItem, projectWorkspaceItems } from "../../src/overlay/WorkspacePicker.tsx";
import { filterItems } from "../../src/overlay/list.ts";
import type { SessionRecord } from "../../src/session/session-index.ts";

const agent = (remote: boolean, extensions: string[] = ["workspaces"]): PaseoAgentMeta => ({
  version: "0.1.0",
  extensions,
  provider: null,
  serverId: "s",
  daemon: { state: "connected", target: "build-host:6767", remote, startCommand: null, desktop: false, serverId: "s", version: null },
});

function option(currentValue: string): SessionConfigOption {
  return {
    id: "workspace",
    name: "Workspace",
    type: "select",
    currentValue,
    options: [
      { value: "", name: "No workspace chosen" },
      { value: "new:/srv/app", name: "New workspace in /srv/app" },
      { value: "ws-app", name: "app", description: "/srv/app" },
      { value: "ws-lib", name: "lib", description: "/srv/lib" },
    ],
  } as SessionConfigOption;
}

function session(meta: PaseoAgentMeta | null, value: string | null, workspace: { id: string; name: string | null } | null = null): Session {
  const base = createSession();
  return {
    ...base,
    configOptions: value === null ? [] : [option(value)],
    paseo: meta === null ? null : { agent: meta, session: { agentId: "a", serverId: "s", provider: "fake", status: "new", host: null, workspace, runtime: null }, connection: null, reset: null },
  } as Session;
}

describe("needsWorkspacePicker", () => {
  test("remote, with the extension, and no value: the picker opens", () => {
    expect(needsWorkspacePicker(session(agent(true), ""))).toBe(true);
  });
  test("never for a local target, without the extension, with a value, without the option, or for a direct harness", () => {
    expect(needsWorkspacePicker(session(agent(false), ""))).toBe(false);
    expect(needsWorkspacePicker(session(agent(true, ["turn"]), ""))).toBe(false);
    expect(needsWorkspacePicker(session(agent(true), "new:/srv/app"))).toBe(false);
    expect(needsWorkspacePicker(session(agent(true), null))).toBe(false);
    expect(needsWorkspacePicker(session(null, ""))).toBe(false);
  });
});

describe("sessionWorkspace and workspaceParts", () => {
  test("a chosen workspace: its name and host path from the option's entry", () => {
    expect(sessionWorkspace(session(agent(true), "ws-app"))).toEqual({ id: "ws-app", name: "app", path: "/srv/app" });
    expect(workspaceParts(session(agent(true), "ws-app"))).toEqual(["app", "/srv/app"]);
  });
  test("a new workspace in a host folder: the path alone", () => {
    expect(sessionWorkspace(session(agent(true), "new:/srv/app"))).toEqual({ id: null, name: null, path: "/srv/app" });
    expect(workspaceParts(session(agent(true), "new:/srv/app"))).toEqual(["/srv/app"]);
  });
  test("a new workspace chosen in the picker: the project's name and root, and no ID to record", () => {
    const s = { ...session(agent(true), "new:/srv/app"), id: "picked-1" } as Session;
    const project = { key: "id:p", id: "p", name: "app", root: "/srv/app", hostRoot: "/srv/app" };
    rememberChosenWorkspace("picked-1", { kind: "new", project });
    expect(choiceValue({ kind: "new", project })).toBe("new:/srv/app");
    expect(sessionWorkspace(s)).toEqual({ id: null, name: "app", path: "/srv/app" });
    expect(workspaceParts(s)).toEqual(["app", "/srv/app"]);
    expect(sessionProject(s)).toEqual({ id: "p", root: "/srv/app", name: "app" });
  });
  test("a workspace joined in the picker: its ID", () => {
    const joined = readWorkspace({ id: "ws-app", name: "app", path: "/srv/app" })!;
    expect(choiceValue({ kind: "join", workspace: joined })).toBe("ws-app");
    const s = { ...session(agent(true), "ws-app"), id: "picked-2" } as Session;
    rememberChosenWorkspace("picked-2", { kind: "join", workspace: joined });
    expect(sessionWorkspace(s)).toEqual({ id: "ws-app", name: "app", path: "/srv/app" });
  });
  test("the response's metadata when the option says nothing", () => {
    expect(sessionWorkspace(session(agent(true), null, { id: "ws-x", name: "x" }))).toEqual({ id: "ws-x", name: "x", path: null });
  });
  test("no line on a local target, or with nothing chosen", () => {
    expect(workspaceParts(session(agent(false), "ws-app"))).toBeNull();
    expect(workspaceParts(session(agent(true), ""))).toBeNull();
  });
  test("names are sanitised onto one line", () => {
    const s = session(agent(true), "ws-app");
    (s.configOptions[0] as unknown as { options: { value: string; name: string; description?: string }[] }).options[2] = { value: "ws-app", name: "a\u001b[31mpp\nx", description: "/srv/\u0007app" };
    expect(workspaceParts(s)!.join(" ")).not.toMatch(/[\u0000-\u001f]/);
  });
});

describe("the list, its changes and its order", () => {
  const list = readWorkspaceList({ workspaces: [{ id: "ws-app", name: "app", path: "/srv/app" }, { id: "ws-lib", name: "lib", path: "/srv/lib" }, { id: "ws-app", name: "dup" }, { name: "no id" }, 7] });
  test("read in order, without duplicates or entries without an ID", () => {
    expect(list.map((w) => [w.id, w.name, w.path, w.hostPath])).toEqual([
      ["ws-app", "app", "/srv/app", "/srv/app"],
      ["ws-lib", "lib", "/srv/lib", "/srv/lib"],
    ]);
    expect(readWorkspaceList(null)).toEqual([]);
  });
  test("upsert adds or replaces in place; remove takes out; anything else is ignored", () => {
    const added = applyWorkspaceChange(list, { kind: "upsert", workspace: { id: "ws-docs", name: "docs", path: "/srv/docs" } });
    expect(added.map((w) => w.name)).toEqual(["app", "lib", "docs"]);
    expect(applyWorkspaceChange(added, { kind: "upsert", workspace: { id: "ws-app", name: "app2", path: "/srv/app" } }).map((w) => w.name)).toEqual(["app2", "lib", "docs"]);
    expect(applyWorkspaceChange(added, { kind: "remove", id: "ws-lib" }).map((w) => w.name)).toEqual(["app", "docs"]);
    expect(applyWorkspaceChange(list, { kind: "other" })).toBe(list);
  });
  test("recent workspaces first, most recent first, then the daemon's order", () => {
    const records = [
      { agent: "paseo", sessionId: "1", directory: "/", title: null, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", workspace: { id: "ws-app", name: "app" } },
      { agent: "paseo", sessionId: "2", directory: "/", title: null, createdAt: "2026-11-02T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z", workspace: { id: "ws-lib", name: "lib" } },
      { agent: "other", sessionId: "3", directory: "/", title: null, createdAt: "2026-11-03T00:00:00Z", updatedAt: "2026-11-03T00:00:00Z", workspace: { id: "ws-app", name: "app" } },
    ] as unknown as SessionRecord[];
    expect(recentWorkspaceIds(records, "paseo")).toEqual(["ws-lib", "ws-app"]);
    const recent = recentPlaces(records, "paseo");
    expect(recent).toEqual([{ workspaceId: "ws-lib" }, { workspaceId: "ws-app" }]);
    expect(orderProjects(groupProjects(list), recent).map((p) => p.name)).toEqual(["lib", "app"]);
    expect(orderProjects(groupProjects(list), []).map((p) => p.name)).toEqual(["app", "lib"]);
  });
  test("the filter matches the project's name and root", () => {
    const items = groupProjects(list).map(projectItem);
    expect(filterItems(items, "ap").map((i) => i.title)).toEqual(["app"]);
    expect(filterItems(items, "srv/lib").map((i) => i.title)).toEqual(["lib"]);
  });
});

describe("projects", () => {
  const now = Date.parse("2026-12-01T12:00:00Z");
  const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const app = { id: "proj-app", name: "app", root: "/srv/app" };
  const list = readWorkspaceList({
    workspaces: [
      { id: "ws-app", name: "app", path: "/srv/app", kind: "directory", status: "done", activityAt: ago(120), project: app },
      { id: "ws-lib", name: "lib", path: "/srv/lib", kind: "directory", status: null, activityAt: null, project: { id: "proj-lib", name: "lib", root: "/srv/lib" } },
      { id: "ws-wt", name: "app-wt", title: "Fix the login", path: "/srv/app-wt", kind: "worktree", status: "needs_input", activityAt: ago(5), project: app },
    ],
  });
  test("workspaces grouped by project, the most recently active first; a folder the option offers is a project of its own", () => {
    const projects = groupProjects(list, ["/srv/app", "/srv/app-wt", "/srv/lib", "/srv/tools"]);
    expect(projects.map((p) => [p.name, p.root, p.workspaces.map((w) => w.id)])).toEqual([
      ["app", "/srv/app", ["ws-wt", "ws-app"]],
      ["lib", "/srv/lib", ["ws-lib"]],
      ["tools", "/srv/tools", []],
    ]);
  });
  test("a project with no ID is grouped by its root", () => {
    const noId = readWorkspaceList({ workspaces: [{ id: "a", name: "a", path: "/x/a", project: { id: null, name: "x", root: "/x" } }, { id: "b", name: "b", path: "/x/b", project: { root: "/x" } }] });
    expect(groupProjects(noId).map((p) => [p.name, p.workspaces.length])).toEqual([["x", 2]]);
  });
  test("an older bridge (no project): each host path is a project named after its last folder", () => {
    const old = readWorkspaceList({ workspaces: [{ id: "ws-app", name: "main", path: "/srv/app/" }, { id: "ws-lib", name: "lib", path: "/srv/lib" }] });
    expect(groupProjects(old, ["/srv/app/", "/srv/lib"]).map((p) => [p.name, p.root, p.workspaces.length])).toEqual([
      ["app", "/srv/app/", 1],
      ["lib", "/srv/lib", 1],
    ]);
  });
  test("the second step: New workspace in the project first, then each workspace's title, status, last activity and kind", () => {
    const [project] = groupProjects(list);
    const items = projectWorkspaceItems(project!, now);
    expect(items.map((i) => [i.title, ...(i.details ?? [])])).toEqual([
      ["New workspace in app", "/srv/app"],
      ["Fix the login", "needs input", "5 minutes ago", "worktree"],
      ["app", "done", "2 hours ago", ""],
    ]);
  });
  test("recent projects by the recorded project: its ID, else its root, else (an older record) its workspace", () => {
    const projects = groupProjects(list, ["/srv/tools"]);
    const rec = (n: number, extra: object) =>
      ({ agent: "paseo", sessionId: `s${n}`, directory: "/", title: null, createdAt: `2026-11-0${n}T00:00:00Z`, updatedAt: `2026-11-0${n}T00:00:00Z`, ...extra }) as unknown as SessionRecord;
    // tools has no workspace: only its recorded root can make it recent.
    const byRoot = recentPlaces([rec(1, { workspace: { id: "ws-app", name: "app" } }), rec(2, { project: { root: "/srv/tools" } })], "paseo");
    expect(orderProjects(projects, byRoot).map((p) => p.name)).toEqual(["tools", "app", "lib"]);
    // The ID wins over a root that no longer matches (the project moved).
    const byId = recentPlaces([rec(3, { project: { id: "proj-lib", root: "/old/lib" } })], "paseo");
    expect(orderProjects(projects, byId).map((p) => p.name)).toEqual(["lib", "app", "tools"]);
    // Records of another daemon do not count.
    const other = recentPlaces([rec(4, { project: { root: "/srv/tools" }, daemon: { serverId: "elsewhere" } })], "paseo", { serverId: "s" });
    expect(other).toEqual([]);
  });
  test("the folders the Workspace option offers", () => {
    const s = session(agent(true), "");
    expect(offeredFolders(s)).toEqual(["/srv/app"]);
  });
  test("shown fields are sanitised", () => {
    const w = readWorkspace({ id: "x", name: "n", title: "t\u001b[31m", path: "/p", status: "r\nx", project: { id: "p", name: "a\u0007b", root: "/p" } })!;
    expect([w.title, w.status, w.project.name].join("")).not.toMatch(/[\u0000-\u001f]/);
  });
  test("the message after Esc", () => {
    expect(noWorkspaceMessage("build-host:6767")).toBe("no workspace chosen for build-host:6767");
  });
});

describe("which daemon", () => {
  test("daemonOf reads the target and the server ID (from _meta.paseo, else daemon.serverId)", () => {
    expect(daemonOf(agent(true))).toEqual({ target: "build-host:6767", serverId: "s" });
    expect(daemonOf({ ...agent(true), serverId: null })).toEqual({ target: "build-host:6767", serverId: "s" });
    expect(daemonOf(null)).toBeNull();
  });
  test("sameDaemon compares server IDs, else targets, else cannot tell", () => {
    expect(sameDaemon({ serverId: "a", target: "x" }, { serverId: "a", target: "y" })).toBe(true);
    expect(sameDaemon({ serverId: "a", target: "x" }, { serverId: "b", target: "x" })).toBe(false);
    expect(sameDaemon({ target: "x" }, { serverId: "b", target: "x" })).toBe(true);
    expect(sameDaemon({ serverId: "a" }, { target: "x" })).toBeNull();
    expect(sameDaemon(undefined, { target: "x" })).toBeNull();
  });
  test("recent workspaces come from records of the same server, else of the same entry", () => {
    const rec = (agentName: string, ws: string, day: number, daemon?: object) =>
      ({ agent: agentName, sessionId: ws + day, directory: "/", title: null, createdAt: `2026-11-0${day}T00:00:00Z`, updatedAt: `2026-11-0${day}T00:00:00Z`, workspace: { id: ws, name: ws }, ...(daemon ? { daemon } : {}) }) as unknown as SessionRecord;
    const records = [rec("other", "ws-app", 3, { serverId: "s" }), rec("paseo", "ws-lib", 2, { serverId: "elsewhere" }), rec("paseo", "ws-docs", 1)];
    expect(recentWorkspaceIds(records, "paseo", { target: "build-host:6767", serverId: "s" })).toEqual(["ws-app", "ws-docs"]);
    expect(recentWorkspaceIds(records, "paseo")).toEqual(["ws-lib", "ws-docs"]);
  });
  test("the Paseo's name: host part of the target, or local", () => {
    expect(targetHost("build-host:6767")).toBe("build-host");
    expect(targetHost("[::1]:6767")).toBe("::1");
    expect(targetHost("ws://gpu-box:6767/path")).toBe("gpu-box");
    expect(targetHost("gpu-box")).toBe("gpu-box");
    expect(paseoName("build-host:6767", true, "paseo")).toBe("Paseo (build-host, paseo)");
    expect(paseoName("127.0.0.1:6767", false, "claude")).toBe("Paseo (local, claude)");
    expect(isLocalTarget("127.0.0.1:6767")).toBe(true);
    expect(isLocalTarget("localhost:6767")).toBe(true);
    expect(isLocalTarget("/home/u/.paseo")).toBe(true);
    expect(isLocalTarget("build-host:6767")).toBe(false);
  });
});

describe("the picker's choice while the Workspace option says nothing", () => {
  const lib = { kind: "join" as const, workspace: readWorkspace({ id: "ws-lib", name: "lib", path: "/srv/lib" })! };
  const at = (id: string, configOptions: unknown[]) => ({ ...createSession(), id, configOptions: configOptions as SessionConfigOption[] }) as Session;
  const made = { id: "workspace", name: "Workspace", type: "select", currentValue: "ws-made", options: [{ value: "ws-made", name: "hello", description: "/srv/lib" }] };

  test("stands in while the option is absent, gives way to the made workspace, and never comes back", () => {
    rememberChosenWorkspace("stand-in-1", lib);
    expect(sessionWorkspace(at("stand-in-1", []))).toEqual({ id: "ws-lib", name: "lib", path: "/srv/lib" });
    expect(sessionWorkspace(at("stand-in-1", [made]))).toEqual({ id: "ws-made", name: "hello", path: "/srv/lib" });
    expect(sessionWorkspace(at("stand-in-1", []))).toEqual({ id: "ws-made", name: "hello", path: "/srv/lib" });
  });

  test("a refused choice is forgotten", () => {
    rememberChosenWorkspace("stand-in-2", lib);
    forgetChosenWorkspace("stand-in-2");
    expect(sessionWorkspace(at("stand-in-2", []))).toBeNull();
  });
});
