import { findAll, hasAttribute, isInPage } from "../utils/read-node";

const RADIO = 'input[type="radio" i]';

type Radios = NodeListOf<HTMLInputElement>;

/**
 * The browser unticks one of two ticked buttons as soon as they are in one group, also
 * if one of them leaves it a moment later. And a ticked button can go, or come from a
 * different form. So this remembers the ticked buttons, and gives a function for the end
 * of the update: a group that lost its tick, or got one from a different form, shows the
 * one that the server marks.
 */
export function rememberTicks(root: Element): () => void {
  const ticked = Array.from(findAll(root, `${RADIO}:checked`) as Radios, (radio) => {
    const { form, name } = radio;
    return { radio, form, name };
  });
  return () => {
    const moved = new Set<HTMLInputElement>();
    const lost = ticked.filter(({ radio, form }) => {
      if (radio.form !== form) moved.add(radio);
      return !radio.checked || radio.form !== form || !isInPage(radio);
    });
    if (lost.length === 0) return;
    const groups = new Map<HTMLFormElement | null, Map<string, HTMLInputElement[]>>();
    for (const radio of Array.from(findAll(root, RADIO) as Radios)) {
      let names = groups.get(radio.form);
      if (!names) groups.set(radio.form, (names = new Map()));
      const group = names.get(radio.name);
      if (group) group.push(radio);
      else names.set(radio.name, [radio]);
    }
    const tick = (form: HTMLFormElement | null, name: string): void => {
      const group = name ? groups.get(form)?.get(name) ?? [] : [];
      const now = group.find((radio) => radio.checked);
      if (now && !moved.has(now)) return;
      const marked = group.filter((radio) => hasAttribute(radio, "checked")).pop();
      if (marked) marked.checked = true;
      else if (now) now.checked = false;
    };
    for (const { radio, form, name } of lost) {
      tick(form, name);
      if (isInPage(radio)) tick(radio.form, radio.name);
    }
  };
}
