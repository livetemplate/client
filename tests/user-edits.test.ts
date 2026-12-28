/** @jest-environment node */
import { EditWorld } from "./helpers/edit-world";
import * as rule from "../state/user-edits";
import type { EndedAction } from "../state/open-actions";
import type { Action, Decision, Field, Update, Value } from "../state/user-edits";

const click = (n: number): Action => ({ n, automatic: false });
const automatic = (n: number): Action => ({ n, automatic: true });
const reply = (action: Action, value?: Value, result: "accepted" | "refused" = "accepted"): Update => ({
  from: action,
  value,
  ended: [{ n: action.n, result }],
});
const push = (value: Value): Update => ({ from: "push", value });

/** Does the steps one after the other, and returns the last decision. */
function after(server: Value, ...steps: ((f: Field) => Decision)[]): Decision {
  return steps.reduce<Decision>(({ field }, step) => step(field), { field: rule.newField(server), keptBack: false, hold: [] });
}
const edits = (value: Value, last = 0) => (f: Field) => rule.userEdits(f, value, last);
const saves = (action: Action, value: Value) => (f: Field) => rule.saveStarts(f, action, value);
const gets = (u: Update) => (f: Field) => rule.update(f, u);

describe.each<[string, Value, Value, Value]>([
  ["a text", "old", "mine", "theirs"],
  ["a tick", false, true, false],
  ["a radio group without a choice", null, "red", "blue"],
  ["a select", "a", "b", "c"],
  ["a select with more than one choice", ["a"], ["a", "b"], []],
])("the table, for %s", (_, old, mine, theirs) => {
  // A tick has two values, so a third one is only possible for the others.
  const hasThird = typeof old !== "boolean";
  const isSaved = [edits(mine), saves(click(1), mine), gets(reply(click(1), mine))];

  it("1: an accepted text stays if the first tree has the value from before the edit", () => {
    const d = after(old, ...isSaved, gets({ from: "connect", value: old }));
    expect(d.write).toBeUndefined();
    expect(d.field.shown).toEqual(mine);
  });

  it("1: a text that the server did not accept stays, and a new value is kept back", () => {
    const d = after(old, edits(mine), saves(click(1), mine), (f) => rule.saveEnds(f, { n: 1, result: "lost" }),
      gets({ from: "connect", value: theirs }));
    expect(d).toMatchObject({ keptBack: hasThird, field: { shown: mine } });
    expect(d.write).toBeUndefined();
  });

  if (hasThird) {
    it("1: a third value replaces an accepted text", () => {
      expect(after(old, ...isSaved, gets({ from: "connect", value: theirs })).write).toEqual(theirs);
    });

    it("4: the second push with the same value writes nothing", () => {
      const d = after(old, edits(mine), gets(push(theirs)), gets(push(theirs)));
      expect(d.write).toBeUndefined();
      expect(d.keptBack).toBe(true);
    });
  }

  it("3: writes the value that it kept back when the server accepted the text", () => {
    const other = hasThird ? theirs : old;
    const steps = [edits(mine), saves(click(1), mine), gets(push(other)), gets(reply(click(1)))];
    expect(after(hasThird ? old : null, ...steps).write).toEqual(other);
  });

  it("3: a refused save writes nothing", () => {
    const d = after(old, edits(mine), saves(click(1), mine), gets(push(theirs)), gets(reply(click(1), undefined, "refused")));
    expect(d.write).toBeUndefined();
    expect(d.field.shown).toEqual(mine);
  });

  it("4: a value that did not change writes nothing", () => {
    expect(after(old, edits(mine), saves(click(1), mine), gets(reply(click(1), old))).write).toBeUndefined();
  });

  it("5: writes a changed value if there is no edit", () => {
    expect(after(old, gets(push(mine))).write).toEqual(mine);
    expect(after(mine, gets(push(mine))).write).toBeUndefined();
  });

  it("6: the answer to an action that started after the edit writes", () => {
    const start = hasThird ? old : null;
    expect(after(start, edits(mine), gets(reply(click(1), theirs))).write).toEqual(theirs);
    expect(after(start, edits(mine), gets({ from: click(1), value: theirs })).write).toEqual(theirs);
  });

  it("7: the answer to an action that started before the edit does not write", () => {
    const d = after(hasThird ? old : null, edits(mine, 1), gets(reply(click(1), theirs)));
    expect(d.write).toBeUndefined();
    expect(d.keptBack).toBe(true);
  });

  it("8: a push replaces a text that the server accepted", () => {
    expect(after(old, ...isSaved, gets(push(old))).write).toEqual(old);
    // The app did not store it, so the page still shows the text of the user.
    const d = after(hasThird ? old : null, edits(mine), saves(click(1), mine), gets(reply(click(1))), gets(push(theirs)));
    expect(d.write).toEqual(theirs);
  });
});

describe("2: lvt-on:click of a checkbox or a radio button", () => {
  const clicks = (n: number, value: Value) => (f: Field) => rule.saveStarts(f, click(n), value, true);

  it("shows the value of the server, also if it did not change", () => {
    expect(after(false, clicks(1, true), edits(true, 1), gets(reply(click(1), undefined, "refused"))).write).toBe(false);
    expect(after(null, clicks(1, "red"), edits("red", 1), gets(reply(click(1)))).write).toBeNull();
  });

  it("leaves the tick if the template never writes one, but not after a refusal", () => {
    const isUnknown = (f: Field): Decision => ({ field: { ...f, isUnknown: true }, keptBack: false, hold: [] });
    expect(after(false, clicks(1, true), isUnknown, gets(reply(click(1)))).write).toBeUndefined();
    expect(after(false, clicks(1, true), isUnknown, gets(reply(click(1), undefined, "refused"))).write).toBe(false);
  });

  it("writes nothing for a lost action, a later edit or a later result", () => {
    expect(after(false, clicks(1, true), (f) => rule.saveEnds(f, { n: 1, result: "lost" })).write).toBeUndefined();
    expect(after("a", clicks(1, "b"), edits("c", 1), gets(reply(click(1)))).write).toBeUndefined();
    expect(after(false, clicks(1, true), gets({ from: click(1) })).write).toBeUndefined();
  });
});

