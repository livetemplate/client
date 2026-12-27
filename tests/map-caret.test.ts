import { mapCaret, writeText } from "../dom/caret";
import { numbers } from "./helpers/random-user";

// "|" marks the place.
const move = (from: string, after: string) => {
  const at = from.indexOf("|");
  const to = mapCaret(from.replace("|", ""), after)(at);
  return after.slice(0, to) + "|" + after.slice(to);
};
const cases: [string, string, string, string][] = [
  ["text goes in after the caret", "Hello| world", "Hello big world", "Hello| big world"],
  ["text goes in before the caret", "one two|", "zero one two", "zero one two|"],
  ["at the end, the server adds at the end", "abc|", "abcdef", "abc|def"],
  ["at the start, the server adds at the start", "|abc", "xabc", "|xabc"],
  ["the server trims the start", "  a|b", "ab", "a|b"],
  ["the server trims the end", "ab |", "ab", "ab|"],
  ["the server trims both, and the caret is in the middle", "  hel|lo  ", "hello", "hel|lo"],
  ["the server changes the case", "hel|lo", "HELLO", "HEL|LO"],
  ["trim and case together", " hel|lo ", "HELLO", "HEL|LO"],
  ["a number gets commas", "12345|67", "1,234,567", "1,234,5|67"],
  ["a phone number gets spaces", "0171234|5", "0171 234 5", "0171 234| 5"],
  ["two changes with the caret between them", "aa mid| bb", "xaa mid bbx", "xaa mid| bbx"],
  ["two changes, one is a delete", "the quick| brown fox", "quick brown red fox", "quick| brown red fox"],
  ["repeated letters", "aaaa|aa", "aaaaaaa", "aaaa|aaa"],
  ["everything is other text", "abc|def", "xyz", "|xyz"],
  ["the text becomes empty", "abc|def", "", "|"],
  ["an emoji goes before", "x|y", "\u{1F600}xy", "\u{1F600}x|y"],
  ["one emoji becomes another", "\u{1F600}|", "\u{1F601}", "\u{1F601}|"],
  ["a letter whose lower case is longer", "\u0130ab|c", "x\u0130abcx", "x\u0130ab|cx"],
];
it.each(cases)("%s", (_name, from, after, want) => {
  expect(move(from, after)).toBe(want);
});

// "[" and "]" mark the text.
it.each([
  ["all marked text stays all of it", "[one two]", "one two three", "[one two three]"],
  ["also if it is a different text", "[12]", "7", "[7]"],
  ["a marked word that changes", "one two [more]", "one two four", "one two [four]"],
  ["a marked word in the middle that changes", "one [two] more", "one 22222 more", "one [22222] more"],
  ["text goes in after it", "one two [more]", "one two more text", "one two [more] text"],
  ["text goes in directly before it", "one [two]", "one new two", "one new [two]"],
  ["text goes in inside it", "a[bc]d", "ab-cd", "a[b-c]d"],
  ["it goes away", "one [two] three", "one  three", "one [] three"],
  ["the end goes away", "one [two three]", "one two", "one [two]"],
  ["the case changes", "one [two]", "ONE TWO", "ONE [TWO]"],
])("%s", (_name, from, after, want) => {
  const [start, end] = [from.indexOf("["), from.indexOf("]") - 1];
  const [a, b] = mapCaret(from.replace(/[[\]]/g, ""), after).marked(start, end);
  expect(after.slice(0, a) + "[" + after.slice(a, b) + "]" + after.slice(b)).toBe(want);
});

it("keeps the order of two places, and never leaves the text", () => {
  const { upTo: rnd } = numbers(7);
  const text = () => Array.from({ length: rnd(14) }, () => "aAb \u{1F600}"[rnd(4)]).join("");
  for (let k = 0; k < 20000; k++) {
    const a = text(), b = text(), to = mapCaret(a, b);
    let last = 0;
    for (let i = 0; i <= a.length; i++) {
      const p = to(i);
      if (p < last || p > b.length) throw new Error(JSON.stringify([a, b, i, p, last]));
      last = p;
    }
    const start = rnd(a.length + 1), [p, q] = to.marked(start, Math.min(a.length, start + 1 + rnd(5)));
    if (p < 0 || q < p || q > b.length) throw new Error(JSON.stringify([a, b, start, p, q]));
    if (mapCaret(a, a)(rnd(a.length + 1)) > a.length) throw new Error("same");
  }
});

it("letters that the server adds in the middle never move the caret from its neighbour", () => {
  const { upTo: rnd } = numbers(11);
  let wrong = 0;
  for (let k = 0; k < 5000; k++) {
    // Each letter is there once, so the right place is known.
    const letters = "abcdefghijklmnopqrst".slice(0, 4 + rnd(16));
    const at = 1 + rnd(letters.length - 1);
    let after = "";
    for (const c of letters) after += "0123".slice(0, rnd(3)) + (rnd(2) ? c : c.toUpperCase());
    if (mapCaret(letters, after)(at) !== after.toLowerCase().indexOf(letters[at - 1]) + 1) wrong++;
  }
  expect(wrong).toBe(0);
});

it("a long text with two changes far apart", () => {
  const lines = Array.from({ length: 3000 }, (_, i) => `line ${i} of the long text`);
  const before = lines.join("\n");
  const at = before.indexOf("line 1500 ") + 9;
  const after = "first\n" + before + "\nend";
  const changed = after.replace("line 5 ", "LINE 5 ").replace("line 2990 ", "x ");
  const t = performance.now();
  const to = mapCaret(before, changed)(at);
  expect(performance.now() - t).toBeLessThan(500);
  expect(changed.slice(to - 9, to)).toBe("line 1500");
});

it("maps the largest text that it compares letter by letter", () => {
  const a = "a".repeat(250) + "b".repeat(248);
  const b = "c" + "b".repeat(200) + "a".repeat(290) + "d";
  const t = performance.now();
  expect(mapCaret(a, b)(250)).toBe(451);
  expect(performance.now() - t).toBeLessThan(500);
});

it("keeps the direction of a selection, and works for a field without one", () => {
  document.body.innerHTML = `<input id="i" value=""><input id="n" type="number">`;
  const i = document.querySelector<HTMLInputElement>("#i")!;
  i.value = "one two";
  i.focus();
  i.setSelectionRange(4, 7, "backward");
  writeText(i, "zero one two");
  expect([i.selectionStart, i.selectionEnd, i.selectionDirection]).toEqual([9, 12, "backward"]);
  const n = document.querySelector<HTMLInputElement>("#n")!;
  n.focus();
  writeText(n, "12");
  expect(n.value).toBe("12");
});
