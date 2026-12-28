/**
 * A user, a client and a server with a slow network, all without a page. The client
 * asks state/user-edits.ts what to write. The checks use only the log of this file:
 * what the user typed last, what the server got, accepted and stored, and what the
 * client received. They never read the record of the rule. But `permits` and `checkShows`
 * say again what the plan permits, so a sentence of the plan that is wrong passes here.
 *
 * With `page`, the real client decides, in a page with a real form. The checks are the same.
 */
import type { ActionResult, EndedAction } from "../../state/open-actions";
import * as rule from "../../state/user-edits";
import type { Action, Decision, Field, Update, Value } from "../../state/user-edits";

export type Values = Record<string, Value>;

/** What the server does with an action. */
export interface Does {
  /** With "unread", the server cannot read the message, and gives no reply. */
  answer?: "accepted" | "refused" | "unread";
  store?: "asSent" | "clean" | "not";
  /** Fields that the action changes itself, or that a different person changed before it. */
  sets?: Values;
  reset?: string[];
  /** The app does not look at the fields, for example for a second button of the form. */
  readsNothing?: boolean;
}

/** Why the plan permits that a text of the user goes away. */
export const LOSSES = [
  "answer to a later action",
  "answer to its own save",
  "answer to its own save, which the server refused",
  "replaced after the save",
  "read by the app, and a different person changed it",
  "third value after a reconnect",
  "equal to the server before",
  "refused click on a box",
  "ResetField",
  "typed in part, then left",
  "only a part of the choices is in the message",
] as const;
export type Loss = (typeof LOSSES)[number];

interface Message {
  seq: number;
  n?: number;
  fields: Values;
  does: Does;
}

export interface Answer {
  from: "push" | "connect" | "full" | number;
  /** When the server made it. */
  t: number;
  seq: number;
  values: Values;
  result?: ActionResult;
  reset: string[];
  /** The fields that the app read in the action. */
  read?: string[];
  /** The attribute min of the dates changed too. */
  min?: boolean;
}

interface Typed {
  value: Value;
  part: string;
  t: number;
  /** What the server had when the user began to edit. */
  before: Value;
  since: number;
  /** The first edit since the page last showed the value of the server. */
  apart: number;
  /** The user typed it after an action with ResetField for this field. */
  stays?: boolean;
  /** When the client got the last first tree and kept the text, and when the server made this tree. */
  kept?: { at: number; from: number };
  /**
   * The server made this value of the text that the user saved: the same text, but
   * clean, or something else.
   */
  made?: "clean" | "other";
  /** An update had this text after the user typed it. This is when the server made the update. */
  sentBackAt?: number;
  /** The last text of the user that a first tree had too: the server then had this text. */
  tree?: { value: Value; t: number };
}

interface Sent {
  action: Action;
  by: "automatic" | "click" | "submit";
  t: number;
  fields: Values;
  /** What the client had from the server then. */
  before: Values;
  box?: string;
  does: Does;
  ended?: { result: ActionResult; t: number };
  /** Set if the server accepted it: what it then had. */
  stored?: { values: Values; t: number };
  /**
   * The fields whose text the server has. An accepted submit promises it for all of its
   * fields. Change() of an app can store only some, and then its answer has no error too.
   */
  took?: Set<string>;
  /** The fields for which the client could see it. */
  told: Set<string>;
  /** The client heard that the app read the fields. */
  read?: boolean;
  /** Its answer waited for a new connection, and the client then does not know what the app read. */
  waited?: boolean;
}

/** Why the client looks at a field. */
type Cause =
  | {
      at: "update";
      answer: Answer;
      changed: boolean;
      /** The value of the server after this update. */
      value: Value;
      /** The value of the server before this update. */
      before: Value;
      /** A save of the field was open when the update arrived. */
      wasOpen: boolean;
      /** The last save that the server accepted, as far as the client knows. */
      saved: number | undefined;
      /** The replies that waited for this page. */
      held: readonly EndedAction[];
    }
  | { at: "event" | "leave" };

/** They hold no text that the user is in the middle of. */
const BOXES = new Set(["done", "color"]);

const same = (a: Value | undefined, b: Value | undefined) => JSON.stringify(a) === JSON.stringify(b);
const isAccepted = (s: Sent): boolean => s.ended?.result === "accepted";
/** A message has only one choice. The client saves the first one by itself, and a form sends the last one. */
const sentOf = (v: readonly string[], first: boolean) => (first ? v.slice(0, 1) : v.slice(-1));
const clean = (v: Value): Value => (typeof v === "string" ? v.trim().toLowerCase() : v);

/** The real client and its page. */
export interface EditPage {
  type(name: string, value: Value, part?: string): void;
  compose(name: string, value: string): void;
  endComposition(name: string): void;
  enter(name: string | undefined): void;
  /** The client sends an action by itself. Returns its number. */
  act(by: Sent["by"], names: string[], box?: string): number;
  close(): void;
  connect(): void;
  receive(answer: Answer, fails: boolean): void;
  /** The fields whose lost save the client sent again by itself after the last message. */
  sentAgain(): string[];
  /** The time after the last letter is over, but the date is typed only in part. */
  timeIsOver(name: string): void;
  shows(name: string): { value: Value; part: string };
}

