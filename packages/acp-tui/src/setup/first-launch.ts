// The first-launch prompt (harness-setup, design D4; spec tui-harness-setup "First-launch harness
// prompt", "Continuing after the first-launch prompt" and "Default asked on launch"). Plain `acp-tui`
// (or `-r`, `-c`) with no harness configured, or several and no default, asks on the main screen,
// before the renderer, with the same checklist and default question as `acp-tui setup`, writes the
// file as setup does and lets `main` resolve the launch again. The caller has already checked the
// trigger (stdin and stdout terminals, no harness name, no command); this module checks the file.
//
// Nothing here loads OpenTUI or Solid.
import type { AgentCatalogue } from "../agent/catalogue.ts";
import { commitChoice, planChoice, readSetupFile, type ApplyOptions } from "./apply.ts";
import { detectHarnesses, type DetectOptions } from "./detect.ts";
import type { KeyTerminal } from "./keys/terminal.ts";
import { lineIo, openPrompter, type PromptIo } from "./prompt.ts";

export interface FirstLaunchOptions extends ApplyOptions {
  readonly detect?: DetectOptions;
}

export interface FirstLaunchIo {
  readonly stdout: { write(text: string): unknown };
  readonly stderr: { write(text: string): unknown };
  /** Opens the line reader; default `lineIo()` on the process's streams. Closed before returning,
   *  so the renderer has stdin to itself. Given alone (no `keys`), the questions are asked line by
   *  line. */
  readonly prompt?: () => PromptIo & { close?(): void };
  /** Opens raw input for the keyboard list; default the process's own terminal (`null` from it: the
   *  line prompt). The list restores the terminal and releases stdin before it returns. */
  readonly keys?: () => KeyTerminal | null;
}

/** `written`: the file now has a harness and a default, resolve again; `declined`: nothing chosen or
 *  cancelled; `skipped`: the prompt does not apply (a refused file, a file problem, another path);
 *  `failed`: the write was refused (the reason printed). */
export type FirstLaunchOutcome = "written" | "declined" | "skipped" | "failed";

/**
 * Asks for the harnesses (`kind` `no-harness`) or only the default (`no-default`) for the catalogue
 * `findDefaultAgent` failed on, and writes the answer. Prints the report on stdout.
 */
export async function firstLaunchPrompt(kind: "no-harness" | "no-default", catalogue: AgentCatalogue, io: FirstLaunchIo, options: FirstLaunchOptions = {}): Promise<FirstLaunchOutcome> {
  // A file acp-tui refuses, or one with a problem, keeps its reason and message: writing to it would
  // not help.
  if (catalogue.refused || catalogue.fileProblem) return "skipped";
  const file = readSetupFile(options);
  // Only the file the catalogue was read from is ever written.
  if (!file.ok || file.path !== catalogue.path) return "skipped";
  const platform = options.platform ?? process.platform;
  // The keyboard list unless `ACP_TUI_PROMPT=lines` (the first launch has no `--plain`), `TERM=dumb`
  // or a terminal that refuses raw input (setup-paseo-and-npm D3). An injected line reader without
  // `keys` (the tests' scripted user) means the line prompt.
  const keys = io.keys ?? (io.prompt !== undefined ? () => null : undefined);
  const prompter = openPrompter({ env: options.env ?? process.env, ...(keys !== undefined ? { keys } : {}), lines: io.prompt ?? (() => lineIo()) });
  let detections: ReturnType<typeof detectHarnesses> = [];
  try {
    let choice;
    if (kind === "no-harness") {
      if (file.entries.length > 0) return "skipped";
      const detect = () => (detections = detectHarnesses({ env: options.env, platform, ...options.detect }));
      // `r` in the checklist looks again; the report uses the latest detections.
      const outcome = await prompter.harnessChoice({ detections: detect(), redetect: detect, platform, ...(options.home !== undefined ? { home: options.home } : {}) });
      if (outcome.kind !== "choice") return "declined";
      choice = outcome.choice;
    } else {
      if (file.entries.length < 2 || file.previousDefault !== null) return "skipped";
      const line = `No default harness is set and ${file.entries.length} harnesses are configured.`;
      io.stdout.write(`${line}\n`);
      prompter.printed([line]);
      const name = await prompter.defaultChoice(file.entries);
      if (name === null) return "declined";
      choice = { enabled: [], defaultName: name };
    }
    const planned = planChoice(file, choice, options);
    if (planned.kind === "nothing") return "written";
    if (planned.kind === "refused") {
      io.stderr.write(planned.lines.map((l, i) => `${i === 0 ? "acp-tui: " : ""}${l}\n`).join(""));
      return "failed";
    }
    const committed = commitChoice(file, planned, detections, { ...options, creator: "first-launch" });
    if (!committed.ok) {
      io.stderr.write(committed.lines.map((l, i) => `${i === 0 ? "acp-tui: " : ""}${l}\n`).join(""));
      return "failed";
    }
    io.stdout.write(["", ...committed.lines, ""].map((l) => `${l}\n`).join(""));
    return "written";
  } finally {
    // The line reader closed (the keyboard list has already released stdin), so the renderer has
    // stdin to itself.
    prompter.close();
  }
}
