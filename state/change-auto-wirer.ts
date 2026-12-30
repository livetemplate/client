import { cssEscape } from "../utils/css-escape";
import { closest } from "../utils/read-node";
import { DEFAULT_CHANGE_DEBOUNCE_MS } from "../constants";
import type { TreeNode } from "../types";
import type { Changes } from "./changes";
import type { Logger } from "../utils/logger";
import { setOrigin } from "./origins";
import { redactedKeys } from "../dom/redact";

export type BindingType = "value" | "content" | "attribute";

export interface ChangeMessage {
  action: "change";
  data: Record<string, string | boolean>;
}

export interface ChangeAutoWirerContext {
  getWrapperElement(): Element | null;
  send(message: ChangeMessage): void;
  /** The server does not have the text of the field, and nobody else changed it there. */
  canRepeat(el: Element): boolean;
}

/**
 * A form whose fields the client does not watch. With a selector, a script reads no
 * property of the form: see utils/read-node.ts.
 */
export const OWN_FORM = "form[lvt-change], form[lvt-form\\:no-intercept]";

/**
 * Analyzes template statics to detect form fields with dynamic values,
 * then auto-wires debounced input event listeners when the server
 * declares "change" capability.
 */
export class ChangeAutoWirer {
  private boundFields: Map<string, BindingType> = new Map();
  private enabled: boolean = false;
  /** An element that did not change can need a listener now. */
  private wireAll = false;
  private elementCleanups: Map<Element, () => void> = new Map();
  /** The fields whose save waits for a pause in the typing. */
  private readonly waiting = new Map<HTMLElement, { name: string; timer: number; send: () => void; isDue?: boolean }>();
  /** The last save of each field. */
  private readonly saves = new WeakMap<Element, { name: string; send: () => void; isRepeated?: boolean }>();

  constructor(
    private readonly context: ChangeAutoWirerContext,
    private readonly logger: Logger
  ) {}

  setCapabilities(capabilities: string[]): void {
    const enabled = capabilities.includes("change");
    if (enabled && !this.enabled) this.wireAll = true;
    this.enabled = enabled;
    this.logger.debug(
      "Capabilities received, change auto-wiring:",
      this.enabled ? "enabled" : "disabled"
    );
  }

  analyzeStatics(treeState: TreeNode): void {
    const prevSize = this.boundFields.size;
    this.walkTree(treeState);
    if (this.boundFields.size > prevSize) {
      this.wireAll = true;
      this.logger.debug(
        `Detected ${this.boundFields.size} bound field(s):`,
        Array.from(this.boundFields.keys())
      );
    }
  }

  wireElements(changes?: Changes): void {
    if (!this.enabled) return;

    const wrapper = this.context.getWrapperElement();
    if (!wrapper) return;

    // Evict stale entries for elements that an update removed so they can be re-wired
    for (const [el, cleanup] of this.elementCleanups) {
      if (!el.isConnected) {
        cleanup();
        this.elementCleanups.delete(el);
      }
    }

    // Select bindings live on child <option> tags ({{if eq ...}}selected{{end}}),
    // so they aren't detected by static analysis. A named select always submits a value.
    const selector = [
      ...Array.from(this.boundFields.keys(), (name) => `[name="${cssEscape(name)}"]`),
      "select[name]",
    ].join(",");
    const elements =
      changes && !this.wireAll ? changes.find(selector) : wrapper.querySelectorAll(selector);

    for (const el of elements) {
      if (this.elementCleanups.has(el)) continue;
      if (el.hasAttribute("lvt-input") || el.hasAttribute("lvt-change")) continue;
      if (el.hasAttribute("data-lvt-redact")) continue;
      if (closest(el, OWN_FORM)) continue;
      if (el instanceof HTMLButtonElement) continue;
      if (el instanceof HTMLInputElement && ["hidden", "submit", "button"].includes(el.type)) continue;

      const name = el.getAttribute("name");
      if (!name) continue;
      this.attachListener(el as HTMLElement, name, this.boundFields.get(name) ?? "value");
    }
    this.wireAll = false;
    for (const [el, { isDue, send }] of this.waiting) {
      if (!isDue) continue;
      this.waiting.delete(el);
      if (el.isConnected && this.context.canRepeat(el)) send();
    }
  }

