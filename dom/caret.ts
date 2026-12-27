/**
 * Writes the text of the server, and keeps the caret, the selection and the scroll
 * position with their words. It writes nothing if the field shows the text, because a
 * write removes the point of `1.` in a number field.
 */
export function writeText(el: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  const before = el.value;
  if (before === text && !el.validity.badInput) return;
  const { selectionStart: start, selectionEnd: end, selectionDirection: direction, scrollTop, scrollLeft } = el;
  el.value = text;
  // A number or an email field has no selection to read.
  if (start === null || end === null || el !== el.ownerDocument.activeElement) return;
  const to = mapCaret(before, el.value); // the browser can change the text, for example the line ends
  el.setSelectionRange(...(start < end ? to.marked(start, end) : [to(start), to(end)] as const), direction ?? undefined);
  el.scrollTop = scrollTop;
  el.scrollLeft = scrollLeft;
}

const MAX_CELLS = 250_000;

/** Where a place of the text before the change is in the new text, and where marked text is. */
export interface CaretMap {
  (at: number): number;
  marked(start: number, end: number): [start: number, end: number];
}

/**
 * Where each place of the text `before` is in `after`. A place beside a letter that
 * stays goes with this letter, the one before it first. Upper and lower case are the
 * same letter.
 */
export function mapCaret(before: string, after: string): CaretMap {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head++;
  let tail = 0;
  while (
    tail < Math.min(before.length, after.length) - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) tail++;
  const a = before.slice(head, before.length - tail);
  const b = after.slice(head, after.length - tail);
  const isLong = (a.length + 1) * (b.length + 1) > MAX_CELLS;
  let middle: number[] | undefined;
  const to = (at: number): number => {
    if (at <= head) return at;
    const fromEnd = after.length - (before.length - at);
    if (at > before.length - tail) return fromEnd;
    if (isLong) return outOfPair(after, head + nearest(a, b, at - head));
    middle ??= align(a, b);
    const i = at - head;
    // At the edge of the end part: with the letter after it, if the one before it goes.
    if (i === a.length && middle[i] === middle[i - 1]) return fromEnd;
    return outOfPair(after, head + middle[i]);
  };
  /** Where this letter of the old text is. Undefined if it went away. */
  const letter = (at: number): number | undefined => {
    if (at < head) return at;
    if (at >= before.length - tail) return after.length - (before.length - at);
    if (isLong) return undefined;
    middle ??= align(a, b);
    const next = middle[at - head + 1];
    return next > middle[at - head] ? head + next - 1 : undefined;
  };
  /** Marked words that changed stay marked, and all marked text stays all of it. */
  const marked = (start: number, end: number): [number, number] => {
    if (start === 0 && end === before.length) return [0, after.length];
    if (isLong && end > head && start < before.length - tail) return [to(start), Math.max(to(start), to(end))];
    const from = letter(start) ?? to(start);
    const last = letter(end - 1);
    if (last !== undefined) return [from, Math.max(from, last + 1)];
    let next = end;
    while (next < before.length && letter(next) === undefined) next++;
    return [from, Math.max(from, next < before.length ? letter(next)! : after.length)];
  };
  return Object.assign(to, { marked });
}

/** A place between the two halves of an emoji goes behind it. */
function outOfPair(text: string, at: number): number {
  const isHalf = (i: number, from: number) => text.charCodeAt(i) >= from && text.charCodeAt(i) < from + 0x400;
  return at > 0 && isHalf(at - 1, 0xd800) && isHalf(at, 0xdc00) ? at + 1 : at;
}

/** Lower case, if this keeps the number of letters. */
function fold(s: string): string {
  const lower = s.toLowerCase();
  return lower.length === s.length ? lower : s;
}

/** For a long text: the nearest place in b that has the same letters beside it. */
function nearest(a: string, b: string, at: number): number {
  for (const n of [64, 16, 4]) {
    for (const [from, to] of [[at - n, at], [at, at + n]]) {
      if (from < 0 || to > a.length) continue;
      const part = a.slice(from, to);
      const left = b.lastIndexOf(part, from);
      const right = b.indexOf(part, from);
      if (left < 0 && right < 0) continue;
      const found = right < 0 || (left >= 0 && from - left <= right - from) ? left : right;
      return found + at - from;
    }
  }
  return Math.min(at, b.length);
}

/** For each place in a, its place in b: after the last letter before it that stays. */
function align(a: string, b: string): number[] {
  const x = fold(a);
  const y = fold(b);
  if (x === y) return Array.from({ length: a.length + 1 }, (_, i) => i);
  const width = b.length + 1;
  /** How many letters stay from (i, j) on. */
  const same = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      same[i * width + j] =
        x[i] === y[j]
          ? same[(i + 1) * width + j + 1] + 1
          : Math.max(same[(i + 1) * width + j], same[i * width + j + 1]);
    }
  }
  const places = [0];
  for (let i = 0, j = 0; i < a.length; ) {
    if (j < b.length && x[i] === y[j]) places[++i] = ++j;
    else if (j < b.length && same[i * width + j + 1] > same[(i + 1) * width + j]) j++;
    else {
      places[i + 1] = places[i];
      i++;
    }
  }
  return places;
}
