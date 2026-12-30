/** Each key and each scroll asks for one of a few names. */
const selectors = new Map<string, string>();

/** Escapes colons in attribute names for use in CSS attribute selectors. */
export function lvtSelector(attr: string, value?: string): string {
  if (value === undefined) {
    const known = selectors.get(attr) ?? `[${attr.replace(/:/g, "\\:")}]`;
    selectors.set(attr, known);
    return known;
  }
  const escaped = attr.replace(/:/g, "\\:");
  // Escape backslashes and double-quotes in the value to prevent CSS selector injection
  const safeValue = value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `[${escaped}="${safeValue}"]`;
}
