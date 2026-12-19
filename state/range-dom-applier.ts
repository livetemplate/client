import morphdom from "morphdom";
import type { Logger } from "../utils/logger";
import type { TargetedRangeOp } from "../types";
import { cssEscape } from "../utils/css-escape";
import { KEY_ATTRIBUTES } from "../utils/node-key";
import { morphAround, type LiveSegment } from "./gap-morph";

// Pre-compile attribute-presence regexes once at module load — these were
// previously rebuilt on every staticsContainKeyAttribute call (per static
// segment, per attribute) which showed up in profiling on initial render.
const KEY_ATTR_REGEXES: RegExp[] = KEY_ATTRIBUTES.map(
  (attr) => new RegExp(`(?:^|[\\s<])${attr}\\s*=`)
);
/** Marks the empty row that stands for a range in the rebuilt HTML. */
export const RANGE_PLACEHOLDER_ATTR = "data-lvt-targeted-skip";

/** Everything that can have a morph key: see getNodeKey in updateDOM. */
const KEYED = [...KEY_ATTRIBUTES.map((attr) => `[${attr}]`), "input", "textarea"].join(",");

const FOREIGN_ROOTS: Record<string, string> = {
  "http://www.w3.org/2000/svg": "svg",
  "http://www.w3.org/1998/Math/MathML": "math",
};

/** The child of `ancestor` that is or holds `el`, if any. */
function childAbove(ancestor: Element, el: Node): ChildNode | undefined {
  let n: Node | null = el;
  while (n && n.parentNode !== ancestor) n = n.parentNode;
  return (n as ChildNode | null) ?? undefined;
}

/** Whether a non-element node shows nothing: a comment, or only whitespace. */
function isBlank(n: Node): boolean {
  return n.nodeType !== Node.TEXT_NODE || n.nodeValue!.trim() === "";
}

type RenderItemFn = (
  item: any,
  itemIdx: number,
  statics: string[],
  statePath?: string
) => string;

type LifecycleHookFn = (el: Element, hookName: string) => void;
type NodeAddedFn = (el: Element) => void;
type ItemLookupFn = (rangePath: string, key: string) => any;

export interface RangeDomApplierContext {
  logger: Logger;
  renderItem: RenderItemFn;
  executeLifecycleHook: LifecycleHookFn;
  /**
   * Look up the current item state for the given range path + key. Used by
   * the `u` op to render the FULL post-merge item (treeState is mutated in
   * place by `applyDifferentialOpsToRange` before the applier runs).
   *
   * Required: an applier without an `itemLookup` would silently no-op every
   * `u` op, leaving the live DOM stale while morphdom's skip marker
   * prevents the fallback diff from running. The constructor enforces this.
   */
  itemLookup: ItemLookupFn;
  /**
   * Notification that the applier inserted a new element into the live DOM
   * (i/a/p ops). Lets the caller track per-render DOM additions so it can
   * decide whether the post-render directive scans need to walk the wrapper.
   */
  onNodeAdded?: NodeAddedFn;
}

export interface CanApplyResult {
  ok: boolean;
  reason?: string;
  container?: Element;
}

/** A container in the live DOM and in the rebuilt HTML. */
interface PairedContainer {
  container: Element;
  /** The ranges in it, by placeholder. */
  ranges: Map<Node, LiveRange>;
}

/** Where a range's rows are in the live DOM, kept current while ops run. */
interface LiveRange {
  container: Element;
  /** The range's rows, in DOM order. */
  rows: Element[];
  /** The template puts nothing but the range in the container. */
  alone: boolean;
  /** Built on the first lookup; the first row wins a shared key. */
  byKey?: Map<string, Element>;
  /** The node before the range, known once its last row is gone. */
  before?: ChildNode | null;
}

