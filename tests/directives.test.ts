import {
  handleScrollDirectives,
  forgetHighlights,
  handleHighlightDirectives,
  handleAnimateDirectives,
} from "../dom/directives";

describe("handleScrollDirectives", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("scrolls element to bottom when lvt-fx:scroll='bottom'", () => {
    document.body.innerHTML = `
      <div id="container" lvt-fx:scroll="bottom" style="height: 100px; overflow: auto;">
        <div style="height: 500px;">Content</div>
      </div>
    `;
    const container = document.getElementById("container")!;
    Object.defineProperty(container, "scrollHeight", { value: 500, configurable: true });

    const scrollToSpy = jest.fn();
    container.scrollTo = scrollToSpy;

    handleScrollDirectives(document.body);

    expect(scrollToSpy).toHaveBeenCalledWith({
      top: 500,
      behavior: "auto",
    });
  });

  it("scrolls to top when lvt-fx:scroll='top'", () => {
    document.body.innerHTML = `<div id="container" lvt-fx:scroll="top"></div>`;
    const container = document.getElementById("container")!;
    const scrollToSpy = jest.fn();
    container.scrollTo = scrollToSpy;

    handleScrollDirectives(document.body);

    expect(scrollToSpy).toHaveBeenCalledWith({
      top: 0,
      behavior: "auto",
    });
  });

  it("scrolls element into view when lvt-fx:scroll='into-view'", () => {
    document.body.innerHTML = `<div id="container" lvt-fx:scroll="into-view"></div>`;
    const container = document.getElementById("container")!;
    const scrollIntoViewSpy = jest.fn();
    container.scrollIntoView = scrollIntoViewSpy;

    handleScrollDirectives(document.body);

    expect(scrollIntoViewSpy).toHaveBeenCalledWith({
      block: "center",
      inline: "nearest",
      behavior: "auto",
    });
  });

  it("scroll='into-view' honors --lvt-scroll-behavior", () => {
    document.body.innerHTML = `<div id="container" lvt-fx:scroll="into-view" style="--lvt-scroll-behavior: smooth;"></div>`;
    const container = document.getElementById("container")!;
    const scrollIntoViewSpy = jest.fn();
    container.scrollIntoView = scrollIntoViewSpy;

    handleScrollDirectives(document.body);

    expect(scrollIntoViewSpy).toHaveBeenCalledWith({
      block: "center",
      inline: "nearest",
      behavior: "smooth",
    });
  });

  it("scroll='into-view' is one-shot per element (won't re-scroll on subsequent renders)", () => {
    document.body.innerHTML = `<div id="container" lvt-fx:scroll="into-view"></div>`;
    const container = document.getElementById("container")!;
    const scrollIntoViewSpy = jest.fn();
    container.scrollIntoView = scrollIntoViewSpy;

    handleScrollDirectives(document.body);
    handleScrollDirectives(document.body); // simulate a second render
    handleScrollDirectives(document.body); // and a third

    expect(scrollIntoViewSpy).toHaveBeenCalledTimes(1);
  });

  it("respects --lvt-scroll-behavior custom property", () => {
    document.body.innerHTML = `<div id="container" lvt-fx:scroll="top" style="--lvt-scroll-behavior: smooth;"></div>`;
    const container = document.getElementById("container")!;
    const scrollToSpy = jest.fn();
    container.scrollTo = scrollToSpy;

    handleScrollDirectives(document.body);

    expect(scrollToSpy).toHaveBeenCalledWith({
      top: 0,
      behavior: "smooth",
    });
  });

  it("bottom-sticky scrolls unconditionally on first encounter", () => {
    document.body.replaceChildren();
    const container = document.createElement("div");
    container.id = "container";
    container.setAttribute("lvt-fx:scroll", "bottom-sticky");
    container.style.setProperty("--lvt-scroll-threshold", "50");
    document.body.appendChild(container);
    Object.defineProperty(container, "scrollHeight", { value: 500, configurable: true });
    Object.defineProperty(container, "scrollTop", { value: 0, configurable: true });
    Object.defineProperty(container, "clientHeight", { value: 100, configurable: true });

    const scrollToSpy = jest.fn();
    container.scrollTo = scrollToSpy;

    handleScrollDirectives(document.body);

    expect(scrollToSpy).toHaveBeenCalledWith({ top: 500, behavior: "instant" });
    expect(container.dataset.lvtScrollSticky).toBe("1");
  });

  it("bottom-sticky scrolls when near bottom after initialization", () => {
    document.body.replaceChildren();
    const container = document.createElement("div");
    container.id = "container";
    container.setAttribute("lvt-fx:scroll", "bottom-sticky");
    container.style.setProperty("--lvt-scroll-threshold", "50");
    container.dataset.lvtScrollSticky = "1";
    document.body.appendChild(container);
    Object.defineProperty(container, "scrollHeight", { value: 500, configurable: true });
    Object.defineProperty(container, "scrollTop", { value: 400, configurable: true });
    Object.defineProperty(container, "clientHeight", { value: 100, configurable: true });

    const scrollToSpy = jest.fn();
    container.scrollTo = scrollToSpy;

    handleScrollDirectives(document.body);

    expect(scrollToSpy).toHaveBeenCalled();
  });

  it("bottom-sticky does not scroll when far from bottom after initialization", () => {
    document.body.replaceChildren();
    const container = document.createElement("div");
    container.id = "container";
    container.setAttribute("lvt-fx:scroll", "bottom-sticky");
    container.style.setProperty("--lvt-scroll-threshold", "50");
    container.dataset.lvtScrollSticky = "1";
    document.body.appendChild(container);
    Object.defineProperty(container, "scrollHeight", { value: 500, configurable: true });
    Object.defineProperty(container, "scrollTop", { value: 0, configurable: true });
    Object.defineProperty(container, "clientHeight", { value: 100, configurable: true });

    const scrollToSpy = jest.fn();
    container.scrollTo = scrollToSpy;

    handleScrollDirectives(document.body);

    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  describe("bottom-sticky following", () => {
    // A list that starts empty and then gets many rows in one render: the
    // height jumps past the threshold without the reader scrolling.
    function setup(): { el: HTMLElement; scrollTo: jest.Mock; set: (h: number, top: number) => void } {
      document.body.replaceChildren();
      const el = document.createElement("div");
      el.setAttribute("lvt-fx:scroll", "bottom-sticky");
      el.style.setProperty("--lvt-scroll-threshold", "50");
      document.body.appendChild(el);
      let height = 100, top = 0;
      Object.defineProperty(el, "scrollHeight", { get: () => height, configurable: true });
      Object.defineProperty(el, "scrollTop", { get: () => top, configurable: true });
      Object.defineProperty(el, "clientHeight", { value: 100, configurable: true });
      const scrollTo = jest.fn();
      el.scrollTo = scrollTo;
      return { el, scrollTo, set: (h, t) => { height = h; top = t; } };
    }
    const scrolled = (el: HTMLElement) => el.dispatchEvent(new Event("scroll"));

    it("keeps following when one render adds many rows", () => {
      const { scrollTo, set } = setup();
      handleScrollDirectives(document.body); // empty: initializes at the bottom
      set(9000, 0); // 200 rows arrive at once; no scroll event
      scrollTo.mockClear();
      handleScrollDirectives(document.body);
      expect(scrollTo).toHaveBeenCalledWith({ top: 9000, behavior: "auto" });
    });

    it("stops following once the reader scrolls up, and resumes at the bottom", () => {
      const { el, scrollTo, set } = setup();
      set(1000, 900);
      handleScrollDirectives(document.body);
      set(1000, 300);
      scrolled(el); // the reader scrolls up
      set(1200, 300);
      scrollTo.mockClear();
      handleScrollDirectives(document.body);
      expect(scrollTo).not.toHaveBeenCalled();

      set(1200, 1100);
      scrolled(el); // back at the bottom
      set(1400, 1100);
      handleScrollDirectives(document.body);
      expect(scrollTo).toHaveBeenCalledWith({ top: 1400, behavior: "auto" });
    });

    it("rows removed while following keep it following", () => {
      const { el, scrollTo, set } = setup();
      set(1000, 900);
      handleScrollDirectives(document.body);
      set(600, 500); // rows dropped: the browser clamps scrollTop, still at the bottom
      scrolled(el);
      set(800, 500);
      scrollTo.mockClear();
      handleScrollDirectives(document.body);
      expect(scrollTo).toHaveBeenCalledWith({ top: 800, behavior: "auto" });
    });

    it("the scroll handler uses the threshold of the latest render", () => {
      const { el, scrollTo, set } = setup();
      set(1000, 900);
      handleScrollDirectives(document.body);
      el.style.setProperty("--lvt-scroll-threshold", "400");
      handleScrollDirectives(document.body);
      set(1000, 550);
      scrolled(el); // 1000 - 550 - 100 = 350: near the bottom under the new threshold
      set(1200, 550);
      scrollTo.mockClear();
      handleScrollDirectives(document.body);
      expect(scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: "auto" });
    });

    it("a scroll moving down, such as a smooth scroll to the bottom, keeps following", () => {
      const { el, scrollTo, set } = setup();
      set(1000, 900);
      handleScrollDirectives(document.body);
      set(5000, 950);
      scrolled(el); // mid-way through a smooth scroll: far from the bottom, moving down
      scrollTo.mockClear();
      handleScrollDirectives(document.body);
      expect(scrollTo).toHaveBeenCalledWith({ top: 5000, behavior: "auto" });
    });
  });

  it("does nothing for lvt-fx:scroll='preserve'", () => {
    document.body.innerHTML = `<div id="container" lvt-fx:scroll="preserve"></div>`;
    const container = document.getElementById("container")!;
    const scrollToSpy = jest.fn();
    container.scrollTo = scrollToSpy;

    handleScrollDirectives(document.body);

    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  it("warns on unknown scroll mode", () => {
    document.body.innerHTML = `<div id="container" lvt-fx:scroll="unknown-mode"></div>`;

    handleScrollDirectives(document.body);

    expect(console.warn).toHaveBeenCalledWith("Unknown lvt-fx:scroll mode: unknown-mode");
  });

  it("handles empty lvt-fx:scroll attribute", () => {
    document.body.innerHTML = `<div id="container" lvt-fx:scroll=""></div>`;
    const container = document.getElementById("container")!;
    const scrollToSpy = jest.fn();
    container.scrollTo = scrollToSpy;

    handleScrollDirectives(document.body);

    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  describe("reset-on:<attr>", () => {
    it("resets scrollLeft and scrollTop when watched attribute changes", () => {
      document.body.innerHTML = `<div id="container" lvt-fx:scroll="reset-on:data-path" data-path="a.go"></div>`;
      const container = document.getElementById("container")!;

      handleScrollDirectives(document.body); // first paint — establishes prior
      container.scrollLeft = 200;
      container.scrollTop = 80;

      handleScrollDirectives(document.body); // same value — no reset
      expect(container.scrollLeft).toBe(200);
      expect(container.scrollTop).toBe(80);

      container.setAttribute("data-path", "b.go");
      handleScrollDirectives(document.body);
      expect(container.scrollLeft).toBe(0);
      expect(container.scrollTop).toBe(0);
    });

    it("preserves scroll on first paint (does not clobber pre-existing position)", () => {
      // Caller might have restored scroll from a session, deep link, or
      // anchor jump before the first directive sweep. The directive's
      // semantic is "reset on *change*" — establishing the prior on the
      // very first observation must not itself trigger a reset.
      document.body.innerHTML = `<div id="container" lvt-fx:scroll="reset-on:data-path" data-path="a.go"></div>`;
      const container = document.getElementById("container")!;
      container.scrollLeft = 120;
      container.scrollTop = 40;

      handleScrollDirectives(document.body); // first paint

      expect(container.scrollLeft).toBe(120);
      expect(container.scrollTop).toBe(40);
    });

    it("preserves scroll when watched attribute is unchanged across renders", () => {
      document.body.innerHTML = `<div id="container" lvt-fx:scroll="reset-on:data-path" data-path="a.go"></div>`;
      const container = document.getElementById("container")!;

      handleScrollDirectives(document.body);
      container.scrollLeft = 50;
      container.scrollTop = 25;

      for (let i = 0; i < 5; i++) handleScrollDirectives(document.body);

      expect(container.scrollLeft).toBe(50);
      expect(container.scrollTop).toBe(25);
    });

    it("treats attribute-absent → present as a change (and vice versa)", () => {
      document.body.innerHTML = `<div id="container" lvt-fx:scroll="reset-on:data-path"></div>`;
      const container = document.getElementById("container")!;

      handleScrollDirectives(document.body); // prior=null
      container.scrollLeft = 100;

      handleScrollDirectives(document.body); // still null → no reset
      expect(container.scrollLeft).toBe(100);

      container.setAttribute("data-path", "a.go"); // null → "a.go" is a change
      handleScrollDirectives(document.body);
      expect(container.scrollLeft).toBe(0);

      container.scrollLeft = 150;
      container.removeAttribute("data-path"); // "a.go" → null is a change
      handleScrollDirectives(document.body);
      expect(container.scrollLeft).toBe(0);
    });

    it("warns when no attribute name is supplied (reset-on:)", () => {
      document.body.innerHTML = `<div id="container" lvt-fx:scroll="reset-on:"></div>`;
      handleScrollDirectives(document.body);
      expect(console.warn).toHaveBeenCalledWith(
        `lvt-fx:scroll="reset-on:" requires an attribute name`
      );
    });

    it("tracks each element independently", () => {
      document.body.innerHTML = `
        <div id="a" lvt-fx:scroll="reset-on:data-path" data-path="x.go"></div>
        <div id="b" lvt-fx:scroll="reset-on:data-path" data-path="y.go"></div>
      `;
      const a = document.getElementById("a")!;
      const b = document.getElementById("b")!;

      handleScrollDirectives(document.body);
      a.scrollLeft = 10;
      b.scrollLeft = 20;

      a.setAttribute("data-path", "z.go"); // only a changes
      handleScrollDirectives(document.body);
      expect(a.scrollLeft).toBe(0);
      expect(b.scrollLeft).toBe(20);
    });
  });
});

describe("handleHighlightDirectives", () => {
  beforeEach(() => {
    forgetHighlights(document.body);
    document.body.innerHTML = "";
    jest.useFakeTimers();
  });

  const update = (change: () => void = () => {}) => (change(), handleHighlightDirectives(document.body));
  /** Two updates, and the second changes the element. */
  const flash = () => (update(), update(() => document.getElementById("target")!.append("x")));
  const isFlashing = (id: string) => document.getElementById(id)!.style.backgroundColor !== "";

  it("flashes only an element in which an update changed something", async () => {
    document.body.innerHTML = `<ul><li id="a" lvt-fx:highlight="flash"><b>1</b></li><li id="b" lvt-fx:highlight="flash"><b>1</b></li></ul>`;
    const [a, b] = Array.from(document.querySelectorAll("li"));
    const flashing = () => [a, b].map((el) => isFlashing(el.id));
    const end = () => jest.advanceTimersByTime(600);
    update();
    expect(flashing()).toEqual([false, false]); // the page is new
    update();
    expect(flashing()).toEqual([false, false]);
    update(() => (b.firstChild!.firstChild!.nodeValue = "2"));
    expect(flashing()).toEqual([false, true]);
    end();
    await Promise.resolve();
    update();
    expect(flashing()).toEqual([false, false]); // the end of its own flash is no change
    update(() => a.before(b));
    expect(flashing()).toEqual([false, false]); // a row that moves has no change
    a.append("from a script");
    await Promise.resolve();
    update();
    expect(flashing()).toEqual([false, false]);
    update(() => a.setAttribute("lvt-fx:highlight", "2"));
    expect(flashing()).toEqual([true, false]);
  });

  it("flashes a new element, also if the page had none", () => {
    update();
    update(() => (document.body.innerHTML = `<div id="target" lvt-fx:highlight="flash"></div>`));
    expect(isFlashing("target")).toBe(true);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("applies highlight color temporarily", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:highlight="flash"></div>`;
    const target = document.getElementById("target")!;

    flash();

    expect(target.style.backgroundColor).toBe("rgb(255, 193, 7)"); // #ffc107
    expect(target.style.transition).toContain("background-color");
  });

  it("respects custom --lvt-highlight-duration", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:highlight="flash" style="--lvt-highlight-duration: 1000;"></div>`;
    const target = document.getElementById("target")!;

    flash();

    expect(target.style.transition).toContain("1000ms");
  });

  it("respects custom --lvt-highlight-color", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:highlight="flash" style="--lvt-highlight-color: #ff0000;"></div>`;
    const target = document.getElementById("target")!;

    flash();

    expect(target.style.backgroundColor).toBe("rgb(255, 0, 0)");
  });

  it("restores original background after highlight", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:highlight="flash" style="background-color: blue;"></div>`;
    const target = document.getElementById("target")!;
    const originalBg = target.style.backgroundColor;

    flash();

    // After 50ms, should start restoring
    jest.advanceTimersByTime(50);
    expect(target.style.backgroundColor).toBe(originalBg);

    // After duration, transition should be restored
    jest.advanceTimersByTime(500);
  });

  it("handles empty lvt-fx:highlight attribute", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:highlight=""></div>`;
    const target = document.getElementById("target")!;
    const originalBg = target.style.backgroundColor;

    flash();

    expect(target.style.backgroundColor).toBe(originalBg);
  });

  it("removes empty style attribute after cleanup", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:highlight="flash"></div>`;
    const target = document.getElementById("target")!;

    flash();

    // While the highlight is in flight, the directive's transition + bg are
    // present, so style attribute exists.
    expect(target.hasAttribute("style")).toBe(true);

    // Advance past the inner setTimeout (50ms initial + 500ms duration default)
    jest.advanceTimersByTime(50);
    jest.advanceTimersByTime(500);

    // After full cycle: directive's bg + transition removed; nothing user-set
    // remains on this element, so style attribute is gone.
    expect(target.hasAttribute("style")).toBe(false);
  });

  it("preserves style attribute when user-set CSS vars remain after cleanup", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:highlight="flash" style="--lvt-highlight-color: #ff0000;"></div>`;
    const target = document.getElementById("target")!;

    flash();

    jest.advanceTimersByTime(50);
    jest.advanceTimersByTime(500);

    // Directive's own properties cleared, but the user's --lvt-highlight-color
    // CSS var must survive — style.length>0 keeps the attribute.
    expect(target.hasAttribute("style")).toBe(true);
    expect(target.style.getPropertyValue("--lvt-highlight-color")).toBe("#ff0000");
  });

  it("removes empty style attribute when element disconnects mid-cycle", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:highlight="flash"></div>`;
    const target = document.getElementById("target")!;

    flash();

    // Disconnect before the inner setTimeout fires (between 0 and 50ms)
    target.remove();
    jest.advanceTimersByTime(50);

    // Even on the disconnected path, cleanup should leave no empty style attr
    expect(target.hasAttribute("style")).toBe(false);
  });
});

describe("handleAnimateDirectives", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    // Clean up any injected styles
    const existingStyle = document.getElementById("lvt-animate-styles");
    if (existingStyle) existingStyle.remove();
    jest.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("applies fade animation", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:animate="fade"></div>`;
    const target = document.getElementById("target")!;

    handleAnimateDirectives(document.body);

    expect(target.style.animation).toContain("lvt-fade-in");
  });

  it("applies slide animation", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:animate="slide"></div>`;
    const target = document.getElementById("target")!;

    handleAnimateDirectives(document.body);

    expect(target.style.animation).toContain("lvt-slide-in");
  });

  it("applies scale animation", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:animate="scale"></div>`;
    const target = document.getElementById("target")!;

    handleAnimateDirectives(document.body);

    expect(target.style.animation).toContain("lvt-scale-in");
  });

  it("respects custom animation duration via CSS custom property", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:animate="fade" style="--lvt-animate-duration: 1000;"></div>`;
    const target = document.getElementById("target")!;

    handleAnimateDirectives(document.body);

    // The directive inlines the duration directly into the animation
    // shorthand rather than writing back a sanitized custom property.
    // This prevents a phantom --lvt-animate-duration inline property
    // from lingering after animationend cleanup.
    expect(target.style.animation).toContain("1000ms");
    expect(target.style.animation).toContain("lvt-fade-in");
  });

  it("clears animation on animationend", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:animate="fade"></div>`;
    const target = document.getElementById("target")!;

    handleAnimateDirectives(document.body);

    expect(target.style.animation).toContain("lvt-fade-in");

    target.dispatchEvent(new Event("animationend"));

    expect(target.style.animation).toBe("");
  });

  it("removes style attribute entirely on animationend when no other styles remain", () => {
    // Build the element via DOM APIs (innerHTML would trigger our project's
    // XSS reminder hook in tests). Attribute setup is equivalent.
    document.body.replaceChildren();
    const target = document.createElement("div");
    target.id = "target";
    target.setAttribute("lvt-fx:animate", "fade");
    document.body.appendChild(target);

    handleAnimateDirectives(document.body);
    // Before animationend: style="animation: lvt-fade-in ...;"
    expect(target.hasAttribute("style")).toBe(true);

    target.dispatchEvent(new Event("animationend"));

    // After animationend: style attribute fully removed so downstream
    // inline-style checks see a clean element. This is the fix that lets
    // patterns-app UI standards validation succeed on animated rows.
    expect(target.hasAttribute("style")).toBe(false);
  });

  it("injects CSS keyframes only once", () => {
    document.body.innerHTML = `
      <div lvt-fx:animate="fade"></div>
      <div lvt-fx:animate="slide"></div>
    `;

    handleAnimateDirectives(document.body);
    handleAnimateDirectives(document.body);

    const styleElements = document.querySelectorAll("#lvt-animate-styles");
    expect(styleElements.length).toBe(1);
  });

  it("warns on unknown animation mode", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:animate="unknown"></div>`;

    handleAnimateDirectives(document.body);

    expect(console.warn).toHaveBeenCalledWith("Unknown lvt-fx:animate mode: unknown");
  });

  it("plays the corrected animation after an unknown mode on the same element", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:animate="bounse"></div>`;
    const target = document.getElementById("target")!;

    handleAnimateDirectives(document.body);
    handleAnimateDirectives(document.body);

    expect(console.warn).toHaveBeenCalledTimes(2);
    expect(target.style.animation).toBe("");

    target.setAttribute("lvt-fx:animate", "fade");
    handleAnimateDirectives(document.body);

    expect(target.style.animation).toContain("lvt-fade-in");

    // The valid mode uses up the one play: no replay on a later render.
    target.dispatchEvent(new Event("animationend"));
    handleAnimateDirectives(document.body);

    expect(target.style.animation).toBe("");
  });

  it("handles empty lvt-animate attribute", () => {
    document.body.innerHTML = `<div id="target" lvt-fx:animate=""></div>`;
    const target = document.getElementById("target")!;

    handleAnimateDirectives(document.body);

    expect(target.style.animation).toBe("");
  });
});
