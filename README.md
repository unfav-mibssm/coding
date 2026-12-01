# CodeSpace — Interactive C compiler (first working version)

The C page (`c.html`) now runs C programs in an **interactive terminal**: press Run, the program
starts, `printf` output and prompts appear live, and when the program calls `scanf`, `getchar`,
`fgets`… it really waits while you type into the terminal and press Enter.

## How to put it on GitHub Pages
1. Create a repository (or open your existing one) on github.com.
2. Upload **everything inside this folder** (all files and the `assets` folder) to the repository root.
   `coi-serviceworker.js` must sit next to `index.html` and `c.html`.
3. Settings → Pages → "Deploy from a branch" → `main` / `(root)` → Save.
4. Open the site address. **The first visit reloads once by itself** (that is the service worker switching on).
   Use a normal browser tab (Chrome, Edge, Firefox, Safari) — not a private tab or an app's built-in browser.

No build step, no server, no API keys. The only things loaded from the internet are the CodeMirror editor and
the fonts (jsDelivr / Google Fonts) — as in your original project.

## How it works
- `assets/js/c-engine/` is a C compiler written in JavaScript that outputs WebAssembly
  (preprocessor → parser/type-checker → code generator) plus `libc.js`, a C standard library written in JS.
- The program runs in a Web Worker (`c-worker.js`). Keyboard input goes through a `SharedArrayBuffer`, and the worker
  blocks with `Atomics.wait` until you type — real blocking stdin. **Stop** terminates the worker.
- `terminal.js` is the terminal (colours, `\r`, clear-screen, prompts without newline, mobile keyboard).
- `coi-serviceworker.js` adds the browser headers GitHub Pages can't set, which `SharedArrayBuffer` needs.

## What is supported
C99/C11-style C: all operators, pointers, arrays, structs, unions, enums, typedefs, function pointers, recursion,
variadic functions, `switch`, `goto`, VLAs, designated initializers, compound literals, `static`/`extern`, macros.
Libraries: stdio (printf/scanf families, files in an in-memory file system), stdlib (malloc family, qsort, rand — same
sequence as glibc, strtol…), string, ctype, math (sqrt, pow, ceil, floor, fabs, round, sin, cos, tan, log, log10, exp, …),
time, stdbool, stdint, limits, float, errno, assert, signal (basic), plus `conio.h` style `getch/clrscr/gotoxy`.

## Honest limitations
- This is **not GCC**. It is a new compiler; unusual programs may hit bugs. Error messages imitate gcc but are not identical.
- Not supported: bit-fields, `setjmp/longjmp`, threads, `<complex.h>`, wide chars, `_Generic`, GNU statement-expressions,
  inline assembly, `long double` (it is the same as `double`).
- `long` is 64-bit, pointers and `size_t` are 32-bit. Files you create with `fopen` exist only while the program runs.
- Needs a modern browser with WebAssembly and Web Workers. Programs that run forever can be ended with **Stop**.
