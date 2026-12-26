/**
 * Selects files, each with its name as its text or as given. In jsdom, a script
 * cannot do this, value stays empty, and form.reset() does not see these files.
 */
export function choose(input: HTMLInputElement, ...names: (string | File)[]): void {
  let files = names.map((file) => (typeof file === "string" ? new File([file], file) : file));
  const isFile = () => input.type === "file"; // a morph can change it
  Object.defineProperty(input, "files", {
    configurable: true,
    get: () => (isFile() ? files : null),
    set: (list) => (files = Array.from(list)),
  });
  Object.defineProperty(input, "value", {
    configurable: true,
    get: () => (!isFile() ? input.defaultValue : files.length > 0 ? `C:\\fakepath\\${files[0].name}` : ""),
    set: (value) => {
      if (!isFile()) return input.setAttribute("value", value);
      if (value !== "") throw new DOMException("a script cannot select a file", "InvalidStateError");
      files = [];
    },
  });
  input.form?.addEventListener("reset", () => (files = []));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

/** The names of the files that an input shows. */
export const chosen = (input: Element | null) =>
  Array.from((input as HTMLInputElement).files ?? [], (file) => file.name).join();

/** jsdom has no DataTransfer. */
(globalThis as any).DataTransfer ??= class {
  files: File[] = [];
  items = { add: (file: File) => this.files.push(file) };
};
