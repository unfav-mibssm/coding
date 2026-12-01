/* coi-serviceworker.js — makes the page "cross-origin isolated" on GitHub Pages.
   Why: the C program runs in a Web Worker and needs SharedArrayBuffer + Atomics.wait to
   block while waiting for your keyboard input (real scanf behaviour). Browsers only allow
   SharedArrayBuffer on cross-origin-isolated pages, and GitHub Pages can't set the needed
   HTTP headers — so this tiny service worker adds them. No data leaves your browser. */
if (typeof window === "undefined") {
  self.addEventListener("install", () => self.skipWaiting());
  self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
  self.addEventListener("fetch", (e) => {
    const r = e.request;
    if (r.cache === "only-if-cached" && r.mode !== "same-origin") return;
    e.respondWith(
      fetch(r).then((res) => {
        if (res.status === 0 || res.type === "opaque") return res;
        const h = new Headers(res.headers);
        h.set("Cross-Origin-Opener-Policy", "same-origin");
        h.set("Cross-Origin-Embedder-Policy", "require-corp");
        h.set("Cross-Origin-Resource-Policy", "cross-origin");
        return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
      }).catch((err) => { console.error(err); return Response.error(); })
    );
  });
} else {
  (() => {
    if (window.crossOriginIsolated) return;
    if (!window.isSecureContext || !("serviceWorker" in navigator)) return;
    const KEY = "coi-reload-once";
    navigator.serviceWorker.register(document.currentScript.src).then((reg) => {
      const reload = () => {
        try { if (sessionStorage.getItem(KEY)) return; sessionStorage.setItem(KEY, "1"); } catch (e) { /* ignore */ }
        window.location.reload();
      };
      if (reg.active && !navigator.serviceWorker.controller) reload();
      reg.addEventListener("updatefound", () => {
        const w = reg.installing;
        if (w) w.addEventListener("statechange", () => { if (w.state === "activated") reload(); });
      });
    }).catch((e) => console.warn("[coi] service worker not registered:", e));
  })();
}
