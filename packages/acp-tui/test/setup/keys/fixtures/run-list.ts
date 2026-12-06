// A keyboard list on the process's own terminal, for restore.pty.test.ts. Prints its pid, then asks.
// LIST_FIXTURE chooses what happens:
//   prompter     the checklist through openPrompter (Ctrl+C there exits 130)
//   uncaught     a stdin listener throws on `!`: an uncaught exception while the list is shown
//   flow         the list's writes throw after `!`: the error reaches the caller, restored in finally
//   then-line    the checklist through openPrompter, then a cooked line read (a `[Y/n]` question)
// The last two enter the alternate screen themselves, as the prompter does, with `record` as the
// record printed on leaving it.
import { askList, type ChecklistSpec } from "../../../../src/setup/keys/list.ts";
import { openKeyTerminal } from "../../../../src/setup/keys/terminal.ts";
import { openPrompter } from "../../../../src/setup/prompt.ts";

const spec: ChecklistSpec = {
  kind: "checklist",
  heading: ["Choose:"],
  rows: [
    { id: "claude", name: "claude", value: "on" },
    { id: "codex", name: "codex" },
  ],
};

process.stdout.write(`pid=${process.pid}\r\n`);
const mode = process.env.LIST_FIXTURE ?? "prompter";

if (mode === "prompter" || mode === "then-line") {
  const prompter = openPrompter();
  const values = await prompter.choices({ rows: spec.rows, values: [{ id: "off", mark: "[ ]", letter: "n" }, { id: "on", mark: "[x]", letter: "y" }] });
  process.stdout.write(`result=${JSON.stringify(values)}\n`);
  if (mode === "then-line") {
    const lines = prompter.lines();
    lines.write("Write it? [Y/n] ");
    process.stdout.write(`line=${JSON.stringify(await lines.readLine())}\n`);
  }
  prompter.close();
} else {
  const term = openKeyTerminal();
  if (term === null) throw new Error("raw input refused");
  term.enterAltScreen(() => "record\r\n");
  if (mode === "uncaught") {
    process.stdin.on("data", (chunk) => {
      if (String(chunk).includes("!")) throw new Error("test hook threw");
    });
  }
  let failing = false;
  const arm = (chunk: unknown) => {
    if (String(chunk).includes("!")) failing = true;
  };
  // Before the list's own listener, so a `!` arriving with a key in one read fails that key.
  if (mode === "flow") process.stdin.prependListener("data", arm);
  const io = {
    ...term.io,
    write: (text: string) => {
      if (failing) throw new Error("test hook threw");
      term.io.write(text);
    },
  };
  try {
    const outcome = await askList(io, spec);
    process.stdout.write(`result=${JSON.stringify(outcome)}\n`);
  } catch (error) {
    term.restore();
    process.stderr.write(`error: ${(error as Error).message}\n`);
    process.exitCode = 1;
  } finally {
    term.restore();
    process.stdin.removeListener("data", arm);
  }
}
