import type { ActionEnd } from "../state/open-actions";
import type { Origin } from "../state/origins";
import type { FieldRule } from "../state/patch";
import { sentValue } from "../state/sent-value";
import * as rule from "../state/user-edits";
import { holdAttributes } from "../state/update-record";
import { attributesOf, contains, elementsIn, findAll, findFrom, get, getAttribute, isEqual, isInPage, parentElementOf } from "../utils/read-node";
import { canHaveFocus, fieldsLike, FocusKeeper } from "./focus";
import { resetControl } from "./form-methods";
import { OpenState } from "./open-state";
import { rememberTicks } from "./radio-groups";
import {
  choiceOf, groupOf, isInGroup, kindOf, serverValue, setAttributes, shownValue, showValue,
  type Choice, type Control, type ControlElement, type Kind,
} from "./controls";

/** Why the page changes, or can change: a push, a new connection, the full page or an action. */
export interface Cause extends Pick<rule.Update, "from" | "ended" | "held"> {
  /** The names of ctx.ResetField. */
  reset?: readonly string[];
  /** The fields that the app read in the action that the update answers. Left out if core does not say it. */
  read?: readonly string[];
  /** The page never shows it, and can have a part of its values. Only `reset` counts. */
  unseen?: boolean;
  /** Only the state of the uploads changed, so each file input keeps its file. */
  uploads?: boolean;
}

/** A field with something in it that the attributes do not say. */
interface Kept extends Control {
  el: ControlElement;
  group?: HTMLInputElement[];
  /** The form of the group. */
  form?: HTMLFormElement | null;
  /** An update added a button that can be in the group, or changed one. */
  isOldGroup?: boolean;
  /** What was chosen before the update. */
  choice?: Choice;
  field: rule.Field;
  /** The new attributes that wait while the user types. */
  waiting?: Map<string, string | null>;
  /** The form had a reset since the last look, if no script cancelled it. */
  reset?: Event;
}

/** The user is not in the middle of something in these. */
const NO_TEXT: ReadonlySet<Kind> = new Set(["tick", "radio", "file"]);

/** A write of one of these removes the part of a date that the user typed. */
const VALUES = rule.HELD_WHILE_PART_TYPED;
/** A write of one of these stops the user in the middle of a word. */
const LOCKS: readonly string[] = ["disabled", "readonly", "hidden", "inert"];
const CLOCKS = new Set(["date", "time", "datetime-local", "month", "week"]);
const CHOICES = new Set<Kind>(["radio", "one", "many"]);
/** The browser does not say where the caret is. */
const NO_CARET = new Set(["number", "email"]);
/** While the user is in such a field, a write of an attribute can disturb it. */
const TYPED = new Set<Kind>(["text", "one", "many"]);

/** What the client does for the fields. */
export interface FieldHost {
  /** The number of the last action that started. */
  newest(): number;
  /** The value of the server replaced what the element showed. */
  wrote(el: Element): void;
  /** ctx.ResetField has a name that is not in the page. */
  unknownName(name: string): void;
  /** The template writes the ticks of the fields with this name. */
  writesTicks(name: string): boolean;
  /** The page as the server sent it the last time, without what the user and scripts did. */
  served(): Element | undefined;
  /** While core records updates: keeps which rule of list h decides for this field. */
  ruleOf?(el: Element): ((rule: string) => void) | undefined;
}

interface Save {
  data: Readonly<Record<string, unknown>>;
  element?: Element;
}

const textsIn = (row: Element): ControlElement[] =>
  (Array.from(findAll(row, "input[name],textarea[name]")) as ControlElement[]).filter((el) => kindOf(el) === "text");
/** An app can change the spaces and the case of a text before it stores it. */
const textOf = (el: ControlElement, value: rule.Value): string => `${el.name} ${String(value).trim().toLowerCase()}`;

const indexes = { id: new WeakMap<object, Map<string, Element | null>>(), text: new WeakMap<object, Map<string, Element | null>>() };

/** The rows by their ids or by their texts. Null for one that more rows have. */
function rowsBy(what: "id" | "text", rows: readonly Element[]): Map<string, Element | null> {
  let index = indexes[what].get(rows);
  if (!index) {
    indexes[what].set(rows, (index = new Map()));
    for (const row of rows) {
      const values = what === "id" ? [idIn(row)?.value] : textsIn(row).map((el) => textOf(el, serverValue({ el, kind: "text" })));
      for (const value of new Set(values)) if (value) index.set(value, index.has(value) ? null : row);
    }
  }
  return index;
}

