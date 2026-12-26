import type { TreeNode } from "../types";
import { countControlKeys } from "../utils/control-key";
import { decodeKey } from "../utils/decode-key";
import {
  cloneOf,
  contains,
  documentOf,
  elementsIn,
  findAll,
  findFrom,
  firstElementOf,
  firstOf,
  htmlOf,
  insertBefore,
  isElement,
  isEqual,
  matches,
  nameOf,
  namespaceOf,
  nextOf,
  nodesIn,
  parentOf,
  parseIn,
  removeNode,
  shadowOf,
  textOf,
  typeOf,
} from "../utils/read-node";
import { takeMarks, type Marks, type Part, type RowsPart } from "./marks";
import { rowKey } from "./merge";
import type { PageMemory } from "./page-memory";
import { Pairing, type Wanted } from "./pairing";
import type { PatchHooks } from "./patch";
import { fullHTML, type Rendered, type RowPlan } from "./render";

/** The page does not fit the marks. Thrown before the first hook and the first change. */
export class NeedsAllRows extends Error {}

/** Elements that the rule for the user owns, so an equal one can still need a write. */
export const FIELDS = "input,textarea,select,details,dialog,[popover]";
/** They hold nothing of the user, and the browser changes the choice of two selects when one of them moves. */
const CHOICES = new Set(["OPTION", "OPTGROUP"]);
/** Elements that need a look although they are equal. `isEqualNode` does not compare what is in a <template>. */
export const LOOK_INSIDE = `${FIELDS},template`;

/**
 * What one update asks the page before it changes. All Plans of the update share it, so
 * a list in which each row changes does not ask for each row.
 */
export class PageBefore {
  /** The elements that did not take their last update. */
  readonly refused: Set<Element>;
  /** The elements with one of them in it. */
  readonly stale: Set<Node>;
  /** The elements with something in them that the client owns. */
  readonly owned: Set<Node>;
  /** The element with the focus, and those around it. */
  readonly focused: Set<Node>;

  constructor(
    root: Element,
    readonly hooks: PatchHooks,
    readonly memory: PageMemory
  ) {
    this.refused = new Set(memory.refusedIn(root));
    this.stale = pathsTo(this.refused, root);
    this.owned = pathsTo(hooks.owned(root), root);
    const { activeElement } = documentOf(root);
    this.focused = pathsTo(activeElement && contains(root, activeElement) ? [activeElement] : [], root);
  }

  /** Whether an equal element can still need a write. */
  needsALook(live: Node): boolean {
    return this.stale.has(live) || this.owned.has(live);
  }

  /** Whether the content of an element can be older than the old tree. */
  isUnsure(el: Element): boolean {
    if (this.refused.size === 0) return false;
    for (let n: Node | null = el; n; n = parentOf(n)) if (this.refused.has(n as Element)) return true;
    return false;
  }
}

/** An element of the page and its new HTML. */
export interface ElementPlan {
  live: Element;
  to: Element;
  refused: boolean;
  /** Something differs, so the attributes are written. */
  differs: boolean;
  field: boolean;
  inside?: ChildrenPlan;
  /** The content is replaced as a whole. */
  content?: (() => void) | null;
}

/** What comes at one place: one element, or a run of rows that stay as they are. */
export interface Place {
  /** The texts and comments before it. */
  texts: ChildNode[];
  to?: Element;
  live?: Element;
  run?: Element[];
  /** For a row: its list and its number there. */
  row?: RowsPart;
}

export interface ChildrenPlan {
  live: Element;
  to: Element;
  /** The page has the elements that the old tree says, in this order. */
  fits: boolean;
  /** Texts that change, when the elements stay. */
  texts: [ChildNode, string | null][];
  /** All that comes in the element, when an element comes, goes or moves. */
  places?: Place[];
  /** The texts after the last place. */
  end: ChildNode[];
  gone: Element[];
  plans: ElementPlan[];
}

/** An element that went and came at another place. */
interface Adoption {
  live: Element;
  to: Element;
  plan?: ElementPlan;
  /**
   * Holds the place of the element in a new part. The element of the new HTML is never in
   * the page: a ticked radio button would untick the one that the user ticked.
   */
  seat?: Text;
}

