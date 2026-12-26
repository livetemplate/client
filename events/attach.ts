import { elementPath, listenLast } from "../dom/cancelled";
import { matches, parentElementOf } from "../dom/form-methods";
import { lvtSelector } from "../utils/lvt-selector";
import type { Page } from "./act";
import { collect, fieldOf } from "./collect";
import { decide, warnPrivate } from "./decide";
import { prepareDrag } from "./drag";
import { find, findForWindow, type Named } from "./find";
import { attr, isPrivate, isSubmit, keyAround, methodOf } from "./forms";
import { Gestures, type Gesture } from "./gesture";
import { Hold, type Held } from "./hold";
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

/** All roots of the page. The nearest one takes an event. */
const roots = new Map<Element, () => void>();
/** The keys that an element took from the window, in any root. */
const takenKeys = new WeakSet<Event>();
let lastId = 0;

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
  const gestures = new Gestures();
  const marks = new Marks(forms);
  const hold = new Hold(send, (on) => page.holding?.(on));
  const listened = new Set<string>();

  function onEvent(e: Event): void {
    const path = pathInRoot(e);
    if (!path) return;
    const gesture = gestures.of(e, path);
    const { rule, names } = find(e, e.bubbles ? path : path.slice(0, 1), gesture, page.hasChange?.() ?? false);
    page.decided?.(rule, e, names[0]?.element);
    for (const named of names) {
      if (isKey(e) && !named.beside) takenKeys.add(e);
      take(e, path, named, gesture);
    }
    if (!names.length) take(e, path, undefined, gesture);
    if (e.type === "click" && e.defaultPrevented) gestures.clickIsCancelled();
  }

  function onWindowEvent(e: Event): void {
    if (takenKeys.has(e)) return;
    const selector = lvtSelector(`lvt-on:window:${e.type}`);
    const elements = [root, ...Array.from(root.querySelectorAll(selector))].filter(isMine);
    const gesture = isKey(e) ? gestures.of(e, []) : { done: false };
    for (const named of findForWindow(e, elements)) take(e, [], named, gesture);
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
      rest: named ? hold.rest(fieldOf(e, named) ?? named.element, named.action) : 0,
      isLocked: (form, button) => marks.isLocked(form, button),
      isSending: (field) => gestures.isSending(field),
    });
    page.decided?.(rule, e, named?.element);

    if (next === "browser") {
      if (e.type === "submit") hold.flush();
      return;
    }
    // The browser can still make a submit or a keyup from this act.
    if (next === "nothing" && !named?.beside && !comesWithKeyup) gesture.done = true;
    if (rule === "g5") {
      if (named) hold.drop(named);
      e.preventDefault();
    }
    if (named && (next === "now" || next === "later")) {
      const held = { ...heldFor(e, named), throttle };
      if (!named.beside) gesture.done = true;
      if (next === "later") hold.add(held, wait);
      else if (!send(held)) {
        gesture.done = false;
        if (!isOfForm || !staysHere(e.target as HTMLFormElement)) return;
      }
    }
    if (isOfForm) e.preventDefault();
  }

  /** False if the browser does it. */
  function send(held: Held): boolean {
    const { act, throttle, flushes, dialog } = held;
    const covered = flushes ? hold.flush(held) : [];
    if (signal.aborted) return true;
    const id = ++lastId;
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
    if (answer === true && !act.automatic && !signal.aborted && marks.isOpen(id)) marks.lock(id, act);
    if (answer !== true) marks.end(id, "lost");
    if (answer === false) return false;
    if (throttle) hold.close(act, throttle);
    dialog?.close();
    return true;
  }

  function scan(el: Element): void {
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
    end: (id, result) => marks.end(id, result),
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
  ["click", "submit", "input", "change"].forEach(listen);
  scan(root);
  return events;
}

const WINDOW = "window:";

const isKey = (e: Event): boolean => e.type === "keydown" || e.type === "keyup";
const isLink = (el: Element): boolean => matches(el, "a[href]");

/** What the browser needs during the event, also if the act is dropped or waits. */
function prepare(e: Event, element: Element): void {
  if (isKey(e) && isCombo(attr(element, "lvt-key") ?? "")) e.preventDefault();
  prepareDrag(e as DragEvent, element);
}

function heldFor(e: Event, named: Named): Held {
  const { element, action, change } = named;
  const act = { ...collect(e, named), action, event: e.type, element, automatic: e.type === "input" || !!change };
  const onlyListens = isKey(e) && !attr(element, "lvt-key");
  const closes = isSubmit(act) && methodOf(element as HTMLFormElement, act.submitter ?? null) === "dialog";
  return {
    act,
    key: keyAround(act.field ?? element),
    flushes: !onlyListens && !PASSES_BY.test(e.type),
    // A listener of the page can have removed the form, so this does not ask the form.
    dialog: closes ? elementPath(e).find((el) => el instanceof HTMLDialogElement) : undefined,
  };
}

/** `send` refused the form, but its private value must not go into the address. */
function staysHere(form: HTMLFormElement): boolean {
  if (!isPrivate(form)) return false;
  warnPrivate(form);
  return true;
}

let names: XPathExpression | undefined;

/** The events that `lvt-on:` names at an element or in it. XPath can look for the start of a name, and gives no form to the script. */
function eventNames(el: Element): Set<string> {
  names ??= document.createExpression('descendant-or-self::*/@*[starts-with(name(), "lvt-on:")]');
  const found = names.evaluate(el, XPathResult.UNORDERED_NODE_SNAPSHOT_TYPE);
  return new Set(Array.from({ length: found.snapshotLength }, (_, i) => (found.snapshotItem(i) as Attr).name.slice("lvt-on:".length)));
}
