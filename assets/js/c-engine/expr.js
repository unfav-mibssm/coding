/* ==========================================================================
   expr.js — expression parsing + type checking (mixed into Parser)
   ========================================================================== */

export function exprMethods({ NotConst, CompileError, T, DATA_BASE }) {
  const { VOID, BOOL, CHAR, UCHAR, SHORT, USHORT, INT, UINT, LONG, ULONG, LLONG, ULLONG, FLOAT, DOUBLE, LDOUBLE } = T;

  const wrapInt = (v, ty) => {
    if (ty.k === "bool") return v !== 0n ? 1n : 0n;
    if (ty.k === "ptr" || ty.k === "array" || ty.k === "func") return BigInt.asUintN(32, v);
    const bits = ty.size * 8;
    return ty.u ? BigInt.asUintN(bits, v) : BigInt.asIntN(bits, v);
  };
  const floatToInt = (x, ty) => {
    if (ty.k === "bool") return x !== 0 ? 1n : 0n;
    if (Number.isNaN(x)) return 0n;
    const bits = ty.size * 8;
    const lo = ty.u ? 0n : -(1n << BigInt(bits - 1));
    const hi = ty.u ? (1n << BigInt(bits)) - 1n : (1n << BigInt(bits - 1)) - 1n;
    if (x === Infinity) return hi;
    if (x === -Infinity) return lo;
    let v = BigInt(Math.trunc(x));
    if (v < lo) v = lo; else if (v > hi) v = hi;
    return v;
  };
  const fl = (x, ty) => (ty.k === "float" ? Math.fround(x) : x);
  const promoteTy = (t) => (t.k === "bool" || (t.k === "int" && t.size < 4) ? INT : t);

  const castConst = (v, from, to) => {
    if (T.isFlo(to)) return fl(typeof v === "bigint" ? Number(v) : v, to);
    if (typeof v === "number") return floatToInt(v, to);
    return wrapInt(v, to);
  };

  return {
    /* ------------------------------------------------------ conversions */
    markAddr(n) {
      while (n) {
        if (n.k === "var") { if (n.obj.kind === "local") n.obj.addrTaken = true; return; }
        if (n.k === "member") { n = n.e; continue; }
        return;
      }
    },

    rv(n) {
      if (n.ty.k === "array") { this.markAddr(n); return { k: "decay", e: n, ty: T.ptrTo(n.ty.base), tok: n.tok }; }
      if (n.ty.k === "func") {
        if (n.k === "deref") return n.e;
        const f = n.obj;
        if (f && f.kind === "func") { f.used = true; this.tableIndex(f); }
        return { k: "faddr", fn: f, ty: T.ptrTo(n.ty), tok: n.tok };
      }
      return n;
    },

    promote(n) {
      const t = promoteTy(n.ty);
      return t === n.ty ? n : this.mkCast(n, t);
    },

    mkCast(n, ty) {
      const from = n.ty;
      if (from === ty) return n;
      if (n.k === "num") {
        if (T.isInt(ty) || ty.k === "ptr") return { k: "num", v: wrapInt(n.v, ty), ty };
        if (T.isFlo(ty)) return { k: "fnum", v: fl(Number(n.v), ty), ty };
      } else if (n.k === "fnum") {
        if (T.isFlo(ty)) return { k: "fnum", v: fl(n.v, ty), ty };
        if (T.isInt(ty)) return { k: "num", v: floatToInt(n.v, ty), ty };
      }
      return { k: "cast", e: n, ty, tok: n.tok };
    },

    condTest(n) {
      n = this.rv(n);
      if (!T.isScalar(n.ty)) this.error(n.tok || this.tok, `used ${T.typeName(n.ty)} value where scalar is required`);
      return n;
    },

    isLvalue(n) {
      if (n.k === "var") return n.obj.kind === "local" || n.obj.kind === "global";
      return n.k === "deref" || n.k === "member" || (n.k === "stmtexpr" && n.lv);
    },
    isPure(n) {
      switch (n.k) {
        case "num": case "fnum": case "saddr": return true;
        case "var": return true;
        case "member": case "deref": case "cast": case "decay": case "neg": case "bnot": return this.isPure(n.e);
        case "add": case "sub": case "mul": return this.isPure(n.l) && this.isPure(n.r);
        default: return false;
      }
    },

    argDesc(ctx) {
      if (ctx && ctx.arg) return `passing argument ${ctx.arg} of '${ctx.fn}'`;
      return null;
    },

    /** Implicit conversion for assignment / initialization / argument passing / return. */
    assignConv(n, ty, tok, ctx) {
      n = this.rv(n);
      const from = n.ty;
      const where = tok || n.tok || this.tok;
      const subject = (kind, from_, to_) => {
        if (ctx === "assign") return `assignment to '${T.typeName(to_)}' from '${T.typeName(from_)}' ${kind}`;
        if (ctx === "init") return `initialization of '${T.typeName(to_)}' from '${T.typeName(from_)}' ${kind}`;
        if (ctx === "return") return `returning '${T.typeName(from_)}' from a function with return type '${T.typeName(to_)}' ${kind}`;
        if (ctx && ctx.arg) return `passing argument ${ctx.arg} of '${ctx.fn}' ${kind}`;
        return kind;
      };
      if (ty.k === "void") return n;
      if (from.k === "void") { this.error(where, "void value not ignored as it ought to be"); return this.mkCast({ k: "num", v: 0n, ty: INT }, ty); }
      if (T.isNum(ty) && T.isNum(from)) return this.mkCast(n, ty);
      if (ty.k === "ptr") {
        if (from.k === "ptr") {
          const a = ty.base, b = from.base;
          const okVoid = a.k === "void" || b.k === "void";
          if (!okVoid && !T.sameType(unqualDeep(a), unqualDeep(b)) && !(a.k === "func" && b.k === "func")) {
            this.warn(where, subject("from incompatible pointer type", from, ty) + " [-Wincompatible-pointer-types]");
          } else if (b.c && !a.c && a.k !== "void") {
            this.warn(where, subject("discards 'const' qualifier from pointer target type", from, ty) + " [-Wdiscarded-qualifiers]");
          }
          return this.mkCast(n, ty);
        }
        if (T.isInt(from)) {
          if (!(n.k === "num" && n.v === 0n)) this.warn(where, subject("makes pointer from integer without a cast", from, ty) + " [-Wint-conversion]");
          return this.mkCast(n, ty);
        }
        if (T.isFlo(from)) { this.error(where, `incompatible types when ${ctxWord(ctx)} type '${T.typeName(ty)}' from type '${T.typeName(from)}'`); return this.mkCast({ k: "num", v: 0n, ty: INT }, ty); }
      }
      if (T.isNum(ty) && from.k === "ptr") {
        if (ty.k === "bool") return this.mkCast(n, ty);
        if (T.isInt(ty)) { this.warn(where, subject("makes integer from pointer without a cast", from, ty) + " [-Wint-conversion]"); return this.mkCast(n, ty); }
      }
      if (T.isAgg(ty) && from === ty) return n;
      this.error(where, `incompatible types when ${ctxWord(ctx)} type '${T.typeName(ty)}' from type '${T.typeName(from)}'`);
      return T.isScalar(ty) ? this.mkCast({ k: "num", v: 0n, ty: INT }, ty) : n;
    },

    mkAssign(l, r, tok, isInit) {
      if (!this.isLvalue(l)) { this.error(tok, "lvalue required as left operand of assignment"); return l; }
      if (l.ty.k === "array") { this.error(tok, "assignment to expression with array type"); return l; }
      if (l.ty.c && !isInit) {
        const nm = l.k === "var" ? `variable '${l.obj.name}'` : "location";
        this.error(tok, `assignment of read-only ${nm}`);
      }
      const rr = this.assignConv(r, l.ty, tok, isInit ? "init" : "assign");
      return { k: "assign", l, r: rr, ty: T.unqual(l.ty), tok };
    },

    /* ------------------------------------------------ constant folding */
    tryConstInt(e) {
      try {
        const v = this.constEval(this.rv(e));
        return typeof v === "bigint" ? v : BigInt(Math.trunc(v));
      } catch (err) {
        if (err instanceof NotConst) return null;
        throw err;
      }
    },
    constInt(e, tok) {
      const v = this.tryConstInt(e);
      if (v === null) this.fatal(tok || e.tok || this.tok, "expression is not an integer constant");
      return v;
    },

    addrConst(n) {
      switch (n.k) {
        case "var":
          if (n.obj.kind === "global") return BigInt(n.obj.addr);
          if (n.obj.kind === "func") return BigInt(this.tableIndex(n.obj));
          break;
        case "saddr": return BigInt(n.addr);
        case "member": return this.addrConst(n.e) + BigInt(n.off);
        case "deref": { const v = this.constEval(n.e); return typeof v === "bigint" ? v : BigInt(v); }
        case "decay": return this.addrConst(n.e);
      }
      throw new NotConst();
    },

    constEval(n) {
      switch (n.k) {
        case "num": case "fnum": return n.v;
        case "saddr": return BigInt(n.addr);
        case "faddr": return BigInt(this.tableIndex(n.fn));
        case "decay": case "addr": return this.addrConst(n.e);
        case "cast": return castConst(this.constEval(n.e), n.e.ty, n.ty);
        case "neg": { const v = this.constEval(n.e); return typeof v === "number" ? fl(-v, n.ty) : wrapInt(-v, n.ty); }
        case "bnot": return wrapInt(~this.constEval(n.e), n.ty);
        case "lnot": { const v = this.constEval(n.e); return v === 0n || v === 0 ? 1n : 0n; }
        case "logand": { const a = this.constEval(n.l); if (a === 0n || a === 0) return 0n; const b = this.constEval(n.r); return b === 0n || b === 0 ? 0n : 1n; }
        case "logor": { const a = this.constEval(n.l); if (!(a === 0n || a === 0)) return 1n; const b = this.constEval(n.r); return b === 0n || b === 0 ? 0n : 1n; }
        case "cond": { const c = this.constEval(n.c); return this.constEval(c === 0n || c === 0 ? n.b : n.a); }
        case "comma": this.constEval(n.l); return this.constEval(n.r);
        case "add": case "sub": case "mul": case "div": case "mod": case "and": case "or": case "xor": case "shl": case "shr":
        case "eq": case "ne": case "lt": case "le": {
          const a = this.constEval(n.l), b = this.constEval(n.r);
          const ot = n.opty;
          if (typeof a === "number" || typeof b === "number") {
            const x = Number(a), y = Number(b);
            switch (n.k) {
              case "add": return fl(x + y, n.ty); case "sub": return fl(x - y, n.ty);
              case "mul": return fl(x * y, n.ty); case "div": return fl(x / y, n.ty);
              case "eq": return x === y ? 1n : 0n; case "ne": return x !== y ? 1n : 0n;
              case "lt": return x < y ? 1n : 0n; case "le": return x <= y ? 1n : 0n;
            }
            throw new NotConst();
          }
          const w = (v) => wrapInt(v, ot);
          const x = w(a), y = w(b);
          switch (n.k) {
            case "add": return wrapInt(x + y, n.ty); case "sub": return wrapInt(x - y, n.ty);
            case "mul": return wrapInt(x * y, n.ty);
            case "div": if (y === 0n) throw new NotConst(); return wrapInt(x / y, n.ty);
            case "mod": if (y === 0n) throw new NotConst(); return wrapInt(x % y, n.ty);
            case "and": return wrapInt(x & y, n.ty); case "or": return wrapInt(x | y, n.ty); case "xor": return wrapInt(x ^ y, n.ty);
            case "shl": return wrapInt(x << (y & 63n), n.ty);
            case "shr": return wrapInt(x >> (y & 63n), n.ty);
            case "eq": return x === y ? 1n : 0n; case "ne": return x !== y ? 1n : 0n;
            case "lt": return x < y ? 1n : 0n; case "le": return x <= y ? 1n : 0n;
          }
        }
      }
      throw new NotConst();
    },

    /* ------------------------------------------------------- expressions */
    expr() {
      let n = this.assign();
      while (this.is(",")) {
        const t = this.next();
        const r = this.assign();
        n = { k: "comma", l: n, r, ty: r.ty, tok: t };
      }
      return n;
    },

    assign() {
      const l = this.condExpr();
      const t = this.tok;
      if (t.k === "p") {
        if (t.v === "=") { this.next(); const r = this.assign(); return this.mkAssign(l, r, t, false); }
        const ops = { "+=": "+", "-=": "-", "*=": "*", "/=": "/", "%=": "%", "&=": "&", "|=": "|", "^=": "^", "<<=": "<<", ">>=": ">>" };
        if (ops[t.v]) { this.next(); const r = this.assign(); return this.compoundAssign(ops[t.v], l, r, t); }
      }
      return l;
    },

    compoundAssign(op, l, r, tok) {
      if (!this.isLvalue(l)) { this.error(tok, "lvalue required as left operand of assignment"); return l; }
      if (l.ty.c) this.error(tok, `assignment of read-only ${l.k === "var" ? `variable '${l.obj.name}'` : "location"}`);
      if (this.isPure(l)) {
        const b = this.binop(op, l, r, tok);
        return this.mkAssign(l, b, tok, true);
      }
      const pty = T.ptrTo(l.ty);
      const tmp = this.newTemp(pty);
      const tv = () => ({ k: "var", obj: tmp, ty: pty });
      const first = { k: "assign", l: tv(), r: { k: "addr", e: l, ty: pty }, ty: pty };
      const lv = () => ({ k: "deref", e: tv(), ty: l.ty });
      const second = this.mkAssign(lv(), this.binop(op, lv(), r, tok), tok, true);
      return { k: "comma", l: first, r: second, ty: second.ty, tok };
    },

    incDec(l, op, post, tok) {
      if (!this.isLvalue(l)) { this.error(tok, `lvalue required as ${op === "+" ? "increment" : "decrement"} operand`); return l; }
      if (!T.isScalar(l.ty)) { this.error(tok, `wrong type argument to ${op === "+" ? "increment" : "decrement"}`); return l; }
      const one = { k: "num", v: 1n, ty: INT };
      if (!post) return this.compoundAssign(op, l, one, tok);
      let pre = null, target = l;
      if (!this.isPure(l)) {
        const pty = T.ptrTo(l.ty);
        const pv = this.newTemp(pty);
        pre = { k: "assign", l: { k: "var", obj: pv, ty: pty }, r: { k: "addr", e: l, ty: pty }, ty: pty };
        target = { k: "deref", e: { k: "var", obj: pv, ty: pty }, ty: l.ty };
      }
      const tmp = this.newTemp(T.unqual(l.ty));
      const tv = () => ({ k: "var", obj: tmp, ty: T.unqual(l.ty) });
      const save = { k: "assign", l: tv(), r: target, ty: tv().ty };
      const upd = this.compoundAssign(op, target, one, tok);
      let seq = { k: "comma", l: save, r: { k: "comma", l: upd, r: tv(), ty: tv().ty }, ty: tv().ty, tok };
      let alt = upd;
      if (pre) {
        seq = { k: "comma", l: pre, r: seq, ty: seq.ty, tok };
        alt = { k: "comma", l: pre, r: upd, ty: upd.ty, tok };
      }
      seq.alt = alt;              // used when the value of "x++" is not needed
      return seq;
    },

    condExpr() {
      const c = this.logor();
      if (!this.is("?")) return c;
      const t = this.next();
      const cond = this.condTest(c);
      let a = this.is(":") ? c : this.expr();         // GNU "a ?: b"
      this.expect(":");
      let b = this.condExpr();
      a = this.rv(a); b = this.rv(b);
      let ty;
      if (T.isNum(a.ty) && T.isNum(b.ty)) { [a, b, ty] = this.arith(a, b); }
      else if (a.ty.k === "ptr" && b.ty.k === "ptr") {
        ty = a.ty.base.k === "void" ? b.ty : a.ty;
        if (b.ty.base.k === "void") ty = a.ty;
        if (a.ty.base.k === "void") ty = a.ty;
      }
      else if (a.ty.k === "ptr" && T.isInt(b.ty)) { ty = a.ty; b = this.mkCast(b, ty); }
      else if (b.ty.k === "ptr" && T.isInt(a.ty)) { ty = b.ty; a = this.mkCast(a, ty); }
      else if (a.ty.k === "void" && b.ty.k === "void") ty = VOID;
      else if (T.isAgg(a.ty) && a.ty === b.ty) ty = a.ty;
      else { this.error(t, "type mismatch in conditional expression"); ty = a.ty; }
      if (ty.k === "ptr") { a = this.mkCast(a, ty); b = this.mkCast(b, ty); }
      return { k: "cond", c: cond, a, b, ty, tok: t };
    },

    logor() {
      let l = this.logand();
      while (this.is("||")) {
        const t = this.next();
        const r = this.logand();
        l = { k: "logor", l: this.condTest(l), r: this.condTest(r), ty: INT, tok: t };
      }
      return l;
    },
    logand() {
      let l = this.bitor();
      while (this.is("&&")) {
        const t = this.next();
        const r = this.bitor();
        l = { k: "logand", l: this.condTest(l), r: this.condTest(r), ty: INT, tok: t };
      }
      return l;
    },
    bitor() { let l = this.bitxor(); while (this.is("|")) { const t = this.next(); l = this.binop("|", l, this.bitxor(), t); } return l; },
    bitxor() { let l = this.bitand(); while (this.is("^")) { const t = this.next(); l = this.binop("^", l, this.bitand(), t); } return l; },
    bitand() { let l = this.equality(); while (this.is("&")) { const t = this.next(); l = this.binop("&", l, this.equality(), t); } return l; },
    equality() {
      let l = this.relational();
      while (this.is("==") || this.is("!=")) { const t = this.next(); l = this.binop(t.v, l, this.relational(), t); }
      return l;
    },
    relational() {
      let l = this.shift();
      while (this.is("<") || this.is("<=") || this.is(">") || this.is(">=")) { const t = this.next(); l = this.binop(t.v, l, this.shift(), t); }
      return l;
    },
    shift() {
      let l = this.additive();
      while (this.is("<<") || this.is(">>")) { const t = this.next(); l = this.binop(t.v, l, this.additive(), t); }
      return l;
    },
    additive() {
      let l = this.multiplicative();
      while (this.is("+") || this.is("-")) { const t = this.next(); l = this.binop(t.v, l, this.multiplicative(), t); }
      return l;
    },
    multiplicative() {
      let l = this.castExpr();
      while (this.is("*") || this.is("/") || this.is("%")) { const t = this.next(); l = this.binop(t.v, l, this.castExpr(), t); }
      return l;
    },

    /** usual arithmetic conversions: returns [l', r', commonType] */
    arith(l, r) {
      const a = l.ty, b = r.ty;
      let ty;
      if (T.isFlo(a) || T.isFlo(b)) {
        if (a.k === "double" || b.k === "double") ty = (a.name === "long double" || b.name === "long double") ? LDOUBLE : DOUBLE;
        else ty = FLOAT;
      } else {
        const x = promoteTy(a), y = promoteTy(b);
        if (x.size !== y.size) ty = x.size > y.size ? x : y;
        else ty = x.u ? x : y.u ? y : x;
        if (x.size === y.size && x.u !== y.u) ty = x.u ? x : y;
      }
      return [this.mkCast(l, ty), this.mkCast(r, ty), ty];
    },

    sizeNode(ty) {
      if (ty.k === "array" && ty.isVla) {
        const lenv = { k: "var", obj: ty.lenVar, ty: UINT };
        const inner = this.sizeNode(ty.base);
        return { k: "mul", l: lenv, r: inner, opty: UINT, ty: UINT };
      }
      return { k: "num", v: BigInt(ty.size), ty: UINT };
    },
    isVlaTy(ty) { return ty.k === "array" && !!ty.isVla; },

    ptrScale(idx, base) {
      let i = this.mkCast(idx, INT);
      if (this.isVlaTy(base)) return { k: "mul", l: i, r: this.mkCast(this.sizeNode(base), INT), opty: INT, ty: INT };
      const size = base.k === "void" || base.k === "func" ? 1 : base.size;
      if (size === 1) return i;
      if (i.k === "num") return { k: "num", v: BigInt.asIntN(32, i.v * BigInt(size)), ty: INT };
      return { k: "mul", l: i, r: { k: "num", v: BigInt(size), ty: INT }, opty: INT, ty: INT };
    },

    binop(op, l, r, tok) {
      l = this.rv(l); r = this.rv(r);
      const bad = () => {
        this.error(tok, `invalid operands to binary ${op} (have '${T.typeName(l.ty)}' and '${T.typeName(r.ty)}')`);
        return { k: "num", v: 0n, ty: INT };
      };
      const lt = l.ty, rt = r.ty;
      if (lt.k === "void" || rt.k === "void") { this.error(tok, "void value not ignored as it ought to be"); return { k: "num", v: 0n, ty: INT }; }
      const mk = (k, a, b, ty, opty) => ({ k, l: a, r: b, ty, opty, tok });

      if (op === "+" || op === "-") {
        if (lt.k === "ptr" && T.isInt(rt)) return mk(op === "+" ? "add" : "sub", l, this.ptrScale(r, lt.base), lt, INT);
        if (op === "+" && T.isInt(lt) && rt.k === "ptr") return mk("add", r, this.ptrScale(l, rt.base), rt, INT);
        if (op === "-" && lt.k === "ptr" && rt.k === "ptr") {
          if (!T.sameType(unqualDeep(lt.base), unqualDeep(rt.base))) return bad();
          const diff = mk("sub", this.mkCast(l, INT), this.mkCast(r, INT), INT, INT);
          const sz = this.isVlaTy(lt.base) ? this.mkCast(this.sizeNode(lt.base), INT) : { k: "num", v: BigInt(lt.base.size || 1), ty: INT };
          return sz.k === "num" && sz.v === 1n ? diff : mk("div", diff, sz, INT, INT);
        }
      }
      if (op === "==" || op === "!=" || op === "<" || op === "<=" || op === ">" || op === ">=") {
        let a = l, b = r, ot;
        if (T.isNum(lt) && T.isNum(rt)) { [a, b, ot] = this.arith(l, r); }
        else if ((lt.k === "ptr" || T.isInt(lt)) && (rt.k === "ptr" || T.isInt(rt)) && (lt.k === "ptr" || rt.k === "ptr")) {
          if (lt.k === "ptr" && rt.k === "ptr") {
            const ab = lt.base, bb = rt.base;
            if (ab.k !== "void" && bb.k !== "void" && !T.sameType(unqualDeep(ab), unqualDeep(bb))) this.warn(tok, "comparison of distinct pointer types lacks a cast [-Wcompare-distinct-pointer-types]");
          } else {
            const other = lt.k === "ptr" ? r : l;
            if (!(other.k === "num" && other.v === 0n)) this.warn(tok, "comparison between pointer and integer");
          }
          ot = UINT; a = this.mkCast(l, UINT); b = this.mkCast(r, UINT);
        } else return bad();
        if (op === ">") return mk("lt", b, a, INT, ot);
        if (op === ">=") return mk("le", b, a, INT, ot);
        return mk(op === "==" ? "eq" : op === "!=" ? "ne" : op === "<" ? "lt" : "le", a, b, INT, ot);
      }
      if (!T.isNum(lt) || !T.isNum(rt)) return bad();
      const kinds = { "+": "add", "-": "sub", "*": "mul", "/": "div", "%": "mod", "&": "and", "|": "or", "^": "xor", "<<": "shl", ">>": "shr" };
      if (op === "<<" || op === ">>") {
        if (!T.isInt(lt) || !T.isInt(rt)) return bad();
        const a = this.promote(l);
        const b = this.mkCast(this.promote(r), a.ty);
        return mk(kinds[op], a, b, a.ty, a.ty);
      }
      if ((op === "%" || op === "&" || op === "|" || op === "^") && (T.isFlo(lt) || T.isFlo(rt))) return bad();
      const [a, b, ty] = this.arith(l, r);
      if ((op === "/" || op === "%") && b.k === "num" && b.v === 0n) this.warn(tok, "division by zero [-Wdiv-by-zero]");
      return mk(kinds[op], a, b, ty, ty);
    },

    /* ------------------------------------------------------ unary / cast */
    castExpr() {
      if (this.is("(") && this.isTypeStart(this.peekAt(1))) {
        const save = this.p;
        const t = this.next();
        const ty = this.typeName();
        this.expect(")");
        if (this.is("{")) { this.p = save; return this.unary(); }
        let e = this.castExpr();
        return this.explicitCast(e, ty, t);
      }
      return this.unary();
    },

    explicitCast(e, ty, tok) {
      if (ty.k === "void") return { k: "cast", e: this.rv(e), ty: VOID, tok };
      e = this.rv(e);
      if (T.isAgg(ty)) {
        if (e.ty === ty) return e;
        this.error(tok, "conversion to non-scalar type requested");
        return e;
      }
      if (!T.isScalar(ty) || !T.isScalar(e.ty)) {
        this.error(tok, `cannot convert '${T.typeName(e.ty)}' to '${T.typeName(ty)}'`);
        return this.mkCast({ k: "num", v: 0n, ty: INT }, T.isScalar(ty) ? ty : INT);
      }
      if (T.isFlo(e.ty) && ty.k === "ptr") { this.error(tok, "cannot convert a floating-point value to a pointer"); }
      if (e.ty.k === "ptr" && T.isFlo(ty)) { this.error(tok, "cannot convert a pointer to a floating-point type"); }
      return this.mkCast(e, ty);
    },

    unary() {
      const t = this.tok;
      if (t.k === "p") {
        switch (t.v) {
          case "+": { this.next(); const e = this.rv(this.castExpr()); if (!T.isNum(e.ty)) this.error(t, `wrong type argument to unary plus`); return this.promote(e); }
          case "-": {
            this.next();
            const e = this.rv(this.castExpr());
            if (!T.isNum(e.ty)) { this.error(t, "wrong type argument to unary minus"); return e; }
            const p = this.promote(e);
            if (p.k === "num") return { k: "num", v: wrapInt(-p.v, p.ty), ty: p.ty };
            if (p.k === "fnum") return { k: "fnum", v: -p.v, ty: p.ty };
            return { k: "neg", e: p, ty: p.ty, tok: t };
          }
          case "~": {
            this.next();
            const e = this.rv(this.castExpr());
            if (!T.isInt(e.ty)) { this.error(t, "wrong type argument to bit-complement"); return e; }
            const p = this.promote(e);
            if (p.k === "num") return { k: "num", v: wrapInt(~p.v, p.ty), ty: p.ty };
            return { k: "bnot", e: p, ty: p.ty, tok: t };
          }
          case "!": {
            this.next();
            const e = this.condTest(this.castExpr());
            return { k: "lnot", e, ty: INT, tok: t };
          }
          case "*": {
            this.next();
            const e0 = this.castExpr();
            const e = this.rv(e0);
            if (e.ty.k !== "ptr") { this.error(t, `invalid type argument of unary '*' (have '${T.typeName(e.ty)}')`); return { k: "num", v: 0n, ty: INT }; }
            if (e.ty.base.k === "void") { this.error(t, "dereferencing 'void *' pointer"); return { k: "num", v: 0n, ty: INT }; }
            if (e.ty.base.k === "func") return e0.k === "faddr" ? { k: "var", obj: e0.fn, ty: e.ty.base } : { k: "deref", e, ty: e.ty.base, tok: t };
            if (e.ty.base.k === "struct" && !e.ty.base.complete) { this.error(t, `dereferencing pointer to incomplete type '${T.typeName(e.ty.base)}'`); }
            return { k: "deref", e, ty: e.ty.base, tok: t };
          }
          case "&": {
            this.next();
            const e = this.castExpr();
            if (e.k === "var" && e.obj.kind === "func") { e.obj.used = true; this.tableIndex(e.obj); return { k: "faddr", fn: e.obj, ty: T.ptrTo(e.ty), tok: t }; }
            if (e.k === "deref") return e.e;
            if (!this.isLvalue(e) && !(e.k === "saddr")) { this.error(t, "lvalue required as unary '&' operand"); return { k: "num", v: 0n, ty: INT }; }
            this.markAddr(e);
            return { k: "addr", e, ty: T.ptrTo(e.ty), tok: t };
          }
          case "++": case "--": {
            this.next();
            const e = this.unary();
            return this.incDec(e, t.v === "++" ? "+" : "-", false, t);
          }
        }
      }
      if (t.k === "id" && (t.v === "sizeof" || t.v === "_Alignof" || t.v === "__alignof__")) {
        this.next();
        let ty;
        if (this.is("(") && this.isTypeStart(this.peekAt(1))) {
          this.next();
          ty = this.typeName();
          this.expect(")");
          if (this.is("{") && t.v === "sizeof") { /* sizeof (T){...} */ }
        } else {
          const e = this.unary();
          ty = e.ty;
        }
        if (t.v === "sizeof") {
          if (ty.k === "func") return { k: "num", v: 1n, ty: UINT };
          if (ty.k === "void") return { k: "num", v: 1n, ty: UINT };
          if (this.isVlaTy(ty)) return this.sizeNode(ty);
          if ((ty.k === "struct" || ty.k === "union") && !ty.complete) { this.error(t, `invalid application of 'sizeof' to incomplete type '${T.typeName(ty)}'`); return { k: "num", v: 0n, ty: UINT }; }
          return { k: "num", v: BigInt(ty.size), ty: UINT };
        }
        return { k: "num", v: BigInt(ty.align), ty: UINT };
      }
      return this.postfix();
    },

    /* ------------------------------------------------------------ postfix */
    postfix() {
      let n;
      if (this.is("(") && this.isTypeStart(this.peekAt(1))) {
        // compound literal
        const t = this.next();
        const ty0 = this.typeName();
        this.expect(")");
        n = this.compoundLiteral(ty0, t);
      } else n = this.primary();
      for (;;) {
        const t = this.tok;
        if (t.k !== "p") break;
        if (t.v === "[") {
          this.next();
          const idx = this.expr();
          this.expect("]");
          const a = this.rv(n), b = this.rv(idx);
          let p, i;
          if (a.ty.k === "ptr" && T.isInt(b.ty)) { p = a; i = b; }
          else if (b.ty.k === "ptr" && T.isInt(a.ty)) { p = b; i = a; }
          else { this.error(t, a.ty.k === "ptr" || b.ty.k === "ptr" ? "array subscript is not an integer" : "subscripted value is neither array nor pointer nor vector"); return { k: "num", v: 0n, ty: INT }; }
          if (p.ty.base.k === "void") { this.error(t, "dereferencing 'void *' pointer"); return { k: "num", v: 0n, ty: INT }; }
          const addr = { k: "add", l: p, r: this.ptrScale(i, p.ty.base), opty: INT, ty: p.ty, tok: t };
          n = { k: "deref", e: addr, ty: p.ty.base, tok: t };
          continue;
        }
        if (t.v === "(") { this.next(); n = this.callExpr(n, t); continue; }
        if (t.v === "." || t.v === "->") {
          this.next();
          const nt = this.next();
          if (nt.k !== "id") this.fatal(nt, `expected identifier before '${this.tokText(nt)}'`);
          let sn = n;
          if (t.v === "->") {
            const p = this.rv(n);
            if (p.ty.k !== "ptr" || !T.isAgg(p.ty.base)) {
              this.error(t, `invalid type argument of '->' (have '${T.typeName(p.ty)}')`);
              return { k: "num", v: 0n, ty: INT };
            }
            sn = { k: "deref", e: p, ty: p.ty.base, tok: t };
          } else if (!T.isAgg(n.ty)) {
            this.error(t, `request for member '${nt.v}' in something not a structure or union`);
            return { k: "num", v: 0n, ty: INT };
          }
          const sty = sn.ty;
          if (!sty.complete) { this.error(nt, `invalid use of incomplete type '${T.typeName(sty)}'`); return { k: "num", v: 0n, ty: INT }; }
          const f = this.findMember(sty, nt.v);
          if (!f) { this.error(nt, `'${T.typeName(sty)}' has no member named '${nt.v}'`); return { k: "num", v: 0n, ty: INT }; }
          const mty = sty.c && !f.m.ty.c ? T.qualConst(f.m.ty) : f.m.ty;
          n = { k: "member", e: sn, off: f.off, ty: mty, mem: f.m, tok: nt };
          continue;
        }
        if (t.v === "++" || t.v === "--") { this.next(); n = this.incDec(n, t.v === "++" ? "+" : "-", true, t); continue; }
        break;
      }
      return n;
    },

    compoundLiteral(ty, tok) {
      const init = this.parseInit(ty);
      if (ty.k === "array" && ty.len < 0) ty = init.ty;
      if (!this.fn) {
        const g = this.newTemp(ty);
        this.writeInit(init, g.addr, tok);
        return { k: "var", obj: g, ty };
      }
      const o = this.newTemp(ty);
      const body = [];
      const v = { k: "var", obj: o, ty };
      this.localInit(o, init, body, tok);
      if (!T.isScalar(ty)) o.addrTaken = true;
      return { k: "stmtexpr", stmts: body, e: v, ty, lv: true, tok };
    },

    callExpr(fnNode, tok) {
      let fty, direct = null, fp = null;
      if (fnNode.k === "var" && fnNode.obj.kind === "func") { direct = fnNode.obj; direct.used = true; fty = direct.ty; }
      else {
        fp = this.rv(fnNode);
        if (fp.ty.k === "ptr" && fp.ty.base.k === "func") fty = fp.ty.base;
        else { this.error(tok, "called object is not a function or function pointer"); fty = T.funcOf(INT, [], false, false); }
      }
      const fname = direct ? direct.name : "function pointer";
      const raw = [];
      if (!this.is(")")) {
        for (;;) { raw.push(this.assign()); if (!this.eat(",")) break; }
      }
      this.expect(")");
      const np = fty.params.length;
      if (fty.proto) {
        if (raw.length < np) this.error(this.prevEnd(), `too few arguments to function '${fname}'`);
        else if (raw.length > np && !fty.variadic) this.error(this.prevEnd(), `too many arguments to function '${fname}'`);
      }
      const args = [], argBufs = [];
      raw.forEach((a, i) => {
        let n;
        if (fty.proto && i < np) n = this.assignConv(a, fty.params[i], a.tok || tok, { arg: i + 1, fn: fname });
        else {
          n = this.rv(a);
          if (n.ty.k === "void") { this.error(tok, "void value not ignored as it ought to be"); n = this.mkCast({ k: "num", v: 0n, ty: INT }, INT); }
          if (T.isInt(n.ty) && (n.ty.size < 4 || n.ty.k === "bool")) n = this.mkCast(n, INT);
          else if (n.ty.k === "float") n = this.mkCast(n, DOUBLE);
          else if (T.isAgg(n.ty)) this.error(tok, "passing structs through '...' is not supported");
        }
        args.push(n);
        argBufs.push(T.isAgg(n.ty) ? this.newTemp(n.ty) : null);
      });
      if (direct && direct.fmt && fty.variadic) this.checkFormat(direct, args, tok);
      const retBuf = T.isAgg(fty.ret) ? this.newTemp(fty.ret) : null;
      if (direct && direct.noreturn) { /* nothing special */ }
      return { k: "call", direct, fp, args, argBufs, retBuf, fty, nfixed: fty.proto ? np : args.length, ty: fty.ret, tok };
    },

    /* ----------------------------------------------------- format checks */
    checkFormat(fn, args, tok) {
      const fa = fn.fmt;
      const fmtArg = args[fa.fmt - 1];
      if (!fmtArg) return;
      let bytes = null;
      let e = fmtArg;
      while (e && (e.k === "cast" || e.k === "decay")) e = e.e;
      if (e && e.k === "saddr") {
        const start = e.addr - DATA_BASE;
        bytes = [];
        for (let i = start; this.mem[i] !== 0 && i < this.mem.length; i++) bytes.push(this.mem[i]);
      }
      if (!bytes) return;
      const fmt = String.fromCharCode(...bytes);
      let ai = fa.fmt;                 // index of next vararg in args
      const isPrintf = fa.kind === "printf";
      const re = /%(\*|\d+)?(?:\.(\*|\d+))?(hh|h|ll|l|L|z|j|t)?([a-zA-Z%])|%\[[^\]]*\]|%([^a-zA-Z%\s]?)/g;
      let m;
      const pty = (n) => n.ty;
      const argOf = () => args[ai++];
      const intLen = { "": 4, hh: 1, h: 2, l: 8, ll: 8, z: 4, j: 8, t: 4 };
      while ((m = re.exec(fmt))) {
        const [all, w, prec, len = "", conv] = m;
        if (!conv) continue;
        if (conv === "%") continue;
        if (isPrintf) { if (w === "*") ai++; if (prec === "*") ai++; }
        else if (w === "*") continue;
        if (!isPrintf && all.includes("*")) continue;
        const a = argOf();
        if (!a) { this.warn(tok, `format '${all}' expects a matching argument [-Wformat=]`); return; }
        const t = pty(a);
        const tn = T.typeName(t);
        const warn = (expect) => this.warn(a.tok || tok, `format '${all}' expects argument of type '${expect}', but argument ${ai} has type '${tn}' [-Wformat=]`);
        if (isPrintf) {
          if ("di".includes(conv)) {
            if (!T.isInt(t) || (len === "" && t.size === 8) || (t.u && false)) warn(len === "ll" ? "long long int" : len === "l" ? "long int" : "int");
            else if ((len === "l" || len === "ll") && t.size !== 8) warn(len === "ll" ? "long long int" : "long int");
          } else if ("uoxX".includes(conv)) {
            if (!T.isInt(t) || (len === "" && t.size === 8)) warn(len === "ll" ? "long long unsigned int" : len === "l" ? "long unsigned int" : "unsigned int");
            else if ((len === "l" || len === "ll") && t.size !== 8) warn(len === "ll" ? "long long unsigned int" : "long unsigned int");
          } else if ("eEfFgGaA".includes(conv)) {
            if (!T.isFlo(t)) warn(len === "L" ? "long double" : "double");
          } else if (conv === "c") {
            if (!T.isInt(t)) warn("int");
          } else if (conv === "s") {
            if (!(t.k === "ptr" && t.base.k === "int" && t.base.size === 1)) warn("char *");
          } else if (conv === "p") {
            if (t.k !== "ptr") warn("void *");
          }
        } else {
          // scanf: every argument must be a pointer
          const want = (what) => this.warn(a.tok || tok, `format '${all}' expects argument of type '${what}', but argument ${ai} has type '${tn}' [-Wformat=]`);
          if (t.k !== "ptr") { want(len === "l" && "eEfFgG".includes(conv) ? "double *" : "int *"); continue; }
          const b = t.base;
          if ("di".includes(conv)) { const sz = len === "hh" ? 1 : len === "h" ? 2 : len === "l" || len === "ll" ? 8 : 4; if (!(b.k === "int" && b.size === sz && !b.u) && b.k !== "void") want(sz === 8 ? "long int *" : "int *"); }
          else if ("uoxX".includes(conv)) { const sz = len === "hh" ? 1 : len === "h" ? 2 : len === "l" || len === "ll" ? 8 : 4; if (!(b.k === "int" && b.size === sz && b.u) && b.k !== "void") want(sz === 8 ? "long unsigned int *" : "unsigned int *"); }
          else if ("eEfgG".includes(conv)) { const want_ = len === "l" || len === "L" ? "double" : "float"; if (!(b.k === want_ || (b.k === "double" && want_ === "double")) && b.k !== "void") want(want_ + " *"); }
          else if (conv === "s" || conv === "c") { if (!(b.k === "int" && b.size === 1) && b.k !== "void") want("char *"); }
        }
      }
      if (isPrintf && ai < args.length) this.warn(tok, "too many arguments for format [-Wformat-extra-args]");
    },

    /* ------------------------------------------------------------ primary */
    primary() {
      const t = this.tok;
      if (t.k === "num") { this.next(); return this.numberLiteral(t); }
      if (t.k === "chr") { this.next(); return { k: "num", v: BigInt(t.v), ty: INT, tok: t }; }
      if (t.k === "str") {
        let bytes = [];
        const first = t;
        while (this.tok.k === "str") bytes = bytes.concat(this.next().v);
        const addr = this.stringLiteral(bytes);
        return { k: "saddr", addr, ty: T.arrayOf(CHAR, bytes.length + 1), tok: first };
      }
      if (t.k === "p" && t.v === "(") {
        this.next();
        if (this.is("{")) this.fatal(t, "statement expressions ({ ... }) are not supported");
        const e = this.expr();
        this.expect(")");
        return e;
      }
      if (t.k === "id") {
        if (t.v === "_Generic") this.fatal(t, "_Generic is not supported");
        this.next();
        const name = t.v;
        if (name.startsWith("__builtin_") || name === "alloca") { const b = this.builtin(name, t); if (b) return b; }
        if (name === "__func__" || name === "__FUNCTION__" || name === "__PRETTY_FUNCTION__") {
          const bytes = Array.from(new TextEncoder().encode(this.fn ? this.fn.name : ""));
          return { k: "saddr", addr: this.stringLiteral(bytes), ty: T.arrayOf(CHAR, bytes.length + 1), tok: t };
        }
        let e = this.findVar(name);
        if (!e && this.is("(")) e = this.implicitDecl(name, t);
        if (!e) {
          const fname = this.fn ? this.fn.name : null;
          this.error(t, `'${name}' undeclared${fname ? " (first use in this function)" : ""}`);
          // declare it so the same mistake is only reported once
          const o = this.fn ? { kind: "local", name, ty: INT, addrTaken: false, id: this.uid++ } : null;
          if (o) { this.fn.locals.push(o); this.declare(name, { kind: "var", obj: o }); return { k: "var", obj: o, ty: INT, tok: t }; }
          return { k: "num", v: 0n, ty: INT, tok: t };
        }
        if (e.kind === "enum") return { k: "num", v: e.val, ty: INT, tok: t };
        if (e.kind === "typedef") this.fatal(t, `unexpected type name '${name}': expected expression`);
        const obj = e.obj;
        if (obj.kind === "func") { obj.used = true; return { k: "var", obj, ty: obj.ty, tok: t }; }
        return { k: "var", obj, ty: obj.ty, tok: t };
      }
      this.fatal(t, `expected expression before '${this.tokText(t)}'`);
    },

    builtin(name, t) {
      const lp = () => this.expect("(");
      switch (name) {
        case "__builtin_va_start": {
          lp(); const ap = this.assign(); this.expect(","); this.assign(); this.expect(")");
          if (!this.fn || !this.fn.ty.variadic) this.error(t, "'va_start' used in function with fixed arguments");
          return { k: "vastart", ap, ty: VOID, tok: t };
        }
        case "__builtin_va_arg": {
          lp(); const ap = this.assign(); this.expect(",");
          const ty = this.typeName(); this.expect(")");
          if (T.isAgg(ty)) this.error(t, "va_arg with a struct type is not supported");
          return { k: "vaarg", ap, ty, tok: t };
        }
        case "__builtin_va_end": { lp(); this.assign(); this.expect(")"); return { k: "cast", e: { k: "num", v: 0n, ty: INT }, ty: VOID }; }
        case "__builtin_va_copy": { lp(); const d = this.assign(); this.expect(","); const s = this.assign(); this.expect(")"); return this.mkAssign(d, s, t, false); }
        case "__builtin_offsetof": {
          lp();
          const ty = this.typeName(); this.expect(",");
          let off = 0n, cur = ty;
          const nt = this.next();
          let f = this.findMember(cur, nt.v);
          if (!f) this.fatal(nt, `'${T.typeName(cur)}' has no member named '${nt.v}'`);
          off += BigInt(f.off); cur = f.m.ty;
          while (this.is(".") || this.is("[")) {
            if (this.eat(".")) { const n2 = this.next(); f = this.findMember(cur, n2.v); if (!f) this.fatal(n2, `no member named '${n2.v}'`); off += BigInt(f.off); cur = f.m.ty; }
            else { this.next(); const i = this.constInt(this.expr()); this.expect("]"); off += i * BigInt(cur.base.size); cur = cur.base; }
          }
          this.expect(")");
          return { k: "num", v: off, ty: UINT, tok: t };
        }
        case "__builtin_huge_val": case "__builtin_inf": { lp(); this.expect(")"); return { k: "fnum", v: Infinity, ty: DOUBLE }; }
        case "__builtin_huge_valf": case "__builtin_inff": { lp(); this.expect(")"); return { k: "fnum", v: Infinity, ty: FLOAT }; }
        case "__builtin_nan": case "__builtin_nanf": { lp(); this.assign(); this.expect(")"); return { k: "fnum", v: NaN, ty: name === "__builtin_nan" ? DOUBLE : FLOAT }; }
        case "__builtin_expect": { lp(); const e = this.assign(); this.expect(","); this.assign(); this.expect(")"); return e; }
        case "__builtin_unreachable": case "__builtin_trap": { lp(); this.expect(")"); return { k: "trap", ty: VOID, tok: t }; }
        case "alloca": case "__builtin_alloca": {
          lp(); const n = this.assign(); this.expect(")");
          if (this.fn) this.fn.hasVla = true;
          return { k: "alloca", e: this.mkCast(this.rv(n), UINT), ty: T.ptrTo(VOID), tok: t };
        }
      }
      return null;
    },

    numberLiteral(t) {
      const text = t.v;
      const isHex = /^0[xX]/.test(text);
      const looksFloat = isHex ? /[pP]|\./.test(text) : /[.eE]/.test(text);
      if (looksFloat) {
        const m = /^(.*?)([fFlL]?)$/.exec(text);
        let body = m[1], suf = m[2].toLowerCase();
        let v;
        if (isHex) {
          const hm = /^0[xX]([0-9a-fA-F]*)\.?([0-9a-fA-F]*)(?:[pP]([+-]?\d+))?$/.exec(body);
          if (!hm) { this.error(t, `invalid suffix on floating constant`); return { k: "fnum", v: 0, ty: DOUBLE }; }
          v = parseInt((hm[1] || "0") + hm[2], 16) * Math.pow(2, Number(hm[3] || 0) - 4 * hm[2].length);
        } else {
          if (!/^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(body)) { this.error(t, `invalid suffix "${text.slice(body.length)}" on floating constant`); return { k: "fnum", v: 0, ty: DOUBLE }; }
          v = Number(body);
        }
        const ty = suf === "f" ? FLOAT : suf === "l" ? LDOUBLE : DOUBLE;
        return { k: "fnum", v: fl(v, ty), ty, tok: t };
      }
      const m = /^(0[xX][0-9a-fA-F]+|0[bB][01]+|0[0-7]*|[1-9][0-9]*)([uUlL]*)$/.exec(text);
      if (!m) { this.error(t, `invalid suffix "${/[a-zA-Z_]\w*$/.exec(text)?.[0] ?? text}" on integer constant`); return { k: "num", v: 0n, ty: INT }; }
      let s = m[1];
      const dec = /^[1-9]/.test(s) || s === "0";
      if (/^0[0-7]+$/.test(s)) s = "0o" + s.slice(1);
      const v = BigInt(s);
      const suf = m[2].toLowerCase();
      const u = suf.includes("u");
      const ls = (suf.match(/l/g) || []).length;
      if (ls > 2 || (suf.includes("lul") || suf.includes("ulu"))) { this.error(t, "invalid suffix on integer constant"); }
      const fits = (ty) => (ty.u ? v < 1n << BigInt(ty.size * 8) : v < 1n << BigInt(ty.size * 8 - 1));
      let cands;
      if (u) cands = ls === 0 ? [UINT, ULONG, ULLONG] : [ULONG, ULLONG];
      else if (dec) cands = ls === 0 ? [INT, LONG, LLONG] : ls === 1 ? [LONG, LLONG] : [LLONG];
      else cands = ls === 0 ? [INT, UINT, LONG, ULONG] : ls === 1 ? [LONG, ULONG] : [LLONG, ULLONG];
      let ty = cands.find(fits);
      if (!ty) { this.warn(t, "integer constant is too large for its type"); ty = ULLONG; }
      if (ls === 2 && ty.size === 8) ty = ty.u ? ULLONG : LLONG;
      return { k: "num", v: wrapInt(v, ty), ty, tok: t };
    },
  };

  function unqualDeep(t) {
    if (t.k === "ptr") { const b = unqualDeep(t.base); return b === t.base && !t.c ? t : T.ptrTo(b); }
    return t.c ? T.unqual(t) : t;
  }
  function ctxWord(ctx) {
    if (ctx === "assign") return "assigning to";
    if (ctx === "init") return "initializing";
    if (ctx === "return") return "returning from function with";
    return "passing argument to parameter of";
  }
}
