/* ==========================================================================
   editor-core.js — reusable, language-neutral editor building blocks
   --------------------------------------------------------------------------
   Used by c-editor.js today and by python-editor.js (etc.) later.
   Nothing in this file knows about C, Wandbox or any compiler.

   Exports
     createEditor(options)  -> Promise<editor>   CodeMirror 6 (falls back to a plain <textarea>)
     downloadTextFile(...)  -> Promise<result>   Blob download with fallbacks
     askConfirm(...)        -> Promise<boolean>  accessible confirm dialog
     notify(message)                              small toast message

   CodeMirror is loaded from a CDN through the <script type="importmap"> that
   lives in the HTML page (c.html). Every package appears there exactly once,
   which guarantees that all CodeMirror packages share ONE copy of
   @codemirror/state — the usual cause of "Unrecognized extension value" errors.
   ========================================================================== */

const LIBRARY_LOAD_TIMEOUT_MS = 20000;

/* --------------------------------------------------------------------------
   Small helpers
   -------------------------------------------------------------------------- */
function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value);
  }
  for (const child of children) node.append(child);
  return node;
}

/* --------------------------------------------------------------------------
   Editor
   -------------------------------------------------------------------------- */

/**
 * createEditor({ parent, doc, ariaLabel, onChange, onRun, loadLanguage })
 *
 *  parent        element the editor is placed in (it should have a fixed or flexible height)
 *  doc           initial text
 *  ariaLabel     accessible name for the editing area
 *  onChange()    called after every edit
 *  onRun()       called for Ctrl/Cmd + Enter
 *  loadLanguage  optional async () => CodeMirror language extension (e.g. cpp()).
 *                If it fails the editor still works, just without highlighting.
 *
 * Returns { kind, languageLoaded, getValue(), setValue(text), focus() }
 *   kind is "codemirror" normally, or "textarea" if the CDN could not be reached.
 */
export async function createEditor({
  parent,
  doc = "",
  ariaLabel = "Code editor",
  onChange,
  onRun,
  loadLanguage,
}) {
  const loading = el("p", { class: "editor-loading", text: "Loading editor…" });
  parent.replaceChildren(loading);

  try {
    const libs = await withTimeout(loadLibraries(), LIBRARY_LOAD_TIMEOUT_MS, "Timed out loading CodeMirror");

    let languageExtension = [];
    let languageLoaded = true;
    if (loadLanguage) {
      try {
        languageExtension = await withTimeout(loadLanguage(), LIBRARY_LOAD_TIMEOUT_MS, "Timed out loading language support");
      } catch (error) {
        languageLoaded = false;
        console.warn("[editor] Language support unavailable:", error);
      }
    }

    loading.remove();
    return buildCodeMirror({ libs, parent, doc, ariaLabel, onChange, onRun, languageExtension, languageLoaded });
  } catch (error) {
    console.warn("[editor] CodeMirror unavailable, using plain textarea:", error);
    loading.remove();
    return buildTextarea({ parent, doc, ariaLabel, onChange, onRun });
  }
}

async function loadLibraries() {
  const [state, view, language, commands, autocomplete, highlight] = await Promise.all([
    import("@codemirror/state"),
    import("@codemirror/view"),
    import("@codemirror/language"),
    import("@codemirror/commands"),
    import("@codemirror/autocomplete"),
    import("@lezer/highlight"),
  ]);
  return { state, view, language, commands, autocomplete, highlight };
}

