import type { ActionEnd } from "../state/open-actions";
import type { Origin } from "../state/origins";
import type { FieldRule } from "../state/patch";
import { sentValue } from "../state/sent-value";
import * as rule from "../state/user-edits";
import { holdAttributes } from "../state/update-record";
import { getAttribute, isEqual, isInPage } from "../utils/read-node";
import { kindOf, serverValue, setAttributes, shownValue, showValue, type Control, type Kind } from "./controls";

/** Why the page changes, or can change: a push, a new connection, the full page or an action. */
export interface Cause extends Pick<rule.Update, "from" | "ended" | "held"> {
  /** The names of ctx.ResetField. */
  reset?: readonly string[];
}

/** A field with something in it that the attributes do not say. */
interface Kept {
  readonly el: Control;
  readonly kind: Kind;
  field: rule.Field;
  /** The new attributes that wait until a date is typed to its end. */
  waiting?: Map<string, string | null>;
}

/** The events of a field that send the value of the field itself. */
const OWN_EVENTS = new Set(["input", "change", "search"]);

/**
 * What the user made in the page, and the rule that decides what an update does with it
 * (state/user-edits.ts). No other code writes in a field.
 */
export class UserState implements FieldRule {
  private readonly kept = new Map<Element, Kept>();
  private wrapper: Element | null = null;
  /** The field that the user is in. It stays when the user goes to a different window. */
  private current: Control | undefined;
  /** An update moves elements, which can send events that are not from the user. */
  private changing = false;

  /** newest: the number of the last action that started. */
  constructor(private readonly newest: () => number) {}

  attach(wrapper: Element): void {
    if (wrapper === this.wrapper) return;
    this.detach();
    this.wrapper = wrapper;
    for (const [type, listener] of this.listeners) document.addEventListener(type, listener, true);
    if (canHaveEdits()) this.findEdits(wrapper);
    this.enter(document.activeElement);
  }

  detach(): void {
    for (const [type, listener] of this.listeners) document.removeEventListener(type, listener, true);
    this.wrapper = null;
    this.current = undefined;
    this.kept.clear();
  }

  /** Before an update of what is in `root`. */
  start(root: Element): void {
    if (!this.wrapper) this.attach(root); // a page can call updateDOM without a connection
    this.changing = true;
    this.look();
  }

  /** The update is over. `cause` is missing if it failed, and then the next one decides. */
  end(cause?: Cause): void {
    this.changing = false;
    const { activeElement, body } = document;
    if (activeElement !== body) this.enter(activeElement);
    else if (this.current) this.leave(this.current);
    if (cause) this.decide(cause);
  }

  update(live: Element, to: Element, write: () => void): boolean {
    const kind = kindOf(live);
    if (!kind) {
      write();
      if (kindOf(to)) showValue(live as Control, serverValue(live as Control));
      return true;
    }
    const el = live as Control;
    if (kindOf(to) !== kind) {
      // The browser would put the text of the user in the attribute.
      if (kind === "text") el.value = "";
      this.kept.delete(el);
      write();
      if (kindOf(el)) showValue(el, serverValue(el));
      return true;
    }
    const known = this.kept.get(el) ?? (el === this.current && !isEqual(el, to) ? this.keepAsShown(el, kind) : undefined);
    if (known) {
      if (known.field.part) holdBack(known, to);
      write();
    } else if (isEqual(el, to)) {
      write();
    } else {
      writeWithValue(el, to as Control, write);
    }
    return true;
  }

  /** The rule looks at each field. The page has the new attributes. */
  decide({ from, ended, held, reset }: Cause): void {
    const again = new Set(this.named(reset));
    for (const k of this.kept.values()) {
      if (!k.field.waiting && !k.field.part) showValue(k.el, k.field.shown);
      const value = serverValue(k.el, k.waiting);
      const focused = k.el === this.current;
      this.carryOut(k, rule.update(k.field, { from, ended, held, value, reset: again.has(k), focused }));
    }
  }

