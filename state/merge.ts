import type { RuleDecision, TreeNode } from "../types";

/** The tree after a message, and what the message did to its lists. */
export interface Merged {
  tree: TreeNode;
  /** False when the message has only values that the page has already. */
  changed: boolean;
  /** Each list that operations changed, by its new node. */
  lists: Map<object, ListChange>;
}

export interface ListChange {
  old: any;
  /** For each row its place in the old list, or -1 for a new row. */
  from: number[];
  /** The path of its slot, as in the rules. */
  at: string;
}

/** The rules that decided, by the lists u and v of core's inspect/stages.json. */
export interface MergeRules {
  u: RuleDecision[];
  v: RuleDecision[];
}

interface Said {
  lists: Merged["lists"];
  rules?: MergeRules;
}

function say({ rules }: Said, list: "u" | "v", rule: string, at: string): void {
  rules?.[list].push({ rule, at: at || "Page", applied: true, because: "" });
}

const LIST_RULES: Record<string, string> = { r: "v1", u: "v2", i: "v3", a: "v3", p: "v3", o: "v4" };

/** A change that does not fit the tree of the page. `at` is the path of its slot. */
export class Misfit extends Error {
  constructor(
    readonly at: string,
    readonly problem: string,
    /** The operation, or empty. */
    public op = ""
  ) {
    super(`at ${at || "Page"}: ${problem}`);
  }
}

/**
 * Merge: the tree of the page and a message give the new tree. It changes neither
 * of them. The new tree shares each part that stays the same. The server does the
 * same in internal/send/apply.go :: Apply, and testdata/misfits.json has the
 * messages that both refuse. It puts the rules that decided into rules.
 */
export function merge(tree: TreeNode, message: TreeNode, rules?: MergeRules): Merged {
  const said: Said = { lists: new Map(), rules };
  const next = mergeValue(tree, message, "", said);
  return { tree: next, changed: next !== tree, lists: said.lists };
}

/** Whether a node is a list: it has rows, and the HTML of a row. */
export function isList(node: any): boolean {
  return isNode(node) && Array.isArray(node.d) && Array.isArray(node.s);
}

function isNode(value: any): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeValue(old: any, change: any, at: string, said: Said): any {
  if (Array.isArray(change)) {
    say(said, "u", "u1", at);
    return mergeList(old, change, at, said);
  }
  if (!isNode(change) || change.s || change.d) {
    say(said, "u", isNode(change) ? "u3" : "u2", at);
    return inFull(old, change, at);
  }
  if (at) say(said, "u", "u4", at);
  let next = old;
  for (const slot in change) {
    if (!isNode(old) || old.d) throw new Misfit(at, "the message changes a part that the browser does not have");
    if (!(slot in old)) {
      throw new Misfit(at, `the message changes the slot ${slot}, which the browser does not have`);
    }
    const value = mergeValue(old[slot], change[slot], at ? `${at}.${slot}` : slot, said);
    if (value === old[slot]) continue;
    if (next === old) next = { ...old };
    next[slot] = value;
  }
  return next;
}

/** A text, or a part with its HTML. It is the old value when they are equal. */
function inFull(old: any, value: any, at: string): any {
  if (Array.isArray(value)) {
    throw new Misfit(at, "the message has changes of a list in a part that comes in full");
  }
  if (!isNode(value)) return value;
  const was = isNode(old) ? old : {};
  let same = was === old && Object.keys(was).length === Object.keys(value).length;
  for (const key in value) {
    if (key === "s") same = same && sameTexts(was.s, value.s);
    else if (key === "m") same = same && was.m?.idKey === value.m?.idKey;
    else if (key === "d") {
      same = same && was.d?.length === value.d.length;
      value.d.forEach((row: any, i: number) => {
        if (inFull(was.d?.[i], row, at) !== was.d?.[i]) same = false;
      });
    } else if (inFull(was[key], value[key], at) !== was[key]) same = false;
  }
  return same ? old : value;
}

function sameTexts(a: any, b: string[]): boolean {
  return a === b || (Array.isArray(a) && a.length === b.length && a.every((text, i) => text === b[i]));
}

/**
 * The key of a row, or undefined if it has none. It is the text as the server
 * wrote it in the HTML (a&amp;b), as in the operations. The page has the decoded
 * key (a&b): see `decodeKey`.
 */
export function rowKey(row: any, idKey?: string): string | undefined {
  if (!isNode(row)) return undefined;
  if (row._k !== undefined) return String(row._k);
  if (idKey === "_k") return ""; // the server leaves out an empty key
  return idKey && row[idKey] !== undefined ? String(row[idKey]) : undefined;
}

