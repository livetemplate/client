import { actionNamesMatch } from "../utils/action-name";
import { isDOMEventTrigger, SYNTHETIC_TRIGGERS, resolveTarget } from "./reactive-attributes";

// ─── Trigger parsing for lvt-fx: attributes ─────────────────────────────────

const FX_LIFECYCLE_SET = new Set(["pending", "success", "error", "done"]);

// Tracks elements whose entry animation has already played. Kept as a
// module-level WeakSet (rather than stashed on the DOM node) so it's
// type-safe and automatically cleaned up when elements are GC'd.
//
// Semantic: once per element lifetime. An element added to this set will
// NEVER animate again, even if the same node is updated in place. This is
// intentional — lvt-fx:animate is an entry animation, not a per-update
// flash. Morphdom creates fresh DOM nodes for newly-inserted range items
// (which are not in the set, so they animate) while reusing nodes for
// in-place updates (already in the set, so they skip). Use cases that
// want a visible pulse on every update should reach for lvt-fx:highlight.
const animatedElements = new WeakSet<Element>();

// Tracks the prior value of the watched attribute for each element using
// `lvt-fx:scroll="reset-on:<attr>"`. We can't stash the prior value as a
// data-* attribute — morphdom would diff against it and constantly fight
// the reset. WeakMap auto-cleans when the element is GC'd.
const scrollResetPriors = new WeakMap<Element, string | null>();

/**
 * Parse a lvt-fx:{effect}[:on:[{action}:]{trigger}] attribute name.
 * Returns the trigger type or null for implicit (no :on:).
 */
function parseFxTrigger(attrName: string): { trigger: string | null; actionName?: string } {
  // Check for :on: suffix pattern
  const onMatch = attrName.match(/^lvt-fx:\w+:on:(.+)$/i);
  if (!onMatch) return { trigger: null }; // implicit trigger

  const parts = onMatch[1].split(":");
  if (parts.length === 1) {
    return { trigger: parts[0].toLowerCase() };
  }
  // action-scoped: lvt-fx:highlight:on:save:success
  return {
    trigger: parts[parts.length - 1].toLowerCase(),
    actionName: parts.slice(0, -1).join(":"),
  };
}

/**
 * Set up DOM event listeners for lvt-fx: attributes with :on:{event} triggers.
 * Called after each DOM update to handle new elements.
 *
 * @param scanRoot - Element subtree to scan for new fx attributes.
 * @param registryRoot - Element to store listener registry on (always the wrapper).
 *                       Defaults to scanRoot for backwards compatibility.
 */
export function setupFxDOMEventTriggers(scanRoot: Element, registryRoot?: Element): void {
  const registry = registryRoot || scanRoot;
  const fxListenersKey = "__lvtFxDirectListeners";
  // Prune stale entries from elements replaced by morphdom
  const fxListeners: Array<{ el: Element; event: string; handler: EventListener; guardKey: string }> =
    ((registry as any)[fxListenersKey] || []).filter(
      (entry: { el: Element }) => entry.el.isConnected
    );

  const processEl = (el: Element) => {
    for (const attr of el.attributes) {
      if (!attr.name.startsWith("lvt-fx:")) continue;
      const parsed = parseFxTrigger(attr.name);
      if (!parsed.trigger) continue; // implicit — handled by normal directive flow
      if (FX_LIFECYCLE_SET.has(parsed.trigger)) continue; // lifecycle — handled by event listeners
      if (SYNTHETIC_TRIGGERS.has(parsed.trigger)) continue; // click-away etc.

      // It's a DOM event trigger
      const listenerKey = `__lvt_fx_${attr.name}`;
      if ((el as any)[listenerKey]) continue; // already attached

      const effect = attr.name.match(/^lvt-fx:(\w+)/i)?.[1];
      if (!effect) continue;

      const attrNameCapture = attr.name;
      const listener = () => {
        if (!el.hasAttribute(attrNameCapture)) return; // attr removed by morphdom
        const currentValue = el.getAttribute(attrNameCapture) || "";
        const targetEl = resolveTarget(el) as HTMLElement;
        applyFxEffect(targetEl, effect, currentValue);
      };
      el.addEventListener(parsed.trigger, listener);
      (el as any)[listenerKey] = listener;
      fxListeners.push({ el, event: parsed.trigger, handler: listener, guardKey: listenerKey });
    }
  };

  // Process scan root element itself then descendants (avoids spreading NodeList)
  processEl(scanRoot);
  scanRoot.querySelectorAll("*").forEach(processEl);

  (registry as any)[fxListenersKey] = fxListeners;
}

