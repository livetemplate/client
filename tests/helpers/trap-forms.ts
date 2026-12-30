import path from "path";

/**
 * In each test, each form is a trap: it notes when the code of the client reads a property of it
 * without utils/read-node.ts. In a browser, `<input name="id">` takes the place of `form.id`, and
 * so does a field for each other name. jsdom does not do this, so a test with such a field proves
 * nothing. Here a read is a fault for each name, also if no field has it.
 */
const client = path.resolve(__dirname, "../..") + path.sep;
const reader = path.join(client, "utils/read-node.ts");
const found = new Set<string>();

/** The file with the code that reads the property. In jsdom, a form is a Proxy, whose code runs in between. */
function fileOf(trap: () => unknown): string {
  const { stackTraceLimit, prepareStackTrace } = Error;
  const at: { stack?: unknown } = {};
  Error.stackTraceLimit = 4;
  Error.prepareStackTrace = (_, calls) => calls.map((call) => call.getFileName()).find((name) => name && !name.endsWith("generated/HTMLFormElement.js")) ?? "";
  Error.captureStackTrace(at, trap);
  const file = String(at.stack);
  Object.assign(Error, { stackTraceLimit, prepareStackTrace });
  return file;
}

function note(name: string, trap: () => unknown): void {
  const file = fileOf(trap);
  if (!file.startsWith(client) || file === reader || /^(tests|node_modules)\b/.test(file.slice(client.length))) return;
  found.add(`${file.slice(client.length)} reads form.${name}`);
}

if (typeof HTMLFormElement !== "undefined") {
  const form = HTMLFormElement.prototype;
  const names = new Map<string, PropertyDescriptor>();
  for (let o = form; o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    for (const [name, property] of Object.entries(Object.getOwnPropertyDescriptors(o))) {
      if (!names.has(name)) names.set(name, property);
    }
  }
  names.forEach((property, name) => {
    const { get, set, value, enumerable } = property;
    Object.defineProperty(form, name, {
      configurable: true,
      enumerable,
      get: function read(this: HTMLFormElement): unknown {
        if (this !== form) note(name, read);
        return get ? get.call(this) : value;
      },
      set: function write(this: HTMLFormElement, to: unknown): void {
        if (this !== form) note(name, write as () => unknown);
        if (set) set.call(this, to);
        else Object.defineProperty(this, name, { value: to, configurable: true, enumerable, writable: true });
      },
    });
  });
  afterEach(() => {
    const all = [...found];
    found.clear();
    if (all.length) throw new Error(`Use utils/read-node.ts, because a field can hide this property:\n${all.join("\n")}`);
  });
}
