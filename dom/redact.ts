/**
 * Preview-mode field redaction.
 *
 * Some apps (e.g. a "try it before you sign up" preview) need sensitive field
 * values — passport numbers, tax IDs, draft answers — to stay in the visitor's
 * browser and never reach the server. An element opts in with the
 * `data-lvt-redact="<field>"` attribute:
 *
 *   <input name="passport" data-lvt-redact="passport">
 *
 * On a <form>, the attribute counts for each field of the form (isRedacted).
 *
 * Two halves make the round-trip work:
 *
 *   1. Outgoing: before an action payload is sent, the raw value is written to
 *      localStorage and replaced with a redact sentinel `{ redacted: true, field }`.
 *      The server learns the field was provided (so it can keep structural state /
 *      validate presence) but never sees the value. The client's senders apply
 *      it, so no caller has to: `redactOutgoingMessage` in `send()` for every
 *      JSON message (WebSocket / HTTP-JSON, queued or not) and `redactFormData`
 *      in both multipart senders. `redactActionData` runs earlier, on the action
 *      element, so `lvt:pending` already carries the sentinel.
 *
 *   2. Incoming (hydrateRedactedTokens): after each DOM patch, real values are
 *      filled back into `[data-lvt-redact]` elements from localStorage — `.value`
 *      for inputs, `textContent` for the <span> the Go `lvt.Redact` helper emits.
 *      Substitution is scoped to the attribute, never a free text scan, so
 *      user-posted content cannot trigger it.
 *
 * Values are namespaced by the page's `data-lvt-id` scope so two LiveTemplate
 * pages in the same origin don't collide.
 */

import { formElements, queryAll } from "./form-methods";

const STORAGE_PREFIX = "lvt-redact";
const NAVIGATE_ACTION = "__navigate__";

export interface RedactOptions {
  /** Storage backend; defaults to window.localStorage. Injectable for tests. */
  storage?: Storage;
  /** Namespace for stored values; defaults to the page's data-lvt-id. */
  scope?: string;
}

/** The sentinel that replaces a redacted value in an outgoing action payload. */
export interface RedactSentinel {
  redacted: true;
  field: string;
}

function storageKey(scope: string, field: string): string {
  return `${STORAGE_PREFIX}:${scope}:${field}`;
}

function resolveDocument(ownerDocument: Document | null | undefined): Document | null {
  return ownerDocument ?? (typeof document !== "undefined" ? document : null);
}

/**
 * Resolve the redaction namespace from the live DOM. Uses the wrapper's
 * `data-lvt-id` so values are scoped per page. Falls back to "lvt-unknown"
 * before the wrapper is wired (no value collides with a real scope).
 */
function resolveScope(ownerDocument: Document | null | undefined): string {
  const wrapper = resolveDocument(ownerDocument)?.querySelector?.("[data-lvt-id]");
  return wrapper?.getAttribute("data-lvt-id") || "lvt-unknown";
}

function getStorage(opts?: RedactOptions): Storage | null {
  if (opts?.storage) return opts.storage;
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    // localStorage can throw (disabled cookies, sandboxed iframe). Treat as
    // absent — redaction degrades to a no-op rather than breaking the app.
    return null;
  }
}

/** Elements that carry a redactable value: <input>, <textarea>, <select>. */
type ValueElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

function hasValue(el: Element): el is ValueElement {
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  );
}

/** These have a label or the server's own value, so the mark on a form does not count for them. */
const BUTTONS = new Set(["submit", "button", "reset", "image"]);

/**
 * Does the value of this element stay in the browser? The mark is on it, or on the form that it
 * belongs to, also through `form="..."`. On a form, the mark counts for each of its fields.
 */
export function isRedacted(el: Element): boolean {
  if (Element.prototype.hasAttribute.call(el, "data-lvt-redact")) return true;
  return hasValue(el) && !BUTTONS.has(el.type) && !!el.form && isMarkedForm(el.form);
}

const isMarkedForm = (el: Element): boolean =>
  el instanceof HTMLFormElement && Element.prototype.hasAttribute.call(el, "data-lvt-redact");

/** The mark on the form counts for this field, and it has none of its own. */
const isOfMarkedForm = (el: Element): boolean => !el.hasAttribute("data-lvt-redact") && isRedacted(el);

/** With the mark only on the form, the browser does not store these: a choice, a value of the server and a password. */
const NOT_KEPT = new Set(["checkbox", "radio", "hidden", "password", "file", "select-multiple"]);

/** Can the browser keep the value, and show it again after an update? */
const isKept = (el: ValueElement): boolean => !isOfMarkedForm(el) || !NOT_KEPT.has(el.type);