/**
 * Remove direct DOM event listeners registered by setupFxDOMEventTriggers.
 * Call on disconnect to prevent stale listeners across reconnects.
 */
export function teardownFxDOMEventTriggers(rootElement: Element): void {
  const fxListenersKey = "__lvtFxDirectListeners";
  const listeners: Array<{ el: Element; event: string; handler: EventListener; guardKey: string }> | undefined =
    (rootElement as any)[fxListenersKey];
  if (listeners) {
    listeners.forEach(({ el, event, handler, guardKey }) => {
      el.removeEventListener(event, handler);
      delete (el as any)[guardKey]; // Clear per-element marker so re-attach works on reconnect
    });
    delete (rootElement as any)[fxListenersKey];
  }
}

/**
 * Process lvt-fx: attributes triggered by a lifecycle event.
 */
export function processFxLifecycleAttributes(
  rootElement: Element,
  lifecycle: string,
  actionName?: string,
): void {
  const processEl = (el: Element) => {
    for (const attr of el.attributes) {
      if (!attr.name.startsWith("lvt-fx:")) continue;
      const parsed = parseFxTrigger(attr.name);
      if (!parsed.trigger || !FX_LIFECYCLE_SET.has(parsed.trigger)) continue;
      if (parsed.trigger !== lifecycle) continue;
      if (
        parsed.actionName &&
        (actionName === undefined || !actionNamesMatch(parsed.actionName, actionName))
      ) {
        continue;
      }

      const effect = attr.name.match(/^lvt-fx:(\w+)/i)?.[1];
      if (!effect) continue;

      applyFxEffect(el as HTMLElement, effect, attr.value);
    }
  };
  processEl(rootElement);
  rootElement.querySelectorAll("*").forEach(processEl);
}

/**
 * Apply a visual effect to an element.
 */