/**
 * Applies range diff ops directly to the live DOM, so that a one-row change in
 * a 10k-row range costs one row, not a morphdom walk over all of them.
 *
 * One update runs through these steps:
 *   1. `canApplyTargeted` finds the range's live rows. When it can't tell them
 *      apart for certain, the caller renders and morphs the whole range.
 *   2. `apply` runs the ops on those rows only, so a heading, a footer or a
 *      second range in the same container keeps its place.
 *   3. `pairForMorph` pairs the range's container with its copy in the rebuilt
 *      HTML, which has one placeholder for the range.
 *   4. The main morph asks `morphContainer` about each element's children. It
 *      updates what is beside the rows and leaves the rows alone.
 *   5. `endUpdate` ends the pairing.
 */
export class RangeDomApplier {
  private live = new Map<string, LiveRange>();
  /** The morph key of each paired node; "" hides a node from the morph. */
  private morphKeys = new Map<Node, string>();
  /** By the container's copy in the rebuilt HTML. */
  private paired = new Map<Node, PairedContainer>();

  constructor(private readonly ctx: RangeDomApplierContext) {}

  endUpdate(): void {
    this.live.clear();
    this.morphKeys.clear();
    this.paired.clear();
  }

  /**
   * Decide whether a range update can take the targeted-apply path, and
   * remember the range's live rows for `apply`.
   *
   * `alone` says that the template puts nothing else in the range's container.
   */
  canApplyTargeted(
    wrapper: Element,
    rangeStructure: any,
    rangePath: string,
    alone: boolean
  ): CanApplyResult {
    this.live.delete(rangePath);
    if (!rangeStructure || typeof rangeStructure !== "object") {
      return { ok: false, reason: "no range structure" };
    }
    if (!Array.isArray(rangeStructure.s) || rangeStructure.s.length === 0) {
      return { ok: false, reason: "no statics" };
    }

    const allStatics: string[][] = [rangeStructure.s];
    if (rangeStructure.sm && typeof rangeStructure.sm === "object") {
      for (const sm of Object.values(rangeStructure.sm)) {
        if (Array.isArray(sm)) {
          allStatics.push(sm as string[]);
        }
      }
    }

    const hasKeyInStatics = allStatics.some((arr) =>
      this.staticsContainKeyAttribute(arr)
    );
    if (!hasKeyInStatics) {
      return { ok: false, reason: "no data-key attribute in statics" };
    }

    const items = rangeStructure.d;
    if (!Array.isArray(items) || items.length === 0) {
      return { ok: false, reason: "no rows in the DOM yet" };
    }
    const keys: string[] = [];
    for (const item of items) {
      if (this.itemHasNestedRange(item)) {
        return { ok: false, reason: "nested-range item" };
      }
      const key = this.extractItemKey(item, rangeStructure);
      if (key === undefined) return { ok: false, reason: "item without a key" };
      keys.push(key);
    }

    const found = this.findRows(wrapper, keys, alone);
    if (found.length !== 1) {
      return {
        ok: false,
        reason: "rows not found in DOM for certain",
      };
    }
    const range = found[0];
    const { container } = range;

    // Walk up from container through wrapper (inclusive) — if any element
    // on the path is lvt-ignore'd, the targeted-apply path would mutate
    // DOM inside an ignored subtree while morphdom would have skipped it,
    // violating the lvt-ignore contract.
    let cur: Element | null = container;
    while (cur) {
      if (cur.hasAttribute("lvt-ignore")) {
        return { ok: false, reason: "lvt-ignore ancestor" };
      }
      if (cur === wrapper) break;
      cur = cur.parentElement;
    }

    this.live.set(rangePath, range);
    return { ok: true, container };
  }

  /**
   * The place in the wrapper where the DOM shows exactly these rows. None if it
   * is not certain: two ranges can share keys (tabs and their panels), so a key
   * alone does not say which range a row belongs to.
   */
  private findRows(
    wrapper: Element,
    keys: string[],
    alone: boolean
  ): LiveRange[] {
    const first = cssEscape(keys[0]);
    const selector = KEY_ATTRIBUTES.map((attr) => `[${attr}="${first}"]`).join(",");
    const found: LiveRange[] = [];
    const sameKey = Array.from(wrapper.querySelectorAll(selector));
    for (const el of sameKey) {
      const container = el.parentElement;
      if (!container || this.keyOf(el) !== keys[0]) continue;
      // Directly in the wrapper there is no container element to skip.
      const whole = alone && container !== wrapper;
      const rows = whole
        ? this.wholeContainer(container, el, keys)
        : this.rowsFrom(el, keys);
      if (rows) found.push({ container, rows, alone: whole });
    }
    // Another element of the same kind with the key may be this range's row, in
    // a list that the page itself changed, and the match another range's.
    const rowTag = found[0]?.rows[0].nodeName;
    return sameKey.filter((el) => el.nodeName === rowTag).length === 1 ? found : [];
  }

