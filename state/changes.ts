import { countOf, findFrom, isElement, isInPage, matches, parentElementOf } from "../utils/read-node";

/** With so many notes, those go that are of elements outside the page. */
const FEW = 100;

/**
 * The elements that can need a handler since the last look for lvt-* attributes:
 * those that an update, a script or a handler added, and those that an update changed.
 */
export class Changes {
  /** The elements that got a new lvt-* attribute. */
  readonly touched = new Set<Element>();
  /** The elements with a name that changed in another way. */
  readonly named = new Set<Element>();
  /** The new elements, without those inside another new one. */
  private readonly roots = new Set<Element>();
  /** How often the children of each element changed. Undefined if it did not watch all the time. */
  private parents: Map<Node, number> | undefined;
  /** The nodes that a script changed: the children, an attribute or the text. */
  private changed = new Set<Node>();
  private enough = FEW;
  private isPatch = false;
  private readonly observer = new MutationObserver((records) => this.note(records));

  constructor(readonly element: Element) {}

  /** Notes each element that comes into the page. `all`: also each attribute and each text that changes. */
  watch(all = false): this {
    this.parents ??= new Map();
    this.observer.observe(this.element, { childList: true, subtree: true, attributes: all, characterData: all });
    return this;
  }

  /** How often the children of each element changed since the last call. Undefined if any can have changed. */
  takeParents(): Map<Node, number> | undefined {
    this.note(this.observer.takeRecords());
    const { parents } = this;
    this.parents = undefined;
    return parents;
  }

  /** The nodes that a script changed since the last call. */
  takeChanged(): Set<Node> {
    this.note(this.observer.takeRecords());
    const { changed } = this;
    this.changed = new Set();
    return changed;
  }

  /**
   * A patch comes, and it calls add itself. If a script added an element, all changes
   * are noted, because the patch can move a field out of it.
   */
  patch(): void {
    this.isPatch = this.roots.size === 0;
    this.parents = new Map();
    this.watch();
  }

  /** A patch makes many changes: with the observer, a sort of 10,000 rows takes 100 ms longer. */
  many(): void {
    if (this.isPatch) this.stop();
  }

  /** The same for the time of the patch: its own changes, and those of scripts during it. */
  patched(): Map<Node, number> | undefined {
    const parents = this.takeParents();
    this.isPatch = false;
    return parents;
  }

  stop(): void {
    this.observer.disconnect();
    this.parents = undefined;
  }

  /** Looks at an element and those inside it, as if it is new. */
  add(el: Element): void {
    for (let n: Element | null = el; n && n !== this.element; n = parentElementOf(n)) {
      if (this.roots.has(n)) return;
    }
    this.roots.add(el);
  }

  get any(): boolean {
    this.note(this.observer.takeRecords());
    return this.roots.size > 0 || this.touched.size > 0;
  }

  /** The elements that match and that are still in the page. */
  find(selector: string): Element[] {
    const own = [...this.touched, ...this.named].filter((el) => matches(el, selector));
    const inside = this.places().flatMap((el) => findFrom(el, selector));
    return Array.from(new Set([...own, ...inside])).filter(isInPage);
  }

  /**
   * Elements that together have each new one in them. When a quarter of the children
   * of an element are new, it stands for them, because one search in it is quicker
   * than a search in each new child.
   */
  places(): Element[] {
    this.note(this.observer.takeRecords());
    const crowded = new Map<Element | null, number>();
    for (const el of this.roots) {
      const parent = parentElementOf(el);
      crowded.set(parent, (crowded.get(parent) ?? 0) + 1);
    }
    crowded.forEach((n, parent) => {
      if (!parent || n === 1 || n * 4 < countOf(parent)) crowded.delete(parent);
    });
    // In the sequence of the new elements, because the handlers get them in it.
    return Array.from(
      new Set(Array.from(this.roots, (el) => {
        const parent = parentElementOf(el);
        return parent && crowded.has(parent) ? parent : el;
      }))
    );
  }

  /** On a page without updates, a script can make new elements for hours. */
  private forgetGone(): void {
    const all = [this.parents ?? new Map<Node, number>(), this.changed, this.roots];
    if (all.every(({ size }) => size < this.enough)) return;
    for (const nodes of all) for (const n of nodes.keys()) if (!isInPage(n)) nodes.delete(n as Element);
    this.enough = Math.max(FEW, ...all.map(({ size }) => 2 * size));
  }

  private note(records: MutationRecord[]): void {
    // The text that the user types in such an element is no change of a script.
    const active = this.isPatch || records.length === 0 ? null : (document.activeElement as HTMLElement | null);
    const editor = active?.isContentEditable ? active : null;
    for (const { type, target, addedNodes, removedNodes } of records) {
      // A chart that draws itself again and again leaves many elements that nobody needs.
      const isHere = this.isPatch || isInPage(target);
      if (isHere && !this.isPatch && !editor?.contains(target)) this.changed.add(target);
      if (type !== "childList") continue;
      if (isHere) this.parents?.set(target, (this.parents.get(target) ?? 0) + 1);
      if (this.isPatch) continue;
      removedNodes.forEach((n) => {
        this.roots.delete(n as Element);
        if (isInPage(n)) return; // it moved
        this.changed.delete(n);
        this.parents?.delete(n);
      });
      addedNodes.forEach((n) => {
        if (isElement(n)) this.add(n);
      });
    }
    if (!this.isPatch) this.forgetGone();
  }
}
