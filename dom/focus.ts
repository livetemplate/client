import { cssEscape } from "../utils/css-escape";
import { closest, contains, findAll, findFrom, getAttribute, isInPage, matches, nameOf } from "../utils/read-node";
import { mapCaret } from "./caret";
import { kindOf, type Kind } from "./controls";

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
  /** All fields with its name, before an update that takes elements away. */
  sameName?: readonly Element[];
}

/** A button of a form, and no checkbox. */
const isButton = (el: Element | null): el is HTMLButtonElement => !!el && (nameOf(el) === "BUTTON" || (nameOf(el) === "INPUT" && !kindOf(el)));
/** The kinds of fields to which the focus goes back. */
const GOES_BACK = new Set<Kind | undefined>(["text", "one", "many"]);

/** With these keys, the user goes on to something else. */
const MOVES = /^(Arrow|Page|Home|End|Escape|Tab|Enter)/;

interface Sent {
  n: number;
  /** The text field of the form from which the user came. */
  field?: Focused;
  button: HTMLElement;
  isForm: boolean;
  /** The app accepted the action, and its change is not in the page yet. */
  isLate?: boolean;
  /** The change is in the page. */
  isAnswered?: boolean;
}

/** Such a browser moves an element with its focus and its scroll position. */
const movesFocus = typeof Element !== "undefined" && "moveBefore" in Element.prototype;

/**
 * Keeps the focus where the user is. An update can move the element with the focus, or
 * lock it or hide it for some time, and then the browser takes the focus away. The
 * element gets it back as soon as it can have it, if the user went nowhere else.
 */
export class FocusKeeper {
  private root: Element | undefined;
  /** During an update: the element that had the focus before it. */
  private before: Focused | undefined;
  /** This element cannot have the focus now. The user did not leave it. */
  private waits: Focused | undefined;
  /** The last text field or select with the focus, as the user left it. */
  private field: Focused | undefined;
  /** The last button that the user pressed. Safari gives it no focus. */
  private pressed: Element | null = null;
  /** The user clicked on a button of a form, or in a menu, and did nothing else since then. */
  private sent: Sent | undefined;
  /** During an update: the first new element with `autofocus`. */
  private fresh: HTMLElement | undefined;
  /** The text field that had the focus before the element that has it now, if this is no field. */
  private cameFrom: Focused | undefined;

  private readonly listeners = new Map<string, (e: Event) => void>([
    ["focus", (e) => this.entered(e as FocusEvent)],
    ["blur", (e) => this.left(e.target)],
    ["pointerdown", (e) => this.presses(e.target)],
    ["keydown", (e) => this.typed(e as KeyboardEvent)],
  ]);

  attach(root: Element): void {
    this.root = root;
    for (const [type, listener] of this.listeners) document.addEventListener(type, listener, true);
  }

  detach(): void {
    for (const [type, listener] of this.listeners) document.removeEventListener(type, listener, true);
    this.root = this.before = this.waits = this.cameFrom = this.field = this.sent = this.fresh = undefined;
    this.pressed = null;
  }

  private presses(target: EventTarget | null): void {
    this.waits = undefined;
    this.pressed = target instanceof Element ? closest(target, "button,input") : null;
    if (this.sent?.button !== this.pressed) this.sent = undefined;
  }

  /** The user waits for the change that comes. A letter is for the text field, and another key ends the wait. */
  private typed({ key, ctrlKey, metaKey, altKey }: KeyboardEvent): void {
    const { sent } = this;
    if (!sent?.isLate) return;
    if (key.length === 1 && key !== " " && !ctrlKey && !metaKey && !altKey && sent.field) this.comes(sent.n);
    else if (MOVES.test(key)) this.sent = undefined;
  }

  /** The action `n` of the user starts, from a form or from this element of a menu. */
  sends(n: number, form: HTMLFormElement | null, element?: Element): void {
    this.sent = undefined;
    const { field, root } = this;
    const { activeElement: at, body } = document;
    const button = at && at !== body ? at : (this.pressed ?? element);
    if (!root || !button || (form && (!isButton(button) || button.form !== form))) return;
    const isOwn = form && field && contains(root, field.el) && (field.el as HTMLInputElement).form === form;
    this.sent = { n, field: isOwn ? field : undefined, button: button as HTMLElement, isForm: !!form };
  }

  /** Whether the user did nothing else since the action with this number. */
  isStill(n: number): boolean {
    return this.sent?.n === n;
  }

  /** The action with this number was accepted, and its change comes later. */
  comesLater(n: number): void {
    if (this.isStill(n)) this.sent!.isLate = true;
  }

  /** The action with this number is over, and its change is in the page. Its form can still be locked. */
  comes(n: number): void {
    if (!this.isStill(n)) return;
    this.sent!.isAnswered = true;
    this.backToField();
  }

  /** The action with this number changes nothing. */
  ends(n: number): void {
    if (this.isStill(n)) this.sent = undefined;
  }

  /** Whether the user is in a text field or a select in `el`, or goes back to one when its form opens. */
  isInFieldOf(el: Element): boolean {
    const { sent, waits, root } = this;
    const goesTo = sent?.isAnswered && sent.field && root ? sameElement(root, sent.field) : waits?.el;
    const field = goesTo ?? document.activeElement;
    return !!field && GOES_BACK.has(kindOf(field)) && contains(el, field);
  }

  /** A form is open again. */
  unlocked(): void {
    this.backToField();
    if (this.sent?.isAnswered) this.sent = undefined;
    this.giveBack();
  }

