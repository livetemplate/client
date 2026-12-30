/**
 * The attribute census diff — Phase 2's client half of livetemplate#473.
 *
 * The server sends `meta.attributes` with every lvt-* name the template uses,
 * in the AUTHORED spelling; the client warns once per name nothing claims.
 * These tests feed it payloads shaped exactly like the Go side emits.
 */

import * as fs from "fs";
import * as path from "path";
import {
  CORE_CLAIMS,
  isClaimed,
  reportUnclaimedAttributes,
  __resetCensusForTesting,
} from "../attribute-census";
import {
  registerAttribute,
  registeredClaims,
  __resetRegistryForTesting,
  type AttributeHandler,
} from "../attribute-registry";
import {
  registerBuiltinHandlers,
  __resetBuiltinRegistrationForTesting,
} from "../dom/builtin-handlers";

/**
 * Every legitimate name the server census reported across the docs, lvt,
 * prereview and checklistkit template corpus (2026-11-08), authored spelling,
 * less PREREVIEW_NAMES. A page using all of them must warn about none.
 */
const REAL_CORPUS = [
  "lvt-autofocus",
  "lvt-el:addClass",
  "lvt-el:removeClass",
  "lvt-el:reset",
  "lvt-el:setAttr",
  "lvt-el:toggleAttr",
  "lvt-el:toggleClass",
  "lvt-focus-trap",
  "lvt-form:action",
  "lvt-form:disable-with",
  "lvt-form:no-intercept",
  "lvt-form:preserve",
  "lvt-fx:animate",
  "lvt-fx:highlight",
  "lvt-fx:scroll",
  "lvt-ignore",
  "lvt-ignore-attrs",
  "lvt-key",
  "lvt-mod:debounce",
  "lvt-mod:skip-when-typing",
  "lvt-mod:throttle",
  "lvt-nav:no-intercept",
  "lvt-on:click",
  "lvt-on:click-away",
  "lvt-on:window:keydown",
  "lvt-scroll-sentinel",
  "lvt-upload",
  "lvt-upload-with",
];

/**
 * The names whose handlers moved to prereview's own bundle (#473 Phase 4).
 * With core alone, each one warns.
 */
const PREREVIEW_NAMES = [
  "lvt-fx:area-select",
  "lvt-fx:auto-click",
  "lvt-fx:preview-bridge",
  "lvt-fx:proxy-bridge",
  "lvt-fx:region-select",
  "lvt-fx:resize",
  "lvt-fx:text-select",
  "lvt-fx:url-hash",
  "lvt-fx:viewport-report",
  "lvt-spy",
  "lvt-spy-link",
];

/** Mirrors the client's instance-bound upload handler, which is not in the module registry. */
const uploadHandler: AttributeHandler = {
  name: "lvt-upload",
  selectors: ['input[type="file"][lvt-upload]'],
  claims: ["lvt-upload", "lvt-upload-with"],
  setup: () => {},
};
const instanceHandlers = [uploadHandler];

let warn: jest.SpyInstance;

function warnings(): string[] {
  return warn.mock.calls.map((args) => args.join(" "));
}

beforeEach(() => {
  __resetRegistryForTesting();
  __resetBuiltinRegistrationForTesting();
  __resetCensusForTesting();
  registerBuiltinHandlers();
  warn = jest.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
  __resetRegistryForTesting();
});

