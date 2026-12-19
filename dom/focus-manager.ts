import { FOCUSABLE_INPUTS } from "../constants";
import type { Logger } from "../utils/logger";
import { cssEscape } from "../utils/css-escape";

interface CaretPosition {
  anchor: Node;
  anchorOffset: number;
  focus: Node;
  focusOffset: number;
}

export class FocusManager {
  private wrapperElement: Element | null = null;
  private focusableElements: HTMLElement[] = [];
  private lastFocusedElement: HTMLElement | null = null;
  private lastFocusedSelectionStart: number | null = null;
  private lastFocusedSelectionEnd: number | null = null;
  /** The user left the last focused element. Disabling it fires no blur event. */
  private leftLastFocused = false;
  /** What had focus right before the morph, and the caret in editable text. */
  private beforeMorph: { el: HTMLElement; caret: CaretPosition | null } | null = null;

  constructor(private readonly logger: Logger) {}

  attach(wrapper: Element | null): void {
    this.wrapperElement = wrapper;

    if (!wrapper) {
      return;
    }

    this.updateFocusableElements();
    this.setupFocusTracking();
  }

  reset(): void {
    this.wrapperElement = null;
    this.focusableElements = [];
    this.lastFocusedElement = null;
    this.lastFocusedSelectionStart = null;
    this.lastFocusedSelectionEnd = null;
    this.leftLastFocused = false;
    this.beforeMorph = null;
  }

  updateFocusableElements(): void {
    if (!this.wrapperElement) return;

    const inputSelectors = FOCUSABLE_INPUTS.map((type) =>
      type === "textarea"
        ? "textarea:not([disabled])"
        : `input[type="${type}"]:not([disabled])`
    ).join(", ");

    const otherFocusable =
      'select:not([disabled]), button:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';
    const selector = `${inputSelectors}, ${otherFocusable}`;

    this.focusableElements = Array.from(
      this.wrapperElement.querySelectorAll(selector)
    );
  }

  setupFocusTracking(): void {
    if (!this.wrapperElement) return;

    const wrapperId = this.wrapperElement.getAttribute("data-lvt-id");
    const focusKey = `__lvt_focus_tracker_${wrapperId}`;
    const blurKey = `__lvt_blur_tracker_${wrapperId}`;

    const focusListener = (event: Event) => {
      const target = event.target as HTMLElement;
      if (!target || !this.wrapperElement?.contains(target)) return;

      if (this.isTextualInput(target) || target instanceof HTMLSelectElement) {
        this.lastFocusedElement = target;
        this.leftLastFocused = false;
        this.logger.debug(
          "[Focus] Tracked focus on:",
          target.tagName,
          target.id || target.getAttribute("name")
        );

        if (this.isTextualInput(target)) {
          this.lastFocusedSelectionStart = target.selectionStart;
          this.lastFocusedSelectionEnd = target.selectionEnd;
        }
      }
    };

    const blurListener = (event: Event) => {
      const target = event.target as HTMLElement;
      if (!target || !this.wrapperElement?.contains(target)) return;

      if (target === this.lastFocusedElement) this.leftLastFocused = true;
      if (this.isTextualInput(target) && target === this.lastFocusedElement) {
        this.lastFocusedSelectionStart = target.selectionStart;
        this.lastFocusedSelectionEnd = target.selectionEnd;
        this.logger.debug(
          "[Focus] Saved cursor on blur:",
          this.lastFocusedSelectionStart,
          "-",
          this.lastFocusedSelectionEnd
        );
      }
    };

    if ((document as any)[focusKey]) {
      document.removeEventListener("focus", (document as any)[focusKey], true);
    }
    if ((document as any)[blurKey]) {
      document.removeEventListener("blur", (document as any)[blurKey], true);
    }

    (document as any)[focusKey] = focusListener;
    (document as any)[blurKey] = blurListener;

    document.addEventListener("focus", focusListener, true);
    document.addEventListener("blur", blurListener, true);

    this.logger.debug("[Focus] Focus tracking set up");
  }

  /**
   * Remember the focused element and its caret right before a morph. A morph
   * can move the element to a new position, which blurs it without a blur
   * event, so the caret saved at focus time would be stale. A field that the
   * user left does not get focus back.
   */
  rememberFocus(): void {
    this.beforeMorph = null;
    const el = document.activeElement as HTMLElement | null;
    if (this.leftLastFocused && el !== this.lastFocusedElement) {
      this.lastFocusedElement = null;
    }
    if (!el || !this.wrapperElement?.contains(el)) return;
    this.beforeMorph = { el, caret: el.isContentEditable ? this.caret() : null };
    if (this.isTextualInput(el)) {
      this.lastFocusedElement = el;
      this.lastFocusedSelectionStart = el.selectionStart;
      this.lastFocusedSelectionEnd = el.selectionEnd;
    }
  }

  private caret(): CaretPosition | null {
    const sel = document.getSelection();
    return sel?.anchorNode && sel.focusNode
      ? {
          anchor: sel.anchorNode,
          anchorOffset: sel.anchorOffset,
          focus: sel.focusNode,
          focusOffset: sel.focusOffset,
        }
      : null;
  }

