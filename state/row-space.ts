import { isVoidTag, leadingTag } from "../utils/html-tags";

/** The HTML that a row starts with, before its element: whitespace, or none. */
export function rowLead(statics: string[]): string {
  return /^[^<]*/.exec(statics[0])![0];
}

/** The HTML of one slot of a row. */
type SlotHtml = (i: number) => string;

/**
 * Gives the HTML after a row's element: whitespace, or more elements. A row can
 * end with a slot (`</b> {{if .New}}<i>new</i>{{end}}`), so it differs by row.
 * Undefined for rows without a closing tag (`<li>text`), because what comes last
 * is then inside the row.
 */
export interface RowEnd {
  (slot: SlotHtml): string;
  /** Whether it is the same for every row. */
  fixed: boolean;
}

export function rowEnd(statics: string[]): RowEnd | undefined {
  const tag = leadingTag(statics[0]);
  if (!tag) return undefined;
  const close = isVoidTag(tag) ? ">" : `</${tag}`;
  let first = statics.length - 1;
  while (first >= 0 && !statics[first].includes(close)) first--;
  if (first < 0) return undefined;
  const closing = statics[first];
  const start = closing.slice(closing.indexOf(">", closing.lastIndexOf(close)) + 1);
  const end = (slot: SlotHtml) => {
    let html = start;
    for (let i = first; i < statics.length - 1; i++) html += slot(i) + statics[i + 1];
    return html;
  };
  return Object.assign(end, { fixed: first === statics.length - 1 });
}
