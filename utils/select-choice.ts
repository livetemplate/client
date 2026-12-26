import { nameOf } from "./read-node";

/**
 * Run `update` on a select and keep its choice.
 *
 * An option that the server newly marks as selected wins. Otherwise the choice
 * stays, whether the user or the server made it, unless the server takes its
 * own mark away. An option that goes is found again by its value, because the
 * update can give an option element another value.
 *
 * The browser changes the choice itself when an option comes or goes.
 */
export function keepChoice<T>(
  select: HTMLSelectElement | null,
  update: () => T
): T {
  if (!select) return update();
  if (select.multiple) return keepChoices(select, update);
  const marked = new Set(optionsOf(select).filter(isMarked).map((option) => option.value));
  const chosen = select.options[select.selectedIndex];
  const value = chosen?.value;
  const byServer = chosen !== undefined && isMarked(chosen);
  const result = update();
  if (select.multiple) {
    chooseAsNew(select);
    return result;
  }

  const options = optionsOf(select);
  const added = options.filter((option) => isMarked(option) && !marked.has(option.value));
  const same = byServer ? [] : options.filter((option) => option.value === value);
  const pick = added.pop() ?? (same.includes(chosen) ? chosen : same[0]) ?? firstChoice(select);
  if (pick) pick.selected = true;
  return result;
}

const optionsOf = (select: HTMLSelectElement): HTMLOptionElement[] => Array.from(select.options);
const isMarked = (option: HTMLOptionElement): boolean => option.hasAttribute("selected");

/** The option that the browser chooses in a new select. */
function firstChoice(select: HTMLSelectElement): HTMLOptionElement | undefined {
  const options = optionsOf(select);
  // A list of more than one line shows no choice at first.
  return options.filter(isMarked).pop() ?? (select.size > 1 ? undefined : options.find((option) => !option.disabled));
}

/** A select whose options came one after the other chooses as if it came from the parser. */
export function chooseAsNew(el: Element): void {
  if (nameOf(el) !== "SELECT") return;
  const select = el as HTMLSelectElement;
  const first = firstChoice(select);
  if (first && !select.multiple) first.selected = true;
  else for (const option of optionsOf(select)) option.selected = isMarked(option);
}

/** With more than one choice, an option that the update changed shows what the server says. */
function keepChoices<T>(select: HTMLSelectElement, update: () => T): T {
  const before = new Map(Array.from(select.options, (option) => [option, option.outerHTML]));
  const result = update();
  if (!select.multiple) {
    chooseAsNew(select);
    return result;
  }
  for (const option of optionsOf(select)) {
    const html = before.get(option);
    if (html !== undefined && html !== option.outerHTML) option.selected = isMarked(option);
  }
  return result;
}
