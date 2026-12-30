import { parentElementOf } from "./form-methods";
import { lvtElElements } from "../utils/lvt-el-elements";
import { lvtSelector } from "../utils/lvt-selector";
import { executeAction, resolveTarget, processElementInteraction, isDOMEventTrigger, type ReactiveAction } from "./reactive-attributes";
import type { Changes } from "../state/changes";
import type { Logger } from "../utils/logger";
import {
  attributesOf,
  call,
  closest,
  contains,
  findAll,
  findOne,
  get,
  getAttribute,
  hasAttribute,
  idOf,
  isInPage,
  nameOf,
  notesOf,
  removeAttribute,
  setAttribute,
} from "../utils/read-node";

// Methods supported by click-away, derived from ReactiveAction values
const CLICK_AWAY_METHOD_MAP: Record<string, ReactiveAction> = {
  reset: "reset",
  addclass: "addClass",
  removeclass: "removeClass",
  toggleclass: "toggleClass",
  setattr: "setAttr",
  toggleattr: "toggleAttr",
};
const CLICK_AWAY_METHODS = Object.keys(CLICK_AWAY_METHOD_MAP);

// Non-bubbling events need direct attachment rather than wrapper delegation
const NON_BUBBLING = new Set(["mouseenter", "mouseleave", "focus", "blur"]);

export interface EventDelegationContext {
  getWrapperElement(): Element | null;
}

/** With more records than this, one search of the page is cheaper than a look at each. */
const MANY_RECORDS = 100;

/**
 * The listeners of the client that send no action: click-away, the triggers of lvt-el:, the
 * focus trap and autofocus. events/attach.ts has the actions.
 */
export class EventDelegator {
  constructor(
    private readonly context: EventDelegationContext,
    private readonly logger: Logger
  ) {}

  /**
   * Sets up click-away detection for lvt-el:*:on:click-away attributes.
   * Instead of routing to a server action, click-away triggers client-side
   * DOM manipulation via executeAction from reactive-attributes.
   */
  setupClickAwayDelegation(): void {
    const wrapperElement = this.context.getWrapperElement();
    if (!wrapperElement) return;

    const wrapperId = getAttribute(wrapperElement, "data-lvt-id");
    const listenerKey = `__lvt_click_away_${wrapperId}`;
    const existingListener = (document as any)[listenerKey];
    if (existingListener) {
      document.removeEventListener("click", existingListener);
    }

    const listener = (e: Event) => {
      const currentWrapper = this.context.getWrapperElement();
      if (!currentWrapper) return;

      const target = e.target as Element;

      const clickAwaySelector = CLICK_AWAY_METHODS
        .map(m => lvtSelector(`lvt-el:${m}:on:click-away`))
        .join(", ");
      const clickAwayElements = findAll(currentWrapper, clickAwaySelector);
      clickAwayElements.forEach((element) => {
        if (contains(element, target)) return; // Click was inside, not away

        Array.from(attributesOf(element)).forEach((attr) => {
          if (!attr.name.includes(":on:click-away")) return;
          const match = attr.name.match(/^lvt-el:(\w+):on:click-away$/);
          if (!match) return;
          const method = CLICK_AWAY_METHOD_MAP[match[1].toLowerCase()];
          if (!method) return;
          executeAction(resolveTarget(element), method, attr.value);
        });
      });
    };

    (document as any)[listenerKey] = listener;
    document.addEventListener("click", listener);
  }

