/* ==========================================================================
   pp.js — diagnostics, lexer and C preprocessor
   ========================================================================== */
import { HEADERS, UNSUPPORTED_HEADERS } from "./headers.js";

export class CompileError extends Error {}

export class Diag {
  constructor() { this.list = []; this.errors = 0; this.max = 60; }
  add(sev, tok, msg) {
    if (sev === "error") this.errors++;
    if (this.list.length < this.max) {
      this.list.push({ severity: sev, file: tok?.file || "main.c", line: tok?.line || 0, col: tok?.col || 0, message: msg });
    }
  }
  error(tok, msg) { this.add("error", tok, msg); }
  warn(tok, msg) { this.add("warning", tok, msg); }
  fatal(tok, msg) { this.add("error", tok, msg); throw new CompileError(msg); }
}

/* ------------------------------------------------------------------ lexer */
const PUNCT3 = ["...", "<<=", ">>="];
const PUNCT2 = ["->", "++", "--", "<<", ">>", "<=", ">=", "==", "!=", "&&", "||", "*=", "/=", "%=", "+=", "-=", "&=", "^=", "|=", "##"];
const PUNCT1 = "[](){}.&*+-~!/%<>^|?:;=,#";
const isIdStart = (c) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_" || c === "$" || c > "\x7f";
const isIdChar = (c) => isIdStart(c) || (c >= "0" && c <= "9");
const isDigit = (c) => c >= "0" && c <= "9";

function pushUtf8(out, cp) {
  if (cp < 0x80) out.push(cp);
  else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 63));
  else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
  else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
}

/** Reads one escape sequence starting after the backslash. Returns [value, nextIndex, isByte]. */
function readEscape(src, i, tok, diag) {
  const c = src[i];
  const simple = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, e: 27, E: 27, "\\": 92, "'": 39, '"': 34, "?": 63 };
  if (c in simple) return [simple[c], i + 1, true];
  if (c >= "0" && c <= "7") {
    let v = 0, k = 0;
    while (k < 3 && src[i] >= "0" && src[i] <= "7") { v = v * 8 + (src.charCodeAt(i) - 48); i++; k++; }
    return [v & 255, i, true];
  }
  if (c === "x") {
    i++;
    let v = 0, k = 0;
    while (/[0-9a-fA-F]/.test(src[i] || "")) { v = v * 16 + parseInt(src[i], 16); i++; k++; }
    if (!k) diag.error(tok, "\\x used with no following hex digits");
    return [v & 255, i, true];
  }
  if (c === "u" || c === "U") {
    const len = c === "u" ? 4 : 8;
    const h = src.substr(i + 1, len);
    if (h.length === len && /^[0-9a-fA-F]+$/.test(h)) return [parseInt(h, 16), i + 1 + len, false];
  }
  diag.warn(tok, `unknown escape sequence: '\\${c}'`);
  return [c.charCodeAt(0), i + 1, true];
}

