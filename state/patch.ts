import type { TreeNode } from "../types";
import {
  call,
  childAround,
  cloneOf,
  contains,
  copyAttributes,
  countOf,
  dataOf,
  documentOf,
  elementsIn,
  findFrom,
  firstElementOf,
  firstOf,
  get,
  hasAttribute,
  insertBefore,
  isElement,
  isEqual,
  isInPage,
  moveNode,
  nameOf,
  nearest,
  nextOf,
  parentElementOf,
  parentOf,
  previousOf,
  rectOf,
  removeNode,
  sameAttributes,
  scrollTopOf,
  set,
  setAttribute,
  textOf,
  typeOf,
} from "../utils/read-node";
import type { TextWrite } from "./direct-text";
import type { RowsPart } from "./marks";
import { PageMemory } from "./page-memory";
import { heaviestRun } from "./pairing";
import {
  changesBy, drawsBeside, NeedsAllRows, PageBefore, pathsTo, Plan, type ChildrenPlan, type ElementPlan, type Place,
} from "./patch-plan";
import type { Rendered } from "./render";

export { NeedsAllRows, PageBefore, PageMemory };

export interface FieldRule {
  /**
   * One field, <details>, dialog or popover, also one that is equal to `to`. The rule
   * calls `write` one time, which makes the element the same as `to`, with its children.
   */
  update(live: Element, to: Element, write: () => void): void;
  /** Before the first change, if elements of `root` go. A radio button can leave its group then. */
  leaving(root: Element): void;
  /** The fields with something of the user. */
  typed(): readonly Element[];
  /** The one of the new rows that is the record of a row in which the user typed, if the HTML shows it. */
  recordOf(row: Element, coming: readonly Element[]): Element | undefined;
  /** The HTML shows that this is a different record. */
  isOther(row: Element, to: Element): boolean;
  /** The page itself sent what the user typed in the row. */
  wasSent(row: Element): boolean;
}

/** The rows that a script moved while the pointer is down, and the lists that do not have the order of the server. */
export interface Drag {
  readonly rows: ReadonlySet<Node>;
  readonly lists: ReadonlySet<Node>;
  /** The page does not have the order of the server in them now. */
  owe(): void;
  /** The server sorts this list. True: the pointer is down on something in it, and a click needs it there at the release too. */
  keepsOrder(list: Element): boolean;
}

export interface PatchHooks {
  /** Undefined if each list has the order of the server. */
  readonly drag?: Drag;
  /** Undefined if the pointer is not down. */
  readonly held?: Drag;
  /** True: leave the element and all that is in it. It is not behind. */
  skip(live: Element): boolean;
  /**
   * False: the page refuses the update of this element and of all that is in it.
   * Asked one time for one patch, before the first change.
   */
  guard(live: Element, to: () => Element): boolean;
  /** Writes on `to` what the client owns on `live`. True if it wrote something. */
  own(live: Element, to: Element): boolean;
  /** The elements in `root` on which `own` has something to do. */
  owned(root: Element): Iterable<Element>;
  /** Before the attributes of an element change. */
  before(live: Element, to: Element): void;
  /** One call for the top of each new part, when it is in the page. */
  added(el: Element): void;
  /** One call before the many changes of a large update. */
  many(): void;
  readonly fields: FieldRule;
}

/** Elements that start again when they move. */
const HEAVY = "iframe,video,audio,object,embed,dialog[open]";
/** With more moves than this, nobody watches the scripts that run during an update. */
const MANY = 50;

/** The children of `live` become the children of `to`. Gives the texts that it wrote, if it wrote nothing else. */
export function patch(
  live: Element,
  to: Element,
  hooks: PatchHooks,
  memory: PageMemory,
  rendered?: Rendered
): readonly TextWrite[] | undefined {
  // It throws NeedsAllRows before it changes something, so the page is not broken then.
  const page = new PageBefore(live, hooks, memory);
  const plan = new Plan(live, to, page, rendered);
  let wrote: readonly TextWrite[] | undefined;
  memory.update(live, () => {
    const children = plan.planChildren(live, to, false, page.isUnsure(live));
    plan.acrossParents();
    if (plan.takesElementsAway) hooks.fields.leaving(live);
    holdScroll(plan.sorted);
    const change = new Change(plan, page);
    if (children) change.children(children);
    change.finish();
    memory.compared(live, page.kept);
    if (!rendered || rendered.marks + rendered.lists.length === 0) memory.sawAll();
    if (change.isOnlyTexts && !plan.changesDrawn) wrote = change.texts;
    if (!rendered?.onlyRows) memory.hasDrawn = plan.hasDrawn;
  });
  return wrote;
}