export class EditWorld {
  readonly trace: string[] = [];
  readonly losses = new Map<Loss, number>();
  /** How many answers waited until the user left the field. */
  waited = 0;
  readonly shown: Values;
  readonly part: Record<string, string> = {};
  readonly server: Values;
  /** What the app has in its database. With `drafts`, the text of an automatic save is only in the state. */
  readonly stored: Values;
  focus: string | undefined;
  /** The last text field or select with the focus. */
  private lastField: string | undefined;
  composing: string | undefined;
  connected = true;
  readonly waitingSaves = new Set<string>();
  readonly toServer: Message[] = [];
  readonly toClient: Answer[] = [];
  readonly sent = new Map<number, Sent>();
  typed: Record<string, Typed | undefined> = {};

  private t = 0;
  private last = 0;
  private connectedAt = 0;
  private lastTreeAt = 0;
  private seq = 0;
  private applied = 0;
  private readonly fields: Record<string, Field> = {};
  private readonly queue: Message[] = [];
  private asksFull = false;
  private held: Answer[] = [];
  private heldBefore: EndedAction[] = [];
  private serverThinks: Values;
  private pageUnknown = false;
  private readonly received: Record<string, { value: Value; t: number }> = {};
  private readonly minWaits = new Set<string>();
  private readonly composed: Cause[] = [];
  /** The fields that the user left after the last update. */
  private readonly waits = new Set<string>();
  /** An update came after the user left `lastField`, and the user did nothing since then. */
  private isNear = false;
  /**
   * What the client had when the user began to edit, or after the last save that the user asked
   * for. `isPast`: the client then got something else while the user was not in the field.
   */
  private readonly base: Record<string, { value: Value; isPast: boolean }> = {};
  private readonly lastChange: Record<string, Cause | undefined> = {};

  constructor(
    readonly first: Values,
    readonly o: { http?: boolean; onlyLastChoice?: boolean; reads?: boolean; drafts?: boolean; page?: EditPage } = {}
  ) {
    this.shown = { ...first };
    this.server = { ...first };
    this.stored = { ...first };
    this.serverThinks = { ...first };
    for (const [name, value] of Object.entries(first)) {
      this.fields[name] = rule.newField(value, BOXES.has(name));
      this.received[name] = { value, t: 0 };
    }
  }

  // The user

  type(name: string, value: Value): void {
    this.enter(name);
    if (same(value, this.shown[name]) && !this.part[name]) return;
    this.say(`types ${name}=${JSON.stringify(value)}`);
    this.input(name, value, "");
    this.o.page?.type(name, value);
    this.decided(name, () => rule.userEdits(this.fields[name], value, this.last), { at: "event" });
  }

  typePart(name: string, part: string): void {
    this.enter(name);
    this.say(`types a part of ${name}: ${part}`);
    this.input(name, "", part);
    this.o.page?.type(name, "", part);
    this.decided(name, () => rule.userEdits(this.fields[name], "", this.last, true), { at: "event" });
  }

  compose(name: string, value: string): void {
    this.enter(name);
    if (this.composing !== name) {
      this.composing = name;
      this.decided(name, () => rule.compositionStarts(this.fields[name]), { at: "event" });
    }
    this.say(`composes ${name}=${JSON.stringify(value)}`);
    this.input(name, value, "");
    this.o.page?.compose(name, value);
    this.decided(name, () => rule.userEdits(this.fields[name], value, this.last), { at: "event" });
  }

  endComposition(): void {
    const name = this.composing;
    if (name === undefined) return;
    this.say(`ends the composition in ${name}`);
    this.composing = undefined;
    // The value counts from now on, because the table decides now.
    if (this.composed.some((c) => c.at === "update" && c.changed)) this.received[name].t = ++this.t;
    const typed = this.typed[name]!;
    for (const c of this.composed) if (c.at === "update") this.sendsBack(name, typed, c.answer);
    const causes = this.composed.splice(0);
    this.o.page?.endComposition(name);
    this.decided(name, () => rule.compositionEnds(this.fields[name]), ...causes);
    for (const c of causes) if (c.at === "update" && c.answer.from === "connect") this.tookTree(name, c.value);
  }

  enter(name: string | undefined): void {
    if (this.focus === name) return;
    this.endComposition();
    const left = this.focus;
    this.focus = name;
    if (name && !BOXES.has(name)) this.lastField = name;
    this.isNear = false;
    if (left !== undefined) this.waits.add(left);
    this.say(`goes to ${name ?? "no field"}`);
    this.o.page?.enter(name);
    if (left !== undefined) this.decided(left, () => rule.userLeaves(this.fields[left]), { at: "leave" });
  }

  /** The time after the last letter is over. */
  autosave(name: string, does: Does = {}): number {
    this.waitingSaves.delete(name);
    if (this.part[name]) {
      this.o.page?.timeIsOver(name);
      return 0;
    }
    if (this.o.page) this.connectNow();
    return this.act("automatic", [name], does);
  }

  /** A button that has nothing to do with the fields. */
  click(does: Does = {}, saves: (name: string) => Does = () => ({})): number {
    this.enter(undefined);
    for (const name of [...this.waitingSaves]) this.autosave(name, saves(name));
    return this.act("click", [], does);
  }