/** The hidden field with the id of a record. One with a different name, such as `list_id`, can change for the same record. */
function idIn(row: Element): { value: string; isOwn: boolean } | undefined {
  const hidden = Array.from(findAll(row, 'input[type="hidden" i][name]'));
  for (const isOwn of [true, false]) {
    const found = hidden.filter((el) => (isOwn ? /^id$/i : /(^|[_.-])(id|key|uuid)$|I[dD]$|Key$/).test(getAttribute(el, "name")!));
    if (found.length) return found.length === 1 ? { value: getAttribute(found[0], "value") ?? "", isOwn } : undefined;
  }
  return undefined;
}

/** The events of a field that send the value of the field itself. */
const OWN_EVENTS = new Set(["input", "change", "search"]);

/**
 * What the user made in the page, and the rule that decides what an update does with it
 * (state/user-edits.ts). No other code writes in a field.
 */
export class UserState implements FieldRule {
  private readonly records = new Set<Kept>();
  /** By the element. All buttons of a radio group have one record. */
  private readonly kept = new Map<Element, Kept>();
  private wrapper: Element | null = null;
  /** The field that the user is in. It stays when the user goes to a different window. */
  private current: ControlElement | undefined;
  /** The last text field or select with the focus. */
  private last: ControlElement | undefined;
  /** An update changed the page after the user left `last`, and the user did nothing since then. */
  private isNear = false;
  readonly focus = new FocusKeeper();
  /** The last update kept attributes on the field that the user is in, and a later one writes them. */
  private keeps = false;
  /** The radio groups in `records`, during an update. */
  private groups: Kept[] = [];
  /** Set if an update takes elements away. */
  private restoreTicks: (() => void) | undefined;
  /** The attributes that the server gave the field that the user is in. */
  private served: { el: Element; attributes: Map<string, string> } | undefined;
  /** The checkboxes and radio buttons that had a tick of the server at some time. */
  private readonly ticked = new WeakSet<Element>();
  /** What the last update said about each field of the user. It can have no record any more. */
  private others = new Map<Element, boolean>();
  /** An update moves elements, which can send events that are not from the user. */
  private changing = false;

  /** The saves without an answer. A field gets its record later, if the user did not change it yet. */
  private readonly saves = new Map<number, Save>();

  /** The files that the user chose, by the last action that started before. */
  private readonly chosen = new WeakMap<Element, number>();
  private readonly open = new OpenState();
  /** No first tree came yet. The user can be faster than the script of the page. */
  private isNew = true;
  private isFirst = false;
  /** The update answers something that the user did himself, for example a click on Edit. Then the next record can come. */
  private isByUser = false;
  private keepsFiles = false;
  /** The action that the update answers. */
  private answered: number | undefined;

  constructor(private readonly host: FieldHost) {}

  attach(wrapper: Element): void {
    if (wrapper === this.wrapper) return;
    this.detach();
    this.wrapper = wrapper;
    for (const [type, listener] of this.listeners) document.addEventListener(type, listener, true);
    this.open.attach(wrapper);
    this.focus.attach(wrapper);
    this.isNew = true;
    if (canHaveEdits()) this.findEdits(wrapper);
    this.enter(document.activeElement);
  }

  detach(): void {
    for (const [type, listener] of this.listeners) document.removeEventListener(type, listener, true);
    this.open.detach();
    this.focus.detach();
    this.wrapper = null;
    this.current = undefined;
    this.last = undefined;
    this.kept.clear();
    this.records.clear();
    this.saves.clear();
  }

  /** Before an update of what is in `root`. */
  start(root: Element, cause: Cause): void {
    if (!this.wrapper) this.attach(root); // a page can call updateDOM without a connection
    this.changing = true;
    this.isFirst = this.isNew && cause.from === "connect";
    this.answered = typeof cause.from === "object" ? cause.from.n : undefined;
    this.isByUser = typeof cause.from === "object" && !cause.from.automatic;
    this.keepsFiles = cause.uploads === true;
    this.open.start();
    this.look();
    for (const k of this.records) if (CHOICES.has(k.kind)) k.choice = choiceOf(k);
    this.groups = [...this.records].filter((k) => k.group);
  }