  /** After a click on Send, the user goes on in the text field, for example of a chat. */
  private backToField(): void {
    const { sent, root } = this;
    if (!sent?.isAnswered || !root) return;
    const { activeElement: at, body } = document;
    if (!sent.field || (at && at !== body && at !== sent.button)) return void (this.sent = undefined);
    const el = sameElement(root, sent.field);
    if (!el || !canHaveFocus(el)) return;
    this.sent = this.waits = undefined;
    el.focus();
    if (sent.field.marked && el === document.activeElement) mark(el as HTMLInputElement, sent.field.marked);
  }

  private entered({ target, relatedTarget: from }: FocusEvent): void {
    if (this.before || !(target instanceof Element)) return;
    if (target !== this.sent?.button) this.sent = undefined;
    this.waits = undefined;
    if (kindOf(target) || !(from instanceof HTMLElement)) this.cameFrom = undefined;
    else if (kindOf(from)) this.cameFrom = kindOf(from) === "text" ? stateOf(from) : undefined;
    // From one suggestion to the next one, the user still comes from the field.
  }

  private left(target: EventTarget | null): void {
    if (this.before || !(target instanceof HTMLElement) || !this.root?.contains(target)) return;
    if (GOES_BACK.has(kindOf(target))) this.field = stateOf(target);
    this.waits = canHaveFocus(target) ? undefined : stateOf(target);
  }

  /** Before an update of what is in `root`. */
  remember(root: Element): void {
    this.root = root;
    if (this.sent?.isAnswered) this.sent = undefined;
    const el = document.activeElement as HTMLElement | null;
    this.before = el && el !== document.body && root.contains(el) ? stateOf(el) : undefined;
  }

  /** The update brings a new element. */
  added(el: Element): void {
    if (this.sent?.isForm && !this.fresh) this.fresh = findFrom(el, "[autofocus]").find(isShown) as HTMLElement | undefined;
  }

  /** The update takes elements away. */
  leaving(): void {
    const { before, cameFrom, sent, root } = this;
    if (!root) return;
    if (cameFrom && !isInPage(cameFrom.el)) this.cameFrom = undefined;
    for (const focused of [before, before && cameFrom, sent?.field]) if (focused) focused.sameName = fieldsLike(root, focused.el);
  }

  /** A form can open its next step. As after a page load, the new element with `autofocus` then has the focus. */
  private followsAutofocus(): boolean {
    const { fresh, sent, root } = this;
    this.fresh = undefined;
    if (!fresh || !sent || !root || !isInPage(fresh) || (sent.field && sameElement(root, sent.field))) return false;
    this.before = this.sent = undefined;
    sent.button.blur(); // a locked element gets the focus later, and only if no other one has it
    this.waits = undefined;
    fresh.focus();
    if (fresh !== document.activeElement && !canHaveFocus(fresh)) this.waits = { el: fresh };
    return true;
  }

  /**
   * After an update, or after something unlocked an element. If the element with the focus
   * is gone or hidden, the field gets it from which the user came to this element, for
   * example to a list of suggestions.
   */
  giveBack(): void {
    if (this.followsAutofocus()) return;
    const { before = this.waits, root } = this;
    this.before = undefined;
    const { activeElement: at, body } = document;
    if (!root || !before) return;
    // The browser takes the focus from a hidden element only when it draws the page.
    const isHidden = !!this.cameFrom && (!at || at === body || at === before.el) && isInPage(before.el) && !isShown(before.el);
    if (at && at !== body && !isHidden) return;
    this.waits = undefined;
    const same = isHidden ? undefined : sameElement(root, before);
    const state = same ? before : this.cameFrom;
    const el = same ?? (state && sameElement(root, state));
    if (!el || !state) return;
    el.focus({ preventScroll: true });
    if (el !== document.activeElement) {
      if (!canHaveFocus(el)) this.waits = { ...state, el };
      return;
    }
    if (state.marked) mark(el as HTMLInputElement, state.marked);
    if (state.caret) putCaret(el, state.caret);
    if (state.scroll) [el.scrollLeft, el.scrollTop] = state.scroll;
  }
}

/** False for an element that is locked or hidden. The browser takes the focus away from it. */
export function canHaveFocus(el: Element): boolean {
  return !matches(el, ":disabled,[inert],[inert] *") && isShown(el);
}

const isShown = (el: Element): boolean => el.checkVisibility?.({ visibilityProperty: true }) !== false;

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

const FIELD = /^(INPUT|TEXTAREA|SELECT)$/;

/** The fields with the id of this one, or with its name. */
export function fieldsLike(root: Element, el: Element): Element[] {
  const name = getAttribute(el, "name");
  const selector = el.id ? `[id="${cssEscape(el.id)}"]` : name ? `[name="${cssEscape(name)}"]` : undefined;
  if (!selector || !FIELD.test(nameOf(el))) return [];
  return Array.from(findAll(root, selector)).filter((found) => FIELD.test(nameOf(found)));
}

/**
 * The element, or the field that took its place if it is gone. If more fields have its name, for
 * example one in each row, it is the one at the same place among them. But then each of
 * the others must have kept its place too, or must have a new field at its place.
 */
function sameElement(root: Element, { el: gone, sameName: old = [] }: Focused): HTMLElement | undefined {
  if (isInPage(gone)) return gone;
  const now = fieldsLike(root, gone);
  if (now.length === 1) return now[0] as HTMLElement;
  const isSame = now.length === old.length && old.every((el, i) => el === now[i] || !isInPage(el));
  return isSame ? (now[old.indexOf(gone)] as HTMLElement | undefined) : undefined;
}
