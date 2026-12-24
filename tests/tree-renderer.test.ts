/**
 * TreeRenderer Tests - Range to Non-Range Transitions
 *
 * In LiveTemplate, tree structures represent rendered template content:
 *
 * "Range" structure: Represents a {{range .Items}}...{{end}} loop
 *   - Has `d` (dynamics): Array of rendered items
 *   - Has `s` (statics): Array of static HTML between dynamic slots
 *   - Example: { d: [{0: "Item 1"}, {0: "Item 2"}], s: ["<li>", "</li>"] }
 *
 * "Non-range" structure: Any other content (e.g., {{else}} clause)
 *   - Has numbered keys for dynamic content
 *   - Has `s` for statics, but NO `d` array
 *   - Example: { s: ["<p>No items</p>"], 0: "search query" }
 *
 * The bug these tests cover: When transitioning from range to non-range,
 * the old merge behavior preserved the `d` array, causing old items to
 * render with new statics (e.g., "No posts found matching [old post title]").
 */
import { TreeRenderer } from "../state/tree-renderer";
import { createLogger } from "../utils/logger";

describe("TreeRenderer", () => {
  let renderer: TreeRenderer;
  let mockConsole: {
    error: jest.Mock;
    warn: jest.Mock;
    info: jest.Mock;
    debug: jest.Mock;
    log: jest.Mock;
  };

  beforeEach(() => {
    mockConsole = {
      error: jest.fn(),
      warn: jest.fn(),
      info: jest.fn(),
      debug: jest.fn(),
      log: jest.fn(),
    };
    const logger = createLogger({
      level: "debug",
      sink: mockConsole as unknown as Console,
    });
    renderer = new TreeRenderer(logger);
  });

  describe("applyUpdate - range to non-range transition", () => {
    it("should replace range structure with else clause content", () => {
      // Initial state: range with items (posts exist)
      const initialUpdate = {
        s: ["<div>", "</div>"],
        0: {
          d: [
            { 0: "Post Title 1", _k: "id-1" },
            { 0: "Post Title 2", _k: "id-2" },
          ],
          s: ["<p>", "</p>"],
        },
      };
      renderer.applyUpdate(initialUpdate);

      // Verify initial state has range items
      const stateAfterInitial = renderer.getTreeState();
      expect(stateAfterInitial[0]).toHaveProperty("d");
      expect(stateAfterInitial[0].d).toHaveLength(2);

      // Update: else clause (no posts, search returned empty)
      // This is what the server sends when range becomes empty
      const elseUpdate = {
        0: {
          s: ['<p>No posts found matching "', '"</p>'],
          0: "search query",
        },
      };
      renderer.applyUpdate(elseUpdate);

      // Verify: old range 'd' should be REPLACED, not preserved
      const stateAfterElse = renderer.getTreeState();

      // The key assertion: 'd' should NOT exist after range→non-range transition
      expect(stateAfterElse[0]).not.toHaveProperty("d");

      // Should have the else clause content
      expect(stateAfterElse[0]).toHaveProperty("0", "search query");
      expect(stateAfterElse[0].s).toEqual([
        '<p>No posts found matching "',
        '"</p>',
      ]);
    });

    it("should preserve range structure when update also has range", () => {
      // Initial state: range with items
      const initialUpdate = {
        s: ["<div>", "</div>"],
        0: {
          d: [{ 0: "Item 1", _k: "id-1" }],
          s: ["<li>", "</li>"],
        },
      };
      renderer.applyUpdate(initialUpdate);

      // Update: still a range but with different items
      const rangeUpdate = {
        0: {
          d: [
            { 0: "Item 1", _k: "id-1" },
            { 0: "Item 2", _k: "id-2" },
          ],
          s: ["<li>", "</li>"],
        },
      };
      renderer.applyUpdate(rangeUpdate);

      // Should merge/update the range, not replace entirely
      const state = renderer.getTreeState();
      expect(state[0]).toHaveProperty("d");
      expect(state[0].d).toHaveLength(2);
    });

    it("should handle nested range to non-range transitions", () => {
      // Initial: nested structure with range
      const initialUpdate = {
        s: ["<main>", "</main>"],
        0: {
          s: ["<section>", "</section>"],
          0: {
            d: [{ 0: "Nested Item", _k: "nested-1" }],
            s: ["<span>", "</span>"],
          },
        },
      };
      renderer.applyUpdate(initialUpdate);

      // Update nested path with non-range content
      const nestedElseUpdate = {
        0: {
          0: {
            s: ["<p>", "</p>"],
            0: "No nested items",
          },
        },
      };
      renderer.applyUpdate(nestedElseUpdate);

      // Nested range should be replaced
      const state = renderer.getTreeState();
      expect(state[0][0]).not.toHaveProperty("d");
      expect(state[0][0][0]).toBe("No nested items");
    });

    it("should replace a range node with a non-range node that nests its own range", () => {
      // A branch switch (e.g. {{if .A}}…{{else}}…{{end}}) can put a non-range
      // node where a range node was. When the new node holds a range DEEPER
      // down, "range anywhere → none" doesn't fire, and a key-by-key merge kept
      // the old node's `d`, so it still rendered as the old range with the new
      // statics and the new content vanished.
      renderer.applyUpdate({
        s: ["<main>", "</main>"],
        0: {
          s: ["<section>", "</section>"],
          0: {
            d: [{ 0: "old row", _k: "r1" }],
            s: ["<li>", "</li>"],
            m: { idKey: "_k" },
          },
        },
      });

      const result = renderer.applyUpdate({
        0: {
          s: ["<section>", "</section>"],
          0: {
            s: ["<div class=\"code\">", "</div>"],
            0: {
              d: [{ 0: "new line", _k: "n1" }],
              s: ["<p>", "</p>"],
              m: { idKey: "_k" },
            },
          },
        },
      });

      const state = renderer.getTreeState();
      expect(state[0][0]).not.toHaveProperty("d");
      expect(state[0][0]).not.toHaveProperty("m");
      expect(result.html).toContain('<div class="code">');
      expect(result.html).toContain("new line");
      expect(result.html).not.toContain("old row");
    });

    it("should replace a non-range node with a range node", () => {
      renderer.applyUpdate({
        s: ["<main>", "</main>"],
        0: { s: ["<p>", "</p>"], 0: "empty" },
      });
      const result = renderer.applyUpdate({
        0: {
          d: [{ 0: "row", _k: "r1" }],
          s: ["<li>", "</li>"],
          m: { idKey: "_k" },
        },
      });
      const state = renderer.getTreeState();
      expect(state[0]).not.toHaveProperty("0");
      expect(result.html).toContain("<li>row</li>");
      expect(result.html).not.toContain("empty");
    });
  });

  describe("list operations", () => {
    it.each([
      ["at the top", { s: ["<p>", "</p>"], 0: "text" }, { 0: [["r", "a"]] }],
      ["inside a part", { s: ["<p>", "</p>"], 0: { s: ["<b>", "</b>"], 0: "text" } }, { 0: { 0: [["r", "a"]] } }],
    ])("throws for operations on a slot without a list, %s", (_, page, update) => {
      renderer.applyUpdate(page as any);
      expect(() => renderer.applyUpdate(update as any)).toThrow("holds no list");
    });
  });

  describe("render - values that look like template actions", () => {
    // A value is data, so text such as an .http file's {{host}} or a JSON
    // body's "{{payload}}" renders as sent, whatever its braces.
    it("renders a value that starts with {{ and ends with }}", () => {
      const result = renderer.applyUpdate({
        s: ["<span>", "</span><code>", "</code>"],
        0: "{{host}}/users/{{id}}",
        1: "{{token}}",
      });
      expect(result.html).toContain("<span>{{host}}/users/{{id}}</span>");
      expect(result.html).toContain("<code>{{token}}</code>");
    });

    it("renders one inside a range item", () => {
      const result = renderer.applyUpdate({
        s: ["<ul>", "</ul>"],
        0: { d: [{ 0: "{{payload}}", _k: "1" }], s: ["<li>", "</li>"] },
      });
      expect(result.html).toContain("<li>{{payload}}</li>");
    });

    it("renders one in an attribute", () => {
      const result = renderer.applyUpdate({
        s: ['<a title="', '">t</a>'],
        0: "{{x}}",
      });
      expect(result.html).toContain('<a title="{{x}}">t</a>');
    });

    // The server escapes values; the client keeps the escaping, braces or not.
    it("keeps an escaped value escaped", () => {
      const result = renderer.applyUpdate({
        s: ["<p>", "</p>"],
        0: "{{&lt;script&gt;alert(1)&lt;/script&gt;}}",
      });
      expect(result.html).toContain(
        "<p>{{&lt;script&gt;alert(1)&lt;/script&gt;}}</p>"
      );
      expect(result.html).not.toContain("<script>");
    });
  });

  describe("render - range to non-range transition", () => {
    it("should render else content after range items are removed", () => {
      // Initial: range with items
      const initialUpdate = {
        s: ["<ul>", "</ul>"],
        0: {
          d: [
            { 0: "Apple", _k: "1" },
            { 0: "Banana", _k: "2" },
          ],
          s: ["<li>", "</li>"],
        },
      };
      const initialResult = renderer.applyUpdate(initialUpdate);

      expect(initialResult.html).toContain("<li>Apple</li>");
      expect(initialResult.html).toContain("<li>Banana</li>");

      // Update to else clause
      const elseUpdate = {
        0: {
          s: ["<p>", "</p>"],
          0: "No items available",
        },
      };
      const elseResult = renderer.applyUpdate(elseUpdate);

      // Should NOT contain old items
      expect(elseResult.html).not.toContain("Apple");
      expect(elseResult.html).not.toContain("Banana");
      // Should contain else content
      expect(elseResult.html).toContain("<p>No items available</p>");
    });
  });

  describe("render - NESTED range to non-range transition", () => {
    /**
     * This tests the case where a range is nested inside another structure:
     *
     * Template:
     *   {{if .ShowList}}
     *     <ul>
     *     {{range .Items}}
     *       <li id="{{.ID}}">{{.Text}}</li>
     *     {{end}}
     *     </ul>
     *   {{else}}
     *     <p>List is hidden</p>
     *   {{end}}
     *
     * When ShowList goes from true to false:
     * - Position 0 changes from {0: {range...}, s: ["<ul>", "</ul>"]}
     * - To {s: ["<p>List is hidden</p>"]}
     *
     * The nested range at position 0.0 must be removed, not preserved.
     */
    it("should replace nested range structure with else clause", () => {
      // Initial state: ShowList=true with items
      // Structure: position 0 contains a UL wrapper with nested range at 0.0
      const initialUpdate = {
        s: ["<div>", "</div>"],
        0: {
          // The if-branch: UL wrapper containing the range
          0: {
            // The range (nested at position 0.0)
            d: [
              { 0: "item-1", 1: "Apple", _k: "item-1" },
              { 0: "item-2", 1: "Banana", _k: "item-2" },
            ],
            s: ['<li id="', '">', "</li>"],
          },
          s: ["<ul>", "</ul>"], // UL wrapper statics
        },
      };
      const initialResult = renderer.applyUpdate(initialUpdate);

      expect(initialResult.html).toContain("<ul>");
      expect(initialResult.html).toContain('<li id="item-1">Apple</li>');
      expect(initialResult.html).toContain('<li id="item-2">Banana</li>');
      expect(initialResult.html).toContain("</ul>");

      // Update: ShowList=false, show else clause
      // The nested range should be completely replaced
      const elseUpdate = {
        0: {
          // The else-branch: just a paragraph
          s: ["<p>List is hidden</p>"],
        },
      };
      const elseResult = renderer.applyUpdate(elseUpdate);

      // Verify the tree state doesn't contain orphaned range data
      const treeState = renderer.getTreeState();
      expect(treeState[0]).not.toHaveProperty("d");
      expect(treeState[0][0]).toBeUndefined(); // Nested range should be gone

      // Should NOT contain old items
      expect(elseResult.html).not.toContain("Apple");
      expect(elseResult.html).not.toContain("Banana");
      expect(elseResult.html).not.toContain("<ul>");
      expect(elseResult.html).not.toContain("<li");

      // Should contain else content
      expect(elseResult.html).toContain("<p>List is hidden</p>");
    });

    it("should handle transition back from else to nested range", () => {
      // Start with else clause (ShowList=false)
      const elseUpdate = {
        s: ["<div>", "</div>"],
        0: {
          s: ["<p>List is hidden</p>"],
        },
      };
      renderer.applyUpdate(elseUpdate);

      // Transition to ShowList=true with items
      const rangeUpdate = {
        0: {
          0: {
            d: [
              { 0: "item-1", 1: "New Item", _k: "item-1" },
            ],
            s: ['<li id="', '">', "</li>"],
          },
          s: ["<ul>", "</ul>"],
        },
      };
      const rangeResult = renderer.applyUpdate(rangeUpdate);

      // Should show the list now
      expect(rangeResult.html).toContain("<ul>");
      expect(rangeResult.html).toContain('<li id="item-1">New Item</li>');
      expect(rangeResult.html).not.toContain("List is hidden");
    });

    it("should handle deeply nested range to non-range transition", () => {
      // Initial: deeply nested structure with range at position 0.0.0
      const initialUpdate = {
        s: ["<main>", "</main>"],
        0: {
          s: ["<section>", "</section>"],
          0: {
            s: ["<div>", "</div>"],
            0: {
              // Range nested 3 levels deep
              d: [
                { 0: "deep-1", 1: "Deep Item 1", _k: "deep-1" },
                { 0: "deep-2", 1: "Deep Item 2", _k: "deep-2" },
              ],
              s: ['<span id="', '">', "</span>"],
            },
          },
        },
      };
      const initialResult = renderer.applyUpdate(initialUpdate);

      expect(initialResult.html).toContain('<span id="deep-1">Deep Item 1</span>');
      expect(initialResult.html).toContain('<span id="deep-2">Deep Item 2</span>');

      // Replace the entire nested structure with simple content
      const simpleUpdate = {
        0: {
          s: ["<p>No content</p>"],
        },
      };
      const simpleResult = renderer.applyUpdate(simpleUpdate);

      // All nested range data should be gone
      expect(simpleResult.html).not.toContain("Deep Item");
      expect(simpleResult.html).not.toContain("<span");
      expect(simpleResult.html).toContain("<p>No content</p>");

      // Verify tree state is clean
      const treeState = renderer.getTreeState();
      expect(treeState[0]).not.toHaveProperty("d");
      expect(treeState[0][0]).toBeUndefined();
    });
  });

  describe("applyUpdate - targeted-apply opt-in", () => {
    const ROW_STATICS = ['<tr data-key="', '"><td>', "</td></tr>"];

    function seedRange(items: any[]) {
      renderer.applyUpdate({
        s: ["<table><tbody>", "</tbody></table>"],
        0: { d: items, s: ROW_STATICS, m: { idKey: "0" } },
      });
    }

    it("returns targetedOps and emits placeholder when canApplyTargeted true", () => {
      seedRange([
        { _k: "row-0", "0": "row-0", "1": "v0" },
        { _k: "row-1", "0": "row-1", "1": "v1" },
      ]);
      const result = renderer.applyUpdate(
        { 0: [["r", "row-1"]] as any },
        { canApplyTargeted: () => ({ ok: true, rule: "y8" }) }
      );
      expect(result.targetedOps).toBeDefined();
      expect(result.targetedOps!.length).toBe(1);
      const op = result.targetedOps![0];
      expect(op.rangePath).toBe("0");
      expect(op.ops).toEqual([["r", "row-1"]]);
      expect(op.statics).toEqual(ROW_STATICS);
      expect(op.idKey).toBe("0");
      expect(result.html).toContain(
        '<tbody><tr data-lvt-targeted-skip="0"></tr></tbody>'
      );
      expect(result.html).not.toContain("row-0");
      expect(result.html).not.toContain("row-1");
    });

    it("falls back to deepClone path when canApplyTargeted false", () => {
      seedRange([
        { _k: "row-0", "0": "row-0", "1": "v0" },
        { _k: "row-1", "0": "row-1", "1": "v1" },
      ]);
      const result = renderer.applyUpdate(
        { 0: [["r", "row-1"]] as any },
        { canApplyTargeted: () => ({ ok: false, rule: "y6" }) }
      );
      expect(result.targetedOps).toBeUndefined();
      expect(result.html).toContain("row-0");
      expect(result.html).not.toContain("row-1");
      expect(result.html).not.toContain("lvt-targeted-skip");
    });

    it("mutates treeState in place on the targeted path (no extra deep copy)", () => {
      const items = [
        { _k: "row-0", "0": "row-0", "1": "v0" },
        { _k: "row-1", "0": "row-1", "1": "v1" },
      ];
      seedRange(items);
      const beforeRange = renderer.getTreeState()[0];
      const beforeItems = beforeRange.d;
      renderer.applyUpdate({ 0: [["r", "row-0"]] as any }, {
        canApplyTargeted: () => ({ ok: true, rule: "y8" }),
      });
      const afterRange = renderer.getTreeState()[0];
      // Same items array reference (in-place splice). The fallback path
      // would have replaced the entire range structure with a fresh deep clone.
      expect(afterRange.d).toBe(beforeItems);
      expect(afterRange.d.length).toBe(1);
      expect(afterRange.d[0]._k).toBe("row-1");
    });

    it("does not emit targetedOps when no diff-op keys are present", () => {
      seedRange([{ _k: "row-0", "0": "row-0", "1": "v0" }]);
      const result = renderer.applyUpdate(
        { 1: { 0: "scalar" } },
        { canApplyTargeted: () => ({ ok: true, rule: "y8" }) }
      );
      expect(result.targetedOps).toBeUndefined();
      expect(result.html).not.toContain("lvt-targeted-skip");
    });
  });
});
