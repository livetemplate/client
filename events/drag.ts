import { closest } from "../dom/form-methods";

/** The key of the row that the element is in. */
const keyAround = (el: Element): string | null => closest(el, "[data-key]")?.getAttribute("data-key") ?? null;

/** Only for a drop in the same app. As text/plain, the key would also reach other apps. */
const KEY_TYPE = "application/x-lvt-key";

/** What the browser needs during the event itself, also if no action goes out: without it, there is no drop. */
export function prepareDrag(e: DragEvent, element: Element): void {
  const { dataTransfer } = e;
  switch (e.type) {
    case "dragstart":
      dataTransfer?.setData(KEY_TYPE, keyAround(element) ?? "");
      if (dataTransfer) dataTransfer.effectAllowed = "move";
      break;
    case "dragover":
      e.preventDefault();
      if (dataTransfer) dataTransfer.dropEffect = "move";
      break;
    case "drop":
      e.preventDefault();
  }
}

/** Does the pointer only move between two parts of the element? */
export function staysInside(e: DragEvent, element: Element): boolean {
  if (e.type !== "dragenter" && e.type !== "dragleave") return false;
  return e.relatedTarget instanceof Node && Node.prototype.contains.call(element, e.relatedTarget);
}

/** The row that the user dragged and the one under it. */
export function draggedKeys(e: DragEvent, element: Element): [string, string][] {
  const keys: [string, string][] = [
    ["dragSourceKey", e.dataTransfer?.getData(KEY_TYPE) ?? ""],
    ["dragTargetKey", keyAround(element) ?? ""],
  ];
  return keys.filter(([, key]) => key);
}
