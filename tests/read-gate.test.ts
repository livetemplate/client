/**
 * @jest-environment node
 *
 * `<input name="id">` hides `form.id`, and Chrome gets slow when a script reads a property of a
 * form. So only utils/read-node.ts reads a property of an element that can be a form. This test
 * finds each other place in the source. tests/helpers/trap-forms.ts finds the ones that hide
 * behind an `any`, when a test runs them.
 */
import path from "path";
import ts from "typescript";

const root = path.resolve(__dirname, "..");
const reader = path.join(root, "utils/read-node.ts");
const config = ts.parseJsonConfigFileContent(
  { ...ts.readConfigFile(path.join(root, "tsconfig.json"), ts.sys.readFile).config, include: ["**/*.ts"], exclude: ["node_modules", "dist", "tests"] },
  ts.sys,
  root
);

/** The places in these files that read a property of a form. `extra` is a file that is not on the disk. */
function directReads(extra?: string): string[] {
  const planted = path.join(root, "planted.ts");
  const host = ts.createCompilerHost(config.options);
  const { getSourceFile, fileExists } = host;
  if (extra !== undefined) {
    host.fileExists = (name) => name === planted || fileExists(name);
    host.getSourceFile = (name, ...rest) =>
      name === planted ? ts.createSourceFile(name, extra, ts.ScriptTarget.ES2020, true) : getSourceFile(name, ...rest);
  }
  const program = ts.createProgram(extra === undefined ? config.fileNames : [planted], { ...config.options, noEmit: true }, host);
  const checker = program.getTypeChecker();
  const files = program
    .getSourceFiles()
    .filter(({ fileName, isDeclarationFile }) => !isDeclarationFile && path.resolve(fileName) !== reader && (extra === undefined || fileName === planted));
  const typeOf = (name: string) => checker.getDeclaredTypeOfSymbol(checker.resolveName(name, files[0], ts.SymbolFlags.Type, false)!);
  const [form, target] = [typeOf("HTMLFormElement"), typeOf("EventTarget")];

  const canBeForm = (type: ts.Type): boolean =>
    (type.isUnion() ? type.types : [type]).some((part) => {
      if (!(part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection | ts.TypeFlags.TypeParameter))) return false;
      const real = checker.getApparentType(part);
      return checker.isTypeAssignableTo(form, real) && checker.isTypeAssignableTo(real, target);
    });
  /** A cast changes no element, so `(el as HTMLInputElement).type` can still read a form. */
  const isForm = (value: ts.Expression): boolean => {
    while (ts.isParenthesizedExpression(value) || ts.isNonNullExpression(value)) value = value.expression;
    return canBeForm(checker.getTypeAtLocation(value)) || (ts.isAsExpression(value) && isForm(value.expression));
  };
  const isPrototype = (value: ts.Expression): boolean => /^(EventTarget|Node|Element|HTMLElement|HTMLFormElement)\.prototype$/.test(value.getText());

  const found: string[] = [];
  for (const file of files) {
    const visit = (node: ts.Node): void => {
      const isRead =
        ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) && (isForm(node.expression) || isPrototype(node.expression))) ||
        (ts.isObjectBindingPattern(node) && (canBeForm(checker.getTypeAtLocation(node)) || (ts.isVariableDeclaration(node.parent) && !!node.parent.initializer && isForm(node.parent.initializer)))) ||
        (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword && isForm(node.right) && !isPrototype(node.right));
      if (isRead) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart());
        found.push(`${path.relative(root, file.fileName)}:${line + 1} ${node.getText().replace(/\s+/g, " ").slice(0, 80)}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return found;
}

it("only utils/read-node.ts reads a property of an element that can be a form", () => {
  expect(directReads()).toEqual([]);
});

it("finds each way to read it", () => {
  const lines = [
    `el.id;`,
    `el.parentElement?.closest("a");`,
    `form.elements;`,
    `form["id"];`,
    `(el as any).id;`,
    `(el as { mine?: string }).mine;`,
    `(el as HTMLInputElement).type;`,
    `(form as unknown as { mine: string }).mine;`,
    `const { id } = form;`,
    `const { mine } = el as any;`,
    `form.onsubmit = null;`,
    `"id" in el;`,
    `target?.dispatchEvent(new Event("x"));`,
    `[el].map(({ tagName }) => tagName);`,
    `Element.prototype.getAttribute.call(el, "id");`,
  ];
  const right = [`input.value;`, `el instanceof HTMLButtonElement && el.name;`, `document.title;`, `signal.aborted;`, `list.length;`, `"moveBefore" in Element.prototype;`];
  const start = `export function planted(el: Element, form: HTMLFormElement, input: HTMLInputElement, target: EventTarget | null, signal: AbortSignal, list: string[]) {`;
  const places = directReads([start, ...[...lines, ...right].map((line) => `{ ${line} }`), `}`].join("\n"));
  expect([...new Set(places.map((place) => Number(/:(\d+)/.exec(place)![1]) - 2))]).toEqual(lines.map((_, i) => i));
});
