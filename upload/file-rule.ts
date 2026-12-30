import { kindOf, serverValue, shownValue, type ControlElement } from "../dom/controls";
import { addAttributes } from "../events/collect";
import { attr, formOf, isCustom, sentForm } from "../events/forms";
import type { NodeKeys } from "../utils/node-key";
import { closest, contains, findFrom, get, isElement, isInPage, matches, nameOf, parentElementOf, textOf, typeOf } from "../utils/read-node";

/**
 * An action that an update answers, as one file input sees it. A later result of an action
 * counts as its answer. A lost action has no answer, so it is not here.
 */
export interface AnsweredAction {
  /** "submit", "save" (it started by itself) and "upload" are of the form of the input. Each other action is an "action". */
  by: "submit" | "save" | "upload" | "action";
  worked: boolean;
  /** Core says that the action used the file. A submit that worked always did. */
  used?: boolean;
  /** The user chose the file after the action started. */
  isLater?: boolean;
}

/** What happened to an input with a file in an update. */
export interface InputFacts {
  /** `ctx.ResetField` names it. */
  reset?: boolean;
  /** It is in a different row or form now. */
  moved?: boolean;
  /** The form has `lvt-form:preserve`. */
  preserve?: boolean;
  /** The form has a key, and it is the same as before. For an input in no form, its row. */
  sameKey?: boolean;
  /** "other": the id of the form or a sent value became a different one. "changed": one came or went. */
  record?: "other" | "changed";
  /** Anything in the form is different. */
  changed?: boolean;
}

/** The names of the lines are those of the plan. */
export interface FileDecision {
  line: "k1" | "k2" | "k3" | "k4" | "k5" | "k6" | "k7" | "k8";
  stays: boolean;
}

/**
 * Whether an input keeps its file. The first line that fits decides. In a doubtful case the
 * input is empty: the user sees this, but not a file that goes to a different record.
 */
export function decideFile(actions: readonly AnsweredAction[], facts: InputFacts): FileDecision {
  const { reset, moved, preserve, sameKey, record, changed } = facts;
  const all = (fits: (action: AnsweredAction) => boolean): boolean => actions.length > 0 && actions.every(fits);
  const isUsed = actions.some(({ by, worked, used, isLater }) => worked && (used || by === "submit") && !isLater);
  if (reset) return { line: "k1", stays: false };
  if (moved) return { line: "k2", stays: false };
  if (isUsed && !preserve) return { line: "k3", stays: false };
  if (sameKey || all(({ by, worked }) => by === "submit" && !worked)) return { line: "k4", stays: true };
  if (record === "other") return { line: "k5", stays: false };
  if (all(({ by }) => by === "save" || by === "upload")) return { line: "k6", stays: true };
  if (record || (changed && actions.some(({ by }) => by === "action"))) return { line: "k7", stays: false };
  return { line: "k8", stays: true };
}

/** What the fields with one name send, by the attributes of the server. */
interface Values {
  was: string[];
  is: string[];
  /** The user sees and changes these fields. */
  isVisible: boolean;
  /** What they showed before the update. */
  shown: string[];
  isTyped: boolean;
}

/** What changed in one form, or in one of its rows. */
type Part = Map<string, Values>;

interface Watched {
  form: HTMLFormElement | null;
  keys: string;
}

/** What is in these is the value of a field. */
const CONTENTS = new Set(["SELECT", "OPTGROUP", "OPTION", "TEXTAREA"]);
const FIELDS = "input,select,textarea,button,[name]";

/**
 * Notes what one update changes in the forms with a chosen file. It reads no form before
 * the update, because this takes longer than the update itself on a page with many rows.
 */
export class FormChanges {
  private readonly inputs = new Map<HTMLInputElement, Watched>();
  /** The inputs and all elements around them. */
  private readonly around = new Set<Element>();
  /** By the form, and then by the row in it. Null is for no form and no row. */
  private readonly parts = new Map<HTMLFormElement | null, Map<Element | null, Part>>();
  /** The changed elements whose old values are noted. */
  private readonly before = new Set<Element>();
  /** The elements that came. */
  private readonly fresh = new Set<Element>();
  private isRead = false;