describe("attribute census", () => {
  it("warns about nothing for the real template corpus", () => {
    reportUnclaimedAttributes(REAL_CORPUS, instanceHandlers);
    expect(warnings()).toEqual([]);
  });

  it("warns about lvt-debounce, which has no effect any more (M5e decision 22)", () => {
    reportUnclaimedAttributes(["lvt-debounce"], instanceHandlers);
    expect(warnings()).toEqual([expect.stringContaining("lvt-debounce")]);
  });

  it("folds case: the server's authored lvt-el:addClass is claimed", () => {
    reportUnclaimedAttributes(["lvt-el:addClass", "LVT-FX:Scroll"], instanceHandlers);
    expect(warnings()).toEqual([]);
  });

  it("claims a whole namespace by prefix", () => {
    reportUnclaimedAttributes(["lvt-on:my-widget-change", "lvt-mod:anything"], instanceHandlers);
    expect(warnings()).toEqual([]);
  });

  it("does not let a prefix claim match a longer exact name", () => {
    expect(isClaimed("lvt-keyboard", CORE_CLAIMS)).toBe(false);
    expect(isClaimed("lvt-key", CORE_CLAIMS)).toBe(true);
  });

  it("warns exactly once for an unknown attribute, naming the authored spelling", () => {
    reportUnclaimedAttributes(["lvt-x:Nope", "lvt-on:click"], instanceHandlers);
    reportUnclaimedAttributes(["lvt-x:nope"], instanceHandlers);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain("lvt-x:Nope");
  });

  it("warns for an lvt-fx: effect nothing implements", () => {
    // The namespace is deliberately not a prefix claim. An effect takes no
    // trigger, so the server reports a name with one whole.
    reportUnclaimedAttributes(["lvt-fx:highlight", "lvt-fx:bogus", "lvt-fx:highlight:on:click"], instanceHandlers);
    expect(warnings()).toHaveLength(2);
    expect(warnings()[0]).toContain("lvt-fx:bogus");
    expect(warnings()[1]).toContain("lvt-fx:highlight:on:click");
  });

  it("warns for dead attributes still present in real templates", () => {
    reportUnclaimedAttributes(["lvt-click", "lvt-change", "lvt-input", "lvt-data-id"], instanceHandlers);
    expect(warnings()).toHaveLength(4);
  });

  it("skips a non-string census entry instead of throwing", () => {
    const names = [7, null, "lvt-x:bad"] as unknown as string[];
    expect(() => reportUnclaimedAttributes(names, instanceHandlers)).not.toThrow();
    expect(warnings()).toHaveLength(1);
  });

  it("warns for each of prereview's names when its bundle is not loaded", () => {
    reportUnclaimedAttributes(PREREVIEW_NAMES, instanceHandlers);
    expect(warnings()).toHaveLength(PREREVIEW_NAMES.length);
  });

  it("lets a low-level handler that omits claims claim its own name", () => {
    registerAttribute({ name: "lvt-x:mine", selectors: ["[lvt-x\\:mine]"], setup: () => {} });
    registerAttribute({ name: "lvt-x:walker", claims: [], selectors: ["*"], setup: () => {} });
    reportUnclaimedAttributes(["lvt-x:mine", "lvt-x:walker"], instanceHandlers);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain("lvt-x:walker");
  });


  it("counts a declarative handler's attribute as its claim", () => {
    registerAttribute({ attribute: "lvt-x:copy", onElementAdded: () => {} });
    reportUnclaimedAttributes(["lvt-x:copy"], instanceHandlers);
    expect(warnings()).toEqual([]);
  });

  it("waits for window load, so a handler registered by then is not reported", () => {
    const readyState = jest.spyOn(document, "readyState", "get").mockReturnValue("interactive");
    try {
      reportUnclaimedAttributes(["lvt-x:late"], instanceHandlers);
      registerAttribute({ attribute: "lvt-x:late", onElementAdded: () => {} });
      window.dispatchEvent(new Event("load"));
      expect(warnings()).toEqual([]);
    } finally {
      readyState.mockRestore();
    }
  });

  it("still reports after load when nothing registered in the meantime", () => {
    const readyState = jest.spyOn(document, "readyState", "get").mockReturnValue("interactive");
    try {
      reportUnclaimedAttributes(["lvt-x:missing"], instanceHandlers);
      expect(warnings()).toEqual([]);
      window.dispatchEvent(new Event("load"));
      expect(warnings()).toHaveLength(1);
    } finally {
      readyState.mockRestore();
    }
  });

  it("claims every lvt-* name the client source reads", () => {
    // The drift guard for CORE_CLAIMS: a mechanism that starts reading a new
    // lvt-* attribute without claiming it would be reported as doing nothing.
    // Every "lvt-…" literal or [lvt-…] selector in the source must be claimed,
    // or be listed here as a string that is not an attribute name.
    const notAttributes: Record<string, string> = {
      "lvt-action": "form field name",
      "lvt-submitter": "form field name",
      "lvt-active": "class name",
      "lvt-loading-bar": "class name",
      "lvt-animate-styles": "element id",
      "lvt-loading-styles": "element id",
      "lvt-unknown": "fallback wrapper id",
      "lvt-redact": "sessionStorage key prefix (the attribute is data-lvt-redact)",
      "lvt-redact-since": "sessionStorage key prefix",
      "lvt-wait": "query parameter name",
      "lvt-page": "query parameter name (the attribute is data-lvt-page)",
      "lvt-toast-stack": "handler name (the attribute is data-lvt-toast-stack)",
      "lvt-note": "tag name (dom/lost-note.ts)",
      "lvt-fade-in": "@keyframes name",
      "lvt-slide-in": "@keyframes name",
      "lvt-scale-in": "@keyframes name",
      "lvt-change": "removed in v0.8.13; a leftover never sends its action, so it must warn",
      "lvt-input": "removed in v0.8.13; a leftover never sends its action, so it must warn",
      "lvt-x:copy": "documentation example",
      "lvt-x:dothing": "documentation example",
    };
    const root = path.join(__dirname, "..");
    const sources: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!["node_modules", "dist", "tests", "coverage"].includes(entry.name) && !entry.name.startsWith(".")) walk(full);
        } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
          sources.push(full);
        }
      }
    };
    walk(root);

    // Not preceded by a name character (so data-lvt-* is skipped), and not a
    // bare namespace followed by ":" (a name built at runtime).
    // A selector escapes its colons (`[lvt-fx\\:scroll]`), so a colon may follow backslashes.
    const literal = /(?<![\w-])["'`[](lvt-[a-z][a-z-]*(?:\\*:[a-z-]+)*)(?![\w:\\-])/g;
    const claims = [...CORE_CLAIMS, ...registeredClaims(), ...registeredClaims(instanceHandlers)];
    const unclaimed = new Set<string>();
    for (const file of sources) {
      for (const [, raw] of fs.readFileSync(file, "utf8").matchAll(literal)) {
        const name = raw.replace(/\\/g, "").split(":on:")[0];
        if (!(name in notAttributes) && !isClaimed(name, claims)) unclaimed.add(`${name} (${path.relative(root, file)})`);
      }
    }
    expect([...unclaimed]).toEqual([]);
  });
});