describe("ctx.ResetField", () => {
  it("shows the value of the server, also if it did not change", () => {
    expect(after("", edits("mine"), gets({ from: "push", reset: true })).write).toBe("");
    expect(after("", edits("mine"), gets({ ...reply(click(1)), reset: true })).write).toBe("");
  });

  it("removes an edit that is equal to the value of the server, also while a save is open", () => {
    const d = after("a", edits("b"), edits("a"), saves(click(1), "a"), gets({ from: "push", reset: true }), gets(push("Z")));
    expect(d.write).toBe("Z");
  });

  it("leaves a text that the user typed after the action", () => {
    const d = after("", edits("mine", 1), gets({ ...reply(click(1), "new"), reset: true }));
    expect(d.write).toBeUndefined();
    expect(d.keptBack).toBe(true);
  });

  it("removes a date that is typed in part, and waits for a composition", () => {
    const part = after("", (f) => rule.userEdits(f, "", 0, true), gets({ from: "push", reset: true, focused: true }));
    expect(part).toMatchObject({ write: "", hold: [] });
    const composing = after("", rule.compositionStarts, edits("か"), gets({ from: "push", reset: true }));
    expect(composing.write).toBeUndefined();
    expect(rule.compositionEnds(composing.field).write).toBe("");
  });
});

describe("a date that is typed in part", () => {
  const typesPart = (f: Field) => rule.userEdits(f, "", 0, true);

  it("keeps its attributes and its value until it is complete", () => {
    const d = after("", typesPart, gets({ from: "push", value: "2024-01-01", focused: true }));
    expect(d).toMatchObject({ keptBack: true, hold: ["value", "min", "max", "step"] });
    expect(d.write).toBeUndefined();
    expect(edits("2025-01-01")(d.field)).toMatchObject({ keptBack: true, hold: [], field: { shown: "2025-01-01" } });
  });

  it("gets the value when the user leaves it, but not if the user typed after the value came", () => {
    const came = after("", typesPart, gets({ from: "push", value: "2024-01-01", focused: true }));
    expect(rule.userLeaves(came.field)).toMatchObject({ write: "2024-01-01", hold: [] });
    const later = rule.userLeaves(typesPart(came.field).field);
    expect(later.write).toBeUndefined();
    expect(later.hold).not.toEqual([]);
  });

  it("is found before an update, because the browser sends no event for it", () => {
    const d = after("", (f) => rule.lookAtPart(f, true, 0), gets({ from: "push", value: "2024-01-01", focused: true }));
    expect(d.write).toBeUndefined();
    expect(rule.lookAtPart(d.field, false, 0).hold).toEqual([]);
  });

  it("never counts as sent", () => {
    const d = after("", typesPart, saves(click(1), ""), gets(reply(click(1))), gets(push("2024-01-01")));
    expect(d.write).toBeUndefined();
  });
});

describe("a lost save of a text that the user changed after it", () => {
  const isLost = (n: number) => (f: Field) => rule.saveEnds(f, { n, result: "lost" });
  const full = gets({ from: "full", value: "ab" });

  it("does not bring the old text back, if the text is the value of the server", () => {
    expect(after("a", edits("ab"), saves(click(1), "ab"), isLost(1), edits("a", 1), full).write).toBeUndefined();
  });

  it("does not bring the old text back, if the server accepted the text before", () => {
    const d = after("", edits("a"), saves(click(1), "a"), gets(reply(click(1), "a")),
      edits("ab", 1), saves(click(2), "ab"), isLost(2), edits("a", 2), full);
    expect(d.write).toBeUndefined();
    const saved = [saves(click(3), "a"), gets(reply(click(3), "a")), gets(push("Z"))];
    expect(saved.reduce((f, step) => step(f.field), d).write).toBe("Z");
  });
});

describe("a value of a different person never takes the place of the text of the user", () => {
  const tree = (value: Value) => gets({ from: "connect", value });
  const isSaved = [edits("a"), saves(click(1), "a"), gets(reply(click(1)))];
  const clicksRed = (f: Field) => rule.saveStarts(f, click(1), "red", true);

  it.each<[string, Value, ((f: Field) => Decision)[]]>([
    ["row 1", "", [...isSaved, tree("Z")]],
    ["row 2", null, [clicksRed, gets(push("Z")), gets(reply(click(1)))]],
    ["row 3", "", [edits("a"), saves(click(1), "a"), gets(push("Z")), gets(reply(click(1)))]],
    ["row 3, from the answer to an earlier action", "", [
      edits("a", 1), saves(click(2), "a"), gets(reply(click(1), "Z")), gets(reply(click(2))),
    ]],
    ["row 3, from the full page", "", [
      edits("a"), saves(click(1), "a"), gets({ from: "full", value: "Z", held: [] }), gets(reply(click(1))),
    ]],
    ["row 8", "", [...isSaved, gets(push("Z"))]],
  ])("%s: after a lost state, the field shows the server again", (_, first, steps) => {
    const d = after(first, ...steps);
    expect(d.write).toBe("Z");
    expect(rule.update(d.field, { from: "connect", value: first }).write).toBe(first);
    expect(rule.update(d.field, push("Y")).write).toBe("Y");
  });

  it("but the answer to the save does, also with ctx.ResetField", () => {
    const d = after("", edits("ABC"), saves(click(1), "ABC"), gets({ ...reply(click(1), "abc"), reset: true }), tree(""));
    expect(d.field.shown).toBe("abc");
  });
});

