import type { TreeNode } from "../types";
import { elementsIn, findAll, nameOf } from "../utils/read-node";

const [SLOT, BRANCH, END] = ["slot", "branch", "end"];

/**
 * Before the first tree, a custom element can have drawn its content itself, for example
 * from its attributes. Or the content came with the page, and the server took it away
 * since then. The template of the first tree says most of it.
 */
export class FirstContent {
  private marked: Element | undefined;

  /** `root`: the first tree as HTML. */
  constructor(private readonly tree: TreeNode, private readonly root: Element, private readonly parse: (html: string) => Element) {}

  /** The template has nothing in `to` now. Whether `live` drew what it has. */
  isOwn(live: Element, to: Element): boolean {
    // An element with a shadow draws there, and one without a script draws nothing.
    if (live.shadowRoot || !customElements.get(live.localName)) return false;
    this.marked ??= this.parse(withMarks(this.tree));
    const tag = nameOf(to);
    const like = findAll(this.marked, tag)[Array.from(findAll(this.root, tag)).indexOf(to)];
    if (!like || like.firstChild) return false; // the template has a slot in it
    // Another branch of an {{if}} can have the element with a text. Nobody can know it here.
    return elementsIn(live).length > 0 || !this.isInBranch(like);
  }

  private isInBranch(el: Element): boolean {
    const comments = document.createTreeWalker(this.marked!, NodeFilter.SHOW_COMMENT);
    let depth = 0;
    while (comments.nextNode()) {
      const { currentNode: mark } = comments;
      if (mark.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING) break;
      if (mark.nodeValue === BRANCH) depth++;
      if (mark.nodeValue === END) depth--;
    }
    return depth > 0;
  }
}

/** The HTML of a tree, with a comment at each slot that is not in a tag. */
function withMarks(tree: TreeNode): string {
  let html = "";
  const mark = (name: string): void => {
    if (html.lastIndexOf("<") <= html.lastIndexOf(">")) html += `<!--${name}-->`;
  };
  const write = (value: any, isTop = false): void => {
    if (value === null || typeof value !== "object" || !Array.isArray(value.s)) {
      if (value === null || typeof value !== "object") html += value ?? "";
      return;
    }
    const isBranch = !isTop && !Array.isArray(value.d);
    if (isBranch) mark(BRANCH);
    for (const row of Array.isArray(value.d) ? value.d : [value]) {
      html += value.s[0] ?? "";
      for (let i = 1; i < value.s.length; i++) {
        mark(SLOT);
        write(row[i - 1]);
        html += value.s[i];
      }
    }
    if (isBranch) mark(END);
  };
  write(tree, true);
  return html;
}
