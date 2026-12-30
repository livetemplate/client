import type { NodeKeys } from "./node-key";
import { call, elementsIn, findAll, getAttribute, isElement, parentElementOf, parentOf } from "./read-node";

/**
 * The file inputs in which the user chose a file, for each element that updates
 * fill. A search at each update takes time on a page with many inputs.
 */
const chosenIn = new WeakMap<Element, Set<HTMLInputElement>>();

function chosenInputs(root: Element): Set<HTMLInputElement> {
  let chosen = chosenIn.get(root);
  if (!chosen) {
    const inputs = (chosen = new Set<HTMLInputElement>());
    const add = (el: EventTarget | null) => {
      if (el instanceof HTMLInputElement && el.files?.length) inputs.add(el);
    };
    findAll(root, 'input[type="file"]').forEach(add);
    call(root, "addEventListener", "change", (event) => add(event.target), true);
    chosenIn.set(root, inputs);
  }
  chosen.forEach((input) => {
    if (!input.isConnected || !input.files?.length) chosen.delete(input);
  });
  return chosen;
}

/** The keys of all rows around an input. */
function rowsAround(input: Element, nodeKeys: NodeKeys): string {
  const keys: string[] = [];
  for (let n: Node | null = input; n; n = parentOf(n)) {
    const key = isElement(n) && nodeKeys.of(n);
    if (key) keys.push(key);
  }
  return JSON.stringify(keys);
}

/** All file inputs, by their row, name and upload field, in the sequence of the page. */
function fileInputs(root: Element, nodeKeys: NodeKeys): Map<string, HTMLInputElement[]> {
  const places = new Map<string, HTMLInputElement[]>();
  for (const input of Array.from(findAll(root, 'input[type="file"]')) as HTMLInputElement[]) {
    const place = JSON.stringify([rowsAround(input, nodeKeys), input.getAttribute("name"), input.getAttribute("lvt-upload")]);
    places.set(place, [...(places.get(place) ?? []), input]);
  }
  return places;
}

/** Puts each input with a file back, if the update made a new input for the same place. */
function putBack(old: Map<string, HTMLInputElement[]>, now: Map<string, HTMLInputElement[]>): void {
  for (const [place, inputs] of old) {
    const fresh = now.get(place);
    if (fresh?.length !== inputs.length) continue;
    inputs.forEach((input, i) => {
      if (input.isConnected || !input.files?.length) return;
      for (const name of input.getAttributeNames()) if (!fresh[i].hasAttribute(name)) input.removeAttribute(name);
      for (const { name, value } of Array.from(fresh[i].attributes)) input.setAttribute(name, value);
      fresh[i].replaceWith(input);
    });
  }
}

/**
 * The elements beside an input without a name, and beside each one around it, up to its
 * row. If a new one comes in front, the page can show a different record there, and
 * nothing says for which one the file is. A row with a key in front says nothing.
 */
class Surroundings {
  private readonly before = new Map<Element, Set<Element>>();
  /** The elements in front of the first new one. */
  private readonly inFront = new Map<Element, Set<Element>>();

  constructor(
    private readonly root: Element,
    private readonly nodeKeys: NodeKeys
  ) {}

  remember(input: Element): void {
    for (const [, parent] of this.placesOf(input)) {
      if (!this.before.has(parent)) this.before.set(parent, new Set(elementsIn(parent)));
    }
  }

  areSame(input: Element): boolean {
    return this.placesOf(input).every(([el, parent]) => this.stayedInFront(parent).has(el));
  }

  /** An input with a name has none, because its name says which one it is. */
  private placesOf(input: Element): [Element, Element][] {
    const places: [Element, Element][] = [];
    if (getAttribute(input, "name")) return places;
    for (let el = input; el !== this.root && !this.nodeKeys.of(el); ) {
      const parent = parentElementOf(el);
      if (!parent) break;
      places.push([el, parent]);
      el = parent;
    }
    return places;
  }

  private stayedInFront(parent: Element): Set<Element> {
    let stayed = this.inFront.get(parent);
    if (!stayed) {
      const before = this.before.get(parent);
      const now = elementsIn(parent);
      const firstNew = now.findIndex((el) => !before?.has(el) && !this.nodeKeys.of(el));
      stayed = new Set(firstNew < 0 ? now : now.slice(0, firstNew));
      this.inFront.set(parent, stayed);
    }
    return stayed;
  }
}

/**
 * An update can move an input with its file into a different row, and that row can
 * be a different record. So this remembers the rows around each input with a file,
 * and returns a function that empties each input whose rows are different then. The
 * function calls onEmptied for each input that lost its files in the update. After an
 * update with sameRecords, an input also keeps its file when the update replaced it.
 */
export function rememberRows(
  root: Element,
  nodeKeys: NodeKeys,
  sameRecords: boolean,
  onEmptied: (input: HTMLInputElement) => void
): () => void {
  const before = Array.from(chosenInputs(root), (input) => [input, rowsAround(input, nodeKeys)] as const);
  const places = sameRecords && before.length > 0 ? fileInputs(root, nodeKeys) : undefined;
  // With the same records, a new element in front says nothing about the record of a file.
  const surroundings = sameRecords ? undefined : new Surroundings(root, nodeKeys);
  for (const [input] of before) surroundings?.remember(input);
  return () => {
    if (places) putBack(places, fileInputs(root, nodeKeys));
    for (const [input, rows] of before) {
      if (!input.isConnected) continue;
      const isSame = rowsAround(input, nodeKeys) === rows && (surroundings?.areSame(input) ?? true);
      // The update can also give the input a different type, and then it has no files.
      if (input.files?.length && !isSame) input.value = "";
      if (!input.files?.length) onEmptied(input);
    }
  };
}
