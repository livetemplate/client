import { isVoidTag } from "../utils/html-tags";

const words = (text: string): Set<string> => new Set(text.split(" "));

const HEADINGS = "h1 h2 h3 h4 h5 h6";
const TABLE_PARTS = "tbody thead tfoot caption colgroup col";
const TABLE_TAGS = words(`table tr td th ${TABLE_PARTS}`);

/** In these the parser takes only parts of a table. It puts all else before the table. */
const TABLES = words("table tbody thead tfoot tr");
const FOR_TABLES = new Set([...TABLE_TAGS, "style", "script", "template"]);

/** If the parent of these ends before them, the parser opens them again after it. */
const FORMATTING = words("a b big code em font i nobr s small strike strong tt u");

/** No tag in one of these ends an element around it. */
const SCOPES = words("table td th caption object marquee applet template select foreignobject desc title");

/** The end tags of other elements do not go through these. */
const SPECIAL = words(
  "address article aside blockquote button center dd details dialog dir div dl dt fieldset figcaption figure footer form " +
    `header hgroup hr li listing main menu nav ol p pre search section summary ul ${HEADINGS} ` +
    `tr ${TABLE_PARTS} ${[...SCOPES].join(" ")}`
);

const ENDS_P = words(
  "address article aside blockquote center dd details dialog dir div dl dt fieldset figcaption figure footer form " +
    `header hgroup hr li listing main menu nav ol p plaintext pre search section summary table ul xmp ${HEADINGS}`
);

/** The elements that end when one of these tags starts in them. */
const ENDS_AT = new Map<string, Set<string>>([
  ["p", ENDS_P],
  ["li", words("li")],
  ["dt", words("dt dd")],
  ["dd", words("dt dd")],
  ["td", words(`td th tr ${TABLE_PARTS}`)],
  ["th", words(`td th tr ${TABLE_PARTS}`)],
  ["tr", words(`tr ${TABLE_PARTS}`)],
  ["tbody", words(TABLE_PARTS)],
  ["thead", words(TABLE_PARTS)],
  ["tfoot", words(TABLE_PARTS)],
  ["option", words("option optgroup hr")],
  ["optgroup", words("optgroup hr")],
  // Newer parsers end it only at the first two.
  ["select", words("input select textarea keygen")],
  ["button", words("button")],
  ...HEADINGS.split(" ").map((tag): [string, Set<string>] => [tag, words(HEADINGS)]),
]);

const CELLS = words("tr td th p");
const NONE = new Set<string>();

/** The elements that can stay open, each with what can be open in it when the next one ends it. */
export const OPTIONAL_END = new Map<string, Set<string>>([
  ["p", NONE],
  ["option", NONE],
  ...["li", "dt", "dd", "td", "th"].map((tag): [string, Set<string>] => [tag, words("p")]),
  ...["tr", "tbody", "thead", "tfoot"].map((tag): [string, Set<string>] => [tag, CELLS]),
]);

/** These end only the innermost element. */
const END_INNERMOST = words(`option optgroup ${HEADINGS}`);

/** Whether a start tag ends nothing outside of this element. */
function stopsStart(el: string, tag: string): boolean {
  if (END_INNERMOST.has(tag) && el !== "p") return true;
  if (TABLE_TAGS.has(tag)) return el === "table" || el === "template";
  if (tag === "li" || tag === "dt" || tag === "dd") return SPECIAL.has(el) && !/^(address|div|p)$/.test(el);
  return SCOPES.has(el) || el === "button";
}

/** The elements of an svg that hold HTML. */
const HOLD_HTML = ["foreignobject", "desc", "title"];

/** Whether an end tag does not go through this element. */
function stopsEnd(el: string, tag: string): boolean {
  if (HOLD_HTML.includes(tag)) return true;
  if (TABLE_TAGS.has(tag)) return el === "table" || el === "template";
  if (!SPECIAL.has(tag)) return SPECIAL.has(el);
  return SCOPES.has(el) || (tag === "li" && (el === "ul" || el === "ol")) || (tag === "p" && el === "button");
}

