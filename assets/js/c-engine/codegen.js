/* ==========================================================================
   codegen.js — typed C AST  ->  WebAssembly binary
   Scalars that never have their address taken live in wasm locals; arrays,
   structs and address-taken variables live in a frame on a shadow stack
   (global 0 = stack pointer).  See RUNTIME_CONTRACT.md for the ABI.
   ========================================================================== */
import * as T from "./types.js";
import { ModuleBuilder, OP, uleb, sleb, f32bytes, f64bytes, I32, I64, F32, F64 } from "./wasm.js";

const WT = { i32: I32, i64: I64, f32: F32, f64: F64 };
const STACK_SIZE = 4 << 20;
const NULL_GUARD = 4096;

const ARITH = {
  i32: { add: 0x6a, sub: 0x6b, mul: 0x6c, divS: 0x6d, divU: 0x6e, mod: 0x6f, modU: 0x70, and: 0x71, or: 0x72, xor: 0x73, shl: 0x74, shr: 0x75, shrU: 0x76 },
  i64: { add: 0x7c, sub: 0x7d, mul: 0x7e, divS: 0x7f, divU: 0x80, mod: 0x81, modU: 0x82, and: 0x83, or: 0x84, xor: 0x85, shl: 0x86, shr: 0x87, shrU: 0x88 },
  f32: { add: 0x92, sub: 0x93, mul: 0x94, divS: 0x95 },
  f64: { add: 0xa0, sub: 0xa1, mul: 0xa2, divS: 0xa3 },
};
const CMP = {
  i32: { eq: 0x46, ne: 0x47, lt: 0x48, ltU: 0x49, le: 0x4c, leU: 0x4d },
  i64: { eq: 0x51, ne: 0x52, lt: 0x53, ltU: 0x54, le: 0x57, leU: 0x58 },
  f32: { eq: 0x5b, ne: 0x5c, lt: 0x5d, ltU: 0x5d, le: 0x5f, leU: 0x5f },
  f64: { eq: 0x61, ne: 0x62, lt: 0x63, ltU: 0x63, le: 0x65, leU: 0x65 },
};

const cls = (t) => (t.k === "ptr" || t.k === "array" || t.k === "func" ? { k: "int", size: 4, u: true } : t);
const isIntLike = (t) => t.k === "int" || t.k === "bool";

function sideFx(n) {
  if (!n || typeof n !== "object") return false;
  switch (n.k) {
    case "num": case "fnum": case "var": case "saddr": case "faddr": return false;
    case "call": case "assign": case "vastart": case "vaarg": case "vlaalloc": case "alloca": case "stmtexpr":
    case "memcpy": case "zero": case "trap": return true;
  }
  return sideFx(n.l) || sideFx(n.r) || sideFx(n.e) || sideFx(n.c) || sideFx(n.a) || sideFx(n.b);
}

function hasVlaStmt(s) {
  if (!s) return false;
  switch (s.k) {
    case "expr": return !!s.e && s.e.k === "vlaalloc";
    case "block": return s.body.some(hasVlaStmt);
    case "if": return hasVlaStmt(s.t) || hasVlaStmt(s.e);
    case "for": return hasVlaStmt(s.init) || hasVlaStmt(s.body);
    case "do": case "switch": return hasVlaStmt(s.body);
  }
  return false;
}

export class CodeGen {
  constructor(parser, diag, opts = {}) {
    this.P = parser;
    this.diag = diag;
    this.host = opts.hostSymbols || new Set();
    this.opts = { nullChecks: true, ...opts };
    this.mb = new ModuleBuilder();
    this.undef = new Map();
  }

  sigBytes(sig) { return { params: sig.params.map((t) => WT[t]), results: sig.results.map((t) => WT[t]) }; }

  fnRef(fn, sig) {
    if (fn.defined) return { kind: "def", ref: this.defIndex.get(fn) };
    if (!this.host.has(fn.name)) {
      if (!this.undef.has(fn.name)) this.undef.set(fn.name, fn.tok);
      return { kind: "def", ref: 0 };
    }
    const s = this.sigBytes(sig || T.wasmSig(fn.ty));
    return { kind: "import", ref: this.mb.addImport(fn.name, s.params, s.results) };
  }

