// parallel-tests task 3.2: the density switch whose first frame must come within 100 ms (spec tui-conversation, densities), run in the serial pass.
// What the file covers is in the header of density.pty.test.ts; its helpers are in density-helpers.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { sendPrompt, settle, startCli, type CliRun } from "../cli.ts";
import { press, density, expectFirstFrameWithin100 } from "./density-helpers.ts";
import { wheel } from "../actions.ts";

let run: CliRun | undefined;
afterEach(async () => {
  run?.session.kill("SIGTERM");
  await run?.session.dispose();
  run = undefined;
});

describe("densities switched by Ctrl+G (task 12.5)", () => {
  test("no console error or warning and a first frame within 100 ms on any switch: B2's walk at 61x20 over 1000 items, then two cycles while following (S3, IDE session B2 finding 1; IDE check 9.4 finding F1)", async () => {
    // The switch to `focus` logged 21 console events: entries mounted inside the frame's layout
    // step had NaN by NaN layout, and OpenTUI failed to create their Markdown tables' buffers.
    run = startCli({ scenario: "long-session", cols: 61, rows: 20, agentArgs: ["--items", "1000"] });
    const s = run.session;
    await sendPrompt(s, "go");
    await s.waitFor(/end turn/, 30000);
    await settle(s);
    // Scroll far back (the wheel), then switch through each density, each drawn within 100 ms of its key. The first switch to `verbose` took 90 to 106 ms (IDE check
    // 9.4, finding F1) while it redrew all 160 mounted entries expanded; a switch now mounts only
    // the viewport and its margins before its first frame.
    for (let i = 0; i < 50; i++) wheel(s, "up", 3);
    await settle(s, 300);
    const times: string[] = [];
    for (const name of ["verbose", "focus", "compact"]) {
      const frames = run.events("frame").length;
      await density(s, name);
      await settle(s, 200);
      times.push(expectFirstFrameWithin100(run, name));
      const slow = run.events("frame").slice(frames).filter((e) => Number(e["work"]) >= 100);
      expect({ name, slow }).toEqual({ name, slow: [] });
      expect({ name, console: run.events("console") }).toEqual({ name, console: [] });
    }
    // Following: End in the empty prompt box, and two more cycles.
    await press(s, "End");
    for (const name of ["verbose", "focus", "compact", "verbose", "focus", "compact"]) {
      await density(s, name);
      await settle(s, 200);
      times.push(expectFirstFrameWithin100(run, name));
      expect({ name, console: run.events("console") }).toEqual({ name, console: [] });
    }
    console.log(`density switches, key to first frame (ms): ${times.join(", ")}`);
  }, 90000);
});