  /**
   * Sends the saves that wait, before an action that the user started. The action is then
   * the last one. `form` sends its fields itself, and `data` has their names. The save of
   * a lost text still waits for an update: only this says if a different person changed it.
   */
  flush(form?: HTMLFormElement, data: object = {}): void {
    for (const [el, { name, timer, isDue, send }] of this.waiting) {
      const isInAction = form && (el as HTMLInputElement).form === form && name in data;
      if (!isInAction && (isDue || !this.enabled)) continue; // the client connects again
      clearTimeout(timer);
      this.waiting.delete(el);
      if (!isInAction) send();
    }
  }

  /**
   * The connection failed before the answer to the save of this field came. The text of the
   * field goes out again after the next update, if nobody else changed the value there. It
   * does so only one time, because this message can be the reason that the server closed the
   * connection.
   */
  sendAgain(el: HTMLElement): void {
    const save = this.saves.get(el);
    if (!save || save.isRepeated || this.waiting.has(el)) return;
    save.isRepeated = true;
    this.waiting.set(el, { ...save, timer: 0, isDue: true });
  }

  /** The field shows the value of the server now, so there is nothing to save. */
  forget(el: Element): void {
    const save = this.waiting.get(el as HTMLElement);
    if (!save) return;
    clearTimeout(save.timer);
    this.waiting.delete(el as HTMLElement);
  }

  /** The session is over, so no save of before goes out. */
  forgetAll(): void {
    for (const el of this.waiting.keys()) this.forget(el);
  }

  teardown(): void {
    for (const cleanup of this.elementCleanups.values()) {
      cleanup();
    }
    this.elementCleanups.clear();
    this.boundFields.clear();
    this.enabled = false;
  }

  getBoundFields(): ReadonlyMap<string, BindingType> {
    return this.boundFields;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  private walkTree(node: any): void {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;

    if (node.s && Array.isArray(node.s)) {
      this.analyzeStaticsArray(node.s);
    }

    for (const key of Object.keys(node)) {
      if (/^\d+$/.test(key)) {
        const child = node[key];
        if (child && typeof child === "object" && !Array.isArray(child)) {
          this.walkTree(child);
        }
      }
    }

    if (node.d && Array.isArray(node.d)) {
      for (const item of node.d) {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          this.walkTree(item);
        }
      }
    }
  }

  private analyzeStaticsArray(statics: string[]): void {
    for (let i = 0; i < statics.length - 1; i++) {
      const left = statics[i];
      const right = statics[i + 1];

      const binding = this.detectBinding(left, right);
      if (binding && !this.boundFields.has(binding.fieldName)) {
        this.boundFields.set(binding.fieldName, binding.bindingType);
      }
    }
  }

  private detectBinding(
    left: string,
    right: string
  ): { fieldName: string; bindingType: BindingType } | null {
    let fieldName = this.detectValueBinding(left);
    if (fieldName) {
      return { fieldName, bindingType: "value" };
    }

    fieldName = this.detectTextareaBinding(left, right);
    if (fieldName) {
      return { fieldName, bindingType: "content" };
    }

    fieldName = this.detectAttributeBinding(left, right);
    if (fieldName) {
      return { fieldName, bindingType: "attribute" };
    }

    return null;
  }

  /**
   * Extract the unclosed tag fragment at the end of a static string.
   * Returns null if the string does not end inside an open tag.
   */
  private extractUnclosedTag(text: string): string | null {
    const lastOpen = text.lastIndexOf("<");
    const lastClose = text.lastIndexOf(">");
    if (lastOpen === -1 || lastOpen <= lastClose) return null;
    return text.substring(lastOpen);
  }

