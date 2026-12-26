import type { TreeNode } from "../types";
import type { NodeKeys } from "../utils/node-key";
import { contains, isInPage } from "../utils/read-node";

/** What Patch remembers of one page. */
export class PageMemory {
  /** The elements that did not take their last update. */
  private readonly refused = new Set<Element>();
  /** The elements whose update stopped with an error, so any part of them can be old. */
  private readonly broken = new Set<Element>();
  /** The elements that the client left alone, so their content can be old. */
  private left = new WeakSet<Element>();
  /** The rows of a list, by the list in the tree. */
  private rows = new WeakMap<TreeNode, { parent: Element; els: (Element | undefined)[] }>();
  private lists = new WeakMap<Element, TreeNode[]>();
  private changing = false;
  /** An error made it forget the rows, so a script can have moved one that was known. */
  private forgot = false;

  constructor(readonly keys: NodeKeys) {}

  /**
   * True if an element did not take its last update, so an equal tree must run Patch too.
   * `waits`: the reason still holds, so Patch would leave the element as it is again.
   */
  isBehind(waits: (el: Element) => boolean = () => false): boolean {
    return [...this.broken].some(isInPage) || [...this.refused].some((el) => isInPage(el) && !waits(el));
  }

  /**
   * Runs one update of what is in `root`. If it stops with an error, the page can have a
   * part of it. Then no row is known, and the next update compares all that is in `root`.
   */
  update(root: Element, work: () => void): void {
    if (this.changing) throw new Error("an update came while another one changes the page");
    this.changing = true;
    try {
      work();
      this.broken.delete(root);
    } catch (err) {
      this.broke(root);
      throw err;
    } finally {
      this.changing = false;
    }
  }

  /** An error stopped the change of what is in `root`. */
  broke(root: Element): void {
    this.broken.add(root);
    this.rows = new WeakMap();
    this.lists = new WeakMap();
    this.forgot = true;
  }

  /** The elements in `root` that can have old content. Those that are not in the page any more go. */
  refusedIn(root: Element): Element[] {
    for (const els of [this.refused, this.broken]) {
      for (const el of els) if (!contains(root, el) && !isInPage(el)) els.delete(el);
    }
    return [...this.refused, ...this.broken].filter((el) => contains(root, el));
  }

  refuse(el: Element): void {
    this.refused.add(el);
  }

  took(el: Element): void {
    this.refused.delete(el);
    this.broken.delete(el);
  }

  /** `isStale`: something in it did not take its last update. That is not the client's concern any more. */
  leave(el: Element, isStale: boolean): void {
    this.left.add(el);
    if (isStale) for (const inside of this.refusedIn(el)) this.took(inside);
  }

  /** Whether the client left this element alone the last time. */
  wasLeft(el: Element): boolean {
    return this.left.delete(el);
  }

  rowsOf(list: TreeNode | undefined, parent: Element): (Element | undefined)[] | undefined {
    const known = list && this.rows.get(list);
    return known?.parent === parent ? known.els : undefined;
  }

  /** Whether an update noted rows in this element. Then the key of another row there says nothing. */
  hadRows(parent: Element): boolean {
    return this.forgot || this.lists.has(parent);
  }

  /** The children of an element changed, and these are the rows of its lists now. */
  noteRows(parent: Element, now: Map<TreeNode, (Element | undefined)[]>): void {
    for (const list of this.lists.get(parent) ?? []) {
      if (!now.has(list) && this.rows.get(list)?.parent === parent) this.rows.delete(list);
    }
    if (now.size === 0) this.lists.delete(parent);
    else this.lists.set(parent, [...now.keys()]);
    now.forEach((els, list) => this.rows.set(list, { parent, els }));
  }
}