describe("an automatic save, for which the user did not ask", () => {
  const isSaved = [edits("mine"), saves(automatic(1), "mine")];

  it("without an error is no promise: a text that Change() does not store stays", () => {
    const d = after("old", ...isSaved, gets(reply(automatic(1))), gets(push("theirs")));
    expect(d).toMatchObject({ keptBack: true, field: { shown: "mine" } });
    expect(after("old", ...isSaved, gets(reply(automatic(1))), gets({ from: "connect", value: "theirs" })).write).toBeUndefined();
  });

  it("counts if the page has the text, or if its answer brings a new value", () => {
    expect(after("old", ...isSaved, gets(reply(automatic(1), "mine")), gets(push("theirs"))).write).toBe("theirs");
    expect(after("old", ...isSaved, gets(push("mine")), gets(reply(automatic(1))), gets(push("theirs"))).write).toBe("theirs");
    expect(after("old", ...isSaved, gets(reply(automatic(1), "Mine")), gets(push("theirs"))).write).toBe("theirs");
  });

  it("does not count because Change() stored the text before: it can check each text", () => {
    // The field takes only numbers: "12" is stored, and "12,50" is not.
    const steps = [edits("12"), saves(automatic(1), "12"), edits("12,50", 1), gets({ ...reply(automatic(1), "12"), read: true, focused: true }),
      saves(automatic(2), "12,50"), gets({ ...reply(automatic(2)), read: true, focused: true })];
    const d = after("", ...steps, rule.userLeaves);
    expect(d.write).toBeUndefined();
    expect(rule.update(d.field, { from: "push" }).write).toBeUndefined();
    expect(rule.update(d.field, { from: "connect", value: "12" }).write).toBeUndefined();
    expect(rule.update(d.field, push("theirs")).write).toBe("theirs");
  });

  it("does not count because a submit stored the text before", () => {
    const steps = [edits("mine"), saves(click(1), "mine"), gets(reply(click(1), "Mine")), edits("mine too", 1)];
    const d = after("old", ...steps, saves(automatic(2), "mine too"), gets(reply(automatic(2))), gets(push("theirs")));
    expect(d).toMatchObject({ keptBack: true, field: { shown: "mine too" } });
  });

  it("without an error can have replaced a text that the server accepted before", () => {
    const steps = [edits("a"), saves(click(1), "a"), gets(reply(click(1), "a")), edits("ab", 1), saves(automatic(2), "ab")];
    const d = after("", ...steps, gets(reply(automatic(2))), edits("a", 2), gets(push("ab")));
    expect(d).toMatchObject({ keptBack: false, field: { shown: "a" } }); // an older text of the user does not wait
  });
});

