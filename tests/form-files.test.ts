/** Which files a submit sends, which ones it names, and what a different action gets. */
import { FormFiles, type ChosenFile, type FileAnswer, type FileStart, type FormSubmit, type SubmitStep } from "../upload/form-files";
import { choose, chosen } from "./helpers/choose-file";

let files: FormFiles;
let stopped: string[];

beforeEach(() => {
  files = new FormFiles();
  stopped = [];
});

const page = (html: string) => void (document.body.innerHTML = html);
const input = (name = "photo") => document.querySelector<HTMLInputElement>(`[name="${name}"],[lvt-upload="${name}"]`)!;
const form = (id = "f") => document.getElementById(id) as HTMLFormElement;
const FORM = `<form id="f"><input type="file" name="photo" multiple></form>`;

const VOLUME: FileAnswer = { mode: "volume" };
const NOW: FileAnswer = { mode: "volume", now: true };
const DIRECT: FileAnswer = { mode: "direct", now: true, sealed: "S" };
const PREVIEW: FileAnswer = { mode: "preview" };

const namesIn = (list: ChosenFile[]) => list.map(({ file }) => file.name);
const about = (start: FileStart | undefined) => start && { files: namesIn(start.files), count: start.count, replaces: start.replaces };

const named = (name: string) => new File([name], name, { lastModified: 1 });
/** The user chooses files, and core answers. Gives the files that go now. */
function pick(el: HTMLInputElement, answer: FileAnswer, ...names: (string | File)[]): ChosenFile[] {
  choose(el, ...names.map((name) => (typeof name === "string" ? named(name) : name)));
  return answers(files.choose(el)!, answer);
}
const answers = (start: FileStart, answer: FileAnswer) => files.answered(start, start.files.map(() => answer));
/** The bytes of these files arrive. */
const arrive = (list: ChosenFile[], isSealed = false) => list.forEach((one) => files.keeps(one, `id-${one.file.name}`, isSealed));
const sends = (list: ChosenFile[]) => list.forEach((one) => files.sends(one, () => stopped.push(one.file.name)));

/** What the submit does, in one line. */
function step(submit: FormSubmit): unknown {
  const next: SubmitStep = submit.next();
  if (next.does === "wait") return { starts: next.starts.map((start) => namesIn(start.files)), uploads: namesIn(next.uploads) };
  return next.does === "stop" ? "stop" : { names: next.names, body: namesIn(next.body) };
}

