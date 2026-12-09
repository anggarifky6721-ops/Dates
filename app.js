(() => {
  'use strict';

  // Nama yang tampil di aplikasi. Untuk menggantinya, tambahkan baris  APP_NAME: 'Nama Baru',  di config.js.
  // (Nama folder di Google Drive tetap "Kenangan kita" supaya data tidak terpisah dari catatan lama.)
  const APP_NAME = (window.KENANGAN_CONFIG && window.KENANGAN_CONFIG.APP_NAME) || 'Catatan Harian';
  document.title = APP_NAME;

  // ---------- util ----------
  const root = document.getElementById('app');
  const $ = (s) => document.querySelector(s);
  const el = (tag, attrs, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'style') e.style.cssText = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) {
      if (c == null || c === false) continue;
      e.append(c.nodeType ? c : document.createTextNode(String(c)));
    }
    return e;
  };

  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseIso = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const fmtLong = (s) => { const d = parseIso(s); return `${HARI[d.getDay()]}, ${d.getDate()} ${BULAN[d.getMonth()]} ${d.getFullYear()}`; };
  const MOODS = { senang: '😊', santai: '😌', seru: '🥳', baper: '🥰', romantis: '😍', lucu: '😂', kangen: '🥺', capek: '😴' };
  const moodTxt = (m) => (m ? `${MOODS[m] || ''} ${m}`.trim() : '');

  // ---------- tampilan (tema) — disimpan di perangkat ini ----------
  const TAMPILAN_KEY = 'catatan-tampilan';
  const PALET = [
    ['kuning', 'Kuning', '#FFD43B'], ['pink', 'Pink', '#FF9EC4'], ['biru', 'Biru', '#7CC4FF'], ['hijau', 'Hijau', '#8EDB9A'],
    ['ungu', 'Ungu', '#B9A2FF'], ['oranye', 'Oranye', '#FFAE5C'],
    ['pelangi', 'Mejikuhibiniu', 'linear-gradient(90deg,#ff5d5d,#ffb54d,#ffe14d,#6bd66b,#4dc3ff,#7a6bff,#d86bff)'],
  ];
  const POLA = [['polos', 'Polos'], ['polkadot', 'Polkadot'], ['garis', 'Garis'], ['kotak', 'Buku'], ['hati', 'Hati'], ['bintang', 'Bintang'], ['konfeti', 'Konfeti']];
  const tampilan = { palet: 'kuning', pola: 'polos', kalender: 'samping' };
  try { Object.assign(tampilan, JSON.parse(localStorage.getItem(TAMPILAN_KEY) || '{}')); } catch (_) { /* pakai bawaan */ }
  if (!PALET.some((x) => x[0] === tampilan.palet)) tampilan.palet = 'kuning';
  if (!POLA.some((x) => x[0] === tampilan.pola)) tampilan.pola = 'polos';
  if (!['samping', 'bawah'].includes(tampilan.kalender)) tampilan.kalender = 'samping';
  function terapkanTampilan() {
    document.documentElement.dataset.palet = tampilan.palet;
    document.documentElement.dataset.pola = tampilan.pola;
    const warna = (PALET.find((x) => x[0] === tampilan.palet) || PALET[0])[2];
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', warna.startsWith('#') ? warna : '#ffb54d');
  }
  function simpanTampilan() {
    try { localStorage.setItem(TAMPILAN_KEY, JSON.stringify(tampilan)); } catch (_) { /* tidak wajib */ }
    terapkanTampilan();
  }
  terapkanTampilan();
  const VIDEO_EXT = ['mp4', 'mov', 'webm', 'm4v'];

  const state = { month: new Date(), selected: iso(new Date()), query: '', scope: 'all', entries: [], syncing: false, placeSort: 'bintang', placeMin: 0, mood: '' };
  let animate = true;  // animasi masuk halaman; dimatikan saat sinkron otomatis supaya layar tidak berkedip
  state.month.setDate(1);

  const byId = (id) => state.entries.find((e) => e.id === id);
  const upsert = (entry) => {
    const i = state.entries.findIndex((e) => e.id === entry.id);
    if (i >= 0) state.entries[i] = entry; else state.entries.push(entry);
  };

  const highlight = (text) => {
    const out = []; let on = false;
    for (const part of String(text).split(/(\u0001|\u0002)/)) {
      if (part === '\u0001') on = true;
      else if (part === '\u0002') on = false;
      else if (part) out.push(on ? el('mark', {}, part) : part);
    }
    return out;
  };
  const stars = (n) => el('span', { 'aria-label': `Rating ${n} dari 5`, role: 'img' }, '★'.repeat(n), el('span', { style: 'opacity:.25' }, '★'.repeat(5 - n)));

  // ---------- pencarian (di browser) ----------
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const WORD = /[\p{L}\p{N}]+/gu;
  const FIELDS = { all: ['judul', 'lokasi', 'alamat', 'catatan_tempat', 'bahas', 'fun_fact', 'tags'], lokasi: ['lokasi', 'alamat'], tag: ['tags'] };

  function fieldText(entry, f) { return f === 'tags' ? (entry.tags || []).join(' ') : String(entry[f] || ''); }

  function searchEntries(query, scope) {
    const tokens = (norm(query).match(WORD) || []).slice(0, 8);
    if (!tokens.length) return [];
    const fields = FIELDS[scope] || FIELDS.all;
    const results = [];
    for (const e of state.entries) {
      const words = new Set();
      for (const f of fields) for (const w of norm(fieldText(e, f)).match(WORD) || []) words.add(w);
      const list = [...words];
      if (!tokens.every((t) => list.some((w) => w.startsWith(t)))) continue;
      results.push({ entry: e, snippet: makeSnippet(e, fields, tokens) });
    }
    return results.sort((a, b) => b.entry.tanggal.localeCompare(a.entry.tanggal));
  }

  function markWords(text, tokens) {
    // Normalisasi menjaga panjang kalau tidak ada diakritik; kalau berbeda, tampilkan tanpa sorotan.
    const n = norm(text);
    if (n.length !== text.length) return text;
    const marks = [];
    for (const m of n.matchAll(WORD)) if (tokens.some((t) => m[0].startsWith(t))) marks.push([m.index, m.index + m[0].length]);
    if (!marks.length) return null;
    const start = Math.max(0, marks[0][0] - 40);
    const end = Math.min(text.length, marks[0][1] + 70);
    let out = start > 0 ? '…' : '';
    let pos = start;
    for (const [a, b] of marks) {
      if (b <= start || a >= end) continue;
      out += text.slice(pos, Math.max(a, start)) + '\u0001' + text.slice(Math.max(a, start), Math.min(b, end)) + '\u0002';
      pos = Math.min(b, end);
    }
    return out + text.slice(pos, end) + (end < text.length ? '…' : '');
  }

  function makeSnippet(entry, fields, tokens) {
    for (const f of fields) {
      const out = markWords(fieldText(entry, f), tokens);
      if (out) return out;
    }
    return fieldText(entry, fields[0]).slice(0, 100);
  }

  // ---------- kerangka ----------
  const ikon = (emoji) => el('span', { class: 'em', 'aria-hidden': 'true' }, emoji);

  // Tombol menu digambar langsung (bukan dari font ikon) supaya tetap muncul saat sinyal jelek.
  const garisMenu = () => {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '22'); svg.setAttribute('height', '22'); svg.setAttribute('aria-hidden', 'true');
    for (const y of [6, 12, 18]) {
      const l = document.createElementNS(ns, 'line');
      l.setAttribute('x1', '4'); l.setAttribute('x2', '20'); l.setAttribute('y1', y); l.setAttribute('y2', y);
      l.setAttribute('stroke', 'currentColor'); l.setAttribute('stroke-width', '2.6'); l.setAttribute('stroke-linecap', 'round');
      svg.append(l);
    }
    return svg;
  };

  // Popup di tengah layar. Muncul membesar dengan sedikit memantul, dihiasi emoji yang melayang.
  let tutupPopup = null;
  function popup(title, content, emoji = '✨', hias = ['✨', '💛', '⭐']) {
    if (tutupPopup) tutupPopup();
    const ov = el('div', { class: 'ov on', onclick: () => tutup() });
    const box = el('div', { class: 'pop', role: 'dialog', 'aria-label': title },
      ...hias.map((h, i) => el('span', { class: 'hias h' + (i + 1), 'aria-hidden': 'true' }, h)),
      el('div', { class: 'pop-kepala' }, el('h2', {}, el('span', { class: 'em goyang', 'aria-hidden': 'true' }, emoji), ' ', title), el('button', { class: 'ib', 'aria-label': 'Tutup', onclick: () => tutup() }, '✕')),
      content);
    const onkey = (e) => { if (e.key === 'Escape') tutup(); };
    function tutup() {
      document.removeEventListener('keydown', onkey);
      ov.classList.remove('on'); box.classList.remove('on');
      setTimeout(() => { ov.remove(); box.remove(); }, 300);
      if (tutupPopup === tutup) tutupPopup = null;
    }
    tutupPopup = tutup;
    document.addEventListener('keydown', onkey);
    document.body.append(ov, box);
    requestAnimationFrame(() => box.classList.add('on'));
    return tutup;
  }

  // Hujan konfeti emoji, dipakai saat catatan tersimpan.
  function konfeti() {
    const set = ['🎉', '💛', '✨', '💖', '⭐', '🌈'];
    const wadah = el('div', { class: 'konfeti-wadah', 'aria-hidden': 'true' });
    for (let i = 0; i < 26; i++) {
      wadah.append(el('span', { class: 'konfeti', style: `left:${Math.round(Math.random() * 100)}%;animation-delay:${(Math.random() * 0.5).toFixed(2)}s;animation-duration:${(1.4 + Math.random() * 1.2).toFixed(2)}s;font-size:${16 + Math.round(Math.random() * 14)}px` }, set[i % set.length]));
    }
    document.body.append(wadah);
    setTimeout(() => wadah.remove(), 3200);
  }

  // Menu geser dari kanan.
  const chrome = (() => {
    const ov = el('div', { class: 'ov', onclick: () => tutupMenu() });
    const item = (icon, label, fn, attrs = {}) => el('button', { class: 'mi', onclick: () => { tutupMenu(); setTimeout(fn, 120); }, ...attrs }, ikon(icon), el('span', {}, label));
    const side = el('nav', { class: 'side', 'aria-label': 'Menu' },
      item('📅', 'Kalender', () => showCalendarPopup()),
      item('🔍', 'Cari', () => showSearchPopup()),
      item('✨', 'Fun fact tentang dia', () => showFunFacts()),
      item('📍', 'Tempat dan rating', () => showPlaces()),
      item('🏷️', 'Tag dan mood', () => showTags()),
      item('🎨', 'Tampilan', () => showTampilanPopup()),
      el('div', { class: 'garis' }),
      item('🔄', 'Segarkan', () => sync(true), { id: 'segarkan' }),
      item('🚪', 'Keluar', async () => { if (confirm('Keluar dari Google Drive di HP ini? Data di Drive tetap aman.')) { await Drive.signOut(); state.entries = []; showStart(); } }));
    side.querySelectorAll('.mi').forEach((b, i) => b.style.transitionDelay = (0.05 + i * 0.05) + 's');
    document.body.append(ov, side);
    function tutupMenu() { side.classList.remove('on'); ov.classList.remove('on'); }
    function bukaMenu() { side.classList.add('on'); ov.classList.add('on'); }
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') tutupMenu(); });
    return { bukaMenu, tutupMenu };
  })();

  function shell(content) {
    root.replaceChildren(el('div', { class: 'wrap' },
      el('div', { class: 'topbar' },
        el('h1', { onclick: showCalendar, role: 'button', tabindex: '0', onkeydown: (e) => { if (e.key === 'Enter') showCalendar(); } }, APP_NAME),
        el('button', { class: 'ib', id: 'menu-btn', 'aria-label': 'Buka menu', onclick: chrome.bukaMenu }, garisMenu())),
      el('div', { class: 'halaman' + (animate ? '' : ' tanpa-anim') }, content)));
  }

  function showError(err) {
    if (err instanceof Drive.AuthError) { showStart(err.message); return true; }
    return false;
  }

  // ---------- mulai / sambungkan ----------
  function showStart(message) {
    if (!Drive.isConfigured()) {
      root.replaceChildren(el('div', { class: 'wrap tengah' },
        el('h1', { style: 'font-size:34px;font-weight:800' }, APP_NAME),
        el('div', { class: 'card' }, el('p', { style: 'margin:0' }, 'Aplikasi belum disambungkan ke Google. Isi Client ID di berkas config.js, caranya ada di PANDUAN.md (langkah 2).'))));
      return;
    }
    const msg = el('div', { class: 'pesan', role: 'alert' }, message || '');
    const btn = el('button', { class: 'btn utama', onclick: async () => {
      msg.textContent = '';
      try { await Drive.connect(); await boot(); } catch (x) { msg.textContent = x.message; }
    } }, Drive.wasConnected() ? 'Sambungkan lagi' : 'Sambungkan Google Drive');
    root.replaceChildren(el('div', { class: 'wrap tengah' },
      el('h1', { style: 'font-size:34px;font-weight:800' }, APP_NAME),
      el('div', { class: 'card form' },
        el('p', { style: 'margin:0' }, 'Catatan, foto, dan videomu disimpan di folder "Kenangan kita" di Google Drive-mu sendiri.'),
        msg, btn)));
  }

  async function boot() {
    state.entries = await Drive.cachedEntries();
    showCalendar();
    sync(false);
  }

  async function sync(manual) {
    if (state.syncing) return;
    state.syncing = true;
    const btn = $('#segarkan span'); if (btn) btn.textContent = 'Menyinkron…';
    try {
      state.entries = await Drive.syncEntries();
      if (!$('form.form')) { animate = false; try { rerender(); } finally { animate = true; } }  // jangan ganggu form yang sedang diisi
    } catch (x) {
      if (x instanceof Drive.AuthError) {
        if (state.entries.length) banner(x.message); else showStart(x.message);
      } else if (manual) alert('Gagal menyinkron: ' + x.message);
    } finally {
      state.syncing = false;
      const b = $('#segarkan span'); if (b) b.textContent = 'Segarkan';
    }
  }

  function banner(message) {
    const wrap = $('.wrap');
    if (!wrap || $('#banner')) return;
    const box = el('div', { class: 'gelap', id: 'banner', role: 'alert', style: 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between' },
      el('span', {}, message + ' Catatan yang tersimpan di HP ini tetap bisa dibaca.'),
      el('button', { class: 'btn kecil', onclick: async () => {
        try { await Drive.connect(); box.remove(); sync(true); } catch (x) { box.firstChild.textContent = x.message; }
      } }, 'Sambungkan lagi'));
    wrap.prepend(box);
  }

  let current = showCalendar;
  const rerender = () => current();

  // ---------- kalender ----------
  function entryItem(e) {
    const cover = (e.media || []).find((m) => m.kind === 'foto');
    const thumb = el('div', { class: 'thumb' });
    if (cover) loadImage(cover.id).then((url) => { if (url && thumb.isConnected) thumb.replaceWith(el('img', { class: 'thumb', src: url, alt: '' })); });
    return el('button', { class: 'item', onclick: () => showDetail(e.id) }, thumb,
      el('div', {},
        el('div', { class: 'judul' }, e.judul),
        el('div', { class: 'sub' }, [e.lokasi, e.rating ? '★'.repeat(e.rating) : '', moodTxt(e.mood)].filter(Boolean).join(' · '))));
  }

  // Sel tanggal. Tanggal yang punya foto menampilkan foto kecilnya.
  function monthCells(y, m, byDate, onpick, selected) {
    const ym = `${y}-${pad(m + 1)}`;
    const today = iso(new Date());
    const offset = (new Date(y, m, 1).getDay() + 6) % 7;
    const total = new Date(y, m + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < offset; i++) cells.push(el('div', { class: 'tgl kosong' }));
    for (let d = 1; d <= total; d++) {
      const key = `${ym}-${pad(d)}`;
      const list = byDate[key];
      const cover = list && list.flatMap((e) => e.media || []).find((x) => x.kind === 'foto');
      const btn = el('button', {
        class: ['tgl', list ? 'ada' : '', cover ? 'foto' : '', key === today ? 'hariini' : '', key === selected ? 'dipilih' : ''].join(' '),
        'aria-label': fmtLong(key) + (list ? ', ada catatan' : ''), onclick: () => onpick(key),
      }, el('span', { class: 'no' }, d), (() => { const mo = list && list.map((x) => x.mood).find(Boolean); return mo ? el('span', { class: 'mood-em', 'aria-hidden': 'true' }, MOODS[mo] || '') : null; })());
      if (cover) loadImage(cover.id).then((url) => { if (url && btn.isConnected) btn.prepend(el('img', { class: 'tgl-foto', src: url, alt: '' })); });
      cells.push(btn);
    }
    return cells;
  }
  const indexByDate = () => { const o = {}; for (const e of state.entries) (o[e.tanggal] ||= []).push(e); return o; };

  function showCalendarPopup() {
    let mo = new Date(state.month.getFullYear(), state.month.getMonth(), 1);
    const box = el('div', {});
    let tutup;
    const draw = () => {
      const y = mo.getFullYear(), m = mo.getMonth();
      const geser = (n) => { mo = new Date(y, m + n, 1); draw(); };
      box.replaceChildren(
        el('div', { class: 'hdr-bulan' },
          el('button', { class: 'btn kecil', 'aria-label': 'Bulan sebelumnya', onclick: () => geser(-1) }, '‹'),
          el('h3', { style: 'font-size:18px;font-weight:800' }, `${BULAN[m]} ${y}`),
          el('button', { class: 'btn kecil', 'aria-label': 'Bulan berikutnya', onclick: () => geser(1) }, '›')),
        el('div', { class: 'hari' }, ['S', 'S', 'R', 'K', 'J', 'S', 'M'].map((h) => el('span', {}, h))),
        el('div', { class: 'grid' }, monthCells(y, m, indexByDate(), (key) => { state.selected = key; state.month = new Date(y, m, 1); tutup(); showCalendar(); }, state.selected)),
        el('p', { class: 'label', style: 'margin:12px 0 0' }, 'Ketuk tanggal untuk melihat catatannya.'));
    };
    draw();
    tutup = popup('Kalender', box, '📅', ['💛', '✨', '🌼']);
  }

  function showSearchPopup() {
    const input = el('input', { type: 'search', 'aria-label': 'Cari kenangan', placeholder: 'Cari topik atau tempat', value: state.query });
    let tutup;
    const cari = (q) => { state.query = q.trim(); if (state.query) { tutup(); showSearch(); } };
    const form = el('form', { class: 'cari', onsubmit: (e) => { e.preventDefault(); cari(input.value); } }, ikon('🔍'), input);
    const tags = new Map();
    for (const e of state.entries) for (const t of e.tags || []) tags.set(t, (tags.get(t) || 0) + 1);
    const top = [...tags].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t]) => t);
    tutup = popup('Cari', el('div', {}, form,
      top.length
        ? el('div', { style: 'margin-top:12px' }, el('div', { class: 'label' }, 'Sering muncul'), el('div', { class: 'chips', style: 'margin-top:6px' }, top.map((t) => el('button', { type: 'button', class: 'chip', style: 'border:0;cursor:pointer', onclick: () => cari(t) }, '#' + t))))
        : el('p', { class: 'label', style: 'margin:10px 2px 0' }, 'Contoh: deeptalk, kesukaan, Jakarta.')), '🔍', ['💭', '✨', '💛']);
    setTimeout(() => input.focus(), 350);
  }

  function showTampilanPopup() {
    const box = el('div', { class: 'kolom' });
    const draw = () => {
      box.replaceChildren(
        el('div', {}, el('div', { class: 'label' }, 'Warna'),
          el('div', { class: 'swatch-baris' }, PALET.map(([k, nama, w]) => el('button', { type: 'button', class: 'swatch' + (tampilan.palet === k ? ' on' : ''), style: `background:${w}`, 'aria-label': 'Warna ' + nama, 'aria-pressed': String(tampilan.palet === k), onclick: () => { tampilan.palet = k; simpanTampilan(); draw(); } }))),
          el('div', { class: 'label', style: 'margin-top:6px' }, (PALET.find((x) => x[0] === tampilan.palet) || PALET[0])[1])),
        el('div', {}, el('div', { class: 'label' }, 'Latar'),
          el('div', { class: 'pola-baris' }, POLA.map(([k, nama]) => el('button', { type: 'button', class: 'pola-pil' + (tampilan.pola === k ? ' on' : ''), 'aria-label': 'Latar ' + nama, 'aria-pressed': String(tampilan.pola === k), onclick: () => { tampilan.pola = k; simpanTampilan(); draw(); } },
            el('span', { class: 'pola-contoh', 'data-pola': k }), nama)))),
        el('div', {}, el('div', { class: 'label' }, 'Kalender'),
          el('div', { class: 'baris-chip', style: 'margin-top:6px' },
            el('button', { type: 'button', class: 'btn kecil', 'aria-pressed': String(tampilan.kalender === 'samping'), onclick: () => { tampilan.kalender = 'samping'; simpanTampilan(); draw(); } }, '↔️ Geser ke samping'),
            el('button', { type: 'button', class: 'btn kecil', 'aria-pressed': String(tampilan.kalender === 'bawah'), onclick: () => { tampilan.kalender = 'bawah'; simpanTampilan(); draw(); } }, '↕️ Gulir ke bawah'))),
        el('p', { class: 'label' }, 'Pilihan ini tersimpan di HP ini saja. HP satunya bisa punya tema sendiri.'));
    };
    draw();
    popup('Tampilan', box, '🎨', ['🌈', '✨', '💖']);
    // kalender di belakang popup ikut berubah saat mode diganti
    box.addEventListener('click', () => { if (current === showCalendar) { animate = false; try { showCalendar(); } finally { animate = true; } } });
  }

  function showCalendar() {
    current = showCalendar;
    const byDate = indexByDate();
    // Rentang bulan: dari catatan paling lama (atau 5 bulan ke belakang) sampai 2 bulan ke depan.
    const first = state.entries.reduce((mn, e) => (e.tanggal < mn ? e.tanggal : mn), '9999-99');
    const cur = new Date(state.month.getFullYear(), state.month.getMonth(), 1);
    const nowM = new Date(); nowM.setDate(1);
    let start = new Date(cur.getFullYear(), cur.getMonth() - 5, 1);
    if (first !== '9999-99') { const f = parseIso(first); const fm = new Date(f.getFullYear(), f.getMonth(), 1); if (fm < start) start = fm; }
    const endIdx = Math.max(nowM.getFullYear() * 12 + nowM.getMonth() + 2, cur.getFullYear() * 12 + cur.getMonth());
    const end = new Date(Math.floor(endIdx / 12), endIdx % 12, 1);
    const months = [];
    for (let d = new Date(start); d <= end && months.length < 60; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) months.push(d);
    const mode = tampilan.kalender;
    const wrap = el('div', { class: 'kal-wrap ' + mode });
    const geserBy = (n) => wrap.scrollBy({ left: n * wrap.clientWidth, behavior: 'smooth' });
    for (const d of months) {
      const y = d.getFullYear(), m = d.getMonth();
      wrap.append(el('section', { class: 'bulan', 'data-ym': `${y}-${pad(m + 1)}` },
        el('div', { class: 'hdr-bulan' },
          mode === 'samping' ? el('button', { class: 'btn kecil', 'aria-label': 'Bulan sebelumnya', onclick: () => geserBy(-1) }, '‹') : el('span', {}),
          el('h2', {}, `${BULAN[m]} ${y}`),
          mode === 'samping' ? el('button', { class: 'btn kecil', 'aria-label': 'Bulan berikutnya', onclick: () => geserBy(1) }, '›') : el('span', {})),
        el('div', { class: 'hari' }, ['S', 'S', 'R', 'K', 'J', 'S', 'M'].map((h) => el('span', {}, h))),
        el('div', { class: 'grid' }, monthCells(y, m, byDate, (key) => { state.selected = key; state.month = new Date(y, m, 1); showCalendar(); }, state.selected))));
    }
    // posisikan ke bulan yang aktif, dan ingat bulan yang sedang terlihat
    requestAnimationFrame(() => {
      const target = wrap.querySelector(`[data-ym="${cur.getFullYear()}-${pad(cur.getMonth() + 1)}"]`);
      if (target) { if (mode === 'samping') wrap.scrollLeft = target.offsetLeft; else wrap.scrollTop = target.offsetTop; }
    });
    let t = 0;
    wrap.addEventListener('scroll', () => {
      clearTimeout(t);
      t = setTimeout(() => {
        if (!wrap.isConnected || !wrap.clientWidth) return;  // halaman sudah diganti
        const kids = [...wrap.children];
        const pos = mode === 'samping' ? wrap.scrollLeft : wrap.scrollTop;
        const hit = kids.reduce((best, k) => (Math.abs((mode === 'samping' ? k.offsetLeft : k.offsetTop) - pos) < Math.abs((mode === 'samping' ? best.offsetLeft : best.offsetTop) - pos) ? k : best), kids[0]);
        if (hit) { const [yy, mm] = hit.dataset.ym.split('-').map(Number); state.month = new Date(yy, mm - 1, 1); }
      }, 150);
    });
    const kiri = el('div', { class: 'card', style: 'flex:1 1 320px;min-width:0' },
      el('div', { class: 'baris-chip', style: 'margin-bottom:10px' },
        el('button', { class: 'btn kecil', 'aria-pressed': String(mode === 'samping'), onclick: () => { tampilan.kalender = 'samping'; simpanTampilan(); showCalendar(); } }, '↔️ Samping'),
        el('button', { class: 'btn kecil', 'aria-pressed': String(mode === 'bawah'), onclick: () => { tampilan.kalender = 'bawah'; simpanTampilan(); showCalendar(); } }, '↕️ Bawah')),
      wrap,
      el('p', { class: 'label', style: 'margin:12px 0 0' }, 'Tanggal dengan foto menampilkan foto kecilnya, dan emoji menunjukkan mood hari itu.'));

    const dayEntries = byDate[state.selected] || [];
    const lalu = state.entries.filter((e) => e.tanggal.slice(5) === state.selected.slice(5) && e.tanggal < state.selected)
      .sort((a, b) => b.tanggal.localeCompare(a.tanggal));
    const kanan = el('div', { class: 'kolom', style: 'flex:2 1 420px' },
      el('div', { class: 'card' },
        el('div', { class: 'label' }, fmtLong(state.selected)),
        dayEntries.length
          ? el('div', { class: 'hasil', style: 'margin-top:10px' }, dayEntries.map(entryItem))
          : el('p', { class: 'kosong-teks' }, state.syncing && !state.entries.length ? 'Memuat catatan…' : 'Belum ada catatan di tanggal ini.'),
        el('div', { style: 'margin-top:14px' }, el('button', { class: 'btn utama', onclick: () => showForm(null, state.selected) }, 'Catatan baru'))),
      el('div', { class: 'gelap' },
        el('div', { class: 'label' }, 'Pada tanggal ini di tahun-tahun lalu'),
        lalu.length
          ? lalu.map((e) => el('div', { style: 'margin-top:6px' }, el('a', { href: '#', style: 'color:#FFF1B3;font-weight:800', onclick: (ev) => { ev.preventDefault(); showDetail(e.id); } }, `${e.tanggal.slice(0, 4)}: ${e.judul}`)))
          : el('div', {}, 'Belum ada catatan. Ini bakal jadi awal yang bagus.')));
    shell(el('div', { class: 'baris' }, kiri, kanan));
  }

  // ---------- media ----------
  const urlCache = new Map();
  async function loadImage(id) {
    if (urlCache.has(id)) return urlCache.get(id);
    try {
      const url = URL.createObjectURL(await Drive.mediaBlob(id));
      urlCache.set(id, url);
      return url;
    } catch (x) { showError(x); return null; }
  }

  function mediaFigure(m) {
    const fig = el('figure', {});
    if (m.kind === 'video') {
      const btn = el('button', { class: 'tombol-video', onclick: async () => {
        btn.textContent = 'Memuat video…'; btn.disabled = true;
        try {
          const url = URL.createObjectURL(await Drive.mediaBlob(m.id, { cache: false }));
          const v = el('video', { src: url, controls: true, playsinline: true, autoplay: true });
          btn.replaceWith(v);
        } catch (x) { btn.disabled = false; btn.textContent = 'Putar video'; if (!showError(x)) alert('Video gagal dimuat: ' + x.message); }
      } }, 'Putar video');
      fig.append(btn);
    } else {
      const ph = el('div', { class: 'placeholder' });
      fig.append(ph);
      loadImage(m.id).then((url) => {
        if (!url || !ph.isConnected) return;
        ph.replaceWith(el('a', { href: url, target: '_blank', rel: 'noopener' }, el('img', { src: url, alt: m.caption || 'Foto' })));
      });
    }
    if (m.caption) fig.append(el('figcaption', {}, m.caption));
    return fig;
  }

  // ---------- detail ----------
  function showDetail(id) {
    const e = byId(id);
    current = () => showDetail(id);
    if (!e) return showCalendar();
    const bahas = String(e.bahas || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const gmaps = (e.lat != null && e.lng != null) ? `${e.lat},${e.lng}` : [e.lokasi, e.alamat].filter(Boolean).join(' ');
    const kembali = () => { const d = parseIso(e.tanggal); state.selected = e.tanggal; state.month = new Date(d.getFullYear(), d.getMonth(), 1); showCalendar(); };

    shell(el('div', { class: 'kolom' },
      el('div', {}, el('button', { class: 'btn kecil', onclick: kembali }, '‹ Kembali')),
      el('div', { class: 'card kolom' },
        el('div', { class: 'label' }, fmtLong(e.tanggal) + (e.mood ? ` · ${moodTxt(e.mood)}` : '')),
        el('h2', { class: 'judul-besar' }, e.judul),
        e.lokasi && el('div', { class: 'sub' }, e.lokasi),
        (e.media || []).length > 0 && el('div', { class: 'media' }, e.media.map(mediaFigure)),
        bahas.length > 0 && el('div', {}, el('h3', { class: 'label' }, 'Yang kami bahas'), el('ul', { style: 'margin:4px 0 0;padding-left:20px' }, bahas.map((b) => el('li', {}, b)))),
        (e.tags || []).length > 0 && el('div', { class: 'chips' }, e.tags.map((t) => el('button', { class: 'chip', style: 'border:0;cursor:pointer', onclick: () => { state.query = t; state.scope = 'tag'; showSearch(); } }, '#' + t)))),
      (e.lokasi || e.rating || e.catatan_tempat) && el('div', { class: 'card' },
        el('div', { style: 'min-width:0' },
          el('div', { class: 'label' }, 'Tempat'),
          el('h3', { style: 'font-size:18px;font-weight:800' }, e.lokasi || 'Tanpa nama tempat'),
          e.alamat && el('div', { class: 'sub' }, e.alamat),
          e.rating && el('div', { style: 'font-size:20px' }, stars(e.rating)),
          e.catatan_tempat && el('p', { style: 'margin:6px 0 0;white-space:pre-wrap' }, e.catatan_tempat),
          gmaps && el('a', { class: 'btn kecil', style: 'display:inline-flex;align-items:center;margin-top:10px;text-decoration:none', target: '_blank', rel: 'noopener', href: 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(gmaps) }, 'Buka di Google Maps'))),
      e.fun_fact && el('div', { class: 'card putus' }, el('div', { class: 'label' }, 'Fun fact tentang dia'), el('p', { style: 'margin:6px 0 0;font-weight:600;font-size:17px;white-space:pre-wrap' }, e.fun_fact)),
      el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
        el('button', { class: 'btn', onclick: () => showForm(e) }, 'Ubah'),
        el('button', { class: 'btn bahaya', onclick: async (ev) => {
          if (!confirm('Hapus catatan ini beserta foto dan videonya? Filenya masuk Sampah di Google Drive.')) return;
          ev.target.disabled = true;
          try { await Drive.deleteEntry(e); state.entries = state.entries.filter((x) => x.id !== e.id); kembali(); }
          catch (x) { ev.target.disabled = false; if (!showError(x)) alert('Gagal menghapus: ' + x.message); }
        } }, 'Hapus'))));
  }

  // ---------- form ----------
  // Foto dikecilkan dulu (maks 1600 px) supaya hemat kuota dan penyimpanan Drive.
  async function prepImage(file) {
    if (!file.type.startsWith('image/') || file.type === 'image/gif') return { blob: file, name: file.name };
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
      if (!blob) return { blob: file, name: file.name };
      return { blob, name: file.name.replace(/\.[^.]+$/, '') + '.jpg' };
    } catch (_) { return { blob: file, name: file.name }; }
  }

  const kindOf = (file) => {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (file.type.startsWith('video/') || VIDEO_EXT.includes(ext)) return 'video';
    if (file.type.startsWith('image/')) return 'foto';
    return null;
  };

  function showForm(entry, date) {
    current = () => showForm(entry, date);
    const e = entry || { tanggal: date || iso(new Date()), judul: '', lokasi: '', alamat: '', lat: null, lng: null, rating: null, catatan_tempat: '', bahas: '', fun_fact: '', mood: '', tags: [], media: [] };
    const f = {};
    const field = (name, label, attrs = {}, tag = 'input') => {
      f[name] = el(tag, { id: 'f-' + name, value: Array.isArray(e[name]) ? e[name].join(' ') : (e[name] ?? ''), ...attrs });
      return el('label', { for: 'f-' + name }, label, f[name]);
    };
    let rating = e.rating, lat = e.lat, lng = e.lng, dipilih = e.lat != null ? (e.lokasi || '') : null;
    const msg = el('div', { class: 'pesan', role: 'alert' });
    const progres = el('div', { class: 'progres', role: 'status' });
    const hasilGeo = el('div', { class: 'hasil' });
    const infoKoordinat = el('div', { class: 'label' }, lat != null ? 'Titik lokasi tersimpan.' : 'Ketik nama tempat, lalu pilih dari daftar.');

    // Mood dipilih lewat emoji. Emoji yang dipilih membesar dan memantul.
    f.mood = el('input', { type: 'hidden', id: 'f-mood', value: e.mood || '' });
    const moodBox = el('div', { class: 'mood-baris', role: 'group', 'aria-label': 'Mood' });
    const moodBesar = el('div', { class: 'mood-besar', 'aria-live': 'polite' });
    const drawMood = (bounce) => {
      moodBox.replaceChildren(...Object.entries(MOODS).map(([k, em]) => el('button', { type: 'button', class: 'mood-pil' + (f.mood.value === k ? ' on' : ''), 'aria-label': 'Mood ' + k, 'aria-pressed': String(f.mood.value === k),
        onclick: () => { f.mood.value = f.mood.value === k ? '' : k; drawMood(true); } }, el('span', { class: 'mood-emoji' }, em), el('span', { class: 'mood-nama' }, k))));
      moodBesar.replaceChildren(f.mood.value ? el('span', { class: 'mood-emoji-besar' + (bounce ? ' loncat' : '') }, MOODS[f.mood.value] || '') : '');
    };
    const starBox = el('div', { class: 'bintang', role: 'group', 'aria-label': 'Rating tempat' });
    const drawStars = () => starBox.replaceChildren(...[1, 2, 3, 4, 5].map((n) =>
      el('button', { type: 'button', class: n <= (rating || 0) ? '' : 'mati', 'aria-label': `${n} bintang`, 'aria-pressed': String(n <= (rating || 0)), onclick: () => { rating = rating === n ? null : n; drawStars(); } }, '★')));
    drawStars();

    // Cari tempat seperti di peta: ketik nama, pilih yang sesuai jalannya. Data dari OpenStreetMap.
    const geoCache = new Map();
    const geo = async (q) => {
      if (geoCache.has(q)) return geoCache.get(q);
      const base = 'https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=6&accept-language=id&q=' + encodeURIComponent(q);
      const ambil = async (extra) => (await fetch(base + extra, { headers: { Accept: 'application/json' } })).json();
      let list = await ambil('&countrycodes=id');
      if (!list.length) list = await ambil('');
      geoCache.set(q, list);
      return list;
    };
    let timer = 0, seq = 0;
    const cariTempat = async () => {
      const query = f.lokasi.value.trim();
      if (query.length < 3) { hasilGeo.replaceChildren(); return; }
      const my = ++seq;
      hasilGeo.replaceChildren(el('div', { class: 'kosong-teks' }, 'Mencari…'));
      try {
        const list = await geo(query);
        if (my !== seq) return;
        hasilGeo.replaceChildren(...(list.length ? list.map((p) => {
          const parts = p.display_name.split(',').map((x) => x.trim());
          const nama = p.name || parts[0];
          const alamat = parts.slice(p.name ? 1 : 1).join(', ');
          return el('button', { type: 'button', class: 'item saran', onclick: () => {
            lat = parseFloat(p.lat); lng = parseFloat(p.lon); dipilih = nama;
            f.lokasi.value = nama; f.alamat.value = alamat;
            infoKoordinat.textContent = 'Titik lokasi tersimpan.'; hasilGeo.replaceChildren();
          } }, ikon('📍'), el('div', {}, el('div', { class: 'judul' }, nama), el('div', { class: 'sub' }, alamat)));
        }) : [el('div', { class: 'kosong-teks' }, 'Tempat tidak ketemu. Kamu tetap bisa mengetik nama dan alamat sendiri.')]));
      } catch (_) { if (my === seq) hasilGeo.replaceChildren(el('div', { class: 'pesan' }, 'Pencarian tempat gagal. Kamu tetap bisa simpan tanpa titik lokasi.')); }
    };

    // media lama (bisa diberi keterangan atau dihapus) dan media baru
    const lama = (e.media || []).map((m) => ({ m, hapus: false, cap: el('input', { type: 'text', 'aria-label': 'Keterangan', value: m.caption || '', maxlength: '200', placeholder: 'Keterangan' }) }));
    const barisLama = el('div', { class: 'hasil' }, lama.map((it) => {
      const baris = el('div', { class: 'baris-media' }, el('span', {}, it.m.kind === 'video' ? 'Video' : 'Foto'), it.cap,
        el('button', { type: 'button', class: 'btn kecil bahaya', onclick: (ev) => { it.hapus = !it.hapus; ev.target.textContent = it.hapus ? 'Batal hapus' : 'Hapus'; baris.style.opacity = it.hapus ? '.4' : '1'; } }, 'Hapus'));
      return baris;
    }));
    let baru = [];
    const barisBaru = el('div', { class: 'hasil' });
    const files = el('input', { type: 'file', id: 'f-files', multiple: true, accept: 'image/*,video/*', onchange: () => {
      baru = [...files.files].filter((file) => kindOf(file)).map((file) => ({ file, cap: el('input', { type: 'text', 'aria-label': 'Keterangan ' + file.name, maxlength: '200', placeholder: 'Keterangan' }) }));
      barisBaru.replaceChildren(...baru.map((it) => el('div', { class: 'baris-media' }, el('span', {}, it.file.name), it.cap)));
      if (files.files.length > baru.length) msg.textContent = 'Beberapa berkas dilewati karena bukan foto atau video.';
    } });

    const submit = el('button', { class: 'btn utama', type: 'submit' }, 'Simpan');
    const form = el('form', { class: 'card form', onsubmit: async (ev) => {
      ev.preventDefault(); msg.textContent = ''; submit.disabled = true;
      const uploaded = [];
      try {
        if (!f.judul.value.trim()) throw new Error('Judulnya diisi dulu.');
        for (let i = 0; i < baru.length; i++) {
          const it = baru[i];
          const label = `Mengunggah ${i + 1} dari ${baru.length}`;
          progres.textContent = label + '…';
          const { blob, name } = await prepImage(it.file);
          const kind = kindOf(it.file);
          const ext = (name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '');
          const up = await Drive.uploadMedia(blob, `m-${Drive.newId()}.${ext}`, (p) => { progres.textContent = `${label} (${Math.round(p * 100)}%)`; });
          uploaded.push({ id: up.id, kind, mime: up.mime, name: it.file.name, caption: it.cap.value.trim() });
        }
        progres.textContent = 'Menyimpan catatan…';
        const kept = lama.filter((it) => !it.hapus).map((it) => ({ ...it.m, caption: it.cap.value.trim() }));
        const data = {
          id: entry ? entry.id : undefined, created: entry ? entry.created : undefined,
          tanggal: f.tanggal.value, judul: f.judul.value.trim(), lokasi: f.lokasi.value.trim(), alamat: f.alamat.value.trim(), lat, lng, rating,
          catatan_tempat: f.catatan_tempat.value.trim(), bahas: f.bahas.value.trim(), fun_fact: f.fun_fact.value.trim(),
          mood: f.mood.value,
          tags: [...new Set(f.tags.value.split(/[\s,]+/).map((t) => t.replace(/^#/, '').toLowerCase().replace(/[^\p{L}\p{N}_-]/gu, '')).filter(Boolean))].slice(0, 20),
          media: [...kept, ...uploaded],
        };
        const saved = await Drive.saveEntry(data, entry && entry._fileId);
        upsert(saved);
        for (const it of lama) if (it.hapus) { try { await Drive.trash(it.m.id); } catch (_) { /* biarkan */ } }
        state.selected = saved.tanggal;
        showDetail(saved.id);
        konfeti();
      } catch (x) {
        for (const u of uploaded) { try { await Drive.trash(u.id); } catch (_) { /* biarkan */ } }
        submit.disabled = false; progres.textContent = '';
        if (x instanceof Drive.AuthError) {
          msg.replaceChildren(x.message + ' ', el('button', { type: 'button', class: 'btn kecil', onclick: async () => {
            try { await Drive.connect(); msg.textContent = 'Tersambung. Ketuk Simpan lagi.'; } catch (y) { msg.textContent = y.message; }
          } }, 'Sambungkan lagi'));
        } else msg.textContent = x.message;
      }
    } },
      el('h2', { class: 'judul-besar' }, entry ? 'Ubah catatan' : 'Catatan baru'),
      field('tanggal', 'Tanggal', { type: 'date', required: true }),
      el('div', {}, el('div', { class: 'label' }, 'Mood hari ini'), moodBox, moodBesar),
      field('judul', 'Judul', { required: true, maxlength: '200', placeholder: 'Ngopi dan jalan sore' }),
      field('lokasi', 'Tempat', { maxlength: '200', placeholder: 'Ketik nama tempat, misalnya Meatlove', autocomplete: 'off', oninput: () => { if (dipilih !== null && f.lokasi.value.trim() !== dipilih) { lat = null; lng = null; dipilih = null; infoKoordinat.textContent = 'Pilih dari daftar supaya titiknya tersimpan.'; } clearTimeout(timer); timer = setTimeout(cariTempat, 650); }, onkeydown: (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); clearTimeout(timer); cariTempat(); } } }),
      hasilGeo,
      infoKoordinat,
      field('alamat', 'Alamat atau jalan', { maxlength: '300', placeholder: 'Terisi otomatis kalau kamu memilih dari daftar' }),
      el('div', {}, el('div', { class: 'label' }, 'Rating tempat'), starBox),
      field('catatan_tempat', 'Catatan tempat', { placeholder: 'Menu yang enak, suasana, balik lagi atau nggak' }, 'textarea'),
      field('bahas', 'Yang kami bahas (satu baris satu poin)', {}, 'textarea'),
      field('fun_fact', 'Hal baru yang kutahu tentang dia', { placeholder: 'Fun fact yang baru kamu tahu' }, 'textarea'),
      field('tags', 'Tag (pisahkan dengan spasi)', { placeholder: 'deeptalk kesukaan' }),
      lama.length > 0 && el('div', {}, el('div', { class: 'label' }, 'Foto dan video yang sudah ada'), barisLama),
      el('label', { for: 'f-files' }, 'Tambah foto atau video', files),
      barisBaru,
      el('div', { class: 'catatan-kecil' }, 'Foto dikecilkan otomatis. Video diunggah apa adanya, jadi video panjang bisa lama.'),
      msg, progres,
      el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, submit,
        el('button', { class: 'btn', type: 'button', onclick: () => (entry ? showDetail(entry.id) : showCalendar()) }, 'Batal')));

    drawMood(false);
    f.tanggal.value = e.tanggal;
    shell(form);
  }

  // ---------- cari ----------
  function showSearch() {
    current = showSearch;
    const scopes = [['all', 'Semua'], ['lokasi', 'Tempat'], ['tag', 'Tag']];
    const results = searchEntries(state.query, state.scope);
    shell(el('div', { class: 'kolom' },
      el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' },
        el('h2', { style: 'font-size:22px;font-weight:800' }, `Hasil untuk "${state.query}"`),
        scopes.map(([key, label]) => el('button', { class: 'btn kecil', 'aria-pressed': String(state.scope === key), onclick: () => { state.scope = key; showSearch(); } }, label))),
      el('div', { class: 'hasil' }, results.length
        ? [el('div', { class: 'label' }, `${results.length} hasil ditemukan`), ...results.map(({ entry: r, snippet }) => el('button', { class: 'item', onclick: () => showDetail(r.id), style: 'align-items:flex-start' },
          el('div', {},
            el('div', { class: 'judul' }, r.judul, el('span', { class: 'sub' }, ` · ${fmtLong(r.tanggal)}`)),
            r.lokasi && el('div', { class: 'sub' }, r.lokasi),
            el('div', {}, highlight(snippet)))))]
        : [el('div', { class: 'kosong-teks' }, 'Belum ada yang cocok. Coba kata lain.')])));
  }

  // ---------- tempat dan rating ----------
  function showPlaces() {
    current = showPlaces;
    const map = new Map();
    for (const e of state.entries) {
      const key = norm(e.lokasi).trim();
      if (!key) continue;
      const p = map.get(key) || { nama: e.lokasi, alamat: e.alamat || '', list: [] };
      p.list.push(e); map.set(key, p);
    }
    let places = [...map.values()].map((p) => {
      p.list.sort((a, b) => b.tanggal.localeCompare(a.tanggal));
      const rated = p.list.filter((x) => x.rating);
      p.avg = rated.length ? rated.reduce((t, x) => t + x.rating, 0) / rated.length : 0;
      p.last = p.list[0];
      return p;
    });
    if (state.placeMin) places = places.filter((p) => p.avg >= state.placeMin);
    const sorters = {
      bintang: (a, b) => b.avg - a.avg || b.list.length - a.list.length || b.last.tanggal.localeCompare(a.last.tanggal),
      terbaru: (a, b) => b.last.tanggal.localeCompare(a.last.tanggal),
      sering: (a, b) => b.list.length - a.list.length || b.avg - a.avg,
    };
    places.sort(sorters[state.placeSort] || sorters.bintang);
    const chip = (label, active, fn) => el('button', { class: 'btn kecil', 'aria-pressed': String(active), onclick: fn }, label);
    shell(el('div', { class: 'kolom' },
      el('h2', { style: 'font-size:22px;font-weight:800' }, 'Tempat dan rating'),
      el('div', { class: 'baris-chip' },
        chip('Bintang tertinggi', state.placeSort === 'bintang', () => { state.placeSort = 'bintang'; showPlaces(); }),
        chip('Terbaru', state.placeSort === 'terbaru', () => { state.placeSort = 'terbaru'; showPlaces(); }),
        chip('Paling sering', state.placeSort === 'sering', () => { state.placeSort = 'sering'; showPlaces(); })),
      el('div', { class: 'baris-chip' },
        el('span', { class: 'label' }, 'Tampilkan'),
        chip('Semua', !state.placeMin, () => { state.placeMin = 0; showPlaces(); }),
        chip('4 bintang ke atas', state.placeMin === 4, () => { state.placeMin = 4; showPlaces(); }),
        chip('5 bintang', state.placeMin === 5, () => { state.placeMin = 5; showPlaces(); })),
      el('div', { class: 'hasil' }, places.length
        ? places.map((p) => el('button', { class: 'item', onclick: () => showDetail(p.last.id) },
          el('div', { style: 'flex:1;min-width:0' },
            el('div', { class: 'judul' }, p.nama),
            el('div', { class: 'sub' }, [p.alamat, `${p.list.length} kali`, 'terakhir ' + fmtLong(p.last.tanggal)].filter(Boolean).join(' · '))),
          el('div', { style: 'font-size:18px;white-space:nowrap' }, p.avg ? [stars(Math.round(p.avg)), el('div', { class: 'sub', style: 'text-align:right' }, p.avg.toFixed(1).replace('.', ','))] : el('span', { class: 'sub' }, 'Belum ada rating'))))
        : [el('div', { class: 'kosong-teks' }, 'Belum ada tempat yang cocok. Isi kolom Tempat dan Rating di catatan.')])));
  }

  // ---------- tag dan mood ----------
  function showTags() {
    current = showTags;
    const tags = new Map();
    for (const e of state.entries) for (const t of e.tags || []) tags.set(t, (tags.get(t) || 0) + 1);
    const moods = new Map();
    for (const e of state.entries) if (e.mood) moods.set(e.mood, (moods.get(e.mood) || 0) + 1);
    const withMood = state.mood ? state.entries.filter((e) => e.mood === state.mood).sort((a, b) => b.tanggal.localeCompare(a.tanggal)) : [];
    shell(el('div', { class: 'kolom' },
      el('h2', { style: 'font-size:22px;font-weight:800' }, 'Tag dan mood'),
      el('div', { class: 'card kolom' },
        el('div', { class: 'label' }, 'Tag'),
        tags.size
          ? el('div', { class: 'chips' }, [...tags].sort((a, b) => b[1] - a[1]).map(([t, n]) => el('button', { class: 'chip', style: 'border:0;cursor:pointer', onclick: () => { state.query = t; state.scope = 'tag'; showSearch(); } }, `#${t} · ${n}`)))
          : el('div', { class: 'kosong-teks' }, 'Belum ada tag.')),
      el('div', { class: 'card kolom' },
        el('div', { class: 'label' }, 'Mood'),
        moods.size
          ? el('div', { class: 'baris-chip' }, [...moods].sort((a, b) => b[1] - a[1]).map(([mo, n]) => el('button', { class: 'btn kecil', 'aria-pressed': String(state.mood === mo), onclick: () => { state.mood = state.mood === mo ? '' : mo; showTags(); } }, `${moodTxt(mo)} · ${n}`)))
          : el('div', { class: 'kosong-teks' }, 'Belum ada mood.'),
        withMood.length > 0 && el('div', { class: 'hasil' }, withMood.map(entryItem)))));
  }

  // ---------- fun fact ----------
  function showFunFacts() {
    current = showFunFacts;
    const list = state.entries.filter((e) => e.fun_fact).sort((a, b) => b.tanggal.localeCompare(a.tanggal));
    shell(el('div', { class: 'kolom' },
      el('h2', { style: 'font-size:22px;font-weight:800' }, 'Fun fact tentang dia'),
      el('div', { class: 'hasil' }, list.length
        ? list.map((x) => el('button', { class: 'card putus', style: 'text-align:left;cursor:pointer', onclick: () => showDetail(x.id) },
          el('div', { class: 'label' }, `${fmtLong(x.tanggal)} · ${x.judul}`),
          el('p', { style: 'margin:6px 0 0;font-weight:600;white-space:pre-wrap' }, x.fun_fact)))
        : [el('div', { class: 'kosong-teks' }, 'Belum ada fun fact. Isi kolom "Hal baru yang kutahu tentang dia" di catatan.')])));
  }

  // ---------- mulai ----------
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* tidak wajib */ });
  }

  if (!Drive.isConfigured()) showStart();
  else if (Drive.wasConnected()) boot().catch((x) => { if (!showError(x)) showStart(x.message); });
  else showStart();
})();