  /**
   * Sets up event listeners for lvt-el:*:on:{event} attributes where {event}
   * is a native DOM event (not a lifecycle state or synthetic trigger).
   *
   * Looks for these attributes on the elements in `changes`, or in the full
   * wrapper. Attaches direct listeners for non-bubbling events (mouseenter,
   * mouseleave) and delegated listeners on the wrapper for bubbling events
   * (click, focusin, focusout, etc.).
   *
   * Bubbling delegation uses closest-match semantics: if both a child and parent
   * have the same trigger, only the child's action fires. This differs from native
   * event bubbling and prevents unintended double-firing in nested structures.
   *
   * Called during connect and after each DOM update to handle new elements.
   */
  setupDOMEventTriggerDelegation(changes?: Changes): void {
    const wrapperElement = this.context.getWrapperElement();
    if (!wrapperElement) return;

    const wrapperId = getAttribute(wrapperElement, "data-lvt-id");
    if (!wrapperId) return;
    // Track which bubbling events we've already delegated at wrapper level
    const delegatedKey = `__lvt_el_delegated_${wrapperId}`;
    const delegated: Set<string> = notesOf(wrapperElement)[delegatedKey] || new Set();

    // Track all listeners (direct + delegated) on wrapper for teardown
    // Prune stale entries from elements that an update replaced
    const listenersKey = `__lvt_el_listeners_${wrapperId}`;
    const allListeners: Array<{ el: Element; event: string; handler: EventListener; guardKey?: string }> =
      (notesOf(wrapperElement)[listenersKey] || []).filter(
        (entry: { el: Element }) => isInPage(entry.el)
      );

    const processEl = (el: Element) => {
      const triggers = new Set<string>();
      for (const attr of attributesOf(el)) {
        if (!attr.name.startsWith("lvt-el:")) continue;
        const match = attr.name.match(/^lvt-el:\w+:on:([a-z-]+)$/i);
        if (!match) continue;
        const trigger = match[1].toLowerCase();
        if (!isDOMEventTrigger(trigger)) continue;
        triggers.add(trigger);
      }

      for (const trigger of triggers) {
        if (NON_BUBBLING.has(trigger)) {
          // Direct attachment for non-bubbling events
          const key = `__lvt_el_${trigger}`;
          if (notesOf(el)[key]) continue; // already attached
          const listener = () => processElementInteraction(el, trigger);
          call(el, "addEventListener", trigger, listener);
          notesOf(el)[key] = listener;
          allListeners.push({ el, event: trigger, handler: listener, guardKey: key });
        } else if (!delegated.has(trigger)) {
          // Delegated listener on wrapper for bubbling events.
          // Walks from target to wrapper, processing only the closest matching element.
          const escaped = trigger.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const triggerPattern = new RegExp(`^lvt-el:\\w+:on:${escaped}$`, "i");
          const handler = (e: Event) => {
            let target = e.target as Element | null;
            while (target && target !== wrapperElement) {
              let hasMatch = false;
              for (const a of attributesOf(target)) {
                if (triggerPattern.test(a.name)) { hasMatch = true; break; }
              }
              if (hasMatch) {
                processElementInteraction(target, trigger);
                return; // Stop at closest match
              }
              target = parentElementOf(target);
            }
            // Also check wrapper itself
            if (target === wrapperElement) {
              processElementInteraction(wrapperElement, trigger);
            }
          };
          call(wrapperElement, "addEventListener", trigger, handler);
          delegated.add(trigger);
          allListeners.push({ el: wrapperElement, event: trigger, handler });
        }
      }
    };
    changes?.touched.forEach(processEl);
    for (const root of changes?.places() ?? [wrapperElement]) lvtElElements(root).forEach(processEl);

    notesOf(wrapperElement)[listenersKey] = allListeners;
    notesOf(wrapperElement)[delegatedKey] = delegated;
  }

  /**
   * Remove delegated DOM event trigger listeners added by setupDOMEventTriggerDelegation.
   * Call on disconnect to prevent stale listeners firing on a disconnected component.
   */
  teardownDOMEventTriggerDelegation(): void {
    const wrapperElement = this.context.getWrapperElement();
    if (!wrapperElement) return;

    const wrapperId = getAttribute(wrapperElement, "data-lvt-id");
    if (!wrapperId) return;

    const listenersKey = `__lvt_el_listeners_${wrapperId}`;
    const listeners: Array<{ el: Element; event: string; handler: EventListener; guardKey?: string }> | undefined =
      notesOf(wrapperElement)[listenersKey];
    if (listeners) {
      listeners.forEach(({ el, event, handler, guardKey }) => {
        call(el, "removeEventListener", event, handler);
        if (guardKey) delete notesOf(el)[guardKey];
      });
      delete notesOf(wrapperElement)[listenersKey];
    }

    const delegatedKey = `__lvt_el_delegated_${wrapperId}`;
    delete notesOf(wrapperElement)[delegatedKey];

    const page = document as any;
    document.removeEventListener("click", page[`__lvt_click_away_${wrapperId}`]);
    document.removeEventListener("keydown", page[`__lvt_focus_trap_${wrapperId}`]);
    delete page[`__lvt_click_away_${wrapperId}`];
    delete page[`__lvt_focus_trap_${wrapperId}`];
  }

