import { nodeKey } from "./node-key";

/** Input types that hold no value of the user's own: hidden ones mirror
 * their attribute, and buttons hold none. */
const UNKEYED_TYPES = new Set(["hidden", "submit", "button", "reset", "image"]);

const CONTROLS = "input[name], textarea[name]";

/**
 * The key a named form control pairs by in a morph, or undefined for an
 * element that is not one. It is the control's name, with the value for a
 * checkbox or radio (each option of a group pairs on its own), scoped by
 * the nearest keyed ancestor (a range row), so a field repeated in each row
 * gets a key of its own.
 *
 * Only attributes are read, never el.form: during a morph, live and new
 * nodes can sit in one form.
 */
export function controlKey(el: Element): string | undefined {
  const tag = el.tagName;
  if (tag !== "INPUT" && tag !== "TEXTAREA") return undefined;
  const name = el.getAttribute("name");
  if (!name) return undefined;
  const type = (el.getAttribute("type") || "text").toLowerCase();
  if (tag === "INPUT" && UNKEYED_TYPES.has(type)) return undefined;
  let scope = "";
  // Stop at the LiveTemplate wrapper: the new tree of a morph has no
  // ancestors above it, so a key from above would differ between trees.
  for (let p = el.parentElement; p && !p.hasAttribute("data-lvt-id"); p = p.parentElement) {
    const k = nodeKey(p);
    if (k) {
      scope = k;
      break;
    }
  }
  let key = `lvt-ctl:${scope}|${name}`;
  if (type === "checkbox" || type === "radio") {
    key += "=" + (el.getAttribute("value") ?? "on");
  }
  return key;
}

/**
 * How often each control key occurs, the highest count over the roots. A
 * morph uses a control's key only when it occurs once in both trees: two
 * fields that share a key pair by position, as unkeyed elements do.
 */
export function countControlKeys(...roots: ParentNode[]): Map<string, number> {
  const highest = new Map<string, number>();
  for (const root of roots) {
    const counts = new Map<string, number>();
    root.querySelectorAll(CONTROLS).forEach((el) => {
      const key = controlKey(el);
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    });
    counts.forEach((n, key) => highest.set(key, Math.max(n, highest.get(key) ?? 0)));
  }
  return highest;
}

/** Whether root holds a control that could get a key. */
export function hasNamedControl(root: ParentNode): boolean {
  return root.querySelector(CONTROLS) !== null;
}