  /** The update is over. `cause` is missing if it failed, and then the next one decides. */
  end(cause?: Cause, changed = false): void {
    this.changing = false;
    this.open.end();
    this.restoreTicks?.();
    this.restoreTicks = undefined;
    if (cause) this.isNew = false;
    const { activeElement, body } = document;
    if (activeElement !== body) this.enter(activeElement);
    else if (this.current) this.leave(this.current);
    if (cause) this.decide(cause);
    else this.showBefore();
    for (const k of this.records) k.choice = undefined;
    if (!changed) return;
    this.isNear = true;
    const menus = this.focus.changed();
    // After an error, the menu stays open, because it can have the message in it.
    if (cause?.ended?.some(({ result }) => result === "refused")) return;
    this.open.start();
    this.open.close(menus);
    this.open.end();
  }

  /** A failed update can have written a value already. The next one decides, so it must not look like the text of a script. */
  private showBefore(): void {
    for (const k of this.records) {
      if (k.group && !this.findGroup(k)) continue;
      if (!k.field.waiting && !k.field.part) showValue(k, k.field.shown, k.choice);
    }
  }

  /** Whether the next update has something to write that an update before it held back. */
  get owes(): boolean {
    if (this.keeps) return true;
    for (const { waiting } of this.records) if (waiting) return true;
    return false;
  }

  /** An update compares the page now. */
  compares(): void {
    this.keeps = false;
  }

  leaving(root: Element): void {
    this.restoreTicks ??= rememberTicks(root);
    this.focus.leaving();
  }

  typed(): readonly Element[] {
    if (this.isByUser) return [];
    return [...this.records].filter(({ field }) => (field.edit && !field.edit.made) || field.open.length > 0).map(({ el }) => el);
  }

  recordOf(row: Element, coming: readonly Element[]): Element | undefined {
    const { value: id } = idIn(row) ?? {};
    // A row without an id is new, so the page itself must have sent a text that the new row shows.
    for (const text of id ? [id] : this.sentIn(row)) {
      const record = rowsBy(id ? "id" : "text", coming).get(text);
      if (record !== undefined) return record ?? undefined;
    }
    // The app stored a different text. Only the answer to the save itself can say then which row is the record.
    const isAnswer = id === "" && textsIn(row).some((el) => this.kept.get(el)?.field.open.some(({ n }) => n === this.answered));
    if (!isAnswer) return undefined;
    const known = new Set(Array.from(elementsIn(parentElementOf(row)!), (el) => idIn(el)?.value || undefined).concat(undefined));
    const records = coming.filter((to) => !known.has(idIn(to)?.value || undefined));
    return records.length === 1 ? records[0] : undefined;
  }

  isOther(row: Element, to: Element): boolean {
    const [id, next] = [idIn(row), idIn(to)];
    return !!id?.value && id.isOwn && !!next && next.value !== id.value;
  }

  wasSent(row: Element): boolean {
    return this.sentIn(row).length > 0;
  }

  /** The texts in the row that automatic saves sent, the last one first. */
  private sentIn(row: Element): string[] {
    return textsIn(row).flatMap((el) => {
      const field = this.kept.get(el)?.field;
      const { accepted, read } = field?.edit ?? {};
      const saves = field ? [accepted, read, ...field.lost, ...field.open].filter((save) => save?.automatic && save.value) : [];
      return saves.map((save) => textOf(el, save!.value)).reverse();
    });
  }

  update(live: Element, to: Element, write: () => void): void {
    const el = live as ControlElement;
    const kind = kindOf(live);
    if (!kind && !(live instanceof HTMLInputElement)) return this.open.update(live, to, write, this.isFirst);
    if (this.groups.length && (kind === "radio" || kindOf(to) === "radio") && !isEqual(live, to)) this.sawRadio(getAttribute(live, "name"), getAttribute(to, "name"));
    if (!kind || kindOf(to) !== kind) return this.becomes(el, kind, write);
    const isInUse = el === this.current && TYPED.has(kind);
    const known = this.kept.get(el) ?? (isInUse && !isEqual(el, to) ? this.keepAsShown(el, kind) : undefined);
    if (known) {
      if (known.field.part || this.isTyping(el)) holdBack(known, to, VALUES);
      if (isInUse) holdBack(known, to, LOCKS);
      else forgetWaiting(known, LOCKS); // `to` has them
      // Up to the first letter, the browser takes a new attribute as the text, and the caret goes to the start.
      if (isInUse && kind === "text" && !hasOwnText(el as HTMLInputElement)) (el as HTMLInputElement).value = (el as HTMLInputElement).value;
      write();
    } else if (kind === "file" && this.keepsFiles) {
      write(); // a new attribute must not take the file
    } else if (kind === "text" || kind === "file") {
      writeWithValue(el as HTMLInputElement, to as HTMLInputElement, write);
    } else if (kind === "one" || kind === "many") {
      writeWithChoice({ el, kind }, to, write);
    } else {
      const wasTicked = (el as HTMLInputElement).defaultChecked;
      if (wasTicked) this.ticked.add(el);
      write();
      if ((el as HTMLInputElement).defaultChecked !== wasTicked) tick(el as HTMLInputElement, !wasTicked);
    }
  }

