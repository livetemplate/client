/**
 * Reads and changes nodes through the prototypes, and not through the node itself.
 *
 * A <form> gives its fields as its properties: with `<input name="id">` in it,
 * `form.id` is the input. For this, Chrome makes a list of the fields when a script
 * reads any property of the form, also a method. Then it looks at each of these
 * lists at each change of the page, and a sort of 10,000 rows with a form takes 7 s
 * in place of 0.2 s. So code that can get a form uses these functions.
 * `tests/read-gate.test.ts` finds each place that does not.
 *
 * `get`, `set` and `call` work for each property. The others are for code that runs often.
 */

/** Only a form hides its properties. All others give their own, also one that a script put on the element. */
const holderOf = (el: object): object => (el instanceof HTMLFormElement ? HTMLFormElement.prototype : el);

/** Like `el[name]`. */
export const get = <E extends object, K extends keyof E>(el: E, name: K): E[K] => Reflect.get(holderOf(el), name, el) as E[K];

/** Like `el[name] = value`. */
export function set<E extends object, K extends keyof E>(el: E, name: K, value: E[K]): void {
  Reflect.set(holderOf(el), name, value, el);
}

type ArgsOf<F> = F extends { (...args: infer A): unknown; (...args: infer B): unknown } ? A | B : never;

/** Like `el[name](...args)`. */
export const call = <E extends object, K extends keyof E>(el: E, name: K, ...args: ArgsOf<E[K]>) =>
  (get(el, name) as (...args: unknown[]) => unknown).apply(el, args) as E[K] extends (...args: never[]) => infer R ? R : never;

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
  let run: ((this: Node, ...args: unknown[]) => T) | undefined;
  // These run very often, and a list of arguments would make an array each time.
  return ((n: N, a?: unknown, b?: unknown, c?: unknown) => {
    run ??= (owner() as Record<string, (this: Node, ...args: unknown[]) => T>)[name];
    return run.call(n, a, b, c);
  }) as unknown as (n: N, ...args: A) => T;
}

const notes = new WeakMap<object, Record<string, any>>();

/** What the client keeps about an element. A property of its own on a form is as slow as any other. */
export function notesOf(el: object): Record<string, any> {
  let all = notes.get(el);
  if (!all) notes.set(el, (all = {}));
  return all;
}

const node = () => Node.prototype;
const element = () => Element.prototype;

export const nameOf = reader<string>(node, "nodeName");
export const typeOf = reader<number>(node, "nodeType");
export const parentOf = reader<ParentNode | null>(node, "parentNode");
export const firstOf = reader<ChildNode | null>(node, "firstChild");
const nodesOf = reader<NodeListOf<ChildNode>, Node>(node, "childNodes");
/** How many children it has, with the texts and comments. */
export const countOfNodes = (parent: Node): number => nodesOf(parent).length;
export const nextOf = reader<ChildNode | null>(node, "nextSibling");
export const previousOf = reader<ChildNode | null>(node, "previousSibling");
export const parentElementOf = reader<Element | null>(node, "parentElement");
export const isInPage = reader<boolean>(node, "isConnected");
export const textOf = reader<string | null>(node, "textContent");
/** The text of a text node or a comment. An element has none. */
export const dataOf = reader<string | null>(node, "nodeValue");
export const documentOf = reader<Document>(node, "ownerDocument");
export const contains = method<[Node | null], boolean>(node, "contains");
export const isEqual = method<[Node | null], boolean>(node, "isEqualNode");
export const insertBefore = method<[Node, Node | null], Node>(node, "insertBefore");
const cloneNode = method<[boolean?], Node>(node, "cloneNode");

