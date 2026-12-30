import { elementsFrom, namesOf } from "./read-node";

/**
 * An element and those inside it, but only the ones that have an lvt-el: attribute.
 * CSS has no selector for the start of an attribute name. XPath has one, but Chrome then
 * keeps an object for each attribute in the page. The HTML as a text has the names too,
 * but it takes long if the page has large values, such as data: URLs.
 */
export function lvtElElements(root: Document | Element): Element[] {
  const el = root instanceof Document ? root.documentElement : root;
  return elementsFrom(el).filter((one) => namesOf(one).some((name) => name.startsWith("lvt-el:")));
}