  /**
   * A script or the user changed the field that the user is in, for example its height, or
   * the type of a password. This stays, and only what the server changed comes in the page.
   * Writes on `to` what stays. True if it wrote something.
   */
  keepAttributes(live: Element, to: Element): boolean {
    const kind = live === this.current ? kindOf(live) : undefined;
    if (!kind || !TYPED.has(kind)) return false;
    const now = attributeMap(live);
    const wanted = attributeMap(to);
    const other = [...new Set([...now.keys(), ...wanted.keys()])].filter((name) => !VALUES.includes(name) && now.get(name) !== wanted.get(name));
    let stays = new Map<string, string | null>();
    if (other.length) {
      const served = this.served?.el === live ? this.served.attributes : this.findServed(live);
      if (served) stays = new Map(other.filter((name) => served.get(name) === wanted.get(name)).map((name) => [name, now.get(name) ?? null]));
    }
    this.served = { el: live, attributes: wanted };
    setAttributes(to, stays);
    if (stays.size > 0) this.keeps = true;
    return stays.size > 0;
  }

  /** The user can be in the field for the first time, so nobody noted what the server gave it. */
  private findServed(live: Element): Map<string, string> | undefined {
    const page = this.host.served();
    if (!page || !this.wrapper) return undefined;
    const like = (root: Element): Element[] => {
      const found = fieldsLike(root, live);
      return found.length ? found : Array.from(findAll(root, "input,textarea,select"));
    };
    const [here, there] = [like(this.wrapper), like(page)];
    const served = here.length === there.length ? there[here.indexOf(live)] : undefined;
    return served && attributeMap(served);
  }

  /** The element becomes a control of a different kind, and shows what the server says. */
  private becomes(el: ControlElement, kind: Kind | undefined, write: () => void): void {
    if (kind === "text") el.value = ""; // or the browser puts the text of the user in the attribute
    const known = this.kept.get(el);
    if (known && kind !== "radio") this.drop(known);
    write();
    const now = kindOf(el);
    if (now === "radio" || now === "tick") tick(el as HTMLInputElement, (el as HTMLInputElement).defaultChecked);
    else if (now) showValue({ el, kind: now }, serverValue({ el, kind: now }));
  }

  /** A new element is in the page. */
  added(el: Element): void {
    this.focus.added(el);
    if (!this.groups.length) return;
    for (const radio of findFrom(el, 'input[type="radio" i]')) this.sawRadio(getAttribute(radio, "name"));
  }

  private sawRadio(...names: (string | null)[]): void {
    for (const k of this.groups) if (names.includes((k.el as HTMLInputElement).name)) k.isOldGroup = true;
  }

  /** The rule looks at each field. The page has the new attributes. */
  decide({ from, ended, held, reset, unseen, read }: Cause): void {
    const again = new Set(reset?.length ? this.named(reset, from) : undefined);
    for (const k of unseen ? again : this.records) {
      if (k.group && !this.findGroup(k)) continue;
      const { waiting, part, shown } = k.field;
      if (!waiting && !part && !showValue(k, shown, k.choice)) {
        // The choice of the user is not there any more.
        this.drop(k);
        showValue(k, serverValue(k));
        continue;
      }
      if (k.kind === "one" && !waiting) k.field = rule.firstChoiceIs(k.field, shownValue(k));
      const value = unseen ? undefined : serverValue(k, k.waiting);
      const focused = k.el === this.current;
      // Not when the user leaves the field: the click on a button that sends it comes after that.
      if (!focused) this.writeWaiting(k, LOCKS);
      const isRead = read?.includes(k.el.name);
      const update: rule.Update = { from, ended, held, value, read: isRead, reset: again.has(k), focused, isNear: k.el === this.last && this.isNear, noCaret: focused && NO_CARET.has(k.el.type) };
      const isOther = rule.isOther(k.field, update);
      for (const el of k.group ?? [k.el]) this.others.set(el, isOther);
      this.carryOut(k, rule.update(k.field, update, this.host.ruleOf?.(k.el)));
    }
  }

