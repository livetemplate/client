import type { Value } from "../../state/user-edits";
import { LOSSES, type Does, type EditWorld, type Loss, type Values } from "./edit-world";

const TEXTS = ["note", "title"];
/** What a different person or the app writes. Some of them are also what the user types. */
const OTHERS: Record<string, Value[]> = {
  note: ["", "a", "ab", "Z", "Y"],
  title: ["a", "", "Ab", "Z", "Y"],
  done: [true, false],
  color: [null, "red", "blue"],
  tags: [[], ["x"], ["x", "z"]],
  day: ["", "2024-01-01", "2025-02-02"],
};

export function numbers(seed: number) {
  let a = seed * 0x9e3779b1;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const upTo = (n: number) => Math.floor(next() * n);
  return { chance: (p: number) => next() < p, upTo, pick: <T>(from: readonly T[]): T => from[upTo(from.length)] };
}

const add = <T>(to: Map<T, number>, name: T, n = 1) => to.set(name, (to.get(name) ?? 0) + n);

/** A user, a network and a server that do things at random in an EditWorld. */
export class RandomUser {
  readonly done = new Map<string, number>();
  readonly lost = new Map<Loss, number>();

  async run(r: ReturnType<typeof numbers>, w: EditWorld): Promise<void> {
    const { chance, upTo, pick } = r;
    const { http, page } = w.o;
    const ALL = Object.keys(w.first);
    const saved = ALL.filter(() => page || chance(0.5));
    const TICKS = ["done", "color", "tags"].filter((name) => ALL.includes(name));
    const BOXES = page ? [] : ["done", "color"];
    const replied: number[] = [];
    // Some runs have a bad network, because two faults one after the other are rare.
    const bad = chance(0.4);

    /** The values that the server had, for example for an undo. */
    const had: Values[] = [];
    const other = (): Values => {
      const name = pick(ALL);
      return { [name]: had.length && chance(0.4) ? pick(had.slice(-6))[name] : pick(OTHERS[name]) };
    };
    const does = (): Does => ({
      answer: chance(0.25) ? "refused" : !http && chance(0.05) ? "unread" : "accepted",
      store: chance(0.55) ? "asSent" : chance(0.6) ? "clean" : "not",
      sets: chance(0.35) ? other() : undefined,
      reset: chance(0.05) ? [pick(ALL)] : undefined,
      readsNothing: chance(0.1),
    });
    // Change() of an app often stores only some of the fields, always the same. The form saves the others.
    const notStored = ALL.filter(() => chance(0.25));
    const doesAlone = (name: string): Does => {
      const d = does();
      return { ...d, readsNothing: false, store: notStored.includes(name) ? "not" : d.store === "not" ? "asSent" : d.store };
    };
    const typed = (name: string) => {
      if (saved.includes(name) && w.typed[name]) w.waitingSaves.add(name);
    };
    const changed = (text: string) =>
      text && chance(0.35) ? text.slice(0, -1) : text + pick(["a", "b", "A", " "]);

    const user: [string, number, () => void][] = [
      ["types or deletes a letter", 10, () => {
        const name = w.composing ?? (chance(0.7) && TEXTS.includes(w.focus!) ? w.focus! : pick(TEXTS));
        if (w.composing) w.endComposition();
        w.type(name, changed(w.shown[name] as string));
        typed(name);
      }],
      ["composes", 4, () => {
        const name = w.composing ?? pick(TEXTS);
        w.compose(name, changed(w.shown[name] as string));
        typed(name);
      }],
      ["ends a composition", 2, () => w.endComposition()],
      ["changes a tick or a choice", 4, () => {
        if (!TICKS.length) return;
        const name = pick(TICKS);
        w.type(name, pick(OTHERS[name].filter((v) => v !== null && v !== w.shown[name])));
        typed(name);
      }],
      ["clicks a box with lvt-on:click", 2, () => {
        if (!BOXES.length) return;
        const name = pick(BOXES);
        w.clickBox(name, pick(OTHERS[name].filter((v) => v !== null && v !== w.shown[name])), does());
      }],
      ["types a part of a date", 2, () => {
        w.typePart("day", w.part.day ? w.part.day + "1" : "0");
        typed("day");
      }],
      ["types a date", 1, () => {
        w.type("day", pick(["2020-10-10", "2021-11-11", ""]));
        typed("day");
      }],
      ["goes to a different field", 3, () => w.enter(pick([...ALL, undefined]))],
      ["clicks a button", 2, () => void w.click(does(), doesAlone)],
      ["submits", 3, () => void w.submit(page || chance(0.5) ? ALL : [pick(ALL)], does(), pick(["button", "Enter"]), doesAlone)],
    ];
    const network: [string, number, () => void][] = [
      ["an automatic save", 6, () => {
        const [name] = w.waitingSaves;
        if (name) w.autosave(name, doesAlone(name));
      }],
      // The single steps rarely come in this sequence.
      ["the user waits for an automatic save, and then leaves the field", 1.5, () => {
        if (!w.focus || !w.waitingSaves.has(w.focus)) return;
        w.endComposition();
        w.autosave(w.focus, doesAlone(w.focus));
        while (w.toServer.length) w.serve();
        while (w.toClient.length) w.receive();
        w.enter(undefined);
        if (http || chance(0.5)) return;
        w.close(chance(0.5));
        w.connect();
      }],
      ["the server gets a message", 9, () => w.serve()],
      ["the client gets an answer", 9, () => w.receive(http ? upTo(w.toClient.length) : 0, chance(bad ? 0.15 : 0.03))],
      ...(http
        ? ([["a request fails", bad ? 5 : 0.6, () => w.requestFails(chance(0.6))]] as [string, number, () => void][])
        : ([
            ["a push", 3, () => {
              w.push(other(), { reset: chance(0.05) ? [pick(ALL)] : undefined, min: chance(0.3), loads: w.o.drafts });
            }],
            ["a later result", 1, () => {
              for (const [n, s] of w.sent) if (s.ended && s.ended.result !== "lost") replied.push(n);
              if (replied.length && w.connected) w.laterResult(pick(replied), other());
            }],
            ["the socket closes", bad ? 2 : 0.4, () => w.close(chance(0.5))],
            ["the socket opens", 3, () => w.connect()],
            ["a connect fails", page ? 0 : 0.3, () => w.connectFails()],
          ] as [string, number, () => void][])),
    ];
    const all = [...user, ...network];
    const weight = all.reduce((sum, [, k]) => sum + k, 0);
    for (let steps = 30 + upTo(50); steps > 0; steps--) {
      let at = upTo(weight * 10) / 10;
      const [name, , act] = all.find(([, k]) => (at -= k) < 0)!;
      add(this.done, name);
      act();
      if (ALL.some((field) => w.server[field] !== had.at(-1)?.[field])) had.push({ ...w.server });
      if (page) await new Promise((done) => setTimeout(done));
    }
    w.settle();
    for (const [kind, n] of w.losses) add(this.lost, kind, n);
    add(this.done, "an answer that waited until the user left the field", w.waited);
  }

  report(): string {
    return (
      "Texts that went away, and why the plan permits it:\n" +
      LOSSES.map((kind) => `  ${this.lost.get(kind) ?? 0} ${kind}`).join("\n") +
      "\nWhat happened:\n" +
      [...this.done].map(([kind, n]) => `  ${n} ${kind}`).join("\n")
    );
  }
}
