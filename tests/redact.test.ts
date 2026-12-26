import { describe, expect, it, beforeEach } from "@jest/globals";

import {
  redactActionData,
  redactFormData,
  isRedacted,
  redactOutgoingMessage,
  hydrateRedactedTokens,
  type RedactSentinel,
} from "../dom/redact";

// Minimal in-memory Storage stand-in so tests don't depend on jsdom's
// localStorage and can assert exactly what was written.
class FakeStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(i: number) {
    return Array.from(this.map.keys())[i] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

// A storage whose setItem always throws (quota exceeded / disabled).
class ThrowingStorage extends FakeStorage {
  setItem(): void {
    throw new Error("QuotaExceededError");
  }
}

describe("redactActionData", () => {
  let storage: FakeStorage;
  beforeEach(() => {
    storage = new FakeStorage();
    document.body.innerHTML = "";
  });

  it("persists the value and replaces it with a sentinel (single tagged input)", () => {
    const input = document.createElement("input");
    input.setAttribute("name", "passport");
    input.setAttribute("data-lvt-redact", "passport");
    input.value = "X1234567";

    const data: Record<string, unknown> = { passport: "X1234567" };
    redactActionData(input, data, { storage, scope: "s1" });

    expect(storage.getItem("lvt-redact:s1:passport")).toBe("X1234567");
    expect(data.passport).toEqual({ redacted: true, field: "passport" } as RedactSentinel);
  });

  it("redacts tagged descendants on the form-submit path", () => {
    const form = document.createElement("form");
    form.innerHTML = `
      <input name="name" value="Ada" />
      <input name="ssn" data-lvt-redact="ssn" value="111-22-3333" />
    `;

    const data: Record<string, unknown> = { name: "Ada", ssn: "111-22-3333" };
    redactActionData(form, data, { storage, scope: "s1" });

    // Non-tagged field is untouched.
    expect(data.name).toBe("Ada");
    // Tagged field is redacted + stored.
    expect(data.ssn).toEqual({ redacted: true, field: "ssn" });
    expect(storage.getItem("lvt-redact:s1:ssn")).toBe("111-22-3333");
  });

  it("uses the redact field name as the payload key when name is absent", () => {
    const input = document.createElement("input");
    input.setAttribute("data-lvt-redact", "tax_id");
    input.value = "42";

    const data: Record<string, unknown> = { value: "42" };
    redactActionData(input, data, { storage, scope: "s1" });

    expect(data.tax_id).toEqual({ redacted: true, field: "tax_id" });
    expect(storage.getItem("lvt-redact:s1:tax_id")).toBe("42");
  });

  it("redacts a nameless field with an empty data-lvt-redact under the value key", () => {
    const input = document.createElement("input");
    input.setAttribute("data-lvt-redact", "");
    input.value = "42";

    const data: Record<string, unknown> = { value: "42" };
    redactActionData(input, data, { storage, scope: "s1" });

    expect(data).toEqual({ value: { redacted: true, field: "value" } });
  });

  it("is a no-op when no element is tagged", () => {
    const input = document.createElement("input");
    input.setAttribute("name", "plain");
    input.value = "visible";

    const data: Record<string, unknown> = { plain: "visible" };
    redactActionData(input, data, { storage, scope: "s1" });

    expect(data.plain).toBe("visible");
    expect(storage.length).toBe(0);
  });

  it("drops the raw value rather than leaking it when storage.setItem throws", () => {
    const input = document.createElement("input");
    input.setAttribute("name", "passport");
    input.setAttribute("data-lvt-redact", "passport");
    input.value = "secret";

    const data: Record<string, unknown> = { passport: "secret" };
    redactActionData(input, data, { storage: new ThrowingStorage(), scope: "s1" });

    // The secret must never survive in the payload, even if persistence failed.
    expect(data.passport).toEqual({ redacted: true, field: "passport" });
  });

  it("redacts even when localStorage is entirely unavailable (fail-closed)", () => {
    // Simulate a browser where localStorage is absent (disabled storage /
    // sandboxed iframe): getStorage() sees no global and returns null. The raw
    // value must still be dropped from the payload rather than leaked.
    const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: undefined,
    });
    try {
      const input = document.createElement("input");
      input.setAttribute("name", "passport");
      input.setAttribute("data-lvt-redact", "passport");
      input.value = "secret";

      const data: Record<string, unknown> = { passport: "secret" };
      redactActionData(input, data); // no opts -> falls back to (absent) global

      expect(data.passport).toEqual({ redacted: true, field: "passport" });
    } finally {
      if (desc) Object.defineProperty(globalThis, "localStorage", desc);
    }
  });

