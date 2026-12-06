// Key decoding for the keyboard list (setup-paseo-and-npm, design D1). The byte sequences are the
// standard forms xterm-style terminals send in normal and application cursor mode, which JediTerm
// (PhpStorm) and Windows Terminal send too; the Phase 0 and 1a notes record no arrow, Home or End
// captures, so captures from those terminals are left to the IDE checks.
import { describe, expect, test } from "bun:test";
import { ESC_DELAY_MS, KeyDecoder, type Key } from "../../../src/setup/keys/decode.ts";
import { manualClock } from "./clock.ts";

function decoder() {
  const keys: string[] = [];
  const clock = manualClock();
  const d = new KeyDecoder((key: Key) => keys.push(key.kind === "digit" ? `digit${key.digit}` : key.kind), { clock });
  return { d, keys, clock };
}

function decode(...reads: (string | Uint8Array)[]): string[] {
  const { d, keys, clock } = decoder();
  for (const r of reads) d.feed(r);
  clock.advance(ESC_DELAY_MS);
  return keys;
}

describe("arrows, Home and End", () => {
  test("CSI arrows (normal cursor mode: xterm, JediTerm, Windows Terminal)", () => {
    expect(decode("\x1b[A\x1b[B\x1b[C\x1b[D")).toEqual(["up", "down", "right", "left"]);
  });

  test("SS3 arrows (application cursor mode)", () => {
    expect(decode("\x1bOA\x1bOB\x1bOC\x1bOD")).toEqual(["up", "down", "right", "left"]);
  });

  test("Home and End in every form: CSI H and F, SS3 H and F, VT220 1~ and 4~, rxvt 7~ and 8~", () => {
    expect(decode("\x1b[H\x1b[F\x1bOH\x1bOF\x1b[1~\x1b[4~\x1b[7~\x1b[8~")).toEqual(["home", "end", "home", "end", "home", "end", "home", "end"]);
  });

  test("modified arrows count as the arrow and leak no digit", () => {
    expect(decode("\x1b[1;5A\x1b[1;2B")).toEqual(["up", "down"]);
  });

  test("sequences the list does not use are consumed whole: Delete, PageUp, F5, focus reports, kitty keys", () => {
    expect(decode("\x1b[3~\x1b[5~\x1b[15~\x1b[I\x1b[O\x1b[13;2u\x1bOP")).toEqual([]);
  });

  test("OSC and DCS strings (terminal replies) are consumed whole", () => {
    expect(decode("\x1b]11;rgb:0000/0000/0000\x07\x1bP1$r0m\x1b\\2")).toEqual(["digit2"]);
  });

  test("X10 mouse reports are consumed whole", () => {
    expect(decode("\x1b[M !!3")).toEqual(["digit3"]);
  });

  test("bytes as Uint8Array decode the same", () => {
    expect(decode(new TextEncoder().encode("\x1b[B \r"))).toEqual(["down", "space", "enter"]);
  });
});

describe("split reads", () => {
  test("a CSI arrow split after ESC, after ESC [ and inside parameters", () => {
    expect(decode("\x1b", "[A")).toEqual(["up"]);
    expect(decode("\x1b[", "B")).toEqual(["down"]);
    expect(decode("\x1b[1;", "5C")).toEqual(["right"]);
    expect(decode("\x1bO", "D")).toEqual(["left"]);
  });

  test("a split sequence within the Esc delay is not an Esc", () => {
    const { d, keys, clock } = decoder();
    d.feed("\x1b");
    clock.advance(ESC_DELAY_MS - 1);
    d.feed("[A");
    clock.advance(ESC_DELAY_MS);
    expect(keys).toEqual(["up"]);
  });

  test("an OSC reply split across reads", () => {
    expect(decode("\x1b]11;rgb:00", "00/0000\x1b", "\\1")).toEqual(["digit1"]);
  });

  test("a UTF-8 character split across reads is ignored, the keys after it kept", () => {
    const bytes = new TextEncoder().encode("é1");
    expect(decode(bytes.slice(0, 1), bytes.slice(1))).toEqual(["digit1"]);
  });
});

describe("Esc", () => {
  test("a lone ESC is the Esc key once 50 ms pass with nothing following", () => {
    const { d, keys, clock } = decoder();
    d.feed("\x1b");
    clock.advance(ESC_DELAY_MS - 1);
    expect(keys).toEqual([]);
    clock.advance(1);
    expect(keys).toEqual(["escape"]);
    expect(clock.pending).toBe(0);
  });

  test("ESC and another key is Alt and that key, ignored", () => {
    expect(decode("\x1bq\x1b1\x1b\r")).toEqual([]);
  });

  test("ESC ESC: the first is an Esc", () => {
    expect(decode("\x1b\x1b[A")).toEqual(["escape", "up"]);
  });

  test("an unfinished sequence with nothing following is dropped, not an Esc", () => {
    expect(decode("\x1b[1;")).toEqual([]);
  });

  test("dispose cancels the wait", () => {
    const { d, keys, clock } = decoder();
    d.feed("\x1b");
    d.dispose();
    clock.advance(ESC_DELAY_MS);
    expect(keys).toEqual([]);
  });
});

describe("ordinary keys", () => {
  test("Enter as CR or LF; a CR LF pair is one Enter", () => {
    expect(decode("\r")).toEqual(["enter"]);
    expect(decode("\n")).toEqual(["enter"]);
    expect(decode("\r\n")).toEqual(["enter"]);
    expect(decode("\r", "\n")).toEqual(["enter"]);
    expect(decode("\r\r")).toEqual(["enter", "enter"]);
  });

  test("Space, digits 1 to 9, q, k, j and r; 0 and other letters ignored", () => {
    expect(decode(" 1590qkjrxQKR")).toEqual(["space", "digit1", "digit5", "digit9", "q", "k", "j", "r"]);
  });

  test("Ctrl+C is interrupt, Ctrl+D eof, Ctrl+Z ignored", () => {
    expect(decode("\x03\x04\x1a")).toEqual(["interrupt", "eof"]);
  });

  test("a bracketed paste is dropped whole, also when split", () => {
    expect(decode("\x1b[200~1 2 q\x1b[201~3")).toEqual(["digit3"]);
    expect(decode("\x1b[200~1 2", " q\x1b[2", "01~4")).toEqual(["digit4"]);
  });
});
