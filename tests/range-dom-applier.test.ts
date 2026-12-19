/**
 * RangeDomApplier Tests
 *
 * Verifies per-op targeted DOM mutation for range diff ops:
 *   r (remove), u (update), i (insert after), a (append),
 *   p (prepend), o (reorder)
 *
 * The applier bypasses full HTML reconstruction + morphdom diff for
 * the common case of single-row mutation on a large keyed range.
 */
import { RangeDomApplier } from "../state/range-dom-applier";
import { TreeRenderer } from "../state/tree-renderer";
import { createLogger } from "../utils/logger";
import type { TargetedRangeOp } from "../types";

interface Fixture {
  wrapper: Element;
  container: Element;
  renderer: TreeRenderer;
  applier: RangeDomApplier;
  hookCalls: Array<{ hook: string; key: string | null }>;
  rangePath: string;
  statics: string[];
  itemState: Map<string, any>;
}

const ROW_STATICS = ['<tr data-key="', '"><td>', "</td></tr>"];
const RANGE_PATH = "0";

function makeFixture(itemCount: number): Fixture {
  const logger = createLogger({ level: "silent" });
  const renderer = new TreeRenderer(logger);
  const items = Array.from({ length: itemCount }, (_, i) => ({
    _k: `row-${i}`,
    "0": `row-${i}`,
    "1": `value-${i}`,
  }));
  const result = renderer.applyUpdate({
    s: ["<div><table><tbody>", "</tbody></table></div>"],
    [RANGE_PATH]: {
      d: items,
      s: ROW_STATICS,
      m: { idKey: "0" },
    },
  });

  document.body.innerHTML = result.html;
  const wrapper = document.body.firstElementChild as Element;
  const container = wrapper.querySelector("tbody") as Element;

  const itemState = new Map<string, any>();
  for (const it of items) {
    itemState.set(it._k, it);
  }

  const hookCalls: Array<{ hook: string; key: string | null }> = [];
  const applier = new RangeDomApplier({
    logger,
    renderItem: (item, idx, statics, sp) =>
      renderer.renderRangeItem(item, idx, statics, sp),
    executeLifecycleHook: (el, hook) => {
      hookCalls.push({ hook, key: el.getAttribute("data-key") });
    },
    itemLookup: (path, key) => {
      if (path === RANGE_PATH) return itemState.get(key);
      return undefined;
    },
  });
  applier.canApplyTargeted(
    wrapper,
    { d: items, s: ROW_STATICS, m: { idKey: "0" } },
    RANGE_PATH,
    true
  );

  return {
    wrapper,
    container,
    renderer,
    applier,
    hookCalls,
    rangePath: RANGE_PATH,
    statics: ROW_STATICS,
    itemState,
  };
}

function makeTargetedOp(ops: any[]): TargetedRangeOp {
  return {
    rangePath: RANGE_PATH,
    ops,
    statics: ROW_STATICS,
    idKey: "0",
  };
}

function applyOp(fx: Fixture, op: TargetedRangeOp, options?: any) {
  return fx.applier.apply(op, undefined, options);
}

