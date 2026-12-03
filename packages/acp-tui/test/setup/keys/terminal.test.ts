// Raw mode and its restoring (setup-paseo-and-npm, design D2; spec tui-harness-setup "Terminal
// restored after the keyboard list"), with a fake stdin that records every `setRawMode` call and a
// fake process that records handlers, exits and signals.
import { describe, expect, test } from "bun:test";
import { askList } from "../../../src/setup/keys/list.ts";
import { noColorSet, openKeyTerminal, type ProcessHooks, type RawInput, type RawOutput } from "../../../src/setup/keys/terminal.ts";

type Listener = (...args: never[]) => void;

function fakeStdin(options: { raw?: "missing" | "throws" } = {}) {
  const calls: boolean[] = [];
  const data = new Set<(chunk: string | Uint8Array) => void>();
  let paused = true;
  const stdin: RawInput & { send(text: string): void; readonly calls: boolean[]; readonly listeners: number; readonly paused: boolean } = {
    isTTY: true,
    ...(options.raw === "missing"
      ? {}
      : {
          setRawMode: (mode: boolean) => {
            calls.push(mode);
            if (options.raw === "throws") throw new Error("EINVAL");
          },
        }),
    on: (_event, listener) => void data.add(listener),
    removeListener: (_event, listener) => void data.delete(listener),
    resume: () => void (paused = false),
    pause: () => void (paused = true),
    send: (text) => {
      for (const l of [...data]) l(text);
    },
    calls,
    get listeners() {
      return data.size;
    },
    get paused() {
      return paused;
    },
  };
  return stdin;
}

function fakeStdout() {
  let out = "";
  const resize = new Set<() => void>();
  const stdout: RawOutput & { output(): string; readonly resizeListeners: number } = {
    isTTY: true,
    columns: 80,
    write: (text) => void (out += text),
    on: (_event, listener) => void resize.add(listener),
    removeListener: (_event, listener) => void resize.delete(listener),
    output: () => out,
    get resizeListeners() {
      return resize.size;
    },
  };
  return stdout;
}

function fakeProcess() {
  const handlers = new Map<string, Set<Listener>>();
  const exits: number[] = [];
  const kills: string[] = [];
  const proc: ProcessHooks & { emit(event: string, ...args: unknown[]): void; count(event: string): number; exits: number[]; kills: string[] } = {
    pid: 4242,
    on: (event, listener) => {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(listener);
    },
    removeListener: (event, listener) => void handlers.get(event)?.delete(listener),
    exit: (code) => void exits.push(code),
    kill: (pid, signal) => void kills.push(`${pid}:${signal}`),
    emit: (event, ...args) => {
      for (const l of [...(handlers.get(event) ?? [])]) (l as (...a: unknown[]) => void)(...args);
    },
    count: (event) => handlers.get(event)?.size ?? 0,
    exits,
    kills,
  };
  return proc;
}

function open(platform: NodeJS.Platform = "linux", raw?: "missing" | "throws") {
  const stdin = fakeStdin(raw !== undefined ? { raw } : {});
  const stdout = fakeStdout();
  let errors = "";
  const proc = fakeProcess();
  const term = openKeyTerminal({ stdin, stdout, stderr: { write: (t: string) => void (errors += t) }, proc, platform, env: {} });
  return { stdin, stdout, proc, term, errors: () => errors };
}

/** Raw input is off, stdin released and every handler gone. */
function expectRestored(w: ReturnType<typeof open>) {
  expect(w.stdin.calls.at(-1)).toBe(false);
  expect(w.stdin.listeners).toBe(0);
  expect(w.stdin.paused).toBe(true);
  expect(w.stdout.resizeListeners).toBe(0);
  for (const event of ["exit", "uncaughtException", "SIGTERM", "SIGHUP"]) expect(w.proc.count(event)).toBe(0);
  expect(w.stdout.output()).toEndWith("\x1b[0m\x1b[?25h");
}

