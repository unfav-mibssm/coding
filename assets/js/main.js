/* ==========================================================================
   main.js — site-wide helpers + homepage behaviour
   Loaded as a normal (non-module) script by index.html.

   >>> To rename the website, change SITE_NAME below. <<<
   (The HTML files also contain the text "CodeSpace" as a fallback that is
   shown if JavaScript is disabled — see README.md → "Renaming the site".)
   ========================================================================== */
(function () {
  "use strict";

  var SITE_NAME = "CodeSpace";
  var NAME_IN_HTML = "CodeSpace"; // the placeholder text used inside the HTML files

  /* ---------- Site name, <title>, footer year ---------- */
  function applySiteName() {
    var nodes = document.querySelectorAll("[data-site-name]");
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = SITE_NAME;
    document.title = document.title.split(NAME_IN_HTML).join(SITE_NAME);
    var brand = document.querySelector(".brand");
    if (brand) brand.setAttribute("aria-label", SITE_NAME + " home");
    var year = document.getElementById("year");
    if (year) year.textContent = String(new Date().getFullYear());
  }

  /* ---------- Mobile navigation ---------- */
  function initNav() {
    var header = document.getElementById("site-header");
    var toggle = document.getElementById("nav-toggle");
    var nav = document.getElementById("site-nav");
    if (!header || !toggle || !nav) return;

    function setOpen(open) {
      header.classList.toggle("nav-open", open);
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    }

    toggle.addEventListener("click", function () {
      setOpen(!header.classList.contains("nav-open"));
    });
    nav.addEventListener("click", function (e) {
      if (e.target.closest("a")) setOpen(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && header.classList.contains("nav-open")) {
        setOpen(false);
        toggle.focus();
      }
    });
    window.addEventListener("resize", function () {
      if (window.innerWidth > 640) setOpen(false);
    });
  }

  /* ---------- Language search ---------- */
  function initSearch() {
    var input = document.getElementById("lang-search");
    var grid = document.getElementById("lang-grid");
    var status = document.getElementById("search-status");
    var empty = document.getElementById("empty-state");
    if (!input || !grid) return;

    var items = Array.prototype.slice.call(grid.querySelectorAll(".lang-item"));
    var index = items.map(function (el) {
      var words = ((el.getAttribute("data-name") || "") + " " + (el.getAttribute("data-keywords") || ""))
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
      return { el: el, words: words, text: words.join(" ") };
    });

    // A card matches when one of its words STARTS with the query ("c" -> C, C++, CSS),
    // or — for queries of 3+ characters — when the query appears anywhere ("script" -> JavaScript).
    function matches(entry, query) {
      if (!query) return true;
      for (var i = 0; i < entry.words.length; i++) {
        if (entry.words[i].indexOf(query) === 0) return true;
      }
      return query.length >= 3 && entry.text.indexOf(query) !== -1;
    }

    function plural(n, word) { return n + " " + word + (n === 1 ? "" : "s"); }

    function update() {
      var query = input.value.trim().toLowerCase();
      var shown = 0;
      index.forEach(function (entry) {
        var ok = matches(entry, query);
        entry.el.hidden = !ok;
        if (ok) shown++;
      });
      if (empty) empty.hidden = shown !== 0;
      if (status) {
        status.textContent = query
          ? (shown ? plural(shown, "language") + " found" : "No matches")
          : plural(items.length, "language") + " · 1 available";
      }
    }

    input.addEventListener("input", update);
    input.addEventListener("search", update); // fires when the browser's clear (×) button is used
    input.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && input.value) {
        input.value = "";
        update();
      }
    });
    update();
  }

  function init() {
    applySiteName();
    initNav();
    initSearch();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
