import { parentOf } from "../dom/form-methods";

/**
 * The attributes that can hold the key of a row, the best one first. Core has
 * the same list: testdata/key-attributes.json.
 */
export const KEY_ATTRIBUTES = ["data-key", "id"] as const;

export type KeyAttribute = (typeof KEY_ATTRIBUTES)[number];

const attributeOf = new WeakMap<string[], KeyAttribute | "">();

/**
 * The attribute that holds the key of a list's rows, from the statics of the
 * list, or undefined. As in core, it is on the first tag of the row, and its
 * value is in double quotes and has a slot in it.
 */
export function keyAttribute(statics: string[]): KeyAttribute | undefined {
  let attribute = attributeOf.get(statics);
  if (attribute === undefined) {
    const tag = /<[a-zA-Z](?:"[^"]*"|'[^']*'|[^"'>])*/.exec(statics.join("\0"))?.[0] ?? "";
    const names = Array.from(tag.matchAll(/([^\s"'>/=\0]+)\s*=\s*(?:"([^"]*)"|'[^']*')/g))
      .filter(([, , value]) => value?.includes("\0"))
      .map(([, name]) => name.toLowerCase());
    attribute = KEY_ATTRIBUTES.find((name) => names.includes(name)) ?? "";
    attributeOf.set(statics, attribute);
  }
  return attribute || undefined;
}

/**
 * The keys by which elements of the page are paired with the new HTML. A
 * `data-key` is a key on any element. An `id` is one only on a row of a list that
 * has it as its key, because an `id` can also be a name that changes.
 */
export class NodeKeys {
  /** The ids of the rows on the page, and of the rows in the new HTML. */
  private onPage = new Set<string>();
  private wanted = new Set<string>();

  /** Takes the ids of the rows in the new HTML. The page has those of the last call. */
  update(ids: Set<string>): void {
    this.onPage = this.wanted;
    this.wanted = ids;
  }

  /** Another page comes, so no id is a row's. */
  clear(): void {
    this.onPage = this.wanted = new Set();
  }

  /**
   * The key of an element, or undefined. An empty value counts as no key. A list
   * by `id` and a list by `data-key` can have rows with the same value, so the key
   * of an id starts with "#". An option in a keyed row has the key of the row in
   * its own, because morphdom must not move it into the select of another row.
   */
  of(el: Element): string | undefined {
    let key = el.getAttribute("data-key") || undefined;
    if (!key && this.hasIds()) {
      const id = el.getAttribute("id");
      if (id && (this.onPage.has(id) || this.wanted.has(id))) key = `#${id}`;
    }
    if (!key || el.tagName !== "OPTION") return key;
    const row = this.around(el.parentNode);
    return row ? `${row}|${key}` : key;
  }

  private hasIds(): boolean {
    return this.onPage.size > 0 || this.wanted.size > 0;
  }

  /** Matches each element with a key, and maybe others. */
  get selector(): string {
    return this.hasIds() ? "[data-key],[id]" : "[data-key]";
  }

  /**
   * The nearest key around a node, from the node itself on. It stops at the
   * LiveTemplate wrapper: the new tree of a morph has no ancestors above it, so a
   * key from above would differ between the trees.
   */
  around(node: Node | null): string | undefined {
    for (let n = node; n; n = parentOf(n)) {
      if (n.nodeType !== Node.ELEMENT_NODE) continue;
      const el = n as Element;
      if (el.hasAttribute("data-lvt-id")) return undefined;
      const key = this.of(el);
      if (key) return key;
    }
    return undefined;
  }
}