/** The redact field of a tagged element; an empty `data-lvt-redact` uses the `name`. */
function redactField(el: Element): string | null {
  return el.getAttribute("data-lvt-redact") || el.getAttribute("name");
}

interface RedactTarget {
  field: string;
  /** The payload key the server sees: the `name`, else the redact field. */
  name: string;
  /** Every payload key that carries this element's value. */
  keys: string[];
}

/**
 * A field with neither a redact field nor a `name` uses `value`, the key event
 * delegation gives it. Because many actions carry a `value` key, only its own
 * action matches it.
 */
function redactTarget(el: ValueElement): RedactTarget {
  const field = redactField(el) ?? "value";
  const name = el.getAttribute("name") || field;
  return { field, name, keys: name === field ? [name] : [name, field] };
}

/**
 * Every payload key that the outgoing redactor replaces with a sentinel: the
 * `name` and the redact field of each redact-tagged value element in `doc`.
 */
export function redactedKeys(doc: Document | null | undefined): Set<string> {
  const keys = new Set<string>();
  resolveDocument(doc)
    ?.querySelectorAll("[data-lvt-redact]")
    .forEach((el) => {
      if (hasValue(el) && redactField(el)) redactTarget(el).keys.forEach((k) => keys.add(k));
    });
  return keys;
}

/**
 * Collect every redact-tagged element at or under `root` — `root` itself when it
 * carries the attribute, plus all descendants, plus the controls a form owns
 * through a `form=` attribute. Used by both the outgoing path (the action
 * element may be the tagged input) and the incoming path (so a tagged root is
 * hydrated, not just its children).
 */
function collectRedactElements(root: Element): Element[] {
  const found = new Set<Element>();
  if (isRedacted(root)) found.add(root);
  queryAll(root, "[data-lvt-redact]").forEach((el) => found.add(el));
  const forms = Array.from(found).filter(isMarkedForm) as HTMLFormElement[];
  if (root instanceof HTMLFormElement && !forms.includes(root)) forms.push(root);
  for (const form of forms) {
    found.delete(form);
    for (const el of Array.from(formElements(form))) if (isRedacted(el)) found.add(el);
  }
  return Array.from(found);
}

type KeyState = "absent" | "raw" | "redacted";

function dataKeyState(data: Record<string, unknown>, key: string): KeyState {
  if (!Object.prototype.hasOwnProperty.call(data, key)) return "absent";
  const value = data[key];
  return typeof value === "object" && value !== null && (value as RedactSentinel).redacted === true
    ? "redacted"
    : "raw";
}

/**
 * Shared outgoing-redaction core. Every redact-tagged value element in the
 * document is matched against the payload by its `name` and by its redact field
 * name; a key that holds a raw value is replaced with the sentinel. Elements at
 * or under `scoped` (the action element) also write the sentinel when their key
 * is absent, so the server learns the field was provided. A key that already
 * holds a sentinel is left alone and its value is not stored again. The sink
 * differs per transport (a JSON payload object vs. a multipart FormData).
 *
 * Redaction is fail-closed: the sentinel is ALWAYS written, regardless of
 * whether persistence is possible. Persistence is the best-effort part — if
 * localStorage is entirely unavailable (disabled / sandboxed iframe) or setItem
 * throws (quota), the raw value is still dropped from the payload so it never
 * reaches the server. The security guarantee (never leak) takes priority over
 * the UX (being able to restore the value later).
 */
function applyOutgoingRedaction(
  scoped: Element | null,
  opts: RedactOptions | undefined,
  keyState: (key: string, field: string) => KeyState,
  sink: (key: string, sentinel: RedactSentinel) => void,
): void {
  const doc = resolveDocument(scoped?.ownerDocument);
  const own = new Set(scoped ? collectRedactElements(scoped) : []);
  const candidates = new Set(own);
  doc?.querySelectorAll("[data-lvt-redact]").forEach((el) => candidates.add(el));
  if (candidates.size === 0) return;

  const storage = getStorage(opts);
  const scope = storage ? (opts?.scope ?? resolveScope(doc)) : null;

  for (const el of candidates) {
    if (!hasValue(el) || (!redactField(el) && !own.has(el))) continue;
    // A field without a name is not in the data of its form.
    if (isOfMarkedForm(el) && !redactField(el) && el !== scoped) continue;
    const { field, name, keys } = redactTarget(el);
    let persisted = !isKept(el);
    for (const key of keys) {
      const state = keyState(key, field);
      if (state === "redacted") continue;
      if (state === "absent" && !(key === name && own.has(el))) continue;

      // Persist best-effort; both branches (no storage, setItem throws) fall
      // through to the sentinel write below — never to leaking the raw value.
      if (!persisted && storage && scope) {
        try {
          storage.setItem(storageKey(scope, field), el.value);
        } catch {
          // Quota exceeded — value not persisted, but still redacted below.
        }
      }
      persisted = true;
      sink(key, { redacted: true, field });
    }
  }
}

