import {
  call,
  contains,
  findAll,
  get,
  getAttribute,
  isInPage,
  notesOf,
  parentElementOf,
  removeAttribute,
  set,
  setAttribute,
} from "../utils/read-node";

// Tracks elements whose entry animation has already played. Kept as a
// module-level WeakSet (rather than stashed on the DOM node) so it's
// type-safe and automatically cleaned up when elements are GC'd.
//
// Semantic: once per element lifetime. An element added to this set will
// NEVER animate again, even if the same node is updated in place. This is
// intentional — lvt-fx:animate is an entry animation, not a per-update
// flash. An update creates fresh DOM nodes for newly-inserted range items
// (which are not in the set, so they animate) while reusing nodes for
// in-place updates (already in the set, so they skip). Use cases that
// want a visible pulse on every update should reach for lvt-fx:highlight.
const animatedElements = new WeakSet<Element>();

// Tracks the prior value of the watched attribute for each element using
// `lvt-fx:scroll="reset-on:<attr>"`. We can't stash the prior value as a
// data-* attribute — an update would diff against it and constantly fight
// the reset. WeakMap auto-cleans when the element is GC'd.
const scrollResetPriors = new WeakMap<Element, string | null>();

/**
 * Apply a visual effect to an element.
 */
function applyFxEffect(htmlElement: HTMLElement, effect: "scroll" | "highlight" | "animate", config: string): void {
  const computed = getComputedStyle(htmlElement);

  switch (effect) {
    case "highlight": {
      // Skip if already mid-highlight to prevent stale originalBackground capture.
      // Intentionally rate-limits to one highlight per element — overlapping triggers
      // (rapid clicks, DOM updates during animation) are coalesced rather than stacked.
      if (notesOf(htmlElement).highlighting) break;
      notesOf(htmlElement).highlighting = true;

      const duration = parseInt(
        computed.getPropertyValue("--lvt-highlight-duration").trim() || "500", 10
      );
      const color = computed.getPropertyValue("--lvt-highlight-color").trim() || "#ffc107";
      const originalBackground = get(htmlElement, "style").backgroundColor;
      const originalTransition = get(htmlElement, "style").transition;

      get(htmlElement, "style").transition = `background-color ${duration}ms ease-out`;
      get(htmlElement, "style").backgroundColor = color;

      setTimeout(() => {
        if (!isInPage(htmlElement)) {
          get(htmlElement, "style").backgroundColor = originalBackground;
          get(htmlElement, "style").transition = originalTransition;
          if (get(htmlElement, "style").length === 0) {
            removeAttribute(htmlElement, "style");
          }
          notesOf(htmlElement).highlighting = false;
          return;
        }
        get(htmlElement, "style").backgroundColor = originalBackground;
        setTimeout(() => {
          if (isInPage(htmlElement)) {
            get(htmlElement, "style").transition = originalTransition;
            if (get(htmlElement, "style").length === 0) {
              removeAttribute(htmlElement, "style");
            }
          }
          notesOf(htmlElement).highlighting = false;
        }, duration);
      }, 50);
      break;
    }
    case "animate": {
      // "Entry animation" semantics: play once per element lifetime. Every
      // tree update re-walks lvt-fx:* attributes, so without this guard an
      // unchanged row re-fires the animation on every patch. An update
      // creates fresh DOM nodes for new rows (not in the WeakSet → animate);
      // reused nodes are already in the set and skip.
      if (animatedElements.has(htmlElement)) break;

      const duration = parseInt(
        computed.getPropertyValue("--lvt-animate-duration").trim() || "500", 10
      );
      const animation = config;

      let animationValue = "";
      switch (animation) {
        case "fade":
          animationValue = `lvt-fade-in ${duration}ms ease-out`;
          break;
        case "slide":
          animationValue = `lvt-slide-in ${duration}ms ease-out`;
          break;
        case "scale":
          animationValue = `lvt-scale-in ${duration}ms ease-out`;
          break;
        default:
          console.warn(`Unknown lvt-fx:animate mode: ${animation}`);
      }
      if (!animationValue) break;
      // Recorded only once something will play, so that an unknown mode
      // corrected on this same node still animates.
      animatedElements.add(htmlElement);
      get(htmlElement, "style").animation = animationValue;
      call(htmlElement, "addEventListener", "animationend", () => {
        // Only remove the animation we set. Do NOT remove
        // --lvt-animate-duration: users may have set it inline themselves
        // (e.g. style="--lvt-animate-duration: 800") to override duration,
        // and removing would wipe their intent. Clean up the style
        // attribute entirely only if nothing is left on it.
        get(htmlElement, "style").removeProperty("animation");
        if (get(htmlElement, "style").length === 0) {
          removeAttribute(htmlElement, "style");
        }
      }, { once: true });
      break;
    }
    case "scroll": {
      const behavior = scrollBehaviorOf(computed);
      const threshold = parseInt(
        computed.getPropertyValue("--lvt-scroll-threshold").trim() || "100", 10
      );
      const mode = config;

      switch (mode) {
        case "bottom":
          call(htmlElement, "scrollTo", { top: get(htmlElement, "scrollHeight"), behavior });
          break;
        case "bottom-sticky": {
          // Whether to follow is decided by the reader's scrolling, not by
          // the position after a render: a render that adds many rows at
          // once leaves the old scrollTop far from the new bottom, though the
          // reader never moved.
          if (get(htmlElement, "dataset").lvtScrollSticky !== "1") {
            get(htmlElement, "dataset").lvtScrollSticky = "1";
            trackStickyFollow(htmlElement, threshold, true);
            call(htmlElement, "scrollTo", { top: get(htmlElement, "scrollHeight"), behavior: "instant" });
            break;
          }
          const sticky = stickyFollow.get(htmlElement);
          if (!sticky) {
            // Initialized before this element was tracked (its guard was
            // carried over): seed from where it is now.
            trackStickyFollow(htmlElement, threshold, isNearBottom(htmlElement, threshold));
          } else {
            sticky.threshold = threshold; // the scroll handler uses the latest
          }
          if (stickyFollow.get(htmlElement)!.follow) {
            call(htmlElement, "scrollTo", { top: get(htmlElement, "scrollHeight"), behavior });
          }
          break;
        }
        case "top":
          call(htmlElement, "scrollTo", { top: 0, behavior });
          break;
        case "into-view": {
          // Scroll the element itself into view of its nearest scrollable
          // ancestor. Useful when server-side state needs to focus the
          // user on a specific element (e.g., a freshly-selected comment).
          // Honors --lvt-scroll-behavior; defaults to centered placement so
          // the user has surrounding context.
          //
          // One-shot semantics: handleScrollDirectives fires on every render,
          // but we don't want to re-scroll the user back every time after they
          // scrolled away. A `data-lvt-iv-done` guard records that this
          // element has already been scrolled into view; the directive only
          // fires again if the attribute is removed and re-added (new element
          // or new value, e.g. jumping to a different comment).
          if (get(htmlElement, "dataset").lvtIvDone !== "1") {
            call(htmlElement, "scrollIntoView", { block: "center", inline: "nearest", behavior });
            get(htmlElement, "dataset").lvtIvDone = "1";
          }
          break;
        }
        case "preserve":
          break;
        default: {
          // `reset-on:<attr-name>` — reset scrollLeft/scrollTop to 0
          // whenever the value of `<attr-name>` differs from the last
          // render. Use case: an element whose content swaps without the
          // node itself being replaced (an update reuses it), where the
          // previous scroll position is meaningless for the new content.
          if (mode.startsWith("reset-on:")) {
            const attrName = mode.slice("reset-on:".length);
            if (!attrName) {
              console.warn(`lvt-fx:scroll="reset-on:" requires an attribute name`);
              break;
            }
            const currentValue = getAttribute(htmlElement, attrName);
            const seen = scrollResetPriors.has(htmlElement);
            if (!seen) {
              // First paint — establish the prior, don't reset. The
              // directive's semantic is "reset on *change*"; if a caller
              // has set scroll programmatically before our first sweep
              // (session restore, deep link, etc.), we must not clobber it.
              scrollResetPriors.set(htmlElement, currentValue);
            } else if (scrollResetPriors.get(htmlElement) !== currentValue) {
              scrollResetPriors.set(htmlElement, currentValue);
              set(htmlElement, "scrollLeft", 0);
              set(htmlElement, "scrollTop", 0);
            }
            break;
          }
          console.warn(`Unknown lvt-fx:scroll mode: ${mode}`);
        }
      }
      break;
    }
  }
}

