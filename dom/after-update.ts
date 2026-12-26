import { actionNamesMatch } from "../utils/action-name";
import { formElements, parentElementOf } from "./form-methods";

/** What `ctx.Push` sends: an event for the element with this id. */
export interface PushedEvent {
  to: string;
  event: string;
  data?: unknown;
}

/** Events of the browser without an `on...` property in each browser. */
const OTHER_BROWSER_EVENTS = /^(focus(in|out)|composition(start|update|end)|touch(start|move|end|cancel))$/;

/**
 * Can the server send this name? An event of the browser would start what the client or
 * a script does after a click or a key. HTML has attribute names in small letters, so
 * an `lvt-el:` attribute never hears a name with a capital letter.
 */
function canPush(name: string): boolean {
  return (
    /^[^A-Z:\s]+$/.test(name) &&
    !OTHER_BROWSER_EVENTS.test(name) &&
    !(`on${name}` in document.body || `on${name}` in document) // <body> also has those of the window
  );
}

// These go through the prototype, because a form can have a control named "dispatchEvent".
const dispatch = (el: Element, event: Event) => EventTarget.prototype.dispatchEvent.call(el, event);
const scrollIntoView = (el: Element, how: ScrollIntoViewOptions) => Element.prototype.scrollIntoView.call(el, how);

/** Sends each event one time, in their sequence. */
export function pushEvents(events: readonly PushedEvent[]): void {
  for (const { to, event, data } of events) {
    const el = document.getElementById(to);
    if (!canPush(event)) {
      console.warn(
        `The server sent the event "${event}" to #${to}. Use a different name: an event of the browser, ` +
          `a capital letter, a colon and a space are not possible.`
      );
    } else if (!el) {
      console.warn(`The server sent the event "${event}" to #${to}, and the page has no such element.`);
    } else {
      dispatch(el, new CustomEvent(event, { detail: data, bubbles: true }));
    }
  }
}

/**
 * Scrolls each list with `lvt-fx:scroll:on:<action>:success="added"` to its first new
 * row. `rows` are the rows that the update of this action added, in the sequence of the
 * page. A row that is visible in full stays where it is.
 */
export function scrollToAdded(rows: Iterable<Element>, action: string): void {
  const seen = new Set<Element>();
  for (const row of rows) {
    for (let el = parentElementOf(row); el && !seen.has(el); el = parentElementOf(el)) {
      seen.add(el);
      if (!scrollsAfter(el, action)) continue;
      const behavior = getComputedStyle(el).getPropertyValue("--lvt-scroll-behavior").trim();
      scrollIntoView(row, {
        block: "nearest",
        inline: "nearest",
        behavior: behavior === "smooth" || behavior === "instant" ? behavior : "auto",
      });
    }
  }
}

function scrollsAfter(el: Element, action: string): boolean {
  // Through the prototype, because a form can have a control named "getAttribute".
  const { getAttributeNames, getAttribute } = Element.prototype;
  return getAttributeNames.call(el).some((name) => {
    const of = /^lvt-fx:scroll:on:(.+):success$/.exec(name);
    return !!of && actionNamesMatch(of[1], action) && getAttribute.call(el, name) === "added";
  });
}

/** A form that the user sent. An action during the typing sends no form. */
export interface SentForm {
  form: HTMLFormElement;
  /** What had the focus when the user sent it. */
  focus: Element | null;
  /** The user typed after that. With Enter, the form goes out and the focus stays in the field. */
  edited: boolean;
}

/**
 * Moves the cursor to the first field of the form whose name has an error. It stays if
 * the focus went to a different place or the user types, so that no letter goes into a
 * field that the user did not choose. A field that cannot get it, such as a hidden one,
 * is skipped.
 */
export function focusFirstError({ form, focus, edited }: SentForm, errors: Readonly<Record<string, string>>): void {
  const now = document.activeElement;
  if (edited || (now && now !== document.body && now !== focus)) return;
  const wrong = new Set(Object.keys(errors));
  const fields = Array.from(formElements(form)) as HTMLInputElement[];
  for (const field of fields) {
    if (!wrong.has(field.name)) continue;
    const chosen = field.type === "radio" && fields.find((f) => f.type === "radio" && f.name === field.name && f.checked);
    for (const target of chosen ? [chosen, field] : [field]) {
      target.focus();
      if (document.activeElement === target) return;
    }
  }
}
