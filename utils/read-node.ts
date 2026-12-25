/**
 * Reads and changes nodes through the prototypes, and not through the node itself.
 *
 * A <form> gives its fields as its properties: with `<input name="id">` in it,
 * `form.id` is the input. For this, Chrome makes a list of the fields when a script
 * reads any property of the form, also a method. Then it looks at each of these
 * lists at each change of the page, and a sort of 10,000 rows with a form takes 7 s
 * in place of 0.2 s. So code that can get a form uses these functions.
 */
function reader<T, N extends Node = Node>(owner: () => object, name: string): (n: N) => T {
  let read: ((this: Node) => T) | undefined;
  return (n) => {
    read ??= Object.getOwnPropertyDescriptor(owner(), name)!.get as (this: Node) => T;
    return read.call(n);
  };
}

function method<A extends unknown[], T, N extends Node = Node>(
  owner: () => object,
  name: string
): (n: N, ...args: A) => T {
  let run: ((this: Node, ...args: A) => T) | undefined;
  return (n, ...args) => {
    run ??= (owner() as Record<string, (this: Node, ...args: A) => T>)[name];
    return run.call(n, ...args);
  };
}

const node = () => Node.prototype;
const element = () => Element.prototype;

export const nameOf = reader<string>(node, "nodeName");
export const typeOf = reader<number>(node, "nodeType");
export const parentOf = reader<ParentNode | null>(node, "parentNode");
export const firstOf = reader<ChildNode | null>(node, "firstChild");
export const nextOf = reader<ChildNode | null>(node, "nextSibling");
export const previousOf = reader<ChildNode | null>(node, "previousSibling");
export const isInPage = reader<boolean>(node, "isConnected");
export const textOf = reader<string | null>(node, "textContent");
export const documentOf = reader<Document>(node, "ownerDocument");
export const contains = method<[Node | null], boolean>(node, "contains");
export const isEqual = method<[Node | null], boolean>(node, "isEqualNode");
export const insertBefore = method<[Node, Node | null], Node>(node, "insertBefore");
const cloneNode = method<[boolean?], Node>(node, "cloneNode");

export const firstElementOf = reader<Element | null, Element>(element, "firstElementChild");
export const nextElementOf = reader<Element | null, Element>(element, "nextElementSibling");
export const attributesOf = reader<NamedNodeMap, Element>(element, "attributes");
export const namespaceOf = reader<string | null, Element>(element, "namespaceURI");
export const shadowOf = reader<ShadowRoot | null, Element>(element, "shadowRoot");
export const htmlOf = reader<string, Element>(element, "innerHTML");
export const getAttribute = method<[string], string | null, Element>(element, "getAttribute");
export const hasAttribute = method<[string], boolean, Element>(element, "hasAttribute");
export const matches = method<[string], boolean, Element>(element, "matches");
export const findAll = method<[string], NodeListOf<Element>, Element>(element, "querySelectorAll");
export const setAttribute = method<[string, string], void, Element>(element, "setAttribute");
const removeAttribute = method<[string], void, Element>(element, "removeAttribute");
const getAttributeNS = method<[string | null, string], string | null, Element>(element, "getAttributeNS");
const hasAttributeNS = method<[string | null, string], boolean, Element>(element, "hasAttributeNS");
const removeAttributeNS = method<[string | null, string], void, Element>(element, "removeAttributeNS");
const setAttributeNode = method<[Attr], Attr | null, Element>(element, "setAttributeNode");
export { cloneNode as cloneOf, removeAttribute };

export const isElement = (n: Node): n is Element => typeOf(n) === 1;

/** The elements directly in an element. */
export function elementsIn(parent: Element): Element[] {
  const found: Element[] = [];
  for (let el = firstElementOf(parent); el; el = nextElementOf(el)) found.push(el);
  return found;
}

/** The nodes directly in an element. */
export function nodesIn(parent: Node): ChildNode[] {
  const found: ChildNode[] = [];
  for (let n = firstOf(parent); n; n = nextOf(n)) found.push(n);
  return found;
}

/**
 * Gives an element its HTML. Chrome has a second parser for simple HTML, which leaves an
 * <li> directly in an <li>. The comment makes sure that it uses the one for whole pages.
 * A <noscript> has only text where scripts run, so HTML with one is parsed in the shown
 * document.
 */
export function fill(el: Element, html: string): void {
  const target = /<noscript[\s>]/i.test(html) ? (document.importNode(el, false) as Element) : el;
  target.innerHTML = `<!---->${html}`;
  removeNode(firstOf(target)!);
  if (target === el) return;
  nodesIn(el).forEach(removeNode);
  for (const n of nodesIn(target)) insertBefore(el, n, null);
}

/** An element with the name and the attributes of `el`, filled by the parser as `el` is. */
export function parseIn(el: Element, html: string): Element {
  const copy = cloneNode(el, false) as Element;
  fill(copy, html);
  return copy;
}

/**
 * Takes a node out of its parent. A handler for `blur` can run during the call. If it
 * takes the node out first, Chrome throws an error.
 */
export function removeNode(n: Node): void {
  const parent = parentOf(n);
  if (!parent) return;
  try {
    Node.prototype.removeChild.call(parent, n);
  } catch (err) {
    if (parentOf(n) === parent) throw err;
  }
}

/**
 * Puts an element at another place. Where the browser can, the element keeps its
 * focus, its scroll position and the page in an <iframe>.
 */
export function moveNode(parent: Element, n: Node, before: Node | null): void {
  const { moveBefore } = Element.prototype as { moveBefore?: (n: Node, before: Node | null) => void };
  if (moveBefore && isInPage(n) && isInPage(parent)) return moveBefore.call(parent, n, before);
  removeNode(n);
  insertBefore(parent, n, before && parentOf(before) === parent ? before : null);
}

/** The child of `parent` that is or holds a node, if there is one. */
export function childAround(parent: Element, n: Node): Element | null {
  let child: Node | null = n;
  while (child && parentOf(child) !== parent) child = parentOf(child);
  return child as Element | null;
}

/** Gives `live` the attributes of `to`. It writes only what differs. */
export function copyAttributes(live: Element, to: Element): void {
  const wanted = attributesOf(to);
  for (let i = 0; i < wanted.length; i++) {
    const { namespaceURI: ns, localName, name, value } = wanted[i];
    if (getAttributeNS(live, ns, localName) === value) continue;
    try {
      if (ns) Element.prototype.setAttributeNS.call(live, ns, name, value);
      else setAttribute(live, name, value);
    } catch {
      // The parser takes names that this call refuses, such as `@click`.
      setAttributeNode(live, wanted[i].cloneNode() as Attr);
    }
  }
  const now = attributesOf(live);
  for (let i = now.length - 1; i >= 0; i--) {
    const { namespaceURI: ns, localName } = now[i];
    if (!hasAttributeNS(to, ns, localName)) removeAttributeNS(live, ns, localName);
  }
}
