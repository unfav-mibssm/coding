/* c-worker.js — compiles and runs the C program off the main thread.
   Input comes from the page through a SharedArrayBuffer ring; the worker really BLOCKS
   (Atomics.wait) inside scanf/getchar/fgets until the user types something. */
import { compileC, formatDiagnostics } from "./c-engine/compile.js";
import { createLibc, HOST_SYMBOLS, ExitSignal, AbortSignal } from "./c-engine/libc.js";

const IN_SIZE = 65536, OUT_SIZE = 262144;
// control word indices
const IN_HEAD = 0, IN_TAIL = 1, EOF = 2, RAW = 3, OUT_HEAD = 4, OUT_TAIL = 5, WAITING = 6, SIG = 8, SLEEP = 9;

self.onmessage = (ev) => {
  const m = ev.data;
  if (m.type === "run") run(m.source, m.sab);
};

function run(source, sab) {
  const ctl = new Int32Array(sab, 0, 16);
  const inData = new Uint8Array(sab, 64, IN_SIZE);
  const outData = new Uint8Array(sab, 64 + IN_SIZE, OUT_SIZE);
  const t0 = performance.now();

  const r = compileC(source, { hostSymbols: new Set(HOST_SYMBOLS) });
  const text = formatDiagnostics(r.diagnostics);
  if (!r.ok) { self.postMessage({ type: "compile", ok: false, text, diagnostics: r.diagnostics }); return; }
  self.postMessage({ type: "compile", ok: true, text, diagnostics: r.diagnostics, ms: Math.round(performance.now() - t0) });

  function waitSig(sig, timeout) { Atomics.wait(ctl, SIG, sig, timeout); }
  function pop() {
    for (;;) {
      const sig = Atomics.load(ctl, SIG);
      const h = Atomics.load(ctl, IN_HEAD), t = ctl[IN_TAIL];
      if (h !== t) { const c = inData[t & (IN_SIZE - 1)]; Atomics.store(ctl, IN_TAIL, (t + 1) | 0); return c; }
      if (Atomics.load(ctl, EOF)) { Atomics.store(ctl, EOF, 0); return -1; }
      Atomics.store(ctl, WAITING, 1);
      waitSig(sig, 1000);
      Atomics.store(ctl, WAITING, 0);
    }
  }
  const startRun = performance.now();
  const host = {
    write(fd, bytes) {
      for (let off = 0; off < bytes.length;) {
        const n = Math.min(8192, bytes.length - off), need = n + 3;
        for (;;) {
          const tail = Atomics.load(ctl, OUT_TAIL), head = ctl[OUT_HEAD];
          if (OUT_SIZE - ((head - tail) >>> 0) >= need) break;
          Atomics.wait(ctl, OUT_TAIL, tail, 20);
        }
        let h = ctl[OUT_HEAD];
        outData[h++ & (OUT_SIZE - 1)] = fd; outData[h++ & (OUT_SIZE - 1)] = n & 255; outData[h++ & (OUT_SIZE - 1)] = n >> 8;
        for (let i = 0; i < n; i++) outData[h++ & (OUT_SIZE - 1)] = bytes[off + i];
        Atomics.store(ctl, OUT_HEAD, h | 0);
        off += n;
      }
    },
    readByte: () => pop(),
    readKey(echo) {
      Atomics.store(ctl, RAW, 1);
      const c = pop();
      Atomics.store(ctl, RAW, 0);
      if (echo && c >= 0) host.write(1, Uint8Array.of(c));
      return c;
    },
    keyAvailable: () => Atomics.load(ctl, IN_HEAD) !== ctl[IN_TAIL],
    discardInput() { Atomics.store(ctl, IN_TAIL, Atomics.load(ctl, IN_HEAD)); },
    sleep(ms) { if (ms > 0) Atomics.wait(ctl, SLEEP, 0, ms); },
    now: () => Date.now(),
    perfNow: () => performance.now() - startRun,
  };

  let result = { type: "exit", code: 0, reason: "exit" };
  const libc = createLibc(host);
  try {
    const inst = new WebAssembly.Instance(new WebAssembly.Module(r.wasm), { env: libc.env });
    libc.attach({ memory: inst.exports.memory, table: inst.exports.__indirect_function_table, heapBase: r.meta.heapBase });
    let argv = 0;
    if (r.meta.mainParams >= 2) {
      const p = libc.env.malloc(16), s = libc.env.malloc(8);
      new Uint8Array(inst.exports.memory.buffer).set([97, 46, 111, 117, 116, 0], s);   // "a.out"
      const dv = new DataView(inst.exports.memory.buffer); dv.setUint32(p, s, true); dv.setUint32(p + 4, 0, true);
      argv = p;
    }
    const code = r.meta.mainParams >= 2 ? inst.exports.main(1, argv) : inst.exports.main();
    libc.runAtExit();
    result.code = code & 255;
  } catch (e) {
    if (e instanceof ExitSignal) result.code = e.code;
    else if (e instanceof AbortSignal) { result.reason = e.signal === 11 ? "segv" : "abort"; result.code = 128 + e.signal; }
    else if (e instanceof WebAssembly.RuntimeError) {
      result.reason = /divide|overflow|remainder/i.test(e.message) ? "fpe" : "segv";
      result.code = result.reason === "fpe" ? 136 : 139;
    } else if (e instanceof RangeError && /call stack/i.test(e.message)) { result.reason = "segv"; result.code = 139; result.note = "stack overflow"; }
    else { result.reason = "internal"; result.code = 1; result.note = String(e && e.message || e); }
  }
  self.postMessage(result);
}
