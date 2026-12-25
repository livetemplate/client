/**
 * The whole client, with one page for each session, for oracle-server.js.
 *
 *   {"open": "<HTML>"}                               -> {"session": 1}
 *   {"session": 1, "message": {...}, "want": "<HTML>"} -> {"page", "html", "want", "inPlace", "warnings", "errors"}
 *   {"session": 1, "close": true}                    -> {}
 *
 * `page` is what the page holds after the message, and `html` is what the
 * client rebuilds from its tree. `want` comes back from the same parser, so
 * that the three can be compared as text, each with sorted attributes. `inPlace`
 * is the number of lists that changed only their rows, or -1 when the client
 * began with the rows and then compared the whole page.
 */
const { JSDOM } = require("jsdom");

const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});
// The client reads the names of a browser as globals.
for (const name of Object.getOwnPropertyNames(dom.window)) {
  if (!(name in globalThis)) globalThis[name] = dom.window[name];
}
globalThis.window = dom.window;
globalThis.document = dom.window.document;
// Node has these too, and an event of Node does not work in the page.
globalThis.Event = dom.window.Event;
globalThis.CustomEvent = dom.window.CustomEvent;

// stdout has the answers.
const stdout = console.log;
let logged = { warn: [], error: [] };
for (const level of ["debug", "info", "log"]) console[level] = () => {};
for (const level of ["warn", "error"]) console[level] = (...args) => logged[level].push(args.map(String).join(" "));
// The client starts itself when a page is loaded. This page counts as loaded
// now, while it is empty, or the client would connect the first session's page.
Object.defineProperty(document, "readyState", { value: "complete", configurable: true });
const { LiveTemplateClient } = require("./dist/livetemplate-client");
delete document.readyState;
console.log = stdout;

const sessions = new Map();
let last = 0;

const parsed = (html) => {
  const div = document.createElement("div");
  div.innerHTML = html;
  return written(div);
};

/**
 * The HTML in an element, with the attributes of each tag in the order of their
 * names. The order says nothing about a page, and an element that the client
 * keeps gets a new attribute at the end.
 */
const written = (root) => {
  const copy = root.cloneNode(true);
  for (const el of copy.querySelectorAll("*")) {
    if (el.attributes.length < 2) continue;
    const attrs = Array.from(el.attributes).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const attr of attrs) el.removeAttributeNode(attr);
    for (const attr of attrs) el.setAttributeNode(attr);
  }
  return copy.innerHTML;
};

function open(html) {
  const wrapper = document.createElement("div");
  last++;
  // One ID for all: the client removes its listeners when the ID comes again.
  wrapper.setAttribute("data-lvt-id", "w");
  wrapper.innerHTML = html;
  document.body.append(wrapper);
  const client = new LiveTemplateClient();
  client.wrapperElement = wrapper; // connect() does these two
  client.focusManager.attach(wrapper);
  sessions.set(last, { client, wrapper });
  return { session: last };
}

function apply({ client, wrapper }, message, want) {
  logged = { warn: [], error: [] };
  let rules = { y: [], z: [] };
  wrapper.addEventListener("lvt:updated", (e) => (rules = e.detail.rules), { once: true });
  client.receive(JSON.stringify(message));
  const lists = rules.y.filter(({ rule }) => rule === "y8").length;
  const onlyRows = rules.z.length === 1 && rules.z[0].rule === "z7";
  return {
    page: written(wrapper),
    html: parsed(client.treeRenderer.render(client.getTreeState())),
    want: parsed(want),
    inPlace: lists > 0 && !onlyRows ? -1 : lists,
    warnings: logged.warn,
    errors: logged.error,
  };
}

exports.handle = (request) => {
  if (request.open !== undefined) return open(request.open);
  const session = sessions.get(request.session);
  if (!session) throw new Error(`no session ${request.session}`);
  if (request.close) {
    session.wrapper.remove();
    sessions.delete(request.session);
    return {};
  }
  return apply(session, request.message, request.want ?? "");
};
