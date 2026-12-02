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
import { askDefault, askHarnessChoice, lineIo, type PromptIo } from "./prompt.ts";

export interface FirstLaunchOptions extends ApplyOptions {
  readonly detect?: DetectOptions;
}

export interface FirstLaunchIo {
  readonly stdout: { write(text: string): unknown };
  readonly stderr: { write(text: string): unknown };
  /** Opens the line reader; default `lineIo()` on the process's streams. Closed before returning,
   *  so the renderer has stdin to itself. */
  readonly prompt?: () => PromptIo & { close?(): void };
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
  const prompt = (io.prompt ?? (() => lineIo()))();
  let detections: ReturnType<typeof detectHarnesses> = [];
  try {
    let choice;
    if (kind === "no-harness") {
      if (file.entries.length > 0) return "skipped";
      detections = detectHarnesses({ env: options.env, platform, ...options.detect });
      const outcome = await askHarnessChoice(prompt, { detections, platform, ...(options.home !== undefined ? { home: options.home } : {}) });
      if (outcome.kind !== "choice") return "declined";
      choice = outcome.choice;
    } else {
      if (file.entries.length < 2 || file.previousDefault !== null) return "skipped";
      prompt.write(`No default harness is set and ${file.entries.length} harnesses are configured.\n`);
      const name = await askDefault(prompt, file.entries);
      if (name === null) return "declined";
      choice = { enabled: [], defaultName: name };
    }
    const planned = planChoice(file, choice, options);
    if (planned.kind === "nothing") return "written";
    if (planned.kind === "refused") {
      io.stderr.write(planned.lines.map((l, i) => `${i === 0 ? "acp-tui: " : ""}${l}\n`).join(""));
      return "failed";
    }
    const committed = commitChoice(file, planned, detections, options);
    if (!committed.ok) {
      io.stderr.write(committed.lines.map((l, i) => `${i === 0 ? "acp-tui: " : ""}${l}\n`).join(""));
      return "failed";
    }
    io.stdout.write(["", ...committed.lines, ""].map((l) => `${l}\n`).join(""));
    return "written";
  } finally {
    prompt.close?.();
  }
}