  /** With an Enter key, the focus stays. */
  submit(names: string[], does: Does = {}, key: "button" | "Enter" = "Enter", saves: (name: string) => Does = () => ({})): number {
    if (key === "button") this.enter(undefined);
    this.endComposition();
    for (const name of [...this.waitingSaves]) {
      if (names.includes(name)) this.waitingSaves.delete(name);
      else this.autosave(name, saves(name));
    }
    return this.act("submit", names, does);
  }

  /** `lvt-on:click` of a checkbox or a radio button. */
  clickBox(name: string, value: Value, does: Does = {}): number {
    this.enter(name);
    this.input(name, value, "");
    const n = this.act("click", [name], does, name);
    this.decided(name, () => rule.userEdits(this.fields[name], value, this.last), { at: "event" });
    return n;
  }

  // The network and the server

  close(lostState = false): void {
    if (!this.connected) return;
    this.say(`the socket closes${lostState ? ", and the server loses its state" : ""}`);
    this.connected = false;
    this.o.page?.close();
    if (this.o.page) for (const h of this.held) this.resetsNow(h);
    this.toServer.length = 0;
    this.toClient.length = 0;
    if (lostState) Object.assign(this.server, this.o.drafts ? this.stored : this.first);
    const held = new Set(this.held.map((a) => a.from));
    const queued = new Set(this.queue.map((m) => m.n));
    for (const [n, s] of this.sent) if (!s.ended && !held.has(n) && !queued.has(n)) this.lose(n);
  }

  connect(): void {
    if (this.connected) return;
    this.say("the socket opens");
    this.connected = true;
    this.o.page?.connect();
    this.connectedAt = this.t;
    this.serverThinks = { ...this.server };
    this.toClient.push({ from: "connect", t: ++this.t, seq: 0, values: { ...this.server }, reset: [] });
    this.toServer.push(...this.queue.splice(0));
  }

  connectFails(): void {
    if (this.connected) return;
    this.say("a connect fails");
    for (const { n } of this.queue.splice(0)) this.lose(n!);
  }

  /** The server handles the oldest message. */
  serve(): void {
    const m = this.toServer.shift();
    if (!m) return;
    if (m.n === undefined) {
      this.say("the server gets __full__");
      this.serverThinks = { ...this.server };
      this.pageUnknown = false;
      this.toClient.push({ from: "full", t: ++this.t, seq: m.seq, values: { ...this.server }, reset: [] });
      return;
    }
    const { answer = "accepted", sets = {}, reset = [], readsNothing } = m.does;
    const store = readsNothing ? "not" : (m.does.store ?? "asSent");
    this.say(`the server gets ${m.n}: ${JSON.stringify(m.does)}`);
    if (answer === "unread") return;
    Object.assign(this.server, sets);
    Object.assign(this.stored, sets);
    const isAsked = this.sent.get(m.n)!.by !== "automatic";
    if (answer === "accepted") {
      if (store !== "not") {
        for (const [name, v] of Object.entries(m.fields)) this.server[name] = store === "clean" ? clean(v) : v;
        if (isAsked) for (const name of Object.keys(m.fields)) this.stored[name] = this.server[name];
      }
      this.sent.get(m.n)!.stored = { values: { ...this.server }, t: ++this.t };
      const s = this.sent.get(m.n)!;
      const isPromise = store !== "not" || (isAsked && !(this.o.reads && readsNothing));
      s.took = new Set(Object.keys(m.fields).filter((name) => isPromise || same(this.server[name], m.fields[name])));
    }
    this.answer({ from: m.n, t: ++this.t, seq: m.seq, result: answer, reset, read: this.o.reads ? (readsNothing ? [] : Object.keys(m.fields)) : undefined, values: {} });
  }

  /** A change that no action of this browser caused. */
  push(sets: Values, o: { reset?: string[]; min?: boolean; loads?: boolean } = {}): void {
    this.say(`the server pushes ${JSON.stringify(sets)} ${JSON.stringify(o)}`);
    Object.assign(this.stored, sets);
    Object.assign(this.server, o.loads ? this.stored : sets);
    if (this.connected) this.answer({ from: "push", t: ++this.t, seq: 0, values: {}, reset: o.reset ?? [], min: o.min });
  }

  /** A later result of an action that has its reply already. */
  laterResult(n: number, sets: Values): void {
    this.say(`a later result of ${n}: ${JSON.stringify(sets)}`);
    Object.assign(this.server, sets);
    Object.assign(this.stored, sets);
    if (this.connected) this.answer({ from: n, t: ++this.t, seq: 0, values: {}, reset: [] });
  }

  /** The client gets a message. Over HTTP, not always the oldest. */
  receive(at = 0, fails = false): void {
    const [a] = this.toClient.splice(at, 1);
    if (!a) return;
    this.say(`the client gets ${JSON.stringify(a)}${fails ? ", and cannot apply it" : ""}`);
    const isWhole = a.from === "connect" || a.from === "full";
    this.heldBefore = isWhole
      ? this.held.flatMap(({ from, result }) => (typeof from === "number" && result ? { n: from, result } : []))
      : [];
    this.o.page?.receive(a, fails && !isWhole && !this.asksFull);
    if (this.o.page) {
      this.received1(a, isWhole, fails);
      for (const name of this.o.page.sentAgain()) this.sendsAgain(name);
      return;
    }
    if (this.asksFull && !isWhole) {
      this.held.push(a);
    } else if (!isWhole && (fails || (this.o.http && a.seq < this.applied))) {
      this.held.push(a);
      this.askFull();
    } else if (isWhole) {
      const held = this.held.sort((x, y) => x.seq - y.seq);
      this.held = [];
      this.asksFull = false;
      if (a.from === "connect") {
        this.useReply(a, true, held.flatMap((h) => this.ends(h, true)));
      } else {
        this.useReply(a, true);
        for (const h of held) this.useReply(h, h.seq > a.seq);
      }
      if (a.from === "connect") this.lastTreeAt = this.t;
      this.applied = Math.max(this.applied, a.seq, ...held.map((h) => h.seq));
    } else {
      this.useReply(a, true);
      this.applied = Math.max(this.applied, a.seq);
    }
  }

