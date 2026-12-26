import { matches } from "./form-methods";

/**
 * Adds a listener to the document that runs after those of the page, so a page can cancel an
 * event also with a listener that it adds later. The capture phase comes first, and there each
 * event gets its own listener at the end of the list. No other event moves it, because a
 * listener of the page can cause a second event during the first. The result removes all.
 */
export function listenLast(type: string, listener: (e: Event) => void): () => void {
  let active = true;
  const planned = new WeakSet<Event>();
  const plan = (e: Event) => {
    planned.add(e);
    const last = (current: Event) => {
      if (current !== e) return;
      remove();
      if (active) listener(e);
    };
    const remove = () => document.removeEventListener(type, last);
    document.addEventListener(type, last);
    setTimeout(remove); // the page can stop the event before it comes to the document
  };
  // An event can be on its way to the document now, after its capture phase.
  const early = (e: Event) => {
    if (!planned.has(e)) listener(e);
  };
  document.addEventListener(type, plan, true);
  document.addEventListener(type, early);
  return () => {
    active = false;
    document.removeEventListener(type, plan, true);
    document.removeEventListener(type, early);
  };
}

/**
 * The elements on the way of the event, from its target up to the root. If the root is not on the
 * way, there are none. This does not read parentElement, because a listener of the page that ran
 * before can have removed the target.
 */
export function elementPath(e: Event, root?: Element): Element[] {
  const path = e.composedPath();
  const from = path.indexOf(e.target!);
  return path
    .slice(from, root ? path.indexOf(root) + 1 : undefined)
    .filter((el): el is Element => el instanceof Element && !(Node.prototype.getRootNode.call(el) instanceof ShadowRoot));
}

// Decided one time for each event, because the client itself cancels it later: a click on a link
// that it follows, and a submit that it sends.
const decided = new WeakMap<Event, boolean>();

// The last Yes, until the task ends
let yes: { element: Element; event: Event; label?: HTMLLabelElement } | null = null;

/**
 * Says if a click or a submit must do nothing, because a script of the page cancelled it or the
 * user answered No to data-confirm. It can ask the user. No also stops the browser.
 */
export function isCancelled(e: Event): boolean {
  let cancelled = decided.get(e);
  if (cancelled === undefined) {
    cancelled = e.defaultPrevented || isRefused(e);
    decided.set(e, cancelled);
  }
  return cancelled;
}

function isRefused(e: Event): boolean {
  const element = e.type === "submit" ? submitQuestion(e as SubmitEvent) : clickQuestion(e);
  const text = element?.getAttribute("data-confirm");
  if (!element || !text) return false;
  if (!(yes?.element === element && isSameAct(yes, e)) && !window.confirm(text)) {
    e.preventDefault();
    return true;
  }
  const label = elementPath(e).find((el) => el instanceof HTMLLabelElement);
  yes = { element, event: e, label };
  setTimeout(() => (yes = null));
  return false;
}

/** The browser follows a click on a button with a submit, and one on a label with a click on its field. */
function isSameAct({ event: click, label }: NonNullable<typeof yes>, next: Event): boolean {
  if (click.type !== "click") return false;
  if (next.type === "submit") return true;
  return click.target !== next.target && label?.control === next.target;
}

function submitQuestion(e: SubmitEvent): Element {
  return e.submitter?.hasAttribute("data-confirm") ? e.submitter : (e.target as Element);
}

/** The element with the question: the first one with an action, or a link or a button with command. */
function clickQuestion(e: Event): Element | null {
  let action: Element | null = null;
  for (const el of elementPath(e)) {
    if (!action && (el.hasAttribute("lvt-on:click") || buttonAction(el, e))) action = el;
    if ((el === action || matches(el, "a[href], button[commandfor]:enabled")) && el.hasAttribute("data-confirm")) return el;
  }
  return null;
}

/** The action of a button outside a form: its name. */
export function buttonAction(el: Element, click: Event): string | null {
  return el instanceof HTMLButtonElement &&
    el.name &&
    !el.disabled &&
    el.type !== "reset" &&
    !hasForm(el, click) &&
    !el.hasAttribute("commandfor")
    ? el.name
    : null;
}

/** A listener of the page can have removed the button from the page, and so from its form. */
function hasForm(button: HTMLButtonElement, click: Event): boolean {
  if (button.isConnected) return button.form !== null;
  const id = button.getAttribute("form");
  return id === null ? elementPath(click).some((el) => el instanceof HTMLFormElement) : id !== "";
}
