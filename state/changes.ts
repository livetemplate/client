import { countOf, findFrom, isElement, isInPage, matches, parentElementOf } from "../utils/read-node";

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
  private enough = 1000;
  private isPatch = false;
  private readonly observer = new MutationObserver((records) => this.note(records));

  constructor(readonly element: Element) {}

  /** Notes each element that comes into the page. */
  watch(): this {
    this.parents ??= new Map();
    this.observer.observe(this.element, { childList: true, subtree: true });
    return this;
  }

  /** How often the children of each element changed since the last call. Undefined if any can have changed. */
  takeParents(): Map<Node, number> | undefined {
    this.note(this.observer.takeRecords());
    const { parents } = this;
    this.parents = undefined;
    return parents;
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
    if (!this.parents || this.parents.size < this.enough) return;
    for (const n of this.parents.keys()) if (!isInPage(n)) this.parents.delete(n);
    this.enough = Math.max(1000, 2 * this.parents.size);
  }

  private note(records: MutationRecord[]): void {
    if (!this.isPatch) this.forgetGone();
    for (const { target, addedNodes, removedNodes } of records) {
      this.parents?.set(target, (this.parents.get(target) ?? 0) + 1);
      if (this.isPatch) continue;
      removedNodes.forEach((n) => this.roots.delete(n as Element));
      addedNodes.forEach((n) => {
        if (isElement(n)) this.add(n);
      });
    }
  }
}
