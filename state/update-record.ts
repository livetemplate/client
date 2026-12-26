/**
 * What the client did with one update, for the record that core keeps.
 *
 * Core gives an update a number only when it records updates. Without a number,
 * nothing here runs. With one, the client sends its page, the changes of the
 * page and the places that it keeps on purpose back to core, which compares the
 * page with the correct one.
 */
import type { TreeNode, UpdateRules } from "../types";
import type { PageMessage } from "./decode";
import type { MergeRules } from "./merge";
import { ownedAttributes } from "../dom/client-owned-state";

/** What core takes in one message. */
const MAX_BYTES = 8 << 20;
const MAX_CHANGES = 2000;
const MAX_KEPT = 5000;
const MAX_NODE = 1000;
const REDACTED = "[data-lvt-redact]";

export type KeptBecause = "focus" | "guard" | "popover" | "datalist" | "page" | "redact";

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
/** The last update, when core has the page after it: that is the page before now. */
let last = 0;

/**
 * Each redacted element that an update saw, with all that was in it. An update
 * can take the mark off an element, and can leave its private text.
 */
const secret = new WeakSet<Node>();
let anySecret = false;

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

/** The attributes that wait until the user typed a date to its end. Core does not compare them. */
const waiting = new WeakMap<Element, Iterable<string>>();

export function holdAttributes(el: Element, names?: Iterable<string>): void {
  if (names) waiting.set(el, names);
  else waiting.delete(el);
}

export function visitElement(el: Element): void {
  left.delete(el);
}

/** The message to core about an update that the client left out. */
export function notApplied({ rule, update: { number } }: PageMessage): string {
  return pack({ number, page, rules: { o: [rule] }, none: "repair" });
}

const pack = (data: object) => JSON.stringify({ action: "__inspect__", data });

export class UpdateRecord {
  private readonly before: string | undefined;
  private readonly last = last;
  private readonly observer = new MutationObserver(() => {});
  private patch: PatchChange[] = [];
  /** The rules of Merge. */
  readonly merge: MergeRules = { u: [], v: [] };
  private tree: TreeNode | undefined;
  private leftOut = 0;

  constructor(
    private readonly root: Element,
    private readonly decoded: PageMessage,
    private readonly old: TreeNode
  ) {
    for (const el of redactedIn(root)) {
      anySecret = true;
      const walk = document.createTreeWalker(el);
      for (let n: Node | null = el; n; n = walk.nextNode()) secret.add(n);
    }
    if (last === 0) this.before = pageOf(root);
    last = 0; // until core gets this update
    this.observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
  }

  /** Merge is over, with the new tree. */
  merged(tree: TreeNode): void {
    this.tree = tree;
  }

  /** The morph is over. What changes now belongs to handlers, not to it. */
  endOfMorph(): void {
    const all = this.observer.takeRecords();
    this.leftOut = Math.max(0, all.length - MAX_CHANGES);
    this.patch = all.slice(0, MAX_CHANGES).map(changeOf);
    this.observer.disconnect();
  }

  /** The message to core. Without a page, `none` says why. */
  message({ ok, y, z, failed }: UpdateRules): string {
    const number = this.decoded.update.number!;
    const { u, v } = this.merge;
    const rules = { o: [this.decoded.rule], u: few(u), v: few(v), y: few(y), z };
    const said = { number, page, failed, rules };
    if (this.root.closest(REDACTED)) return pack({ ...said, none: "private" });
    const all: Record<string, unknown> = {
      ...said,
      changes: this.decoded.update.tree,
      treeBefore: this.last || !this.old.s ? undefined : this.old,
      tree: this.tree,
      last: this.last,
      before: this.before,
      after: pageOf(this.root),
      patch: this.patch,
      leftOut: this.leftOut,
      kept: keptIn(this.root),
    };
    // A character has at most 3 bytes, so only a long message has to be measured.
    const fits = (m: string) => m.length * 3 <= MAX_BYTES || new Blob([m]).size <= MAX_BYTES;
    let message = pack(all);
    for (const part of ["changes", "treeBefore", "tree", "before"] as const) {
      if (fits(message)) break;
      delete all[part];
      message = pack(all);
    }
    if (!fits(message)) return pack({ ...said, none: "size" });
    // Core takes the page and the tree of this record for the next one. After an error,
    // the tree here is not the one that the client keeps.
    if (ok) last = number;
    return message;
  }
}

const few = <T>(list: T[]): T[] => list.slice(0, MAX_CHANGES);

function redactedIn(root: Element): Element[] {
  const found = Array.from(root.querySelectorAll(REDACTED));
  if (root.closest(REDACTED)) found.push(root);
  return found;
}

/** The HTML of the live part. Private text never leaves the browser. */
function pageOf(root: Element): string {
  return withoutSecrets(root).innerHTML;
}

/** The element, or a copy without private text. */
function withoutSecrets(el: Element): Element {
  if (!anySecret && redactedIn(el).length === 0) return el;
  const copy = el.cloneNode(true) as Element;
  const [from, to] = [document.createTreeWalker(el), document.createTreeWalker(copy)];
  for (let n: Node | null = el, c: Node | null = copy; n && c; n = from.nextNode(), c = to.nextNode()) {
    if (secret.has(n)) hide(c);
  }
  for (const redacted of redactedIn(copy)) {
    redacted.textContent = "";
    hide(redacted);
  }
  return copy;
}

function hide(n: Node): void {
  if (n instanceof Element) n.removeAttribute("value");
  else n.nodeValue = "";
}

function changeOf(m: MutationRecord): PatchChange {
  const el = (m.target instanceof Element ? m.target : m.target.parentElement) as Element | null;
  const isSecret = secret.has(m.target) || el?.closest(REDACTED) != null;
  const html = (nodes: NodeList) =>
    Array.from(nodes, (n) => (isSecret || (secret.has(n) && !(n instanceof Element)) ? "" : short(htmlOf(n))));
  return {
    type: m.type,
    target: el ? nameOf(el) : "#detached",
    attr: m.attributeName ?? undefined,
    added: html(m.addedNodes),
    removed: html(m.removedNodes),
  };
}

function htmlOf(n: Node): string {
  return n instanceof Element ? withoutSecrets(n).outerHTML : n.textContent ?? "";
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
  const hasSecret = (el: Element) =>
    Array.from(el.childNodes).some((n) => secret.has(n) && !(n instanceof Element)) && !el.closest(REDACTED);
  for (const el of Array.from(root.querySelectorAll("*"))) {
    if (kept.length >= MAX_KEPT) break;
    const because = left.get(el) ?? (anySecret && hasSecret(el) ? "redact" : undefined);
    if (because) {
      kept.push({ path: pathOf(el, root), because });
      continue;
    }
    for (const attr of waiting.get(el) ?? []) kept.push({ path: pathOf(el, root), attr, because: "focus" });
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