  run() {
    const P = this.P, mb = this.mb;
    this.defIndex = new Map(P.funcs.map((f, i) => [f, i]));
    this.stackLow = T.align(P.memEnd, 16);
    this.stackTop = this.stackLow + STACK_SIZE;
    this.heapBase = this.stackTop;
    for (const f of P.funcs) {
      const g = new FnGen(this, f);
      mb.funcs.push(g.gen());
    }
    for (let i = 1; i < P.table.length; i++) mb.tableFuncs.push(this.fnRef(P.table[i]));
    const mainFn = P.allFuncs.get("main");
    if (!mainFn || !mainFn.defined) this.undef.set("main", null);
    else mb.exports.push({ name: "main", kind: "def", ref: this.defIndex.get(mainFn) });
    for (const [name, tok] of this.undef) this.diag.error({ file: "ld", line: 0, col: 0 }, `undefined reference to \`${name}'`);
    if (this.diag.errors) return null;
    mb.dataBase = 4096;
    mb.data = P.mem.slice(0, Math.max(0, P.memEnd - 4096));
    mb.stackTop = this.stackTop;
    mb.memPages = Math.ceil((this.heapBase + (2 << 20)) / 65536);
    return {
      wasm: mb.encode(),
      meta: { heapBase: this.heapBase, stackLow: this.stackLow, stackTop: this.stackTop, mainParams: mainFn.ty.params.length },
    };
  }
}

/* ======================================================================= */
class FnGen {
  constructor(cg, f) {
    this.cg = cg; this.f = f; this.P = cg.P; this.mb = cg.mb;
    this.b = []; this.fixups = []; this.lt = [];
    this.pool = { i32: [], i64: [], f32: [], f64: [] };
    this.depth = 0; this.ctl = []; this.labels = new Map();
    this.vaCur = 0; this.vaMax = 0;
  }

  err(tok, msg) { this.cg.diag.error(tok || this.f.tok, msg); }

  /* ------------------------------------------------------------ emit utils */
  o(...bs) { for (const x of bs) this.b.push(x); }
  i32c(v) { this.b.push(OP.i32_const); sleb(this.b, Number(BigInt.asIntN(32, BigInt(v)))); }
  i64c(v) { this.b.push(OP.i64_const); sleb(this.b, BigInt.asIntN(64, BigInt(v))); }
  f32c(v) { this.b.push(OP.f32_const); f32bytes(this.b, v); }
  f64c(v) { this.b.push(OP.f64_const); f64bytes(this.b, v); }
  lget(i) { this.b.push(OP.local_get); uleb(this.b, i); }
  lset(i) { this.b.push(OP.local_set); uleb(this.b, i); }
  ltee(i) { this.b.push(OP.local_tee); uleb(this.b, i); }
  gget() { this.b.push(OP.global_get, 0); }
  gset() { this.b.push(OP.global_set, 0); }
  memop(opc, align, off) { this.b.push(opc); uleb(this.b, align); uleb(this.b, off); }
  memcopy() { this.o(0xfc, 0x0a, 0, 0); }
  memfill() { this.o(0xfc, 0x0b, 0); }
  zeroOf(t) { if (t === "i32") this.i32c(0); else if (t === "i64") this.i64c(0); else if (t === "f32") this.f32c(0); else this.f64c(0); }
  newLocal(t) { this.lt.push(WT[t]); return this.nParams + this.lt.length - 1; }
  getTmp(t) { return this.pool[t].pop() ?? this.newLocal(t); }
  freeTmp(t, i) { this.pool[t].push(i); }
  open(kind, bt = 0x40) { this.b.push(kind, bt); return ++this.depth; }
  close() { this.b.push(OP.end); this.depth--; }
  br(Tn) { this.b.push(OP.br); uleb(this.b, this.depth - Tn); }
  brIf(Tn) { this.b.push(OP.br_if); uleb(this.b, this.depth - Tn); }
  callTo(ref) {
    this.b.push(OP.call);
    const at = this.b.length;
    for (let i = 0; i < 5; i++) this.b.push(0x80);
    this.b[at + 4] = 0;
    this.fixups.push({ at, kind: ref.kind, ref: ref.ref });
  }

  loadOp(ty, off) {
    const c = cls(ty);
    if (c.k === "float") return this.memop(OP.f32_load, 2, off);
    if (c.k === "double") return this.memop(OP.f64_load, 3, off);
    if (c.k === "bool") return this.memop(OP.i32_load8_u, 0, off);
    if (c.size === 1) return this.memop(c.u ? OP.i32_load8_u : OP.i32_load8_s, 0, off);
    if (c.size === 2) return this.memop(c.u ? OP.i32_load16_u : OP.i32_load16_s, 1, off);
    if (c.size === 8) return this.memop(OP.i64_load, 3, off);
    return this.memop(OP.i32_load, 2, off);
  }
  storeOp(ty, off) {
    const c = cls(ty);
    if (c.k === "float") return this.memop(OP.f32_store, 2, off);
    if (c.k === "double") return this.memop(OP.f64_store, 3, off);
    if (c.k === "bool" || c.size === 1) return this.memop(OP.i32_store8, 0, off);
    if (c.size === 2) return this.memop(OP.i32_store16, 1, off);
    if (c.size === 8) return this.memop(OP.i64_store, 3, off);
    return this.memop(OP.i32_store, 2, off);
  }

