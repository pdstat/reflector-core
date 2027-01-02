import type { EngineHooks } from "#core/hooks";
import { STEPS_PER_PAUSE } from "#analysis/jsTokens";
import { Pacer } from "#utils/pacer";

/** Where a value sits in JSON text, and the string content in front of it. */
export interface JsonPlace {
  path: string[];
  before: string;
}

interface Level {
  /** The key or index being read; undefined while a key is awaited. */
  key: string | undefined;
  isArray: boolean;
}

// A closed string, one left open at the end of the text, or a structural character.
const JSON_PART = /"[^"\\]*(?:\\.[^"\\]*)*(?:"|\\?$)|[[\]{},:]/gs;
const QUOTE = '"';
const OPEN_ARRAY = "[";
const CLOSE_ARRAY = "]";
const OPEN_OBJECT = "{";
const CLOSE_OBJECT = "}";
const COLON = ":";

function readPart(levels: Level[], part: string, lastString: string): void {
  const level = levels[levels.length - 1];
  if (part === OPEN_ARRAY || part === OPEN_OBJECT) {
    const isArray = part === OPEN_ARRAY;
    levels.push({ key: isArray ? "0" : undefined, isArray });
  } else if (part === CLOSE_ARRAY || part === CLOSE_OBJECT) {
    levels.pop();
  } else if (level) {
    level.key = part === COLON ? lastString : keyAfterComma(level);
  }
}

function keyAfterComma({ key, isArray }: Level): string | undefined {
  return isArray ? String(Number(key) + 1) : undefined;
}

/**
 * The place of a string value in JSON, from the text up to that value. Undefined when the
 * text does not end inside a string value.
 */
export async function jsonPlaceAfter(
  text: string,
  decode: (raw: string) => string,
  hooks: EngineHooks,
): Promise<JsonPlace | undefined> {
  const pacer = new Pacer(hooks);
  const levels: Level[] = [];
  let lastString = "";
  let step = 0;
  for (const match of text.matchAll(JSON_PART)) {
    step += 1;
    if (step % STEPS_PER_PAUSE === 0) {
      await pacer.pause();
    }
    const [part] = match;
    if (!part.startsWith(QUOTE)) {
      readPart(levels, part, lastString);
      continue;
    }
    if (match.index + part.length === text.length && !isClosed(part)) {
      const path = levels.map(({ key }) => key);
      return path.every((key) => key !== undefined)
        ? { path, before: decode(part.slice(1)) }
        : undefined;
    }
    lastString = decode(part.slice(1, -1));
  }
  return undefined;
}

function isClosed(part: string): boolean {
  return /^"[^"\\]*(?:\\.[^"\\]*)*"$/s.test(part);
}
