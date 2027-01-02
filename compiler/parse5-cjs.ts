/**
 * Load parse5 through stable CommonJS interop in Node 20.19+, 22.13+, and
 * 23.5+. Local function types keep parser implementation types out of Node API
 * declarations.
 */
type Parse5 = (html: string, options?: { sourceCodeLocationInfo?: boolean }) => unknown;

export const parse: Parse5 = require("parse5").parse;
export const parseFragment: Parse5 = require("parse5").parseFragment;
