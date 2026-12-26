import { elementPath, listenLast } from "../dom/cancelled";
import { formElements, matches, parentElementOf, queryAll } from "../dom/form-methods";
import { lvtSelector } from "../utils/lvt-selector";
import type { Page } from "./act";
import { collect, fieldOf } from "./collect";
import { decide, isWorkOfBrowser, warnPrivate } from "./decide";
import { prepareDrag } from "./drag";
import { changeEvent, find, findForWindow, isRelease, type Named, type Saves } from "./find";
import { attr, isPrivate, isSubmit, keyAround, methodOf, sentForm } from "./forms";
import { Gestures, type ForBrowser, type Gesture } from "./gesture";
import { Hold, isEqual, type Held } from "./hold";
import { isCombo } from "./keys";
import { Marks, type End, type Forms } from "./mark";

export type { Act, Page, Send } from "./act";
export type { End, Forms } from "./mark";

export interface Events {
  /** Listens to the events that an element or one in it names, for example in an update. */
  scan(el: Element): void;
  /** Sends the saves that wait. Call it before the page goes away, and when the connection ends. */
  flush(): void;
  /** Drops the save of a field that shows the value of the server now. */
  forget(field: Element): void;
  /** The answer to an act for which `send` returned true. */
  end(id: number, result: End): void;
}

interface Shared {
  /** All roots of the page. The nearest one takes an event. */
  roots: Map<Element, () => void>;
  /** The keys that an element took from the window, and the submits that the client sends itself. */
  taken: WeakSet<Event>;
  lastId: number;
}

const SHARED: unique symbol = Symbol.for("livetemplate.events");

/** A page can load two copies of this code, for example with a script tag and in a bundle. */
const sharedByPage = (page: Document & { [SHARED]?: Shared } = document): Shared =>
  (page[SHARED] ??= { roots: new Map(), taken: new WeakSet(), lastId: 0 });

/** These come very often and open nothing, so the saves that wait keep their pause. */
const PASSES_BY = /^((mouse|pointer)(enter|leave|over|out|move)|touchmove|wheel|scroll(end)?|resize|drag(over|enter|leave)?)$/;

/**
 * Turns what the user does in the root into acts for `send`: find the action, decide, collect the
 * values, send, mark. It knows no connection. A second call for the same root takes the place of
 * the first one.
 */
