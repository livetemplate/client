import { preserveOneShotGuards, reapplyClientOwnedState, recordedIn } from "../dom/client-owned-state";
import { UserFields } from "../dom/field-rule";
import type { FocusManager } from "../dom/focus-manager";
import {
  attributesOf,
  dispatch,
  getAttribute,
  hasAttribute,
  hasAttributeNS,
  isEqual,
  matches,
  nameOf,
  setAttributeNode,
} from "../utils/read-node";
import { OWN_FORM } from "./change-auto-wirer";
import type { Changes } from "./changes";
import type { PageMemory } from "./page-memory";
import type { PatchHooks } from "./patch";
import { keepElement, visitElement } from "./update-record";

/** What the page and the client want from Patch in one update. */
export class PageHooks implements PatchHooks {
  readonly fields: UserFields;
  /** One question for one update, also when the page is compared again. */
  private readonly answers = new Map<Element, boolean>();

  constructor(
    focus: FocusManager,
    private readonly changes: Changes | undefined,
    private readonly watch: Changes
  ) {
    this.fields = new UserFields(focus);
  }

  /** lvt-ignore, on the live element, so that the page can add it and take it away. */
  skip(live: Element): boolean {
    return hasAttribute(live, "lvt-ignore");
  }

  guard(live: Element, to: () => Element): boolean {
    if (hasAttribute(live, "lvt-guard") && !this.ask(live, to)) return keepElement(live, "guard");
    const because = this.fields.keeps(live);
    return !because || isEqual(live, to()) || keepElement(live, because);
  }

  /** Whether an element that did not take its last update would take it now. */
  isBehind(memory: PageMemory): boolean {
    return memory.isBehind(
      (el, to) => this.fields.waits(el) || (to !== undefined && hasAttribute(el, "lvt-guard") && !this.ask(el, to))
    );
  }

  /**
   * Asks the page before an update replaces an element with lvt-guard. A handler that
   * holds state that the server has not seen yet (text typed into the element, say)
   * cancels the event, and the element and all that is in it stay as they are.
   *
   * Two rules for a listener. The event bubbles, so a listener on a container sees each
   * guarded element in it: check e.target before cancelling, or one row's reason keeps
   * another row. It must not change the page or `detail.to`.
   */
  private ask(live: Element, to: () => Element): boolean {
    let allowed = this.answers.get(live);
    if (allowed === undefined) {
      let wanted: Element | undefined;
      const detail = {
        /** What the server sent. */
        get to(): Element {
          return (wanted ??= to());
        },
      };
      allowed = dispatch(live, new CustomEvent("lvt:before-update", { bubbles: true, cancelable: true, detail }));
      this.answers.set(live, allowed);
    }
    return allowed;
  }

  own(live: Element, to: Element): boolean {
    let written = preserveOneShotGuards(live, to);
    if (reapplyClientOwnedState(live, to)) written = true;
    if (hasAttribute(live, "lvt-ignore-attrs")) {
      keepAttributes(live, to);
      written = true;
    }
    if (!this.skip(live)) visitElement(live);
    return written;
  }

  owned(root: Element): Iterable<Element> {
    return recordedIn(root);
  }

  before(live: Element, to: Element): void {
    const { changes } = this;
    if (!changes) return;
    if (hasNewHandler(live, to)) changes.touched.add(live);
    if (hasAttribute(to, "name")) changes.named.add(live);
    // The client watches the fields in this form from now on.
    if (nameOf(live) === "FORM" && matches(live, OWN_FORM) && !matches(to, OWN_FORM)) changes.add(live);
  }

  added(el: Element): void {
    this.changes?.add(el);
  }

  many(): void {
    this.watch.many();
  }
}

/** Attributes of the page stay. One that the server sends too gets the value of the server. */
function keepAttributes(live: Element, to: Element): void {
  for (const attr of Array.from(attributesOf(live))) {
    if (!hasAttributeNS(to, attr.namespaceURI, attr.localName)) setAttributeNode(to, attr.cloneNode() as Attr);
  }
}

/**
 * An element that gets a new lvt-* attribute can need a handler. One whose empty
 * attribute gets a value too, because the registry skips an empty one.
 */
function hasNewHandler(live: Element, to: Element): boolean {
  const attributes = attributesOf(to);
  for (let i = 0; i < attributes.length; i++) {
    const { name, value } = attributes[i];
    if (name.startsWith("lvt-") && !getAttribute(live, name) && (value !== "" || !hasAttribute(live, name))) {
      return true;
    }
  }
  return false;
}