/** A part of the parent, with all rows of one list together. */
type Unit =
  /** `els` are the elements that the page should have for it. */
  | { kind: "static"; to: Element[]; els: Element[]; count: number }
  | { kind: "slot"; to: Element[]; els: Element[]; count: number }
  | { kind: "list"; list: number; rows: RowsPart[]; count: number };

/** The rows of a list that are known, by the number of the list. */
type KnownRows = Map<number, (Element | undefined)[] | undefined>;

interface Fit {
  /** The elements of the page, by unit. */
  before: Element[][];
  /** The key of a row says which one it is, because no other element has it. */
  keysTell: boolean;
}

interface Pairs {
  pairs: Map<Element, Element>;
  /** The rows of the page, by the empty row that stands for them. */
  runs: Map<Element, Element[]>;
  /** The elements of the page that have a partner. */
  used: Set<Element>;
}

/**
 * The plan of one patch. It says which element of the page each element of the new
 * HTML is, and asks the page about them. It writes only on the new HTML.
 */
export class Plan {
  readonly pairing: Pairing;
  readonly lists: RowPlan[];
  private readonly slots: string[];
  private readonly memory: PageMemory;
  readonly marks: Marks | undefined;
  /** The elements of the new HTML with a part in them that has a mark. */
  private readonly marked = new Set<Node>();
  /** Those with an empty row in them, so they do not have all of the new HTML. */
  private readonly open = new Set<Node>();
  /** Those with something in them that `isEqualNode` does not answer. */
  private readonly looks = new Set<Node>();
  private readonly hasShadows: boolean;
  /** The open <details> of the new HTML that are in a group. */
  readonly opened: Element[] = [];

  /** The tops that have no partner in their parent. */
  private readonly gone = new Set<Element>();
  private readonly fresh = new Set<Element>();
  /** By the element of the new HTML that it replaces. */
  readonly adopted = new Map<Element, Adoption>();
  private readonly adoptedLive = new Set<Element>();
  /** The adopted elements and those around them, old and new. Two of them are never equal. */
  private readonly crossed = new Set<Node>();
  readonly adoptedIn = new Map<Element, Adoption[]>();
  readonly listsIn = new Map<Element, Element[]>();
  private readonly visited = new Set<Element>();

  /** How often the page or the new HTML has the key of a field. */
  private fields: Map<string, number> | undefined;
  private readonly parsed = new Map<string, Element[]>();
  /** By the HTML of the rows. The parser can leave out a row, so by the name of the parent too. */
  private readonly spaces = new Map<string[], Map<string, ChildNode[]>>();

  constructor(
    private readonly live: Element,
    private readonly to: Element,
    private readonly page: PageBefore,
    rendered?: Rendered
  ) {
    const { memory } = page;
    this.memory = memory;
    this.pairing = new Pairing(memory.keys);
    this.lists = rendered?.lists ?? [];
    this.slots = rendered?.slots ?? [];
    if (rendered && rendered.marks + rendered.lists.length > 0) {
      this.marks = takeMarks(to, rendered);
      if (this.marks.lost) throw new NeedsAllRows("the browser dropped a mark");
      for (const parent of this.marks.parts.keys()) addPath(this.marked, parent, to);
      this.marks.rows.forEach(({ kept, count }, el) => {
        if (kept && count > 0) addPath(this.open, parentOf(el), to);
      });
    }
    this.look(to);
    this.hasShadows = findAll(to, "template[shadowrootmode]").length > 0;
  }

  private look(root: Element): void {
    for (const el of findFrom(root, LOOK_INSIDE)) {
      addPath(this.looks, el, this.to);
      if (matches(el, "details[name][open]")) this.opened.push(el);
    }
  }

  /** Whether an equal element can need a write, because of what is in it. */
  private needsALook(live: Element, to: Element): boolean {
    return this.looks.has(to) || this.marked.has(to) || this.crossed.has(to) || this.crossed.has(live) || this.page.needsALook(live);
  }

  private isSame(live: Element, to: Element): boolean {
    return !this.open.has(to) && isEqual(live, to);
  }

