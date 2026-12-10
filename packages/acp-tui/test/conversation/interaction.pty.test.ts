// Collapse and expand, scrolling and following, and
// the reading position (phase-1a tasks 7.3 to 7.6) on the windowed list; the
// tests are in interaction.suite.ts.
import { interactionSuite } from "./interaction.suite.ts";

interactionSuite({ back: { resize: 5, toggle: 3 } });
