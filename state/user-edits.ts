import type { EndedAction } from "./open-actions";

/**
 * What a field shows: a text, a tick, the choice of a radio group or a select (null
 * for none), or the choices of a select with more than one, in the sequence of the page.
 */
export type Value = string | boolean | null | readonly string[];

/** These attributes stay as they are while a date is typed only in part. A write of one removes that part. */
export const HELD_WHILE_PART_TYPED: readonly string[] = ["value", "min", "max", "step"];

/** An action whose answer or later result an update is. */
export interface Action {
  /** Counts up with each action that starts. */
  n: number;
  /**
   * The user did not ask for it, for example a save during the typing or the end of an
   * upload. It counts only for the text that it sent, and never as a later action for a
   * different field. Its answer does not write in the field with the focus.
   */
  automatic: boolean;
}

/** What an update says about one field. */
export interface Update {
  /**
   * "connect" is the first tree of a new connection, and "full" the answer to
   * `__full__`. An answer over HTTP has its action, also if its tree is full.
   */
  from: "push" | "connect" | "full" | Action;
  /** Left out if the update does not have the field. */
  value?: Value;
  /**
   * The actions that end with this update. A later result of an action ends none. For
   * the first tree, these are the replies that waited for the full page.
   */
  ended?: readonly EndedAction[];
  /** For the full page: the replies that waited for it. Their actions end after it. */
  held?: readonly EndedAction[];
  /**
   * Whether the app read the value of this field in the action that this update answers.
   * Left out if core does not say it. An older one never does.
   */
  read?: boolean;
  /** The app asked for the value of the server with `ctx.ResetField`. */
  reset?: boolean;
  /** The field has the focus. */
  focused?: boolean;
  /**
   * The user left it, was in no other text field or select since then, and did nothing since
   * the last update. The released client gave the focus back to such a field.
   */
  isNear?: boolean;
  /**
   * The browser gives no caret and no marked text of this field, for example of a number.
   * So a write that the user did not ask for would put the next letter in the wrong place.
   */
  noCaret?: boolean;
}

/** After so many saves without a proof, the oldest go. */
const MOST_LOST = 8;

interface Save {
  n: number;
  value: Value;
  automatic?: boolean;
  /** What the server had when it started. */
  before?: Value;
}

/** An edit goes when the client writes a value that is different from the text of the user. */
interface Edit {
  /** The value of the server from before the first edit. */
  before: Value;
  /**
   * The same, or what the server had after the last save that the user asked for. If the
   * server has it again, the app possibly kept the text only in its state.
   */
  base: Value;
  /** An update had something else than `base` when the user was not in the field. If `base` comes after it, someone wrote it. */
  isPast?: boolean;
  /** The last action that started before the first edit. A save up to it had the text of an earlier edit. */
  first: number;
  /** The last action that started before the last input. */
  after: number;
  /** The last save whose text the server has, or the text that a first tree sent back. */
  accepted?: Save;
  /**
   * The last automatic save that the app read, if the server does not have its text. A
   * value from anyone else can replace the text, but not while the user is in the field.
   * After a refused save it counts as lost, because the user needs the text to correct the error.
   */
  read?: Save;
  /** The last automatic save that the app refused. It possibly stored the text, and a later page then has it. */
  refused?: Save;
  /** A different person changed the value of the server after the last input of the user. */
  overtaken?: boolean;
  /** The server sent the text of the user back. */
  sentBack: boolean;
  /** The server has this text for the one that the user saved. Only the next first tree reads it as an edit. */
  made?: boolean;
}