/** Elements that keep their scroll position until the next frame. */
let hold: { readonly els: ReadonlySet<Element>; end(): void } | undefined;

/**
 * These elements keep their scroll position when the browser makes the next layout. To read or
 * write the position after the change makes that layout at once, and in a long list it takes most
 * of the time. It starts before the change, because a script of the page can read the layout during
 * the change. An animation, because it changes no attribute that the page or the client watches.
 */
function holdScroll(sorted: Plan["sorted"]): void {
  // Nobody saw the page since the last sort. To look where its rows are now needs a layout.
  if (sorted.length > 0 && sorted.every(({ live }) => hold && nearest(live, hold.els))) return;
  hold?.end();
  const els = scrolledAround(sorted);
  if (els.size === 0 || !("animate" in Element.prototype)) return;
  const holds = Array.from(els, (el) => call(el, "animate", { overflowAnchor: ["none", "none"] }, { duration: 1e9 }));
  const frame = requestAnimationFrame(() => hold?.end());
  hold = {
    els,
    end() {
      hold = undefined;
      cancelAnimationFrame(frame);
      els.forEach(scrollTopOf); // the layout, which comes now in any case
      for (const one of holds) one.finish();
    },
  };
}

/**
 * What the user scrolled around these lists, if a row above the user comes below. When a row
 * comes above the user, the browser keeps the row at the top where it is. After a sort it does
 * so too, and then the page jumps to the place where this row went.
 */
function scrolledAround(sorted: Plan["sorted"]): Set<Element> {
  const found = new Set<Element>();
  for (const { live, places } of sorted) {
    for (let el: Element | null = live; el; el = parentElementOf(el)) {
      // The position in a box with `column-reverse` is below zero.
      if (!found.has(el) && scrollTopOf(el) !== 0 && isSorted(rowsDownTo(live, el), places)) found.add(el);
    }
  }
  return found;
}

/** Whether one of the rows comes after the last one. */
function isSorted(rows: Element[], places: Place[]): boolean {
  const last = rows.pop();
  const above = new Set(rows);
  let isPast = false;
  for (const { run, live } of places) {
    for (const el of run ?? [live]) {
      if (!el) continue;
      if (isPast && above.has(el)) return true;
      isPast ||= el === last;
    }
  }
  return false;
}

/** The children from the first one to the one at the edge of the box: its top, or its bottom if the list goes up. */
function rowsDownTo(list: Element, box: Element): Element[] {
  const rows = elementsIn(list);
  const isPage = box === documentOf(box).scrollingElement;
  const goesUp = getComputedStyle(list).flexDirection === "column-reverse";
  const edge = goesUp ? (isPage ? get(box, "clientHeight") : rectOf(box).bottom) : isPage ? 0 : rectOf(box).top;
  let [from, to] = [0, rows.length];
  while (from < to) {
    const middle = (from + to) >> 1;
    const { top, bottom } = rectOf(rows[middle]);
    if (goesUp ? top < edge : bottom > edge) to = middle;
    else from = middle + 1;
  }
  return rows.slice(0, from + 1);
}

/** Writes one element as the hooks permit. True if it wrote attributes, or if the page refused it. `inside` changes its content, if there is something to change. */
function writeElement(
  plan: ElementPlan,
  { hooks, memory }: PageBefore,
  inside?: (redrawn: boolean) => void
): boolean {
  const { live, to, refused, differs, field } = plan;
  if (refused) {
    memory.refuse(live, refused);
    return true;
  }
  const newAttributes = differs && !sameAttributes(live, to);
  if (newAttributes) hooks.before(live, to);
  const write = (): void => {
    const redrawn = newAttributes && copyTo(plan);
    inside?.(redrawn);
  };
  if (field) hooks.fields.update(live, to, write);
  else write();
  return newAttributes;
}

/**
 * Gives an element the attributes of the new HTML. True if this made a custom element change its own
 * content in a way that the plan does not know. An attribute or a text that the plan writes too gets
 * the value of the plan after this.
 */
