/**
 * Action-name comparison for scoped triggers
 * (`lvt-el:{method}:on:{action}:{lifecycle}`, `lvt-fx:{effect}:on:{action}:{lifecycle}`).
 *
 * The action in a scoped trigger is part of an attribute name, and the HTML
 * parser lowercases attribute names: `on:saveDraft:pending` reaches the client
 * as `on:savedraft:pending`. The server routes `saveDraft`, `save_draft` and
 * `save-draft` to one method, so the client treats those spellings, and the
 * lowercased `savedraft`, as the same action.
 */

/** Lowercases an action name and drops `-` and `_`. */
export function normalizeActionName(name: string): string {
  return name.toLowerCase().replace(/[-_]/g, "");
}

/** Reports whether two action names are spellings of the same action. */
export function actionNamesMatch(a: string, b: string): boolean {
  return a === b || normalizeActionName(a) === normalizeActionName(b);
}