  /** `inputs` are those with a file. `isRow` knows the rows of a list, also one that goes. */
  constructor(
    inputs: Iterable<HTMLInputElement>,
    private readonly keys: NodeKeys,
    private readonly isRow: (el: Element) => boolean
  ) {
    for (const input of inputs) {
      this.inputs.set(input, { form: input.form, keys: this.keysAround(input) });
      this.parts.set(input.form, new Map());
      for (let el: Element | null = input; el && !this.around.has(el); el = parentElementOf(el)) this.around.add(el);
    }
  }

  /**
   * Before an element gets new attributes. Also before the rule for the fields writes a <select> or
   * a <textarea> whose content changes, because then it shows the new value already.
   */
  changes(el: Element): void {
    this.note(el);
    if (nameOf(el) === "OPTION") this.changesIn(el);
  }

  /** Before a text gets a new value. */
  changesText(text: Node, value: string | null): void {
    const parent = parentElementOf(text);
    if (parent && (textOf(text) ?? "").trim() !== (value ?? "").trim()) this.changesIn(parent, true);
  }

  /** Before a node goes, and while `isRow` still knows it. */
  leaves(node: Node): void {
    if (!isElement(node)) return this.changesText(node, null);
    this.changesIn(parentElementOf(node)!);
    for (const el of this.fieldsIn(node)) this.note(el);
  }

  /** Before a node comes into this parent. One from a different parent also `leaves` that one, and a move in one parent says nothing. */
  comes(node: Node, parent: Element): void {
    if (isElement(node)) {
      this.changesIn(parent);
      this.fresh.add(node);
    } else if (typeOf(node) === Node.TEXT_NODE && textOf(node)!.trim()) this.changesIn(parent, true);
  }

  /** After the update, for an input that is still in the page. */
  decide(input: HTMLInputElement, actions: readonly AnsweredAction[], reset = false): FileDecision {
    this.readNew();
    const { form } = input;
    const before = this.inputs.get(input)!;
    const parts = [...(this.parts.get(form) ?? [])].filter(([row]) => !row || contains(row, input)).map(([, part]) => part);
    const isSave = actions.length > 0 && actions.every(({ by }) => by === "save");
    const records = parts.flatMap((part) => [...part.values()].map((values) => compare(values, isSave)));
    const key = form ? this.keys.of(form) : this.keys.around(input);
    return decideFile(actions, {
      reset,
      moved: this.keysAround(input) !== before.keys || (form !== before.form && !key),
      preserve: !!form && attr(form, "lvt-form:preserve") !== null,
      sameKey: !!key,
      record: records.find((record) => record === "other") ?? records.find((record) => record),
      changed: !!form && parts.length > 0,
    });
  }

  private keysAround(input: Element): string {
    const keys: string[] = [];
    for (let el: Element | null = input; el; el = parentElementOf(el)) {
      const key = this.keys.of(el);
      if (key) keys.push(key);
    }
    return JSON.stringify(keys);
  }

  /** The content of an element changes. The one of a <select> or a <textarea> is its value. A row that comes or goes says nothing. */
  private changesIn(el: Element, isText = false): void {
    if (isText) this.partOf(el);
    if (!CONTENTS.has(nameOf(el))) return;
    const field = closest(el, "select,textarea");
    if (field) this.note(field);
  }

  /** The fields in an element that goes or comes. */
  private fieldsIn(el: Element): Element[] {
    if (this.isRow(el) && !this.around.has(el)) return [];
    this.partOf(el);
    return findFrom(el, FIELDS);
  }

