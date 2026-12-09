// The "replay-once" scenario (paseo-skill-and-feedback, design D9): the copy-fixtures scenario's
// turns, but a `session/load` of a session this process already holds (created by `session/new`,
// or loaded or resumed, and not closed since) answers at once with no replay, as Auggie 1.2.3 does
// (its loadSession returns early for a session in its own map). With `--load --sessions <file>` the
// first load of a stored session replays its turns as usual.
import type { Scenario } from "../scenario.ts";
import { copyFixturesScenario } from "./copy-fixtures.ts";

export const replayOnceScenario: Scenario = { ...copyFixturesScenario, name: "replay-once", replayOnce: true };
