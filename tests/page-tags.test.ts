import { PageTags } from "../dom/page-tags";

const page = (html: string) => new DOMParser().parseFromString(html, "text/html");
const attributes = (el: Element) =>
  Object.fromEntries(Array.from(el.attributes, (a) => [a.name, a.value]));

describe("the attributes of <html> and <body> after a link", () => {
  const { documentElement: html, body } = document;

  beforeEach(() => {
    for (const el of [html, body]) for (const a of Array.from(el.attributes)) el.removeAttribute(a.name);
  });

  it("are the ones of the new page", () => {
    html.lang = "en";
    body.className = "home wide";
    body.setAttribute("data-page", "home");
    const tags = new PageTags();
    tags.goTo(page('<html lang="de" dir="ltr"><body class="wide about">'));
    expect(attributes(html)).toEqual({ lang: "de", dir: "ltr" });
    expect(attributes(body)).toEqual({ class: "wide about" });
    tags.goTo(page('<html lang="de"><body>'));
    expect(attributes(html)).toEqual({ lang: "de" });
    expect(attributes(body)).toEqual({});
  });

  it("can have a name that only the parser accepts", () => {
    new PageTags().goTo(page('<html><body @click="open = false">'));
    expect(attributes(body)).toEqual({ "@click": "open = false" });
  });

  it("keep what a script set after the start", () => {
    html.setAttribute("data-theme", "light");
    body.className = "home";
    const tags = new PageTags();
    html.setAttribute("data-theme", "dark");
    html.classList.add("js");
    body.classList.add("menu-open");
    body.style.overflow = "hidden";
    tags.goTo(page('<html data-theme="light"><body class="about">'));
    expect(attributes(html)).toEqual({ "data-theme": "dark", class: "js" });
    expect(attributes(body)).toEqual({ class: "menu-open about", style: "overflow: hidden;" });
  });
});