// ─── Directive handlers (fire on every DOM update) ──────────

/**
 * Apply scroll directives on elements with lvt-fx:scroll attributes.
 * Configuration read from CSS custom properties:
 *   --lvt-scroll-behavior: auto | smooth (default: auto)
 *   --lvt-scroll-threshold: <number> (default: 100)
 */
const VALID_SCROLL_BEHAVIORS = new Set(["auto", "smooth", "instant"]);

/** The `--lvt-scroll-behavior` of an element, from its computed style. */
export function scrollBehaviorOf(style: CSSStyleDeclaration): ScrollBehavior {
  const behavior = style.getPropertyValue("--lvt-scroll-behavior").trim();
  return VALID_SCROLL_BEHAVIORS.has(behavior) ? (behavior as ScrollBehavior) : "auto";
}

// stickyFollow records, per bottom-sticky element, whether renders should
// keep it at the bottom, and the threshold its last render read.
const stickyFollow = new WeakMap<HTMLElement, { follow: boolean; threshold: number }>();

function isNearBottom(el: HTMLElement, threshold: number): boolean {
  return get(el, "scrollHeight") - get(el, "scrollTop") - get(el, "clientHeight") <= threshold;
}

// trackStickyFollow starts following el (or not) and updates that on each
// scroll: the reader stops following by scrolling up away from the bottom,
// and resumes by scrolling back near it. A scroll moving down, such as a
// smooth scroll to the bottom in progress, never stops following.
function trackStickyFollow(el: HTMLElement, threshold: number, follow: boolean): void {
  const sticky = { follow, threshold };
  stickyFollow.set(el, sticky);
  let lastTop = get(el, "scrollTop");
  call(el, "addEventListener", "scroll", () => {
    if (getAttribute(el, "lvt-fx:scroll") !== "bottom-sticky") return; // mode changed
    const top = get(el, "scrollTop");
    if (isNearBottom(el, sticky.threshold)) {
      sticky.follow = true;
    } else if (top < lastTop) {
      sticky.follow = false;
    }
    lastTop = top;
  }, { passive: true });
}

