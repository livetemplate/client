import type { RuleDecision, TargetedRangeOp, TreeNode, UpdateResult } from "../types";
import type { Logger } from "../utils/logger";
import { expandStaticsTable } from "./statics-table";
import { RANGE_PLACEHOLDER_ATTR } from "./range-dom-applier";
import { rowEnd, rowLead } from "./row-space";
import { emptyElement, leadingTag, slotFillsParent } from "../utils/html-tags";

/**
 * Optional context for `applyUpdate` that opts into per-op targeted DOM
 * mutation. When `canApplyTargeted` returns true for a top-level diff-op
 * key, applyUpdate mutates treeState in place (no deepClone) and emits
 * a `TargetedRangeOp` in the result. The caller is then responsible for
 * applying the op directly to the live DOM (typically via RangeDomApplier).
 *
 * In `result.html` the range's rows are replaced by one placeholder: an empty
 * row element, so the HTML parser puts it where it puts real rows (in the
 * <tbody> it adds to a table, for example).
 *
 * `alone` is true when the template puts nothing but the range in its parent.
 * `listsWith` gives the page's lists, as it shows them now, that have a row with
 * this key (as the server wrote it) and tag, in page order.
 */
export interface ApplyUpdateOptions {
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

interface RangeStateEntry {
  items: any[];
  statics: any[];
}

/**
 * Deep clone an object. Uses structuredClone if available (Node 17+, modern browsers),
 * falls back to JSON.parse/stringify for older environments.
 */
function deepClone<T>(obj: T): T {
  if (typeof structuredClone === "function") {
    return structuredClone(obj);
  }
  return JSON.parse(JSON.stringify(obj));
}

/**
 * Checks if a node is a valid range structure.
 *
 * A "range" in LiveTemplate represents a {{range .Items}}...{{end}} construct.
 * It has:
 * - `d` (dynamics): Array of rendered items
 * - `s` (statics): Array of static HTML fragments between dynamic slots
 *
 * A "non-range" is any other tree node (e.g., an {{else}} clause with simple content).
 *
 * @param node - The tree node to check
 * @returns true if the node has both `d` and `s` arrays (valid range structure)
 */
function isRangeNode(node: any): boolean {
  return (
    node != null &&
    typeof node === "object" &&
    Array.isArray(node.d) &&
    Array.isArray(node.s)
  );
}

/** Whether an update value is a list of range operations. */
function isDiffOps(value: any): value is any[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    Array.isArray(value[0]) &&
    typeof value[0][0] === "string"
  );
}

/**
 * The key of a range's item, or undefined if it has none. It is the text as the
 * server wrote it in the HTML (a&amp;b), as in the operations. The page has the
 * decoded key (a&b): see `decodeKey`.
 */
export function rangeItemKey(item: any, idKey?: string): string | undefined {
  if (!item || typeof item !== "object") return undefined;
  if (item._k !== undefined) return String(item._k);
  if (idKey === "_k") return ""; // the server leaves out an empty key
  return idKey && item[idKey] !== undefined ? String(item[idKey]) : undefined;
}

export function rangeItemKeys(items: any[], idKey?: string): Array<string | undefined> {
  return items.map((item) => rangeItemKey(item, idKey));
}

/** The index of the item with this key, or -1. */
export function indexOfItemKey(items: any[], key: string, idKey?: string): number {
  return items.findIndex((item) => rangeItemKey(item, idKey) === key);
}

/**
 * Checks if a node or any of its nested children contains a range structure.
 *
 * This is needed for detecting structure transitions like:
 * - {{if .ShowList}}<ul>{{range .Items}}...{{end}}</ul>{{else}}<p>Hidden</p>{{end}}
 *
 * When ShowList changes from true to false, the outer node doesn't have `d` directly,
 * but its child at position "0" does. We need to detect this nested range to know
 * that a full replacement is required instead of a merge.
 *
 * @param node - The tree node to check
 * @returns true if this node or any nested child has a range structure
 */