describe("three values say who has the last word", () => {
  // The app keeps the text of Change() in its state, and a push loads the record again.
  const isIn = { focused: true };
  const stored = (n: number, value: Value): Update => ({ ...reply(automatic(n), value), read: true, ...isIn });
  const typed = [edits("a my"), saves(automatic(1), "a my"), gets(stored(1, "a my"))];
  const isStored = [edits("mine"), saves(click(1), "mine"), gets({ ...reply(click(1), "mine"), read: true })];

  it.each([["in the field", isIn], ["after the user left it", {}]])("the value from before again leaves the text, %s", (_, where) => {
    expect(after("a", ...typed, gets({ ...push("a"), ...where })).write).toBeUndefined();
    expect(after("a", ...typed, gets({ ...reply(click(2), "a"), read: false, ...where })).write).toBeUndefined(); // a button for something else
  });

  it("but not each value from in between: a click that goes back to an earlier text shows", () => {
    const steps = [...typed, edits("a my draft", 1), saves(automatic(2), "a my draft"), gets(stored(2, "a my draft"))];
    expect(after("a", ...steps, gets({ ...reply(click(3), "a my"), read: false })).write).toBe("a my");
  });

  it("the value from before again shows if the page had something else after the user left the field", () => {
    const isLeft = [...typed, gets(push("a my"))]; // an update that brings something else
    expect(after("a", ...isLeft, gets({ ...reply(click(2), "a"), read: false })).write).toBe("a");
    expect(after("a", ...isLeft, gets(push("a"))).write).toBe("a");
    expect(after("a", ...isLeft, gets({ ...push("a"), isNear: true })).write).toBeUndefined();
    // The answer to the save came between the click and its answer.
    const steps = [edits("a my"), saves(automatic(1), "a my"), gets({ ...reply(automatic(1), "a my"), read: true })];
    expect(after("a", ...steps, gets({ ...reply(click(2), "a"), read: false, isNear: true })).write).toBeUndefined();
  });

  it("a third value waits until the user left the field", () => {
    const d = after("a", ...typed, gets({ ...push("theirs"), ...isIn }));
    expect(d).toMatchObject({ field: { shown: "a my" }, keptBack: true });
    expect(rule.update(d.field, { from: "push" }).write).toBe("theirs");
  });

  it("after a save that the user asked for, each new value shows", () => {
    expect(after("a", ...isStored, gets(push("a"))).write).toBe("a");
    expect(after("a", ...isStored, gets({ ...push("theirs"), focused: true })).write).toBe("theirs");
  });

  it("a button whose action does not read the field saves nothing", () => {
    const more = (value?: Value): Update => ({ ...reply(click(2), value), read: false });
    expect(after("a", edits("mine", 1), saves(click(2), "mine"), gets(more()), gets(push("theirs"))).write).toBeUndefined();
    expect(after("a", ...typed, saves(click(2), "a my"), gets(more()), gets({ ...push("theirs"), ...isIn })).write).toBeUndefined();
  });

  it("a text from before the edit, and then a different one: the text counts as saved, so the last one shows", () => {
    const focused = { focused: true };
    const steps = [edits("ab"), saves(automatic(1), "ab"), gets({ ...stored(1, "ab"), ...focused }), edits("abc", 1), saves(automatic(2), "abc"), gets({ ...stored(2, "abc"), ...focused })];
    const d = after("a", ...steps, gets({ ...push("a"), ...focused }), gets({ ...push("ab"), ...focused }));
    expect(d.write).toBeUndefined();
    expect(rule.update(d.field, { from: "push" }).write).toBe("ab");
  });

  it("a value that waits for the user to leave the field still waits after a new connection, and then shows", () => {
    const focused = { focused: true };
    const steps = [edits("mine"), saves(automatic(1), "mine"), gets({ ...stored(1, "mine"), ...focused }), gets({ ...push("theirs"), ...focused })];
    const d = after("a", ...steps, gets({ from: "connect", value: "theirs", ...focused }));
    expect(d.write).toBeUndefined();
    expect(rule.update(d.field, { from: "push" }).write).toBe("theirs");
  });

  it("the app stores a text and refuses it, the user takes it back, and a push brings it: the user keeps the last word", () => {
    const refusedAutomatic = { from: automatic(1), ended: [{ n: 1, result: "refused" as const }], focused: true };
    const d = after("r2", edits("r1"), saves(automatic(1), "r1"), edits("r2", 1), gets(refusedAutomatic));
    for (const from of ["push", "connect"] as const) {
      const next = rule.update(d.field, { from, value: "r1", focused: true });
      expect(next.write).toBeUndefined();
      expect(next.field.shown).toBe("r2");
    }
  });

  it("the app stores a text and refuses it, and then refuses the Save of a newer one: the newer one stays", () => {
    const refused = (n: number, value?: Value): Update => reply({ n, automatic: n === 1 }, value, "refused");
    const d = after("r2", edits("r3"), saves(automatic(1), "r3"), edits("r2", 1), saves({ n: 2, automatic: false }, "r2"), gets(refused(1)), gets(refused(2, "r3")));
    expect(d.write).toBeUndefined();
    expect(d.field.shown).toBe("r2");
  });

  it("a push always wins against a tick that an automatic save stored", () => {
    const tick = rule.newField(false, true);
    const steps = [edits(true), saves(automatic(1), true), gets(stored(1, true)), gets({ ...push(false), focused: true })];
    expect(steps.reduce<Decision>(({ field }, step) => step(field), { field: tick, keptBack: false, hold: [] }).write).toBe(false);
  });

  it("the value from before stays out while the user is in the field, and shows then, if the page had something else", () => {
    const focused = { focused: true };
    const steps = [edits("doing"), saves(automatic(1), "doing"), gets(stored(1, "doing")), gets(push("doing")), edits("done", 1), saves(automatic(2), "done")];
    const isBack = [...steps, gets({ ...stored(2, "done"), ...focused }), gets({ ...push("open"), ...focused })];
    expect(after("open", ...isBack).write).toBeUndefined();
    expect(after("open", ...isBack, gets({ from: "push" })).write).toBe("open");
    // The app possibly kept only the first text in its state.
    expect(after("open", ...steps.slice(0, 2), gets({ ...stored(1, "doing"), ...focused }), gets({ ...push("open"), ...focused }), gets({ from: "push" })).write).toBeUndefined();
  });
});