describe("a submit", () => {
  it("names the kept files, and has the others in its body, in the sequence of the page", () => {
    page(FORM);
    const list = pick(input(), NOW, "a", "b", "c");
    expect(namesIn(list)).toEqual(["a", "b", "c"]);
    sends(list);
    arrive([list[0], list[2]]);
    files.failed(list[1]);
    expect(step(files.submit(form()))).toEqual({ names: [{ field: "photo", ids: ["id-a", "", "id-c"] }], body: ["b"] });
  });

  it("sends a file of a usual input itself, and names nothing for an empty input", () => {
    page(`<form id="f"><input type="file" name="photo"><input type="file" name="doc"></form>`);
    expect(pick(input(), VOLUME, "a")).toEqual([]);
    expect(step(files.submit(form()))).toEqual({ names: [{ field: "photo", ids: [""] }], body: ["a"] });
  });

  it("waits for a start and for the bytes of its form, and not for those of a different form", () => {
    page(`${FORM}<form id="g"><input type="file" name="doc"></form>`);
    choose(input("doc"), "x");
    files.choose(input("doc"));
    choose(input(), "a");
    const start = files.choose(input())!;
    const submit = files.submit(form());
    expect(step(submit)).toEqual({ starts: [], uploads: [] });
    const list = answers(start, NOW);
    sends(list);
    expect(step(submit)).toEqual({ starts: [], uploads: [] });
    arrive(list);
    expect(step(submit)).toEqual({ names: [{ field: "photo", ids: ["id-a"] }], body: [] });
  });

  it("asks for the files that the browser said nothing about", () => {
    page(FORM);
    choose(input(), "a");
    const submit = files.submit(form());
    const next = submit.next();
    expect(next).toMatchObject({ does: "wait", uploads: [] });
    if (next.does === "wait") answers(next.starts[0], VOLUME);
    expect(step(submit)).toMatchObject({ body: ["a"] });
  });

  it("sends a direct upload to the storage first, also from a usual input", () => {
    page(FORM);
    pick(input(), { ...DIRECT, now: false }, "a");
    const submit = files.submit(form());
    const next = submit.next();
    expect(next).toMatchObject({ does: "wait", starts: [] });
    if (next.does !== "wait") return;
    expect(namesIn(next.uploads)).toEqual(["a"]);
    sends(next.uploads);
    expect(step(submit)).toEqual({ starts: [], uploads: [] });
    files.keeps(next.uploads[0], "S", true);
    expect(step(submit)).toEqual({ names: [{ field: "photo", ids: ["S"] }], body: [] });
  });

  it("has only the name, the type and the size of a preview", () => {
    page(FORM);
    expect(pick(input(), { ...PREVIEW, now: true }, new File(["abc"], "a.png", { type: "image/png" }))).toEqual([]);
    expect(step(files.submit(form()))).toEqual({ names: [{ field: "photo", previews: [{ name: "a.png", type: "image/png", size: 3 }] }], body: [] });
  });

  it("takes an input with form=, and none that is disabled or has no field", () => {
    page(`${FORM}<input type="file" lvt-upload="doc" form="f"><form id="g"><input type="file" name="other"></form>`);
    form().insertAdjacentHTML("beforeend", `<fieldset disabled><input type="file" name="off"></fieldset><input type="file" class="none">`);
    for (const el of document.querySelectorAll<HTMLInputElement>("input")) choose(el, el.name || "x");
    expect(files.choose(document.querySelector<HTMLInputElement>(".none")!)).toBeUndefined();
    const submit = files.submit(form());
    expect(step(submit)).toEqual({ starts: [["photo"], ["x"]], uploads: [] });
  });

  it("still takes its inputs when the client locks the form", () => {
    page(`<form id="f"><fieldset><input type="file" name="photo"></fieldset></form>`);
    const list = pick(input(), NOW, "a");
    sends(list);
    const submit = files.submit(form());
    document.querySelector("fieldset")!.disabled = true;
    arrive(list);
    expect(step(submit)).toMatchObject({ names: [{ field: "photo", ids: ["id-a"] }] });
  });
});

describe("a file that does not arrive", () => {
  it("stops the submit that waits, stays in the input, and goes with the next submit", () => {
    page(FORM);
    const list = pick(input(), NOW, "a");
    sends(list);
    const submit = files.submit(form());
    step(submit);
    files.failed(list[0]);
    expect(step(submit)).toBe("stop");
    expect(chosen(input())).toBe("a");
    expect(step(files.submit(form()))).toMatchObject({ body: ["a"] });
  });

  it("goes with a later submit that also waits for a different file", () => {
    page(FORM);
    const [a, b] = pick(input(), NOW, "a", "b");
    sends([a, b]);
    files.failed(a);
    const submit = files.submit(form());
    expect(step(submit)).toEqual({ starts: [], uploads: [] });
    arrive([b]);
    expect(step(submit)).toEqual({ names: [{ field: "photo", ids: ["", "id-b"] }], body: ["a"] });
  });

  it("needs a new start for the storage, because the address has an end", () => {
    page(FORM);
    const list = pick(input(), DIRECT, "a");
    sends(list);
    files.failed(list[0]);
    expect(step(files.submit(form()))).toEqual({ starts: [["a"]], uploads: [] });
  });

  it("stops the submit that waits for the storage, or for the answer to a start", () => {
    page(FORM);
    const list = pick(input(), DIRECT, "a");
    sends(list);
    let submit = files.submit(form());
    expect(step(submit)).toEqual({ starts: [], uploads: [] });
    files.failed(list[0]);
    expect(step(submit)).toBe("stop");
    submit = files.submit(form());
    const next = submit.next();
    expect(next).toMatchObject({ does: "wait", starts: [{ files: list }] });
    if (next.does === "wait") files.answered(next.starts[0], []);
    expect(step(submit)).toBe("stop");
    expect(step(files.submit(form()))).toEqual({ starts: [["a"]], uploads: [] });
  });

  it("does not lose its new start when a different file stops the submit", () => {
    page(`<form id="f"><input type="file" name="photo"><input type="file" name="doc"></form>`);
    choose(input("doc"), "big");
    const start = files.choose(input("doc"))!;
    const list = pick(input(), DIRECT, "a");
    sends(list);
    const submit = files.submit(form());
    step(submit);
    files.failed(list[0]);
    files.answered(start, [{ error: "too large" }]);
    expect(step(submit)).toBe("stop");
    expect(step(files.submit(form()))).toEqual({ starts: [["a"]], uploads: [] });
  });

  it("is new again after a start without an answer", () => {
    page(FORM);
    choose(input(), "a");
    const start = files.choose(input())!;
    expect(files.answered(start, [])).toEqual([]);
    expect(step(files.submit(form()))).toEqual({ starts: [["a"]], uploads: [] });
  });

  it("goes out of the input if core refuses it. The submit that waits stops, and the next one runs without it", () => {
    page(FORM);
    choose(input(), "a", "big");
    const start = files.choose(input())!;
    const submit = files.submit(form());
    step(submit);
    files.answered(start, [VOLUME, { error: "larger than 5 MB" }]);
    expect(chosen(input())).toBe("a");
    expect(step(submit)).toBe("stop");
    expect(step(files.submit(form()))).toEqual({ names: [{ field: "photo", ids: [""] }], body: ["a"] });
    choose(input(), "big");
    expect(about(files.choose(input()))).toEqual({ files: ["big"], count: 1, replaces: [] });
  });

  it("stops the submit if an update took the file or the input away", () => {
    page(FORM);
    sends(pick(input(), NOW, "a"));
    const one = files.submit(form());
    step(one);
    input().value = "";
    files.emptied(input());
    expect(step(one)).toBe("stop");
    expect(stopped).toEqual([]);
  });

  it("stops the submit if its input goes", () => {
    page(FORM);
    pick(input(), VOLUME, "a");
    const submit = files.submit(form());
    expect(step(submit)).toMatchObject({ body: ["a"] });
    input().remove();
    expect(step(submit)).toBe("stop");
  });
});

