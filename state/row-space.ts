/** The HTML that a row starts with, before its element: whitespace, or none. */
export function rowLead(statics: string[]): string {
  return /^[^<]*/.exec(statics[0])![0];
}

/**
 * The HTML that a row ends with, after its last element. A row can end with a
 * slot that is empty (`</b> {{if .New}}<i>new</i>{{end}}`). Only the rendered
 * row shows what comes last then.
 */
export function rowTrail(statics: string[], render: () => string): string {
  const last = statics[statics.length - 1];
  const html = last.includes(">") ? last : render();
  return html.slice(html.lastIndexOf(">") + 1);
}
