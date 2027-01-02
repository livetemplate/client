#!/usr/bin/env node

import { resolve } from "path";
import { compileAttributes } from "./compile-attributes";
import type { CompileAttributesOptions } from "./types";

export const cliUsage = `Usage: lvt-compile-attributes [options]

Compile lvt-x:* template markers into a standalone browser JavaScript IIFE.
No LiveTemplate runtime or server channel is included in the output.

Options:
  --root DIR       Project root for template and output paths (default: cwd)
  --manifest FILE  Manifest path, absolute or relative to root
                   (default: client/attributes.json)
  --notice TEXT    JavaScript comments to place above the strict directive
  --check          Fail instead of writing when the output is stale
  -h, --help       Show this help

Compilation requires esbuild: npm install --save-dev esbuild`;

export interface CliOptions extends CompileAttributesOptions {
  rootDir: string;
  help: boolean;
}

export function parseCliArgs(args: string[], cwd = process.cwd()): CliOptions {
  if (args.some((argument) => argument === "--help" || argument === "-h")) {
    return { rootDir: resolve(cwd), manifestPath: undefined, check: false, help: true };
  }

  let rootDir = cwd;
  let manifestPath: string | undefined;
  let notice: string | undefined;
  let check = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--root" || argument === "--manifest" || argument === "--notice") {
      const value = args[index + 1];
      if (!value || value.startsWith("-")) {
        throw new Error(`${argument} requires a value.\n\n${cliUsage}`);
      }
      index += 1;
      if (argument === "--root") rootDir = resolve(cwd, value);
      else if (argument === "--manifest") manifestPath = value;
      else notice = value;
      continue;
    }
    if (argument === "--check") {
      check = true;
      continue;
    }
    throw new Error(`Unknown argument: ${argument}\n\n${cliUsage}`);
  }

  return { rootDir, manifestPath, notice, check, help: false };
}

function formatError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (!error || typeof error !== "object") return message;
  const details = (error as { errors?: unknown }).errors;
  if (!Array.isArray(details)) return message;
  const formatted = details.map((detail: unknown) => {
    if (!detail || typeof detail !== "object") return String(detail);
    const item = detail as {
      text?: string;
      location?: { file?: string; line?: number; column?: number };
    };
    const location = item.location;
    const prefix = location
      ? `${location.file || "esbuild"}:${location.line || 0}:${location.column || 0}: `
      : "";
    return `${prefix}${item.text || String(detail)}`;
  });
  return formatted.length ? `${message}\n${formatted.join("\n")}` : message;
}

export async function runCli(args: string[]): Promise<number> {
  try {
    const options = parseCliArgs(args);
    if (options.help) {
      console.log(cliUsage);
      return 0;
    }
    const result = await compileAttributes(options);
    console.log(`${result.changed ? "Generated" : "Verified"} ${result.outputPath}`);
    console.log(`Client-only attributes: ${result.used.join(", ") || "(none)"}`);
    return 0;
  } catch (error) {
    console.error(formatError(error));
    return 1;
  }
}

if (require.main === module) {
  void runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  }).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