function applyFxEffect(htmlElement: HTMLElement, effect: string, config: string): void {
  const computed = getComputedStyle(htmlElement);

  switch (effect) {
    case "highlight": {
      // Skip if already mid-highlight to prevent stale originalBackground capture.
      // Intentionally rate-limits to one highlight per element — overlapping triggers
      // (rapid clicks, DOM updates during animation) are coalesced rather than stacked.
      if ((htmlElement as any).__lvtHighlighting) break;
      (htmlElement as any).__lvtHighlighting = true;

      const duration = parseInt(
        computed.getPropertyValue("--lvt-highlight-duration").trim() || "500", 10
      );
      const color = computed.getPropertyValue("--lvt-highlight-color").trim() || "#ffc107";
      const originalBackground = htmlElement.style.backgroundColor;
      const originalTransition = htmlElement.style.transition;

      htmlElement.style.transition = `background-color ${duration}ms ease-out`;
      htmlElement.style.backgroundColor = color;

      setTimeout(() => {
        if (!htmlElement.isConnected) {
          htmlElement.style.backgroundColor = originalBackground;
          htmlElement.style.transition = originalTransition;
          if (htmlElement.style.length === 0) {
            htmlElement.removeAttribute("style");
          }
          (htmlElement as any).__lvtHighlighting = false;
          return;
        }
        htmlElement.style.backgroundColor = originalBackground;
        setTimeout(() => {
          if (htmlElement.isConnected) {
            htmlElement.style.transition = originalTransition;
            if (htmlElement.style.length === 0) {
              htmlElement.removeAttribute("style");
            }
          }
          (htmlElement as any).__lvtHighlighting = false;
        }, duration);
      }, 50);
      break;
    }
    case "animate": {
      // "Entry animation" semantics: play once per element lifetime. Every
      // tree update re-walks lvt-fx:* attributes, so without this guard an
      // unchanged row re-fires the animation on every patch. Morphdom
      // creates fresh DOM nodes for new rows (not in the WeakSet → animate);
      // reused nodes are already in the set and skip.
      if (animatedElements.has(htmlElement)) break;

      const duration = parseInt(
        computed.getPropertyValue("--lvt-animate-duration").trim() || "500", 10
      );
      const animation = config || "fade";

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
      htmlElement.style.animation = animationValue;
      htmlElement.addEventListener("animationend", () => {
        // Only remove the animation we set. Do NOT remove
        // --lvt-animate-duration: users may have set it inline themselves
        // (e.g. style="--lvt-animate-duration: 800") to override duration,
        // and removing would wipe their intent. Clean up the style
        // attribute entirely only if nothing is left on it.
        htmlElement.style.removeProperty("animation");
        if (htmlElement.style.length === 0) {
          htmlElement.removeAttribute("style");
        }
      }, { once: true });
      break;
    }
    case "scroll": {
      const rawBehavior = computed.getPropertyValue("--lvt-scroll-behavior").trim();
      const behavior: ScrollBehavior = VALID_SCROLL_BEHAVIORS.has(rawBehavior)
        ? (rawBehavior as ScrollBehavior) : "auto";
      const threshold = parseInt(
        computed.getPropertyValue("--lvt-scroll-threshold").trim() || "100", 10
      );
      const mode = config || "bottom";

      switch (mode) {
        case "bottom":
          htmlElement.scrollTo({ top: htmlElement.scrollHeight, behavior });
          break;
        case "bottom-sticky": {
          // Whether to follow is decided by the reader's scrolling, not by
          // the position after a render: a render that adds many rows at
          // once leaves the old scrollTop far from the new bottom, though the
          // reader never moved.
          if (htmlElement.dataset.lvtScrollSticky !== "1") {
            htmlElement.dataset.lvtScrollSticky = "1";
            trackStickyFollow(htmlElement, threshold, true);
            htmlElement.scrollTo({ top: htmlElement.scrollHeight, behavior: "instant" });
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
            htmlElement.scrollTo({ top: htmlElement.scrollHeight, behavior });
          }
          break;
        }
        case "top":
          htmlElement.scrollTo({ top: 0, behavior });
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
          if (htmlElement.dataset.lvtIvDone !== "1") {
            htmlElement.scrollIntoView({ block: "center", inline: "nearest", behavior });
            htmlElement.dataset.lvtIvDone = "1";
          }
          break;
        }
        case "preserve":
          break;
        default: {
          // `reset-on:<attr-name>` — reset scrollLeft/scrollTop to 0
          // whenever the value of `<attr-name>` differs from the last
          // render. Use case: an element whose content swaps without the
          // node itself being replaced (morphdom reuse), where the
          // previous scroll position is meaningless for the new content.
          if (mode.startsWith("reset-on:")) {
            const attrName = mode.slice("reset-on:".length);
            if (!attrName) {
              console.warn(`lvt-fx:scroll="reset-on:" requires an attribute name`);
              break;
            }
            const currentValue = htmlElement.getAttribute(attrName);
            const seen = scrollResetPriors.has(htmlElement);
            if (!seen) {
              // First paint — establish the prior, don't reset. The
              // directive's semantic is "reset on *change*"; if a caller
              // has set scroll programmatically before our first sweep
              // (session restore, deep link, etc.), we must not clobber it.
              scrollResetPriors.set(htmlElement, currentValue);
            } else if (scrollResetPriors.get(htmlElement) !== currentValue) {
              scrollResetPriors.set(htmlElement, currentValue);
              htmlElement.scrollLeft = 0;
              htmlElement.scrollTop = 0;
            }
            break;
          }
          console.warn(`Unknown lvt-fx:scroll mode: ${mode}`);
        }
      }
      break;
    }
    default:
      console.warn(`Unknown lvt-fx effect: ${effect}`);
  }
}