  /** Undefined: nothing to do. `same`: whether the two are equal, if that is known. */
  planElement(live: Element, to: Element, same: boolean | undefined, unsure: boolean): ElementPlan | undefined {
    const { hooks, memory, stale, refused } = this.page;
    const look = this.needsALook(live, to);
    same ??= this.isSame(live, to);
    // Most elements are equal, so the questions come after this.
    if (same && !look) return undefined;
    const plan: ElementPlan = { live, to, refused: false, differs: true, field: false };
    if (!hooks.guard(live, () => this.inFull(to))) return { ...plan, refused: true };
    let written = hooks.own(live, to);
    if (hooks.skip(live, to)) {
      memory.leave(live, stale.has(live));
      return undefined;
    }
    unsure = memory.wasLeft(live) || unsure || refused.has(live);
    memory.took(live);
    if (this.hasShadows && shadowOf(live)) {
      for (const el of elementsIn(to)) if (matches(el, "template[shadowrootmode]")) removeNode(el);
      written = true;
    }
    if (written) same = this.isSame(live, to);
    if (same && !look) return undefined;

    plan.differs = !same;
    plan.field = matches(to, FIELDS);
    plan.content = contentOf(live, to);
    if (plan.content === undefined) plan.inside = this.planChildren(live, to, same, unsure);
    return same && !plan.field && !plan.content && !plan.inside ? undefined : plan;
  }

  planChildren(live: Element, to: Element, same: boolean, unsure: boolean): ChildrenPlan | undefined {
    const parts = this.marks?.parts.get(to);
    if (!parts && !unsure) {
      const plan = this.planInOrder(live, to, same, unsure);
      if (plan !== null) return plan;
    }
    this.visited.add(to);
    const had = elementsIn(live).filter((el) => !this.adoptedLive.has(el));
    const pairs = new Map<Element, Element>();
    const runs = new Map<Element, Element[]>();
    const used = new Set<Element>();
    const fits = this.pair(live, to, parts ?? statics(to), had, unsure, { pairs, runs, used });

    const plan: ChildrenPlan = { live, to, fits, texts: [], places: [], end: [], gone: [], plans: [] };
    let texts: ChildNode[] = [];
    for (const n of nodesIn(to)) {
      if (!isElement(n)) {
        texts.push(n);
        continue;
      }
      const row = this.marks?.rows.get(n);
      const run = runs.get(n);
      const partner = pairs.get(n);
      plan.places!.push(run ? { texts, run, row } : { texts, to: n, live: partner, row });
      texts = [];
      if (partner) {
        // Two equal parents have equal children only at the same place, and this pair can cross.
        const inside = this.planElement(partner, n, undefined, unsure);
        if (inside) plan.plans.push(inside);
      } else if (!run && !this.adopted.has(n)) {
        this.fillRows(n);
        this.fresh.add(n);
      }
    }
    plan.end = texts;
    for (const el of had) {
      if (used.has(el)) continue;
      plan.gone.push(el);
      this.gone.add(el);
    }
    return plan;
  }

  /** The usual case: both have the same children in the same order. Null when they do not. */
  private planInOrder(
    live: Element,
    to: Element,
    same: boolean,
    unsure: boolean
  ): ChildrenPlan | undefined | null {
    const plan: ChildrenPlan = { live, to, fits: true, texts: [], end: [], gone: [], plans: [] };
    const pairs: [Element, Element, boolean][] = [];
    let a = firstOf(live);
    let b = firstOf(to);
    for (; a && b; a = nextOf(a), b = nextOf(b)) {
      if (isElement(a) && isElement(b)) {
        if (this.adoptedLive.has(a) || this.adopted.has(b)) return null;
        const equal = same || this.isSame(a, b);
        if (!equal && !this.pairing.alike(a, b)) return null;
        if (!equal || this.needsALook(a, b)) pairs.push([a, b, equal]);
      } else if (typeOf(a) !== typeOf(b)) return null;
      else if (!same && a.nodeValue !== b.nodeValue) plan.texts.push([a, b.nodeValue]);
    }
    if (a || b) return null;
    for (const [from, wanted, equal] of pairs) {
      const inside = this.planElement(from, wanted, equal, unsure);
      if (inside) plan.plans.push(inside);
    }
    return plan.texts.length + plan.plans.length > 0 ? plan : undefined;
  }