  /* ------------------------------------------------------- function frame */
  analyze() {
    const f = this.f;
    let pi = 0;
    this.aggRet = T.isAgg(f.ty.ret);
    if (this.aggRet) this.retPtr = pi++;
    const pidx = f.params.map(() => pi++);
    if (f.ty.variadic) this.vaParam = pi++;
    this.nParams = pi;
    this.sigParams = [];
    if (this.aggRet) this.sigParams.push(I32);
    for (const p of f.ty.params) this.sigParams.push(WT[T.vt(p)]);
    if (f.ty.variadic) this.sigParams.push(I32);
    this.fpL = this.newLocal("i32");
    if (f.hasVla) this.sp0 = this.newLocal("i32");
    let off = 0;
    const falloc = (ty) => { off = T.align(off, Math.max(ty.align || 1, 1)); const r = off; off += ty.size; return r; };
    this.pcopies = [];
    f.params.forEach((p, i) => {
      if (T.isAgg(p.ty)) p.stor = { k: "ptr", idx: pidx[i] };
      else if (p.addrTaken) { p.stor = { k: "frame", off: falloc(p.ty) }; this.pcopies.push([pidx[i], p]); }
      else p.stor = { k: "reg", idx: pidx[i] };
    });
    for (const o of f.locals) {
      if (o.isParam) continue;
      if (o.isVlaObj) { o.stor = { k: "vla" }; continue; }
      const ty = o.ty;
      if (T.isAgg(ty) || ty.k === "array" || o.addrTaken) o.stor = { k: "frame", off: falloc(ty) };
      else o.stor = { k: "reg", idx: this.newLocal(T.vt(ty)) };
    }
    this.vaBase = T.align(off, 8);
    this.localsSize = off;
  }

  /* ------------------------------------------------------------- function */
  gen() {
    const f = this.f;
    this.analyze();
    if (this.aggRet === false && f.ty.ret.k !== "void") this.retL = this.newLocal(T.vt(f.ty.ret));
    this.depth = 1;
    this.Tret = 1;
    this.stmts(f.body.body);
    // epilogue pieces are built after the body (frame size is known only now)
    const frameSize = T.align(this.vaBase + this.vaMax, 16);
    const body = this.b, fixups = this.fixups;
    this.b = []; this.fixups = [];
    const needSp = frameSize > 0 || f.hasVla;
    // prologue
    if (f.hasVla) { this.gget(); this.lset(this.sp0); }
    if (frameSize > 0) {
      this.gget(); this.i32c(frameSize); this.o(OP.i32_sub); this.ltee(this.fpL); this.gset();
      this.lget(this.fpL); this.i32c(this.cg.stackLow); this.o(OP.i32_lt_u); this.o(OP.if, 0x40, OP.unreachable, OP.end);
      for (const [idx, p] of this.pcopies) { this.lget(this.fpL); this.lget(idx); this.storeOp(p.ty, p.stor.off); }
    }
    this.o(OP.block, 0x40);
    const prologueLen = this.b.length;
    const out = this.b.concat(body, [OP.end]);
    this.b = out;
    if (needSp) {
      if (f.hasVla) { this.lget(this.sp0); this.gset(); }
      else { this.lget(this.fpL); this.i32c(frameSize); this.o(OP.i32_add); this.gset(); }
    }
    if (this.aggRet) this.lget(this.retPtr);
    else if (f.ty.ret.k !== "void") this.lget(this.retL);
    const shift = prologueLen;
    const allFix = fixups.map((x) => ({ ...x, at: x.at + shift }));
    const sig = { params: this.sigParams, results: f.ty.ret.k === "void" ? [] : [WT[T.vt(f.ty.ret)]] };
    return { type: this.mb.typeIndex(sig.params, sig.results), locals: this.lt, body: this.b, fixups: allFix };
  }

  /* ------------------------------------------------------------ addresses */
  isReg(n) { return n.k === "var" && n.obj.kind === "local" && n.obj.stor && n.obj.stor.k === "reg"; }

