import { call, get, removeAttribute, setAttribute } from "../utils/read-node";
import { giveFocus } from "./focus";

const HIDDEN = "data-lvt-hidden";
/** `!important`, because a rule of the page can show an open dialog. The page keeps its places of scroll. */
const RULE = `[${HIDDEN}], [${HIDDEN}] * { visibility: hidden !important; }`;

/**
 * Hides the page while nobody knows if its person is still at the browser. All in the page stays,
 * and after `lift` the user goes on at the same place.
 */
export class Curtain {
  private restore: ((isSame: boolean) => void) | undefined;

  constructor(private readonly title: { get: () => string; set: (title: string) => void }) {}

  get isDown(): boolean {
    return this.restore !== undefined;
  }

  drop(wrapper: Element): void {
    if (this.isDown) return;
    const removeRule = addRule();
    const title = this.title.get();
    const { activeElement: focused } = document;
    const field = focused instanceof HTMLElement && call(wrapper, "contains", focused) ? focused : undefined;
    const isText = field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement;
    const marked = isText ? ([field.selectionStart, field.selectionEnd, field.selectionDirection ?? undefined] as const) : undefined;
    this.title.set("");
    setAttribute(wrapper, HIDDEN, "");
    this.restore = (isSame) => {
      removeAttribute(wrapper, HIDDEN);
      removeRule();
      if (!isSame) return;
      if (this.title.get() === "") this.title.set(title);
      if (!field || !get(field, "isConnected")) return;
      giveFocus(field, { preventScroll: true });
      if (isText && marked![0] !== null) field.setSelectionRange(...marked!); // an email field has none
    };
  }

  /** `isSame`: the page stays, so the title and the cursor come back. */
  lift(isSame: boolean): void {
    this.restore?.(isSame);
    this.restore = undefined;
  }
}

/** A sheet of a script works with each Content-Security-Policy, but not in an old browser. */
function addRule(): () => void {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(RULE);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return () => (document.adoptedStyleSheets = document.adoptedStyleSheets.filter((other) => other !== sheet));
  } catch {
    const style = document.createElement("style");
    style.textContent = RULE;
    call(document.documentElement, "append", style);
    return () => style.remove();
  }
}
