// Raw mode for the keyboard list, and the terminal always restored (setup-paseo-and-npm, design D2;
// spec tui-harness-setup "Terminal restored after the keyboard list").
//
// `openKeyTerminal` turns raw input on and gives a `KeyIo` over the process's streams, or `null`
// when the terminal refuses raw input (no `setRawMode`, or it throws), so the caller falls back to
// the line prompt. One idempotent `restore()` turns raw input off, resets text attributes, shows the
// cursor and releases stdin (its `data` listener removed, paused), so a line reader or the renderer
// can take it next; it is called by the caller's `finally` and by handlers for the process exiting,
// an uncaught exception (restore, report, exit 1), and `SIGTERM` and `SIGHUP` (restore, then the
// signal raised again with its default action). In raw mode Ctrl+C is the byte 3, not `SIGINT`:
// `interrupt()` prints `^C`, restores and exits with status 130, as the cooked prompt's Ctrl+C does.
//
// The keyboard lists are drawn on the alternate screen (keys/list.ts). `enterAltScreen(record)`
// switches to it (`CSI ? 1049 h`); the first thing `restore()` does then is switch back (`CSI ? 1049 l`)
// and write `record()` on the main screen (the prompter's final drawings of the lists), so every way
// out (the caller's `finally`, Ctrl+C, an exception, `SIGTERM`, the process exiting) leaves the
// alternate screen exactly once and a crash never strands the user there. `interrupt()` leaves it
// before printing `^C`, so the `^C` lands on the main screen.
//
// On Windows no resize event is used: the list polls the size on each key (`KeyIo.columns` and
// `KeyIo.rows`).
//
// No OpenTUI here (test/setup/import-graph.test.ts).
import { realClock, type Clock } from "./decode.ts";
import { SHOW_CURSOR, type KeyIo } from "./list.ts";

/** The alternate screen entered (the cursor saved, the screen cleared) and left (the main screen and
 *  the cursor back as they were). */
export const ENTER_ALT_SCREEN = "\x1b[?1049h";
export const LEAVE_ALT_SCREEN = "\x1b[?1049l";

export interface RawInput {
  readonly isTTY?: boolean | undefined;
  setRawMode?(mode: boolean): unknown;
  on(event: "data", listener: (chunk: string | Uint8Array) => void): unknown;
  removeListener(event: "data", listener: (chunk: string | Uint8Array) => void): unknown;
  resume(): unknown;
  pause(): unknown;
}

export interface RawOutput {
  readonly isTTY?: boolean | undefined;
  readonly columns?: number | undefined;
  readonly rows?: number | undefined;
  write(text: string): unknown;
  on?(event: "resize", listener: () => void): unknown;
  removeListener?(event: "resize", listener: () => void): unknown;
}

/** The parts of `process` the handlers use; tests inject a fake. */
export interface ProcessHooks {
  readonly pid: number;
  on(event: string, listener: (...args: never[]) => void): unknown;
  removeListener(event: string, listener: (...args: never[]) => void): unknown;
  exit(code: number): unknown;
  kill(pid: number, signal: NodeJS.Signals): unknown;
}

export interface KeyTerminalOptions {
  readonly stdin?: RawInput;
  readonly stdout?: RawOutput;
  readonly stderr?: { write(text: string): unknown };
  readonly proc?: ProcessHooks;
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly clock?: Clock;
}

export interface KeyTerminal {
  readonly io: KeyIo;
  /** Switches to the alternate screen; `restore()` switches back once and writes `record()` on the
   *  main screen. A second call while there does nothing. */
  enterAltScreen(record: () => string): void;
  /** The alternate screen left (with its record), raw input off, attributes reset, cursor shown,
   *  stdin released, handlers removed. Idempotent. */
  restore(): void;
  /** Ctrl+C: `^C`, restore, exit 130. */
  interrupt(): void;
}

