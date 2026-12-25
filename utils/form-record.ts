import type { NodeKeys } from "./node-key";

/** What the server puts into a form beside the fields of the user, such as the id of a record. */
const GIVEN = `form,button,${["hidden", "submit", "button", "image"].map((t) => `input[type="${t}"]`)}`;
const GIVEN_ATTRIBUTES = /^(id|name|value|action|data-(?!lvt-).*)$/;

/**
 * What the server put into the forms and the rows of one tree. Two forms with
 * the same text can be the same form for the same record.
 */
export class FormRecords {
  private texts = new Map<ParentNode, string>();
  private forms?: Map<string, Element[]>;
  /** The elements with form="...", by that id. */
  private outside?: Map<string, Element[]>;

  constructor(
    private root: ParentNode,
    private nodeKeys: NodeKeys
  ) {}

  /** What is in a form, a row or the root, without the rows and forms in it. */
  of(owner: ParentNode): string {
    let text = this.texts.get(owner);
    if (text === undefined) this.texts.set(owner, (text = this.read(owner)));
    return text;
  }

  form(id: string): Element | undefined {
    this.forms ??= byAttribute(this.root, "id", "form[id]");
    return this.forms.get(id)?.[0];
  }

  private read(owner: ParentNode): string {
    const els = Array.from(owner.querySelectorAll(GIVEN));
    // The new tree has only the tag of the root.
    if (owner !== this.root && isForm(owner)) {
      const id = owner.getAttribute("id");
      this.outside ??= byAttribute(this.root, "form", "[form]");
      // ownerOf below drops them if a different form with this id comes first.
      const outside = (id !== null && this.outside.get(id)) || [];
      els.push(owner, ...outside.filter((el) => el.matches(GIVEN) && !owner.contains(el)));
    }
    const given = els.filter((el) => this.ownerOf(el) === owner);
    return JSON.stringify(
      given.map((el) =>
        el
          .getAttributeNames()
          .filter((name) => GIVEN_ATTRIBUTES.test(name))
          .map((name) => `${name}=${el.getAttribute(name)}`)
          .sort()
      )
    );
  }

  /** The form or the row that an element is in, or else the root. */
  private ownerOf(el: Element): ParentNode | undefined {
    const formId = el.getAttribute("form");
    if (formId !== null) return this.form(formId);
    for (let n: Element | null = isForm(el) ? el : el.parentElement; n && n !== this.root; n = n.parentElement) {
      if (isForm(n) || this.nodeKeys.of(n)) return n;
    }
    return this.root;
  }
}

/** Not `instanceof`, because the new tree can be in a document of its own. */
export function isForm(node: ParentNode): node is HTMLFormElement {
  return node.nodeName === "FORM";
}

/** Reads the attribute and not the property: a form with a field named "id" gives that field for `form.id`. */
function byAttribute(root: ParentNode, name: string, selector: string): Map<string, Element[]> {
  const els = new Map<string, Element[]>();
  root.querySelectorAll(selector).forEach((el) => {
    const value = el.getAttribute(name)!;
    const same = els.get(value);
    if (same) same.push(el);
    else els.set(value, [el]);
  });
  return els;
}
