// What reopening a session the harness process already holds costs (paseo-skill-and-feedback D9;
// spec tui-sessions "Reopening a session the harness has already loaded"): switching back to a
// session starts a new harness process, so the switch takes a harness start more than a switch on
// the same process. Bounded here so the cost stays one start-up, not a growing wait.
import { afterEach, expect, test } from "bun:test";
import type { SessionSwitcher } from "../../src/session/switch.ts";
import { openReplayOnceWorld } from "./replay-once-world.ts";

let switcher: SessionSwitcher | null = null;
afterEach(async () => {
  await switcher?.detach();
  switcher = null;
});

test("Switching back on a new process: within 3 s, and within 2.5 s of a switch on the same process", async () => {
  const world = openReplayOnceWorld();
  switcher = world.switcher;
  await world.switcher.start();
  expect(await world.switcher.choose(world.row("s-a"))).toBeNull();
  let started = performance.now();
  expect(await world.switcher.choose(world.row("s-b"))).toBeNull();
  const same = performance.now() - started;
  started = performance.now();
  expect(await world.switcher.choose(world.row("s-a"))).toBeNull();
  const fresh = performance.now() - started;
  expect(world.launched()).toHaveLength(2);
  expect(fresh).toBeLessThan(3000);
  expect(fresh - same).toBeLessThan(2500);
}, 30000);