  /** Finds the element in the page for each element of `parts`. True if the page has what the old tree says. */
  private pair(
    live: Element,
    to: Element,
    parts: Part[],
    had: Element[],
    unsure: boolean,
    { pairs, runs, used }: Pairs
  ): boolean {
    const { pairing } = this;
    const units = this.unitsOf(parts, to);
    const lists: KnownRows = new Map();
    for (const unit of units) {
      if (unit.kind === "list") lists.set(unit.list, this.memory.rowsOf(this.lists[unit.list].old, live));
    }
    const fitting = unsure ? undefined : this.fit(live, units, lists, had);
    const before = fitting?.before ?? this.find(live, to, units, lists, had);

    const match = (el: Element | undefined, wanted: Element): boolean => {
      if (!el || used.has(el) || !pairing.alike(el, wanted)) return false;
      used.add(el);
      pairs.set(wanted, el);
      return true;
    };
    units.forEach((unit, u) => {
      if (unit.kind === "static") match(before[u][0], unit.to[0]);
      else if (unit.kind === "slot") {
        pairing.inSlot(before[u].filter((el): el is Element => !!el), unit.to, match);
      } else {
        const known = lists.get(unit.list) !== undefined || (!!fitting?.keysTell && this.lists[unit.list].key !== undefined);
        this.pairRows(unit, before[u], known, match, runs, used);
      }
    });

    // What is left in one part and in another one: by key only.
    const left = elementsIn(to).filter((el) => !pairs.has(el) && !runs.has(el) && !this.adopted.has(el));
    const rest = left.length > 0 && used.size < had.length ? had.filter((el) => !used.has(el)) : [];
    const byKey = new Map<string, Element | null>();
    for (const el of rest) {
      const key = pairing.keyOf(el);
      if (key !== undefined) byKey.set(key, byKey.has(key) ? null : el);
    }
    for (const el of byKey.size > 0 ? left : []) {
      const key = pairing.keyOf(el);
      if (key !== undefined) match(byKey.get(key) ?? undefined, el);
    }
    return fitting !== undefined;
  }

  private unitsOf(parts: Part[], to: Element): Unit[] {
    const units: Unit[] = [];
    const lists = new Map<number, RowsPart[]>();
    for (const part of parts) {
      if (part.kind === "static") {
        const els = [part.el];
        if (!this.adopted.has(part.el)) units.push({ kind: "static", to: els, els, count: 1 });
      } else if (part.kind === "slot") {
        const els = this.elementsOf(this.slots[part.slot], to);
        units.push({ kind: "slot", to: part.els, els, count: els.length });
      } else if (part.kind === "empty") {
        units.push({ kind: "list", list: part.list, rows: [], count: this.lists[part.list].old!.d.length });
      } else if (lists.has(part.list)) lists.get(part.list)!.push(part);
      else {
        const rows = [part];
        lists.set(part.list, rows);
        const count = this.lists[part.list].old?.d.length ?? 0;
        units.push({ kind: "list", list: part.list, rows, count });
      }
    }
    return units;
  }

  /** The elements of a slot of the old tree. Many slots have the same HTML. */
  private elementsOf(html: string, parent: Element): Element[] {
    if (!html.includes("<")) return [];
    const key = `${nameOf(parent)} ${html}`;
    let els = this.parsed.get(key);
    if (!els) this.parsed.set(key, (els = elementsIn(parseIn(parent, html))));
    return els;
  }

  /** The key that a row had, as `NodeKeys` gives it. */
  private keyThen({ old, key }: RowPlan, i: number): string | undefined {
    if (!key || !old) return undefined;
    const value = decodeKey(rowKey(old.d[i], old.m?.idKey) ?? "");
    return value ? (key === "id" ? `#${value}` : value) : undefined;
  }

  /** Divides the elements of the page by the counts of the old tree. Undefined if they do not fit. */
  private fit(live: Element, units: Unit[], lists: KnownRows, had: Element[]): Fit | undefined {
    let total = 0;
    for (const { count } of units) total += count;
    if (total !== had.length) return undefined;
    const before: Element[][] = [];
    const keys = new Set<string>();
    // Before the first update, the page is that of the tree.
    let keysTell = !this.memory.hadRows(live);
    let at = 0;
    for (const unit of units) {
      const els = had.slice(at, (at += unit.count));
      before.push(els);
      const known = unit.kind === "list" ? lists.get(unit.list) : undefined;
      const fits = els.every((el, i) => {
        if (known) return el === known[i];
        const key = unit.kind === "list" ? this.keyThen(this.lists[unit.list], i) : this.memory.keys.of(unit.els[i]);
        if (keysTell && key !== undefined) keysTell = keys.size < keys.add(key).size;
        return unit.kind === "list" ? key === this.memory.keys.of(el) : this.pairing.alike(el, unit.els[i]);
      });
      if (!fits) return undefined;
    }
    return { before, keysTell };
  }