function hasRangeAnywhere(node: any, depth = 0): boolean {
  // Depth limit to prevent potential stack overflow on deeply nested or malformed trees
  const MAX_DEPTH = 50;
  if (depth > MAX_DEPTH || node == null || typeof node !== "object" || Array.isArray(node)) {
    return false;
  }

  // Check if this node itself is a range
  if (isRangeNode(node)) {
    return true;
  }

  // Check numeric keys (dynamic positions) for nested ranges
  for (const key of Object.keys(node)) {
    if (/^\d+$/.test(key)) {
      const child = node[key];
      if (child != null && typeof child === "object" && !Array.isArray(child)) {
        if (hasRangeAnywhere(child, depth + 1)) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Determines if a structure transition requires full replacement instead of merge.
 *
 * This handles cases where:
 * 1. Old structure has a range (directly or nested) but new structure doesn't
 * 2. New structure has statics (indicating a complete structure definition)
 * 3. Old structure has dynamics that new structure doesn't have
 *
 * @param existing - The existing tree node
 * @param update - The update tree node
 * @returns true if the update should fully replace existing instead of merging
 */
function shouldFullReplace(existing: any, update: any): boolean {
  // If update doesn't have statics, it's a partial update, not a replacement
  if (!update.s || !Array.isArray(update.s)) {
    return false;
  }

  // The node itself switched between a range ({d, s}) and a non-range node: a
  // different template branch. Checked before the "anywhere" rule below, which
  // misses it when the new node holds a range deeper down — the merge then kept
  // the old `d` and rendered the old range with the new statics.
  //   range → non-range: the update has numbered dynamic slots, which a range
  //     node never has (its dynamics live in `d`). Requiring them keeps a
  //     range update that carries statics but omits `d` merging as before.
  //   non-range → range: the update carries `d`.
  const existingIsRange = Array.isArray(existing.d);
  const updateIsRange = Array.isArray(update.d);
  const updateHasSlots = Object.keys(update).some((k) => /^\d+$/.test(k));
  if (existingIsRange && !updateIsRange && updateHasSlots) {
    return true;
  }
  if (!existingIsRange && updateIsRange) {
    return true;
  }

  // Check for range→non-range transition (including nested ranges)
  if (hasRangeAnywhere(existing) && !hasRangeAnywhere(update)) {
    return true;
  }

  // Check if existing has dynamics that update doesn't have
  for (const key of Object.keys(existing)) {
    if (/^\d+$/.test(key) && !(key in update)) {
      // Existing has a dynamic position that update doesn't
      // If update has statics, this is a structure change
      return true;
    }
  }

  return false;
}

/** The paths of the changed lists in the parts of a slot, but not in a row. */
function listsIn(node: any, path: string): string[] {
  if (isDiffOps(node)) return [path];
  if (!node || typeof node !== "object" || Array.isArray(node) || node.s) return [];
  return Object.keys(node)
    .filter((slot) => /^\d+$/.test(slot))
    .flatMap((slot) => listsIn(node[slot], `${path}.${slot}`));
}

/**
 * Handles tree state management and HTML reconstruction logic for LiveTemplate.
 */
export class TreeRenderer {
  private treeState: TreeNode = {};
  private rangeState: Record<string, RangeStateEntry> = {};
  private rangeIdKeys: Record<string, string> = {};

  constructor(private readonly logger: Logger) {}

  applyUpdate(
    update: TreeNode,
    opts?: ApplyUpdateOptions
  ): UpdateResult {
    // Resolve a message's statics table first: every path that applies a tree
    // comes through here, so nothing below ever sees a statics index.
    expandStaticsTable(update);
    let changed = false;
    const targetedOps: TargetedRangeOp[] = [];
    const placeholders = new Map<string, string>();
    const lists: RuleDecision[] = [];
    const inPlace = this.rangesToUpdateInPlace(update, lists, opts);

    for (const [key, value] of Object.entries(update)) {
      if (isDiffOps(value)) {
        // Check if there's an existing range structure to apply operations to
        const existing = this.treeState[key];

        if (isRangeNode(existing)) {
          const rowTag = inPlace.get(key);
          if (rowTag !== undefined) {
            // Mutate in place — applyDifferentialOpsToRange uses splice/push/unshift
            // on existing.d, so no fresh array is created and treeState[key]
            // remains the same object reference (now with updated contents).
            this.applyDifferentialOpsToRange(existing, value, key);
            targetedOps.push({
              rangePath: key,
              ops: value,
              statics: existing.s,
              idKey: existing.m?.idKey,
              range: existing,
            });
            // With its last row gone the range shows its {{else}}, if it has
            // one. Without a placeholder the caller renders the whole page.
            if (existing.d.length > 0 || !existing["else"]) {
              placeholders.set(key, this.rangePlaceholder(key, rowTag, existing));
            }
          } else {
            // Apply differential operations to a clone (defensive, fallback path)
            this.treeState[key] = deepClone(existing);
            this.applyDifferentialOpsToRange(this.treeState[key], value, key);
          }
        } else {
          // No existing range, store operations directly (will use rangeState later)
          this.treeState[key] = value;
        }
        changed = true;
      } else {
        const oldValue = this.treeState[key];
        const newValue =
          typeof value === "object" && value !== null && !Array.isArray(value)
            ? this.deepMergeTreeNodes(oldValue, value, key)
            : value;

        if (JSON.stringify(oldValue) !== JSON.stringify(newValue)) {
          this.treeState[key] = newValue;
          changed = true;
        }
      }
    }

    const html = this.reconstructFromTree(
      this.treeState,
      "",
      placeholders.size > 0 ? placeholders : undefined
    );
    const result: UpdateResult = { html, changed, lists };
    if (targetedOps.length > 0) {
      result.targetedOps = targetedOps;
    }
    return result;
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
      const range = this.treeState[key];
      if (!isDiffOps(value)) {
        for (const at of listsIn(value, key)) {
          lists.push({ rule: "y1", at, applied: true, because: "" });
        }
        continue;
      }
      if (!isRangeNode(range)) continue;
      const rowTag = leadingTag(String(range.s[0]));
      const alone = slotFillsParent(this.treeState.s ?? [], Number(key));
      // A list that now shows its {{else}} has no rows to update.
      const removed = range.else ? value.filter((op) => op[0] === "r").length : -1;
      if (removed === value.length && removed >= range.d.length) continue;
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
      if (!isRangeNode(node)) {
        // Integer keys come in ascending order, which is the page's order.
        for (const slot of Object.keys(node)) {
          if (/^\d+$/.test(slot)) visit(node[slot]);
        }
        return;
      }
      if (node.d.length === 0) visit(node.else);
      const isTag = leadingTag(String(node.s[0]))?.toLowerCase() === tag;
      for (const item of node.d) {
        if (isTag && rangeItemKey(item, node.m?.idKey) === key) {
          lists.push({ range: node, keys: rangeItemKeys(node.d, node.m?.idKey) });
        }
        visit(item);
      }
    };
    visit(this.treeState);
    return lists;
  }

  reset(): void {
    this.treeState = {};
    this.rangeState = {};
    this.rangeIdKeys = {};
  }

  getTreeState(): TreeNode {
    return { ...this.treeState };
  }

  getStaticStructure(): string[] | null {
    return this.treeState.s || null;
  }

  /**
   * Re-render the current treeState as full HTML, with no targeted-apply
   * skip placeholders. Used by `LiveTemplateClient.updateDOM` as a fallback
   * when one or more targeted-apply DOM mutations failed: the treeState is
   * authoritative, so a full rebuild + morphdom pass restores consistency.
   */
  renderState(): string {
    return this.reconstructFromTree(this.treeState, "");
  }

  private deepMergeTreeNodes(
    existing: any,
    update: any,
    currentPath: string = ""
  ): any {
    if (
      typeof update !== "object" ||
      update === null ||
      Array.isArray(update)
    ) {
      return update;
    }

    if (
      typeof existing !== "object" ||
      existing === null ||
      Array.isArray(existing)
    ) {
      return update;
    }

    // Detect structure transitions that require full replacement instead of merge.
    // This handles:
    // 1. Direct range→non-range: existing has d/s arrays, update doesn't
    // 2. Nested range→non-range: existing has range in a child, update doesn't
    // 3. Structure changes: existing has dynamics that update doesn't have
    //
    // Without this check, old range data would be preserved and mixed with
    // new statics, causing wrong content or memory leaks.
    if (shouldFullReplace(existing, update)) {
      this.logger.debug(
        `[deepMerge] Structure transition at path ${currentPath}, replacing instead of merging`
      );
      return update;
    }

    const merged: any = { ...existing };
    // New rows come with the slot of their key, or have none.
    if (Array.isArray(update.d)) delete merged.m;

    for (const [key, value] of Object.entries(update)) {
      const fieldPath = currentPath ? `${currentPath}.${key}` : key;

      // Check if value is a differential operations array
      const isDifferentialOps = isDiffOps(value);

      // Check if existing value is a range structure
      const existingIsRange =
        merged[key] &&
        typeof merged[key] === "object" &&
        !Array.isArray(merged[key]) &&
        Array.isArray(merged[key].d) &&
        Array.isArray(merged[key].s);

      if (isDifferentialOps && existingIsRange) {
        // Deep clone the range structure before modifying to avoid mutating the original
        // (shallow copy {...existing} keeps shared references to nested objects)
        merged[key] = deepClone(merged[key]);
        // Apply differential operations to the cloned range
        this.logger.debug(
          `[deepMerge] Applying diff ops at path ${fieldPath}`,
          { ops: value, rangeItems: merged[key].d?.length }
        );
        this.applyDifferentialOpsToRange(merged[key], value, fieldPath);
      } else if (
        typeof value === "object" &&
        value !== null &&
        !Array.isArray(value) &&
        typeof merged[key] === "object" &&
        merged[key] !== null &&
        !Array.isArray(merged[key])
      ) {
        merged[key] = this.deepMergeTreeNodes(merged[key], value, fieldPath);
      } else {
        merged[key] = value;
      }
    }

    return merged;
  }

  /**
   * Applies differential operations to the provided range structure in-place.
   * The caller is responsible for passing the object to be mutated (typically a clone).
   * This is called when merging nested updates that contain range operations.
   */
  private applyDifferentialOpsToRange(
    rangeStructure: any,
    operations: any[],
    statePath: string
  ): void {
    // Validate rangeStructure before proceeding
    if (
      !rangeStructure ||
      typeof rangeStructure !== "object" ||
      !Array.isArray(rangeStructure.d) ||
      !Array.isArray(rangeStructure.s)
    ) {
      this.logger.error(
        `[applyDiffOpsToRange] Invalid rangeStructure at path ${statePath}`,
        { rangeStructure }
      );
      return;
    }

    const currentItems = rangeStructure.d;

    // Ensure rangeState is synchronized
    if (!this.rangeState[statePath]) {
      this.rangeState[statePath] = {
        items: currentItems,
        statics: rangeStructure.s,
      };
    }
    // Also check for idKey metadata
    if (
      rangeStructure.m &&
      typeof rangeStructure.m === "object" &&
      typeof rangeStructure.m.idKey === "string"
    ) {
      this.rangeIdKeys[statePath] = rangeStructure.m.idKey;
    }

    this.logger.debug(
      `[applyDiffOpsToRange] path=${statePath}, idKey=${this.rangeIdKeys[statePath]}, items=${currentItems.length}, ops=${operations.length}`
    );

    for (const operation of operations) {
      if (!Array.isArray(operation) || operation.length < 2) {
        continue;
      }

      const opType = operation[0];

      switch (opType) {
        case "r": {
          const key = operation[1];
          const removeIndex = indexOfItemKey(currentItems, key, this.rangeIdKeys[statePath]);
          this.logger.debug(
            `[applyDiffOpsToRange] Remove: key=${key}, index=${removeIndex}, total=${currentItems.length}`
          );
          if (removeIndex >= 0) {
            currentItems.splice(removeIndex, 1);
            this.logger.debug(`[applyDiffOpsToRange] After removal: ${currentItems.length} items`);
          } else {
            this.logger.debug(`[applyDiffOpsToRange] Remove failed: key ${key} not found`);
          }
          break;
        }
        case "u": {
          const updateIndex = indexOfItemKey(currentItems, operation[1], this.rangeIdKeys[statePath]);
          const changes = operation[2];
          if (updateIndex >= 0 && changes) {
            currentItems[updateIndex] = this.mergeRangeItem(
              currentItems[updateIndex],
              changes,
              statePath
            );
          }
          break;
        }
        case "a": {
          const itemsToAdd = Array.isArray(operation[1])
            ? operation[1]
            : [operation[1]];
          if (operation[2]) {
            rangeStructure.s = operation[2];
          }
          currentItems.push(...itemsToAdd);
          // An empty range learns its key from its first items.
          if (operation[3]?.idKey) {
            rangeStructure.m = operation[3];
          }
          if (
            operation[3] &&
            typeof operation[3] === "object" &&
            operation[3].idKey
          ) {
            this.rangeIdKeys[statePath] = operation[3].idKey;
          }
          break;
        }
        case "p": {
          const itemsToPrepend = Array.isArray(operation[1])
            ? operation[1]
            : [operation[1]];
          if (operation[2]) {
            rangeStructure.s = operation[2];
          }
          currentItems.unshift(...itemsToPrepend);
          break;
        }
        case "i": {
          const targetIndex = indexOfItemKey(currentItems, operation[1], this.rangeIdKeys[statePath]);
          if (targetIndex >= 0) {
            const itemsToInsert = Array.isArray(operation[2])
              ? operation[2]
              : [operation[2]];
            currentItems.splice(targetIndex + 1, 0, ...itemsToInsert);
          }
          break;
        }
        case "o": {
          const newOrder = operation[1] as string[];
          const reorderedItems: any[] = [];
          const itemsByKey = new Map<string, any>();

          rangeItemKeys(currentItems, this.rangeIdKeys[statePath]).forEach((itemKey, i) => {
            if (itemKey !== undefined) itemsByKey.set(itemKey, currentItems[i]);
          });

          for (const orderedKey of newOrder) {
            const item = itemsByKey.get(orderedKey);
            if (item) {
              reorderedItems.push(item);
            }
          }

          currentItems.length = 0;
          currentItems.push(...reorderedItems);
          break;
        }
        default:
          break;
      }
    }

    // Update rangeState to reflect the changes
    this.rangeState[statePath] = {
      items: currentItems,
      statics: rangeStructure.s,
    };
  }

  private reconstructFromTree(
    node: TreeNode,
    statePath: string,
    placeholders?: Map<string, string>
  ): string {
    if (node.s && Array.isArray(node.s)) {
      let html = "";

      for (let i = 0; i < node.s.length; i++) {
        const staticSegment = node.s[i];
        html += staticSegment;

        if (i < node.s.length - 1) {
          const dynamicKey = i.toString();
          if (node[dynamicKey] !== undefined) {
            const newStatePath = statePath
              ? `${statePath}.${dynamicKey}`
              : dynamicKey;

            const placeholder = placeholders?.get(newStatePath);
            if (placeholder !== undefined) {
              html += placeholder;
              continue;
            }

            html += this.renderValue(
              node[dynamicKey],
              dynamicKey,
              newStatePath
            );
          }
        }
      }

      html = html.replace(/<root>/g, "").replace(/<\/root>/g, "");
      return html;
    }

    return this.renderValue(node, "", statePath);
  }

  private renderValue(
    value: any,
    fieldKey?: string,
    statePath?: string
  ): string {
    if (value === null || value === undefined) {
      return "";
    }

    if (typeof value === "object" && !Array.isArray(value)) {
      if (
        value.d &&
        Array.isArray(value.d) &&
        value.s &&
        Array.isArray(value.s)
      ) {
        const stateKey = statePath || fieldKey || "";
        if (stateKey) {
          this.rangeState[stateKey] = {
            items: value.d,
            statics: value.s,
          };
          if (
            value.m &&
            typeof value.m === "object" &&
            typeof value.m.idKey === "string"
          ) {
            this.rangeIdKeys[stateKey] = value.m.idKey;
          }
        }
        return this.renderRangeStructure(value, fieldKey, statePath);
      }

      if ("s" in value && Array.isArray((value as TreeNode).s)) {
        return this.reconstructFromTree(value as TreeNode, statePath || "");
      }

      // Handle objects with only numeric keys (dynamics without statics)
      // This occurs when server sends partial updates for nested TreeNodes
      const keys = Object.keys(value);
      const numericKeys = keys.filter((k) => /^\d+$/.test(k)).sort((a, b) => parseInt(a) - parseInt(b));
      if (numericKeys.length > 0 && numericKeys.length === keys.length) {
        // All keys are numeric - render each dynamic value in order
        return numericKeys
          .map((k) => {
            const itemStatePath = statePath ? `${statePath}.${k}` : k;
            return this.renderValue((value as Record<string, unknown>)[k], k, itemStatePath);
          })
          .join("");
      }
    }

    if (Array.isArray(value)) {
      if (
        value.length > 0 &&
        Array.isArray(value[0]) &&
        typeof value[0][0] === "string"
      ) {
        return this.applyDifferentialOperations(value, statePath);
      }

      return value
        .map((item, idx) => {
          const itemKey = idx.toString();
          const itemStatePath = statePath ? `${statePath}.${itemKey}` : itemKey;
          if (typeof item === "object" && item && (item as TreeNode).s) {
            return this.reconstructFromTree(item as TreeNode, itemStatePath);
          }
          return this.renderValue(item, itemKey, itemStatePath);
        })
        .join("");
    }

    if (typeof value === "object") {
      // Plain data objects (without tree structure) are state values that shouldn't be rendered.
      // This happens when state contains objects like EditingItem that are used by server-side
      // templates but aren't meant to be rendered directly in the DOM.
      // Skip them silently instead of converting to "[object Object]".
      this.logger.debug(
        "Skipping plain object value (not a tree node) - this is normal for state-only data"
      );
      return "";
    }

    return String(value);
  }

  private renderRangeStructure(
    rangeNode: any,
    fieldKey?: string,
    statePath?: string
  ): string {
    const { d: dynamics, s: statics } = rangeNode;

    if (!dynamics || !Array.isArray(dynamics)) {
      return "";
    }

    if (dynamics.length === 0) {
      if (rangeNode["else"]) {
        const elseKey = "else";
        const elseStatePath = statePath ? `${statePath}.else` : "else";
        return this.renderValue(rangeNode["else"], elseKey, elseStatePath);
      }
      return "";
    }

    if (statics && Array.isArray(statics)) {
      return dynamics
        .map((item: any, itemIdx: number) =>
          this.renderRangeItem(item, itemIdx, statics, statePath)
        )
        .join("");
    }

    return dynamics
      .map((item: any, idx: number) => {
        const itemKey = idx.toString();
        const itemStatePath = statePath ? `${statePath}.${itemKey}` : itemKey;
        return this.renderValue(item, itemKey, itemStatePath);
      })
      .join("");
  }

  /**
   * Renders a single range item to HTML by interleaving its dynamic slots
   * with the range's statics.
   *
   * Used by `renderRangeStructure` and `renderItemsWithStatics` for full
   * range rendering, and by `range-dom-applier` to render a single new
   * or updated item for targeted DOM mutations.
   */
  renderRangeItem(
    item: any,
    itemIdx: number,
    statics: string[],
    statePath?: string
  ): string {
    let html = statics[0] ?? "";

    for (let i = 0; i < statics.length - 1; i++) {
      const value = item[i];
      if (value !== null && typeof value === "object") {
        // Only a nested node needs its path, and building one costs time.
        const path = statePath ? `${statePath}.${itemIdx}.${i}` : `${itemIdx}.${i}`;
        html += this.renderValue(value, String(i), path);
      } else {
        html += this.renderValue(value);
      }
      html += statics[i + 1];
    }

    return html;
  }

  /** The HTML of one slot of a range item. */
  renderSlot(item: any, slot: number): string {
    return this.renderValue(item[slot]);
  }

  private applyDifferentialOperations(
    operations: any[],
    statePath?: string
  ): string {
    if (!statePath || !this.rangeState[statePath]) {
      return "";
    }

    const rangeData = this.rangeState[statePath];
    const currentItems = [...rangeData.items];
    const statics = rangeData.statics;

    for (const operation of operations) {
      if (!Array.isArray(operation) || operation.length < 2) {
        continue;
      }

      const opType = operation[0];

      switch (opType) {
        case "r": {
          const removeIndex = indexOfItemKey(currentItems, operation[1], this.rangeIdKeys[statePath]);
          if (removeIndex >= 0) {
            currentItems.splice(removeIndex, 1);
          }
          break;
        }
        case "u": {
          const updateIndex = indexOfItemKey(currentItems, operation[1], this.rangeIdKeys[statePath]);
          const changes = operation[2];
          if (updateIndex >= 0 && changes) {
            currentItems[updateIndex] = this.mergeRangeItem(
              currentItems[updateIndex],
              changes,
              statePath || ""
            );
          }
          break;
        }
        case "a": {
          this.addItemsToRange(
            currentItems,
            operation[1],
            operation[2],
            rangeData,
            false
          );
          if (
            operation[3] &&
            typeof operation[3] === "object" &&
            operation[3].idKey
          ) {
            this.rangeIdKeys[statePath] = operation[3].idKey;
          }
          break;
        }
        case "p": {
          this.addItemsToRange(
            currentItems,
            operation[1],
            operation[2],
            rangeData,
            true
          );
          break;
        }
        case "i": {
          const targetIndex = indexOfItemKey(currentItems, operation[1], this.rangeIdKeys[statePath]);
          if (targetIndex >= 0) {
            const itemsToInsert = Array.isArray(operation[2])
              ? operation[2]
              : [operation[2]];
            currentItems.splice(targetIndex + 1, 0, ...itemsToInsert);
          }
          break;
        }
        case "o": {
          const newOrder = operation[1] as string[];
          const reorderedItems: any[] = [];
          const itemsByKey = new Map<string, any>();

          rangeItemKeys(currentItems, this.rangeIdKeys[statePath]).forEach((itemKey, i) => {
            if (itemKey !== undefined) itemsByKey.set(itemKey, currentItems[i]);
          });

          for (const orderedKey of newOrder) {
            const item = itemsByKey.get(orderedKey);
            if (item) {
              reorderedItems.push(item);
            }
          }

          currentItems.length = 0;
          currentItems.push(...reorderedItems);
          break;
        }
        default:
          break;
      }
    }

    this.rangeState[statePath] = {
      items: currentItems,
      statics: rangeData.statics,
    };

    this.treeState[statePath] = {
      d: currentItems,
      s: rangeData.statics,
    };

    const rangeStructure = this.getCurrentRangeStructure(statePath);
    if (rangeStructure && rangeStructure.s) {
      return this.renderItemsWithStatics(
        currentItems,
        rangeStructure.s,
        statePath
      );
    }

    return currentItems.map((item) => this.renderValue(item)).join("");
  }

  private getCurrentRangeStructure(stateKey: string): any {
    if (this.rangeState[stateKey]) {
      return {
        d: this.rangeState[stateKey].items,
        s: this.rangeState[stateKey].statics,
      };
    }

    const fieldValue = this.treeState[stateKey];
    if (
      fieldValue &&
      typeof fieldValue === "object" &&
      (fieldValue as TreeNode).s
    ) {
      return fieldValue;
    }

    return null;
  }

  private renderItemsWithStatics(
    items: any[],
    statics: string[],
    statePath?: string
  ): string {
    const result = items
      .map((item: any, itemIdx: number) =>
        this.renderRangeItem(item, itemIdx, statics, statePath)
      )
      .join("");

    if (this.logger.isDebugEnabled()) {
      this.logger.debug("[renderItemsWithStatics] statics:", statics);
      this.logger.debug("[renderItemsWithStatics] items count:", items.length);
      this.logger.debug(
        "[renderItemsWithStatics] result snippet:",
        result.substring(0, 200)
      );
    }

    return result;
  }

  private addItemsToRange(
    currentItems: any[],
    items: any,
    statics: any[] | undefined,
    rangeData: RangeStateEntry,
    prepend: boolean
  ): void {
    if (statics) {
      rangeData.statics = statics;
    }

    if (!items) return;

    const itemsArray = Array.isArray(items) ? items : [items];
    if (prepend) {
      currentItems.unshift(...itemsArray);
    } else {
      currentItems.push(...itemsArray);
    }
  }

  /**
   * Merges changes into a range item using deep merge to preserve statics.
   * When the server sends partial updates like {"5": {"0": "new text"}},
   * we need to merge this into the existing item's field 5, not replace it.
   * Shallow spread would lose the statics ({"s": [...]}) that the client has cached.
   */
  private mergeRangeItem(item: any, changes: any, statePath: string): any {
    return this.deepMergeTreeNodes(item, changes, `${statePath}.item`);
  }
}
