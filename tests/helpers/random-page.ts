/**
 * Random pages of ifs, else branches, lists and nested elements. Each element of the
 * template has a class of its own, and each row its key in data-r, which the client
 * does not read. So a test knows which elements must stay.
 */
export type Pick = (n: number) => number;

export function random(seed: number): Pick {
  return (n) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

type Site =
  | { kind: "text" }
  | { kind: "if"; id: number; yes: Template; no: Template | null }
  | { kind: "list"; id: number; tag: string; cls: string; keyed: boolean; space: string; own: boolean; row: Template };

export interface Template {
  s: string[];
  sites: Site[];
}

/** By site and row: an if, a text or the keys of a list. */
export type Data = Map<string, any>;

const TAGS = ["div", "div", "div", "p", "section"];

export class RandomPage {
  readonly data: Data = new Map();
  readonly template: Template;
  private classes = 0;
  private values = 0;

  /** `split`: an <li> can be directly in an <li>, and then the parser makes two rows of one. */
  constructor(private readonly pick: Pick, guards: boolean, private readonly split = false) {
    this.template = this.make(3, guards, false);
  }

  private make(depth: number, guards: boolean, inItem: boolean): Template {
    const { pick } = this;
    const s = [""];
    const sites: Site[] = [];
    const add = (html: string) => (s[s.length - 1] += html);
    const slot = (site: Site) => {
      sites.push(site);
      s.push("");
    };
    const cls = () => `c${this.classes++}`;
    for (let i = 1 + pick(4); i >= 0; i--) {
      const what = pick(8);
      if (pick(3) === 0) add(pick(2) ? "\n  " : " ");
      if (what < 3 || depth === 0) {
        const tag = TAGS[pick(TAGS.length)];
        const kind = pick(4);
        add(`<${tag} class="${cls()}">`);
        if (kind === 0) add("x");
        else if (kind === 1) add(`<input class="${cls()}">`);
        else {
          add(`<input class="${cls()}" value="`);
          slot({ kind: "text" });
          add(`">`);
        }
        add(`</${tag}>`);
      } else if (what === 3) slot({ kind: "text" });
      else if (what < 6) {
        const id = this.classes++;
        slot({
          kind: "if", id,
          yes: this.make(depth - 1, guards, inItem),
          no: pick(3) === 0 ? this.make(depth - 1, guards, inItem) : null,
        });
      } else if (what === 6 && pick(4) === 0) {
        add(`<select class="${cls()}">`);
        const id = this.classes++;
        if (pick(2)) slot({ kind: "if", id, yes: { s: [`<option class="${cls()}">all</option>`], sites: [] }, no: null });
        const row: Template = pick(2) ? { s: ["", ""], sites: [{ kind: "text" }] } : { s: ["r"], sites: [] };
        slot({ kind: "list", id: this.classes++, tag: "option", cls: cls(), keyed: pick(3) > 0, space: pick(2) ? "\n" : "", own: pick(4) === 0, row });
        add("</select>");
      } else if (what === 6) {
        const tag = ["div", "p", inItem && !this.split ? "section" : "li"][pick(3)];
        slot({
          kind: "list", id: this.classes++, tag, cls: cls(), keyed: pick(3) > 0, space: pick(2) ? "\n" : "", own: pick(4) === 0,
          row: tag === "p" ? { s: ["r"], sites: [] } : this.make(Math.min(depth - 1, 1), guards, inItem || tag === "li"),
        });
      } else {
        const inner = this.make(depth - 1, guards, inItem);
        add(`<div class="${cls()}"${guards && pick(2) ? " lvt-guard" : ""}>${inner.s[0]}`);
        sites.push(...inner.sites);
        s.push(...inner.s.slice(1));
        add("</div>");
      }
    }
    return { s, sites };
  }

  /** The tree of the page now. */
  tree(): any {
    return this.show(this.template, "");
  }

  private show(t: Template, at: string): any {
    const { data, pick } = this;
    const node: any = { s: t.s };
    t.sites.forEach((site, i) => {
      const k = `${at}/${site.kind === "text" ? `t${i}` : site.id}`;
      if (site.kind === "text") {
        if (!data.has(k)) data.set(k, `t${this.values++}`);
        node[i] = data.get(k);
      } else if (site.kind === "if") {
        if (!data.has(k)) data.set(k, pick(2) === 0);
        const on = data.get(k);
        const branch = on ? site.yes : site.no;
        node[i] = branch ? this.show(branch, k + (on ? "y" : "n")) : "";
      } else {
        if (!data.has(k)) data.set(k, Array.from({ length: pick(5) }, () => `k${this.values++}`));
        node[i] = this.list(site, data.get(k), k);
      }
    });
    return node;
  }

  private statics = new Map<number, { s: string[]; before: number }>();

  private list(site: Site & { kind: "list" }, keys: string[], at: string): any {
    let known = this.statics.get(site.id);
    if (!known) {
      const { tag, cls, keyed, row } = site;
      const field = tag === "option" ? "" : `<input class="${cls}i">`;
      const head = keyed
        ? [`${site.space}<${tag} class="${cls}" data-key="`, `" data-r="`, `">${field}`]
        : [`${site.space}<${tag} class="${cls}" data-r="`, `">${field}`];
      const before = head.length - 1;
      const s = [...head.slice(0, before), head[before] + row.s[0], ...row.s.slice(1)];
      s[s.length - 1] += `</${tag}>`;
      if (site.own) s.push("");
      this.statics.set(site.id, (known = { s, before }));
    }
    const { s, before } = known;
    return {
      s,
      m: { idKey: "_k" },
      d: keys.map((key) => {
        const row = this.show(site.row, `${at}:${key}`);
        const item: any = { _k: key };
        for (let j = 0; j < before; j++) item[j] = key;
        for (const x of Object.keys(row)) if (x !== "s") item[Number(x) + before] = row[x];
        if (site.own) item[s.length - 2] = this.textAfter(`${at}:${key}/own`);
        return item;
      }),
    };
  }

  /** Each row can have its own text after its element. */
  private textAfter(k: string): string {
    const { data, pick } = this;
    if (!data.has(k)) data.set(k, ["", ", ", " ", `t${this.values++}`][pick(4)]);
    return data.get(k);
  }

  /** Changes some of the data. */
  change(): void {
    const { data, pick } = this;
    const keys = [...data.keys()];
    if (keys.length === 0) return;
    for (let i = pick(3); i >= 0; i--) {
      const k = keys[pick(keys.length)];
      const v = data.get(k);
      if (typeof v === "string") data.set(k, `t${this.values++}`);
      else if (typeof v === "boolean") data.set(k, !v);
      else {
        const now = [...v];
        const what = pick(6);
        if (what === 0) now.splice(pick(now.length + 1), 0, `k${this.values++}`);
        else if (what === 1) now.splice(pick(now.length), 1);
        else if (what === 2 && now.length) now.push(...now.splice(0, 1 + pick(now.length)));
        else if (what === 3) now.push(`k${this.values++}`);
        else if (what === 4) now.reverse();
        else now.unshift(`k${this.values++}`);
        data.set(k, now);
      }
    }
  }
}

/** The message that core sends for two trees, in short. Undefined if they are equal. */
export function diff(a: any, b: any): any {
  if (typeof b !== "object") return a === b ? undefined : b;
  if (typeof a !== "object" || JSON.stringify(a.s) !== JSON.stringify(b.s)) return b;
  if (b.d) return diffRows(a, b);
  const message: any = {};
  for (const k of Object.keys(b)) {
    if (k === "s" || k === "_k" || k === "m") continue;
    const d = diff(a[k], b[k]);
    if (d !== undefined) message[k] = d;
  }
  return Object.keys(message).length ? message : undefined;
}

function diffRows(a: any, b: any): any {
  if (b.d.length === 0 || a.d.length === 0) return a.d.length === b.d.length ? undefined : b;
  const ops: any[] = [];
  const was = new Map<string, any>(a.d.map((x: any) => [x._k, x]));
  const is = new Set(b.d.map((x: any) => x._k));
  for (const k of was.keys()) if (!is.has(k)) ops.push(["r", k]);
  const order = a.d.map((x: any) => x._k).filter((k: string) => is.has(k));
  if (order.length === 0) return b;
  for (const x of b.d) {
    if (!was.has(x._k)) {
      ops.push(["a", [x]]);
      order.push(x._k);
      continue;
    }
    const u = diff({ ...was.get(x._k), s: 0 }, { ...x, s: 0 });
    if (u) ops.push(["u", x._k, u]);
  }
  const want = b.d.map((x: any) => x._k);
  if (JSON.stringify(order) !== JSON.stringify(want)) ops.push(["o", want]);
  return ops.length ? ops : undefined;
}