  /** The same for a page that a script changed: finds the most likely place of each element. */
  private find(
    live: Element,
    to: Element,
    units: Unit[],
    lists: KnownRows,
    had: Element[]
  ): (Element | undefined)[][] {
    const before: (Element | undefined)[][] = units.map(({ count }) => new Array(count).fill(undefined));
    const known = new Set<Element>();
    const wanted: Wanted[] = [];
    const places: [number, number][] = [];
    units.forEach((unit, u) => {
      if (unit.kind !== "list") {
        unit.els.forEach((el, i) => {
          wanted.push(this.pairing.wanted(el));
          places.push([u, i]);
        });
        return;
      }
      const { count } = unit;
      const rows = lists.get(unit.list);
      const plan = this.lists[unit.list];
      if (rows) {
        rows.forEach((el, i) => {
          if (!el || parentOf(el) !== live || this.adoptedLive.has(el)) return;
          before[u][i] = el;
          known.add(el);
        });
        return;
      }
      if (count === 0) return;
      const els = this.rowNodes(plan.old!, to, 0, plan.key ? 1 : count).filter(isElement);
      for (let i = 0; i < count; i++) {
        wanted.push({ name: els[0] ? nameOf(els[0]) : "", key: this.keyThen(plan, i), el: plan.key ? undefined : els[i] });
        places.push([u, i]);
      }
    });
    const others = known.size > 0 ? had.filter((el) => !known.has(el)) : had;
    this.pairing.align(wanted, others).forEach((el, i) => {
      const [u, at] = places[i];
      before[u][at] = el;
    });
    return before;
  }

  /**
   * The rows of one list. A run that stays needs each of its rows: one that is not
   * known, that did not take its last update, or that has something of the client in it,
   * is written from the tree and compared.
   */
  private pairRows(
    part: { list: number; rows: RowsPart[] },
    had: (Element | undefined)[],
    known: boolean,
    match: (live: Element | undefined, to: Element) => boolean,
    runs: Map<Element, Element[]>,
    used: Set<Element>
  ): void {
    const plan = this.lists[part.list];
    const written: RowsPart[] = [];
    const isKnown = (at: number): boolean => {
      const el = had[plan.from[at]];
      return known && !!el && !this.page.needsALook(el) && !used.has(el);
    };
    for (const rows of part.rows) {
      if (!rows.kept) {
        written.push(rows);
        continue;
      }
      let all = true;
      for (let i = 0; all && i < rows.count; i++) all = isKnown(rows.first + i);
      for (const piece of all ? [rows] : this.fillRun(rows, isKnown)) {
        if (!piece.kept) {
          written.push(piece);
          continue;
        }
        const run: Element[] = [];
        for (let i = 0; i < piece.count; i++) {
          const el = had[plan.from[piece.first + i]]!;
          used.add(el);
          run.push(el);
        }
        runs.set(piece.el, run);
      }
    }
    const left = written.filter(({ el, first }) => !match(had[plan.from[first]], el));
    if (plan.key || left.length === 0) return;
    // A row whose key is made from its content has a new key after each change.
    const free = had.filter((el): el is Element => !!el && !used.has(el));
    let next = 0;
    for (const { el, first } of left) {
      if (plan.from[first] >= 0) continue;
      while (next < free.length && !match(free[next++], el));
    }
  }

