/* ==========================================================================
   parser.js — declarations, statements, initializers (expressions: expr.js)
   Builds a fully typed AST (implicit conversions are explicit cast nodes) and
   lays out global data. Errors are collected in `diag`.
   ========================================================================== */
import { CompileError, Preprocessor, Diag } from "./pp.js";
import { HEADERS } from "./headers.js";
import * as T from "./types.js";
import { exprMethods } from "./expr.js";

const { VOID, BOOL, CHAR, SCHAR, UCHAR, SHORT, USHORT, INT, UINT, LONG, ULONG, LLONG, ULLONG, FLOAT, DOUBLE, LDOUBLE } = T;

export const DATA_BASE = 4096;

const TYPE_WORDS = new Set(["void", "_Bool", "char", "short", "int", "long", "float", "double", "signed", "unsigned", "__signed__",
  "struct", "union", "enum", "typedef", "static", "extern", "auto", "register", "inline", "__inline", "__inline__", "_Noreturn",
  "const", "volatile", "restrict", "__restrict", "__restrict__", "__const", "__volatile__", "_Alignas", "__attribute__",
  "typeof", "__typeof__", "__extension__", "_Thread_local"]);
const KEYWORDS = new Set([...TYPE_WORDS, "break", "case", "continue", "default", "do", "else", "for", "goto", "if", "return",
  "sizeof", "switch", "while", "_Alignof", "_Static_assert", "_Generic", "asm", "__asm__", "__alignof__"]);

export class Parser {
  constructor(tokens, diag, opts = {}) {
    this.t = tokens;
    this.p = 0;
    this.diag = diag;
    this.hostSymbols = opts.hostSymbols || new Set();
    this.scopes = [{ vars: new Map(), tags: new Map() }];
    this.fn = null;
    this.funcs = [];            // defined functions (in order)
    this.allFuncs = new Map();  // name -> function object (declared or defined)
    this.globals = [];
    this.mem = new Uint8Array(1 << 16);
    this.memEnd = DATA_BASE;    // next free address in the static data area
    this.strings = new Map();
    this.table = [null];        // function-pointer table: index -> function object
    this.loopDepth = 0;
    this.swStack = [];
    this.loadedHeaders = new Set();
    this.curAttr = null;
    this.uid = 0;
  }

  /* ------------------------------------------------------------ tokens */
  get tok() { return this.t[this.p]; }
  peekAt(n) { return this.t[Math.min(this.p + n, this.t.length - 1)]; }
  is(v) { const t = this.t[this.p]; return t.v === v && (t.k === "p" || t.k === "id"); }
  isAt(n, v) { const t = this.peekAt(n); return t.v === v && (t.k === "p" || t.k === "id"); }
  next() { const t = this.t[this.p]; if (t.k !== "eof") this.p++; return t; }
  eat(v) { if (this.is(v)) { this.p++; return true; } return false; }
  prevEnd() {
    const pt = this.t[Math.max(0, this.p - 1)];
    return { file: pt.file, line: pt.line, col: pt.col + (pt.raw ? pt.raw.length : 1) };
  }
  tokText(t) { return t.k === "eof" ? "end of input" : t.raw; }
  expect(v) {
    if (this.eat(v)) return;
    const t = this.tok;
    const where = v === ";" || v === ")" || v === "]" || v === "}" ? this.prevEnd() : t;
    this.diag.fatal(where, `expected '${v}' before '${this.tokText(t)}'`);
  }
  error(tok, msg) { this.diag.error(tok, msg); }
  warn(tok, msg) { this.diag.warn(tok, msg); }
  fatal(tok, msg) { this.diag.fatal(tok, msg); }