  /** The page took all that the message brought in one step. */
  private received1(a: Answer, isWhole: boolean, fails: boolean): void {
    if (this.asksFull && !isWhole) {
      this.held.push(a);
      return this.nothingChanges();
    }
    if (!isWhole && fails) {
      this.held.push(a);
      this.askFull();
      return this.nothingChanges(true);
    }
    const held = isWhole ? this.held.splice(0) : [];
    this.asksFull = false;
    if (a.from === "connect") {
      this.useReply(a, true, held.flatMap((h) => this.ends(h, true)));
      this.lastTreeAt = this.t;
    } else {
      this.useReply(a, true, undefined, held);
    }
  }

  /** `part`: the page can have a part of the update, in the fields without a text of the user. */
  private nothingChanges(part = false): void {
    for (const name of Object.keys(this.first)) {
      const { value } = this.o.page!.shows(name);
      if (part && !this.typed[name]) {
        this.shown[name] = value;
        this.received[name] = { ...this.received[name], value };
      } else this.decided(name, () => this.fault("no rule"));
    }
  }

  /** Over HTTP: the request does not arrive, or its answer gets lost. */
  requestFails(stored = false): void {
    const answer = this.toClient[0];
    if (!stored && this.toServer[0]?.n !== undefined) {
      this.say(`request ${this.toServer[0].n} fails`);
      this.lose(this.toServer.shift()!.n!);
    } else if (stored && this.toClient.length === 1 && typeof answer.from === "number") {
      this.say(`the answer to ${answer.from} gets lost`);
      this.toClient.length = 0;
      this.pageUnknown = true;
      this.lose(answer.from);
    }
  }

  /** All that is on its way arrives, and the user goes away. */
  settle(): void {
    this.enter(undefined);
    this.endComposition();
    for (const name of [...this.waitingSaves]) this.autosave(name);
    this.connect();
    while (this.toServer.length || this.toClient.length) {
      while (this.toServer.length) this.serve();
      while (this.toClient.length) this.receive();
    }
    if (this.pageUnknown) {
      this.askFull();
      this.serve();
      this.receive();
    }
    for (const name of Object.keys(this.first)) this.checkEnd(name);
  }

  // The client

  /** The page saves by itself only after the first tree. */
  private connectNow(): void {
    this.connect();
    while (this.toClient.some((a) => a.from === "connect")) this.receive();
  }

  private act(by: Sent["by"], names: string[], does: Does, box?: string): number {
    if (this.o.page) this.connect(); // without a socket, the client uses HTTP
    const n = this.notes(by, names, does, box);
    if (by !== "automatic") this.isNear = false;
    if (this.o.page && this.o.page.act(by, names, box) !== n) this.fault("the client counts in a different way");
    for (const name of names) {
      const { [name]: field } = this.fields;
      const { action, fields } = this.sent.get(n)!;
      this.decided(name, () => rule.saveStarts(field, action, fields[name], box === name), { at: "event" });
    }
    return n;
  }

  private sendsAgain(name: string): void {
    const lost = this.saves(name).filter(({ by }) => by === "automatic").pop();
    if (lost?.ended?.result !== "lost") this.fault(`the client saves ${name} again, but no save of it is lost`);
    this.notes("automatic", [name], lost.does);
  }

  /** An action goes out, with what the page shows now. Returns its number. */
  private notes(by: Sent["by"], names: string[], does: Does, box?: string): number {
    const action: Action = { n: ++this.last, automatic: by === "automatic" };
    const fields: Values = {};
    const before = Object.fromEntries(names.map((name) => [name, this.received[name].value]));
    for (const name of names) {
      const v = this.shown[name];
      fields[name] = Array.isArray(v) && this.o.onlyLastChoice ? sentOf(v, by === "automatic" && !!this.o.page) : v;
    }
    this.say(`action ${action.n} (${by}${box ? " on a box" : ""}) ${JSON.stringify(fields)}`);
    this.sent.set(action.n, { action, by, t: ++this.t, fields, before, box, does, told: new Set() });
    const m = { seq: ++this.seq, n: action.n, fields, does };
    (this.connected ? this.toServer : this.queue).push(m);
    return action.n;
  }

  private askFull(): void {
    if (this.asksFull) return;
    this.asksFull = true;
    this.toServer.push({ seq: ++this.seq, fields: {}, does: {} });
  }