/** These end an svg or a formula, because they are HTML. */
const ENDS_FOREIGN = words(
  "b big blockquote body br center code dd div dl dt em embed head hr i img li listing menu meta nobr ol p pre ruby s " +
    `small span strong strike sub sup table tt u ul var ${HEADINGS}`
);

/** The place of the svg or the formula whose rules count after these elements, or -1. */
function foreignRoot(open: string[]): number {
  const html = Math.max(...HOLD_HTML.map((tag) => open.lastIndexOf(tag)));
  return open.findIndex((el, i) => i > html && (el === "svg" || el === "math"));
}

/** Whether these are the elements around a place in an svg or a formula. */
export function isForeign(open: string[]): boolean {
  return foreignRoot(open) >= 0;
}

/** Whether the parser puts a text here before the table. */
export function isInTable(open: string[]): boolean {
  return TABLES.has(open[open.length - 1]);
}

/** Whether the parser puts this element before the table, and not here. */
export function leavesTable(open: string[], tag: string): boolean {
  return isInTable(open) && !FOR_TABLES.has(tag);
}

/** The elements around a place, as the parser of the browser has them. */
export class OpenElements {
  constructor(
    readonly open: string[],
    /** Those of FORMATTING whose parent ended before them. */
    readonly loose: string[]
  ) {}

  /** Gives the number of elements around the new one, and that one. */
  start(tag: string, selfClosing: boolean): number {
    const { open } = this;
    const root = foreignRoot(open);
    if (root >= 0) {
      if (!ENDS_FOREIGN.has(tag)) return selfClosing ? open.length + 1 : open.push(tag);
      open.splice(root);
    }
    // The parser leaves these two out.
    if (tag === "form" && open.includes("form")) return open.length + 1;
    if (this.endAt(tag) === "select" && tag === "select") return open.length;
    return isVoidTag(tag) ? open.length + 1 : open.push(tag);
  }

  /** Ends the elements that this tag ends. Gives the last one of them. */
  endAt(tag: string): string | undefined {
    const { open } = this;
    if (tag === "a" || tag === "nobr") this.endFormatting(tag);
    let ended: string | undefined;
    for (let i = open.length - 1; i >= 0; i--) {
      const el = open[i];
      if (ENDS_AT.get(el)?.has(tag)) {
        this.endFrom(i);
        ended = el;
      } else if (stopsStart(el, tag)) {
        break;
      }
    }
    return ended;
  }

  /** False if no element here has this end tag. */
  end(tag: string): boolean {
    const root = foreignRoot(this.open);
    const inForeign = root < 0 ? -1 : this.open.lastIndexOf(tag);
    if (root >= 0 && inForeign >= root) {
      this.open.splice(inForeign);
      return true;
    }
    if (FORMATTING.has(tag)) return this.endFormatting(tag);
    const { open } = this;
    for (let i = open.length - 1; i >= 0; i--) {
      if (open[i] === tag) {
        this.endFrom(i);
        return true;
      }
      if (stopsEnd(open[i], tag)) return false;
    }
    return false;
  }

  private endFormatting(tag: string): boolean {
    const { open, loose } = this;
    const at = loose.lastIndexOf(tag);
    if (at >= 0) {
      loose.splice(at, 1);
      return true;
    }
    const i = open.lastIndexOf(tag);
    const inside = open.slice(i + 1);
    if (i < 0 || inside.some((el) => SCOPES.has(el))) return false;
    if (inside.some((el) => SPECIAL.has(el))) open.splice(i, 1);
    else this.endFrom(i);
    return true;
  }

  private endFrom(i: number): void {
    const [ended, ...inside] = this.open.splice(i);
    if (SCOPES.has(ended)) return;
    for (const el of inside) {
      if (SCOPES.has(el)) return; // the end of a cell also ends the formatting in it
      if (FORMATTING.has(el)) this.loose.push(el);
    }
  }
}
