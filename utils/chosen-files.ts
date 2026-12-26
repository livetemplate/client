import { parentOf } from "../dom/form-methods";
import type { NodeKeys } from "./node-key";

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
    root.querySelectorAll('input[type="file"]').forEach(add);
    root.addEventListener("change", (event) => add(event.target), true);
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
    const key = n instanceof Element && nodeKeys.of(n);
    if (key) keys.push(key);
  }
  return JSON.stringify(keys);
}

/** All file inputs, by their row, name and upload field, in the sequence of the page. */
function fileInputs(root: Element, nodeKeys: NodeKeys): Map<string, HTMLInputElement[]> {
  const places = new Map<string, HTMLInputElement[]>();
  for (const input of Array.from(root.querySelectorAll<HTMLInputElement>('input[type="file"]'))) {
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
  return () => {
    if (places) putBack(places, fileInputs(root, nodeKeys));
    for (const [input, rows] of before) {
      if (!input.isConnected) continue;
      // The update can also give the input a different type, and then it has no files.
      if (input.files?.length && rowsAround(input, nodeKeys) !== rows) input.value = "";
      if (!input.files?.length) onEmptied(input);
    }
  };
}