describe("a file that core does not have any more", () => {
  const kept = (answer: FileAnswer, isSealed = false) => {
    page(FORM);
    const list = pick(input(), answer, "a", "b");
    sends(list);
    arrive(list, isSealed);
    const submit = files.submit(form());
    expect(step(submit)).toMatchObject({ names: [{ ids: ["id-a", "id-b"] }], body: [] });
    return submit;
  };

  it("goes again with the submit, one time", () => {
    const submit = kept(NOW);
    expect(submit.missing(["id-b"])).toBe(true);
    expect(step(submit)).toEqual({ names: [{ field: "photo", ids: ["id-a", ""] }], body: ["b"] });
    expect(submit.missing(["id-a"])).toBe(false);
  });

  it("goes to the storage again if it was there", () => {
    const submit = kept(DIRECT, true);
    expect(submit.missing(["id-a", "id-b"])).toBe(true);
    expect(step(submit)).toEqual({ starts: [["a", "b"]], uploads: [] });
  });

  it("is one that the page does not know", () => {
    expect(kept(NOW).missing(["other"])).toBe(false);
  });

  it.each([[false, ["a", "b"]], [true, []]])("after the connection closed. With a sealed record: %s", (isSealed, body) => {
    kept(NOW, isSealed);
    files.connectionLost();
    expect(step(files.submit(form()))).toMatchObject({ body });
  });
});

describe("after an action", () => {
  it("a file that it used goes again if the input still shows it", () => {
    page(FORM);
    const list = pick(input(), NOW, "a");
    arrive(list);
    files.ended(["id-a"]);
    expect(files.forAction(form())).toEqual([]);
    expect(step(files.submit(form()))).toMatchObject({ names: [{ ids: [""] }], body: ["a"] });
  });

  it("the files of a refused form are kept", () => {
    page(FORM);
    pick(input(), VOLUME, "a", "b");
    const submit = files.submit(form());
    step(submit);
    submit.keeps(["1", "2"]);
    expect(step(files.submit(form()))).toEqual({ names: [{ field: "photo", ids: ["1", "2"] }], body: [] });
  });
});

