import type { TreeNode } from "../types";
import {
  childAround,
  cloneOf,
  contains,
  copyAttributes,
  elementsIn,
  findAll,
  firstElementOf,
  firstOf,
  hasAttribute,
  insertBefore,
  isElement,
  isInPage,
  moveNode,
  nameOf,
  nextElementOf,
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
import type { Rendered, RowPlan } from "./render";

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
  skip(live: Element, to: Element): boolean;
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
  readonly fields: FieldRule;
}

/** Elements that start again when they move. */
const HEAVY = "iframe,video,audio,object,embed,dialog[open]";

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
  });
}

/** One element, for a row of the row path. Gives the element that is in the page. */
export function patchElement(live: Element, to: Element, page: PageBefore): Element {
  const { hooks, memory } = page;
  let now = live;
  memory.update(live, () => {
    const plan = new Plan(live, to, page);
    if (!plan.pairing.alike(live, to)) {
      const parent = parentOf(live);
      now = to;
      if (!parent) return;
      insertBefore(parent, to, live);
      hooks.added(to);
      removeNode(live);
      return;
    }
    const element = plan.planElement(live, to, undefined, page.isUnsure(live));
    plan.acrossParents();
    const change = new Change(plan, page);
    if (element) change.element(element);
    change.finish();
  });
  return now;
}

/** Writes one element as the hooks permit. `inside` changes its content, if there is something to change. */
export function writeElement(
  { live, to, refused, differs, field }: ElementPlan,
  { hooks, memory }: PageBefore,
  inside?: () => void
): void {
  if (refused) return memory.refuse(live);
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
  private arrange({ live, to, fits, end, gone, plans }: ChildrenPlan, places: Place[]): void {
    const els: Element[] = [];
    /** The place that starts at an element. An element inside a run has none. */
    const starts: (Place | undefined)[] = [];
    const fresh = new Set<Element>();
    for (const place of places) {
      if (place.run) {
        for (const el of place.run) {
          starts.push(el === place.run[0] ? place : undefined);
          els.push(el);
        }
        continue;
      }
      const el = this.elementFor(place)!;
      if (el === place.to) fresh.add(el);
      starts.push(place);
      els.push(el);
    }

    const stays = this.staying(live, els);
    /** The list of the run that goes on here, if there is one. */
    const lists: (RowPlan | undefined)[] = [];
    let list: RowPlan | undefined;
    for (const place of starts) {
      lists.push(place ? undefined : list);
      if (place) list = place.run && this.plan.lists[place.row!.list];
    }
    const spaceAt = (i: number): ChildNode[] | undefined => lists[i] && this.plan.spaceOf(lists[i]!, to);
    const untouched = els.map(
      (el, i) => fits && !!lists[i] && stays(els[i - 1]) && stays(el) && isBeside(els[i - 1], el, spaceAt(i)!)
    );

    /** Those that have their place. A new element can take itself away, or put another one around it. */
    const before: Element[] = [];
    for (const el of els) {
      let previous: Element | null = null;
      while (before.length > 0 && !(previous = childAround(live, before[before.length - 1]))) before.pop();
      const next = previous ? nextOf(previous) : firstOf(live);
      if (!stays(el) || parentOf(el) !== live) {
        if (fresh.has(el)) insertBefore(live, el, next);
        else if (el !== next && !contains(el, live)) moveNode(live, el, next);
      }
      this.placed.add(el);
      before.push(el);
    }

    let previous: Element | null = null;
    /** What comes before an element that is not here any more comes before the next one. */
    let wanted: ChildNode[] = [];
    for (let i = 0; i <= els.length; i++) {
      const next = i < els.length ? childAround(live, els[i]) : null;
      if (!untouched[i] || !previous || !next || wanted.length > 0) {
        wanted.push(...(i === els.length ? end : starts[i]?.texts ?? spaceAt(i)!));
        if (i < els.length && !next) continue;
        if (!next || next !== previous) this.setTexts(live, previous, next, wanted);
        wanted = [];
      }
      previous = next;
    }
    // The choice of a select is made after this, and it must be an option that stays.
    if (nameOf(live) === "SELECT" || nameOf(live) === "OPTGROUP") gone.forEach(removeNode);
    else for (const el of gone) this.leaving.push([el, live]);

    const rows = new Map<TreeNode, (Element | undefined)[]>();
    for (const place of places) {
      if (!place.row) continue;
      const known = this.rowsIn(rows, place.row);
      if (place.run) place.run.forEach((el, i) => (known[place.row!.first + i] = el));
      else known[place.row.first] = this.elementFor(place);
    }
    this.memory.noteRows(live, rows);

    // In the sequence of the page, because the handlers get the new elements in it.
    let done = 0;
    els.forEach((el, i) => {
      const wanted = starts[i]?.to;
      if (fresh.has(el)) return this.settle(el);
      const inside = plans[done]?.live === el ? plans[done++] : wanted && this.plan.adopted.get(wanted)?.plan;
      if (inside) this.element(inside);
    });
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
      } else removeNode(n);
      n = after;
    }
    for (; i < wanted.length; i++) insertBefore(live, cloneOf(wanted[i], true), next);
  }

  private rowsIn(rows: Map<TreeNode, (Element | undefined)[]>, { list }: RowsPart): (Element | undefined)[] {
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
      if (contains(live, parent)) insertBefore(parent, to, seat!);
      else {
        moveNode(parent, live, seat!);
        this.placed.add(live);
      }
      removeNode(seat!);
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

  /** Answers which elements stay where they are. The others move around them. */
  private staying(live: Element, els: Element[]): (el: Element) => boolean {
    let next = firstElementOf(live);
    const inOrder = els.every((el) => {
      if (parentOf(el) !== live) return true;
      while (next && next !== el) next = nextElementOf(next);
      return next !== null;
    });
    if (inOrder) return (el) => parentOf(el) === live;

    const place = new Map(elementsIn(live).map((el, i) => [el, i]));
    const here = els.filter((el) => place.has(el));
    const heavy = this.heavyIn(live);
    // One heavy element counts more than all the others, and the focus more than all heavy ones.
    const n = here.length + 1;
    const weights = (i: number): number =>
      this.page.focused.has(here[i]) ? n * n : heavy.has(here[i]) ? n : 1;
    const run = heaviestRun(here.map((el) => place.get(el)!), weights);
    const stay = new Set(here.filter((_, i) => run.has(i)));
    return (el) => stay.has(el);
  }

  /** The children of an element that hold something that a move stops or closes. */
  private heavyIn(live: Element): Set<Node> {
    const found = Array.from(findAll(live, HEAVY));
    try {
      found.push(...Array.from(findAll(live, ":popover-open")));
    } catch {
      // A browser without popovers.
    }
    return pathsTo(found, live);
  }

  /** The elements that go are last, so that others can move out of them first. */
  finish(): void {
    for (const [el, parent] of this.leaving) {
      if (!this.placed.has(el) && parentOf(el) === parent) removeNode(el);
    }
    // The browser closes a new <details> if another one of its group is open, also one that goes.
    for (const el of this.plan.opened) if (isInPage(el) && !hasAttribute(el, "open")) setAttribute(el, "open", "");
  }
}

/** Whether two elements follow each other, with only these texts and comments between them. */
function isBeside(a: Element, b: Element, between: ChildNode[]): boolean {
  let n = nextOf(a);
  for (const { nodeType, nodeValue } of between) {
    if (!n || typeOf(n) !== nodeType || n.nodeValue !== nodeValue) return false;
    n = nextOf(n);
  }
  return n === b;
}