  /** `data` is what the message has. `form`: the message has all fields of it. */
  saveStarts(action: rule.Action, data: Readonly<Record<string, unknown>>, origin?: Partial<Origin>): void {
    this.look();
    const { element, event } = origin ?? {};
    for (const k of this.kept.values()) {
      const { el, field } = k;
      const isOwn = el === element && OWN_EVENTS.has(event!);
      const inForm = element instanceof HTMLFormElement && el.form === element;
      if (element && !isOwn && !inForm) continue;
      const value = isOwn ? field.shown : sentValue(el, data, field.shown, inForm);
      // A script of the page can use the name of the field for something else.
      if (value === undefined || (!element && !rule.sameValue(value, field.shown))) continue;
      this.carryOut(k, rule.saveStarts(field, action, value));
    }
  }

  saveEnds(end: ActionEnd): void {
    for (const k of this.kept.values()) this.carryOut(k, rule.saveEnds(k.field, end));
  }

  /** The user changed the field after action n started, or composes a character in it now. */
  isNewer(el: Element, n: number): boolean {
    this.look();
    const field = this.kept.get(el)?.field;
    return !!field && (!!field.waiting || (!!field.edit && !field.edit.made && field.edit.after >= n));
  }

  private readonly listeners = new Map<string, (e: Event) => void>([
    ["input", (e) => this.edited(e)],
    ["change", (e) => this.edited(e)],
    ["keyup", (e) => this.typedPart(e as KeyboardEvent)],
    ["compositionstart", (e) => this.on(e, (k) => rule.compositionStarts(k.field))],
    ["compositionend", (e) => this.composed(e)],
    ["focus", (e) => this.enter(e.target)],
    ["blur", (e) => this.leave(e.target)],
  ]);

  private edited(e: Event): void {
    this.on(e, ({ el, field }) => rule.userEdits(field, shownValue(el), this.newest(), isPart(el)));
  }

  /** The browser sends no input event for a part of a date. */
  private typedPart(e: KeyboardEvent): void {
    const el = e.target;
    if (e.key !== "Tab" && el instanceof HTMLInputElement && isPart(el)) this.edited(e);
  }

  private composed(e: Event): void {
    this.edited(e); // Safari sends the last input event later
    this.on(e, (k) => rule.compositionEnds(k.field));
  }

  private on({ target }: Event, decide: (k: Kept) => rule.Decision): void {
    const kind = target instanceof Element && this.wrapper?.contains(target) ? kindOf(target) : undefined;
    if (!kind || kind === "file") return;
    const k = this.kept.get(target as Control) ?? this.keep(target as Control, kind);
    this.carryOut(k, decide(k));
  }

  private enter(target: EventTarget | null): void {
    if (this.changing || !(target instanceof Element) || target === this.current) return;
    if (this.current) this.left(this.current);
    const isField = this.wrapper?.contains(target) && kindOf(target);
    this.current = isField ? (target as Control) : undefined;
  }

  /** A change of the window or of the tab sends `blur` too, and a form that locks its fields. */
  private leave(target: EventTarget | null): void {
    const { current } = this;
    if (this.changing || !current || target !== current) return;
    if (document.activeElement === current || current.matches(":disabled")) return;
    this.current = undefined;
    this.left(current);
  }

  private left(el: Control): void {
    const k = this.kept.get(el) ?? (isPart(el) ? this.keep(el, "text") : undefined);
    if (!k) return;
    this.lookAt(k);
    this.carryOut(k, rule.userLeaves(k.field));
  }

  private keep(el: Control, kind: Kind): Kept {
    const k: Kept = { el, kind, field: rule.newField(serverValue(el)) };
    this.kept.set(el, k);
    return k;
  }

  /** Without an edit. A script can set a text too, and it stays until the server changes its value. */
  private keepAsShown(el: Control, kind: Kind): Kept {
    const k = this.keep(el, kind);
    k.field = { ...k.field, shown: shownValue(el) };
    return k;
  }

