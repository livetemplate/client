import { cssEscape } from "../utils/css-escape";
import {
  call,
  closest,
  contains,
  dataOf,
  findAll,
  findFrom,
  get,
  getAttribute,
  idOf,
  isInPage,
  matches,
  nameOf,
  nodesIn,
  set,
  shadowOf,
} from "../utils/read-node";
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
 * The user sent something, and did nothing else since then. Only a press, a click or a key
 * is from the user: scripts and the browser move the focus too. The next update that changes
 * the page uses it, also if the update is from a different person. Nobody waits for the answer.
 */
interface Sent {
  /** The open <details> around what the user pressed or chose. */
  menus: readonly Element[];
  /** What sends: the form, its button, or the element with `lvt-on:`. */
  by?: readonly Element[];
  /** The last text field or select of the user, if it is in the form that went out. */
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
  /** The last text field or select with the focus. */
  private field: HTMLElement | undefined;
  /**
   * What the user pressed or chose last, or where the last key went. Null while the user goes on
   * to something else: after Tab, and from the press on a different field up to its click.
   */
  private last: Element | null | undefined;
  private sent: Sent | undefined;
  /** How often the user pressed or typed. */
  private acts = 0;
  /** The text field that had the focus before the element that has it now, if this is no field. */
  private cameFrom: Focused | undefined;

