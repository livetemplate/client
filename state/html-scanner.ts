import { isForeign, isInTable, leavesTable, OpenElements } from "./open-elements";

/** Elements whose content is text for the browser, whatever is in it. In an svg they are like the others. */
const RAW = new Set([
  "textarea", "title", "style", "script", "noscript", "iframe", "noembed", "noframes", "xmp", "plaintext",
]);

/** Elements that never get a mark, although they hold more than text. The content of a <template> is not in the page. */
const CLOSED = ["text", "template", ...RAW];

type Kind =
  | "content"
  | "tag" // in a tag, before the name of an attribute
  | "name" // after the first letter of that name
  | "equals"
  | "unquoted"
  | "quoted"
  | "comment"
  | "declaration" // <!DOCTYPE …>, <?…>, and what else ends at the first ">"
  | "cdata"
  | "raw";

/** A piece of HTML that ends in a place. */
export interface Scanned {
  from: Context;
  end: Context;
  tokens: Token[];
}

export interface Token {
  /** TEXT, COMMENT, or the name in small letters, with "/" before it for an end tag. */
  tag: string;
  /** How many elements are around it, from the start of the scan on. */
  depth: number;
  /** The end tag of an element that is not open, what the parser puts before a table, or what parsers read in two ways. */
  stray: boolean;
  /** A tag of an element that has no content, and no end tag. */
  empty: boolean;
  /** How many characters of the piece come after a tag. */
  left: number;
}

export const TEXT = "#text";
const COMMENT = "#comment";

interface Place {
  kind: Kind;
  /** The start of a tag, a comment or a character such as &amp; that the next piece goes on with. */
  rest: string;
  quote: string;
  /** The tag that is open, or the element with the raw text. In content, a <pre> that starts here. */
  tag: string;
  /** The elements around the place, from the start of the scan on. */
  open: string[];
  /** The formatting elements that the parser opens again. See OpenElements. */
  loose: string[];
  /** In a script: 1 after <!--, 2 after a <script> behind that. */
  escaped: number;
}

/** A place in HTML: what the browser does with the text that comes there. */
export class Context implements Place {
  readonly kind!: Kind;
  readonly rest!: string;
  readonly quote!: string;
  readonly tag!: string;
  readonly open!: string[];
  readonly loose!: string[];
  readonly escaped!: number;
  /** Whether an element or a comment can stand here. */
  readonly inContent: boolean;
  /** In an svg or a formula, where the rules of HTML elements do not count. */
  readonly isForeign: boolean;
  /** In a table, but in no cell. */
  readonly isInTable: boolean;

  constructor(place: Place) {
    Object.assign(this, place);
    this.inContent = place.kind === "content" && !place.rest && !CLOSED.some((tag) => place.open.includes(tag));
    this.isForeign = isForeign(place.open);
    this.isInTable = isInTable(place.open);
  }
}

const contexts = new Map<string, Context>();
/** Raw HTML with ever new open elements must not fill the memory. A template has far fewer places. */
const MOST_CONTEXTS = 10_000;

/** Equal places are one object, so `scanStatic` finds its results. A rest can be any text, so it is not kept. */
function contextOf(place: Place): Context {
  const { kind, rest, quote, tag, open, loose, escaped } = place;
  if (rest) return new Context(place);
  const key = [kind, quote, tag, open, loose, escaped].join("\0");
  let context = contexts.get(key);
  if (!context) {
    context = new Context(place);
    if (contexts.size < MOST_CONTEXTS) contexts.set(key, context);
  }
  return context;
}

export const CONTENT = contextOf({
  kind: "content", rest: "", quote: "", tag: "", open: [], loose: [], escaped: 0,
});

/** After <svg>. */
export const IN_SVG = contextOf({ ...CONTENT, open: ["svg"] });

/** After <table>. */
export const IN_TABLE = contextOf({ ...CONTENT, open: ["table"] });

const scans = new WeakMap<string[], Scanned[]>();

/** Scans one of the static texts of a node. The last result for it is kept. */
export function scanStatic(from: Context, statics: string[], i: number): Scanned {
  let known = scans.get(statics);
  if (!known) scans.set(statics, (known = []));
  let scanned = known[i];
  if (scanned?.from !== from) known[i] = scanned = scan(from, statics[i]);
  return scanned;
}

/** The browser drops a line break here, if no mark comes before it. */
export function dropsLineBreak({ kind, tag }: Context): boolean {
  return kind === "content" && tag !== "";
}

