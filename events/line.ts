import type { Act, Page } from "./act";
import { chosenIn, nameOf, shownBy } from "./collect";
import { formOf, isSubmit } from "./forms";
import { isSameList, type Typed } from "./typed";
import { get, isInPage } from "../utils/read-node";

/** An act on its way to `send`. */
export interface Held {
  act: Omit<Act, "id" | "data">;
  /** With "window:" before it, if the element listens to the window. */
  type: string;
  /** The values of an earlier time, if the page does not show them any more. Else it goes with what the page shows then. */
  data?: Act["data"];
  /** A part of the values that stays as it is: of the element that the user pressed, and the signs of private values. */
  own: Act["data"];
  /** Reads the values of now, with those of `own`. */
  read(): Act["data"];
  /** The fields in its values that the user changed. */
  fields(): Element[];
  /** The saves that wait go out before it. */
  flushes?: boolean;
  /** The saves in the line that came after it. */
  after?: Held[];
  /** It waited, so the browser needs a new submit if `send` refuses it. */
  isLate?: boolean;
  /** The dialog that its form closes. */
  dialog?: Element;
  /** Called when it went out. */
  went?(): void;
}

/** An act before an update. */
interface Before {
  held: Held;
  data: Act["data"];
  fields: { field: Element; shown: string; chosen: HTMLOptionElement[]; isUnsent: boolean }[];
}

interface Waiting {
  held: Held;
  wait: number;
  timer: ReturnType<typeof setTimeout>;
}

/** The text of the user is in it, so it goes out before the page can show something else. */
const isSave = ({ act }: Held): boolean => act.automatic || !!act.field || act.event === "submit";

/**
 * Whose act it is. Two text fields under one element with `lvt-on:input` have one each. The data
 * of a form has all its fields, and radio buttons are one choice.
 */
const sourceOf = ({ field, element }: Held["act"]): Element =>
  !field || element instanceof HTMLFormElement || get(field as HTMLInputElement, "type") === "radio" ? element : field;

const isSame = (a: Held, b: Held): boolean =>
  a.type === b.type && a.act.action === b.act.action && (sourceOf(a.act) === sourceOf(b.act) || isOneList(a.act, b.act));

/** Each tick in a list sends the full list, but not a checkbox with an action of its own. */
const isOneList = (a: Held["act"], b: Held["act"]): boolean =>
  !!a.field && !!b.field && isSameList(a.field, b.field) && (a.element === b.element || (a.element === a.field && a.automatic && b.automatic));

const isEqual = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `redact` left a sign in the place of a value. */
const isPrivate = (value: unknown): boolean => !!(value as { redacted?: boolean })?.redacted;

function attempt<T>(run: () => T, other: T): T {
  try {
    return run();
  } catch (error) {
    console.error("LiveTemplate: could not read the values of an action that waits:", error);
    return other;
  }
}

/** All acts that wait for a pause, in the sequence of their last events. */
export class Line {
  private line: Waiting[] = [];
  private isHolding = false;

  /** `go` is false if the browser takes the act. */
  constructor(
    private readonly go: (held: Held) => boolean,
    private readonly typed: Typed,
    private readonly page: Pick<Page, "isOther">,
    private readonly holding: (on: boolean) => void
  ) {}

  /** An act takes the place of an earlier one with the same action from the same field. */
  replace(held: Held): void {
    // The page does not show the text of such an act any more.
    this.remove((other) => isSame(other, held)).forEach((earlier) => earlier.held.data && this.go({ ...earlier.held, flushes: false }));
  }

  add(held: Held, wait: number): true {
    this.replace(held);
    const waiting: Waiting = { held: { ...held, data: undefined, isLate: true }, wait, timer: setTimeout(() => this.isDue(waiting), wait) };
    this.line.push(waiting);
    this.tell();
    return true;
  }

  /** The user types on in a field whose save with Change() waits. The save is still the right one, so only its pause starts again. */
  again(field: Element): boolean {
    const i = this.line.findIndex(({ held }) => held.type === "Change()" && held.act.field === field);
    const waiting = this.line[i];
    if (!waiting || waiting.held.data) return false;
    clearTimeout(waiting.timer);
    waiting.timer = setTimeout(() => this.isDue(waiting), waiting.wait);
    this.line.push(...this.line.splice(i, 1));
    return true;
  }

  /**
   * Sends the saves that wait. `by` is the act that goes next. The result has the saves that are
   * not necessary, because `by` has all their values.
   */
  flush(by?: Held): Held[] {
    const covered: Held[] = [];
    for (const { held } of this.line) {
      const isCovered = !!by && covers(by, held);
      // The input and the change of a field are about one thing that the user did, so the save keeps its pause.
      const isOfNext = by?.act.event === "change" && held.act.field === by.act.field;
      if (!isSave(held) || isOfNext || (by?.after?.includes(held) && !isCovered)) continue;
      if (!this.remove((other) => other === held).length) continue; // it went with a save before it
      if (isCovered) covered.push(held);
      else this.go({ ...held, flushes: isSubmit(held.act), after: this.line.map((other) => other.held) });
    }
    this.tell();
    return covered;
  }