  private readonly listeners = new Map<string, (e: Event) => void>([
    ["focus", (e) => this.entered(e as FocusEvent)],
    ["blur", (e) => this.left(e.target)],
    ["pointerdown", (e) => this.presses(e.target, true)],
    // A key and a screen reader click too. A script counts only on a link: a button of a library clicks a hidden button to send the form.
    ["click", ({ target: el, isTrusted }) => {
      if (isTrusted || (el instanceof Element && closest(el, "a[href]"))) this.presses(el);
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

  private presses(target: EventTarget | null, isDown = false): void {
    this.acts++;
    this.waits = undefined;
    if (!(target instanceof Element)) return;
    const el = closest<HTMLLabelElement>(target, "label")?.control ?? target;
    if (el !== this.last) this.sent = undefined;
    this.last = isDown && el !== this.field && isField(el) ? null : el;
  }

  private typed({ key, target }: KeyboardEvent): void {
    this.acts++;
    if (MOVES.test(key)) this.sent = undefined;
    if (target instanceof Element) this.last = key === "Tab" ? null : target;
  }

  /** An action of the user goes out, with a form or without. `els`: what sends it. `around` gives the open <details> around an element. */
  sends(form: HTMLFormElement | null, els: readonly Element[], around: (el: Element) => readonly Element[]): void {
    const { field, last, root } = this;
    if (!root || last === null) return; // the change of the field that the user leaves sends it
    this.sent = { ...this.sent, by: els, menus: (last ? [last, ...els] : els).flatMap(around) };
    if (!form && last && els.some((el) => contains(el, last))) this.sent.field = undefined;
    const el = form && field && (sameElement(root, { el: field }) as HTMLInputElement | undefined);
    if (el?.form === form) Object.assign(this.sent, { field: stateOf(el) });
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
    return field && GOES_BACK.has(kindIn(field)) ? menus.filter((menu) => !contains(menu, field)) : menus;
  }

  /** A form is open again. */
  unlocked(): void {
    this.giveBack();
    this.goOn();
  }

  /** After a click on Send, the user goes on in the field, for example of a chat, or in the next step of the form. */
  private goal(): Focused | undefined {
    const { field, next } = this.sent ?? {};
    const el = field && sameElement(this.root!, field);
    const goals = [el && { ...field, el }, next && isInPage(next) ? { el: next } : undefined].filter((goal) => !!goal);
    return goals.find((goal) => canHaveFocus(goal.el)) ?? goals[0];
  }

  private goOn(): void {
    const { sent } = this;
    const at = document.activeElement;
    if (!sent?.isDue) return;
    if (at && isField(at) && canHaveFocus(at)) return void (sent.field = undefined);
    const goal = this.goal();
    if (!goal || !canHaveFocus(goal.el)) return;
    // An iframe keeps the focus. A new element takes it from no element that a script focused.
    // What the user pressed and what sends are not such elements.
    const isOwn = (el: Element): boolean => (!!this.last && contains(el, this.last)) || !!sent.by?.some((by) => contains(by, el));
    if (at && at !== document.body && (nameOf(at) === "IFRAME" || (goal.el === sent.next && !isOwn(at)))) return;
    giveFocus(goal.el);
    if (goal.el !== document.activeElement) return this.tryLater(goal.el, sent);
    this.sent = { menus: [] }; // the next step can come with a later update
    if (goal.marked) mark(goal.el as HTMLInputElement, goal.marked);
  }

  /** One more try after the element drew, which Lit says with `updateComplete`. Then the goal ends. */
  private tryLater(el: HTMLElement, sent: Sent): void {
    const { acts } = this;
    const at = document.activeElement;
    const { top } = call(el, "getBoundingClientRect");
    const again = (): void =>
      void setTimeout(() => {
        if (this.sent !== sent) return;
        // Not if the user did something or the page scrolled since.
        if (this.acts === acts && document.activeElement === at && call(el, "getBoundingClientRect").top === top) this.goOn();
        this.sent = { menus: [] };
      });
    Promise.resolve(get(el as { updateComplete?: unknown }, "updateComplete")).then(again, again);
  }

  private entered({ target, relatedTarget: from }: FocusEvent): void {
    if (this.before || !(target instanceof Element)) return;
    if (GOES_BACK.has(kindOf(target))) this.field = target as HTMLElement;
    this.waits = undefined;
    if (kindOf(target) || !(from instanceof HTMLElement)) this.cameFrom = undefined;
    else if (kindOf(from)) this.cameFrom = kindOf(from) === "text" ? stateOf(from) : undefined;
    // From one suggestion to the next one, the user still comes from the field.
  }

  private left(target: EventTarget | null): void {
    if (this.before || !(target instanceof HTMLElement) || !(this.root && contains(this.root, target))) return;
    this.waits = canHaveFocus(target) ? undefined : stateOf(target);
  }

  /** Before an update of what is in `root`. */
  remember(root: Element): void {
    this.root = root;
    const el = document.activeElement as HTMLElement | null;
    this.before = el && el !== document.body && contains(root, el) ? stateOf(el) : undefined;
  }

  /** The update brings a new element. */
  added(el: Element): void {
    const { sent } = this;
    if (sent && !(sent.next && isInPage(sent.next))) sent.next = findFrom(el, "[autofocus]").find(isShown) as HTMLElement | undefined;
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
    giveFocus(el, { preventScroll: true });
    if (el !== document.activeElement) {
      if (!canHaveFocus(el)) this.waits = { ...state, el };
      return;
    }
    if (state.marked) mark(el as HTMLInputElement, state.marked);
    if (state.caret) putCaret(el, state.caret);
    if (state.scroll) {
      set(el, "scrollLeft", state.scroll[0]);
      set(el, "scrollTop", state.scroll[1]);
    }
  }
}

/** The client moves the focus now. The user did not do it, so it sends no action. */
export let isGivingFocus = false;

/** The focus() of a custom element can have an error, for example if it did not draw its field yet. */
export function giveFocus(el: HTMLElement, options?: FocusOptions): void {
  isGivingFocus = true;
  try {
    call(el, "focus", options);
  } catch {
    // The focus stays where it is.
  } finally {
    isGivingFocus = false;
  }
}

/** False for an element that is locked or hidden. The browser takes the focus away from it. */
export function canHaveFocus(el: Element): boolean {
  return !matches(el, ":disabled,[inert],[inert] *") && isShown(el);
}

/** The kind of a field, also of the one in the shadow root of an element that has the focus. */
function kindIn(el: Element): Kind | undefined {
  for (let inner: Element | null | undefined = el; inner; inner = shadowOf(inner)?.activeElement) el = inner;
  return kindOf(el) ?? (get(el as HTMLElement, "isContentEditable") ? "text" : undefined);
}

/** The user writes or chooses something in it. */
const isField = (el: Element | null | undefined): boolean => !!el && !!kindIn(el);

const isShown = (el: Element): boolean => !get(el, "checkVisibility") || call(el, "checkVisibility", { visibilityProperty: true });

function stateOf(el: HTMLElement): Focused {
  const state: Focused = { el };
  if (!movesFocus) state.scroll = [get(el, "scrollLeft"), get(el, "scrollTop")]; // this can make a new layout
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const { value: text, selectionStart: start, selectionEnd: end, selectionDirection: direction } = el;
    if (start !== null && end !== null) state.marked = { text, start, end, direction: direction ?? "none" };
  } else if (get(el, "isContentEditable")) {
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
  if (!contains(el, anchor) || !contains(el, focus)) return;
  const inside = (n: Node, at: number) => Math.min(at, dataOf(n)?.length ?? nodesIn(n).length);
  document.getSelection()?.setBaseAndExtent(anchor, inside(anchor, anchorAt), focus, inside(focus, focusAt));
}

const FIELD = /^(INPUT|TEXTAREA|SELECT)$/;

/** The fields with the id of this one, or with its name. */
export function fieldsLike(root: Element, el: Element): Element[] {
  const name = getAttribute(el, "name");
  const selector = idOf(el) ? `[id="${cssEscape(idOf(el))}"]` : name ? `[name="${cssEscape(name)}"]` : undefined;
  if (!selector || !FIELD.test(nameOf(el))) return [];
  return Array.from(findAll(root, selector)).filter((found) => FIELD.test(nameOf(found)));
}

function nameOfForm(el: Element): string | null | undefined {
  const form = get(el as HTMLInputElement, "form");
  return form && (idOf(form) || getAttribute(form, "name"));
}

/**
 * The element, or the field that took its place if it is gone. If more fields have its name, for
 * example one in each row, it is the one in the form with the same id or name. Or it is the one
 * at the same place among them, if each of the others is at its place too, or a new one is.
 */
function sameElement(root: Element, { el: gone, sameName: old = [] }: Focused): HTMLElement | undefined {
  if (isInPage(gone)) return gone;
  const now = fieldsLike(root, gone);
  const form = nameOfForm(gone);
  for (const found of [now, now.filter((el) => form && nameOfForm(el) === form)]) if (found.length === 1) return found[0] as HTMLElement;
  const isSame = now.length === old.length && old.every((el, i) => el === now[i] || !isInPage(el));
  return isSame ? (now[old.indexOf(gone)] as HTMLElement | undefined) : undefined;
}
