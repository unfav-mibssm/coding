/* ==========================================================================
   terminal.js — a small terminal emulator for the C page
   Shows program output (stdout/stderr), understands \r \b \t, ANSI colours and
   clear-screen, and lets the user type input directly after the program's prompt.
   Typed text is edited locally; pressing Enter echoes it and sends the line to the program.
   ========================================================================== */
const MAX_LINES = 4000;
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export class Terminal {
  constructor(root, handlers = {}) {
    this.root = root;
    this.h = handlers;
    this.lines = [this.newLine()];
    this.row = 0; this.col = 0; this.screenTop = 0;
    this.style = { fg: -1, bg: -1, b: false, u: false };
    this.active = false; this.raw = false;
    this.dec = new TextDecoder("utf-8");
    this.escState = 0; this.csi = "";
    this.dirty = new Set(); this.queued = false; this.stick = true;

    root.classList.add("term");
    root.innerHTML = '<div class="term-screen" aria-live="off"></div><input class="term-input" type="text" enterkeyhint="send" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Terminal input (type here and press Enter)">';
    this.screen = root.querySelector(".term-screen");
    this.input = root.querySelector(".term-input");
    this.mount(this.lines[0]);

    root.addEventListener("click", () => { if (!getSelection().toString()) this.focus(); });
    root.addEventListener("scroll", () => { this.stick = root.scrollTop + root.clientHeight >= root.scrollHeight - 30; });
    this.input.addEventListener("keydown", (e) => this.onKey(e));
    this.input.addEventListener("input", () => this.onInput());
    for (const ev of ["keyup", "click", "select", "focus", "blur"]) this.input.addEventListener(ev, () => this.touchCursor());
  }

  /* ----------------------------------------------------------- model */
  newLine() { return { cells: [], el: null }; }
  mount(line) { line.el = document.createElement("div"); line.el.className = "term-line"; this.screen.appendChild(line.el); this.dirty.add(line); }
  ensureRow(r) { while (this.lines.length <= r) { const l = this.newLine(); this.lines.push(l); this.mount(l); } }
  styleKey() { const s = this.style; return `${s.fg}|${s.bg}|${s.b ? 1 : 0}|${s.u ? 1 : 0}`; }

  put(ch) {
    this.ensureRow(this.row);
    const line = this.lines[this.row];
    while (line.cells.length < this.col) line.cells.push({ c: " ", k: "-1|-1|0|0" });
    line.cells[this.col] = { c: ch, k: this.styleKey() };
    this.col++;
    this.dirty.add(line);
  }
  newline() {
    this.row++; this.col = 0;
    this.ensureRow(this.row);
    if (this.lines.length > MAX_LINES + 200) {
      const drop = this.lines.length - MAX_LINES;
      for (let i = 0; i < drop; i++) { this.lines[i].el.remove(); this.dirty.delete(this.lines[i]); }
      this.lines.splice(0, drop);
      this.row -= drop; this.screenTop = Math.max(0, this.screenTop - drop);
    }
  }
  clearAll() {
    for (const l of this.lines) l.el && l.el.remove();
    this.lines = [this.newLine()]; this.mount(this.lines[0]);
    this.row = 0; this.col = 0; this.screenTop = 0; this.dirty.clear(); this.dirty.add(this.lines[0]);
  }
  clear() { this.clearAll(); this.escState = 0; this.style = { fg: -1, bg: -1, b: false, u: false }; this.schedule(); }

  /* --------------------------------------------------------- output */
  /** bytes: Uint8Array from the program. fd 2 = stderr (drawn in red). */
  write(bytes, fd = 1) {
    this.writeText(this.dec.decode(bytes, { stream: true }), fd === 2);
  }
  writeText(text, isErr = false, forceStyle = null) {
    const saved = this.style;
    if (isErr) this.style = { ...saved, fg: 9 };
    if (forceStyle) this.style = { ...forceStyle };
    for (const ch of text) this.char(ch);
    if (isErr || forceStyle) this.style = saved;
    this.schedule();
  }
  /** a status line produced by the page itself (e.g. "[Process exited with code 0]") */
  system(text, tone = "dim") {
    if (this.col > 0) this.newline();
    this.writeText(text + "\n", false, { fg: tone === "err" ? 9 : tone === "ok" ? 10 : 8, bg: -1, b: false, u: false });
  }

  char(ch) {
    if (this.escState === 1) {
      if (ch === "[") { this.escState = 2; this.csi = ""; } else this.escState = 0;
      return;
    }
    if (this.escState === 2) {
      if (ch >= "@" && ch <= "~") { this.escState = 0; this.doCsi(ch, this.csi); } else this.csi += ch;
      return;
    }
    switch (ch) {
      case "\x1b": this.escState = 1; return;
      case "\n": this.newline(); return;
      case "\r": this.col = 0; return;
      case "\b": if (this.col > 0) this.col--; return;
      case "\t": { const to = (Math.floor(this.col / 8) + 1) * 8; while (this.col < to) this.put(" "); return; }
      case "\x07": return;
    }
    if (ch < " " || ch === "\x7f") return;
    this.put(ch);
  }

  doCsi(cmd, params) {
    const nums = params.replace(/[?>]/g, "").split(";").map((x) => (x === "" ? NaN : parseInt(x, 10)));
    const n1 = Number.isNaN(nums[0]) ? 1 : nums[0];
    const lineAt = () => { this.ensureRow(this.row); return this.lines[this.row]; };
    switch (cmd) {
      case "m": this.sgr(nums.map((x) => (Number.isNaN(x) ? 0 : x))); break;
      case "J": if ((nums[0] || 0) === 2 || nums[0] === 3) { this.clearAll(); } else if (!nums[0]) { const l = lineAt(); l.cells.length = Math.min(l.cells.length, this.col); this.dirty.add(l); for (let r = this.row + 1; r < this.lines.length; r++) { this.lines[r].cells = []; this.dirty.add(this.lines[r]); } } break;
      case "K": { const l = lineAt(); const m = nums[0] || 0; if (m === 0) l.cells.length = Math.min(l.cells.length, this.col); else if (m === 1) { for (let i = 0; i <= this.col && i < l.cells.length; i++) l.cells[i] = { c: " ", k: "-1|-1|0|0" }; } else l.cells = []; this.dirty.add(l); break; }
      case "H": case "f": { const r = Number.isNaN(nums[0]) ? 1 : nums[0], c = Number.isNaN(nums[1]) ? 1 : nums[1]; this.row = this.screenTop + Math.max(0, r - 1); this.col = Math.max(0, c - 1); this.ensureRow(this.row); break; }
      case "A": this.row = Math.max(this.screenTop, this.row - n1); break;
      case "B": this.row += n1; this.ensureRow(this.row); break;
      case "C": this.col += n1; break;
      case "D": this.col = Math.max(0, this.col - n1); break;
      case "G": this.col = Math.max(0, n1 - 1); break;
      default: break;
    }
  }
  sgr(list) {
    const s = this.style;
    for (const n of list) {
      if (n === 0) { s.fg = -1; s.bg = -1; s.b = false; s.u = false; }
      else if (n === 1) s.b = true; else if (n === 22) s.b = false; else if (n === 4) s.u = true; else if (n === 24) s.u = false;
      else if (n >= 30 && n <= 37) s.fg = n - 30; else if (n >= 90 && n <= 97) s.fg = n - 90 + 8; else if (n === 39) s.fg = -1;
      else if (n >= 40 && n <= 47) s.bg = n - 40; else if (n >= 100 && n <= 107) s.bg = n - 100 + 8; else if (n === 49) s.bg = -1;
      else if (n === 7) { const f = s.fg; s.fg = s.bg < 0 ? 0 : s.bg; s.bg = f < 0 ? 7 : f; }
    }
  }

  /* -------------------------------------------------------- rendering */
  schedule() {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => { this.queued = false; this.render(); });
  }
  runsHtml(cells) {
    let html = "", cur = null, buf = "";
    const flush = () => {
      if (!buf) return;
      if (cur === "-1|-1|0|0") html += esc(buf);
      else {
        const [fg, bg, b, u] = cur.split("|");
        const cls = [fg >= 0 ? "f" + fg : "", bg >= 0 ? "g" + bg : "", b === "1" ? "tb" : "", u === "1" ? "tu" : ""].filter(Boolean).join(" ");
        html += `<span class="${cls}">${esc(buf)}</span>`;
      }
      buf = "";
    };
    for (const c of cells) { if (!c) { buf += " "; continue; } if (c.k !== cur) { flush(); cur = c.k; } buf += c.c; }
    flush();
    return html;
  }
  render() {
    const wasStuck = this.stick;
    const cursorLine = this.lines[this.row];
    if (cursorLine) this.dirty.add(cursorLine);
    for (const l of this.dirty) {
      if (!l.el) continue;
      let html = this.runsHtml(l.cells);
      if (l === cursorLine && this.active) {
        const v = this.raw ? "" : this.input.value;
        const pos = this.raw ? 0 : Math.min(this.input.selectionStart ?? v.length, v.length);
        html += `<span class="term-typed">${esc(v.slice(0, pos))}</span><span class="term-caret">${pos < v.length ? esc(v[pos]) : " "}</span><span class="term-typed">${esc(v.slice(pos + 1))}</span>`;
      }
      l.el.innerHTML = html || "&#8203;";
    }
    this.dirty.clear();
    if (wasStuck) this.root.scrollTop = this.root.scrollHeight;
  }
  touchCursor() { this.schedule(); }

  /* ------------------------------------------------------------ input */
  setActive(on) {
    this.active = on;
    this.root.classList.toggle("term-live", on);
    if (!on) { this.input.value = ""; this.input.blur(); }
    this.schedule();
  }
  setRaw(on) { if (this.raw !== on) { this.raw = on; this.input.value = ""; this.schedule(); } }
  focus() { if (this.active) this.input.focus({ preventScroll: true }); }
  sendBytes(str) { this.h.onInput && this.h.onInput(new TextEncoder().encode(str)); }

  onInput() {
    if (!this.active) { this.input.value = ""; return; }
    if (this.raw) {
      const v = this.input.value; this.input.value = "";
      if (v) this.sendBytes(v);
      return;
    }
    this.stick = true;
    this.schedule();
  }
  onKey(e) {
    if (!this.active) return;
    if (e.isComposing) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && !e.shiftKey && e.key.toLowerCase() === "c" && this.input.selectionStart === this.input.selectionEnd && !getSelection().toString()) {
      e.preventDefault(); this.writeText("^C\n"); this.h.onInterrupt && this.h.onInterrupt(); return;
    }
    if (e.ctrlKey && e.key.toLowerCase() === "d") {
      e.preventDefault();
      if (this.raw) { this.h.onEof && this.h.onEof(); return; }
      this.sendEof(); return;
    }
    if (this.raw) {
      const map = { Enter: "\r", Backspace: "\b", Tab: "\t", Escape: "\x1b" };
      if (map[e.key]) { e.preventDefault(); this.sendBytes(map[e.key]); }
      else if (e.key.length === 1 && !ctrl) { e.preventDefault(); this.sendBytes(e.key); }
      else if (ctrl && e.key.length === 1) { e.preventDefault(); this.sendBytes(String.fromCharCode(e.key.toUpperCase().charCodeAt(0) & 31)); }
      return;
    }
    if (e.key === "Enter") { e.preventDefault(); this.submit(); }
  }
  submit() {
    const v = this.input.value; this.input.value = "";
    this.writeText(v + "\n");
    this.stick = true;
    this.sendBytes(v + "\n");
  }
  /** Ctrl+D: sends what has been typed so far (without a newline); if nothing was typed, signals end-of-file. */
  sendEof() {
    const v = this.input.value;
    if (v) { this.input.value = ""; this.writeText(v); this.sendBytes(v); }
    else this.h.onEof && this.h.onEof();
  }
}