describe("RangeDomApplier - container & predicate", () => {
  it("canApplyTargeted ok for keyed range with no nested ranges", () => {
    const fx = makeFixture(5);
    const result = fx.applier.canApplyTargeted(
      fx.wrapper,
      { d: [...fx.itemState.values()], s: ROW_STATICS, m: { idKey: "0" } },
      RANGE_PATH,
      true
    );
    expect(result.ok).toBe(true);
    expect(result.container).toBe(fx.container);
  });

  it("canApplyTargeted rejects when statics lack data-key", () => {
    const fx = makeFixture(5);
    const result = fx.applier.canApplyTargeted(
      fx.wrapper,
      {
        d: [{ _k: "x", "0": "a" }],
        s: ["<li>", "</li>"],
      },
      RANGE_PATH,
      true
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/data-key/);
  });

  it("canApplyTargeted rejects nested-range items", () => {
    const fx = makeFixture(5);
    const result = fx.applier.canApplyTargeted(
      fx.wrapper,
      {
        d: [
          {
            _k: "row-0",
            "0": "row-0",
            "1": { d: [{ "0": "nested" }], s: ["<i>", "</i>"] },
          },
        ],
        s: ROW_STATICS,
      },
      RANGE_PATH,
      true
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/nested-range/);
  });

  it("canApplyTargeted rejects when lvt-ignore is on the wrapper path", () => {
    const fx = makeFixture(5);
    const tableEl = fx.wrapper.querySelector("table")!;
    tableEl.setAttribute("lvt-ignore", "");
    const result = fx.applier.canApplyTargeted(
      fx.wrapper,
      { d: [...fx.itemState.values()], s: ROW_STATICS, m: { idKey: "0" } },
      RANGE_PATH,
      true
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/lvt-ignore/);
  });

  it("canApplyTargeted rejects when lvt-ignore is on the wrapper element itself", () => {
    const fx = makeFixture(5);
    fx.wrapper.setAttribute("lvt-ignore", "");
    const result = fx.applier.canApplyTargeted(
      fx.wrapper,
      { d: [...fx.itemState.values()], s: ROW_STATICS, m: { idKey: "0" } },
      RANGE_PATH,
      true
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/lvt-ignore/);
  });
});

describe("RangeDomApplier - r (remove)", () => {
  it("removes a row by key", () => {
    const fx = makeFixture(5);
    expect(fx.container.querySelectorAll("tr").length).toBe(5);
    applyOp(fx, makeTargetedOp([["r", "row-2"]]));
    expect(fx.container.querySelectorAll("tr").length).toBe(4);
    expect(fx.container.querySelector('[data-key="row-2"]')).toBeNull();
  });

  it("fires lvt-destroyed on the row before removal", () => {
    const fx = makeFixture(3);
    fx.container.querySelector('[data-key="row-1"]')!.setAttribute(
      "lvt-destroyed",
      "/* hook */"
    );
    applyOp(fx, makeTargetedOp([["r", "row-1"]]));
    expect(fx.hookCalls).toEqual([
      { hook: "lvt-destroyed", key: "row-1" },
    ]);
  });

  it("fires lvt-destroyed on descendants too", () => {
    const fx = makeFixture(3);
    const row = fx.container.querySelector('[data-key="row-0"]')!;
    const td = row.querySelector("td")!;
    td.setAttribute("lvt-destroyed", "/* hook */");
    applyOp(fx, makeTargetedOp([["r", "row-0"]]));
    expect(
      fx.hookCalls.some((c) => c.hook === "lvt-destroyed" && c.key === null)
    ).toBe(true);
  });

  it("is a no-op when key is missing (logs debug)", () => {
    const fx = makeFixture(3);
    expect(() =>
      applyOp(fx, makeTargetedOp([["r", "missing-key"]]))
    ).not.toThrow();
    expect(fx.container.querySelectorAll("tr").length).toBe(3);
  });
});

