import { isVoidTag, leadingTag } from "../utils/html-tags";

/** The HTML that a row starts with, before its element: whitespace, or none. */
export function rowLead(statics: string[]): string {
  return /^[^<]*/.exec(statics[0])![0];
}

/**
 * The HTML after a row's element: whitespace, or more elements. A row can end
 * with a slot (`</b> {{if .New}}<i>new</i>{{end}}`), and `slot` gives the HTML of
 * one. Undefined for a row without its closing tag (`<li>text`), because what
 * comes last is then inside the row.
 */
export function rowTrail(
  statics: string[],
  slot: (i: number) => string
): string | undefined {
  const tag = leadingTag(statics[0]);
  if (!tag) return undefined;
  const close = isVoidTag(tag) ? ">" : `</${tag}`;
  let after = "";
  for (let i = statics.length - 1; i >= 0; i--) {
    const at = statics[i].lastIndexOf(close);
    if (at >= 0) return statics[i].slice(statics[i].indexOf(">", at) + 1) + after;
    after = (i > 0 ? slot(i - 1) : "") + statics[i] + after;
  }
  return undefined;
}
