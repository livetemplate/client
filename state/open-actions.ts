/**
 * How an action ended. A lost one has no answer, so nobody knows if the server
 * did it.
 */
export type ActionResult = "accepted" | "refused" | "lost";

/** Over a socket, these messages of an upload have no number, because no update answers them. */
export const NO_NUMBER = new Set(["upload_start", "upload_chunk", "cancel_upload"]);

/** An action that waits for its answer. */
export interface OpenAction {
  /** Counts up with each action that starts, also with one that waits in the queue. */
  readonly n: number;
  readonly action?: string;
  /**
   * The queue is for an action that starts while the client connects. "posted" is a request
   * that ended, and its answer comes over the socket.
   */
  readonly over: "queue" | "socket" | "request" | "posted";
  /** The number from setActiveSubmission, if a form waits for the answer. */
  readonly submission?: number;
  /**
   * The element that started the action. Unknown if a page script sent the message,
   * also if it is a copy of a message of the client.
   */
  readonly element?: Element;
  /**
   * The user did not ask for it: a save during the typing, the end of an upload, or
   * the end of a list that came into view.
   */
  readonly automatic?: boolean;
  /** The end of an upload over HTTP. The form of its file can be a request at the same time. */
  readonly upload?: boolean;
  /** The fields as the message has them. A redacted field has no value here. */
  readonly data: Readonly<Record<string, unknown>>;
}

export interface EndedAction {
  n: number;
  result: ActionResult;
  /** The server did the action, but its answer is lost with the socket. */
  withoutAnswer?: boolean;
}

/** The end of an action, with all that is known about it. */
export type ActionEnd = OpenAction & EndedAction;

interface Entry {
  action: OpenAction;
  /** Its reply arrived. The reply can still wait for the full page. */
  answered: boolean;
  /**
   * The highest order of the answers that came in front of this one, or 0. It is Infinity
   * when the page has the answer to a later action.
   */
  overtakenBy: number;
  /** The page has a newer answer. */
  late: boolean;
  /** If it is late, only the full page of the server is right. */
  needsPage?: boolean;
  /** For a posted action: the end of its request says that it worked. */
  worked?: boolean;
}

/** Counts the actions of one client, and knows which of them wait for their answer. */
export class OpenActions {
  private last = 0;
  /** In the sequence of sending. */
  private readonly open = new Map<number, Entry>();
  private numbered = false;
  /** The numbers of the automatic actions that ended, because a later result has only the number. */
  private readonly automatic = new Set<number>();

  /** Called when no save waits any more. */
  private onSaved: (() => void)[] = [];

  /** onEnd gets each end, the oldest action first. The action is then not open any more. */
  constructor(private readonly onEnd: (end: ActionEnd) => void) {}

  /** The number of a new action. */
  next(): number {
    return ++this.last;
  }

  /** The number of the last action that started. An action with a higher one starts after now. */
  get newest(): number {
    return this.last;
  }

  /** The action goes out now, or into the queue. */
  sent(action: OpenAction): void {
    this.open.delete(action.n); // from the queue it goes to the end of the sequence
    this.open.set(action.n, { action, answered: false, overtakenBy: 0, late: false });
  }

  get isIdle(): boolean {
    return this.open.size === 0;
  }

  get(n: number): OpenAction | undefined {
    return this.open.get(n)?.action;
  }

  isOpen(n: number): boolean {
    return this.open.has(n);
  }

  /** Its answer did not arrive. After the answer, the action can still be open, see Entry. */
  waits(n: number): boolean {
    return this.open.get(n)?.answered === false;
  }

  /** Also after the action ended. */
  isAutomatic(n: number): boolean {
    return this.get(n)?.automatic ?? this.automatic.has(n);
  }

  /** Is there a request whose answer can be late? */
  get hasOvertaken(): boolean {
    for (const { overtakenBy, answered } of this.open.values()) if (overtakenBy && !answered) return true;
    return false;
  }

  /** False until the server gives the number of an action back. An older core never does. */
  get hasNumbers(): boolean {
    return this.numbered;
  }

  /**
   * The next page needs the result of a save. A request also ends with this page, and then the
   * server can stop its action. This ends when none of them waits for its answer, and after `ms`
   * at the latest. Undefined if none waits.
   */
  saved(ms: number): Promise<void> | undefined {
    if (!this.isSaving()) return undefined;
    return new Promise((done) => {
      const timer = setTimeout(done, ms);
      this.onSaved.push(() => (clearTimeout(timer), done()));
    });
  }

