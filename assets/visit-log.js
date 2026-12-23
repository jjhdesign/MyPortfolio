/* Visit path logger.
 * Collects the screens a visitor views (path, title, seconds on screen) and outbound link clicks,
 * then sends ONE summary to a Cloudflare Worker when the visitor leaves / hides the tab.
 * No cookies, no personal data: only an anonymous random id kept in localStorage/sessionStorage.
 *
 * Opt out on your own device: open the site once with  ?notrack=1   (re-enable with ?notrack=0).
 */
(function () {
  'use strict';

  // ---- config -------------------------------------------------------------
  var ENDPOINT = 'https://REPLACE_ME.workers.dev/v'; // set after deploying the Worker
  var MAX_STEPS = 40;

  // ---- guards -------------------------------------------------------------
  var q = new URLSearchParams(location.search);
  try {
    if (q.get('notrack') === '1') localStorage.setItem('vl_ignore', '1');
    if (q.get('notrack') === '0') localStorage.removeItem('vl_ignore');
    if (localStorage.getItem('vl_ignore') === '1') return;
  } catch (e) { return; }
  if (ENDPOINT.indexOf('REPLACE_ME') !== -1) return;
  if (/^(localhost|127\.|192\.168\.)/.test(location.hostname)) return;
  if (navigator.webdriver) return;

  // ---- ids ----------------------------------------------------------------
  function rid() {
    var a = new Uint8Array(8);
    (window.crypto || window.msCrypto).getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  var vid, visits = 1, first = true, sid;
  try {
    vid = localStorage.getItem('vl_vid');
    if (vid) {
      first = false;
      visits = (parseInt(localStorage.getItem('vl_n'), 10) || 1);
    } else {
      vid = rid();
      localStorage.setItem('vl_vid', vid);
    }
    sid = sessionStorage.getItem('vl_sid');
    if (!sid) {
      sid = rid();
      sessionStorage.setItem('vl_sid', sid);
      if (!first) { visits += 1; }
      localStorage.setItem('vl_n', String(visits));
    } else {
      first = first && visits <= 1;
    }
  } catch (e) { return; }

  // ---- state --------------------------------------------------------------
  var steps = [];          // {p, t, s}
  var events = [];         // strings
  var cur = null;          // current step
  var curStart = 0;        // ms timestamp when current step became visible
  var visible = !document.hidden;
  var startedAt = Date.now();
  var maxScroll = 0;

  function clip(s, n) { return String(s == null ? '' : s).slice(0, n); }

  function accrue() {
    if (cur && visible && curStart) {
      cur.s += (Date.now() - curStart) / 1000;
    }
    curStart = visible ? Date.now() : 0;
  }

  function view(path, title) {
    accrue();
    if (cur && cur.p === path) return;
    if (steps.length >= MAX_STEPS) return;
    cur = { p: clip(path, 120), t: clip(title, 80), s: 0 };
    steps.push(cur);
    dirty = true;
    curStart = visible ? Date.now() : 0;
  }

  function event(label) {
    if (events.length < MAX_STEPS) { events.push(clip(label, 120)); dirty = true; }
  }

  // ---- send ---------------------------------------------------------------
  var part = 0;       // how many summaries this session already sent
  var dirty = false;  // new screen / event since the last send

  function flush() {
    accrue();
    // First summary always goes out; later ones only if something new happened.
    if (part > 0 && !dirty) return;

    var payload = {
      sid: sid, vid: vid, n: visits, first: first,
      ref: document.referrer ? clip(document.referrer, 200) : '',
      utm: clip(q.get('utm_source') || '', 40),
      steps: steps.map(function (x) { return { p: x.p, t: x.t, s: Math.round(x.s) }; }),
      ev: events,
      part: part + 1,
      total: Math.round((Date.now() - startedAt) / 1000),
      scroll: Math.round(maxScroll * 100),
      tz: (Intl.DateTimeFormat().resolvedOptions() || {}).timeZone || '',
      lang: clip(navigator.language, 12),
      w: window.innerWidth, h: window.innerHeight
    };
    var body = JSON.stringify(payload);
    var ok = false;
    try {
      ok = navigator.sendBeacon && navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'text/plain' }));
    } catch (e) { }
    if (!ok) {
      try { fetch(ENDPOINT, { method: 'POST', body: body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }); } catch (e) { }
    }

    // Start a fresh batch for the rest of the session; carry the current screen over.
    part += 1; dirty = false; first = false;
    steps = cur ? [(cur = { p: cur.p, t: cur.t, s: 0 })] : [];
    events = [];
    startedAt = Date.now();
    maxScroll = 0;
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { flush(); visible = false; curStart = 0; }
    else { visible = true; curStart = Date.now(); }
  });
  window.addEventListener('pagehide', function () { visible = true; flush(); });

  // ---- scroll depth & outbound clicks ------------------------------------
  window.addEventListener('scroll', function () {
    var h = document.documentElement.scrollHeight - window.innerHeight;
    if (h > 0) maxScroll = Math.max(maxScroll, Math.min(1, window.scrollY / h));
  }, { passive: true });

  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest && e.target.closest('a[href]');
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (/^mailto:/i.test(href)) { event('✉️ mailto'); return; }
    try {
      var u = new URL(a.href, location.href);
      if (u.origin !== location.origin && /^https?:$/.test(u.protocol)) event('🔗 ' + u.hostname);
    } catch (err) { }
  }, true);

  window.visitLog = { view: view, event: event };
  // first screen: the page the visitor landed on
  view('/work', 'Work');
})();
