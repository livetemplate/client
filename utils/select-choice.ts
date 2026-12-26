/**
 * Run `update` on a select and keep its choice.
 *
 * An option that the server newly marks as selected wins. Otherwise the choice
 * stays, whether the user or the server made it, unless the server takes its
 * own mark away. Choices are compared by value, because an update can give an
 * option element another value.
 *
 * The browser changes the choice itself when an option comes or goes.
 */
export function keepChoice<T>(
  select: HTMLSelectElement | null,
  update: () => T
): T {
  if (!select) return update();
  if (select.multiple) return keepChoices(select, update);
  const marked = (): string[] =>
    Array.from(
      select.querySelectorAll<HTMLOptionElement>("option[selected]"),
      (option) => option.value
    );
  const before = marked();
  const chosen = select.options[select.selectedIndex];
  const value = chosen?.value;
  const byServer = chosen?.hasAttribute("selected");
  const result = update();

  const options = Array.from(select.options);
  const now = marked();
  const added = now.filter((v) => !before.includes(v)).pop();
  const want = added ?? (byServer && !now.includes(value) ? now.pop() : value);
  const pick =
    chosen && chosen.value === want && select.contains(chosen)
      ? chosen
      : options.find((option) => option.value === want) ??
        options.find((option) => option.hasAttribute("selected")) ??
        options.find((option) => !option.disabled);
  if (pick) pick.selected = true;
  return result;
}

/** With more than one choice, an option that the update changed shows what the server says. */
function keepChoices<T>(select: HTMLSelectElement, update: () => T): T {
  const before = new Map(Array.from(select.options, (option) => [option, option.outerHTML]));
  const result = update();
  for (const option of Array.from(select.options)) {
    const html = before.get(option);
    if (html !== undefined && html !== option.outerHTML) option.selected = option.hasAttribute("selected");
  }
  return result;
}
