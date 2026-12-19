let parser: HTMLTemplateElement | undefined;

/**
 * The text that the browser shows for this HTML text: entities are decoded, and
 * a line break is one character.
 */
export function decodeHtml(html: string): string {
  if (!/[&\r]/.test(html)) return html;
  parser ??= document.createElement("template");
  parser.innerHTML = html;
  return parser.content.textContent ?? "";
}
