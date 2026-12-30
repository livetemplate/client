/**
 * @jest-environment node
 */

/** What a page gets from the npm package, with esbuild and its usual settings (M5e decision 20). */
import * as esbuild from "esbuild";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { JSDOM } from "jsdom";

const ROOT = path.join(__dirname, "..");
let app: string;

/** The package as npm installs it, built from the source of now. */
beforeAll(() => {
  app = fs.mkdtempSync(path.join(os.tmpdir(), "lvt-package-"));
  const pack = path.join(app, "node_modules/@livetemplate/client");
  fs.mkdirSync(pack, { recursive: true });
  for (const file of ["package.json", "livetemplate.css"]) fs.copyFileSync(path.join(ROOT, file), path.join(pack, file));
  const build = (entry: string, out: string, options: esbuild.BuildOptions) =>
    esbuild.buildSync({ entryPoints: [path.join(ROOT, entry)], outfile: path.join(pack, "dist", out), bundle: true, target: "es2018", ...options });
  build("livetemplate-client.ts", "livetemplate-client.js", { format: "cjs" });
  build("browser.ts", "livetemplate-client.browser.js", { format: "iife", globalName: "LiveTemplateClient" });
});
afterAll(() => fs.rmSync(app, { recursive: true, force: true }));

/** Bundles the code for a page with an app, runs it there, and gives the addresses that the page asked for. */
async function run(code: string): Promise<{ page: any; asked: string[] }> {
  const { outputFiles } = esbuild.buildSync({ stdin: { contents: code, resolveDir: app }, bundle: true, write: false, outdir: app });
  const { window: page } = new JSDOM(`<div data-lvt-id="app"></div>`, { url: "https://example.com/", runScripts: "outside-only" });
  const asked: string[] = [];
  Object.assign(page, { fetch: (url: string) => (asked.push(String(url)), new Promise(() => {})) });
  page.eval(outputFiles.find(({ path }) => !path.endsWith(".css"))!.text);
  await new Promise((done) => setTimeout(done, 20));
  return { page, asked };
}

it("the import has the class and attachEvents, and connects nothing", async () => {
  const { page, asked } = await run(`import { LiveTemplateClient, attachEvents, registerAttribute } from "@livetemplate/client";
    window.got = [LiveTemplateClient, attachEvents, registerAttribute].map((it) => typeof it);`);
  expect(page.got).toEqual(["function", "function", "function"]);
  expect([asked, page.liveTemplateClient]).toEqual([[], undefined]);
});

it("the file for the script tag connects the app of the page", async () => {
  const { page, asked } = await run(`import "@livetemplate/client/browser";`);
  expect(asked).toHaveLength(1);
  expect(page.liveTemplateClient).toBeDefined();
});

it.each(["@livetemplate/client/dist/livetemplate-client.browser.js", "@livetemplate/client/livetemplate.css"])("%s still has its path", async (file) => {
  await run(`import "${file}";`);
});