function buildCodeMirror({ libs, parent, doc, ariaLabel, onChange, onRun, languageExtension, languageLoaded }) {
  const { EditorState, Prec } = libs.state;
  const {
    EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter,
    highlightSpecialChars, drawSelection,
  } = libs.view;
  const { syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching, indentUnit } = libs.language;
  const { defaultKeymap, history, historyKeymap, indentWithTab } = libs.commands;
  const { closeBrackets, closeBracketsKeymap } = libs.autocomplete;
  const { tags } = libs.highlight;

  // Dark theme that matches the site's design tokens (see main.css)
  const theme = EditorView.theme(
    {
      "&": { color: "#E5E7EB", backgroundColor: "#151B26", height: "100%" },
      "&.cm-focused": { outline: "none" },
      ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.65", overflow: "auto" },
      ".cm-content": { caretColor: "#E5E7EB", padding: "12px 0" },
      ".cm-line": { padding: "0 16px 0 10px" },
      ".cm-cursor, .cm-dropCursor": { borderLeftColor: "#E5E7EB" },
      "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
        { backgroundColor: "rgba(37, 99, 235, 0.45)" },
      ".cm-activeLine": { backgroundColor: "rgba(148, 163, 184, 0.08)" },
      ".cm-gutters": {
        backgroundColor: "#111723",
        color: "#7C8CA3",
        border: "none",
        borderRight: "1px solid #232C3B",
      },
      ".cm-lineNumbers .cm-gutterElement": { padding: "0 10px 0 14px", minWidth: "34px" },
      ".cm-activeLineGutter": { backgroundColor: "rgba(148, 163, 184, 0.12)", color: "#E5E7EB" },
      "&.cm-focused .cm-matchingBracket": {
        backgroundColor: "rgba(96, 165, 250, 0.28)",
        outline: "1px solid rgba(147, 197, 253, 0.55)",
      },
      "&.cm-focused .cm-nonmatchingBracket": { backgroundColor: "rgba(248, 113, 113, 0.30)" },
    },
    { dark: true }
  );

  const highlightStyle = HighlightStyle.define([
    { tag: [tags.keyword, tags.modifier], color: "#C4B5FD" },
    { tag: [tags.typeName, tags.standard(tags.typeName), tags.className], color: "#5EEAD4" },
    { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "#93C5FD" },
    { tag: [tags.string, tags.character, tags.special(tags.string)], color: "#86EFAC" },
    { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "#FDBA74" },
    { tag: tags.escape, color: "#FDE68A" },
    { tag: [tags.processingInstruction, tags.meta], color: "#F9A8D4" },
    { tag: [tags.lineComment, tags.blockComment, tags.comment], color: "#7C8CA3", fontStyle: "italic" },
    { tag: [tags.operator, tags.punctuation], color: "#CBD5E1" },
  ]);

  const runBinding = Prec.highest(
    keymap.of([
      {
        key: "Mod-Enter",
        preventDefault: true,
        run: () => {
          if (onRun) onRun();
          return true;
        },
      },
    ])
  );

  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        runBinding,
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        drawSelection(),
        EditorState.tabSize.of(4),
        indentUnit.of("    "),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        highlightActiveLine(),
        languageExtension,
        syntaxHighlighting(highlightStyle),
        theme,
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
        // Stop phone keyboards from "fixing" code (capital letters, smart quotes, autocorrect)
        EditorView.contentAttributes.of({
          "aria-label": ariaLabel,
          autocapitalize: "off",
          autocorrect: "off",
          autocomplete: "off",
          spellcheck: "false",
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && onChange) onChange();
        }),
      ],
    }),
  });

  return {
    kind: "codemirror",
    languageLoaded,
    getValue: () => view.state.doc.toString(),
    setValue(text) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        selection: { anchor: 0 },
        scrollIntoView: true,
      });
    },
    focus: () => view.focus(),
  };
}

function buildTextarea({ parent, doc, ariaLabel, onChange, onRun }) {
  const area = el("textarea", {
    class: "fallback-editor",
    "aria-label": ariaLabel,
    spellcheck: "false",
    autocapitalize: "off",
    autocorrect: "off",
    autocomplete: "off",
    wrap: "off",
  });
  area.value = doc;
  area.addEventListener("input", () => onChange && onChange());
  area.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      if (onRun) onRun();
    }
  });
  parent.replaceChildren(area);

  return {
    kind: "textarea",
    languageLoaded: false,
    getValue: () => area.value,
    setValue(text) {
      area.value = text;
      area.scrollTop = 0;
      area.setSelectionRange(0, 0);
    },
    focus: () => area.focus(),
  };
}

