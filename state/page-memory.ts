import type { TreeNode } from "../types";
import type { NodeKeys } from "../utils/node-key";
import { contains, isInPage, parentOf } from "../utils/read-node";
import type { FirstContent } from "./first-content";

/** What Patch remembers of one page. */
export class PageMemory {
  /** The elements whose last update the page refused, with their new HTML. */
  private readonly refused = new Map<Element, () => Element>();
  /** The elements whose update stopped with an error, so any part of them can be old. */
  private readonly broken = new Set<Element>();
  /** The elements that the client left alone, so their content can be old. */
  private readonly left = new Set<Element>();
  /** The rows of a list, by the list in the tree. */
  private rows = new WeakMap<TreeNode, { parent: Element; els: (Element | undefined)[] }>();
  private lists = new WeakMap<Element, TreeNode[]>();
  private changing = false;
  /** An error made it forget the rows, so a script can have moved one that was known. */
  private forgot = false;
  /** The elements whose children a script changed since an update looked at all of them. */
  private touched = new WeakSet<Node>();
  /** The nodes that a script changed in any way, and that no update compared since then. */
  private changed = new Set<Node>();
  /** If nobody saw what the scripts did: the elements that an update looked at after that. */
  private seen: WeakSet<Node> | undefined = new WeakSet();
  /** The elements that a script took out of the page and put back. Nobody saw what it did with them outside. */
  readonly back = new Set<Node>();
  /** The custom elements that drew their content themselves. */
  private readonly drawn = new WeakSet<Node>();
  /** During the first update. */
  first: FirstContent | undefined;
  /** How often this update itself changed the children of an element. */
  private own = new Map<Node, number>();

  constructor(readonly keys: NodeKeys) {}

  /**
   * True if an element did not take its last update, so an equal tree must run Patch too.
   * `refuses`: the page still refuses it.
   */
  isBehind(refuses: (el: Element, to: () => Element) => boolean = () => false): boolean {
    return [...this.broken].some(isInPage) || [...this.refused].some(([el, to]) => isInPage(el) && !refuses(el, to));
  }

  /** Whether each element took its last update, and an update compared all that scripts changed. */
  get isRight(): boolean {
    return !this.seen && this.changed.size + this.back.size + this.refused.size + this.broken.size === 0;
  }

  /**
   * Runs one update of what is in `root`. If it stops with an error, the page can have a
   * part of it. Then no row is known, and the next update compares all that is in `root`.
   */
  update(root: Element, work: () => void): void {
    if (this.changing) throw new Error("an update came while another one changes the page");
    this.changing = true;
    this.own = new Map();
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
    this.touch(undefined);
  }

  /** Scripts changed the children of these elements. Without a list, they can have changed any. */
  touch(parents: Iterable<Node> | undefined): void {
    if (!parents) this.seen = new WeakSet();
    else {
      for (const parent of parents) {
        this.touched.add(parent);
      }
    }
  }

  /** A script changed the children, an attribute or the text of these nodes. */
  scriptChanged(nodes: Iterable<Node>): void {
    for (const n of nodes) this.changed.add(n);
  }

  cameBack(nodes: Iterable<Node>): void {
    for (const n of nodes) this.back.add(n);
  }

  changedIn(root: Element): Node[] {
    return [...this.changed, ...this.back].filter((n) => contains(root, n));
  }

  /** An update compared what is in `root`, but not what is in these rows. */
  compared(root: Element, without: Set<Node>): void {
    const isIn = (n: Node): boolean => {
      for (let at: Node | null = n; at; at = parentOf(at)) if (without.has(at)) return true;
      return false;
    };
    for (const n of this.changed) if (without.size === 0 || (contains(root, n) ? !isIn(n) : !isInPage(n))) this.changed.delete(n);
    for (const n of this.back) {
      if (![...without].some((row) => contains(n, row) || contains(row, n))) this.back.delete(n);
    }
  }

  /** The update adds, moves or removes a child of an element. */
  changes(parent: Node | null): void {
    if (parent) this.own.set(parent, (this.own.get(parent) ?? 0) + 1);
  }

  /**
   * After an update: how often the children of each element changed. If that is more than the
   * update did, a script did it too, and the answer is true.
   */
  touchedInUpdate(changed: Map<Node, number> | undefined): boolean {
    const touched = changed && [...changed.keys()].filter((parent) => changed.get(parent) !== this.own.get(parent));
    this.touch(touched);
    this.scriptChanged(touched ?? []);
    return touched?.length !== 0;
  }

  /** These custom elements were empty and got a content. `before`: not during an update, which can fill one itself. */
  drew(els: Iterable<Node>, before = false): void {
    for (const el of els) if (before || !this.own.has(el)) this.drawn.add(el);
  }

  /** Whether the content of a custom element is its own. The template has none for `to`. */
  hasDrawn(el: Element, to: Element): boolean {
    if (this.first?.isOwn(el, to)) this.drawn.add(el);
    return this.drawn.has(el);
  }

  /** The template has a content for it now. */
  fills(el: Element): void {
    this.drawn.delete(el);
  }

  isTouched(parent: Element): boolean {
    return this.touched.has(parent) || (this.seen !== undefined && !this.seen.has(parent));
  }

  /** An update compared the full page. */
  sawAll(): void {
    this.touched = new WeakSet();
    this.seen = undefined;
  }

  /**
   * The elements in `root` that can have old content. `skips`: the client still leaves the
   * element alone. Those that are not in the page any more go.
   */
  staleIn(root: Element, skips: (el: Element) => boolean): Element[] {
    const inRoot = (el: Element): boolean => contains(root, el);
    for (const els of [this.refused, this.broken, this.left]) {
      for (const el of els.keys()) if (!inRoot(el) && !isInPage(el)) els.delete(el);
    }
    const left = [...this.left].filter((el) => inRoot(el) && !skips(el));
    return [...[...this.refused.keys(), ...this.broken].filter(inRoot), ...left];
  }

  refuse(el: Element, to: () => Element): void {
    this.refused.set(el, to);
  }

  took(el: Element): void {
    this.refused.delete(el);
    this.broken.delete(el);
  }

  /** `isStale`: something in it did not take its last update. That is not the client's concern any more. */
  leave(el: Element, isStale: boolean): void {
    this.left.add(el);
    if (isStale) for (const inside of this.staleIn(el, () => true)) this.took(inside);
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
    this.lists.get(parent)?.forEach((list) => {
      if (!now.has(list) && this.rows.get(list)?.parent === parent) this.rows.delete(list);
    });
    if (now.size === 0) this.lists.delete(parent);
    else this.lists.set(parent, [...now.keys()]);
    now.forEach((els, list) => this.rows.set(list, { parent, els }));
    this.touched.delete(parent);
    this.seen?.add(parent);
  }
}
