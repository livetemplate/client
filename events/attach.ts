import { isGivingFocus } from "../dom/focus";
import { elementPath, isCancelled, isCancelledByPage, listenLast } from "../dom/cancelled";
import { matches, parentElementOf } from "../dom/form-methods";
import { FormLifecycleManager } from "../state/form-lifecycle-manager";
import { call, dispatch, findAll, get } from "../utils/read-node";
import type { Act, Page } from "./act";
import { ChangeFields } from "./change";
import { addAttributes, collect, fieldsIn, nameOf, ownValues, valueOf } from "./collect";
import { prepareDrag, staysInside } from "./drag";
import { eventNames, eventSelector, fieldOf, find, hasKeyup, isKey, type Named } from "./find";
import { attr, has, isChoice, isForBrowser, isPrivate, isSubmit, methodOf, msOf, sentForm, startsAt, submitName, warnPrivate } from "./forms";
import { Gesture, Gestures, isOfKeyboard, pressedButton } from "./gesture";
import { isCombo, isTyping, keyFits } from "./keys";
import { Line, type Held } from "./line";
import { Marks, type End, type Forms } from "./mark";
import { Typed } from "./typed";

export type { Act, Page, Send } from "./act";
export type { End, Forms } from "./mark";

export interface Events {
  /** Finds the events that `lvt-on:` names, and the fields that save themselves with Change(), in an element, for example after an update. */
  scan(el: Element, isAlone?: boolean): void;
  /** Sends the saves that wait. Call it before the page goes away, and when the connection ends. */
  flush(): void;
  /** The client shows something of the server in `run`. */
  update(run: () => void): void;
  /** Drops the save of a field that shows the value of the server now. */
  forget(field: Element): void;
  /** The session is over, so nothing that waits goes out. */
  forgetAll(): void;
  /** Change() saves the field one more time, for a save that got no answer. */
  repeat(field: Element): void;
  /** The answer to an act for which `send` returned true. */
  end(id: number, result: End): void;
}

/**
 * These bubble in the browser. One of a script that does not bubble is for the page. They have a
 * listener from the start, because a script can add an element and send its event before the scan.
 */
const BUBBLES = [
  "click", "submit", "change", "input", "search", "keydown", "keyup",
  "dragstart", "dragover", "drop", "dragend", "dragenter", "dragleave",
];
const WINDOW = "window:";
/** These of the window listen from the start too. */
const OF_WINDOW = ["keydown", "keyup", "scroll", "resize", "focus", "blur"];

interface Shared {
  /** All roots of the page, each with the function that ends it. */
  roots: Map<Element, () => void>;
  /** The keys that an element took from the window. */
  taken: WeakSet<Event>;
  lastId: number;
}

/** A page can load two copies of this code, for example with a script tag and in a bundle. */
const SHARED: unique symbol = Symbol.for("livetemplate.events");
const sharedByPage = (page: Document & { [SHARED]?: Shared } = document): Shared =>
  (page[SHARED] ??= { roots: new Map(), taken: new WeakSet(), lastId: 0 });

/**
 * Turns what the user does in the root into acts for `send`. It knows no connection. The client
 * gives its own `forms`, because it opens a form also when the connection ends. A second call for
 * the same root takes the place of the first one.
 */
