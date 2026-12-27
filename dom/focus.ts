import { cssEscape } from "../utils/css-escape";
import { closest, contains, findAll, findFrom, getAttribute, isInPage, matches, nameOf, shadowOf } from "../utils/read-node";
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

/** The kinds of fields to which the focus goes back. */
const GOES_BACK = new Set<Kind | undefined>(["text", "one", "many"]);

/** With these keys, the user goes on to something else. */
const MOVES = /^(Arrow|Page|Home|End|Escape|Tab|Enter| )/;

/**
 * The user sent something, and did nothing else since then. The next update that changes
 * the page uses it, also if the update is from a different person. Nobody waits for the answer.
 */
interface Sent {
  /** What the user pressed or chose, and then the field that has the focus again. */
  from: Element;
  /** The open <details> around it. */
  menus: readonly Element[];
  /** The form that went out, while the user was in no field. */
  form?: HTMLFormElement;
  /** The text field or select of the form from which the user came. */
  field?: Focused;
  /** The first new element with `autofocus`. */
  next?: HTMLElement;
  /** An update changed the page since then. */
  isDue?: boolean;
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
  /** What the user pressed or chose last, or where the focus came last. */
  private last: Element | undefined;
  private sent: Sent | undefined;
  /** The text field that had the focus before the element that has it now, if this is no field. */
  private cameFrom: Focused | undefined;

  private readonly listeners = new Map<string, (e: Event) => void>([
    ["focus", (e) => this.entered(e as FocusEvent)],
    ["blur", (e) => this.left(e.target)],
    ["pointerdown", (e) => this.presses(e.target)],
    // A key and a label click too. A script counts only on a link: a button of a library clicks a hidden button to send the form.
    ["click", ({ target: el, isTrusted }) => {
      if (el instanceof Element && (isTrusted || closest(el, "a[href]"))) this.last = el;
    }],
    ["keydown", (e) => this.typed(e as KeyboardEvent)],
  ]);

  attach(root: Element): void {
    this.root = root;
    for (const [type, listener] of this.listeners) document.addEventListener(type, listener, true);
  }

  detach(): void {
    for (const [type, listener] of this.listeners) document.removeEventListener(type, listener, true);
    this.root = this.before = this.waits = this.cameFrom = this.field = this.last = this.sent = undefined;
  }

  private presses(target: EventTarget | null): void {
    this.waits = undefined;
    if (!(target instanceof Element)) return;
    if (this.sent && !contains(this.sent.from, target)) this.sent = undefined;
    this.last = target;
  }

  private typed({ key }: KeyboardEvent): void {
    if (MOVES.test(key)) this.sent = undefined;
  }

  /** An action of the user goes out, with a form or without. `around` gives the open <details> around an element. */
  sends(form: HTMLFormElement | null, element: Element | undefined, around: (el: Element) => readonly Element[]): void {
    const { field, root } = this;
    const from = this.last ?? element;
    if (!from || !root) return;
    const menus = [from, element ?? from].flatMap(around);
    const at = document.activeElement;
    if (form && (!at || (isNear(form, at) && !isField(at)))) {
      const el = field && (sameElement(root, field) as HTMLInputElement | undefined);
      this.sent = { from, menus, form, field: el?.form === form ? { ...field, el } : undefined };
    } else if (menus.length) this.sent = { from, ...this.sent, menus };
  }

  /** An update changed the page. Gives the menus that close now: all in which the user does not go on in a field. */
  changed(): readonly Element[] {
    const { sent } = this;
    if (!sent) return [];
    const { menus } = sent;
    sent.menus = [];
    sent.isDue = true;
    this.goOn();
    const field = this.goal()?.el ?? this.waits?.el ?? document.activeElement;
    return field && GOES_BACK.has(kindOf(field)) ? menus.filter((menu) => !contains(menu, field)) : menus;
  }

  /** A form is open again. */
  unlocked(): void {
    this.goOn();
    this.giveBack();
  }