describe("an automatic save whose field the app read", () => {
  /** Core names the fields that Change() read. It can have refused, cleaned or stored the text. */
  const read = (n: number, value?: Value): Update => ({ ...reply(automatic(n), value), read: true });
  const isSaved = [edits("bad"), saves(automatic(1), "bad"), gets(read(1))];

  it("lets the change of a different person in as soon as the user is not in the field", () => {
    expect(after("ok", ...isSaved, gets({ ...push("theirs"), focused: true })).write).toBeUndefined();
    expect(after("ok", ...isSaved, gets(push("theirs"))).write).toBe("theirs");
    // The value came while the user was in the field. The next update shows it.
    expect(after("ok", ...isSaved, gets({ ...push("theirs"), focused: true }), gets({ from: "push" })).write).toBe("theirs");
  });

  it("a refused save does not bring an older text back when the user leaves the field", () => {
    // Over HTTP, the server renders the page with the state from before the action.
    const refused = (n: number, value?: Value): Update => ({ ...reply(automatic(n), value, "refused"), read: true, focused: true });
    const steps = [edits("aq"), saves(automatic(1), "aq"), edits("aqr", 1), saves(automatic(2), "aqr"), gets(refused(1)), gets(refused(2, "aq"))];
    const d = after("", ...steps, rule.userLeaves);
    expect(d.write).toBeUndefined();
    expect(d.field.shown).toBe("aqr");
  });

  it("writes nothing itself, so a refused text stays for the user", () => {
    expect(after("ok", ...isSaved).write).toBeUndefined();
    expect(after("ok", ...isSaved, gets(push("ok"))).write).toBeUndefined();
  });

  it("the end of the save, which comes without an update, writes nothing in the field with the focus", () => {
    const { field } = after("ok", edits("bad"), gets({ ...push("theirs"), focused: true }), saves(automatic(1), "bad"),
      gets({ ...read(1), focused: true }));
    const end: EndedAction = { n: 1, result: "accepted" };
    expect(rule.saveEnds(field, end, true).write).toBeUndefined();
    expect(rule.saveEnds(field, end, false).write).toBe("theirs");
  });

  it("nor does a value that comes after the first tree, if the submit was lost before it", () => {
    const steps = [edits("mine"), saves(automatic(1), "mine"), gets(read(1)), saves(click(2), "mine")];
    const lost: EndedAction[] = [{ n: 2, result: "lost" }];
    expect(after("ok", ...steps, gets({ from: "connect", value: "ok", ended: lost }), gets(push("theirs"))).write).toBeUndefined();
  });

  it("a refused save of an earlier text does not bring the value back that a different person set", () => {
    // The server stored "a1", Change() read "a2", and refused "a1" when the user typed it again.
    const steps = [edits("a1"), saves(automatic(1), "a1"), gets(reply(automatic(1), "a1")), edits("a2", 1), saves(automatic(2), "a2"),
      edits("a1", 2), saves(automatic(3), "a1"), gets(push("theirs")), gets(read(2))];
    const refused = { from: automatic(3), ended: [{ n: 3, result: "refused" as const }], read: true };
    expect(after("", ...steps, gets(refused)).write).toBeUndefined();
  });

  it("an earlier submit of the same text is no promise after Change() read a different text", () => {
    // Enter saves "abc", Change() gets "abcd", and the user goes back to "abc". A full update comes first.
    const steps = [edits("abc"), saves(click(1), "abc"), edits("abcd", 1), saves(automatic(2), "abcd"), edits("abc", 2)];
    const full = { from: "full" as const, value: "ABCD", held: [{ n: 1, result: "accepted" as const }, { n: 2, result: "accepted" as const }] };
    expect(after("a", ...steps, gets(full), gets(reply(click(1))), gets(read(2))).write).toBeUndefined();
  });

  it("the text of a submit that the closed socket lost stays", () => {
    const tree = { from: "connect" as const, value: "ok" };
    const steps = [edits("mine"), saves(automatic(1), "mine"), gets(read(1)), gets(tree), saves(click(2), "mine")];
    const lost: EndedAction[] = [{ n: 2, result: "lost" }];
    expect(after("ok", ...steps, gets({ from: "connect", value: "theirs", ended: lost })).write).toBeUndefined();
    expect(after("ok", ...steps.slice(0, -1), gets({ from: "connect", value: "theirs" })).write).toBe("theirs");
  });

  it("does not take the place of an earlier save of the user, because nobody else changed the value", () => {
    // Enter saves "ab". The user types on, and Change() reads "abc" and does not store it.
    const steps = [edits("ab"), saves(click(1), "ab"), edits("abc", 1), saves(automatic(2), "abc"), gets(reply(click(1), "ab"))];
    expect(after("a", ...steps, gets(read(2))).write).toBeUndefined();
    expect(after("a", ...steps, gets(read(2)), gets({ from: "push" }), gets({ from: "connect", value: "ab" })).write).toBeUndefined();
    expect(after("a", ...steps, gets(read(2)), gets(push("theirs"))).write).toBe("theirs");
  });

  it("without `read`, as from an older core, the text stays", () => {
    const d = after("ok", edits("bad"), saves(automatic(1), "bad"), gets(reply(automatic(1))), gets(push("theirs")));
    expect(d.write).toBeUndefined();
    expect(d.keptBack).toBe(true);
  });

  it("does not count for a text that the user typed after it, or whose later save is lost", () => {
    expect(after("ok", ...isSaved, edits("bad2", 1), gets(push("theirs"))).write).toBeUndefined();
    const lost = [saves(automatic(2), "bad"), (f: Field) => rule.saveEnds(f, { n: 2, result: "lost" })];
    expect(after("ok", ...isSaved, ...lost, gets(push("theirs"))).write).toBeUndefined();
  });

  it("does not count after a submit that the server refused", () => {
    const d = after("ok", ...isSaved, saves(click(2), "bad"), gets(reply(click(2), undefined, "refused")), gets(push("theirs")));
    expect(d.write).toBeUndefined();
  });
});

describe("a lost save goes out again", () => {
  const isLost = [edits("mine"), saves(automatic(1), "mine"), (f: Field) => rule.saveEnds(f, { n: 1, result: "lost" })];
  const field = (...steps: ((f: Field) => Decision)[]) => after("old", ...steps).field;

  it("if the server does not have the text", () => {
    expect(rule.canRepeat(field(...isLost, gets({ from: "connect", value: "old" })))).toBe(true);
    expect(rule.canRepeat(field(...isLost, gets({ from: "connect", value: "mine" })))).toBe(false);
  });

  it("but not over the newer text of a different person", () => {
    expect(rule.canRepeat(field(...isLost, gets({ from: "connect", value: "theirs" })))).toBe(false);
    expect(rule.canRepeat(field(edits("mine"), saves(automatic(1), "mine"), gets(push("theirs"))))).toBe(false);
    // The user types on, sees the text, and it is the newest.
    const typed = field(...isLost, gets({ from: "connect", value: "theirs" }), edits("mine too", 1));
    expect(rule.canRepeat(typed)).toBe(true);
  });

  it("and not if a later submit has the field", () => {
    const f = field(edits("mine"), saves(automatic(1), "mine"), saves(click(2), "mine"));
    expect([rule.isInLaterAction(f, 1), rule.isInLaterAction(f, 2)]).toEqual([true, false]);
    expect(rule.isInLaterAction(field(edits("mine"), saves(automatic(1), "mine"), saves(automatic(2), "mine")), 1)).toBe(false);
  });
});