  /** Emits the base address of an lvalue; returns {off, none}. `none`: no code emitted (static address = off). */
  base(n) {
    switch (n.k) {
      case "var": {
        const o = n.obj;
        if (o.kind === "global") return { none: true, off: o.addr };
        const s = o.stor;
        if (!s) { this.err(n.tok, `internal error: no storage for '${o.name}'`); this.i32c(0); return { off: 0 }; }
        if (s.k === "frame") { this.lget(this.fpL); return { off: s.off }; }
        if (s.k === "ptr") { this.lget(s.idx); return { off: 0 }; }
        if (s.k === "vla") { this.lget(o.vlaPtr.stor.idx); return { off: 0 }; }
        this.err(n.tok, `internal error: address of register variable '${o.name}'`); this.i32c(0); return { off: 0 };
      }
      case "member": { const r = this.base(n.e); return { none: r.none, off: r.off + n.off }; }
      case "deref": this.ex(n.e); this.nullChk(n.e); return { off: 0 };
      case "saddr": return { none: true, off: n.addr };
      case "stmtexpr": this.stmts(n.stmts); return this.base(n.e);
      default: this.ex(n); return { off: 0 };
    }
  }
  addr(n) {
    const r = this.base(n);
    if (r.none) this.i32c(r.off);
    else if (r.off) { this.i32c(r.off); this.o(OP.i32_add); }
  }
  safeAddr(e) {
    switch (e.k) {
      case "decay": case "addr": case "saddr": case "faddr": return true;
      case "add": return this.safeAddr(e.l);
    }
    return false;
  }
  nullChk(e) {
    if (!this.cg.opts.nullChecks || this.safeAddr(e)) return;
    const t = this.getTmp("i32");
    this.ltee(t); this.i32c(NULL_GUARD); this.o(OP.i32_lt_u, OP.if, 0x40, OP.unreachable, OP.end); this.lget(t);
    this.freeTmp("i32", t);
  }
  loadFrom(n) {
    const r = this.base(n);
    if (r.none) this.i32c(0);
    this.loadOp(n.ty, r.off);
  }
  store(l, genValue) {
    if (this.isReg(l)) { genValue(); this.lset(l.obj.stor.idx); return; }
    const r = this.base(l);
    if (r.none) this.i32c(0);
    genValue();
    this.storeOp(l.ty, r.off);
  }

  /* ---------------------------------------------------------- expressions */
  ex(n) {
    switch (n.k) {
      case "num": if (T.vt(n.ty) === "i64") this.i64c(n.v); else this.i32c(n.v); return;
      case "fnum": if (n.ty.k === "float") this.f32c(n.v); else this.f64c(n.v); return;
      case "var":
        if (n.obj.kind === "func") { this.i32c(this.P.tableIndex(n.obj)); return; }
        if (this.isReg(n)) { this.lget(n.obj.stor.idx); return; }
        if (T.isAgg(n.ty) || n.ty.k === "array") { this.addr(n); return; }
        this.loadFrom(n); return;
      case "saddr": this.i32c(n.addr); return;
      case "faddr": this.i32c(this.P.tableIndex(n.fn)); return;
      case "decay": case "addr": this.addr(n.e); return;
      case "deref": case "member":
        if (T.isAgg(n.ty) || n.ty.k === "array") this.addr(n); else this.loadFrom(n);
        return;
      case "cast":
        if (n.ty.k === "void") { this.exDrop(n.e); return; }
        this.ex(n.e); this.conv(n.e.ty, n.ty); return;
      case "add": case "sub": case "mul": case "div": case "mod": case "and": case "or": case "xor": case "shl": case "shr":
        this.ex(n.l); this.ex(n.r); this.arith(n.k, n.opty); return;
      case "eq": case "ne": case "lt": case "le": {
        this.ex(n.l); this.ex(n.r);
        const v = T.vt(n.opty), u = n.opty.u || n.opty.k === "ptr";
        this.o(CMP[v][n.k + (u && (n.k === "lt" || n.k === "le") ? "U" : "")]);
        return;
      }
      case "neg": {
        const v = T.vt(n.ty);
        if (v === "f32" || v === "f64") { this.ex(n.e); this.o(v === "f32" ? OP.f32_neg : OP.f64_neg); }
        else { this.zeroOf(v); this.ex(n.e); this.o(ARITH[v].sub); }
        return;
      }
      case "bnot": {
        const v = T.vt(n.ty);
        this.ex(n.e);
        if (v === "i64") { this.i64c(-1); this.o(OP.i64_xor); } else { this.i32c(-1); this.o(OP.i32_xor); }
        return;
      }
      case "lnot": {
        const v = T.vt(n.e.ty);
        this.ex(n.e);
        if (v === "i32") this.o(OP.i32_eqz);
        else if (v === "i64") this.o(OP.i64_eqz);
        else { this.zeroOf(v); this.o(CMP[v].eq); }
        return;
      }
      case "logand":
        this.test(n.l); this.open(OP.if, I32); this.testBool(n.r); this.o(OP.else); this.i32c(0); this.close(); return;
      case "logor":
        this.test(n.l); this.open(OP.if, I32); this.i32c(1); this.o(OP.else); this.testBool(n.r); this.close(); return;
      case "cond": {
        this.test(n.c);
        this.open(OP.if, n.ty.k === "void" ? 0x40 : WT[T.vt(n.ty)]);
        this.ex(n.a); this.o(OP.else); this.ex(n.b); this.close();
        return;
      }
      case "comma": this.exDrop(n.l); this.ex(n.r); return;
      case "assign": this.assign(n, true); return;
      case "call": this.call(n, true); return;
      case "vastart": this.store(n.ap, () => this.lget(this.vaParam)); return;
      case "vaarg": this.vaarg(n); return;
      case "vlaalloc": this.vlaalloc(n.obj); return;
      case "alloca": {
        this.ex(n.e); this.i32c(15); this.o(OP.i32_add); this.i32c(-16); this.o(OP.i32_and);
        const t = this.getTmp("i32");
        this.lset(t); this.gget(); this.lget(t); this.o(OP.i32_sub); this.ltee(t); this.gset(); this.lget(t);
        this.freeTmp("i32", t);
        return;
      }
      case "stmtexpr": this.stmts(n.stmts); this.ex(n.e); return;
      case "memcpy": this.ex(n.dst); this.ex(n.src); this.i32c(n.n); this.memcopy(); return;
      case "zero": this.addr(n.e); this.i32c(0); this.i32c(n.n); this.memfill(); return;
      case "trap": this.o(OP.unreachable); return;
    }
    this.err(n.tok, `internal error: cannot generate code for '${n.k}'`);
  }

