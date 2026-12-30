import { fileInputs } from "../dom/form-methods";
import { getAttribute, isInPage, matches } from "../utils/read-node";
import type { ExternalUploadMeta, FileMetadata, UploadMode } from "./types";

/** What core says about one file before its bytes go. */
export interface FileAnswer {
  /** Why core refuses the file. The other fields are then not there. */
  error?: string;
  mode?: UploadMode;
  /** Send it now, and not with the submit. */
  now?: boolean;
  /** Where the bytes of a direct upload go. */
  external?: ExternalUploadMeta;
  /** The record of a direct upload, for its end. */
  sealed?: string;
}

/** A file that the user chose in an input. */
export interface ChosenFile {
  readonly input: HTMLInputElement;
  readonly field: string;
  file: File;
  /**
   * "new" needs a start, and "asked" waits for its answer. "ready" goes with the next submit.
   * A "kept" file is on the server or in the storage, and has an id. "refused" is out of its input.
   */
  state: "new" | "asked" | "ready" | "sending" | "kept" | "refused";
  answer?: FileAnswer;
  /** The name of a kept file: the id from core, or the sealed record. */
  id?: string;
  /** The id is a sealed record, so it does not need the connection of the page. */
  isSealed?: boolean;
  /** Its bytes did not arrive. The next submit sends it again. */
  hasFailed?: boolean;
  /** "user": a new choice took its place. "update": the input is empty, and the bytes still go to the record of the choice. */
  goneBy?: "user" | "update";
  /** Stops the request with its bytes. */
  stop?: () => void;
}

/** The question to core about the new files of one choice. */
export interface FileStart {
  input: HTMLInputElement;
  field: string;
  files: ChosenFile[];
  /** All files that the input shows, also those that are kept. */
  count: number;
  /** The ids of the files that are not in the input any more. */
  replaces: string[];
}

/** The files of one input, as an action names them. */
export interface NamedFiles {
  field: string;
  /** In the sequence of the page. An empty one stands for the next file of this field in the body. */
  ids?: string[];
  /** In the mode Preview no byte leaves the browser. */
  previews?: FileMetadata[];
}

/** What a submit does next. Ask again after each answer about a file. */
export type SubmitStep =
  /** A file of the form did not arrive, so the action must not run. */
  | { does: "stop" }
  /** Send these starts and uploads, if there are any, and wait. */
  | { does: "wait"; starts: FileStart[]; uploads: ChosenFile[] }
  | { does: "send"; names: NamedFiles[]; body: ChosenFile[] };

interface Choice {
  files: ChosenFile[];
  /** Core possibly still keeps these files, which the input does not show. */
  old: string[];
}

/** The app declares a field with this name. */
const fieldOf = (input: HTMLInputElement): string => getAttribute(input, "lvt-upload") || getAttribute(input, "name") || "";

/** A browser makes a new File object for each choice. */
const isSameFile = (a: File, b: File): boolean =>
  a === b || (a.name === b.name && a.size === b.size && a.lastModified === b.lastModified);

const shownIn = (input: HTMLInputElement): File[] => Array.from(input.files ?? []);

/** Knows which files the user chose, how far they are, and which of them an action gets. */
export class FormFiles {
  private readonly choices = new Map<HTMLInputElement, Choice>();

  /**
   * The user chose files, or closed the dialog with the same ones (`cancel`). Gives the start
   * for those that core does not know yet.
   */
  choose(input: HTMLInputElement): FileStart | undefined {
    const { files } = this.of(input);
    for (const chosen of files) if (chosen.hasFailed) chosen.state = "new";
    return this.start(input);
  }

