/* types.js — the C type system used by the compiler (data model: ILP32 pointers, 64-bit long) */

const mkInt = (name, size, u) => ({ k: "int", name, size, align: size, u });
export const VOID = { k: "void", name: "void", size: 1, align: 1 };
export const BOOL = { k: "bool", name: "_Bool", size: 1, align: 1, u: true };
export const CHAR = mkInt("char", 1, false);
export const SCHAR = mkInt("signed char", 1, false);
export const UCHAR = mkInt("unsigned char", 1, true);
export const SHORT = mkInt("short", 2, false);
export const USHORT = mkInt("unsigned short", 2, true);
export const INT = mkInt("int", 4, false);
export const UINT = mkInt("unsigned int", 4, true);
export const LONG = mkInt("long", 8, false);
export const ULONG = mkInt("unsigned long", 8, true);
export const LLONG = mkInt("long long", 8, false);
export const ULLONG = mkInt("unsigned long long", 8, true);
export const FLOAT = { k: "float", name: "float", size: 4, align: 4 };
export const DOUBLE = { k: "double", name: "double", size: 8, align: 8 };
export const LDOUBLE = { k: "double", name: "long double", size: 8, align: 8 };

export const isInt = (t) => t.k === "int" || t.k === "bool";
export const isFlo = (t) => t.k === "float" || t.k === "double";
export const isNum = (t) => isInt(t) || isFlo(t);
export const isPtr = (t) => t.k === "ptr";
export const isArr = (t) => t.k === "array";
export const isFunc = (t) => t.k === "func";
export const isAgg = (t) => t.k === "struct" || t.k === "union";
export const isScalar = (t) => isNum(t) || isPtr(t);
export const isPtrLike = (t) => t.k === "ptr" || t.k === "array" || t.k === "func";

export function ptrTo(base) {
  if (!base._ptr) base._ptr = { k: "ptr", base, size: 4, align: 4 };
  return base._ptr;
}
export function arrayOf(base, len) {
  return { k: "array", base, len, size: len < 0 ? 0 : base.size * len, align: base.align };
}
export function funcOf(ret, params, variadic, proto) {
  return { k: "func", ret, params, variadic: !!variadic, proto: proto !== false, size: 1, align: 1 };
}
/** const-qualified clone (only for simple types; aggregates are shared on purpose). */
export function qualConst(t) {
  if (t.c || t.k === "struct" || t.k === "union" || t.k === "func" || t.k === "void") return t;
  if (!t._const) t._const = { ...t, c: true, _ptr: undefined, _const: undefined };
  if (t.k === "ptr" && !t._const._ptr) t._const._ptr = undefined;
  return t._const;
}
export const unqual = (t) => (t.c ? { ...t, c: false } : t);

/** wasm value type of a C type: "i32" | "i64" | "f32" | "f64" */
export function vt(t) {
  switch (t.k) {
    case "int": return t.size === 8 ? "i64" : "i32";
    case "float": return "f32";
    case "double": return "f64";
    default: return "i32";                // bool, pointers, arrays/structs/functions (addresses)
  }
}

export function typeName(t) {
  switch (t.k) {
    case "ptr": {
      const b = t.base;
      if (b.k === "func") return `${typeName(b.ret)} (*)(${paramList(b)})`;
      if (b.k === "array") return `${typeName(b.base)} (*)[${b.len < 0 ? "" : b.len}]`;
      return typeName(b) + (typeName(b).endsWith("*") ? "*" : " *");
    }
    case "array": return `${typeName(t.base)}[${t.len < 0 ? "" : t.len}]`;
    case "func": return `${typeName(t.ret)} (${paramList(t)})`;
    case "struct": return `struct ${t.tag || "<anonymous>"}`;
    case "union": return `union ${t.tag || "<anonymous>"}`;
    default: return (t.c ? "const " : "") + (t.name || t.k);
  }
}
function paramList(f) {
  if (!f.proto) return "";
  if (!f.params.length) return "void";
  return f.params.map(typeName).join(", ") + (f.variadic ? ", ..." : "");
}

export function sameType(a, b) {
  if (a === b) return true;
  if (a.k !== b.k) return false;
  switch (a.k) {
    case "int": return a.size === b.size && a.u === b.u;
    case "ptr": return sameType(a.base, b.base);
    case "array": return sameType(a.base, b.base) && (a.len === b.len || a.len < 0 || b.len < 0);
    case "func":
      if (!sameType(a.ret, b.ret)) return false;
      if (!a.proto || !b.proto) return true;
      if (a.params.length !== b.params.length || a.variadic !== b.variadic) return false;
      return a.params.every((p, i) => sameType(p, b.params[i]));
    case "struct": case "union": return false;           // aggregate types are compared by identity (a === b above)
    default: return true;
  }
}

/** Signature for WebAssembly: { params:[], results:[] } for a C function type (+ hidden params). */
export function wasmSig(ft) {
  const params = [];
  if (isAgg(ft.ret)) params.push("i32");              // hidden: where to write the returned struct
  for (const p of ft.params) params.push(vt(p));
  if (ft.variadic) params.push("i32");                // hidden: pointer to variadic slots
  const results = ft.ret.k === "void" ? [] : [vt(ft.ret)];
  return { params, results };
}

export const align = (n, a) => Math.ceil(n / a) * a;