export function attachEvents(root: Element, page: Page, forms: Forms = lockOnly()): Events {
  const end = new AbortController();
  const { signal } = end;
  const shared = sharedByPage();
  const { roots, taken } = shared;
  const marks = new Marks(forms);
  /** For each action with a throttle, the time when the next one can go. */
  const closed = new WeakMap<Element, Map<string, number>>();
  const typed = new Typed(root);
  const line = new Line(go, typed, page, (on) => page.holding?.(on));
  const gestures = new Gestures();
  /** The acts that wait for their answer. */
  const open = new Set<number>();
  /** The names in `lvt-on:` that have a listener. */
  const listened = new Set<string>();
  const fields = new ChangeFields(root);

  /** The capture phase comes before a listener of the page that stops the event. */
  function onChange(e: Event): void {
    const field = elementPath(e)[0];
    if (!field || !page.hasChange?.()) return;
    const say = () => ["e8", "g7"].forEach((rule) => page.decided?.(rule, e, field));
    if (e.type === "input" && line.again(field)) return say();
    const near = nearestRoot(ancestorsOf(field));
    if (near && near !== root) return;
    const wait = fields.pauseOf(e, field, !!near);
    if (wait === null) return;
    say();
    line.add(saveOf(field, e.type), wait);
  }

  /** What Change() sends for a field. */
  function saveOf(field: Element, at: string): Held {
    const event = at === "input" ? "input" : "change"; // the client knows the value of these two
    const act = { action: "change", event, element: field, field, automatic: true };
    const read = () => ({ [attr(field, "name")!]: hasNoValue(field) ? undefined : valueOf(field, root, (box) => !fields.isOfScript(box)) });
    return { act, type: "Change()", own: {}, read, fields: () => typed.of(field, field) };
  }

  function onEvent(e: Event): void {
    const { lastId } = shared;
    try {
      decide(e);
    } catch (error) {
      const form = elementPath(e)[0];
      // The browser would send it, because nothing stopped the event. A part of the act can be out already.
      if (e.type === "submit" && form instanceof HTMLFormElement && (isPrivate(form) || shared.lastId > lastId) && !isForBrowser(form, (e as SubmitEvent).submitter)) e.preventDefault();
      throw error;
    }
  }

  function decide(e: Event): void {
    const all = elementPath(e, root);
    if (nearestRoot(all) !== root) return;
    if (isGivingFocus) return;
    const path = e.bubbles ? all : all.slice(0, 1);
    const gesture = gestures.of(e);
    const asked = e.type === "click" ? gestures.askedBy(e) : [];
    if (isPress(e) && isCancelledByPage(e)) return page.decided?.("g1", e);
    if (e.type === "submit" && path[0] instanceof HTMLFormElement) {
      if (isForBrowser(path[0], (e as SubmitEvent).submitter, page.ready?.() ?? true)) return leave(e as SubmitEvent, path, gesture);
    }
    const { rule, named } = find(e, path, gesture, asked);
    page.decided?.(rule, e, named?.element);
    if (named) {
      if (isKey(e) && !named.beside) taken.add(e);
      take(e, named, gesture);
    } else if (isPress(e)) page.decided?.(isCancelled(e, null) ? "g5" : "g6", e); // a link can have a question
  }

  /** The browser sends the form. An action of its button goes beside it, but a key with an action takes the submit away. */
  function leave(e: SubmitEvent, path: readonly Element[], gesture: Gesture): void {
    const { submitter } = e;
    const form = path[0] as HTMLFormElement;
    const candidate = { type: e.type, element: pressedButton(e, gesture) ?? form, action: submitName(form, submitter) ?? "" };
    const isOfApp = !isForBrowser(form, submitter); // the browser sends it only because there is no connection
    const isLost = gesture.isOver(candidate, submitter) && (isOfApp || gesture.won?.type !== "click");
    if (isLost || isRepeated(e, form, gesture)) {
      page.decided?.(isLost ? "g1" : "g3", e, form);
      return e.preventDefault();
    }
    const isNo = isCancelled(e, null);
    page.decided?.(isNo ? "g5" : "g6", e, form);
    if (isNo) return gesture.drop();
    // An element around the form can listen to its submit.
    const around = path.slice(1).find((el) => has(el, "lvt-on:submit"));
    const action = around && attr(around, "lvt-on:submit");
    if (around && action && !gesture.won && has(form, "lvt-form:no-intercept") && (page.ready?.() ?? true)) go(hold(e, { element: around, action }));
    line.flush();
  }

  function onWindowEvent(e: Event): void {
    const gesture = isKey(e) ? gestures.of(e) : new Gesture();
    if (isKey(e) && taken.has(e) && !(e.type === "keyup" && gesture.isOfWindow)) return;
    if (isPress(e) && isCancelledByPage(e)) return;
    const name = `lvt-on:window:${e.type}`;
    for (const element of Array.from(findAll(root, eventSelector(WINDOW + e.type)))) {
      // A page can have hundreds of shortcuts, and most of them are for another key.
      if (isKey(e) && !keyFits(e, attr(element, "lvt-key"))) continue;
      const action = attr(element, name);
      if (!action || nearestRoot(ancestorsOf(element)) !== root) continue;
      if (isKey(e) && (!takesKey(e, element) || (has(element, "lvt-mod:skip-when-typing") && isTyping()) || isRepeated(e, element, gesture))) continue;
      gesture.isOfWindow = true;
      const data = {};
      addAttributes(data, element);
      const act = { action, event: e.type, element, automatic: false };
      limit({ act, type: `window:${e.type}`, own: data, read: () => data, fields: () => [], flushes: e.type !== "submit" && isActive(e, element) }, e);
    }
  }

  /** An app can show inside a different app. */
  const nearestRoot = (path: readonly Element[]): Element | undefined => path.find((el) => roots.has(el));

  function take(e: Event, named: Named, gesture: Gesture): void {
    const { element, action, waits } = named;
    const form = e.type === "submit" && element instanceof HTMLFormElement ? element : null;
    const submitter = form && (e as SubmitEvent).submitter;
    /** The client drops the act, and the browser does not send the form then. */
    const drop = () => e.type === "submit" && e.preventDefault();
    const say = (rule: string) => page.decided?.(rule, e, element);
    /** An element that only listens is no part of the act. */
    const candidate = named.beside ? undefined : { type: e.type, element: pressedButton(e, gesture) ?? element, action };
    if (candidate && gesture.isOver(candidate, (e as SubmitEvent).submitter)) {
      // The button had an action of its own, and the browser still closes the dialog. The form can have a question.
      if (form && methodOf(form, submitter) === "dialog" && gesture.won?.type === "click") isCancelled(e, null);
      else drop();
      return say("g1");
    }
    if (isKey(e)) takesKey(e, element);
    if (/^(drag|drop)/.test(e.type)) {
      prepareDrag(e as DragEvent, element);
      if (!action || staysInside(e as DragEvent, element)) return say("g2");
    }
    if (!action) return;
    if (isRepeated(e, element, gesture)) {
      drop();
      return say("g3");
    }
    const held = hold(e, named);
    if (isPress(e) && (rest(element, `${e.type}:${action}`) > 0 || marks.isSecond(form, submitter ?? element, () => fieldsIn(held.read())))) {
      drop();
      if (candidate) gesture.won = candidate;
      return say("g4");
    }
    // If a nearer action is on its way, this one asks only when it goes.
    if (isPress(e) && waits !== "nearer" && isCancelled(e, element)) {
      gesture.drop();
      return say("g5");
    }
    if (candidate) gesture.beat(candidate).forEach((lost) => page.decided?.("g1", e, lost.element));
    if (e.type === "keyup" && candidate && gesture.submit) {
      // The page can clear the field after the submit, and the user can type on.
      const { field } = held.act;
      const before = gesture.submit.data;
      if (field && nameOf(field) in before) held.own[nameOf(field)] = before[nameOf(field)];
      gesture.submit = undefined;
    }
    const run = (): boolean => {
      if (waits === "nearer" && isPress(e) && isRefused(element)) {
        gesture.drop();
        return true;
      }
      if (candidate) gesture.won = candidate;
      const isGone = limit(held, e);
      if (!isGone) gesture.won = undefined;
      return isGone;
    };
    if (candidate && waits) {
      held.data = held.read();
      return gesture.wait({ ...candidate, run });
    }
    // What waits and is not beaten keeps its place in the sequence, for example a keydown before its keyup. The change comes after the input.
    if (candidate && e.type !== "input") gesture.settle();
    const { key } = gesture;
    if (e.type === "submit" && key?.name === "Enter" && hasKeyup(key.target, element, action)) {
      held.data = held.read();
      held.isLate = true;
      gesture.submit = { ...candidate!, data: held.data, run };
      return void drop();
    }
    if (run()) drop();
  }

  function hold(e: Event, named: Named): Held {
    const { element, action } = named;
    const form = isSubmit({ event: e.type, element }) ? (element as HTMLFormElement) : null;
    const submitter = form && ((e as SubmitEvent).submitter as HTMLButtonElement | null);
    const own = ownValues(e, named, submitter);
    const field = fieldOf(e, named);
    const isDialog = !!form && methodOf(form, submitter) === "dialog";
    return {
      act: { action, event: e.type, element, field, automatic: e.type === "input", ...(submitter && { submitter }), dialog: isDialog },
      type: e.type,
      own,
      read: () => marks.withFields(element, () => collect(e, named, submitter, own)),
      fields: () => typed.of(element, field),
      flushes: isActive(e, element),
      dialog: isDialog ? elementPath(e).find((el) => el instanceof HTMLDialogElement) : undefined,
    };
  }

  /** The time until a throttle lets the next one go. An open window.confirm() stops the timers of the page, but not the clock. */
  const rest = (element: Element, key: string): number => (closed.get(element)?.get(key) ?? 0) - performance.now();

  /** Waits for a pause. False if the browser takes it. A throttle sends the first event at once, and the last one later if it has the value of a field. */
  function limit(held: Held, e: Event): boolean {
    const { type, act: { element, action } } = held;
    const debounce = type === "search" ? undefined : msOf(element, "lvt-mod:debounce");
    const throttle = type === "search" ? undefined : msOf(element, "lvt-mod:throttle");
    const left = debounce ?? (throttle === undefined ? 0 : rest(element, `${type}:${action}`));
    const isDropped = debounce === undefined && left > 0 && type !== "input" && type !== "change";
    page.decided?.(isDropped ? "g4" : left > 0 ? "g7" : "g8", e, element);
    if (debounce !== undefined) return line.add(held, debounce);
    if (throttle === undefined) return go(held);
    held.went = () => void closed.set(element, (closed.get(element) ?? new Map()).set(`${type}:${action}`, performance.now() + throttle));
    if (left <= 0) {
      line.replace(held); // its timer can be late
      return go(held);
    }
    return isDropped || line.add(held, left);
  }

  /** False if the browser takes it. */
  function go(held: Held): boolean {
    const { act, dialog } = held;
    const data = held.data ?? held.read();
    // A custom element can have a name and no value.
    if (held.type === "Change()" && (!fields.canSend(act.element) || Object.values(data)[0] === undefined)) return true;
    const covered = held.flushes ? line.flush({ ...held, data }) : [];
    if (signal.aborted) return true;
    const id = ++shared.lastId;
    const { element, submitter } = act;
    /** A listener of the page can change it. */
    const message = { action: act.action, data, ...(submitter?.name && { submitter: submitter.name }) };
    if (isSubmit(act)) dispatch(element, new CustomEvent("lvt:pending", { detail: message }));
    const sent = { id, ...act, action: message.action, data: message.data };
    open.add(id);
    let answer: boolean | void = undefined;
    try {
      answer = page.send(sent);
    } catch (error) {
      console.error(`LiveTemplate: the action ${act.action} did not go out:`, error); // the acts behind it still go
      covered.forEach(go);
    }
    // It can have its answer already.
    const lock = () => open.has(id) && !signal.aborted && marks.lock(id, act, fieldsIn(data));
    // The browser does not send the form of a button that is locked during its click.
    if (answer === true && !act.automatic) act.event === "click" && sentForm(element) ? setTimeout(lock) : lock();
    if (answer !== true) open.delete(id);
    if (answer === false) {
      const isLeft = !isSubmit(act) || leaveToBrowser(held, data);
      // Only a form that the browser posts takes the text along.
      if (!isSubmit(act) || act.dialog || !isLeft) covered.forEach(go);
      return !isLeft;
    }
    if (!held.data) typed.sent(held.fields());
    held.went?.();
    if (dialog) call(dialog as HTMLDialogElement, "close");
    return true;
  }

  /** `isAlone`: only the attributes of this element are new. */
  function scan(el: Element, isAlone = false): void {
    fields.scan(el, isAlone);
    eventNames(el, isAlone).forEach(listen);
  }

  function listen(name: string): void {
    if (listened.has(name)) return;
    listened.add(name);
    if (name.startsWith(WINDOW)) {
      window.addEventListener(name.slice(WINDOW.length), onWindowEvent, { signal });
    } else if (name === "click" || name === "submit") {
      const remove = listenLast(name, onEvent);
      signal.addEventListener("abort", remove);
    } else {
      document.addEventListener(name, onEvent, { signal });
      // An event that does not bubble, such as focus, asks only its target.
      if (!BUBBLES.includes(name)) document.addEventListener(name, (e) => !e.bubbles && onEvent(e), { signal, capture: true });
    }
  }

  function stop(): void {
    end.abort();
    line.clear();
    if (roots.get(root) === stop) roots.delete(root);
  }

  const events: Events = {
    scan,
    flush: () => void line.flush(),
    update: (run) => line.update(run),
    forget: (field) => line.forget(field),
    forgetAll: () => line.clear(),
    repeat(field) {
      const save = saveOf(field, isChoice(field) ? "change" : "input");
      line.replace(save); // it has the newer value of the field
      go(save);
    },
    end(id, result) {
      open.delete(id);
      if (marks.has(id)) line.update(() => marks.end(id, result), true);
    },
  };
  if (page.signal?.aborted) return events;
  startsAt(location.pathname);
  roots.get(root)?.();
  roots.set(root, stop);
  page.signal?.addEventListener("abort", stop, { signal });
  gestures.watch(signal);
  for (const type of ["input", "change"]) {
    window.addEventListener(type, (e) => {
      const field = elementPath(e)[0];
      if (!field) return; // a script can send an event to the document
      typed.add(type, field);
      if (type === "input") marks.typed(field);
    }, { signal, capture: true });
  }
  for (const type of ["pointerdown", "focusin"]) window.addEventListener(type, () => marks.leave(), { signal, capture: true });
  // The next page comes, so nothing beats them any more.
  window.addEventListener("pagehide", () => {
    gestures.settle();
    line.flush();
  }, { signal });
  // The next page can have a different record. A script of the page can stop the link, also at the
  // end of the event. Before the client itself opens a page, it calls `flush`.
  window.addEventListener("click", (e) => {
    const link = elementPath(e).find((el) => matches(el, "a[href]"));
    if (link) setTimeout(() => !isCancelledByPage(e) && opensHere(link, e) && line.flush());
  }, { signal, capture: true });
  for (const type of ["input", "change"]) document.addEventListener(type, onChange, { signal, capture: true });
  BUBBLES.forEach(listen);
  OF_WINDOW.forEach((name) => listen(WINDOW + name));
  scan(root);
  return events;
}

