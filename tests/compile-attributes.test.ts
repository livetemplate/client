/**
 * @jest-environment node
 */

import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "fs/promises";
import fsPromises = require("fs/promises");
import { tmpdir } from "os";
import { join, relative } from "path";
import { JSDOM } from "jsdom";
import ts from "typescript";
import {
  compileAttributes,
  findAttributeNames,
  generateEntry,
} from "../compiler/compile-attributes";
import type { ClientOnlyAttributeManifest } from "../compiler/types";

const manifest: ClientOnlyAttributeManifest = {
  attributes: [
    { name: "lvt-x:photo-zoom", module: "./attributes/photo-zoom.js", kind: "element" },
    {
      name: "lvt-x:sounds",
      module: "./attributes/sound.js",
      kind: "page",
      after: ["lvt-x:photo-zoom"],
    },
    {
      name: "lvt-x:scenes",
      module: "./attributes/scenes.js",
      kind: "page",
      after: ["lvt-x:photo-zoom", "lvt-x:sounds"],
    },
  ],
};

describe("compile-time client-only attributes", () => {
  it("emits only used attribute modules", () => {
    const { code, used } = generateEntry(
      manifest,
      '<body lvt-x:sounds="enabled"><main lvt-x:scenes="enabled"></main></body>',
    );
    expect(used).toEqual(["lvt-x:sounds", "lvt-x:scenes"]);
    expect(code).not.toContain("photo-zoom.js");
    expect(code).toContain("if (attribute0Elements.length > 0)");
    expect(code).toContain("attribute0.setup({");
    expect(code).toContain("attribute1.setup({");
    expect(code.indexOf("attribute0.setup({")).toBeLessThan(code.indexOf("attribute1.setup({"));
  });

  it("uses dependencies rather than manifest order for initialization", () => {
    const reordered: ClientOnlyAttributeManifest = {
      attributes: [manifest.attributes[2], manifest.attributes[1], manifest.attributes[0]],
    };
    const { code, used } = generateEntry(
      reordered,
      "<div lvt-x:photo-zoom></div><body lvt-x:sounds></body><main lvt-x:scenes></main>",
    );
    expect(used).toEqual(["lvt-x:photo-zoom", "lvt-x:sounds", "lvt-x:scenes"]);
    const photo = code.indexOf(".onElementAdded(element, {");
    const sound = code.indexOf("attribute1.setup({");
    const scenes = code.indexOf("attribute2.setup({");
    expect(photo).toBeLessThan(sound);
    expect(sound).toBeLessThan(scenes);
  });

  it("gives element handlers a value getter and page-lifetime signal", () => {
    const { code } = generateEntry(manifest, '<div lvt-x:photo-zoom="enabled"></div>');
    expect(code).toContain(".onElementAdded(element, {");
    expect(code).toContain("get value() { return element.getAttribute(\"lvt-x:photo-zoom\") ?? ''; }");
    expect(code).toContain("signal: attributeController.signal");
    expect(code).toContain(String.raw`[lvt-x\\:photo-zoom]`);
    expect(code).not.toContain("pagehide");
  });

  it("rejects unknown attributes", () => {
    expect(() => generateEntry(manifest, '<div lvt-x:missing="enabled"></div>'))
      .toThrow(/No client-only attribute module registered for: lvt-x:missing/);
  });

  it("rejects missing manifest attributes and unregistered dependencies", () => {
    expect(() => generateEntry({} as ClientOnlyAttributeManifest, ""))
      .toThrow(/must contain an attributes array/);
    expect(() => generateEntry({
      attributes: [
        {
          name: "lvt-x:scenes",
          module: "./attributes/scenes.js",
          kind: "page",
          after: ["lvt-x:missing"],
        },
      ],
    }, '<main lvt-x:scenes></main>')).toThrow(/depends on unregistered attribute lvt-x:missing/);
  });

  it("ignores HTML and Go template comments", () => {
    const template = `
      <!-- <div lvt-x:photo-zoom> -->
      {{/* <div lvt-x:sounds> */}}
      <main lvt-x:scenes="enabled"></main>
    `;
    expect(Array.from(findAttributeNames(template))).toEqual(["lvt-x:scenes"]);
    expect(generateEntry(manifest, template).used).toEqual(["lvt-x:scenes"]);
  });

  it("handles consecutive low surrogates without crashing", () => {
    const pair = String.fromCharCode(0xdc00, 0xdc00);
    const template = `<div data-pair="${pair}" title="{{.Name}} lvt-x:sounds" lvt-x:photo-zoom></div>`;
    expect(Array.from(findAttributeNames(template))).toEqual(["lvt-x:photo-zoom"]);
  });

  it("preserves marker offsets after a valid surrogate pair", () => {
    const pair = String.fromCharCode(0xd83d, 0xde00);
    const template = `<div data-pair="${pair}" title="{{.Name}} lvt-x:sounds" lvt-x:photo-zoom></div>`;
    expect(Array.from(findAttributeNames(template))).toEqual(["lvt-x:photo-zoom"]);
  });

  it("handles Go actions without hiding adjacent HTML attributes", () => {
    const template = `
      {{if .Enabled}}<div {{if .Photo}} lvt-x:photo-zoom{{end}} title="{{.Name}} lvt-x:sounds">
      <main lvt-x:scenes></main></div>{{end}}
    `;
    expect(Array.from(findAttributeNames(template))).toEqual([
      "lvt-x:photo-zoom",
      "lvt-x:scenes",
    ]);
  });

  it("rejects conditional fusion and ignores action text in raw regions", () => {
    expect(() => findAttributeNames(
      "<div title={{if .X}}foo{{else}} lvt-x:photo-zoom{{end}}></div>",
    )).toThrow(/unquoted attribute values/);
    expect(() => findAttributeNames(
      "<div {{if .X}}lvt-x:photo-zoom{{else}}title=foo{{end}}></div>",
    )).toThrow(/tag or attribute names/);
    expect(() => findAttributeNames(
      '<div title="{{if .X}}" lvt-x:a{{else}} title="{{end}}></div>',
    )).toThrow(/quoted attribute values/);
    expect(() => findAttributeNames(
      "<!--{{if .X}}--><div lvt-x:a></div>{{else}}<div lvt-x:b></div>-->{{end}}",
    )).toThrow(/raw text, HTML comments/);
    expect(Array.from(findAttributeNames(
      '<script>const x="{{";</script><div lvt-x:photo-zoom></div>',
    ))).toEqual(["lvt-x:photo-zoom"]);
    expect(Array.from(findAttributeNames(
      "<!-- {{ unclosed <div lvt-x:sounds> --><div lvt-x:photo-zoom></div>",
    ))).toEqual(["lvt-x:photo-zoom"]);
    expect(Array.from(findAttributeNames(
      "<title>{{.Catalog.Title}}</title><div lvt-x:photo-zoom></div>",
    ))).toEqual(["lvt-x:photo-zoom"]);
    expect(() => findAttributeNames(
      "<script></scr{{.X}}ipt><div lvt-x:photo-zoom></div>",
    )).toThrow(/raw text/);
    expect(Array.from(findAttributeNames(
      "<xmp>{{ unclosed </xmp><div lvt-x:photo-zoom></div>",
    ))).toEqual(["lvt-x:photo-zoom"]);
  });

  it("handles Go comment trim markers and comment contents", () => {
    const template = `
      {{/* c */ -}} <div lvt-x:photo-zoom></div>
      {{- /* don't */}} <main lvt-x:scenes></main>
      {{- /* }} <div lvt-x:sounds></div> */ -}}
    `;
    expect(Array.from(findAttributeNames(template))).toEqual([
      "lvt-x:photo-zoom",
      "lvt-x:scenes",
    ]);
    expect(Array.from(findAttributeNames(
      "<script></scr{{- /*c*/ -}}ipt><div lvt-x:photo-zoom></div>",
    ))).toEqual(["lvt-x:photo-zoom"]);
    expect(Array.from(findAttributeNames(
      "<!--<div lvt-x:sounds></div>--{{/*c*/}}><div lvt-x:scenes></div>",
    ))).toEqual(["lvt-x:scenes"]);
  });

  it("does not join or split markers across Go actions", () => {
    expect(Array.from(findAttributeNames(
      "<div title=foo{{/*c*/}}lvt-x:photo-zoom></div>",
    ))).toEqual([]);
    expect(Array.from(findAttributeNames(
      "<div lvt-x{{/*c*/}}:photo-zoom></div>",
    ))).toEqual(["lvt-x:photo-zoom"]);
    expect(() => findAttributeNames(
      '<div title=foo{{ " " }}lvt-x:photo-zoom></div>',
    )).toThrow(/unquoted attribute values/);
    expect(() => findAttributeNames(
      "<div lvt-x{{.Suffix}}></div>",
    )).toThrow(/attribute names/);
    expect(Array.from(findAttributeNames(
      "<div title=foo{{/*c*/ -}}\f lvt-x:photo-zoom></div>",
    ))).toEqual(["lvt-x:photo-zoom"]);
    expect(Array.from(findAttributeNames(
      "<div {{/*c*/ -}}\u00a0lvt-x:photo-zoom></div>",
    ))).toEqual([]);
    expect(() => findAttributeNames(
      "<div title=\u00a0\"{{.X}} lvt-x:sounds lvt-x:photo-zoom></div>",
    )).toThrow(/unquoted attribute values/);
  });

  it("supports fragment partials and ignores inert template contents", () => {
    expect(Array.from(findAttributeNames("<tr lvt-x:photo-zoom></tr>")))
      .toEqual(["lvt-x:photo-zoom"]);
    expect(Array.from(findAttributeNames(
      "<template><button lvt-x:photo-zoom></button></template><div lvt-x:scenes></div>",
    ))).toEqual(["lvt-x:scenes"]);
    expect(Array.from(findAttributeNames(
      "<html><body><tr lvt-x:photo-zoom></tr></body></html>",
    ))).toEqual([]);
  });

  it("scans actual HTML attributes instead of prose, values, and raw text", () => {
    const template = `
      <p>Use lvt-x:photo-zoom to zoom photos</p>
      <div title="a lvt-x:sounds b"></div>
      <script>const marker = " lvt-x:scenes ";</script>
      <style>.marker::after { content: "lvt-x:photo-zoom"; }</style>
      <pre>literal lvt-x:sounds and &lt;div lvt-x:photo-zoom&gt;</pre>
      <main lvt-x:scenes="enabled"></main>
    `;
    expect(Array.from(findAttributeNames(template))).toEqual(["lvt-x:scenes"]);
  });

  it("matches parse5 for plaintext, CDATA, and quoted angle brackets", () => {
    expect(Array.from(findAttributeNames(
      '<div title="1 > 0" lvt-x:photo-zoom></div>',
    ))).toEqual(["lvt-x:photo-zoom"]);
    expect(Array.from(findAttributeNames(
      "<![CDATA[<div lvt-x:sounds></div>]]><div lvt-x:photo-zoom></div>",
    ))).toEqual(["lvt-x:photo-zoom"]);
    expect(Array.from(findAttributeNames(
      "<plaintext><div lvt-x:sounds></div></plaintext><div lvt-x:photo-zoom></div>",
    ))).toEqual([]);
  });

  it("matches HTML attribute names and manifest names case-insensitively", () => {
    const mixedCase: ClientOnlyAttributeManifest = {
      attributes: [
        { name: "lvt-x:Photo-Zoom", module: "./attributes/photo.js", kind: "element" },
      ],
    };
    const { code, used } = generateEntry(mixedCase, "<div LVT-X:PHOTO-ZOOM></div>");
    expect(used).toEqual(["lvt-x:photo-zoom"]);
    expect(code).toContain('getAttribute("lvt-x:photo-zoom")');
    expect(() => generateEntry({
      attributes: [
        { name: "lvt-x:copy", module: "./attributes/one.js", kind: "page" },
        { name: "LVT-X:COPY", module: "./attributes/two.js", kind: "page" },
      ],
    }, "")).toThrow(/Duplicate client-only attribute module: lvt-x:copy/);
  });

  it("leaves excluded names to the runtime attribute registry", () => {
    const withRuntimeAttribute: ClientOnlyAttributeManifest = {
      exclude: ["lvt-x:runtime-copy"],
      attributes: [manifest.attributes[0]],
    };
    const { used } = generateEntry(
      withRuntimeAttribute,
      '<div lvt-x:runtime-copy></div><div lvt-x:photo-zoom></div>',
    );
    expect(used).toEqual(["lvt-x:photo-zoom"]);
    expect(() => generateEntry({
      exclude: ["lvt-x:photo-zoom"],
      attributes: [manifest.attributes[0]],
    }, '<div lvt-x:photo-zoom></div>')).toThrow(/cannot be both registered and excluded/);
  });

  it("rejects duplicate manifest names", () => {
    const duplicate: ClientOnlyAttributeManifest = {
      attributes: [manifest.attributes[0], manifest.attributes[0]],
    };
    expect(() => generateEntry(duplicate, "<div lvt-x:photo-zoom>"))
      .toThrow(/Duplicate client-only attribute module/);
  });

  it("rejects invalid manifest attribute names", () => {
    const invalid: ClientOnlyAttributeManifest = {
      attributes: [{ name: "lvt-x:bad.name", module: "./attributes/bad.js", kind: "page" }],
    };
    expect(() => generateEntry(invalid, "")).toThrow(/Invalid client-only attribute name/);
  });

  it("rejects malformed tokens and ignores prefixed data attributes", () => {
    expect(() => findAttributeNames('<div lvt-x:photo-zoom.v2="enabled"></div>'))
      .toThrow(/Invalid client-only attribute in template: lvt-x:photo-zoom\.v2/);
    expect(Array.from(findAttributeNames("<div data-lvt-x:sounds></div>"))).toEqual([]);
  });

  it("does not let unused dependencies reorder independent used attributes", () => {
    const independent: ClientOnlyAttributeManifest = {
      attributes: [
        { name: "lvt-x:unused", module: "./attributes/unused.js", kind: "page", after: ["lvt-x:second"] },
        { name: "lvt-x:first", module: "./attributes/first.js", kind: "page" },
        { name: "lvt-x:second", module: "./attributes/second.js", kind: "page" },
      ],
    };
    const { used } = generateEntry(
      independent,
      "<div lvt-x:first></div><div lvt-x:second></div>",
    );
    expect(used).toEqual(["lvt-x:first", "lvt-x:second"]);
  });

  it("rejects dependency cycles", () => {
    const cyclic: ClientOnlyAttributeManifest = {
      attributes: [
        { name: "lvt-x:first", module: "./attributes/first.js", kind: "page", after: ["lvt-x:second"] },
        { name: "lvt-x:second", module: "./attributes/second.js", kind: "page", after: ["lvt-x:first"] },
      ],
    };
    expect(() => generateEntry(cyclic, "<div lvt-x:first></div><div lvt-x:second></div>"))
      .toThrow(/dependency cycle/);
  });

  it("rejects executable notice text before writing a bundle", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "client-attributes-notice-"));
    try {
      await mkdir(join(rootDir, "client"), { recursive: true });
      await mkdir(join(rootDir, "templates"), { recursive: true });
      await writeFile(join(rootDir, "client/attributes.json"), JSON.stringify({
        attributes: [
          { name: "lvt-x:photo-zoom", module: "./attributes/photo.js", kind: "element" },
        ],
      }));
      await writeFile(
        join(rootDir, "templates/index.tmpl"),
        '<div lvt-x:photo-zoom="enabled"></div>',
      );
      await expect(compileAttributes({ rootDir, notice: "" }))
        .rejects.toThrow(/non-empty string/);
      await expect(compileAttributes({ rootDir, notice: "Generated by my build" }))
        .rejects.toThrow(/only JavaScript comments/);
      await expect(compileAttributes({ rootDir, notice: "/* safe */ globalThis.injected = true" }))
        .rejects.toThrow(/only JavaScript comments/);
      await expect(readFile(join(rootDir, "static/app.js"), "utf8")).rejects.toThrow(/ENOENT/);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("protects an existing bundle when no markers are found", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "client-attributes-empty-"));
    try {
      await mkdir(join(rootDir, "client"), { recursive: true });
      await mkdir(join(rootDir, "templates"), { recursive: true });
      await mkdir(join(rootDir, "static"), { recursive: true });
      await writeFile(join(rootDir, "client/attributes.json"), JSON.stringify({ attributes: [] }));
      await writeFile(
        join(rootDir, "templates/index.tmpl"),
        "<p>Mention lvt-x:photo-zoom in prose, not as an attribute.</p>",
      );
      const outputPath = join(rootDir, "static/app.js");
      await writeFile(outputPath, "original bundle\n");

      await expect(compileAttributes({ rootDir })).rejects.toThrow(/No client-only attributes found/);
      expect(await readFile(outputPath, "utf8")).toBe("original bundle\n");

      const generated = await compileAttributes({ rootDir, allowEmpty: true });
      expect(generated).toMatchObject({ changed: true, used: [] });
      const output = await readFile(outputPath, "utf8");
      expect(output).toContain("'use strict';");
      expect(output).toContain("(() => {");
      await expect(compileAttributes({ rootDir, allowEmpty: true, check: true }))
        .resolves.toMatchObject({ changed: false, used: [] });
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("snapshots markers before evaluating handler modules", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "client-attributes-snapshot-"));
    try {
      await mkdir(join(rootDir, "client/attributes"), { recursive: true });
      await mkdir(join(rootDir, "templates"), { recursive: true });
      await writeFile(join(rootDir, "client/attributes.json"), JSON.stringify({
        attributes: [
          { name: "lvt-x:a", module: "./attributes/a.js", kind: "element" },
          {
            name: "lvt-x:b",
            module: "./attributes/b.js",
            kind: "page",
            after: ["lvt-x:a"],
          },
        ],
      }));
      await writeFile(
        join(rootDir, "templates/index.tmpl"),
        "<div lvt-x:a></div><i lvt-x:b></i>",
      );
      await writeFile(
        join(rootDir, "client/attributes/a.js"),
        `export default {
          onElementAdded(element) {
            element.setAttribute("lvt-x:b", "");
            document.body.dataset.aSetup = "yes";
          },
        };\n`,
      );
      await writeFile(
        join(rootDir, "client/attributes/b.js"),
        `document.body.dataset.bModule = "yes";
        export default {
          setup() { document.body.dataset.bSetup = "yes"; },
        };\n`,
      );
      await compileAttributes({ rootDir });
      const output = await readFile(join(rootDir, "static/app.js"), "utf8");
      const evaluate = (html: string) => {
        const dom = new JSDOM(html, { runScripts: "outside-only" });
        try {
          dom.window.eval(output);
          return {
            aSetup: dom.window.document.body.dataset.aSetup,
            bModule: dom.window.document.body.dataset.bModule,
            bSetup: dom.window.document.body.dataset.bSetup,
          };
        } finally {
          dom.window.close();
        }
      };

      expect(evaluate("<body><div lvt-x:a></div></body>")).toEqual({
        aSetup: "yes",
        bModule: undefined,
        bSetup: undefined,
      });
      expect(evaluate("<body><div lvt-x:a></div><i lvt-x:b></i></body>")).toEqual({
        aSetup: "yes",
        bModule: "yes",
        bSetup: "yes",
      });
      expect(evaluate("<body></body>")).toEqual({
        aSetup: undefined,
        bModule: undefined,
        bSetup: undefined,
      });
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("checks output bytes and preserves equivalent CRLF files", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "client-attributes-bytes-"));
    const notice = "/* Generated \uFFFD */";
    try {
      await mkdir(join(rootDir, "client/attributes"), { recursive: true });
      await mkdir(join(rootDir, "templates"), { recursive: true });
      await writeFile(join(rootDir, "client/attributes.json"), JSON.stringify({
        attributes: [
          { name: "lvt-x:copy", module: "./attributes/copy.js", kind: "element" },
        ],
      }));
      await writeFile(
        join(rootDir, "templates/index.tmpl"),
        '<div lvt-x:copy="enabled"></div>',
      );
      await writeFile(
        join(rootDir, "client/attributes/copy.js"),
        "export default { onElementAdded() {} };\n",
      );
      const outputPath = join(rootDir, "static/app.js");
      await compileAttributes({ rootDir, notice });
      const canonical = await readFile(outputPath);
      const replacement = Buffer.from("\uFFFD");
      const replacementIndex = canonical.indexOf(replacement);
      expect(replacementIndex).toBeGreaterThanOrEqual(0);

      const crlf = Buffer.from(canonical.toString("utf8").replace(/\n/g, "\r\n"));
      await writeFile(outputPath, crlf);
      await expect(compileAttributes({ rootDir, notice, check: true }))
        .resolves.toMatchObject({ changed: false });
      expect((await compileAttributes({ rootDir, notice })).changed).toBe(false);
      expect(await readFile(outputPath)).toEqual(crlf);

      const corrupted = Buffer.concat([
        canonical.subarray(0, replacementIndex),
        Buffer.from([0xFF]),
        canonical.subarray(replacementIndex + replacement.length),
      ]);
      await writeFile(outputPath, corrupted);
      await expect(compileAttributes({ rootDir, notice, check: true }))
        .rejects.toThrow(/static\/app\.js is stale/);
      expect(await readFile(outputPath)).toEqual(corrupted);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("preserves the original bundle when atomic replacement fails", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "client-attributes-atomic-"));
    const renameSpy = jest.spyOn(fsPromises, "rename").mockRejectedValue(
      new Error("simulated rename failure"),
    );
    try {
      await mkdir(join(rootDir, "client/attributes"), { recursive: true });
      await mkdir(join(rootDir, "templates"), { recursive: true });
      await mkdir(join(rootDir, "static"), { recursive: true });
      await writeFile(join(rootDir, "client/attributes.json"), JSON.stringify({
        attributes: [
          { name: "lvt-x:copy", module: "./attributes/copy.js", kind: "element" },
        ],
      }));
      await writeFile(
        join(rootDir, "templates/index.tmpl"),
        '<div lvt-x:copy="enabled"></div>',
      );
      await writeFile(
        join(rootDir, "client/attributes/copy.js"),
        "export default { onElementAdded() {} };\n",
      );
      const outputPath = join(rootDir, "static/app.js");
      await writeFile(outputPath, "original bundle\n");

      await expect(compileAttributes({ rootDir })).rejects.toThrow("simulated rename failure");
      expect(await readFile(outputPath, "utf8")).toBe("original bundle\n");
      const entries = await readdir(join(rootDir, "static"));
      expect(entries.filter((entry) => entry.startsWith(".lvt-attributes-"))).toEqual([]);
    } finally {
      renameSpy.mockRestore();
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("rejects additional esbuild outputs instead of discarding them", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "client-attributes-outputs-"));
    try {
      await mkdir(join(rootDir, "client/attributes"), { recursive: true });
      await mkdir(join(rootDir, "templates"), { recursive: true });
      await writeFile(join(rootDir, "client/attributes.json"), JSON.stringify({
        attributes: [
          { name: "lvt-x:copy", module: "./attributes/copy.js", kind: "element" },
        ],
      }));
      await writeFile(
        join(rootDir, "templates/index.tmpl"),
        '<div lvt-x:copy="enabled"></div>',
      );
      await writeFile(
        join(rootDir, "client/attributes/copy.js"),
        'import "./copy.css";\nexport default { onElementAdded() {} };\n',
      );
      await writeFile(join(rootDir, "client/attributes/copy.css"), ".copy { display: block; }\n");

      await expect(compileAttributes({ rootDir })).rejects.toThrow(/additional outputs/);
      await expect(readFile(join(rootDir, "static/app.js"))).rejects.toThrow(/ENOENT/);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });

  it("keeps the Node API independent of DOM type libraries", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "client-attributes-types-"));
    const packageRoot = join(__dirname, "..");
    try {
      const entry = join(rootDir, "index.ts");
      const compilerPath = join(packageRoot, "compiler/compile-attributes");
      await writeFile(
        entry,
        `import { compileAttributes } from ${JSON.stringify(compilerPath)};\nvoid compileAttributes;\n`,
      );
      const program = ts.createProgram([entry], {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.CommonJS,
        moduleResolution: ts.ModuleResolutionKind.NodeJs,
        lib: ["lib.es2020.d.ts"],
        types: ["node"],
        typeRoots: [join(packageRoot, "node_modules/@types")],
        strict: true,
        skipLibCheck: false,
        noEmit: true,
      });
      const diagnostics = ts.getPreEmitDiagnostics(program).map((diagnostic) =>
        ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
      );
      expect(diagnostics).toEqual([]);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  }, 30000);

  it("compiles reproducibly and detects stale output", async () => {
    const rootDir = await mkdtemp(join(tmpdir(), "client-attributes-"));
    try {
      await mkdir(join(rootDir, "client/attributes"), { recursive: true });
      await mkdir(join(rootDir, "templates"), { recursive: true });
      await mkdir(join(rootDir, "static"), { recursive: true });

      const fixtureManifest: ClientOnlyAttributeManifest = {
        template: "templates/index.tmpl",
        output: "static/app.js",
        attributes: [
          { name: "lvt-x:photo-zoom", module: "./attributes/photo.js", kind: "element" },
          {
            name: "lvt-x:scenes",
            module: "./attributes/scenes.js",
            kind: "page",
            after: ["lvt-x:photo-zoom"],
          },
        ],
      };
      await writeFile(join(rootDir, "client/attributes.json"), JSON.stringify(fixtureManifest));
      await writeFile(
        join(rootDir, "templates/index.tmpl"),
        '<div lvt-x:photo-zoom="enabled"></div><main lvt-x:scenes="enabled"></main>',
      );
      const photoPath = join(rootDir, "client/attributes/photo.js");
      await writeFile(
        photoPath,
        'export default { attribute: "lvt-x:photo-zoom", onElementAdded(element, ctx) { element.dataset.zoom = ctx.value; } };\n',
      );
      await writeFile(
        join(rootDir, "client/attributes/scenes.js"),
        'export default { attribute: "lvt-x:scenes", setup({ root }) { root.body.dataset.scenes = "ready"; } };\n',
      );

      await expect(compileAttributes({ rootDir, check: true })).rejects.toThrow(/static\/app\.js is stale/);
      const first = await compileAttributes({ rootDir });
      expect(first.changed).toBe(true);
      const output = await readFile(join(rootDir, "static/app.js"), "utf8");
      const lines = output.split("\n");
      expect(lines[0]).toMatch(/^\/\* Generated by @livetemplate\/client/);
      expect(lines[1]).toBe("'use strict';");
      expect(lines[2]).toBe("(() => {");
      expect(output).not.toContain("pagehide");
      expect(output).toContain("lvt-x:photo-zoom");
      expect(output).toContain("lvt-x:scenes");
      expect(output).toContain("// client/attributes/photo.js");
      expect(output).toContain("// client/client-only-attributes.js");
      expect(output).not.toContain(rootDir);
      expect(output).not.toMatch(/LiveTemplateClient|lvtAttributes|needsServerChannel|XMLHttpRequest|fetch\(|WebSocket|https?:\/\//);

      const dom = new JSDOM(
        '<body><div lvt-x:photo-zoom="enabled"></div><main lvt-x:scenes="enabled"></main></body>',
        { runScripts: "outside-only" },
      );
      try {
        dom.window.eval(output);
        expect(dom.window.document.querySelector("div")?.getAttribute("data-zoom")).toBe("enabled");
        expect(dom.window.document.body.getAttribute("data-scenes")).toBe("ready");
      } finally {
        dom.window.close();
      }

      const domWithoutMarkers = new JSDOM("<body></body>", { runScripts: "outside-only" });
      try {
        domWithoutMarkers.window.eval(output);
        expect(domWithoutMarkers.window.document.body.getAttribute("data-scenes")).toBeNull();
      } finally {
        domWithoutMarkers.window.close();
      }

      const second = await compileAttributes({ rootDir });
      expect(second.changed).toBe(false);
      await expect(compileAttributes({ rootDir, check: true })).resolves.toMatchObject({ changed: false });
      await expect(compileAttributes({
        rootDir: relative(process.cwd(), rootDir),
        check: true,
      })).resolves.toMatchObject({ changed: false });

      await writeFile(
        photoPath,
        'export default { onElementAdded(element) { element.dataset.zoom = "changed"; } };\n',
      );
      await expect(compileAttributes({ rootDir, check: true })).rejects.toThrow(/static\/app\.js is stale/);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  });
});
