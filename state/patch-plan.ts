import { chooseAsNew } from "../dom/controls";
import { countControlKeys } from "../utils/control-key";
import { decodeKey } from "../utils/decode-key";
import { isKeyedByDataKey } from "../utils/node-key";
import { parseIn } from "../utils/parse-page";
import {
  cloneOf,
  closest,
  contains,
  copyAttributes,
  countOf,
  countOfNodes,
  dataOf,
  documentOf,
  elementsIn,
  findAll,
  findFrom,
  firstElementOf,
  firstOf,
  get,
  getAttribute,
  htmlOf,
  insertBefore,
  isElement,
  isEqual,
  matches,
  nameOf,
  namespaceOf,
  nextElementOf,
  nextOf,
  nodesIn,
  parentElementOf,
  parentOf,
  removeNode,
  set,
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
import type { RowForm } from "./row-element";
import { rowElements, textsBefore } from "./row-nodes";

function holdsList(part: unknown): boolean {
  if (typeof part !== "object" || part === null) return false;
  return Object.entries(part).some(([key, value]) => key === "d" || (key !== "s" && holdsList(value)));
}

/** The page does not fit the marks. Thrown before the first hook and the first change. */
export class NeedsAllRows extends Error {}

/** Elements that the rule for the user owns, so an equal one can still need a write. */
const FIELDS = "input,textarea,select,details,dialog,[popover]";
/** They hold nothing of the user, and the browser changes the choice of two selects when one of them moves. */
const CHOICES = new Set(["OPTION", "OPTGROUP"]);
/** Elements that need a look although they are equal. `isEqualNode` does not compare what is in a <template>. */
const LOOK_INSIDE = `${FIELDS},template`;

/**
 * What one update asks the page before it changes. All Plans of the update share it, so
 * a list in which each row changes does not ask for each row.
 */
export class PageBefore {
  /** The elements that did not take their last update. */
  readonly refused: Set<Element>;
  /** The elements with one of them in it. */
  readonly stale: Set<Node>;
  /** The elements in which a script changed the children of an element since the last patch. */
  readonly changed: Set<Node>;
  /** The rows that keep what a script changed in them. */
  readonly kept = new Set<Node>();
  /** The elements with something in them that the client owns. */
  readonly owned: Set<Node>;
  readonly drag: PatchHooks["drag"];
  /** The element with the focus, and those around it. */
  readonly focused: Set<Node>;
  private staleBy: Map<Node | null, Set<Node>> | undefined;

  constructor(
    root: Element,
    readonly hooks: PatchHooks,
    readonly memory: PageMemory
  ) {
    this.refused = new Set(memory.staleIn(root, (el) => hooks.skip(el)));
    this.stale = pathsTo(this.refused, root);
    this.changed = pathsTo(memory.changedIn(root), root);
    this.owned = pathsTo(hooks.owned(root), root);
    this.drag = hooks.drag;
    const { activeElement } = documentOf(root);
    this.focused = pathsTo(activeElement && contains(root, activeElement) ? [activeElement] : [], root);
  }

  /** Whether a script took this element out of the page and put it back, alone or with those around it. */
  isBack(el: Element): boolean {
    const { back } = this.memory;
    if (back.size === 0) return false;
    for (let n: Node | null = el; n; n = parentOf(n)) if (back.has(n)) return true;
    return false;
  }

  /** Whether an equal element can still need a write. */
  needsALook(live: Node): boolean {
    return this.stale.has(live) || this.owned.has(live);
  }

  /** The children of an element that are stale. A row that stays has what the client owns already. */
  staleIn(parent: Element): Set<Node> | undefined {
    if (!this.staleBy) {
      this.staleBy = new Map();
      for (const n of this.stale) {
        const around = parentOf(n);
        const inside = this.staleBy.get(around);
        if (inside) inside.add(n);
        else this.staleBy.set(around, new Set([n]));
      }
    }
    return this.staleBy.get(parent);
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
  /** The page refuses the update. Gives all of the new HTML. */
  refused?: () => Element;
  /** Something differs, so the attributes are written. */
  differs: boolean;
  field: boolean;
  /** A custom element with all of its new HTML. New attributes can make it draw itself again. */
  draws: boolean;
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
  /** They follow each other in the page, with the right texts between them. */
  run?: Element[];
  /** For a row: its list and its number there. For a run, those of its first row. */
  row?: Pick<RowsPart, "list" | "first">;
  /** The place in the page now, of the element or of the first row, if that is known. */
  at?: number;
  /** The change of the element. */
  plan?: ElementPlan;
}

export interface ChildrenPlan {
  live: Element;
  to: Element;
  /** Texts that change, when the elements stay. */
  texts: [ChildNode, string | null][];
  /** When the elements stay, those that change. */
  plans: ElementPlan[];
  /** All that comes in the element, when an element comes, goes or moves. */
  places?: Place[];
  /** The texts after the last place. */
  end: ChildNode[];
  gone: Element[];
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

interface SlotUnit {
  kind: "slot";
  to: Element[];
  slot: number;
  count: number;
}

/** A part of the parent, with all rows of one list together. `count` is the number of elements that the page should have for it. */
type Unit =
  | { kind: "static"; to: Element[]; count: number }
  | SlotUnit
  | { kind: "list"; list: number; rows: RowsPart[]; count: number };

/** The rows of a list that are known, by the number of the list. */
type KnownRows = Map<number, (Element | undefined)[] | undefined>;

/** The elements of the page that the old tree says. */
interface Found {
  /** By unit. Undefined for one that the page does not have. */
  before: (Element | undefined)[][];
  /** The key of a row says which one it is, because no other element has it. */
  keysTell: boolean;
}

/** The page has them all, in this order. */
interface Fit extends Found {
  before: Element[][];
  /** No script changed the children, so the place says which one it is. */
  placeTells: boolean;
}

interface Pairs {
  /** The elements of the page, by those of the new HTML. */
  pairs: Map<Element, Element>;
  /** The rows of the page, by the empty row that stands for them. */
  runs: Map<Element, Place[]>;
  /** Where the elements of the page are, for most of them. */
  at: Map<Element, number>;
  gone: Element[];
}

/**
 * The plan of one patch. It says which element of the page each element of the new
 * HTML is, and asks the page about them. It writes only on the new HTML.
 */
export class Plan {
  readonly pairing: Pairing;
  readonly lists: RowPlan[];
  private readonly slots: Rendered["slots"];
  private readonly memory: PageMemory;
  readonly marks: Marks | undefined;
  /** The elements of the new HTML with a part in them that has a mark. */
  private readonly marked = new Set<Node>();
  /** Those with an empty row in them, so they do not have all of the new HTML. */
  private readonly open = new Set<Node>();
  /** Those with something in them that `isEqualNode` does not answer. */
  private readonly looks = new Set<Node>();
  private readonly hasShadows: boolean;
  /** A custom element drew itself in the new HTML. */
  hasDrawn = false;
  /** Something changes in a custom element whose class draws, so the next text does not go directly into it. */
  changesDrawn = false;
  /** Most pages have no `is="..."`, and a look at each element takes time. */
  private readonly hasIs: boolean;
  /** The class by the name of an element. Null for none. */
  private readonly kinds = new Map<string, CustomElementConstructor | null>();
  /** The custom elements of the new HTML. */
  private readonly customs: Element[];
  /** The rows that are parsed already, for those that are left out. */
  private readonly ready = new Map<RowsPart, Element[]>();
  /** How many elements drew themselves one by one. */
  private drawings = 0;
  /** The update changes only rows of lists that are directly in the template of the page. */
  private readonly onlyRows: boolean;
  /** The open <details> of the new HTML that are in a group. */
  readonly opened = new Set<Element>();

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
  /** The elements whose children change places. */
  readonly sorted: Element[] = [];

  /** How often the page or the new HTML has the key of a field. */
  private fields: Map<string, number> | undefined;
  /** The children in which the user has a text, for each element around one. */
  private typed: Map<Element, Set<Element>> | undefined;
  private readonly parsed = new Map<string, Element[]>();
  private readonly spaces = new Map<RowForm, ChildNode[]>();
  private readonly compares = new Map<RowPlan, boolean>();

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
    this.onlyRows = rendered?.onlyRows ?? false;
    const customs = rendered ? customIn(rendered.html) : [];
    this.hasIs = customs.some((name) => name.startsWith("["));
    if (rendered && rendered.marks + rendered.lists.length > 0) {
      this.marks = takeMarks(to, rendered);
      if (this.marks.lost) throw new NeedsAllRows("the browser dropped a mark");
      for (const parent of this.marks.parts.keys()) addPath(this.marked, parent, to);
      this.marks.rows.forEach(({ kept, count }, el) => {
        if (kept && count > 0) addPath(this.open, parentOf(el), to);
      });
    }
    // Also the elements that are equal: while the browser read the page, they had no content yet when they drew themselves.
    // Later, one that is new, and one that draws beside itself, before anybody reads the children around it.
    this.customs = customs.length ? Array.from(findAll(to, customs.join())) : [];
    const drawing = this.customs.filter((el) => {
      const kind = this.classOf(el);
      return kind && (rendered!.isFirst || !drew.has(kind) || drew.get(kind) === "beside");
    });
    for (const el of drawing) {
      this.fillRows(this.marks?.rows.get(el)?.kept ? (parentOf(el) as Element) : el);
      if (!drew.has(this.classOf(el)!)) drew.set(this.classOf(el)!, undefined);
    }
    if (drawing.length) this.drawAll();
    else this.look(findFrom(to, LOOK_INSIDE));
    this.hasShadows = findAll(to, "template[shadowrootmode]").length > 0;
  }

  /** A script changed the children of these elements of the new HTML. */
  private updateParts(parents: Iterable<Element>): void {
    const { parts } = this.marks!;
    for (const parent of parents) {
      const before = parts.get(parent);
      if (!before) continue;
      const isHere = (el: Element): boolean => parentOf(el) === parent;
      const now = before.flatMap((part): Part[] => {
        if (part.kind === "slot") return [{ ...part, els: part.els.filter(isHere) }];
        return part.kind === "empty" || isHere(part.el) ? [part] : [];
      });
      const known = new Map<Element, Part>();
      for (const part of now) if (part.kind !== "empty") for (const el of part.kind === "slot" ? part.els : [part.el]) known.set(el, part);
      let at = 0;
      for (const el of elementsIn(parent)) {
        const part = known.get(el);
        if (part) at = now.indexOf(part, Math.max(at - 1, 0)) + 1;
        else now.splice(at++, 0, { kind: "static", el });
      }
      parts.set(parent, now);
    }
  }

  /**
   * A custom element draws itself in the new HTML, for example from its attributes, before the
   * client compares it. Otherwise the update takes away what the element drew in the page.
   */
  private draw(live: Element, to: Element, kind: CustomElementConstructor): void {
    const note = (): void => void (drew.get(kind) ?? drew.set(kind, "inside"));
    if (this.open.has(to) && this.hasMore(live, to)) note();
    if (this.open.has(to) && !drew.get(kind)) {
      // Most elements draw nothing beside their rows, and then nobody needs all rows. One whose
      // code needs its rows or its parent throws here, and from then on it draws itself with them.
      window.addEventListener("error", note);
      const alone = document.importNode(to, false);
      customElements.upgrade(alone);
      window.removeEventListener("error", note);
      if (firstOf(alone)) note();
      if (!drew.get(kind)) return copyAttributes(to, alone);
    }
    this.fillRows(to);
    // One time: those with rows left out are not in it, and they draw themselves one by one.
    if (++this.drawings === FEW) {
      if (!this.onlyRows) return this.drawAll();
      this.drawRest();
      if (to instanceof kind) return;
    }
    this.run(to, () => customElements.upgrade(to));
    this.look(findFrom(to, LOOK_INSIDE));
  }

  /** The page has more in the element than the old tree says, so its code drew something there. */
  private hasMore(live: Element, to: Element): boolean {
    const units = this.unitsOf(this.marks?.parts.get(to) ?? statics(to), live, to);
    return countOf(live) > units.reduce((sum, { count }) => sum + count, 0);
  }

  /** What the code of the elements changed says where each class draws. If it is not sure which one did it, it takes all that can. */
  private learn(changes: MutationRecord[]): void {
    const around = new Set<Element>();
    for (const { target, type } of changes) {
      let el: Node | null = target;
      while (el && !(isElement(el) && this.classOf(el))) el = parentOf(el);
      const kind = el && this.classOf(el as Element);
      if (kind) drew.get(kind) ?? drew.set(kind, "inside");
      else if (type === "childList") around.add(target as Element);
    }
    for (const parent of around) {
      const isCustom = (el: Element): boolean => !!this.classOf(el);
      const near = elementsIn(parent).filter(isCustom);
      for (const el of near.length ? near : Array.from(findAll(parent, "*")).filter(isCustom)) drawsBeside(el, this.classOf(el));
    }
  }

  /** The class of a custom element, also of one with `is="..."`. */
  private classOf(el: Element): CustomElementConstructor | undefined {
    const name = (this.hasIs && getAttribute(el, "is")) || nameOf(el);
    if (!name.includes("-")) return undefined;
    let kind = this.kinds.get(name);
    if (kind === undefined) this.kinds.set(name, (kind = customElements.get(name.toLowerCase()) ?? null));
    return kind ?? undefined;
  }

  /** One call for all elements is quicker than one for each of them. */
  private drawAll(): void {
    const drawIn = (el: Element): void => {
      if (!this.open.has(el)) customElements.upgrade(el);
      else for (const inside of elementsIn(el)) drawIn(inside);
    };
    this.run(this.to, () => drawIn(this.to));
    this.look(findFrom(this.to, LOOK_INSIDE));
  }

  /**
   * Draws at one time all elements that are left and whose class draws, when the new HTML has
   * rows left out. Their rows are parsed together, and one look sees what all of them changed.
   */
  private drawRest(): void {
    const left = this.customs.filter((el) => {
      const kind = this.classOf(el);
      return kind && !(el instanceof kind) && drew.get(kind) && contains(this.to, el);
    });
    this.parseRows(left);
    for (const el of left) this.fillRows(el);
    this.run(this.to, () => left.forEach((el) => customElements.upgrade(el)));
    this.look(left.flatMap((el) => findFrom(el, LOOK_INSIDE)));
  }

  /** One call of the parser for the rows that are left out in all of these elements. */
  private parseRows(els: Element[]): void {
    const wanted: { part: RowsPart; rows: number[]; html: string }[] = [];
    // In these, the parser reads rows as in an element of its own.
    const parents = new Set(els.flatMap((el) => [el, ...Array.from(findAll(el, "*"))]));
    for (const parent of parents) {
      if (!this.open.has(parent) || !PLAIN.test(nameOf(parent)) || namespaceOf(parent) !== "http://www.w3.org/1999/xhtml") continue;
      for (const part of this.marks!.parts.get(parent) ?? []) {
        if (part.kind !== "rows" || !part.kept) continue;
        const { now, form } = this.lists[part.list];
        if (form.open) continue;
        const rows = Array.from({ length: part.count }, (_, i) => part.first + i);
        wanted.push({ part, rows, html: fullHTML({ s: now.s, m: now.m, d: rows.map((i) => now.d[i]) }) });
      }
    }
    if (wanted.length === 0) return;
    // An element of no class around the rows of each list, so that they stay apart.
    const all = parseIn(parentElementOf(wanted[0].part.el)!, wanted.map(({ html }) => `<lvt-rows>${html}</lvt-rows>`).join(""));
    const apart = elementsIn(all);
    // Raw HTML that is not closed can mix them. Then each list is parsed alone.
    if (apart.length !== wanted.length) return;
    wanted.forEach(({ part, rows }, i) => {
      const found = elementsIn(apart[i]);
      if (found.length === rows.length) this.ready.set(part, found);
    });
  }

  /** Runs custom elements in the new HTML. */
  private run(to: Element, work: () => void): void {
    // None runs in the hidden document.
    if (documentOf(this.to) !== document) document.adoptNode(this.to);
    const changes = changesBy(to, work);
    if (changes.length === 0) return;
    this.hasDrawn = true;
    this.learn(changes);
    if (this.marks) this.updateParts(new Set(changes.map(({ target }) => target as Element)));
  }

  private isInRow(to: Element): boolean {
    for (let n: Node | null = to; n; n = parentOf(n)) if (this.marks?.rows.has(n as Element)) return true;
    return false;
  }

  private look(els: Iterable<Element>): void {
    for (const el of els) {
      addPath(this.looks, el, this.to);
      if (matches(el, "details[name][open]")) this.opened.add(el);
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
    let look = this.needsALook(live, to);
    same ??= this.isSame(live, to);
    // Most elements are equal, so the questions come after this.
    if (same && !look) return undefined;
    const kind = this.classOf(to);
    if (kind && !(to instanceof kind) && !hooks.skip(live)) {
      if (this.onlyRows && !look && !this.page.changed.has(live) && !this.isInRow(to)) return undefined;
      this.draw(live, to, kind);
      same = this.isSame(live, to);
      look = this.needsALook(live, to);
      if (same && !look) return undefined;
    }
    const plan: ElementPlan = { live, to, differs: true, field: false, draws: kind !== undefined && !this.open.has(to) };
    // A listener reads it and can write in it, and the page then gets what it wrote.
    let asSent: Node | undefined;
    const inFull = (): Element => {
      this.fillRows(to);
      asSent = cloneOf(to, true);
      return to;
    };
    if (!hooks.guard(live, inFull)) {
      // The page is asked again later, and gets what the server sent each time.
      return { ...plan, refused: () => cloneOf(asSent ?? inFull(), true) as Element };
    }
    // A listener can have taken something out of it.
    if (asSent) {
      this.look(findFrom(to, LOOK_INSIDE));
      if (this.marks) this.updateParts([...this.marks.parts.keys()].filter((parent) => contains(to, parent)));
    }
    let written = hooks.own(live, to);
    if (hooks.skip(live)) {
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

    if (kind && drew.get(kind)) this.changesDrawn = true;
    plan.differs = !same;
    plan.field = this.looks.has(to) && matches(to, FIELDS);
    plan.content = contentOf(live, to);
    if (plan.content === undefined) plan.inside = this.planChildren(live, to, same, unsure);
    return same && !plan.field && !plan.content && !plan.inside ? undefined : plan;
  }

  planChildren(live: Element, to: Element, same: boolean, unsure: boolean): ChildrenPlan | undefined {
    const parts = this.marks?.parts.get(to);
    const drag = this.page.drag?.lists.has(live) ? this.page.drag : undefined;
    if (!parts && !unsure && !drag) {
      const plan = this.planInOrder(live, to, same, unsure);
      if (plan !== null) return plan;
    }
    this.visited.add(to);
    const { pairs, runs, at, gone } = this.pair(live, to, parts ?? statics(to), unsure);
    const places: Place[] = [];
    let texts: ChildNode[] = [];
    for (const n of nodesIn(to)) {
      if (!isElement(n)) {
        texts.push(n);
        continue;
      }
      const run = runs.get(n);
      if (run) {
        run[0].texts = texts;
        for (const place of run) places.push(place);
      } else {
        const partner = pairs.get(n);
        const place: Place = { texts, to: n, live: partner, row: this.marks?.rows.get(n) };
        places.push(place);
        if (partner) {
          place.at = at.get(partner);
          // Two equal parents have equal children only at the same place, and this pair can cross.
          place.plan = this.planElement(partner, n, undefined, unsure);
        } else if (!this.adopted.has(n)) {
          this.fillRows(n);
          this.fresh.add(n);
        }
      }
      texts = [];
    }
    for (const el of gone) this.gone.add(el);
    if (!unsure && !this.memory.serverOrder.has(live)) this.keepOrder(places);
    // While the user holds a row of this list, the elements of the page stay in their order.
    const here = drag ? places.flatMap(({ at }, i) => (at === undefined ? [] : [i])) : [];
    if (here.some((i, n) => n > 0 && places[i].at! < places[here[n - 1]].at!)) {
      keepPageOrder(places, here);
      drag!.owe();
    }
    let last = -1;
    if (places.some(({ at }) => at !== undefined && at < (last = Math.max(last, at)))) this.sorted.push(live);
    return { live, to, texts: [], plans: [], places, end: texts, gone };
  }

  /**
   * If a script sorted the rows of a table, they stay so. The order of the server comes back
   * when the server adds, removes or moves a row. `places` has the order of the server. In a
   * list in a row, for example the cards in a column, that order comes back at each update.
   */
  private keepOrder(places: Place[]): void {
    for (let start = 0, end = 1; start < places.length; start = end++) {
      const list = places[start].row?.list;
      if (list === undefined) continue;
      let isSorted = false;
      let isOfServer = true;
      for (; places[end]?.row?.list === list; end++) {
        isSorted ||= places[end].at! < places[end - 1].at!;
        isOfServer &&= places[end].row!.first > places[end - 1].row!.first;
      }
      // A listener of lvt:before-update can have sorted the new rows.
      if (!isSorted || !isOfServer || !hasSameRows(this.lists[list])) continue;
      const rows = Array.from({ length: end - start }, (_, i) => start + i);
      if (rows.every((i) => places[i].at !== undefined)) keepPageOrder(places, rows);
    }
  }

  /** The usual case: both have the same children in the same order. Null when they do not. */
  private planInOrder(
    live: Element,
    to: Element,
    same: boolean,
    unsure: boolean
  ): ChildrenPlan | undefined | null {
    if (this.memory.isTouched(live) && countOf(live) !== countOf(to)) return null;
    const plan: ChildrenPlan = { live, to, texts: [], end: [], gone: [], plans: [] };
    const pairs: [Element, Element, boolean][] = [];
    let a = firstOf(live);
    let b = firstOf(to);
    for (; a && b; a = nextOf(a), b = nextOf(b)) {
      if (isElement(a) && isElement(b)) {
        if (this.adoptedLive.has(a) || this.adopted.has(b)) return null;
        const equal = same || this.isSame(a, b);
        if (!equal && !this.alike(a, b)) return null;
        if (!equal || this.needsALook(a, b)) pairs.push([a, b, equal]);
      } else if (typeOf(a) !== typeOf(b)) return null;
      else if (!same && dataOf(a) !== dataOf(b)) plan.texts.push([a, dataOf(b)]);
    }
    if (a || b) return null;
    for (const [from, wanted, equal] of pairs) {
      const inside = this.planElement(from, wanted, equal, unsure);
      if (inside) plan.plans.push(inside);
    }
    return plan.texts.length + plan.plans.length > 0 ? plan : undefined;
  }

  /** Finds the element in the page for each element of `parts`. */
  private pair(live: Element, to: Element, parts: Part[], unsure: boolean): Pairs {
    const { pairing } = this;
    const { fields } = this.page.hooks;
    const units = this.unitsOf(parts, live, to);
    const lists: KnownRows = new Map();
    for (const unit of units) {
      if (unit.kind === "list") lists.set(unit.list, this.memory.rowsOf(this.lists[unit.list].old, live));
    }
    const isHeld = this.page.drag?.lists.has(live);
    const fit = unsure || isHeld ? undefined : this.fit(live, to, units, lists);
    const sorted = fit || unsure || isHeld ? undefined : this.sortedRows(live, units, lists);
    const had = fit || sorted ? undefined : elementsIn(live).filter((el) => !this.adoptedLive.has(el) && !(isHeld && this.isCopy(el)));
    const { before, keysTell } = fit ?? sorted ?? this.find(live, to, units, lists, had!, unsure);

    const pairs = new Map<Element, Element>();
    const runs = new Map<Element, Place[]>();
    const at = new Map<Element, number>();
    had?.forEach((el, i) => at.set(el, i));
    const used = new Set<Element>();
    const match = (el: Element | undefined, wanted: Element): boolean => {
      if (!el || used.has(el) || !this.alike(el, wanted)) return false;
      used.add(el);
      pairs.set(wanted, el);
      return true;
    };
    const free: Element[] = sorted?.others ?? [];
    let start = 0;
    units.forEach((unit, u) => {
      const els = before[u];
      if (unit.kind === "list") {
        const known =
          lists.get(unit.list) !== undefined || fit?.placeTells || (keysTell && this.lists[unit.list].key !== undefined);
        const rows = new PageRows(els, sorted?.places ?? (fit ? start : undefined), known, at);
        for (const el of this.pairRows(unit.rows, this.lists[unit.list], rows, live, match, runs)) free.push(el);
      } else {
        if (fit) for (let i = 0; i < els.length; i++) at.set(els[i]!, start + i);
        if (unit.kind === "static") match(els[0], unit.to[0]);
        else {
          // Rows can be a slot too, for example if an {{if}} is around each of them.
          const typed = this.typedIn(live);
          const isOther = (el: Element, wanted: Element): boolean => els.length + unit.to.length > 2 && typed.has(el) && fields.isOther(el, wanted);
          const paired = [...typed].map((el) => {
            if (!els.includes(el)) return undefined;
            const record = this.recordOf(el, unit.to);
            return record && match(el, record) && record;
          });
          pairing.inSlot(els.filter((el): el is Element => !!el && !used.has(el)), unit.to.filter((el) => !paired.includes(el)), (el, wanted) => !isOther(el, wanted) && match(el, wanted));
        }
        for (const el of els) if (el) free.push(el);
      }
      start += els.length;
    });
    const isLeft = (el: Element): boolean => !used.has(el);
    let gone = free.filter(isLeft);
    if (had) {
      const placed = new Set(free);
      for (const run of runs.values()) for (const place of run) for (const el of place.run!) used.add(el);
      for (const el of had) if (isLeft(el) && !placed.has(el)) gone.push(el);
    }

    // What is left in one part and in another one: by key only.
    if (gone.length > 0) {
      const byKey = new Map<string, Element | null>();
      for (const el of gone) {
        const key = pairing.keyOf(el);
        if (key !== undefined) byKey.set(key, byKey.has(key) ? null : el);
      }
      for (let el = byKey.size > 0 ? firstElementOf(to) : null; el; el = nextElementOf(el)) {
        if (pairs.has(el) || runs.has(el) || this.adopted.has(el)) continue;
        const key = pairing.keyOf(el);
        if (key !== undefined) match(byKey.get(key) ?? undefined, el);
      }
      gone = gone.filter(isLeft);
    }
    return { pairs, runs, at, gone };
  }

  /**
   * The usual case after a drag: the page has all rows of one list, and a script moved some.
   * The rows are known, or each of them has its own key. It looks at each element one time.
   */
  private sortedRows(live: Element, units: Unit[], lists: KnownRows): (Found & { places: Int32Array; others: Element[] }) | undefined {
    const [unit] = units;
    if (units.length !== 1 || unit.kind !== "list" || this.adoptedLive.size > 0) return undefined;
    const known = lists.get(unit.list);
    return known ? this.rowsByElement(live, known) : this.rowsByKey(live, this.lists[unit.list]);
  }

  private rowsByElement(live: Element, known: (Element | undefined)[]): (Found & { places: Int32Array; others: Element[] }) | undefined {
    const { places, others } = walkRows(live, known, (el) => el);
    for (let i = places.indexOf(-1); i >= 0; i = places.indexOf(-1, i + 1)) {
      const row = known[i];
      const at = row && others.get(row);
      if (at === undefined) return undefined;
      places[i] = at;
      others.delete(row!);
    }
    return { before: [known], keysTell: true, places, others: [...others.keys()] };
  }

  private rowsByKey(live: Element, plan: RowPlan): (Found & { places: Int32Array; others: Element[] }) | undefined {
    const { old, key, form } = plan;
    if (!old || !key || this.memory.hadRows(live)) return undefined;
    const keys = old.d.map((_: unknown, i: number) => this.keyThen(plan, i));
    const all = new Set(keys);
    if (all.size !== keys.length || all.has(undefined)) return undefined;
    const tag = form.tag.toUpperCase();
    const els: Element[] = new Array(keys.length);
    const isTag = (name: string): boolean => name === tag || name === form.tag;
    const keyOf = (el: Element): string | undefined => (isTag(nameOf(el)) ? this.pairing.keyOf(el) : undefined);
    const { places, others } = walkRows(live, keys, keyOf, els);
    const byKey = new Map<string | undefined, Element | null>();
    for (const el of others.keys()) {
      const its = keyOf(el);
      if (its !== undefined && all.has(its)) byKey.set(its, byKey.has(its) ? null : el);
    }
    for (let i = places.indexOf(-1); i >= 0; i = places.indexOf(-1, i + 1)) {
      const el = byKey.get(keys[i]);
      if (!el) return undefined;
      byKey.delete(keys[i]);
      places[i] = others.get(el)!;
      els[i] = el;
      others.delete(el);
    }
    // A second element with the key of a row is left.
    return byKey.size > 0 ? undefined : { before: [els], keysTell: true, places, others: [...others.keys()] };
  }

  private unitsOf(parts: Part[], live: Element, to: Element): Unit[] {
    const units: Unit[] = [];
    /** A slot whose HTML does not say its count. */
    const unknown: SlotUnit[] = [];
    const lists = new Map<number, RowsPart[]>();
    for (const part of parts) {
      if (part.kind === "static") {
        if (!this.adopted.has(part.el)) units.push({ kind: "static", to: [part.el], count: 1 });
      } else if (part.kind === "slot") {
        const count = this.slots[part.slot].elements;
        const unit: SlotUnit = { kind: "slot", to: part.els, slot: part.slot, count: count ?? 0 };
        units.push(unit);
        if (count === undefined) unknown.push(unit);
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
    // A slot can have thousands of rows, so its old HTML is parsed only if the page does not tell the count.
    const rest = countOf(live) - units.reduce((sum, { count }) => sum + count, 0);
    const tells = unknown.length === 1 && rest >= 0 && !this.memory.isTouched(live) && !units.some(({ kind }) => kind === "list");
    for (const unit of unknown) unit.count = tells ? rest : this.elementsOf(unit.slot, to).length;
    return units;
  }

  /** What the old tree says that the page has for a unit that is no list. */
  private elementsThen(unit: Exclude<Unit, { kind: "list" }>, parent: Element): Element[] {
    return unit.kind === "static" ? unit.to : this.elementsOf(unit.slot, parent);
  }

  /** The elements of a slot of the old tree. Many slots have the same HTML. */
  private elementsOf(slot: number, parent: Element): Element[] {
    const { html } = this.slots[slot];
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

  /**
   * Divides the elements of the page by the counts of the old tree. Undefined if they do
   * not fit. If no script changed the children, each one is where the tree says.
   */
  private fit(live: Element, to: Element, units: Unit[], lists: KnownRows): Fit | undefined {
    const isTouched = this.memory.isTouched(live);
    let keysTell = !this.memory.hadRows(live);
    const keys = new Set<string>();
    const before: Element[][] = [];
    let next = firstElementOf(live);
    for (const unit of units) {
      const known = unit.kind === "list" ? lists.get(unit.list) : undefined;
      if (known) {
        for (const row of known) {
          if (next !== row) return undefined;
          next = nextElementOf(next as Element);
        }
        before.push(known as Element[]);
        continue;
      }
      const els: Element[] = [];
      for (let i = 0; i < unit.count; i++) {
        if (!next) return undefined;
        els.push(next);
        next = nextElementOf(next);
      }
      before.push(els);
      if (!isTouched) continue;
      const then = unit.kind === "list" ? undefined : this.elementsThen(unit, to);
      const fits = els.every((el, i) => {
        const key = unit.kind === "list" ? this.keyThen(this.lists[unit.list], i) : this.memory.keys.of(then![i]);
        if (keysTell && key !== undefined) keysTell = keys.size < keys.add(key).size;
        return then ? this.pairing.alike(el, then[i]) : key === this.memory.keys.of(el);
      });
      if (!fits) return undefined;
    }
    if (next || (this.adoptedLive.size > 0 && before.some((els) => els.some((el) => this.adoptedLive.has(el))))) return undefined;
    return { before, placeTells: !isTouched, keysTell };
  }

  /** Undefined if two elements have the same key. */
  private byOwnKey(els: Element[]): Map<string, Element> | undefined {
    const found = new Map<string, Element>();
    for (const el of els) {
      const key = this.pairing.keyOf(el);
      if (key === undefined) continue;
      if (found.has(key)) return undefined;
      found.set(key, el);
    }
    return found;
  }

  /** The same for a page that a script changed: finds the most likely place of each element. */
  private find(
    live: Element,
    to: Element,
    units: Unit[],
    lists: KnownRows,
    had: Element[],
    unsure: boolean
  ): Found {
    const before: (Element | undefined)[][] = units.map(({ count }) => new Array(count).fill(undefined));
    const known = new Set<Element>();
    const wanted: Wanted[] = [];
    const places: [number, number][] = [];
    let keysTell = !unsure && !this.memory.hadRows(live);
    units.forEach((unit, u) => {
      if (unit.kind !== "list") {
        this.elementsThen(unit, to).forEach((el, i) => {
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
      const rowsThen = Array.from({ length: plan.key ? 1 : count }, (_, i) => i);
      const els = rowElements(plan.old!, plan.form, to, rowsThen);
      for (let i = 0; i < count; i++) {
        const key = this.keyThen(plan, i);
        if (plan.key && key === undefined) keysTell = false;
        wanted.push({ name: els[0] ? nameOf(els[0]) : "", key, el: plan.key ? undefined : els[i] });
        places.push([u, i]);
      }
    });
    const isFree = (el: Element): boolean => !known.has(el);
    let others = known.size > 0 ? had.filter(isFree) : had;
    let left = wanted.map((_, n) => n);
    const put = (n: number, el: Element | undefined): void => {
      const [u, at] = places[n];
      before[u][at] = el;
    };
    const byKey = keysTell ? this.byOwnKey(others) : undefined;
    keysTell = byKey !== undefined && differ(wanted.map(({ key }) => key));
    if (keysTell) {
      left = left.filter((n) => {
        const { name, key } = wanted[n];
        const el = units[places[n][0]].kind === "list" && key !== undefined ? byKey!.get(key) : undefined;
        if (!el || nameOf(el) !== name) return true;
        put(n, el);
        known.add(el);
        return false;
      });
      others = others.filter(isFree);
    }
    this.pairing.align(left.map((n) => wanted[n]), others).forEach((el, i) => put(left[i], el));
    return { before, keysTell };
  }

  /**
   * The rows of one list. A row that stays must be known, and it must have taken its last
   * update. Otherwise it is written from the tree and compared. Gives the rows of the page
   * that have no partner yet.
   */
  private pairRows(
    parts: RowsPart[],
    plan: RowPlan,
    rows: PageRows,
    live: Element,
    match: (live: Element | undefined, to: Element) => boolean,
    runs: Map<Element, Place[]>
  ): Element[] {
    const { from } = plan;
    const typed = this.keepTyped(parts, plan, rows, live);
    const written: RowsPart[] = [];
    for (const part of parts) {
      if (!part.kept) {
        written.push(part);
        continue;
      }
      const pieces = this.cut(part, plan, rows, live);
      if (pieces.every(({ run }) => run)) runs.set(part.el, pieces);
      else for (const row of this.fillRun(part, pieces, runs)) written.push(row);
    }
    const left = written.filter(({ el, first }) => {
      const i = from[first];
      return i < 0 || !match(rows.take(i), el);
    });
    // A row whose key is made from its content has a new key after each change.
    const { fields } = this.page.hooks;
    const free = rows.free();
    const isOther = (el: Element, to: Element): boolean => typed.has(el) && fields.isOther(el, to);
    let next = 0;
    for (const { el, first } of plan.key ? [] : left) {
      if (from[first] >= 0) continue;
      while (next < free.length) {
        const row = free[next++];
        if (!isOther(row, el) && match(row, el)) break;
      }
    }
    return free;
  }

  /**
   * A row without a key in which the user has a text goes with its record, also if a new row
   * looks more like it: a first save gives the row an id, and a new empty row comes after it.
   * Otherwise the next save goes out without the id. Gives the rows with a text.
   */
  private keepTyped(parts: RowsPart[], { from, key }: RowPlan, rows: PageRows, live: Element): Set<Element> {
    const typed = this.typedIn(live);
    if (typed.size === 0) return typed;
    const coming = parts.filter(({ first, kept }) => !kept && from[first] < 0);
    const els = coming.map(({ el }) => el);
    for (const row of typed) {
      const i = rows.els.indexOf(row);
      if (i < 0 || (key && getAttribute(row, key))) continue;
      const record = this.recordOf(row, els);
      if (!record) continue;
      const before = from.indexOf(i);
      if (before >= 0) from[before] = -1;
      from[coming[els.indexOf(record)].first] = i;
    }
    return typed;
  }

  /** The children in which the user has a text. */
  private typedIn(parent: Element): Set<Element> {
    if (!this.typed) {
      this.typed = new Map();
      for (const field of this.page.hooks.fields.typed()) {
        for (let n: Node | null = field; n && n !== this.live; n = parentOf(n)) {
          const around = parentOf(n) as Element;
          const inside = this.typed.get(around);
          if (inside?.has(n as Element)) break;
          if (inside) inside.add(n as Element);
          else this.typed.set(around, new Set([n as Element]));
        }
      }
    }
    return this.typed.get(parent) ?? new Set();
  }

  private recordOf(typed: Element, coming: readonly Element[]): Element | undefined {
    const to = this.page.hooks.fields.recordOf(typed, coming);
    if (to) this.memory.keys.give(typed, to);
    return to;
  }

  /** Whether two elements can be the same one. A record that is new gets its key only with the answer to its first save. */
  private alike(live: Element, to: Element): boolean {
    if (this.pairing.alike(live, to)) return true;
    if (getAttribute(live, "data-key") !== "" || nameOf(live) !== nameOf(to)) return false;
    if (!this.typedIn(parentOf(live) as Element).has(live) || !this.page.hooks.fields.wasSent(live)) return false;
    this.memory.keys.give(live, to);
    return true;
  }

  /**
   * Whether the update puts back what a script changed in the rows of this list. Only a
   * list whose rows are known by a data-key, with no list in them and no text between them,
   * is left alone, and only if the update itself says which of its rows changed. Page scripts depend on both: a button that says
   * "Adding..." goes back, and a translated row stays when a new one comes.
   */
  private comparesRows(plan: RowPlan, live: Element): boolean {
    let compares = this.compares.get(plan);
    if (compares === undefined) {
      const { isTop, key, old, now, form } = plan;
      const isAlone = isTop && key === "data-key" && !form.varies && isBlank(form.lead + form.end);
      compares = !isAlone || !isKeyedByDataKey(now.s!, now.d[0] ?? {}) || !!closest(live, "[lvt-guard]") || [old!, now].some(({ d }) => d.some(holdsList));
      this.compares.set(plan, compares);
    }
    return compares;
  }

  /** Divides a run into the runs that follow each other in the page. One without elements has rows that are not known. */
  private cut({ el, list, first, count }: RowsPart, plan: RowPlan, rows: PageRows, live: Element): Place[] {
    const { from } = plan;
    const { changed, kept } = this.page;
    const pieces: Place[] = [];
    const stale = rows.isKnown && this.page.staleIn(live);
    // If a script changed the children, the texts between the rows can be others too.
    const isSure = rows.isInOrder && !this.memory.isTouched(live);
    const { lead, end: tail, varies } = plan.form;
    const hasNoTexts = !isSure && !varies && lead + tail === "" && countOfNodes(live) === countOf(live);
    const isAfter = (i: number): boolean => {
      if (isSure) return true;
      if (hasNoTexts) return rows.isAfter(from[i]);
      return isBeside(rows.els[from[i] - 1]!, rows.els[from[i]]!, this.spaceBefore(plan, i, parent));
    };
    const isBack = this.page.isBack(live);
    const parent = parentOf(el) as Element;
    const stays = (i: number): boolean => {
      const row = rows.els[from[i]];
      if (!rows.isKnown || !row || (stale && stale.has(row))) return false;
      if (!isBack && !changed.has(row)) return true;
      if (this.comparesRows(plan, live)) return false;
      kept.add(row);
      return true;
    };
    const end = first + count;
    for (let i = first; i < end; ) {
      const at = from[i];
      const start = i++;
      if (!stays(start)) {
        while (i < end && !stays(i)) i++;
        pieces.push({ texts: [], row: { list, first: start } });
        continue;
      }
      while (i < end && from[i] === at + i - start && stays(i) && isAfter(i)) i++;
      pieces.push({
        texts: start === first ? [] : this.spaceBefore(plan, start, parent),
        run: rows.takeRun(at, i - start),
        row: { list, first: start },
        at: rows.placeOf(at),
      });
    }
    return pieces;
  }

  /** Writes the rows of a run from the tree, but not those that are known. */
  private fillRun(rows: RowsPart, pieces: Place[], runs: Map<Element, Place[]>): RowsPart[] {
    const plan = this.lists[rows.list];
    const parent = parentOf(rows.el) as Element;
    const endOf = (i: number): number => pieces[i + 1]?.row!.first ?? rows.first + rows.count;
    const missing = pieces.flatMap(({ run, row }, i) =>
      run ? [] : Array.from({ length: endOf(i) - row!.first }, (_, j) => row!.first + j)
    );
    const els = this.ready.get(rows) ?? rowElements(plan.now, plan.form, parent, missing);
    const looks = els.length > 0 ? findAll(parentOf(els[0]) as Element, LOOK_INSIDE) : [];
    const written: RowsPart[] = [];
    let isFirst = true;
    const put = (el: Element, first: number, count: number, kept: boolean): RowsPart => {
      if (!isFirst) for (const n of this.spaceBefore(plan, first, parent)) insertBefore(parent, cloneOf(n, true), rows.el);
      isFirst = false;
      insertBefore(parent, el, rows.el);
      const part = { ...rows, el, first, count, kept };
      this.marks!.rows.set(el, part);
      return part;
    };
    let next = 0;
    pieces.forEach((piece, i) => {
      const { first } = piece.row!;
      if (piece.run) {
        const el = cloneOf(rows.el, true) as Element;
        put(el, first, endOf(i) - first, true);
        runs.set(el, [piece]);
      } else {
        for (let row = first; row < endOf(i); row++) {
          const el = els[next++];
          if (el) written.push(put(el, row, 1, false)); // the parser leaves out a <tr> in a <div>
        }
      }
    });
    removeNode(rows.el);
    this.marks!.rows.delete(rows.el);
    // A script changed these rows, so the new HTML did not have them when the others drew themselves.
    if (someDrawBeside && written.length) this.run(parent, () => written.forEach(({ el }) => customElements.upgrade(el)));
    this.look(looks);
    return written;
  }

  /** Writes all rows of an element, for example of one without a partner. */
  private fillRows(el: Element): void {
    if (!this.open.has(el)) return;
    const { parts } = this.marks!;
    const filled = parts.get(el)?.flatMap((part) => (part.kind === "rows" && part.kept ? this.fillRun(part, [{ texts: [], row: part }], new Map()) : [part]));
    if (filled) parts.set(el, filled);
    for (const inside of elementsIn(el)) this.fillRows(inside);
    this.open.delete(el);
    chooseAsNew(el);
  }

  /** What is between a row and the one before it. */
  spaceBefore({ now, form }: RowPlan, i: number, parent: Element): ChildNode[] {
    if (form.varies) return textsBefore(now, i, form, parent);
    let space = this.spaces.get(form);
    if (!space) this.spaces.set(form, (space = textsBefore(now, i, form, parent)));
    return space;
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
    // A new custom element around an adopted one draws itself now, because it comes in the page without it.
    const around = new Set<Element>();
    for (const to of this.adopted.keys()) {
      for (let n = parentOf(to); n && n !== this.to; n = parentOf(n)) {
        if (this.classOf(n as Element) && !this.visited.has(n as Element)) around.add(n as Element);
      }
    }
    if (around.size) this.run(this.to, () => around.forEach((el) => customElements.upgrade(el)));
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

  /** A copy of a held row, such as the one that a drag library shows under the pointer. */
  private isCopy(el: Element): boolean {
    const { rows } = this.page.drag!;
    const key = this.pairing.keyOf(el);
    return key !== undefined && !rows.has(el) && Array.from(rows).some((row) => this.pairing.keyOf(row as Element) === key);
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

/** The places at these indexes take the order that their elements have in the page. */
function keepPageOrder(places: Place[], indexes: number[]): void {
  const texts = indexes.map((i) => places[i].texts);
  indexes.map((i) => places[i]).sort((a, b) => a.at! - b.at!).forEach((place, n) => {
    place.texts = texts[n];
    places[indexes[n]] = place;
  });
}

/** The rows of one list in the page, by their place in the old tree. */
class PageRows {
  private readonly taken: Uint8Array;
  private left: number;

  constructor(
    readonly els: (Element | undefined)[],
    /** The place of the first one in the page, or of each one if they do not follow each other. Undefined if only `at` has it. */
    private readonly start: number | Int32Array | undefined,
    readonly isKnown: boolean,
    private readonly at: Map<Element, number>
  ) {
    this.taken = new Uint8Array(els.length);
    this.left = els.length;
  }

  get isInOrder(): boolean {
    return typeof this.start === "number";
  }

  /** Whether this row comes directly after the one that was before it. */
  isAfter(i: number): boolean {
    const { start } = this;
    if (start instanceof Int32Array) return start[i] === start[i - 1] + 1;
    return this.placeOf(i) === this.placeOf(i - 1)! + 1;
  }

  placeOf(i: number): number | undefined {
    const { start } = this;
    if (start === undefined) return this.at.get(this.els[i]!);
    return typeof start === "number" ? start + i : start[i];
  }

  /** The caller pairs the row, or it is free again. */
  take(i: number): Element | undefined {
    const el = this.els[i];
    if (el && this.start !== undefined) this.at.set(el, this.placeOf(i)!);
    return el;
  }

  takeRun(i: number, count: number): Element[] {
    this.taken.fill(1, i, i + count);
    this.left -= count;
    return this.els.slice(i, i + count) as Element[];
  }

  /** The rows that are in no run. */
  free(): Element[] {
    const free: Element[] = [];
    if (this.left === 0) return free;
    this.els.forEach((el, i) => {
      if (el && !this.taken[i]) free.push(el);
    });
    return free;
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

export function pathsTo(els: Iterable<Node>, root: Element): Set<Node> {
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
      get(live as HTMLTemplateElement, "content").replaceChildren(...Array.from(get(to as HTMLTemplateElement, "content").childNodes));
    };
  }
  // In the page, a <noscript> has its HTML as one text. A parser without scripts makes elements of it.
  if (name === "NOSCRIPT" && firstElementOf(to) && !firstElementOf(live)) {
    const html = htmlOf(to);
    return textOf(live) === html ? null : () => set(live, "textContent", html);
  }
  return undefined;
}

/** The server added, removed and moved no row. In a list without a key, a row that changed counts as a new one. */
const hasSameRows = ({ old, now, from, form, isInRow }: RowPlan): boolean =>
  !isInRow && !form.varies && old?.d.length === now.d.length && from.every((at, i) => at === i);

/**
 * Goes over the elements of a parent and over its rows at the same time. Gives the place in
 * the page of each row that comes in its order, or -1, and the place of all other elements.
 */
function walkRows<T>(live: Element, rows: T[], of: (el: Element) => T, els?: Element[]): { places: Int32Array; others: Map<Element, number> } {
  const places = new Int32Array(rows.length).fill(-1);
  const others = new Map<Element, number>();
  let next = 0;
  let place = 0;
  for (let el = firstElementOf(live); el; el = nextElementOf(el), place++) {
    const row = of(el);
    // The row that should be here can be one that a script moved down.
    if (next + 1 < rows.length && rows[next] !== row && rows[next + 1] === row) next++;
    if (next < rows.length && rows[next] === row) {
      if (els) els[next] = el;
      places[next++] = place;
    } else others.set(el, place);
  }
  return { places, others };
}

/** Only spaces and comments. */
const isBlank = (html: string): boolean => !html.replace(/<!--[^]*?-->/g, "").trim();

/** The selectors for the elements in the HTML for which the page has a class. */
function customIn(html: string): string[] {
  const found = [...new Set(html.match(/<[a-z][^\s/>]*-[^\s/>]*|\sis=[^\s>]*/gi))].map((tag) => tag.toLowerCase().replace(/["']/g, ""));
  return found.flatMap((tag) => {
    const name = tag.replace(/^<|^\sis=/, "");
    return customElements.get(name) ? [tag[0] === "<" ? name : `[is="${name}"]`] : [];
  });
}

/** The observers that are free. A script of an element can start an update in an update. */
const free: MutationObserver[] = [];

/** What `work` changes in an element and on it. */
export function changesBy(el: Element, work: () => void): MutationRecord[] {
  const observer = free.pop() ?? new MutationObserver(() => {});
  observer.observe(el, { childList: true, subtree: true, attributes: true, characterData: true });
  work();
  const records = observer.takeRecords();
  observer.disconnect();
  free.push(observer);
  return records;
}

/** A custom element, or an element that holds any content. */
const PLAIN = /-|^(DIV|UL|OL|LI|SECTION|ARTICLE|SPAN)$/;

/** After so many, all of the others draw themselves together. */
const FEW = 10;

/**
 * Where the elements of a class draw something: in or on themselves, or beside themselves. Undefined if
 * no element did it yet. At first all elements of the class draw themselves with all of their rows,
 * because some draw nothing without rows, or without an attribute.
 */
const drew = new WeakMap<CustomElementConstructor, "inside" | "beside" | undefined>();
let someDrawBeside = false;

/** The element put something beside itself, so from now on its class draws before the client reads what is around it. */
export function drawsBeside(el: Element, kind = get(el, "constructor" as keyof Element) as unknown as CustomElementConstructor): void {
  drew.set(kind, "beside");
  someDrawBeside = true;
}

/** Whether two elements follow each other, with only these texts and comments between them. */
function isBeside(a: Element, b: Element, between: ChildNode[]): boolean {
  let n = nextOf(a);
  for (const text of between) {
    if (!n || typeOf(n) !== typeOf(text) || dataOf(n) !== dataOf(text)) return false;
    n = nextOf(n);
  }
  return n === b;
}

function differ(keys: (string | undefined)[]): boolean {
  const seen = new Set<string>();
  return keys.every((key) => key === undefined || seen.size < seen.add(key).size);
}