function copyTo(plan: ElementPlan): boolean {
  const { live, to, draws } = plan;
  const beside = [previousOf(live), nextOf(live)];
  const copy = (): void => {
    copyAttributes(live, to);
    if (previousOf(live) !== beside[0] || nextOf(live) !== beside[1]) drawsBeside(live);
  };
  if (draws && firstElementOf(live)) {
    const changes = changesBy(live, copy).filter(({ type, target }) => type !== "attributes" || target !== live);
    if (changes.length === 0 || changes.some(({ type }) => type === "childList")) return changes.length > 0;
    const planned = new Set<Node>();
    notePlanned(plan.inside, planned);
    return changes.some(({ target }) => !planned.has(target));
  }
  const text = draws ? textOf(live) : null;
  copy();
  return draws && (firstElementOf(live) !== null || textOf(live) !== text);
}

/** The elements and the texts that a plan writes. */
function notePlanned(plan: ChildrenPlan | undefined, into: Set<Node>): void {
  if (!plan) return;
  for (const [text] of plan.texts) into.add(text);
  for (const one of plan.places?.map((place) => place.plan) ?? plan.plans) {
    if (!one || one.refused) continue;
    if (one.differs && !one.field) into.add(one.live);
    notePlanned(one.inside, into);
  }
}

/** Carries out a plan. A script of the page can run here, and move or remove elements. */
class Change {
  /** Gone elements whose parent did change. */
  private readonly leaving: [Element, Element][] = [];
  private readonly placed = new Set<Element>();
  readonly texts: TextWrite[] = [];
  /** It wrote no attribute and no content as a whole, and no node came, went or moved. */
  isOnlyTexts = true;
  /** How many elements came or moved. */
  private moves = 0;
  private readonly hooks: PatchHooks;
  private readonly memory: PageMemory;

  constructor(
    private readonly plan: Plan,
    private readonly page: PageBefore
  ) {
    ({ hooks: this.hooks, memory: this.memory } = page);
  }

  element(plan: ElementPlan): void {
    const { live, to, content, inside } = plan;
    const writeInside = (redrawn: boolean): void => {
      if (redrawn) return this.drewAgain(live, to);
      content?.();
      if (inside) this.children(inside);
    };
    if (writeElement(plan, this.page, content || inside || plan.draws ? writeInside : undefined) || content) this.isOnlyTexts = false;
  }

  /** The new attributes made a custom element draw itself, so its content is not the one of the plan. */
  private drewAgain(live: Element, to: Element): void {
    if (isEqual(live, to)) return;
    const plan = new Plan(live, to, this.page);
    const children = plan.planChildren(live, to, false, true);
    plan.acrossParents();
    const change = new Change(plan, this.page);
    if (children) change.children(children);
    change.finish();
  }

  children(plan: ChildrenPlan): void {
    for (const [text, value] of plan.texts) this.write(text, value);
    if (plan.places) return this.arrange(plan, plan.places);
    if (plan.plans.some(({ differs }) => differs)) this.memory.noteRows(plan.live, new Map());
    for (const inside of plan.plans) this.element(inside);
  }

  /** Puts each element at its place, then the texts between them, and then what is in them. */
  private arrange({ live, to, end, gone }: ChildrenPlan, places: Place[]): void {
    let isInOrder = true;
    let last = -1;
    const segments = places.map((place): Segment => {
      const el = place.run ? undefined : this.elementFor(place);
      const isNew = el !== undefined && el === place.to;
      if (!isNew) {
        if (place.at === undefined || place.at <= last) isInOrder = false;
        else last = place.at;
      }
      return { place, els: place.run ?? [el!], isNew, stays: !isNew };
    });
    if (!isInOrder) this.decideMoves(live, segments);
    this.place(live, segments, gone);

    let previous: Element | null = null;
    /** What comes before an element that is not here any more comes before the next one. */
    let wanted: ChildNode[] = [];
    const goTo = (next: Element | null, texts: ChildNode[], isLast = false): void => {
      wanted.push(...texts);
      if (!next && !isLast) return;
      if (!next || next !== previous) this.setTexts(live, previous, next, wanted);
      wanted = [];
      previous = next;
    };
    for (const { place, els, stays } of segments) {
      goTo(childAround(live, els[0]), place.texts);
      if (els.length === 1) continue;
      if (stays) previous = childAround(live, els[els.length - 1]) ?? previous;
      else {
        const { list, first } = place.row!;
        for (let i = 1; i < els.length; i++) goTo(childAround(live, els[i]), this.plan.spaceBefore(this.plan.lists[list], first + i, to));
      }
    }
    goTo(null, end, true);
    // The choice of a select is made after this, and it must be an option that stays.
    if (nameOf(live) === "SELECT" || nameOf(live) === "OPTGROUP") for (const el of gone) this.remove(el);
    else for (const el of gone) this.leaving.push([el, live]);

    this.memory.noteRows(live, this.rowsOf(segments));

    // In the sequence of the page, because the handlers get the new elements in it.
    for (const { place, els, isNew } of segments) {
      if (isNew) this.settle(els[0]);
      else {
        const inside = place.plan ?? (place.to && this.plan.adopted.get(place.to)?.plan);
        if (inside) this.element(inside);
      }
    }
  }