describe("RangeDomApplier - u (update)", () => {
  it("updates a single row in place", () => {
    const fx = makeFixture(3);
    fx.itemState.set("row-1", {
      _k: "row-1",
      "0": "row-1",
      "1": "updated-value",
    });
    applyOp(
      fx,
      makeTargetedOp([["u", "row-1", { "1": "updated-value" }]])
    );
    const row = fx.container.querySelector('[data-key="row-1"]')!;
    expect(row.textContent).toContain("updated-value");
    expect(fx.container.querySelectorAll("tr").length).toBe(3);
  });

  it("fires lvt-destroyed/lvt-mounted when called without morphdomOptions", () => {
    const fx = makeFixture(3);
    const oldRow = fx.container.querySelector(
      '[data-key="row-1"]'
    ) as Element;
    oldRow.setAttribute("lvt-destroyed", "/* d */");
    fx.itemState.set("row-1", {
      _k: "row-1",
      "0": "row-1",
      "1": "v1-updated",
    });
    // Override renderItem to return HTML with lvt-mounted on the row.
    const ctx = (fx.applier as any).ctx;
    const origRender = ctx.renderItem;
    ctx.renderItem = () =>
      '<tr data-key="row-1" lvt-mounted="/* m */"><td>v1-updated</td></tr>';
    // Reset hookCalls and count manual onNodeAdded notifications.
    fx.hookCalls.length = 0;
    let nodeAddedCalls = 0;
    ctx.onNodeAdded = () => {
      nodeAddedCalls++;
    };
    // Call apply WITHOUT passing morphdomOptions (third arg).
    applyOp(
      fx,
      makeTargetedOp([["u", "row-1", { "1": "v1-updated" }]])
    );
    // Restore.
    ctx.renderItem = origRender;
    ctx.onNodeAdded = undefined;

    // Both lifecycle hooks fired AND the host was notified about the new node.
    expect(
      fx.hookCalls.find((c) => c.hook === "lvt-destroyed")
    ).toBeDefined();
    expect(
      fx.hookCalls.find((c) => c.hook === "lvt-mounted")
    ).toBeDefined();
    expect(nodeAddedCalls).toBe(1);
  });

  it("morphs the row with childrenOnly:false so root-element attrs are diffed", async () => {
    // Row attribute (class) changes between renders. With childrenOnly:true
    // morphdom would skip attr diffing on the row root. Verify we override
    // and the class makes it onto the live element.
    const morphdom = (await import("morphdom")).default;
    const fx = makeFixture(2);
    fx.itemState.set("row-0", {
      _k: "row-0",
      "0": "row-0",
      "1": "v0",
    });
    const ctx = (fx.applier as any).ctx;
    const origRender = ctx.renderItem;
    ctx.renderItem = () =>
      '<tr data-key="row-0" class="highlighted"><td>v0</td></tr>';

    const morphdomOpts = { childrenOnly: true }; // intentionally provoke the bug
    applyOp(
      fx,
      makeTargetedOp([["u", "row-0", { "1": "v0" }]]),
      morphdomOpts
    );
    ctx.renderItem = origRender;

    // The row root's class attribute should now be "highlighted" — only
    // possible if the applier overrode childrenOnly to false.
    const row = fx.container.querySelector('[data-key="row-0"]')!;
    expect(row.getAttribute("class")).toBe("highlighted");
    // morphdom is referenced just to ensure the import path stays alive
    void morphdom;
  });

  it("returns null from apply() when u op silently no-ops (item state missing)", () => {
    // Stale state: item is in DOM but lookup returns nothing. Previously,
    // applyUpdateRow would log + return silently and apply() would still
    // mark the container as TARGETED_APPLIED → morphdom skips → live DOM
    // stays out of sync forever. With the boolean-return fix, apply()
    // returns null and updateDOM falls back to a full rebuild.
    const fx = makeFixture(3);
    fx.itemState.delete("row-1"); // simulate desync
    const result = applyOp(
      fx,
      makeTargetedOp([["u", "row-1", { "1": "v1-new" }]])
    );
    expect(result).toBeNull();
  });

  it("returns null from apply() when i op anchor is missing", () => {
    const fx = makeFixture(3);
    const result = applyOp(
      fx,
      makeTargetedOp([["i", "ghost-anchor", { _k: "row-new" }]])
    );
    expect(result).toBeNull();
  });

  it("r op is idempotent (apply succeeds even when row already gone)", () => {
    const fx = makeFixture(3);
    fx.container.querySelector('[data-key="row-1"]')!.remove();
    const result = applyOp(
      fx,
      makeTargetedOp([["r", "row-1"]])
    );
    expect(result).toBe(fx.container);
  });

  it("apply() returns null for unknown op type (forward-compat fail-safe)", () => {
    const fx = makeFixture(3);
    const result = applyOp(
      fx,
      makeTargetedOp([["zz-future-op", "row-0"]])
    );
    expect(result).toBeNull();
  });

  it("applyAppend bails entirely on partial render failure (no DOM mutation)", () => {
    const fx = makeFixture(2);
    const ctx = (fx.applier as any).ctx;
    const origRender = ctx.renderItem;
    let calls = 0;
    ctx.renderItem = (item: any, idx: number, statics: string[]) => {
      calls++;
      if (calls === 2) return "<!--bad-->"; // parses to no element
      return origRender(item, idx, statics);
    };
    const items = [
      { _k: "row-a", "0": "row-a", "1": "va" },
      { _k: "row-b", "0": "row-b", "1": "vb" },
    ];
    const result = applyOp(
      fx,
      makeTargetedOp([["a", items]])
    );
    ctx.renderItem = origRender;
    // Without atomic insert, row-a would have been appended before row-b's
    // failure → 3 children. With atomic insert: still 2.
    expect(fx.container.querySelectorAll("tr").length).toBe(2);
    expect(result).toBeNull();
  });

  it("applyPrepend bails entirely on partial render failure", () => {
    const fx = makeFixture(2);
    const ctx = (fx.applier as any).ctx;
    const origRender = ctx.renderItem;
    let calls = 0;
    ctx.renderItem = (item: any, idx: number, statics: string[]) => {
      calls++;
      if (calls === 2) return "<!--bad-->";
      return origRender(item, idx, statics);
    };
    const items = [
      { _k: "row-x", "0": "row-x", "1": "vx" },
      { _k: "row-y", "0": "row-y", "1": "vy" },
    ];
    const result = applyOp(
      fx,
      makeTargetedOp([["p", items]])
    );
    ctx.renderItem = origRender;
    expect(fx.container.querySelectorAll("tr").length).toBe(2);
    expect(result).toBeNull();
  });

  it("staticsContainKeyAttribute rejects longer-named attributes (data-keystone)", () => {
    // Plain `s.includes('data-key=')` returned true here because
    // `data-keystone=` contains `data-key=`-as-substring. The boundary
    // check fixes it: `data-key\s*=` requires `=` after optional
    // whitespace, so `data-keystone=` doesn't match.
    const fx = makeFixture(1);
    const result = fx.applier.canApplyTargeted(
      fx.wrapper,
      {
        d: [{ _k: "x", "0": "value" }],
        s: ['<tr data-keystone="', '"><td>', "</td></tr>"],
      },
      RANGE_PATH,
      true
    );
    expect(result.ok).toBe(false);
  });

  it("staticsContainKeyAttribute accepts data-key as a real attribute", () => {
    const fx = makeFixture(1);
    const result = fx.applier.canApplyTargeted(
      fx.wrapper,
      {
        d: [{ _k: "row-0", "0": "v" }],
        s: ['<tr data-key="', '"><td>', "</td></tr>"],
      },
      RANGE_PATH,
      true
    );
    expect(result.ok).toBe(true);
  });

  it("preserves focus on an input inside the updated row when morphdomOptions provided", () => {
    const fx = makeFixture(3);
    const formStatics = [
      '<tr data-key="',
      '"><td><input name="',
      '" value="',
      '" /></td></tr>',
    ];
    const items = [
      { _k: "row-0", "0": "row-0", "1": "name0", "2": "v0" },
      { _k: "row-1", "0": "row-1", "1": "name1", "2": "v1" },
    ];
    const reslt = fx.renderer.applyUpdate({
      s: ["<div><table><tbody>", "</tbody></table></div>"],
      [RANGE_PATH]: { d: items, s: formStatics, m: { idKey: "0" } },
    });
    document.body.innerHTML = reslt.html;
    const wrapper = document.body.firstElementChild as Element;
    const container = wrapper.querySelector("tbody") as Element;
    fx.itemState.clear();
    for (const it of items) fx.itemState.set(it._k, it);
    fx.itemState.set("row-1", {
      _k: "row-1",
      "0": "row-1",
      "1": "name1",
      "2": "v1-updated",
    });

    const input = container.querySelector(
      '[data-key="row-1"] input'
    ) as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    const morphdomOpts = {
      childrenOnly: false,
      onBeforeElUpdated: (fromEl: any, toEl: any) => {
        if (fromEl === input) {
          for (const a of Array.from(toEl.attributes)) {
            const attr = a as Attr;
            if (attr.name !== "value") {
              fromEl.setAttribute(attr.name, attr.value);
            }
          }
          return false;
        }
        return true;
      },
    };

    fx.applier.canApplyTargeted(
      wrapper,
      { d: items, s: formStatics, m: { idKey: "0" } },
      RANGE_PATH,
      true
    );
    fx.applier.apply(
      {
        rangePath: RANGE_PATH,
        ops: [["u", "row-1", { "2": "v1-updated" }]],
        statics: formStatics,
        idKey: "0",
      },
      undefined,
      morphdomOpts
    );

    expect(document.activeElement).toBe(input);
  });
});

