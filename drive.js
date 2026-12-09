// Lapisan penyimpanan: login Google, simpan catatan dan media di Google Drive, cache di browser.
// Tiap catatan = satu file JSON (e-<id>.json) di folder "Kenangan kita". Media = file terpisah (m-<id>.<ext>).
// Dua HP menulis catatan yang berbeda tidak akan bentrok karena tiap catatan punya file sendiri.
(() => {
  'use strict';

  const cfg = window.KENANGAN_CONFIG || {};
  const API = cfg.DRIVE_API || 'https://www.googleapis.com/drive/v3';
  const UPLOAD = cfg.UPLOAD_API || 'https://www.googleapis.com/upload/drive/v3';
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  const FOLDER_NAME = 'Kenangan kita';
  const LS = {
    get: (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) { /* abaikan */ } },
    del: (k) => { try { localStorage.removeItem(k); } catch (_) { /* abaikan */ } },
  };

  class AuthError extends Error {}

  const isConfigured = () => !!cfg.TEST_TOKEN || (!!cfg.CLIENT_ID && !cfg.CLIENT_ID.startsWith('ISI_CLIENT_ID'));

  // ---------- cache di browser (IndexedDB), gagal dengan tenang kalau tidak tersedia ----------
  const idb = (() => {
    let dbp;
    const open = () => (dbp ||= new Promise((res, rej) => {
      if (!window.indexedDB) return rej(new Error('no idb'));
      const r = indexedDB.open('kenangan', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('entries'); r.result.createObjectStore('blobs'); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
    const run = async (store, mode, fn) => {
      try {
        const db = await open();
        return await new Promise((res, rej) => {
          const t = db.transaction(store, mode);
          const req = fn(t.objectStore(store));
          t.oncomplete = () => res(req ? req.result : undefined);
          t.onerror = () => rej(t.error);
        });
      } catch (_) { return undefined; }
    };
    return {
      get: (s, k) => run(s, 'readonly', (o) => o.get(k)),
      all: (s) => run(s, 'readonly', (o) => o.getAll()),
      put: (s, k, v) => run(s, 'readwrite', (o) => o.put(v, k)),
      del: (s, k) => run(s, 'readwrite', (o) => o.delete(k)),
      clear: (s) => run(s, 'readwrite', (o) => o.clear()),
    };
  })();

  // ---------- login ----------
  let token = null;
  let tokenExp = 0;
  let tokenClient = null;
  let pending = null;

  if (cfg.TEST_TOKEN) { token = cfg.TEST_TOKEN; tokenExp = Infinity; }
  else {
    try {
      const saved = JSON.parse(LS.get('kd_token') || 'null');
      if (saved && saved.exp > Date.now()) { token = saved.token; tokenExp = saved.exp; }
    } catch (_) { /* abaikan */ }
  }

  function loadGsi() {
    return new Promise((resolve, reject) => {
      if (window.google && google.accounts && google.accounts.oauth2) return resolve();
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('Google Sign-In gagal dimuat. Cek koneksi internetmu.'));
      document.head.append(s);
    });
  }

  async function requestToken(prompt) {
    await loadGsi();
    if (!tokenClient) {
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: cfg.CLIENT_ID,
        scope: SCOPE,
        callback: (resp) => {
          const p = pending; pending = null;
          if (!p) return;
          if (resp.error || !resp.access_token) return p.reject(new AuthError(resp.error_description || resp.error || 'Login gagal.'));
          token = resp.access_token;
          tokenExp = Date.now() + (Number(resp.expires_in || 3600) - 120) * 1000;
          LS.set('kd_token', JSON.stringify({ token, exp: tokenExp }));
          LS.set('kd_connected', '1');
          p.resolve();
        },
        error_callback: (err) => {
          const p = pending; pending = null;
          if (p) p.reject(new AuthError(err && err.type === 'popup_closed' ? 'Jendela login ditutup.' : 'Login butuh ketukan tombol.'));
        },
      });
    }
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
      tokenClient.requestAccessToken({ prompt });
    });
  }

  const wasConnected = () => !!cfg.TEST_TOKEN || LS.get('kd_connected') === '1';
  // Dipanggil dari ketukan tombol: boleh membuka jendela login.
  const connect = () => (cfg.TEST_TOKEN ? Promise.resolve() : requestToken(wasConnected() ? '' : 'consent'));

  async function getToken() {
    if (token && Date.now() < tokenExp) return token;
    if (!wasConnected()) throw new AuthError('Belum tersambung ke Google Drive.');
    try { await requestToken(''); } catch (e) { throw new AuthError('Sesi Google habis. Ketuk "Sambungkan lagi".'); }
    return token;
  }

  async function gfetch(url, opts = {}, retry = true) {
    const t = await getToken();
    const res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + t } });
    if (res.status === 401 && retry && !cfg.TEST_TOKEN) { token = null; tokenExp = 0; return gfetch(url, opts, false); }
    if (res.status === 401) throw new AuthError('Sesi Google habis. Ketuk "Sambungkan lagi".');
    if (!res.ok) {
      let msg = '';
      try { msg = (await res.json()).error.message; } catch (_) { /* abaikan */ }
      throw new Error(msg || `Google Drive menolak permintaan (${res.status}).`);
    }
    return res;
  }

  const q = (s) => encodeURIComponent(s);

  // ---------- folder ----------
  let folderId = LS.get('kd_folder');

  async function findFolder() {
    const query = `name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
    const res = await gfetch(`${API}/files?q=${q(query)}&fields=files(id,name)&pageSize=10&orderBy=createdTime`);
    const { files } = await res.json();
    return files && files.length ? files[0].id : null;
  }

  async function getFolder() {
    if (folderId) {
      try {
        const res = await gfetch(`${API}/files/${folderId}?fields=id,trashed`);
        const f = await res.json();
        if (!f.trashed) return folderId;
      } catch (e) { if (e instanceof AuthError) throw e; }
      folderId = null;
    }
    folderId = await findFolder();
    if (!folderId) {
      const res = await gfetch(`${API}/files?fields=id`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: FOLDER_NAME, mimeType: 'application/vnd.google-apps.folder' }),
      });
      folderId = (await res.json()).id;
    }
    LS.set('kd_folder', folderId);
    return folderId;
  }

  // ---------- catatan ----------
  async function listEntryFiles(folder) {
    const out = [];
    let pageToken = '';
    do {
      const query = `'${folder}' in parents and mimeType='application/json' and trashed=false`;
      const res = await gfetch(`${API}/files?q=${q(query)}&fields=nextPageToken,files(id,modifiedTime)&pageSize=1000${pageToken ? '&pageToken=' + q(pageToken) : ''}`);
      const data = await res.json();
      out.push(...(data.files || []));
      pageToken = data.nextPageToken || '';
    } while (pageToken);
    return out;
  }

  async function pool(items, size, fn) {
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
      while (i < items.length) { const item = items[i++]; await fn(item); }
    }));
  }

  const fromRecord = (r) => ({ ...r.entry, _fileId: r.fileId });

  async function cachedEntries() {
    return ((await idb.all('entries')) || []).map(fromRecord);
  }

  // Ambil daftar terbaru dari Drive; hanya unduh catatan yang berubah.
  async function syncEntries() {
    const folder = await getFolder();
    const files = await listEntryFiles(folder);
    const cached = new Map(((await idb.all('entries')) || []).map((r) => [r.fileId, r]));
    const live = new Set(files.map((f) => f.id));
    for (const id of [...cached.keys()]) if (!live.has(id)) { await idb.del('entries', id); cached.delete(id); }
    const todo = files.filter((f) => !cached.has(f.id) || cached.get(f.id).modified !== f.modifiedTime);
    await pool(todo, 6, async (f) => {
      try {
        const entry = await (await gfetch(`${API}/files/${f.id}?alt=media`)).json();
        const rec = { fileId: f.id, modified: f.modifiedTime, entry };
        cached.set(f.id, rec);
        await idb.put('entries', f.id, rec);
      } catch (e) { if (e instanceof AuthError) throw e; /* file rusak dilewati */ }
    });
    return [...cached.values()].map(fromRecord);
  }

  function multipartBody(meta, content, contentType) {
    const boundary = 'kd' + Math.random().toString(16).slice(2);
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
      `--${boundary}\r\nContent-Type: ${contentType}\r\n\r\n`, content, `\r\n--${boundary}--`,
    ]);
    return { body, type: `multipart/related; boundary=${boundary}` };
  }

  const newId = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''));

  // entry: objek catatan (tanpa _fileId). fileId: ada kalau mengubah catatan lama.
  async function saveEntry(entry, fileId) {
    const folder = await getFolder();
    const now = new Date().toISOString();
    const data = { ...entry, id: entry.id || newId(), updated: now, created: entry.created || now };
    delete data._fileId;
    const json = JSON.stringify(data);
    let res;
    if (fileId) {
      res = await gfetch(`${UPLOAD}/files/${fileId}?uploadType=media&fields=id,modifiedTime`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: json,
      });
    } else {
      const mp = multipartBody({ name: `e-${data.id}.json`, mimeType: 'application/json', parents: [folder] }, json, 'application/json');
      res = await gfetch(`${UPLOAD}/files?uploadType=multipart&fields=id,modifiedTime`, { method: 'POST', headers: { 'Content-Type': mp.type }, body: mp.body });
    }
    const meta = await res.json();
    await idb.put('entries', meta.id, { fileId: meta.id, modified: meta.modifiedTime, entry: data });
    return { ...data, _fileId: meta.id };
  }

  async function trash(fileId) {
    await gfetch(`${API}/files/${fileId}?fields=id`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }),
    });
    await idb.del('entries', fileId);
    await idb.del('blobs', fileId);
  }

  async function deleteEntry(entry) {
    for (const m of entry.media || []) { try { await trash(m.id); } catch (e) { if (e instanceof AuthError) throw e; } }
    await trash(entry._fileId);
  }

  // ---------- media ----------
  async function uploadMedia(blob, name, onProgress) {
    const folder = await getFolder();
    const mime = blob.type || 'application/octet-stream';
    const start = await gfetch(`${UPLOAD}/files?uploadType=resumable&fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': mime },
      body: JSON.stringify({ name, mimeType: mime, parents: [folder] }),
    });
    const location = start.headers.get('Location');
    if (!location) throw new Error('Google Drive tidak memberi alamat unggah.');
    const t = await getToken();
    const meta = await new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('PUT', location);
      xhr.setRequestHeader('Authorization', 'Bearer ' + t);
      xhr.setRequestHeader('Content-Type', mime);
      xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
      xhr.onerror = () => reject(new Error('Unggahan terputus. Coba lagi.'));
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) { try { resolve(JSON.parse(xhr.responseText)); } catch (e) { reject(e); } }
        else reject(new Error(`Unggahan gagal (${xhr.status}).`));
      };
      xhr.send(blob);
    });
    if (mime.startsWith('image/') && blob.size < 4e6) await idb.put('blobs', meta.id, blob);
    return { id: meta.id, mime };
  }

  // Ambil isi media sebagai Blob (gambar dicache di browser).
  async function mediaBlob(fileId, { cache = true } = {}) {
    if (cache) { const hit = await idb.get('blobs', fileId); if (hit) return hit; }
    const blob = await (await gfetch(`${API}/files/${fileId}?alt=media`)).blob();
    if (cache && blob.size < 4e6) await idb.put('blobs', fileId, blob);
    return blob;
  }

  async function signOut() {
    token = null; tokenExp = 0; folderId = null;
    LS.del('kd_token'); LS.del('kd_connected'); LS.del('kd_folder');
    await idb.clear('entries'); await idb.clear('blobs');
  }

  window.Drive = {
    AuthError, isConfigured, wasConnected, connect, signOut,
    cachedEntries, syncEntries, saveEntry, deleteEntry, trash, uploadMedia, mediaBlob, newId,
    hasToken: () => !!token && Date.now() < tokenExp,
  };
})();
