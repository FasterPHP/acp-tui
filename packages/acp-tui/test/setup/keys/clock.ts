// A clock the tests advance by hand, for the keyboard list's Esc delay.
import type { Clock } from "../../../src/setup/keys/decode.ts";

export interface ManualClock extends Clock {
  /** Runs every timer due within `ms` from now. */
  advance(ms: number): void;
  readonly pending: number;
}

export function manualClock(): ManualClock {
  let now = 0;
  let next = 1;
  const timers = new Map<number, { at: number; callback: () => void }>();
  return {
    setTimeout: (callback, ms) => {
      const id = next++;
      timers.set(id, { at: now + ms, callback });
      return id;
    },
    clearTimeout: (handle) => void timers.delete(handle as number),
    advance: (ms) => {
      now += ms;
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.callback();
      }
    },
    get pending() {
      return timers.size;
    },
  };
}
