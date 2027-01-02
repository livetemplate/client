const assert = require("node:assert/strict");
const {
  compileAttributes,
  findAttributeNames,
} = require("../dist/compiler/compile-attributes.js");

assert.equal(typeof compileAttributes, "function");

const marker = "lvt-x:photo-zoom";
// The placeholder and lvt-x: text in title force the compiler to read the
// source offsets for the attribute after data-pair.
const templateWithValue = (value) =>
  `<div data-pair="${value}" title="{{.Name}} lvt-x:sounds" ${marker}></div>`;

// Two low surrogates crashed parse5 7. A long run also crosses its buffer
// waterline. A valid pair checks source offsets around an astral character.
assert.deepEqual(
  Array.from(findAttributeNames(templateWithValue(String.fromCharCode(0xdc00, 0xdc00)))),
  [marker],
);
assert.deepEqual(
  Array.from(findAttributeNames(templateWithValue("\uDC00".repeat(70000)))),
  [marker],
);
assert.deepEqual(
  Array.from(findAttributeNames(
    templateWithValue(String.fromCharCode(0xd83d, 0xde00)),
  )),
  [marker],
);

console.log(`Compiler smoke passed on Node ${process.version}`);