  /** Writes the rows of a run from the tree, but not those that are known. */
  private fillRun(rows: RowsPart, isKnown: (at: number) => boolean): RowsPart[] {
    const plan = this.lists[rows.list];
    const parent = parentOf(rows.el) as Element;
    const pieces: RowsPart[] = [];
    let first = true;
    const put = (n: Node): void => void insertBefore(parent, n, rows.el);
    for (let i = 0; i < rows.count; ) {
      const start = i;
      const kept = isKnown(rows.first + i);
      while (i < rows.count && isKnown(rows.first + i) === kept) i++;
      if (!first) this.spaceOf(plan, parent).forEach((n) => put(cloneOf(n, true)));
      first = false;
      const at = rows.first + start;
      if (kept) {
        const el = cloneOf(rows.el, true) as Element;
        put(el);
        pieces.push({ ...rows, el, first: at, count: i - start });
        continue;
      }
      let row = at;
      for (const n of this.rowNodes(plan.now, parent, at, i - start)) {
        put(n);
        if (isElement(n)) {
          pieces.push({ ...rows, el: n, first: row++, count: 1, kept: false });
          this.look(n);
        }
      }
    }
    removeNode(rows.el);
    this.marks!.rows.delete(rows.el);
    for (const piece of pieces) this.marks!.rows.set(piece.el, piece);
    return pieces;
  }

  /** An element without a partner needs all its rows. */
  private fillRows(el: Element): void {
    if (!this.open.has(el)) return;
    const { parts } = this.marks!;
    const filled = parts.get(el)?.flatMap((part) => (part.kind === "rows" && part.kept ? this.fillRun(part, () => false) : [part]));
    if (filled) parts.set(el, filled);
    for (const inside of elementsIn(el)) this.fillRows(inside);
  }

  /**
   * The parsed HTML of some rows, from the first element to the last one. A row without an
   * end tag has the text before the next row in it, so that row is parsed too.
   */
  private rowNodes({ s, d, m }: TreeNode, parent: Element, first: number, count: number): ChildNode[] {
    const nodes = nodesIn(parseIn(parent, fullHTML({ s, m, d: d.slice(first, first + count + 1) })));
    const start = nodes.findIndex(isElement);
    if (start < 0) return []; // such as a <tr> in a <div>
    let end = start;
    for (let left = count; left > 0 && end < nodes.length; end++) if (isElement(nodes[end])) left--;
    return nodes.slice(start, end);
  }

  /** What the template has between two rows of a list. */
  spaceOf({ now }: RowPlan, parent: Element): ChildNode[] {
    const known = this.spaces.get(now.s!) ?? new Map<string, ChildNode[]>();
    let space = known.get(nameOf(parent));
    if (!space) {
      space = this.rowNodes(now, parent, 0, 2).filter((n) => !isElement(n));
      if (now.d.length > 1) this.spaces.set(now.s!, known.set(nameOf(parent), space));
    }
    return space;
  }

  /** The new HTML with all its rows, for a listener of the page. */
  private inFull(to: Element): Element {
    if (!this.open.has(to)) return to;
    const copy = cloneOf(to, false) as Element;
    for (const n of nodesIn(to)) {
      const row = this.marks!.rows.get(n as Element);
      if (row?.kept) {
        for (const each of this.rowNodes(this.lists[row.list].now, to, row.first, row.count)) {
          insertBefore(copy, each, null);
        }
      } else insertBefore(copy, isElement(n) ? this.copyInFull(n) : cloneOf(n, true), null);
    }
    return copy;
  }

  private copyInFull(el: Element): Element {
    return this.open.has(el) ? this.inFull(el) : (cloneOf(el, true) as Element);
  }

  get takesElementsAway(): boolean {
    return this.gone.size > 0;
  }