  /** Finds the buttons of a group again, if an update changed one. False if none is left. */
  private findGroup(k: Kept): boolean {
    const el = k.el as HTMLInputElement;
    if (!k.isOldGroup && el.form === k.form && k.group!.every((radio) => isInGroup(radio, el))) return true;
    const left = k.group!.filter((radio) => isInGroup(radio, radio));
    const first = left.find((radio) => radio.form === k.form) ?? left[0];
    if (!first) {
      this.drop(k);
      return false;
    }
    for (const radio of k.group!) this.kept.delete(radio);
    k.el = first;
    k.form = first.form;
    k.group = groupOf(first);
    k.isOldGroup = false;
    for (const radio of k.group) this.kept.set(radio, k);
    return true;
  }

  /** `data` is what the message has. `form`: the message has all fields of it. */
  saveStarts(action: rule.Action, data: Readonly<Record<string, unknown>>, origin?: Partial<Origin>): void {
    const { element, event, by } = origin ?? {};
    this.saves.set(action.n, { data, element });
    const form = element instanceof HTMLFormElement ? element : event === "click" && get(element as HTMLButtonElement, "type") === "submit" ? get(element as HTMLButtonElement, "form") ?? null : null;
    if (!action.automatic) this.focus.sends(form, [element, by].filter((el) => !!el), (el) => this.open.around(el));
    const clicked = event === "click" && element ? this.clicked(element) : undefined;
    this.look(clicked);
    if (clicked) this.carryOut(clicked, rule.saveStarts(clicked.field, action, shownValue(clicked), true));
    if (OWN_EVENTS.has(event!)) this.isSaved(element!);
    for (const k of this.records) {
      if (k === clicked) continue;
      const { el, field } = k;
      const isOwn = k === this.kept.get(element!) && OWN_EVENTS.has(event!);
      const inForm = element instanceof HTMLFormElement && el.form === element;
      if (element && !isOwn && !inForm) continue;
      // A checkbox sends "on" for both states. A select with more than one choice sends only one of them.
      // An act that waited can have the text of before an update, so a text counts as its data says.
      const value = isOwn && k.kind !== "many" && k.kind !== "text" ? field.shown : sentChoice(k, sentValue(el, data, field.shown, inForm));
      // A script of the page can use the name of the field for something else.
      if (value === undefined || (!element && !rule.sameValue(value, field.shown))) continue;
      this.carryOut(k, rule.saveStarts(field, action, value));
    }
  }

  /** The checkbox or the radio button of a click. It changed, and its input event comes later. */
  private clicked(el: Element): Kept | undefined {
    const kind = this.wrapper && contains(this.wrapper, el) ? kindOf(el) : undefined;
    if (kind !== "tick" && kind !== "radio") return undefined;
    const k = this.kept.get(el) ?? this.keep(el as ControlElement, kind);
    const isWritten = this.host.writesTicks(k.el.name) || (k.group ?? [k.el]).some((e) => (e as HTMLInputElement).defaultChecked || this.ticked.has(e));
    k.field = { ...k.field, isUnknown: !isWritten };
    return k;
  }

  /** A field can send its text again when it holds nothing of the user any more. */
  private isSaved(el: Element): void {
    const kind = this.wrapper && contains(this.wrapper, el) ? kindOf(el) : undefined;
    if (kind && kind !== "file" && !this.kept.has(el)) this.keepAsShown(el as ControlElement, kind);
  }

  saveEnds(end: ActionEnd): void {
    this.saves.delete(end.n);
    for (const k of this.records) this.carryOut(k, rule.saveEnds(k.field, end, k.el === this.current));
  }

  /** Did the last update bring a value of a different person or record? Undefined for a field that the user did not change. */
  hasOtherValue = (el: Element): boolean | undefined => this.others.get(el);

  /** A new change of the page starts. */
  forgetOtherValues(): void {
    this.others.clear();
  }

