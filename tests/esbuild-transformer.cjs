const { transformSync } = require("esbuild");

// Jest's CommonJS loader cannot load parse5 8 and entities 9, even on Node
// versions that support require(ESM). Transform only these test dependencies.
module.exports = {
  process(sourceText, sourcePath) {
    const result = transformSync(sourceText, {
      loader: "js",
      format: "cjs",
      target: "node20",
      sourcefile: sourcePath,
      sourcemap: "inline",
    });
    return { code: result.code };
  },
};