  /**
   * Those that come are at their place after it, and those that go are still there. An element
   * comes after those that go. If one of them has the focus, Tab then goes to the new element.
   */
  private place(live: Element, segments: Segment[], leaving: Element[]): void {
    const gone = new Set<Node>(leaving);
    const before = this.moves;
    for (const { els, stays } of segments) if (!stays) this.moves += els.length;
    if (this.moves > MANY && before <= MANY) this.hooks.many();
    /** What the last new element came before. */
    let after: Node | null | undefined;
    for (let s = 0; s < segments.length; s++) {
      const { els, isNew, stays } = segments[s];
      if (stays && parentOf(els[0]) === live) {
        after = undefined;
        this.placed.add(els[0]).add(els[els.length - 1]);
        continue;
      }
      let previous = lastBefore(live, segments, s);
      for (const el of els) {
        // An element can put another one beside itself when it comes in the page. The next one comes after both.
        const next = after === null || (after && parentOf(after) === live) ? after : afterGone(previous ? nextOf(previous) : firstOf(live), gone);
        after = isNew ? next : undefined;
        const { drag } = this.page;
        if (isNew) this.insert(live, el, next);
        else if (el !== next && !contains(el, live)) {
          if (drag?.rows.has(el)) drag.owe();
          else this.move(live, el, next);
        }
        this.placed.add(el);
        previous = childAround(live, el) ?? previous;
      }
    }
  }

  private rowsOf(segments: Segment[]): Map<TreeNode, (Element | undefined)[]> {
    const rows = new Map<TreeNode, (Element | undefined)[]>();
    for (const { place, els } of segments) {
      if (!place.row) continue;
      const { now } = this.plan.lists[place.row.list];
      const { first } = place.row;
      if (els.length === now.d.length) rows.set(now, els);
      else {
        const known = this.rowsIn(rows, place.row);
        for (let i = 0; i < els.length; i++) known[first + i] = els[i];
      }
    }
    return rows;
  }

  /** The element of the page, or a new one. */
  private elementFor({ live, to }: Place): Element | undefined {
    return live ?? this.plan.adopted.get(to!)?.live ?? to;
  }

  /** The texts and comments between two elements become copies of `wanted`. Elements that go stay for now. */
  private setTexts(live: Element, previous: Element | null, next: Element | null, wanted: ChildNode[]): void {
    let i = 0;
    for (let n = previous ? nextOf(previous) : firstOf(live); n && n !== next; ) {
      const after = nextOf(n);
      if (isElement(n)) {
        if (this.placed.has(n)) break; // a script changed the order
      } else if (i < wanted.length && typeOf(n) === typeOf(wanted[i])) {
        this.write(n, dataOf(wanted[i]));
        i++;
      } else this.remove(n);
      n = after;
    }
    for (; i < wanted.length; i++) this.insert(live, cloneOf(wanted[i], true), next);
  }

  private rowsIn(rows: Map<TreeNode, (Element | undefined)[]>, { list }: Pick<RowsPart, "list">): (Element | undefined)[] {
    const { now } = this.plan.lists[list];
    let known = rows.get(now);
    if (!known) rows.set(now, (known = new Array(now.d.length).fill(undefined)));
    return known;
  }

  /** A new part is in the page: elements that it had before take their place in it. */
  private settle(top: Element): void {
    const inside = this.plan.adoptedIn.get(top) ?? [];
    for (const { live, to, seat } of inside) {
      const parent = parentOf(seat!) as Element | null;
      if (!parent) continue;
      if (contains(live, parent)) this.insert(parent, to, seat!);
      else {
        this.move(parent, live, seat!);
        this.placed.add(live);
      }
      this.remove(seat!);
    }
    for (const parent of this.plan.listsIn.get(top) ?? []) {
      const rows = new Map<TreeNode, (Element | undefined)[]>();
      for (const part of this.plan.marks!.parts.get(parent)!) {
        const els = part.kind === "slot" ? part.els : part.kind === "empty" ? [] : [part.el];
        for (const el of els) {
          const row = this.plan.marks!.rows.get(el);
          if (row) this.rowsIn(rows, row)[row.first] = this.plan.adopted.get(el)?.live ?? el;
        }
      }
      this.memory.noteRows(parent, rows);
    }
    this.hooks.added(top);
    for (const { plan } of inside) if (plan) this.element(plan);
  }