/** A date or a number that is typed only in part has no value yet, and a different radio button has the choice. */
function hasNoValue(field: Element): boolean {
  return !!get(field as HTMLInputElement, "validity")?.badInput || (get(field as HTMLInputElement, "type") === "radio" && !get(field as HTMLInputElement, "checked"));
}

/** For a page without a client: the forms have no numbers of actions. */
function lockOnly(): Forms {
  const forms = new FormLifecycleManager();
  return {
    setActiveSubmission: (form, button, label) => forms.setActiveSubmission(form, button, label),
    handleResponse: (meta, submission) => forms.handleResponse(meta, submission),
    release: (submission) => forms.release(submission),
  };
}

/** These come very often and open nothing, so the saves that wait keep their pause. */
const PASSES_BY = /^((mouse|pointer)(enter|leave|over|out|move)|touchmove|wheel|scroll(end)?|resize|drag(over|enter|leave)?)$/;

/** Did the user do something that can show something else? A key does only if the element names it. */
const isActive = (e: Event, element: Element): boolean =>
  e.type !== "input" && !PASSES_BY.test(e.type) && !(isKey(e) && !attr(element, "lvt-key"));

function ancestorsOf(el: Element): Element[] {
  const path: Element[] = [];
  for (let near: Element | null = el; near; near = parentElementOf(near)) path.push(near);
  return path;
}

