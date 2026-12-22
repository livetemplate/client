/**
 * The whole client, with one page for each session, for oracle-server.js.
 *
 *   {"open": "<HTML>"}                               -> {"session": 1}
 *   {"session": 1, "message": {...}, "want": "<HTML>"} -> {"page", "html", "want", "inPlace", "warnings", "errors"}
 *   {"session": 1, "close": true}                    -> {}
 *
 * `page` is what the page holds after the message, and `html` is what the
 * client rebuilds from its tree. `want` comes back from the same parser, so
 * that the three can be compared as text. `inPlace` is the number of lists that
 * changed only their rows, or -1 when the client began with the rows and then
 * compared the whole page.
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
  return div.innerHTML;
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
  let renders = 0;
  const { renderState } = client.treeRenderer;
  client.treeRenderer.renderState = function () {
    renders++;
    return renderState.call(this);
  };
  window.__lvtTargetedHits = 0;
  try {
    client.handleWebSocketPayload(message);
  } finally {
    delete client.treeRenderer.renderState;
  }
  return {
    page: wrapper.innerHTML,
    html: parsed(client.treeRenderer.renderState()),
    want: parsed(want),
    inPlace: renders > 0 ? -1 : window.__lvtTargetedHits,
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
