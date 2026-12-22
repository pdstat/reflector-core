// The globals a QuickJS host supplies, over the functions scripts/check-quickjs.ts puts in the
// VM. Time runs by work done, not by the wall clock, so every run takes the same turns.

declare function hostParseUrl(url: string, base: string | undefined): string;
declare function hostWorkDone(): number;

const MS_PER_WORK_UNIT = 1;
const RANDOM_MULTIPLIER = 48271;
const RANDOM_MODULUS = 2147483647;

interface Timer {
  dueAt: number;
  callback: () => void;
}

const timers = new Map<number, Timer>();
let lastTimerId = 0;
let waitedMs = 0;
let randomState = 1;

function now(): number {
  return waitedMs + hostWorkDone() * MS_PER_WORK_UNIT;
}

function nextRandom(): number {
  randomState = (randomState * RANDOM_MULTIPLIER) % RANDOM_MODULUS;
  return randomState / RANDOM_MODULUS;
}

function setTimer(callback: () => void, delayMs = 0): number {
  lastTimerId++;
  timers.set(lastTimerId, { callback, dueAt: now() + delayMs });
  return lastTimerId;
}

// The earliest timer due; of several due together, the first set.
function nextTimer(): [number, Timer] | undefined {
  let next: [number, Timer] | undefined;
  for (const entry of timers) {
    if (next === undefined || entry[1].dueAt < next[1].dueAt) {
      next = entry;
    }
  }
  return next;
}

/** Runs the next timer, moving the clock on to it; false when none is set. */
export function runNextTimer(): boolean {
  const next = nextTimer();
  if (next === undefined) {
    return false;
  }
  const [timerId, timer] = next;
  timers.delete(timerId);
  waitedMs += Math.max(0, timer.dueAt - now());
  timer.callback();
  return true;
}

// `new` on a function that returns an object gives that object.
function hostUrl(url: string, base?: string): object {
  const parsed = hostParseUrl(url, base);
  if (parsed === "") {
    throw new TypeError(`Invalid URL: ${url}`);
  }
  return JSON.parse(parsed) as object;
}

class HostAbortSignal {
  aborted = false;
  reason: unknown;
  private readonly listeners: Array<() => void> = [];

  addEventListener(_type: "abort", listener: () => void): void {
    this.listeners.push(listener);
  }

  notify(reason: unknown): void {
    if (this.aborted) {
      return;
    }
    this.aborted = true;
    this.reason = reason;
    for (const listener of this.listeners) {
      listener();
    }
  }
}

class HostAbortController {
  readonly signal = new HostAbortSignal();

  abort(reason?: unknown): void {
    this.signal.notify(reason);
  }
}

Object.assign(globalThis, {
  URL: hostUrl,
  AbortController: HostAbortController,
  setTimeout: setTimer,
  clearTimeout: (timerId: number) => timers.delete(timerId),
});
Date.now = now;
Math.random = nextRandom;