  /** The answer to a start, with one result for each file. Gives the files whose bytes go now. */
  answered({ input, files, replaces }: FileStart, answers: readonly FileAnswer[]): ChosenFile[] {
    const choice = this.of(input);
    choice.old = choice.old.filter((id) => !replaces.includes(id));
    return files.filter((chosen, i) => {
      if (chosen.state !== "asked" || chosen.goneBy === "user") return false;
      const answer = answers[i];
      if (!answer || answer.error) {
        if (answer) this.refuse(chosen);
        else this.failed(chosen);
        return false;
      }
      Object.assign(chosen, { answer, state: "ready" });
      return !!answer.now && answer.mode !== "preview";
    });
  }

  /** The bytes of a file go out alone. */
  sends(chosen: ChosenFile, stop: () => void): void {
    Object.assign(chosen, { state: "sending", stop });
  }

  /** The file arrived. In a storage or in a folder of the app, its sealed record is the id. */
  keeps(chosen: ChosenFile, id: string, isSealed = false): void {
    Object.assign(chosen, { state: "kept", id, isSealed, hasFailed: false, stop: undefined });
    if (chosen.goneBy) this.of(chosen.input).old.push(id);
  }

  /** The network or the storage failed. The input keeps the file. */
  failed(chosen: ChosenFile): void {
    sendAgain(chosen);
    chosen.hasFailed = true;
  }

  /** The file can never arrive: core refuses it, or the browser cannot read it any more. */
  refuse(chosen: ChosenFile): void {
    chosen.state = "refused";
    if (chosen.goneBy) return;
    const choice = this.of(chosen.input);
    choice.files = choice.files.filter((other) => other !== chosen);
    takeOut(chosen.input, chosen.file);
  }

  /** An update emptied the input. */
  emptied(input: HTMLInputElement): void {
    this.drop(this.of(input), () => false, "update");
  }

  /** The connection of the page closed, and with it went the files that only the page kept. */
  connectionLost(): void {
    for (const { files } of this.choices.values()) {
      for (const chosen of files) if (chosen.state === "kept" && !chosen.isSealed) sendAgain(chosen);
    }
  }

  /** Actions used these files. If an input still shows one, the next submit sends it again. */
  ended(ids: readonly string[]): void {
    for (const choice of this.choices.values()) {
      choice.old = choice.old.filter((id) => !ids.includes(id));
      for (const chosen of choice.files) if (chosen.id && ids.includes(chosen.id)) sendAgain(chosen);
    }
  }

  /** Call this before the client locks the form, because a field that is disabled then sends nothing. */
  submit(form: HTMLFormElement): FormSubmit {
    const inputs = fileInputs(form).filter((input) => fieldOf(input) && !matches(input, ":disabled"));
    for (const input of inputs) for (const chosen of this.of(input).files) chosen.hasFailed = false;
    return new FormSubmit(this, inputs);
  }

  /**
   * The files for an action that is no submit: those that already arrived, in the inputs of its
   * form, or in those without a form. It waits for nothing.
   */
  forAction(form: HTMLFormElement | null): NamedFiles[] {
    const inputs = [...this.choices.keys()].filter((input) => isInPage(input) && input.form === form);
    inputs.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    return namesOf(inputs.map((input) => this.filesIn(input).filter(({ state }) => state === "kept")));
  }

  /** The files that the input shows and that the client knows. */
  filesIn(input: HTMLInputElement): ChosenFile[] {
    const shown = shownIn(input);
    return this.of(input).files.filter(({ file }) => shown.some((other) => isSameFile(file, other)));
  }

  /** Compares the input with what is known of it, and asks for the new files. */
  start(input: HTMLInputElement): FileStart | undefined {
    const field = fieldOf(input);
    if (!field) return undefined;
    const choice = this.of(input);
    const known = [...choice.files];
    const files = shownIn(input).map((file): ChosenFile => {
      const at = known.findIndex((other) => other.field === field && isSameFile(other.file, file));
      if (at < 0) return { input, field, file, state: "new" };
      const [same] = known.splice(at, 1);
      if (same.state !== "sending") same.file = file;
      return same;
    });
    this.drop(choice, (chosen) => files.includes(chosen), "user");
    choice.files = files;
    const asked = files.filter(({ state }) => state === "new");
    if (!asked.length) return undefined;
    for (const chosen of asked) Object.assign(chosen, { state: "asked", hasFailed: false });
    return { input, field, files: asked, count: files.length, replaces: [...choice.old] };
  }

