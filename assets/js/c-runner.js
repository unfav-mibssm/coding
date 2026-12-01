/* ==========================================================================
   c-runner.js — Run / Stop / terminal glue for the C page
   The program is compiled and executed inside a Web Worker (c-worker.js). Keyboard input
   travels to the worker through a SharedArrayBuffer, and the worker truly waits for it.
   ========================================================================== */
import { Terminal } from "./terminal.js";

const IN_SIZE = 65536, OUT_SIZE = 262144;
const IN_HEAD = 0, IN_TAIL = 1, EOF = 2, RAW = 3, OUT_HEAD = 4, OUT_TAIL = 5, WAITING = 6, SIG = 8;

export function initRunner({ getSource }) {
  const $ = (id) => document.getElementById(id);
  const runBtn = $("run-btn"), stopBtn = $("stop-btn"), eofBtn = $("eof-btn");
  const pill = $("status-pill"), label = $("status-label"), detail = $("status-detail"), meta = $("status-meta");
  const compilerText = $("compiler-text"), compilerEmpty = $("compiler-empty"), badge = $("compiler-badge");
  const tabOut = $("tab-output"), tabComp = $("tab-compiler"), paneOut = $("pane-output"), paneComp = $("pane-compiler");

  let worker = null, sab = null, ctl = null, inData = null, outData = null;
  let timer = 0, state = "ready", startedAt = 0, hadWaiting = false;

  const term = new Terminal($("terminal"), {
    onInput: (bytes) => pushInput(bytes),
    onEof: () => sendEof(),
    onInterrupt: () => stop(),
  });
  term.writeText("Click Run Code to compile and run your program here.\nWhen it asks for input, type in this terminal and press Enter.\n", false, { fg: 8, bg: -1, b: false, u: false });

  /* ---------------------------------------------------------- status */
  function setStatus(s, text, extra = "") {
    state = s;
    pill.dataset.state = s === "waiting" ? "busy" : s;
    label.textContent = text;
    detail.textContent = extra;
    const live = s === "compiling" || s === "running" || s === "waiting";
    runBtn.disabled = live;
    stopBtn.disabled = !live;
    eofBtn.disabled = !(s === "running" || s === "waiting");
    runBtn.setAttribute("aria-busy", s === "compiling" ? "true" : "false");
  }
  setStatus("ready", "Ready", "");

  function showTab(which) {
    const out = which === "output";
    tabOut.setAttribute("aria-selected", String(out)); tabComp.setAttribute("aria-selected", String(!out));
    tabOut.tabIndex = out ? 0 : -1; tabComp.tabIndex = out ? -1 : 0;
    paneOut.hidden = !out; paneComp.hidden = out;
  }
  tabOut.addEventListener("click", () => showTab("output"));
  tabComp.addEventListener("click", () => showTab("compiler"));

  function setCompiler(text, diagnostics) {
    const errs = diagnostics.filter((d) => d.severity === "error").length, warns = diagnostics.filter((d) => d.severity === "warning").length;
    compilerText.textContent = text; compilerText.hidden = !text; compilerEmpty.hidden = !!text;
    if (errs || warns) { badge.hidden = false; badge.textContent = errs || warns; badge.dataset.tone = errs ? "error" : "warning"; } else badge.hidden = true;
    if (!text) compilerEmpty.textContent = "No warnings or errors.";
  }

  /* ----------------------------------------------------------- input */
  function pushInput(bytes) {
    if (!ctl) return;
    let h = Atomics.load(ctl, IN_HEAD);
    const t = Atomics.load(ctl, IN_TAIL);
    for (const b of bytes) {
      if (((h - t) >>> 0) >= IN_SIZE) break;
      inData[h++ & (IN_SIZE - 1)] = b;
    }
    Atomics.store(ctl, IN_HEAD, h | 0);
    Atomics.add(ctl, SIG, 1); Atomics.notify(ctl, SIG);
  }
  function sendEof() {
    if (!ctl) return;
    Atomics.store(ctl, EOF, 1);
    Atomics.add(ctl, SIG, 1); Atomics.notify(ctl, SIG);
    term.writeText("^D\n", false, { fg: 8, bg: -1, b: false, u: false });
  }
  eofBtn.addEventListener("click", () => { if (term.active) { term.sendEof(); term.focus(); } });

  /* ---------------------------------------------------------- output */
  function drain() {
    if (!ctl) return;
    const M = OUT_SIZE - 1;
    let tail = Atomics.load(ctl, OUT_TAIL);
    const head = Atomics.load(ctl, OUT_HEAD);
    let budget = 1 << 20;
    while (tail !== head && budget > 0) {
      const fd = outData[tail & M], len = outData[(tail + 1) & M] | (outData[(tail + 2) & M] << 8);
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = outData[(tail + 3 + i) & M];
      tail = (tail + 3 + len) | 0;
      term.write(bytes, fd);
      budget -= len + 3;
    }
    Atomics.store(ctl, OUT_TAIL, tail);
    Atomics.notify(ctl, OUT_TAIL);
  }
  function poll() {
    drain();
    if (state === "running" || state === "waiting") {
      const waiting = Atomics.load(ctl, WAITING) === 1;
      term.setRaw(Atomics.load(ctl, RAW) === 1);
      if (waiting && state !== "waiting") { setStatus("waiting", "Waiting for input", "Type in the terminal and press Enter"); term.focus(); }
      else if (!waiting && state === "waiting") setStatus("running", "Running", "");
      meta.textContent = ((performance.now() - startedAt) / 1000).toFixed(1) + " s";
    }
  }

  /* ------------------------------------------------------ run / stop */
  function cleanup() {
    clearInterval(timer); timer = 0;
    if (worker) { worker.terminate(); worker = null; }
    term.setActive(false); term.setRaw(false);
  }
  function isolated() { return typeof SharedArrayBuffer !== "undefined" && window.crossOriginIsolated !== false; }

  function run() {
    if (state === "compiling" || state === "running" || state === "waiting") return;
    term.clear();
    showTab("output");
    if (!isolated()) {
      setStatus("unavailable", "Can't run here", "Browser isolation is off");
      term.writeText(
        "This page is not 'cross-origin isolated', which a live terminal needs.\n" +
        "• If you just opened the site, reload the page once.\n" +
        "• Open it in a normal tab of Chrome, Edge, Firefox or Safari (not a private window or an app's built-in browser).\n" +
        "• The page must be served over https (GitHub Pages does this).\n", true);
      return;
    }
    const source = getSource();
    sab = new SharedArrayBuffer(64 + IN_SIZE + OUT_SIZE);
    ctl = new Int32Array(sab, 0, 16); inData = new Uint8Array(sab, 64, IN_SIZE); outData = new Uint8Array(sab, 64 + IN_SIZE, OUT_SIZE);
    setCompiler("", []); meta.textContent = "";
    setStatus("compiling", "Compiling…", "");
    startedAt = performance.now();
    try { worker = new Worker(new URL("./c-worker.js", import.meta.url), { type: "module" }); }
    catch (e) { setStatus("unavailable", "Can't run here", String(e)); return; }
    worker.onmessage = (ev) => onMessage(ev.data);
    worker.onerror = (ev) => { cleanup(); drain(); term.system("Internal error: " + (ev.message || "worker failed"), "err"); setStatus("runtime-error", "Internal error", ev.message || ""); };
    worker.postMessage({ type: "run", source, sab });
    term.setActive(false);
    timer = setInterval(poll, 25);
    term.setActive(true); term.focus();
  }

  function onMessage(m) {
    if (m.type === "compile") {
      setCompiler(m.text, m.diagnostics);
      if (!m.ok) {
        cleanup();
        term.writeText(m.text + "\n", true);
        term.system("Compilation failed — fix the errors above and press Run again.", "err");
        setStatus("compile-error", "Compilation failed", `${m.diagnostics.filter((d) => d.severity === "error").length} error(s)`);
        showTab("output");
        return;
      }
      startedAt = performance.now();
      setStatus("running", "Running", m.diagnostics.length ? "Compiled with warnings (see the Compiler tab)" : "");
      return;
    }
    if (m.type === "exit") {
      drain();
      const elapsed = ((performance.now() - startedAt) / 1000).toFixed(2) + " s";
      cleanup();
      drain();
      const msgs = { segv: "Segmentation fault (core dumped)", fpe: "Floating point exception (core dumped)", abort: "Aborted (core dumped)", internal: "Internal runtime error" };
      if (m.reason !== "exit") {
        term.system(msgs[m.reason] + (m.note ? ` (${m.note})` : ""), "err");
        term.system(`Process exited with code ${m.code}`, "err");
        setStatus("runtime-error", msgs[m.reason].replace(" (core dumped)", ""), `Exit code ${m.code}`);
      } else {
        term.system(`Process exited with code ${m.code}`, m.code === 0 ? "ok" : "err");
        setStatus(m.code === 0 ? "success" : "runtime-error", m.code === 0 ? "Finished" : "Finished with error code", `Exit code ${m.code}`);
      }
      meta.textContent = elapsed;
    }
  }

  function stop() {
    if (state !== "compiling" && state !== "running" && state !== "waiting") return;
    drain(); cleanup(); drain();
    term.system("Program stopped by user.", "err");
    setStatus("stopped", "Stopped", "");
  }

  runBtn.addEventListener("click", () => run());
  stopBtn.addEventListener("click", () => stop());
  document.querySelectorAll('[data-action="clear-output"]').forEach((b) => b.addEventListener("click", () => { term.clear(); term.focus(); }));
  window.addEventListener("pagehide", () => { if (worker) worker.terminate(); });
  return { run, stop };
}