  /** The actions that end with this answer, the oldest first. */
  private ends(a: Answer, waited = false): EndedAction[] {
    if (typeof a.from !== "number" || !a.result || this.sent.get(a.from)!.ended) return [];
    const ended: EndedAction[] = [];
    if (!this.o.http) {
      for (const [n, s] of this.sent) {
        if (n < a.from && !s.ended) ended.push({ n, result: "lost" });
      }
    }
    ended.push({ n: a.from, result: a.result });
    this.sent.get(a.from)!.waited = waited;
    if (a.read && a.result === "accepted" && this.sent.get(a.from)!.by === "automatic") this.sent.get(a.from)!.read = true;
    for (const { n, result } of ended) this.sent.get(n)!.ended = { result, t: ++this.t };
    return ended;
  }

  private lose(n: number): void {
    this.sent.get(n)!.ended = { result: "lost", t: ++this.t };
    for (const name of Object.keys(this.first)) {
      this.decided(name, () => rule.saveEnds(this.fields[name], { n, result: "lost" }, this.focus === name), { at: "event" });
    }
  }

  private useReply(a: Answer, withPage: boolean, ended = this.ends(a), held: Answer[] = []): void {
    this.waits.clear();
    // They count after the page, and the client has all of them at once.
    const later = held.flatMap((h) => {
      const isOpen = (name: string) => this.saves(name).some((s) => !s.ended);
      const open = Object.keys(this.first).filter(isOpen);
      this.ends(h);
      return [{ answer: h, open }];
    });
    for (const name of Object.keys(this.first)) {
      const value = withPage ? a.values[name] : undefined;
      const changed = value !== undefined && !same(value, this.received[name].value);
      const typed = this.typed[name];
      const before = this.received[name].value;
      if (changed) {
        this.received[name] = { value, t: ++this.t };
        this.minWaits.add(name);
      }
      if (a.min) this.minWaits.add(name);
      this.tells(name, [...ended, ...held.flatMap((h) => (h.result ? [{ n: h.from as number, result: h.result }] : []))], a.from, changed);
      if (typed) this.sendsBack(name, typed, a);
      const u: Update = {
        from: typeof a.from === "number" ? this.sent.get(a.from)!.action : a.from,
        value: withPage ? this.received[name].value : undefined,
        ended,
        held: a.from === "full" ? this.heldBefore : undefined,
        read: a.read?.includes(name),
        reset: a.reset.includes(name),
        focused: this.focus === name,
        isNear: this.isNear && this.lastField === name,
      };
      if (this.focus === name) {
        if (!this.o.page) this.fields[name] = rule.lookAtPart(this.fields[name], !!this.part[name], this.last).field;
      }
      const wasOpen = this.saves(name).some((s) => !s.ended || (ended.some((e) => e.n === s.action.n) && !(s.ended.result === "accepted" && this.isUnread(name, s))));
      const cause: Cause = { at: "update", answer: a, changed, value: this.received[name].value, before, wasOpen, saved: this.lastKnown(name)?.action.n, held: this.heldBefore };
      if (changed) this.lastChange[name] = cause;
      const after = later.map(({ answer, open }): Cause & { at: "update" } => ({
        ...cause, answer, changed: false, before: this.received[name].value, wasOpen: open.includes(name),
      }));
      this.decided(name, () => rule.update(this.fields[name], u), cause, ...after);
      if (!after.length) this.checkShows(name, cause, typed);
      const { base: { [name]: base } } = this;
      if (base && !this.isThere(name)) base.isPast = !same(this.received[name].value, base.value);
      for (const answer of [a, ...held]) if (answer.reset.includes(name)) this.wasReset(name, answer);
      if (a.from === "connect" && this.composing !== name) this.tookTree(name, this.received[name].value);
    }
    this.isNear = true;
  }

  private isThere(name: string): boolean {
    return this.focus === name || (this.isNear && this.lastField === name);
  }

  /** Possibly the app kept the text only in its state, and now read its database again. */
  private isBase(name: string, value: Value): boolean {
    const { base: { [name]: base } } = this;
    return !!base && !BOXES.has(name) && same(base.value, value) && (!base.isPast || this.isThere(name));
  }

  /** The full page does not come any more, so the names in a reply that waited for it count now. */
  private resetsNow(h: Answer): void {
    const names = h.reset.splice(0);
    if (!h.result) return; // a push that the page never showed is lost, as all pushes without a connection
    for (const name of names) {
      const { value } = this.received[name];
      this.decided(name, () => this.fault("no rule"), { at: "update", answer: { ...h, reset: [name] }, changed: false, value, before: value, wasOpen: false, saved: undefined, held: [] });
      this.wasReset(name, h);
    }
  }

  /** After ctx.ResetField, the field has nothing of the user, except in the answer to a save of it. */
  private wasReset(name: string, { from }: Answer): void {
    const typed = this.typed[name];
    if (!typed) return;
    const action = typeof from === "number" ? this.sent.get(from) : undefined;
    const isGone = !action || (action.t > typed.t && !this.saves(name).some((s) => s === action));
    if (isGone && this.composing !== name) delete this.typed[name];
    else typed.stays = true;
  }

  /** The table decided about a first tree. A text that stays counts as not sent from now on. */
  private tookTree(name: string, value: Value): void {
    const typed = this.typed[name];
    if (!typed) return;
    typed.kept = { at: this.t, from: this.connectedAt };
    if (typed.made === "clean" && !same(typed.value, value)) typed.made = undefined;
  }

  private sendsBack(name: string, typed: Typed, { from, t, values: { [name]: value } }: Answer): void {
    if (value === undefined || !same(value, typed.value)) return;
    typed.sentBackAt = t;
    if (from === "connect") typed.tree = { value, t };
  }