  /** The keys' rows, next to each other from `first` on, or undefined. */
  private rowsFrom(first: Element, keys: string[]): Element[] | undefined {
    const rows: Element[] = [];
    for (let n: ChildNode | null = first; n; n = n.nextSibling) {
      if (n.nodeType === Node.ELEMENT_NODE) {
        if (this.keyOf(n as Element) !== keys[rows.length]) return undefined;
        rows.push(n as Element);
        if (rows.length === keys.length) return rows;
      } else if (!isBlank(n)) {
        return undefined;
      }
    }
    return undefined;
  }

  /**
   * All of the container's children, if they are the keys' rows in order. Other
   * keyed children are allowed: in a container that the template gives to the
   * range alone, they are rows the page made before the server confirmed them.
   */
  private wholeContainer(
    container: Element,
    first: Element,
    keys: string[]
  ): Element[] | undefined {
    const rows: Element[] = [];
    let matched = 0;
    let reached = false;
    for (let n = container.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === Node.ELEMENT_NODE) {
        const key = this.keyOf(n as Element);
        if (key === null) return undefined;
        reached ||= n === first;
        if (reached && key === keys[matched]) matched++;
        rows.push(n as Element);
      } else if (!isBlank(n)) {
        return undefined;
      }
    }
    return matched === keys.length ? rows : undefined;
  }

  /**
   * Apply a single targeted op to the live DOM. Returns the container, or null
   * if an op could not be applied. The caller then renders the whole page from
   * treeState, which already holds the final state, and morphs to that, so ops
   * that did succeed need no rollback.
   *
   * `placeholder` is the range's placeholder in the rebuilt HTML.
   */
  apply(
    targetedOp: TargetedRangeOp,
    placeholder?: Element,
    morphdomOptions?: any
  ): Element | null {
    const { rangePath, ops, statics } = targetedOp;
    const range = this.live.get(rangePath);
    if (!range) {
      this.ctx.logger.debug(
        `[RangeDomApplier] no live rows known for range ${rangePath}; cannot apply`
      );
      return null;
    }

    for (const [i, op] of ops.entries()) {
      if (!Array.isArray(op) || op.length < 1) continue;
      const opType = op[0];
      const place = (items: any, after: Element | "first" | "last") =>
        this.placeItems(range, items, after, targetedOp, placeholder, morphdomOptions);
      let ok: boolean;
      try {
        switch (opType) {
          case "r":
            ok = this.applyRemove(range, op[1]);
            break;
          case "u":
            // treeState has no item for a row that a later op removes.
            ok =
              this.applyUpdateRow(range, op[1], statics, rangePath, morphdomOptions) ||
              ops.slice(i + 1).some((o) => o?.[0] === "r" && o[1] === op[1]);
            break;
          case "i": {
            const anchor = this.rowByKey(range, op[1]);
            ok = anchor !== undefined && place(op[2], anchor);
            break;
          }
          case "a":
            ok = place(op[1], "last");
            break;
          case "p":
            ok = place(op[1], "first");
            break;
          case "o":
            ok = this.applyReorder(range, op[1]);
            break;
          default:
            // An op type from a newer server: treeState may know it, the DOM
            // code does not.
            this.ctx.logger.warn(
              `[RangeDomApplier] unknown op type ${opType}; falling back`
            );
            ok = false;
        }
      } catch (err) {
        this.ctx.logger.error(
          `[RangeDomApplier] op ${opType} failed for range ${rangePath}`,
          err
        );
        return null;
      }
      if (!ok) {
        this.ctx.logger.debug(
          `[RangeDomApplier] op ${opType} could not be applied to range ${rangePath}; falling back`
        );
        return null;
      }
    }

    // Observability hook: increment a global counter so E2E tests can
    // assert the targeted-apply path was actually taken (vs silently
    // hitting the fallback). Opt-in: tests must initialize the property
    // first (e.g. `window.__lvtTargetedHits = 0`); production never sets
    // it so the increment is skipped and we don't pollute the window
    // object outside of test environments.
    if (
      typeof window !== "undefined" &&
      "__lvtTargetedHits" in (window as any)
    ) {
      (window as any).__lvtTargetedHits++;
    }
    return range.container;
  }

  /**
   * Pair a range's container with its copy in the rebuilt HTML. Returns false
   * if the copy is a different kind of element, and nothing can be paired.
   */
  pairForMorph(
    wrapper: Element,
    newWrapper: Element,
    rangePath: string,
    placeholder: Element
  ): boolean {
    const range = this.live.get(rangePath);
    const parent = placeholder.parentElement;
    if (!range || !parent) return false;
    const { container } = range;
    const inWrapper = container === wrapper;
    if (
      inWrapper !== (parent === newWrapper) ||
      (!inWrapper && container.nodeName !== parent.nodeName)
    ) {
      return false;
    }
    // The rows are not morphed, so the morph must not take an element out of
    // them, or remove one, because an element elsewhere has the same key.
    for (const el of this.keyedInRows(range)) this.morphKeys.set(el, "");

    let pair = this.paired.get(parent);
    if (!pair) {
      pair = { container, ranges: new Map() };
      this.paired.set(parent, pair);
      // Without a key the morph pairs unkeyed elements by position, so the rows
      // would move if the update adds an element before the container.
      const key = `lvt-targeted-range:${rangePath}`;
      if (!inWrapper) this.morphKeys.set(container, key).set(parent, key);
    }
    pair.ranges.set(placeholder, range);
    return pair.container === container;
  }

  /** The elements with a key in the range's rows, the rows included. */
  private keyedInRows({ container, rows, alone }: LiveRange): Element[] {
    const all = Array.from(container.querySelectorAll(KEYED));
    if (alone || rows.length === 0) return alone ? all : [];
    const last = rows[rows.length - 1];
    const from = all.indexOf(rows[0]);
    let to = all.lastIndexOf(last) + 1;
    while (to < all.length && last.contains(all[to])) to++;
    return all.slice(from, to);
  }

  /**
   * Update the children of a live element if it holds targeted ranges. Returns
   * false when it does not, and the morph goes on as usual.
   */
  morphContainer(toEl: Element, morphdomOptions: any): boolean {
    const pair = this.paired.get(toEl);
    if (!pair) return false;
    const segments = new Map<Node, LiveSegment>();
    for (const [placeholder, { rows, alone }] of pair.ranges) {
      if (alone) return true;
      if (rows.length === 0) {
        (placeholder as Element).remove();
      } else {
        segments.set(placeholder, { first: rows[0], last: rows[rows.length - 1] });
      }
    }
    const fixed = new Map<Node, ChildNode>();
    for (const [inner, { container }] of this.paired) {
      const to = childAbove(toEl, inner);
      const from = childAbove(pair.container, container);
      if (to && from) fixed.set(to, from);
    }
    morphAround(pair.container, toEl, segments, fixed, morphdomOptions);
    return true;
  }

  /** The key the main morph must use for a node, or undefined for its own. */
  morphKey(node: Node): string | undefined {
    return this.morphKeys.size > 0 ? this.morphKeys.get(node) : undefined;
  }

  // --- per-op implementations -----------------------------------------------
  //
  // Each returns whether the live DOM now matches treeState. On false the
  // caller falls back to a full rebuild.

  private applyRemove(range: LiveRange, key: string): boolean {
    const row = this.rowByKey(range, key);
    // Idempotent: without the row, the DOM already matches treeState.
    if (row) this.removeRows(range, new Set([row]));
    return true;
  }

  private removeRows(range: LiveRange, gone: Set<Element>): void {
    if (gone.size === range.rows.length) {
      range.before = range.rows[0].previousSibling;
    }
    for (const row of gone) {
      this.fireHookOnSubtree(row, "lvt-destroyed");
      row.remove();
    }
    this.setRows(range, range.rows.filter((row) => !gone.has(row)));
  }

  private applyUpdateRow(
    range: LiveRange,
    key: string,
    statics: string[],
    rangePath: string,
    morphdomOptions?: any
  ): boolean {
    const row = this.rowByKey(range, key);
    const item = this.ctx.itemLookup(rangePath, key);
    if (!row || !item) return false;
    const i = range.rows.indexOf(row);
    const newRow = this.renderAndParse(range, item, i, statics, rangePath);
    if (!newRow) return false;
    const morphed = this.morphRow(row, newRow, morphdomOptions);
    if (morphed !== row) {
      range.rows[i] = morphed;
      range.byKey = undefined;
    }
    return true;
  }

  /**
   * Bring a live row to the state of a freshly rendered one, in place. Returns
   * the row that is in the DOM now: a new one if the tag changed.
   */
  private morphRow(row: Element, newRow: Element, morphdomOptions?: any): Element {
    if (morphdomOptions) {
      // Override childrenOnly: the main morphdom call uses childrenOnly:true
      // because it's diffing the wrapper's children. For a single-row morph
      // we MUST diff the row element itself too (its attributes — class,
      // style, aria, etc. — are produced by statics+dynamics and may have
      // changed). Reuse the same callbacks for behavioral consistency.
      return morphdom(row, newRow, {
        ...morphdomOptions,
        childrenOnly: false,
      }) as Element;
    } else {
      // No morphdom options provided — fall back to wholesale replacement.
      // morphdom's onNodeAdded / onBeforeNodeDiscarded callbacks would
      // normally fire lvt-mounted/lvt-destroyed hooks for us; here we have
      // to fire them manually on both sides AND notify the host so its
      // nodesAddedThisRender counter sees the new subtree (otherwise the
      // post-render directive scans would skip wiring listeners on it).
      this.fireHookOnSubtree(row, "lvt-destroyed");
      row.replaceWith(newRow);
      this.ctx.onNodeAdded?.(newRow);
      this.fireHookOnSubtree(newRow, "lvt-mounted");
      return newRow;
    }
  }

  /**
   * Render N items and place them, in order, after a row, or as the range's
   * first or last rows. Every item is rendered before the live DOM changes: on
   * a failed render no mutation happens and the caller falls back to a full
   * rebuild — this avoids `lvt-mounted` firing on items that morphdom is then
   * about to re-add (which would double-fire the hook).
   *
   * A page may make a row before the server confirms it (an editor adds the
   * line on Enter, a list adds the item on submit). When an item's key already
   * names a child of the container, that child is adopted: it is morphed to
   * the server's row and moved only if it is out of place, so focus and the
   * caret inside it survive. Without this the row would show twice.
   */
  private placeItems(
    range: LiveRange,
    items: any | any[],
    after: Element | "first" | "last",
    { statics, rangePath }: TargetedRangeOp,
    placeholder: Element | undefined,
    morphdomOptions?: any
  ): boolean {
    const { rows } = range;
    const list = Array.isArray(items) ? items : [items];
    const baseIdx =
      after === "first" ? 0 : after === "last" ? rows.length : rows.indexOf(after) + 1;
    const rendered: Element[] = [];
    for (let i = 0; i < list.length; i++) {
      const newRow = this.renderAndParse(range, list[i], baseIdx + i, statics, rangePath);
      if (!newRow) return false;
      rendered.push(newRow);
    }

    // A live row is adopted once; a second item with the same key (a server
    // bug) is inserted as a new row.
    const adopted = new Set<Element>();
    const existing = this.liveRowsFor(range, rendered, placeholder).map((live) => {
      if (!live || adopted.has(live)) return undefined;
      adopted.add(live);
      return live;
    });

    // After the last row that this op does not itself name: a row the page
    // already made for one of these items must not anchor its own insert.
    const others = rows.filter((row) => !adopted.has(row));
    const anchor =
      after === "first" ? null : after === "last" ? others[others.length - 1] ?? null : after;
    const nodes = rendered.map((row, i) => existing[i] ?? row);
    this.place(range, nodes, anchor);
    const at = anchor
      ? rows.slice(0, rows.indexOf(anchor) + 1).filter((row) => !adopted.has(row)).length
      : 0;
    this.setRows(range, [...others.slice(0, at), ...nodes, ...others.slice(at)]);

    for (let i = 0; i < rendered.length; i++) {
      const live = existing[i];
      if (live) {
        const morphed = this.morphRow(live, rendered[i], morphdomOptions);
        if (morphed !== live) {
          range.rows[range.rows.indexOf(live)] = morphed;
          range.byKey = undefined;
        }
      } else {
        this.ctx.onNodeAdded?.(rendered[i]);
        this.fireHookOnSubtree(rendered[i], "lvt-mounted");
      }
    }
    return true;
  }

  /**
   * Put the nodes in order after `anchor`, or at the range's start. A node that
   * is already in place is not re-inserted: that would drop focus and the
   * selection inside it.
   */
  private place(range: LiveRange, nodes: Element[], anchor: Element | null): void {
    const { container, rows, before } = range;
    const start: ChildNode | null =
      rows[0] ?? (before ? before.nextSibling : container.firstChild);
    let cursor = anchor;
    for (const node of nodes) {
      const inPlace = cursor
        ? node === cursor || node === cursor.nextElementSibling
        : node === start;
      if (!inPlace) {
        container.insertBefore(node, cursor ? cursor.nextSibling : start);
      }
      cursor = node;
    }
  }

  /**
   * The live row that each rendered row would duplicate: one of the range's
   * own, or one the page made beside it. A child that another range owns, or
   * that the server still renders beside this range, is not a duplicate.
   */
  private liveRowsFor(
    range: LiveRange,
    rendered: Element[],
    placeholder?: Element
  ): Array<Element | undefined> {
    const { container, rows } = range;
    let beside: Map<string, Element> | undefined;
    return rendered.map((row) => {
      const key = this.keyOf(row);
      if (key === null) return undefined;
      const own = this.rowByKey(range, key);
      if (own) return own;
      if (container.childElementCount === rows.length) return undefined;
      if (!beside) {
        const taken = new Set<string | null>(
          Array.from(placeholder?.parentElement?.children ?? [], (el) => this.keyOf(el))
        );
        const owned = new Set<Element>();
        for (const other of this.live.values()) {
          if (other.container === container) other.rows.forEach((el) => owned.add(el));
        }
        beside = this.firstByKey(
          Array.from(container.children).filter(
            (el) => !owned.has(el) && !taken.has(this.keyOf(el))
          )
        );
      }
      return beside.get(key);
    });
  }

  /**
   * Put the rows in the order of `newKeyOrder`. The server sends every key. A
   * row whose key is missing is removed, with its `lvt-destroyed` hooks.
   */
  private applyReorder(range: LiveRange, newKeyOrder: string[]): boolean {
    if (!Array.isArray(newKeyOrder)) return false;
    const ordered = new Set<Element>();
    for (const key of newKeyOrder) {
      const row = this.rowByKey(range, key);
      if (row) ordered.add(row);
    }
    const dropped = range.rows.filter((row) => !ordered.has(row));
    if (dropped.length > 0) {
      this.ctx.logger.warn(
        `[RangeDomApplier] o: the new order leaves out ${dropped.length} of ${range.rows.length} rows; they will be dropped`
      );
      this.removeRows(range, new Set(dropped));
    }
    const rows = [...ordered];
    this.place(range, rows, null);
    this.setRows(range, rows);
    return true;
  }

  // --- helpers --------------------------------------------------------------

  private setRows(range: LiveRange, rows: Element[]): void {
    range.rows = rows;
    range.byKey = undefined;
  }

  private rowByKey(range: LiveRange, key: string): Element | undefined {
    range.byKey ??= this.firstByKey(range.rows);
    return range.byKey.get(key);
  }

  /** The elements by key; the first wins a tie. */
  private firstByKey(els: Element[]): Map<string, Element> {
    const byKey = new Map<string, Element>();
    for (const el of els) {
      const key = this.keyOf(el);
      if (key !== null && !byKey.has(key)) byKey.set(key, el);
    }
    return byKey;
  }

  /** The key an element carries, under the first key attribute it has. */
  private keyOf(el: Element): string | null {
    for (const attr of KEY_ATTRIBUTES) {
      const key = el.getAttribute(attr);
      if (key !== null) return key;
    }
    return null;
  }

  private renderAndParse(
    { container }: LiveRange,
    item: any,
    itemIdx: number,
    statics: string[],
    rangePath: string
  ): Element | null {
    const html = this.ctx.renderItem(item, itemIdx, statics, rangePath);
    return this.parseSingleRow(html, container);
  }

  /**
   * Parse the HTML of one row. Null if it is not exactly one element: a row
   * made of several elements, or with text beside it, can't be placed by its
   * key alone. Uses <template> so orphan table-cell content (`<tr>`, `<td>`,
   * etc.) is tolerated by the parser.
   */
  private parseSingleRow(html: string, container: Element): Element | null {
    const template = document.createElement("template");
    // Rows of an <svg> are SVG elements only when they are parsed inside one.
    const foreign =
      container.localName === "foreignObject"
        ? undefined
        : FOREIGN_ROOTS[container.namespaceURI ?? ""];
    template.innerHTML = foreign ? `<${foreign}>${html}</${foreign}>` : html;
    const { firstElementChild, childElementCount, childNodes } = foreign
      ? template.content.firstElementChild!
      : template.content;
    if (childElementCount !== 1) return null;
    return Array.from(childNodes).every((n) => n === firstElementChild || isBlank(n))
      ? firstElementChild
      : null;
  }

  private staticsContainKeyAttribute(statics: string[]): boolean {
    // Reduces false positives vs. plain `s.includes('data-key=')`:
    //   - requires word boundary before the attr name (excludes longer
    //     attribute names like `data-keystone=`, `my-data-key=`)
    //   - requires `=` to follow optional whitespace (excludes
    //     `data-key-something`)
    //
    // Known limitation: cannot distinguish a real attribute from
    // `data-key=` appearing inside a quoted attribute value (e.g.
    // `title='see data-key=foo'`). Such cases would still match. False
    // positives are safe — no live row has the key,
    // canApplyTargeted falls back to full rebuild — but they cost a
    // render of wasted work. Real-world templates with `data-key` in
    // attribute values are vanishingly rare.
    for (const s of statics) {
      if (typeof s !== "string") continue;
      for (const re of KEY_ATTR_REGEXES) {
        if (re.test(s)) {
          return true;
        }
      }
    }
    return false;
  }

  private itemHasNestedRange(item: any): boolean {
    if (!item || typeof item !== "object") return false;
    for (const [key, val] of Object.entries(item)) {
      if (key.startsWith("_")) continue;
      if (val && typeof val === "object" && !Array.isArray(val)) {
        const v = val as any;
        if (Array.isArray(v.d) && Array.isArray(v.s)) return true;
        if (this.itemHasNestedRange(v)) return true;
      }
    }
    return false;
  }

  private extractItemKey(item: any, rangeStructure: any): string | undefined {
    if (!item || typeof item !== "object") return undefined;
    if (item._k !== undefined) return String(item._k);
    const idKey = rangeStructure?.m?.idKey;
    if (idKey && item[idKey] !== undefined) return String(item[idKey]);
    return undefined;
  }

  private fireHookOnSubtree(root: Element, hookName: string): void {
    if (root.hasAttribute(hookName)) {
      this.ctx.executeLifecycleHook(root, hookName);
    }
    const descendants = root.querySelectorAll(`[${hookName}]`);
    descendants.forEach((el) =>
      this.ctx.executeLifecycleHook(el, hookName)
    );
  }
}