  /* ------------------------------------------------------------ scopes */
  pushScope() { this.scopes.push({ vars: new Map(), tags: new Map() }); }
  popScope() { this.scopes.pop(); }
  findVar(name) {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const e = this.scopes[i].vars.get(name);
      if (e) return e;
    }
    return null;
  }
  findTag(name, onlyInner) {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const e = this.scopes[i].tags.get(name);
      if (e) return e;
      if (onlyInner) break;
    }
    return null;
  }
  declare(name, entry) { this.scopes[this.scopes.length - 1].vars.set(name, entry); }

  isTypeStart(t = this.tok) {
    if (t.k !== "id") return false;
    if (TYPE_WORDS.has(t.v)) return true;
    if (KEYWORDS.has(t.v)) return false;
    const e = this.findVar(t.v);
    return !!e && e.kind === "typedef";
  }

  /* -------------------------------------------------------- static data */
  allocData(size, alignment = 1) {
    this.memEnd = T.align(this.memEnd, Math.max(1, alignment));
    const addr = this.memEnd;
    this.memEnd += Math.max(size, 0);
    if (this.memEnd - DATA_BASE > this.mem.length) {
      const nm = new Uint8Array(Math.max(this.mem.length * 2, this.memEnd - DATA_BASE + 1024));
      nm.set(this.mem);
      this.mem = nm;
    }
    return addr;
  }
  dv() { return new DataView(this.mem.buffer); }
  stringLiteral(bytes) {
    const key = bytes.join(",");
    let addr = this.strings.get(key);
    if (addr === undefined) {
      addr = this.allocData(bytes.length + 1, 1);
      for (let i = 0; i < bytes.length; i++) this.mem[addr - DATA_BASE + i] = bytes[i];
      this.strings.set(key, addr);
    }
    return addr;
  }
  tableIndex(fnObj) {
    if (fnObj.tableIdx === undefined) { fnObj.tableIdx = this.table.length; this.table.push(fnObj); }
    return fnObj.tableIdx;
  }

  /* ------------------------------------------------------ temp objects */
  newTemp(ty, name = "") {
    const o = { kind: "local", name, ty, temp: true, addrTaken: false, id: this.uid++ };
    if (this.fn) this.fn.locals.push(o);
    else { o.kind = "global"; o.addr = this.allocData(ty.size, ty.align); o.defined = true; }
    return o;
  }

  /* ============================================================ program */
  parseProgram() {
    try {
      while (this.tok.k !== "eof") this.topLevel();
    } catch (e) {
      if (!(e instanceof CompileError)) throw e;
    }
    return this;
  }

  topLevel() {
    if (this.eat(";")) return;
    if (this.is("_Static_assert")) { this.staticAssert(); return; }
    if (this.is("asm") || this.is("__asm__")) { this.skipParens(); this.eat(";"); return; }
    const startTok = this.tok;
    const spec = this.declspec(true);
    if (this.eat(";")) return;
    let first = true;
    for (;;) {
      const d = this.declarator(spec.ty);
      if (!d.name) this.fatal(this.tok, "expected identifier or '(' before '" + this.tokText(this.tok) + "'");
      if (spec.storage === "typedef") {
        this.declare(d.name, { kind: "typedef", ty: d.ty });
      } else if (d.ty.k === "func") {
        if (first && this.is("{")) { this.funcDef(spec, d); return; }
        this.declareFunc(d, spec);
      } else {
        this.globalVar(d, spec);
      }
      first = false;
      if (this.eat(",")) continue;
      this.expect(";");
      return;
    }
  }

  skipParens() {
    this.next();
    if (!this.is("(")) return;
    let depth = 0;
    do {
      if (this.is("(")) depth++;
      else if (this.is(")")) depth--;
      if (this.tok.k === "eof") break;
      this.next();
    } while (depth > 0);
  }

  staticAssert() {
    const t = this.next();
    this.expect("(");
    const e = this.condExpr();
    let msg = "static assertion failed";
    if (this.eat(",") && this.tok.k === "str") msg = String.fromCharCode(...this.next().v);
    this.expect(")");
    this.eat(";");
    try { if (this.constInt(e) === 0n) this.error(t, `static assertion failed: "${msg}"`); } catch (_) { this.error(t, "expression in static assertion is not constant"); }
  }

  /* ------------------------------------------------- attributes / asm */
  skipAttributes() {
    while (this.is("__attribute__") || this.is("__asm__") || this.is("asm") || this.is("__extension__")) {
      const kw = this.next().v;
      if (kw === "__extension__") continue;
      if (!this.is("(")) continue;
      const start = this.p;
      let depth = 0;
      do {
        if (this.is("(")) depth++;
        else if (this.is(")")) depth--;
        if (this.tok.k === "eof") break;
        this.next();
      } while (depth > 0);
      if (kw === "__attribute__") {
        // look for format(printf|scanf, a, b)
        for (let i = start; i < this.p; i++) {
          const t = this.t[i];
          if ((t.v === "format" || t.v === "__format__") && this.t[i + 1].v === "(") {
            const kind = this.t[i + 2].v;
            const a = Number(this.t[i + 4]?.v), b = Number(this.t[i + 6]?.v);
            if ((kind === "printf" || kind === "scanf" || kind === "__printf__") && a >= 1) this.curAttr = { kind: kind === "scanf" ? "scanf" : "printf", fmt: a, args: b };
          }
          if (t.v === "noreturn" || t.v === "__noreturn__") this.curAttr = { ...(this.curAttr || {}), noreturn: true };
        }
      }
    }
  }

  /* ================================================== declaration specs */
  declspec(allowStorage) {
    let ty = null, storage = null, isConst = false;
    const c = { void: 0, bool: 0, char: 0, short: 0, int: 0, long: 0, float: 0, double: 0, signed: 0, unsigned: 0 };
    let sawWord = false;
    const startTok = this.tok;
    this.curAttr = null;
    for (;;) {
      const t = this.tok;
      if (t.k !== "id") break;
      const v = t.v;
      if (v === "typedef" || v === "static" || v === "extern" || v === "auto" || v === "register") {
        if (!allowStorage) this.error(t, "storage class specified for parameter");
        if (v === "register" || v === "auto") { this.next(); continue; }
        if (storage && storage !== v) this.error(t, "multiple storage classes in declaration specifiers");
        storage = v; this.next(); continue;
      }
      if (v === "inline" || v === "__inline" || v === "__inline__" || v === "_Noreturn" || v === "volatile" || v === "__volatile__" ||
          v === "restrict" || v === "__restrict" || v === "__restrict__" || v === "_Thread_local") { this.next(); continue; }
      if (v === "const" || v === "__const") { isConst = true; this.next(); continue; }
      if (v === "__attribute__" || v === "__extension__") { this.skipAttributes(); continue; }
      if (v === "_Alignas") { this.skipParens(); continue; }
      if (v === "struct" || v === "union" || v === "enum" || v === "typeof" || v === "__typeof__" ||
          (!KEYWORDS.has(v) && this.findVar(v)?.kind === "typedef")) {
        if (ty || sawWord) break;
        if (v === "struct" || v === "union") ty = this.structSpec();
        else if (v === "enum") ty = this.enumSpec();
        else if (v === "typeof" || v === "__typeof__") {
          this.next(); this.expect("(");
          if (this.isTypeStart()) { ty = this.typeName(); }
          else { const e = this.expr(); ty = e.ty; }
          this.expect(")");
        } else { ty = this.findVar(v).ty; this.next(); }
        continue;
      }
      const map = { void: "void", _Bool: "bool", char: "char", short: "short", int: "int", long: "long", float: "float", double: "double", signed: "signed", __signed__: "signed", unsigned: "unsigned" };
      if (map[v]) {
        if (ty) break;
        c[map[v]]++; sawWord = true; this.next(); continue;
      }
      break;
    }
    if (!ty) {
      const u = c.unsigned > 0, s = c.signed > 0;
      if (c.void) ty = VOID;
      else if (c.bool) ty = BOOL;
      else if (c.char) ty = u ? UCHAR : s ? SCHAR : CHAR;
      else if (c.short) ty = u ? USHORT : SHORT;
      else if (c.double) ty = c.long ? LDOUBLE : DOUBLE;
      else if (c.float) ty = FLOAT;
      else if (c.long >= 2) ty = u ? ULLONG : LLONG;
      else if (c.long === 1) ty = u ? ULONG : LONG;
      else if (c.int || u || s) ty = u ? UINT : INT;
      else {
        // implicit int ("main() { ... }") is accepted with a warning, like gcc
        if (!storage && !isConst && allowStorage === true && this.tok.k === "id" && !this.isTypeStart()) {
          this.warn(this.tok, "type defaults to 'int' in declaration");
          ty = INT;
        } else if (storage || isConst) { ty = INT; }
        else this.fatal(this.tok, `expected declaration specifiers before '${this.tokText(this.tok)}'`);
      }
      if ((c.int > 1) || (c.char + c.short + c.int > 1 && !(c.int === 1 && (c.short || c.long))) || (c.float && c.double) ||
          (c.signed && c.unsigned) || (c.short && c.long)) {
        if (!(c.int === 1 && c.char + c.short + c.float + c.double === 0)) this.error(startTok, "invalid combination of type specifiers in declaration");
      }
    }
    if (isConst) ty = T.qualConst(ty);
    return { ty, storage, attr: this.curAttr };
  }

  typeName() {
    const spec = this.declspec(false);
    return this.abstractDeclarator(spec.ty);
  }

  abstractDeclarator(ty) {
    return this.declarator(ty, true).ty;
  }

  /* ---------------------------------------------------------- declarators */
  declarator(ty, abstract = false) {
    this.skipAttributes();
    while (this.is("*")) {
      this.next();
      ty = T.ptrTo(ty);
      for (;;) {
        if (this.is("const") || this.is("__const")) { this.next(); ty = T.qualConst(ty); }
        else if (this.is("volatile") || this.is("restrict") || this.is("__restrict") || this.is("__restrict__") || this.is("__volatile__")) this.next();
        else if (this.is("__attribute__")) this.skipAttributes();
        else break;
      }
    }
    let name = null, nameTok = null;
    if (this.is("(") && this.isNestedDeclarator()) {
      this.next();
      const save = this.p;
      // skip the nested declarator to find what follows it
      let depth = 1;
      while (depth > 0 && this.tok.k !== "eof") { if (this.is("(")) depth++; else if (this.is(")")) depth--; this.next(); }
      const baseTy = this.typeSuffix(ty);
      const after = this.p;
      this.p = save;
      const inner = this.declarator(baseTy, abstract);
      this.expect(")");
      this.p = after;
      return { ty: inner.ty, name: inner.name, tok: inner.tok, pnames: inner.pnames || baseTy.pnames };
    }
    if (this.tok.k === "id" && !abstract) {
      if (KEYWORDS.has(this.tok.v)) this.fatal(this.tok, `expected identifier or '(' before '${this.tok.raw}'`);
      nameTok = this.next(); name = nameTok.v;
    } else if (this.tok.k === "id" && abstract && !KEYWORDS.has(this.tok.v) && !this.isTypeStart()) {
      nameTok = this.next(); name = nameTok.v;
    }
    this.skipAttributes();
    ty = this.typeSuffix(ty);
    this.skipAttributes();
    return { ty, name, tok: nameTok, pnames: ty.pnames };
  }

  isNestedDeclarator() {
    const n = this.peekAt(1);
    if (n.k === "p" && (n.v === "*" || n.v === "(" || n.v === "^")) return true;
    if (n.k === "id" && n.v === "__attribute__") return true;
    if (n.k === "id" && !this.isTypeStart(n) && !KEYWORDS.has(n.v)) return true;
    return false;
  }

  typeSuffix(ty) {
    if (this.is("(")) {
      this.next();
      return this.funcParams(ty);
    }
    if (this.is("[")) {
      this.next();
      while (this.is("static") || this.is("const") || this.is("restrict") || this.is("volatile") || this.is("__restrict")) this.next();
      let len = -1, vla = null;
      if (this.is("]")) { this.next(); }
      else if (this.is("*") && this.isAt(1, "]")) { this.next(); this.next(); }
      else {
        const e = this.assign();
        this.expect("]");
        const c = this.tryConstInt(e);
        if (c === null) vla = e;
        else {
          len = Number(c);
          if (c < 0n) this.error(this.tok, "size of array is negative");
        }
      }
      const base = this.typeSuffix(ty);
      if (base.k === "func") this.error(this.tok, "declaration of 'array of functions'");
      if (base.size === 0 && base.k !== "array" && base.k !== "void" && !(base.k === "struct" && base.complete === false)) { /* ok */ }
      const arr = T.arrayOf(base, vla ? -1 : len);
      if (vla) { arr.vla = vla; arr.isVla = true; }
      return arr;
    }
    return ty;
  }

  funcParams(ret) {
    const attrCarry = this.curAttr;
    if (this.is(")")) { this.next(); const f = T.funcOf(ret, [], false, false); f.pnames = []; return f; }
    if (this.is("void") && this.isAt(1, ")")) { this.next(); this.next(); const f = T.funcOf(ret, [], false, true); f.pnames = []; return f; }
    const params = [], pnames = [];
    let variadic = false;
    for (;;) {
      if (this.eat("...")) { variadic = true; break; }
      const spec = this.declspec(false);
      const d = this.declarator(spec.ty);
      let ty = d.ty;
      if (ty.k === "array") ty = T.ptrTo(ty.base);
      else if (ty.k === "func") ty = T.ptrTo(ty);
      params.push(ty);
      pnames.push({ name: d.name, tok: d.tok || this.tok });
      if (!this.eat(",")) break;
    }
    this.expect(")");
    const f = T.funcOf(ret, params, variadic, true);
    f.pnames = pnames;
    this.curAttr = attrCarry || this.curAttr;
    return f;
  }

  /* ======================================================= struct / enum */
  structSpec() {
    const kw = this.next().v;                       // struct | union
    this.skipAttributes();
    let tag = null, tagTok = null;
    if (this.tok.k === "id" && !this.is("{")) { tagTok = this.next(); tag = tagTok.v; }
    this.skipAttributes();
    if (!this.is("{")) {
      if (!tag) this.fatal(this.tok, "expected identifier or '{' after '" + kw + "'");
      let ty = this.findTag(tag);
      if (ty && ty.k !== kw) { this.error(tagTok, `'${tag}' defined as wrong kind of tag`); }
      if (!ty) {
        ty = { k: kw, tag, members: [], size: 0, align: 1, complete: false };
        this.scopes[this.scopes.length - 1].tags.set(tag, ty);
      }
      return ty;
    }
    this.next();
    let ty = tag ? this.findTag(tag, true) : null;
    if (ty && ty.complete) { this.error(tagTok, `redefinition of '${kw} ${tag}'`); ty = null; }
    if (!ty) {
      ty = { k: kw, tag, members: [], size: 0, align: 1, complete: false };
      if (tag) this.scopes[this.scopes.length - 1].tags.set(tag, ty);
    }
    const members = [];
    while (!this.is("}")) {
      if (this.tok.k === "eof") this.fatal(this.tok, "expected '}' at end of input");
      if (this.is("_Static_assert")) { this.staticAssert(); continue; }
      const spec = this.declspec(false);
      if (this.is(";") && (spec.ty.k === "struct" || spec.ty.k === "union") && !spec.ty.tag) {
        this.next();
        members.push({ name: null, ty: spec.ty, anon: true });       // anonymous struct/union member
        continue;
      }
      for (;;) {
        const d = this.declarator(spec.ty);
        if (this.is(":")) {
          this.error(this.tok, "bit-fields are not supported by this compiler");
          this.next(); this.condExpr();
        }
        if (!d.name) this.fatal(this.tok, "expected declarator in struct member");
        if (d.ty.k === "func") this.error(d.tok, `field '${d.name}' declared as a function`);
        if (d.ty.size === 0 && !(d.ty.k === "array" && d.ty.len < 0) && d.ty.k !== "void" && !d.ty.complete && (d.ty.k === "struct" || d.ty.k === "union")) {
          this.error(d.tok, `field '${d.name}' has incomplete type`);
        }
        members.push({ name: d.name, ty: d.ty, tok: d.tok });
        if (!this.eat(",")) break;
      }
      this.expect(";");
    }
    this.expect("}");
    // layout
    let off = 0, maxAlign = 1, size = 0;
    for (const m of members) {
      const al = m.ty.align || 1;
      if (kw === "struct") { off = T.align(off, al); m.off = off; off += m.ty.size; }
      else { m.off = 0; size = Math.max(size, m.ty.size); }
      maxAlign = Math.max(maxAlign, al);
    }
    ty.members = members;
    ty.align = maxAlign;
    ty.size = T.align(kw === "struct" ? off : size, maxAlign);
    ty.complete = true;
    this.skipAttributes();
    return ty;
  }

  findMember(sty, name) {
    for (const m of sty.members) {
      if (m.name === name) return { m, off: m.off };
      if (m.anon) {
        const r = this.findMember(m.ty, name);
        if (r) return { m: r.m, off: m.off + r.off };
      }
    }
    return null;
  }

  enumSpec() {
    this.next();
    this.skipAttributes();
    let tag = null, tagTok = null;
    if (this.tok.k === "id") { tagTok = this.next(); tag = tagTok.v; }
    if (!this.is("{")) {
      if (!tag) this.fatal(this.tok, "expected identifier or '{' after 'enum'");
      return INT;
    }
    this.next();
    let val = 0n;
    while (!this.is("}")) {
      const nt = this.next();
      if (nt.k !== "id") this.fatal(nt, `expected identifier before '${this.tokText(nt)}'`);
      if (this.eat("=")) val = this.constInt(this.condExpr());
      this.declare(nt.v, { kind: "enum", val });
      val += 1n;
      if (!this.eat(",")) break;
    }
    this.expect("}");
    return INT;
  }

  /* ============================================ globals and functions */
  declareFunc(d, spec) {
    const name = d.name;
    let f = this.allFuncs.get(name);
    if (f) {
      if (f.ty.proto && d.ty.proto && !T.sameType(f.ty, d.ty)) this.error(d.tok, `conflicting types for '${name}'`);
      else if (d.ty.proto && !f.ty.proto) f.ty = d.ty;
    } else {
      f = { kind: "func", name, ty: d.ty, defined: false, used: false, isStatic: spec.storage === "static", locals: [], params: [] };
      this.allFuncs.set(name, f);
    }
    if (spec.attr && spec.attr.kind) f.fmt = spec.attr;
    if (spec.attr && spec.attr.noreturn) f.noreturn = true;
    this.scopes[0].vars.set(name, { kind: "var", obj: f });
    return f;
  }

  funcDef(spec, d) {
    if (this.fn) this.fatal(d.tok, "nested functions are not supported");
    const name = d.name;
    const f = this.declareFunc(d, spec);
    if (f.defined) this.error(d.tok, `redefinition of '${name}'`);
    f.ty = d.ty.proto || !f.ty.proto ? d.ty : f.ty;
    f.defined = true;
    f.tok = d.tok;
    f.locals = [];
    f.params = [];
    this.fn = f;
    f.hasVa = f.ty.variadic;
    this.pushScope();
    const pn = d.pnames || [];
    f.ty.params.forEach((pty, i) => {
      const o = { kind: "local", name: pn[i]?.name || "", ty: pty, isParam: true, addrTaken: false, id: this.uid++, tok: pn[i]?.tok };
      f.params.push(o);
      f.locals.push(o);
      if (o.name) this.declare(o.name, { kind: "var", obj: o });
    });
    if (!f.ty.proto && f.ty.params.length === 0) f.ty = T.funcOf(f.ty.ret, [], false, true);
    f.body = this.compound(true);
    this.popScope();
    this.fn = null;
    this.funcs.push(f);
    this.checkLabels(f);
  }

  checkLabels(f) { /* goto/label consistency is verified during code generation */ }

  globalVar(d, spec) {
    const name = d.name;
    let ty = d.ty;
    const isExtern = spec.storage === "extern";
    let g = this.scopes[0].vars.get(name);
    g = g && g.kind === "var" && g.obj.kind === "global" ? g.obj : null;
    if (g && !T.sameType(g.ty, ty) && !(g.ty.k === "array" && ty.k === "array")) this.error(d.tok, `conflicting types for '${name}'`);
    const hasInit = this.is("=");
    if (hasInit) {
      this.next();
      const init = this.parseInit(ty);
      if (ty.k === "array" && ty.len < 0) ty = init.ty;
      if (!g) g = this.makeGlobal(name, ty, spec.storage === "static", d.tok);
      else if (g.ty.k === "array" && g.ty.len < 0) { g.ty = ty; g.addr = this.allocData(ty.size, ty.align); }
      if (g.initialized) this.error(d.tok, `redefinition of '${name}'`);
      g.initialized = true; g.defined = true;
      this.writeInit(init, g.addr, d.tok);
    } else {
      if (!g) g = this.makeGlobal(name, ty, spec.storage === "static", d.tok);
      if (!isExtern) g.defined = true;
      if (ty.k === "array" && ty.len < 0 && !isExtern) { g.ty = T.arrayOf(ty.base, 1); g.addr = this.allocData(g.ty.size, g.ty.align); }
    }
    this.scopes[0].vars.set(name, { kind: "var", obj: g });
    return g;
  }

  makeGlobal(name, ty, isStatic, tok) {
    if (ty.k === "struct" || ty.k === "union") {
      if (!ty.complete) this.error(tok, `storage size of '${name}' isn't known`);
    }
    const g = { kind: "global", name, ty, addr: 0, defined: false, tok, isStatic };
    const size = ty.k === "array" && ty.len < 0 ? 0 : ty.size;
    g.addr = this.allocData(size, ty.align || 1);
    this.globals.push(g);
    return g;
  }

  /* ============================================================ statements */
  compound(isFuncBody = false) {
    const open = this.tok;
    this.expect("{");
    if (!isFuncBody) this.pushScope();
    const body = [];
    while (!this.is("}")) {
      if (this.tok.k === "eof") this.fatal(open, "expected '}' at end of input");
      this.blockItem(body);
    }
    this.next();
    if (!isFuncBody) this.popScope();
    return { k: "block", body, tok: open };
  }

  blockItem(body) {
    const t = this.tok;
    if (this.is("_Static_assert")) { this.staticAssert(); return; }
    const isLabel = t.k === "id" && !KEYWORDS.has(t.v) && this.isAt(1, ":") && !this.isAt(2, ":");
    if (this.isTypeStart() && !isLabel) {
      if (this.is("typeof") || this.is("__typeof__") || true) { this.localDeclaration(body); return; }
    }
    body.push(this.stmt());
  }

  stmt() {
    const t = this.tok;
    if (t.k === "id") {
      switch (t.v) {
        case "return": return this.returnStmt();
        case "if": {
          this.next(); this.expect("(");
          const c = this.condTest(this.expr()); this.expect(")");
          const th = this.stmtScoped();
          let el = null;
          if (this.eat("else")) el = this.stmtScoped();
          return { k: "if", c, t: th, e: el, tok: t };
        }
        case "while": {
          this.next(); this.expect("(");
          const c = this.condTest(this.expr()); this.expect(")");
          this.loopDepth++;
          const body = this.stmtScoped();
          this.loopDepth--;
          return { k: "for", init: null, c, inc: null, body, tok: t };
        }
        case "do": {
          this.next();
          this.loopDepth++;
          const body = this.stmtScoped();
          this.loopDepth--;
          if (!this.is("while")) this.fatal(this.tok, `expected 'while' before '${this.tokText(this.tok)}'`);
          this.next(); this.expect("(");
          const c = this.condTest(this.expr()); this.expect(")"); this.expect(";");
          return { k: "do", body, c, tok: t };
        }
        case "for": return this.forStmt();
        case "switch": return this.switchStmt();
        case "case": {
          this.next();
          const e = this.condExpr();
          if (this.is("...")) this.fatal(this.tok, "case ranges are not supported");
          this.expect(":");
          const sw = this.swStack[this.swStack.length - 1];
          if (!sw) { this.error(t, "'case' label not within a switch statement"); return { k: "nop" }; }
          let v = this.constInt(e, t);
          v = BigInt.asIntN(sw.e.ty.size * 8, v);
          if (sw.cases.some((c) => c.val === v)) this.error(t, "duplicate case value");
          sw.cases.push({ val: v });
          return { k: "case", idx: sw.cases.length - 1, tok: t };
        }
        case "default": {
          this.next(); this.expect(":");
          const sw = this.swStack[this.swStack.length - 1];
          if (!sw) { this.error(t, "'default' label not within a switch statement"); return { k: "nop" }; }
          if (sw.hasDefault) this.error(t, "multiple default labels in one switch");
          sw.hasDefault = true;
          return { k: "default", tok: t };
        }
        case "break":
          this.next(); this.expect(";");
          if (this.loopDepth === 0 && this.swStack.length === 0) this.error(t, "break statement not within loop or switch");
          return { k: "break", tok: t };
        case "continue":
          this.next(); this.expect(";");
          if (this.loopDepth === 0) this.error(t, "continue statement not within a loop");
          return { k: "continue", tok: t };
        case "goto": {
          this.next();
          const l = this.next();
          if (l.k !== "id") this.fatal(l, "expected identifier");
          this.expect(";");
          return { k: "goto", name: l.v, tok: l };
        }
        case "else":
          this.fatal(t, "'else' without a previous 'if'");
          break;
        case "asm": case "__asm__": this.skipParens(); this.eat(";"); return { k: "nop" };
      }
      if (!KEYWORDS.has(t.v) && this.isAt(1, ":") && !this.isAt(2, ":")) {
        this.next(); this.next();
        return { k: "label", name: t.v, tok: t };
      }
    }
    if (this.is("{")) return this.compound();
    if (this.eat(";")) return { k: "nop" };
    const e = this.expr();
    this.expect(";");
    return { k: "expr", e, tok: t };
  }

  /** A statement used as the body of if/for/while: it gets its own scope. */
  stmtScoped() {
    this.pushScope();
    const body = [];
    if (this.isTypeStart() && !(this.tok.k === "id" && this.isAt(1, ":"))) this.fatal(this.tok, "a declaration is not allowed here");
    const s = this.stmt();
    this.popScope();
    return s;
  }

  returnStmt() {
    const t = this.next();
    const fn = this.fn;
    const ret = fn.ty.ret;
    if (this.eat(";")) {
      if (ret.k !== "void") this.warn(t, "'return' with no value, in function returning non-void");
      return { k: "return", e: null, tok: t };
    }
    let e = this.expr();
    this.expect(";");
    if (ret.k === "void") {
      this.warn(t, "'return' with a value, in function returning void");
      return { k: "expr", e, tok: t, thenReturn: true };
    }
    e = this.assignConv(e, ret, t, "return");
    return { k: "return", e, tok: t };
  }

  forStmt() {
    const t = this.next();
    this.expect("(");
    this.pushScope();
    const pre = [];
    let init = null;
    if (this.isTypeStart()) { this.localDeclaration(pre); init = { k: "block", body: pre }; }
    else if (!this.is(";")) { const e = this.expr(); this.expect(";"); init = { k: "expr", e }; }
    else this.next();
    let c = null, inc = null;
    if (!this.is(";")) c = this.condTest(this.expr());
    this.expect(";");
    if (!this.is(")")) inc = { k: "expr", e: this.expr() };
    this.expect(")");
    this.loopDepth++;
    const body = this.stmtScoped();
    this.loopDepth--;
    this.popScope();
    return { k: "for", init, c, inc, body, tok: t };
  }

  switchStmt() {
    const t = this.next();
    this.expect("(");
    let e = this.rv(this.expr());
    this.expect(")");
    if (!T.isInt(e.ty)) this.error(t, "switch quantity not an integer");
    else e = this.promote(e);
    const sw = { k: "switch", e, cases: [], hasDefault: false, tok: t, body: null };
    this.swStack.push(sw);
    sw.body = this.stmtScoped();
    this.swStack.pop();
    return sw;
  }

  /* ------------------------------------------------ local declarations */
  localDeclaration(body) {
    const spec = this.declspec(true);
    if (this.eat(";")) return;
    for (;;) {
      const d = this.declarator(spec.ty);
      if (!d.name) this.fatal(this.tok, `expected identifier or '(' before '${this.tokText(this.tok)}'`);
      if (spec.storage === "typedef") {
        this.declare(d.name, { kind: "typedef", ty: d.ty });
      } else if (d.ty.k === "func") {
        const f = this.declareFunc(d, spec);
        this.declare(d.name, { kind: "var", obj: f });
      } else if (spec.storage === "extern") {
        let g = this.scopes[0].vars.get(d.name);
        g = g && g.kind === "var" && g.obj.kind === "global" ? g.obj : this.makeGlobal(d.name, d.ty, false, d.tok);
        this.declare(d.name, { kind: "var", obj: g });
        this.scopes[0].vars.set(d.name, { kind: "var", obj: g });
      } else if (spec.storage === "static") {
        let ty = d.ty;
        const gname = d.name;
        let init = null;
        if (this.eat("=")) { init = this.parseInit(ty); if (ty.k === "array" && ty.len < 0) ty = init.ty; }
        const g = this.makeGlobal(gname, ty, true, d.tok);
        g.defined = true; g.initialized = true;
        this.globals.pop();
        this.declare(d.name, { kind: "var", obj: g });
        if (init) this.writeInit(init, g.addr, d.tok);
      } else {
        this.localVar(d, body);
      }
      if (this.eat(",")) continue;
      this.expect(";");
      return;
    }
  }

  localVar(d, body) {
    let ty = d.ty;
    if (ty.k === "void") this.error(d.tok, `variable or field '${d.name}' declared void`);
    const hasInit = this.is("=");
    let init = null;
    const o = { kind: "local", name: d.name, ty, addrTaken: false, id: this.uid++, tok: d.tok };
    if (ty.k === "array" && ty.isVla) {
      this.vlaSetup(o, ty, body);
      ty = o.ty;
    }
    if (!hasInit && (ty.k === "struct" || ty.k === "union") && !ty.complete) this.error(d.tok, `storage size of '${d.name}' isn't known`);
    if (this.is("=") && !(ty.k === "array" && ty.isVla)) {
      this.declare(d.name, { kind: "var", obj: o });
      this.next();
      init = this.parseInit(ty);
      if (ty.k === "array" && ty.len < 0) { ty = init.ty; o.ty = ty; }
      this.fn.locals.push(o);
      this.localInit(o, init, body, d.tok);
      return;
    }
    if (this.is("=") && ty.isVla) this.error(this.tok, "variable-sized object may not be initialized");
    if (ty.k === "array" && ty.len < 0 && !ty.isVla) { this.error(d.tok, `array size missing in '${d.name}'`); o.ty = ty = T.arrayOf(ty.base, 1); }
    this.declare(d.name, { kind: "var", obj: o });
    this.fn.locals.push(o);
  }

  /** Variable-length arrays: the length is evaluated when the declaration runs. */
  vlaSetup(o, ty, body) {
    // Build element type chain; every VLA dimension gets a hidden length variable.
    const mkDim = (aty) => {
      let base = aty.base;
      if (base.k === "array" && base.isVla) base = mkDim(base);
      if (!aty.isVla) return T.arrayOf(base, aty.len);
      const lenVar = this.newTemp(UINT, "vlalen");
      body.push({ k: "expr", e: { k: "assign", l: { k: "var", obj: lenVar, ty: UINT }, r: this.mkCast(this.rv(aty.vla), UINT), ty: UINT } });
      const arr = { k: "array", base, len: -1, size: 0, align: base.align, isVla: true, lenVar };
      return arr;
    };
    const ty2 = mkDim(ty);
    o.ty = ty2;
    o.isVlaObj = true;
    o.vlaPtr = this.newTemp(T.ptrTo(ty2.base), "vlaptr");
    this.fn.hasVla = true;
    // allocation statement
    body.push({ k: "expr", e: { k: "vlaalloc", obj: o, ty: VOID } });
  }

  localInit(o, init, body, tok) {
    const ty = o.ty;
    const varNode = { k: "var", obj: o, ty };
    if (ty.k === "array" || ty.k === "struct" || ty.k === "union") {
      if (!(init.expr && (ty.k === "struct" || ty.k === "union") && T.isAgg(init.expr.ty))) {
        body.push({ k: "expr", e: { k: "zero", e: varNode, n: ty.size, ty: VOID } });
      }
    }
    this.emitInit(varNode, init, body, tok);
  }

  emitInit(target, init, body, tok) {
    const ty = target.ty;
    if (init.str) {                                  // char array from string literal
      const n = Math.min(init.str.length, ty.size);
      const addr = this.stringLiteral(init.str);
      body.push({ k: "expr", e: { k: "memcpy", dst: { k: "decay", e: target, ty: T.ptrTo(ty.base) }, src: { k: "num", v: BigInt(addr), ty: T.ptrTo(CHAR) }, n, ty: VOID } });
      return;
    }
    if (ty.k === "array") {
      for (let i = 0; i < init.children.length; i++) {
        const ch = init.children[i];
        if (!ch) continue;
        this.emitInit(this.mkIndexConst(target, i), ch, body, tok);
      }
      return;
    }
    if (ty.k === "struct" || ty.k === "union") {
      if (init.expr) {
        body.push({ k: "expr", e: this.mkAssign(target, init.expr, tok, true) });
        return;
      }
      for (const ch of init.children) {
        if (!ch) continue;
        this.emitInit(this.mkMemberNode(target, ch.member), ch, body, tok);
      }
      return;
    }
    if (init.expr) body.push({ k: "expr", e: this.mkAssign(target, init.expr, tok, true) });
  }

  mkIndexConst(arrNode, i) {
    const elem = arrNode.ty.base;
    const p = { k: "decay", e: arrNode, ty: T.ptrTo(elem) };
    this.markAddr(arrNode);
    const addr = { k: "add", l: p, r: { k: "num", v: BigInt(i * elem.size), ty: INT }, opty: INT, ty: T.ptrTo(elem) };
    return { k: "deref", e: addr, ty: elem };
  }
  mkMemberNode(sNode, mem) {
    return { k: "member", e: sNode, off: mem.off, ty: mem.ty, mem };
  }

  /* ============================================================ initializers */
  /** Initializer tree: { ty, expr, children[], str } */
  newInit(ty) {
    const init = { ty, expr: null, children: null, str: null };
    if (ty.k === "array") {
      init.children = [];
      init.flexible = ty.len < 0;
    } else if (ty.k === "struct" || ty.k === "union") {
      init.children = new Array(ty.members.length).fill(null);
    }
    return init;
  }

  parseInit(ty) {
    const init = this.newInit(ty);
    if (ty.k === "array" && ty.len < 0) {
      this.init2(init);
      const len = init.str ? init.str.length : init.children.length;
      init.ty = T.arrayOf(ty.base, len);
      return init;
    }
    this.init2(init);
    return init;
  }

  init2(init) {
    const ty = init.ty;
    if (ty.k === "array" && ty.base.k === "int" && ty.base.size === 1 && (this.tok.k === "str" || (this.is("{") && this.peekAt(1).k === "str" && (this.isAt(2, "}") || this.isAt(2, ","))))) {
      const braced = this.eat("{");
      let bytes = [];
      while (this.tok.k === "str") bytes = bytes.concat(this.next().v);
      if (braced) { this.eat(","); this.expect("}"); }
      bytes.push(0);
      if (ty.len >= 0 && bytes.length - 1 > ty.len) { this.warn(this.tok, "initializer-string for array of 'char' is too long"); }
      init.str = bytes.length > ty.len && ty.len >= 0 ? bytes.slice(0, ty.len) : bytes;
      if (ty.len < 0) init.str = bytes;
      return;
    }
    if (ty.k === "array") {
      if (this.is("{")) this.arrayInitBraced(init);
      else this.arrayInitElided(init, 0);
      return;
    }
    if (ty.k === "struct") {
      if (this.is("{")) { this.structInitBraced(init); return; }
      const save = this.p;
      const e = this.assign();
      if (T.isAgg(e.ty) && T.sameType(e.ty, ty) === false && e.ty === ty) { init.expr = e; return; }
      if (e.ty === ty) { init.expr = e; return; }
      this.p = save;
      this.structInitElided(init, 0);
      return;
    }
    if (ty.k === "union") {
      if (this.is("{")) {
        this.next();
        if (!this.is("}")) {
          if (this.is(".")) this.designated(init); else { init.children[0] = this.newInit(ty.members[0].ty); init.children[0].member = ty.members[0]; this.init2(init.children[0]); }
        }
        this.eat(",");
        this.expect("}");
        return;
      }
      const e = this.assign();
      if (e.ty === ty) { init.expr = e; return; }
      this.fatal(this.tok, "union initializer must be braced or a union value");
    }
    if (this.is("{")) {
      this.next();
      this.init2(init);
      this.eat(",");
      this.expect("}");
      return;
    }
    init.expr = this.assign();
  }

  skipExtraBraceItems() {
    // too many initializers: skip them with a warning
    let depth = 0;
    while (!(depth === 0 && this.is("}")) && this.tok.k !== "eof") {
      if (this.is("{")) depth++; else if (this.is("}")) depth--;
      this.next();
    }
  }

  arrayInitBraced(init) {
    const ty = init.ty;
    this.expect("{");
    let i = 0;
    while (!this.is("}")) {
      if (this.is("[")) {
        this.next();
        const idx = Number(this.constInt(this.condExpr()));
        this.expect("]");
        this.eat("=");
        i = idx;
      }
      if (ty.len >= 0 && i >= ty.len) { this.warn(this.tok, "excess elements in array initializer"); this.skipExtraBraceItems(); break; }
      const ch = init.children[i] || this.newInit(ty.base);
      init.children[i] = ch;
      this.init2(ch);
      i++;
      if (!this.eat(",")) break;
    }
    this.expect("}");
    for (let k = 0; k < init.children.length; k++) if (init.children[k] === undefined) init.children[k] = null;
  }

  arrayInitElided(init, start) {
    const ty = init.ty;
    let i = start;
    while ((ty.len < 0 || i < ty.len) && !this.is("}") && this.tok.k !== "eof") {
      if (i > start && !this.eat(",")) break;
      if (this.is("}")) break;
      if (this.is("[") || this.is(".")) { this.p--; break; }
      const ch = init.children[i] || this.newInit(ty.base);
      init.children[i] = ch;
      this.init2(ch);
      i++;
    }
    for (let k = 0; k < init.children.length; k++) if (init.children[k] === undefined) init.children[k] = null;
    // a trailing comma belongs to the enclosing list
  }

  structInitBraced(init) {
    const ty = init.ty;
    this.expect("{");
    let mi = 0;
    while (!this.is("}")) {
      if (this.is(".")) { this.designated(init); mi = -1; if (!this.eat(",")) break; continue; }
      if (mi < 0) mi = init.children.findIndex((c) => c) + 1;
      while (mi < ty.members.length && !ty.members[mi].name && !ty.members[mi].anon) mi++;
      if (mi >= ty.members.length) { this.warn(this.tok, "excess elements in struct initializer"); this.skipExtraBraceItems(); break; }
      const m = ty.members[mi];
      const ch = init.children[mi] || this.newInit(m.ty);
      ch.member = m;
      init.children[mi] = ch;
      this.init2(ch);
      mi++;
      if (!this.eat(",")) break;
    }
    this.expect("}");
  }

  structInitElided(init, start) {
    const ty = init.ty;
    let mi = start;
    for (; mi < ty.members.length && !this.is("}"); mi++) {
      if (mi > start && !this.eat(",")) break;
      if (this.is("}")) break;
      const m = ty.members[mi];
      const ch = init.children[mi] || this.newInit(m.ty);
      ch.member = m;
      init.children[mi] = ch;
      this.init2(ch);
    }
  }

  designated(init) {
    // .name = value   (possibly nested: .a.b = v or .arr[2] = v)
    this.expect(".");
    const nt = this.next();
    const ty = init.ty;
    if (ty.k !== "struct" && ty.k !== "union") this.fatal(nt, "field name not in record or union initializer");
    const idx = ty.members.findIndex((m) => m.name === nt.v);
    if (idx < 0) this.fatal(nt, `unknown field '${nt.v}' specified in initializer`);
    const m = ty.members[idx];
    const ch = init.children[idx] || this.newInit(m.ty);
    ch.member = m;
    init.children[idx] = ch;
    if (this.is(".") || this.is("[")) {
      if (this.is(".")) this.designated(ch);
      else {
        this.next();
        const i = Number(this.constInt(this.condExpr()));
        this.expect("]");
        this.eat("=");
        const el = ch.children[i] || this.newInit(m.ty.base);
        ch.children[i] = el;
        this.init2(el);
        for (let k = 0; k < ch.children.length; k++) if (ch.children[k] === undefined) ch.children[k] = null;
      }
    } else {
      this.eat("=");
      this.init2(ch);
    }
    if (ty.k === "union") {
      for (let k = 0; k < init.children.length; k++) if (k !== idx) init.children[k] = null;
    }
  }

  /** Writes a constant initializer into the static data area. */
  writeInit(init, addr, tok) {
    const ty = init.ty;
    const off = addr - DATA_BASE;
    if (init.str) {
      for (let i = 0; i < init.str.length && i < ty.size; i++) this.mem[off + i] = init.str[i];
      return;
    }
    if (ty.k === "array") {
      init.children.forEach((ch, i) => { if (ch) this.writeInit(ch, addr + i * ty.base.size, tok); });
      return;
    }
    if (ty.k === "struct" || ty.k === "union") {
      if (init.expr) { this.error(tok, "initializer element is not constant"); return; }
      init.children.forEach((ch) => { if (ch) this.writeInit(ch, addr + ch.member.off, tok); });
      return;
    }
    if (!init.expr) return;
    const e = this.assignConv(init.expr, ty, tok, "init");
    let v;
    try { v = this.constEval(e); } catch (err) {
      if (err instanceof NotConst) { this.error(tok, "initializer element is not constant"); return; }
      throw err;
    }
    this.storeConst(off, ty, v);
  }

  storeConst(off, ty, v) {
    const dv = this.dv();
    if (T.isFlo(ty)) {
      const x = typeof v === "bigint" ? Number(v) : v;
      if (ty.size === 4) dv.setFloat32(off, x, true); else dv.setFloat64(off, x, true);
    } else {
      const b = typeof v === "bigint" ? v : BigInt(Math.trunc(v));
      const n = ty.size;
      if (n === 1) dv.setUint8(off, Number(BigInt.asUintN(8, b)));
      else if (n === 2) dv.setUint16(off, Number(BigInt.asUintN(16, b)), true);
      else if (n === 4) dv.setUint32(off, Number(BigInt.asUintN(32, b)), true);
      else dv.setBigUint64(off, BigInt.asUintN(64, b), true);
    }
  }

  /* ============================================================ implicit declarations */
  /** Loads the prototype of a standard library function that was used without its #include. */
  implicitDecl(name, tok) {
    for (const [hdr, text] of Object.entries(HEADERS)) {
      if (!new RegExp(`[\\s*]${name}\\s*\\(`).test(text)) continue;
      if (this.loadedHeaders.has(hdr)) continue;
      this.loadedHeaders.add(hdr);
      const quiet = new Diag();
      const pp = new Preprocessor(quiet);
      const toks = pp.run(`#include <${hdr}>\n`, "<implicit>");
      const saveT = this.t, saveP = this.p, saveFn = this.fn;
      this.t = toks; this.p = 0; this.fn = null;
      try { while (this.tok.k !== "eof") this.topLevel(); } catch (e) { if (!(e instanceof CompileError)) throw e; }
      this.t = saveT; this.p = saveP; this.fn = saveFn;
      const e = this.scopes[0].vars.get(name);
      if (e) {
        this.warn(tok, `implicit declaration of function '${name}' (missing #include <${hdr}>?)`);
        return e;
      }
    }
    this.warn(tok, `implicit declaration of function '${name}'`);
    const f = { kind: "func", name, ty: T.funcOf(INT, [], false, false), defined: false, used: false, locals: [], params: [], implicit: true };
    this.allFuncs.set(name, f);
    const e = { kind: "var", obj: f };
    this.scopes[0].vars.set(name, e);
    return e;
  }
}

export class NotConst extends Error {}

Object.assign(Parser.prototype, exprMethods({ NotConst, CompileError, T, DATA_BASE }));
