import { TreeRenderer, type ApplyUpdateOptions } from "../../state/tree-renderer";
import type { TreeNode } from "../../types";

/** A renderer whose page shows each update. */
export class KeptRenderer extends TreeRenderer {
  applyUpdate(update: TreeNode, opts?: ApplyUpdateOptions) {
    const result = super.applyUpdate(update, opts);
    this.keep(result.tree);
    return result;
  }

  html(): string {
    return this.render(this.getTreeState());
  }
}