  it("resolves the scope from the page's data-lvt-id when none is given", () => {
    document.body.innerHTML = `<div data-lvt-id="page-xyz"></div>`;
    const input = document.createElement("input");
    input.setAttribute("name", "passport");
    input.setAttribute("data-lvt-redact", "passport");
    input.value = "Z9";
    document.body.querySelector("[data-lvt-id]")!.appendChild(input);

    const data: Record<string, unknown> = { passport: "Z9" };
    redactActionData(input, data, { storage });

    expect(storage.getItem("lvt-redact:page-xyz:passport")).toBe("Z9");
  });
});

describe("redactFormData", () => {
  let storage: FakeStorage;
  beforeEach(() => {
    storage = new FakeStorage();
    document.body.innerHTML = "";
  });

  function attachForm(html: string): HTMLFormElement {
    const form = document.createElement("form");
    form.innerHTML = html;
    document.body.appendChild(form);
    return form;
  }

  it("replaces the tagged field with a JSON sentinel in a copy and stores the raw value", () => {
    attachForm(`
      <input name="note" value="trip" />
      <input name="passport" data-lvt-redact="passport" value="X1234567" />
      <input type="file" name="doc" />
    `);
    const fd = new FormData();
    fd.set("note", "trip");
    fd.set("passport", "X1234567");

    const out = redactFormData(fd, null, { storage, scope: "s1" });

    expect(out.get("passport")).toBe(JSON.stringify({ redacted: true, field: "passport" }));
    expect(out.get("note")).toBe("trip");
    expect(storage.getItem("lvt-redact:s1:passport")).toBe("X1234567");
    // The caller's FormData is not changed.
    expect(fd.get("passport")).toBe("X1234567");
  });

  it("never leaves the raw value anywhere in the serialized multipart body", () => {
    attachForm(`<input name="passport" data-lvt-redact="passport" value="SECRET-999" />`);
    const fd = new FormData();
    fd.set("passport", "SECRET-999");
    fd.append("passport", "SECRET-999");

    const out = redactFormData(fd, null, { storage, scope: "s1" });

    for (const [, value] of out.entries()) {
      expect(String(value)).not.toContain("SECRET-999");
    }
  });

  it("keeps file entries and their names in the copy", () => {
    attachForm(`<input name="passport" data-lvt-redact="passport" value="secret" />`);
    const fd = new FormData();
    fd.set("passport", "secret");
    fd.set("doc", new File(["bytes"], "scan.pdf"));

    const out = redactFormData(fd, null, { storage, scope: "s1" });

    expect((out.get("doc") as File).name).toBe("scan.pdf");
  });

  it("matches the redact field name when the entry key is the field", () => {
    attachForm(`<input data-lvt-redact="tax_id" value="42" />`);
    const fd = new FormData();
    fd.set("tax_id", "42");

    const out = redactFormData(fd, null, { storage, scope: "s1" });

    expect(out.get("tax_id")).toBe(JSON.stringify({ redacted: true, field: "tax_id" }));
  });

  it("drops the raw value even when storage.setItem throws", () => {
    attachForm(`<input name="passport" data-lvt-redact="passport" value="secret" />`);
    const fd = new FormData();
    fd.set("passport", "secret");

    const out = redactFormData(fd, null, { storage: new ThrowingStorage(), scope: "s1" });

    expect(out.get("passport")).toBe(JSON.stringify({ redacted: true, field: "passport" }));
  });

  it("returns the same FormData when no field is tagged", () => {
    attachForm(`<input name="plain" value="visible" />`);
    const fd = new FormData();
    fd.set("plain", "visible");

    expect(redactFormData(fd, null, { storage, scope: "s1" })).toBe(fd);
    expect(storage.length).toBe(0);
  });

  it("adds the sentinel for a redacted field of the form that FormData left out", () => {
    const form = attachForm(`<input data-lvt-redact="tax_id" value="42" />`);
    const fd = new FormData(form);

    const out = redactFormData(fd, form, { storage, scope: "s1" });

    expect(out.get("tax_id")).toBe(JSON.stringify({ redacted: true, field: "tax_id" }));
    expect(storage.getItem("lvt-redact:s1:tax_id")).toBe("42");
  });

  it("leaves an existing sentinel unchanged and does not store again", () => {
    attachForm(`<input name="passport" data-lvt-redact="passport" value="typed-later" />`);
    const fd = new FormData();
    fd.set("passport", JSON.stringify({ redacted: true, field: "passport" }));

    expect(redactFormData(fd, null, { storage, scope: "s1" })).toBe(fd);
    expect(storage.length).toBe(0);
  });
});

