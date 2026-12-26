import { freeze } from "./helpers/frozen-merge";
import { readFileSync } from "fs";
import { join } from "path";
import { decode } from "../state/decode";
import { merge, Misfit, rowKey } from "../state/merge";

const dir = process.env.LIVETEMPLATE_FIXTURES_DIR ?? join(__dirname, "../../livetemplate/testdata/wire");
const { tree, misfits } = JSON.parse(readFileSync(join(dir, "../misfits.json"), "utf8"));

const copy = (value: any): any => JSON.parse(JSON.stringify(value));
const list = (keys: string) => ({
  s: ["<ul>", "</ul>"],
  0: { d: [...keys].map((k) => ({ 0: k, 1: "old" })), s: ["<li>", "", "</li>"], m: { idKey: "0" } },
});

describe("merge", () => {
  it.each(misfits as any[])("refuses $problem", ({ change, at, op, problem }) => {
    const old = freeze(copy(tree));
    let err: any;
    try {
      merge(old, freeze(change));
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(Misfit);
    expect([err.at || "Page", err.op]).toEqual([at, op]);
    expect(err.problem).toContain(problem);
  });

  it("removes many rows of a long list without reading all keys each time", () => {
    let reads = 0;
    const old: any = { s: ["", ""], 0: list("")[0] };
    old[0].d = Array.from({ length: 800 }, (_, i) => ({
      get 0() {
        reads++;
        return `k${i}`;
      },
    }));
    const { tree: next }: any = merge(old, { 0: Array.from({ length: 400 }, (_, i) => ["r", `k${2 * i}`]) } as any);
    expect(next[0].d).toHaveLength(400);
    expect(reads).toBeLessThan(800 * 6);
  });

  // As TestApplySequence in core.
  it.each([
    ["abcde", [["r", "a"], ["r", "c"], ["u", "d", { 1: "new" }], ["i", "b", { 0: "x" }], ["r", "e"], ["p", [{ 0: "y" }]], ["a", [{ 0: "z" }]]], "ybxdz", [-1, 1, -1, 3, -1]],
    ["abc", [["r", "b"], ["o", ["c", "a"]], ["i", "c", { 0: "b" }], ["r", "a"]], "cb", [2, -1]],
    ["aba", [["r", "a"], ["u", "a", { 1: "new" }]], "ba", [1, 2]],
    ["aba", [["r", "a"], ["r", "a"], ["r", "b"]], "", []],
    ["abcdefgh", [..."abcdefg"].map((k) => ["r", k]), "h", [7]],
  ])("%s %j gives %s", (keys, ops, want, from) => {
    const old = freeze(list(keys));
    const merged = merge(old, freeze({ 0: ops }) as any);
    const next: any = merged.tree[0];
    expect(next.d.map((row: any) => rowKey(row, "0")).join("")).toBe(want);
    expect(merged.lists.get(next)).toEqual({ old: old[0], from, at: "0" });
    next.d.forEach((row: any, i: number) => {
      if (from[i] >= 0 && row[1] === "old") expect(row).toBe(old[0].d[from[i]]);
    });
  });

  it("gives the old tree for values that the page has already", () => {
    const old = freeze(copy(tree));
    for (const same of [{}, { 1: "t" }, copy(tree), { 0: copy(tree[0]) }]) {
      expect(merge(old, freeze(same))).toEqual({ tree: old, changed: false, lists: new Map() });
      expect(merge(old, freeze(same)).tree).toBe(old);
    }
  });

  it("shares what does not change", () => {
    const old = freeze(copy(tree));
    const { tree: next }: any = merge(old, freeze({ 0: [["u", "b", { 1: [["r", "c"]] }]] }) as any);
    expect(next[0].d[0]).toBe(old[0].d[0]);
    expect(next[0].d[1][1].d).toEqual([{ 0: "d" }]);
    expect(next[0].d[1][1].d[0]).toBe(old[0].d[1][1].d[1]);
  });
});