it("many saves without a proof do not stay in the memory", () => {
  let f = rule.newField("");
  for (let n = 1; n <= 100; n++) {
    f = rule.userEdits(f, "x".repeat(n), n - 1).field;
    f = rule.saveStarts(f, automatic(n), "x".repeat(n)).field;
    f = rule.update(f, reply(automatic(n))).field;
  }
  expect(f.lost.length).toBeLessThanOrEqual(9);
  expect(f.lost[f.lost.length - 1].n).toBe(100);
});

describe("the saves that count", () => {
  it("a lost save says nothing about a text that the user typed after the client wrote", () => {
    const d = after("s", edits("ab"), saves(click(1), "ab"),
      gets({ from: click(2), value: "Z", ended: [{ n: 1, result: "lost" }, { n: 2, result: "accepted" }] }),
      edits("Zq", 2), edits("Z", 2), gets(push("Y")));
    expect(d.write).toBe("Y");
  });

  it("a lost save says nothing after a later one was accepted", () => {
    const d = after("", saves(click(1), ""), saves(click(2), ""), edits("a", 2),
      gets({ from: click(2), value: "a", ended: [{ n: 1, result: "lost" }, { n: 2, result: "accepted" }] }), gets(push("Z")));
    expect(d.write).toBe("Z");
  });

  it("a save from before the edit is no save of its text, also if its answer comes later", () => {
    const d = after(null, edits("red"), saves(click(1), "red"),
      (f) => rule.saveStarts(f, click(2), "blue", true), gets(reply(click(2))),
      edits("red", 2), saves(click(3), "red"), gets(push("green")), gets(reply(click(1))),
      gets(reply(click(3), undefined, "refused")));
    expect(d.write).toBeUndefined();
    expect(d).toMatchObject({ keptBack: true, field: { shown: "red" } });
  });
});

it("does not change its arguments", () => {
  const field = Object.freeze(rule.newField("a"));
  rule.userEdits(field, "b", 0);
  rule.saveStarts(field, click(1), "a");
  rule.update(field, push("c"));
  rule.compositionStarts(field);
  expect(field).toEqual(rule.newField("a"));
});

