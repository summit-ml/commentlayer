/*! CommentLayer — drop-a-pin review comments for any site. Source: packages/commentlayer (Summit ML). */
'use strict';
(() => {
  if (location.protocol === 'file:') return;
  const script = document.currentScript;
  const scriptApi = script && script.dataset.api;

function init(cfg) {
  if (document.querySelector('.cl-bar')) return;
  // An allowlist of hostnames (data-hosts on the script tag, or hosts in the config). Anywhere else the overlay
  // stays out, so a tag that ships to production by mistake does nothing. "*.example.com" matches subdomains.
  const hosts = String((script && script.dataset.hosts) || cfg.hosts || '').toLowerCase().split(',').map(h => h.trim()).filter(Boolean);
  if (hosts.length && !hosts.some(h => h === location.hostname || h === location.host || (h.startsWith('*.') && location.hostname.endsWith(h.slice(1))))) return;
  const VERSION = '0.3.0';
  const ABOUT_URL = 'https://summitml.com/products/open-source#commentlayer';
  const REPO_URL = 'https://github.com/summit-ml/commentlayer';
  const BASE = (scriptApi || cfg.api || '/api/commentlayer').replace(/\/$/, '');
  const API = BASE + '/comments';
  const VERSIONS = BASE + '/versions';
  const doFetch = cfg.fetch || ((url, init) => fetch(url, init));
  const pageKey = () => (cfg.scopeHost ? location.host : '') + (location.pathname.replace(/\/+$/, '') || '/');
  let page = pageKey();
  const ls = cfg.storage || {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} }
  };
  const ss = {
    get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, v); } catch {} }
  };
  const token = ls.get('cl-token') || (() => { const t = crypto.randomUUID(); ls.set('cl-token', t); return t; })();
  const adminMatch = location.hash.match(/^#cl-admin=(.+)$/);
  if (adminMatch) { ls.set('cl-admin', decodeURIComponent(adminMatch[1])); history.replaceState(null, '', location.pathname); }
  let admin = ls.get('cl-admin') || '';
  // Asks for the admin token the first time an admin action is tried; forgets it if the backend rejects it.
  const ensureAdmin = () => {
    if (admin) return true;
    const t = prompt('This needs the admin token for this CommentLayer backend.');
    if (!t || !t.trim()) return false;
    admin = t.trim(); ls.set('cl-admin', admin);
    return true;
  };
  const adminFailed = err => { if (/admin/i.test(err.message)) { admin = ''; ls.set('cl-admin', ''); toast("That admin token didn't work."); } else toast(err.message); };
  let name = ls.get('cl-name') || '';
  // ── assignment: "@jake" in a note assigns it to jake. A handle is a label, not a login: each browser says which one it answers to. ──
  const cleanHandle = v => { const h = String(v || '').trim().replace(/^@/, '').toLowerCase(); return /^[a-z0-9][a-z0-9_-]{0,29}$/.test(h) ? h : ''; };
  // Kept in step with MENTION in src/core.ts: an @ inside an email address or a URL is not a mention.
  const MENTION = /(^|[^A-Za-z0-9._%+\/-])@([A-Za-z0-9][A-Za-z0-9_-]{0,29})(?![A-Za-z0-9_-])/g;
  const handlesIn = text => [...new Set(Array.from(String(text).matchAll(MENTION), m => m[2].toLowerCase()))];
  const handleOfName = n => cleanHandle(String(n || '').trim().split(/\s+/)[0].replace(/[^A-Za-z0-9_-]/g, '').slice(0, 30));
  // A personal link ends in #cl-as=<handle>: whoever opens it answers to that handle here, and lands on their list.
  const asMatch = location.hash.match(/^#cl-as=([A-Za-z0-9_-]{1,30})$/);
  if (asMatch) { if (cleanHandle(asMatch[1])) ls.set('cl-handle', cleanHandle(asMatch[1])); history.replaceState(null, '', location.pathname + location.search); }
  let handle = cleanHandle(ls.get('cl-handle'));
  // Until someone picks a handle, the first word of their name stands in, so "Jake R." already answers to @jake.
  const me = () => handle || handleOfName(name);
  const assigned = c => c.assignees || [];
  const repliesOf = c => c.replies || [];
  const countLabel = n => n + (n === 1 ? ' reply' : ' replies');
  const forMe = c => { const h = me(); return !!h && assigned(c).includes(h); };
  const mineOpen = c => forMe(c) && !c.resolved;
  const byCreated = (a, b) => a.createdAt.localeCompare(b.createdAt);
  // '' is everyone, '*me' and '*none' are the two fixed filters, anything else is one person's handle.
  let who = '';
  const matchesWho = c => who === '' ? true : who === '*none' ? !assigned(c).length : assigned(c).includes(who === '*me' ? me() : who);
  let slack = null;
  let mode = ss.get('cl-mode') === 'on';
  let comments = [];
  let all = [];
  let versions = [];
  let currentVersion = '';
  let view = ss.get('cl-version') || '';
  let activePop = null;
  const roundLabel = id => (versions.find(v => v.id === id) || {}).label || id;
  const viewingOld = () => view && view !== currentVersion;
  function setView(id) {
    view = id;
    ss.set('cl-version', id);
    comments = all.filter(c => c.page === page && c.version === view);
    closePop();
    renderBar();
    renderPins();
  }

  const el = (tag, attrs = {}, children = []) => {
    const node = document.createElement(tag);
    Object.entries(attrs).forEach(([k, v]) => {
      if (v === null || v === undefined) return;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    });
    children.forEach(c => node.append(c));
    return node;
  };
  const api = async (method, url, body) => {
    const headers = { 'Content-Type': 'application/json', 'X-Comment-Token': token };
    if (admin) headers['X-Comment-Admin'] = admin;
    const res = await doFetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Request failed.');
    return data;
  };
  // ── theme: custom (per site) > host config > host site custom properties > defaults ──
  const THEME_KEYS = ['primary', 'secondary', 'tertiary'];
  const THEME_LABELS = { primary: 'Primary', secondary: 'Background', tertiary: 'Text' };
  const THEME_DEFAULTS = { primary: '#c94a8f', secondary: '#1f1c1f', tertiary: '' };
  const SITE_PROPS = {
    primary: ['--primary-color', '--color-primary', '--primary', '--brand-color', '--brand', '--accent-color', '--color-accent', '--accent'],
    secondary: ['--secondary-color', '--color-secondary', '--secondary'],
    tertiary: ['--tertiary-color', '--color-tertiary', '--tertiary']
  };
  const themeKey = () => 'cl-theme' + (cfg.scopeHost ? ':' + location.host : '');
  const isColor = v => typeof v === 'string' && v.trim() !== '' && CSS.supports('color', v.trim());
  // Mixing a color with itself in sRGB makes the browser convert it, so oklch(), lab() and display-p3 values come back as plain channels.
  const rgbOf = v => {
    const probe = document.createElement('span');
    probe.style.setProperty('color', `color-mix(in srgb, ${v}, ${v})`, 'important');
    document.body.append(probe);
    const channels = getComputedStyle(probe).color.replace(/^.*srgb\s*|\).*$/g, '').split(/[\s/]+/).slice(0, 3).map(Number);
    probe.remove();
    if (channels.length < 3 || channels.some(n => !Number.isFinite(n))) return [0, 0, 0];
    return channels.map(n => Math.min(255, Math.max(0, n * 255)));
  };
  const toHex = v => '#' + rgbOf(v).map(n => Math.round(n).toString(16).padStart(2, '0')).join('');
  const contrastOn = v => { const [r, g, b] = rgbOf(v); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.6 ? '#1f1c1f' : '#ffffff'; };
  function themeSources() {
    const root = getComputedStyle(document.documentElement);
    let custom = {};
    try { custom = JSON.parse(ls.get(themeKey()) || '{}') || {}; } catch {}
    return THEME_KEYS.map(k => {
      const fromConfig = (script && script.dataset[k]) || (cfg.theme && cfg.theme[k]) || '';
      const fromSite = SITE_PROPS[k].map(n => root.getPropertyValue(n).trim()).find(isColor) || '';
      return { key: k, custom: isColor(custom[k]) ? custom[k].trim() : '', config: isColor(fromConfig) ? fromConfig.trim() : '', site: fromSite };
    });
  }
  const resolvedTheme = () => {
    const v = {};
    themeSources().forEach(t => { v[t.key] = t.custom || t.config || t.site || THEME_DEFAULTS[t.key]; });
    if (!v.tertiary) v.tertiary = contrastOn(v.secondary);
    return v;
  };
  function applyTheme() {
    const v = resolvedTheme();
    let style = document.getElementById('cl-theme');
    if (!style) { style = document.createElement('style'); style.id = 'cl-theme'; document.head.append(style); }
    style.textContent = `.cl-ui.cl-ui{--cl-primary:${v.primary};--cl-secondary:${v.secondary};--cl-tertiary:${v.tertiary};--cl-accent-fg:${contrastOn(v.primary)}}`;
  }
  function saveTheme(values) {
    const clean = {};
    THEME_KEYS.forEach(k => { if (isColor(values[k])) clean[k] = values[k].trim(); });
    ls.set(themeKey(), Object.keys(clean).length ? JSON.stringify(clean) : '');
    applyTheme();
  }
  let themeOpen = false;
  let nameDraft = '';
  let wantNameFocus = false;
  // ── holidays: the status dot becomes a small icon on the day ──────────────────
  const HOLIDAY_ICONS = {
    halloween: '<path d="M11 3h2v4h-2z"/><path d="M8 7c-3.3 0-6 3.1-6 7s2.7 7 6 7c1.5 0 2.9-.5 4-1.4 1.1.9 2.5 1.4 4 1.4 3.3 0 6-3.1 6-7s-2.7-7-6-7c-1.5 0-2.9.5-4 1.4C10.9 7.5 9.5 7 8 7z"/><path d="M9.2 8.6c-1.1 2.2-1.1 8.6 0 10.8M14.8 8.6c1.1 2.2 1.1 8.6 0 10.8" stroke="var(--cl-bg)" stroke-width="1.3" fill="none" stroke-linecap="round"/>',
    valentines: '<path d="M12 21s-7.5-4.6-9.6-9.3C1 8.6 3.2 5 6.6 5c2 0 3.6 1 4.4 2.4C11.8 6 13.4 5 15.4 5c3.4 0 5.6 3.6 4.2 6.7C19.5 16.4 12 21 12 21z"/>',
    stpatricks: '<circle cx="12" cy="7" r="3.6"/><circle cx="7.2" cy="12.2" r="3.6"/><circle cx="16.8" cy="12.2" r="3.6"/><path d="M11 14h2l.6 7h-3.2z"/>',
    july4: '<path d="M12 2l2.9 6.6 7.1.6-5.4 4.7 1.7 7-6.3-3.8L5.7 21l1.7-7L2 9.2l7.1-.6z"/>',
    thanksgiving: '<path d="M3 14.5a9 9 0 0 1 18 0z"/><circle cx="3.8" cy="10.7" r="2.5"/><circle cx="7.2" cy="6.9" r="2.5"/><circle cx="12" cy="5.5" r="2.5"/><circle cx="16.8" cy="6.9" r="2.5"/><circle cx="20.2" cy="10.7" r="2.5"/><path d="M9.8 12.5L4.9 8.1M11.2 11.6L9.4 5.4M12.8 11.6l1.8-6.2M14.2 12.5l4.9-4.4" stroke="var(--cl-bg)" stroke-width="1.8" fill="none" stroke-linecap="round"/><ellipse cx="12.8" cy="17.3" rx="5.4" ry="4.2"/><circle cx="5.4" cy="14.6" r="2.5"/><path d="M3.2 13.8l-2.6 1 2.6 1z"/>',
    christmas: '<path d="M12 2l4.5 6.5h-2.6l3.8 5h-2.5l3.8 5.5H5l3.8-5.5H6.3l3.8-5H7.5z"/><path d="M10.5 19h3v3h-3z"/>',
    newyear: '<path d="M12 1.5l2.2 7.3 7.3 2.2-7.3 2.2L12 20.5l-2.2-7.3-7.3-2.2 7.3-2.2z"/>'
  };
  const nthWeekday = (year, month, weekday, n) => { const d = new Date(year, month, 1); const offset = (weekday - d.getDay() + 7) % 7; return 1 + offset + (n - 1) * 7; };
  // Each holiday shows the day before, the day of, and the day after.
  function holidayFor(date) {
    const today = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    const dates = y => [
      ['halloween', new Date(y, 9, 31)], ['valentines', new Date(y, 1, 14)], ['stpatricks', new Date(y, 2, 17)], ['july4', new Date(y, 6, 4)],
      ['thanksgiving', new Date(y, 10, nthWeekday(y, 10, 4, 4))], ['christmas', new Date(y, 11, 25)], ['newyear', new Date(y, 0, 1)]
    ];
    for (const y of [today.getFullYear() - 1, today.getFullYear(), today.getFullYear() + 1]) {
      for (const [name, d] of dates(y)) if (Math.abs(today - d) <= 864e5) return name;
    }
    return '';
  }
  const holidaySetting = (script && script.dataset.holiday) || (cfg.holiday !== undefined ? String(cfg.holiday) : '');
  const holiday = holidaySetting === 'off' ? '' : HOLIDAY_ICONS[holidaySetting] ? holidaySetting : holidayFor(new Date());
  function statusDot() {
    if (!holiday) return el('span', { class: 'cl-dot' });
    const dot = el('span', { class: 'cl-dot cl-dot-icon', title: 'Happy ' + ({ halloween: 'Halloween', valentines: "Valentine's Day", stpatricks: "St. Patrick's Day", july4: 'Fourth of July', thanksgiving: 'Thanksgiving', christmas: 'holidays', newyear: 'New Year' })[holiday] + ' from CommentLayer' });
    dot.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' + HOLIDAY_ICONS[holiday] + '</svg>';
    return dot;
  }

  // "Sent" is this browser's own record of when it last copied a person their link or message. A note you
  // wrote for someone since then is "not sent": they have no way to know about it yet. A layer connected to
  // Slack tells people itself, so nothing there counts as unsent.
  const sentKey = h => ((cfg.layer && cfg.layer.id) || API) + '|' + h;
  let sentLog = {};
  try { sentLog = JSON.parse(ls.get('cl-sent') || '{}') || {}; } catch {}
  const saveSent = () => { const keys = Object.keys(sentLog); keys.slice(0, Math.max(0, keys.length - 300)).forEach(k => delete sentLog[k]); ls.set('cl-sent', JSON.stringify(sentLog)); };
  function markSent(handles) {
    const now = new Date().toISOString();
    handles.forEach(h => { delete sentLog[sentKey(h)]; sentLog[sentKey(h)] = now; });
    saveSent(); renderBar(); if (drawer) openDrawer();
  }
  // A server from before `own` existed only says `mine`.
  const wrote = c => c.own !== undefined ? c.own : c.mine;
  const unsent = c => (!wrote(c) || c.resolved || c.version !== view || (slack && slack.configured)) ? [] : assigned(c).filter(h => h !== me() && !((sentLog[sentKey(h)] || '') >= c.createdAt));
  const unsentPeople = () => [...new Set(all.flatMap(unsent))];
  let nudgeSend = false;
  // Opens the drawer on "Send review", which is where a note gets sent from.
  const showSend = e => { if (e) { e.preventDefault(); e.stopPropagation(); } bar.classList.remove('is-open'); nudgeSend = true; openDrawer(); };
  const unsentTag = h => el('span', { class: 'cl-unsent', role: 'button', tabindex: '0', text: 'not sent', title: `@${h} hasn't been sent this yet. Open Send review.`, onclick: showSend, onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') showSend(e); } });
  const chip = h => el('span', { class: 'cl-chip' + (h === me() ? ' is-me' : ''), text: '@' + h });
  const chipRow = c => { const waiting = unsent(c); return assigned(c).length ? [el('span', { class: 'cl-chips' }, assigned(c).flatMap(h => waiting.includes(h) ? [chip(h), unsentTag(h)] : [chip(h)]))] : []; };
  // Everyone a note could go to: handles already assigned in any round, the people who have written notes, and you.
  function team() {
    const map = new Map();
    const add = h => { if (h && !map.has(h)) map.set(h, { handle: h, open: 0, total: 0, assigned: false }); return map.get(h); };
    all.forEach(c => {
      assigned(c).forEach(h => { const p = add(h); p.assigned = true; if (c.version === view) { p.total++; if (!c.resolved) p.open++; } });
      add(handleOfName(c.author));
    });
    add(me());
    return [...map.values()].sort((a, b) => b.open - a.open || a.handle.localeCompare(b.handle));
  }
  function askHandle() {
    const v = prompt('Your handle on this layer. Notes assigned to it show first in your list.', me());
    if (v === null) return false;
    const h = cleanHandle(v);
    if (!h) { toast('A handle is letters, numbers, dashes or underscores, like jake or design.'); return false; }
    handle = h; ls.set('cl-handle', h);
    return true;
  }
  // Slack's own mark, in its own colors, for the items that connect a layer to Slack.
  function slackMark() {
    const s = el('span', { class: 'cl-slack-mark', 'aria-hidden': 'true' });
    s.innerHTML = '<svg viewBox="0 0 122.8 122.8"><path fill="#e01e5a" d="M25.8 77.6c0 7.1-5.8 12.9-12.9 12.9S0 84.7 0 77.6s5.8-12.9 12.9-12.9h12.9v12.9zm6.5 0c0-7.1 5.8-12.9 12.9-12.9s12.9 5.8 12.9 12.9v32.3c0 7.1-5.8 12.9-12.9 12.9s-12.9-5.8-12.9-12.9V77.6z"/><path fill="#36c5f0" d="M45.2 25.8c-7.1 0-12.9-5.8-12.9-12.9S38.1 0 45.2 0s12.9 5.8 12.9 12.9v12.9H45.2zm0 6.5c7.1 0 12.9 5.8 12.9 12.9s-5.8 12.9-12.9 12.9H12.9C5.8 58.1 0 52.3 0 45.2s5.8-12.9 12.9-12.9h32.3z"/><path fill="#2eb67d" d="M97 45.2c0-7.1 5.8-12.9 12.9-12.9s12.9 5.8 12.9 12.9-5.8 12.9-12.9 12.9H97V45.2zm-6.5 0c0 7.1-5.8 12.9-12.9 12.9s-12.9-5.8-12.9-12.9V12.9C64.7 5.8 70.5 0 77.6 0s12.9 5.8 12.9 12.9v32.3z"/><path fill="#ecb22e" d="M77.6 97c7.1 0 12.9 5.8 12.9 12.9s-5.8 12.9-12.9 12.9-12.9-5.8-12.9-12.9V97h12.9zm0-6.5c-7.1 0-12.9-5.8-12.9-12.9s5.8-12.9 12.9-12.9h32.3c7.1 0 12.9 5.8 12.9 12.9s-5.8 12.9-12.9 12.9H77.6z"/></svg>';
    return s;
  }
  const copyText = async (text, note) => { try { await navigator.clipboard.writeText(text); toast(note); } catch { prompt('Copy this', text); } };

  // Suggests handles while "@…" is being typed in a note. Arrow keys move, Enter or Tab picks, Escape closes just the list.
  function mentionAssist(ta, onChange) {
    const box = el('div', { class: 'cl-suggest', role: 'listbox', 'aria-label': 'Assign to' });
    box.hidden = true;
    let items = [], index = 0, start = -1;
    const close = () => { box.hidden = true; items = []; start = -1; };
    const pick = h => {
      const caret = ta.selectionStart;
      ta.value = ta.value.slice(0, start) + '@' + h + ' ' + ta.value.slice(caret).replace(/^ /, '');
      const pos = start + h.length + 2;
      ta.setSelectionRange(pos, pos);
      close(); ta.focus(); onChange();
    };
    const draw = () => {
      box.replaceChildren(...items.map((h, i) => el('button', { class: 'cl-suggest-item' + (i === index ? ' is-active' : ''), type: 'button', role: 'option', 'aria-selected': String(i === index), text: '@' + h, onmousedown: e => { e.preventDefault(); pick(h); } })));
      box.hidden = !items.length;
    };
    const update = () => {
      const before = ta.value.slice(0, ta.selectionStart);
      const m = before.match(/(^|[^A-Za-z0-9._%+\/-])@([A-Za-z0-9_-]{0,30})$/);
      if (!m) { close(); return; }
      start = before.length - m[2].length - 1;
      const q = m[2].toLowerCase();
      items = team().map(p => p.handle).filter(h => h.startsWith(q) && h !== q).slice(0, 6);
      index = 0;
      draw();
    };
    ta.addEventListener('input', () => { update(); onChange(); });
    ta.addEventListener('click', update);
    ta.addEventListener('blur', () => setTimeout(close, 150));
    ta.addEventListener('keydown', e => {
      if (box.hidden) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); index = (index + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length; draw(); }
      else if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === 'Tab') { e.preventDefault(); pick(items[index]); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    });
    return box;
  }

  const when = iso => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const pageLabel = p => p === '/' ? 'Home' : (p.replace(/^\//, '').split('/').filter(Boolean).map(s => s.replace(/-/g, ' ')).join(' / ') || 'Home').replace(/^\w/, c => c.toUpperCase());
  let toastTimer;
  const toast = (msg, action, ms = 2400) => {
    document.querySelectorAll('.cl-toast').forEach(t => t.remove());
    const t = el('div', { class: 'cl-toast cl-ui', text: msg });
    if (action) t.append(el('a', { class: 'cl-toast-action', href: action.href, target: '_blank', rel: 'noopener', text: action.label }));
    document.body.append(t);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.remove(), ms);
  };

  const pathFor = node => {
    if (!node || node === document.body || node === document.documentElement) return 'body';
    if (node.id) return '#' + CSS.escape(node.id);
    const parent = node.parentElement;
    const index = Array.from(parent.children).filter(c => c.tagName === node.tagName).indexOf(node) + 1;
    return pathFor(parent) + '>' + node.tagName.toLowerCase() + ':nth-of-type(' + index + ')';
  };
  // A short, human-readable hint of what was clicked: its label if it has one, else the first bit of text.
  const snippetFor = node => {
    const label = node.getAttribute('aria-label') || node.getAttribute('alt') || node.getAttribute('title') || (node.tagName === 'INPUT' && node.placeholder) || '';
    let text = label.trim();
    if (!text) {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let n; while (!text && (n = walker.nextNode())) text = n.nodeValue.replace(/\s+/g, ' ').trim();
    }
    return text.length > 120 ? text.slice(0, 117) + '…' : text;
  };
  const anchorFor = target => {
    let node = target instanceof Element ? target : target.parentElement;
    while (node && (node.namespaceURI === 'http://www.w3.org/2000/svg' || node.classList.contains('cl-ui'))) node = node.parentElement;
    return node || document.body;
  };
  const resolvePoint = c => {
    let node = null;
    try { node = document.querySelector(c.selector); } catch {}
    if (node) {
      const r = node.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return { left: r.left + window.scrollX + c.x * r.width, top: r.top + window.scrollY + c.y * r.height };
    }
    return { left: c.px || 0, top: c.py || 0 };
  };

  const bar = el('div', { class: 'cl-bar cl-ui' });
  const layer = el('div', { class: 'cl-layer cl-ui' });
  const goo = el('div', { class: 'cl-goo', 'aria-hidden': 'true' }, [el('span', { class: 'cl-goo-panel' }), el('span', { class: 'cl-goo-tab' })]);
  document.body.append(bar, layer);
  if (!document.getElementById('cl-goo-filter')) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '0'); svg.setAttribute('height', '0'); svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
    svg.innerHTML = '<filter id="cl-goo-filter"><feGaussianBlur in="SourceGraphic" stdDeviation="7" result="b"/><feColorMatrix in="b" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -10" result="g"/><feComposite in="SourceGraphic" in2="g" operator="atop"/></filter>';
    document.body.append(svg);
  }
  const sizer = new ResizeObserver(entries => {
    entries.forEach(e => {
      const t = e.target;
      if (t.classList.contains('cl-tab')) bar.style.setProperty('--cl-tab-w', t.offsetWidth + 'px');
      else { bar.style.setProperty('--cl-panel-w', t.offsetWidth + 'px'); bar.style.setProperty('--cl-panel-h', t.offsetHeight + 'px'); }
    });
  });
  // With a hovering pointer the panel opens on hover, and is-open only pins it while something needs it.
  // Hover is tracked as a class as well as :hover: the dock is rebuilt on every render, and a class keeps the new
  // panel clickable under a cursor that hasn't moved, where :hover alone can lapse and let the next click through.
  // Leaving releases the pin and any click focus (which :focus-within would otherwise hold open),
  // unless the theme form is up or the reviewer is part-way through typing.
  const hoverable = window.matchMedia('(hover: hover)');
  const unpin = () => { if (hoverable.matches) bar.classList.remove('is-open'); };
  const leaveDock = () => {
    bar.classList.remove('is-hover');
    if (!hoverable.matches || themeOpen) return;
    const focused = bar.contains(document.activeElement) ? document.activeElement : null;
    if (focused && focused.matches('input, textarea') && focused.value) return;
    closeMenu();
    if (focused) focused.blur();
    unpin();
  };
  bar.addEventListener('mouseenter', () => { if (hoverable.matches) bar.classList.add('is-hover'); });
  bar.addEventListener('mouseleave', leaveDock);
  // The browser sends no mouseleave when the hovered element was removed by a render and something then covers the
  // dock (the drawer does), so also notice the pointer arriving on anything outside it.
  document.addEventListener('mouseover', e => { if (bar.classList.contains('is-hover') && !bar.contains(e.target)) leaveDock(); });
  function mountDock(panel, tab) {
    bar.append(goo, panel, tab);
    sizer.disconnect();
    sizer.observe(panel);
    sizer.observe(tab);
  }

  function renderBar() {
    // Whether this layer tells people through Slack decides whether anything is "not sent"; ask once there is something to mark.
    if (slack === null && all.some(c => wrote(c) && assigned(c).some(h => h !== me()))) { slack = { supported: false, configured: false }; refreshSlack(); }
    const active = document.activeElement;
    const focusName = wantNameFocus || !!(active && bar.contains(active) && active.closest('.cl-name-form'));
    wantNameFocus = false;
    bar.replaceChildren();
    // Numbers follow the pins (oldest first); the open notes assigned to this reviewer are listed first.
    const here = comments.slice().sort(byCreated).map((c, i) => ({ c, n: i + 1 })).sort((a, b) => mineOpen(b.c) - mineOpen(a.c));
    bar.dataset.on = mode ? 'true' : 'false';

    const head = el('div', { class: 'cl-head' });
    if (mode && !name) {
      const input = el('input', { type: 'text', placeholder: 'Your name', maxlength: '80', 'aria-label': 'Your name' });
      input.value = nameDraft;
      input.addEventListener('input', () => { nameDraft = input.value; });
      const form = el('form', { class: 'cl-name-form', onsubmit: e => { e.preventDefault(); const v = input.value.trim(); if (!v) return; name = v; nameDraft = ''; ls.set('cl-name', v); bar.classList.remove('is-open'); renderBar(); toast('Click anywhere on the page to leave a comment.'); } }, [
        input, el('button', { class: 'cl-primary', type: 'submit', text: 'Start' })
      ]);
      head.append(el('div', { class: 'cl-head-text' }, [el('b', { text: 'Comment as' }), form, el('small', { class: 'cl-private', text: 'Private to this layer. Nothing you write here is public.' })]));
      if (focusName) setTimeout(() => input.focus(), 0);
    } else {
      const sub = el('small', { class: name ? 'cl-who-btn' : '', title: name ? 'Change name' : '', text: name ? name + (admin ? ' · admin' : '') + (mode ? ' · click anything to leave a note' : ' · private to this layer') : 'Turn on to leave a private note' });
      if (name) sub.addEventListener('click', () => { name = ''; wantNameFocus = true; if (mode) renderBar(); else setMode(true); bar.classList.add('is-open'); });
      head.append(
        el('div', { class: 'cl-head-text' }, [el('b', { text: 'Commenting' }), sub]),
        el('button', { class: 'cl-switch', type: 'button', role: 'switch', 'aria-checked': String(mode), 'aria-label': mode ? 'Turn commenting off' : 'Turn commenting on', onclick: () => setMode(!mode) }));
    }

    const list = el('div', { class: 'cl-peek-list' });
    if (!here.length) list.append(el('div', { class: 'cl-peek-empty', text: mode ? 'No notes on this page yet. Click anything to leave one.' : 'No notes on this page yet.' }));
    here.forEach(({ c, n }) => list.append(el('a', { class: 'cl-peek' + (c.resolved ? ' cl-peek-resolved' : '') + (mineOpen(c) ? ' cl-peek-mine' : ''), href: '#cl-' + c.id, onclick: e => { e.preventDefault(); bar.classList.remove('is-open'); focusComment(c.id); } }, [
      el('span', { class: 'cl-peek-n', text: String(n) }),
      el('span', { class: 'cl-peek-body' }, [
        el('span', { class: 'cl-peek-who' }, [el('b', { text: c.author }), ' · ' + when(c.createdAt)]),
        el('span', { class: 'cl-peek-text', text: c.text }),
        ...chipRow(c),
        reactionRow(c)
      ])
    ])));

    if (themeOpen) {
      const sources = themeSources();
      const fields = {};
      const draft = () => { const d = {}; THEME_KEYS.forEach(k => { d[k] = fields[k].value.trim(); }); return d; };
      const rows = sources.map(t => {
        const current = t.custom || t.config || t.site || THEME_DEFAULTS[t.key] || contrastOn(resolvedTheme().secondary);
        const origin = t.custom ? 'custom' : t.config ? 'from the embed' : t.site ? 'from this site' : t.key === 'tertiary' && !THEME_DEFAULTS.tertiary ? 'auto' : 'default';
        const swatch = el('input', { type: 'color', value: toHex(current), 'aria-label': THEME_LABELS[t.key] + ' color' });
        const hex = el('input', { type: 'text', value: t.custom ? t.custom : '', placeholder: toHex(current), maxlength: '40', 'aria-label': THEME_LABELS[t.key] + ' hex' });
        fields[t.key] = hex;
        swatch.addEventListener('input', () => { hex.value = swatch.value; });
        hex.addEventListener('input', () => { if (isColor(hex.value)) swatch.value = toHex(hex.value); });
        return el('label', { class: 'cl-theme-row' }, [
          el('span', { class: 'cl-theme-name' }, [THEME_LABELS[t.key], el('small', { text: origin })]),
          swatch, hex
        ]);
      });
      const form = el('form', { class: 'cl-theme', onsubmit: e => { e.preventDefault(); saveTheme(draft()); themeOpen = false; unpin(); renderBar(); toast('Theme saved for this site.'); } }, [
        ...rows,
        el('div', { class: 'cl-theme-actions' }, [
          el('button', { class: 'cl-primary', type: 'submit', text: 'Save' }),
          el('button', { type: 'button', text: 'Use site colors', onclick: () => { saveTheme({}); themeOpen = false; unpin(); renderBar(); } }),
          el('span', { class: 'cl-spacer' }),
          el('button', { type: 'button', text: 'Cancel', onclick: () => { themeOpen = false; unpin(); renderBar(); } })
        ])
      ]);
      mountDock(el('div', { class: 'cl-panel', role: 'group', 'aria-label': 'CommentLayer theme' }, [
        el('div', { class: 'cl-head' }, [el('div', { class: 'cl-head-text' }, [el('b', { text: 'Theme' }), el('small', { text: 'Colors for CommentLayer on ' + location.host })])]),
        form
      ]), themeTab());
      return;
    }

    const foot = el('div', { class: 'cl-foot' }, [
      (() => {
        const waiting = unsentPeople();
        if (!waiting.length) return el('button', { type: 'button', text: 'All comments', onclick: () => { bar.classList.remove('is-open'); openDrawer(); } });
        return el('button', { type: 'button', class: 'cl-has-unsent', title: `${waiting.map(h => '@' + h).join(', ')} ${waiting.length === 1 ? "hasn't" : "haven't"} been sent their notes yet`, onclick: () => showSend() }, ['All comments', el('span', { class: 'cl-dot', 'aria-label': 'Notes not sent yet' })]);
      })(),
      exportMenu('Export'),
      el('button', { type: 'button', text: 'Theme', onclick: () => { themeOpen = true; bar.classList.add('is-open'); renderBar(); } }),
      el('span', { class: 'cl-spacer' }),
      viewingOld()
        ? el('button', { class: 'cl-round', type: 'button', text: 'Viewing ' + roundLabel(view) + ' · back', title: 'Return to ' + roundLabel(currentVersion), onclick: () => setView(currentVersion) })
        : el('span', { class: 'cl-round', text: roundLabel(view).toUpperCase() })
    ]);

    mountDock(el('div', { class: 'cl-panel', role: 'group', 'aria-label': 'CommentLayer' }, [head, list, foot]), themeTab());
  }

  // Downloads through fetch and a Blob so it works whether the API is a real URL or the extension's in-process store.
  async function download(url, filename, mime) {
    try {
      const res = await doFetch(url, { method: 'GET', headers: { 'X-Comment-Token': token } });
      if (!res.ok) throw new Error('Export failed.');
      const content = mime === 'text/csv' ? await res.text() : JSON.stringify(await res.json(), null, 2);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([content], { type: mime }));
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch (err) { toast(err.message); }
  }
  // One Export button that opens a small menu: the sheet (when the layer is one), then CSV and JSON.
  let openMenu = null;
  const closeMenu = () => { if (openMenu) { const b = openMenu.parentNode && openMenu.parentNode.querySelector('[aria-expanded]'); if (b) b.setAttribute('aria-expanded', 'false'); openMenu.remove(); openMenu = null; } };
  function exportMenu(label) {
    const wrap = el('span', { class: 'cl-menu-wrap' });
    const btn = el('button', { type: 'button', text: label || 'Export', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: e => {
      e.stopPropagation();
      if (openMenu && openMenu.parentNode === wrap) { closeMenu(); btn.setAttribute('aria-expanded', 'false'); return; }
      closeMenu();
      const items = [];
      const sheetUrl = cfg.layer && cfg.layer.url;
      if (sheetUrl) items.push(el('a', { class: 'cl-menu-item', href: sheetUrl, target: '_blank', rel: 'noopener', onclick: closeMenu }, [el('b', { text: 'View in Google Sheets' }), el('small', { text: 'The layer itself. Share it from Drive.' })]));
      items.push(
        el('button', { class: 'cl-menu-item', type: 'button', onclick: () => { closeMenu(); download(`${API}.csv`, 'comments.csv', 'text/csv'); } }, [el('b', { text: 'Download CSV' }), el('small', { text: 'Every round, one row per note.' })]),
        el('button', { class: 'cl-menu-item', type: 'button', onclick: () => { closeMenu(); download(API, 'comments.json', 'application/json'); } }, [el('b', { text: 'Download JSON' }), el('small', { text: 'For scripts and imports.' })]),
        el('button', { class: 'cl-menu-item', type: 'button', onclick: () => { closeMenu(); copyDigest(); } }, [el('b', { text: 'Copy for AI' }), el('small', { text: 'This round as text, ready to paste into an assistant or a ticket.' })])
      );
      openMenu = el('div', { class: 'cl-menu cl-ui', role: 'menu' }, items);
      wrap.append(openMenu);
      btn.setAttribute('aria-expanded', 'true');
    } });
    wrap.append(btn);
    return wrap;
  }

  // A markdown digest of the round being viewed: one entry per note with the page, the element, and where on it the pin sits.
  function digest() {
    const list = all.filter(c => c.version === view);
    const pages = [...new Set(list.map(c => c.page))];
    const pct = v => Math.round(v * 100) + '%';
    const lines = [
      '# Review comments · ' + roundLabel(view),
      `${list.length} note${list.length === 1 ? '' : 's'} on ${pages.length} page${pages.length === 1 ? '' : 's'}, exported ${new Date().toISOString().slice(0, 10)}.`,
      'Each note names the page, the element that was clicked, and the point inside it (x% across, y% down). Open the page, find the element with the selector, and the pin is at that point.',
      ''
    ];
    pages.forEach(p => {
      lines.push('## ' + p, '');
      list.filter(c => c.page === p).forEach((c, i) => {
        const what = (c.tag ? '<' + c.tag + '>' : 'element') + (c.snippet ? ' "' + c.snippet + '"' : '');
        const votes = c.votes || {};
        const meta = [c.author, when(c.createdAt), c.resolved ? 'resolved' : 'open'];
        if (votes.up) meta.push(votes.up + ' up'); if (votes.down) meta.push(votes.down + ' down');
        if (assigned(c).length) meta.push('for ' + assigned(c).map(h => '@' + h).join(' '));
        lines.push(`${i + 1}. **${what}** · ${meta.join(' · ')}`, `   > ${c.text.replace(/\n/g, '\n   > ')}`, ...repliesOf(c).map(r => `   ↳ ${r.author} (${when(r.createdAt)}): ${r.text.replace(/\n/g, ' ')}`), `   selector: \`${c.selector}\` · at ${pct(c.x)}, ${pct(c.y)}` + (c.vw && c.vh ? ` · viewport ${c.vw}×${c.vh}` : ''), '');
      });
    });
    return lines.join('\n');
  }
  async function copyDigest() {
    await refresh();
    const text = digest();
    try { await navigator.clipboard.writeText(text); toast('Copied. Paste it into an assistant, a ticket, or a doc.'); } catch { prompt('Copy this text', text); }
  }

  // Votes: an up and a down arrow with counts. One vote per person, anonymous to everyone else.
  const ARROW = { up: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 14l6-6 6 6"/></svg>', down: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 10l6 6 6-6"/></svg>' };
  function reactionRow(c) {
    const row = el('span', { class: 'cl-vote', onclick: e => { e.preventDefault(); e.stopPropagation(); } });
    const votes = c.votes || { up: 0, down: 0 };
    const cast = async vote => {
      const inPop = !!row.closest('.cl-pop');
      try {
        await api('POST', `${API}/${c.id}/vote`, { vote });
        await refresh();
        if (drawer) await openDrawer();
        if (inPop) { const fresh = comments.find(x => x.id === c.id); const pin = layer.querySelector(`[data-id="${c.id}"]`); if (fresh && pin) openPop(fresh, pin); }
      } catch (err) { toast(err.message); }
    };
    ['up', 'down'].forEach(v => {
      const b = el('button', { class: 'cl-vote-btn' + (c.myVote === v ? ' is-mine' : ''), type: 'button', title: c.myVote === v ? 'Remove your vote' : (v === 'up' ? 'Upvote' : 'Downvote'), 'aria-pressed': String(c.myVote === v), onclick: () => cast(v) });
      b.innerHTML = ARROW[v];
      b.append(el('span', { text: String(votes[v] || 0) }));
      row.append(b);
    });
    return row;
  }

  // The mark: a layer with a pin, drawn in the current theme colors.
  function brandMark(size = 18) {
    const m = el('span', { class: 'cl-mark', 'aria-hidden': 'true' });
    m.innerHTML = `<svg viewBox="0 0 64 64" width="${size}" height="${size}"><rect x="8" y="28" width="48" height="28" rx="8" fill="var(--cl-surface)" stroke="currentColor" stroke-opacity=".4" stroke-width="4"/><rect x="8" y="10" width="48" height="28" rx="8" fill="var(--cl-bg)" stroke="currentColor" stroke-width="4"/><circle cx="44" cy="18" r="11" fill="var(--cl-accent)"/></svg>`;
    return m;
  }

  function themeTab() {
    const open = comments.filter(c => !c.resolved).length;
    // With a pointer that hovers, the pill is the on/off switch (the panel shows on hover anyway).
    // On touch there is no hover, so a tap opens the panel instead and the switch lives there.
    const canHover = window.matchMedia('(hover: hover)').matches;
    const tab = el('button', { class: 'cl-tab', type: 'button', title: canHover ? (mode ? 'Turn commenting off' : 'Turn commenting on') : null, 'aria-pressed': canHover ? String(mode) : null, 'aria-expanded': canHover ? null : String(bar.classList.contains('is-open')), onclick: () => {
      if (canHover) { setMode(!mode); return; }
      const o = bar.classList.toggle('is-open'); if (!o) themeOpen = false; tab.setAttribute('aria-expanded', String(o)); if (!o) renderBar();
    } }, [
      statusDot(),
      (viewingOld() ? roundLabel(view) : 'Comments') + ' ',
      el('span', { class: 'cl-count', text: `(${open})` })
    ]);
    const mine = all.filter(c => c.version === view && mineOpen(c)).length;
    if (mine) tab.append(el('span', { class: 'cl-mine', text: mine + ' for you', title: `${mine} open ${mine === 1 ? 'note' : 'notes'} assigned to @${me()} in this round` }));
    return tab;
  }

  function setMode(on) {
    mode = on;
    ss.set('cl-mode', on ? 'on' : 'off');
    layer.classList.toggle('cl-on', on);
    closePop();
    if (on && !name) { bar.classList.add('is-open'); wantNameFocus = true; }
    if (!on) unpin();
    renderBar();
    if (on) { renderPins(); if (name) toast('Click anywhere on the page to leave a comment.'); }
  }

  function renderPins() {
    // Only saved pins are redrawn. An open popover and its draft pin stay where they are, so a refresh never interrupts typing.
    layer.querySelectorAll('.cl-pin:not(.cl-draft)').forEach(p => p.remove());
    const kept = layer.firstChild;
    const ordered = comments.slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    ordered.forEach((c, i) => {
      const p = resolvePoint(c);
      const pin = el('button', { class: 'cl-pin' + (c.resolved ? ' cl-resolved' : '') + (viewingOld() ? ' cl-old' : ''), type: 'button', text: String(i + 1), title: `${c.author}: ${c.text.slice(0, 80)}`, 'data-id': c.id, onclick: e => { e.stopPropagation(); openPop(c, pin); } });
      if (repliesOf(c).length) { pin.append(el('span', { class: 'cl-pin-replies', text: String(repliesOf(c).length), 'aria-hidden': 'true' })); pin.title += ` (${countLabel(repliesOf(c).length)})`; }
      pin.style.left = p.left + 'px';
      pin.style.top = p.top + 'px';
      layer.insertBefore(pin, kept);
    });
  }

  function closePop() {
    if (activePop) { activePop.remove(); activePop = null; }
    layer.querySelectorAll('.cl-draft').forEach(d => d.remove());
    layer.querySelectorAll('.cl-active').forEach(p => p.classList.remove('cl-active'));
  }
  function placePop(pop, left, top) {
    pop.style.left = Math.max(12 + window.scrollX, Math.min(left + 18, window.scrollX + window.innerWidth - 312)) + 'px';
    pop.style.top = (top - 10) + 'px';
  }

  function openPop(c, pin) {
    closePop();
    pin.classList.add('cl-active');
    const pop = el('div', { class: 'cl-pop cl-ui', onclick: e => e.stopPropagation() });
    const meta = el('div', { class: 'cl-meta' });
    meta.append(el('b', { text: c.author }), el('span', { text: when(c.createdAt) + (c.updatedAt ? ' · edited' : '') }));
    pop.append(meta);
    if (c.version !== currentVersion) pop.append(el('div', { style: 'margin-bottom:8px' }, [el('span', { class: 'cl-round-pill', text: roundLabel(c.version) })]));
    if (c.resolved) pop.append(el('div', { style: 'margin-bottom:8px' }, [el('span', { class: 'cl-resolved-tag', text: 'Resolved' })]));
    const text = el('p', { class: 'cl-text', text: c.text });
    pop.append(text, assignRow(c), reactionRow(c), threadBlock(c));
    const actions = el('div', { class: 'cl-actions' });
    actions.append(el('button', { type: 'button', text: c.resolved ? 'Reopen' : 'Resolve', onclick: async () => {
      try { const u = await api('PATCH', `${API}/${c.id}`, { resolved: !c.resolved, by: name || undefined }); Object.assign(c, u); await refresh(); closePop(); toast(u.resolved ? 'Marked resolved.' : 'Reopened.'); } catch (err) { toast(err.message); }
    } }));
    if (c.mine) {
      actions.append(el('button', { type: 'button', text: 'Edit', onclick: () => {
        const ta = el('textarea', { maxlength: '4000' }); ta.value = c.text;
        text.replaceWith(el('div', { class: 'cl-field' }, [ta, mentionAssist(ta, () => {})])); actions.replaceChildren(
          el('button', { class: 'cl-primary', type: 'button', text: 'Save', onclick: async () => {
            const v = ta.value.trim(); if (!v) return;
            try { const u = await api('PATCH', `${API}/${c.id}`, { text: v }); Object.assign(c, u); await refresh(); openPop(c, layer.querySelector(`[data-id="${c.id}"]`)); toast('Comment updated.'); } catch (err) { toast(err.message); }
          } }),
          el('button', { type: 'button', text: 'Cancel', onclick: () => openPop(c, layer.querySelector(`[data-id="${c.id}"]`) || pin) }));
        ta.focus();
      } }));
      actions.append(el('span', { class: 'cl-spacer' }), el('button', { class: 'cl-danger', type: 'button', text: 'Delete', onclick: async () => {
        if (!confirm('Delete this comment?')) return;
        try { await api('DELETE', `${API}/${c.id}`); await refresh(); closePop(); toast('Comment deleted.'); } catch (err) { toast(err.message); }
      } }));
    }
    actions.append(el('button', { type: 'button', text: 'Close', onclick: closePop }));
    pop.append(actions);
    layer.append(pop);
    activePop = pop;
    placePop(pop, parseFloat(pin.style.left), parseFloat(pin.style.top));
  }

  // The conversation under a note. It stays closed once it has replies, so a busy note is still one line tall; the choice is remembered for the tab.
  function threadBlock(c) {
    const list = repliesOf(c);
    const key = 'cl-thread:' + c.id;
    const box = el('div', { class: 'cl-thread' });
    const body = el('div', { class: 'cl-thread-body' });
    const history = el('div', { class: 'cl-thread-list' });
    const chev = el('span', { class: 'cl-chev cl-thread-chev', 'aria-hidden': 'true' });
    const last = list[list.length - 1];
    const toggle = el('button', { class: 'cl-thread-toggle', type: 'button', 'aria-expanded': 'false', 'aria-label': list.length ? 'Show or hide the ' + countLabel(list.length) : 'Reply to this note', onclick: () => setOpen(body.hidden) }, [
      chev,
      el('span', { class: 'cl-thread-count', text: list.length ? countLabel(list.length) : 'Reply' }),
      ...(last ? [el('span', { class: 'cl-thread-last', text: 'last from ' + last.author })] : [])
    ]);
    const setOpen = on => {
      body.hidden = !on;
      box.classList.toggle('is-open', on);
      toggle.setAttribute('aria-expanded', String(on));
      ss.set(key, on ? '1' : '0');
      if (on) { const ta = body.querySelector('.cl-reply-new textarea'); if (ta && !list.length) ta.focus(); }
    };
    // Whatever changes, the note comes back from the server and its popover is drawn again, still open.
    const reload = async note => {
      Object.assign(c, note);
      await refresh();
      if (drawer) await openDrawer();
      const fresh = comments.find(x => x.id === c.id);
      const pin = layer.querySelector(`[data-id="${c.id}"]`);
      if (fresh && pin) { openPop(fresh, pin); const ta = activePop && activePop.querySelector('.cl-reply-new textarea'); if (ta) ta.focus(); }
    };
    const url = r => `${API}/${c.id}/replies` + (r ? '/' + r.id : '');

    list.forEach(r => {
      const text = el('p', { class: 'cl-reply-text', text: r.text });
      const tools = el('span', { class: 'cl-reply-tools' });
      const item = el('div', { class: 'cl-reply' }, [
        el('div', { class: 'cl-reply-meta' }, [el('b', { text: r.author }), el('span', { text: when(r.createdAt) + (r.updatedAt ? ' · edited' : '') }), tools]),
        text
      ]);
      if (r.mine) {
        tools.append(
          el('button', { class: 'cl-reply-btn', type: 'button', text: 'Edit', onclick: () => {
            const ta = el('textarea', { maxlength: '2000' }); ta.value = r.text;
            const save = async () => {
              const v = ta.value.trim(); if (!v) return;
              try { await reload(await api('PATCH', url(r), { text: v })); toast('Reply updated.'); } catch (err) { toast(err.message); }
            };
            ta.addEventListener('keydown', ev => { if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') save(); });
            text.replaceWith(el('div', { class: 'cl-field' }, [ta, mentionAssist(ta, () => {}), el('div', { class: 'cl-actions' }, [
              el('button', { class: 'cl-primary', type: 'button', text: 'Save', onclick: save }),
              el('button', { type: 'button', text: 'Cancel', onclick: () => reload({}) })
            ])]));
            tools.remove();
            ta.focus();
          } }),
          el('button', { class: 'cl-reply-btn cl-reply-del', type: 'button', text: 'Delete', onclick: async () => {
            if (!confirm('Delete this reply?')) return;
            try { await reload(await api('DELETE', url(r))); toast('Reply deleted.'); } catch (err) { toast(err.message); }
          } })
        );
      }
      history.append(item);
    });
    if (list.length) body.append(history);

    const ta = el('textarea', { placeholder: 'Reply. Type @ to bring someone in.', maxlength: '2000', rows: '2' });
    const send = async () => {
      const v = ta.value.trim(); if (!v) { ta.focus(); return; }
      if (!name) { wantNameFocus = true; renderBar(); toast('Add your name first, then reply.'); return; }
      ss.set(key, '1');
      try { await reload(await api('POST', url(), { author: name, text: v })); toast('Reply posted.'); } catch (err) { toast(err.message); }
    };
    ta.addEventListener('keydown', ev => { if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') send(); });
    body.append(el('div', { class: 'cl-reply-new cl-field' }, [ta, mentionAssist(ta, () => {}), el('div', { class: 'cl-actions' }, [el('button', { class: 'cl-primary', type: 'button', text: 'Reply', onclick: send })])]));

    box.append(toggle, body);
    setOpen(ss.get(key) === '1');
    return box;
  }

  // Who a note is for. Anyone on the layer can add or remove a person, the same as resolving.
  function assignRow(c) {
    const row = el('div', { class: 'cl-assign' });
    const list = assigned(c);
    const save = async next => {
      try {
        const had = assigned(c);
        Object.assign(c, await api('PATCH', `${API}/${c.id}`, { assignees: next, by: name || undefined }));
        const added = assigned(c).filter(h => !had.includes(h));
        if (added.length && wrote(c)) { added.forEach(h => delete sentLog[sentKey(h)]); saveSent(); }
        await refresh();
        if (drawer) await openDrawer();
        const fresh = comments.find(x => x.id === c.id);
        const pin = layer.querySelector(`[data-id="${c.id}"]`);
        if (fresh && pin) openPop(fresh, pin);
      } catch (err) { toast(err.message); }
    };
    if (list.length) row.append(el('span', { class: 'cl-assign-label', text: 'For' }));
    list.forEach(h => row.append(el('span', { class: 'cl-chip' + (h === me() ? ' is-me' : '') }, ['@' + h, el('button', { class: 'cl-chip-x', type: 'button', text: '×', title: 'Unassign @' + h, 'aria-label': 'Unassign @' + h, onclick: () => save(list.filter(x => x !== h)) })])));
    const add = el('button', { class: 'cl-chip cl-chip-add', type: 'button', text: list.length ? '+' : '+ Assign', title: 'Assign this note to someone', 'aria-label': 'Assign this note to someone', onclick: () => {
      const options = el('datalist', { id: 'cl-team-' + c.id }, team().filter(p => !list.includes(p.handle)).map(p => el('option', { value: '@' + p.handle })));
      const input = el('input', { class: 'cl-assign-input', type: 'text', placeholder: '@name', maxlength: '31', list: options.id, 'aria-label': 'Assign to', autocomplete: 'off' });
      let done = false;
      const commit = () => {
        if (done) return;
        const raw = input.value.trim();
        if (!raw) { done = true; input.replaceWith(add); options.remove(); return; }
        const h = cleanHandle(raw);
        if (!h) { toast('A handle is letters, numbers, dashes or underscores, like jake or design.'); return; }
        done = true;
        if (list.includes(h)) { input.replaceWith(add); options.remove(); return; }
        save([...list, h]);
      };
      input.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') { ev.preventDefault(); commit(); }
        else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); input.value = ''; commit(); }
      });
      input.addEventListener('change', commit);
      input.addEventListener('blur', () => setTimeout(commit, 150));
      add.replaceWith(input, options);
      input.focus();
    } });
    row.append(add);
    return row;
  }

  function openNew(e) {
    closePop();
    if (viewingOld()) { toast('You are viewing ' + roundLabel(view) + '. Switch back to ' + roundLabel(currentVersion) + ' to add comments.'); return; }
    const anchor = anchorFor(e.target);
    const r = anchor.getBoundingClientRect();
    const draft = {
      page, selector: pathFor(anchor),
      x: r.width ? (e.clientX - r.left) / r.width : 0, y: r.height ? (e.clientY - r.top) / r.height : 0,
      px: e.pageX, py: e.pageY, author: name,
      tag: anchor.tagName.toLowerCase(), snippet: snippetFor(anchor), vw: window.innerWidth, vh: window.innerHeight
    };
    const pin = el('button', { class: 'cl-pin cl-draft', type: 'button', text: '+' });
    pin.style.left = e.pageX + 'px'; pin.style.top = e.pageY + 'px';
    layer.append(pin);
    const pop = el('div', { class: 'cl-pop cl-ui', onclick: ev => ev.stopPropagation() });
    const meta = el('div', { class: 'cl-meta' }); meta.append(el('b', { text: name }), el('span', { text: 'New comment' }));
    const ta = el('textarea', { placeholder: 'What should change here? Type @ to assign it.', maxlength: '4000' });
    const assigns = el('div', { class: 'cl-assign cl-assign-draft' });
    const showAssigns = () => { const hs = handlesIn(ta.value); assigns.replaceChildren(...(hs.length ? [el('span', { class: 'cl-assign-label', text: 'Assigns to' }), ...hs.map(chip)] : [])); };
    const suggest = mentionAssist(ta, showAssigns);
    const actions = el('div', { class: 'cl-actions' }, [
      el('button', { class: 'cl-primary', type: 'button', text: 'Post', onclick: async () => {
        const v = ta.value.trim(); if (!v) { ta.focus(); return; }
        try { await api('POST', API, { ...draft, text: v }); await refresh(); closePop(); toast('Comment posted.'); } catch (err) { toast(err.message); }
      } }),
      el('button', { type: 'button', text: 'Cancel', onclick: closePop })
    ]);
    pop.append(meta, el('div', { class: 'cl-field' }, [ta, suggest]), assigns, actions);
    layer.append(pop);
    activePop = pop;
    placePop(pop, e.pageX, e.pageY);
    ta.addEventListener('keydown', ev => { if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') actions.firstChild.click(); });
    ta.focus();
  }

  let drawer = null;
  function closeDrawer() { if (drawer) { if (openMenu && drawer.contains(openMenu)) closeMenu(); drawer.remove(); drawer = null; } }
  async function openDrawer() {
    closeDrawer();
    await refresh();
    const round = all.filter(c => c.version === view);
    if (who !== '' && who !== '*me' && who !== '*none' && !round.some(c => assigned(c).includes(who))) who = '';
    const shown = round.filter(matchesWho);
    // A note keeps the number its pin has on the page, whichever filter is on.
    const pinNumber = new Map();
    const perPage = {};
    round.slice().sort(byCreated).forEach(c => { perPage[c.page] = (perPage[c.page] || 0) + 1; pinNumber.set(c.id, perPage[c.page]); });
    if (slack === null) { slack = { supported: false, configured: false }; refreshSlack(); }
    drawer = el('aside', { class: 'cl-drawer cl-ui', role: 'dialog', 'aria-label': 'All comments' });

    const head = el('div', { class: 'cl-drawer-head' }, [
      el('div', { class: 'cl-drawer-title' }, [
        el('span', { class: 'cl-kicker', text: 'All comments' }),
        el('h2', {}, [roundLabel(view) + ' ', el('span', { class: 'cl-count', text: `(${round.length})` })])
      ]),
      el('span', { class: 'cl-drawer-tools' }, [
        shareControl(),
        el('button', { class: 'cl-close', type: 'button', 'aria-label': 'Close', title: 'Close', text: '×', onclick: closeDrawer })
      ])
    ]);

    const rounds = el('div', { class: 'cl-rounds' });
    const pick = el('span', { class: 'cl-menu-wrap' });
    const chev = el('span', { class: 'cl-chev', 'aria-hidden': 'true' });
    chev.innerHTML = ARROW.down;
    const pickBtn = el('button', { type: 'button', class: 'cl-round-pick', 'aria-haspopup': 'menu', 'aria-expanded': 'false', title: versions.length > 1 ? 'Switch round' : 'The only round so far', onclick: e => {
      e.stopPropagation();
      if (openMenu && openMenu.parentNode === pick) { closeMenu(); pickBtn.setAttribute('aria-expanded', 'false'); return; }
      closeMenu();
      openMenu = el('div', { class: 'cl-menu cl-menu-rounds cl-ui', role: 'menu', 'aria-label': 'Review rounds' }, versions.slice().reverse().map(v =>
        el('button', { class: 'cl-menu-item' + (v.id === view ? ' is-active' : ''), type: 'button', role: 'menuitemradio', 'aria-checked': String(v.id === view), onclick: () => { closeMenu(); setView(v.id); openDrawer(); } }, [
          el('b', {}, [v.label + ' ', el('span', { class: 'cl-count', text: String(v.count) })]),
          el('small', { text: v.id === currentVersion ? 'Current round' : 'Started ' + when(v.createdAt) })
        ])));
      pick.append(openMenu);
      pickBtn.setAttribute('aria-expanded', 'true');
    } }, [el('span', { class: 'cl-round-pick-label', text: roundLabel(view) }), el('span', { class: 'cl-count', text: String(round.length) }), chev]);
    pick.append(pickBtn);
    rounds.append(pick, el('button', { type: 'button', class: 'cl-round-new', text: '+ New round', title: admin ? 'Start a new review round' : 'Needs the admin token', onclick: async () => {
      if (!ensureAdmin()) return;
      const label = prompt('Name for the new review round', `Round ${versions.length + 1}`);
      if (label === null) return;
      try { const r = await api('POST', VERSIONS, { label: label.trim() || undefined }); await refresh(); setView(r.id); await openDrawer(); toast(r.label + ' started. Older comments are stored under their own rounds.'); } catch (err) { adminFailed(err); }
    } }));

    const openCount = list => list.filter(c => !c.resolved).length;
    const filterBtn = (key, label, count) => el('button', { class: 'cl-filter' + (who === key ? ' is-active' : ''), type: 'button', 'aria-pressed': String(who === key), onclick: () => {
      if (key === '*me' && !me() && !askHandle()) return;
      who = key; openDrawer();
    } }, [label + ' ', el('span', { class: 'cl-count', text: String(count) })]);
    const filters = el('div', { class: 'cl-filters', role: 'group', 'aria-label': 'Whose notes to show' }, [
      filterBtn('', 'Everyone', openCount(round)),
      filterBtn('*me', 'For you', openCount(round.filter(forMe))),
      filterBtn('*none', 'Unassigned', openCount(round.filter(c => !assigned(c).length)))
    ]);
    if (who !== '' && who !== '*me' && who !== '*none') filters.append(filterBtn(who, '@' + who, openCount(round.filter(c => assigned(c).includes(who)))));

    const body = el('div', { class: 'cl-drawer-body' });
    body.append(teamBox());
    if (viewingOld()) body.append(el('p', { class: 'cl-round-note', text: 'An earlier round. Its pins show on the page while you view it; new comments go to ' + roundLabel(currentVersion) + '.' }));
    if (!shown.length) body.append(el('p', { class: 'cl-empty', text: who === '*me' ? `Nothing in this round is assigned to @${me()}.` : who === '*none' ? 'Every note in this round is assigned to someone.' : who ? `Nothing in this round is assigned to @${who}.` : viewingOld() ? 'No comments in this round.' : 'No comments in this round yet. Turn commenting on and click anything on a page.' }));
    // Page keys are paths on an embed and host + path through the extension; both must become real URLs.
    const hrefOf = p => p.startsWith('/') ? p : '//' + p;
    const itemRow = (c, withPage) => {
      const p = c.page;
      const item = el('a', { class: 'cl-item' + (c.resolved ? ' cl-item-resolved' : '') + (mineOpen(c) ? ' cl-item-mine' : ''), href: `${hrefOf(p)}#cl-${c.id}`, title: p === page ? 'Show this pin' : 'Open the page and show this pin', onclick: e => {
        if (p !== page) return;
        e.preventDefault(); closeDrawer(); focusComment(c.id);
      } }, [
        el('span', { class: 'cl-peek-n', text: String(pinNumber.get(c.id) || '') }),
        el('span', { class: 'cl-item-body' }, [
          el('span', { class: 'cl-peek-who' }, [el('b', { text: c.author }), ' · ' + when(c.createdAt) + (c.resolved ? ' · resolved' : '') + (withPage ? ' · ' + (p === page ? 'this page' : pageLabel(p)) : '')]),
          el('span', { class: 'cl-item-text', text: c.text }),
          ...chipRow(c),
          ...(repliesOf(c).length ? [el('span', { class: 'cl-item-replies', text: countLabel(repliesOf(c).length) })] : []),
          reactionRow(c)
        ])
      ]);
      if (c.mine) item.append(el('button', { class: 'cl-item-delete', type: 'button', text: 'Delete', 'aria-label': 'Delete this comment', onclick: async e => {
        e.preventDefault(); e.stopPropagation();
        if (!confirm('Delete this comment?')) return;
        try { await api('DELETE', `${API}/${c.id}`); closePop(); await openDrawer(); toast('Comment deleted.'); } catch (err) { toast(err.message); }
      } }));
      return item;
    };
    // With everyone showing, the open notes assigned to this reviewer come first, across pages; the rest follow by page.
    const first = who === '' ? shown.filter(mineOpen).sort(byCreated) : [];
    if (first.length) {
      body.append(el('div', { class: 'cl-group cl-group-mine' }, [el('span', { class: 'cl-group-name', text: 'For you · @' + me() }), el('span', { class: 'cl-group-count', text: `${first.length} open` })]));
      first.forEach(c => body.append(itemRow(c, true)));
    }
    const groups = {};
    shown.filter(c => !first.includes(c)).sort(byCreated).forEach(c => (groups[c.page] = groups[c.page] || []).push(c));
    Object.keys(groups).sort((a, b) => (a === page ? -1 : b === page ? 1 : a.localeCompare(b))).forEach(p => {
      const open = groups[p].filter(c => !c.resolved).length;
      const pageHref = hrefOf(p);
      body.append(el('div', { class: 'cl-group' }, [
        p === page
          ? el('span', { class: 'cl-group-name', text: pageLabel(p) + ' · this page' })
          : el('a', { class: 'cl-group-name', href: pageHref, title: 'Open this page', text: pageLabel(p) }),
        el('span', { class: 'cl-group-count', text: open ? `${open} open` : 'all resolved' })
      ]));
      groups[p].forEach(c => body.append(itemRow(c, false)));
    });

    const foot = el('div', { class: 'cl-drawer-foot' }, [exportMenu('Export')]);
    foot.append(el('button', { type: 'button', text: 'Rename round', onclick: async () => {
      if (!ensureAdmin()) return;
      const label = prompt('Rename this round', roundLabel(view));
      if (!label || !label.trim()) return;
      try { await api('PATCH', `${VERSIONS}/${view}`, { label: label.trim() }); await refresh(); await openDrawer(); } catch (err) { adminFailed(err); }
    } }));
    foot.append(el('span', { class: 'cl-spacer' }), el('span', { class: 'cl-round', text: `${round.filter(c => !c.resolved).length} OPEN · ${round.filter(c => c.resolved).length} RESOLVED` }));

    const brand = el('div', { class: 'cl-drawer-brand' }, [
      el('span', { class: 'cl-brand-name' }, [brandMark(), el('span', { class: 'cl-wordmark' }, [el('span', { class: 'cl-wordmark-a', text: 'comment' }), el('span', { class: 'cl-wordmark-b', text: 'Layer' })]), el('span', { class: 'cl-brand-version', text: 'v' + VERSION })]),
      el('span', { class: 'cl-spacer' }),
      el('a', { href: ABOUT_URL, target: '_blank', rel: 'noopener', text: 'About' }),
      el('a', { href: REPO_URL, target: '_blank', rel: 'noopener', text: 'GitHub' }),
      el('button', { type: 'button', text: 'Settings', onclick: () => { closeDrawer(); themeOpen = true; bar.classList.add('is-open'); renderBar(); } })
    ]);
    drawer.append(head, rounds, filters, body, foot, brand);
    document.body.append(drawer);
    requestAnimationFrame(() => drawer && drawer.classList.add('is-in'));
    if (nudgeSend) { nudgeSend = false; const send = drawer.querySelector('.cl-send'); if (send) { send.scrollIntoView({ block: 'nearest' }); send.focus({ preventScroll: true }); } }
  }

  // Share: a join link for an extension layer, or the page itself for an embed.
  const JOIN_URL = (cfg.layer && cfg.layer.joinUrl) || 'https://commentlayer.summitml.com/join';
  const layerName = () => (cfg.layer && cfg.layer.name) || location.host;
  const urlOf = p => p.startsWith('/') ? location.origin + p : location.protocol + '//' + p;
  const openFor = h => all.filter(c => c.version === view && !c.resolved && assigned(c).includes(h)).sort(byCreated);
  // One person's link: it joins them to the layer under their handle and opens the page of their first open note.
  // On an embed there is nothing to join, so it is the page itself with the handle on the end.
  function personalLink(h) {
    const first = openFor(h)[0];
    const to = urlOf(first ? first.page : page) + '#cl-as=' + h;
    const L = cfg.layer;
    const tail = `&name=${encodeURIComponent(L && L.name || 'Review layer')}&as=${h}&to=${encodeURIComponent(to)}`;
    if (L && L.type === 'hosted' && L.layerId && L.key) return `${JOIN_URL}#layer=${encodeURIComponent(L.layerId)}&key=${encodeURIComponent(L.key)}${tail}`;
    if (L && L.type === 'backend' && L.api) return `${JOIN_URL}#api=${encodeURIComponent(L.api)}${tail}`;
    return to;
  }
  const noteLine = (c, i) => `${i + 1}. ${c.page}: "${c.text.replace(/\s+/g, ' ').slice(0, 140)}${c.text.length > 140 ? '…' : ''}" (${c.author})`;
  function messageFor(h) {
    const mine = openFor(h);
    const lines = [`@${h}: ${mine.length} open ${mine.length === 1 ? 'note' : 'notes'} for you in ${roundLabel(view)} of ${layerName()}.`, ''];
    mine.slice(0, 10).forEach((c, i) => lines.push(noteLine(c, i)));
    if (mine.length > 10) lines.push(`…and ${mine.length - 10} more.`);
    lines.push('', 'Your list: ' + personalLink(h));
    return lines.join('\n');
  }
  function summaryText() {
    const open = all.filter(c => c.version === view && !c.resolved);
    const lines = [`${layerName()} · ${roundLabel(view)}: ${open.length} open ${open.length === 1 ? 'note' : 'notes'}.`, ''];
    team().filter(p => p.open).forEach(p => lines.push(`@${p.handle}: ${p.open} open`, personalLink(p.handle), ''));
    const loose = open.filter(c => !assigned(c).length).length;
    if (loose) lines.push(`Unassigned: ${loose} open`);
    return lines.join('\n').trim();
  }
  // How this layer is connected to Slack: `kind` is 'app' (installed from Slack, with a channel picked there),
  // 'webhook' (a pasted incoming webhook) or null; `app` says whether the backend has a Slack app to install at all.
  const slackState = r => ({ supported: true, configured: !!r.configured, kind: r.kind || (r.configured ? 'webhook' : null), app: !!r.app, channel: r.channel || '', team: r.team || '' });
  function refreshSlack() {
    return api('GET', BASE + '/hook').then(r => { slack = slackState(r); renderBar(); if (drawer) openDrawer(); }).catch(() => {});
  }
  const slackWhere = () => (slack.kind === 'app' && slack.channel ? `${slack.channel}${slack.team ? ' in ' + slack.team : ''}` : 'the channel this layer is connected to');
  async function connectSlack() {
    const url = prompt(slack.configured ? 'Paste a new Slack incoming webhook URL, or leave this empty to disconnect Slack.' : 'Paste a Slack incoming webhook URL (https://hooks.slack.com/services/…). New assignments on this layer will post to its channel.', '');
    if (url === null) return;
    try {
      slack = slackState(await api('POST', BASE + '/hook', { url: url.trim() }));
      toast(slack.configured ? 'Slack connected. A test message was posted to the channel.' : 'Slack disconnected.');
      if (drawer) openDrawer();
    } catch (err) { toast(err.message, null, 5000); }
  }
  // Installing the Slack app happens on Slack's own pages, in a new tab. The tab is opened at once, while the
  // click still counts as the person's, and pointed at the install link when it arrives.
  async function addToSlack() {
    const tab = window.open('', '_blank');
    try {
      const r = await api('POST', BASE + '/slack/start');
      if (tab) { tab.opener = null; tab.location.href = r.url; toast('Finish in the Slack tab: pick a channel and allow.', null, 6000); }
      else copyText(r.url, 'Your browser blocked the new tab. The install link is copied: paste it into a new tab within ten minutes.');
      // Coming back to this tab is the sign that the install tab was dealt with.
      const back = () => { if (document.visibilityState !== 'visible') return; document.removeEventListener('visibilitychange', back); refreshSlack().then(() => { if (slack.kind === 'app') toast(`Slack connected: new assignments post to ${slackWhere()}.`, null, 5000); }); };
      document.addEventListener('visibilitychange', back);
    } catch (err) { if (tab) tab.close(); toast(err.message, null, 5000); }
  }
  async function disconnectSlack() {
    if (!confirm(`Stop posting this layer's assignments to ${slackWhere()}? The CommentLayer app stays in your Slack workspace; remove it there if you no longer want it.`)) return;
    try { slack = slackState(await api('POST', BASE + '/hook', { url: '' })); toast('Slack disconnected.'); if (drawer) openDrawer(); } catch (err) { toast(err.message, null, 5000); }
  }
  // Send review: one message per person with open notes, a summary for everyone, and Slack when the layer has it.
  function sendReviewControl() {
    const wrap = el('span', { class: 'cl-menu-wrap' });
    const btn = el('button', { class: 'cl-send' + (nudgeSend ? ' is-nudge' : ''), type: 'button', text: 'Send review', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: e => {
      e.stopPropagation();
      if (openMenu && openMenu.parentNode === wrap) { closeMenu(); return; }
      closeMenu();
      const people = team().filter(p => p.open);
      const items = people.map(p => el('button', { class: 'cl-menu-item', type: 'button', onclick: async () => { closeMenu(); await copyText(messageFor(p.handle), `Message for @${p.handle} copied, with their link.`); markSent([p.handle]); } }, [el('b', { text: 'Copy message for @' + p.handle }), el('small', { text: `${p.open} open ${p.open === 1 ? 'note' : 'notes'} in ${roundLabel(view)}, and their link.` })]));
      if (!people.length) items.push(el('div', { class: 'cl-menu-note', text: 'Nothing open is assigned in this round. Type @name in a note to assign it.' }));
      items.push(el('button', { class: 'cl-menu-item', type: 'button', onclick: async () => { closeMenu(); await copyText(summaryText(), 'Summary copied. Paste it into a channel or an email.'); markSent(people.map(p => p.handle)); } }, [el('b', { text: 'Copy summary for everyone' }), el('small', { text: 'Who has what open, with each person\'s link.' })]));
      if (slack && slack.configured) items.push(el('button', { class: 'cl-menu-item', type: 'button', onclick: async () => { closeMenu(); try { await api('POST', BASE + '/hook/summary', { version: view }); toast('Summary posted to Slack.'); markSent(people.map(p => p.handle)); } catch (err) { toast(err.message, null, 5000); } } }, [el('b', { text: 'Post summary to Slack' }), el('small', { text: 'To ' + slackWhere() + '.' })]));
      if (slack && slack.supported && admin) {
        const item = (title, note, run, mark) => items.push(el('button', { class: 'cl-menu-item' + (mark ? ' cl-with-mark' : ''), type: 'button', onclick: () => { closeMenu(); run(); } }, [...(mark ? [slackMark()] : []), el('b', { text: title }), el('small', { text: note })]));
        if (slack.kind === 'app') {
          item('Change Slack channel', 'Now posting to ' + slackWhere() + '.', addToSlack, true);
          item('Disconnect Slack', 'Stop posting this layer\'s assignments.', disconnectSlack);
        } else {
          if (slack.app) item('Add to Slack', slack.configured ? 'Replace the webhook: adds Resolve buttons and direct messages.' : 'Pick a channel. Assignments post there, and people get a message.', addToSlack, true);
          if (slack.configured) item('Change or disconnect Slack', 'New assignments post to a channel as they happen.', connectSlack);
          else if (!slack.app) item('Connect Slack', 'Post new assignments to a channel as they happen.', connectSlack);
        }
      }
      openMenu = el('div', { class: 'cl-menu cl-menu-down cl-ui', role: 'menu' }, items);
      wrap.append(openMenu);
      btn.setAttribute('aria-expanded', 'true');
    } });
    wrap.append(btn);
    return wrap;
  }
  // Send to team: everyone with something assigned, how much of it is open, and a link to send them.
  function teamBox() {
    const people = team().filter(p => p.assigned);
    const waiting = unsentPeople();
    const box = el('div', { class: 'cl-team' }, [el('div', { class: 'cl-team-head' }, [el('span', { class: 'cl-group-name', text: 'Send to team' }), sendReviewControl()])]);
    if (!people.length) box.append(el('p', { class: 'cl-team-hint', text: 'Type @name in a note to assign it. Everyone you assign shows up here with a link to send them; it opens the layer with their notes first.' }));
    people.forEach(p => box.append(el('div', { class: 'cl-team-row' }, [
      el('button', { class: 'cl-team-who' + (p.handle === me() ? ' is-me' : ''), type: 'button', text: '@' + p.handle, title: `Show the notes assigned to @${p.handle}`, onclick: () => { who = p.handle === me() ? '*me' : p.handle; openDrawer(); } }),
      el('span', { class: 'cl-team-count' }, [p.open ? `${p.open} open` : p.total ? 'all resolved' : 'none in this round', ...(waiting.includes(p.handle) ? [' · ', el('span', { class: 'cl-unsent is-flat', text: 'not sent' })] : [])]),
      el('button', { class: 'cl-team-copy', type: 'button', text: 'Copy link', title: `Copy a link that opens this layer for @${p.handle}, their notes first`, onclick: async () => { await copyText(personalLink(p.handle), `Link for @${p.handle} copied. It opens this layer with their notes first.`); markSent([p.handle]); } })
    ])));
    box.append(el('div', { class: 'cl-team-you' }, [
      me() ? 'You are ' : 'You have no handle yet. ',
      ...(me() ? [el('b', { text: '@' + me() }), ' · '] : []),
      el('button', { type: 'button', text: me() ? 'change' : 'Choose one', onclick: () => { if (askHandle()) { renderBar(); openDrawer(); } } })
    ]));
    return box;
  }
  function inviteText() {
    const layer = cfg.layer;
    if (layer && layer.type === 'hosted' && layer.layerId && layer.key) return { text: `${JOIN_URL}#layer=${encodeURIComponent(layer.layerId)}&key=${encodeURIComponent(layer.key)}&name=${encodeURIComponent(layer.name || 'Review layer')}`, note: 'Invite link copied. Anyone who opens it joins this layer and sees its comments.' };
    if (layer && layer.type === 'sheet' && layer.spreadsheetId) return { text: `${JOIN_URL}#sheet=${encodeURIComponent(layer.spreadsheetId)}&name=${encodeURIComponent(layer.name || 'Review layer')}`, note: 'Invite link copied. Share the sheet in Drive too, or they can\'t read it.' };
    if (layer && layer.type === 'backend' && layer.api) return { text: `${JOIN_URL}#api=${encodeURIComponent(layer.api)}&name=${encodeURIComponent(layer.name || 'Review layer')}`, note: 'Invite link copied.' };
    return { text: location.origin + location.pathname, note: 'Page link copied. Anyone who can open it can comment.' };
  }
  async function share() {
    const { text, note } = inviteText();
    try { await navigator.clipboard.writeText(text); toast(note); } catch { prompt('Copy this link', text); }
  }
  // On a sheet layer the invite is two steps, so Share opens a small menu; elsewhere it copies at once.
  function shareControl() {
    const layer = cfg.layer;
    if (!(layer && layer.type === 'sheet' && layer.url)) return el('button', { class: 'cl-share', type: 'button', text: 'Share', title: 'Copy an invite link', onclick: share });
    const wrap = el('span', { class: 'cl-menu-wrap' });
    const btn = el('button', { class: 'cl-share', type: 'button', text: 'Share', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: e => {
      e.stopPropagation();
      if (openMenu && openMenu.parentNode === wrap) { closeMenu(); btn.setAttribute('aria-expanded', 'false'); return; }
      closeMenu();
      openMenu = el('div', { class: 'cl-menu cl-menu-down cl-ui', role: 'menu' }, [
        el('button', { class: 'cl-menu-item', type: 'button', onclick: () => { closeMenu(); share(); } }, [el('b', { text: 'Copy invite link' }), el('small', { text: 'Opens a page that walks them through joining.' })]),
        el('a', { class: 'cl-menu-item', href: layer.url, target: '_blank', rel: 'noopener', onclick: closeMenu }, [el('b', { text: 'Share the sheet in Google' }), el('small', { text: 'They need access to the sheet before the invite works.' })])
      ]);
      wrap.append(openMenu);
      btn.setAttribute('aria-expanded', 'true');
    } });
    wrap.append(btn);
    return wrap;
  }

  function focusComment(id) {
    if (!mode) setMode(true);
    const target = all.find(item => item.id === id);
    if (target && target.version !== view) setView(target.version);
    const c = comments.find(item => item.id === id);
    const pin = layer.querySelector(`[data-id="${id}"]`);
    if (!c || !pin) { toast('That comment is on another page or was deleted.'); return; }
    window.scrollTo({ top: Math.max(0, parseFloat(pin.style.top) - window.innerHeight / 2), behavior: 'smooth' });
    setTimeout(() => openPop(c, pin), 350);
  }

  // The theme form and an open Export menu live in the dock; rebuilding it under them would throw away what the reviewer is doing.
  const dockBusy = () => themeOpen || (openMenu && bar.contains(openMenu));
  async function refresh() {
    try {
      const [list, info] = await Promise.all([api('GET', API), api('GET', VERSIONS)]);
      all = list;
      versions = info.versions;
      currentVersion = info.current;
      if (!versions.some(v => v.id === view)) view = currentVersion;
      comments = all.filter(c => c.page === page && c.version === view);
      if (!dockBusy()) renderBar();
      renderPins();
    } catch (err) {
      if (!dockBusy()) renderBar();
      const sheetUrl = cfg.layer && cfg.layer.url;
      if (err && err.needsAccess && sheetUrl) toast("You don't have access to this layer's sheet yet.", { label: 'Request access', href: sheetUrl + '/edit' }, 10000);
      else toast('Comments unavailable right now.');
    }
  }

  document.addEventListener('click', e => {
    if (openMenu && !e.target.closest('.cl-menu-wrap')) closeMenu();
    if (!mode) return;
    if (e.target.closest('.cl-ui')) return;
    e.preventDefault();
    e.stopPropagation();
    if (activePop) { closePop(); return; }
    if (!name) { wantNameFocus = true; renderBar(); return; }
    openNew(e);
  }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { closeMenu(); closePop(); closeDrawer(); bar.classList.remove('is-open'); if (themeOpen) { themeOpen = false; renderBar(); } } });
  let raf = 0;
  const relayout = () => { if (!mode) return; cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { renderPins(); const ta = activePop && activePop.querySelector('textarea'); if (activePop && !(ta && ta.value.trim())) closePop(); }); };
  window.addEventListener('resize', relayout);
  window.addEventListener('load', () => { if (mode) renderPins(); });
  new ResizeObserver(relayout).observe(document.body);

  const onNavigate = () => {
    const next = pageKey();
    if (next === page) return;
    page = next;
    closePop();
    closeDrawer();
    refresh();
  };
  ['pushState', 'replaceState'].forEach(k => {
    const orig = history[k];
    history[k] = function () { const r = orig.apply(this, arguments); queueMicrotask(onNavigate); return r; };
  });
  window.addEventListener('popstate', onNavigate);
  // The patches above only see pushState calls made in this script's own JavaScript world. In the browser extension that is an
  // isolated world, so a single-page app changing the address itself goes unseen. The Navigation API reports it from any world.
  if (window.navigation && window.navigation.addEventListener) window.navigation.addEventListener('currententrychange', onNavigate);
  // Quiet poll so teammates' pins show up without a reload. Skipped while something is being edited.
  setInterval(() => {
    onNavigate(); // for browsers without the Navigation API
    if (document.hidden || activePop || themeOpen || drawer || openMenu) return;
    if (bar.contains(document.activeElement)) return;
    refresh();
  }, 20000);

  applyTheme();
  renderBar();
  layer.classList.toggle('cl-on', mode);
  refresh().then(() => {
    if (adminMatch) toast('Admin mode on: you can edit or delete any comment.');
    const m = location.hash.match(/^#cl-(.+)$/);
    if (m) { setMode(true); setTimeout(() => focusComment(m[1]), 250); }
    // Someone arriving by a personal link starts on their own list. Their handle is a fair first guess at their name.
    if (asMatch && handle) { if (!name) nameDraft = handle[0].toUpperCase() + handle.slice(1); who = '*me'; openDrawer(); }
  });
}

  // Hosts can set window.CommentLayerConfig to an object or a promise of one ({ api, fetch, storage });
  // a promise that resolves to null means "not on this page". The browser extension uses this.
  const cfg = window.CommentLayerConfig;
  if (cfg && typeof cfg.then === 'function') cfg.then(c => c && init(c));
  else init(cfg || {});
})();