export function attachEvents(root: Element, page: Page, forms?: Forms): Events {
  const end = new AbortController();
  const { signal } = end;
  const shared = sharedByPage();
  const { roots, taken } = shared;
  const gestures = new Gestures();
  const marks = new Marks(forms);
  const hold = new Hold(send, (on) => page.holding?.(on));
  const listened = new Set<string>();
  /** The names of all password fields. A page can show such a field as text, and Change() does not get it then either. */
  const passwords = new Set<string>();
  let isAnswer = false;
  let lastSubmit: Event | undefined;

  const saves: Saves = (field) =>
    page.hasChange?.() && !passwords.has(attr(field, "name") ?? "") ? changeEvent(field) : null;

  function onEvent(e: Event): void {
    const path = pathInRoot(e);
    if (!path) return;
    const gesture = gestures.of(e, path);
    const { rule, names } = find(e, e.bubbles ? path : path.slice(0, 1), gesture, saves);
    page.decided?.(rule, e, names[0]?.element);
    for (const named of names) {
      if (isKey(e) && !named.beside) taken.add(e);
      take(e, path, named, gesture);
    }
    if (!names.length) take(e, path, undefined, gesture);
    if (e.type === "click" && e.defaultPrevented) gestures.clickIsCancelled();
  }

  function onWindowEvent(e: Event): void {
    const isTaken = isKey(e) && taken.has(e);
    const selector = lvtSelector(`lvt-on:window:${e.type}`);
    const elements = [root, ...Array.from(root.querySelectorAll(selector))].filter(isMine);
    const gesture = isKey(e) ? gestures.of(e, []) : { done: false };
    for (const named of findForWindow(e, elements, gesture)) {
      if (!isTaken || isRelease(e, named.element, gesture)) take(e, [], named, gesture);
    }
  }

  /** The fields get their old values after the event. During an answer, the client resets the form, and not the user. */
  function onReset(e: Event): void {
    if (isAnswer || !(e.target instanceof HTMLFormElement)) return;
    const fields = Array.from(formElements(e.target));
    setTimeout(() => !e.defaultPrevented && !signal.aborted && hold.reset(fields));
  }

  function notePassword(el: Element): void {
    if (matches(el, PASSWORD)) passwords.add(attr(el, "name")!);
  }

  /** The elements from the target to the root, if no other root is nearer. */
  function pathInRoot(e: Event): Element[] | null {
    const path = elementPath(e);
    const last = path.findIndex((el) => roots.has(el));
    return path[last] === root ? path.slice(0, last + 1) : null;
  }

  function isMine(el: Element): boolean {
    let near: Element | null = el;
    while (near && !roots.has(near)) near = parentElementOf(near);
    return near === root;
  }

  function take(e: Event, path: Element[], named: Named | undefined, gesture: Gesture): void {
    // An element that listens to the window only looks on.
    const isOfForm = e.type === "submit" && !named?.onWindow;
    const comesWithKeyup = isOfForm && !named && !e.defaultPrevented;
    if (named) prepare(e, named.element);
    const { rule, next, wait, throttle } = decide(e, path, named, {
      gesture,
      isReady: page.ready?.() ?? true,
      isOurs: taken.has(e),
      rest: named ? hold.rest(fieldOf(e, named) ?? named.element, named.action) : 0,
      isLocked: (form, button) => marks.isLocked(form, button),
      isSending: (field) => gestures.isSending(field),
    });
    page.decided?.(rule, e, named?.element);

    const { forBrowser } = gesture;
    if (isOfForm) gesture.forBrowser = undefined;
    if (next === "browser") {
      if (isOfForm) forBrowser?.run?.();
      if (e.type === "submit") hold.flush();
      return;
    }
    if (isOfForm && forBrowser && rule === "g1") gestures.submitIsCancelled(e as SubmitEvent, forBrowser);
    // The browser can still make a submit or a keyup from this act.
    if (next === "nothing" && !named?.beside && !comesWithKeyup) gesture.done = true;
    if (rule === "g5") {
      if (named) hold.drop(named);
      e.preventDefault();
    }
    // The throttle drops the action, but the button still closes its dialog, as a link still opens its page.
    if (rule === "g4" && named && isBeforeWorkOfBrowser(e, path)) gesture.forBrowser = { element: named.element };
    if (named && (next === "now" || next === "later")) {
      const held: Held = { ...heldFor(e, named), throttle };
      if (!named.beside) gesture.done = true;
      if (e.type === "keydown") (gesture.pressed ??= new Set()).add(named.element);
      if (throttle && isRelease(e, named.element, gesture)) dropKeydown(named);
      if (isBeforeWorkOfBrowser(e, path)) {
        held.locksLate = true;
        runWithSubmit(e, gesture, named.element, () => (next === "later" ? hold.add(held, wait) : void send(held)));
        return;
      }
      if (next === "later") hold.add(held, wait);
      else if (!send(held)) {
        gesture.done = false;
        return;
      }
      if (isOfForm) taken.add(e);
    }
    if (isOfForm) e.preventDefault();
  }

  /**
   * After this click, the browser sends the form or closes the dialog of the button. The action
   * goes out with the submit, because the page or the user can still cancel both there.
   */
  function runWithSubmit(click: Event, gesture: Gesture, element: Element, run: () => void): void {
    const forBrowser: ForBrowser = (gesture.forBrowser = { element, run });
    lastSubmit = undefined;
    setTimeout(() => {
      // No submit came to the document, for example because a field is not valid.
      if (gesture.forBrowser !== forBrowser) return;
      gesture.forBrowser = undefined;
      if (!click.defaultPrevented && !lastSubmit?.defaultPrevented) run();
    });
  }

  /** With a throttle, a held key leaves a last action for later. It must not go out after the one for keyup. */
  function dropKeydown({ element, onWindow }: Named): void {
    const action = attr(element, `lvt-on:${onWindow ? WINDOW : ""}keydown`);
    if (action) hold.drop({ element, action });
  }

  /** False if the browser does it. */
  function send(held: Held): boolean {
    const { act, flushes, dialog } = held;
    const covered = flushes ? hold.flush(held) : [];
    if (signal.aborted) return true;
    const id = ++shared.lastId;
    const { action, data, element, submitter } = act;
    marks.starts(id);
    if (isSubmit(act)) {
      const detail = { action, data, ...(submitter?.name && { submitter: submitter.name }) };
      EventTarget.prototype.dispatchEvent.call(element, new CustomEvent("lvt:pending", { detail }));
    }
    let answer: boolean | void = undefined;
    try {
      answer = page.send({ id, ...act });
    } catch (error) {
      console.error(`LiveTemplate: the action ${action} did not go out:`, error); // the saves behind it still go
      covered.forEach(send);
    }
    const lock = () => !signal.aborted && marks.isOpen(id) && marks.lock(id, act);
    if (answer === true && !act.automatic) held.locksLate ? setTimeout(lock) : lock();
    if (answer !== true) marks.end(id, "lost");
    if (answer === false) {
      const isLeft = !isSubmit(act) || leaveToBrowser(held);
      // Only a form that the browser posts takes the text along.
      if (!isPosted(act) || !isLeft) covered.forEach(send);
      return !isLeft;
    }
    hold.went(held);
    dialog?.close();
    return true;
  }

  function scan(el: Element): void {
    [el, ...queryAll(el, PASSWORD)].forEach(notePassword);
    for (const name of eventNames(el)) listen(name);
  }

  function listen(name: string): void {
    if (listened.has(name)) return;
    listened.add(name);
    if (name.startsWith(WINDOW)) {
      window.addEventListener(name.slice(WINDOW.length), onWindowEvent, { signal });
    } else if (name === "click" || name === "submit") {
      signal.addEventListener("abort", listenLast(name, onEvent));
    } else {
      document.addEventListener(name, onEvent, { signal });
      // An event that does not bubble, such as focus, asks only its target.
      document.addEventListener(name, (e) => !e.bubbles && onEvent(e), { signal, capture: true });
    }
  }

  function stop(): void {
    end.abort();
    hold.clear();
    if (roots.get(root) === stop) roots.delete(root);
  }

  const events: Events = {
    scan,
    flush: () => hold.flush(),
    forget: (field) => hold.forget(field),
    end: (id, result) => {
      isAnswer = true;
      try {
        marks.end(id, result);
      } finally {
        isAnswer = false;
      }
    },
  };
  if (page.signal?.aborted) return events;
  roots.get(root)?.();
  roots.set(root, stop);
  page.signal?.addEventListener("abort", stop, { signal });
  gestures.watch(signal);
  // The next page can have a different record.
  window.addEventListener("pagehide", () => hold.flush(), { signal, capture: true });
  // The browser fetches the page of a link when the pointer goes down. With the keyboard, only a click comes.
  for (const name of ["pointerdown", "click"]) {
    window.addEventListener(name, (e) => elementPath(e).some(isLink) && hold.flush(), { signal, capture: true });
  }
  // A field can become a password field, or be new without a scan.
  for (const name of ["focusin", "input"]) {
    window.addEventListener(name, (e) => e.target instanceof Element && notePassword(e.target), { signal, capture: true });
  }
  window.addEventListener("submit", (e) => (lastSubmit = e), { signal, capture: true });
  document.addEventListener("reset", onReset, { signal });
  ["click", "submit", "input", "change"].forEach(listen);
  scan(root);
  return events;
}

