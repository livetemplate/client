import { controlKey } from "../utils/control-key";
import type { NodeKeys } from "../utils/node-key";
import {
  findAll,
  firstElementOf,
  getAttribute,
  isEqual,
  nameOf,
  namespaceOf,
} from "../utils/read-node";

const LOOKS = ["id", "name", "class", "type", "href"];

/** More comparisons than this take too long: then only keys and the order decide. */
const MOST = 1e6;

/** An element that the old tree says the page has, or for a static part, the new one. */
export interface Wanted {
  name: string;
  key: string | undefined;
  /** What it looks like, if that is known. */
  el: Element | undefined;
}

/** Answers which elements can be the same one. */
export class Pairing {
  constructor(private readonly keys: NodeKeys) {}

  /** The key of an element among its siblings. The name of a field is one too. */
  keyOf(el: Element): string | undefined {
    return this.keys.of(el) ?? this.controlOf(el);
  }

  /** The key of a field, which comes from its name, if it has no other key. */
  controlOf(el: Element): string | undefined {
    const name = nameOf(el);
    if (name !== "INPUT" && name !== "TEXTAREA") return undefined;
    return this.keys.of(el) === undefined ? controlKey(el, this.keys) : undefined;
  }

  /** The selector for what can have a key. */
  get keyed(): string {
    return `${this.keys.selector},input[name],textarea[name]`;
  }

  alike(live: Element, to: Element): boolean {
    return (
      nameOf(live) === nameOf(to) &&
      namespaceOf(live) === namespaceOf(to) &&
      this.keyOf(live) === this.keyOf(to)
    );
  }

  wanted(el: Element): Wanted {
    return { name: nameOf(el), key: this.keyOf(el), el };
  }

  /**
   * Pairs the elements of one slot: those that stay at the start and at the end, and the
   * others by key, by the first key in them, by their look, and then by their name.
   * `match` answers if the two are a pair now.
   */
  inSlot(live: Element[], to: Element[], match: (live: Element, to: Element) => boolean): void {
    const stays = (a: Element, b: Element): boolean => (this.keyOf(a) !== undefined || isEqual(a, b)) && match(a, b);
    let start = 0;
    let [end, liveEnd] = [to.length, live.length];
    while (start < end && start < liveEnd && stays(live[start], to[start])) start++;
    while (start < end && start < liveEnd && stays(live[liveEnd - 1], to[end - 1])) [end, liveEnd] = [end - 1, liveEnd - 1];
    live = live.slice(start, liveEnd);
    let left = to.slice(start, end);
    if (live.length === 0 || left.length === 0) return;
    const by = (what: (el: Element) => string | undefined): void => {
      const places = new Map<string, Element[]>();
      for (const el of live) {
        const k = what(el);
        if (k !== undefined) push(places, k, el);
      }
      left = left.filter((el) => {
        const k = what(el);
        const same = k === undefined ? undefined : places.get(k);
        while (same?.length) if (match(same.shift()!, el)) return false;
        return true;
      });
    };
    if (live.length > 1 || left.length > 1) {
      by((el) => this.tagged(el, this.keyOf(el)));
      by((el) => {
        const first = firstElementOf(el) && findAll(el, this.keyed)[0];
        return first ? this.tagged(el, this.keyOf(first)) : undefined;
      });
      by(look);
    }
    by(nameOf);
  }

  private tagged(el: Element, key: string | undefined): string | undefined {
    return key === undefined ? undefined : `${nameOf(el)} ${key}`;
  }