/* --------------------------------------------------------------------------
   Download
   -------------------------------------------------------------------------- */

async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) { /* fall through to the legacy method */ }
  try {
    const helper = el("textarea", { "aria-hidden": "true", tabindex: "-1" });
    helper.value = text;
    helper.style.cssText = "position:fixed;top:0;left:0;opacity:0;";
    document.body.append(helper);
    helper.select();
    const ok = document.execCommand("copy");
    helper.remove();
    return ok;
  } catch (_) {
    return false;
  }
}

/**
 * Saves `text` as a file using a Blob.
 * Resolves to { ok, method } where method is
 *   "download"  – normal browser download
 *   "new-tab"   – the browser has no download attribute; file opened in a new tab instead
 *   "clipboard" – nothing else worked; the code was copied to the clipboard
 *   "none"      – nothing worked
 */
export async function downloadTextFile(filename, text, mimeType = "text/plain") {
  let url = null;
  try {
    const blob = new Blob([text], { type: `${mimeType};charset=utf-8` });
    url = URL.createObjectURL(blob);

    const link = document.createElement("a");
    if ("download" in link) {
      link.href = url;
      link.download = filename;
      link.rel = "noopener";
      link.style.display = "none";
      document.body.append(link);
      link.click();
      link.remove();
      return { ok: true, method: "download" };
    }

    // Very old browsers: show the file in a new tab so it can be saved manually.
    const tab = window.open(url, "_blank");
    if (tab) return { ok: true, method: "new-tab" };
  } catch (error) {
    console.warn("[download] Blob download failed:", error);
  } finally {
    if (url) setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  if (await copyToClipboard(text)) return { ok: true, method: "clipboard" };
  return { ok: false, method: "none" };
}

/* --------------------------------------------------------------------------
   Confirm dialog + toast
   -------------------------------------------------------------------------- */

/**
 * askConfirm({ title, message, confirmLabel, cancelLabel, danger }) -> Promise<boolean>
 * Uses a native <dialog> (focus trapping, Esc to cancel). Falls back to window.confirm().
 */
export function askConfirm({ title, message, confirmLabel = "Confirm", cancelLabel = "Cancel", danger = false }) {
  return new Promise((resolve) => {
    const probe = document.createElement("dialog");
    if (typeof probe.showModal !== "function") {
      resolve(window.confirm(`${title}\n\n${message}`));
      return;
    }

    const cancelButton = el("button", { class: "btn", type: "submit", value: "cancel", text: cancelLabel });
    const confirmButton = el("button", {
      class: danger ? "btn btn-danger" : "btn btn-primary",
      type: "submit",
      value: "confirm",
      text: confirmLabel,
    });
    const form = el("form", { method: "dialog", class: "dialog-body" }, [
      el("h2", { class: "dialog-title", text: title }),
      el("p", { class: "dialog-message", text: message }),
      el("div", { class: "dialog-actions" }, [cancelButton, confirmButton]),
    ]);
    const dialog = el("dialog", { class: "dialog", "aria-label": title }, [form]);

    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close("cancel"); // click on the backdrop
    });
    dialog.addEventListener("close", () => {
      const confirmed = dialog.returnValue === "confirm";
      dialog.remove();
      resolve(confirmed);
    });

    document.body.append(dialog);
    dialog.showModal();
    cancelButton.focus(); // safest default for a destructive action
  });
}

let toastTimer = 0;

/** Shows a short message at the bottom of the screen (announced to screen readers). */
export function notify(message) {
  let toast = document.getElementById("toast");
  if (!toast) {
    toast = el("div", { id: "toast", class: "toast", role: "status", "aria-live": "polite" });
    document.body.append(toast);
  }
  toast.textContent = message;
  toast.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("is-visible"), 4000);
}
