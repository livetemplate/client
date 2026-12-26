import type { TreeNode } from "../types";
import {
  childAround,
  cloneOf,
  contains,
  copyAttributes,
  countOf,
  elementsIn,
  findFrom,
  firstOf,
  hasAttribute,
  insertBefore,
  isElement,
  isInPage,
  moveNode,
  nameOf,
  nextOf,
  parentOf,
  removeNode,
  sameAttributes,
  setAttribute,
  typeOf,
} from "../utils/read-node";
import { rememberTicks } from "../utils/radio-groups";
import type { RowsPart } from "./marks";
import { PageMemory } from "./page-memory";
import { heaviestRun } from "./pairing";
import {
  NeedsAllRows, PageBefore, pathsTo, Plan, type ChildrenPlan, type ElementPlan, type Place,
} from "./patch-plan";
import type { Rendered } from "./render";

export { NeedsAllRows, PageBefore, PageMemory };

export interface FieldRule {
  /**
   * One field, <details>, dialog or popover. `write` makes the element the same as
   * `to`, with its children. The rule calls it one time or not at all, and it can act
   * before and after it. Patch calls it during the change, also for a field that is
   * equal to `to`. False: the page does not show all of `to`, and the element is
   * behind. It is behind too if the rule did not call `write` and there was a change.
   */
  update(live: Element, to: Element, write: () => void): boolean;
}

export interface PatchHooks {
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

/** The children of `live` become the children of `to`. */
export function patch(
  live: Element,
  to: Element,
  hooks: PatchHooks,
  memory: PageMemory,
  rendered?: Rendered
): void {
  // It throws NeedsAllRows before it changes something, so the page is not broken then.
  const page = new PageBefore(live, hooks, memory);
  const plan = new Plan(live, to, page, rendered);
  memory.update(live, () => {
    const children = plan.planChildren(live, to, false, page.isUnsure(live));
    plan.acrossParents();
    const restoreTicks = plan.takesElementsAway ? rememberTicks(live) : undefined;
    const change = new Change(plan, page);
    if (children) change.children(children);
    change.finish();
    restoreTicks?.();
    if (!rendered || rendered.marks + rendered.lists.length === 0) memory.sawAll();
  });
}

/** Writes one element as the hooks permit. `inside` changes its content, if there is something to change. */
function writeElement(
  { live, to, refused, inFull, differs, field }: ElementPlan,
  { hooks, memory }: PageBefore,
  inside?: () => void
): void {
  if (refused) return memory.refuse(live, inFull);
  const newAttributes = differs && !sameAttributes(live, to);
  if (newAttributes) hooks.before(live, to);
  let written = false;
  const write = (): void => {
    if (written) return;
    written = true;
    if (newAttributes) copyAttributes(live, to);
    inside?.();
  };
  if (!field) write();
  else if (!hooks.fields.update(live, to, write) || (!written && (differs || inside))) memory.refuse(live);
}

/** Carries out a plan. A script of the page can run here, and move or remove elements. */
class Change {
  /** Gone elements whose parent did change. */
  private readonly leaving: [Element, Element][] = [];
  private readonly placed = new Set<Element>();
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
    const { content, inside } = plan;
    const writeInside = (): void => {
      content?.();
      if (inside) this.children(inside);
    };
    writeElement(plan, this.page, content || inside ? writeInside : undefined);
  }

  children(plan: ChildrenPlan): void {
    for (const [text, value] of plan.texts) if (text.nodeValue !== value) text.nodeValue = value;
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
    this.place(live, segments);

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

  /** Those that come are at their place after it, and those that go are still there. */
  private place(live: Element, segments: Segment[]): void {
    const before = this.moves;
    for (const { els, stays } of segments) if (!stays) this.moves += els.length;
    if (this.moves > MANY && before <= MANY) this.hooks.many();
    for (let s = 0; s < segments.length; s++) {
      const { els, isNew, stays } = segments[s];
      if (stays && parentOf(els[0]) === live) {
        this.placed.add(els[0]).add(els[els.length - 1]);
        continue;
      }
      let previous = lastBefore(live, segments, s);
      for (const el of els) {
        const next = previous ? nextOf(previous) : firstOf(live);
        if (isNew) this.insert(live, el, next);
        else if (el !== next && !contains(el, live)) this.move(live, el, next);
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
        if (n.nodeValue !== wanted[i].nodeValue) n.nodeValue = wanted[i].nodeValue;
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

  private insert(parent: Node, node: Node, next: Node | null): void {
    this.memory.changes(parent);
    insertBefore(parent, node, next);
  }

  private move(parent: Element, node: Node, next: Node | null): void {
    this.memory.changes(parentOf(node));
    this.memory.changes(parent);
    moveNode(parent, node, next);
  }

  private remove(node: ChildNode): void {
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

function findHeavy(el: Element): Element[] {
  const found = findFrom(el, HEAVY);
  try {
    found.push(...findFrom(el, ":popover-open"));
  } catch {
    // A browser without popovers.
  }
  return found;
}
