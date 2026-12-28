import { Changes } from "../../state/changes";
import { merge, type Merged } from "../../state/merge";
import { NeedsAllRows, PageMemory, patch, type PatchHooks } from "../../state/patch";
import { fullHTML, render, rowIdsOf, type Rendered } from "../../state/render";
import type { TreeNode } from "../../types";
import { NodeKeys } from "../../utils/node-key";
import { fill } from "../../utils/read-node";

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

export function parse(html: string, tag = "div"): HTMLElement {
  const el = document.implementation.createHTMLDocument("").createElement(tag);
  fill(el, html);
  return el;
}

/** The same elements in the same order. `toEqual` takes an equal new element for the old one. */
export function expectSame(got: Node[], wanted: Node[]): void {
  expect(got.map((n) => wanted.indexOf(n))).toEqual(wanted.map((_, i) => i));
}

/** Hooks of a page without rules: each question gets the answer that lets Patch go on. */
export function plainHooks(): PatchHooks {
  return {
    skip: (live) => live.hasAttribute("lvt-ignore"),
    guard: () => true,
    own: () => false,
    owned: () => [],
    before: () => {},
    added: () => {},
    many: () => {},
    fields: { update: (_live, _to, write) => write(), leaving: () => {}, typed: () => [], recordOf: () => undefined, isOther: () => false, wasSent: () => false },
  };
}

/** A page that changes only by Merge, Render and Patch. */
export class PatchPage {
  readonly keys = new NodeKeys();
  readonly memory = new PageMemory(this.keys);
  readonly hooks = plainHooks();
  readonly root: HTMLElement;
  tree: TreeNode;
  /** Of the last update. */
  rendered!: Rendered;
  lists: Merged["lists"] = new Map();
  /** Sees what a test changes between two updates, and during one. */
  private changes: Changes | undefined;
  /** How many updates needed all rows. */
  again = 0;

  /** The page comes as HTML, and then the first tree. `skipRows`: Render leaves out equal rows. */
  constructor(first: any, private readonly skipRows = true, tag = "div") {
    this.root = document.createElement(tag);
    this.root.setAttribute("data-lvt-id", "w");
    document.body.replaceChildren(this.root);
    this.tree = copy(first);
    this.root.innerHTML = fullHTML(this.tree);
    this.patch(render(this.tree));
  }

  send(message: any): void {
    const { tree, lists } = merge(this.tree, copy(message));
    this.show(tree, lists);
  }

  show(tree: TreeNode, lists: Merged["lists"] = new Map()): void {
    const old = this.tree;
    this.tree = tree;
    this.lists = lists;
    try {
      this.patch(render(tree, old, this.skipRows ? lists : undefined));
    } catch (err) {
      if (!(err instanceof NeedsAllRows)) {
        this.tree = old;
        throw err;
      }
      this.again++;
      this.patch(render(tree));
    }
  }

  private patch(rendered: Rendered): void {
    this.rendered = rendered;
    this.keys.update(rowIdsOf(this.tree));
    const changes = this.changes ?? new Changes(this.root);
    this.memory.touch(this.changes?.takeParents()?.keys());
    changes.patch();
    this.hooks.many = () => changes.many();
    try {
      patch(this.root, parse(rendered.html, this.root.localName), this.hooks, this.memory, rendered);
    } finally {
      this.memory.touchedInUpdate(changes.patched());
      changes.stop();
      this.changes = new Changes(this.root).watch();
    }
  }

  /** The page that the tree says. */
  want(): HTMLElement {
    return parse(fullHTML(this.tree), this.root.localName);
  }

  find<T extends Element = HTMLElement>(selector: string): T {
    return this.root.querySelector<T>(selector)!;
  }

  all(selector: string): Element[] {
    return Array.from(this.root.querySelectorAll(selector));
  }
}
