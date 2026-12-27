import type { TreeNode } from "../types";
import { closest, findAll, parentElementOf } from "../utils/read-node";

/** One text of the page, from tag to tag, before and after a message changed a slot in it. */
interface Changed {
  /** The path of the slot. */
  at: string;
  /** Undefined if a part of it is no plain text. */
  was: string | undefined;
  now: string | undefined;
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
 * update that changes more than texts.
 */
export class DirectTexts {
  /** The text nodes, by the path of a slot in them. */
  private nodes = new Map<string, Text>();

  forget(): void {
    if (this.nodes.size > 0) this.nodes = new Map();
  }

  /** The text nodes and their new texts. Undefined if the message has something else, or if one is not known. */
  find(old: TreeNode, now: TreeNode, message: TreeNode): [Text, string][] | undefined {
    if (this.nodes.size === 0) return undefined;
    const changed = textsIn(old, now, message);
    if (!changed) return undefined;
    const writes: [Text, string][] = [];
    for (const { at, was, now: text } of changed) {
      const node = this.nodes.get(at);
      if (!node || text === undefined || node.data !== was) return undefined;
      writes.push([node, text]);
    }
    return writes;
  }

  /** An update changed nothing but these texts. */
  learn(root: Element, old: TreeNode, now: TreeNode, message: TreeNode, writes: readonly TextWrite[]): void {
    const changed = textsIn(old, now, message);
    if (!changed || findAll(root, "[lvt-guard]").length) return this.forget();
    for (const { at, was, now: text } of changed) {
      if (was === undefined || text === undefined) continue;
      const found = writes.filter(([, a, b]) => a === was && b === text);
      const [node] = found[0] ?? [];
      // Two texts of the page can change from the same text to the same text.
      const parent = node && parentElementOf(node);
      if (found.length === 1 && node instanceof Text && !(parent && closest(parent, SPECIAL))) this.nodes.set(at, node);
    }
  }
}

/** Undefined if the message changes something that is no text. */
function textsIn(old: any, now: any, message: any, path = "", into: Changed[] = []): Changed[] | undefined {
  for (const slot in message) {
    const [was, value] = [old[slot], message[slot]];
    const at = `${path}.${slot}`;
    if (typeof value === "string") {
      if (typeof was !== "string") return undefined;
      if (value !== was) into.push({ at, was: textAround(old, +slot), now: textAround(now, +slot) });
    } else {
      const isPart = value && typeof value === "object" && !Array.isArray(value) && !value.s && !value.d;
      if (!isPart || !was || typeof was !== "object" || was.d || !textsIn(was, now[slot], value, at, into)) return undefined;
    }
  }
  return into;
}

/** The text from the tag before the slot to the tag after it, with the other slots in it. */
function textAround(part: any, slot: number): string | undefined {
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
  return text.length < LONG && !/[<>&\r\0]/.test(text) && text.trim() !== "" ? text : undefined;
}