export function handleScrollDirectives(rootElement: Element): void {
  findAll(rootElement, "[lvt-fx\\:scroll]").forEach((element) => {
    const mode = getAttribute(element, "lvt-fx:scroll");
    if (!mode) return;
    applyFxEffect(element as HTMLElement, "scroll", mode);
  });
}

/** What an update changed under each root with a highlight. It reads this in the task of the update. */
const highlights = new WeakMap<Element, { observer: MutationObserver; known: WeakSet<Element> }>();

/**
 * Flashes the elements with lvt-fx:highlight that are new or in which the update changed something.
 * The first call for a root flashes nothing.
 * Configuration read from CSS custom properties:
 *   --lvt-highlight-duration: <ms> (default: 500)
 *   --lvt-highlight-color: <color> (default: #ffc107)
 */
export function handleHighlightDirectives(rootElement: Element): void {
  const before = highlights.get(rootElement);
  // A change of a script or of the user comes to the function, which forgets it.
  const { observer, known } = before ?? { observer: new MutationObserver(() => {}), known: new WeakSet() };
  if (!before) highlights.set(rootElement, { observer, known });

  const changed = new Set<Node>();
  for (const { target } of observer.takeRecords()) {
    for (let n: Node | null = target; n && !changed.has(n); n = parentElementOf(n)) changed.add(n);
  }
  findAll(rootElement, "[lvt-fx\\:highlight]").forEach((element) => {
    if (!known.has(element)) {
      known.add(element);
      observer.observe(element, { childList: true, subtree: true, attributes: true, characterData: true });
      changed.add(element);
    }
    const mode = getAttribute(element, "lvt-fx:highlight");
    if (mode && before && changed.has(element)) applyFxEffect(element as HTMLElement, "highlight", mode);
  });
  observer.takeRecords(); // the flash itself
}

export function forgetHighlights(rootElement: Element): void {
  highlights.get(rootElement)?.observer.disconnect();
  highlights.delete(rootElement);
}

/**
 * Apply animation directives to elements with lvt-fx:animate attributes.
 * Configuration read from CSS custom properties:
 *   --lvt-animate-duration: <ms> (default: 500)
 */
export function handleAnimateDirectives(rootElement: Element): void {
  findAll(rootElement, "[lvt-fx\\:animate]").forEach((element) => {
    const animation = getAttribute(element, "lvt-fx:animate");
    if (!animation) return;
    applyFxEffect(element as HTMLElement, "animate", animation);
  });

  ensureAnimateKeyframes();
}