/** One control, or one radio group. The functions below never change it. */
export interface Field {
  readonly shown: Value;
  /** The last value that the server sent. The user sees it only if the field shows it too. */
  readonly server: Value;
  /**
   * The answer to a save of this field brought `server`, so it can be what the server
   * has for the saved text. A value from anyone else never takes the place of this text.
   */
  readonly fromSave: boolean;
  /** A checkbox or a radio group. It has no text that the user is in the middle of. */
  readonly isBox?: boolean;
  readonly edit?: Edit;
  /** The saves without an answer yet. */
  readonly open: readonly Save[];
  /** The saves that got no answer or a doubtful one, up to the next first tree. The server possibly has their text. */
  readonly lost: readonly Save[];
  /** Set while the value of the server is kept back: until a save ends, or until the user leaves the field. */
  readonly kept?: "save" | "leave";
  /** A date, a time or a number that is typed only in part. */
  readonly part: boolean;
  /** The click on this checkbox or radio button that started an action. */
  readonly clicked?: number;
  /** The value of the server is from a different person, or from an action without this field. */
  readonly isForeign?: boolean;
  /** The value of the server is a text that the user sent and then changed. */
  readonly isOlder?: boolean;
  /** The template never writes the tick or the choice, so its value says nothing about it. */
  readonly isUnknown?: boolean;
  /** The updates that arrived while the user composes a character. */
  readonly waiting?: readonly Update[];
}

export interface Decision {
  field: Field;
  /** The value to write in the page. Left out if the page stays as it is. */
  write?: Value;
  /** The value of the server waits. */
  keptBack: boolean;
  /** The attributes that keep their old value in the page. */
  hold: readonly string[];
}