  exDrop(n) {
    switch (n.k) {
      case "num": case "fnum": case "var": case "saddr": case "faddr": return;
      case "cast": if (n.ty.k === "void") { this.exDrop(n.e); return; } break;
      case "comma": if (n.alt) { this.exDrop(n.alt); return; } this.exDrop(n.l); this.exDrop(n.r); return;
      case "assign": this.assign(n, false); return;
      case "call": this.call(n, false); return;
      case "cond":
        this.test(n.c); this.open(OP.if); this.exDrop(n.a); this.o(OP.else); this.exDrop(n.b); this.close(); return;
      case "logand": this.test(n.l); this.open(OP.if); this.exDrop(n.r); this.close(); return;
      case "logor": this.test(n.l); this.o(OP.i32_eqz); this.open(OP.if); this.exDrop(n.r); this.close(); return;
      case "stmtexpr": this.stmts(n.stmts); this.exDrop(n.e); return;
    }
    this.ex(n);
    if (n.ty.k !== "void") this.o(OP.drop);
  }

  arith(k, ot) {
    const v = T.vt(ot), u = ot.u || ot.k === "ptr";
    let key = k;
    if (k === "div") key = u && (v === "i32" || v === "i64") ? "divU" : "divS";
    else if (k === "mod") key = u ? "modU" : "mod";
    else if (k === "shr") key = u ? "shrU" : "shr";
    this.o(ARITH[v][key]);
  }

  test(n) {                         // pushes an i32 that is non-zero iff n is "true"
    this.ex(n);
    const v = T.vt(n.ty);
    if (v === "i64") { this.i64c(0); this.o(OP.i64_ne); }
    else if (v === "f32" || v === "f64") { this.zeroOf(v); this.o(CMP[v].ne); }
  }
  isBoolish(n) {
    return n.k === "eq" || n.k === "ne" || n.k === "lt" || n.k === "le" || n.k === "lnot" || n.k === "logand" || n.k === "logor" ||
      (n.k === "cast" && n.ty.k === "bool") || (n.k === "num" && (n.v === 0n || n.v === 1n));
  }
  testBool(n) {
    this.test(n);
    if (!this.isBoolish(n) && T.vt(n.ty) === "i32") this.o(OP.i32_eqz, OP.i32_eqz);
  }

