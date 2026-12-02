import { actionNamesMatch, normalizeActionName } from "../utils/action-name";

describe("normalizeActionName", () => {
  it.each(["saveDraft", "save_draft", "save-draft", "savedraft", "SaveDraft"])(
    "reduces %s to savedraft",
    (name) => {
      expect(normalizeActionName(name)).toBe("savedraft");
    }
  );

  it("keeps the other characters of a name", () => {
    expect(normalizeActionName("todos:addItem2")).toBe("todos:additem2");
  });
});

describe("actionNamesMatch", () => {
  const spellings = ["saveDraft", "save_draft", "save-draft", "savedraft"];

  it.each(spellings.flatMap((a) => spellings.map((b) => [a, b])))(
    "matches %s with %s",
    (a, b) => {
      expect(actionNamesMatch(a, b)).toBe(true);
    }
  );

  it("does not match a different action", () => {
    expect(actionNamesMatch("saveDraft", "save")).toBe(false);
    expect(actionNamesMatch("saveDraft", "deleteDraft")).toBe(false);
  });
});