describe("RangeDomApplier - i (insert after)", () => {
  it("inserts a single new row after the anchor", () => {
    const fx = makeFixture(3);
    const newItem = { _k: "row-new", "0": "row-new", "1": "val-new" };
    fx.itemState.set("row-new", newItem);
    applyOp(
      fx,
      makeTargetedOp([["i", "row-1", newItem]])
    );
    const rows = Array.from(fx.container.querySelectorAll("tr"));
    expect(rows.length).toBe(4);
    expect(rows[2].getAttribute("data-key")).toBe("row-new");
  });

  it("fires lvt-mounted on the inserted row + descendants", () => {
    const fx = makeFixture(3);
    const itemHtml = `<tr data-key="row-new" lvt-mounted="/* */"><td lvt-mounted="/* */">val-new</td></tr>`;
    const ctx = (fx.applier as any).ctx;
    ctx.renderItem = () => itemHtml;
    applyOp(
      fx,
      makeTargetedOp([["i", "row-1", { _k: "row-new" }]])
    );
    expect(fx.hookCalls.filter((c) => c.hook === "lvt-mounted").length).toBe(2);
  });
});

describe("RangeDomApplier - a (append)", () => {
  it("appends rows to the end", () => {
    const fx = makeFixture(2);
    const items = [
      { _k: "row-a", "0": "row-a", "1": "va" },
      { _k: "row-b", "0": "row-b", "1": "vb" },
    ];
    items.forEach((it) => fx.itemState.set(it._k, it));
    applyOp(fx, makeTargetedOp([["a", items]]));
    const rows = Array.from(fx.container.querySelectorAll("tr"));
    expect(rows.length).toBe(4);
    expect(rows[2].getAttribute("data-key")).toBe("row-a");
    expect(rows[3].getAttribute("data-key")).toBe("row-b");
  });
});

