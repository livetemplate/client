import { FormRecords, isForm } from "./form-record";
import type { NodeKeys } from "./node-key";

/** Input types that hold no value of the user's own: hidden ones mirror
 * their attribute, and buttons hold none. */
const UNKEYED_TYPES = new Set(["hidden", "submit", "button", "reset", "image"]);

const CONTROLS = 'input[name],textarea[name],input[type="file"]';

/**
 * The key a named form control pairs by in a morph, or undefined for an
 * element that is not one. It is the control's name, with the value for a
 * checkbox or radio (each option of a group pairs on its own), scoped by
 * the nearest keyed ancestor (a range row), so a field repeated in each row
 * gets a key of its own.
 *
 * Only attributes are read, never el.form: during a morph, live and new
 * nodes can sit in one form.
 */
export function controlKey(el: Element, nodeKeys: NodeKeys): string | undefined {
  const tag = el.tagName;
  if (tag !== "INPUT" && tag !== "TEXTAREA") return undefined;
  const name = el.getAttribute("name");
  if (!name) return undefined;
  const type = (el.getAttribute("type") || "text").toLowerCase();
  if (tag === "INPUT" && UNKEYED_TYPES.has(type)) return undefined;
  let key = `lvt-ctl:${nodeKeys.around(el.parentElement) ?? ""}|${name}`;
  if (type === "checkbox" || type === "radio") {
    key += "=" + (el.getAttribute("value") ?? "on");
  }
  return key;
}

/** The attributes that show the state of a file input. Any other one can name a record. */
const STATE_ATTRIBUTES = new Set(["class", "style", "disabled", "aria-invalid", "aria-describedby"]);

/** Where a file input is. */
interface Place {
  /** The key of its row, or "". */
  row: string;
  /** The id or name of its form, or "". A form outside the row does not count. */
  form: string;
  /** Each row around it, up to its form, and then its form or else the root. A form elsewhere is an id. */
  owners: (ParentNode | string)[];
  /** In the new row of a list op, which is in a tree of its own. */
  alone: boolean;
  /** The text of each owner. Only for an input that has a file, and for those that can get it. */
  given?: string[];
}

/**
 * The control keys of one update. A morph uses a control's key only when it
 * occurs once in both trees: two fields that share a key pair by position, as
 * unkeyed elements do.
 *
 * A file input without a name goes by its lvt-upload value, if the user selected
 * a file. The file must not go to a different record, so the input has a key only
 * if nothing speaks against it. Without a key it pairs by position too.
 */
export class ControlKeys {
  private counts = new Map<string, number>();
  /** The uploads without a name of the page and of the new tree, by key. Only those that a file can be in. */
  private uploads: Map<string, Element[]>[] = [];
  /** Read before the morph, because it changes a form before the inputs in it. */
  private places = new Map<Element, Place>();
  /** The new tree, and each new row that was read. */
  private trees = new Set<Node>();
  /** What the server put into each form of the new tree. Only a list op needs it. */
  private wantedForms?: () => Set<string>;
  /** The user selected a file, so the client must know where it can go. */
  private hasFile = false;

  constructor(private nodeKeys: NodeKeys) {}

  /** Reads the page and the new tree. Again when one of them changed, but an input keeps its first place. */
  read(live: ParentNode, wanted: ParentNode): void {
    this.counts.clear();
    const [now, next] = [live, wanted].map((root) => {
      const inputs = new Map<HTMLInputElement, string | undefined>();
      const counts = new Map<string, number>();
      root.querySelectorAll(CONTROLS).forEach((el) => {
        const key = controlKey(el, this.nodeKeys);
        if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
        if (isFileInput(el)) inputs.set(el, key);
      });
      counts.forEach((n, key) => this.counts.set(key, Math.max(n, this.counts.get(key) ?? 0)));
      return inputs;
    });

    const chosen = Array.from(now.keys()).filter((input) => input.files?.length);
    this.hasFile = chosen.length > 0;
    if (!this.hasFile) return;
    // A morph gives a file only to an input with the same names in the same row.
    const names = new Set(chosen.map(namesOf));
    const fieldOf = (input: Element, key: string | undefined, root: ParentNode) =>
      key ?? `${this.placeOf(input, root).row}|${namesOf(input)}`;
    const fields = new Set(chosen.map((input) => fieldOf(input, now.get(input), live)));
    const canHoldFile = (inputs: Map<HTMLInputElement, string | undefined>, root: ParentNode) =>
      Array.from(inputs.keys()).filter(
        (input) => names.has(namesOf(input)) && fields.has(fieldOf(input, inputs.get(input), root))
      );
    const wantedInputs = canHoldFile(next, wanted);
    this.uploads = [this.byUploadKey(canHoldFile(now, live)), this.byUploadKey(wantedInputs)];

    const records = new FormRecords(wanted, this.nodeKeys);
    this.readGiven(chosen, new FormRecords(live, this.nodeKeys), live);
    this.readGiven(wantedInputs, records, wanted);
    this.trees.add(wanted.getRootNode());
    let forms: Set<string> | undefined;
    this.wantedForms = () =>
      (forms ??= new Set(Array.from(wanted.querySelectorAll("form"), (form) => records.of(form))));
  }