  /**
   * The page has other elements than the old tree says, because a script added, removed
   * or wrapped some. Gives for each wanted element the most likely one in the page: the
   * longest common sequence, in which a key counts more than a look.
   */
  align(wanted: Wanted[], live: Element[]): (Element | undefined)[] {
    const found = new Array<Element | undefined>(wanted.length).fill(undefined);
    const keys = live.map((el) => this.keyOf(el));
    const looks = new Map<Element, string | undefined>();
    const lookOf = (el: Element): string | undefined => {
      if (!looks.has(el)) looks.set(el, look(el));
      return looks.get(el);
    };
    const score = (w: Wanted, j: number): number => {
      const el = live[j];
      if (w.key !== keys[j] || w.name !== nameOf(el)) return 0;
      if (w.key !== undefined) return 8;
      if (!w.el) return 1;
      if (namespaceOf(w.el) !== namespaceOf(el)) return 0;
      if (isEqual(w.el, el)) return 8;
      const [a, b] = [lookOf(w.el), lookOf(el)];
      if (a !== b) return 1;
      return a === undefined ? 2 : 6;
    };

    let start = 0;
    let end = wanted.length;
    let liveEnd = live.length;
    while (start < end && start < liveEnd && score(wanted[start], start) > 2) {
      found[start] = live[start];
      start++;
    }
    while (end > start && liveEnd > start && score(wanted[end - 1], liveEnd - 1) > 2) {
      found[--end] = live[--liveEnd];
    }
    const n = end - start;
    const m = liveEnd - start;
    const left = new Map<number, Element>();
    for (let j = start; j < liveEnd; j++) left.set(j, live[j]);
    const rest = wanted.slice(start, end).map(({ key }) => key);
    const keysTell = !rest.includes(undefined) && new Set(rest).size === n;
    if (!keysTell && n > 0 && m > 0 && n * m <= MOST) {
      const width = m + 1;
      const best = new Int32Array((n + 1) * width);
      const scores = new Int8Array(n * m);
      for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
          const here = (scores[i * m + j] = score(wanted[start + i], start + j));
          best[i * width + j] = Math.max(
            best[(i + 1) * width + j],
            best[i * width + j + 1],
            here && here + best[(i + 1) * width + j + 1]
          );
        }
      }
      for (let i = 0, j = 0; i < n && j < m; ) {
        const here = scores[i * m + j];
        if (here && best[i * width + j] === here + best[(i + 1) * width + j + 1]) {
          found[start + i] = live[start + j];
          left.delete(start + j);
          i++;
          j++;
        } else if (best[i * width + j] === best[(i + 1) * width + j]) i++;
        else j++;
      }
    }

    // What has its own key, what a script moved, and what is too long for the table.
    const places = new Map<string, number[]>();
    left.forEach((el, j) => {
      if (keys[j] === undefined && n * m <= MOST) return;
      push(places, `${nameOf(el)} ${keys[j] ?? ""}`, j);
    });
    for (let i = start; places.size > 0 && i < end; i++) {
      if (found[i]) continue;
      const j = places.get(`${wanted[i].name} ${wanted[i].key ?? ""}`)?.shift();
      if (j !== undefined) found[i] = live[j];
    }
    return found;
  }
}

/** What an element looks like, or undefined when nothing tells it from others. */
function look(el: Element): string | undefined {
  const values = LOOKS.map((name) => getAttribute(el, name) ?? "");
  return values.some(Boolean) ? [nameOf(el), ...values].join("|") : undefined;
}

/**
 * The elements that need no move: of all sequences that are in order already, the one
 * with the highest sum of weights. `order` has the place now of each element, in the
 * order that it must get. Gives indexes of `order`.
 */
export function heaviestRun(order: number[], weight: (i: number) => number): Set<number> {
  // For each place, the best sequence that ends at it or before it (a Fenwick tree).
  const places = [...order].sort((a, b) => a - b);
  const rank = new Map(places.map((place, i) => [place, i + 1]));
  const best = new Int32Array(order.length + 1).fill(-1);
  const sum = new Float64Array(order.length);
  const before = new Int32Array(order.length).fill(-1);
  let last = -1;
  order.forEach((place, i) => {
    for (let r = rank.get(place)! - 1; r > 0; r -= r & -r) {
      if (best[r] >= 0 && (before[i] < 0 || sum[best[r]] > sum[before[i]])) before[i] = best[r];
    }
    sum[i] = weight(i) + (before[i] < 0 ? 0 : sum[before[i]]);
    if (last < 0 || sum[i] > sum[last]) last = i;
    for (let r = rank.get(place)!; r < best.length; r += r & -r) {
      if (best[r] < 0 || sum[i] > sum[best[r]]) best[r] = i;
    }
  });
  const run = new Set<number>();
  for (let i = last; i >= 0; i = before[i]) run.add(i);
  return run;
}

/** Adds a value to the list of a key. */
export function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const values = map.get(key);
  if (values) values.push(value);
  else map.set(key, [value]);
}