  /** The field shows the value of the server now, so its save has nothing to do. What the user asked for still goes. */
  forget(field: Element): void {
    this.remove(({ act, fields }) => {
      const all = act.automatic || act.event === "change" ? fields() : [];
      return all.includes(field) && !all.some((other) => other !== field && this.typed.isUnsent(other));
    });
    this.typed.sent([field]);
    this.tell();
  }

  /**
   * `run` shows something of the server. An act that waits reads its values when it goes, so it
   * also gets a new id of its record. It keeps the ones from before if the page does not show its
   * text or its record any more. After an answer, a form shows its first values again, and
   * `isReset` says it.
   */
  update(run: () => void, isReset = false): void {
    // An error of one act stops neither the update nor the other acts.
    const all = this.line.flatMap(({ held }) =>
      attempt((): Before[] => {
        const fields = held.fields().map((field) => ({ field, shown: shownBy(field), chosen: chosenIn(field), isUnsent: this.typed.isUnsent(field) }));
        return [{ held, data: held.data ?? held.read(), fields }]; // also what a script adds in `formdata`
      }, [])
    );
    try {
      run();
    } finally {
      all.forEach((before) => attempt(() => this.keep(before, isReset), undefined));
    }
  }

  private keep({ held, data, fields }: Before, isReset: boolean): void {
    // If something fails, the values from before are the safe ones.
    const wasKept = held.data;
    held.data = data;
    // A field stays private, also if the update takes the mark away.
    Object.keys(data).forEach((name) => isPrivate(data[name]) && (held.own[name] = data[name]));
    // A row with a different `data-key` is a new element.
    if (!isInPage(held.act.element)) return;
    const now = held.read();
    if (!wasKept && !this.isGone({ held, data, fields }, now, isReset)) return void (held.data = undefined);
    Object.keys(now).forEach((name) => isPrivate(now[name]) && (data[name] = now[name]));
  }

  /** Did the update take the text of the user or the record of the act away? */
  private isGone({ held: { act }, data, fields }: Before, now: Act["data"], isReset: boolean): boolean {
    const all = fields.map((before) => ({ ...before, isOther: isReset ? undefined : this.page.isOther?.(before.field) }));
    const isTextGone = all.some(({ field, shown, chosen, isUnsent, isOther }) => {
      if (isOther === false || (field !== act.field && !isUnsent)) return false;
      if (isInPage(field)) return shownBy(field) !== shown && !(chosen.length && chosen.every((option) => chosenIn(field).includes(option)));
      // The update can put a new element with the same text in the form.
      return !(act.element instanceof HTMLFormElement && isEqual(now[nameOf(field)], data[nameOf(field)]));
    });
    if (isTextGone) return true;
    // The page can keep the text of the user in the field of a different record. Then more than this field is different.
    const names = new Set(fields.map(({ field }) => nameOf(field)));
    return all.some(({ isOther }) => isOther) && Object.keys({ ...data, ...now }).some((name) => !names.has(name) && !isEqual(now[name], data[name]));
  }

  clear(): void {
    this.remove(() => true);
    this.tell();
  }

  private isDue(waiting: Waiting): void {
    const after = this.line.slice(this.line.indexOf(waiting) + 1).map(({ held }) => held);
    const { held } = waiting;
    this.remove((other) => other === held);
    this.tell();
    // A different field can still wait for the end of its typing.
    this.go({ ...held, after, flushes: held.flushes && !held.act.field });
  }

  private remove(fits: (held: Held) => boolean): Waiting[] {
    const gone = this.line.filter((waiting) => fits(waiting.held));
    this.line = this.line.filter((waiting) => !gone.includes(waiting));
    gone.forEach(({ timer }) => clearTimeout(timer));
    return gone;
  }

  private tell(): void {
    const on = this.line.some(({ held }) => isSave(held));
    if (on !== this.isHolding) this.holding((this.isHolding = on));
  }
}

/**
 * Does the next act send all that the user typed or chose for the save? It must be the submit of
 * its form, or an act of the same element. A form saves all its fields, and another element only one.
 */
function covers(next: Held, save: Held): boolean {
  const { element, field, automatic } = save.act;
  const isNear = next.act.element === element || (isSubmit(next.act) && !!field && formOf(field) === next.act.element);
  if (!automatic || !isNear || save.data || !next.data) return false;
  // Both read all fields of the form now. A second read can have an effect in the page (`formdata`).
  if (isSubmit(next.act) && next.act.element === element) return true;
  const data = save.read();
  const names = element instanceof HTMLFormElement || !field ? Object.keys(data) : [nameOf(field)];
  return names.length > 0 && names.every((name) => isEqual(data[name], next.data![name]));
}