const WINDOW = "window:";
const PASSWORD = "input[type=password][name]";

const isKey = (e: Event): boolean => e.type === "keydown" || e.type === "keyup";
const isLink = (el: Element): boolean => matches(el, "a[href]");

/** What the browser needs during the event, also if the act is dropped or waits. */
function prepare(e: Event, element: Element): void {
  if (isKey(e) && isCombo(attr(element, "lvt-key") ?? "")) e.preventDefault();
  prepareDrag(e as DragEvent, element);
}

function heldFor(e: Event, named: Named): Held {
  const { element, action, change } = named;
  const values = collect(e, named);
  const act = {
    ...values,
    key: keyAround(values.field ?? values.submitter ?? element),
    action,
    event: e.type,
    element,
    automatic: e.type === "input" || !!change,
  };
  // The form itself sent the saves before the window gets its submit, or it waits.
  const onlyListens = isKey(e) ? !attr(element, "lvt-key") : named.onWindow && e.type === "submit";
  return {
    act,
    flushes: !onlyListens && !PASSES_BY.test(e.type),
    // A listener of the page can have removed the form, so this does not ask the form.
    dialog: isSubmit(act) && isDialog(act) ? elementPath(e).find((el) => el instanceof HTMLDialogElement) : undefined,
    again: () => heldFor(e, named),
  };
}

/** Is the click on a button that then lets the browser do something with its form? */
function isBeforeWorkOfBrowser(e: Event, path: Element[]): boolean {
  const button = e.type === "click" && path.find(sentForm);
  return !!button && isWorkOfBrowser(sentForm(button)!, button);
}

const isDialog = ({ element, submitter }: Held["act"]): boolean =>
  methodOf(element as HTMLFormElement, submitter ?? null) === "dialog";

const isPosted = (act: Held["act"]): boolean => isSubmit(act) && !isDialog(act);

/** `send` gave the form back. False if the browser cannot have it. */
function leaveToBrowser(held: Held): boolean {
  const form = held.act.element as HTMLFormElement;
  if (isPrivate(form)) {
    warnPrivate(form); // its value would go into the address
    return false;
  }
  return !held.isLate || submitLate(held);
}

/** After a pause, the browser needs a new submit. The page already saw it, so nobody gets the event. */
function submitLate({ act, again }: Held): boolean {
  const form = act.element as HTMLFormElement;
  const button = act.submitter ?? null;
  const now = again().act;
  const isSame = now.key === act.key && isEqual(now.data, act.data);
  let isSent = false;
  if (isSame && document.contains(form) && (!button || button.form === form)) {
    const hide = (e: Event) => {
      isSent = true;
      e.stopImmediatePropagation();
    };
    window.addEventListener("submit", hide, true);
    try {
      HTMLFormElement.prototype.requestSubmit.call(form, button); // sends nothing if a field is not valid now
    } finally {
      window.removeEventListener("submit", hide, true);
    }
  }
  if (!isSent) console.error("LiveTemplate: the browser did not send this form after its pause, because it changed.", form);
  return isSent;
}

let names: XPathExpression | undefined;

/** The events that `lvt-on:` names at an element or in it. XPath can look for the start of a name, and gives no form to the script. */
function eventNames(el: Element): Set<string> {
  names ??= document.createExpression('descendant-or-self::*/@*[starts-with(name(), "lvt-on:")]');
  const found = names.evaluate(el, XPathResult.UNORDERED_NODE_SNAPSHOT_TYPE);
  return new Set(Array.from({ length: found.snapshotLength }, (_, i) => (found.snapshotItem(i) as Attr).name.slice("lvt-on:".length)));
}
