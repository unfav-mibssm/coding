/* ==========================================================================
   libc.js — the C standard library for compiled programs, written in JS.
   Imported by the wasm module as "env". See RUNTIME_CONTRACT.md for the ABI.
   ========================================================================== */
export class ExitSignal extends Error { constructor(code) { super("exit " + code); this.code = code & 255; } }
export class AbortSignal extends Error { constructor(signal = 6) { super("signal " + signal); this.signal = signal; } }

const enc = new TextEncoder(), dec = new TextDecoder();
const EDOM = 33, ERANGE = 34, ENOENT = 2, EINVAL = 22, ENOMEM = 12, EBADF = 9, EMFILE = 24;
const ERRTXT = { 0: "Success", 1: "Operation not permitted", 2: "No such file or directory", 4: "Interrupted system call", 5: "Input/output error", 9: "Bad file descriptor", 12: "Cannot allocate memory", 13: "Permission denied", 17: "File exists", 20: "Not a directory", 21: "Is a directory", 22: "Invalid argument", 24: "Too many open files", 28: "No space left on device", 29: "Illegal seek", 33: "Numerical argument out of domain", 34: "Numerical result out of range" };
const fb = new DataView(new ArrayBuffer(8));
const NEG_NAN = (() => { fb.setUint32(0, 0xfff80000); fb.setUint32(4, 0); return fb.getFloat64(0); })();
const isSpace = (c) => c === 32 || (c >= 9 && c <= 13);
const isDig = (c) => c >= 48 && c <= 57;

function roundDiv(n, d) { let q = n / d; const r2 = (n % d) * 2n; if (r2 > d || (r2 === d && (q & 1n))) q++; return q; }
function scaled(m, e, k) {            // round-half-even(m * 2^e * 10^k)
  let num = m, den = 1n;
  if (e >= 0) num <<= BigInt(e); else den <<= BigInt(-e);
  if (k >= 0) num *= 10n ** BigInt(k); else den *= 10n ** BigInt(-k);
  return roundDiv(num, den);
}
function parts(x) {
  fb.setFloat64(0, x);
  const hi = fb.getUint32(0), lo = fb.getUint32(4);
  const neg = hi >>> 31 !== 0, ex = (hi >>> 20) & 0x7ff;
  const mant = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  return ex === 0 ? { neg, m: mant, e: -1074 } : { neg, m: mant | (1n << 52n), e: ex - 1075 };
}
function fmtFixed(p, prec, hash) {
  const d = scaled(p.m, p.e, prec).toString().padStart(prec + 1, "0");
  const ip = d.slice(0, d.length - prec), fp = d.slice(d.length - prec);
  return ip + (prec > 0 || hash ? "." : "") + fp;
}
function expDigits(x, p, prec) {      // returns {digits (prec+1 chars), E}
  if (p.m === 0n) return { digits: "0".repeat(prec + 1), E: 0 };
  let E = Math.floor(Math.log10(Math.abs(x)));
  if (!isFinite(E)) E = -324;
  const lo = 10n ** BigInt(prec), hi = lo * 10n;
  for (let t = 0; t < 6; t++) {
    const q = scaled(p.m, p.e, prec - E);
    if (q >= hi) E++; else if (q < lo) E--; else return { digits: q.toString(), E };
  }
  return { digits: scaled(p.m, p.e, prec - E).toString(), E };
}
const expStr = (E) => "e" + (E < 0 ? "-" : "+") + String(Math.abs(E)).padStart(2, "0");
function fmtExp(x, p, prec, hash) {
  const { digits, E } = expDigits(x, p, prec);
  return digits[0] + (prec > 0 || hash ? "." + digits.slice(1) : "") + expStr(E);
}
function fmtG(x, p, prec, hash) {
  const P = prec < 0 ? 6 : prec === 0 ? 1 : prec;
  const { E } = expDigits(x, p, P - 1);
  let s;
  if (E < -4 || E >= P) {
    s = fmtExp(x, p, P - 1, hash);
    if (!hash) s = s.replace(/\.?0+e/, "e");
  } else {
    s = fmtFixed(p, P - 1 - E, hash);
    if (!hash && s.includes(".")) s = s.replace(/\.?0+$/, "");
  }
  return s;
}
function fmtHexFloat(x, p, prec, hash) {
  if (p.m === 0n) return "0x0" + (prec > 0 ? "." + "0".repeat(prec) : hash ? "." : "") + "p+0";
  let m = p.m, e = p.e;
  while (m < (1n << 52n)) { m <<= 1n; e--; }
  let exp = e + 52;
  let frac = m & ((1n << 52n) - 1n), lead = 1n;
  let digits = frac.toString(16).padStart(13, "0");
  if (prec >= 0 && prec < 13) {
    const sh = BigInt(4 * (13 - prec));
    let q = roundDiv((m), 1n << sh);          // keep 1+prec hex digits
    if (q >= (1n << BigInt(4 * prec + 1))) { q >>= 1n; exp++; }
    lead = q >> BigInt(4 * prec); digits = prec ? (q & ((1n << BigInt(4 * prec)) - 1n)).toString(16).padStart(prec, "0") : "";
  } else {
    digits = prec < 0 ? digits.replace(/0+$/, "") : digits + "0".repeat(prec - 13);
  }
  return "0x" + lead + (digits || hash ? "." + digits : "") + "p" + (exp < 0 ? "-" : "+") + Math.abs(exp);
}

