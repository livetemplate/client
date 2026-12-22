import type { Logger } from "../utils/logger";
import type { TargetedRangeOp } from "../types";
import { cssEscape } from "../utils/css-escape";
import { KEY_ATTRIBUTES, nodeKey } from "../utils/node-key";
import { LOST_PLACE, morphByKey } from "../utils/repeated-keys";
import { keepChoice } from "../utils/select-choice";
import { leadingTag } from "../utils/html-tags";
import { decodeHtml } from "../utils/decode-html";
import { decodeKey } from "../utils/decode-key";
import { rowEnd, rowLead } from "./row-space";
import { planFrames, type Frames } from "./frame-morph";
import { rangeItemKey, rangeItemKeys, type ListsWith } from "./tree-renderer";

// Pre-compile attribute-presence regexes once at module load — these were
// previously rebuilt on every call (per static
// segment, per attribute) which showed up in profiling on initial render.
const KEY_ATTR_REGEXES: RegExp[] = KEY_ATTRIBUTES.map(
  (attr) => new RegExp(`(?:^|[\\s<])${attr}\\s*=`)
);
/** Marks the empty row that stands for a range in the rebuilt HTML. */
export const RANGE_PLACEHOLDER_ATTR = "data-lvt-targeted-skip";

const KEY_SELECTOR = KEY_ATTRIBUTES.map((attr) => `[${attr}]`).join(",");

const FOREIGN_ROOTS: Record<string, string> = {
  "http://www.w3.org/2000/svg": "svg",
  "http://www.w3.org/1998/Math/MathML": "math",
};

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
  /** The HTML of one slot of an item, for rows that end with a slot. */
  renderSlot?: (item: any, slot: number) => string;
  executeLifecycleHook: LifecycleHookFn;
  /**
   * Look up the current item state for the given range path + key, as the op
   * has it (not decoded). Used by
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

/** Where a range's rows are in the live DOM, kept current while ops run. */
interface LiveRange {
  container: Element;
  /** The range's rows, in DOM order. */
  rows: Element[];
  /** The template puts nothing but the range in the container. */
  alone: boolean;
  /** Built on the first lookup; the first row wins a shared key. */
  byKey?: Map<string, Element>;
  /** The elements with a changed gap before them, from the ops so far. */
  gapBefore: Set<Element | null>;
  /** The node before the range, known once its last row is gone. */
  before?: ChildNode | null;
  /** The page's key for each key of the tree, from before the ops. */
  onPage?: Map<string, string>;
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
 *   3. `planMorph` pairs what is beside the rows with the rebuilt HTML, which
 *      has one placeholder for each range. The plan replaces the main morph.
 *      Without a plan, the caller renders and morphs the whole page.
 */
export class RangeDomApplier {
  private live = new Map<string, LiveRange>();
  /** Containers that had only rows and lost the last one, by range. */
  private emptied = new Map<string, Element>();

  constructor(private readonly ctx: RangeDomApplierContext) {}

  endUpdate(): void {
    this.live.clear();
  }

  /** After the main morph, which can make an empty container show something else. */
  pruneEmptied(): void {
    for (const [rangePath, container] of this.emptied) {
      if (!container.isConnected || container.childElementCount > 0) {
        this.emptied.delete(rangePath);
      }
    }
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
    alone: boolean,
    listsWith?: ListsWith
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

    const keyOnRow = allStatics.every((arr) => this.firstTagHasKey(arr));
    if (!keyOnRow) {
      return { ok: false, reason: "no data-key attribute on the row itself" };
    }

    const items = rangeStructure.d;
    if (!Array.isArray(items)) return { ok: false, reason: "no rows" };
    const sent = rangeItemKeys(items, rangeStructure.m?.idKey);
    if (!sent.every((key): key is string => key !== undefined)) {
      return { ok: false, reason: "item without a key" };
    }
    const keys = sent.map(decodeKey);
    const onPage = new Map(sent.map((key, i) => [key, keys[i]]));
    if (new Set(keys).size !== onPage.size) {
      return { ok: false, reason: "two keys are one on the page" };
    }
    const slots = Math.max(...allStatics.map((s) => s.length)) - 1;
    const end = rowEnd(rangeStructure.s);
    for (const [i, item] of items.entries()) {
      if (end && (i === 0 || !end.fixed) && end(this.slotOf(item)).includes("<")) {
        return { ok: false, reason: "row of several elements" };
      }
      if (this.itemHasNestedRange(item, slots)) {
        return { ok: false, reason: "nested-range item" };
      }
    }

    const range =
      keys.length > 0
        ? this.findRows(wrapper, keys, sent[0], alone, rangeStructure, listsWith) ??
          (alone
            ? this.changedByPage(wrapper, keys, rangeStructure, rangePath)
            : undefined)
        : this.emptiedRange(wrapper, rangePath, rangeStructure);
    if (!range) return { ok: false, reason: "rows not found in DOM for certain" };
    const { container } = range;

    // Walk up from container through wrapper (inclusive) — if any element
    // on the path is lvt-ignore'd, the targeted-apply path would mutate
    // DOM inside an ignored subtree while morphdom would have skipped it,
    // violating the lvt-ignore contract. The same goes for lvt-guard: the page
    // has to be asked before anything inside it changes.
    let cur: Element | null = container;
    while (cur) {
      if (cur.hasAttribute("lvt-ignore") || cur.hasAttribute("lvt-guard")) {
        return { ok: false, reason: "lvt-ignore or lvt-guard ancestor" };
      }
      if (cur === wrapper) break;
      cur = cur.parentElement;
    }

    range.onPage = onPage;
    this.live.set(rangePath, range);
    return { ok: true, container };
  }