/**
 * Set up document-level lifecycle listeners for lvt-fx: attributes with :on:{lifecycle}.
 * Called once per wrapper at connect time. Scoped to the provided root element so
 * multiple LiveTemplateClient instances on the same page don't cross-fire effects.
 * Stores listener references on the element for teardown via teardownFxLifecycleListeners.
 */
export function setupFxLifecycleListeners(rootElement: Element): void {
  const guardKey = "__lvtFxLifecycleSetup";
  if ((rootElement as any)[guardKey]) return;
  (rootElement as any)[guardKey] = true;

  const listeners: Array<{ event: string; handler: EventListener }> = [];
  const lifecycles = ["pending", "success", "error", "done"];
  lifecycles.forEach(lifecycle => {
    const handler = (e: Event) => {
      const customEvent = e as CustomEvent;
      const actionName = customEvent.detail?.action;
      processFxLifecycleAttributes(rootElement, lifecycle, actionName);
    };
    document.addEventListener(`lvt:${lifecycle}`, handler, true);
    listeners.push({ event: `lvt:${lifecycle}`, handler });
  });
  (rootElement as any).__lvtFxLifecycleListeners = listeners;
}

/**
 * Remove document-level lifecycle listeners registered by setupFxLifecycleListeners.
 * Call on disconnect to prevent listener accumulation across reconnects.
 */
export function teardownFxLifecycleListeners(rootElement: Element): void {
  const listeners: Array<{ event: string; handler: EventListener }> | undefined =
    (rootElement as any).__lvtFxLifecycleListeners;
  if (listeners) {
    listeners.forEach(({ event, handler }) => {
      document.removeEventListener(event, handler, true);
    });
    delete (rootElement as any).__lvtFxLifecycleListeners;
  }
  delete (rootElement as any).__lvtFxLifecycleSetup;
}

// ─── Implicit-trigger directive handlers (fire on every DOM update) ──────────

/**
 * Apply scroll directives on elements with lvt-fx:scroll attributes.
 * Only processes attributes WITHOUT :on: suffix (implicit trigger).
 * Configuration read from CSS custom properties:
 *   --lvt-scroll-behavior: auto | smooth (default: auto)
 *   --lvt-scroll-threshold: <number> (default: 100)
 */
const VALID_SCROLL_BEHAVIORS = new Set(["auto", "smooth", "instant"]);

// stickyFollow records, per bottom-sticky element, whether renders should
// keep it at the bottom, and the threshold its last render read.
const stickyFollow = new WeakMap<HTMLElement, { follow: boolean; threshold: number }>();

function isNearBottom(el: HTMLElement, threshold: number): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
}

// trackStickyFollow starts following el (or not) and updates that on each
// scroll: the reader stops following by scrolling up away from the bottom,
// and resumes by scrolling back near it. A scroll moving down, such as a
// smooth scroll to the bottom in progress, never stops following.
function trackStickyFollow(el: HTMLElement, threshold: number, follow: boolean): void {
  const sticky = { follow, threshold };
  stickyFollow.set(el, sticky);
  let lastTop = el.scrollTop;
  el.addEventListener("scroll", () => {
    if (el.getAttribute("lvt-fx:scroll") !== "bottom-sticky") return; // mode changed
    const top = el.scrollTop;
    if (isNearBottom(el, sticky.threshold)) {
      sticky.follow = true;
    } else if (top < lastTop) {
      sticky.follow = false;
    }
    lastTop = top;
  }, { passive: true });
}