  /**
   * Sets up focus trapping for elements with lvt-focus-trap attribute.
   * Focus is trapped within the element, cycling through focusable elements
   * when Tab/Shift+Tab is pressed.
   */
  setupFocusTrapDelegation(): void {
    const wrapperElement = this.context.getWrapperElement();
    if (!wrapperElement) return;

    const wrapperId = getAttribute(wrapperElement, "data-lvt-id");
    const listenerKey = `__lvt_focus_trap_${wrapperId}`;
    const existingListener = (document as any)[listenerKey];
    if (existingListener) {
      document.removeEventListener("keydown", existingListener);
    }

    const getFocusableElements = (container: Element): HTMLElement[] => {
      const selector = [
        'a[href]:not([disabled])',
        'button:not([disabled])',
        'textarea:not([disabled])',
        'input:not([disabled]):not([type="hidden"])',
        'select:not([disabled])',
        '[tabindex]:not([tabindex="-1"]):not([disabled])',
        '[contenteditable="true"]'
      ].join(', ');

      return Array.from(findAll(container, selector)).filter(
        (el) => {
          const htmlEl = el as HTMLElement;
          // Check if element is visible
          const style = window.getComputedStyle(htmlEl);
          const isNotDisplayNone = style.display !== 'none';
          const isNotVisibilityHidden = style.visibility !== 'hidden';
          // offsetParent can be null in JSDOM or for fixed/absolute positioned elements
          const hasLayoutContext = get(htmlEl, "offsetParent") !== null ||
                                   style.position === 'fixed' ||
                                   style.position === 'absolute' ||
                                   // In test environments, offsetParent may always be null
                                   (typeof process !== 'undefined' && (process as any).env?.NODE_ENV === 'test');
          return isNotDisplayNone && isNotVisibilityHidden && hasLayoutContext;
        }
      ) as HTMLElement[];
    };

    const listener = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;

      const currentWrapper = this.context.getWrapperElement();
      if (!currentWrapper) return;

      const focusTrapElements = findAll(currentWrapper, "[lvt-focus-trap]");
      const around = document.activeElement && closest(document.activeElement, "[lvt-focus-trap]");
      let activeTrap = around && contains(currentWrapper, around) ? around : null;

      // If there's a visible focus trap that doesn't contain the active element,
      // and is visible, trap focus there (for newly opened modals/dropdowns)
      if (!activeTrap) {
        focusTrapElements.forEach((trap) => {
          const htmlTrap = trap as HTMLElement;
          const style = window.getComputedStyle(htmlTrap);
          if (style.display !== 'none' && style.visibility !== 'hidden') {
            activeTrap = trap;
          }
        });
      }

      if (!activeTrap) return;

      const focusableElements = getFocusableElements(activeTrap);
      if (focusableElements.length === 0) return;

      const firstElement = focusableElements[0];
      const lastElement = focusableElements[focusableElements.length - 1];

      if (e.shiftKey) {
        // Shift+Tab: moving backwards
        if (document.activeElement === firstElement) {
          e.preventDefault();
          call(lastElement, "focus");
        }
      } else {
        // Tab: moving forwards
        if (document.activeElement === lastElement) {
          e.preventDefault();
          call(firstElement, "focus");
        }
      }
    };

