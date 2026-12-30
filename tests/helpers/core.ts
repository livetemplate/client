/**
 * The files that core saves for the tests of the client.
 *
 *   LIVETEMPLATE_FIXTURES_DIR=<core>/testdata/wire npm test
 *
 * Without the folder these tests skip. In CI they fail, because a skip there
 * hides that nobody ran them. LIVETEMPLATE_FIXTURES_REQUIRED=1 does the same.
 */
import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";

const dir = process.env.LIVETEMPLATE_FIXTURES_DIR;
const required = !!process.env.CI || process.env.LIVETEMPLATE_FIXTURES_REQUIRED === "1";
const found = !!dir && existsSync(dir);

/** A file of core as text. The path starts at the folder of core. */
export const readCore = (path: string): string => {
  if (!found) throw new Error(`LIVETEMPLATE_FIXTURES_DIR has no saved files of core: ${dir}`);
  return readFileSync(join(dir!, "../..", path), "utf8");
};

/** `it`, for a test that reads files of core. */
export const itWithCore = (name: string, test: () => void, timeout?: number): void =>
  found || required
    ? it(name, test, timeout)
    : it.skip(`${name} (set LIVETEMPLATE_FIXTURES_DIR to testdata/wire of core)`, test);

/** The updates that core saved, one for each file. It is empty without core, and then a test says so. */
export const savedUpdates: { file: string; saved: any }[] = found
  ? readdirSync(dir!)
      .filter((file) => file.endsWith(".json"))
      .sort()
      .map((file) => ({ file, saved: JSON.parse(readCore(`testdata/wire/${file}`)) }))
  : [];

/** Without it, a file that makes one test for each saved update has no test at all. */
export const needSavedUpdates = (): void =>
  itWithCore("has the saved updates of core", () => {
    if (savedUpdates.length === 0) throw new Error(`no saved updates in LIVETEMPLATE_FIXTURES_DIR: ${dir}`);
  });
