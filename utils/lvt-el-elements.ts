import { findFrom, outerHTMLOf } from "./read-node";

/**
 * An element and those inside it, but only the ones that have an lvt-el: attribute.
 * CSS has no selector for the start of an attribute name, so the names come from the HTML.
 * The script then reads no other element. This matters for a long page: after a script
 * has read a property of each <form> in it, Chrome inserts and moves elements slowly.
 * XPath can look for the start of a name, but Chrome then keeps an object for each
 * attribute in the page.
 */
export function lvtElElements(root: Document | Element): Element[] {
  const el = root instanceof Document ? root.documentElement : root;
  const names = new Set(outerHTMLOf(el).match(/lvt-el:[^\s=>"'/]+/g));
  if (names.size === 0) return [];
  return findFrom(el, Array.from(names, (name) => `[${name.replace(/[^\w-]/g, "\\$&")}]`).join());
}