describe("RangeDomApplier - p (prepend)", () => {
  it("prepends rows to the start", () => {
    const fx = makeFixture(2);
    const items = [
      { _k: "row-x", "0": "row-x", "1": "vx" },
      { _k: "row-y", "0": "row-y", "1": "vy" },
    ];
    items.forEach((it) => fx.itemState.set(it._k, it));
    applyOp(fx, makeTargetedOp([["p", items]]));
    const rows = Array.from(fx.container.querySelectorAll("tr"));
    expect(rows.length).toBe(4);
    expect(rows[0].getAttribute("data-key")).toBe("row-x");
    expect(rows[1].getAttribute("data-key")).toBe("row-y");
  });
});

describe("RangeDomApplier - o (reorder)", () => {
  it("reorders existing rows in-place via DocumentFragment", () => {
    const fx = makeFixture(4);
    const beforeRefs = Array.from(fx.container.children);
    applyOp(
      fx,
      makeTargetedOp([["o", ["row-3", "row-1", "row-0", "row-2"]]])
    );
    const after = Array.from(fx.container.children);
    expect(after.map((r) => r.getAttribute("data-key"))).toEqual([
      "row-3",
      "row-1",
      "row-0",
      "row-2",
    ]);
    // Same element identities — no re-creation
    expect(after.every((el) => beforeRefs.includes(el))).toBe(true);
  });

  it("ignores keys not present in the container", () => {
    const fx = makeFixture(3);
    applyOp(
      fx,
      makeTargetedOp([["o", ["row-2", "ghost", "row-0", "row-1"]]])
    );
    const after = Array.from(fx.container.children).map((r) =>
      r.getAttribute("data-key")
    );
    expect(after).toEqual(["row-2", "row-0", "row-1"]);
  });

  it("fires lvt-destroyed on dropped children (partial newKeyOrder)", () => {
    const fx = makeFixture(4);
    // Tag two of the rows with lvt-destroyed so we can assert hooks fire.
    fx.container
      .querySelector('[data-key="row-1"]')!
      .setAttribute("lvt-destroyed", "/* hook1 */");
    fx.container
      .querySelector('[data-key="row-3"]')!
      .setAttribute("lvt-destroyed", "/* hook3 */");
    fx.hookCalls.length = 0;
    // newKeyOrder excludes row-1 and row-3 → both should be destroyed.
    applyOp(
      fx,
      makeTargetedOp([["o", ["row-2", "row-0"]]])
    );
    const destroyedKeys = fx.hookCalls
      .filter((c) => c.hook === "lvt-destroyed")
      .map((c) => c.key)
      .sort();
    expect(destroyedKeys).toEqual(["row-1", "row-3"]);
    const after = Array.from(fx.container.children).map((r) =>
      r.getAttribute("data-key")
    );
    expect(after).toEqual(["row-2", "row-0"]);
  });
});