  private of(input: HTMLInputElement): Choice {
    let choice = this.choices.get(input);
    if (!choice) {
      for (const other of this.choices.keys()) if (!isInPage(other)) this.choices.delete(other);
      this.choices.set(input, (choice = { files: [], old: [] }));
    }
    return choice;
  }

  private drop(choice: Choice, stays: (chosen: ChosenFile) => boolean, goneBy: "user" | "update"): void {
    for (const chosen of choice.files) {
      if (stays(chosen)) continue;
      chosen.goneBy = goneBy;
      if (chosen.state === "kept") choice.old.push(chosen.id!);
      if (goneBy === "user") chosen.stop?.();
    }
    choice.files = choice.files.filter(stays);
  }
}

/** One submit of a form. It waits for the files of its own form only. */
export class FormSubmit {
  private readonly known = new Set<ChosenFile>();
  private body: ChosenFile[] = [];
  private isSecond = false;

  constructor(
    private readonly all: FormFiles,
    private readonly inputs: readonly HTMLInputElement[]
  ) {}

  next(): SubmitStep {
    // This is first, because a new start forgets that a file failed.
    const cannotGo = ({ state, hasFailed, goneBy, input }: ChosenFile) => state === "refused" || hasFailed || goneBy === "update" || !isInPage(input);
    if ([...this.known].some(cannotGo)) return { does: "stop" };
    const starts = this.inputs.map((input) => this.all.start(input)).filter((start) => start !== undefined);
    const inputs = this.inputs.map((input) => this.all.filesIn(input));
    const files = inputs.flat();
    for (const chosen of files) this.known.add(chosen);
    const uploads = files.filter(({ state, answer }) => state === "ready" && answer?.mode === "direct");
    if (uploads.length || files.some(({ state }) => state === "asked" || state === "sending")) return { does: "wait", starts, uploads };
    this.body = files.filter(({ state, answer }) => state === "ready" && answer?.mode !== "preview");
    return { does: "send", names: namesOf(inputs), body: this.body };
  }

  /** Core refused the form, and keeps the files that came with it. The ids have the sequence of the body. */
  keeps(ids: readonly string[]): void {
    if (ids.length === this.body.length) this.body.forEach((chosen, i) => this.all.keeps(chosen, ids[i]));
  }

  /** Core does not have these files any more, and did nothing. False if a second try makes no sense. */
  missing(ids: readonly string[]): boolean {
    const lost = [...this.known].filter(({ id }) => id !== undefined && ids.includes(id));
    if (this.isSecond || !lost.length) return false;
    this.isSecond = true;
    lost.forEach(sendAgain);
    return true;
  }
}

/** The address of a direct upload has an end, so its file needs a new start. */
function sendAgain(chosen: ChosenFile): void {
  const { answer } = chosen;
  Object.assign(chosen, { state: answer && answer.mode !== "direct" ? "ready" : "new", id: undefined, stop: undefined });
}

function namesOf(inputs: readonly ChosenFile[][]): NamedFiles[] {
  return inputs.filter((files) => files.length > 0).map((files) => {
    const [{ field, answer }] = files;
    if (answer?.mode !== "preview") return { field, ids: files.map(({ id }) => id ?? "") };
    return { field, previews: files.map(({ file: { name, type, size } }) => ({ name, type, size })) };
  });
}

/** Chrome has no way to remove one file, so the input gets a new list of the others. */
function takeOut(input: HTMLInputElement, file: File): void {
  const others = shownIn(input);
  const at = others.findIndex((other) => isSameFile(other, file));
  if (at < 0) return;
  others.splice(at, 1);
  input.value = "";
  if (!others.length) return;
  const rest = new DataTransfer();
  for (const other of others) rest.items.add(other);
  input.files = rest.files;
}