  /** The server does not have the text of the field, and nobody else changed it there. */
  canRepeat(el: Element): boolean {
    this.look();
    const field = this.kept.get(el)?.field;
    return !!field && rule.canRepeat(field);
  }

  /** The user sent the field with a later action, for example the submit after a save of the draft. */
  isInLaterAction(el: Element, n: number): boolean {
    const field = this.kept.get(el)?.field;
    return !!field && rule.isInLaterAction(field, n);
  }

  /** The user changed the field after action n started. */
  isNewer(el: Element, n: number): boolean {
    this.look();
    if ((this.chosen.get(el) ?? -1) >= n) return true;
    const field = this.kept.get(el)?.field;
    return !!field?.edit && !field.edit.made && field.edit.after >= n;
  }

  private readonly listeners = new Map<string, (e: Event) => void>([
    ["input", (e) => this.edited(e)],
    ["change", (e) => this.edited(e)],
    ["reset", (e) => this.wasReset(e)],
    ["keyup", (e) => this.typedPart(e as KeyboardEvent)],
    ["compositionstart", (e) => this.on(e, (k) => rule.compositionStarts(k.field))],
    ["compositionend", (e) => this.composed(e)],
    ["focus", (e) => this.enter(e.target)],
    ["blur", (e) => this.leave(e.target)],
    ["pointerdown", () => (this.isNear = false)],
    ["keydown", () => (this.isNear = false)],
  ]);

  private edited(e: Event): void {
    this.on(e, (k) => {
      k.reset = undefined;
      return rule.userEdits(k.field, shownValue(k), this.host.newest(), isPart(k.el));
    });
  }

  /** The browser takes the value of the attributes after this event. */
  private wasReset(e: Event): void {
    if (!e.isTrusted) return; // the client itself says which fields go back
    for (const k of this.records) {
      if (k.el.form !== e.target) continue;
      this.writeWaiting(k, VALUES);
      k.reset = e;
    }
  }

  /** Shows the value of the server again, as the reset of a form does. */
  reset(el: Element): void {
    const k = this.kept.get(el);
    if (k) this.writeWaiting(k, VALUES);
    resetControl(el);
    if (k) this.carryOut(k, rule.pageShows(k.field, shownValue(k)));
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
    const kind = target instanceof Element && this.wrapper && contains(this.wrapper, target) ? kindOf(target) : undefined;
    if (kind === "file") this.chosen.set(target as Element, this.host.newest());
    if (!kind || kind === "file") return;
    const k = this.kept.get(target as Element) ?? this.keep(target as ControlElement, kind);
    this.carryOut(k, decide(k));
  }

  private enter(target: EventTarget | null): void {
    const { current: before } = this;
    if (this.changing || !(target instanceof Element) || target === before) return;
    const isField = this.wrapper && contains(this.wrapper, target) && kindOf(target);
    this.current = isField ? (target as ControlElement) : undefined;
    if (isField && !NO_TEXT.has(isField)) this.last = this.current;
    this.served = undefined;
    if (before) this.left(before);
  }

  /** A change of the window or of the tab sends `blur` too, and an update that locks or hides the field. */
  private leave(target: EventTarget | null): void {
    const { current } = this;
    if (this.changing || !current || target !== current) return;
    if (document.activeElement === current || !canHaveFocus(current)) return;
    this.current = undefined;
    this.left(current);
  }

  /** After the first letter of a year, the browser gives a full date, for example of the year 2. */
  private isTyping(el: ControlElement): boolean {
    return el === this.current && CLOCKS.has(el.type);
  }

  private left(el: ControlElement): void {
    const k = this.kept.get(el) ?? (isPart(el) ? this.keep(el, "text") : undefined);
    if (!k) return;
    this.lookAt(k);
    this.carryOut(k, rule.userLeaves(k.field));
  }

  private keep(el: ControlElement, kind: Kind): Kept {
    const group = kind === "radio" ? groupOf(el as HTMLInputElement) : undefined;
    const known = group?.map((radio) => this.kept.get(radio)).find((k) => k);
    if (known) {
      known.isOldGroup = true;
      this.findGroup(known);
      return known;
    }
    const field = rule.newField(serverValue({ el, kind, group }), NO_TEXT.has(kind));
    const k: Kept = { el, kind, group, form: el.form, field };
    k.field = { ...field, open: [...this.savesOf(k)] };
    this.records.add(k);
    for (const member of group ?? [el]) this.kept.set(member, k);
    return k;
  }