describe("a different action", () => {
  it("gets the files that arrived in its form, or in the inputs without a form, and waits for nothing", () => {
    page(`<input type="file" name="b"><input type="file" name="a">${FORM}`);
    for (const name of ["a", "b", "photo"]) arrive(pick(input(name), NOW, name));
    choose(input("a"), named("a"), named("slow"));
    sends(answers(files.choose(input("a"))!, NOW));
    expect(files.forAction(null)).toEqual([{ field: "b", ids: ["id-b"] }, { field: "a", ids: ["id-a"] }]);
    expect(files.forAction(form())).toEqual([{ field: "photo", ids: ["id-photo"] }]);
    input("b").remove();
    expect(files.forAction(null)).toEqual([{ field: "a", ids: ["id-a"] }]);
  });

  it("gets no preview, and nothing that the input does not show", () => {
    page(`<input type="file" name="a"><input type="file" name="b">`);
    pick(input("a"), PREVIEW, "a");
    arrive(pick(input("b"), NOW, "b"));
    input("b").value = "";
    expect(files.forAction(null)).toEqual([]);
  });
});

describe("a new choice", () => {
  it("replaces the old one, stops its request and names the old ids until core has them", () => {
    page(FORM);
    const [a, b] = pick(input(), NOW, "a", "b");
    arrive([a]);
    sends([b]);
    choose(input(), "c");
    const start = files.choose(input())!;
    expect(stopped).toEqual(["b"]);
    expect(about(start)).toEqual({ files: ["c"], count: 1, replaces: ["id-a"] });
    files.failed(start.files[0]);
    const again = files.choose(input())!;
    expect(about(again)).toEqual({ files: ["c"], count: 1, replaces: ["id-a"] });
    answers(again, NOW);
    choose(input(), "d");
    expect(about(files.choose(input()))).toEqual({ files: ["d"], count: 1, replaces: [] });
  });

  it("before the answer: the old answer sends nothing", () => {
    page(FORM);
    choose(input(), "large");
    const old = files.choose(input())!;
    choose(input(), "small");
    const start = files.choose(input())!;
    expect(answers(old, NOW)).toEqual([]);
    expect(files.answered(old, [{ error: "no" }])).toEqual([]);
    expect(chosen(input())).toBe("small");
    expect(namesIn(answers(start, NOW))).toEqual(["small"]);
  });

  it("of the same file does nothing, but not if the file failed or changed on the disk", () => {
    page(FORM);
    const at = (text: string, lastModified: number) => new File([text], "a", { lastModified });
    const list = pick(input(), NOW, at("x", 1));
    arrive(list);
    choose(input(), at("x", 1));
    expect(files.choose(input())).toBeUndefined();
    choose(input(), at("x", 2));
    const start = files.choose(input())!;
    expect(about(start)).toEqual({ files: ["a"], count: 1, replaces: ["id-a"] });
    files.failed(answers(start, NOW)[0]);
    expect(about(files.choose(input()))).toMatchObject({ files: ["a"] });
  });

  it("with an old file and a new one asks only for the new one", () => {
    page(FORM);
    arrive(pick(input(), NOW, new File(["a"], "a", { lastModified: 1 })));
    choose(input(), new File(["a"], "a", { lastModified: 1 }), "b");
    expect(about(files.choose(input()))).toEqual({ files: ["b"], count: 2, replaces: [] });
  });

  it("of the same file for the next record stays, if core refuses it for the old one", () => {
    page(FORM);
    choose(input(), named("a"));
    const old = files.choose(input())!;
    input().value = "";
    files.emptied(input());
    choose(input(), named("a"));
    expect(answers(files.choose(input())!, VOLUME)).toEqual([]);
    answers(old, { error: "no" });
    expect(chosen(input())).toBe("a");
    expect(step(files.submit(form()))).toMatchObject({ body: ["a"] });
  });

  it("after an update emptied the input: the bytes still go, and the next start names them", () => {
    page(FORM);
    choose(input(), "ann");
    const start = files.choose(input())!;
    input().value = "";
    files.emptied(input());
    const list = answers(start, NOW);
    expect(namesIn(list)).toEqual(["ann"]);
    sends(list);
    arrive(list);
    expect(stopped).toEqual([]);
    expect(step(files.submit(form()))).toEqual({ names: [], body: [] });
    choose(input(), "bob");
    expect(about(files.choose(input()))).toEqual({ files: ["bob"], count: 1, replaces: ["id-ann"] });
  });
});