  /* ----------------------------------------------------------- conversion */
  narrow(to) {
    if (to.size === 1) { if (to.u) { this.i32c(255); this.o(OP.i32_and); } else this.o(OP.i32_extend8_s); }
    else if (to.size === 2) { if (to.u) { this.i32c(65535); this.o(OP.i32_and); } else this.o(OP.i32_extend16_s); }
  }
  conv(from0, to0) {
    const from = cls(from0), to = cls(to0);
    if (to.k === "void") { this.o(OP.drop); return; }
    const fv = T.vt(from), tv = T.vt(to);
    if (to.k === "bool") {
      if (from.k === "bool") return;
      if (fv === "i32") this.o(OP.i32_eqz, OP.i32_eqz);
      else if (fv === "i64") this.o(OP.i64_eqz, OP.i32_eqz);
      else { this.zeroOf(fv); this.o(CMP[fv].ne); }
      return;
    }
    if (isIntLike(from)) {
      const fu = from.u || from.k === "bool";
      if (isIntLike(to)) {
        if (fv === "i32" && tv === "i64") this.o(fu ? OP.i64_extend_i32_u : OP.i64_extend_i32_s);
        else if (fv === "i64" && tv === "i32") { this.o(OP.i32_wrap_i64); this.narrow(to); }
        else if (tv === "i32") this.narrow(to);
      } else {
        const code = { f32: { i32: fu ? 0xb3 : 0xb2, i64: fu ? 0xb5 : 0xb4 }, f64: { i32: fu ? 0xb8 : 0xb7, i64: fu ? 0xba : 0xb9 } };
        this.o(code[tv][fv]);
      }
      return;
    }
    // from float
    if (to.k === "float" || to.k === "double") {
      if (fv === "f32" && tv === "f64") this.o(OP.f64_promote_f32);
      else if (fv === "f64" && tv === "f32") this.o(OP.f32_demote_f64);
      return;
    }
    if (tv === "i64") this.o(0xfc, (fv === "f32" ? 4 : 6) + (to.u ? 1 : 0));
    else {
      const uns = to.u && to.size === 4;
      this.o(0xfc, (fv === "f32" ? 0 : 2) + (uns ? 1 : 0));
      this.narrow(to);
    }
  }

  /* ----------------------------------------------------------- assignment */
  assign(n, want) {
    const l = n.l;
    if (T.isAgg(l.ty)) {
      this.addr(l);
      let t;
      if (want) { t = this.getTmp("i32"); this.ltee(t); }
      this.addr(n.r); this.i32c(l.ty.size); this.memcopy();
      if (want) { this.lget(t); this.freeTmp("i32", t); }
      return;
    }
    if (this.isReg(l)) {
      this.ex(n.r);
      if (want) this.ltee(l.obj.stor.idx); else this.lset(l.obj.stor.idx);
      return;
    }
    const r = this.base(l);
    if (r.none) this.i32c(0);
    this.ex(n.r);
    if (want) {
      const v = T.vt(l.ty), t = this.getTmp(v);
      this.ltee(t); this.storeOp(l.ty, r.off); this.lget(t); this.freeTmp(v, t);
    } else this.storeOp(l.ty, r.off);
  }

  vaarg(n) {
    const pa = T.ptrTo(T.CHAR);
    const t = this.getTmp("i32");
    this.ex({ k: "cast", e: n.ap, ty: pa });          // current pointer value
    this.lset(t);
    this.store(n.ap, () => { this.lget(t); this.i32c(8); this.o(OP.i32_add); });
    this.lget(t);
    this.loadOp(n.ty.k === "float" ? T.DOUBLE : n.ty, 0);
    if (n.ty.k === "float") this.o(OP.f32_demote_f64);
    this.freeTmp("i32", t);
  }

  vlaSize(ty) {
    if (ty.isVla) {
      this.lget(ty.lenVar.stor.idx);
      if (ty.base.isVla) { this.vlaSize(ty.base); this.o(OP.i32_mul); }
      else if (ty.base.size !== 1) { this.i32c(ty.base.size); this.o(OP.i32_mul); }
    } else this.i32c(ty.size);
  }
  vlaalloc(o) {
    const pl = o.vlaPtr.stor.idx;
    this.vlaSize(o.ty); this.i32c(15); this.o(OP.i32_add); this.i32c(-16); this.o(OP.i32_and);
    const t = this.getTmp("i32");
    this.lset(t); this.gget(); this.lget(t); this.o(OP.i32_sub); this.ltee(pl); this.gset();
    this.lget(pl); this.i32c(this.cg.stackLow); this.o(OP.i32_lt_u); this.o(OP.if, 0x40, OP.unreachable, OP.end);
    this.freeTmp("i32", t);
  }

