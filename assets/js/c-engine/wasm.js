/* ==========================================================================
   wasm.js — a tiny WebAssembly binary encoder (no dependencies)
   Builds the module the C compiler produces: types, imports, functions,
   one table (function pointers), one memory, globals, exports, data.
   ========================================================================== */

export const I32 = 0x7f, I64 = 0x7e, F32 = 0x7d, F64 = 0x7c;

export function uleb(out, v) {
  v = Number(v) >>> 0 === Number(v) ? Number(v) : Number(v);
  do {
    let b = v % 128;
    v = Math.floor(v / 128);
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
}

export function sleb(out, v) {            // v: Number (32-bit range) or BigInt
  let n = BigInt(v);
  for (;;) {
    const b = Number(n & 0x7fn);
    n >>= 7n;
    if ((n === 0n && !(b & 0x40)) || (n === -1n && (b & 0x40))) { out.push(b); return; }
    out.push(b | 0x80);
  }
}

/** Padded 5-byte unsigned LEB (so a value can be patched in later). */
function ulebPadded(arr, at, v) {
  for (let i = 0; i < 5; i++) {
    let b = v & 0x7f;
    v >>>= 7;
    arr[at + i] = i < 4 ? (b | 0x80) : b;
  }
}

const f32buf = new DataView(new ArrayBuffer(8));
export function f32bytes(out, v) { f32buf.setFloat32(0, v, true); for (let i = 0; i < 4; i++) out.push(f32buf.getUint8(i)); }
export function f64bytes(out, v) { f32buf.setFloat64(0, v, true); for (let i = 0; i < 8; i++) out.push(f32buf.getUint8(i)); }

function str(out, s) {
  const b = new TextEncoder().encode(s);
  uleb(out, b.length);
  for (const x of b) out.push(x);
}

/* ------------------------------------------------------------------------ */
export class ModuleBuilder {
  constructor() {
    this.types = [];          // [{params:[], results:[]}]
    this.typeKey = new Map();
    this.imports = [];        // {name, type}
    this.importIndex = new Map();
    this.funcs = [];          // {type, locals:[types], body:[bytes], fixups:[{at, kind, ref}]}
    this.tableFuncs = [0];    // table slot -> {kind:'import'|'def', ref} (slot 0 = null)
    this.data = null;         // Uint8Array initial memory image (set by compiler)
    this.dataBase = 0;
    this.memPages = 0;
    this.exports = [];
  }

  typeIndex(params, results) {
    const key = params.join(",") + ">" + results.join(",");
    let i = this.typeKey.get(key);
    if (i === undefined) {
      i = this.types.length;
      this.types.push({ params: params.slice(), results: results.slice() });
      this.typeKey.set(key, i);
    }
    return i;
  }

  /** Returns the import ordinal for a host function (created on first use). */
  addImport(name, params, results) {
    let i = this.importIndex.get(name);
    if (i === undefined) {
      i = this.imports.length;
      this.imports.push({ name, type: this.typeIndex(params, results) });
      this.importIndex.set(name, i);
    }
    return i;
  }

  encode() {
    const nImp = this.imports.length;
    const out = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
    const section = (id, body) => { out.push(id); uleb(out, body.length); for (const b of body) out.push(b); };
    const resolve = (kind, ref) => (kind === "import" ? ref : nImp + ref);

    // type
    let b = [];
    uleb(b, this.types.length);
    for (const t of this.types) {
      b.push(0x60);
      uleb(b, t.params.length); for (const p of t.params) b.push(p);
      uleb(b, t.results.length); for (const r of t.results) b.push(r);
    }
    section(1, b);

    // import
    b = [];
    uleb(b, nImp);
    for (const im of this.imports) { str(b, "env"); str(b, im.name); b.push(0x00); uleb(b, im.type); }
    section(2, b);

    // function
    b = [];
    uleb(b, this.funcs.length);
    for (const f of this.funcs) uleb(b, f.type);
    section(3, b);

    // table
    b = [];
    uleb(b, 1); b.push(0x70, 0x00); uleb(b, this.tableFuncs.length);
    section(4, b);

    // memory (initial pages, max 32768 = 2 GiB)
    b = [];
    uleb(b, 1); b.push(0x01); uleb(b, this.memPages); uleb(b, 32768);
    section(5, b);

    // global 0 = stack pointer (mutable i32)
    b = [];
    uleb(b, 1); b.push(I32, 0x01, 0x41); sleb(b, this.stackTop); b.push(0x0b);
    section(6, b);

    // export
    b = [];
    uleb(b, this.exports.length + 2);
    str(b, "memory"); b.push(0x02); uleb(b, 0);
    str(b, "__indirect_function_table"); b.push(0x01); uleb(b, 0);
    for (const e of this.exports) { str(b, e.name); b.push(0x00); uleb(b, resolve(e.kind, e.ref)); }
    section(7, b);

    // element: slot 1.. -> functions (slot 0 stays empty = NULL)
    if (this.tableFuncs.length > 1) {
      b = [];
      uleb(b, 1); b.push(0x00, 0x41); sleb(b, 1); b.push(0x0b);
      uleb(b, this.tableFuncs.length - 1);
      for (let i = 1; i < this.tableFuncs.length; i++) { const t = this.tableFuncs[i]; uleb(b, resolve(t.kind, t.ref)); }
      section(9, b);
    }

    // code
    b = [];
    uleb(b, this.funcs.length);
    for (const f of this.funcs) {
      for (const fx of f.fixups) ulebPadded(f.body, fx.at, resolve(fx.kind, fx.ref));
      const body = [];
      // run-length encode locals
      const groups = [];
      for (const t of f.locals) {
        if (groups.length && groups[groups.length - 1][1] === t) groups[groups.length - 1][0]++;
        else groups.push([1, t]);
      }
      uleb(body, groups.length);
      for (const [n, t] of groups) { uleb(body, n); body.push(t); }
      for (const x of f.body) body.push(x);
      body.push(0x0b);
      uleb(b, body.length);
      for (const x of body) b.push(x);
    }
    section(10, b);

    // data
    if (this.data && this.data.length) {
      b = [];
      uleb(b, 1); b.push(0x00, 0x41); sleb(b, this.dataBase); b.push(0x0b);
      uleb(b, this.data.length);
      for (let i = 0; i < this.data.length; i++) b.push(this.data[i]);
      section(11, b);
    }
    return Uint8Array.from(out);
  }
}

/* Opcodes used by the code generator */
export const OP = {
  unreachable: 0x00, block: 0x02, loop: 0x03, if: 0x04, else: 0x05, end: 0x0b,
  br: 0x0c, br_if: 0x0d, br_table: 0x0e, return: 0x0f, call: 0x10, call_indirect: 0x11,
  drop: 0x1a, select: 0x1b,
  local_get: 0x20, local_set: 0x21, local_tee: 0x22, global_get: 0x23, global_set: 0x24,
  i32_load: 0x28, i64_load: 0x29, f32_load: 0x2a, f64_load: 0x2b,
  i32_load8_s: 0x2c, i32_load8_u: 0x2d, i32_load16_s: 0x2e, i32_load16_u: 0x2f,
  i32_store: 0x36, i64_store: 0x37, f32_store: 0x38, f64_store: 0x39, i32_store8: 0x3a, i32_store16: 0x3b,
  memory_size: 0x3f, memory_grow: 0x40,
  i32_const: 0x41, i64_const: 0x42, f32_const: 0x43, f64_const: 0x44,
  i32_eqz: 0x45, i32_eq: 0x46, i32_ne: 0x47, i32_lt_s: 0x48, i32_lt_u: 0x49, i32_gt_s: 0x4a, i32_gt_u: 0x4b,
  i32_le_s: 0x4c, i32_le_u: 0x4d, i32_ge_s: 0x4e, i32_ge_u: 0x4f,
  i64_eqz: 0x50, i64_eq: 0x51, i64_ne: 0x52, i64_lt_s: 0x53, i64_lt_u: 0x54, i64_gt_s: 0x55, i64_gt_u: 0x56,
  i64_le_s: 0x57, i64_le_u: 0x58, i64_ge_s: 0x59, i64_ge_u: 0x5a,
  f32_eq: 0x5b, f32_ne: 0x5c, f32_lt: 0x5d, f32_gt: 0x5e, f32_le: 0x5f, f32_ge: 0x60,
  f64_eq: 0x61, f64_ne: 0x62, f64_lt: 0x63, f64_gt: 0x64, f64_le: 0x65, f64_ge: 0x66,
  i32_add: 0x6a, i32_sub: 0x6b, i32_mul: 0x6c, i32_div_s: 0x6d, i32_div_u: 0x6e, i32_rem_s: 0x6f, i32_rem_u: 0x70,
  i32_and: 0x71, i32_or: 0x72, i32_xor: 0x73, i32_shl: 0x74, i32_shr_s: 0x75, i32_shr_u: 0x76,
  i64_add: 0x7c, i64_sub: 0x7d, i64_mul: 0x7e, i64_div_s: 0x7f, i64_div_u: 0x80, i64_rem_s: 0x81, i64_rem_u: 0x82,
  i64_and: 0x83, i64_or: 0x84, i64_xor: 0x85, i64_shl: 0x86, i64_shr_s: 0x87, i64_shr_u: 0x88,
  f32_neg: 0x8c, f32_add: 0x92, f32_sub: 0x93, f32_mul: 0x94, f32_div: 0x95,
  f64_neg: 0x9a, f64_add: 0xa0, f64_sub: 0xa1, f64_mul: 0xa2, f64_div: 0xa3,
  i32_wrap_i64: 0xa7, i64_extend_i32_s: 0xac, i64_extend_i32_u: 0xad,
  f32_convert_i32_s: 0xb2, f32_convert_i32_u: 0xb3, f32_convert_i64_s: 0xb4, f32_convert_i64_u: 0xb5, f32_demote_f64: 0xb6,
  f64_convert_i32_s: 0xb7, f64_convert_i32_u: 0xb8, f64_convert_i64_s: 0xb9, f64_convert_i64_u: 0xba, f64_promote_f32: 0xbb,
  i32_extend8_s: 0xc0, i32_extend16_s: 0xc1,
};