  private answer(a: Answer): void {
    for (const [name, value] of Object.entries(this.server)) {
      if (this.pageUnknown || !same(value, this.serverThinks[name])) a.values[name] = value;
    }
    this.pageUnknown = false;
    this.serverThinks = { ...this.server };
    this.toClient.push(a);
  }

  // The log and the checks

  private say(what: string): void {
    this.trace.push(`${++this.t}. ${what}`);
  }

  private fault(what: string): never {
    throw new Error(`${what}\n${this.trace.join("\n")}`);
  }

  private input(name: string, value: Value, part: string): void {
    const showed = same(this.shown[name], this.received[name].value) && !this.part[name];
    this.shown[name] = value;
    this.part[name] = part;
    const t = ++this.t;
    const typed: Partial<Typed> & Pick<Typed, "before" | "since" | "apart"> = this.typed[name] ?? { before: this.received[name].value, since: t, apart: t };
    const { before, since, kept, tree } = typed;
    if (!this.typed[name]) this.base[name] = { value: before, isPast: false };
    this.typed[name] = { value, part, t, before, since, apart: showed ? t : typed.apart, kept, tree };
  }

  private decided(name: string, decide: () => Decision, ...causes: Cause[]): void {
    const d = this.o.page ? this.seen(name) : decide();
    this.fields[name] = d.field;
    if (this.composing === name) {
      if (d.write !== undefined) this.fault(`${name} changes while the user composes`);
      this.composed.push(...causes.filter((c) => c.at === "update"));
    }
    if (d.write !== undefined) this.wrote(name, d.write, causes);
    if (!d.hold.length && this.minWaits.delete(name) && this.part[name]) {
      this.fault(`a write of an attribute removes the part "${this.part[name]}" of ${name}`);
    }
  }

  /** What the client did in the page. */
  private seen(name: string): Decision {
    const { value, part } = this.o.page!.shows(name);
    const isSame = same(value, this.shown[name]) && part === (this.part[name] ?? "");
    return { field: this.fields[name], write: isSame ? undefined : value, keptBack: false, hold: rule.HELD_WHILE_PART_TYPED };
  }

  private wrote(name: string, value: Value, causes: Cause[]): void {
    this.trace.push(`   the client writes ${name}=${JSON.stringify(value)}`);
    if (same(value, this.shown[name]) && !this.part[name]) this.fault(`${name} shows this value already`);
    // After a composition, one of the updates that waited can write, and a later one can wait again.
    const values = [this.received[name].value, ...causes.map((c) => (c.at === "update" ? c.value : undefined))];
    if (!values.some((v) => same(v, value))) this.fault(`${name} gets an old value of the server`);
    const typed = this.typed[name];
    if (typed) {
      const why = causes.map((c) => this.permits(name, typed, c)).find((x) => x);
      if (!why) this.fault(`the text of the user in ${name} goes away: ${JSON.stringify(typed)}`);
      this.losses.set(why, (this.losses.get(why) ?? 0) + 1);
    }
    if (causes[0]?.at === "leave") this.waited++;
    this.shown[name] = value;
    this.part[name] = "";
    const made = typed && this.madeOf(name, typed, value, causes);
    this.typed[name] = made && { ...typed, value, part: "", made, since: this.t, apart: this.t };
  }

  /** Only the answer to a save can bring what the server has for the text. Anyone else has a text of their own. */
  private madeOf(name: string, typed: Typed, value: Value, causes: Cause[]): Typed["made"] {
    const s = this.lastKnown(name);
    if (!s || typed.part) return undefined;
    if (!typed.made && !same(s.fields[name], typed.value)) return undefined;
    const change = [this.lastChange[name], ...causes]
      .filter((c) => c?.at === "update" && c.changed && same(c.value, value))
      .pop() as (Cause & { at: "update" }) | undefined;
    if (!change) return undefined;
    const { from } = change.answer;
    const isAnswer =
      from === change.saved || this.saves(name).some(({ action: { n }, stored }) => stored && change.held.some((h) => h.n === n));
    if (!isAnswer) return undefined;
    return same(clean(s.fields[name]), value) ? "clean" : "other";
  }

  /** The last save of the field that the server accepted, also if the client does not know it. */
  private lastAccepted(name: string, also: (s: Sent) => boolean = () => true): Sent | undefined {
    return this.saves(name)
      .filter((s) => s.stored && s.took?.has(name) && also(s))
      .sort((a, b) => b.stored!.t - a.stored!.t)[0];
  }

  /** The last one that the client knows. */
  private lastKnown(name: string): Sent | undefined {
    return this.lastAccepted(name, (s) => isAccepted(s) && s.told.has(name));
  }

