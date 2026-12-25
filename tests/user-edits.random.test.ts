/** @jest-environment node */
import { EditWorld, LOSSES, type Does, type Loss, type Values } from "./helpers/edit-world";
import type { Value } from "../state/user-edits";

const RUNS = 3000;

const TEXTS = ["note", "title"];
const BOXES = ["done", "color"];
const FIRST: Values = { note: "", title: "a", done: false, color: null, tags: [], day: "" };
const ALL = Object.keys(FIRST);
/** What a different person or the app writes. Some of them are also what the user types. */
const OTHERS: Record<string, Value[]> = {
  note: ["", "a", "ab", "Z", "Y"],
  title: ["a", "", "Ab", "Z", "Y"],
  done: [true, false],
  color: [null, "red", "blue"],
  tags: [[], ["x"], ["x", "z"]],
  day: ["", "2024-01-01", "2025-02-02"],
};

function numbers(seed: number) {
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

const done = new Map<string, number>();
const lost = new Map<Loss, number>();
const add = <T>(to: Map<T, number>, name: T, n = 1) => to.set(name, (to.get(name) ?? 0) + n);

function run(seed: number): void {
  const { chance, upTo, pick } = numbers(seed);
  const http = chance(0.25);
  const saved = ALL.filter(() => chance(0.5));
  const w = new EditWorld(FIRST, { http, onlyLastChoice: chance(0.5) });
  const replied: number[] = [];
  // Some runs have a bad network, because two faults one after the other are rare.
  const bad = chance(0.4);

  const other = (): Values => {
    const name = pick(ALL);
    return { [name]: pick(OTHERS[name]) };
  };
  const does = (): Does => ({
    answer: chance(0.25) ? "refused" : !http && chance(0.05) ? "unread" : "accepted",
    store: chance(0.55) ? "asSent" : chance(0.6) ? "clean" : "not",
    sets: chance(0.35) ? other() : undefined,
    reset: chance(0.05) ? [pick(ALL)] : undefined,
  });
  const typed = (name: string) => {
    if (saved.includes(name)) w.waitingSaves.add(name);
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
      const name = pick(["done", "color", "tags"]);
      w.type(name, pick(OTHERS[name].filter((v) => v !== null && v !== w.shown[name])));
      typed(name);
    }],
    ["clicks a box with lvt-on:click", 2, () => {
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
    ["clicks a button", 2, () => void w.click(does(), does())],
    ["submits", 3, () => void w.submit(chance(0.5) ? ALL : [pick(ALL)], does(), pick(["button", "Enter"]), does())],
  ];
  const network: [string, number, () => void][] = [
    ["an automatic save", 6, () => {
      const [name] = w.waitingSaves;
      if (name) w.autosave(name, does());
    }],
    // The single steps rarely come in this sequence.
    ["the user waits for an automatic save, and then leaves the field", 1.5, () => {
      if (!w.focus || !w.waitingSaves.has(w.focus)) return;
      w.endComposition();
      w.autosave(w.focus, does());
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
            w.push(other(), { reset: chance(0.05) ? [pick(ALL)] : undefined, min: chance(0.3) });
          }],
          ["a later result", 1, () => {
            for (const [n, s] of w.sent) if (s.ended && s.ended.result !== "lost") replied.push(n);
            if (replied.length && w.connected) w.laterResult(pick(replied), other());
          }],
          ["the socket closes", bad ? 2 : 0.4, () => w.close(chance(0.5))],
          ["the socket opens", 3, () => w.connect()],
          ["a connect fails", 0.3, () => w.connectFails()],
        ] as [string, number, () => void][])),
  ];
  const all = [...user, ...network];
  const weight = all.reduce((sum, [, k]) => sum + k, 0);
  for (let steps = 30 + upTo(50); steps > 0; steps--) {
    let at = upTo(weight * 10) / 10;
    const [name, , act] = all.find(([, k]) => (at -= k) < 0)!;
    add(done, name);
    act();
  }
  w.settle();
  for (const [kind, n] of w.losses) add(lost, kind, n);
  add(done, "an answer that waited until the user left the field", w.waited);
}

it(`keeps each text of a random user in ${RUNS} runs, except where the plan permits it`, () => {
  for (let seed = 1; seed <= RUNS; seed++) {
    try {
      run(seed);
    } catch (e) {
      throw new Error(`seed ${seed}: ${(e as Error).message}`);
    }
  }
  console.log(
    `${RUNS} runs. Texts that went away, and why the plan permits it:\n` +
      LOSSES.map((kind) => `  ${lost.get(kind) ?? 0} ${kind}`).join("\n") +
      "\nWhat happened:\n" +
      [...done].map(([kind, n]) => `  ${n} ${kind}`).join("\n")
  );
  // Without this, the test could pass because a case never came.
  expect(LOSSES.filter((kind) => !lost.has(kind))).toEqual([]);
});