/** A removed row stays as a gap, so many operations do not move the rows each time. */
const GAP = {};

/** More lookups than this make a map of the keys first. */
const FEW = 4;

/** Finds the first row with a key, or gives -1. Rows can become gaps, but not move. */
function finder(rows: any[], idKey?: string): (key: string) => number {
  let places: Map<string | undefined, number> | undefined;
  let lookups = 0;
  return (key) => {
    if (++lookups <= FEW) return rows.findIndex((row) => row !== GAP && rowKey(row, idKey) === key);
    // After a row goes, a second row can have its key.
    if (!places || rows[places.get(key)!] === GAP) {
      places = new Map();
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i] !== GAP) places.set(rowKey(rows[i], idKey), i);
    }
    return places.get(key) ?? -1;
  };
}

function mergeList(old: any, ops: any[], at: string, said: Said): any {
  if (!isList(old)) throw new Misfit(at, "the message changes a list that the browser does not have");
  if (ops.length === 0) return old;
  const next = { ...old };
  let rows: any[] = old.d.slice();
  let from: number[] = rows.map((_, i) => i);
  let gaps = 0;
  let find = finder(rows, old.m?.idKey);

  const place = (op: string, key: any): number => {
    const i = find(key);
    if (i < 0) {
      throw new Misfit(at, `the operation "${op}" names the row "${key}", which the browser does not have`);
    }
    return i;
  };
  const set = (newRows: any[], newFrom: number[]): void => {
    [rows, from] = [newRows, newFrom];
    find = finder(rows, next.m?.idKey);
  };
  const closeGaps = (): void => {
    if (gaps === 0) return;
    if (gaps > FEW) {
      from = from.filter((_, i) => rows[i] !== GAP);
      rows = rows.filter((row) => row !== GAP);
    }
    // The first update of a page runs before the browser optimizes a loop of ours.
    for (let i = rows.indexOf(GAP); i >= 0; i = rows.indexOf(GAP, i)) {
      rows.splice(i, 1);
      from.splice(i, 1);
    }
    gaps = 0;
    set(rows, from);
  };

  const apply = ([op, value, more, meta]: any[]): void => {
    switch (op) {
      case "r":
        rows[place(op, value)] = GAP;
        gaps++;
        break;
      case "u": {
        const i = place(op, value);
        if (!isNode(more)) throw new Misfit(at, `the operation "${op}" has no row`);
        rows[i] = mergeValue(rows[i], more, `${at}[${JSON.stringify(value)}]`, said);
        break;
      }
      case "i": {
        if (!isNode(more)) throw new Misfit(at, `the operation "${op}" has no row`);
        inFull(undefined, more, at);
        const i = place(op, value) + 1;
        rows.splice(i, 0, more);
        from.splice(i, 0, -1);
        set(rows, from);
        break;
      }
      case "a":
      case "p":
        if (!Array.isArray(value)) throw new Misfit(at, `the operation "${op}" has no rows`);
        if (more) next.s = more;
        if (meta) next.m = meta;
        for (const row of value) inFull(undefined, row, at);
        if (op === "a") set(rows.concat(value), from.concat(value.map(() => -1)));
        else set(value.concat(rows), value.map(() => -1).concat(from));
        break;
      case "o": {
        closeGaps();
        if (value?.length !== rows.length) {
          throw new Misfit(at, `the new order has ${value?.length} rows, and the list has ${rows.length}`);
        }
        const left = new Map(rows.map((row, i) => [rowKey(row, next.m?.idKey), i]));
        const order = value.map((key: string) => {
          const i = left.get(key);
          if (i === undefined) {
            throw new Misfit(at, `the new order has the row "${key}", which the browser does not have`);
          }
          left.delete(key);
          return i;
        });
        set(order.map((i: number) => rows[i]), order.map((i: number) => from[i]));
        break;
      }
      default:
        throw new Misfit(at, `there is no operation "${op}"`);
    }
  };
  for (const op of ops) {
    if (!(op?.length > 1)) throw new Misfit(at, "the message has an operation without a value");
    try {
      apply(op);
      if (said.rules) say(said, "v", LIST_RULES[op[0]], "rui".includes(op[0]) ? `${at}[${JSON.stringify(op[1])}]` : at);
    } catch (err) {
      if (err instanceof Misfit) err.op ||= String(op[0]);
      throw err;
    }
  }
  closeGaps();
  next.d = rows;
  said.lists.set(next, { old, from, at: at || "Page" });
  return next;
}
