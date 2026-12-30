import { isListed, shownBy } from "./collect";
import { attr, formOf } from "./forms";
import { isInPage } from "../utils/read-node";

/** The fields that the user changed. A field belongs to its form, or to the root if it has none. */
export class Typed {
  private readonly fields = new WeakMap<Element, Set<Element>>();
  /** Their value did not go out yet. */
  private readonly unsent = new WeakSet<Element>();
  /** What they showed at their last event. */
  private readonly shown = new WeakMap<Element, string>();

  constructor(private readonly root: Element) {}

  /** The browser sends the `change` of a text when the user leaves the field, and the text can be out already. */
  add(type: string, field: Element): void {
    const shown = shownBy(field);
    if (type === "change" && this.shown.get(field) === shown) return;
    this.shown.set(field, shown);
    this.unsent.add(field);
    if (!attr(field, "name")) return;
    const scope = formOf(field) ?? this.root;
    this.fields.set(scope, (this.fields.get(scope) ?? new Set()).add(field));
  }

  /** The changed fields whose values an act has: all of its form, the checkboxes of one list, or one field. An editor can have no name. */
  of(element: Element, field?: Element): Element[] {
    if (element instanceof HTMLFormElement) return [...new Set([...this.in(element), ...(field ? [field] : [])])];
    if (!field) return [];
    return [field, ...(isListed(field) ? this.in(formOf(field) ?? this.root).filter((el) => el !== field && isSameList(el, field)) : [])];
  }

  isUnsent = (field: Element): boolean => this.unsent.has(field);

  sent(fields: Element[]): void {
    fields.forEach((field) => this.unsent.delete(field));
  }

  private in(scope: Element): Element[] {
    const all = this.fields.get(scope) ?? new Set<Element>();
    all.forEach((field) => isInPage(field) || all.delete(field));
    return [...all];
  }
}

/** Do the two checkboxes send one list together? */
export const isSameList = (a: Element, b: Element): boolean =>
  isListed(a) && isListed(b) && attr(a, "name") === attr(b, "name") && formOf(a) === formOf(b);