describe("Terminal restored after the keyboard list", () => {
  test("opening turns raw input on, reads stdin and installs the handlers", () => {
    const w = open();
    expect(w.term).not.toBeNull();
    expect(w.stdin.calls).toEqual([true]);
    expect(w.stdin.listeners).toBe(1);
    expect(w.stdin.paused).toBe(false);
    for (const event of ["exit", "uncaughtException", "SIGTERM", "SIGHUP"]) expect(w.proc.count(event)).toBe(1);
    expect(w.stdout.resizeListeners).toBe(1);
  });

  test("accept: restore from finally turns raw off, shows the cursor and releases stdin; a second restore does nothing", async () => {
    const w = open();
    try {
      const pending = askList(w.term!.io, { kind: "pick", rows: [{ id: "a", name: "a" }] });
      w.stdin.send("\r");
      expect(await pending).toEqual({ kind: "accept", picked: "a" });
    } finally {
      w.term!.restore();
    }
    expectRestored(w);
    const output = w.stdout.output();
    w.term!.restore();
    expect(w.stdin.calls).toEqual([true, false]);
    expect(w.stdout.output()).toBe(output);
  });

  test("Ctrl+C in the keyboard list: ^C, restored, exit 130", async () => {
    const w = open();
    const pending = askList(w.term!.io, { kind: "pick", rows: [{ id: "a", name: "a" }] });
    w.stdin.send("\x03");
    expect(await pending).toEqual({ kind: "interrupt" });
    w.term!.interrupt();
    expect(w.stdout.output()).toContain("^C\r\n\x1b[0m\x1b[?25h");
    expectRestored(w);
    expect(w.proc.exits).toEqual([130]);
  });

  test("Killed while the list is shown: SIGTERM restores, then raises SIGTERM again with the handler gone", () => {
    const w = open();
    w.proc.emit("SIGTERM");
    expectRestored(w);
    expect(w.proc.kills).toEqual(["4242:SIGTERM"]);
  });

  test("SIGHUP restores and raises SIGHUP again", () => {
    const w = open();
    w.proc.emit("SIGHUP");
    expectRestored(w);
    expect(w.proc.kills).toEqual(["4242:SIGHUP"]);
  });

  test("Error while the list is shown: an uncaught exception restores, reports the error and exits 1", () => {
    const w = open();
    w.proc.emit("uncaughtException", new Error("hook threw"));
    expectRestored(w);
    expect(w.errors()).toContain("hook threw");
    expect(w.proc.exits).toEqual([1]);
  });

  test("Error while the list is shown: a thrown hook in the flow is restored by finally", async () => {
    const w = open();
    const failing = { ...w.term!.io, write: () => { throw new Error("hook threw"); } };
    let message = "";
    try {
      await askList(failing, { kind: "pick", rows: [{ id: "a", name: "a" }] });
    } catch (error) {
      message = (error as Error).message;
    } finally {
      w.term!.restore();
    }
    expect(message).toBe("hook threw");
    expectRestored(w);
  });

  test("the process exiting restores", () => {
    const w = open();
    w.proc.emit("exit", 0);
    expectRestored(w);
  });

  test("Raw input refused: no setRawMode, or it throws, gives null", () => {
    expect(open("linux", "missing").term).toBeNull();
    const thrown = open("linux", "throws");
    expect(thrown.term).toBeNull();
    expect(thrown.stdin.listeners).toBe(0);
    expect(thrown.proc.count("exit")).toBe(0);
  });

  test("not a terminal gives null", () => {
    const stdin = fakeStdin();
    const term = openKeyTerminal({ stdin: { ...stdin, isTTY: false }, stdout: fakeStdout(), proc: fakeProcess(), env: {} });
    expect(term).toBeNull();
    expect(stdin.calls).toEqual([]);
  });

  test("on Windows (injected): no resize event and no SIGHUP handler; the list polls the width per key", () => {
    const w = open("win32");
    expect(w.term!.io.onResize).toBeUndefined();
    expect(w.term!.io.columns()).toBe(80);
    expect(w.term!.io.rows!()).toBe(24);
    expect(w.stdout.resizeListeners).toBe(0);
    expect(w.proc.count("SIGHUP")).toBe(0);
    expect(w.proc.count("SIGTERM")).toBe(1);
    w.term!.restore();
    expect(w.stdin.calls).toEqual([true, false]);
  });

  test("resize events reach the list", () => {
    const forwarders: (() => void)[] = [];
    const term = openKeyTerminal({ stdin: fakeStdin(), stdout: { ...fakeStdout(), on: (_e, l) => void forwarders.push(l) }, proc: fakeProcess(), env: {}, platform: "linux" })!;
    let resized = 0;
    term.io.onResize!(() => resized++);
    forwarders[0]!();
    expect(resized).toBe(1);
  });

  test("NO_COLOR set and not empty", () => {
    expect(noColorSet({ NO_COLOR: "1" })).toBe(true);
    expect(noColorSet({ NO_COLOR: "" })).toBe(false);
    expect(noColorSet({})).toBe(false);
  });
});