describe("redactActionData on a form", () => {
  let storage: FakeStorage;
  beforeEach(() => {
    storage = new FakeStorage();
    document.body.innerHTML = "";
  });

  it("redacts a control tied to the form with form=", () => {
    document.body.innerHTML = `<form id="f"></form><input form="f" name="ssn" data-lvt-redact="ssn" value="111-22">`;
    const form = document.querySelector("form")!;

    const data: Record<string, unknown> = { ssn: "111-22" };
    redactActionData(form, data, { storage, scope: "s1" });

    expect(data.ssn).toEqual({ redacted: true, field: "ssn" });
    expect(storage.getItem("lvt-redact:s1:ssn")).toBe("111-22");
  });
});

describe("redactOutgoingMessage", () => {
  let storage: FakeStorage;
  beforeEach(() => {
    storage = new FakeStorage();
    document.body.innerHTML = "";
  });

  it("returns a redacted copy and leaves the message unchanged", () => {
    document.body.innerHTML = `<input name="passport" data-lvt-redact="passport" value="X1">`;
    const message = { action: "save", data: { passport: "X1", note: "trip" } };

    const out = redactOutgoingMessage(message, { storage, scope: "s1" });

    expect(out).not.toBe(message);
    expect(out).toEqual({
      action: "save",
      data: { passport: { redacted: true, field: "passport" }, note: "trip" },
    });
    expect(message.data.passport).toBe("X1");
    expect(storage.getItem("lvt-redact:s1:passport")).toBe("X1");
  });

  it("matches by name and by redact field anywhere in the document", () => {
    document.body.innerHTML = `
      <form><input name="passport" data-lvt-redact="pp" value="X1"></form>
      <form><input name="passport" value="other"></form>`;
    const out = redactOutgoingMessage(
      { action: "save", data: { passport: "other", pp: "X1" } },
      { storage, scope: "s1" },
    );

    expect(out.data).toEqual({
      passport: { redacted: true, field: "pp" },
      pp: { redacted: true, field: "pp" },
    });
  });

  it("leaves an existing sentinel unchanged and does not store again", () => {
    document.body.innerHTML = `<input name="passport" data-lvt-redact="passport" value="typed-later">`;
    const message = { action: "save", data: { passport: { redacted: true, field: "passport" } } };

    expect(redactOutgoingMessage(message, { storage, scope: "s1" })).toBe(message);
    expect(storage.length).toBe(0);
  });

  it("does not add keys the message does not carry", () => {
    document.body.innerHTML = `<input name="passport" data-lvt-redact="passport" value="X1">`;
    const message = { action: "other", data: { note: "trip" } };

    expect(redactOutgoingMessage(message, { storage, scope: "s1" })).toBe(message);
    expect(storage.length).toBe(0);
  });

  it("ignores a redacted element that holds no value (the lvt.Redact span)", () => {
    document.body.innerHTML = `<span data-lvt-redact="passport">X1</span>`;
    const message = { action: "save", data: { passport: "X1" } };

    expect(redactOutgoingMessage(message, { storage, scope: "s1" })).toBe(message);
  });

  it("redacts under the element's name when data-lvt-redact is empty", () => {
    document.body.innerHTML = `<input name="ssn" data-lvt-redact value="X1">`;
    const out = redactOutgoingMessage({ action: "save", data: { ssn: "X1" } }, { storage, scope: "s1" });

    expect(out.data).toEqual({ ssn: { redacted: true, field: "ssn" } });
    expect(storage.getItem("lvt-redact:s1:ssn")).toBe("X1");
  });

  it("passes __navigate__ and messages without data through unchanged", () => {
    document.body.innerHTML = `<input name="q" data-lvt-redact="q" value="X1">`;
    const navigate = { action: "__navigate__", data: { q: "X1" } };
    const handshake = { action: "upload_start", upload_name: "q", files: [] };

    expect(redactOutgoingMessage(navigate, { storage, scope: "s1" })).toBe(navigate);
    expect(redactOutgoingMessage(handshake, { storage, scope: "s1" })).toBe(handshake);
  });
});

