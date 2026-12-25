const TAGS = ["html", "body"] as const;

type Tag = (typeof TAGS)[number];
type Attributes = Record<string, string>;

/**
 * The attributes that the server gave to <html> and <body>. These tags are around
 * the live part of the page, so an update of it does not reach them. Only what the
 * server changes goes on the page: what a script added stays.
 */
export class PageTags {
  private readonly server: Record<Tag, Attributes>;

  /** At the start of the client, the page has the attributes of the server. */
  constructor() {
    this.server = { html: attributesOf(document, "html"), body: attributesOf(document, "body") };
  }

  /** After a link, the page gets the attributes of the new page. */
  goTo(doc: Document): void {
    for (const tag of TAGS) {
      const next = attributesOf(doc, tag);
      const old = this.server[tag];
      this.server[tag] = next;
      const el = document.querySelector(tag)!;
      for (const name of new Set([...Object.keys(old), ...Object.keys(next)])) {
        if (old[name] !== next[name]) change(el, doc.querySelector(tag)!, name, old[name], next[name]);
      }
    }
  }
}

function attributesOf(doc: Document, tag: Tag): Attributes {
  const all: Attributes = {};
  for (const { name, value } of Array.from(doc.querySelector(tag)!.attributes)) all[name] = value;
  return all;
}

function change(el: Element, from: Element, name: string, old = "", next?: string): void {
  if (name === "class") {
    const had = classes(old);
    const has = classes(next ?? "");
    el.classList.remove(...had.filter((c) => !has.includes(c)));
    el.classList.add(...has.filter((c) => !had.includes(c)));
    if (el.classList.length === 0 && next === undefined) el.removeAttribute("class");
  } else if (next === undefined) {
    el.removeAttribute(name);
  } else {
    // setAttribute refuses a name that the parser accepts, such as @click.
    el.setAttributeNode(document.importNode(from.getAttributeNode(name)!));
  }
}

const classes = (value: string): string[] => value.split(/\s+/).filter(Boolean);