  /** After a click on Send, the user goes on in the field, for example of a chat, or in the next step of the form. */
  private goal(): Focused | undefined {
    const { field, next } = this.sent ?? {};
    const el = field && sameElement(this.root!, field);
    return el ? { ...field, el } : next && isInPage(next) ? { el: next } : undefined;
  }

  private goOn(): void {
    const { sent } = this;
    const goal = sent?.isDue ? this.goal() : undefined;
    const { activeElement: at, body } = document;
    if (!sent || !goal || at === goal.el || !canHaveFocus(goal.el)) return;
    if (at && at !== body && !contains(at, sent.from)) return;
    goal.el.focus();
    if (goal.el !== document.activeElement) return;
    this.sent = { ...sent, from: goal.el }; // the next step can come with a later update
    if (goal.marked) mark(goal.el as HTMLInputElement, goal.marked);
  }

  private entered({ target, relatedTarget: from }: FocusEvent): void {
    if (this.before || !(target instanceof Element)) return;
    const { from: pressed, form } = this.sent ?? {};
    // A press takes the user out of a field, whose change sends the form. The focus comes to the pressed element after it.
    if (pressed && (!contains(target, pressed) || (form && (isField(target) || !isNear(form, target))))) this.sent = undefined;
    if (!this.last || !contains(target, this.last)) this.last = target;
    this.waits = undefined;
    if (kindOf(target) || !(from instanceof HTMLElement)) this.cameFrom = undefined;
    else if (kindOf(from)) this.cameFrom = kindOf(from) === "text" ? stateOf(from) : undefined;
    // From one suggestion to the next one, the user still comes from the field.
  }

  private left(target: EventTarget | null): void {
    if (this.before || !(target instanceof HTMLElement) || !this.root?.contains(target)) return;
    this.waits = canHaveFocus(target) ? undefined : stateOf(target);
    if (!GOES_BACK.has(kindOf(target))) return;
    this.field = stateOf(target);
    if (target === this.sent?.from && !this.waits) this.sent = undefined;
  }

  /** Before an update of what is in `root`. */
  remember(root: Element): void {
    this.root = root;
    const el = document.activeElement as HTMLElement | null;
    this.before = el && el !== document.body && root.contains(el) ? stateOf(el) : undefined;
  }

  /** The update brings a new element. */
  added(el: Element): void {
    const { sent } = this;
    if (sent?.form && !(sent.next && isInPage(sent.next))) sent.next = findFrom(el, "[autofocus]").find(isShown) as HTMLElement | undefined;
  }

  /** The update takes elements away. */
  leaving(): void {
    const { before, cameFrom, sent, root } = this;
    if (!root) return;
    if (cameFrom && !isInPage(cameFrom.el)) this.cameFrom = undefined;
    for (const focused of [before, before && cameFrom, sent?.field]) if (focused) focused.sameName = fieldsLike(root, focused.el);
  }

  /**
   * After an update, or after something unlocked an element. If the element with the focus
   * is gone or hidden, the field gets it from which the user came to this element, for
   * example to a list of suggestions.
   */
  giveBack(): void {
    const { before = this.waits, root } = this;
    this.before = undefined;
    const { activeElement: at, body } = document;
    if (!root || !before) return;
    // The browser takes the focus from a hidden element only when it draws the page.
    const isHidden = !!this.cameFrom && (!at || at === body || at === before.el) && isInPage(before.el) && !isShown(before.el);
    if (at && at !== body && !isHidden) return;
    this.waits = undefined;
    const same = isHidden ? undefined : sameElement(root, before);
    const state = same ? before : this.goal() ? undefined : this.cameFrom;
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

/** In the form, or around it. */
const isNear = (form: HTMLFormElement, el: Element): boolean =>
  contains(el, form) || contains(form, el) || (el as HTMLButtonElement).form === form;

/** The user writes or chooses something in it, also in a field in its shadow root. */
function isField(el: Element): boolean {
  for (let inner: Element | null | undefined = el; inner; inner = shadowOf(inner)?.activeElement) el = inner;
  return !!kindOf(el) || (el as HTMLElement).isContentEditable;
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
