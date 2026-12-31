import { EarlyLinks } from "../dom/early-links";

const rules = () => document.querySelectorAll<HTMLScriptElement>("script[type=speculationrules]");
let newest: number;
let early: EarlyLinks;

const press = (id: string) => document.getElementById(id)!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
const isOld = (path: string) => early.isOld(location.origin + path);

beforeEach(() => {
  history.replaceState(null, "", "/a(1)?q=1");
  document.head.innerHTML = "";
  document.body.innerHTML = `<div data-lvt-id="x"><a href="/b"><b id="b">b</b></a><a id="c" href="/c">c</a></div>`;
  (HTMLScriptElement as any).supports = (type: string) => type === "speculationrules";
  (window as any).isSecureContext = true;
  newest = 5;
  early = new EarlyLinks(() => newest);
});
afterEach(() => {
  early.stop();
  delete (HTMLScriptElement as any).supports;
  delete (window as any).isSecureContext;
});

it("puts one rule into the page, with the nonce of its scripts", () => {
  document.head.innerHTML = `<script nonce="n1" type="text/plain"></script>`;
  early.start(`[data-lvt-id="x"]`);
  early.start(`[data-lvt-id="x"]`);
  expect(rules()).toHaveLength(1);
  expect(rules()[0].nonce).toBe("n1");
  const { tag, prefetch: [{ where, eagerness }] } = JSON.parse(rules()[0].textContent!);
  expect(tag).toBe("lvt");
  expect(eagerness).toBe("conservative");
  expect(JSON.stringify(where)).toContain(JSON.stringify(`${location.origin}/a\\(1\\)\\?*`));
});

it("does nothing in a browser without speculation rules", () => {
  (HTMLScriptElement as any).supports = () => false;
  early.start("x");
  delete (HTMLScriptElement as any).supports;
  early.start("x");
  press("b");
  expect([rules().length, isOld("/b")]).toEqual([0, false]);
});

it("adds nothing on plain http, where the browser does not fetch early", () => {
  (window as any).isSecureContext = false;
  early.start("x");
  expect(rules()).toHaveLength(0);
});

describe("a fetched page is old", () => {
  beforeEach(() => early.start(`[data-lvt-id="x"]`));

  it("after an action, and not before", () => {
    press("b");
    expect(isOld("/b")).toBe(false);
    newest++;
    expect([isOld("/b"), isOld("/c")]).toEqual([true, false]);
    press("c");
    expect(isOld("/c")).toBe(false);
  });

  it("if an action ran at the press", () => {
    newest = NaN;
    press("b");
    newest = 6;
    expect(isOld("/b")).toBe(true);
  });

  it("at the second press", () => {
    press("b");
    press("b");
    expect(isOld("/b")).toBe(true);
  });

  it("never without the rule, because the browser has no page then", () => {
    press("b");
    newest++;
    early.stop();
    expect([isOld("/b"), rules().length]).toEqual([false, 0]);
    early.start(`[data-lvt-id="x"]`);
    expect(rules()).toHaveLength(0);
  });
});
