import { findAll, hasAttribute, isInPage } from "./read-node";

const RADIO = 'input[type="radio" i]';

/**
 * The browser unticks one of two ticked buttons as soon as they are in one group, also
 * if one of them leaves it a moment later. And a ticked button can go, with the pick of
 * the user. So this remembers the ticked buttons, and gives a function for the end of the
 * update: a group that lost its tick gets the one that the server marks.
 */
export function rememberTicks(root: Element): () => void {
  const ticked = Array.from(findAll(root, `${RADIO}:checked`) as NodeListOf<HTMLInputElement>, (radio) => {
    const { form, name } = radio;
    return { radio, form, name };
  });
  return () => {
    const lost = ticked.filter(({ radio, form }) => !radio.checked || radio.form !== form || !isInPage(radio));
    if (lost.length === 0) return;
    const groups = new Map<HTMLFormElement | null, Map<string, HTMLInputElement[]>>();
    for (const radio of Array.from(findAll(root, RADIO) as NodeListOf<HTMLInputElement>)) {
      let names = groups.get(radio.form);
      if (!names) groups.set(radio.form, (names = new Map()));
      const group = names.get(radio.name);
      if (group) group.push(radio);
      else names.set(radio.name, [radio]);
    }
    const tick = (form: HTMLFormElement | null, name: string): void => {
      const group = name ? groups.get(form)?.get(name) ?? [] : [];
      if (group.some((radio) => radio.checked)) return;
      const marked = group.filter((radio) => hasAttribute(radio, "checked")).pop();
      if (marked) marked.checked = true;
    };
    for (const { radio, form, name } of lost) {
      tick(form, name);
      if (isInPage(radio)) tick(radio.form, radio.name);
    }
  };
}
