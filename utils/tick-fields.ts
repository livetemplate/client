import type { TreeNode } from "../types";

/**
 * The names of the checkboxes and radio buttons whose tick the template writes, as the statics
 * of the trees show them. The rule for the fields needs them at a click (dom/user-state.ts).
 */
export class TickFields {
  private readonly names = new Set<string>();

  has(name: string): boolean {
    return this.names.has(name);
  }

  clear(): void {
    this.names.clear();
  }

  note(node: TreeNode | unknown): void {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    const { s: statics, d: rows } = node as { s?: unknown; d?: unknown };
    if (Array.isArray(statics)) this.noteStatics(statics);
    for (const [key, child] of Object.entries(node)) if (/^\d+$/.test(key)) this.note(child);
    if (Array.isArray(rows)) rows.forEach((row) => this.note(row));
  }

  /** Detects: <input type="checkbox" name="X" {{if .X}}checked{{end}}> */
  private noteStatics(statics: string[]): void {
    for (let i = 0; i < statics.length - 1; i++) {
      const left = statics[i];
      if (!left.endsWith(" ") || !/^[a-zA-Z>/\s]/.test(statics[i + 1])) continue;
      const open = left.lastIndexOf("<");
      if (open === -1 || open <= left.lastIndexOf(">")) continue;
      const tag = left.substring(open);
      if (!/^<input\s/i.test(tag) || !/\stype="(checkbox|radio)"/i.test(tag)) continue;
      const name = tag.match(/\sname="([^"]+)"/);
      if (name) this.names.add(name[1]);
    }
  }
}