  /** Finds what changed without an event: a script or a reset, and a part of a date. */
  private look(): void {
    const { current } = this;
    if (current && !isInPage(current)) this.current = undefined;
    else if (current && isPart(current) && !this.kept.has(current)) this.keep(current, "text");
    for (const k of this.kept.values()) {
      if (isInPage(k.el) && kindOf(k.el) === k.kind) this.lookAt(k);
      else this.kept.delete(k.el);
    }
  }

  private lookAt(k: Kept): void {
    const { field } = rule.pageShows(k.field, shownValue(k.el));
    this.carryOut(k, rule.lookAtPart(field, isPart(k.el), this.newest()));
  }

  private carryOut(k: Kept, { field, write, hold }: rule.Decision): void {
    k.field = field;
    if (!hold.length && k.waiting) {
      setAttributes(k.el, k.waiting);
      k.waiting = undefined;
      holdAttributes(k.el);
      if (write === undefined) showValue(k.el, field.shown);
    }
    if (write !== undefined) showValue(k.el, write);
    if (rule.isIdle(field)) this.kept.delete(k.el);
  }

  /** What the user typed before the script was loaded, and what the browser put back. */
  private findEdits(wrapper: Element): void {
    for (const el of wrapper.querySelectorAll<Control>("input,textarea")) {
      const kind = kindOf(el);
      if (!kind || kind === "file" || (el.value === el.defaultValue && !isPart(el))) continue;
      const k = this.keep(el, kind);
      this.carryOut(k, rule.userEdits(k.field, shownValue(el), this.newest(), isPart(el)));
    }
  }

  /** The fields with a name of ctx.ResetField. They show what they show now, also without an edit. */
  private *named(names: readonly string[] = []): Iterable<Kept> {
    const wanted = new Set(names.filter(Boolean));
    if (!wanted.size) return;
    for (const el of this.wrapper?.querySelectorAll("[id],[name]") ?? []) {
      if (!wanted.has(el.id) && !wanted.has(getAttribute(el, "name")!)) continue;
      const kind = kindOf(el);
      if (!kind) continue;
      yield this.kept.get(el) ?? this.keepAsShown(el as Control, kind);
    }
  }
}

/** The user typed only a part of a date, a time or a number. The browser gives no text for it. */
const isPart = (el: Control): boolean => el.validity.badInput;

/** Leaves these attributes as they are, because a write removes the part that the user typed. */
function holdBack(k: Kept, to: Element): void {
  k.waiting ??= new Map();
  const back = new Map<string, string | null>();
  for (const name of rule.HELD_WHILE_PART_TYPED) {
    const now = getAttribute(k.el, name);
    const wanted = getAttribute(to, name);
    if (now === wanted) {
      k.waiting.delete(name);
      continue;
    }
    k.waiting.set(name, wanted);
    back.set(name, now);
  }
  setAttributes(to, back);
  holdAttributes(k.el, [...k.waiting.keys()]);
}

/** A field without anything of the user takes a changed value, and keeps one that a script set. */
function writeWithValue(el: Control, to: Control, write: () => void): void {
  const isSame = kindOf(el) === kindOf(to) && el.type !== "file" && (el.defaultValue === to.defaultValue || serverValue(el) === to.value);
  const value = isSame ? el.value : to.value;
  // In Chrome, this puts the caret at the end. A new text in the element leaves it at the start.
  if (el instanceof HTMLTextAreaElement && el.value !== value) el.value = value;
  try {
    write();
  } finally {
    if (el.value !== value) el.value = value;
  }
}

/** Without a sign of a user, a different value comes from the browser itself. */
function canHaveEdits(): boolean {
  const [entry] = performance.getEntriesByType?.("navigation") ?? [];
  const { type } = (entry ?? {}) as Partial<PerformanceNavigationTiming>;
  return navigator.userActivation?.hasBeenActive !== false || type === "back_forward" || type === "reload";
}
