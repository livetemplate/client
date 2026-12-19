/**
 * Run `update` on options of a select and keep its choice. The server's choice
 * wins if it newly marks an option as selected. Otherwise the option chosen
 * before stays, whether the user or the server chose it.
 *
 * morphdom clears the choice when it updates an option, and sets it again only
 * when it updates the whole select.
 */
export function keepChoice<T>(select: HTMLSelectElement | null, update: () => T): T {
  if (!select || select.multiple) return update();
  const chosen = select.options[select.selectedIndex];
  const marked = new Set(select.querySelectorAll("option[selected]"));
  const result = update();
  const newlyMarked = Array.from(
    select.querySelectorAll<HTMLOptionElement>("option[selected]")
  ).filter((option) => !marked.has(option));
  const pick = newlyMarked.pop() ?? chosen;
  if (pick && select.contains(pick)) pick.selected = true;
  return result;
}

/**
 * Make each option of a rebuilt select say only what its HTML says. A select
 * that shows one choice picks its first option when none is marked.
 */
export function unpickDefault(select: HTMLSelectElement): void {
  select.multiple = true;
  for (const option of Array.from(select.options)) {
    option.selected = option.hasAttribute("selected");
  }
}
