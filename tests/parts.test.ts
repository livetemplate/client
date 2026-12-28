/**
 * Core saves messages in parts in testdata/parts.json, see tests/wire-types.test.ts
 * for the two variables.
 */
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { Parts } from "../transport/parts";

const dir = process.env.LIVETEMPLATE_FIXTURES_DIR;
const saved = dir && join(dir, "..", "parts.json");
const required = process.env.LIVETEMPLATE_FIXTURES_REQUIRED === "1";

(required || (saved && existsSync(saved)) ? it : it.skip)("joins the parts of core", () => {
  const cases: { text: string; times: number; parts: string[] }[] = JSON.parse(readFileSync(saved!, "utf8"));
  expect(cases.map(({ parts }) => parts.length)).toEqual([1, 3]);
  const joiner = new Parts();
  for (const { text, times, parts } of cases) {
    const taken = parts.map((part) => joiner.take(part));
    expect(taken.slice(0, -1).every((message) => message === undefined)).toBe(true);
    expect(JSON.parse(taken.at(-1)!)).toEqual({ tree: { 0: text.repeat(times) } });
  }
});

it("gives a whole message between two parts at once", () => {
  const parts = new Parts();
  expect(parts.take(`+{"tree":`)).toBeUndefined();
  expect(parts.take(`{"pong":true}`)).toBe(`{"pong":true}`);
  expect(parts.take(`={}}`)).toBe(`{"tree":{}}`);
});

it("keeps nothing of a message that is complete", () => {
  const parts = new Parts();
  expect(parts.take(`={"a":1}`)).toBe(`{"a":1}`);
  expect(parts.take(`+{"b"`)).toBeUndefined();
  expect(parts.take(`=:2}`)).toBe(`{"b":2}`);
});