  /** Where a change of this element counts. A row without a chosen file says nothing about the record of one. */
  private partOf(el: Element): Part | undefined {
    let row: Element | null = el;
    // This is first, because most elements of a page with many rows are in such a row.
    for (; row && !this.around.has(row); row = parentElementOf(row)) if (this.isRow(row)) return undefined;
    const isField = matches(el, FIELDS) && !(el instanceof HTMLFormElement);
    const form = isField ? formOf(el) : (closest(el, "form") as HTMLFormElement | null);
    const parts = this.parts.get(form);
    // Without a form, only a field can say something about the record.
    if (!parts || (!form && !isField)) return undefined;
    while (row && row !== form && !this.isRow(row)) row = parentElementOf(row);
    if (row === form) row = null;
    let part = parts.get(row);
    if (!part) parts.set(row, (part = new Map()));
    return part;
  }

  /** Keeps what the element says before the change. */
  private note(el: Element): void {
    if (this.before.has(el)) return;
    this.before.add(el);
    this.add(el, "was");
  }

  private add(el: Element, when: "was" | "is"): void {
    const part = this.partOf(el);
    if (!part) return;
    for (const { name, server, shown } of sentBy(el)) {
      const key = `${shown !== undefined} ${name}`;
      let values = part.get(key);
      if (!values) part.set(key, (values = { was: [], is: [], isVisible: shown !== undefined, shown: [], isTyped: false }));
      values[when].push(...server);
      if (when === "is" || !shown) continue;
      values.shown.push(...shown);
      values.isTyped ||= !isSame(shown, server);
    }
  }

  private readNew(): void {
    if (this.isRead) return;
    this.isRead = true;
    const came = [...this.fresh].filter(isInPage).flatMap((el) => this.fieldsIn(el));
    for (const el of new Set([...this.before, ...came])) if (isInPage(el)) this.add(el, "is");
  }
}

/** A text that the user typed says nothing about the record, also when the server sends it back. */
function compare({ was, is, isVisible, shown, isTyped }: Values, isSave: boolean): InputFacts["record"] {
  if (isVisible && (isSame(shown, is) || (isSave && isTyped))) return undefined;
  const went = without(was, is);
  const came = without(is, was);
  if (went.length && came.length) return "other";
  return went.length || came.length ? "changed" : undefined;
}

function without(values: string[], others: string[]): string[] {
  const left = [...others];
  return values.filter((value) => {
    const at = left.indexOf(value);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

/** An app can change the spaces and the case of a text before it stores it. */
const plain = (values: string[]): string => JSON.stringify(values.map((value) => value.trim().replace(/\s+/g, " ").toLowerCase()).sort());
const isSame = (a: string[], b: string[]): boolean => plain(a) === plain(b);

interface Sent {
  name: string;
  /** By the attributes. An empty value is no value. */
  server: string[];
  /** For a field that the user sees. */
  shown?: string[];
}

const listOf = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((v) => typeof v === "string" && v !== "");

/** What an element says about the record of its form. */
function sentBy(el: Element): Sent[] {
  if (el instanceof HTMLFormElement) return [...attributes("form", el, ["id", "action"])];
  if (sentForm(el)) return [...attributes("button", el, ["name", "value", "formaction"])];
  const name = attr(el, "name");
  if (!name) return [];
  if (el instanceof HTMLInputElement && el.type === "hidden") return [{ name, server: listOf(attr(el, "value")) }];
  if (isCustom(el)) return [{ name, server: listOf(attr(el, "value")), shown: listOf(get(el as HTMLInputElement, "value")) }];
  const kind = kindOf(el);
  if (!kind || kind === "file") return [];
  if (el instanceof HTMLInputElement && (kind === "tick" || kind === "radio")) {
    const { value, checked, defaultChecked } = el;
    return [{ name, server: defaultChecked ? [value] : [], shown: checked ? [value] : [] }];
  }
  const control = { el: el as ControlElement, kind };
  return [{ name, server: listOf(serverValue(control)), shown: listOf(shownValue(control)) }];
}

function* attributes(of: string, el: Element, names: string[]): Iterable<Sent> {
  const data: Record<string, unknown> = {};
  addAttributes(data, el);
  for (const name of names) yield { name: `${of} ${name}`, server: listOf(attr(el, name)) };
  for (const [name, value] of Object.entries(data)) yield { name: `${of} data-${name}`, server: listOf(value) };
}