export const idOf = reader<string, Element>(element, "id");
export const localNameOf = reader<string, Element>(element, "localName");
export const firstElementOf = reader<Element | null, Element>(element, "firstElementChild");
export const nextElementOf = reader<Element | null, Element>(element, "nextElementSibling");
export const countOf = reader<number, Element>(element, "childElementCount");
export const classesOf = reader<DOMTokenList, Element>(element, "classList");
export const attributesOf = reader<NamedNodeMap, Element>(element, "attributes");
export const namespaceOf = reader<string | null, Element>(element, "namespaceURI");
export const shadowOf = reader<ShadowRoot | null, Element>(element, "shadowRoot");
export const scrollTopOf = reader<number, Element>(element, "scrollTop");
export const rectOf = method<[], DOMRect, Element>(element, "getBoundingClientRect");
export const htmlOf = reader<string, Element>(element, "innerHTML");
export const outerHTMLOf = reader<string, Element>(element, "outerHTML");
export const getAttribute = method<[string], string | null, Element>(element, "getAttribute");
export const hasAttribute = method<[string], boolean, Element>(element, "hasAttribute");
const hasAttributes = method<[], boolean, Element>(element, "hasAttributes");
/** The names of the attributes. `attributes` makes an object for each, and Chrome keeps it as long as the element. */
export const namesOf = method<[], string[], Element>(element, "getAttributeNames");
export const closest = method(element, "closest") as <E extends Element = Element>(el: Element, selector: string) => E | null;
export const matches = method<[string], boolean, Element>(element, "matches");
export const findOne = method(element, "querySelector") as <E extends Element = Element>(el: Element, selector: string) => E | null;
export const findAll = method(element, "querySelectorAll") as <E extends Element = Element>(el: Element, selector: string) => NodeListOf<E>;
export const setAttribute = method<[string, string], void, Element>(element, "setAttribute");
const removeAttribute = method<[string], void, Element>(element, "removeAttribute");
const getAttributeNS = method<[string | null, string], string | null, Element>(element, "getAttributeNS");
const hasAttributeNS = method<[string | null, string], boolean, Element>(element, "hasAttributeNS");
const removeAttributeNS = method<[string | null, string], void, Element>(element, "removeAttributeNS");
const setAttributeNode = method<[Attr], Attr | null, Element>(element, "setAttributeNode");
export const dispatch = method<[Event], boolean>(node, "dispatchEvent");
export { cloneNode as cloneOf, hasAttributeNS, removeAttribute, setAttributeNode };

export const isElement = (n: Node): n is Element => typeOf(n) === 1;

/** The element itself, if it matches, and all in it that match. */
export function findFrom(el: Element, selector: string): Element[] {
  const found = matches(el, selector) ? [el] : [];
  // Most elements are leaves, which need no query.
  return firstElementOf(el) ? found.concat(Array.from(findAll(el, selector))) : found;
}

/** The `data-key` of the row that the element is in. */
export function keyAround(el: Element): string | null {
  const row = closest(el, "[data-key]");
  return row && getAttribute(row, "data-key");
}

/** The element itself and all in it. */
export const elementsFrom = (el: Element): Element[] => (firstElementOf(el) ? [el, ...Array.from(findAll(el, "*"))] : [el]);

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
  set(target, "innerHTML", `<!---->${html}`);
  const first = firstOf(target);
  // A policy for Trusted Types can take the comment out.
  if (first && typeOf(first) === 8 && first.nodeValue === "") removeNode(first);
  if (target === el) return;
  nodesIn(el).forEach(removeNode);
  for (const n of nodesIn(target)) insertBefore(el, n, null);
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

/** The node itself, or the nearest one around it, that is one of these. */
export function nearest<T extends Node>(n: Node, nodes: { has(n: T): boolean }): T | undefined {
  for (let at: Node | null = n; at; at = parentOf(at)) if (nodes.has(at as T)) return at as T;
  return undefined;
}

/** Whether two elements have the same attributes, in the same order. */
export function sameAttributes(a: Element, b: Element): boolean {
  if (!hasAttributes(a) && !hasAttributes(b)) return true;
  const these = attributesOf(a);
  const those = attributesOf(b);
  if (these.length !== those.length) return false;
  for (let i = 0; i < these.length; i++) {
    if (these[i].name !== those[i].name || these[i].value !== those[i].value) return false;
  }
  return true;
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
