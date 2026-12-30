/**
 * Client-owned DOM state — a morph-surviving overlay for `lvt-el:` actions.
 *
 * `lvt-el:toggleClass` / `addClass` / `removeClass` / `setAttr` / `toggleAttr` exist to hold
 * client-side UI state (a dropdown's `open`, a disclosure's `expanded`). The server never emits
 * that state, so the incoming `toEl` carries the server's original `class`/attrs, and Patch
 * would overwrite the live element with them — the menu closes under the user on any unrelated
 * re-render.
 *
 * Copying `fromEl`'s classes onto `toEl` cannot fix this: during an update `fromEl.classList` is the
 * UNION of the server's tokens and the client's, so copying it would also resurrect classes the
 * server deliberately dropped this render. Hence a record — it answers the one question that the two
 * elements cannot: *which of these tokens does the client own?*
 *
 * A WeakMap (not a data-* attribute) is what keeps the record itself out of an update, following
 * `animatedElements` / `scrollResetPriors` in dom/directives.ts. It also leaves no DOM residue and
 * is collected with the element.
 *
 * Semantics — the client overlay wins on conflict, the server reowns on agreement:
 *
 *   - Conflict (client wants a class the server omits, or vice versa) → re-apply onto `toEl`, so
 *     Patch stamps it onto the live element. The overlay persists until the client reverses it
 *     or the element is discarded.
 *   - The server changes an attribute (not a class) → drop the entry; the new value of the server
 *     wins.
 *   - Agreement (client and server now want the same thing) → drop the entry; the overlay is
 *     redundant and the server reowns the value.
 *
 * The agreement rule is also what retires an entry when the client toggles back to the server's
 * value — no separate bookkeeping needed. It does mean that once the server emits a value the
 * client had been overlaying, the client's claim is retired for good: if the server later stops
 * emitting it, the value goes away rather than reverting to an overlay. That is intended — once the
 * server has spoken about a value it owns it — and it keeps records from leaking forever.
 *
 * Note this is deliberately NOT gated on the element still carrying its `lvt-el:*` directive, which
 * is how the one-shot guards (`data-lvt-iv-done`, `data-lvt-autofocused`) work. Those are latches
 * that need to re-arm; this is state that needs to persist. A directive gate would also break every
 * `data-lvt-target` binding, whose resolved target carries no `lvt-el:*` attribute at all.
 */
import { opens } from "./open-state";
import { classesOf, contains, get, getAttribute, hasAttribute, isInPage, notesOf, removeAttribute, setAttribute } from "../utils/read-node";

/**
 * One-shot latch guards: runtime-only attributes a directive stamps on the live DOM to record that
 * it has already fired once. The server never emits them, so an update strips them
 * unless we copy them onto `toEl` — and the directive then re-fires on every unrelated re-render.
 *
 * Unlike the overlay below, these ARE gated on their directive still being present: they are
 * latches, so when the server drops the directive the guard must fall away and the directive
 * re-arm on re-add (deliberately re-navigating to the same element should scroll again).
 *
 * This is a table rather than an if-chain because the chain was how `data-lvt-scroll-sticky` came
 * to ship broken: it enumerated two of the three guards, and the third was simply forgotten. A new
 * one-shot directive registers a row here instead of hand-writing another branch.
 *
 * (`lvt-fx:animate` needs no row — it latches via a WeakSet, which an update cannot touch.)
 */
const ONE_SHOT_GUARDS: ReadonlyArray<{
  /** the runtime-only attribute the directive stamps */
  guard: string;
  /** the value it stamps, and the value we restore */
  value: string;
  /** preserve the guard only while this directive is still on the element */
  directive: string;
  /**
   * ...and, when the directive's VALUE selects a mode, only while that mode is still selected.
   * Two lvt-fx:scroll modes latch separately (into-view and bottom-sticky), so presence of
   * `lvt-fx:scroll` alone is not enough: if a node switched modes, matching on presence would
   * carry the old mode's guard over and stop the directive re-arming when the mode came back.
   */
  directiveValue?: string;
}> = [
  // lvt-fx:scroll="into-view" — else a background poll re-scrolls the viewport to a stale target.
  { guard: "data-lvt-iv-done", value: "1", directive: "lvt-fx:scroll", directiveValue: "into-view" },
  // lvt-autofocus — else any render re-steals focus. Valueless: presence is the whole directive.
  { guard: "data-lvt-autofocused", value: "true", directive: "lvt-autofocus" },
  // lvt-fx:scroll="bottom-sticky" — else every render force-jumps a scrolled-up reader to the
  // bottom (behavior:"instant"), making the near-bottom threshold check dead code.
  { guard: "data-lvt-scroll-sticky", value: "1", directive: "lvt-fx:scroll", directiveValue: "bottom-sticky" },
];

