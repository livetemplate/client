import { matches, parentElementOf, queryAll } from "../dom/form-methods";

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
  private readonly observer = new MutationObserver((records) => this.note(records));

  constructor(readonly element: Element) {
    this.watch();
  }

  /** Notes each element that comes into the page. */
  watch(): void {
    this.observer.observe(this.element, { childList: true, subtree: true });
  }

  /**
   * A patch comes, and it calls add itself: with the observer, a sort of 10,000 rows
   * takes 100 ms longer. The observer stays if a script added an element, because the
   * patch can move a field out of it.
   */
  patch(): void {
    this.note(this.observer.takeRecords());
    if (this.roots.size === 0) this.stop();
  }

  stop(): void {
    this.observer.disconnect();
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
    const inside = this.places().flatMap((el) => [
      ...(matches(el, selector) ? [el] : []),
      ...queryAll(el, selector),
    ]);
    return Array.from(new Set([...own, ...inside])).filter((el) => el.isConnected);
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
      if (!parent || n === 1 || n * 4 < parent.childElementCount) crowded.delete(parent);
    });
    // In the sequence of the new elements, because the handlers get them in it.
    return Array.from(
      new Set(
        Array.from(this.roots, (el) => {
          const parent = parentElementOf(el);
          return parent && crowded.has(parent) ? parent : el;
        })
      )
    );
  }

  private note(records: MutationRecord[]): void {
    for (const { addedNodes, removedNodes } of records) {
      removedNodes.forEach((n) => this.roots.delete(n as Element));
      addedNodes.forEach((n) => {
        if (n.nodeType === Node.ELEMENT_NODE) this.add(n as Element);
      });
    }
  }
}