  /** Reads the new row of a list op, before the morph takes anything out of it. */
  readRow(row: Element): void {
    if (!this.hasFile) return;
    const root = row.getRootNode();
    if (this.trees.has(root)) return;
    this.trees.add(root);
    const inputs = Array.from(row.querySelectorAll('input[type="file"]')).concat(isFileInput(row) ? row : []);
    this.readGiven(inputs, new FormRecords(root as ParentNode & Node, this.nodeKeys));
  }

  of(el: Element): string | undefined {
    const key = controlKey(el, this.nodeKeys);
    if (key) return (this.counts.get(key) ?? 0) <= 1 ? key : undefined;

    if (!this.hasFile) return undefined;
    const [field, inForm] = this.uploadKeys(el);
    const [live, wanted] = this.uploads.map((uploads) => uploads.get(field) ?? []);
    if (live.length === 0) return undefined;
    if (live.length === 1 && wanted.length <= 1) {
      // A list op brings the new row, and the new tree does not have it.
      if (!wanted[0]) {
        const { row, given = [] } = this.places.get(live[0])!;
        return this.isWanted(given.slice(row ? 1 : 0)) ? field : undefined;
      }
      const forms = [live[0], wanted[0]].map((input) => this.places.get(input)!.form);
      // An id or a name in one tree alone says nothing: a script can set it.
      if (forms[0] !== forms[1] && forms.every(Boolean)) return inForm;
      return this.canBeSameRecord(live[0], wanted[0]) ? field : undefined;
    }
    const [a, b] = this.uploads.map((uploads) => uploads.get(inForm) ?? []);
    return inForm && a.length === 1 && b.length === 1 && this.canBeSameRecord(a[0], b[0]) ? inForm : undefined;
  }

  /** Whether a file that the user selected in `from` can stay when `from` becomes `to`. */
  keepsFile(from: HTMLInputElement, to: HTMLInputElement): boolean {
    if (!isFileInput(from) || !isFileInput(to) || !from.files?.length) return false;
    const names = new Set([...from.getAttributeNames(), ...to.getAttributeNames()]);
    return (
      Array.from(names).every((name) => STATE_ATTRIBUTES.has(name) || from.getAttribute(name) === to.getAttribute(name)) &&
      this.canBeSameRecord(from, to)
    );
  }

  /** False if the input has a file, and something around it differs or was not read. */
  private canBeSameRecord(live: Element, wanted: Element): boolean {
    const a = this.places.get(live)?.given;
    if (!a) return !(live as HTMLInputElement).files?.length;
    const { given: b, alone } = this.places.get(wanted) ?? {};
    if (!b) return false;
    const around = a.slice(b.length);
    return b.every((given, i) => given === a[i]) && (alone ? this.isWanted(around) : around.length === 0);
  }

  private isWanted(given: string[]): boolean {
    return given.every((text) => this.wantedForms?.().has(text));
  }

  /** The key of an upload without a name, and its key with the form if the form has an id or a name. */
  private uploadKeys(el: Element): string[] {
    if (!isFileInput(el) || el.getAttribute("name")) return [];
    const upload = el.getAttribute("lvt-upload");
    if (!upload) return [];
    const { row, form } = this.placeOf(el);
    const field = `lvt-upload:${JSON.stringify([row, upload])}`;
    return form ? [field, `${field} in ${form}`] : [field];
  }

  private byUploadKey(inputs: Element[]): Map<string, Element[]> {
    const uploads = new Map<string, Element[]>();
    for (const input of inputs) {
      for (const key of this.uploadKeys(input)) {
        const same = uploads.get(key);
        if (same) same.push(input);
        else uploads.set(key, [input]);
      }
    }
    return uploads;
  }

  private readGiven(inputs: Element[], records: FormRecords, root?: ParentNode): void {
    for (const input of inputs) {
      const place = this.placeOf(input, root);
      place.given ??= place.owners.map((owner) => {
        const el = typeof owner === "string" ? records.form(owner) : owner;
        return el ? records.of(el) : "";
      });
    }
  }

  /** Without a root, the element is in the new row of a list op. */
  private placeOf(el: Element, root?: ParentNode): Place {
    const known = this.places.get(el);
    if (known) return known;
    const formId = el.getAttribute("form");
    const place: Place = { row: "", form: formId ?? "", owners: [], alone: !root };
    const top = root ?? el.getRootNode();
    let inForm = false;
    for (let n = el.parentElement; n && n !== top && !(inForm && place.row); n = n.parentElement) {
      const key = this.nodeKeys.of(n);
      const isOwnForm: boolean = !inForm && formId === null && isForm(n);
      if (isOwnForm || (!inForm && key)) place.owners.push(n);
      if (isOwnForm && !place.row) place.form = n.getAttribute("id") || n.getAttribute("name") || "";
      inForm ||= isOwnForm;
      place.row ||= key ?? "";
    }
    if (!inForm && root) place.owners.push(formId ?? root);
    this.places.set(el, place);
    return place;
  }
}

function isFileInput(el: Element): el is HTMLInputElement {
  return el.tagName === "INPUT" && (el as HTMLInputElement).type === "file";
}

function namesOf(input: Element): string {
  return `${input.getAttribute("name")}|${input.getAttribute("lvt-upload")}`;
}
