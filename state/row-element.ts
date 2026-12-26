import type { TreeNode } from "../types";
import {
  afterElement, isOnlyText, scan, scanStatic, TEXT, type Context, type Scanned, type Token,
} from "./html-scanner";
import { OPTIONAL_END } from "./open-elements";

/** What the HTML of a list says about each of its rows. */
export interface RowForm {
  tag: string;
  /** The HTML before the element. */
  lead: string;
  /** The HTML after the element. Empty for an open one. */
  end: string;
  /** The template does not close the element, so all that comes next is in it. */
  open: boolean;
  /** A slot of the template is beside the element, so each row can have its own text there. */
  varies: boolean;
  /** Where a row starts. A tag in it can end an element around the list. */
  around: Context;
}

/** The last form of each statics. The place of a template does not change. */
const forms = new WeakMap<string[], { around: Context; form: RowForm | null }>();

/** Null when the statics show that a row is not one element with only text around it. */
export function rowForm(statics: string[], place: Context): RowForm | null {
  const around = afterElement(place);
  let known = forms.get(statics);
  if (known?.around !== around) forms.set(statics, (known = { around, form: readForm(statics, around) }));
  return known.form;
}

function readForm(statics: string[], around: Context): RowForm | null {
  const first = statics.findIndex((html) => html.includes("<"));
  // The name must end here, so <h{{.Level}}> does not count.
  const start = /^([^<]*)<([a-z][^\s/>]*)[\s/>]/i.exec(statics[first] ?? "");
  if (!start) return null;
  const [, lead, name] = start;
  const tag = name.toLowerCase();
  let place = around;
  let last: Token | undefined;
  let end = "";
  let varies = first > 0;
  statics.forEach((html, i) => {
    const scanned = scanStatic(place, statics, i);
    place = scanned.end;
    const token = scanned.tokens.filter((token) => token.tag !== TEXT).pop();
    if (token) [last, end] = [token, html.slice(html.length - token.left)];
    else if (i === statics.length - 1) varies = true;
  });
  if (last?.tag === (last?.empty ? tag : `/${tag}`)) return { tag, lead, end, open: false, varies, around };
  // In an svg, no element ends without an end tag.
  const canBeOpen = first === 0 && OPTIONAL_END.has(tag) && !around.isForeign;
  return canBeOpen ? { tag, lead, end: "", open: true, varies: false, around } : null;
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
  /** Where the row starts. A list in a row is also read as a part of that row. */
  around: Context;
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

  constructor(private readonly form: RowForm) {
    this.place = form.around;
    this.outside = form.around.open.length;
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
      if (step?.from !== place || step.part !== part || step.around !== this.form.around) {
        const scanned = scanStatic(place, statics, i);
        known[i] = step = { around: this.form.around, from: place, part, to: scanned.end, next: this.after(part, scanned) };
      }
      if (!step.next) return false;
      this.place = step.to;
      this.part = step.next;
      if (i === last) break;
      // Beside the element, a value can only have text.
      if (!this.value(values[i]) || (step.next !== "in" && this.part !== step.next)) return false;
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
      // No <p> is open, so the parser adds an empty one.
      if (stray && part === "in" && tag === "/p") continue;
      if (part === "after" || stray || depth < 0) return undefined;
      if (part === "before") part = empty ? "after" : "in";
      else if (depth === 0 && tag.startsWith("/")) part = "after";
      // The tag ended the element of the row.
      else if (depth <= 1 && !tag.startsWith("/") && !tag.startsWith("#")) return undefined;
    }
    return part;
  }
}