  /**
   * The place in the wrapper where the DOM shows exactly these rows. None if it
   * is not certain: two ranges can share keys (tabs and their panels), so a key
   * alone does not say which range a row belongs to. `sentKey` is the first
   * key as the server wrote it.
   */
  private findRows(
    wrapper: Element,
    keys: string[],
    sentKey: string,
    alone: boolean,
    range: any,
    listsWith?: ListsWith
  ): LiveRange | undefined {
    const first = cssEscape(keys[0]);
    const selector = KEY_ATTRIBUTES.map((attr) => `[${attr}="${first}"]`).join(",");
    const sameKey = Array.from(wrapper.querySelectorAll(selector)).filter(
      (el) => this.keyOf(el) === keys[0]
    );
    const rowsAt = (el: Element): LiveRange | undefined => {
      const container = el.parentElement!;
      // Directly in the wrapper there is no container element to skip.
      const whole = alone && container !== wrapper;
      const rows = whole
        ? this.wholeContainer(container, el, keys)
        : this.rowsFrom(el, keys);
      return rows && { container, rows, alone: whole, gapBefore: new Set() };
    };
    const found = sameKey.map(rowsAt).filter((r) => r !== undefined);
    if (found.length === 0) return undefined;
    // Another element of the same kind with the key may be this range's row, in
    // a list that the page itself changed, and the match another range's.
    const rowTag = found[0].rows[0].nodeName;
    if (found.length === 1 && sameKey.filter((el) => el.nodeName === rowTag).length === 1) {
      return found[0];
    }
    const mine = listsWith && this.byPageOrder(sameKey, sentKey, range, listsWith);
    return mine && rowsAt(mine);
  }

  /**
   * Which of the elements with this key is the range's row, when several lists
   * have it. The page and the tree are in the same order, so the nth element
   * belongs to the nth list. Undefined unless there are as many elements as
   * lists, and each list's rows are on the page at its element.
   */
  private byPageOrder(
    sameKey: Element[],
    sentKey: string,
    range: any,
    listsWith: ListsWith
  ): Element | undefined {
    const tag = leadingTag(String(range.s[0]))?.toLowerCase();
    if (!tag) return undefined;
    const els = sameKey.filter((el) => el.localName.toLowerCase() === tag);
    const lists = listsWith(sentKey, tag);
    if (els.length !== lists.length) return undefined;
    const allThere = lists.every(({ keys }, i) => {
      if (!keys.every((k): k is string => k !== undefined)) return false;
      let start: Element | null = els[i];
      for (let at = keys.indexOf(sentKey); at > 0 && start; at--) {
        start = start.previousElementSibling;
      }
      return start !== null && this.rowsFrom(start, keys.map(decodeKey)) !== undefined;
    });
    return allThere ? els[lists.findIndex((list) => list.range === range)] : undefined;
  }

  /**
   * The rows of a list that the page changed before the server confirmed it (a
   * line editor that adds, moves and removes rows). The container is certain if
   * no other element holds any of the keys. All of its children count as rows,
   * so the ones the page made are kept.
   */
  private changedByPage(
    wrapper: Element,
    keys: string[],
    { d: items, s: statics }: any,
    rangePath: string
  ): LiveRange | undefined {
    const known = new Set<string | null>(keys);
    let container: Element | null = null;
    for (const el of Array.from(wrapper.querySelectorAll(KEY_SELECTOR))) {
      if (!known.has(this.keyOf(el))) continue;
      if (container && el.parentElement !== container) return undefined;
      container = el.parentElement;
    }
    if (!container || container === wrapper) return undefined;
    const range = this.childrenAsRows(container);
    // Without a key on every child, a row must be one element for certain.
    return range && this.renderAndParse(range, items[0], 0, statics, rangePath)
      ? range
      : undefined;
  }

