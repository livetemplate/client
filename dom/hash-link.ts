/**
 * Hash-driven element activation (deep-linking).
 *
 * Synchronizes the URL hash fragment with the open/close state of
 * <dialog>, [popover], and <details> elements. When the hash matches
 * an element's ID, the element is activated (showModal, showPopover,
 * or open=true). When the element deactivates, the hash is cleared.
 *
 * Uses history.pushState (not location.hash) to avoid triggering
 * hashchange events that could cause double-activation errors.
 */

import { matches } from "./form-methods";
import { elementPath, isCancelled, listenLast } from "./cancelled";
import { isOpenPopover } from "./open-state";
import { call, get, hasAttribute, idOf, set } from "../utils/read-node";

interface HashLinkHandler {
  matches(el: Element): boolean;
  isOpen(el: Element): boolean;
  open(el: Element): void;
  close(el: Element): void;
}

const handlers: HashLinkHandler[] = [
  {
    matches: (el) => el instanceof HTMLDialogElement,
    isOpen: (el) => get(el as HTMLDialogElement, "open"),
    open: (el) => call(el as HTMLDialogElement, "showModal"),
    close: (el) => call(el as HTMLDialogElement, "close"),
  },
  {
    matches: (el) =>
      el instanceof HTMLElement && hasAttribute(el, "popover"),
    isOpen: (el) => isOpenPopover(el),
    open: (el) => {
      if (typeof get(el as HTMLElement, "showPopover") === "function")
        call(el as HTMLElement, "showPopover");
    },
    close: (el) => {
      if (typeof get(el as HTMLElement, "hidePopover") === "function")
        call(el as HTMLElement, "hidePopover");
    },
  },
  {
    matches: (el) => el instanceof HTMLDetailsElement,
    isOpen: (el) => get(el as HTMLDetailsElement, "open"),
    open: (el) => {
      set(el as HTMLDetailsElement, "open", true);
    },
    close: (el) => {
      set(el as HTMLDetailsElement, "open", false);
    },
  },
];

function findHandler(el: Element): HashLinkHandler | undefined {
  return handlers.find((h) => h.matches(el));
}

const SHOW_COMMANDS = new Set(["show-modal", "show-popover"]);

function handleClick(e: Event): void {
  const button = elementPath(e).find((el) =>
    matches(el, "button[command][commandfor]")
  ) as HTMLButtonElement | undefined;
  if (!button || button.disabled || isCancelled(e)) return;

  const command = button.getAttribute("command");
  if (!command) return;

  const targetId = button.getAttribute("commandfor");
  if (!targetId) return;

  const target = document.getElementById(targetId);
  if (!target) return;

  const handler = findHandler(target);
  if (!handler) return;

  if (SHOW_COMMANDS.has(command)) {
    if (location.hash === "#" + targetId) return;
    history.pushState(null, "", "#" + targetId);
  } else if (command === "toggle-popover" && !handler.isOpen(target)) {
    if (location.hash === "#" + targetId) return;
    history.pushState(null, "", "#" + targetId);
  }
}

function handleClose(e: Event): void {
  const el = e.target;
  if (!(el instanceof Element)) return;
  if (!idOf(el)) return;
  if (!findHandler(el)) return;
  if (location.hash !== "#" + idOf(el)) return;

  history.replaceState(null, "", location.pathname + location.search);
}

function handleToggle(e: Event): void {
  const el = e.target;
  if (!(el instanceof Element)) return;
  if (!idOf(el)) return;

  const handler = findHandler(el);
  if (!handler) return;

  if (handler.isOpen(el)) {
    if (location.hash === "#" + idOf(el)) return;
    history.pushState(null, "", "#" + idOf(el));
  } else {
    if (location.hash !== "#" + idOf(el)) return;
    history.replaceState(null, "", location.pathname + location.search);
  }
}

function handlePopstate(): void {
  const id = location.hash.slice(1);

  // Only close dialogs/popovers — details elements are independent
  // (multiple can be open at once) and should not be swept closed.
  document.querySelectorAll("dialog, [popover]").forEach((el) => {
    const handler = findHandler(el);
    if (handler && handler.isOpen(el) && idOf(el) !== id) handler.close(el);
  });

  if (id) {
    const el = document.getElementById(id);
    if (el) {
      const handler = findHandler(el);
      if (handler && !handler.isOpen(el)) handler.open(el);
    }
  }
}

export function openFromHash(): void {
  const id = location.hash.slice(1);
  if (!id) return;

  const el = document.getElementById(id);
  if (!el) return;

  const handler = findHandler(el);
  if (!handler) return;
  if (handler.isOpen(el)) return;

  handler.open(el);
}

export function isHashLinkTarget(id: string): boolean {
  const el = document.getElementById(id);
  if (!el) return false;
  return !!findHandler(el);
}

export function activateHashTarget(id: string): void {
  const el = document.getElementById(id);
  if (!el) return;

  const handler = findHandler(el);
  if (!handler || handler.isOpen(el)) return;

  history.pushState(null, "", "#" + id);
  handler.open(el);
}

let removeClick: (() => void) | null = null;

export function setupHashLink(): void {
  if (removeClick) return;

  removeClick = listenLast("click", handleClick);
  document.addEventListener("close", handleClose, true);
  document.addEventListener("toggle", handleToggle, true);
  window.addEventListener("popstate", handlePopstate);

  openFromHash();
}

/** @internal Remove all hash-link event listeners. */
export function teardownHashLink(): void {
  if (!removeClick) return;

  removeClick();
  removeClick = null;
  document.removeEventListener("close", handleClose, true);
  document.removeEventListener("toggle", handleToggle, true);
  window.removeEventListener("popstate", handlePopstate);
}