export function createLibc(host, options = {}) {
  const maxHeap = options.maxHeapBytes ?? (1 << 30);
  let mem = null, table = null, heapBase = 0, buf = null, u8 = null, dv = null;
  const V = () => { if (mem.buffer !== buf) { buf = mem.buffer; u8 = new Uint8Array(buf); dv = new DataView(buf); } };
  const segv = () => { throw new AbortSignal(11); };
  const chk = (p) => { p >>>= 0; if (p < 4096) segv(); return p; };
  const R32 = (p) => { V(); return dv.getInt32(p >>> 0, true); };
  const W32 = (p, v) => { V(); dv.setInt32(p >>> 0, v, true); };
  const W64 = (p, v) => { V(); dv.setBigInt64(p >>> 0, BigInt.asIntN(64, BigInt(v)), true); };
  const cstr = (p) => {
    p = chk(p); V();
    let e = p;
    while (u8[e] !== 0) { if (e >= u8.length) segv(); e++; }
    return u8.subarray(p, e);
  };
  const slen = (p) => cstr(p).length;
  const jsStr = (p) => dec.decode(cstr(p));
  const putStr = (p, bytes) => { V(); u8.set(bytes, p >>> 0); u8[(p >>> 0) + bytes.length] = 0; };
  let errnoPtr = 0;
  const setErrno = (v) => { if (errnoPtr) W32(errnoPtr, v); };
  const out = (fd, bytes) => host.write(fd, bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes));
  const text = (fd, s) => out(fd, enc.encode(s));

  /* ---------------------------------------------------------------- malloc */
  // chunk: [size|inuse (u32)][prevFree (u32)] payload...  payload 16-aligned
  let top = 0, limit = 0;
  const bins = new Map();            // size -> array of chunk addresses (free)
  const freeAt = new Map();          // chunk address -> size (free chunks)
  const hsz = (c) => dv.getUint32(c, true) & ~15;
  const binAdd = (c, s) => { freeAt.set(c, s); let a = bins.get(s); if (!a) bins.set(s, a = []); a.push(c); dv.setUint32(c, s, true); dv.setUint32(c + s + 4, s, true); };
  const binDel = (c) => { const s = freeAt.get(c); freeAt.delete(c); const a = bins.get(s); a.splice(a.lastIndexOf(c), 1); if (!a.length) bins.delete(s); return s; };
  const growTo = (need) => {
    const cur = mem.buffer.byteLength;
    if (cur + need > maxHeap) return false;
    const pages = Math.ceil(Math.max(need, cur >> 2) / 65536);
    try { mem.grow(pages); } catch (e) { try { mem.grow(Math.ceil(need / 65536)); } catch (e2) { return false; } }
    V(); limit = mem.buffer.byteLength; return true;
  };
  function malloc(n) {
    V();
    n = n >>> 0;
    if (n > 0x7fffff00) { setErrno(ENOMEM); return 0; }
    const need = Math.max(32, (n + 8 + 15) & ~15);
    let c = -1, sz = 0;
    const exact = bins.get(need);
    if (exact) { c = exact[exact.length - 1]; sz = need; }
    else {
      let bestS = Infinity;
      for (const [s, a] of bins) if (s >= need && s < bestS) { bestS = s; c = a[a.length - 1]; }
      if (c >= 0) sz = bestS;
    }
    if (c >= 0) {
      binDel(c);
      if (sz - need >= 32) { binAdd(c + need, sz - need); sz = need; }
      dv.setUint32(c, sz | 1, true);
      dv.setUint32(c + sz + 4, 0, true);
      return c + 8;
    }
    if (top + need + 16 > limit) { if (!growTo(top + need + 16 - limit)) { setErrno(ENOMEM); return 0; } }
    c = top; top += need;
    dv.setUint32(c, need | 1, true); dv.setUint32(c + 4, 0, true);
    return c + 8;
  }
  function free(p) {
    p >>>= 0; if (!p) return; V();
    if (p & 15 || p < heapBase + 8 || p >= top) { text(2, "free(): invalid pointer\n"); throw new AbortSignal(6); }
    let c = p - 8; const hd = dv.getUint32(c, true);
    if (!(hd & 1)) { text(2, "free(): double free detected in tcache 2\n"); throw new AbortSignal(6); }
    let s = hd & ~15;
    if (s < 32 || c + s > top) { text(2, "free(): invalid pointer\n"); throw new AbortSignal(6); }
    const nx = c + s;
    let toTop = false;
    if (nx === top) toTop = true; else if (freeAt.has(nx)) s += binDel(nx);
    const pf = dv.getUint32(c + 4, true);
    if (pf && freeAt.has(c - pf)) { const pc = c - pf; s += binDel(pc); c = pc; }
    if (toTop) { top = c; return; }
    binAdd(c, s);
  }
  const usable = (p) => { V(); return (dv.getUint32(p - 8, true) & ~15) - 8; };
  function realloc(p, n) {
    p >>>= 0; n >>>= 0;
    if (!p) return malloc(n);
    if (n === 0) { free(p); return 0; }
    const u = usable(p);
    if (n <= u) return p;
    const q = malloc(n);
    if (!q) return 0;
    V(); u8.copyWithin(q, p, p + u);
    free(p);
    return q;
  }

  /* ---------------------------------------------------------------- stdio */
  let pb = -1, eofFlag = false;
  const getIn = () => {
    if (pb >= 0) { const c = pb; pb = -1; return c; }
    if (eofFlag) return -1;
    const c = host.readByte();
    if (c < 0) { eofFlag = true; return -1; }
    return c;
  };
  const files = new Map(); let nextId = 100;
  const fs = new Map();      // name -> {data:Uint8Array,len}
  const fileOf = (id) => files.get(id >>> 0);
  function fGet(id) {
    id >>>= 0;
    if (id === 1) return getIn();
    const f = files.get(id);
    if (!f || !f.rd) return -1;
    if (f.pb.length) return f.pb.pop();
    if (f.pos >= f.node.len) { f.eof = true; return -1; }
    return f.node.data[f.pos++];
  }
  function fUnget(c, id) {
    id >>>= 0; if (c < 0) return -1;
    if (id === 1) { pb = c; eofFlag = false; return c; }
    const f = files.get(id); if (!f) return -1;
    f.pb.push(c); f.eof = false; return c;
  }
  function fPut(id, bytes) {
    id >>>= 0;
    if (id === 2) { out(1, bytes); return bytes.length; }
    if (id === 3) { out(2, bytes); return bytes.length; }
    const f = files.get(id);
    if (!f || !f.wr) return -1;
    const nd = f.node;
    if (f.app) f.pos = nd.len;
    const end = f.pos + bytes.length;
    if (end > nd.data.length) { const nd2 = new Uint8Array(Math.max(end, nd.data.length * 2, 64)); nd2.set(nd.data.subarray(0, nd.len)); nd.data = nd2; }
    nd.data.set(bytes, f.pos); f.pos = end; if (end > nd.len) nd.len = end;
    return bytes.length;
  }
  function fopen(pp, mp) {
    const name = jsStr(pp), mode = jsStr(mp);
    if (!/^[rwa]b?\+?$|^[rwa]\+b?$/.test(mode)) { setErrno(EINVAL); return 0; }
    if (files.size >= 13) { setErrno(EMFILE); return 0; }
    const plus = mode.includes("+"), k = mode[0];
    let node = fs.get(name);
    if (k === "r" && !node) { setErrno(ENOENT); return 0; }
    if (k === "w" || !node) { node = { data: new Uint8Array(64), len: 0 }; fs.set(name, node); }
    const id = nextId++;
    files.set(id, { node, pos: 0, rd: k === "r" || plus, wr: k !== "r" || plus, app: k === "a", eof: false, pb: [], name });
    return id;
  }

  /* --------------------------------------------------------------- printf */
  function format(fp, va) {
    const f = cstr(fp).slice();
    V();
    const o = [];
    let ai = va >>> 0;
    const aI = () => { const v = dv.getInt32(ai, true); ai += 8; return v; };
    const aL = () => { const v = dv.getBigInt64(ai, true); ai += 8; return v; };
    const aF = () => { const v = dv.getFloat64(ai, true); ai += 8; return v; };
    const pushS = (s) => { for (let k = 0; k < s.length; k++) o.push(s.charCodeAt(k)); };
    const pad = (body, width, left, zero, prefix = "") => {
      const n = width - body.length - prefix.length;
      if (n <= 0) return prefix + body;
      if (left) return prefix + body + " ".repeat(n);
      if (zero) return prefix + "0".repeat(n) + body;
      return " ".repeat(n) + prefix + body;
    };
    for (let i = 0; i < f.length;) {
      const c = f[i++];
      if (c !== 37) { o.push(c); continue; }
      let L = false, P = false, S = false, H = false, Z = false;
      for (; ;) { const d = f[i]; if (d === 45) L = true; else if (d === 43) P = true; else if (d === 32) S = true; else if (d === 35) H = true; else if (d === 48) Z = true; else break; i++; }
      let width = -1, prec = -1;
      if (f[i] === 42) { width = aI(); i++; if (width < 0) { L = true; width = -width; } }
      else if (isDig(f[i])) { width = 0; while (isDig(f[i])) width = width * 10 + f[i++] - 48; }
      if (f[i] === 46) {
        i++; prec = 0;
        if (f[i] === 42) { prec = aI(); i++; if (prec < 0) prec = -1; }
        else while (isDig(f[i])) prec = prec * 10 + f[i++] - 48;
      }
      let len = "";
      while (f[i] === 104 || f[i] === 108 || f[i] === 76 || f[i] === 122 || f[i] === 106 || f[i] === 116 || f[i] === 113) {
        const ch = String.fromCharCode(f[i++]);
        len = ch === "h" && len === "h" ? "hh" : ch === "l" && len === "l" ? "ll" : ch;
      }
      const cv = String.fromCharCode(f[i++] || 0);
      const wide = len === "l" || len === "ll" || len === "j" || len === "z" || len === "t" || len === "q";
      if (cv === "d" || cv === "i") {
        let v = wide ? aL() : aI();
        if (!wide) { if (len === "hh") v = (v << 24) >> 24; else if (len === "h") v = (v << 16) >> 16; }
        const neg = v < 0;
        let d = (neg ? -v : v).toString();
        if (prec >= 0) { if (prec === 0 && d === "0") d = ""; d = d.padStart(prec, "0"); }
        pushS(pad(d, width, L, Z && prec < 0, neg ? "-" : P ? "+" : S ? " " : ""));
      } else if ("uoxX".includes(cv) && cv) {
        let v;
        if (wide) v = BigInt.asUintN(64, aL());
        else { v = aI(); v = len === "hh" ? v & 255 : len === "h" ? v & 65535 : v >>> 0; }
        let d = v.toString(cv === "u" ? 10 : cv === "o" ? 8 : 16);
        if (cv === "X") d = d.toUpperCase();
        if (prec >= 0) { if (prec === 0 && v == 0) d = ""; d = d.padStart(prec, "0"); }
        let prefix = "";
        if (H && cv === "o" && d[0] !== "0") d = "0" + d;
        if (H && (cv === "x" || cv === "X") && v != 0) prefix = cv === "x" ? "0x" : "0X";
        pushS(pad(d, width, L, Z && prec < 0, prefix));
      } else if (cv === "c") {
        const ch = aI() & 255;
        const sp = width > 1 ? width - 1 : 0;
        if (!L) for (let k = 0; k < sp; k++) o.push(32);
        o.push(ch);
        if (L) for (let k = 0; k < sp; k++) o.push(32);
      } else if (cv === "s") {
        const p = aI() >>> 0;
        let b;
        if (p === 0) b = (prec >= 0 && prec < 6) ? new Uint8Array(0) : enc.encode("(null)");
        else { b = cstr(p); V(); if (prec >= 0 && prec < b.length) b = b.subarray(0, prec); }
        const sp = width > b.length ? width - b.length : 0;
        if (!L) for (let k = 0; k < sp; k++) o.push(32);
        for (let k = 0; k < b.length; k++) o.push(b[k]);
        if (L) for (let k = 0; k < sp; k++) o.push(32);
      } else if (cv === "p") {
        const v = aI() >>> 0;
        pushS(pad(v ? "0x" + v.toString(16) : "(nil)", width, L, false));
      } else if (cv === "n") {
        const p = aI(); W32(p, o.length);
      } else if (cv === "%") o.push(37);
      else if ("fFeEgGaA".includes(cv) && cv) {
        const x = aF();
        const lower = cv.toLowerCase();
        let body, sign = "";
        let zero = Z;
        if (!Number.isFinite(x)) {
          zero = false;
          fb.setFloat64(0, x);
          if (fb.getUint32(0) >>> 31) sign = "-";
          body = Number.isNaN(x) ? "nan" : "inf";
        } else {
          const p = parts(x);
          if (p.neg) sign = "-";
          if (lower === "f") body = fmtFixed(p, prec < 0 ? 6 : prec, H);
          else if (lower === "e") body = fmtExp(x, p, prec < 0 ? 6 : prec, H);
          else if (lower === "g") body = fmtG(x, p, prec, H);
          else {
            body = fmtHexFloat(x, p, prec, H);
            const pre = sign || (P ? "+" : S ? " " : "");
            if (cv === "A") body = body.toUpperCase();
            pushS(pad(body.slice(2), width, L, Z, pre + body.slice(0, 2)));
            continue;
          }
        }
        if (cv === cv.toUpperCase()) body = body.toUpperCase();
        pushS(pad(body, width, L, zero, sign || (P ? "+" : S ? " " : "")));
      } else { o.push(37); if (cv) pushS(cv); }
    }
    return o;
  }

  /* ---------------------------------------------------------------- scanf */
  function scanf(rd, fp, va) {
    const f = cstr(fp).slice();
    V();
    let ai = va >>> 0, count = 0, consumed = 0, eofHit = false;
    const next = () => { const c = rd.get(); if (c >= 0) consumed++; else eofHit = true; return c; };
    const back = (c) => { if (c >= 0) { rd.unget(c); consumed--; } };
    const arg = () => { const v = R32(ai); ai += 8; return v >>> 0; };
    const skipWs = () => { let c; do c = next(); while (c >= 0 && isSpace(c)); back(c); return c; };
    const done = (ok) => (count === 0 && !ok ? -1 : count);
    for (let i = 0; i < f.length;) {
      const fc = f[i++];
      if (isSpace(fc)) { skipWs(); continue; }
      if (fc !== 37) {
        const c = next();
        if (c !== fc) { back(c); return done(c >= 0); }
        continue;
      }
      let supp = false, width = 0;
      if (f[i] === 42) { supp = true; i++; }
      while (isDig(f[i])) width = width * 10 + f[i++] - 48;
      let len = "";
      while ("hlLjzt".includes(String.fromCharCode(f[i] || 0)) && f[i]) { const ch = String.fromCharCode(f[i++]); len = ch === "h" && len === "h" ? "hh" : ch === "l" && len === "l" ? "ll" : ch; }
      const cv = String.fromCharCode(f[i++] || 0);
      if (cv === "%") { skipWs(); const c = next(); if (c !== 37) { back(c); return done(c >= 0); } continue; }
      if (cv === "n") { if (!supp) W32(arg(), consumed); continue; }
      const maxw = width || Infinity;
      if (cv === "c") {
        const n = width || 1;
        const bytes = [];
        for (let k = 0; k < n; k++) { const c = next(); if (c < 0) break; bytes.push(c); }
        if (!bytes.length) return done(false);
        if (!supp) { const p = chk(arg()); V(); u8.set(bytes, p); }
        count += supp ? 0 : 1;
        if (bytes.length < n) return done(true);
        continue;
      }
      if (cv === "[") {
        let neg = false, set = new Set();
        if (f[i] === 94) { neg = true; i++; }
        if (f[i] === 93) { set.add(93); i++; }
        while (i < f.length && f[i] !== 93) {
          if (f[i + 1] === 45 && f[i + 2] !== 93 && f[i + 2] !== undefined) { for (let c = f[i]; c <= f[i + 2]; c++) set.add(c); i += 3; }
          else set.add(f[i++]);
        }
        i++;
        const bytes = [];
        for (; bytes.length < maxw;) { const c = next(); if (c < 0) break; if (set.has(c) === neg) { back(c); break; } bytes.push(c); }
        if (!bytes.length) return done(!eofHit);
        if (!supp) { const p = chk(arg()); V(); u8.set(bytes, p); u8[p + bytes.length] = 0; count++; }
        continue;
      }
      // all remaining conversions skip leading whitespace
      const c0 = skipWs();
      if (c0 < 0) return done(false);
      if (cv === "s") {
        const bytes = [];
        for (; bytes.length < maxw;) { const c = next(); if (c < 0) break; if (isSpace(c)) { back(c); break; } bytes.push(c); }
        if (!supp) { const p = chk(arg()); V(); u8.set(bytes, p); u8[p + bytes.length] = 0; count++; }
        continue;
      }
      if ("diuoxXp".includes(cv)) {
        let base = cv === "d" ? 10 : cv === "u" ? 10 : cv === "o" ? 8 : cv === "i" ? 0 : 16;
        let n = 0, neg = false, c = next(); n++;
        if ((c === 43 || c === 45) && n < maxw + 1) { neg = c === 45; c = next(); n++; }
        let val = 0n, nd = 0;
        if (c === 48 && n <= maxw && (base === 0 || base === 16 || base === 8)) {
          nd = 1; c = next(); n++;
          if ((c === 120 || c === 88) && (base === 0 || base === 16) && n <= maxw) { base = 16; nd = 0; c = next(); n++; }
          else if (base === 0) base = 8;
        }
        if (base === 0) base = 10;
        const dv_ = (ch) => (isDig(ch) ? ch - 48 : ch >= 97 && ch <= 102 ? ch - 87 : ch >= 65 && ch <= 70 ? ch - 55 : 99);
        while (c >= 0 && n <= maxw && dv_(c) < base) { val = val * BigInt(base) + BigInt(dv_(c)); nd++; c = next(); n++; }
        back(c);
        if (!nd) return done(!eofHit || c >= 0);
        if (neg) val = -val;
        if (!supp) {
          const p = chk(arg()); V();
          if (len === "hh") dv.setUint8(p, Number(BigInt.asUintN(8, val)));
          else if (len === "h") dv.setUint16(p, Number(BigInt.asUintN(16, val)), true);
          else if (len === "l" || len === "ll" || len === "j") dv.setBigUint64(p, BigInt.asUintN(64, val), true);
          else dv.setUint32(p, Number(BigInt.asUintN(32, val)), true);
          count++;
        }
        continue;
      }
      if ("eEfFgGaA".includes(cv)) {
        let s = "", c = next(), n = 1;
        const take = (pred) => { let got = 0; while (c >= 0 && n <= maxw && pred(c)) { s += String.fromCharCode(c); c = next(); n++; got++; } return got; };
        if (c === 43 || c === 45) { s += String.fromCharCode(c); c = next(); n++; }
        const low = (ch) => ch | 32;
        let val;
        if (low(c) === 105 || low(c) === 110) {                 // inf / nan
          const word = low(c) === 105 ? "infinity" : "nan";
          let k = 0;
          while (c >= 0 && k < word.length && low(c) === word.charCodeAt(k) && n <= maxw) { k++; c = next(); n++; }
          back(c);
          if (!(k === 3 || k === 8 || (word === "nan" && k === 3))) return done(false);
          val = word === "nan" ? NaN : Infinity;
          if (s === "-") val = -val;
        } else {
          let hex = false;
          if (c === 48) { s += "0"; c = next(); n++; if (low(c) === 120) { hex = true; s += "x"; c = next(); n++; } }
          const isD = hex ? (ch) => isDig(ch) || (low(ch) >= 97 && low(ch) <= 102) : isDig;
          let nd = s.endsWith("0") ? 1 : 0;
          nd += take(isD);
          if (c === 46) { s += "."; c = next(); n++; nd += take(isD); }
          if (nd && (hex ? low(c) === 112 : low(c) === 101) && n <= maxw) {
            s += String.fromCharCode(c); c = next(); n++;
            if (c === 43 || c === 45) { s += String.fromCharCode(c); c = next(); n++; }
            take(isDig);
          }
          back(c);
          if (!nd) return done(!eofHit || c >= 0);
          val = hex ? parseHexFloat(s) : Number(s.replace(/[eE][+-]?$/, ""));
        }
        if (!supp) {
          const p = chk(arg()); V();
          if (len === "l" || len === "L") dv.setFloat64(p, val, true); else dv.setFloat32(p, val, true);
          count++;
        }
        continue;
      }
      return done(true);
    }
    return count;
  }
  function parseHexFloat(s) {
    const m = /^([+-]?)0x([0-9a-f]*)\.?([0-9a-f]*)(?:p([+-]?\d+))?$/i.exec(s);
    if (!m) return NaN;
    const v = parseInt((m[2] || "0") + m[3], 16) * Math.pow(2, Number(m[4] || 0) - 4 * m[3].length);
    return m[1] === "-" ? -v : v;
  }
  const stdinRd = { get: getIn, unget: (c) => { pb = c; eofFlag = false; } };
  const fileRd = (id) => ({ get: () => fGet(id), unget: (c) => fUnget(c, id) });
  const strRd = (p) => { let q = p >>> 0; V(); return { get: () => { const c = u8[q]; if (c === 0) return -1; q++; return c; }, unget: () => { q--; } }; };

  /* --------------------------------------------------------------- strtol */
  function strtoi(p, endp, base, signed, bits) {
    const b = cstr(p).slice(); let i = 0;
    while (isSpace(b[i])) i++;
    let neg = false;
    if (b[i] === 43 || b[i] === 45) { neg = b[i] === 45; i++; }
    if (base !== 0 && (base < 2 || base > 36)) { setErrno(EINVAL); if (endp) W32(endp, p); return 0n; }
    const hexp = b[i] === 48 && (b[i + 1] | 32) === 120;
    if ((base === 0 || base === 16) && hexp && /[0-9a-fA-F]/.test(String.fromCharCode(b[i + 2] || 0))) { i += 2; base = 16; }
    else if (base === 0) base = b[i] === 48 ? 8 : 10;
    let v = 0n, nd = 0;
    const B = BigInt(base);
    for (; i < b.length; i++) {
      const ch = b[i];
      const d = isDig(ch) ? ch - 48 : (ch | 32) >= 97 && (ch | 32) <= 122 ? (ch | 32) - 87 : 99;
      if (d >= base) break;
      v = v * B + BigInt(d); nd++;
    }
    if (!nd) { if (endp) W32(endp, p); return 0n; }
    if (endp) W32(endp, (p >>> 0) + i);
    if (neg) v = -v;
    const max = signed ? (1n << BigInt(bits - 1)) - 1n : (1n << BigInt(bits)) - 1n;
    const min = signed ? -(1n << BigInt(bits - 1)) : 0n;
    if (signed) { if (v > max) { setErrno(ERANGE); return max; } if (v < min) { setErrno(ERANGE); return min; } return v; }
    const mag = neg ? -v : v;
    if (mag > max) { setErrno(ERANGE); return max; }
    return BigInt.asUintN(bits, v);
  }
  function strtodImpl(p, endp) {
    const b = cstr(p).slice(); let i = 0;
    while (isSpace(b[i])) i++;
    const st = i; let neg = false;
    if (b[i] === 43 || b[i] === 45) { neg = b[i] === 45; i++; }
    const rest = dec.decode(b.subarray(i, i + 40)).toLowerCase();
    let val, end = i;
    const set = (v, n) => { val = v; end = i + n; };
    if (rest.startsWith("infinity")) set(Infinity, 8);
    else if (rest.startsWith("inf")) set(Infinity, 3);
    else if (rest.startsWith("nan")) { let n = 3; if (rest[3] === "(") { const q = rest.indexOf(")"); if (q > 0) n = q + 1; } set(NaN, n); }
    else {
      const s = dec.decode(b.subarray(i));
      const m = /^0x([0-9a-f]*)(\.[0-9a-f]*)?(p[+-]?\d+)?/i.exec(s);
      if (m && (m[1] || (m[2] && m[2].length > 1))) { set(parseHexFloat("0x" + (m[1] || "0") + (m[2] || "") + (m[3] || "")), m[0].length); }
      else {
        const d = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(s);
        if (d) { val = Number(d[0]); end = i + d[0].length; if (!isFinite(val)) setErrno(ERANGE); else if (val === 0 && /[1-9]/.test(d[1])) setErrno(ERANGE); }
      }
    }
    if (val === undefined) { if (endp) W32(endp, p); return 0; }
    if (endp) W32(endp, (p >>> 0) + end);
    return neg ? -val : val;
  }

  /* ----------------------------------------------------------------- rand */
  const rr = new Int32Array(34); let rIdx = 0;
  function srandom(seed) {
    let w = seed | 0; if (w === 0) w = 1;
    rr[0] = w;
    for (let k = 1; k < 31; k++) {
      const hi = Math.trunc(w / 127773), lo = w % 127773;
      w = 16807 * lo - 2836 * hi; if (w < 0) w += 2147483647;
      rr[k] = w;
    }
    for (let k = 31; k < 34; k++) rr[k] = rr[k - 31];
    rIdx = 34;
    for (let k = 34; k < 344; k++) { rr[k % 34] = (rr[(k - 31) % 34] + rr[(k - 3) % 34]) | 0; rIdx = k + 1; }
  }
  function random() {
    const k = rIdx++;
    const v = (rr[(k - 31) % 34] + rr[(k - 3) % 34]) | 0;
    rr[k % 34] = v;
    if (rIdx > 1 << 30) rIdx = 344 + (rIdx % 34);
    return v >>> 1;
  }
  srandom(1);

  /* ----------------------------------------------------------------- math */
  const bigOf = (x) => { const r = x; if (!Number.isFinite(r) || Math.abs(r) >= 2 ** 63) return -(1n << 63n); return BigInt(r); };
  const cround = (x) => { if (!Number.isFinite(x)) return x; const r = Math.trunc(x); return Math.abs(x - r) >= 0.5 ? r + Math.sign(x) : r; };
  const rint = (x) => {
    if (!Number.isFinite(x) || Math.abs(x) >= 2 ** 52) return x;
    const f = Math.floor(x), d = x - f;
    const r = d < 0.5 ? f : d > 0.5 ? f + 1 : (f % 2 === 0 ? f : f + 1);
    return r === 0 && (x < 0 || Object.is(x, -0)) ? -0 : r;
  };
  const scalbn = (x, e) => {
    e = Math.max(-5000, Math.min(5000, e));
    while (e > 1000) { x *= 2 ** 1000; e -= 1000; }
    while (e < -1000) { x *= 2 ** -1000; e += 1000; }
    return x * 2 ** e;
  };
  const erfSeries = (x) => { let sum = x, term = x; const x2 = x * x; for (let n = 1; n < 200; n++) { term *= 2 * x2 / (2 * n + 1); sum += term; if (term < sum * 1e-17) break; } return 2 / Math.sqrt(Math.PI) * Math.exp(-x2) * sum; };
  const erfcCF = (x) => { let t = x; for (let k = 80; k >= 1; k--) t = x + (k / 2) / t; return Math.exp(-x * x) / Math.sqrt(Math.PI) / t; };
  const erf = (x) => (x < 0 ? -erf(-x) : x < 5 ? erfSeries(x) : 1);
  const erfc = (x) => (x < 0 ? 2 - erfc(-x) : x < 2 ? 1 - erfSeries(x) : x > 27 ? 0 : erfcCF(x));
  const LG = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  const lgam = (x) => {
    if (x < 0.5) return Math.log(Math.PI / Math.abs(Math.sin(Math.PI * x))) - lgam(1 - x);
    x -= 1; let a = LG[0]; const t = x + 7.5;
    for (let i = 1; i < 9; i++) a += LG[i] / (x + i);
    return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
  };
  const tgam = (x) => {
    if (Number.isInteger(x)) { if (x <= 0) { setErrno(EDOM); return x === 0 ? Infinity : NaN; } if (x <= 171) { let r = 1; for (let i = 2; i < x; i++) r *= i; return r; } return Infinity; }
    if (x < 0.5) return Math.PI / (Math.sin(Math.PI * x) * tgam(1 - x));
    return Math.exp(lgam(x));
  };
  const pow = (x, y) => {
    if (y === 0) return 1;
    if (x === 1) return 1;
    if (x === -1 && !Number.isFinite(y) && !Number.isNaN(y)) return 1;
    const r = Math.pow(x, y);
    if (Number.isNaN(r) && !Number.isNaN(x) && !Number.isNaN(y)) { setErrno(EDOM); return NEG_NAN; }
    if (!Number.isFinite(r) && Number.isFinite(x) && Number.isFinite(y)) setErrno(ERANGE);
    return r;
  };
  const dom = (x, f, ok) => { if (Number.isNaN(x)) return x; if (!ok(x)) { setErrno(EDOM); return NEG_NAN; } return f(x); };
  const unary = {
    fabs: Math.abs, ceil: Math.ceil, floor: Math.floor, trunc: Math.trunc, round: cround, rint, nearbyint: rint,
    sqrt: (x) => dom(x, Math.sqrt, (v) => v >= 0), cbrt: Math.cbrt, exp: (x) => { const r = Math.exp(x); if (!Number.isFinite(r) && Number.isFinite(x)) setErrno(ERANGE); return r; },
    exp2: (x) => Math.pow(2, x), expm1: Math.expm1,
    log: (x) => { if (x === 0) { setErrno(ERANGE); return -Infinity; } return dom(x, Math.log, (v) => v >= 0); },
    log2: (x) => { if (x === 0) { setErrno(ERANGE); return -Infinity; } return dom(x, Math.log2, (v) => v >= 0); },
    log10: (x) => { if (x === 0) { setErrno(ERANGE); return -Infinity; } return dom(x, Math.log10, (v) => v >= 0); },
    log1p: (x) => { if (x === -1) { setErrno(ERANGE); return -Infinity; } return dom(x, Math.log1p, (v) => v >= -1); },
    sin: Math.sin, cos: Math.cos, tan: Math.tan,
    asin: (x) => dom(x, Math.asin, (v) => v >= -1 && v <= 1), acos: (x) => dom(x, Math.acos, (v) => v >= -1 && v <= 1), atan: Math.atan,
    sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh, asinh: Math.asinh, acosh: (x) => dom(x, Math.acosh, (v) => v >= 1), atanh: (x) => dom(x, Math.atanh, (v) => v >= -1 && v <= 1),
    erf, erfc, tgamma: tgam, lgamma: lgam,
  };
  const binary = {
    pow, atan2: Math.atan2, fmod: (x, y) => { if (y === 0 || !Number.isFinite(x)) { if (!Number.isNaN(x) && !Number.isNaN(y)) setErrno(EDOM); return NEG_NAN; } return x % y; },
    hypot: Math.hypot, copysign: (x, y) => { const ny = y < 0 || Object.is(y, -0); return ny ? -Math.abs(x) : Math.abs(x); },
    fmax: (a, b) => (Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.max(a, b)), fmin: (a, b) => (Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.min(a, b)),
    fdim: (a, b) => (a > b ? a - b : 0), remainder: (x, y) => x - rint(x / y) * y,
  };

  /* ------------------------------------------------------------------ time */
  let tmBuf = 0;
  const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const MONS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const getTm = (p) => { const g = (k) => R32(p + 4 * k); return { sec: g(0), min: g(1), hour: g(2), mday: g(3), mon: g(4), year: g(5), wday: g(6), yday: g(7), isdst: g(8) }; };
  function fillTm(p, d, utc) {
    const g = utc ? { s: d.getUTCSeconds(), mi: d.getUTCMinutes(), h: d.getUTCHours(), md: d.getUTCDate(), mo: d.getUTCMonth(), y: d.getUTCFullYear(), wd: d.getUTCDay() }
      : { s: d.getSeconds(), mi: d.getMinutes(), h: d.getHours(), md: d.getDate(), mo: d.getMonth(), y: d.getFullYear(), wd: d.getDay() };
    const yd = Math.round((Date.UTC(g.y, g.mo, g.md) - Date.UTC(g.y, 0, 1)) / 86400000);
    let dst = 0;
    if (!utc) { const j = new Date(g.y, 0, 1).getTimezoneOffset(), l = new Date(g.y, 6, 1).getTimezoneOffset(); dst = j !== l && d.getTimezoneOffset() < Math.max(j, l) ? 1 : 0; }
    [g.s, g.mi, g.h, g.md, g.mo, g.y - 1900, g.wd, yd, dst].forEach((v, k) => W32(p + 4 * k, v));
    return p;
  }
  const tmStatic = () => { if (!tmBuf) tmBuf = malloc(64); return tmBuf; };
  const p2 = (n) => String(n).padStart(2, "0");
  function strftime(fmt, t) {
    const d = new Date(t.year + 1900, t.mon, t.mday, t.hour, t.min, t.sec);
    const yearDay = t.yday, h12 = t.hour % 12 || 12;
    const wk = (first) => Math.floor((yearDay + 7 - ((t.wday - first + 7) % 7)) / 7);
    const tzo = -d.getTimezoneOffset();
    let r = "";
    for (let i = 0; i < fmt.length; i++) {
      if (fmt[i] !== "%") { r += fmt[i]; continue; }
      let c = fmt[++i];
      if (c === "E" || c === "O" || c === "-" || c === "_") c = fmt[++i];
      switch (c) {
        case "a": r += DAYS[t.wday].slice(0, 3); break; case "A": r += DAYS[t.wday]; break;
        case "b": case "h": r += MONS[t.mon].slice(0, 3); break; case "B": r += MONS[t.mon]; break;
        case "c": r += strftime("%a %b %e %H:%M:%S %Y", t); break;
        case "C": r += p2(Math.floor((t.year + 1900) / 100)); break;
        case "d": r += p2(t.mday); break; case "D": r += strftime("%m/%d/%y", t); break;
        case "e": r += String(t.mday).padStart(2, " "); break; case "F": r += strftime("%Y-%m-%d", t); break;
        case "H": r += p2(t.hour); break; case "I": r += p2(h12); break;
        case "j": r += String(yearDay + 1).padStart(3, "0"); break;
        case "m": r += p2(t.mon + 1); break; case "M": r += p2(t.min); break; case "n": r += "\n"; break;
        case "p": r += t.hour < 12 ? "AM" : "PM"; break; case "r": r += strftime("%I:%M:%S %p", t); break;
        case "R": r += strftime("%H:%M", t); break; case "S": r += p2(t.sec); break; case "t": r += "\t"; break;
        case "T": r += strftime("%H:%M:%S", t); break; case "u": r += t.wday || 7; break; case "U": r += p2(wk(0)); break;
        case "w": r += t.wday; break; case "W": r += p2(wk(1)); break; case "x": r += strftime("%m/%d/%y", t); break;
        case "X": r += strftime("%H:%M:%S", t); break; case "y": r += p2((t.year + 1900) % 100); break; case "Y": r += t.year + 1900; break;
        case "z": r += (tzo < 0 ? "-" : "+") + p2(Math.floor(Math.abs(tzo) / 60)) + p2(Math.abs(tzo) % 60); break;
        case "Z": r += (/\(([^)]+)\)/.exec(d.toString()) || [0, "UTC"])[1].split(" ").map((w) => w[0]).join("").replace(/^(.{4,}).*/, "$1") || "UTC"; break;
        case "%": r += "%"; break; default: r += "%" + c;
      }
    }
    return r;
  }

  /* ------------------------------------------------------------ misc state */
  const atexitList = []; let tokSave = 0; let sigHandlers = {}; const interned = new Map(); const strerrPtrs = new Map();
  const intern = (s) => { let p = interned.get(s); if (!p) { const b = enc.encode(s); p = malloc(b.length + 1); V(); putStr(p, b); interned.set(s, p); } return p; };
  const runAtExit = () => {
    while (atexitList.length) { const idx = atexitList.pop(); table.get(idx)(); }
    files.clear();
  };
  const ctype = (fn) => (c) => (c >= 0 && c < 256 ? (fn(c) ? 1 : 0) : 0);
  const putOut = (fd, s) => out(fd, s);

  const env = {
    __errno_location: () => errnoPtr,
    __assert_fail: (e, f, l, fn) => { text(2, `a.out: ${jsStr(f)}:${l}: ${jsStr(fn)}: Assertion \`${jsStr(e)}' failed.\n`); throw new AbortSignal(6); },
    setlocale: () => intern("C"),
    signal: (s, h) => { const old = sigHandlers[s] || 0; sigHandlers[s] = h; return old; },
    raise: (s) => { if (s === 6) throw new AbortSignal(6); return 0; },

    /* stdio */
    printf: (f, va) => { const o = format(f, va); out(1, o); return o.length; },
    fprintf: (fp, f, va) => { const o = format(f, va); return fPut(fp, Uint8Array.from(o)) < 0 ? -1 : o.length; },
    sprintf: (b, f, va) => { const o = format(f, va); putStr(b, Uint8Array.from(o)); return o.length; },
    snprintf: (b, n, f, va) => { const o = format(f, va); n >>>= 0; if (n > 0) { const k = Math.min(o.length, n - 1); putStr(b, Uint8Array.from(o.slice(0, k))); } return o.length; },
    vprintf: (f, va) => env.printf(f, va), vfprintf: (fp, f, va) => env.fprintf(fp, f, va),
    vsprintf: (b, f, va) => env.sprintf(b, f, va), vsnprintf: (b, n, f, va) => env.snprintf(b, n, f, va),
    scanf: (f, va) => scanf(stdinRd, f, va), fscanf: (fp, f, va) => scanf((fp >>> 0) === 1 ? stdinRd : fileRd(fp), f, va), sscanf: (s, f, va) => scanf(strRd(s), f, va),
    vscanf: (f, va) => scanf(stdinRd, f, va), vfscanf: (fp, f, va) => env.fscanf(fp, f, va), vsscanf: (s, f, va) => env.sscanf(s, f, va),
    getchar: () => getIn(), getchar_unlocked: () => getIn(),
    putchar: (c) => { out(1, [c & 255]); return c & 255; }, putchar_unlocked: (c) => env.putchar(c),
    getc: (fp) => fGet(fp), fgetc: (fp) => fGet(fp), getc_unlocked: (fp) => fGet(fp),
    putc: (c, fp) => (fPut(fp, [c & 255]) < 0 ? -1 : c & 255), fputc: (c, fp) => env.putc(c, fp), putc_unlocked: (c, fp) => env.putc(c, fp),
    ungetc: (c, fp) => fUnget(c, fp),
    puts: (s) => { const b = cstr(s); const o = new Uint8Array(b.length + 1); o.set(b); o[b.length] = 10; out(1, o); return 1; },
    fputs: (s, fp) => (fPut(fp, cstr(s).slice()) < 0 ? -1 : 1),
    fgets: (b, n, fp) => {
      let i = 0; const bytes = [];
      while (i < n - 1) { const c = fGet(fp); if (c < 0) break; bytes.push(c); i++; if (c === 10) break; }
      if (!i) return 0;
      V(); putStr(b, Uint8Array.from(bytes)); return b;
    },
    gets: (b) => { const bytes = []; for (; ;) { const c = getIn(); if (c < 0 || c === 10) { if (c < 0 && !bytes.length) return 0; break; } bytes.push(c); } putStr(b, Uint8Array.from(bytes)); return b; },
    getdelim: (lp, np, delim, fp) => {
      const bytes = [];
      for (; ;) { const c = fGet(fp); if (c < 0) break; bytes.push(c); if (c === delim) break; }
      if (!bytes.length) return -1;
      let p = R32(lp) >>> 0, cap = R32(np) >>> 0;
      if (!p || cap < bytes.length + 1) { p = realloc(p, bytes.length + 1); cap = bytes.length + 1; W32(lp, p); W32(np, cap); }
      putStr(p, Uint8Array.from(bytes)); return bytes.length;
    },
    getline: (lp, np, fp) => env.getdelim(lp, np, 10, fp),
    fopen, freopen: (pp, mp, fp) => { env.fclose(fp); return fopen(pp, mp); },
    tmpfile: () => { const n = intern("/tmp/tmpfile" + nextId); return fopen(n, intern("w+")); },
    tmpnam: (s) => { const p = s || intern("/tmp/tmp" + nextId); if (s) putStr(s, enc.encode("/tmp/tmp" + nextId)); return p; },
    fclose: (fp) => (files.delete(fp >>> 0) ? 0 : -1),
    fread: (p, sz, n, fp) => {
      sz >>>= 0; n >>>= 0; if (!sz || !n) return 0;
      let got = 0; V(); let q = p >>> 0;
      for (; got < n; got++) { let k = 0; for (; k < sz; k++) { const c = fGet(fp); if (c < 0) break; V(); u8[q++] = c; } if (k < sz) break; }
      return got;
    },
    fwrite: (p, sz, n, fp) => { sz >>>= 0; n >>>= 0; V(); const b = u8.slice(p >>> 0, (p >>> 0) + sz * n); return fPut(fp, b) < 0 ? 0 : n; },
    fseek: (fp, off, wh) => { const f = fileOf(fp); if (!f) return -1; const o = Number(off); const np = wh === 0 ? o : wh === 1 ? f.pos + o : f.node.len + o; if (np < 0) { setErrno(EINVAL); return -1; } f.pos = np; f.eof = false; f.pb = []; return 0; },
    ftell: (fp) => { const f = fileOf(fp); return f ? BigInt(f.pos - f.pb.length) : -1n; },
    rewind: (fp) => { const f = fileOf(fp); if (f) { f.pos = 0; f.eof = false; f.pb = []; } },
    fgetpos: (fp, pp) => { const f = fileOf(fp); if (!f) return -1; W64(pp, f.pos); return 0; },
    fsetpos: (fp, pp) => { const f = fileOf(fp); if (!f) return -1; V(); f.pos = Number(dv.getBigInt64(pp >>> 0, true)); return 0; },
    fflush: (fp) => { if ((fp >>> 0) === 1) { host.discardInput(); pb = -1; } return 0; },
    feof: (fp) => ((fp >>> 0) === 1 ? (eofFlag ? 1 : 0) : (fileOf(fp)?.eof ? 1 : 0)),
    ferror: () => 0,
    clearerr: (fp) => { if ((fp >>> 0) === 1) eofFlag = false; else { const f = fileOf(fp); if (f) f.eof = false; } },
    fileno: (fp) => (fp >>> 0) - 1 < 3 ? (fp >>> 0) - 1 : 3 + ((fp >>> 0) - 100),
    remove: (pp) => { const n = jsStr(pp); if (fs.delete(n)) return 0; setErrno(ENOENT); return -1; },
    rename: (a, b) => { const x = jsStr(a), y = jsStr(b); const n = fs.get(x); if (!n) { setErrno(ENOENT); return -1; } fs.set(y, n); fs.delete(x); return 0; },
    perror: (s) => { const m = ERRTXT[R32(errnoPtr)] ?? "Unknown error " + R32(errnoPtr); const pre = s && chk(s) && slen(s) ? jsStr(s) + ": " : ""; text(2, pre + m + "\n"); },
    setbuf: () => { }, setvbuf: () => 0,

    /* stdlib */
    malloc, free, realloc,
    calloc: (n, s) => { n >>>= 0; s >>>= 0; if (n * s > 0x7fffff00) { setErrno(ENOMEM); return 0; } const p = malloc(n * s); if (p) { V(); u8.fill(0, p, p + n * s); } return p; },
    aligned_alloc: (a, n) => malloc(n),
    atoi: (s) => Number(BigInt.asIntN(32, strtoi(s, 0, 10, true, 64))), atol: (s) => strtoi(s, 0, 10, true, 64), atoll: (s) => strtoi(s, 0, 10, true, 64),
    atof: (s) => strtodImpl(s, 0),
    strtol: (s, e, b) => strtoi(s, e, b, true, 64), strtoll: (s, e, b) => strtoi(s, e, b, true, 64),
    strtoul: (s, e, b) => strtoi(s, e, b, false, 64), strtoull: (s, e, b) => strtoi(s, e, b, false, 64),
    strtod: strtodImpl, strtof: (s, e) => Math.fround(strtodImpl(s, e)), strtold: strtodImpl,
    rand: () => random(), srand: (s) => srandom(s), random: () => BigInt(random()), srandom: (s) => srandom(s),
    rand_r: (p) => { let x = R32(p) >>> 0; const nx = () => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return x; }; let r = (nx() >>> 16) & 0x7ff; r = (r << 10) | ((nx() >>> 16) & 0x3ff); r = (r << 10) | ((nx() >>> 16) & 0x3ff); W32(p, x); return r; },
    abs: (x) => Math.abs(x) | 0, labs: (x) => (x < 0n ? -x : x), llabs: (x) => (x < 0n ? -x : x),
    div: (r, a, b) => { W32(r, Math.trunc(a / b)); W32(r + 4, a % b); },
    ldiv: (r, a, b) => { W64(r, a / b); W64(r + 8, a % b); }, lldiv: (r, a, b) => { W64(r, a / b); W64(r + 8, a % b); },
    exit: (c) => { runAtExit(); throw new ExitSignal(c); }, _Exit: (c) => { throw new ExitSignal(c); },
    abort: () => { throw new AbortSignal(6); },
    atexit: (f) => { if (atexitList.length >= 32) return -1; atexitList.push(f); return 0; },
    system: (cp) => {
      if (!cp) return 1;
      const c = jsStr(cp).trim();
      if (c === "clear" || c === "cls") { text(1, "\x1b[2J\x1b[H"); return 0; }
      if (c === "pause") { text(1, "Press any key to continue . . . "); host.readKey(false); text(1, "\n"); return 0; }
      if (/^(color|title)\b/.test(c)) return 0;
      text(2, `sh: 1: ${c}: not found\n`); return 32512;
    },
    getenv: (n) => { const k = jsStr(n); const v = { HOME: "/home/user", USER: "user", LANG: "C" }[k]; return v ? intern(v) : 0; },
    qsort: (base, n, size, cmp) => {
      base >>>= 0; n >>>= 0; size >>>= 0; if (n < 2) return;
      const fn = table.get(cmp), idx = Array.from({ length: n }, (_, i) => i);
      idx.sort((a, b) => fn(base + a * size, base + b * size) | 0 || a - b);
      V(); const tmp = u8.slice(base, base + n * size);
      for (let i = 0; i < n; i++) u8.set(tmp.subarray(idx[i] * size, idx[i] * size + size), base + i * size);
    },
    bsearch: (key, base, n, size, cmp) => {
      const fn = table.get(cmp); let l = 0, u = n >>> 0; base >>>= 0; size >>>= 0;
      while (l < u) { const i = (l + u) >>> 1, p = base + i * size, r = fn(key, p) | 0; if (r < 0) u = i; else if (r > 0) l = i + 1; else return p; }
      return 0;
    },
    itoa: (v, b, base) => { const neg = base === 10 && v < 0; const s = (neg ? "-" : "") + (neg ? -v : v >>> 0).toString(base); putStr(b, enc.encode(s)); return b; },

    /* string */
    memcpy: (d, s, n) => { V(); d >>>= 0; s >>>= 0; n >>>= 0; if (n) { if (d < 4096 || s < 4096) segv(); u8.copyWithin(d, s, s + n); } return d; },
    memmove: (d, s, n) => env.memcpy(d, s, n),
    memset: (d, c, n) => { V(); d >>>= 0; n >>>= 0; if (n) { if (d < 4096) segv(); u8.fill(c & 255, d, d + n); } return d; },
    memcmp: (a, b, n) => { V(); a >>>= 0; b >>>= 0; for (let i = 0; i < (n >>> 0); i++) { const d = u8[a + i] - u8[b + i]; if (d) return d; } return 0; },
    memchr: (p, c, n) => { V(); p >>>= 0; for (let i = 0; i < (n >>> 0); i++) if (u8[p + i] === (c & 255)) return p + i; return 0; },
    strlen: (s) => slen(s), strnlen: (s, n) => { V(); s = chk(s); let i = 0; while (i < (n >>> 0) && u8[s + i]) i++; return i; },
    strcpy: (d, s) => { putStr(d, cstr(s).slice()); return d; },
    strncpy: (d, s, n) => { const b = cstr(s); n >>>= 0; V(); d >>>= 0; for (let i = 0; i < n; i++) u8[d + i] = i < b.length ? b[i] : 0; return d; },
    strcat: (d, s) => { const l = slen(d); putStr((d >>> 0) + l, cstr(s).slice()); return d; },
    strncat: (d, s, n) => { const l = slen(d); const b = cstr(s).slice(0, n >>> 0); putStr((d >>> 0) + l, b); return d; },
    strcmp: (a, b) => { const x = cstr(a), y = cstr(b); const n = Math.min(x.length, y.length); for (let i = 0; i < n; i++) if (x[i] !== y[i]) return x[i] - y[i]; return (x[n] || 0) - (y[n] || 0); },
    strncmp: (a, b, m) => { const x = cstr(a), y = cstr(b); m >>>= 0; for (let i = 0; i < m; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; if (!x[i]) return 0; } return 0; },
    strcoll: (a, b) => env.strcmp(a, b),
    strcasecmp: (a, b) => { const x = cstr(a), y = cstr(b); const lo = (c) => (c >= 65 && c <= 90 ? c + 32 : c); for (let i = 0; ; i++) { const d = lo(x[i] || 0) - lo(y[i] || 0); if (d || !x[i]) return d; } },
    strncasecmp: (a, b, m) => { const x = cstr(a), y = cstr(b); const lo = (c) => (c >= 65 && c <= 90 ? c + 32 : c); for (let i = 0; i < (m >>> 0); i++) { const d = lo(x[i] || 0) - lo(y[i] || 0); if (d) return d; if (!x[i]) return 0; } return 0; },
    strchr: (s, c) => { const b = cstr(s); c &= 255; const i = c === 0 ? b.length : b.indexOf(c); return i < 0 ? 0 : (s >>> 0) + i; },
    strrchr: (s, c) => { const b = cstr(s); c &= 255; const i = c === 0 ? b.length : b.lastIndexOf(c); return i < 0 ? 0 : (s >>> 0) + i; },
    strstr: (h, n) => { const a = cstr(h), b = cstr(n); if (!b.length) return h; outer: for (let i = 0; i + b.length <= a.length; i++) { for (let j = 0; j < b.length; j++) if (a[i + j] !== b[j]) continue outer; return (h >>> 0) + i; } return 0; },
    strspn: (s, a) => { const x = cstr(s), set = new Set(cstr(a)); let i = 0; while (i < x.length && set.has(x[i])) i++; return i; },
    strcspn: (s, a) => { const x = cstr(s), set = new Set(cstr(a)); let i = 0; while (i < x.length && !set.has(x[i])) i++; return i; },
    strpbrk: (s, a) => { const x = cstr(s), set = new Set(cstr(a)); for (let i = 0; i < x.length; i++) if (set.has(x[i])) return (s >>> 0) + i; return 0; },
    strtok: (s, d) => {
      let p = s ? s >>> 0 : tokSave; if (!p) return 0;
      const set = new Set(cstr(d)); V();
      while (u8[p] && set.has(u8[p])) p++;
      if (!u8[p]) { tokSave = 0; return 0; }
      const st = p; while (u8[p] && !set.has(u8[p])) p++;
      if (u8[p]) { u8[p] = 0; tokSave = p + 1; } else tokSave = 0;
      return st;
    },
    strtok_r: (s, d, sp) => {
      let p = s ? s >>> 0 : R32(sp) >>> 0; if (!p) return 0;
      const set = new Set(cstr(d)); V();
      while (u8[p] && set.has(u8[p])) p++;
      if (!u8[p]) { W32(sp, 0); return 0; }
      const st = p; while (u8[p] && !set.has(u8[p])) p++;
      if (u8[p]) { u8[p] = 0; W32(sp, p + 1); } else W32(sp, 0);
      return st;
    },
    strerror: (e) => { let p = strerrPtrs.get(e); if (!p) strerrPtrs.set(e, p = intern(ERRTXT[e] ?? "Unknown error " + e)); return p; },
    strdup: (s) => { const b = cstr(s).slice(); const p = malloc(b.length + 1); putStr(p, b); return p; },
    strndup: (s, n) => { const b = cstr(s).slice(0, n >>> 0); const p = malloc(b.length + 1); putStr(p, b); return p; },
    bzero: (d, n) => { V(); d >>>= 0; u8.fill(0, d, d + (n >>> 0)); },
    strlwr: (s) => { const b = cstr(s); for (let i = 0; i < b.length; i++) if (b[i] >= 65 && b[i] <= 90) b[i] += 32; return s; },
    strupr: (s) => { const b = cstr(s); for (let i = 0; i < b.length; i++) if (b[i] >= 97 && b[i] <= 122) b[i] -= 32; return s; },
    strrev: (s) => { cstr(s).reverse(); return s; },
    stricmp: (a, b) => env.strcasecmp(a, b), strnicmp: (a, b, n) => env.strncasecmp(a, b, n),

    /* ctype */
    isalpha: ctype((c) => (c | 32) >= 97 && (c | 32) <= 122), isdigit: ctype(isDig), isalnum: ctype((c) => isDig(c) || ((c | 32) >= 97 && (c | 32) <= 122)),
    isspace: ctype(isSpace), isupper: ctype((c) => c >= 65 && c <= 90), islower: ctype((c) => c >= 97 && c <= 122),
    ispunct: ctype((c) => c > 32 && c < 127 && !isDig(c) && !((c | 32) >= 97 && (c | 32) <= 122)), isprint: ctype((c) => c >= 32 && c < 127),
    isgraph: ctype((c) => c > 32 && c < 127), iscntrl: ctype((c) => c < 32 || c === 127), isxdigit: ctype((c) => isDig(c) || ((c | 32) >= 97 && (c | 32) <= 102)),
    isblank: ctype((c) => c === 32 || c === 9), isascii: (c) => (c >= 0 && c < 128 ? 1 : 0), toascii: (c) => c & 127,
    tolower: (c) => (c >= 65 && c <= 90 ? c + 32 : c), toupper: (c) => (c >= 97 && c <= 122 ? c - 32 : c),

    /* math helpers */
    __isnan: (x) => (Number.isNaN(x) ? 1 : 0), __isinf: (x) => (x === Infinity ? 1 : x === -Infinity ? -1 : 0), __isfinite: (x) => (Number.isFinite(x) ? 1 : 0),
    __isnormal: (x) => (Number.isFinite(x) && Math.abs(x) >= 2.2250738585072014e-308 ? 1 : 0),
    __signbit: (x) => { fb.setFloat64(0, x); return fb.getUint32(0) >>> 31; },
    __fpclassify: (x) => (Number.isNaN(x) ? 0 : !Number.isFinite(x) ? 1 : x === 0 ? 2 : Math.abs(x) < 2.2250738585072014e-308 ? 3 : 4),
    isnan: (x) => (Number.isNaN(x) ? 1 : 0),
    lround: (x) => bigOf(cround(x)), llround: (x) => bigOf(cround(x)), lrint: (x) => bigOf(rint(x)), llrint: (x) => bigOf(rint(x)),
    ldexp: scalbn, scalbn,
    frexp: (x, ep) => {
      if (x === 0 || !Number.isFinite(x)) { W32(ep, 0); return x; }
      let e = 0, m = x;
      if (Math.abs(m) < 2.2250738585072014e-308) { m *= 2 ** 54; e = -54; }
      fb.setFloat64(0, m); const hi = fb.getUint32(0); const ex = ((hi >>> 20) & 0x7ff) - 1022;
      fb.setUint32(0, (hi & 0x800fffff) | (1022 << 20)); W32(ep, ex + e); return fb.getFloat64(0);
    },
    modf: (x, ip) => { V(); const t = Number.isFinite(x) ? Math.trunc(x) : x; dv.setFloat64(ip >>> 0, t, true); return Number.isFinite(x) ? x - t : (Number.isNaN(x) ? x : (x < 0 ? -0 : 0)); },
    fma: (a, b, c) => a * b + c, nan: () => NaN,

    /* time */
    time: (p) => { const t = BigInt(Math.floor(host.now() / 1000)); if (p >>> 0) W64(p, t); return t; },
    clock: () => BigInt(Math.floor(host.perfNow() * 1000)),
    difftime: (a, b) => Number(a - b),
    localtime: (pp) => { V(); return fillTm(tmStatic(), new Date(Number(dv.getBigInt64(pp >>> 0, true)) * 1000), false); },
    gmtime: (pp) => { V(); return fillTm(tmStatic(), new Date(Number(dv.getBigInt64(pp >>> 0, true)) * 1000), true); },
    localtime_r: (pp, o) => { V(); return fillTm(o >>> 0, new Date(Number(dv.getBigInt64(pp >>> 0, true)) * 1000), false); },
    gmtime_r: (pp, o) => { V(); return fillTm(o >>> 0, new Date(Number(dv.getBigInt64(pp >>> 0, true)) * 1000), true); },
    mktime: (p) => { const t = getTm(p); const d = new Date(t.year + 1900, t.mon, t.mday, t.hour, t.min, t.sec); fillTm(p, d, false); return BigInt(Math.floor(d.getTime() / 1000)); },
    asctime: (p) => { const s = strftime("%a %b %e %H:%M:%S %Y\n", getTm(p)); return intern(s.replace(/^(\w+ \w+) (\d) /, "$1  $2 ")); },
    ctime: (pp) => { V(); const d = new Date(Number(dv.getBigInt64(pp >>> 0, true)) * 1000); const tm = tmStatic(); fillTm(tm, d, false); return env.asctime(tm); },
    strftime: (s, max, f, tp) => { const r = enc.encode(strftime(jsStr(f), getTm(tp))); max >>>= 0; if (r.length + 1 > max) return 0; putStr(s, r); return r.length; },
    clock_gettime: (clk, tp) => { const ms = clk === 1 || clk === 2 ? host.perfNow() : host.now(); W64(tp, BigInt(Math.floor(ms / 1000))); W64(tp + 8, BigInt(Math.floor((ms % 1000) * 1e6))); return 0; },
    nanosleep: (rq) => { V(); host.sleep(Number(dv.getBigInt64(rq >>> 0, true)) * 1000 + Number(dv.getBigInt64((rq >>> 0) + 8, true)) / 1e6); return 0; },
    gettimeofday: (tv) => { const ms = host.now(); if (tv >>> 0) { W64(tv, BigInt(Math.floor(ms / 1000))); W64(tv + 8, BigInt(Math.floor((ms % 1000) * 1000))); } return 0; },
    sleep: (s) => { host.sleep((s >>> 0) * 1000); return 0; }, usleep: (u) => { host.sleep((u >>> 0) / 1000); return 0; },
    getpid: () => 4242, isatty: (fd) => (fd >= 0 && fd <= 2 ? 1 : 0),

    /* conio */
    getch: () => host.readKey(false), getche: () => host.readKey(true), kbhit: () => (host.keyAvailable() ? 1 : 0),
    putch: (c) => env.putchar(c), clrscr: () => { text(1, "\x1b[2J\x1b[H"); }, gotoxy: (x, y) => { text(1, `\x1b[${y};${x}H`); }, delay: (ms) => { host.sleep(ms >>> 0); },
  };
  for (const [n, f] of Object.entries(unary)) { env[n] = f; env[n + "f"] = (x) => Math.fround(f(x)); env[n + "l"] = f; }
  for (const [n, f] of Object.entries(binary)) { env[n] = f; env[n + "f"] = (x, y) => Math.fround(f(x, y)); env[n + "l"] = f; }
  env.ldexpf = (x, e) => Math.fround(scalbn(x, e)); env.frexpf = env.frexp;
  env.modff = (x, ip) => { V(); const t = Number.isFinite(x) ? Math.trunc(x) : x; dv.setFloat32(ip >>> 0, t, true); return Number.isFinite(x) ? Math.fround(x - t) : 0; };
  env.fabsf = (x) => Math.abs(x);

  return {
    env,
    attach({ memory, table: t, heapBase: hb }) {
      mem = memory; table = t; heapBase = (hb + 15) & ~15; V();
      limit = mem.buffer.byteLength; top = heapBase + 8; top = (top + 15) & ~15; top += 8;
      errnoPtr = malloc(16);
    },
    runAtExit,
  };
}

export const HOST_SYMBOLS = (() => {
  // the list of names is derived from a dry instance so it never drifts from `env`
  const dummy = createLibc({ write() { }, readByte: () => -1, readKey: () => -1, keyAvailable: () => false, discardInput() { }, sleep() { }, now: () => 0, perfNow: () => 0 });
  return Object.keys(dummy.env).sort();
})();
