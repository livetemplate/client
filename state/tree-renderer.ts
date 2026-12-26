import type { TreeNode } from "../types";
import { merge, type Merged, type MergeRules } from "./merge";
import { fullHTML } from "./render";
import { expandStaticsTable } from "./statics-table";

/** Holds the tree of the page. */
export class TreeRenderer {
  private tree: TreeNode = {};

  /**
   * The tree after a message. The tree of the page stays as it is until `keep`, so a
   * failure on the way to the page changes nothing here.
   */
  applyUpdate(update: TreeNode, rules?: MergeRules): Merged {
    expandStaticsTable(update);
    return merge(this.tree, update, rules);
  }

  /** The page shows this tree now. */
  keep(tree: TreeNode): void {
    this.tree = tree;
  }

  reset(): void {
    this.tree = {};
  }

  getTreeState(): TreeNode {
    return { ...this.tree };
  }

  /** The HTML of a whole tree. */
  render(tree: TreeNode): string {
    return fullHTML(tree);
  }
}