describe("hydrateRedactedTokens", () => {
  let storage: FakeStorage;
  beforeEach(() => {
    storage = new FakeStorage();
    document.body.innerHTML = "";
  });

  it("substitutes stored values into tagged input elements", () => {
    storage.setItem("lvt-redact:s1:passport", "X1234567");
    const root = document.createElement("div");
    root.innerHTML = `<input name="passport" data-lvt-redact="passport" value="" />`;
    document.body.appendChild(root);

    hydrateRedactedTokens(root, { storage, scope: "s1" });

    expect(root.querySelector("input")!.value).toBe("X1234567");
  });

  it("fills an input with an empty data-lvt-redact from the value stored under its name", () => {
    storage.setItem("lvt-redact:s1:ssn", "X1");
    const root = document.createElement("div");
    root.innerHTML = `<input name="ssn" data-lvt-redact value="" />`;
    document.body.appendChild(root);

    hydrateRedactedTokens(root, { storage, scope: "s1" });

    expect(root.querySelector("input")!.value).toBe("X1");
  });

  it("hydrates root itself when it carries the attribute (not just descendants)", () => {
    storage.setItem("lvt-redact:s1:passport", "X1234567");
    const root = document.createElement("span");
    root.setAttribute("data-lvt-redact", "passport");
    document.body.appendChild(root);

    hydrateRedactedTokens(root, { storage, scope: "s1" });

    expect(root.textContent).toBe("X1234567");
  });

  it("fills textContent of a tagged non-input element (the lvt.Redact span)", () => {
    storage.setItem("lvt-redact:s1:passport", "X1234567");
    const root = document.createElement("div");
    root.innerHTML = `<span data-lvt-redact="passport"></span>`;
    document.body.appendChild(root);

    hydrateRedactedTokens(root, { storage, scope: "s1" });

    expect(root.querySelector("span")!.textContent).toBe("X1234567");
  });

  it("fills multiple distinct tagged elements in one pass", () => {
    storage.setItem("lvt-redact:s1:first", "Ada");
    storage.setItem("lvt-redact:s1:last", "Lovelace");
    const root = document.createElement("div");
    root.innerHTML =
      `<span data-lvt-redact="first"></span> <span data-lvt-redact="last"></span>`;
    document.body.appendChild(root);

    hydrateRedactedTokens(root, { storage, scope: "s1" });

    const spans = root.querySelectorAll("span");
    expect(spans[0].textContent).toBe("Ada");
    expect(spans[1].textContent).toBe("Lovelace");
  });

  it("leaves a tagged element empty when no value is stored", () => {
    const root = document.createElement("div");
    root.innerHTML = `<span data-lvt-redact="unknown"></span>`;
    document.body.appendChild(root);

    hydrateRedactedTokens(root, { storage, scope: "s1" });

    expect(root.querySelector("span")!.textContent).toBe("");
  });

  it("escapes substituted values as text, never as HTML (no XSS)", () => {
    // A stored value containing markup must land as literal text (textContent),
    // not be parsed as DOM.
    storage.setItem("lvt-redact:s1:bio", "<img src=x onerror=alert(1)>");
    const root = document.createElement("div");
    root.innerHTML = `<span data-lvt-redact="bio"></span>`;
    document.body.appendChild(root);

    hydrateRedactedTokens(root, { storage, scope: "s1" });

    const span = root.querySelector("span")!;
    expect(span.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(span.querySelector("img")).toBeNull();
  });

  it("does NOT substitute token-looking text without the attribute (no free scan)", () => {
    // The security guarantee: only elements carrying data-lvt-redact are filled.
    // User-posted content that merely names a field must never trigger
    // substitution of the viewer's stored value.
    storage.setItem("lvt-redact:s1:passport", "X1234567");
    const root = document.createElement("div");
    root.innerHTML = `<span>my passport is [[passport]] and {{passport}}</span>`;
    document.body.appendChild(root);

    hydrateRedactedTokens(root, { storage, scope: "s1" });

    const text = root.querySelector("span")!.textContent!;
    expect(text).toBe("my passport is [[passport]] and {{passport}}");
    expect(text).not.toContain("X1234567");
  });

  it("skips the element the user is currently editing", () => {
    storage.setItem("lvt-redact:s1:passport", "STORED");
    const root = document.createElement("div");
    root.innerHTML = `<input name="passport" data-lvt-redact="passport" value="typing" />`;
    document.body.appendChild(root);
    const input = root.querySelector("input")!;
    input.focus();

    hydrateRedactedTokens(root, { storage, scope: "s1" });

    // Focused element keeps the user's in-progress value, not the stored one.
    expect(input.value).toBe("typing");
  });
});

describe("data-lvt-redact on a <form>", () => {
  let storage: FakeStorage;
  const $ = <T extends HTMLElement = HTMLInputElement>(selector: string) => document.querySelector<T>(selector)!;
  const mark = (field: string) => ({ redacted: true, field });

  beforeEach(() => {
    storage = new FakeStorage();
    document.body.innerHTML = `<main><form id="f" name="health" data-lvt-redact>
        <input name="getAttribute" type="hidden">
        <input name="diag" value="D"><input type="checkbox" name="ill" checked><input type="hidden" name="id" value="7">
        <input type="password" name="pin" value="P"><input data-lvt-redact="tax" name="ssn" value="S"><input value="N">
        <button name="save" value="3">x</button><input type="submit" name="go">
      </form><input form="f" name="far" value="F"><input name="other" value="O"></main>`;
  });

  it("counts for each field of the form, but not for its buttons and for other fields", () => {
    const names = (is: boolean) =>
      Array.from(document.querySelectorAll<HTMLInputElement>("input[name], button")).filter((el) => isRedacted(el) === is).map((el) => el.name);
    expect(names(true)).toEqual(["getAttribute", "diag", "ill", "id", "pin", "ssn", "far"]);
    expect(names(false)).toEqual(["save", "go", "other"]);
  });

  it("the submit has no value, and the browser keeps what it can show again", () => {
    const data = { diag: "D", ill: true, id: "7", pin: "P", ssn: "S", far: "F", value: "3" };
    redactActionData($("form"), data, { storage, scope: "s" });
    expect(data).toMatchObject({ diag: mark("diag"), ill: mark("ill"), id: mark("id"), pin: mark("pin"), far: mark("far"), value: "3" });
    expect(JSON.stringify(data)).not.toMatch(/"[DPSF]"/);
    const kept = Array.from({ length: storage.length }, (_, i) => storage.getItem(storage.key(i)!));
    expect(kept.sort()).toEqual(["D", "F", "S"]);
  });

  it("the save of one field has no value", () => {
    const data = { far: "F" };
    redactActionData($("[name=far]"), data, { storage, scope: "s" });
    expect(data).toEqual({ far: mark("far") });
  });

  it("a different action keeps its data, also with the same names", () => {
    const data = { id: "9", diag: "x" };
    redactActionData($("[name=other]"), data, { storage, scope: "s" });
    expect(data).toEqual({ id: "9", diag: "x" });
  });

  it("an update fills the texts again, and leaves the form and its choices as they are", () => {
    for (const name of ["diag", "far", "id", "ill", "value", "health"]) storage.setItem(`lvt-redact:s:${name}`, "kept");
    hydrateRedactedTokens($("main"), { storage, scope: "s" });
    expect(["diag", "far", "id", "ill"].map((name) => $(`[name=${name}]`).value)).toEqual(["kept", "kept", "7", "on"]);
    expect($("[name=ill]").checked).toBe(true);
    expect($("button").textContent).toBe("x");
  });
});
