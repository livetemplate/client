import { contains, isElement, isInPage, moveNode, parentOf } from "../utils/read-node";

/** A script took an element out of `parent`, where it stood between `prev` and `next`. */
interface Move {
  node: Element;
  parent: Element;
  prev: Node | null;
  next: Node | null;
}

/** What scripts moved from one act of the user to the next one. */
interface Act {
  /** Counts up. */
  n: number;
  /** The user dragged, so the moves wait for an action, also over later acts. */
  drag: boolean;
  claimed: boolean;
  moves: Move[];
  /** The elements of `moves`, to find one quickly. */
  moved: Set<Node>;
  /** A script moved more than TOO_MANY, so nothing goes back. */
  forgotten: boolean;
  /** The elements that were new to their place. Their later moves are no moves of a row. */
  fresh: WeakSet<Node>;
}

/** More moves than a drag makes. Such an act is not remembered. */
const TOO_MANY = 10000;
/** So far the pointer goes in a click. */
const CLICK = 4;

let acts = 0;
const newAct = (): Act => ({ n: ++acts, drag: false, claimed: false, moves: [], moved: new Set(), forgotten: false, fresh: new WeakSet() });

/** The node before which an element goes back into its parent. */
function placeOf({ parent, prev, next }: Move, others: Move[]): Node | null {
  // A later move can have taken the neighbor away, and then its neighbor says the place.
  const seen = new Set<Node>();
  let after = next;
  while (after && parentOf(after) !== parent && !seen.has(after)) {
    seen.add(after);
    after = others.find((m) => m.node === after && m.parent === parent)?.next ?? after;
  }
  if (next === null || (after && parentOf(after) === parent)) return after;
  if (prev === null) return parent.firstChild;
  return parentOf(prev) === parent ? prev.nextSibling : null;
}

/**
 * Which elements a script moved for which action, so that they go back if the server
 * refuses it. A move belongs to the action that goes out before the next act of the
 * user. A move of a drag also waits for a later action, if the drag sent none.
 */
export class ScriptMoves {
  private act = newAct();
  /** Drags that no action has yet. */
  private carried: Act[] = [];
  private readonly claims = new Map<number, Act[]>();
  /**
   * The last press of the pointer, until its click. `down`: the button is still down.
   * `pulled`: the pointer went away from the place of the press.
   */
  private press: { x: number; y: number; down: boolean; pulled: boolean } | undefined;
  private keys: EventTarget | null | undefined;
  /** While the client itself moves elements. */
  paused = false;
  private stop: (() => void) | undefined;

  /** `flush` gives this object the changes that nobody read yet. */
  constructor(private readonly flush: () => void) {}

  /** Starts to look for the acts of the user. */
  listen(): void {
    if (this.stop) return;
    const start = (): void => {
      this.flush();
      const { act } = this;
      if (act.drag && !act.claimed && act.moves.length > 0) this.carried.push(act);
      this.act = newAct();
    };
    const on: [string, (e: any) => void][] = [
      ["pointerdown", (e: PointerEvent) => {
        this.press = { x: e.clientX, y: e.clientY, down: true, pulled: false };
        this.keys = undefined;
        start();
      }],
      ["pointermove", (e: PointerEvent) => {
        const { press } = this;
        if (!press) return;
        if (!e.buttons) this.press = undefined;
        else if (Math.abs(e.clientX - press.x) + Math.abs(e.clientY - press.y) > CLICK) press.pulled = true;
      }],
      // What a script moves before the click is a part of the drag, also at the release.
      ["click", () => (this.press = undefined)],
      ["pointerup", () => this.press && (this.press.down = false)],
      ["pointercancel", () => this.press && (this.press.down = false)], // a native drag starts
      ["dragstart", () => (this.act.drag = true)],
      // Several keys on one element are one act, as when arrows move a row.
      ["keydown", (e: KeyboardEvent) => {
        const target = e.composedPath()[0];
        if (this.press?.down || target === this.keys) return;
        this.keys = target;
        start();
      }],
    ];
    for (const [type, listener] of on) window.addEventListener(type, listener, true);
    this.stop = () => {
      for (const [type, listener] of on) window.removeEventListener(type, listener, true);
    };
  }

  /** Another page comes. */
  reset(): void {
    this.stop?.();
    this.stop = undefined;
    this.act = newAct();
    this.carried = [];
    this.claims.clear();
    this.press = this.keys = undefined;
  }

  /** The changes of one observer. `root` is what it watches. */
  note(records: MutationRecord[], root: Element): void {
    if (this.paused) return;
    const { act } = this;
    for (const { type, target, addedNodes, removedNodes, previousSibling, nextSibling } of records) {
      if (type !== "childList" || act.forgotten) continue;
      removedNodes.forEach((node) => {
        // One that is gone did not move.
        if (!isElement(node) || act.fresh.has(node) || !contains(root, node)) return;
        act.moves.push({ node, parent: target as Element, prev: previousSibling, next: nextSibling });
        act.moved.add(node);
        if (this.press?.pulled) act.drag = true;
      });
      addedNodes.forEach((node) => {
        if (isElement(node) && !act.moved.has(node)) act.fresh.add(node);
      });
      if (act.moves.length > TOO_MANY) {
        // A part of them would give an order that nobody made.
        act.forgotten = true;
        act.moves = [];
        act.moved.clear();
      }
    }
  }

  /** The action n goes out. */
  claim(n: number): void {
    this.flush();
    this.act.claimed = true;
    this.claims.set(n, [...this.carried, this.act]);
    this.carried = [];
  }

  /** The server accepted the action n, or nobody knows. What it moved stays. */
  keep(n: number): void {
    // Two actions can have one act, and then the answer to the first one counts.
    for (const act of this.claims.get(n) ?? []) act.moves = [];
    this.claims.delete(n);
  }

  /** The server refused the action n: what a script moved for it goes back. */
  undo(n: number, root: Element): void {
    const its = this.claims.get(n);
    if (!its) return;
    this.claims.delete(n);
    this.flush();
    const moves = its.flatMap((act) => act.moves.splice(0));
    if (moves.length === 0) return;
    const newest = Math.max(...its.map((act) => act.n));
    const later = this.open().filter((act) => act.n > newest);
    // A row that the user moved again belongs to that act, which goes back further now.
    const handed = new Map<Act, Move[]>();
    const left = moves.filter((move) => {
      const next = later.find((act) => act.moves.some((m) => m.node === move.node));
      if (next) handed.set(next, [...(handed.get(next) ?? []), move]);
      return !next;
    });
    for (const [act, older] of handed) act.moves = [...older, ...act.moves];
    const others = this.open().flatMap((act) => act.moves);
    this.paused = true;
    for (const move of left.reverse()) {
      const { node, parent } = move;
      if (!isInPage(parent) || !contains(root, node)) continue;
      const before = placeOf(move, others);
      if (before !== node) moveNode(parent, node, before);
    }
    this.paused = false;
  }

  /** An update gives these children the order of the server, so nothing goes back there. */
  reorders(parent: Element): void {
    for (const act of this.open()) {
      const gone = new Set(act.moves.filter((m) => m.parent === parent || parentOf(m.node) === parent).map((m) => m.node));
      if (gone.size > 0) act.moves = act.moves.filter((m) => !gone.has(m.node));
    }
  }

  /** All acts that can still go back, the oldest first. */
  private open(): Act[] {
    return [...new Set([...[...this.claims.values()].flat(), ...this.carried, this.act])].sort((a, b) => a.n - b.n);
  }
}
