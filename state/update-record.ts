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
  /**
   * The redacted elements before the morph, with all that is in them. The morph
   * can take the mark off an element before it removes the text.
   */
  private readonly secret = new Set<Node>();

  constructor(
    private readonly root: Element,
    private readonly number: number
  ) {
    for (const el of redactedIn(root)) {
      const walk = document.createTreeWalker(el);
      for (let n: Node | null = el; n; n = walk.nextNode()) this.secret.add(n);
    }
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
    this.patch = this.observer.takeRecords().map((m) => this.changeOf(m));
    this.stop();
  }

  private changeOf(m: MutationRecord): PatchChange {
    const el = (m.target.nodeType === Node.ELEMENT_NODE ? m.target : m.target.parentElement) as Element | null;
    const redacted = this.secret.has(m.target) || el?.closest(REDACTED) != null;
    const html = (nodes: NodeList) =>
      Array.from(nodes, (n) => (redacted ? "" : short(this.htmlOf(n))));
    return {
      type: m.type,
      target: el ? nameOf(el) : "#detached",
      attr: m.attributeName ?? undefined,
      added: html(m.addedNodes),
      removed: html(m.removedNodes),
    };
  }

  private htmlOf(n: Node): string {
    const mark = (el: Node) => el instanceof Element && el.matches(REDACTED);
    if (this.secret.size > 0) {
      const walk = document.createTreeWalker(n);
      for (let c: Node | null = n; c; c = walk.nextNode()) {
        // Private, and withoutSecrets does not see it.
        if (this.secret.has(c) && !mark(c) && !(c.parentElement?.closest(REDACTED))) return "";
      }
    }
    return n instanceof Element ? withoutSecrets(n).outerHTML : n.textContent ?? "";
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

/** The redacted elements in a part of the page, which can be one itself. */
function redactedIn(root: Element): Element[] {
  const found = Array.from(root.querySelectorAll(REDACTED));
  if (root.closest(REDACTED)) found.push(root);
  return found;
}

/** The HTML of the live part. Private text never leaves the browser. */
function pageOf(root: Element): string {
  return withoutSecrets(root).innerHTML;
}

/** The element, or a copy with empty redacted elements. */
function withoutSecrets(el: Element): Element {
  if (redactedIn(el).length === 0) return el;
  const copy = el.cloneNode(true) as Element;
  for (const redacted of redactedIn(copy)) {
    redacted.textContent = "";
    redacted.removeAttribute("value");
  }
  return copy;
}

function nameOf(el: Element): string {
  const key = el.closest("[data-key]")?.getAttribute("data-key");
  return el.localName + (key == null ? "" : `[data-key=${short(key)}]`);
}

function short(text: string): string {
  return text.length <= MAX_NODE ? text : `${text.slice(0, MAX_NODE)}\u2026 (${text.length} characters)`;
}

/** The places that the page keeps on purpose. */
function keptIn(root: Element): Kept[] {
  const kept: Kept[] = [];
  for (const el of Array.from(root.querySelectorAll("*"))) {
    const because = left.get(el);
    if (because) {
      kept.push({ path: pathOf(el, root), because });
      continue;
    }
    for (const attr of ownedAttributes(el)) {
      kept.push({ path: pathOf(el, root), attr, because: "page" });
    }
  }
  return kept;
}

/**
 * The tag of each element from the root, with its place among those with this
 * tag when there are several: form/input[2]. Core makes the same path.
 */
function pathOf(el: Element, root: Element): string {
  const parent = el.parentElement!;
  const same = Array.from(parent.children).filter((c) => c.localName === el.localName);
  const tag = same.length > 1 ? `${el.localName}[${same.indexOf(el) + 1}]` : el.localName;
  return parent === root ? tag : `${pathOf(parent, root)}/${tag}`;
}
