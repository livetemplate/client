/** The HTML that a row starts with, before its element: whitespace, or none. */
export function rowLead(statics: string[]): string {
  return /^[^<]*/.exec(statics[0])![0];
}

/**
 * The HTML that a row ends with, after its last element. A row can end with a
 * slot that is empty (`</b> {{if .New}}<i>new</i>{{end}}`), so this goes back
 * over the slots until there is a tag. `slot` gives the HTML of one.
 */
export function rowTrail(statics: string[], slot: (i: number) => string): string {
  let html = "";
  for (let i = statics.length - 1; i >= 0; i--) {
    html = statics[i] + html;
    if (i > 0 && !html.includes(">")) html = slot(i - 1) + html;
    if (html.includes(">")) break;
  }
  return html.slice(html.lastIndexOf(">") + 1);
}