/** Whether `NO_COLOR` asks for no colour (set and not empty, as no-color.org says). */
export function noColorSet(env: Readonly<Record<string, string | undefined>>): boolean {
  const value = env.NO_COLOR;
  return value !== undefined && value !== "";
}

/** Raw input on, or `null` when the terminal refuses it (the line prompt applies then). */
export function openKeyTerminal(options: KeyTerminalOptions = {}): KeyTerminal | null {
  const stdin: RawInput = options.stdin ?? (process.stdin as unknown as RawInput);
  const stdout: RawOutput = options.stdout ?? (process.stdout as unknown as RawOutput);
  const stderr = options.stderr ?? process.stderr;
  const proc: ProcessHooks = options.proc ?? (process as unknown as ProcessHooks);
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (stdin.isTTY !== true || stdout.isTTY !== true || typeof stdin.setRawMode !== "function") return null;
  try {
    stdin.setRawMode(true);
  } catch {
    return null;
  }

  let restored = false;
  let input: ((data: string | Uint8Array) => void) | null = null;
  const onData = (chunk: string | Uint8Array): void => input?.(chunk);
  const resizeListeners = new Set<() => void>();
  const onResize = (): void => {
    for (const listener of [...resizeListeners]) listener();
  };
  const watchResize = platform !== "win32" && typeof stdout.on === "function";

  // The record to write when the alternate screen is left; `null` while on the main screen.
  let altRecord: (() => string) | null = null;
  const leaveAltScreen = (): void => {
    if (altRecord === null) return;
    const record = altRecord;
    altRecord = null;
    stdout.write(LEAVE_ALT_SCREEN);
    try {
      stdout.write(record());
    } catch {
      // The record is a courtesy; leaving the alternate screen is what matters.
    }
  };
  const handlers: [string, (...args: never[]) => void][] = [];
  const restore = (): void => {
    if (restored) return;
    restored = true;
    leaveAltScreen();
    for (const [event, handler] of handlers) proc.removeListener(event, handler);
    stdin.removeListener("data", onData);
    if (watchResize) stdout.removeListener?.("resize", onResize);
    try {
      stdin.setRawMode?.(false);
    } catch {
      // Nothing more can be done for the terminal mode; the cursor and attributes still are.
    }
    stdin.pause();
    stdout.write(`\x1b[0m${SHOW_CURSOR}`);
  };
  const handle = (event: string, handler: (...args: never[]) => void): void => {
    handlers.push([event, handler]);
    proc.on(event, handler);
  };
  handle("exit", () => restore());
  handle("uncaughtException", ((error: unknown) => {
    restore();
    stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    proc.exit(1);
  }) as (...args: never[]) => void);
  const signals: NodeJS.Signals[] = platform === "win32" ? ["SIGTERM"] : ["SIGTERM", "SIGHUP"];
  for (const signal of signals) {
    handle(signal, () => {
      // `restore` removes this handler, so the signal raised again takes its default action.
      restore();
      proc.kill(proc.pid, signal);
    });
  }

  stdin.on("data", onData);
  if (watchResize) stdout.on!("resize", onResize);
  stdin.resume();

  const io: KeyIo = {
    write: (text) => void stdout.write(text),
    columns: () => stdout.columns ?? 80,
    rows: () => stdout.rows ?? 24,
    onInput: (listener) => {
      input = listener;
      return () => {
        if (input === listener) input = null;
      };
    },
    ...(watchResize
      ? {
          onResize: (listener: () => void) => {
            resizeListeners.add(listener);
            return () => void resizeListeners.delete(listener);
          },
        }
      : {}),
    clock: options.clock ?? realClock,
    noColor: noColorSet(env),
  };
  return {
    io,
    enterAltScreen: (record) => {
      if (restored || altRecord !== null) return;
      altRecord = record;
      stdout.write(ENTER_ALT_SCREEN);
    },
    restore,
    interrupt: () => {
      leaveAltScreen();
      stdout.write("^C\r\n");
      restore();
      proc.exit(130);
    },
  };
}