/** Copy any still-armed one-shot guards onto `toEl`, so that the update keeps them. True if there is one. */
export function preserveOneShotGuards(fromEl: Element, toEl: Element): boolean {
  let copied = false;
  for (const { guard, value, directive, directiveValue } of ONE_SHOT_GUARDS) {
    if (getAttribute(fromEl, guard) !== value) continue;
    const stillArmed =
      directiveValue === undefined
        ? hasAttribute(toEl, directive)
        : getAttribute(toEl, directive) === directiveValue;
    if (!stillArmed) continue;
    setAttribute(toEl, guard, value);
    copied = true;
  }
  return copied;
}

/** The attributes that the page has by the client, and not by the server. */
export function ownedAttributes(element: Element): string[] {
  const state = ownedState.get(element);
  const names = [...(heldAttrs.get(element)?.keys() ?? []), ...(state?.attrs.keys() ?? [])];
  if (state && state.classes.size > 0) names.push("class");
  // An effect of lvt-fx: puts its style on the element while it runs.
  if (
    hasAttribute(element, "style") &&
    (notesOf(element).highlighting || get(element as HTMLElement, "style")?.animation.includes("lvt-"))
  ) {
    names.push("style");
  }
  return names;
}

interface OwnedState {
  /** class → true if the client added it, false if the client removed it. */
  classes: Map<string, boolean>;
  /** attribute name → its values, or null for no attribute. */
  attrs: Map<string, { client: string | null; server: string | null }>;
}

const ownedState = new WeakMap<Element, OwnedState>();

/** The elements in the page that have a record in this file. A WeakMap gives no list of them. */
const recorded = new Set<Element>();

/** The elements in `root` on which an update must ask this file, also if their HTML is equal. */
export function* recordedIn(root: Element): Iterable<Element> {
  for (const el of recorded) {
    if (!ownedState.has(el) && !heldAttrs.has(el)) recorded.delete(el);
    else if (contains(root, el)) yield el;
    else if (!isInPage(el)) recorded.delete(el);
  }
}

function stateFor(element: Element): OwnedState {
  let state = ownedState.get(element);
  if (!state) {
    state = { classes: new Map(), attrs: new Map() };
    ownedState.set(element, state);
  }
  recorded.add(element);
  return state;
}

/** Record that the client added (or removed) a class, so it survives the next morph. */
export function recordClass(element: Element, className: string, added: boolean): void {
  stateFor(element).classes.set(className, added);
}

/**
 * Set an attribute for the client, or remove it when `value` is null, so that it survives an
 * update. Boolean attributes have the empty string as their value.
 */
export function setOwnedAttr(element: Element, name: string, value: string | null): void {
  // The browser writes the name of an attribute of HTML in small letters.
  if (element instanceof HTMLElement) name = name.toLowerCase();
  const server = serverAttr(element, name);
  if (value === null) removeAttribute(element, name);
  else setAttribute(element, name, value);
  // A dialog and a <details> open without this file too (dom/open-state.ts).
  if (name === "open" && opens(element)) return;
  stateFor(element).attrs.set(name, { client: value, server });
}

/** The value of the server for an attribute, which the client can have changed. */
function serverAttr(element: Element, name: string): string | null {
  const state = ownedState.get(element);
  const known = state?.attrs.get(name) ?? heldAttrs.get(element)?.get(name);
  if (known) return known.server;
  const value = getAttribute(element, name);
  if (name !== "class" || !state?.classes.size) return value;
  const classes = new Set(tokensOf(value));
  state.classes.forEach((added, c) => (added ? classes.delete(c) : classes.add(c)));
  return [...classes].join(" ");
}

const tokensOf = (value: string | null): string[] => value?.split(/\s+/).filter(Boolean) ?? [];

/** The sequence of classes says nothing, and the client can have changed it. */
function isSameAttr(name: string, a: string | null, b: string | null): boolean {
  return a === b || (name === "class" && tokensOf(a).sort().join() === tokensOf(b).sort().join());
}

/**
 * Re-apply an element's client-owned state — the lvt-el: overlay, then any held attributes (see
 * the end of this file) — onto the incoming `toEl`.
 *
 * Writing to `toEl` rather than `fromEl` is the whole trick: Patch calls this BEFORE it copies
 * toEl's attributes ONTO the live element. So whatever we put on `toEl` here is what the page gets.
 *
 * Entries that the server has come to agree with are dropped as we go (see the file header).
 *
 * Attributes are applied BEFORE classes on purpose: a whole-attribute write (`lvt-el:setAttr`
 * with name `class`) replaces the class list wholesale, so it has to land first and let the
 * per-token class overlay layer on top. The other order would let setAttr stomp the classes the
 * overlay had just restored.
 *
 * False if the element has no such state.
 */
