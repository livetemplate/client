import { PageTags } from "../dom/page-tags";

const page = (html: string) => new DOMParser().parseFromString(html, "text/html");
const attributes = (el: Element) =>
  Object.fromEntries(Array.from(el.attributes, (a) => [a.name, a.value]));

describe("the attributes of <html> and <body> after a link", () => {
  const { documentElement: html, body } = document;
  const wrapper = document.createElement("div");

  beforeEach(() => {
    for (const el of [html, body]) for (const a of Array.from(el.attributes)) el.removeAttribute(a.name);
  });

  it("are the ones of the new page", () => {
    html.lang = "en";
    body.className = "home wide";
    body.setAttribute("data-page", "home");
    const tags = new PageTags(wrapper);
    tags.goTo(page('<html lang="de" dir="ltr"><body class="wide about">'));
    expect(attributes(html)).toEqual({ lang: "de", dir: "ltr" });
    expect(attributes(body)).toEqual({ class: "wide about" });
    tags.goTo(page('<html lang="de"><body>'));
    expect(attributes(html)).toEqual({ lang: "de" });
    expect(attributes(body)).toEqual({});
  });

  it("can have a name that only the parser accepts", () => {
    new PageTags(wrapper).goTo(page('<html><body @click="open = false">'));
    expect(attributes(body)).toEqual({ "@click": "open = false" });
  });

  it("change with an update", () => {
    html.lang = "en";
    body.className = "page";
    const tags = new PageTags(wrapper);
    html.classList.add("js");
    html.setAttribute("data-lvt", "script");
    tags.update({ html: { lang: "de", dir: "ltr" }, body: { class: "page dark", "@click": "a > b" } }, true);
    expect(attributes(html)).toEqual({ lang: "de", dir: "ltr", class: "js", "data-lvt": "script" });
    expect(attributes(body)).toEqual({ class: "page dark", "@click": "a > b" });
    body.classList.add("menu-open");
    tags.update({ html: { dir: null }, body: { class: "dark" } }, false);
    expect(attributes(html)).toEqual({ lang: "de", class: "js", "data-lvt": "script" });
    expect(attributes(body)).toEqual({ class: "dark menu-open", "@click": "a > b" });
    tags.update({ body: {} }, true);
    expect(attributes(body)).toEqual({ class: "menu-open" });
    expect(html.lang).toBe("de");
  });

  it("keep what a script in the head set before the client started", () => {
    const given = { html: { lang: "de", "data-theme": "light", class: "page" } };
    const started = document.createElement("div");
    started.setAttribute("data-lvt-tags", JSON.stringify(given));
    html.lang = "de";
    html.className = "page dark";
    html.setAttribute("data-theme", "dark");
    const tags = new PageTags(started);
    tags.update(given, true);
    expect(attributes(html)).toEqual({ lang: "de", class: "page dark", "data-theme": "dark" });
    tags.update({ html: { lang: "en", class: null } }, false);
    expect(attributes(html)).toEqual({ lang: "en", class: "dark", "data-theme": "dark" });
  });

  it("can have the name of a member of each object", () => {
    const tags = new PageTags(wrapper);
    tags.update({ body: { constructor: "a" } as unknown as Record<string, string> }, false);
    expect(attributes(body)).toEqual({ constructor: "a" });
    tags.update({ body: { constructor: null } as unknown as Record<string, null> }, false);
    expect(attributes(body)).toEqual({});
  });

  it("keep what a script set after the start", () => {
    html.setAttribute("data-theme", "light");
    body.className = "home";
    const tags = new PageTags(wrapper);
    html.setAttribute("data-theme", "dark");
    html.classList.add("js");
    body.classList.add("menu-open");
    body.style.overflow = "hidden";
    tags.goTo(page('<html data-theme="light"><body class="about">'));
    expect(attributes(html)).toEqual({ "data-theme": "dark", class: "js" });
    expect(attributes(body)).toEqual({ class: "menu-open about", style: "overflow: hidden;" });
  });
});
