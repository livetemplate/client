import type { Drag } from "../state/patch";
import { call, elementsIn } from "../utils/read-node";

/** A press of the pointer or of a key, and what a script moved of the elements at its place. */
interface Press {
  readonly at: ReadonlySet<EventTarget>;
  /** For each of `at` that a script moved: the list that it left, and the one that it came to. */
  readonly rows: Map<Node, { from: Node; to?: Node }>;
  claimed?: boolean;
}

/** After a touch, the browser makes the click some time after the release. */
const UNTIL_CLICK = 50;

const newPress = (at: EventTarget[] = []): Press => ({ at: new Set(at), rows: new Map() });

const listsOf = ({ rows }: Press): Node[] => Array.from(rows.values()).flatMap(({ from, to }) => (to ? [from, to] : []));

/**
 * Which lists the user dragged in. A row is dragged if a script moves an element that
 * holds the place of the last press. An action that goes out before the next press takes
 * the list that the row left and the one that it came to. If the server refuses it, these
 * lists get the order of the server.
 */
export class ScriptMoves {
  private press = newPress();
  private readonly claims = new Map<number, Press>();
  /** Lists that get the order of the server as soon as no action with one of them is open. */
  private readonly owed = new Set<Node>();
  /** Lists that keep their order for a click, until the user releases the button. */
  private readonly waiting = new Set<Node>();
  private keys: EventTarget | undefined;
  private isDown = false;
  /** The start of a drag of the browser. If the page permits it, the pointer is cancelled while the button is still down. */
  private native: Event | undefined;
  private stop: (() => void) | undefined;
  /** While the client itself moves elements. */
  paused = false;

  /** `flush` gives this object the changes that nobody read yet. */
  constructor(
    private readonly flush: () => void,
    private readonly restore: (lists: Set<Node>) => void
  ) {}

  /** Starts to look for the presses of the user. */
  listen(): void {
    if (this.stop) return;
    const start = (e: Event): void => {
      this.flush();
      this.press = newPress(e.composedPath());
      this.settle();
    };
    const release = (): void => {
      this.isDown = false;
      if (this.waiting.size > 0) setTimeout(() => this.isDown || this.sortWaiting(), UNTIL_CLICK);
    };
    const on: [string, (e: Event) => void][] = [
      ["pointerdown", (e) => {
        // A menu of the browser can take the release of the right button.
        this.isDown = (e as PointerEvent).button === 0;
        this.native = undefined;
        this.keys = undefined;
        start(e);
      }],
      // Several keys on one element are one press, as when arrows move a row.
      ["keydown", (e) => {
        const target = e.composedPath()[0];
        if (this.isDown || target === this.keys) return;
        this.keys = target;
        start(e);
      }],
      ["pointerup", release],
      // The list of a <select> is a window of its own, and it can take the release.
      ["pointermove", (e) => {
        if (this.isDown && ((e as PointerEvent).buttons & 1) === 0) release();
      }],
      ["pointercancel", () => (this.native && !this.native.defaultPrevented) || release()],
      ["dragstart", (e) => {
        this.native = e;
        // An update can take the row out of the page, and then the window does not hear of the end.
        if (e.target) call(e.target, "addEventListener", "dragend", release, { once: true });
      }],
      ["dragend", release],
      ["drop", release],
    ];
    for (const [type, listener] of on) window.addEventListener(type, listener, true);
    this.stop = () => {
      for (const [type, listener] of on) window.removeEventListener(type, listener, true);
    };
  }

  /** Another page comes. */
  reset(): void {
    this.stop?.();
    this.stop = this.keys = undefined;
    this.press = newPress();
    this.isDown = false;
    this.claims.clear();
    this.owed.clear();
    this.waiting.clear();
  }

  note(records: MutationRecord[]): void {
    const { at, rows } = this.press;
    if (this.paused || at.size === 0) return;
    for (const record of records) {
      if (record.type !== "childList") continue;
      const { target } = record;
      // The parent of an element of the press is one of them too, so a row first leaves such a
      // list. The lists of nodes are slow to read, and a sort makes thousands of records.
      if (at.has(target)) {
        const removed = record.removedNodes;
        for (let i = 0; i < removed.length; i++) {
          const n = removed[i];
          if (at.has(n) && !rows.has(n)) rows.set(n, { from: target });
        }
      }
      if (rows.size === 0) continue;
      const added = record.addedNodes;
      for (let i = 0; i < added.length; i++) {
        const row = rows.get(added[i]);
        if (row) row.to = target;
      }
    }
  }

  /** What an update leaves as the user has it, while the pointer is down. */
  held(): Drag | undefined {
    this.flush();
    if (!this.isDown) return undefined;
    const { at, rows } = this.press;
    const dragged = listsOf(this.press);
    const lists = new Set([...dragged, ...this.waiting]);
    return {
      rows: new Set(rows.keys()),
      lists,
      owe: () => dragged.forEach((list) => this.owed.add(list)),
      keepsOrder: (list) => {
        if (!elementsIn(list).some((el) => at.has(el))) return false;
        lists.add(list);
        this.waiting.add(list);
        return true;
      },
    };
  }

  private sortWaiting(): void {
    for (const list of this.waiting) this.owed.add(list);
    this.waiting.clear();
    this.settle();
  }

  /** The action n goes out. */
  claim(n: number): void {
    this.flush();
    this.press.claimed = true;
    this.claims.set(n, this.press);
  }

  /** The action n has its end. `settle` then gives the lists of a refused one the order of the server. */
  end(n: number, refused: boolean): void {
    this.flush();
    const press = this.claims.get(n);
    this.claims.delete(n);
    if (refused && press) for (const list of listsOf(press)) this.owed.add(list);
  }

  settle(): void {
    if (this.owed.size === 0) return;
    const busy = [...this.claims.values()];
    // Its action can still come.
    if (!this.press.claimed) busy.push(this.press);
    if (busy.some((press) => listsOf(press).some((list) => this.owed.has(list)))) return;
    const lists = new Set(this.owed);
    this.owed.clear();
    this.restore(lists);
  }
}
