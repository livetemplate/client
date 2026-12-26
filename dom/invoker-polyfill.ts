/**
 * Polyfill for the HTML Invoker Commands API (command/commandfor).
 * Enables <button command="show-modal" commandfor="dialog-id"> and
 * popover commands to work cross-browser.
 *
 * No-op when native support is detected.
 * Spec: https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Attributes/command
 */

import { matches } from "./form-methods";
import { elementPath, isCancelled, listenLast } from "./cancelled";

let removeClick: (() => void) | null = null;

function handleClick(e: Event): void {
  const button = elementPath(e).find((el) => matches(el, "button[commandfor]")) as HTMLButtonElement | undefined;
  if (!button || button.disabled || isCancelled(e)) return;

  const targetId = button.getAttribute("commandfor");
  if (!targetId) return;

  const command = button.getAttribute("command");
  const target = document.getElementById(targetId);
  if (!target) return;

  if (target instanceof HTMLDialogElement) {
    if (command === "show-modal" && !target.open) {
      target.showModal();
    } else if (command === "close" && target.open) {
      target.close();
    }
  } else if (target instanceof HTMLElement && target.hasAttribute("popover")) {
    if (command === "show-popover" && typeof target.showPopover === "function") {
      target.showPopover();
    } else if (command === "hide-popover" && typeof target.hidePopover === "function") {
      target.hidePopover();
    } else if (command === "toggle-popover" && typeof target.togglePopover === "function") {
      target.togglePopover();
    }
  }
}

export function setupInvokerPolyfill(): void {
  if ("commandForElement" in HTMLButtonElement.prototype) return;
  removeClick ??= listenLast("click", handleClick);
}

/** @internal Reset polyfill state. Test-only — do not call from production code. */
export function teardownInvokerPolyfill(): void {
  removeClick?.();
  removeClick = null;
}