describe("RangeDomApplier - adopting a row the page already made", () => {
  // The page adds a row before the server confirms it, with the key the
  // server will use. The confirming op must not add a second copy.
  function localRow(key: string, text: string): Element {
    const tr = document.createElement("tr");
    tr.setAttribute("data-key", key);
    const td = document.createElement("td");
    td.textContent = text;
    tr.appendChild(td);
    return tr;
  }
  const keys = (fx: Fixture) =>
    Array.from(fx.container.children).map((c) => c.getAttribute("data-key"));

  it("i: updates the existing row in place and keeps its identity", () => {
    const fx = makeFixture(3);
    const local = localRow("row-new", "typed");
    fx.container.insertBefore(local, fx.container.children[2]);
    const item = { _k: "row-new", "0": "row-new", "1": "from-server" };
    fx.itemState.set("row-new", item);
    fx.hookCalls.length = 0;
    applyOp(fx, makeTargetedOp([["i", "row-1", item]]), {});
    expect(keys(fx)).toEqual(["row-0", "row-1", "row-new", "row-2"]);
    expect(fx.container.children[2]).toBe(local);
    expect(local.textContent).toBe("from-server");
    // An adopted row was not added, so it gets no lvt-mounted.
    expect(fx.hookCalls.filter((c) => c.hook === "lvt-mounted")).toEqual([]);
  });

  it("i: moves an existing row that is out of place", () => {
    const fx = makeFixture(3);
    const local = localRow("row-new", "typed");
    fx.container.appendChild(local);
    const item = { _k: "row-new", "0": "row-new", "1": "v" };
    fx.itemState.set("row-new", item);
    applyOp(fx, makeTargetedOp([["i", "row-0", item]]), {});
    expect(keys(fx)).toEqual(["row-0", "row-new", "row-1", "row-2"]);
    expect(fx.container.children[1]).toBe(local);
  });

  it("i: mixes adopted and new rows in the order the server sent", () => {
    const fx = makeFixture(2);
    const local = localRow("b", "typed");
    fx.container.insertBefore(local, fx.container.children[1]);
    const items = ["a", "b", "c"].map((k) => ({ _k: k, "0": k, "1": k }));
    for (const it of items) fx.itemState.set(it._k, it);
    applyOp(fx, makeTargetedOp([["i", "row-0", items]]), {});
    expect(keys(fx)).toEqual(["row-0", "a", "b", "c", "row-1"]);
    expect(fx.container.children[2]).toBe(local);
  });

  it("a: adopts a row that is already last", () => {
    const fx = makeFixture(2);
    const local = localRow("row-new", "typed");
    fx.container.appendChild(local);
    const item = { _k: "row-new", "0": "row-new", "1": "v" };
    fx.itemState.set("row-new", item);
    applyOp(fx, makeTargetedOp([["a", item]]), {});
    expect(keys(fx)).toEqual(["row-0", "row-1", "row-new"]);
    expect(fx.container.lastElementChild).toBe(local);
    expect(local.textContent).toBe("v");
  });

  it("p: adopts a row that is already first", () => {
    const fx = makeFixture(2);
    const local = localRow("row-new", "typed");
    fx.container.insertBefore(local, fx.container.firstChild);
    const item = { _k: "row-new", "0": "row-new", "1": "v" };
    fx.itemState.set("row-new", item);
    applyOp(fx, makeTargetedOp([["p", item]]), {});
    expect(keys(fx)).toEqual(["row-new", "row-0", "row-1"]);
    expect(fx.container.firstElementChild).toBe(local);
  });

  it("i: adopts a row that sits before the anchor and moves it after", () => {
    const fx = makeFixture(3);
    const local = localRow("row-new", "typed");
    fx.container.insertBefore(local, fx.container.firstChild);
    const item = { _k: "row-new", "0": "row-new", "1": "v" };
    fx.itemState.set("row-new", item);
    applyOp(fx, makeTargetedOp([["i", "row-1", item]]), {});
    expect(keys(fx)).toEqual(["row-0", "row-1", "row-new", "row-2"]);
    expect(fx.container.children[2]).toBe(local);
  });

  it("i: an item with the anchor's own key leaves the anchor in place", () => {
    const fx = makeFixture(3);
    const anchor = fx.container.children[1];
    const item = { _k: "row-1", "0": "row-1", "1": "again" };
    fx.itemState.set("row-1", item);
    const insertBefore = jest.spyOn(fx.container, "insertBefore");
    applyOp(fx, makeTargetedOp([["i", "row-1", item]]), {});
    expect(insertBefore).not.toHaveBeenCalled(); // a re-insert drops the caret
    expect(keys(fx)).toEqual(["row-0", "row-1", "row-2"]);
    expect(fx.container.children[1]).toBe(anchor);
    expect(anchor.textContent).toContain("again");
  });

  it("adopts a live row once when two items of one op share its key", () => {
    const fx = makeFixture(1);
    const local = localRow("dup", "typed");
    fx.container.appendChild(local);
    const first = { _k: "dup", "0": "dup", "1": "first" };
    const second = { _k: "dup", "0": "dup", "1": "second" };
    fx.itemState.set("dup", first);
    applyOp(fx, makeTargetedOp([["a", [first, second]]]), {});
    // The live row takes the first item; the second is a new row after it.
    expect(keys(fx)).toEqual(["row-0", "dup", "dup"]);
    expect(fx.container.children[1]).toBe(local);
    expect(fx.container.children[2]).not.toBe(local);
  });

  it("tells the host of a new row and not of an adopted one", () => {
    const fx = makeFixture(1);
    const local = localRow("b", "typed");
    fx.container.appendChild(local);
    const added: Element[] = [];
    (fx.applier as any).ctx.onNodeAdded = (el: Element) => added.push(el);
    const items = ["b", "c"].map((k) => ({ _k: k, "0": k, "1": k }));
    for (const it of items) fx.itemState.set(it._k, it);
    applyOp(fx, makeTargetedOp([["a", items]]), {});
    expect(added.map((el) => el.getAttribute("data-key"))).toEqual(["c"]);
  });

  it("morphs an adopted row through the caller's callbacks, so a guard can keep it", () => {
    const fx = makeFixture(1);
    const local = localRow("row-new", "typed");
    fx.container.appendChild(local);
    const item = { _k: "row-new", "0": "row-new", "1": "from-server" };
    fx.itemState.set("row-new", item);
    // What the client's lvt-guard does: refuse the update of this element.
    const options = { onBeforeElUpdated: (from: Element) => from !== local };
    applyOp(fx, makeTargetedOp([["a", item]]), options);
    expect(fx.container.lastElementChild).toBe(local);
    expect(local.textContent).toBe("typed");
  });

  it("does not move a row that is in place, so a selection inside it survives", () => {
    const fx = makeFixture(2);
    const local = localRow("row-new", "typed");
    fx.container.insertBefore(local, fx.container.children[1]);
    const insertBefore = jest.spyOn(fx.container, "insertBefore");
    const item = { _k: "row-new", "0": "row-new", "1": "v" };
    fx.itemState.set("row-new", item);
    applyOp(fx, makeTargetedOp([["i", "row-0", item]]), {});
    expect(insertBefore).not.toHaveBeenCalled();
  });
});