/** The same place after an element that opened and ended here. */
export function afterElement(place: Context): Context {
  return dropsLineBreak(place) ? contextOf({ ...place, tag: "" }) : place;
}

/** Whether the HTML of a value leaves the place as it is, with nothing but text in it. */
export function isOnlyText(from: Context, html: string): boolean {
  if (html === "") return true;
  if (from.kind === "content") {
    if (from.rest || from.tag || html.includes("<") || OPEN_CHARACTER.test(html)) return false;
    return !from.isInTable || !NOT_SPACE.test(html);
  }
  return from.kind === "quoted" && !html.includes(from.quote);
}

const NOT_SPACE = /[^ \t\n\f\r]/;
/** Such as `&notin`, which the next text can change: `&notin;` is another character. */
const OPEN_CHARACTER = /&#?[a-z0-9]*$/i;
/** A tag or a comment that can go on after the end of the text. */
const UNFINISHED = /^<(?:\/?[a-z][^\s/>]*|\/|!(?:--?-?|\[[CDAT]*)?)?$/i;
const TAG = /<(\/?[a-z][^\s/>]*)/iy;
const COMMENT_START = /<!--(-?>)?/y;
const COMMENT_END = /--!?>/g;
const RAW_UNFINISHED = /(?:<(?:!-?|\/?[a-z]*)|--?)$/i;
const IN_SCRIPT = /<!--|-->|<(\/?)script(?=[\s/>])/gi;

const SPACE = /\s/;
const endTags = new Map<string, RegExp>();

/** Follows the tokenizer of the HTML standard through one piece of HTML. */
export function scan(from: Context, html: string): Scanned {
  const text = from.rest + html;
  const tokens: Token[] = [];
  const elements = new OpenElements([...from.open], [...from.loose]);
  const { open, loose } = elements;
  const at: Place = { kind: from.kind, rest: "", quote: from.quote, tag: from.tag, open, loose, escaped: from.escaped };
  let i = 0;

  const find = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = i;
    return pattern.exec(text);
  };
  /** The rest of the text waits for the next piece. */
  const wait = (start: number): void => {
    at.rest = text.slice(start);
    i = text.length;
  };
  /** Goes after the first `end`, or waits if the text can stop in the middle of it. */
  const skipTo = (end: RegExpExecArray | null, unfinished: RegExp, next: Kind): void => {
    if (end) {
      i = end.index + end[0].length;
      at.kind = next;
    } else {
      wait(text.length - (unfinished.exec(text.slice(i))?.[0].length ?? 0));
    }
  };

  const add = (tag: string, depth = open.length, stray = false, empty = false): void => {
    tokens.push({ tag, depth, stray, empty, left: text.length - i });
  };

  const endOfTag = (selfClosing: boolean): void => {
    const { tag } = at;
    const name = tag.replace("/", "");
    if (tag === name && RAW.has(name) && !isForeign(open)) {
      // In a <select>, not each parser reads the content of these as text.
      const stray = leavesTable(open, tag) || (tag !== "script" && open.includes("select"));
      elements.endAt(tag);
      add(tag, open.length + 1, stray);
      at.kind = "raw";
      return;
    }
    if (tag === name) {
      const leaves = leavesTable(open, tag);
      const depth = elements.start(tag, selfClosing);
      add(tag, depth, leaves, depth > open.length);
    } else {
      const ends = elements.end(name) || RAW.has(name);
      add(tag, open.length, !ends);
    }
    at.kind = "content";
    at.tag = tag === "pre" || tag === "listing" ? tag : "";
  };

  const inText = (): void => {
    at.tag = "";
    const next = text.indexOf("<", i);
    if (next !== i) {
      const piece = text.slice(i, next < 0 ? undefined : next);
      add(TEXT, open.length, isInTable(open) && NOT_SPACE.test(piece));
      if (next < 0) return wait(text.length - (OPEN_CHARACTER.exec(piece)?.[0].length ?? 0));
    }
    i = next;
    if (UNFINISHED.test(text.slice(i, i + 200))) return wait(i);
    const tag = find(TAG);
    if (tag) {
      at.kind = "tag";
      at.tag = tag[1].toLowerCase();
      i += tag[0].length;
      return;
    }
    const comment = find(COMMENT_START);
    if (comment) {
      add(COMMENT);
      if (!comment[1]) at.kind = "comment";
      i += comment[0].length;
    } else if (text.startsWith("<![CDATA[", i)) {
      // Only an svg has it. In other HTML it ends at the first ">", so this is the longer one.
      add(COMMENT);
      at.kind = "cdata";
      i += 9;
    } else if (text.startsWith("</>", i)) {
      i += 3;
    } else if (/[!?/]/.test(text[i + 1])) {
      add(COMMENT);
      at.kind = "declaration";
      i += 2;
    } else {
      add(TEXT);
      i++;
    }
  };

  const inRaw = (): void => {
    const { tag } = at;
    if (tag === "plaintext") {
      i = text.length;
      return;
    }
    let end = tag === "script" ? IN_SCRIPT : endTags.get(tag);
    if (!end) endTags.set(tag, (end = new RegExp(`</${tag}(?=[\\s/>])`, "gi")));
    const found = find(end);
    if (!found) return skipTo(null, RAW_UNFINISHED, "raw");
    i = found.index + found[0].length;
    if (found[0] === "<!--") {
      at.escaped ||= 1;
      i -= 2; // <!--> is a start and an end
    } else if (found[0] === "-->") {
      at.escaped = 0;
    } else if (tag === "script" && !found[1]) {
      if (at.escaped) at.escaped = 2;
    } else if (at.escaped === 2) {
      at.escaped = 1;
    } else {
      at.kind = "tag";
      at.tag = `/${tag}`;
      at.escaped = 0;
    }
  };

  const inTag = (): void => {
    const c = text[i];
    if (c === ">" && at.kind !== "quoted") {
      i++;
      return endOfTag(false);
    }
    switch (at.kind) {
      case "tag":
        if (c === "/") {
          if (i + 1 === text.length) return wait(i);
          if (text[i + 1] === ">") {
            i += 2;
            return endOfTag(true);
          }
        } else if (!SPACE.test(c)) {
          at.kind = "name";
        }
        break;
      case "name":
        if (c === "=") at.kind = "equals";
        else if (c === "/") {
          at.kind = "tag";
          return;
        }
        break;
      case "equals":
        if (c === '"' || c === "'") {
          at.kind = "quoted";
          at.quote = c;
        } else if (!SPACE.test(c)) {
          at.kind = "unquoted";
        }
        break;
      case "unquoted":
        if (SPACE.test(c)) at.kind = "tag";
        break;
      case "quoted": {
        const end = text.indexOf(at.quote, i);
        i = end < 0 ? text.length - 1 : end;
        if (end >= 0) {
          at.kind = "tag";
          at.quote = "";
        }
      }
    }
    i++;
  };

  while (i < text.length) {
    if (at.kind === "content") inText();
    else if (at.kind === "raw") inRaw();
    else if (at.kind === "comment") skipTo(find(COMMENT_END), /(?:--!?|-)$/, "content");
    else if (at.kind === "declaration") skipTo(find(/>/g), /$/, "content");
    else if (at.kind === "cdata") skipTo(find(/]]>/g), /]{1,2}$/, "content");
    else inTag();
  }
  return { from, end: contextOf(at), tokens };
}