  /**
   * Give focus back to the element that had it before the morph, if it is still
   * on the page. Returns false if there is none. Focus that a hook set during
   * the morph stays where the hook put it.
   */
  private refocus(): boolean {
    const before = this.beforeMorph;
    this.beforeMorph = null;
    if (!before || !this.wrapperElement?.contains(before.el)) return false;
    const { el, caret } = before;
    const active = document.activeElement;
    if (active && active !== document.body) return true;
    // The focus listener overwrites these.
    const start = this.lastFocusedSelectionStart;
    const end = this.lastFocusedSelectionEnd;
    el.focus({ preventScroll: true });
    if (this.isTextualInput(el) && start !== null && end !== null) {
      el.setSelectionRange(start, end);
    } else if (caret && el.contains(caret.anchor) && el.contains(caret.focus)) {
      const length = (n: Node) => n.nodeValue?.length ?? n.childNodes.length;
      document
        .getSelection()
        ?.setBaseAndExtent(
          caret.anchor,
          Math.min(caret.anchorOffset, length(caret.anchor)),
          caret.focus,
          Math.min(caret.focusOffset, length(caret.focus))
        );
    }
    return true;
  }

  restoreFocusedElement(): void {
    if (this.refocus()) return;
    this.logger.debug(
      "[Focus] restoreFocusedElement - lastFocusedElement:",
      this.lastFocusedElement?.tagName,
      this.lastFocusedElement?.id ||
        this.lastFocusedElement?.getAttribute("name")
    );

    if (!this.lastFocusedElement || !this.wrapperElement) {
      this.logger.debug("[Focus] No element to restore");
      return;
    }

    // A name or a key can be on the page more than once, so look the element up
    // only when the one that had focus is gone.
    let element: HTMLElement | null = this.wrapperElement.contains(
      this.lastFocusedElement
    )
      ? this.lastFocusedElement
      : null;
    const selector = element ? null : this.getElementSelector(this.lastFocusedElement);
    this.logger.debug("[Focus] Selector for last focused:", selector);

    if (!element && !selector) {
      this.logger.debug("[Focus] Could not generate selector");
      return;
    }

    if (!selector) {
      this.logger.debug("[Focus] Last focused element is still on the page");
    } else if (selector.startsWith("data-focus-index-")) {
      this.updateFocusableElements();
      const index = parseInt(selector.replace("data-focus-index-", ""), 10);
      element = this.focusableElements[index] || null;
      this.logger.debug("[Focus] Found by index:", index, element?.tagName);
    } else {
      element = this.wrapperElement.querySelector(selector);
      this.logger.debug(
        "[Focus] Found by selector:",
        selector,
        element?.tagName
      );
    }

    if (!element) {
      this.logger.debug("[Focus] Element not found in updated DOM");
      return;
    }

    const wasFocused = element.matches(":focus");
    this.logger.debug("[Focus] Already focused:", wasFocused);

    if (wasFocused) {
      this.logger.debug(
        "[Focus] Element retained focus — skipping restoration"
      );
      return;
    }

    // Capture selection before focus() — the focus event listener fires
    // synchronously and overwrites lastFocusedSelection* with the new
    // element's current (wrong) cursor position.
    const selectionStart = this.lastFocusedSelectionStart;
    const selectionEnd = this.lastFocusedSelectionEnd;

    element.focus();
    this.logger.debug("[Focus] Restored focus");

    if (
      this.isTextualInput(element) &&
      selectionStart !== null &&
      selectionEnd !== null
    ) {
      element.setSelectionRange(selectionStart, selectionEnd);
      this.logger.debug(
        "[Focus] Restored cursor:",
        selectionStart,
        "-",
        selectionEnd
      );
    }
  }

  isTextualInput(el: Element): el is HTMLInputElement | HTMLTextAreaElement {
    if (el instanceof HTMLTextAreaElement) return true;
    if (el instanceof HTMLInputElement) {
      return FOCUSABLE_INPUTS.indexOf(el.type) >= 0;
    }
    return false;
  }

  shouldSkipUpdate(el: Element): boolean {
    if (el !== document.activeElement) {
      return false;
    }

    if (el.hasAttribute("data-lvt-force-update")) {
      return false;
    }

    if (this.isTextualInput(el)) {
      return true;
    }

    if (el instanceof HTMLSelectElement) {
      return true;
    }

    return false;
  }

  getLastFocusedElement(): HTMLElement | null {
    return this.lastFocusedElement;
  }

  private getElementSelector(el: HTMLElement): string | null {
    // Escape every value: an id, name or data-key may hold quotes, colons
    // or brackets, and an unescaped one breaks the selector or matches nothing.
    if (el.id) return `#${cssEscape(el.id)}`;
    if ((el as any).name) return `[name="${cssEscape((el as any).name)}"]`;
    const key = el.getAttribute("data-key");
    if (key) return `[data-key="${cssEscape(key)}"]`;

    const index = this.focusableElements.indexOf(el);
    return index >= 0 ? `data-focus-index-${index}` : null;
  }
}
