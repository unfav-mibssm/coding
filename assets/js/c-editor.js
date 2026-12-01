/* ==========================================================================
   c-editor.js — the C editor: starter code, editor setup, Download, Reset
   --------------------------------------------------------------------------
   C-specific settings live here. The generic editor machinery is in
   editor-core.js, and running code is handled separately by c-runner.js.
   ========================================================================== */

import { createEditor, downloadTextFile, askConfirm, notify } from "./editor-core.js";

export const FILENAME = "main.c";

export const STARTER_CODE = `#include <stdio.h>

int main() {
    printf("Hello, World!\\n");
    return 0;
}
`;

/**
 * Creates the C editor inside #editor and wires the Download and Reset buttons.
 * Resolves to the editor object ({ getValue, setValue, focus, kind }).
 */
export async function initCEditor({ onRun } = {}) {
  const host = document.getElementById("editor");
  const notice = document.getElementById("editor-notice");

  const editor = await createEditor({
    parent: host,
    doc: STARTER_CODE,
    ariaLabel: "C source code editor",
    onRun,
    // C is parsed with the CodeMirror C/C++ grammar. If this import fails the editor still works.
    loadLanguage: async () => {
      const { cpp } = await import("@codemirror/lang-cpp");
      return cpp();
    },
  });

  if (notice) {
    if (editor.kind === "textarea") {
      notice.textContent =
        "The code-editor library could not be loaded (no internet, or the CDN is blocked), so a basic editor is shown. " +
        "Running code still works. Reload the page to try again.";
      notice.hidden = false;
    } else if (!editor.languageLoaded) {
      notice.textContent = "Syntax highlighting is unavailable right now, but the editor works normally.";
      notice.hidden = false;
    }
  }

  wireDownload(editor);
  wireReset(editor);
  return editor;
}

/* ---------- Download: always saves what is in the editor right now ---------- */
function wireDownload(editor) {
  const button = document.getElementById("download-btn");
  if (!button) return;

  button.addEventListener("click", async () => {
    const result = await downloadTextFile(FILENAME, editor.getValue(), "text/x-csrc");
    if (result.method === "download") notify(`Saved ${FILENAME}`);
    else if (result.method === "new-tab") notify(`Opened ${FILENAME} in a new tab — use your browser's Save option.`);
    else if (result.method === "clipboard") notify("Downloads aren't available here, so your code was copied to the clipboard.");
    else notify("Couldn't download or copy the code. Please select it in the editor and copy it manually.");
  });
}

/* ---------- Reset: restore the starter code (asks first if the code was changed) ---------- */
function wireReset(editor) {
  const button = document.getElementById("reset-btn");
  if (!button) return;

  button.addEventListener("click", async () => {
    const modified = editor.getValue() !== STARTER_CODE;
    if (modified) {
      const confirmed = await askConfirm({
        title: "Reset code?",
        message:
          "Your changes will be replaced by the original Hello World program." +
          (editor.kind === "codemirror" ? " You can undo this with Ctrl+Z (Cmd+Z on Mac)." : ""),
        confirmLabel: "Reset code",
        cancelLabel: "Keep my code",
        danger: true,
      });
      if (!confirmed) return;
    }
    editor.setValue(STARTER_CODE);
    editor.focus();
    notify("Code reset to the starter program.");
  });
}