/** Named cases. The checks of the world run in each step too. */
describe("traces", () => {
  let w: EditWorld;
  const answer = () => {
    w.serve();
    w.receive();
  };
  const pushes = (...args: Parameters<EditWorld["push"]>) => {
    w.push(...args);
    w.receive();
  };
  const reconnects = (lostState: boolean) => {
    w.close(lostState);
    w.connect();
    w.receive();
  };

  beforeEach(() => {
    w = new EditWorld({ note: "", title: "a", done: false, day: "" });
  });

  it("a letter deleted while the save of the longer text is open does not come back", () => {
    w.type("title", "ab");
    w.submit(["title"]);
    w.type("title", "a");
    answer();
    expect(w.shown.title).toBe("a");
    w.submit(["title"]);
    answer();
    expect(w.shown.title).toBe("a");
    w.settle();
  });

  it("a, ab, a with the last save refused: the next push leaves the text", () => {
    for (const [text, result] of [["a", "accepted"], ["ab", "accepted"], ["a", "refused"]] as const) {
      w.type("note", text);
      w.submit(["note"], { answer: result });
      answer();
    }
    pushes({ note: "Z" });
    expect(w.shown.note).toBe("a");
  });

  it("a, ab, a with the last save refused after a push: the value stays kept back", () => {
    for (const text of ["a", "ab"]) {
      w.type("note", text);
      w.submit(["note"]);
      answer();
    }
    w.type("note", "a");
    w.submit(["note"], { answer: "refused" });
    w.push({ note: "Z" });
    w.serve();
    w.receive();
    w.receive();
    expect(w.shown.note).toBe("a");
  });

  it("a refused text that a different person also wrote, and then changed", () => {
    w.type("note", "a");
    w.submit(["note"], { answer: "refused" });
    pushes({ note: "a" });
    pushes({ note: "Z" });
    answer();
    expect(w.shown.note).toBe("a");
  });

  it("a saved, ab open, and back to a: a push leaves the text", () => {
    w.type("note", "a");
    w.submit(["note"]);
    answer();
    w.type("note", "ab");
    w.submit(["note"]);
    w.type("note", "a");
    pushes({ note: "Z" });
    answer();
    expect(w.shown.note).toBe("a");
  });

  it("the same text two times, the second refused: the server has the text", () => {
    w.type("note", "x");
    w.submit(["note"], { store: "not" });
    w.submit(["note"], { answer: "refused" });
    w.serve();
    w.push({ note: "Z" });
    w.serve();
    w.receive();
    w.receive();
    expect(w.shown.note).toBe("x");
    w.receive();
    expect(w.shown.note).toBe("Z");
  });

  it("the same text two times, the second lost, and a first tree with the first value", () => {
    w.type("note", "x");
    w.submit(["note"]);
    answer();
    w.submit(["note"]);
    pushes({ note: "Z" });
    expect(w.shown.note).toBe("x");
    reconnects(true);
    expect(w.shown.note).toBe("x");
  });

  it("a lost save that the server stored, then a first tree", () => {
    w.type("note", "ab");
    w.submit(["note"]);
    w.serve();
    reconnects(false);
    expect(w.shown.note).toBe("ab");
    reconnects(true);
    expect(w.shown.note).toBe("ab");
  });

  it("a lost save that the server stored, and the user deleted a letter after it", () => {
    w.type("title", "ab");
    w.submit(["title"]);
    w.serve();
    w.close();
    w.type("title", "a");
    w.connect();
    w.receive();
    expect(w.shown.title).toBe("a");
  });

  it("a saved text, a lost save of a longer text that the server stored, and a deleted letter", () => {
    w.type("note", "ab");
    w.submit(["note"]);
    answer();
    w.type("note", "abc");
    w.submit(["note"]);
    w.serve();
    w.close();
    w.type("note", "ab");
    w.connect();
    w.receive();
    expect(w.shown.note).toBe("ab");
  });

  it("a lost save that the server stored, and then the text that it accepted before", () => {
    w.type("note", "ab");
    w.submit(["note"]);
    answer();
    w.type("note", "abc");
    w.submit(["note"]);
    w.serve();
    reconnects(false);
    w.type("note", "ab");
    reconnects(false);
    expect(w.shown.note).toBe("ab");
  });

  it("a saved text that the server cleaned, shown when the user leaves, and then a lost state", () => {
    w.type("note", "ABC");
    w.autosave("note", { store: "clean" });
    answer();
    expect(w.shown.note).toBe("ABC");
    w.enter(undefined);
    expect(w.shown.note).toBe("abc");
    reconnects(true);
    expect(w.shown.note).toBe("abc");
  });

  it("a push that was kept back, a longer text, and a save that the app does not store", () => {
    w.type("note", "a");
    pushes({ note: "Z" });
    w.type("note", "ab");
    w.submit(["note"], { store: "not" });
    answer();
    expect(w.shown.note).toBe("Z");
    w.settle();
  });

  it("a first tree keeps a new value back, as a push does", () => {
    w.type("note", "a");
    pushes({ note: "Z" });
    reconnects(false);
    expect(w.shown.note).toBe("a");
    w.submit(["note"], { store: "not" });
    answer();
    expect(w.shown.note).toBe("Z");
  });

  it("a first tree with the value from before the first edit keeps nothing back", () => {
    w.type("note", "a");
    reconnects(false);
    w.submit(["note"], { store: "not" });
    answer();
    expect(w.shown.note).toBe("a");
  });

  it("a, ab, a with a push: the reply to the refused ab writes the value, because the server accepted a", () => {
    w.type("note", "a");
    w.submit(["note"]);
    w.type("note", "ab");
    w.submit(["note"], { answer: "refused" });
    w.type("note", "a");
    w.serve();
    w.push({ note: "Z" });
    w.serve();
    w.receive();
    w.receive();
    expect(w.shown.note).toBe("a");
    w.receive();
    expect(w.shown.note).toBe("Z");
    w.settle();
  });

  it("a lost state, and then a push", () => {
    w.type("note", "x");
    w.submit(["note"]);
    answer();
    reconnects(true);
    pushes({ note: "Z" });
    expect(w.shown.note).toBe("x");
  });

  it("ABC stored as abc, then a lost state and a push", () => {
    w.type("note", "ABC");
    w.submit(["note"], { store: "clean" });
    answer();
    expect(w.shown.note).toBe("abc");
    reconnects(true);
    expect(w.shown.note).toBe("abc");
    pushes({ note: "Z" });
    expect(w.shown.note).toBe("abc");
  });

  it("ABC stored as abc, a first tree with abc, and then a lost state", () => {
    w.type("title", "ABC");
    w.submit(["title"], { store: "clean" });
    w.serve();
    w.receive(0, true);
    reconnects(false);
    expect(w.shown.title).toBe("abc");
    reconnects(true);
    expect(w.shown.title).toBe("abc");
  });

  it("two saves with the same clean text, then a lost state", () => {
    w.type("note", "John");
    w.submit(["note"], { store: "clean" });
    w.type("note", "John ");
    w.submit(["note"], { store: "clean" });
    answer();
    expect(w.shown.note).toBe("John ");
    answer();
    expect(w.shown.note).toBe("john");
    reconnects(true);
    expect(w.shown.note).toBe("john");
  });

  it("the server cleans John while the user types", () => {
    w.type("note", "John ");
    w.autosave("note", { store: "clean" });
    answer();
    expect(w.shown.note).toBe("John ");
    w.type("note", w.shown.note + "Smith");
    w.autosave("note", { store: "clean" });
    answer();
    expect(w.shown.note).toBe("John Smith");
    w.enter(undefined);
    expect(w.shown.note).toBe("john smith");
  });

  it("the server cleans John, and the value was kept back before", () => {
    w.type("note", "John");
    w.autosave("note", { store: "clean" });
    w.type("note", "John ");
    w.autosave("note", { store: "clean" });
    answer();
    answer();
    expect(w.shown.note).toBe("John ");
    // Nobody can see if the server made "john" of this text or left this text out.
    w.enter(undefined);
    expect(w.shown.note).toBe("John ");
  });

  it("a draft: the text that was sent does not come back", () => {
    w.type("note", "h");
    w.autosave("note");
    answer();
    w.type("note", "hi");
    w.waitingSaves.add("note");
    w.submit(["note"], { store: "not", sets: { note: "" } });
    w.settle();
    expect(w.shown.note).toBe("");
    expect(w.sent.size).toBe(2);
  });

  it("a draft: with a late automatic save after the submit, the text comes back", () => {
    w.type("note", "h");
    w.autosave("note");
    answer();
    w.type("note", "hi");
    w.submit(["note"], { store: "not", sets: { note: "" } });
    w.autosave("note");
    answer();
    answer();
    w.enter(undefined);
    expect(w.shown.note).toBe("hi");
  });

  it("an answer in the middle of a composition", () => {
    w.compose("note", "h");
    w.compose("note", "Hel");
    w.autosave("note", { store: "clean" });
    answer();
    expect(w.shown.note).toBe("Hel");
    w.compose("note", "Hello");
    w.endComposition();
    expect(w.shown.note).toBe("Hello");
    w.autosave("note");
    answer();
    expect(w.shown.note).toBe("Hello");
  });

  it("a date that is typed in part, and a push of min", () => {
    w.typePart("day", "12");
    pushes({}, { min: true });
    pushes({ day: "2024-01-01" }, { min: true });
    expect(w.part.day).toBe("12");
    w.enter("note");
    expect(w.shown.day).toBe("2024-01-01");
  });

  it("unsent text, and the automatic save of a different field brings a change of it", () => {
    w.type("title", "mine");
    w.type("note", "x");
    w.autosave("note", { sets: { title: "Z" } });
    answer();
    expect(w.shown.title).toBe("mine");
  });

  it("a reply that waits for the full page counts before a first tree", () => {
    w.type("note", "ABC");
    w.submit(["note"], { store: "clean" });
    w.serve();
    w.receive(0, true);
    w.close();
    w.connect();
    w.receive();
    expect(w.shown.note).toBe("abc");
  });

  it("a failed update: the full page is a push, and then the reply counts", () => {
    w.type("note", "ABC");
    w.submit(["note"], { store: "clean" });
    w.serve();
    w.receive(0, true);
    w.serve();
    expect(w.shown.note).toBe("ABC");
    w.receive();
    expect(w.shown.note).toBe("abc");
  });

  it("a late answer over HTTP waits for the full page, so a tick does not go back", () => {
    w = new EditWorld({ done: false }, { http: true });
    w.clickBox("done", true);
    w.click();
    w.serve();
    w.serve();
    w.receive(1);
    w.receive();
    expect(w.shown.done).toBe(true);
    w.settle();
    expect(w.shown.done).toBe(true);
  });

  it("answers over HTTP in the wrong sequence", () => {
    w = new EditWorld({ note: "" }, { http: true });
    w.type("note", "a");
    w.submit(["note"]);
    w.type("note", "ab");
    w.submit(["note"]);
    w.serve();
    w.serve();
    w.receive(1);
    expect(w.shown.note).toBe("ab");
    w.receive();
    w.settle();
    expect(w.shown.note).toBe("ab");
  });
});