/** Does the browser show a different page in place of this one? Many scripts use a link to "#" as a button. */
function opensHere(link: Element, { ctrlKey, metaKey, shiftKey, altKey }: MouseEvent): boolean {
  if (ctrlKey || metaKey || shiftKey || altKey || has(link, "download") || !/^(_self)?$/i.test(attr(link, "target") ?? "")) return false;
  try {
    const { protocol, href } = new URL(attr(link, "href")!, document.baseURI);
    const [page, part] = href.split("#");
    return /^https?:$/.test(protocol) && (part === undefined || page !== location.href.split("#")[0]);
  } catch {
    return false;
  }
}

const isPress = (e: Event): boolean => e.type === "click" || e.type === "submit";

const isRefused = (element: Element): boolean => {
  const text = attr(element, "data-confirm");
  return !!text && !window.confirm(text);
};

/**
 * A character in Japanese takes more than one key. A held Enter acts one time, but an arrow key
 * repeats. An element without `lvt-key` asks for no key, so it gets each event: a phone sends
 * most letters as a part of a character.
 */
function isRepeated(e: Event, element: Element, { key }: Gesture): boolean {
  if (!isKey(e)) return isPress(e) && key?.name === "Enter" && key.repeat; // Space clicks one time, at its keyup
  if (!attr(element, "lvt-key")) return false;
  if (isOfKeyboard(e) || key?.composing) return true;
  return e.type === "keydown" && e.repeat && (e.key === "Enter" || element instanceof HTMLFormElement);
}

