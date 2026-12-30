import type { ScriptMoves } from "../dom/script-moves";
import { contains, countOf, findFrom, get, isElement, isInPage, matches, parentElementOf } from "../utils/read-node";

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
  /** One of them came from outside the page, and did not only move in it. */
  private hasNew = false;
  /** How often the children of each element changed. Undefined if it did not watch all the time. */
  private parents: Map<Node, number> | undefined;
  /** The nodes that a script changed: the children, an attribute or the text. */
  private changed = new Set<Node>();
  /** The elements that a script took out of the page. */
  private readonly taken = new WeakSet<Node>();
  /** Those that came back. */
  private back = new Set<Node>();
  private enough = FEW;
  private isPatch = false;
  private readonly observer = new MutationObserver((records) => this.note(records));

  /** `edited`: what the user typed in the editor with the focus, also before the last update. */
  constructor(readonly element: Element, private readonly edited = new Set<Node>(), private readonly moves?: ScriptMoves) {}

  /** Reads the changes that the observer has not given yet. */
  flush(): void {
    this.note(this.observer.takeRecords());
  }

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
    // What the user typed counts as changed as soon as the user left the editor.
    const editor = this.editor();
    for (const n of this.edited) {
      const isHere = contains(this.element, n);
      if (isHere && editor && contains(editor, n)) continue;
      this.edited.delete(n);
      if (isHere) changed.add(n);
    }
    return changed;
  }

  /** Nobody changed the page since the last update. */
  get isQuiet(): boolean {
    this.note(this.observer.takeRecords());
    const noted = [this.changed, this.edited, this.back, this.roots, this.touched, this.named];
    return this.parents?.size === 0 && noted.every(({ size }) => size === 0);
  }

  /** What the client itself changed since then is no change of a script. */
  leaveOut(): void {
    this.observer.takeRecords();
  }

  /** The elements that a script took out of the page and put back since the last call. */
  takeBack(): Set<Node> {
    const { back } = this;
    this.back = new Set();
    return back;
  }

  private editor(): HTMLElement | null {
    const active = document.activeElement as HTMLElement | null;
    return active && get(active, "isContentEditable") ? active : null;
  }

  /**
   * A patch comes, and it calls add itself. If a script added a new element, all changes
   * are noted, because the patch can move a field out of it.
   */
  patch(): void {
    this.isPatch = !this.hasNew;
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

  /** Looks at an element and those inside it, as if it is new. False if one around it has it already. */
  add(el: Element): boolean {
    for (let n: Element | null = el; n && n !== this.element; n = parentElementOf(n)) {
      if (this.roots.has(n)) return false;
    }
    this.roots.add(el);
    return true;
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
    for (const el of this.roots) if (!isInPage(el)) this.roots.delete(el); // a patch does not note what it removes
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
    const all = [this.parents ?? new Map<Node, number>(), this.changed, this.edited, this.roots, this.back, this.touched];
    if (all.every(({ size }) => size < this.enough)) return;
    for (const nodes of all) for (const n of nodes.keys()) if (!contains(this.element, n)) nodes.delete(n as Element);
    this.enough = Math.max(FEW, ...all.map(({ size }) => 2 * size));
  }

  private note(records: MutationRecord[]): void {
    if (!this.isPatch) this.moves?.note(records);
    // The text that the user types in such an element is no change of a script.
    const editor = this.isPatch || records.length === 0 ? null : this.editor();
    // A sort by a script makes thousands of records, most with one target and with rows of one parent.
    // The page does not change during this call, so it looks at each of these once. It also reads
    // the lists of nodes by their index, because a function for each node is slow.
    let last: Node | undefined;
    let isHere = this.isPatch;
    /** The last parent of a new element that has no new one around it. */
    let under: Element | null | undefined;
    const moved = new Set<Node>();
    for (const record of records) {
      const { type, target } = record;
      // A chart that draws itself again and again leaves many elements that nobody needs.
      if (!this.isPatch && target !== last) {
        last = target;
        isHere = contains(this.element, target);
        if (isHere) (editor && contains(editor, target) ? this.edited : this.changed).add(target);
      }
      if (type === "attributes" && isHere && !this.isPatch && record.attributeName!.startsWith("lvt-")) this.touched.add(target as Element);
      if (type !== "childList") continue;
      if (isHere) this.parents?.set(target, (this.parents.get(target) ?? 0) + 1);
      if (this.isPatch) continue;
      const removed = record.removedNodes;
      for (let i = 0; i < removed.length; i++) {
        const n = removed[i];
        this.roots.delete(n as Element);
        if (contains(this.element, n)) {
          moved.add(n);
          continue;
        }
        this.taken.add(n);
        this.changed.delete(n);
        this.parents?.delete(n);
      }
      const added = record.addedNodes;
      for (let i = 0; i < added.length; i++) {
        const n = added[i];
        if (isElement(n)) {
          this.hasNew ||= !moved.has(n);
          const parent = parentElementOf(n);
          if (parent === under) this.roots.add(n);
          else if (this.add(n)) under = parent;
        }
        // Nobody saw what a script did with it outside the page.
        if (isHere && this.taken.delete(n)) this.back.add(n);
      }
    }
    if (!this.isPatch) this.forgetGone();
  }
}