export function lex(src, file, diag, firstLine = 1) {
  const toks = [];
  const n = src.length;
  let i = 0, line = firstLine, lineStart = 0, bol = true, sp = false;
  const mk = (k, v, start, raw) => {
    const t = { k, v, raw: raw ?? src.slice(start, i), line, col: start - lineStart + 1, file, sp, bol, hs: null };
    toks.push(t);
    bol = false; sp = false;
    return t;
  };
  while (i < n) {
    const c = src[i];
    if (c === "\n") { line++; i++; lineStart = i; bol = true; sp = true; continue; }
    if (c === " " || c === "\t" || c === "\r" || c === "\f" || c === "\v") { sp = true; i++; continue; }
    if (c === "\\" && (src[i + 1] === "\n" || (src[i + 1] === "\r" && src[i + 2] === "\n"))) {
      i += src[i + 1] === "\n" ? 2 : 3; line++; lineStart = i; sp = true; continue;
    }
    if (c === "/" && src[i + 1] === "/") { while (i < n && src[i] !== "\n") i++; sp = true; continue; }
    if (c === "/" && src[i + 1] === "*") {
      const startLine = line, startCol = i - lineStart + 1;
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) { if (src[i] === "\n") { line++; lineStart = i + 1; } i++; }
      if (i >= n) diag.error({ file, line: startLine, col: startCol }, "unterminated comment");
      i += 2; sp = true; continue;
    }
    const start = i;
    // string / char literals (with optional prefix)
    let prefix = "";
    if (isIdStart(c)) {
      let j = i;
      while (j < n && isIdChar(src[j])) j++;
      const word = src.slice(i, j);
      if ((word === "L" || word === "u" || word === "U" || word === "u8") && (src[j] === '"' || (src[j] === "'" && word !== "u8"))) {
        prefix = word; i = j;
      } else {
        i = j;
        mk("id", word, start);
        continue;
      }
    }
    const q = src[i];
    if (q === '"') {
      i++;
      const bytes = [];
      let ok = false;
      while (i < n && src[i] !== "\n") {
        if (src[i] === '"') { ok = true; i++; break; }
        if (src[i] === "\\") {
          const [v, ni, isByte] = readEscape(src, i + 1, { file, line, col: i - lineStart + 1 }, diag);
          i = ni;
          if (isByte) bytes.push(v); else pushUtf8(bytes, v);
        } else {
          const cp = src.codePointAt(i);
          i += cp > 0xffff ? 2 : 1;
          pushUtf8(bytes, cp);
        }
      }
      if (!ok) diag.error({ file, line, col: start - lineStart + 1 }, "missing terminating \" character");
      const t = mk("str", bytes, start);
      t.prefix = prefix;
      continue;
    }
    if (q === "'") {
      i++;
      let val = 0, count = 0, ok = false;
      while (i < n && src[i] !== "\n") {
        if (src[i] === "'") { ok = true; i++; break; }
        let cv;
        if (src[i] === "\\") {
          const [v, ni] = readEscape(src, i + 1, { file, line, col: i - lineStart + 1 }, diag);
          i = ni; cv = v;
        } else {
          const cp = src.codePointAt(i);
          i += cp > 0xffff ? 2 : 1; cv = cp;
        }
        val = count === 0 ? cv : val * 256 + cv;
        count++;
      }
      if (!ok) diag.error({ file, line, col: start - lineStart + 1 }, "missing terminating ' character");
      else if (count === 0) diag.error({ file, line, col: start - lineStart + 1 }, "empty character constant");
      if (count === 1 && prefix === "" && val > 127 && val < 256) val -= 256;       // plain char is signed
      else if (count === 1 && prefix === "" && val >= 256) { /* non-ASCII code point: keep the code point */ }
      else if (count > 1 && prefix === "") { val = val | 0; }
      const t = mk("chr", val, start);
      t.prefix = prefix;
      continue;
    }
    if (isDigit(c) || (c === "." && isDigit(src[i + 1] || ""))) {
      i++;
      while (i < n) {
        const d = src[i];
        if ((d === "+" || d === "-") && /[eEpP]/.test(src[i - 1])) {
          const hex = /^0[xX]/.test(src.slice(start, start + 2));
          if ((hex && /[pP]/.test(src[i - 1])) || (!hex && /[eE]/.test(src[i - 1]))) { i++; continue; }
          break;
        }
        if (isIdChar(d) || d === ".") { i++; continue; }
        break;
      }
      mk("num", src.slice(start, i), start);
      continue;
    }
    const s3 = src.substr(i, 3), s2 = src.substr(i, 2);
    if (PUNCT3.includes(s3)) { i += 3; mk("p", s3, start); continue; }
    if (PUNCT2.includes(s2)) { i += 2; mk("p", s2, start); continue; }
    if (PUNCT1.includes(c)) { i++; mk("p", c, start); continue; }
    diag.error({ file, line, col: i - lineStart + 1 }, `stray '${c}' in program`);
    i++;
  }
  return toks;
}

