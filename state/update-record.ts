/**
 * What the client did with one update, for the record that core keeps.
 *
 * Core gives an update a number only when it records updates. Without a number,
 * nothing here runs. With one, the client sends its page, the changes of the
 * page and the places that it keeps on purpose back to core, which compares the
 * page with the correct one.
 */
import type { UpdateRules } from "../types";
import { ownedAttributes } from "../dom/client-owned-state";

/** Core refuses a larger message, and each place in it costs time there. */
const MAX_MESSAGE = 8 << 20;
const MAX_NODE = 1000;
const REDACTED = "[data-lvt-redact]";

export type KeptBecause = "focus" | "guard" | "popover" | "datalist" | "page";

interface Kept {
  path: string;
  attr?: string;
  because: KeptBecause;
}

interface PatchChange {
  type: string;
  target: string;
  attr?: string;
  added: string[];
  removed: string[];
}

/** One load of the page. Core pairs the answers of one page with it. */
const page = Math.random().toString(36).slice(2) || "0";
/** The last answer that went out: its page is the page before the next one. */
let last = 0;

/**
 * The elements that a morph left alone, and why. An element stays here until a
 * morph visits it again: a field keeps its old state also after the focus left
 * it.
 */
const left = new WeakMap<Element, KeptBecause>();

export function keepElement(el: Element, because: KeptBecause): false {
  left.set(el, because);
  return false;
}

export function visitElement(el: Element): void {
  left.delete(el);
}

export class UpdateRecord {
  private readonly before: string | undefined;
  private readonly observer = new MutationObserver(() => {});
  private patch: PatchChange[] = [];

  constructor(
    private readonly root: Element,
    private readonly number: number
  ) {
    if (last === 0) this.before = pageOf(root);
    this.observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
  }

  /** The morph is over. What changes now belongs to handlers, not to it. */
  endOfMorph(): void {
    this.patch = this.observer.takeRecords().map(changeOf);
    this.stop();
  }

  /** Also when the update failed. */
  stop(): void {
    this.observer.disconnect();
  }

  /** The message to core, or undefined when it is too large. */
  message(rules: UpdateRules): string | undefined {
    const message = JSON.stringify({
      action: "__inspect__",
      data: {
        number: this.number,
        page,
        last,
        before: this.before,
        after: pageOf(this.root),
        patch: this.patch,
        rules,
        kept: keptIn(this.root),
      },
    });
    if (message.length > MAX_MESSAGE) return undefined;
    last = this.number;
    return message;
  }
}

/** The HTML of the live part. Private text never leaves the browser. */
function pageOf(root: Element): string {
  if (!root.querySelector(REDACTED)) return root.innerHTML;
  const copy = root.cloneNode(true) as Element;
  empty(copy);
  return copy.innerHTML;
}

function empty(copy: Element): void {
  const redacted = Array.from(copy.querySelectorAll(REDACTED));
  if (copy.matches(REDACTED)) redacted.push(copy);
  for (const el of redacted) {
    el.textContent = "";
    el.removeAttribute("value");
  }
}

function changeOf(m: MutationRecord): PatchChange {
  const el = (m.target.nodeType === Node.ELEMENT_NODE ? m.target : m.target.parentElement) as Element | null;
  const redacted = el?.closest(REDACTED) != null;
  const html = (nodes: NodeList) =>
    Array.from(nodes, (n) => (redacted ? "" : short(nodeHTML(n))));
  return {
    type: m.type,
    target: el ? nameOf(el) : "#detached",
    attr: m.attributeName ?? undefined,
    added: html(m.addedNodes),
    removed: html(m.removedNodes),
  };
}

function nameOf(el: Element): string {
  const key = el.closest("[data-key]")?.getAttribute("data-key");
  return el.localName + (key == null ? "" : `[data-key=${short(key)}]`);
}

function nodeHTML(n: Node): string {
  if (n.nodeType !== Node.ELEMENT_NODE) return n.textContent ?? "";
  const el = n as Element;
  if (!el.matches(REDACTED) && !el.querySelector(REDACTED)) return el.outerHTML;
  const copy = el.cloneNode(true) as Element;
  empty(copy);
  return copy.outerHTML;
}

function short(text: string): string {
  return text.length <= MAX_NODE ? text : `${text.slice(0, MAX_NODE)}\u2026 (${text.length} characters)`;
}

/**
 * The places that the page keeps on purpose. A path has the tag of each element
 * from the root, with its place among those with this tag when there are
 * several: form/input[2].
 */
function keptIn(root: Element): Kept[] {
  const kept: Kept[] = [];
  const visit = (parent: Element, above: string): void => {
    const count = new Map<string, number>();
    for (const el of Array.from(parent.children)) {
      count.set(el.localName, (count.get(el.localName) ?? 0) + 1);
    }
    const seen = new Map<string, number>();
    for (const el of Array.from(parent.children)) {
      const tag = el.localName;
      const at = (seen.get(tag) ?? 0) + 1;
      seen.set(tag, at);
      const path = above + (count.get(tag)! > 1 ? `${tag}[${at}]` : tag);
      const because = left.get(el);
      if (because) {
        kept.push({ path, because });
        continue;
      }
      for (const attr of ownedAttributes(el)) kept.push({ path, attr, because: "page" });
      if (el.firstElementChild) visit(el, `${path}/`);
    }
  };
  visit(root, "");
  return kept;
}