  /** Decides which elements stay where they are. The others move around them. */
  private decideMoves(live: Element, segments: Segment[]): void {
    const here = segments.filter((segment) => {
      segment.stays &&= parentOf(segment.els[0]) === live;
      return segment.stays;
    });
    let at = here.map(({ place }) => place.at);
    if (at.includes(undefined)) {
      const places = new Map(elementsIn(live).map((el, i) => [el, i]));
      at = here.map(({ els }) => places.get(els[0]));
    }
    const order = at as number[];
    if (order.every((place, i) => i === 0 || order[i - 1] < place)) return;
    const decide = (weight: (i: number) => number): Segment[] => {
      const run = heaviestRun(order, weight);
      return here.filter((segment, i) => !(segment.stays = run.has(i)));
    };
    const moving = decide((i) => here[i].els.length);
    const { focused } = this.page;
    const heavy = this.heavyIn(live, moving);
    if (heavy.size === 0 && !moving.some(({ els }) => els.some((el) => focused.has(el)))) return;
    // One heavy element counts more than all the others, and the focus more than all heavy ones.
    const n = here.reduce((sum, { els }) => sum + els.length, 1);
    const all = this.heavyIn(live, [{ els: elementsIn(live) }]);
    decide((i) => here[i].els.reduce((sum, el) => sum + (focused.has(el) ? n * n : all.has(el) ? n : 1), 0));
  }

  /** The children of an element that hold something that a move stops or closes. */
  private heavyIn(live: Element, segments: Pick<Segment, "els">[]): Set<Node> {
    const moving = segments.flatMap(({ els }) => els);
    // One search in all of them is quicker than one in each of many.
    const tops = moving.length * 4 > countOf(live) ? [live] : moving;
    const found = tops.flatMap((el) => findHeavy(el));
    const paths = pathsTo(found, live);
    return new Set(moving.filter((el) => paths.has(el)));
  }

  private write(text: ChildNode, value: string | null): void {
    const was = dataOf(text);
    if (was === value) return;
    this.texts.push([text, was, value]);
    set(text, "nodeValue", value);
  }

  private insert(parent: Node, node: Node, next: Node | null): void {
    this.isOnlyTexts = false;
    this.memory.changes(parent);
    insertBefore(parent, node, next);
  }

  private move(parent: Element, node: Node, next: Node | null): void {
    this.isOnlyTexts = false;
    this.memory.changes(parentOf(node));
    this.memory.changes(parent);
    moveNode(parent, node, next);
  }

  private remove(node: ChildNode): void {
    this.isOnlyTexts = false;
    this.memory.changes(parentOf(node));
    removeNode(node);
  }

  /** The elements that go are last, so that others can move out of them first. */
  finish(): void {
    for (const [el, parent] of this.leaving) {
      if (!this.placed.has(el) && parentOf(el) === parent) this.remove(el);
    }
    // The browser closes a new <details> if another one of its group is open, also one that goes.
    for (const el of this.plan.opened) if (isInPage(el) && !hasAttribute(el, "open")) setAttribute(el, "open", "");
  }
}

/** Elements beside each other that move or stay together. */
interface Segment {
  place: Place;
  els: Element[];
  isNew: boolean;
  stays: boolean;
}

/** The last element before a segment that is still in the parent. A new element can take itself away, or put another one around it. */
function lastBefore(live: Element, segments: Segment[], s: number): Element | null {
  while (s-- > 0) {
    const { els } = segments[s];
    for (let i = els.length - 1; i >= 0; i--) {
      const child = childAround(live, els[i]);
      if (child) return child;
    }
  }
  return null;
}

/** The place after the elements that go, or `next` if none of them is there. */
function afterGone(next: Node | null, gone: Set<Node>): Node | null {
  if (!gone.size) return next;
  let place = next;
  for (let n = next; n && (gone.has(n) || !isElement(n)); n = nextOf(n)) if (gone.has(n)) place = nextOf(n);
  return place;
}

function findHeavy(el: Element): Element[] {
  const found = findFrom(el, HEAVY);
  try {
    found.push(...findFrom(el, ":popover-open"));
  } catch {
    // A browser without popovers.
  }
  return found;
}