export function sameValue(a: Value, b: Value): boolean {
  if (!Array.isArray(a) || !Array.isArray(b)) return a === b;
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * A field as the server rendered it. If the user typed before the script was loaded,
 * the caller then calls `userEdits` with what the field shows.
 */
export function newField(server: Value, isBox = false): Field {
  return { shown: server, server, fromSave: false, isBox, open: [], lost: [], part: false };
}

/**
 * The user changed the field. `after` is the number of the last action that started.
 * The browser sends no event for a date that is typed only in part, so the caller
 * looks at the key events, and passes `part`.
 */
export function userEdits(field: Field, value: Value, after: number, part = false): Decision {
  // A browser sends input and change after a click that already counted.
  if (!part && !field.part && sameValue(value, field.shown)) return stay(field);
  const { before, base, isPast, first, accepted, read, refused }: Partial<Edit> & Pick<Edit, "before" | "base" | "first"> = field.edit ?? { before: field.server, base: field.server, first: after };
  return stay({
    ...field,
    shown: value,
    edit: { before, base, isPast, first, after, accepted, read, refused, sentBack: false },
    kept: field.kept && "save",
    part,
    clicked: undefined,
  });
}

/** Before an update, the caller looks if the field with the focus is typed only in part. */
export function lookAtPart(field: Field, part: boolean, after: number): Decision {
  if (part === field.part) return stay(field);
  return part ? userEdits(field, field.shown, after, true) : stay({ ...field, part });
}

/**
 * An action starts, and its message has this field. `value` is what the message has. If
 * the input or change event of the field itself started the action, it is what the field
 * shows, because a checkbox sends `on` for a tick and for no tick. `clicked` says that
 * `lvt-on:click` of this checkbox or radio button started it.
 */
export function saveStarts(field: Field, action: Action, value: Value, clicked = false): Decision {
  const f = clicked ? userEdits(field, value, action.n - 1).field : field;
  return stay({
    ...f,
    open: [...f.open, { n: action.n, value, automatic: action.automatic, before: f.server }],
    clicked: clicked ? action.n : f.clicked,
  });
}

/**
 * The page shows something that the user did not make now, for example a script gave the
 * text a format, or the form had a reset. An edit stays, with this value.
 */
export function pageShows(field: Field, value: Value): Decision {
  if (sameValue(value, field.shown)) return stay(field);
  const { edit, waiting } = field;
  if (sameValue(value, field.server) && !waiting) return stay(write(field).field);
  return stay(edit ? { ...userEdits(field, value, edit.after).field, part: false } : { ...field, shown: value });
}

/** The server marked the option that was the first choice of the browser. The user sees the same option. */
export function firstChoiceIs(field: Field, value: Value): Field {
  if (field.shown !== null || value === null) return field;
  const name = (v: Value | undefined): Value | undefined => (v === null ? value : v);
  const named = (save: Save): Save => ({ ...save, value: name(save.value)!, before: name(save.before) });
  const { edit, open, lost } = field;
  return {
    ...field,
    shown: value,
    open: open.map(named),
    lost: lost.map(named),
    edit: edit && {
      ...edit,
      base: name(edit.base)!,
      accepted: edit.accepted && named(edit.accepted),
      read: edit.read && named(edit.read),
      refused: edit.refused && named(edit.refused),
    },
  };
}

/** Nothing of the user is in it, so the attributes of the element say the same. */
export function isIdle({ edit, open, lost, kept, part, waiting, clicked }: Field): boolean {
  return !edit && !open.length && !lost.length && !kept && !part && !waiting && clicked === undefined;
}

/** An action ended without an update, for example because the socket closed. */
export function saveEnds(field: Field, ended: EndedAction, focused?: boolean): Decision {
  return update(field, { from: "push", ended: [ended], focused });
}

export function compositionStarts(field: Field): Decision {
  return stay({ ...field, waiting: field.waiting ?? [] });
}

/**
 * Whether the text of a lost save can go out again. Not if a different person changed the
 * value after it: the old text would replace the new one, and nobody would see it.
 */
export function canRepeat({ edit, server, shown }: Field): boolean {
  return !!edit && !edit.overtaken && !sameValue(server, shown);
}

/** A later action of the user has the field too, for example the submit after a save of the draft. */
export function isInLaterAction({ open, lost }: Field, n: number): boolean {
  return [...open, ...lost].some((s) => s.n > n && !s.automatic);
}

/** The table decides now about the updates that waited, with the text of now. */
export function compositionEnds({ waiting = [], ...field }: Field): Decision {
  const now = waiting.reduce<Field>((f, u) => update(f, u).field, field);
  return sameValue(now.shown, field.shown) ? stay(now) : { ...stay(now), write: now.shown };
}

/**
 * The focus went to a different element or to none. A `blur` that comes from the
 * window, the tab or a locked `<fieldset>` is not this.
 */
export function userLeaves(field: Field): Decision {
  return field.kept === "leave" ? write(field) : stay(field);
}

/**
 * Who has the last word on a field: the text of the user, or the value that the server
 * sends now. Three values say it. If the server sends the text of the user, it has it. If
 * it sends what it had before, nobody wrote something new, so the text of the user stays.
 * Any other value is from someone else, or the app made it of the text. The numbers are
 * the rows of the table in core, docs/plans/update-flow/details/m4b.md.
 */
export function update(field: Field, u: Update, say?: (rule: string) => void): Decision {
  if (field.waiting) {
    say?.("h3");
    return stay({ ...field, waiting: [...field.waiting, u] });
  }

  const isThere = !!u.focused || !!u.isNear;
  const f = passBase(takeValue(endSaves(field, u), u), u, isThere);
  const changed = !sameValue(f.server, field.server);
  /** The user went back to the text of the server, and the app possibly stored a different one that it refused. */
  const isBack = !!f.edit && !!f.edit.refused && !sameValue(f.edit.refused.value, f.shown);
  const isEdit =
    f.edit && !f.edit.made &&
    (f.part || field.open.some((s) => !isUnread(field, s, u)) || hasOther(f, f.lost) || !sameValue(f.shown, field.server) || isBack);
  const accepted = isAccepted(f);
  /** The user can go on with the text at any moment. */
  const hasBase = !f.isBox && !!field.edit && sameValue(field.edit.base, f.server);
  const isBase = hasBase && !field.edit!.isPast;
  const isIn = !f.isBox && (!!u.focused || (!!u.isNear && hasBase));

  const action = typeof u.from === "object" ? u.from : undefined;
  const isReply = u.ended?.some((e) => e.n === action?.n && e.result !== "lost");
  const isRefused = !!u.ended?.some((e) => e.n === action?.n && e.result === "refused");
  const isSaveReply = isReply && field.open.some((s) => s.n === action?.n);
  const save = [...field.open, f.edit?.accepted].find((s) => s && s.n === action?.n);
  const sentText = !f.part && !!save && sameValue(save.value, f.shown);
  const waits = !!u.focused && (action ? action.automatic : !!u.noCaret);
  const writeUnlessItWaits = () => (waits ? keep(f, "leave") : write(f));

  // The names of `say` are the rules of list h in core's inspect/stages.json.
  if (u.reset) {
    say?.("h4");
    if (!action || !f.edit || f.edit.made || f.edit.after < action.n) {
      const written = write(f);
      return save ? written : { ...written, field: { ...written.field, edit: undefined } };
    }
    return changed ? keep(f, "save") : stay(f);
  }

  // After an automatic save, the text is still in the hands of the user.
  const isDraft = accepted && !!f.edit?.accepted?.automatic;
  /** The server has the text, or the app had it, so the value of someone else is newer. */
  const canGo = isDraft || !accepted ? (isDraft || isRead(f)) && !isIn : true;
  /** Not an update, but the end of an action that got lost. */
  const isLoss = u.from === "push" && !!u.ended?.length;

  // 1
  if (u.from === "connect") {
    say?.("h5");
    // The value waits already, and nothing is new.
    if (isDraft && !changed && f.kept === "save" && !f.open.length && !f.lost.length) return stay(f);
    const isKnown = accepted || (!f.part && (!!f.edit?.sentBack || (sameValue(f.shown, field.server) && !isBack)));
    const d = firstTree(f, isKnown ? !isDraft || !isIn : isRead(f) && !isIn, changed, !isOld(field.edit, f.server));
    return waits && d.write !== undefined ? keep({ ...f, lost: [] }, "leave") : d;
  }
  if (f.part && u.focused) {
    say?.("h3");
    return changed ? keep(f, "leave") : stay(f);
  }
  // 2
  if (isReply && f.clicked === action?.n) {
    say?.("h6");
    if (isRefused || changed || !f.isUnknown) return write(f);
    return stay({ ...f, clicked: undefined });
  }
  // 3
  if (!changed) {
    const shows = f.kept === "save" && !f.open.length && canGo && (isSaveReply || !accepted || (isDraft && !isLoss));
    say?.(shows ? "h7" : "h8");
    return shows ? writeUnlessItWaits() : stay(f);
  }
  // 4. The app possibly kept the text only in its state. The text stays, but the next different value shows.
  // Not for the answer to a save that the app read: there, the app decided it.
  if (isDraft && isBase && !(isSaveReply && u.read !== false)) {
    say?.("h11");
    return stay({ ...f, kept: undefined });
  }
  // 5 and 6. The answer to a refused automatic save decides nothing. Over HTTP it can bring an older text of the user.
  // The answer to a refused Save shows what the app made of it, but not an older text of the user.
  const decides = action?.automatic ? sentText && !isRefused : save ? !(isRefused && f.isOlder) : !(isBase || (hasBase && isThere));
  const isLater = !!action && !!f.edit && action.n > f.edit.after && decides;
  if (isLater || !(isEdit || (isDraft && isIn && !f.edit!.made))) {
    say?.(isLater ? "h10" : f.edit ? "h12" : "h9");
    return writeUnlessItWaits();
  }
  // 7 and 8
  const waitsOnServer = f.open.length > 0 || !canGo;
  say?.(waitsOnServer ? "h11" : "h12");
  return waitsOnServer ? keep(f, "save") : writeUnlessItWaits();
}

/**
 * Did the update bring a value that this page did not send, for example of a different person or a
 * different record? It must run before `update`. The answer to a save of this field is not other:
 * the server can clean the text up. For the event code (events/act.ts :: isOther).
 */
export function isOther({ server, open, lost, edit }: Field, { from, value }: Update): boolean {
  if (value === undefined || sameValue(value, server)) return false;
  const saves = [...open, ...lost, edit?.accepted, edit?.read, edit?.refused];
  return !saves.some((s) => s && (sameValue(s.value, value) || (typeof from === "object" && s.n === from.n)));
}

/** Notes if the page went on from `base`, as the released client did with the attribute. */
function passBase(f: Field, { value }: Update, isThere: boolean): Field {
  if (!f.edit || value === undefined || isThere) return f;
  return { ...f, edit: { ...f.edit, isPast: !sameValue(f.server, f.edit.base) } };
}

/** `u` can bring a new value of the server. The saves that end with it have ended already. */
function takeValue(f: Field, { from, value, ended, held }: Update): Field {
  if (value === undefined || sameValue(value, f.server)) return f;
  const saved = f.edit?.accepted?.n;
  const fromSave =
    from === "full"
      ? !!held?.some((e) => e.result === "accepted" && f.open.some((s) => s.n === e.n && (!s.automatic || sameValue(s.value, value))))
      : from === "connect"
        ? !!ended?.some((e) => e.n === saved && e.result === "accepted")
        : from !== "push" && from.n === saved;
  const saves = [...f.lost, ...f.open, f.edit?.accepted, f.edit?.read, f.edit?.refused];
  const isText = saves.some((s) => s && sameValue(s.value, value));
  const isOwn = fromSave || isText || isOld(f.edit, value) || saves.some((s) => s?.before !== undefined && sameValue(s.before, value));
  const edit = f.edit && { ...f.edit, overtaken: f.edit.overtaken || !isOwn };
  return { ...f, edit, server: value, isForeign: !isOwn, isOlder: isText && !sameValue(value, f.shown), fromSave };
}

function isOld(edit: Edit | undefined, value: Value): boolean {
  return !!edit && (sameValue(edit.before, value) || sameValue(edit.base, value));
}

/** The app read the text that the field shows, and a different person then changed the value. */
function isRead(f: Field): boolean {
  const save = f.edit?.read;
  if (f.part || !f.isForeign || !save || !sameValue(save.value, f.shown)) return false;
  return save.n > (f.edit!.accepted?.n ?? 0) && !hasLater(f, save);
}

/** Nobody knows yet, or ever, what the server did with a later save. */
function hasLater({ open, lost }: Field, save: Save): boolean {
  return [...lost, ...open].some((s) => s.n > save.n);
}

/** The server has the text of the user, and no later save, lost or read, has a different one. */
function isAccepted(f: Field): boolean {
  const { accepted: save, read } = f.edit ?? {};
  if (f.part || !save || !sameValue(save.value, f.shown)) return false;
  return !hasOther(f, read ? [...f.lost, read] : f.lost);
}

/**
 * `known` says that the server had the text of the user before the connection stopped, and
 * `isNew` that it did not have the value of the tree before.
 */
function firstTree(f: Field, known: boolean, changed: boolean, isNew: boolean): Decision {
  const next = { ...f, lost: [], kept: undefined };
  const { edit } = f;
  if (!edit) return write(next);
  if (!f.part && sameValue(f.server, f.shown)) {
    // The server has this text, and not one that it accepted before: it possibly stored a lost save.
    const n = Math.max(edit.accepted?.n ?? 0, ...f.lost.map((s) => s.n));
    return write({ ...next, edit: { ...edit, accepted: { n, value: f.shown } } });
  }
  const sure = edit.made || !hasOther(f, [...f.lost, ...f.open]);
  if (known && sure && isNew) return write(next);
  // From now on, the text counts as not sent, because the server does not have it.
  const isStateLost = changed && !isNew;
  const read = !isStateLost && edit.read && !hasLater(f, edit.read) ? edit.read : undefined;
  return stay({
    ...next,
    edit: { ...edit, accepted: undefined, read, sentBack: false, made: false },
    kept: isNew ? "save" : undefined,
  });
}

/**
 * One of these saves has a text that the user changed after it, and the server possibly
 * stored it. Its value must not bring the old text back.
 */
function hasOther(f: Field, saves: readonly Save[]): boolean {
  return saves.some((s) => s.n > (f.edit?.accepted?.n ?? 0) && !sameValue(s.value, f.shown));
}

function endSaves(field: Field, u: Update): Field {
  let { open, lost, edit } = field;
  for (const { n, result } of u.ended ?? []) {
    let save = open.find((s) => s.n === n);
    if (!save) continue;
    open = open.filter((s) => s.n !== n);
    const isTaken = result === "accepted" && (n === field.clicked || hasTaken(field, save, u));
    if (isUnread(field, save, u)) {
      if (!sameValue(u.value ?? field.server, save.value)) continue;
      save = { ...save, automatic: true }; // the server has the text, but this action did not store it
    }
    if (result === "refused" && edit?.read) {
      lost = newestOf([edit.read, ...lost]);
      edit = { ...edit, read: undefined };
    }
    if (!isTaken && result === "accepted" && u.read && edit && n > edit.first) {
      edit = { ...edit, read: save };
      lost = lost.filter((s) => s.n > n);
    } else if (!isTaken && result !== "refused") lost = newestOf([...lost, save]);
    if (result === "refused" && save.automatic && edit) edit = { ...edit, refused: save };
    // Over HTTP, the answers can come in a different sequence.
    if (isTaken && edit && n > (edit.accepted?.n ?? 0)) {
      const isNew = n > edit.first;
      edit = {
        ...edit,
        accepted: isNew ? save : undefined,
        refused: undefined,
        sentBack: edit.sentBack && sameValue(save.value, field.shown),
        ...(isNew && !save.automatic && { base: u.value ?? field.server, isPast: false }),
      };
      lost = lost.filter((s) => s.n > n);
    }
  }
  return { ...field, open, lost, edit };
}

/** With many saves of a long text, only the last ones count, and the last one with a different text. */
function newestOf(saves: readonly Save[]): readonly Save[] {
  if (saves.length <= MOST_LOST) return saves;
  const newest = saves[saves.length - 1];
  const last = saves.slice(1 - MOST_LOST);
  const other = [...saves].reverse().find((s) => !sameValue(s.value, newest.value));
  return !other || last.includes(other) ? last : [other, ...last];
}

/**
 * If the user asked for the save, an answer without an error is a promise, but not for a
 * field that the app did not read. For an automatic save it is none, because Change() can
 * check a text and leave it out. The server has the text if the page gets this text, or if
 * the answer brings a value that nobody had before: the app made it of the text.
 */
function hasTaken({ server, edit }: Field, save: Save, { from, read, value = server }: Update): boolean {
  if (sameValue(value, save.value)) return true;
  if (!save.automatic) return true;
  const isAnswer = typeof from === "object" && from.n === save.n;
  return isAnswer && !sameValue(value, server) && !isOld(edit, value);
}

/** The user asked for the save, but the app did not look at the text, for example for a second button of the form. */
function isUnread(field: Field, save: Save, u: Update): boolean {
  if (save.automatic || save.n === field.clicked || u.read !== false) return false;
  return !!u.ended?.some((e) => e.n === save.n && e.result === "accepted");
}

function stay(field: Field): Decision {
  return { field, keptBack: !!field.kept, hold: field.part ? HELD_WHILE_PART_TYPED : [] };
}

function keep(f: Field, until: "save" | "leave"): Decision {
  if (!f.part && sameValue(f.server, f.shown)) return write(f);
  // An older text of the user never takes the place of a newer one.
  return stay({ ...f, kept: f.isOlder && f.edit && !f.edit.made ? undefined : until });
}

function write(f: Field): Decision {
  const { edit, server } = f;
  if (!f.part && sameValue(server, f.shown)) {
    return stay({ ...f, kept: undefined, edit: edit && { ...edit, sentBack: true } });
  }
  const save = f.fromSave && (edit?.made || isAccepted(f)) ? edit?.accepted : undefined;
  const next: Field = {
    ...f,
    shown: server,
    // After a lost state, the page then shows this value as the text of the user.
    edit: edit && save && { ...edit, accepted: { ...save, value: server }, sentBack: true, made: true },
    lost: [], // the text that they could replace is gone
    kept: undefined,
    part: false,
    clicked: undefined,
  };
  return { ...stay(next), write: server };
}