export function reapplyClientOwnedState(fromEl: Element, toEl: Element): boolean {
  if (!ownedState.has(fromEl) && !heldAttrs.has(fromEl)) return false;
  reapplyOverlay(fromEl, toEl);
  // Held attributes go last: a lock outranks both the server's value and the lvt-el: overlay.
  reapplyHeldAttrs(fromEl, toEl);
  return true;
}

function reapplyOverlay(fromEl: Element, toEl: Element): void {
  const state = ownedState.get(fromEl);
  if (!state) return;

  for (const [name, { client: value, server }] of state.attrs) {
    const wanted = getAttribute(toEl, name);
    if (wanted === value || !isSameAttr(name, wanted, server)) {
      state.attrs.delete(name); // the server agrees or has a new value — it reowns the attribute
      continue;
    }
    if (value === null) {
      removeAttribute(toEl, name);
    } else {
      setAttribute(toEl, name, value);
    }
  }

  const classes = classesOf(toEl);
  for (const [className, added] of state.classes) {
    if (classes.contains(className) === added) {
      state.classes.delete(className); // server agrees — it reowns the class
      continue;
    }
    if (added) {
      classes.add(className);
    } else {
      classes.remove(className);
    }
  }

  if (state.classes.size === 0 && state.attrs.size === 0) {
    ownedState.delete(fromEl);
  }
}

/**
 * Held attributes — a lock the client puts on an element and takes off itself.
 *
 * The framework locks a form while a request is in flight (`disabled` on its controls, `aria-busy`
 * on the form). The server never emits that lock, so without a record any render that lands
 * mid-request strips it and the form can be submitted twice.
 *
 * This is a separate record from the overlay above because the rules differ:
 *
 *   - The overlay retires an entry when the server agrees with it. A hold never retires on its
 *     own: it lasts until `releaseAttr`, whatever the server renders in between.
 *   - The overlay never restores anything. A hold remembers the value the server last rendered
 *     and `releaseAttr` puts it back, so a `disabled` the server emitted mid-request is not lost.
 *
 * Attributes are enough even for `disabled`: it is a reflected attribute, so the live control
 * gets the property with it.
 *
 * An element holds one value per attribute. A second `holdAttr` on a held attribute updates the
 * held value and keeps the remembered server value; the first `releaseAttr` ends the hold.
 */
interface HeldAttr {
  /** the value the client holds on the live element */
  value: string;
  /** the value the server last rendered, or null if it rendered none — restored on release */
  server: string | null;
}

const heldAttrs = new WeakMap<Element, Map<string, HeldAttr>>();

/** Set `name` to `value` on the element and keep it there across morphs until released. */
export function holdAttr(element: Element, name: string, value: string): void {
  let held = heldAttrs.get(element);
  if (!held) {
    held = new Map();
    heldAttrs.set(element, held);
  }
  recorded.add(element);
  const existing = held.get(name);
  if (existing) {
    existing.value = value;
  } else {
    held.set(name, { value, server: getAttribute(element, name) });
  }
  setAttribute(element, name, value);
}

/**
 * End the hold on `name` and restore the value the server last rendered (or remove the attribute
 * if it rendered none). Returns false, and touches nothing, when the element had no hold on `name`.
 */
export function releaseAttr(element: Element, name: string): boolean {
  const held = heldAttrs.get(element);
  const entry = held?.get(name);
  if (!held || !entry) return false;

  held.delete(name);
  if (held.size === 0) heldAttrs.delete(element);

  if (entry.server === null) {
    removeAttribute(element, name);
  } else {
    setAttribute(element, name, entry.server);
  }
  return true;
}

function reapplyHeldAttrs(fromEl: Element, toEl: Element): void {
  const held = heldAttrs.get(fromEl);
  if (!held) return;

  for (const [name, entry] of held) {
    entry.server = getAttribute(toEl, name);
    setAttribute(toEl, name, entry.value);
  }
}

/** What a button has while it shows a text of the client. */
interface HeldContent {
  /** What it showed before. A script can hold a part of it. */
  nodes: Node[];
  label: Text;
  text: string;
}

const heldContent = new WeakMap<Element, HeldContent>();

/** Shows a text of the client in the button until `releaseContent`. */
export function holdContent(button: HTMLButtonElement, text: string): void {
  const nodes = heldContent.get(button)?.nodes ?? Array.from(button.childNodes);
  const label = new Text(text);
  heldContent.set(button, { nodes, label, text });
  button.replaceChildren(label);
}

/** An update gives the button its content, also if this is the same text as the one of the client. */
export function updateContent(element: Element): void {
  heldContent.delete(element);
}

/** Gives the button back what it showed before, but not if an update or a script wrote in it. */
export function releaseContent(button: HTMLButtonElement): void {
  const held = heldContent.get(button);
  if (!held) return;
  heldContent.delete(button);
  const { nodes, label, text } = held;
  const isAsHeld = button.firstChild === label && button.lastChild === label && label.data === text;
  if (isAsHeld) button.replaceChildren(...nodes);
}