/**
 * Persist redacted values to localStorage and replace them in the outgoing
 * JSON action payload with a sentinel. Mutates `data` in place. Used by event
 * delegation on the payload it builds, before `lvt:pending` fires.
 */
export function redactActionData(
  actionElement: Element,
  data: Record<string, unknown>,
  opts?: RedactOptions,
): void {
  applyOutgoingRedaction(
    actionElement,
    opts,
    (key) => dataKeyState(data, key),
    (key, sentinel) => {
      data[key] = sentinel;
    },
  );
}

/**
 * Redact an outgoing JSON message: every `data` key that names a redacted
 * field, by `name` or by field name, gets the sentinel. Returns a copy when
 * anything changes and never changes `message`, so a caller that sends the
 * same object again is not affected. `__navigate__` carries URL query params,
 * not field values, and passes through unchanged.
 */
export function redactOutgoingMessage<T>(message: T, opts?: RedactOptions): T {
  const msg = message as { action?: unknown; data?: unknown } | null;
  if (!msg || typeof msg !== "object" || msg.action === NAVIGATE_ACTION) return message;
  const data = msg.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return message;

  const source = data as Record<string, unknown>;
  let copy: Record<string, unknown> | null = null;
  applyOutgoingRedaction(
    null,
    opts,
    (key) => dataKeyState(copy ?? source, key),
    (key, sentinel) => {
      copy ??= { ...source };
      copy[key] = sentinel;
    },
  );
  return copy ? ({ ...msg, data: copy } as T) : message;
}

/**
 * Redact an outgoing multipart `FormData`: every entry whose key names a
 * redacted field, by `name` or by field name, becomes a JSON-encoded sentinel,
 * and a redacted field that `root` (the submitted form) owns gets one even
 * when FormData left it out. Returns a new FormData when anything changes and
 * never changes `formData`. Used inside both multipart senders (the Tier-1
 * file-upload submit and the proxied upload), which bypass the JSON payload.
 *
 * FormData values are strings, so the sentinel is JSON-encoded; the server
 * recognises a redacted multipart field by parsing the value and finding
 * `redacted:true` (mirroring the object sentinel on the JSON path).
 */
export function redactFormData(
  formData: FormData,
  root: Element | null = null,
  opts?: RedactOptions,
): FormData {
  let copy: FormData | null = null;
  applyOutgoingRedaction(
    root,
    opts,
    (key, field) => {
      const values = (copy ?? formData).getAll(key);
      if (values.length === 0) return "absent";
      const sentinel = JSON.stringify({ redacted: true, field });
      return values.every((v) => v === sentinel) ? "redacted" : "raw";
    },
    (key, sentinel) => {
      if (!copy) {
        copy = new FormData();
        formData.forEach((value, k) => {
          if (typeof value === "string") copy!.append(k, value);
          else copy!.append(k, value, value.name);
        });
      }
      copy.set(key, JSON.stringify(sentinel));
    },
  );
  return copy ?? formData;
}

/**
 * Fill every `[data-lvt-redact]` element from localStorage. Call on the LIVE
 * element after the patch commits. Substitution is scoped to elements carrying
 * the attribute — never a free text scan — so user-posted content can't trigger
 * it. Value elements (input/textarea/select) get `.value`; others (the <span>
 * the Go lvt.Redact helper emits) get `textContent`. Reads are cached per call.
 */
export function hydrateRedactedTokens(root: Element, opts?: RedactOptions): void {
  const storage = getStorage(opts);
  if (!storage) return;
  const scope = opts?.scope ?? resolveScope(root.ownerDocument);

  const cache = new Map<string, string | null>();
  const read = (field: string): string | null => {
    if (cache.has(field)) return cache.get(field)!;
    let v: string | null = null;
    try {
      v = storage.getItem(storageKey(scope, field));
    } catch {
      v = null;
    }
    cache.set(field, v);
    return v;
  };

  // Skip the element the user is currently editing — overwriting .value
  // mid-keystroke would clobber in-progress input (and the stored value may lag
  // what they've typed since the last dispatch).
  const active = root.ownerDocument?.activeElement ?? null;
  for (const el of collectRedactElements(root)) {
    if (el === active) continue;
    const field = redactField(el);
    if (!field) continue;
    const v = read(field);
    if (v === null) continue;
    if (hasValue(el)) {
      if (!isKept(el)) continue;
      // For file inputs, el.value is the fake C:\fakepath string, not file
      // contents — redacting file fields is out of scope for this helper.
      el.value = v;
    } else {
      el.textContent = v;
    }
  }
}