  /* ---------------------------------------------------------------- calls */
  call(n, want) {
    const { fty, args } = n;
    const aggRet = T.isAgg(fty.ret);
    const nf = n.nfixed;
    const rtl = args.length > 1 && args.some(sideFx);
    const pre = new Array(args.length).fill(-1);
    const tmps = [];
    const varNode = (o) => ({ k: "var", obj: o, ty: o.ty });
    const copyAgg = (i) => { this.addr(varNode(n.argBufs[i])); this.addr(args[i]); this.i32c(args[i].ty.size); this.memcopy(); };
    if (rtl) {
      for (let i = args.length - 1; i >= 0; i--) {
        const a = args[i];
        if (T.isAgg(a.ty)) copyAgg(i);
        else { const v = T.vt(a.ty); this.ex(a); const t = this.getTmp(v); tmps.push([v, t]); this.lset(t); pre[i] = t; }
      }
    }
    if (aggRet) this.addr(varNode(n.retBuf));
    for (let i = 0; i < nf; i++) {
      const a = args[i];
      if (T.isAgg(a.ty)) { if (!rtl) copyAgg(i); this.addr(varNode(n.argBufs[i])); }
      else if (rtl) this.lget(pre[i]);
      else this.ex(a);
    }
    const extras = args.length - nf;
    let vaOff = 0;
    if (fty.variadic) {
      if (extras > 0) {
        vaOff = this.vaBase + this.vaCur;
        this.vaCur += 8 * extras;
        this.vaMax = Math.max(this.vaMax, this.vaCur);
        for (let j = 0; j < extras; j++) {
          const a = args[nf + j];
          this.lget(this.fpL);
          if (rtl) this.lget(pre[nf + j]); else this.ex(a);
          const v = T.vt(a.ty);
          if (v === "i32") { this.o(a.ty.u || a.ty.k === "ptr" || a.ty.k === "bool" ? OP.i64_extend_i32_u : OP.i64_extend_i32_s); this.memop(OP.i64_store, 3, vaOff + 8 * j); }
          else if (v === "i64") this.memop(OP.i64_store, 3, vaOff + 8 * j);
          else { if (v === "f32") this.o(OP.f64_promote_f32); this.memop(OP.f64_store, 3, vaOff + 8 * j); }
        }
        this.lget(this.fpL); this.i32c(vaOff); this.o(OP.i32_add);
        this.vaCur -= 8 * extras;
      } else this.i32c(0);
    }
    // callee
    let sig;
    if (fty.proto || n.direct) sig = T.wasmSig(fty);
    else sig = { params: args.map((a) => T.vt(a.ty)), results: fty.ret.k === "void" ? [] : [T.vt(fty.ret)] };
    if (n.direct && !fty.proto && !n.direct.defined) sig = { params: args.map((a) => T.vt(a.ty)), results: sig.results };
    if (n.direct) this.callTo(this.cg.fnRef(n.direct, sig));
    else {
      this.ex(n.fp);
      const s = this.cg.sigBytes(sig);
      this.b.push(OP.call_indirect); uleb(this.b, this.mb.typeIndex(s.params, s.results)); this.b.push(0);
    }
    for (const [v, t] of tmps) this.freeTmp(v, t);
    if (aggRet) {
      this.o(OP.drop);
      if (want) this.addr(varNode(n.retBuf));
    } else if (fty.ret.k !== "void" && !want) this.o(OP.drop);
  }

  /* ----------------------------------------------------------- statements */
  stmts(list) {
    if (list.some((s) => s.k === "label")) return this.labeled(list);
    for (const s of list) this.stmt(s);
  }