  /** The open saves of a form have the value of the server for a field that the user did not change. */
  private *savesOf(k: Kept): Iterable<{ n: number; value: rule.Value }> {
    if (k.kind === "file") return;
    for (const [n, { data, element }] of this.saves) {
      const inForm = element instanceof HTMLFormElement && k.el.form === element;
      const value = inForm ? sentChoice(k, sentValue(k.el, data, k.field.shown, true)) : undefined;
      if (value !== undefined) yield { n, value };
    }
  }

  private drop(k: Kept): void {
    this.records.delete(k);
    for (const el of k.group ?? [k.el]) if (this.kept.get(el) === k) this.kept.delete(el);
  }

  /** Without an edit. A script can set a text too, and it stays until the server changes its value. */
  private keepAsShown(el: ControlElement, kind: Kind): Kept {
    const k = this.keep(el, kind);
    k.field = { ...k.field, shown: shownValue(k) };
    return k;
  }

  /** Finds what changed without an event: a script or a reset, and a part of a date. */
  private look(except?: Kept): void {
    const { current } = this;
    if (current && !isInPage(current)) this.current = undefined;
    else if (current && isPart(current) && !this.kept.has(current)) this.keep(current, "text");
    for (const k of this.records) {
      if (k === except || (k.group && !this.findGroup(k))) continue;
      if (isInPage(k.el) && kindOf(k.el) === k.kind) this.lookAt(k);
      else this.drop(k);
    }
  }

  private lookAt(k: Kept): void {
    const { edit, shown } = k.field;
    const now = shownValue(k);
    const isReset = k.reset && !k.reset.defaultPrevented;
    k.reset = undefined;
    // The first option of a select counts as no choice when its mark went, but the user can have chosen it.
    const isSame = now === null && !!edit && !isReset && k.kind === "one" && k.el.value === shown;
    const { field } = rule.pageShows(k.field, isSame ? shown : now);
    this.carryOut(k, rule.lookAtPart(field, isPart(k.el), this.host.newest()));
  }

  /** The attributes with these names that waited come in the page. True if there was one. */
  private writeWaiting(k: Kept, names: readonly string[]): boolean {
    const now = forgetWaiting(k, names);
    setAttributes(k.el, now);
    return now.size > 0;
  }

  private carryOut(k: Kept, { field, write, hold }: rule.Decision): void {
    k.field = field;
    if (k.waiting && !hold.length && (write !== undefined || !this.isTyping(k.el))) {
      if (this.writeWaiting(k, VALUES) && write === undefined) showValue(k, field.shown);
    }
    if (write !== undefined) {
      if (k.kind === "tick") tick(k.el as HTMLInputElement, write as boolean);
      else showValue(k, write);
      for (const el of k.group ?? [k.el]) this.host.wrote(el);
    }
    if (rule.isIdle(field) && !k.waiting) this.drop(k);
  }

  /** What the user typed before the script was loaded, and what the browser put back. */
  private findEdits(wrapper: Element): void {
    for (const el of findAll<ControlElement>(wrapper, "input,textarea,select")) {
      const kind = kindOf(el);
      if (!kind || kind === "file" || this.kept.has(el)) continue;
      if (kind === "text" && el.value === (el as HTMLInputElement).defaultValue && !isPart(el)) continue;
      if (kind === "radio" && (el as HTMLInputElement).checked === (el as HTMLInputElement).defaultChecked) continue;
      const k = this.keep(el, kind);
      this.carryOut(k, rule.userEdits(k.field, shownValue(k), this.host.newest(), isPart(el)));
    }
  }

  /**
   * The fields with a name of ctx.ResetField. They show what they show now, also without an
   * edit. A <details>, a dialog and a popover go back at once.
   */
  private *named(names: readonly string[], from: rule.Update["from"]): Iterable<Kept> {
    const unknown = new Set(names.filter(Boolean));
    const wanted = new Set(unknown);
    this.open.start();
    for (const el of wanted.size && this.wrapper ? findAll(this.wrapper, "[id],[name]") : []) {
      const found = [getAttribute(el, "id")!, getAttribute(el, "name")!].filter((name) => wanted.has(name));
      if (!found.length) continue;
      const kind = kindOf(el);
      if (!kind && !this.open.reset(el)) continue;
      found.forEach((name) => unknown.delete(name));
      const isLater = kind === "file" && typeof from === "object" && this.isNewer(el, from.n);
      if (kind && !isLater) yield this.kept.get(el) ?? this.keepAsShown(el as ControlElement, kind);
    }
    this.open.end();
    unknown.forEach((name) => this.host.unknownName(name));
  }
}