/** Does the element name this key, or each key? */
function takesKey(e: KeyboardEvent, element: Element): boolean {
  const filter = attr(element, "lvt-key");
  if (!keyFits(e, filter)) return false;
  if (filter && isCombo(filter)) e.preventDefault();
  return true;
}

/** `send` gave the form back. False if the browser cannot have it. */
function leaveToBrowser({ act, read, isLate }: Held, data: Act["data"]): boolean {
  const form = act.element as HTMLFormElement;
  const button = act.submitter ?? null;
  if (isPrivate(form)) {
    warnPrivate(form); // its value would go into the address
    return false;
  }
  if (!isLate) return true;
  // After a pause, the browser needs a new submit. The page already saw the first one, so nobody gets the event.
  let isSent = false;
  const hide = (e: Event) => (e.stopImmediatePropagation(), (isSent = true));
  if (JSON.stringify(read()) === JSON.stringify(data) && document.contains(form) && (!button || button.form === form)) {
    // It sends nothing if a field is not valid now.
    window.addEventListener("submit", hide, true);
    try {
      call(form, "requestSubmit", button);
    } finally {
      window.removeEventListener("submit", hide, true);
    }
  }
  if (!isSent) console.error("LiveTemplate: the browser did not send this form after its pause, because it changed.", form);
  return isSent;
}
