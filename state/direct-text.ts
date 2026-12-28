import type { TreeNode } from "../types";
import { closest, findAll, isInPage, parentElementOf } from "../utils/read-node";

/** One text of the page, from tag to tag, before and after a message changed a slot in it. */
interface Changed {
  /** Undefined if a part of it is no plain text. */
  was: string | undefined;
  now: string | undefined;
}

/** The text nodes of these texts. If there are more, nobody knows which one is which. */
interface Known {
  at: readonly string[];
  nodes: readonly Text[];
}

/** What Patch wrote in a text node. */
export type TextWrite = readonly [node: ChildNode, was: string | null, now: string | null];

/** The browser reads a text in these in its own way, or a field shows it. */
const SPECIAL = "select,option,datalist,textarea,pre,listing,xmp,script,style,title,template,noscript,iframe,[contenteditable]";
/** Chrome makes more text nodes of a longer text. */
const LONG = 60_000;

/**
 * Most updates of a small page change one text, for example a count. The first time, the
 * client compares the page and learns which text node has the slot. After that it writes the
 * text there, if nothing else can differ from the page of the server. It forgets all at each
 * update that changes more than texts, and if a script changed the page.
 */
export class DirectTexts {
  /** By the place of the text in the tree. */
  private known = new Map<string, Known>();

  forget(): void {
    if (this.known.size > 0) this.known = new Map();
  }

  /** The text nodes and their new texts. Undefined if the message has something else, or if one is not known. */
  find(old: TreeNode, now: TreeNode, message: TreeNode): [Text, string][] | undefined {
    if (this.known.size === 0) return undefined;
    const changed = textsIn(old, now, message);
    if (!changed) return undefined;
    const writes: [Text, string][] = [];
    const done: Known[] = [];
    for (const [at, { was, now: text }] of changed) {
      const known = this.known.get(at);
      if (!known || text === undefined) return undefined;
      if (known.at.length > 1) {
        if (done.includes(known)) continue;
        done.push(known);
        // Nobody knows which one is which, so all must get the same.
        if (known.at.some((other) => changed.get(other)?.now !== text)) return undefined;
      }
      for (const node of known.nodes) {
        if (node.data !== was) return undefined;
        writes.push([node, text]);
      }
    }
    return writes;
  }

  /**
   * An update changed nothing but these texts, and before it the page was as the old tree
   * says. A text can be missing in `writes`, for example with lvt-ignore. Then an equal one
   * can be of a different slot, so it counts only if each of the slots has one.
   */
  learn(root: Element, old: TreeNode, now: TreeNode, message: TreeNode, writes: readonly TextWrite[]): void {
    const changed = textsIn(old, now, message);
    if (!changed || findAll(root, "[lvt-guard]").length) return this.forget();
    const alike = new Map<string, string[]>();
    for (const [at, { was, now: text }] of changed) {
      if (was === undefined || text === undefined) return;
      const both = `${was}<${text}`;
      alike.set(both, [...(alike.get(both) ?? []), at]);
    }
    alike.forEach((at, both) => {
      const nodes = writes.filter(([, a, b]) => `${a}<${b}` === both).map(([node]) => node);
      if (nodes.length === at.length && nodes.every(isPlain)) for (const one of at) this.known.set(one, { at, nodes });
    });
  }
}

/** The browser reads and shows it as the template has it, and the client sees when a script changes it. */
function isPlain(node: ChildNode): node is Text {
  const parent = parentElementOf(node);
  return node instanceof Text && !!parent && isInPage(node) && !closest(parent, SPECIAL);
}

/** Undefined if the message changes something that is no text. */
function textsIn(old: any, now: any, message: any, path = "", into = new Map<string, Changed>()): Map<string, Changed> | undefined {
  for (const slot in message) {
    const [was, value] = [old[slot], message[slot]];
    if (typeof value === "string") {
      if (typeof was !== "string") return undefined;
      if (value === was) continue;
      const from = textAround(old, +slot);
      // Two slots can be in one text.
      into.set(`${path}.${from ? from.at : slot}`, { was: from?.text, now: textAround(now, +slot)?.text });
    } else {
      const isPart = value && typeof value === "object" && !Array.isArray(value) && !value.s && !value.d;
      if (!isPart || !was || typeof was !== "object" || was.d || !textsIn(was, now[slot], value, `${path}.${slot}`, into)) return undefined;
    }
  }
  return into;
}

/** The text from the tag before the slot to the tag after it, with the other slots in it. */
function textAround(part: any, slot: number): { at: number; text: string } | undefined {
  const { s } = part;
  if (!s || !(slot + 1 < s.length)) return undefined;
  let text = part[slot];
  let from = slot;
  for (; !s[from].includes(">"); from--) {
    if (from === 0 || typeof part[from - 1] !== "string") return undefined;
    text = part[from - 1] + s[from] + text;
  }
  const start = s[from].lastIndexOf(">");
  if (start < s[from].lastIndexOf("<")) return undefined;
  text = s[from].slice(start + 1) + text;
  let to = slot + 1;
  for (; !s[to].includes("<"); to++) {
    if (to + 1 === s.length || typeof part[to] !== "string") return undefined;
    text += s[to] + part[to];
  }
  text += s[to].slice(0, s[to].indexOf("<"));
  // The browser shows it as it is, and never leaves the text node out.
  return text.length < LONG && !/[<>&\r\0]/.test(text) && text.trim() !== "" ? { at: from, text } : undefined;
}
