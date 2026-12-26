import type { Act } from "./act";
import { keyAround } from "./forms";

/** An act that waits, with the data from its event. */
export interface Held {
  act: Omit<Act, "id">;
  /** After it goes out, the next one of the same field waits so many ms. */
  throttle?: number;
  /** The saves that wait go out before it. */
  flushes: boolean;
  /** The name of the value of the user in the data. The others can say which record it is. */
  valueName?: string;
  /** This field saves itself beside the act, and its save keeps its pause. */
  leaves?: Element;
  /** The dialog that its form closes. */
  dialog?: HTMLDialogElement;
  /** The browser still needs the button for the form, so it is locked after that. */
  locksLate?: boolean;
  /** It waited for a pause. */
  isLate?: boolean;
  /** The same act with the values of now. */
  again(): Held;
}

interface Waiting {
  held: Held;
  timer: ReturnType<typeof setTimeout>;
}

/** Whose act it is: two fields under one element with `lvt-on:input` have one each. */
const sourceOf = ({ field, element }: Held["act"]): Element => field ?? element;

/** The text of the user is in it, so it goes out before the page can show something else. */
const isSave = ({ field, event }: Held["act"]): boolean => field !== undefined || event === "submit";

/** All acts that wait for a pause, in the sequence of their last events. */
export class Hold {
  private line: Waiting[] = [];
  /** For each field and action, the time when the next act can go. */
  private readonly closed = new WeakMap<Element, Map<string, number>>();
  /** For each field and action, the automatic save that went out last. */
  private readonly saved = new WeakMap<Element, Map<string, Held>>();
  private isHolding = false;

  constructor(
    private readonly go: (held: Held) => void,
    private readonly holding: (on: boolean) => void = () => {}
  ) {}

  /**
   * It takes the place of an earlier act with the same action from the same field. If the field
   * showed a different record then, both go.
   */
  add(held: Held, wait: number): void {
    for (const earlier of this.remove(({ act }) => isSame(act, held.act))) {
      if (isSave(earlier.act) && !isOneRecord(earlier, held)) this.go({ ...earlier, flushes: false });
    }
    held.isLate = true;
    const waiting: Waiting = { held, timer: setTimeout(() => this.isDue(waiting), wait) };
    this.line.push(waiting);
    this.tell();
  }

  /**
   * Sends the saves that wait. `by` is the act that goes next. A save whose value it has is not
   * necessary, so it is in the result.
   */
  flush(by?: Held): Held[] {
    const goes = ({ act }: Held) => isSave(act) && !(by?.leaves && by.leaves === act.field);
    const saves = this.remove(goes).map((held) => ({ ...held, flushes: false }));
    this.tell();
    const covered = saves.filter((held) => by && hasValueOf(by, held));
    saves.filter((held) => !covered.includes(held)).forEach(this.go);
    return covered;
  }

  /** The field shows the value of the server now, so there is nothing to save. */
  forget(field: Element): void {
    this.remove(({ act }) => act.field === field);
    this.saved.delete(field);
    this.tell();
  }

  /** After a reset of the form. A text that waits is gone, and the value of now goes in the place of one that went out. */
  reset(fields: Element[]): void {
    const lasts = fields.flatMap((field) => Array.from(this.saved.get(field)?.values() ?? []));
    fields.forEach((field) => this.forget(field));
    const news: Held[] = [];
    for (const last of lasts) {
      const now = last.again();
      if (!isEqual(now.act.data, last.act.data) && !news.some((other) => isCopy(other.act, now.act))) news.push(now);
    }
    news.forEach((held) => this.go({ ...held, flushes: false }));
  }

  /** The user answered No to the same act. */
  drop(act: Pick<Act, "element" | "action">): void {
    this.remove((other) => other.act.element === act.element && other.act.action === act.action);
    this.tell();
  }

  /** A key went up. With a throttle, it left a last action for later, which must not go out after the one for keyup. */
  dropKeydown(elements: Iterable<Element>): void {
    const all = Array.from(elements);
    this.remove(({ act, throttle }) => !!throttle && act.event === "keydown" && all.includes(act.element));
  }

  /** The time until the next act of this field or element can go, or 0. An open window.confirm() stops timers, but not the clock. */
  rest(source: Element, action: string): number {
    const until = this.closed.get(source)?.get(action) ?? 0;
    return Math.max(0, until - performance.now());
  }

  /** It went out. */
  went(held: Held): void {
    const { act, throttle } = held;
    if (act.automatic && act.field) {
      if (!this.saved.has(act.field)) this.saved.set(act.field, new Map());
      this.saved.get(act.field)!.set(act.action, held);
    }
    if (throttle) this.close(act, throttle);
  }

  private close(act: Held["act"], ms: number): void {
    const source = sourceOf(act);
    if (!this.closed.has(source)) this.closed.set(source, new Map());
    this.closed.get(source)!.set(act.action, performance.now() + ms);
  }

  clear(): void {
    this.remove(() => true);
    this.tell();
  }

  private isDue(waiting: Waiting): void {
    this.remove((held) => held === waiting.held);
    this.tell();
    // An other field can still wait for the end of its typing.
    this.go(waiting.held.act.field ? { ...waiting.held, flushes: false } : waiting.held);
  }

  private remove(fits: (held: Held) => boolean): Held[] {
    const gone = this.line.filter(({ held }) => fits(held));
    this.line = this.line.filter(({ held }) => !fits(held));
    gone.forEach(({ timer }) => clearTimeout(timer));
    return gone.map(({ held }) => held);
  }

  private tell(): void {
    const on = this.line.some(({ held }) => isSave(held.act));
    if (on !== this.isHolding) this.holding((this.isHolding = on));
  }
}

const isSame = (a: Held["act"], b: Held["act"]): boolean => a.action === b.action && sourceOf(a) === sourceOf(b);

export const isEqual = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const isCopy = (a: Held["act"], b: Held["act"]): boolean => a.action === b.action && a.key === b.key && isEqual(a.data, b.data);

const owns = (data: object, name: string): boolean => Object.prototype.hasOwnProperty.call(data, name);

/** Is the next act about the record that the save has? The key says it, and the values that both have, for example `data-id`. */
function isOneRecord({ act, valueName }: Held, { act: next }: Held): boolean {
  const { data, field, key } = act;
  const keyOfNow = field ? keyAround(field) : next.key;
  const both = Object.keys(data).filter((name) => owns(next.data, name) && name !== valueName);
  return key === keyOfNow && both.every((name) => isEqual(data[name], next.data[name]));
}

/** Does the next act send the same text for the field of the same record? */
function hasValueOf(next: Held, save: Held): boolean {
  const { act, valueName } = save;
  const { field, data } = act;
  if (!field || valueName === undefined) return false;
  const { element } = next.act;
  const isInForm = element instanceof HTMLFormElement && (field as HTMLInputElement).form === element;
  const hasText = owns(next.act.data, valueName) && isEqual(next.act.data[valueName], data[valueName]);
  return (next.act.field === field || isInForm) && hasText && isOneRecord(save, next);
}
