import type { TreeNode } from "../types";
import { CONTENT, IN_SVG, IN_TABLE, isOnlyText, scan, scanStatic, TEXT, type Context, type Scanned } from "./html-scanner";
import { hasNoParagraphAround, OPTIONAL_END } from "./open-elements";

/** What the HTML of a list says about each of its rows. */
export interface RowForm {
  tag: string;
  /** The HTML before the element. */
  lead: string;
  /** The HTML after the element. Empty for an open one. */
  end: string;
  /** The template does not close the element, so all that comes next is in it. */
  open: boolean;
  /** Where a row starts for the reader: CONTENT, IN_SVG or IN_TABLE. */
  around: Context;
}

/** The last form of each statics. The place of a template does not change. */
const forms = new WeakMap<string[], { around: Context; form: RowForm | null }>();

/** Null when the statics show that a row is not one element with a fixed text around it. */
export function rowForm(statics: string[], place: Context): RowForm | null {
  const around = place.isForeign ? IN_SVG : place.isInTable ? IN_TABLE : CONTENT;
  let known = forms.get(statics);
  if (known?.around !== around) forms.set(statics, (known = { around, form: readForm(statics, around) }));
  return known.form;
}

function readForm(statics: string[], around: Context): RowForm | null {
  // The name must end here, so <h{{.Level}}> does not count.
  const start = /^([^<]*)<([a-z][^\s/>]*)[\s/>]/i.exec(statics[0] ?? "");
  if (!start) return null;
  const [, lead, name] = start;
  const tag = name.toLowerCase();
  let scanned = scanStatic(around, statics, 0);
  for (let i = 1; i < statics.length; i++) scanned = scanStatic(scanned.end, statics, i);
  const last = scanned.tokens.filter((token) => token.tag !== TEXT).pop();
  if (last?.tag === (last?.empty ? tag : `/${tag}`)) {
    const html = statics[statics.length - 1];
    return { tag, lead, end: html.slice(html.length - last.left), open: false, around };
  }
  // In an svg, no element ends without an end tag.
  return OPTIONAL_END.has(tag) && around !== IN_SVG ? { tag, lead, end: "", open: true, around } : null;
}

/** The lists whose rows were all looked at, and what came out. The nodes never change. */
const looked = new WeakMap<object, { form: RowForm; ok: boolean }>();

/**
 * Whether the parser makes one element of each row, with nothing else beside it.
 * The rows that `old` has too are not looked at again.
 */
export function rowsAreElements(list: TreeNode, form: RowForm, old?: TreeNode, from?: number[]): boolean {
  let result = looked.get(list);
  if (result?.form !== form) {
    const before = old && looked.get(old);
    const known = before?.ok && before.form === form ? old!.d : undefined;
    const reader = new RowReader(form);
    const ok = list.d.every((row: any, i: number) => (known && row === known[from![i]]) || reader.isElement(row, list.s!));
    looked.set(list, (result = { form, ok }));
  }
  return result.ok;
}

/** Before the tag of the row, in the row, and after it. */
type Part = "before" | "in" | "after";

/** What a static text did to a row the last time. */
interface Step {
  from: Context;
  part: Part;
  to: Context;
  /** Undefined if the row is not one element. */
  next: Part | undefined;
}

/** For the static texts of each node. Most rows go through the same places. */
const steps = new WeakMap<string[], Step[]>();

/** Follows the HTML of a row, without writing it. */
class RowReader {
  private place: Context;
  /** How many elements are around the row. */
  private readonly outside: number;
  private part: Part = "before";

  private readonly endOfParagraph: string;

  constructor(private readonly form: RowForm) {
    this.place = form.around;
    this.outside = form.around.open.length;
    this.endOfParagraph = hasNoParagraphAround(form.tag) ? "/p" : "";
  }

  isElement(row: any, statics: string[]): boolean {
    this.start();
    if (!this.read(row, statics)) return false;
    const { inContent, open, loose } = this.place;
    if (!inContent || loose.length > 0) return false;
    if (!this.form.open) return this.part === "after";
    const canBeOpen = OPTIONAL_END.get(this.form.tag)!;
    return this.part === "in" && open.slice(this.outside + 1).every((tag) => canBeOpen.has(tag));
  }

  private start(): void {
    this.place = this.form.around;
    this.part = "before";
  }

  private read(values: any, statics: string[]): boolean {
    let known = steps.get(statics);
    if (!known) steps.set(statics, (known = []));
    const last = statics.length - 1;
    for (let i = 0; i <= last; i++) {
      const { place, part } = this;
      let step = known[i];
      if (step?.from !== place || step.part !== part) {
        const scanned = scanStatic(place, statics, i);
        known[i] = step = { from: place, part, to: scanned.end, next: this.after(part, scanned) };
      }
      if (!step.next) return false;
      this.place = step.to;
      this.part = step.next;
      if (i === last) break;
      // What comes after the element must be the same for all rows.
      if (step.next === "after" || !this.value(values[i])) return false;
    }
    return true;
  }

  private value(value: any): boolean {
    if (value === null || value === undefined) return true;
    if (typeof value !== "object") {
      const html = String(value);
      if (isOnlyText(this.place, html)) return true;
      const scanned = scan(this.place, html);
      const next = this.after(this.part, scanned);
      this.place = scanned.end;
      this.part = next ?? this.part;
      return next !== undefined;
    }
    if (!Array.isArray(value.s)) return true;
    if (!Array.isArray(value.d)) return this.read(value, value.s);
    return value.d.every((row: any) => this.read(row, value.s));
  }

  private after(part: Part, { tokens }: Scanned): Part | undefined {
    for (const { tag, depth: all, stray, empty } of tokens) {
      if (tag === TEXT && !stray) continue;
      const depth = all - this.outside;
      if (stray && part === "in" && tag === this.endOfParagraph) continue;
      if (part === "after" || stray || depth < 0) return undefined;
      if (part === "before") part = empty ? "after" : "in";
      else if (depth === 0 && tag.startsWith("/")) part = "after";
      // The tag ended the element of the row.
      else if (depth <= 1 && !tag.startsWith("/") && !tag.startsWith("#")) return undefined;
    }
    return part;
  }
}