function ensureAnimateKeyframes(): void {
  if (!document.getElementById("lvt-animate-styles")) {
    const style = document.createElement("style");
    style.id = "lvt-animate-styles";
    style.textContent = `
      @keyframes lvt-fade-in {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      @keyframes lvt-slide-in {
        from { opacity: 0; transform: translateY(-10px); }
        to { opacity: 1; transform: translateY(0); }
      }
      @keyframes lvt-scale-in {
        from { opacity: 0; transform: scale(0.95); }
        to { opacity: 1; transform: scale(1); }
      }
    `;
    call(document.head, "appendChild", style);
  }
}

// ─── Toast directives ────────────────────────────────────────────────────────

interface ToastMessage {
  id: string;
  title?: string;
  body?: string;
  type: "info" | "success" | "warning" | "error";
  dismissible: boolean;
  dismissMS: number;
}

// Key used to store the last processed data-pending value on each trigger element.
// Prevents showing the same batch of toasts twice if handleToastDirectives is
// called multiple times within a single update cycle (e.g. from multiple patches).

/**
 * Read data-pending toast messages from server trigger elements and create
 * client-managed toast DOM. Called after each LiveTemplate DOM update.
 */
export function handleToastDirectives(rootElement: Element): void {
  findAll<HTMLElement>(rootElement, "[data-toast-trigger]")
    .forEach((trigger) => {
      const pending = getAttribute(trigger, "data-pending");
      if (!pending) return;
      // Skip if this exact batch was already processed (handles multi-patch calls)
      if (notesOf(trigger).pending === pending) return;
      notesOf(trigger).pending = pending;

      let messages: ToastMessage[];
      try {
        messages = JSON.parse(pending);
      } catch {
        return;
      }
      if (!Array.isArray(messages) || !messages.length) return;

      const position = getAttribute(trigger, "data-position") || "top-right";
      const stack = getOrCreateToastStack(position);
      messages.forEach((msg) => {
        const el = createToastElement(msg);
        call(stack, "appendChild", el);
        if (typeof msg.dismissMS === "number" && msg.dismissMS > 0) {
          setTimeout(() => call(el, "remove"), msg.dismissMS);
        }
      });
    });
}

/**
 * Set up a document click listener that dismisses all visible toasts when
 * the user clicks outside the toast stack. Called once at connect time.
 */
export function setupToastClickOutside(): void {
  document.addEventListener("click", dismissToasts);
}

function dismissToasts(e: Event): void {
  const stack = document.querySelector("[data-lvt-toast-stack]");
  if (!stack || contains(stack, e.target as Node)) return;
  findAll(stack, "[data-lvt-toast-item]").forEach((el) => call(el, "remove"));
}

function getOrCreateToastStack(position: string): HTMLElement {
  let stack = document.querySelector(
    "[data-lvt-toast-stack]"
  ) as HTMLElement | null;
  if (!stack) {
    stack = document.createElement("div");
    setAttribute(stack, "data-lvt-toast-stack", "");
    setAttribute(stack, "aria-live", "polite");
    applyPositionStyles(stack, position);
    call(document.body, "appendChild", stack);
  }
  return stack;
}

function applyPositionStyles(stack: HTMLElement, position: string): void {
  const s = get(stack, "style");
  switch (position) {
    case "top-left":
      s.top = "1rem"; s.left = "1rem"; break;
    case "top-center":
      s.top = "1rem"; s.left = "50%"; s.transform = "translateX(-50%)"; break;
    case "bottom-right":
      s.bottom = "1rem"; s.right = "1rem"; break;
    case "bottom-left":
      s.bottom = "1rem"; s.left = "1rem"; break;
    case "bottom-center":
      s.bottom = "1rem"; s.left = "50%"; s.transform = "translateX(-50%)"; break;
    default: // top-right
      s.top = "1rem"; s.right = "1rem"; break;
  }
}

function createToastElement(msg: ToastMessage): HTMLElement {
  const el = document.createElement("div");
  el.setAttribute("role", "alert");
  el.setAttribute("data-lvt-toast-item", msg.id);
  if (msg.type) el.setAttribute("data-type", msg.type);

  const inner = document.createElement("div");
  inner.setAttribute("data-lvt-toast-content", "");

  if (msg.title) {
    const t = document.createElement("strong");
    set(t, "textContent", msg.title);
    inner.appendChild(t);
  }
  if (msg.body) {
    const b = document.createElement("p");
    b.textContent = msg.body;
    inner.appendChild(b);
  }

  el.appendChild(inner);

  if (msg.dismissible) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.setAttribute("aria-label", "Dismiss");
    btn.textContent = "×";
    btn.addEventListener("click", () => el.remove());
    el.appendChild(btn);
  }

  return el;
}

