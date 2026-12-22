/**
 * Run `update` on options of a select and keep its choice.
 *
 * An option that the server newly marks as selected wins. Otherwise the choice
 * stays, whether the user or the server made it, unless the server takes its
 * own mark away. Choices are compared by value, because an update can give an
 * option element another value.
 *
 * morphdom clears the choice when it updates an option, and sets it again only
 * when it updates the whole select. With `force`, the choice is the server's.
 */
export function keepChoice<T>(
  select: HTMLSelectElement | null,
  update: () => T,
  force = false
): T {
  if (!select || select.multiple) return update();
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
  const want = force
    ? now.pop()
    : added ?? (byServer && !now.includes(value) ? now.pop() : value);
  const pick =
    chosen && chosen.value === want && select.contains(chosen)
      ? chosen
      : options.find((option) => option.value === want) ??
        options.find((option) => option.hasAttribute("selected")) ??
        options.find((option) => !option.disabled);
  if (pick) pick.selected = true;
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
