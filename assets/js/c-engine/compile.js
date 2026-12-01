/* compile.js — C source -> { ok, diagnostics, wasm, meta } */
import { Diag, Preprocessor, CompileError } from "./pp.js";
import { Parser } from "./parser.js";
import { CodeGen } from "./codegen.js";

export function compileC(source, opts = {}) {
  const diag = new Diag();
  diag.max = 200;
  let result = null;
  try {
    const pp = new Preprocessor(diag);
    const tokens = pp.run(source, opts.fileName || "main.c");
    if (!diag.errors) {
      const parser = new Parser(tokens, diag, { hostSymbols: opts.hostSymbols });
      parser.parseProgram();
      if (!diag.errors) {
        const cg = new CodeGen(parser, diag, { hostSymbols: opts.hostSymbols, nullChecks: opts.nullChecks !== false });
        result = cg.run();
      }
    }
  } catch (e) {
    if (!(e instanceof CompileError)) {
      diag.add("error", { file: opts.fileName || "main.c", line: 0, col: 0 }, "internal compiler error: " + (e && e.message ? e.message : e));
      if (opts.debug) throw e;
    }
  }
  const ok = !!result && diag.errors === 0;
  return { ok, diagnostics: diag.list, wasm: ok ? result.wasm : null, meta: ok ? result.meta : null };
}

export function formatDiagnostics(list, fileName = "main.c") {
  return list.map((d) => {
    const loc = d.line ? `${d.file === "ld" ? "ld" : d.file || fileName}:${d.line}:${d.col}: ` : d.file === "ld" ? "ld: " : "";
    return `${loc}${d.severity}: ${d.message}`;
  }).join("\n");
}