  stmt(s) {
    switch (s.k) {
      case "block": this.stmts(s.body); return;
      case "nop": case "label": return;
      case "expr": this.exDrop(s.e); if (s.thenReturn) this.ret(null); return;
      case "if":
        this.test(s.c); this.open(OP.if);
        this.stmt(s.t);
        if (s.e) { this.o(OP.else); this.stmt(s.e); }
        this.close();
        return;
      case "for": {
        const reset = hasVlaStmt(s.body);
        let saveL = -1;
        if (s.init) this.stmt(s.init);
        if (reset) { saveL = this.newLocal("i32"); this.gget(); this.lset(saveL); }
        const Tb = this.open(OP.block), Tl = this.open(OP.loop);
        if (reset) { this.lget(saveL); this.gset(); }
        if (s.c) { this.test(s.c); this.o(OP.i32_eqz); this.brIf(Tb); }
        const Tc = this.open(OP.block);
        this.ctl.push({ brk: Tb, cont: Tc });
        this.stmt(s.body);
        this.ctl.pop();
        this.close();
        if (s.inc) this.stmt(s.inc);
        this.br(Tl);
        this.close(); this.close();
        if (reset) { this.lget(saveL); this.gset(); }
        return;
      }
      case "do": {
        const reset = hasVlaStmt(s.body);
        let saveL = -1;
        if (reset) { saveL = this.newLocal("i32"); this.gget(); this.lset(saveL); }
        const Tb = this.open(OP.block), Tl = this.open(OP.loop);
        if (reset) { this.lget(saveL); this.gset(); }
        const Tc = this.open(OP.block);
        this.ctl.push({ brk: Tb, cont: Tc });
        this.stmt(s.body);
        this.ctl.pop();
        this.close();
        this.test(s.c); this.brIf(Tl);
        this.close(); this.close();
        if (reset) { this.lget(saveL); this.gset(); }
        return;
      }
      case "switch": this.switchStmt(s); return;
      case "return": this.ret(s.e); return;
      case "break": {
        const c = this.ctl[this.ctl.length - 1];
        if (!c) { this.err(s.tok, "break statement not within loop or switch"); return; }
        this.br(c.brk); return;
      }
      case "continue": {
        for (let i = this.ctl.length - 1; i >= 0; i--) if (this.ctl[i].cont !== undefined) { this.br(this.ctl[i].cont); return; }
        this.err(s.tok, "continue statement not within a loop"); return;
      }
      case "goto": {
        const L = this.labels.get(s.name);
        if (!L) { this.err(s.tok, `label '${s.name}' used but not defined (jumping into a nested block is not supported)`); return; }
        this.i32c(L.j); this.lset(L.pc); this.br(L.T);
        return;
      }
      case "case": case "default":
        this.err(s.tok, "'case'/'default' label in an unsupported position (must be directly inside the switch body)");
        return;
    }
    this.err(s.tok, `internal error: statement '${s.k}'`);
  }

  ret(e) {
    const rt = this.f.ty.ret;
    if (e) {
      if (this.aggRet) { this.lget(this.retPtr); this.addr(e); this.i32c(rt.size); this.memcopy(); }
      else { this.ex(e); this.lset(this.retL); }
    }
    this.br(this.Tret);
  }

  switchStmt(s) {
    const items = s.body.k === "block" ? s.body.body : [s.body];
    const marks = [];
    items.forEach((it, i) => { if (it.k === "case" || it.k === "default") marks.push(i); });
    const v = T.vt(s.e.ty);
    if (!marks.length) { this.exDrop(s.e); return; }
    const tmp = this.newLocal(v);
    this.ex(s.e); this.lset(tmp);
    const Tb = this.open(OP.block);
    const m = marks.length;
    for (let j = 0; j < m; j++) this.open(OP.block);
    let dflt = -1;
    marks.forEach((mi, i) => {
      const it = items[mi];
      if (it.k === "default") { dflt = i; return; }
      const val = s.cases[it.idx].val;
      this.lget(tmp);
      if (v === "i64") this.i64c(val); else this.i32c(val);
      this.o(CMP[v].eq);
      this.b.push(OP.br_if); uleb(this.b, i);
    });
    this.b.push(OP.br); uleb(this.b, dflt >= 0 ? dflt : m);
    const parentCont = (() => { for (let i = this.ctl.length - 1; i >= 0; i--) if (this.ctl[i].cont !== undefined) return this.ctl[i].cont; return undefined; })();
    this.ctl.push({ brk: Tb, cont: parentCont });
    for (let i = 0; i < m; i++) {
      this.close();
      const end = i + 1 < m ? marks[i + 1] : items.length;
      const seg = items.slice(marks[i] + 1, end);
      this.stmts(seg);
    }
    this.ctl.pop();
    this.close();
  }

  labeled(list) {
    const marks = [];
    list.forEach((s, i) => { if (s.k === "label") marks.push(i); });
    const k = marks.length;
    const pc = this.newLocal("i32");
    this.i32c(0); this.lset(pc);
    const Texit = this.open(OP.block);
    const Ttop = this.open(OP.loop);
    marks.forEach((mi, j) => this.labels.set(list[mi].name, { j: j + 1, pc, T: Ttop }));
    for (let j = 0; j <= k; j++) this.open(OP.block);
    this.lget(pc);
    this.b.push(OP.br_table); uleb(this.b, k + 1);
    for (let j = 0; j <= k; j++) uleb(this.b, j);
    uleb(this.b, k);
    let start = 0;
    for (let j = 0; j <= k; j++) {
      this.close();
      const end = j < k ? marks[j] : list.length;
      for (let i = start; i < end; i++) this.stmt(list[i]);
      start = j < k ? marks[j] + 1 : 0;
    }
    this.br(Texit);
    this.close(); this.close();
    for (const mi of marks) this.labels.delete(list[mi].name);
  }
}
