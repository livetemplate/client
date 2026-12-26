import type { TreeNode, UpdateResponse } from "../types";
import { merge } from "./merge";
import { expandStaticsTable } from "./statics-table";

/**
 * The answers over HTTP to a form and to its file, which are two requests. When the older
 * answer comes last, the client makes the page again from both, in the order of core. The
 * full page is no replacement: a state that core does not store is only in the answers.
 */
export class InOrder {
  private before: TreeNode | undefined;
  private answers: UpdateResponse[] = [];

  /** before is the tree of the page until this answer. */
  add(answer: UpdateResponse, before: TreeNode): void {
    this.before ??= before;
    this.answers.push(answer);
  }

  /** The page does not show this one. */
  addLate(answer: UpdateResponse): void {
    if (this.before) this.answers.push(answer);
  }

  forget(): void {
    this.before = undefined;
    this.answers = [];
  }

  /**
   * The page, and the answers in their sequence. Undefined if only the server knows
   * the page.
   */
  page(): { tree: TreeNode; answers: UpdateResponse[] } | undefined {
    if (!this.before) return undefined;
    const answers = [...this.answers].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    let tree = this.before;
    try {
      for (const answer of answers) {
        expandStaticsTable(answer.tree);
        tree = merge(tree, answer.tree).tree;
      }
    } catch {
      return undefined;
    }
    return tree.s && { tree, answers };
  }
}
