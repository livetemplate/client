import { TreeRenderer } from "../../state/tree-renderer";
import type { TreeNode } from "../../types";

/** A renderer whose page shows each update. */
export class KeptRenderer extends TreeRenderer {
  applyUpdate(update: TreeNode) {
    const result = super.applyUpdate(update);
    this.keep(result.tree);
    return { ...result, html: this.html() };
  }

  html(): string {
    return this.render(this.getTreeState());
  }
}
