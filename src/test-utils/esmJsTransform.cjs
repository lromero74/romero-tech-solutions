/**
 * Jest transformer for the few pure ESM .js files under backend/ that the frontend imports
 * (backend/utils/alertPresentation.js). Plain TypeScript transpile ESM -> CommonJS; no type check.
 */
const ts = require('typescript');

module.exports = {
  process(sourceText, sourcePath) {
    const out = ts.transpileModule(sourceText, {
      fileName: sourcePath,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    });
    return { code: out.outputText };
  },
};
