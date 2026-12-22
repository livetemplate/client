let parser: HTMLTemplateElement | undefined;

/**
 * The key that a row on the page has, for a key as the server writes it in the
 * HTML: `a&amp;b` gives `a&b`. The browser's parser reads it as an attribute
 * value, so the result is what `getAttribute` gives for the row. An attribute
 * and a text differ: `/?a=1&reg=2` stays as it is in an attribute only.
 *
 * Keys in the tree and in operations are compared as they are written. Decode
 * a key only to look for its row on the page.
 */
export function decodeKey(key: string): string {
  if (!/[&\r\0]/.test(key)) return key;
  parser ??= document.createElement("template");
  parser.innerHTML = `<i data-key="${key.replace(/"/g, "&#34;")}"></i>`;
  return parser.content.firstElementChild!.getAttribute("data-key")!;
}