  private isSaving(): boolean {
    for (const { action, answered } of this.open.values()) {
      if ((action.automatic || action.over === "request") && !action.upload && !answered) return true;
    }
    return false;
  }

  private tellSaved(): void {
    if (this.onSaved.length && !this.isSaving()) this.onSaved.splice(0).forEach((tell) => tell());
  }

  /**
   * Finds the action of a reply that arrives now. An older core gives no number, and
   * then the name decides. The action stays open until `end`.
   *
   * Over HTTP, an answer is late after the answer to a later action: core read the data for
   * it before the later action changed them. It is also late if core made it before one that
   * the page shows, because the network can change the order of two requests. For the end of an
   * upload, only the order of core decides. An older core gives none, and then the answer that
   * arrives last wins. The full page would hide the results of the form and of its file.
   *
   * The answer to a request can also come over the socket. It is then in the sequence of the
   * other messages, and never late.
   */
  answer(n: number | undefined, name: string | undefined, order?: number, overSocket = false): Readonly<Entry> | undefined {
    const entry = n === undefined ? this.oldest(name) : this.open.get(n);
    if (!entry) return undefined;
    if (n !== undefined && entry.action.over !== "request") this.numbered = true;
    entry.answered = true;
    this.tellSaved();
    if (entry.action.over === "request" && !overSocket) {
      let isLater = false;
      for (const other of this.open.values()) {
        if (other === entry) isLater = true;
        if (other.action.over !== "request" || other.answered) continue;
        const isUpload = entry.action.upload || other.action.upload;
        other.overtakenBy = !isUpload && !isLater ? Infinity : Math.max(other.overtakenBy, order ?? 0);
        other.needsPage ||= !isUpload;
      }
      entry.late = (order ?? 0) < entry.overtakenBy;
    }
    return entry;
  }

  /**
   * The actions that end when n ends, the oldest first. The server answers the messages
   * of one socket in their sequence, so an earlier one without an answer gets none any more.
   * It ends nothing: it is for a look before the page changes, and `end` then tells `onEnd`.
   */
  ending(n: number, result: ActionResult): ActionEnd[] {
    const action = this.get(n);
    if (!action) return [];
    return [...(action.over === "socket" ? this.unanswered(n) : []), { ...action, result }];
  }

  end(n: number, result: ActionResult): void {
    this.close(this.ending(n, result));
  }

  /**
   * The server did the action of a request, and its answer comes over the socket. The browser
   * can see the end of the request before or after any message of the socket. So another
   * reply says nothing about this action, and only a closed socket ends it without an answer.
   */
  answerOnSocket(n: number, worked: boolean, isOpen: boolean): void {
    const entry = this.open.get(n);
    if (!entry || entry.answered) return;
    entry.action = { ...entry.action, over: "posted" };
    entry.worked = worked;
    if (!isOpen) this.close([withoutAnswer(entry)]);
  }

  /** The answers to the actions of this socket do not come. The next one can be of an older core. */
  socketClosed(): void {
    this.numbered = false;
    this.close(this.unanswered());
  }

  /** The page took the message from the queue, and sends it or not. */
  forget(n: number): void {
    if (this.get(n)?.over === "queue") this.open.delete(n);
  }

  /** The page went away, and with it the actions that wait. */
  reset(): void {
    this.open.clear();
    this.automatic.clear();
    this.numbered = false;
    this.tellSaved();
  }

  private close(ends: ActionEnd[]): void {
    for (const { n, automatic } of ends) {
      this.open.delete(n);
      if (automatic) this.automatic.add(n);
    }
    this.tellSaved();
    for (const end of ends) this.onEnd(end);
  }

  private oldest(name: string | undefined): Entry | undefined {
    if (name === undefined) return undefined;
    for (const entry of this.open.values()) {
      if (entry.action.over === "socket" && entry.action.action === name && !entry.answered) return entry;
    }
    return undefined;
  }

  private unanswered(before?: number): ActionEnd[] {
    const ends: ActionEnd[] = [];
    for (const entry of this.open.values()) {
      const { action, answered } = entry;
      if (action.n === before) break;
      if (answered) continue;
      if (action.over === "socket" || (action.over === "posted" && before === undefined)) ends.push(withoutAnswer(entry));
    }
    return ends;
  }
}

function withoutAnswer({ action, worked }: Entry): ActionEnd {
  return { ...action, ...(worked ? { result: "accepted", withoutAnswer: true } : { result: "lost" }) };
}