/** The user typed only a part of a date, a time or a number. The browser gives no text for it. */
const isPart = (el: ControlElement): boolean => el.validity.badInput;
/** The value is not all that the field shows, for example "1" for "1." while the user types "1.5". */
const SHOWS_MORE = new Set(["number", "email", "url"]);
/**
 * The text does not come from the attribute any more, so a new attribute does not change it.
 * Only a copy tells this: it takes over the text, and also where the text comes from.
 */
function hasOwnText(el: HTMLInputElement): boolean {
  if (el.validity.badInput) return true;
  if (!SHOWS_MORE.has(el.type)) return false;
  const copy = el.cloneNode() as HTMLInputElement;
  copy.defaultValue += "1";
  return copy.value === el.value;
}

/** Takes the attributes with these names out of those that wait. */
function forgetWaiting(k: Kept, names: readonly string[]): Map<string, string | null> {
  const now = new Map([...(k.waiting ?? [])].filter(([name]) => names.includes(name)));
  if (!now.size) return now;
  now.forEach((_, name) => k.waiting!.delete(name));
  holdAttributes(k.el, k.waiting!.keys());
  if (!k.waiting!.size) k.waiting = undefined;
  return now;
}

const attributeMap = (el: Element): Map<string, string> => new Map(Array.from(attributesOf(el), ({ name, value }) => [name, value]));

/** Leaves these attributes as they are until the user is ready. */
function holdBack(k: Kept, to: Element, names: readonly string[]): void {
  k.waiting ??= new Map();
  const back = new Map<string, string | null>();
  for (const name of names) {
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
  if (!k.waiting.size) k.waiting = undefined;
}

/** A field without anything of the user takes a changed value, and keeps one that a script set. */
function writeWithValue(el: HTMLInputElement, to: HTMLInputElement, write: () => void): void {
  if (isEqual(el, to)) return write();
  const isSame = el.type !== "file" && (el.defaultValue === to.defaultValue || serverValue({ el, kind: "text" }) === to.value);
  const value = isSame ? el.value : to.value;
  // In Chrome, this puts the caret at the end. A new text in the element leaves it at the start.
  if (el instanceof HTMLTextAreaElement && el.value !== value) el.value = value;
  try {
    write();
  } finally {
    if (el.value !== value) el.value = value;
  }
}

/**
 * A select without a choice of the user shows the marks of the server. A choice that a
 * script made, or the browser without a mark, stays until a mark changes. The browser
 * changes the choice itself when an option comes or goes.
 */
function writeWithChoice(select: Control, to: Element, write: () => void): void {
  if (isEqual(select.el, to)) return write();
  const before = serverValue(select);
  const shown = shownValue(select);
  const choice = choiceOf(select);
  try {
    write();
  } finally {
    const now = serverValue(select);
    // Two options can have the same value, so an equal value can be a different mark.
    const showsMarks = before !== null && rule.sameValue(shown, before);
    const stays = !showsMarks && rule.sameValue(before, now);
    if (!stays || !showValue(select, shown, choice)) showValue(select, now);
  }
}

function tick(el: HTMLInputElement, checked: boolean): void {
  el.checked = checked;
  el.indeterminate = false;
}

/** What a message says about a select, in the form of its value. An empty text can be no choice. */
function sentChoice({ el, kind, field }: Kept, value: rule.Value | undefined): rule.Value | undefined {
  if (kind === "many" && value) {
    const sent = [...(value as string[])].sort();
    return !(field.shown as string[]).length && sent.join() === "" ? [] : sent;
  }
  return kind === "one" && field.shown === null && value === el.value ? null : value;
}

/** Without a sign of a user, a different value comes from the browser itself. */
function canHaveEdits(): boolean {
  const [entry] = performance.getEntriesByType?.("navigation") ?? [];
  const { type } = (entry ?? {}) as Partial<PerformanceNavigationTiming>;
  return navigator.userActivation?.hasBeenActive !== false || type === "back_forward" || type === "reload";
}