  /**
   * An element with a key that went from one parent and came in another one is the same
   * one. Its own content is planned then, and more elements can go or come there.
   */
  acrossParents(): void {
    const going = new Map<string, Element[]>();
    const coming = new Map<string, Element[]>();
    const seen = new Set<Element>();
    const index = (tops: Set<Element>, into: Map<string, Element[]>): void => {
      for (const top of tops) {
        if (seen.has(top)) continue;
        seen.add(top);
        for (const el of findFrom(top, this.pairing.keyed)) {
          const key = this.pairing.keyOf(el);
          if (key === undefined || CHOICES.has(nameOf(el))) continue;
          const k = `${namespaceOf(el)} ${nameOf(el)} ${key}`;
          const same = into.get(k);
          if (same) same.push(el);
          else into.set(k, [el]);
        }
      }
    };
    const isFree = (el: Element, tops: Set<Element>, taken: Pick<Set<Element>, "has">): boolean => {
      for (let n: Node | null = el; n; n = parentOf(n)) {
        if (taken.has(n as Element)) return false;
        if (tops.has(n as Element)) return true;
      }
      return false;
    };
    for (let known = -1; this.gone.size > 0 && this.fresh.size > 0 && seen.size !== known; ) {
      known = seen.size;
      index(this.fresh, coming);
      if (coming.size === 0) break;
      index(this.gone, going);
      for (const [key, els] of coming) {
        if (!going.has(key)) continue;
        const wanted = els.filter((el) => isFree(el, this.fresh, this.adopted));
        const from = going.get(key)!.filter((el) => isFree(el, this.gone, this.adoptedLive));
        if (wanted.length === 1 && from.length === 1 && this.isOnlyOne(from[0])) {
          this.adopt(from[0], wanted[0]);
        }
      }
    }
    this.marks?.parts.forEach((_, parent) => {
      if (this.visited.has(parent)) return;
      const top = this.topOf(parent);
      if (top) push(this.listsIn, top, parent);
    });
    for (const adoption of this.adopted.values()) {
      const top = this.newPartAround(adoption.to);
      if (top) push(this.adoptedIn, top, adoption);
    }
    for (const adoption of [...this.adoptedIn.values()].flat()) {
      const { to } = adoption;
      adoption.seat = documentOf(to).createTextNode("");
      insertBefore(parentOf(to)!, adoption.seat, to);
      removeNode(to);
    }
  }

  /** The name of a field is a key only if the page and the new HTML have it one time each. */
  private isOnlyOne(live: Element): boolean {
    const key = this.pairing.controlOf(live);
    if (key === undefined) return true;
    this.fields ??= countControlKeys(this.memory.keys, this.live, this.to);
    return this.fields.get(key) === 1;
  }

  private adopt(live: Element, to: Element): void {
    const adoption: Adoption = { live, to };
    this.adopted.set(to, adoption);
    this.adoptedLive.add(live);
    addPath(this.crossed, to, this.to);
    addPath(this.crossed, live, this.live);
    adoption.plan = this.planElement(live, to, undefined, this.page.isUnsure(live));
  }

  /** The new part in which an adopted element gets its place. In another adopted one, the plan of that one does it. */
  private newPartAround(to: Element): Element | undefined {
    if (this.fresh.has(to)) return undefined;
    for (let n = parentOf(to); n; n = parentOf(n)) {
      if (this.adopted.has(n as Element)) return undefined;
      if (this.fresh.has(n as Element)) return n as Element;
    }
    return undefined;
  }

  /** The new part that an element of the new HTML comes with. */
  private topOf(el: Element): Element | undefined {
    for (let n: Node | null = el; n; n = parentOf(n)) {
      if (this.fresh.has(n as Element)) return n as Element;
    }
    return undefined;
  }
}

const statics = (to: Element): Part[] => elementsIn(to).map((el) => ({ kind: "static", el }));

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const values = map.get(key);
  if (values) values.push(value);
  else map.set(key, [value]);
}

/** Adds a node and those around it, up to `root`. */
function addPath(paths: Set<Node>, from: Node | null, root: Node): void {
  for (let n = from; n && !paths.has(n); n = n === root ? null : parentOf(n)) paths.add(n);
}

export function pathsTo(els: Iterable<Element>, root: Element): Set<Node> {
  const paths = new Set<Node>();
  for (const el of els) addPath(paths, el, root);
  return paths;
}

/**
 * The write for an element whose content is one piece. Null when it is right already,
 * and undefined for an element with other content.
 */
function contentOf(live: Element, to: Element): (() => void) | null | undefined {
  const name = nameOf(to);
  if (name === "TEMPLATE") {
    if (htmlOf(live) === htmlOf(to)) return null;
    return () => {
      const { content } = to as HTMLTemplateElement;
      (live as HTMLTemplateElement).content.replaceChildren(...Array.from(content.childNodes));
    };
  }
  // In the page, a <noscript> has its HTML as one text. A parser without scripts makes elements of it.
  if (name === "NOSCRIPT" && firstElementOf(to) && !firstElementOf(live)) {
    const html = htmlOf(to);
    return textOf(live) === html ? null : () => void (live.textContent = html);
  }
  return undefined;
}
