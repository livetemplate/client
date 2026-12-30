import { closest, formElements, queryAll } from "../dom/form-methods";
import { contains, documentOf, get } from "../utils/read-node";
import { redactedKeys } from "../dom/redact";
import { DEFAULT_CHANGE_DEBOUNCE_MS } from "../constants";
import { attr, formOf, has, isChoice, isCustom, isField, isOfBrowser, msOf } from "./forms";

const NO_TEXT = ["hidden", "file", "submit", "button", "reset", "image"];

/** Does `autocomplete` have such a name? */
const completes = (field: Element, names: RegExp): boolean => (attr(field, "autocomplete") ?? "").toLowerCase().split(/\s+/).some((name) => names.test(name));

/** Knows which fields save themselves with Change(): each one with a name and without an action of its own. */
export class ChangeFields {
  /** The fields of this root. A script can move one out of the root, or make it hidden behind a control of its own. */
  private readonly known = new WeakSet<Element>();
  /** Each field that is or was a password. A page can show it as text. */
  private readonly passwords = new WeakSet<Element>();
  /** Their names, for each form, or for the root. The page can show the password in a new element, or in a second field. */
  private readonly names = new WeakMap<Element, Map<string, number>>();
  /** These came without a text, when no password had their name any more, for example in the next step of a form. */
  private readonly empty = new WeakMap<Element, number>();
  /** Counts what comes, to see if the field or the password came first. */
  private count = 0;

  constructor(private readonly root: Element) {}

  scan(el: Element, isAlone = false): void {
    const all = [el, ...(isAlone ? [] : queryAll(el, "[name]:not(button)"))];
    all.forEach((field) => this.note(field));
    for (const field of all) {
      if (this.known.has(field) || !canSave(field) || NO_TEXT.includes(get(field as HTMLInputElement, "type"))) continue;
      if (!get(field as HTMLInputElement, "value") && !(this.lastOf(field) && this.like(field).some((other) => this.passwords.has(other)))) this.empty.set(field, ++this.count);
      this.known.add(field);
    }
  }

  /** The pause of the save, or null if the field does not save itself at this event. */
  pauseOf(e: Event, field: Element, isInRoot: boolean): number | null {
    const type = get(field as HTMLInputElement, "type");
    const isOurs = this.known.has(field) || (isInRoot && canSave(field) && !NO_TEXT.includes(type));
    if (!isOurs || type === "file" || e.type !== (isChoice(field) ? "change" : "input")) return null;
    if (attr(field, "lvt-on:input") || attr(field, "lvt-on:change") || !this.canSend(field)) return null;
    if (isChoice(field)) return 0;
    return msOf(field, "lvt-mod:debounce") ?? DEFAULT_CHANGE_DEBOUNCE_MS;
  }

  /** Asked at the start of the typing and when the save goes: a script or an update can change the field or its form while the save waits. */
  canSend(field: Element): boolean {
    const form = formOf(field);
    return !this.isPrivate(field) && !this.isOfScript(field) && !(form && isOfBrowser(form));
  }

  /** The app gave this part to its script. The app itself can be in such a part of a page. */
  private isOfScript(field: Element): boolean {
    const part = closest(field, "[lvt-ignore]");
    return !!part && part !== this.root && contains(this.root, part);
  }

  /** The value stays in the browser. */
  private isPrivate(field: Element): boolean {
    this.note(field);
    // The redactor would send a sentinel for a key that a private field shares.
    return this.isPassword(field) || completes(field, /^(cc-.*|one-time-code|current-password)$/) || has(field, "data-lvt-redact") || redactedKeys(documentOf(field)).has(attr(field, "name")!);
  }

  private note(field: Element): void {
    if (get(field as HTMLInputElement, "type") !== "password" || this.passwords.has(field)) return;
    this.passwords.add(field);
    const scope = this.scopeOf(field);
    this.names.set(scope, (this.names.get(scope) ?? new Map()).set(attr(field, "name") ?? "", ++this.count));
  }

  private isPassword(field: Element): boolean {
    if (this.passwords.has(field)) return true;
    const last = this.lastOf(field);
    return last > 0 && ((this.empty.get(field) ?? 0) < last || completes(field, /^new-password$/));
  }

  /** The fields with the name of this one, in the same form or outside a form. */
  private like(field: Element): Element[] {
    const scope = this.scopeOf(field);
    const all = scope instanceof HTMLFormElement ? Array.from(formElements(scope)) : queryAll(scope, "[name]");
    return all.filter((other) => attr(other, "name") === attr(field, "name") && this.scopeOf(other) === scope);
  }

  /** When did the last password with the name of this field come in its form? 0 if none did. */
  private lastOf = (field: Element): number => this.names.get(this.scopeOf(field))?.get(attr(field, "name")!) ?? 0;

  private scopeOf = (field: Element): Element => formOf(field) ?? this.root;
}

const canSave = (el: Element): boolean => !!attr(el, "name") && (isField(el) || isCustom(el));
