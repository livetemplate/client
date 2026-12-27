import { fill, nameOf } from "./read-node";

/**
 * A document that is not shown. In the shown one, Chrome can need 25 s for 10,000 forms
 * that a script has read. It has a doctype if the shown page has one: without it, a <p>
 * does not end at a <table>.
 */
let hidden: Document | undefined;

function hiddenDocument(): Document {
  if (hidden?.compatMode !== document.compatMode) {
    const doctype = document.compatMode === "BackCompat" ? "" : "<!DOCTYPE html>";
    hidden = new DOMParser().parseFromString(doctype, "text/html");
  }
  return hidden!;
}

/**
 * The new HTML of an element, in an element of the same kind, because the parser reads
 * a <tr> in a <div> in a different way.
 */
export function parsePage(live: Element, html: string): Element {
  const wanted = hiddenDocument().createElement(nameOf(live));
  fill(wanted, html);
  return wanted;
}

/** An element with the name and the attributes of `el`, filled by the parser as `el` is. */
export function parseIn(el: Element, html: string): Element {
  const copy = hiddenDocument().importNode(el, false);
  fill(copy, html);
  return copy;
}
