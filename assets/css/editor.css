/* ==========================================================================
   editor.css - MIBSAM - layout and components for code-editor pages (c.html, and all
   future language pages). Colours and fonts come from the tokens in main.css.
   ========================================================================== */

.app-wrap { width: 100%; max-width: 1680px; margin: 0 auto; padding: 0 var(--gutter); }

/* ---------- Header ---------- */
.app-header .header-inner { min-height: 56px; gap: 10px; }
.back-link {
  display: inline-flex; align-items: center; gap: 4px;
  min-height: 44px; padding: 0 10px 0 6px; margin-left: -6px;
  color: var(--text-2); font-weight: 500; text-decoration: none; border-radius: var(--radius);
}
.back-link:hover { color: var(--text); background: #F1F5F9; }
.header-divider { width: 1px; height: 22px; background: var(--border-strong); }
.page-title { font-size: 1.0625rem; font-weight: 650; letter-spacing: -0.01em; }
.lang-pill {
  padding: 3px 8px; font: 600 12px/1.2 var(--font-mono);
  color: var(--blue-dark); background: var(--blue-soft); border-radius: 4px;
}
.compiler-chip { margin-left: auto; font: 500 13px/1 var(--font-mono); color: var(--text-2); white-space: nowrap; }

.legacy-warning {
  margin: 0; padding: 12px var(--gutter); text-align: center; font-size: 14px;
  color: #7C2D12; background: #FFEDD5; border-bottom: 1px solid #FDBA74;
}
.legacy-warning[hidden] { display: none; }

/* ---------- Toolbar (stays visible while scrolling) ---------- */
.toolbar { position: sticky; top: 0; z-index: 20; background: var(--bg); border-bottom: 1px solid var(--border); }
.toolbar-inner { display: flex; align-items: center; gap: 8px; padding-top: 10px; padding-bottom: 10px; }
.toolbar .btn-run { min-width: 156px; min-height: 46px; font-size: 16px; }
.toolbar-hint { margin-left: auto; font-size: 13px; color: var(--text-2); }
.lbl-short { display: none; }

.btn-primary { background: var(--blue); border-color: var(--blue); color: #fff; }
.btn-primary:hover { background: var(--blue-dark); border-color: var(--blue-dark); }
.btn-danger { background: var(--danger); border-color: var(--danger); color: #fff; }
.btn-danger:hover { background: #991B1B; border-color: #991B1B; }
.btn-small { min-height: 36px; padding: 0 12px; font-size: 13px; }

/* ---------- Workspace ---------- */
.workspace { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; padding-top: 16px; padding-bottom: 32px; flex: 1; }
.workspace > * { min-width: 0; }

.editor-panel {
  display: flex; flex-direction: column; overflow: hidden;
  background: var(--editor-bg); border: 1px solid #232C3B; border-radius: var(--radius-lg);
}
.editor-panel:focus-within { outline: 2px solid var(--blue); outline-offset: 2px; }
.editor-head {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  min-height: 40px; padding: 0 14px;
  color: #CBD5E1; background: #111723; border-bottom: 1px solid #232C3B;
  font: 500 13px/1 var(--font-mono);
}
.kbd-hint { color: #94A3B8; }
.notice { margin: 0; padding: 8px 14px; font-size: 13px; color: #E2E8F0; background: #1E293B; border-bottom: 1px solid #334155; }
.notice[hidden] { display: none; }

.editor-host { position: relative; height: clamp(300px, 52vh, 560px); background: var(--editor-bg); }
.editor-loading { margin: 0; padding: 16px; font-size: 14px; color: #94A3B8; }
.editor-host .cm-editor { font-size: 14px; }

.fallback-editor {
  display: block; width: 100%; height: 100%; margin: 0; padding: 12px 14px;
  color: var(--editor-text); background: var(--editor-bg);
  border: 0; border-radius: 0; resize: none; outline: none;
  font: 400 14px/1.65 var(--font-mono); white-space: pre; overflow: auto; tab-size: 4;
}

.side { display: flex; flex-direction: column; gap: 16px; }

/* ---------- Panels ---------- */
.panel { display: flex; flex-direction: column; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-lg); overflow: hidden; }
.panel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 44px; padding: 0 8px 0 14px; border-bottom: 1px solid var(--border); }
.panel-title { font-size: 14px; font-weight: 600; }

.help { margin: 0; padding: 10px 14px 8px; font-size: 13px; color: var(--text-2); }
#stdin-input {
  display: block; width: 100%; min-height: 84px; max-height: 240px; margin: 0; padding: 10px 14px;
  font: 400 15px/1.5 var(--font-mono); color: var(--text); background: #fff;
  border: 0; border-top: 1px solid var(--border); border-radius: 0; resize: vertical;
}
#stdin-input::placeholder { color: var(--text-2); opacity: 1; }
#stdin-input:focus-visible { outline: 2px solid var(--blue); outline-offset: -2px; }

/* ---------- Tabs ---------- */
.tabs { display: flex; align-self: stretch; }
.tab {
  display: inline-flex; align-items: center; min-height: 44px; padding: 0 14px;
  font-size: 14px; font-weight: 600; color: var(--text-2);
  background: none; border: 0; border-bottom: 2px solid transparent; border-radius: 0; cursor: pointer;
}
.tab:hover { color: var(--text); }
.tab[aria-selected="true"] { color: var(--text); border-bottom-color: var(--blue); }
.tab:focus-visible { outline-offset: -2px; }
.tab-badge {
  display: inline-flex; align-items: center; justify-content: center;
  min-width: 18px; height: 18px; margin-left: 6px; padding: 0 5px;
  font-size: 11px; font-weight: 700; line-height: 1; border-radius: 9px;
}
.tab-badge[hidden] { display: none; }
.tab-badge[data-tone="error"] { color: #fff; background: var(--danger); }
.tab-badge[data-tone="warning"] { color: #422006; background: #FCD34D; }

/* ---------- Status bar ---------- */
.status-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; padding: 10px 14px; border-bottom: 1px solid var(--border); background: #FCFDFE; font-size: 13px; }
.status-pill {
  display: inline-flex; align-items: center; gap: 7px; padding: 3px 10px 3px 8px;
  font-weight: 600; color: #334155; background: #F1F5F9; border-radius: 999px; white-space: nowrap;
}
.status-pill .dot { width: 8px; height: 8px; border-radius: 50%; background: #94A3B8; }
.status-pill[data-state="busy"] { color: var(--blue-dark); background: var(--blue-soft); }
.status-pill[data-state="busy"] .dot { background: var(--blue); }
.status-pill[data-state="success"] { color: var(--ok-text); background: var(--ok-soft); }
.status-pill[data-state="success"] .dot { background: var(--run); }
.status-pill[data-state="compile-error"] { color: var(--danger); background: var(--danger-soft); }
.status-pill[data-state="compile-error"] .dot { background: var(--danger); }
.status-pill[data-state="runtime-error"] { color: #92400E; background: var(--warn-soft); }
.status-pill[data-state="runtime-error"] .dot { background: #D97706; }
.status-pill[data-state="unavailable"] { color: #334155; background: #E2E8F0; }
.status-pill[data-state="unavailable"] .dot { background: #475569; }
.status-detail { color: var(--text-2); min-width: 0; overflow-wrap: anywhere; }
.status-meta { margin-left: auto; color: var(--text-2); font-family: var(--font-mono); font-size: 12px; white-space: nowrap; }

/* ---------- Output ---------- */
.output-body { flex: 1; min-height: 160px; max-height: min(60vh, 480px); overflow: auto; }
.output-body [role="tabpanel"]:focus-visible { outline: 2px solid var(--blue); outline-offset: -2px; }
.placeholder { margin: 0; padding: 16px 14px; font-size: 14px; color: var(--text-2); }
.placeholder[hidden], .note[hidden] { display: none; }
.note { margin: 12px 14px 0; padding: 10px 12px; font-size: 14px; border-radius: var(--radius); background: #F1F5F9; color: #334155; overflow-wrap: anywhere; }
.note[data-tone="error"] { color: var(--danger); background: var(--danger-soft); }
.console {
  margin: 0; padding: 12px 14px; color: var(--text);
  font: 400 14px/1.55 var(--font-mono); white-space: pre; overflow-x: auto; tab-size: 4;
}
.console[hidden] { display: none; }
.console-label { margin: 8px 14px 0; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; color: var(--danger); }
.console-err { color: var(--danger); }

.spinner {
  width: 16px; height: 16px; border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, .4); border-top-color: #fff;
  animation: spin .8s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

/* ---------- Confirm dialog + toast ---------- */
.dialog {
  width: calc(100% - 32px); max-width: 420px; padding: 0; color: var(--text); background: var(--surface);
  border: 1px solid var(--border); border-radius: var(--radius-lg);
}
.dialog::backdrop { background: rgba(15, 23, 42, .5); }
.dialog-body { padding: 20px; }
.dialog-title { margin-bottom: 8px; font-size: 1.125rem; font-weight: 650; }
.dialog-message { margin-bottom: 20px; color: var(--text-2); }
.dialog-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }

.toast {
  position: fixed; left: 50%; bottom: 20px; z-index: 50;
  max-width: min(92vw, 520px); padding: 12px 16px;
  font-size: 14px; color: #fff; background: #111827; border-radius: var(--radius);
  opacity: 0; transform: translate(-50%, 12px); pointer-events: none;
  transition: opacity .15s, transform .15s;
}
.toast.is-visible { opacity: 1; transform: translate(-50%, 0); }

/* ---------- Large screens: editor left, input + output right, no page scrolling ---------- */
@media (min-width: 1100px) {
  .workspace { grid-template-columns: minmax(0, 1.5fr) minmax(380px, 1fr); height: calc(100vh - 140px); min-height: 520px; flex: none; padding-bottom: 20px; }
  @supports (height: 100dvh) { .workspace { height: calc(100dvh - 140px); } }
  .editor-host { flex: 1; min-height: 0; height: auto; }
  .side { min-height: 0; }
  .output-panel { flex: 1; min-height: 0; }
  .output-body { max-height: none; min-height: 0; }
}

/* ---------- Phones ---------- */
@media (max-width: 600px) {
  .toolbar { position: static; }
  .toolbar-inner { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; padding-top: 8px; padding-bottom: 8px; }
  .toolbar .btn-run { grid-column: 1 / -1; min-height: 48px; }
  .toolbar .btn:not(.btn-run) { min-width: 0; min-height: 44px; padding: 0 6px; gap: 6px; font-size: 14px; white-space: nowrap; justify-content: center; }
  .toolbar .btn:not(.btn-run) svg { width: 16px; height: 16px; }
  .toolbar-hint { display: none; }
  .lbl-full { display: none; }
  .lbl-short { display: inline; }
  .page-title { font-size: 1rem; }
  .editor-host { height: clamp(280px, 48vh, 460px); }
  .status-meta { margin-left: 0; }
}
@media (max-width: 360px) {
  .header-divider, .lang-pill { display: none; }
}

/* Touch devices: 16px stops iOS from zooming the page when a field gets focus */
@media (pointer: coarse) {
  .editor-host .cm-editor, .fallback-editor, #stdin-input { font-size: 16px; }
  .kbd-hint { display: none; }
}

/* ---------- Interactive terminal ---------- */
#stdin-input, .stdin-panel { display: none; }
.output-body { padding: 0; }
#pane-output { height: 100%; }
.term-host { height: 100%; min-height: 260px; }
.term {
  position: relative; box-sizing: border-box; height: 100%; min-height: 260px; max-height: min(60vh, 480px); overflow: auto;
  padding: 10px 12px 28px; color: #E5E7EB; background: #0B1020; cursor: text;
  font: 400 14px/1.5 var(--font-mono); -webkit-overflow-scrolling: touch; overscroll-behavior: contain;
}
.term-screen { white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; tab-size: 8; min-height: 100%; }
.term-line { min-height: 1.5em; }
.term-input { position: absolute; left: 0; bottom: 0; width: 1px; height: 1px; opacity: 0; border: 0; padding: 0; font-size: 16px; pointer-events: none; }
.term-caret { background: transparent; box-shadow: inset 0 -2px 0 #94A3B8; }
.term-live .term-caret { background: #E5E7EB; color: #0B1020; animation: caret-blink 1.1s steps(2, start) infinite; }
.term-typed { color: #93C5FD; }
@keyframes caret-blink { 50% { background: transparent; color: inherit; } }
.term .f0 { color: #475569; } .term .f1 { color: #F87171; } .term .f2 { color: #4ADE80; } .term .f3 { color: #FACC15; }
.term .f4 { color: #60A5FA; } .term .f5 { color: #E879F9; } .term .f6 { color: #22D3EE; } .term .f7 { color: #E5E7EB; }
.term .f8 { color: #94A3B8; } .term .f9 { color: #FCA5A5; } .term .f10 { color: #86EFAC; } .term .f11 { color: #FDE68A; }
.term .f12 { color: #93C5FD; } .term .f13 { color: #F0ABFC; } .term .f14 { color: #67E8F9; } .term .f15 { color: #FFFFFF; }
.term .g0 { background: #1E293B; } .term .g1 { background: #B91C1C; } .term .g2 { background: #15803D; } .term .g3 { background: #A16207; }
.term .g4 { background: #1D4ED8; } .term .g5 { background: #A21CAF; } .term .g6 { background: #0E7490; } .term .g7 { background: #CBD5E1; color: #0B1020; }
.term .g8, .term .g9, .term .g10, .term .g11, .term .g12, .term .g13, .term .g14, .term .g15 { background: #475569; }
.term .tb { font-weight: 700; } .term .tu { text-decoration: underline; }
.status-pill[data-state="stopped"] { color: #334155; background: #E2E8F0; }
.status-pill[data-state="stopped"] .dot { background: #475569; }
.btn-stop:not(:disabled) { color: var(--danger); border-color: #FCA5A5; }
.btn:disabled { opacity: .5; cursor: not-allowed; }
@media (min-width: 1100px) {
  .term, .term-host { max-height: none; }
  #pane-output { height: 100%; }
  .output-body { display: flex; flex-direction: column; }
  .output-body > [role="tabpanel"]:not([hidden]) { flex: 1; min-height: 0; }
}
@media (pointer: coarse) { .term { font-size: 15px; } }
@media (max-width: 420px) { .compiler-chip { display: none; } .page-title { white-space: nowrap; } }
