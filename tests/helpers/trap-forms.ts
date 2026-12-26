/**
 * Makes each form in `root` throw when a script reads a property of it. In Chrome, one
 * such read makes each later move of a form slow: see utils/read-node.ts.
 */
export function trapForms(root: ParentNode): void {
  root.querySelectorAll("form").forEach((form) => {
    const names = new Set<string>();
    for (let o = Object.getPrototypeOf(form); o !== Object.prototype; o = Object.getPrototypeOf(o)) {
      Object.getOwnPropertyNames(o).forEach((name) => names.add(name));
    }
    names.delete("constructor");
    for (const name of names) {
      const real = Reflect.get(form, name);
      Object.defineProperty(form, name, {
        configurable: true,
        get: () => {
          const error = new Error(`form.${name}`);
          // The selectors and the XPath of jsdom are scripts too. Those of a browser are not.
          if (/nwsapi|xpath/.test(error.stack!)) return real;
          throw error;
        },
      });
    }
  });
}
