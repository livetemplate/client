import { cssEscape } from "../utils/css-escape";
import { findAll, getAttribute, isInPage, nameOf } from "../utils/read-node";
import { mapCaret } from "./caret";

/** What the user marked in a text field. */
interface Marked {
  text: string;
  start: number;
  end: number;
  direction: "forward" | "backward" | "none";
}

interface Focused {
  el: HTMLElement;
  marked?: Marked;
  /** The caret in an element with contenteditable. */
  caret?: [Node, number, Node, number];
  scroll?: [number, number];
}

/** Such a browser moves an element with its focus and its scroll position. */
const movesFocus = typeof Element !== "undefined" && "moveBefore" in Element.prototype;

/**
 * Keeps the focus during an update. An update can move the element with the focus, and
 * then some browsers take the focus away. It gets it back if nothing else has it now.
 */
export class FocusKeeper {
  private before: Focused | undefined;

  /** Before an update of what is in `root`. */
  remember(root: Element): void {
    const el = document.activeElement as HTMLElement | null;
    this.before = el && el !== document.body && root.contains(el) ? stateOf(el) : undefined;
  }

  /**
   * After it. If the element with the focus is gone, the field gets it from which the user
   * came to this element, for example to a list of suggestions.
   */
  giveBack(root: Element, cameFrom?: HTMLElement): void {
    const { before } = this;
    this.before = undefined;
    const { activeElement, body } = document;
    if (!before || (activeElement && activeElement !== body)) return;
    const el = isInPage(before.el) ? before.el : (sameField(root, before.el) ?? cameFrom);
    if (!el || !isInPage(el)) return;
    el.focus({ preventScroll: true });
    if (el !== document.activeElement) return;
    if (before.marked) mark(el as HTMLInputElement, before.marked);
    if (before.caret) putCaret(el, before.caret);
    if (before.scroll) [el.scrollLeft, el.scrollTop] = before.scroll;
  }
}

function stateOf(el: HTMLElement): Focused {
  const state: Focused = { el };
  if (!movesFocus) state.scroll = [el.scrollLeft, el.scrollTop]; // this can make a new layout
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const { value: text, selectionStart: start, selectionEnd: end, selectionDirection: direction } = el;
    if (start !== null && end !== null) state.marked = { text, start, end, direction: direction ?? "none" };
  } else if (el.isContentEditable) {
    const selection = document.getSelection();
    if (selection?.anchorNode && selection.focusNode) {
      state.caret = [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset];
    }
  }
  return state;
}

function mark(el: HTMLInputElement, { text, start, end, direction }: Marked): void {
  if (el.selectionStart === null) return; // a new element can have a different type
  const to = mapCaret(text, el.value);
  el.setSelectionRange(to(start), to(end), direction);
}

function putCaret(el: HTMLElement, [anchor, anchorAt, focus, focusAt]: [Node, number, Node, number]): void {
  if (!el.contains(anchor) || !el.contains(focus)) return;
  const inside = (n: Node, at: number) => Math.min(at, n.nodeValue?.length ?? n.childNodes.length);
  document.getSelection()?.setBaseAndExtent(anchor, inside(anchor, anchorAt), focus, inside(focus, focusAt));
}

/** The field that took the place of one that is gone: with its id, or the only one with its name. */
function sameField(root: Element, gone: HTMLElement): HTMLElement | undefined {
  const name = getAttribute(gone, "name");
  const selector = gone.id ? `[id="${cssEscape(gone.id)}"]` : name ? `[name="${cssEscape(name)}"]` : undefined;
  if (!selector || !/^(INPUT|TEXTAREA|SELECT)$/.test(nameOf(gone))) return undefined;
  const found = Array.from(findAll(root, selector)).filter((el) => nameOf(el) === nameOf(gone));
  return found.length === 1 ? (found[0] as HTMLElement) : undefined;
}