  /** Why the plan permits that the value of the server replaces this text. */
  private permits(name: string, typed: Typed, cause: Cause): Loss | undefined {
    const got = this.received[name];
    const saved = this.lastAccepted(name);
    const isSaved = [saved, this.lastKnown(name)].some((s) =>
      !!s && (same(s.fields[name], typed.value) || same(s.stored!.values[name], typed.value)) && s.stored!.t > (typed.kept?.from ?? 0));

    const isReset = cause.at === "update" && cause.answer.reset.includes(name);
    // The server sent the text back, and accepted no save with a different text after that.
    const isSince = (t: number) => !saved || same(saved.fields[name], typed.value) || saved.stored!.t < t;
    const isBack = !!typed.sentBackAt && isSince(typed.sentBackAt);
    const { tree } = typed;
    const wasInTree = !!tree && same(tree.value, typed.value) && isSince(tree.t);

    if (cause.at === "leave") {
      if ((isSaved || wasInTree) && !typed.part) return "replaced after the save";
      if (got.t < typed.t) return undefined;
      if (typed.part) return "typed in part, then left";
      cause = this.lastChange[name]!;
    } else if (
      this.focus === name && !isReset &&
      (typed.part || this.isAutomatic(cause))
    ) {
      return undefined;
    }
    // Each end of an action, also of a different field, shows a value that waits.
    if (cause.at === "event" && this.isReadOnly(name, typed)) return "read by the app, and a different person changed it";
    if (cause.at !== "update") return undefined;

    const { before, wasOpen } = cause;
    const { from, result } = cause.answer;
    const action = typeof from === "number" ? this.sent.get(from)! : undefined;
    if (isSaved && !isReset && !typed.made && !(action && name in action.fields) && this.isInHand(name, this.lastKnown(name), cause)) return undefined;
    const startedLater = !!action && action.t > typed.t;
    if (isReset) return !action || startedLater || typed.made ? "ResetField" : undefined;
    if (from === "connect") {
      if (this.isReadOnly(name, typed) && !same(got.value, typed.before)) return "read by the app, and a different person changed it";
      if (typed.made === "other") return "replaced after the save";
      if (same(got.value, typed.before)) return undefined;
      if (typed.made) return "third value after a reconnect";
      if (isSaved) return "third value after a reconnect";
      // The server stored a text that the user changed after it, and the client got no tree with it.
      const isOther = saved && !same(saved.fields[name], typed.value) && (saved.ended?.t ?? Infinity) > this.lastTreeAt;
      if (isOther && saved.ended?.result !== "accepted") return undefined;
      if (isBack || wasInTree) return "third value after a reconnect";
      return same(typed.value, before) ? "equal to the server before" : undefined;
    }
    if (startedLater && action!.box === name && result) return "refused click on a box";
    if (typed.made) return "replaced after the save";
    if ((cause.changed || BOXES.has(name)) && action) {
      const why = this.permitsAnswer(name, typed, action);
      if (why) return why;
    }
    if (typed.part) return undefined;
    if (isSaved || wasInTree) return "replaced after the save";
    if (BOXES.has(name) && this.saves(name).some((s) => s.told.has(name) && same(s.fields[name], typed.value))) return "replaced after the save";
    if (this.isReadOnly(name, typed)) return "read by the app, and a different person changed it";
    return same(typed.value, before) && !wasOpen ? "equal to the server before" : undefined;
  }

  /**
   * After an automatic save, the text is still in the hands of the user: while the user is in
   * the field, or if the server only has an earlier value again.
   */
  private isInHand(name: string, saved: Sent | undefined, { value, before, answer }: Cause & { at: "update" }): boolean {
    const typed = this.typed[name];
    if (saved?.by !== "automatic" || BOXES.has(name) || !typed) return false;
    const since = typed.made ? 0 : typed.since;
    if (saved.t < since) return false;
    const action = typeof answer.from === "number" ? this.sent.get(answer.from)! : undefined;
    const isLater = !!action && action.by !== "automatic" && action.t > typed.t;
    const isEdit = answer.from !== "connect" || !same(typed.value, before);
    if (this.focus === name && !isLater && !typed.made && isEdit) return true;
    if (!typed.made && !same(saved.fields[name], typed.value)) return false;
    return answer.from !== "connect" && !same(value, before) && this.isBase(name, value);
  }

  /**
   * The app read the text in an automatic save, and nobody knows if it stored it. Then the
   * value of a different person can replace it, but not a text that the user saved before
   * in the same edit. A save counts no more if the server refused it or answered a later one.
   */
  private isReadOnly(name: string, typed: Typed): boolean {
    if (this.focus === name && !BOXES.has(name)) return false;
    const saves = this.saves(name).filter((s) => !(s.by !== "automatic" && s.does.readsNothing));
    const last = saves[saves.length - 1];
    if (!last?.read || !same(last.fields[name], typed.value)) return false;
    const answered = saves.map((s) => s.ended?.result === "accepted").lastIndexOf(true);
    const counting = saves.slice(Math.max(answered, 0)).filter((s) => s.t > typed.since && s.ended?.result !== "refused");
    return !counting.some((s) => same(s.fields[name], this.received[name].value));
  }

  private permitsAnswer(name: string, typed: Typed, s: Sent): Loss | undefined {
    if (s.t < typed.t) return undefined;
    if (s.by === "automatic" && s.ended?.result === "refused") return undefined;
    if (same(s.fields[name], typed.value) && !typed.part) {
      return s.ended?.result === "refused"
        ? "answer to its own save, which the server refused"
        : "answer to its own save";
    }
    if (s.by === "automatic") return undefined;
    return name in s.fields && Array.isArray(typed.value)
      ? "only a part of the choices is in the message"
      : "answer to a later action";
  }

  private isAutomatic(cause: Cause): boolean {
    if (cause.at !== "update" || typeof cause.answer.from !== "number") return false;
    return this.sent.get(cause.answer.from)!.by === "automatic";
  }