  /** An empty list whose last row an earlier in-place update removed. */
  private emptiedRange(
    wrapper: Element,
    rangePath: string,
    rangeStructure: any
  ): LiveRange | undefined {
    const container = this.emptied.get(rangePath);
    return container && wrapper.contains(container) && !rangeStructure.else
      ? this.childrenAsRows(container)
      : undefined;
  }

  private childrenAsRows(container: Element): LiveRange | undefined {
    return Array.from(container.childNodes).every(
      (n) => n.nodeType === Node.ELEMENT_NODE || isBlank(n)
    )
      ? { container, rows: Array.from(container.children), alone: true, gapBefore: new Set() }
      : undefined;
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

    // A new row can have a key that is another row's on the page: a browser
    // reads a carriage return as a line feed, and `&` and `&amp;` as one
    // character. The tree has the final rows.
    if (ops.some((op) => op?.[0] === "a" || op?.[0] === "i" || op?.[0] === "p")) {
      const sent = new Set(rangeItemKeys(targetedOp.range?.d ?? [], targetedOp.idKey) as string[]);
      const keys = new Set(Array.from(sent, (key) => range.onPage?.get(key) ?? decodeKey(key)));
      if (keys.size !== sent.size) return null;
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
            const anchor = this.rowByKey(range, decodeKey(op[1]));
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
        // A row can lose its place too. The whole page is compared then.
        if (err !== LOST_PLACE) {
          this.ctx.logger.error(
            `[RangeDomApplier] op ${opType} failed for range ${rangePath}`,
            err
          );
        }
        return null;
      }
      if (!ok) {
        this.ctx.logger.debug(
          `[RangeDomApplier] op ${opType} could not be applied to range ${rangePath}; falling back`
        );
        return null;
      }
    }

    if (range.gapBefore.size > 0) this.spaceRows(range, targetedOp);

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
   * Plan the main morph around the rows that `apply` updated. Returns the work
   * to do, or undefined if the whole page has to be rendered and compared.
   */
  planMorph(
    wrapper: Element,
    newWrapper: Element,
    placeholders: Map<string, Element>,
    morphdomOptions: any
  ): (() => void) | undefined {
    const frames: Frames = new Map();
    for (const [rangePath, placeholder] of placeholders) {
      const range = this.live.get(rangePath);
      if (!range) return undefined;
      const { container, rows, alone } = range;
      // The elements around the rows must be the same all the way up.
      let live: Element | null = container;
      let to: Element | null = placeholder.parentElement;
      for (;;) {
        if (!live || !to) return undefined;
        const atTop = live === wrapper;
        if (atTop !== (to === newWrapper)) return undefined;
        if (!atTop && (live.nodeName !== to.nodeName || nodeKey(live) !== nodeKey(to))) {
          return undefined;
        }
        const frame = frames.get(to);
        if (frame && frame.live !== live) return undefined;
        if (!frame) frames.set(to, { live, rows: new Map() });
        if (atTop) break;
        live = live.parentElement;
        to = to.parentElement;
      }
      const frame = frames.get(placeholder.parentElement!)!;
      if (rows.length > 0) {
        frame.rows.set(placeholder, { first: rows[0], last: rows[rows.length - 1] });
      } else {
        placeholder.remove();
        if (alone) this.emptied.set(rangePath, container);
      }
    }
    return planFrames(wrapper, newWrapper, frames, morphdomOptions);
  }

  // --- per-op implementations -----------------------------------------------
  //
  // Each returns whether the live DOM now matches treeState. On false the
  // caller falls back to a full rebuild.

