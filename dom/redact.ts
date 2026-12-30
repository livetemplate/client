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
 * Two halves make the round-trip work:
 *
 *   1. Outgoing: before an action payload is sent, the raw value is written to
 *      sessionStorage and replaced with a redact sentinel `{ redacted: true, field }`.
 *      The server learns the field was provided (so it can keep structural state /
 *      validate presence) but never sees the value. The client's senders apply
 *      it, so no caller has to: `redactOutgoingMessage` in `send()` for every
 *      JSON message (WebSocket / HTTP-JSON, queued or not) and `redactFormData`
 *      in both multipart senders. `redactActionData` runs earlier, on the action
 *      element, so `lvt:pending` already carries the sentinel.
 *
 *   2. Incoming (hydrateRedactedTokens): after each DOM patch, real values are
 *      filled back into `[data-lvt-redact]` elements from sessionStorage — `.value`
 *      for inputs, `textContent` for the <span> the Go `lvt.Redact` helper emits.
 *      Substitution is scoped to the attribute, never a free text scan, so
 *      user-posted content cannot trigger it.
 *
 * Values are namespaced by the page's `data-lvt-id` scope so two LiveTemplate
 * pages in the same origin don't collide.
 *
 * A value belongs to one tab and to one session. It goes away with ctx.EndSession: a page
 * that is open hears of the end, and the next page of the tab asks before it shows a value
 * (`redactedSince`).
 */

import { PAGE_ATTRIBUTE, stampedName } from "../transport/page-token";
import { formElements } from "./form-methods";
import { call, documentOf, findAll, getAttribute, hasAttribute, set } from "../utils/read-node";

const STORAGE_PREFIX = "lvt-redact";
/** With the scope: the name and the stamp of the first page that has a value here. */
const SINCE_PREFIX = "lvt-redact-since";
const NAVIGATE_ACTION = "__navigate__";

export interface RedactOptions {
  /** Storage backend; defaults to window.sessionStorage. Injectable for tests. */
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
  const wrapper = wrapperOf(ownerDocument);
  return (wrapper && getAttribute(wrapper, "data-lvt-id")) || "lvt-unknown";
}

function wrapperOf(ownerDocument: Document | null | undefined): Element | null | undefined {
  return resolveDocument(ownerDocument)?.querySelector?.("[data-lvt-id]");
}

/** The page of the first redacted value in this tab, or "" without a value. */
export function redactedSince(): string {
  try {
    return getStorage()?.getItem(`${SINCE_PREFIX}:${resolveScope(null)}`) ?? "";
  } catch {
    return "";
  }
}

/** The session of the values is over. */
export function forgetRedacted(): void {
  const scope = resolveScope(null);
  removeKeys(getStorage(), `${STORAGE_PREFIX}:${scope}:`);
  removeKeys(getStorage(), `${SINCE_PREFIX}:${scope}`);
}

/** Older clients kept the values for all tabs, without an end. */
export function removeOldRedacted(): void {
  try {
    removeKeys(localStorage, `${STORAGE_PREFIX}:`);
  } catch {
    // no storage, see getStorage
  }
}

function removeKeys(storage: Storage | null, prefix: string): void {
  try {
    for (const key of Object.keys(storage ?? {})) if (key.startsWith(prefix)) storage!.removeItem(key);
  } catch {
    // no storage, see getStorage
  }
}

function getStorage(opts?: RedactOptions): Storage | null {
  if (opts?.storage) return opts.storage;
  try {
    return typeof sessionStorage !== "undefined" ? sessionStorage : null;
  } catch {
    // sessionStorage can throw (disabled cookies, sandboxed iframe). Treat as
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

/** The redact field of a tagged element; an empty `data-lvt-redact` uses the `name`. */
function redactField(el: Element): string | null {
  return getAttribute(el, "data-lvt-redact") || getAttribute(el, "name");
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
  if (hasAttribute(root, "data-lvt-redact")) {
    found.add(root);
  }
  findAll(root, "[data-lvt-redact]").forEach((el) => found.add(el));
  if (root instanceof HTMLFormElement) {
    for (const el of Array.from(formElements(root))) {
      if (hasAttribute(el, "data-lvt-redact")) found.add(el);
    }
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
 * sessionStorage is entirely unavailable (disabled / sandboxed iframe) or setItem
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
  const doc = resolveDocument(scoped && documentOf(scoped));
  // Most pages have no such field, and one with many fields asks this for each typed character.
  if ((!scoped || call(scoped, "getRootNode") === doc) && !doc?.querySelector("[data-lvt-redact]")) return;
  const own = new Set(scoped ? collectRedactElements(scoped) : []);
  const candidates = new Set(own);
  doc?.querySelectorAll("[data-lvt-redact]").forEach((el) => candidates.add(el));
  if (candidates.size === 0) return;

  const storage = getStorage(opts);
  const scope = storage ? (opts?.scope ?? resolveScope(doc)) : null;
  const wrapper = wrapperOf(doc);
  const since = stampedName(wrapper && getAttribute(wrapper, PAGE_ATTRIBUTE));

  for (const el of candidates) {
    if (!hasValue(el) || (!redactField(el) && !own.has(el))) continue;
    const { field, name, keys } = redactTarget(el);
    let persisted = false;
    for (const key of keys) {
      const state = keyState(key, field);
      if (state === "redacted") continue;
      if (state === "absent" && !(key === name && own.has(el))) continue;

      // Persist best-effort; both branches (no storage, setItem throws) fall
      // through to the sentinel write below — never to leaking the raw value.
      if (!persisted && storage && scope) {
        try {
          const sinceKey = `${SINCE_PREFIX}:${scope}`;
          if (since && !storage.getItem(sinceKey)) storage.setItem(sinceKey, since);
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
 * Persist redacted values to sessionStorage and replace them in the outgoing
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
 * Fill every `[data-lvt-redact]` element from sessionStorage. Call on the LIVE
 * element after the patch commits. Substitution is scoped to elements carrying
 * the attribute — never a free text scan — so user-posted content can't trigger
 * it. Value elements (input/textarea/select) get `.value`; others (the <span>
 * the Go lvt.Redact helper emits) get `textContent`. Reads are cached per call.
 */
export function hydrateRedactedTokens(root: Element, opts?: RedactOptions): void {
  const storage = getStorage(opts);
  if (!storage) return;
  const scope = opts?.scope ?? resolveScope(documentOf(root));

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
  const active = documentOf(root)?.activeElement ?? null;
  for (const el of collectRedactElements(root)) {
    if (el === active) continue;
    const field = redactField(el);
    if (!field) continue;
    const v = read(field);
    if (v === null) continue;
    if (hasValue(el)) {
      // For file inputs, el.value is the fake C:\fakepath string, not file
      // contents — redacting file fields is out of scope for this helper.
      el.value = v;
    } else {
      set(el, "textContent", v);
    }
  }
}