export function handleScrollDirectives(rootElement: Element): void {
  rootElement.querySelectorAll("[lvt-fx\\:scroll]").forEach((element) => {
    const mode = element.getAttribute("lvt-fx:scroll");
    if (!mode) return;
    applyFxEffect(element as HTMLElement, "scroll", mode);
  });
}

/**
 * Apply highlight directives to elements with lvt-fx:highlight attributes.
 * Configuration read from CSS custom properties:
 *   --lvt-highlight-duration: <ms> (default: 500)
 *   --lvt-highlight-color: <color> (default: #ffc107)
 */
export function handleHighlightDirectives(rootElement: Element): void {
  rootElement.querySelectorAll("[lvt-fx\\:highlight]").forEach((element) => {
    const mode = element.getAttribute("lvt-fx:highlight");
    if (!mode) return;
    applyFxEffect(element as HTMLElement, "highlight", mode);
  });
}

/**
 * Apply animation directives to elements with lvt-fx:animate attributes.
 * Configuration read from CSS custom properties:
 *   --lvt-animate-duration: <ms> (default: 500)
 */
export function handleAnimateDirectives(rootElement: Element): void {
  rootElement.querySelectorAll("[lvt-fx\\:animate]").forEach((element) => {
    const animation = element.getAttribute("lvt-fx:animate");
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
    document.head.appendChild(style);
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
const PENDING_PROCESSED_KEY = "__lvtPendingProcessed";

/**
 * Read data-pending toast messages from server trigger elements and create
 * client-managed toast DOM. Called after each LiveTemplate DOM update.
 */
export function handleToastDirectives(rootElement: Element): void {
  rootElement
    .querySelectorAll<HTMLElement>("[data-toast-trigger]")
    .forEach((trigger) => {
      const pending = trigger.getAttribute("data-pending");
      if (!pending) return;
      // Skip if this exact batch was already processed (handles multi-patch calls)
      if ((trigger as any)[PENDING_PROCESSED_KEY] === pending) return;
      (trigger as any)[PENDING_PROCESSED_KEY] = pending;

      let messages: ToastMessage[];
      try {
        messages = JSON.parse(pending);
      } catch {
        return;
      }
      if (!Array.isArray(messages) || !messages.length) return;

      const position = trigger.getAttribute("data-position") || "top-right";
      const stack = getOrCreateToastStack(position);
      messages.forEach((msg) => {
        const el = createToastElement(msg);
        stack.appendChild(el);
        if (typeof msg.dismissMS === "number" && msg.dismissMS > 0) {
          setTimeout(() => el.remove(), msg.dismissMS);
        }
      });
    });
}

/**
 * Set up a document click listener that dismisses all visible toasts when
 * the user clicks outside the toast stack. Called once at connect time.
 */
export function setupToastClickOutside(): void {
  const key = "__lvt_toast_click_outside";
  const existing = (document as any)[key];
  if (existing) document.removeEventListener("click", existing);
  const listener = (e: Event) => {
    const stack = document.querySelector("[data-lvt-toast-stack]");
    if (!stack || stack.contains(e.target as Node)) return;
    stack.querySelectorAll("[data-lvt-toast-item]").forEach((el) => el.remove());
  };
  (document as any)[key] = listener;
  document.addEventListener("click", listener);
}

function getOrCreateToastStack(position: string): HTMLElement {
  let stack = document.querySelector(
    "[data-lvt-toast-stack]"
  ) as HTMLElement | null;
  if (!stack) {
    stack = document.createElement("div");
    stack.setAttribute("data-lvt-toast-stack", "");
    stack.setAttribute("aria-live", "polite");
    applyPositionStyles(stack, position);
    document.body.appendChild(stack);
  }
  return stack;
}

function applyPositionStyles(stack: HTMLElement, position: string): void {
  const s = stack.style;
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
    t.textContent = msg.title;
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

// closedShadowRoots tracks shadow roots created in "closed" mode. The
// platform makes them unreachable via `parent.shadowRoot` (it returns
// null) — closed mode's whole point is that the host's normal DOM API
// can't see them. On a re-render, without this side channel, the code
// would call attachShadow a second time on the same host, throw
// NotSupportedError, hit the catch, and silently drop the new content.
// Open roots are reachable via parent.shadowRoot, so they don't need
// the map.
//
// Module-scoped on purpose: WeakMap keys are garbage-collected with
// their hosts, so detached elements don't leak. A function-scoped map
// would forget closed roots across renders and the bug would return.
const closedShadowRoots = new WeakMap<Element, ShadowRoot>();

/**
 * Activate Declarative Shadow DOM for `<template shadowrootmode>` elements
 * that the client inserted via DOM APIs (innerHTML setter, morphdom's
 * createElement+appendChild path). The HTML parser activates declarative
 * shadow roots only at parse time or via setHTMLUnsafe / parseHTMLUnsafe;
 * a `<template shadowrootmode>` set via `.innerHTML = ...` is parked as a
 * plain template with content but no attached shadow root. This sweep
 * closes that gap so server-emitted shadow roots survive a client
 * re-render.
 *
 * For each matching template found under rootElement:
 *  - attach a shadow root on the parent (open by default; "closed" when
 *    shadowrootmode="closed");
 *  - move the template's content into the shadow root (replaceChildren
 *    accepts a DocumentFragment and re-parents its children atomically,
 *    so re-renders cleanly reset prior shadow content);
 *  - remove the template.
 *
 * Hosts that can't accept a shadow root (a small fixed set: <input>,
 * <textarea>, void elements, etc.) silently drop the template — better
 * than an unhandled exception that kills the render.
 *
 * Closed-mode roots are tracked in a module-level WeakMap so re-renders
 * can locate them (parent.shadowRoot returns null for closed roots).
 *
 * Idempotent: a re-run with no remaining templates is one qsa walk and
 * an early return (sub-millisecond on hundreds-of-rows pages).
 *
 * Known limitations:
 *
 * - Nested DSD is inert on EVERY render, not just re-renders. A
 *   `<template>`'s content lives in a DocumentFragment (`tpl.content`),
 *   not in the light DOM, and `querySelectorAll` does not descend into
 *   that fragment. So a `<template shadowrootmode>` nested inside
 *   another `<template>` is never in the qsa result. Once the outer
 *   shadow has been attached, the inner template ends up behind a
 *   shadow boundary — still unreachable. The fix would be a recursive
 *   sweep per new shadow root from within this loop.
 *
 * - Shadow-root options (`delegatesFocus`, `clonable`, `serializable`,
 *   even `mode`) are fixed at first attach. A re-render that toggles
 *   `shadowrootdelegatesfocus` on a host that already has a shadow root
 *   won't change the existing root's focus behaviour — re-attach isn't
 *   possible. Matches the HTML parser, which would have made the same
 *   one-shot decision; if the server needs to flip these flags, it
 *   needs to swap the host element entirely. The mode-mismatch case
 *   also logs a console.warn so the divergence is visible.
 */
export function handleShadowRootHydration(rootElement: Element): void {
  // Single qsa for both the empty-fast-path and the actual work — a
  // leading querySelector check would double-walk the tree when
  // templates are present. NodeList from querySelectorAll is static
  // (not live), so removing templates inside the loop doesn't disturb
  // iteration; no Array.from copy needed.
  // The selector guarantees <template> elements, so the typed qsa
  // overload removes the `as HTMLTemplateElement` cast inside the loop.
  const templates = rootElement.querySelectorAll<HTMLTemplateElement>(
    "template[shadowrootmode]"
  );
  if (templates.length === 0) return;
  for (const tpl of templates) {
    // qsa on an Element always returns descendants with a parentElement,
    // so !parent should be unreachable today. Kept as a defensive guard
    // in case a future caller passes a DocumentFragment-rooted tree
    // where the matched template could be a fragment's direct child.
    const parent = tpl.parentElement;
    if (!parent) {
      tpl.remove();
      continue;
    }
    const modeAttr = tpl.getAttribute("shadowrootmode");
    // Align with the HTML parser: only "open" and "closed" trigger
    // activation. A typo like shadowrootmode="opne" was previously
    // left in place "so the author can inspect" — but on every
    // subsequent render the qsa would re-find it, defeating the
    // fast-path advertised in the docblock. Remove it AND log a
    // console.warn so authors actually see the typo (the next morphdom
    // pass would overwrite it anyway).
    if (modeAttr !== "open" && modeAttr !== "closed") {
      console.warn(
        `livetemplate: invalid shadowrootmode=${JSON.stringify(modeAttr)}; ` +
          `expected "open" or "closed". Template removed.`,
        tpl
      );
      tpl.remove();
      continue;
    }
    const mode: ShadowRootMode = modeAttr;

    // For open roots, parent.shadowRoot is the reachable handle. For
    // closed roots, the platform returns null on purpose — consult the
    // WeakMap that we populated when we first attached the root.
    let shadow = parent.shadowRoot ?? closedShadowRoots.get(parent);
    // If the server flips shadowrootmode on a re-render (e.g. open →
    // closed), attachShadow can't be called a second time — the existing
    // mode silently wins. Warn so the author notices the mistake instead
    // of debugging mysterious focus/encapsulation behaviour later.
    if (shadow && shadow.mode !== modeAttr) {
      console.warn(
        `livetemplate: shadowrootmode changed from "${shadow.mode}" to "${modeAttr}" ` +
          `on re-render — mode is fixed at first attach and cannot be changed.`,
        parent
      );
    }
    if (!shadow) {
      try {
        // Forward all Declarative Shadow DOM attributes so the hydrated
        // root matches the one the HTML parser would build natively:
        // - shadowrootdelegatesfocus  → delegatesFocus
        // - shadowrootclonable        → clonable        (Chrome 124+)
        // - shadowrootserializable    → serializable    (Chrome 125+)
        // Unknown flags from older runtimes are silently ignored by
        // attachShadow, so we don't need a feature-detect.
        shadow = parent.attachShadow({
          mode,
          delegatesFocus: tpl.hasAttribute("shadowrootdelegatesfocus"),
          clonable: tpl.hasAttribute("shadowrootclonable"),
          serializable: tpl.hasAttribute("shadowrootserializable"),
        });
        if (mode === "closed") {
          closedShadowRoots.set(parent, shadow);
        }
      } catch (e) {
        // attachShadow throws DOMException for hosts that can't accept
        // one (void elements, <input>, <textarea>, custom elements that
        // declared a different mode, etc.). Drop the template so it
        // doesn't keep tripping this hook on every render, AND warn so
        // a developer accidentally putting shadow content on an invalid
        // host gets a console signal rather than a mysteriously empty
        // preview.
        //
        // Anything OTHER than a DOMException is a real bug (typo in the
        // options object, runtime fault); re-raise so it surfaces in the
        // console instead of getting silently masked as "unsupported
        // host".
        if (!(e instanceof DOMException)) throw e;
        console.warn(
          `livetemplate: attachShadow rejected on <${parent.tagName.toLowerCase()}> ` +
            `(${e.name}: ${e.message}). Template removed.`,
          parent
        );
        tpl.remove();
        continue;
      }
    }

    // Pass the DocumentFragment directly — replaceChildren moves its
    // children into the shadow root in one atomic platform call. Avoids
    // both the spread (which could hit call-stack argument limits on
    // very large NodeLists) and the intermediate Array.from allocation.
    shadow.replaceChildren(tpl.content);
    tpl.remove();
  }
}
