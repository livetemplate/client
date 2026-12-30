import { setOwnedAttr } from "../dom/client-owned-state";
import { findAll, get, getAttribute, isInPage, parentElementOf } from "../utils/read-node";

const BAR = "data-lvt-upload-progress";
/** For an element that is no <progress>, for example "40%". */
const VARIABLE = "--lvt-upload-progress";

/** What an element shows, and what the server wrote there. */
interface Shown {
  value: string | null;
  server: string | null;
}

/**
 * Shows how much of the files of a field went out, in each element with
 * `data-lvt-upload-progress="field"`. The value is of the client, so an update keeps it.
 */
export class UploadProgress {
  /** For each input the files of its last choice, and the part of each one that went out, from 0 to 1. */
  private readonly inputs = new Map<HTMLInputElement, { field: string; parts: Map<File, number> }>();
  private readonly shown = new Map<Element, Shown>();

  constructor(private readonly root: () => Element | null) {}

  /** The user chose these files. A new choice starts at 0. */
  starts(input: HTMLInputElement, field: string, files: Iterable<File>): void {
    this.inputs.set(input, { field, parts: new Map(Array.from(files, (file) => [file, 0])) });
    this.show();
  }

  /** So much of a request with these files went out. */
  sent(input: HTMLInputElement, files: Iterable<File>, sent: number, all: number): void {
    const parts = this.inputs.get(input)?.parts;
    if (!parts) return;
    for (const file of files) if (parts.has(file)) parts.set(file, all > 0 ? sent / all : 1);
    this.show();
  }

  /** The input is empty, or a file did not arrive. The elements get the value of the server back. */
  clear(input: HTMLInputElement): void {
    if (this.inputs.delete(input)) this.show();
  }

  /** Also after each update, because it can bring new elements, or a new value of the server. */
  show(): void {
    if (!this.inputs.size && !this.shown.size) return;
    const root = this.root();
    for (const input of this.inputs.keys()) if (!isInPage(input)) this.inputs.delete(input);
    const values = new Map<Element, number>();
    for (const bar of root && this.inputs.size ? Array.from(findAll(root, `[${BAR}]`)) : []) {
      const percent = this.percentOf(bar);
      if (percent !== undefined) values.set(bar, percent);
    }
    for (const [bar, { server }] of this.shown) {
      if (values.has(bar)) continue;
      if (isInPage(bar) && this.isOwn(bar)) {
        get(bar as HTMLElement, "style").removeProperty(VARIABLE);
        setOwnedAttr(bar, nameIn(bar), server);
      }
      this.shown.delete(bar);
    }
    values.forEach((percent, bar) => this.write(bar, percent));
  }

  /**
   * All files of the field in the nearest element around the bar that has an input for it. So a
   * bar in a row shows only the files of its row.
   */
  private percentOf(bar: Element): number | undefined {
    const field = getAttribute(bar, BAR);
    const isOfField = (input: Element): boolean => [getAttribute(input, "lvt-upload"), getAttribute(input, "name")].includes(field);
    for (let el = parentElementOf(bar); field && el; el = parentElementOf(el)) {
      const inputs = Array.from(findAll(el, 'input[type="file" i]')).filter(isOfField);
      if (!inputs.length) continue;
      let [sent, all] = [0, 0];
      for (const input of inputs) {
        this.inputs.get(input as HTMLInputElement)?.parts.forEach((part, { size }) => {
          all += size || 1;
          sent += part * (size || 1);
        });
      }
      return all ? Math.floor((sent / all) * 100) : undefined;
    }
    return undefined;
  }

  private isOwn(bar: Element): boolean {
    return getAttribute(bar, nameIn(bar)) === this.shown.get(bar)?.value;
  }

  private write(bar: Element, percent: number): void {
    const name = nameIn(bar);
    const server = this.isOwn(bar) ? this.shown.get(bar)!.server : getAttribute(bar, name);
    if (bar instanceof HTMLProgressElement) {
      setOwnedAttr(bar, name, String((percent / 100) * bar.max));
    } else {
      setOwnedAttr(bar, name, [server?.replace(/[;\s]+$/, ""), `${VARIABLE}: ${percent}%`].filter(Boolean).join("; "));
      // A Content-Security-Policy can stop the attribute, but not this. The browser then writes the attribute in its own way.
      get(bar as HTMLElement, "style").setProperty(VARIABLE, `${percent}%`);
      setOwnedAttr(bar, name, getAttribute(bar, name));
    }
    this.shown.set(bar, { value: getAttribute(bar, name), server });
  }
}

const nameIn = (bar: Element): "value" | "style" => (bar instanceof HTMLProgressElement ? "value" : "style");