  private applyRemove(range: LiveRange, key: string): boolean {
    const row = this.rowByKey(range, decodeKey(key));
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
      range.gapBefore.add(row.nextElementSibling);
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
    const row = this.rowByKey(range, decodeKey(key));
    const item = this.ctx.itemLookup(rangePath, key);
    if (!row || !item) return false;
    const i = range.rows.indexOf(row);
    const newRow = this.renderAndParse(range, item, i, statics, rangePath);
    if (!newRow) return false;
    range.gapBefore.add(row.nextElementSibling); // the slot at its end can change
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
      return keepChoice(
        row.closest("select"),
        () => morphByKey(row, newRow, { ...morphdomOptions, childrenOnly: false }) as Element
      );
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
    // A row that the page made can stay where it is.
    for (const row of adopted) range.gapBefore.add(row).add(row.nextElementSibling);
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
        this.insertRow(range, node, cursor ? cursor.nextSibling : start);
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
      const row = this.rowByKey(range, decodeKey(key));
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
    // Moving an element drops its focus, so the others move around that row.
    const focused = rows.findIndex((row) => row.contains(document.activeElement));
    if (focused < 0) {
      this.place(range, rows, null);
    } else {
      for (let i = focused - 1; i >= 0; i--) {
        if (rows[i + 1].previousElementSibling !== rows[i]) {
          this.insertRow(range, rows[i], rows[i + 1]);
        }
      }
      this.place(range, rows.slice(focused + 1), rows[focused]);
    }
    this.setRows(range, rows);
    return true;
  }

  // --- helpers --------------------------------------------------------------

  private setRows(range: LiveRange, rows: Element[]): void {
    range.rows = rows;
    range.byKey = undefined;
  }

  /** Insert or move a row, and note the gaps that changes. */
  private insertRow(range: LiveRange, row: Element, before: ChildNode | null): void {
    range.gapBefore.add(row.nextElementSibling);
    range.container.insertBefore(row, before);
    range.gapBefore.add(row).add(row.nextElementSibling);
  }

  /**
   * Put between the rows what the template puts there: the end of one row and
   * the start of the next. Inline rows run together without it. Only the gaps
   * that the ops changed can be wrong. The main morph takes care of both ends
   * of the range.
   */
  private spaceRows(
    { container, rows, gapBefore }: LiveRange,
    { range, statics }: TargetedRangeOp
  ): void {
    const end = rowEnd(statics);
    if (!end || rows.length < 2) return;
    const first = rows[0];
    const afterLast = rows[rows.length - 1].nextElementSibling;
    const lead = rowLead(statics);
    const items: any[] = range?.d ?? [];
    let byKey: Map<string | null, any> | undefined;
    const pageKey = (item: any): string => decodeKey(rangeItemKey(item, range.m?.idKey) ?? "");
    const itemOf = (row: Element): any => {
      const key = this.keyOf(row);
      // The item is at the row's place, but not beside rows that the page made.
      const item = gapBefore.size < 20 ? items[rows.indexOf(row)] : undefined;
      if (item && pageKey(item) === key) return item;
      byKey ??= new Map(items.map((it) => [pageKey(it), it]));
      return byKey.get(key) ?? {};
    };
    for (const row of gapBefore) {
      if (!row || row === first || row === afterLast || row.parentNode !== container) continue;
      const above = row.previousElementSibling!;
      const trail = end(this.slotOf(end.fixed ? {} : itemOf(above)));
      const gap = decodeHtml(trail + lead);
      let space: ChildNode | undefined;
      let n = above.nextSibling;
      while (n && n !== row) {
        const next: ChildNode | null = n.nextSibling;
        if (n.nodeType === Node.TEXT_NODE) {
          if (space || !gap) n.remove();
          else space = n;
        }
        n = next;
      }
      if (!space) {
        if (gap) container.insertBefore(document.createTextNode(gap), row);
      } else if (space.nodeValue !== gap) {
        space.nodeValue = gap;
      }
    }
  }

  private slotOf(item: any): (slot: number) => string {
    return (slot) => this.ctx.renderSlot?.(item, slot) ?? "";
  }

  /** The row that has this key on the page. */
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

  /**
   * Whether a row's own element has the key. On an element inside the row it
   * says nothing about where the row starts. Wrong only if a quoted attribute
   * value has a ">" or a key attribute's name in it. Then no live row matches,
   * and the page is rendered in full.
   */
  private firstTagHasKey(statics: unknown[]): boolean {
    const html = statics.filter((s) => typeof s === "string").join("\0");
    const end = html.indexOf(">");
    const tag = end < 0 ? html : html.slice(0, end);
    return KEY_ATTR_REGEXES.some((re) => re.test(tag));
  }

  /** `slots` is how many slots a row can have. Reading them by number is fast. */
  private itemHasNestedRange(item: any, slots: number): boolean {
    for (let i = 0; i < slots; i++) {
      const value = item[i];
      if (value && typeof value === "object" && this.hasRange(value)) return true;
    }
    return false;
  }

  private hasRange(node: any): boolean {
    if (!node || typeof node !== "object" || Array.isArray(node)) return false;
    if (Array.isArray(node.d) && Array.isArray(node.s)) return true;
    return Object.entries(node).some(([key, v]) => !key.startsWith("_") && this.hasRange(v));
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
