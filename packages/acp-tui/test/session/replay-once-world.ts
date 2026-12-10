// A session switcher over fake-agent `replay-once` (a second `session/load` in one process replays
// nothing, as Auggie 1.x), for the tests of reopening a session the process already holds
// (paseo-skill-and-feedback design D9; spec tui-sessions "Reopening a session the harness has
// already loaded").
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCatalogue, AgentEntry } from "../../src/agent/catalogue.ts";
import type { LaunchDescription } from "../../src/agent/resolve.ts";
import { openSessionIndex } from "../../src/session/session-index.ts";
import type { SessionSource } from "../../src/session/store.ts";
import { createSessionSwitcher } from "../../src/session/switch.ts";
import { fakeAgentCommand } from "../agent/fake-agent-command.ts";

const temp = () => realpathSync(mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "acp-tui-switch-")));
const fakeStore = () => ({ attach(_source: SessionSource) {}, replace(_source: SessionSource | null) {} });

/** fake-agent `replay-once` (a second load in one process replays nothing) with sessions `s-a` and
 *  `s-b` stored, launched from `dir` for a new session; the debug log's events collected. */
export function openReplayOnceWorld() {
  const dir = temp();
  const fixture = join(dir, "sessions.json");
  const turns = (name: string) => [
    { user: `${name} first question`, agent: `${name} first answer` },
    { user: `${name} second question`, agent: `${name} second answer` },
  ];
  writeFileSync(fixture, JSON.stringify({ sessions: [{ sessionId: "s-a", cwd: dir, title: "A", turns: turns("a") }, { sessionId: "s-b", cwd: dir, title: "B", turns: turns("b") }] }));
  const [command, ...args] = fakeAgentCommand({ scenario: "replay-once" });
  const fake: AgentEntry = { name: "fake", command: command!, args: [...args, "--load", "--sessions", fixture], env: {} };
  const catalogue: AgentCatalogue = { path: join(dir, "config.jsonc"), agents: new Map([["fake", fake]]), invalid: new Map(), defaultAgent: "fake", problems: [] };
  const launch: LaunchDescription = {
    agentName: "fake",
    agentSource: "option",
    command: fake.command,
    args: fake.args,
    env: {},
    directory: dir,
    directorySource: "launch",
    launchDirectory: dir,
    session: { kind: "new" },
    indexed: null,
    indexMatches: 0,
    problems: [],
  };
  const events: Record<string, unknown>[] = [];
  const logger = { enabled: true, log: (entry: Record<string, unknown>) => void events.push(entry) };
  const switcher = createSessionSwitcher({ launch, index: openSessionIndex({ stateHome: join(dir, "state") }), store: fakeStore(), catalogue: () => catalogue, logger: logger as never });
  const row = (sessionId: string) => ({ kind: "session", sessionId, agent: "fake", command: null, directory: dir, title: null, updatedAt: null, current: true }) as const;
  const launched = () => events.filter((e) => e.event === "agent_launched").map((e) => e.pid);
  const texts = () => {
    const session = switcher.current()!.controller.getSession();
    return session.order.map((id) => session.items.get(id)!).filter((item) => item.kind === "user_message" || item.kind === "agent_message").length;
  };
  return { switcher, row, launched, texts, events };
}


/** Whether process `pid` is still running. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