describe("pageShows, for a change without an event", () => {
  const typed = rule.userEdits(rule.newField("a"), "b", 3).field;

  it("is no edit in a field that the user did not change", () => {
    const { field, write } = rule.pageShows(rule.newField("a"), "x");
    expect([field.shown, field.edit, write]).toEqual(["x", undefined, undefined]);
    expect(rule.update(field, { from: "push", value: "c" }).write).toBe("c");
  });

  it("keeps an edit, and does not count as a later one", () => {
    const { field } = rule.pageShows(typed, "B");
    expect([field.shown, field.edit!.after]).toEqual(["B", 3]);
    expect(rule.update(field, { from: "push", value: "c" }).write).toBeUndefined();
    expect(rule.update(field, { from: click(4), value: "c" }).write).toBe("c");
  });

  it("ends the edit when the field shows the value of the server, as after form.reset()", () => {
    const { field } = rule.pageShows(typed, "a");
    expect(field.edit).toBeUndefined();
    expect(rule.isIdle(field)).toBe(true);
  });
});

it("isIdle says when the attributes of a field say all", () => {
  const field = rule.newField("a");
  const typed = rule.userEdits(field, "b", 0).field;
  const saved = rule.saveStarts(field, click(1), "a").field;
  for (const busy of [typed, saved, rule.compositionStarts(field).field, rule.lookAtPart(field, true, 0).field]) {
    expect(rule.isIdle(busy)).toBe(false);
  }
  expect(rule.isIdle(field)).toBe(true);
});

describe("a field without a caret for a script, such as a number", () => {
  const inField = { focused: true, noCaret: true };

  it("shows a push only when the user leaves it", () => {
    const d = after("10", gets({ ...push("12"), ...inField }));
    expect(d).toMatchObject({ keptBack: true, field: { shown: "10" } });
    expect(rule.userLeaves(d.field).write).toBe("12");
    expect(rule.userLeaves(rule.userEdits(d.field, "5", 0).field).write).toBeUndefined();
  });

  it("shows the answer to an action of the user at once", () => {
    expect(after("10", gets({ ...reply(click(1), "12"), ...inField })).write).toBe("12");
  });

  it("shows the value of a new connection when the user leaves it", () => {
    const d = after("10", gets({ from: "connect", value: "12", ...inField }));
    expect(d.write).toBeUndefined();
    expect(rule.userLeaves(d.field).write).toBe("12");
  });
});