/* ----------------------------------------------------------- preprocessor */
const EOF_TOK = { k: "eof", v: "<eof>", raw: "", line: 0, col: 0, file: "", sp: false, bol: true, hs: null };

function stringifyTokens(toks, like) {
  let s = "";
  toks.forEach((t, idx) => {
    if (idx > 0 && t.sp) s += " ";
    let r = t.raw;
    if (t.k === "str" || t.k === "chr") r = r.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    s += r;
  });
  return { ...like, k: "str", v: Array.from(new TextEncoder().encode(s)), raw: '"' + s.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"', prefix: "" };
}

export class Preprocessor {
  constructor(diag, opts = {}) {
    this.diag = diag;
    this.macros = new Map();
    this.frames = [];
    this.cond = [];
    this.depth = 0;
    this.counter = 0;
    this.out = [];
    this.userSource = opts.userSource ?? null;
    this.fileName = opts.fileName || "main.c";
    const now = new Date();
    this.date = now.toDateString().slice(4).replace(/(\w+) (\d+) (\d+)/, (m, a, b, c) => `${a} ${b.padStart(2, " ")} ${c}`);
    this.time = now.toTimeString().slice(0, 8);
    const def = (name, text) => this.macros.set(name, { name, fn: false, body: lex(text, "<built-in>", diag), });
    def("__STDC__", "1"); def("__STDC_VERSION__", "201112L"); def("__STDC_HOSTED__", "1");
    def("__CODESPACE__", "1"); def("__wasm__", "1"); def("__wasm32__", "1");
    def("__CHAR_BIT__", "8"); def("__SIZEOF_INT__", "4"); def("__SIZEOF_LONG__", "8"); def("__SIZEOF_LONG_LONG__", "8");
    def("__SIZEOF_SHORT__", "2"); def("__SIZEOF_POINTER__", "4"); def("__SIZEOF_FLOAT__", "4"); def("__SIZEOF_DOUBLE__", "8");
    def("__INT_MAX__", "2147483647"); def("__LONG_MAX__", "9223372036854775807L");
    def("__LITTLE_ENDIAN__", "1");
    for (const [k, v] of Object.entries(opts.defines || {})) def(k, String(v));
  }

  /* ---- token stream plumbing ---- */
  pull() {
    for (;;) {
      const f = this.frames[this.frames.length - 1];
      if (!f) return EOF_TOK;
      if (f.i < f.toks.length) return f.toks[f.i++];
      if (f.stop) return EOF_TOK;
      this.frames.pop();
      if (f.isFile) { this.depth--; }
    }
  }
  unread(t) { if (t !== EOF_TOK) this.frames.push({ toks: [t], i: 0 }); }
  peekRaw() { const t = this.pull(); this.unread(t); return t; }

  /** Tokens of the current directive line (until the next token that starts a line). */
  readLine() {
    const f = this.frames[this.frames.length - 1];
    const line = [];
    while (f && f.i < f.toks.length && !f.toks[f.i].bol) line.push(f.toks[f.i++]);
    return line;
  }

  expandList(toks) {
    const saved = this.frames;
    this.frames = [{ toks: toks.slice(), i: 0, stop: true }];
    const out = [];
    for (;;) {
      const t = this.nextExpanded();
      if (t === EOF_TOK) break;
      out.push(t);
    }
    this.frames = saved;
    return out;
  }

  /* ---- macro expansion ---- */
  nextExpanded() {
    for (;;) {
      const t = this.pull();
      if (t.k !== "id" || (t.hs && t.hs.has(t.v))) return t;
      if (t.v === "__LINE__") return { ...t, k: "num", v: String(t.line), raw: String(t.line) };
      if (t.v === "__FILE__") return { ...t, k: "str", v: Array.from(new TextEncoder().encode(this.fileName)), raw: `"${this.fileName}"`, prefix: "" };
      if (t.v === "__DATE__") return { ...t, k: "str", v: Array.from(this.date, (c) => c.charCodeAt(0)), raw: `"${this.date}"`, prefix: "" };
      if (t.v === "__TIME__") return { ...t, k: "str", v: Array.from(this.time, (c) => c.charCodeAt(0)), raw: `"${this.time}"`, prefix: "" };
      if (t.v === "__COUNTER__") { const v = String(this.counter++); return { ...t, k: "num", v, raw: v }; }
      const m = this.macros.get(t.v);
      if (!m) return t;
      if (!m.fn) {
        this.pushBody(m, t, m.body);
        continue;
      }
      // function-like: needs a following '('
      const nx = this.peekRaw();
      if (nx.k !== "p" || nx.v !== "(") return t;
      this.pull();
      const args = this.readArgs(t, m);
      if (!args) return t;
      const body = this.substitute(m, args, t);
      this.pushBody(m, t, body);
    }
  }

  pushBody(m, at, body) {
    const hs = new Set(at.hs || []);
    hs.add(m.name);
    const toks = body.map((b, idx) => ({ ...b, hs: new Set([...(b.hs || []), ...hs]), line: at.line, col: at.col, file: at.file, sp: idx === 0 ? at.sp : b.sp, bol: false }));
    this.frames.push({ toks, i: 0 });
  }

  readArgs(nameTok, m) {
    const args = [[]];
    let depth = 1;
    for (;;) {
      const t = this.pull();
      if (t === EOF_TOK) { this.diag.error(nameTok, `unterminated argument list invoking macro "${m.name}"`); return null; }
      if (t.k === "p") {
        if (t.v === "(") depth++;
        else if (t.v === ")") { if (--depth === 0) break; }
        else if (t.v === "," && depth === 1 && !(m.variadic && args.length > m.params.length)) { args.push([]); continue; }
      }
      args[args.length - 1].push({ ...t, bol: false });
    }
    if (m.params.length === 0 && args.length === 1 && args[0].length === 0) args.pop();
    if (m.variadic) {
      while (args.length < m.params.length + 1) args.push([]);
    } else if (args.length !== m.params.length) {
      this.diag.error(nameTok, `macro "${m.name}" requires ${m.params.length} argument${m.params.length === 1 ? "" : "s"}, but ${args.length} given`);
      return null;
    }
    return args;
  }

  substitute(m, args, at) {
    const names = m.variadic ? [...m.params, "__VA_ARGS__"] : m.params;
    const idxOf = (t) => (t.k === "id" ? names.indexOf(t.v) : -1);
    const expandedCache = new Map();
    const expandedArg = (i) => {
      if (!expandedCache.has(i)) expandedCache.set(i, this.expandList(args[i]));
      return expandedCache.get(i);
    };
    const body = m.body;
    const out = [];
    for (let i = 0; i < body.length; i++) {
      const t = body[i];
      if (t.k === "p" && t.v === "#" && m.fn && i + 1 < body.length && idxOf(body[i + 1]) >= 0) {
        out.push(stringifyTokens(args[idxOf(body[i + 1])], t));
        i++;
        continue;
      }
      const nextIsPaste = body[i + 1] && body[i + 1].k === "p" && body[i + 1].v === "##";
      const prevIsPaste = out.length && out[out.length - 1].paste;
      const pi = idxOf(t);
      if (t.k === "p" && t.v === "##") { out.push({ ...t, paste: true }); continue; }
      if (pi >= 0) {
        const toks = nextIsPaste || prevIsPaste ? args[pi] : expandedArg(pi);
        // GNU: ", ## __VA_ARGS__" with no variadic arguments removes the comma
        if (prevIsPaste && t.v === "__VA_ARGS__" && toks.length === 0 && out.length >= 2 && out[out.length - 2].v === ",") {
          out.pop(); out.pop();
          continue;
        }
        toks.forEach((a, k) => out.push({ ...a, sp: k === 0 ? t.sp : a.sp, fromArg: true }));
        if (toks.length === 0 && prevIsPaste) out.push({ k: "placemarker", v: "", raw: "", line: at.line, col: at.col, file: at.file, sp: false, hs: null, bol: false });
        if (toks.length === 0 && nextIsPaste) out.push({ k: "placemarker", v: "", raw: "", line: at.line, col: at.col, file: at.file, sp: false, hs: null, bol: false });
        continue;
      }
      out.push({ ...t });
    }
    // perform ## pasting
    const res = [];
    for (let i = 0; i < out.length; i++) {
      const t = out[i];
      if (t.paste && res.length && i + 1 < out.length) {
        const l = res.pop();
        const r = out[++i];
        const text = (l.raw || "") + (r.raw || "");
        if (text === "") { res.push({ ...l, k: "placemarker", raw: "", v: "" }); continue; }
        const lexed = lex(text, at.file, this.diag);
        if (lexed.length === 1) {
          const nt = lexed[0];
          res.push({ ...nt, line: at.line, col: at.col, sp: l.sp, bol: false, hs: null });
        } else {
          this.diag.error(at, `pasting "${l.raw}" and "${r.raw}" does not give a valid preprocessing token`);
          res.push(l, r);
        }
      } else if (t.paste) continue;
      else res.push(t);
    }
    return res.filter((t) => t.k !== "placemarker");
  }

  /* ---- conditional expressions ---- */
  evalIf(line, dirTok) {
    const toks = [];
    for (let i = 0; i < line.length; i++) {
      const t = line[i];
      if (t.k === "id" && t.v === "defined") {
        let j = i + 1, paren = false;
        if (line[j] && line[j].v === "(") { paren = true; j++; }
        const nm = line[j];
        if (!nm || nm.k !== "id") { this.diag.error(dirTok, "operator \"defined\" requires an identifier"); return 0n; }
        j++;
        if (paren) { if (line[j] && line[j].v === ")") j++; else this.diag.error(dirTok, "missing ')' after \"defined\""); }
        toks.push({ ...t, k: "num", v: this.macros.has(nm.v) ? "1" : "0", raw: "1" });
        i = j - 1;
      } else toks.push(t);
    }
    const ex = this.expandList(toks);
    let p = 0;
    const diag = this.diag;
    const peek = () => ex[p];
    const isP = (v) => ex[p] && ex[p].k === "p" && ex[p].v === v;
    const fail = (msg) => { diag.error(dirTok, msg); throw new CompileError(msg); };
    const primary = () => {
      const t = ex[p++];
      if (!t) fail("#if with no expression");
      if (t.k === "num") {
        const m = /^(0[xX][0-9a-fA-F]+|0[bB][01]+|\d+)[uUlL]*$/.exec(t.v);
        if (!m) fail(`invalid integer constant in #if: ${t.v}`);
        let s = m[1];
        if (/^0[0-7]+$/.test(s)) s = "0o" + s.slice(1);
        return BigInt(s);
      }
      if (t.k === "chr") return BigInt(t.v);
      if (t.k === "id") return 0n;
      if (t.k === "p" && t.v === "(") { const v = cond(); if (!isP(")")) fail("missing ')' in expression"); p++; return v; }
      if (t.k === "p" && (t.v === "-" || t.v === "+" || t.v === "!" || t.v === "~")) {
        const v = primary();
        return t.v === "-" ? -v : t.v === "+" ? v : t.v === "!" ? (v === 0n ? 1n : 0n) : ~v;
      }
      fail(`token "${t.raw}" is not valid in preprocessor expressions`);
    };
    const levels = [["*", "/", "%"], ["+", "-"], ["<<", ">>"], ["<", "<=", ">", ">="], ["==", "!="], ["&"], ["^"], ["|"], ["&&"], ["||"]];
    const apply = (op, a, b) => {
      switch (op) {
        case "*": return a * b;
        case "/": if (b === 0n) fail("division by zero in #if"); return a / b;
        case "%": if (b === 0n) fail("division by zero in #if"); return a % b;
        case "+": return a + b; case "-": return a - b;
        case "<<": return a << b; case ">>": return a >> b;
        case "<": return a < b ? 1n : 0n; case "<=": return a <= b ? 1n : 0n;
        case ">": return a > b ? 1n : 0n; case ">=": return a >= b ? 1n : 0n;
        case "==": return a === b ? 1n : 0n; case "!=": return a !== b ? 1n : 0n;
        case "&": return a & b; case "^": return a ^ b; case "|": return a | b;
        case "&&": return a !== 0n && b !== 0n ? 1n : 0n;
        case "||": return a !== 0n || b !== 0n ? 1n : 0n;
      }
    };
    const bin = (lvl) => {
      if (lvl < 0) return primary();
      let l = bin(lvl - 1);
      while (ex[p] && ex[p].k === "p" && levels[lvl].includes(ex[p].v)) {
        const op = ex[p++].v;
        const r = bin(lvl - 1);
        l = apply(op, l, r);
      }
      return l;
    };
    const cond = () => {
      const c = bin(levels.length - 1);
      if (isP("?")) {
        p++;
        const a = cond();
        if (!isP(":")) fail("expected ':' in #if");
        p++;
        const b = cond();
        return c !== 0n ? a : b;
      }
      return c;
    };
    const v = cond();
    if (p < ex.length) fail(`extra tokens at end of #if directive`);
    return v;
  }

  /* ---- directives ---- */
  active() { return this.cond.every((c) => c.on); }

  directive(hashTok) {
    const line = this.readLine();
    const d = line[0];
    if (!d) return;                              // null directive
    const name = d.k === "id" ? d.v : d.raw;
    const rest = line.slice(1);
    const c = this.cond[this.cond.length - 1];
    switch (name) {
      case "if": case "ifdef": case "ifndef": {
        if (!this.active()) { this.cond.push({ on: false, taken: true, outer: false, seenElse: false }); return; }
        let v;
        if (name === "if") { try { v = this.evalIf(rest, d) !== 0n; } catch (e) { if (!(e instanceof CompileError)) throw e; v = false; } }
        else {
          if (!rest[0] || rest[0].k !== "id") { this.diag.error(d, `macro name missing in #${name}`); v = false; }
          else v = this.macros.has(rest[0].v) === (name === "ifdef");
        }
        this.cond.push({ on: v, taken: v, seenElse: false });
        return;
      }
      case "elif": {
        if (!c) { this.diag.error(d, "#elif without #if"); return; }
        if (c.seenElse) this.diag.error(d, "#elif after #else");
        const outerActive = this.cond.slice(0, -1).every((x) => x.on);
        if (c.taken || !outerActive) c.on = false;
        else { let v = false; try { v = this.evalIf(rest, d) !== 0n; } catch (e) { if (!(e instanceof CompileError)) throw e; } c.on = v; c.taken = v; }
        return;
      }
      case "else": {
        if (!c) { this.diag.error(d, "#else without #if"); return; }
        if (c.seenElse) this.diag.error(d, "#else after #else");
        c.seenElse = true;
        const outerActive = this.cond.slice(0, -1).every((x) => x.on);
        c.on = !c.taken && outerActive;
        c.taken = true;
        return;
      }
      case "endif":
        if (!c) this.diag.error(d, "#endif without #if"); else this.cond.pop();
        return;
    }
    if (!this.active()) return;
    switch (name) {
      case "define": return this.doDefine(rest, d);
      case "undef": if (rest[0]) this.macros.delete(rest[0].v); return;
      case "include": return this.doInclude(rest, d);
      case "error": this.diag.fatal(d, "#error " + rest.map((t) => t.raw).join(" ")); return;
      case "warning": this.diag.warn(d, "#warning " + rest.map((t) => t.raw).join(" ")); return;
      case "pragma": case "line": case "ident": case "sccs": return;
      default:
        this.diag.error(d, `invalid preprocessing directive #${name}`);
    }
  }

  doDefine(rest, d) {
    const nm = rest[0];
    if (!nm || nm.k !== "id") { this.diag.error(d, "macro names must be identifiers"); return; }
    const m = { name: nm.v, fn: false, params: [], variadic: false, body: [] };
    let i = 1;
    if (rest[1] && rest[1].k === "p" && rest[1].v === "(" && !rest[1].sp) {
      m.fn = true;
      i = 2;
      for (;;) {
        const t = rest[i++];
        if (!t) { this.diag.error(d, "missing ')' in macro parameter list"); return; }
        if (t.k === "p" && t.v === ")") break;
        if (t.k === "p" && t.v === "...") { m.variadic = true; if (rest[i] && rest[i].v === ")") i++; break; }
        if (t.k === "id") {
          if (rest[i] && rest[i].k === "p" && rest[i].v === "...") { m.variadic = true; m.params.push(t.v); i++; m.params.pop(); m.vaName = t.v; if (rest[i] && rest[i].v === ")") i++; break; }
          m.params.push(t.v);
          if (rest[i] && rest[i].v === ",") i++;
        } else if (t.k === "p" && t.v === ",") continue;
        else { this.diag.error(d, "invalid macro parameter list"); return; }
      }
    }
    m.body = rest.slice(i).map((t, k) => ({ ...t, bol: false, sp: k === 0 ? false : t.sp }));
    this.macros.set(nm.v, m);
  }

  doInclude(rest, d) {
    let name = null, angle = false;
    if (rest[0] && rest[0].k === "str") name = String.fromCharCode(...rest[0].v);
    else {
      const ex = this.expandList(rest);
      if (ex[0] && ex[0].k === "str") name = String.fromCharCode(...ex[0].v);
      else if (ex[0] && ex[0].v === "<") {
        angle = true;
        name = "";
        for (let i = 1; i < ex.length && ex[i].v !== ">"; i++) name += (ex[i].sp && name ? " " : "") + ex[i].raw;
      }
    }
    if (rest[0] && rest[0].v === "<") {
      angle = true;
      name = "";
      for (let i = 1; i < rest.length && rest[i].v !== ">"; i++) name += rest[i].raw;
    }
    if (name == null) { this.diag.error(d, "#include expects \"FILENAME\" or <FILENAME>"); return; }
    if (UNSUPPORTED_HEADERS[name]) this.diag.fatal(d, `${name}: ${UNSUPPORTED_HEADERS[name]}`);
    const text = HEADERS[name];
    if (text === undefined) this.diag.fatal(d, `${name}: No such file or directory`);
    if (this.depth > 30) this.diag.fatal(d, "#include nested too deeply");
    this.pushFile(text, name);
  }

  pushFile(text, name) {
    const toks = lex(text, name, this.diag);
    this.depth++;
    this.frames.push({ toks, i: 0, isFile: true });
  }

  /** Runs the preprocessor over a whole source file and returns the final token list. */
  run(source, fileName) {
    this.frames = [];
    this.fileName = fileName;
    this.frames.push({ toks: lex(source, fileName, this.diag), i: 0, isFile: true });
    this.depth = 1;
    const out = [];
    const baseCond = 0;
    for (;;) {
      const t = this.pull();
      if (t === EOF_TOK) break;
      if (t.bol && t.k === "p" && t.v === "#") { this.directive(t); continue; }
      if (!this.active()) continue;
      this.unread(t);
      const e = this.nextExpanded();
      if (e === EOF_TOK) break;
      out.push(e);
    }
    if (this.cond.length > baseCond) this.diag.error(EOF_TOK, "unterminated conditional directive");
    const last = out.length ? out[out.length - 1] : { file: fileName, line: 1, col: 1 };
    out.push({ ...EOF_TOK, file: last.file, line: last.line, col: last.col + 1 });
    return out;
  }
}
