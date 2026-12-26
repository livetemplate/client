import type { RuleDecision, TargetedRangeOp, TreeNode, UpdateResult } from "../types";
import type { Logger } from "../utils/logger";
import { isList, merge, rowKey, type MergeRules } from "./merge";
import { expandStaticsTable } from "./statics-table";
import { RANGE_PLACEHOLDER_ATTR } from "./range-dom-applier";
import { rowEnd, rowLead } from "./row-space";
import { decodeKey } from "../utils/decode-key";
import { emptyElement, leadingTag, slotFillsParent } from "../utils/html-tags";
import { keyAttribute, type KeyAttribute } from "../utils/node-key";

/**
 * Lets `applyUpdate` leave the rows of a list to RangeDomApplier. When
 * `canApplyTargeted` says yes for a list, the result has a `TargetedRangeOp` for
 * it, and in `result.html` one placeholder stands for its rows: an empty
 * row element, so the HTML parser puts it where it puts real rows (in the
 * <tbody> it adds to a table, for example).
 *
 * `alone` is true when the template puts nothing but the range in its parent.
 * `listsWith` gives the page's lists, as it shows them now, that have a row with
 * this key (as the server wrote it) and tag, in page order.
 */
export interface ApplyUpdateOptions {
  /** Gets the rules of Merge. */
  rules?: MergeRules;
  /** Merge is over, and Render starts. */
  onMerged?: (tree: TreeNode) => void;
  canApplyTargeted?: (
    rangeStructure: any,
    rangePath: string,
    alone: boolean,
    listsWith: ListsWith
  ) => { ok: boolean; rule: string; reason?: string };
}

/** A list in the tree, with the keys of its rows as the server wrote them. */
export interface KeyedList {
  range: any;
  keys: Array<string | undefined>;
}

export type ListsWith = (sentKey: string, tag: string) => KeyedList[];

export function rowKeys(rows: any[], idKey?: string): Array<string | undefined> {
  return rows.map((row) => rowKey(row, idKey));
}

/**
 * The attribute that holds the key of a row, from the one part of the row that is
 * a block: core finds the key in an {{if}}, a {{with}} or a template too.
 */
function keyAttributeInside(row: any, statics: string[]): KeyAttribute | undefined {
  let block: any;
  for (let i = 0; i < statics.length - 1; i++) {
    const value = row?.[i];
    if (!value || typeof value !== "object") continue;
    if (block) return undefined;
    block = value;
  }
  if (!Array.isArray(block?.s)) return undefined;
  return keyAttribute(block.s) ?? keyAttributeInside(block, block.s);
}

/** The paths of the changed lists in the parts of a slot, but not in a row. */
function listsIn(node: any, path: string): string[] {
  if (Array.isArray(node)) return [path];
  if (!node || typeof node !== "object" || node.s) return [];
  return Object.keys(node)
    .filter((slot) => /^\d+$/.test(slot))
    .flatMap((slot) => listsIn(node[slot], `${path}.${slot}`));
}

/**
 * Handles tree state management and HTML reconstruction logic for LiveTemplate.
 */
export class TreeRenderer {
  /** The tree of the page. */
  private tree: TreeNode = {};

  /** Of the HTML that is being written: the ids of the rows of each list whose key is `id`. */
  private rowIds = new Set<string>();

  constructor(private readonly logger: Logger) {}

  /**
   * The tree and the HTML after a message. The tree of the page stays as it is
   * until `keep`, so a failure on the way to the page changes nothing here.
   */
  applyUpdate(update: TreeNode, opts?: ApplyUpdateOptions): UpdateResult {
    expandStaticsTable(update);
    const lists: RuleDecision[] = [];
    const inPlace = this.rangesToUpdateInPlace(update, lists, opts);
    const { tree, changed } = merge(this.tree, update, opts?.rules);
    opts?.onMerged?.(tree);

    this.rowIds = new Set();
    const targetedOps: TargetedRangeOp[] = [];
    const placeholders: UpdateResult["placeholders"] = {};
    for (const [slot, rowTag] of inPlace) {
      const range = tree[slot];
      targetedOps.push({
        rangePath: slot,
        ops: update[slot],
        statics: range.s,
        idKey: range.m?.idKey,
        range,
      });
      placeholders[slot] = this.rangePlaceholder(slot, rowTag, range);
    }
    let html: string | undefined;
    const { rowIds } = this;
    const write = (): string => (html ??= this.reconstructFromTree({ ...tree, ...placeholders }));
    return {
      tree,
      changed,
      lists,
      targetedOps,
      placeholders,
      get html() {
        return write();
      },
      get rowIds() {
        write();
        return rowIds;
      },
    };
  }