    (document as any)[listenerKey] = listener;
    document.addEventListener("keydown", listener);
    this.logger.debug("Focus trap delegation set up");
  }

  /**
   * Sets up autofocus for elements with lvt-autofocus attribute.
   * Automatically focuses the first element with lvt-autofocus when it becomes visible.
   * Uses MutationObserver to detect when elements are added or become visible.
   */
  setupAutofocusDelegation(): void {
    const wrapperElement = this.context.getWrapperElement();
    if (!wrapperElement) return;

    const wrapperId = getAttribute(wrapperElement, "data-lvt-id");
    const observerKey = `__lvt_autofocus_observer_${wrapperId}`;

    // Disconnect existing observer if any
    const existingObserver = notesOf(wrapperElement)[observerKey];
    if (existingObserver) {
      existingObserver.disconnect();
    }

    const processAutofocus = () => {
      const currentWrapper = this.context.getWrapperElement();
      if (!currentWrapper) return;

      // Find all elements with lvt-autofocus that are visible
      const autofocusElements = findAll(currentWrapper, "[lvt-autofocus]");

      autofocusElements.forEach((element) => {
        const htmlElement = element as HTMLElement;
        const style = window.getComputedStyle(htmlElement);

        // Check if element is visible and hasn't been focused yet in this visibility state
        // Note: offsetParent can be null in JSDOM or for fixed/absolute positioned elements,
        // so we only use it as a secondary check when it's available
        const isNotDisplayNone = style.display !== 'none';
        const isNotVisibilityHidden = style.visibility !== 'hidden';
        const hasLayoutContext = get(htmlElement, "offsetParent") !== null ||
                                 style.position === 'fixed' ||
                                 style.position === 'absolute' ||
                                 nameOf(htmlElement) === 'BODY' ||
                                 // In test environments, offsetParent may always be null
                                 (typeof process !== 'undefined' && (process as any).env?.NODE_ENV === 'test');
        const isVisible = isNotDisplayNone && isNotVisibilityHidden && hasLayoutContext;

        const wasFocused = getAttribute(htmlElement, "data-lvt-autofocused") === "true";

        if (isVisible && !wasFocused) {
          // Mark as focused to prevent re-focusing on every mutation
          setAttribute(htmlElement, "data-lvt-autofocused", "true");

          // Use requestAnimationFrame to ensure DOM is ready
          requestAnimationFrame(() => {
            call(htmlElement, "focus");
            this.logger.debug("Autofocused element:", nameOf(htmlElement), idOf(htmlElement) || getAttribute(htmlElement, "name"));
          });
        } else if (!isVisible && wasFocused) {
          // Reset the flag when element becomes hidden so it can be refocused when shown again
          removeAttribute(htmlElement, "data-lvt-autofocused");
        }
      });
    };

    // Process autofocus immediately for any existing elements
    processAutofocus();

    // Set up MutationObserver to watch for new autofocus elements or visibility changes
    const observer = new MutationObserver((mutations) => {
      // A sort makes thousands of records. Without such an element there is nothing to do for them.
      if (mutations.length > MANY_RECORDS && !findOne(wrapperElement, "[lvt-autofocus]")) return;
      let shouldProcess = false;

      mutations.forEach((mutation) => {
        // Check for added nodes
        if (mutation.type === "childList" && mutation.addedNodes.length > 0) {
          mutation.addedNodes.forEach((node) => {
            if (node instanceof Element) {
              if (hasAttribute(node, "lvt-autofocus") || findOne(node, "[lvt-autofocus]")) {
                shouldProcess = true;
              }
            }
          });
        }

        // Check for attribute changes that might affect visibility
        // We intentionally check "class" changes to handle CSS-based visibility
        // (e.g., Tailwind's "hidden" class, Bootstrap's "d-none", etc.)
        // This may cause some extra processing but ensures visibility changes
        // via class toggles are detected.
        if (mutation.type === "attributes") {
          const target = mutation.target as Element;
          if (hasAttribute(target, "lvt-autofocus") ||
              mutation.attributeName === "hidden" ||
              mutation.attributeName === "style" ||
              mutation.attributeName === "class") {
            shouldProcess = true;
          }
        }
      });

      if (shouldProcess) {
        processAutofocus();
      }
    });

    observer.observe(wrapperElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "style", "class", "lvt-autofocus"]
    });

    notesOf(wrapperElement)[observerKey] = observer;
    this.logger.debug("Autofocus delegation set up");
  }

}