  /**
   * The page tells of an automatic save if it has its text, or if the answer to it brings
   * a new value. No client can see if the app made this value of the text or got it from
   * a different person. While the page has it, the next save can have made the same value.
   */
  private tells(name: string, ended: readonly EndedAction[], from: Answer["from"], changed: boolean): void {
    for (const { n, result } of ended) {
      const s = this.sent.get(n)!;
      if (result !== "accepted" || !(name in s.fields)) continue;
      const got = this.received[name];
      const isPromise = s.by !== "automatic" && !this.isUnread(name, s);
      if (isPromise || same(got.value, s.fields[name]) || (changed && from === n && !this.isOlder(name, got.value))) {
        s.told.add(name);
        s.took?.add(name);
        if (isPromise && s.t > (this.typed[name]?.since ?? 0)) this.base[name] = { value: got.value, isPast: false };
      }
    }
  }

  /** The user asked for the save, and the reply says that the app did not look at the text. */
  private isUnread(name: string, s: Sent): boolean {
    return s.by !== "automatic" && !!this.o.reads && !!s.does.readsNothing && !s.waited && s.box !== name;
  }

  /** The server had this value before, or it is an older text of the user. */
  private isOlder(name: string, value: Value): boolean {
    const typed = this.typed[name];
    return !!typed && [typed.before, this.base[name].value].some((v) => same(v, value));
  }

  /** The client cannot know if the server has the text of this save. */
  private isDoubtful(name: string, { ended, told }: Sent): boolean {
    return !!ended && ended.result !== "refused" && !told.has(name);
  }

  private saves(name: string): Sent[] {
    return [...this.sent.values()].filter((s) => name in s.fields);
  }

  /** What an update must show at once. */
  private checkShows(name: string, cause: Cause & { at: "update" }, typed: Typed | undefined): void {
    const { answer: a, changed, before, wasOpen } = cause;
    if (this.composing === name || (this.part[name] && this.focus === name)) return;
    const { value } = cause;
    if (same(this.shown[name], value) && !this.part[name]) return;
    const s = typeof a.from === "number" ? this.sent.get(a.from)! : undefined;
    const automatic = this.isAutomatic(cause);
    const later = !!typed && !!s && s.t > typed.t;
    const lost = this.saves(name).some((x) => this.isDoubtful(name, x));
    if (!typed) {
      const waits = this.focus === name && this.isAutomatic(this.lastChange[name]!);
      if (!waits) this.fault(`${name} does not show the value of the server, and the user typed nothing`);
    } else if (later && changed && !automatic && (name in s!.fields || BOXES.has(name) || !this.isBase(name, value)) && !this.isInHand(name, this.lastKnown(name), cause)) {
      this.fault(`${name} does not show the answer to ${a.from}`);
    } else if (later && a.result && s!.box === name) {
      this.fault(`the box ${name} stays as the user clicked it`);
    } else if (a.reset.includes(name) && (!s || later)) {
      this.fault(`${name} does not show the value of the server after ResetField`);
    } else if (a.from === "push" && changed && same(typed.value, before) && !typed.part && !wasOpen && !lost && !this.isInHand(name, this.lastKnown(name), cause)) {
      this.fault(`${name} keeps a text that is the value of the server before`);
    }
  }

  /** At the end, a field differs from the server only for a reason. */
  private checkEnd(name: string): void {
    const got = this.received[name];
    if (!same(got.value, this.server[name])) this.fault(`the test itself is wrong about ${name}`);
    if (same(this.shown[name], got.value) && !this.part[name]) return;
    const typed = this.typed[name];
    if (!typed) this.fault(`${name} differs from the server at the end, and the user typed nothing`);
    if (typed.made || typed.part || typed.stays || got.t <= typed.apart) return;
    // After a first tree, a text that the server does not store stays.
    if (typed.kept && got.t <= typed.kept.at && same(got.value, typed.before)) return;
    const saves = this.saves(name);
    // The server has an older text of the user, or what it had before. The newest one stays.
    if (saves.some((s) => same(s.fields[name], got.value)) || (this.isBase(name, got.value) && (!this.base[name].isPast || this.waits.has(name)))) return;
    // The server possibly has the text of an open, a lost or a doubtful save.
    if (saves.some((s) => !s.ended || (this.isDoubtful(name, s) && !same(s.fields[name], typed.value)))) return;
    // The value of someone else waits for the first update after the user left the field.
    if (this.waits.has(name) && this.lastKnown(name)?.by === "automatic") return;
    const known = saves.filter((s) => s.ended!.result === "accepted" && s.told.has(name) && !this.isUnread(name, s) && s.t > typed.since && s.ended!.t > (typed.kept?.at ?? 0));
    const last = known[known.length - 1];
    if (!last || !same(last.fields[name], typed.value)) return;
    // After a later edit, the value waits for the next reply to a save.
    if (Math.max(got.t, ...saves.filter((s) => s.ended!.result !== "lost").map((s) => s.ended!.t)) < typed.t) return;
    const reply = Math.max(
      ...saves.filter((s) => s.ended!.result !== "lost" && same(s.fields[name], typed.value)).map((s) => s.ended!.t)
    );
    const at = Math.max(got.t, reply);
    if (saves.some((s) => s.t < at && s.ended!.t > at)) return;
    this.fault(`${name} differs from the server at the end, but the server accepted its last save`);
  }
}
