#!/usr/bin/env node
/**
 * Persistent Oracle Server for Go fuzz testing framework.
 *
 * Unlike cross-validate.ts which handles a single request and exits,
 * this server stays alive and handles multiple requests via line-delimited JSON.
 *
 * Protocol:
 * - Each line of stdin is a JSON request, and each gets one JSON line on stdout
 * - {"oldTree": ..., "diff": ...} gives {"html": ..., "tree": ..., "error": ...}:
 *   the renderer alone, with no page
 * - A session is the whole client with one page in jsdom. See oracle-session.js:
 *   {"open": html}, {"session": n, "message": ..., "want": html}, {"session": n, "close": true}
 * - Server exits when stdin closes
 *
 * This reduces per-request overhead from ~300ms (process spawn) to ~20-50ms (IPC only).
 */

const readline = require("readline");
const { TreeRenderer } = require("./dist/state/tree-renderer");
const { createLogger } = require("./dist/utils/logger");

let sessions; // loaded at the first session, because jsdom takes a second

// Create a silent logger to avoid console output
const logger = createLogger({ level: "error" });

// Create readline interface for line-by-line processing
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false,
});

// Process each line as a separate request
rl.on("line", (line) => {
  try {
    const data = JSON.parse(line);
    if (data.open !== undefined || data.session !== undefined) {
      sessions ??= require("./oracle-session");
      console.log(JSON.stringify(sessions.handle(data)));
      return;
    }

    // Create a fresh renderer for each request to avoid state leakage
    const renderer = new TreeRenderer(logger);

    // Apply the old tree first (initial state)
    if (data.oldTree) {
      renderer.applyUpdate(data.oldTree);
    }

    // Apply the diff
    const result = renderer.applyUpdate(data.diff);

    // Get the current tree state from renderer
    const finalTree = renderer.getTreeState();

    const output = {
      html: result.html,
      tree: finalTree,
      error: null,
    };

    // Write response as single line
    console.log(JSON.stringify(output));
  } catch (err) {
    const output = {
      html: "",
      tree: null,
      error: err instanceof Error ? err.message : String(err),
    };
    console.log(JSON.stringify(output));
  }
});

// Handle stdin close
rl.on("close", () => {
  process.exit(0);
});

// Handle errors gracefully - use stdout to maintain JSON protocol
// Exit after uncaught exception as process state may be corrupted
process.on("uncaughtException", (err) => {
  console.log(JSON.stringify({ html: "", tree: null, error: err.message }));
  rl.close();
  process.exit(1);
});