  /** The page shows this tree now. */
  keep(tree: TreeNode): void {
    this.tree = tree;
  }

  /**
   * The ranges whose live rows are known, with their row tag. Decided for all of
   * them before the first one changes, while the tree matches the page. `lists`
   * gets the rule that decided for each list.
   */
  private rangesToUpdateInPlace(
    update: TreeNode,
    lists: RuleDecision[],
    opts?: ApplyUpdateOptions
  ): Map<string, string> {
    const found = new Map<string, string>();
    if (!opts?.canApplyTargeted || update.s !== undefined) return found;
    for (const [key, value] of Object.entries(update)) {
      const range = this.tree[key];
      if (!Array.isArray(value)) {
        for (const at of listsIn(value, key)) {
          lists.push({ rule: "y1", at, applied: true, because: "" });
        }
        continue;
      }
      if (!isList(range)) continue;
      const rowTag = leadingTag(String(range.s[0]));
      const alone = slotFillsParent(this.tree.s ?? [], Number(key));
      const { ok, rule, reason } =
        rowTag === undefined
          ? { ok: false, rule: "y3", reason: "" }
          : opts.canApplyTargeted(range, key, alone, (k, tag) => this.listsWith(k, tag));
      lists.push({ rule, at: key, applied: true, because: reason ?? "" });
      if (ok) found.set(key, rowTag!);
    }
    return found;
  }

  /**
   * The HTML that stands for a range whose rows are updated in place. It keeps
   * the whitespace around the rows, so the text beside the range stays the same.
   */
  private rangePlaceholder(path: string, rowTag: string, range: any): string {
    this.noteRowIds(range);
    const row = emptyElement(rowTag, RANGE_PLACEHOLDER_ATTR, path);
    const last = range.d.length - 1;
    if (last < 0) return row;
    const slot = (i: number) => this.renderSlot(range.d[last], i);
    return rowLead(range.s) + row + (rowEnd(range.s)?.(slot) ?? "");
  }

  private listsWith(key: string, tag: string): KeyedList[] {
    const lists: KeyedList[] = [];
    const visit = (node: any): void => {
      if (!node || typeof node !== "object" || Array.isArray(node)) return;
      if (!isList(node)) {
        // Integer keys come in ascending order, which is the page's order.
        for (const slot of Object.keys(node)) {
          if (/^\d+$/.test(slot)) visit(node[slot]);
        }
        return;
      }
      const isTag = leadingTag(String(node.s[0]))?.toLowerCase() === tag;
      for (const item of node.d) {
        if (isTag && rowKey(item, node.m?.idKey) === key) {
          lists.push({ range: node, keys: rowKeys(node.d, node.m?.idKey) });
        }
        visit(item);
      }
    };
    visit(this.tree);
    return lists;
  }

  reset(): void {
    this.tree = {};
  }

  getTreeState(): TreeNode {
    return { ...this.tree };
  }

  /** The HTML of a whole tree. */
  render(tree: TreeNode): string {
    return this.reconstructFromTree(tree);
  }

  private reconstructFromTree(node: TreeNode): string {
    const statics = node.s;
    if (!Array.isArray(statics)) return this.renderValue(node);
    let html = statics[0] ?? "";
    for (let i = 0; i < statics.length - 1; i++) {
      html += this.renderValue(node[i]);
      html += statics[i + 1];
    }
    return html;
  }

  private renderValue(value: any): string {
    if (value === null || value === undefined) return "";
    if (typeof value !== "object") return String(value);
    if (Array.isArray(value.s)) {
      if (!Array.isArray(value.d)) return this.reconstructFromTree(value);
      this.noteRowIds(value);
      return value.d.map((item: any) => this.renderRangeItem(item, value.s)).join("");
    }
    this.logger.debug("Skipping a value that is no part of the page", value);
    return "";
  }

  private noteRowIds(range: any): void {
    const idKey = range.m?.idKey;
    const attribute = keyAttribute(range.s);
    if (attribute ? attribute !== "id" : idKey !== "_k") return;
    for (const row of range.d) {
      if (!attribute && keyAttributeInside(row, range.s) !== "id") continue;
      const key = rowKey(row, idKey);
      if (key) this.rowIds.add(decodeKey(key));
    }
  }

  /**
   * The HTML of one row: its slots between the statics of the list. The
   * `range-dom-applier` uses it too, for a new or a changed row.
   */
  renderRangeItem(item: any, statics: string[]): string {
    let html = statics[0] ?? "";
    for (let i = 0; i < statics.length - 1; i++) {
      html += this.renderValue(item[i]);
      html += statics[i + 1];
    }
    return html;
  }

  /** The HTML of one slot of a range item. */
  renderSlot(item: any, slot: number): string {
    return this.renderValue(item[slot]);
  }
}
