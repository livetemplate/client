/**
 * The whole client, with one page for each session, for oracle-server.js.
 *
 *   {"open": "<HTML>"}                               -> {"session": 1}
 *   {"session": 1, "message": {...}, "want": "<HTML>"} -> {"page", "html", "want", "inPlace", "warnings", "errors"}
 *   {"session": 1, "close": true}                    -> {}
 *
 * `page` is what the page holds after the message, and `html` is what the
 * client rebuilds from its tree. `want` comes back from the same parser, so
 * that the three can be compared as text, each with sorted attributes and with
 * what each field shows. `inPlace` is the number of lists of which Render wrote
 * only the rows that changed, or -1 when the client then compared the page with
 * all rows.
 *
 * The HTML can be a full page. Then the three begin with the title and the tags
 * <html> and <body>. All sessions have one document, so only one full page can be
 * open at a time.
 */
const { JSDOM } = require("jsdom");
const Select = require("jsdom/lib/jsdom/living/nodes/HTMLSelectElement-impl").implementation;

// Chrome chooses a selected option that comes into a select. jsdom keeps the last
// chosen one in the order of the page.
const optionAdded = Select.prototype._descendantAdded;
Select.prototype._descendantAdded = function (parent, child) {
  if (child._selectedness) child._removeOtherSelectedness();
  optionAdded.call(this, parent, child);
};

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
const { PageTags } = require("./dist/dom/page-tags");
delete document.readyState;
console.log = stdout;

const sessions = new Map();
let last = 0;

const parsed = (html) => {
  const div = document.createElement("div");
  div.innerHTML = html;
  return written(div);
};

/** The document of a full page, and undefined for a part of one. */
const fullPage = (html) =>
  /^\s*<(!doctype|html)\b/i.test(html) ? new DOMParser().parseFromString(html, "text/html") : undefined;

/** The title and the tags around the live part. A class has no order. */
const outside = (doc) => {
  const tag = (el) => {
    const copy = el.cloneNode();
    if (copy.classList.length > 0) copy.className = [...new Set(copy.classList)].sort().join(" ");
    sortAttributes(copy);
    return copy.outerHTML;
  };
  return `${tag(doc.documentElement)}${tag(doc.body)}<title>${doc.title}</title>`;
};

const sortAttributes = (el) => {
  const attrs = Array.from(el.attributes).sort((a, b) => (a.name < b.name ? -1 : 1));
  for (const attr of attrs) el.removeAttributeNode(attr);
  for (const attr of attrs) el.setAttributeNode(attr);
};

/**
 * The HTML in an element, with the attributes of each tag in the order of their
 * names, and with what each field shows. The order says nothing about a page, and
 * an element that the client keeps gets a new attribute at the end.
 */
const written = (root) => {
  const copy = root.cloneNode(true);
  tidy(root, copy);
  return copy.innerHTML;
};

const tidy = (root, copy) => {
  const originals = root.querySelectorAll("*");
  copy.querySelectorAll("*").forEach((el, i) => {
    const shows = shown(originals[i]);
    if (shows !== undefined) el.setAttribute("shows", shows);
    sortAttributes(el);
    if (el.localName === "template") tidy(originals[i].content, el.content);
  });
};

/**
 * What the user sees in a field. The attributes do not say it, because the browser
 * no longer reads them after a change. If the server marks no option of a select,
 * the choice belongs to the page, and only a select with no choice at all is wrong.
 */
const shown = (el) => {
  switch (el.localName) {
    case "input":
      return ["checkbox", "radio"].includes(el.type) ? String(el.checked) : el.value;
    case "textarea":
      return el.value;
    case "select": {
      const chosen = Array.from(el.options).flatMap((option, i) => (option.selected ? [i] : []));
      return el.multiple || el.querySelector("option[selected]") ? chosen.join() : String(chosen.length > 0);
    }
  }
};

function open(html) {
  const wrapper = document.createElement("div");
  last++;
  // One ID for all: the client removes its listeners when the ID comes again.
  wrapper.setAttribute("data-lvt-id", "w");
  const doc = fullPage(html);
  if (doc) {
    wrapper.append(...doc.body.childNodes);
    wearTags(doc);
  } else wrapper.innerHTML = html;
  document.body.append(wrapper);
  const client = new LiveTemplateClient();
  client.wrapperElement = wrapper; // connect() does these three
  client.pageTags = new PageTags(wrapper);
  client.user.attach(wrapper);
  sessions.set(last, { client, wrapper });
  return { session: last };
}

/** Gives the title and the attributes of <html> and <body> of a page to the document. */
function wearTags({ documentElement, body, title }) {
  document.title = title;
  for (const [el, from] of [[document.documentElement, documentElement], [document.body, body]]) {
    for (const { name } of Array.from(el.attributes)) el.removeAttribute(name);
    for (const attr of Array.from(from.attributes)) el.setAttributeNode(attr.cloneNode());
  }
}

function apply({ client, wrapper }, message, want) {
  logged = { warn: [], error: [] };
  let rules = { y: [], z: [] };
  wrapper.addEventListener("lvt:updated", (e) => (rules = e.detail.rules), { once: true });
  client.receive(JSON.stringify(message));
  const lists = rules.y.filter(({ rule }) => rule === "y3").length;
  const onlyRows = rules.z.length === 1 && rules.z[0].rule === "z7";
  const doc = fullPage(want);
  const head = doc ? outside(doc) : "";
  return {
    page: (doc ? outside(document) : "") + written(wrapper),
    html: head + parsed(client.treeRenderer.render(client.getTreeState())),
    want: head + (doc ? written(doc.body) : parsed(want)),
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
    session.client.user.detach();
    session.wrapper.remove();
    sessions.delete(request.session);
    return {};
  }
  return apply(session, request.message, request.want ?? "");
};
