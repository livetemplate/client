/**
 * Applies the saved updates of core to a page. Core writes them in
 * testdata/wire of the livetemplate repo: the text that a live handler sent,
 * and the page that html/template makes from the same state.
 *
 *   LIVETEMPLATE_FIXTURES_DIR=<core>/testdata/wire npx jest wire-fixtures
 *
 * Without the folder the tests skip. With LIVETEMPLATE_FIXTURES_REQUIRED=1
 * they fail.
 */
import "./helpers/frozen-merge";
import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";
import { LiveTemplateClient } from "../livetemplate-client";
import { WIRE } from "../state/decode";
import type { UpdateRules } from "../types";

interface Step {
  state: unknown;
  message: string;
  html: string;
  title?: string;
  inPlace?: boolean;
}

interface Case {
  name: string;
  template: string;
  steps: Step[];
}

const dir = process.env.LIVETEMPLATE_FIXTURES_DIR;
const required = process.env.LIVETEMPLATE_FIXTURES_REQUIRED === "1";
const cases: Case[] =
  dir && existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .sort()
        .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")))
    : [];

/** The two ways into the client: a message of the server, and a bare tree. */
const entries: Record<string, (client: any, wrapper: Element, message: any) => UpdateRules> = {
  "a message": (client, wrapper, message) => {
    let rules!: UpdateRules;
    wrapper.addEventListener("lvt:updated", (e: any) => (rules = e.detail.rules), { once: true });
    client.receive(JSON.stringify(message));
    return rules;
  },
  "a tree": (client, wrapper, message) => client.updateDOM(wrapper, message.tree),
};

/** One parser reads both sides, because &#34; and &quot; are the same text. */
const parsed = (html: string): HTMLElement => {
  const div = document.createElement("div");
  div.innerHTML = html;
  return div;
};

/** What the user sees in the ticks and choices. If the server marks no option, the choice is not its own. */
const choices = (root: Element): string => {
  const ticks = Array.from(root.querySelectorAll("input"), (input) => input.checked);
  const chosen = Array.from(root.querySelectorAll("select"), (select) =>
    select.querySelector("option[selected]") ? Array.from(select.selectedOptions, ({ index }) => index) : select.selectedIndex >= 0
  );
  return JSON.stringify([ticks, chosen]);
};

/** The number of lists that the message changes with operations. */
const listsWithOps = (value: unknown): number => {
  if (!value || typeof value !== "object") return 0;
  if (Array.isArray(value)) return Array.isArray(value[0]) ? 1 : 0;
  return Object.entries(value).reduce(
    (n: number, [slot, v]) => n + (/^\d+$/.test(slot) ? listsWithOps(v) : 0), // not s, d, m or the table S
    0
  );
};

const open = (step: Step) => {
  document.title = "";
  document.body.innerHTML = `<div data-lvt-id="w">${step.html}</div>`;
  const wrapper = document.body.firstElementChild as HTMLElement;
  const client: any = new LiveTemplateClient();
  client.wrapperElement = wrapper; // connect() does these two
  client.focusManager.attach(wrapper);
  return { client, wrapper };
};

beforeEach(() => {
  jest.spyOn(console, "debug").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {}); // a full comparison logs a warning
});
afterEach(() => {
  jest.restoreAllMocks();
});

if (cases.length === 0) {
  (required ? it : it.skip)("has the saved updates of core", () => {
    throw new Error(`no saved updates in LIVETEMPLATE_FIXTURES_DIR (${dir})`);
  });
}

for (const { name, steps } of cases) {
  describe(`wire: ${name}`, () => {
    it.each(Object.entries(entries))("from %s", (entry, apply) => {
      const { client, wrapper } = open(steps[0]);
      expect(JSON.parse(steps[0].message).wire).toBe(WIRE); // core has the same number
      const failures: string[] = [];
      steps.forEach((step, i) => {
        const message = JSON.parse(step.message);
        const lists = listsWithOps(message.tree);
        const { y, z } = apply(client, wrapper, message);
        const inPlace =
          lists > 0 && y.filter(({ rule }) => rule === "y8").length === lists && ["z6", "z7"].includes(z.map(({ rule }) => rule).join());
        const check = (what: string, got: unknown, want: unknown) => {
          if (got !== want) failures.push(`step ${i + 1}, ${what}:\n  ${got}\nwant\n  ${want}`);
        };
        check("the page", wrapper.innerHTML, parsed(step.html).innerHTML);
        check("the choices", choices(wrapper), choices(parsed(step.html)));
        check("the rebuilt HTML", parsed(client.treeRenderer.render(client.getTreeState())).innerHTML, parsed(step.html).innerHTML);
        if (step.inPlace) check("changed row by row", inPlace, true);
        if (step.title !== undefined && entry === "a message") {
          check("the title", document.title, parsed(step.title).textContent);
        }
      });
      if (failures.length) throw new Error(failures.join("\n\n"));
    });
  });
}
