// A `KeyIo` over a headless xterm, for the keyboard list's tests: what the list writes is drawn on
// the emulator, keys are fed as raw bytes, and the screen is read back.
import { Terminal as XTerm } from "@xterm/headless";
import type { KeyIo } from "../../../src/setup/keys/list.ts";
import { ENTER_ALT_SCREEN, LEAVE_ALT_SCREEN, type KeyTerminal } from "../../../src/setup/keys/terminal.ts";
import { manualClock, type ManualClock } from "./clock.ts";

export interface Screen {
  readonly io: KeyIo;
  readonly term: XTerm;
  readonly clock: ManualClock;
  /** Everything written, as written. */
  output(): string;
  /** Sends raw key bytes, then waits for the emulator to draw what the list wrote. */
  keys(...data: string[]): Promise<void>;
  /** Waits for the emulator to draw everything written so far. */
  flush(): Promise<void>;
  /** The buffer's lines (scrollback and screen), right-trimmed, trailing empty lines dropped. */
  lines(): string[];
  /** Resizes the emulator (the height kept unless given); with `notify`, fires the resize event. */
  resize(cols: number, notify?: boolean, rows?: number): Promise<void>;
  /** Whether the cursor is shown (the last of `CSI ? 25 h` and `CSI ? 25 l`). */
  cursorShown(): boolean;
}

export const KEY = {
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  home: "\x1b[H",
  end: "\x1b[F",
  enter: "\r",
  esc: "\x1b",
  space: " ",
  ctrlC: "\x03",
  ctrlD: "\x04",
} as const;

export function screen(options: { cols?: number; rows?: number; noColor?: boolean; prefill?: string; resizeEvents?: boolean } = {}): Screen {
  const term = new XTerm({ cols: options.cols ?? 80, rows: options.rows ?? 24, scrollback: 1000, allowProposedApi: true });
  const clock = manualClock();
  let out = "";
  let input: ((data: string | Uint8Array) => void) | null = null;
  const resizers = new Set<() => void>();
  let pending: Promise<void> = Promise.resolve();
  const write = (text: string) => {
    out += text;
    pending = pending.then(() => new Promise<void>((r) => term.write(text, r)));
  };
  if (options.prefill !== undefined) write(options.prefill);
  const io: KeyIo = {
    write,
    columns: () => term.cols,
    rows: () => term.rows,
    onInput: (listener) => {
      input = listener;
      return () => {
        if (input === listener) input = null;
      };
    },
    ...(options.resizeEvents === false
      ? {}
      : {
          onResize: (listener: () => void) => {
            resizers.add(listener);
            return () => void resizers.delete(listener);
          },
        }),
    clock,
    noColor: options.noColor === true,
  };
  const flush = async () => {
    // A write may queue another (the list answers a key synchronously), so wait until none is left.
    let last: Promise<void>;
    do {
      last = pending;
      await last;
    } while (last !== pending);
  };
  return {
    io,
    term,
    clock,
    output: () => out,
    flush,
    keys: async (...data) => {
      for (const d of data) input?.(d);
      await flush();
    },
    lines: () => {
      const buffer = term.buffer.active;
      const lines: string[] = [];
      for (let y = 0; y < buffer.length; y++) lines.push(buffer.getLine(y)?.translateToString(true) ?? "");
      while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
      return lines;
    },
    resize: async (cols, notify = true, rows) => {
      await flush();
      term.resize(cols, rows ?? term.rows);
      if (notify) for (const r of [...resizers]) r();
      await flush();
    },
    cursorShown: () => {
      const hide = out.lastIndexOf("\x1b[?25l");
      const show = out.lastIndexOf("\x1b[?25h");
      return show > hide;
    },
  };
}

/** What a fake raw terminal has done: how often it was opened, restored and interrupted, and how
 *  often it entered and left the alternate screen. */
export interface KeyRecord {
  opened: number;
  restored: number;
  interrupted: number;
  entered: number;
  left: number;
}

/**
 * A raw terminal over `s`, as `openKeyTerminal` gives one: `enterAltScreen` writes `CSI ? 1049 h`, and
 * the first `restore()` (or `interrupt()`) after it writes `CSI ? 1049 l` and the record, once. The
 * headless xterm keeps both screens, so `s.lines()` reads the alternate one while a list is live and
 * the main one after.
 */
export function fakeKeys(s: Screen): { open: () => KeyTerminal; record: KeyRecord } {
  const record: KeyRecord = { opened: 0, restored: 0, interrupted: 0, entered: 0, left: 0 };
  const open = (): KeyTerminal => {
    record.opened++;
    let alt: (() => string) | null = null;
    let restored = false;
    const leave = () => {
      if (alt === null) return;
      const text = alt();
      alt = null;
      record.left++;
      s.io.write(LEAVE_ALT_SCREEN + text);
    };
    return {
      io: s.io,
      enterAltScreen: (r) => {
        if (restored || alt !== null) return;
        alt = r;
        record.entered++;
        s.io.write(ENTER_ALT_SCREEN);
      },
      restore: () => {
        record.restored++;
        if (restored) return;
        restored = true;
        leave();
      },
      interrupt: () => {
        record.interrupted++;
        leave();
        s.io.write("^C\r\n");
      },
    };
  };
  return { open, record };
}