  private extractNameFromTag(partialTag: string): string | null {
    const match = partialTag.match(/\sname="([^"]+)"/);
    return match ? match[1] : null;
  }

  /** Detects: <input name="X" ... value="{{.X}}"> */
  private detectValueBinding(left: string): string | null {
    if (!left.endsWith('value="')) return null;
    const partialTag = this.extractUnclosedTag(left);
    if (!partialTag) return null;
    return this.extractNameFromTag(partialTag);
  }

  /** Detects: <textarea name="X">{{.X}}</textarea> */
  private detectTextareaBinding(left: string, right: string): string | null {
    if (!right.startsWith("</textarea")) return null;
    const tagMatch = left.match(/<textarea[^>]*\sname="([^"]+)"[^>]*>$/);
    return tagMatch ? tagMatch[1] : null;
  }

  /** Detects: <input type="checkbox" name="X" {{if .X}}checked{{end}}> */
  private detectAttributeBinding(left: string, right: string): string | null {
    if (!left.endsWith(" ")) return null;
    if (!/^[a-zA-Z>/\s]/.test(right)) return null;

    const partialTag = this.extractUnclosedTag(left);
    if (!partialTag) return null;

    // Only checkbox/radio inputs use attribute bindings (checked),
    // since attachListener reads .checked for this binding type
    if (!/^<input\s/i.test(partialTag)) return null;
    const typeMatch = partialTag.match(/\stype="([^"]+)"/i);
    if (!typeMatch) return null;
    const inputType = typeMatch[1].toLowerCase();
    if (inputType !== "checkbox" && inputType !== "radio") return null;

    return this.extractNameFromTag(partialTag);
  }

  private attachListener(
    element: HTMLElement,
    fieldName: string,
    bindingType: BindingType
  ): void {
    const customDebounce = element.getAttribute("lvt-debounce");
    const parsed = customDebounce ? parseInt(customDebounce, 10) : NaN;
    const wait =
      Number.isNaN(parsed) || parsed < 0 ? DEFAULT_CHANGE_DEBOUNCE_MS : parsed;

    const sendChange = () => {
      if (!this.enabled) return;
      // The redactor would send a sentinel for a key a redacted field shares,
      // and Bind rejects a sentinel in a string field on every keystroke.
      if (redactedKeys(element.ownerDocument).has(fieldName)) return;
      const { type, checked, validity } = element as HTMLInputElement;
      // A date that is typed only in part has no value yet, and a different radio button has the choice.
      if (validity?.badInput || (type === "radio" && !checked)) return;

      const value: string | boolean =
        bindingType === "attribute" &&
        (element as HTMLInputElement).type === "checkbox"
          ? (element as HTMLInputElement).checked
          : (element as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement)
              .value;

      const message: ChangeMessage = { action: "change", data: { [fieldName]: value } };
      setOrigin(message, element, "change");
      this.context.send(message);
    };

    const sendLater = () => {
      clearTimeout(this.waiting.get(element)?.timer);
      const timer = window.setTimeout(() => {
        if (this.enabled) this.waiting.delete(element);
        else this.waiting.get(element)!.isDue = true; // the client connects again
        sendChange();
      }, wait);
      this.waiting.delete(element); // the last change goes out last
      this.waiting.set(element, { name: fieldName, timer, send: sendChange });
      this.saves.set(element, { name: fieldName, send: sendChange });
    };

    // Discrete events (checkbox toggle, select change) use 'change';
    // continuous typing uses 'input'
    const eventType =
      bindingType === "attribute" || element instanceof HTMLSelectElement
        ? "change"
        : "input";

    element.addEventListener(eventType, sendLater);

    this.elementCleanups.set(element, () => {
      element.removeEventListener(eventType, sendLater);
    });

    this.logger.debug(
      `Auto-wired ${eventType} listener on [name="${fieldName}"] (debounce: ${wait}ms)`
    );
  }
}
