import { LiveTemplateClient } from "../livetemplate-client";
import { KEYED_SELECTOR } from "../dom/duplicate-keys";

describe("duplicate key warning", () => {
  let warn: jest.SpyInstance;
  let wrapper: HTMLElement;

  const duplicateWarnings = (): string[] =>
    warn.mock.calls
      .map((args) => args.join(" "))
      .filter((line) => line.includes("Duplicate key"));

  /** Renders `html` plus a counter, then patches the counter once. */
  const renderThenPatch = (client: LiveTemplateClient, html: string) => {
    client.updateDOM(wrapper, { s: [html + "<span>", "</span>"], 0: "a" });
    warn.mockClear();
    client.updateDOM(wrapper, { 0: "b" });
  };

  beforeEach(() => {
    warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    jest.spyOn(console, "debug").mockImplementation(() => {});
    document.body.innerHTML = `<div data-lvt-id="test-duplicate-keys"></div>`;
    wrapper = document.body.firstElementChild as HTMLElement;
  });

  afterEach(() => jest.restoreAllMocks());

  it("warns once per patch for each shared key, naming key and tags", () => {
    renderThenPatch(
      new LiveTemplateClient({ debug: true }),
      `<ul><li data-key="a">1</li><li data-key="a">2</li><li data-key="a">3</li></ul>` +
        `<p data-key="b"></p><div><p data-key="b"></p></div>`
    );

    expect(duplicateWarnings()).toEqual([
      expect.stringContaining(`Duplicate key "a" on 3 elements (<li>, <li>, <li>)`),
      expect.stringContaining(`Duplicate key "b" on 2 elements (<p>, <p>)`),
    ]);
  });

  it("treats data-key and data-lvt-key as one namespace", () => {
    renderThenPatch(
      new LiveTemplateClient({ logLevel: "debug" }),
      `<p data-key="a"></p><b data-lvt-key="a"></b>`
    );

    expect(duplicateWarnings()).toEqual([
      expect.stringContaining(`(<p>, <b>)`),
    ]);
  });

  it("stays quiet for unique and empty keys", () => {
    renderThenPatch(
      new LiveTemplateClient({ debug: true }),
      `<p data-key="a"></p><p data-key="b"></p><p data-key=""></p><p data-key=""></p>`
    );

    expect(duplicateWarnings()).toEqual([]);
  });

  it("does not scan when debug mode is off", () => {
    const query = jest.spyOn(Element.prototype, "querySelectorAll");

    renderThenPatch(
      new LiveTemplateClient(),
      `<p data-key="a"></p><p data-key="a"></p>`
    );

    expect(query.mock.calls.map(([selector]) => selector)).not.toContain(
      KEYED_SELECTOR
    );
    expect(duplicateWarnings()).toEqual([]);
  });

  describe("data-lvt-debug", () => {
    const autoInitDebug = (): boolean => {
      jest
        .spyOn(LiveTemplateClient.prototype, "connect")
        .mockResolvedValue(undefined);
      LiveTemplateClient.autoInit();
      return (window as any).liveTemplateClient.logger.isDebugEnabled();
    };

    afterEach(() => {
      document.body.removeAttribute("data-lvt-debug");
      delete (window as any).liveTemplateClient;
    });

    it("is off without the attribute", () => {
      expect(autoInitDebug()).toBe(false);
    });

    it("turns debug mode on from <body>", () => {
      document.body.setAttribute("data-lvt-debug", "");
      expect(autoInitDebug()).toBe(true);
    });

    it("turns debug mode on from the wrapper", () => {
      wrapper.setAttribute("data-lvt-debug", "");
      expect(autoInitDebug()).toBe(true);
    });

    it("lets the wrapper's \"false\" override <body>", () => {
      document.body.setAttribute("data-lvt-debug", "");
      wrapper.setAttribute("data-lvt-debug", "false");
      expect(autoInitDebug()).toBe(false);
    });
  });
});
