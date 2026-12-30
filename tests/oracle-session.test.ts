/** @jest-environment node */
jest.mock("../dist/livetemplate-client", () => jest.requireActual("../livetemplate-client"), { virtual: true });
jest.mock("../dist/dom/page-tags", () => jest.requireActual("../dom/page-tags"), { virtual: true });

it("the core tests can open a page, change it and read it", () => {
  const { handle } = require("../oracle-session");
  const { session } = handle({ open: "<p>one</p>" });
  const first = handle({ session, message: { tree: { s: ["<p>", "</p>"], 0: "one" }, meta: { success: true } }, want: "<p>one</p>" });
  expect(first).toMatchObject({ page: "<p>one</p>", html: "<p>one</p>", errors: [] });
  const next = handle({ session, message: { tree: { 0: "two" }, meta: { success: true } }, want: "<p>two</p>" });
  expect(next).toMatchObject({ page: "<p>two</p>", html: "<p>two</p>", want: "<p>two</p>", errors: [] });
  handle({ session, close: true });
  expect(() => handle({ session, message: {} })).toThrow("no session");
});
