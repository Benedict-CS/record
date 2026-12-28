import { RELOAD_KEY } from "./chunk-reload";

/**
 * When a script or style file fails to load while the app opens (weak signal,
 * or a release at that very moment), the screen stays on its loading state, and
 * an installed app has no reload button. This runs from <head>:
 * - a file failed: reload after 2 seconds. Failed again: show a button, and try
 *   one last time after 8 seconds. Old and new files stay mixed for almost
 *   10 seconds after a release (measured 2026-12-29), so the second try waits.
 * - still loading after 20 seconds (files, or a screen marked data-starting):
 *   show the button, and remove it once loading ends.
 * It only covers opening the app. Later failures belong to ErrorBoundary. Both
 * count under RELOAD_KEY, so together they stop after two reloads in a minute.
 * While the ErrorBoundary card shows, globals.css hides this button.
 *
 * The layout renders it twice and the first one to run wins: Chrome holds back
 * a normal inline script until the styles arrive but not a module, while Safari
 * runs the normal one first. It goes into the HTML uncompiled, so it uses only
 * syntax that old browsers know.
 */

/** Sits just above the round + button. */
const BUTTON_STYLE = [
  "position:fixed",
  "left:50%",
  "transform:translateX(-50%)",
  "bottom:calc(136px + env(safe-area-inset-bottom, 0px))",
  "z-index:2147483647",
  "width:calc(100vw - 32px)",
  "max-width:360px",
  "min-height:48px",
  "padding:0 16px",
  "border-radius:12px",
  "font:600 16px/1.3 system-ui,sans-serif",
  "cursor:pointer",
  "border:1px solid #BFDBFE",
  "background:#F0F7FF",
  "color:#2563EB",
].join(";");

export const START_RELOAD_SCRIPT = `(function () {
  if (window.__startReload) return;
  window.__startReload = true;
  var KEY = '${RELOAD_KEY}', FILES = '/_next/static/', MISSING = '沒有載入完整，點一下重新載入';
  var button = null, failed = false, missing = [];
  function styles() {
    return document.querySelectorAll('link[rel="stylesheet"][href*="' + FILES + '"]');
  }
  function offer(text) {
    if (button) return;
    // Nothing is painted while a style file is pending: stop waiting for it, apply it once it is here.
    var links = styles();
    for (var i = 0; i < links.length; i++) {
      if (links[i].sheet) continue;
      links[i].onload = function () { this.media = 'all'; };
      links[i].media = 'print';
    }
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', function () { offer(text); });
      return;
    }
    button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('data-start-reload', '');
    button.textContent = text;
    button.style.cssText = '${BUTTON_STYLE}';
    document.body.appendChild(button);
    // When a layout file is missing, React replaces the whole page with an error text: put it back.
    setInterval(function () {
      if (button && !document.body.contains(button)) document.body.appendChild(button);
    }, 500);
  }
  // Some browsers keep a failed answer and do not ask again after a reload, so ask once here.
  function restart() {
    for (var i = 0; i < missing.length; i++) {
      try {
        fetch(missing[i], { cache: 'reload' }).catch(function () {});
      } catch (e) {}
    }
    location.reload();
  }
  // Automatic reloads within the last minute. Without storage: none left, so it cannot loop.
  function tries() {
    try {
      var past = (sessionStorage.getItem(KEY) || '').split(' ');
      return Math.abs(Date.now() - past[0]) < 60000 ? Number(past[1]) || 1 : 0;
    } catch (e) {
      return 2;
    }
  }
  // Not while offline or typing, and not when storage forgets the attempt: a button instead.
  function reload() {
    var el = document.activeElement, n = tries();
    if (navigator.onLine === false || (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return offer(MISSING);
    try {
      sessionStorage.setItem(KEY, Date.now() + ' ' + (n + 1));
    } catch (e) {}
    if (tries() > n) restart();
    else offer(MISSING);
  }
  function fail(url) {
    if (missing.indexOf(url) < 0) missing.push(url);
    if (failed) return;
    failed = true;
    var n = tries();
    if (n) offer(MISSING);
    if (n > 1) return;
    setTimeout(function () {
      // One more by now: ErrorBoundary is already loading the page again.
      if (tries() <= n) reload();
    }, n ? 8000 : 2000);
  }
  function onError(event) {
    var el = event.target, tag = el && el.tagName;
    if (!(tag === 'SCRIPT' || (tag === 'LINK' && el.rel === 'stylesheet'))) return;
    if (String(el.src || el.href).indexOf(FILES) >= 0) fail(el.src || el.href);
  }
  function onLoad() {
    window.removeEventListener('error', onError, true);
    // A style file may have failed before this ran: it is empty then, or not readable in Safari.
    var links = styles();
    for (var i = 0; i < links.length; i++) {
      try {
        if (!links[i].sheet || !links[i].sheet.cssRules.length) fail(links[i].href);
      } catch (e) {
        fail(links[i].href);
      }
    }
  }
  function loading() {
    return document.readyState !== 'complete' || !!document.querySelector('[data-starting]');
  }
  window.addEventListener('error', onError, true);
  window.addEventListener('load', onLoad);
  // React stops taps at the document until the page has started, so listen above it.
  window.addEventListener('click', function (event) {
    if (button && event.target === button) restart();
  }, true);
  setTimeout(function () {
    if (button || !loading()) return;
    offer('載入有點久，點一下重新載入');
    // Safari paints nothing while a file is pending and some web fonts were not asked for yet.
    if (document.fonts && !performance.getEntriesByType('paint').length) {
      document.fonts.forEach(function (font) { font.load().catch(function () {}); });
    }
    var timer = setInterval(function () {
      if (failed || loading()) return;
      clearInterval(timer);
      if (button && button.parentNode) button.parentNode.removeChild(button);
      button = null;
    }, 1000);
  }, 20000);
})();`;
