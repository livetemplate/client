import { call, classesOf, getAttribute, removeAttribute, setAttributeNode } from "../utils/read-node";

const TAGS = ["html", "body"] as const;

type Tag = (typeof TAGS)[number];
type Attributes = Record<string, string>;

/** The attributes that an update changes. null removes one. */
export type ChangedTags = { [tag in Tag]?: Record<string, string | null> };

/**
 * The attributes that the server gave to <html> and <body>. These tags are around
 * the live part of the page, so an update of it does not reach them. Only what the
 * server changes goes on the page: what a script added stays.
 */
export class PageTags {
  private readonly server: Record<Tag, Attributes>;

  /**
   * A script in the head can change the tags before the client starts. So if an
   * update can change a tag, the wrapper has what the server gave to it.
   */
  constructor(wrapper: Element) {
    const given: { [tag in Tag]?: Attributes } = JSON.parse(getAttribute(wrapper, "data-lvt-tags") ?? "{}");
    this.server = {
      html: given.html ?? attributesOf(document, "html"),
      body: given.body ?? attributesOf(document, "body"),
    };
  }

  /** After a link, the page gets the attributes of the new page. */
  goTo(doc: Document): void {
    for (const tag of TAGS) this.give(tag, attributesOf(doc, tag));
  }

  /** An update has the attributes that changed. With a full tree, it has all of a tag. */
  update(tags: ChangedTags, full: boolean): void {
    for (const tag of TAGS) {
      const changed = tags[tag];
      if (!changed) continue;
      const next: Attributes = Object.assign(Object.create(null), full ? null : this.server[tag]);
      for (const [name, value] of Object.entries(changed)) {
        if (value === null) delete next[name];
        else next[name] = value;
      }
      this.give(tag, next);
    }
  }

  private give(tag: Tag, next: Attributes): void {
    const old = this.server[tag];
    this.server[tag] = next;
    const el = document.querySelector(tag)!;
    for (const name of new Set([...Object.keys(old), ...Object.keys(next)])) {
      if (old[name] !== next[name]) change(el, name, old[name], next[name]);
    }
  }
}

function attributesOf(doc: Document, tag: Tag): Attributes {
  const all: Attributes = Object.create(null);
  for (const { name, value } of Array.from(doc.querySelector(tag)!.attributes)) all[name] = value;
  return all;
}

function change(el: Element, name: string, old = "", next?: string): void {
  if (name === "class") {
    const had = classes(old);
    const has = classes(next ?? "");
    classesOf(el).remove(...had.filter((c) => !has.includes(c)));
    classesOf(el).add(...has.filter((c) => !had.includes(c)));
    if (classesOf(el).length === 0 && next === undefined) removeAttribute(el, "class");
  } else if (next === undefined) {
    removeAttribute(el, name);
  } else {
    // setAttribute refuses a name that the parser accepts, such as @click.
    const parsed = document.createElement("div");
    parsed.innerHTML = `<i ${name}=""></i>`;
    const holder = parsed.firstElementChild as HTMLDivElement;
    const attribute = holder.removeAttributeNode(holder.attributes[0]);
    attribute.value = next;
    setAttributeNode(el, attribute);
  }
}

const classes = (value: string): string[] => value.split(/\s+/).filter(Boolean);
