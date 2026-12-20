/** Elements that have no content and no closing tag. */
const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta",
  "source", "track", "wbr",
]);

export function isVoidTag(tag: string): boolean {
  return VOID_TAGS.has(tag.toLowerCase());
}

/** The tag name that a piece of template HTML starts with, or undefined. */
export function leadingTag(html: string): string | undefined {
  return /^\s*<([a-zA-Z][^\s/>]*)/.exec(html)?.[1];
}

/** An element with one attribute and no content, as HTML. */
export function emptyElement(tag: string, attr: string, value: string): string {
  const open = `<${tag} ${attr}="${value}">`;
  return isVoidTag(tag) ? open : `${open}</${tag}>`;
}

/**
 * Whether a slot is all that the template puts in its parent element: an
 * opening tag comes right before it and a closing tag right after it. False
 * when the statics do not show it for certain.
 */
export function slotFillsParent(statics: string[], slot: number): boolean {
  const before = statics[slot]?.trimEnd();
  const after = statics[slot + 1]?.trimStart();
  if (!before?.endsWith(">") || !after?.startsWith("</")) return false;
  // The tag can start before an earlier slot: <ul class="{{.Class}}">.
  const html = statics.slice(0, slot).join("") + before;
  const tag = html.slice(html.lastIndexOf("<"));
  const name = /^<([a-zA-Z][^\s/>]*)(?:[^"'>]|"[^"]*"|'[^']*')*>$/.exec(tag)?.[1];
  return (
    name !== undefined && !tag.endsWith("/>") && !isVoidTag(name)
  );
}