/** What is known of the HTML of one value. */
export interface Piece {
  from: Context;
  end: Context;
  /** The elements, texts and comments at the top of the HTML, or undefined if it does not show them. */
  shape: string | undefined;
  /** The number of elements in the shape. */
  elements: number | undefined;
}

let pieces = new Map<string, Piece>();
let piecesBefore = pieces;

/** The next update needs the pieces of this one, because most values stay. */
export function forgetPieces(): void {
  piecesBefore = pieces;
  pieces = new Map();
}

/** Scans the HTML of a value. */
export function pieceOf(from: Context, html: string): Piece {
  let piece = pieces.get(html) ?? piecesBefore.get(html);
  if (piece?.from !== from) {
    const { end, tokens } = scan(from, html);
    const top = end === afterElement(from) ? topOf(tokens, from.open.length) : undefined;
    piece = { from, end, shape: top?.join(), elements: top?.filter((tag) => !tag.startsWith("#")).length };
  }
  pieces.set(html, piece);
  return piece;
}

/** `outside` is the number of the elements around the tokens. */
function topOf(tokens: Token[], outside: number): string[] | undefined {
  const top: string[] = [];
  for (const { tag, depth: all, stray } of tokens) {
    const depth = all - outside;
    if (stray || depth < 0) return undefined;
    if (tag.startsWith("/")) continue;
    if (!tag.startsWith("#")) {
      if (depth < 1) return undefined; // it ended an element around it
      if (depth === 1) top.push(tag);
      // The texts of two tokens are one text.
    } else if (depth === 0 && !(tag === TEXT && top[top.length - 1] === TEXT)) top.push(tag);
  }
  return top;
}
