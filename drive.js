'use strict';
// Google Диск: вход через Google и работа с файлами в папке «Редактор».
// Доступ drive.file — приложение видит только файлы, которые создало само, остальной Диск ему не виден.

const Drive = (() => {
  const API = 'https://www.googleapis.com/drive/v3';
  const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  const FOLDER_NAME = 'Редактор';
  const FOLDER_MIME = 'application/vnd.google-apps.folder';
  const KEY = 'editor.google';
  const clientId = ((window.EDITOR_CONFIG || {}).googleClientId || '').trim();

  // token живёт час; email — кто вошёл; lastEmail — чей Диск был в прошлый раз; folderId — папка «Редактор».
  let s = { token: null, expires: 0, email: '', lastEmail: '', folderId: null };
  try { Object.assign(s, JSON.parse(localStorage.getItem(KEY)) || {}); } catch (e) {}
  const persist = () => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) {} };

  class DriveError extends Error {
    constructor(message, { status = 0, auth = false } = {}) { super(message); this.status = status; this.auth = auth; }
  }

  // ---------- Вход ----------

  let gis = null;        // загрузка библиотеки Google
  let tokenClient = null;
  let waiting = null;    // { resolve, reject } текущего запроса входа

  function loadGis() {
    if (!clientId) return Promise.reject(new DriveError('Google не настроен'));
    if (gis) return gis;
    gis = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = 'https://accounts.google.com/gsi/client';
      el.async = true;
      el.onload = () => {
        tokenClient = google.accounts.oauth2.initTokenClient({
          client_id: clientId,
          scope: SCOPE,
          callback: (r) => {
            const w = waiting; waiting = null;
            if (!w) return;
            if (r.error) return w.reject(new DriveError(r.error_description || r.error, { auth: true }));
            s.token = r.access_token;
            s.expires = Date.now() + (Number(r.expires_in) - 120) * 1000;
            persist();
            w.resolve();
          },
          error_callback: (e) => { const w = waiting; waiting = null; if (w) w.reject(new DriveError(e.message || e.type, { auth: true })); },
        });
        resolve();
      };
      el.onerror = () => { gis = null; reject(new DriveError('Нет связи с Google')); };
      document.head.append(el);
    });
    return gis;
  }

  // Вызывать только из нажатия кнопки: иначе браузер заблокирует окно входа.
  function signIn() {
    const ask = () => new Promise((resolve, reject) => {
      waiting = { resolve, reject };
      tokenClient.requestAccessToken({ prompt: s.lastEmail ? '' : 'consent', login_hint: s.lastEmail || undefined });
    });
    const start = tokenClient ? ask() : loadGis().then(ask);
    return start.then(async () => {
      const r = await call(`${API}/about?fields=user(emailAddress)`);
      const email = (await r.json()).user.emailAddress;
      const switched = s.lastEmail && s.lastEmail !== email;
      s.email = email;
      s.lastEmail = email;
      if (switched) s.folderId = null;
      persist();
      return { email, switched };
    });
  }

  function signOut() {
    if (s.token && window.google && google.accounts) google.accounts.oauth2.revoke(s.token, () => {});
    s.token = null; s.expires = 0; s.email = '';
    persist();
  }

  // ---------- Запросы ----------

  async function call(url, opts = {}) {
    if (!s.token || Date.now() > s.expires) throw new DriveError('Нужно войти снова', { auth: true });
    let r;
    try {
      r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${s.token}` } });
    } catch (e) {
      throw new DriveError('Нет связи');
    }
    if (r.status === 401) {
      s.token = null; persist();
      throw new DriveError('Нужно войти снова', { auth: true, status: 401 });
    }
    if (!r.ok) throw new DriveError(`Google Диск ответил ${r.status}`, { status: r.status });
    return r;
  }

  const q = (s) => encodeURIComponent(s);
  const FIELDS = 'id,name,mimeType,modifiedTime,trashed';

  // Папка «Редактор». created = true, если её пришлось создать заново (например, её удалили на Диске).
  async function folder() {
    if (s.folderId) {
      const f = await meta(s.folderId);
      if (f && !f.trashed) return { id: s.folderId, created: false };
      s.folderId = null;
    }
    const query = `mimeType='${FOLDER_MIME}' and name='${FOLDER_NAME}' and trashed=false and 'root' in parents`;
    const found = await (await call(`${API}/files?q=${q(query)}&fields=files(id)&spaces=drive`)).json();
    let created = false;
    if (found.files && found.files.length) {
      s.folderId = found.files[0].id;
    } else {
      const r = await call(`${API}/files?fields=id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_MIME }),
      });
      s.folderId = (await r.json()).id;
      created = true;
    }
    persist();
    return { id: s.folderId, created };
  }

  async function list(folderId) {
    const files = [];
    let page = '';
    do {
      const query = `'${folderId}' in parents and trashed=false and mimeType!='${FOLDER_MIME}'`;
      const r = await call(`${API}/files?q=${q(query)}&fields=nextPageToken,files(${FIELDS})&pageSize=1000&spaces=drive${page ? '&pageToken=' + q(page) : ''}`);
      const data = await r.json();
      files.push(...(data.files || []));
      page = data.nextPageToken || '';
    } while (page);
    return files;
  }

  async function meta(id) {
    try {
      return await (await call(`${API}/files/${id}?fields=${FIELDS}`)).json();
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
  }

  // Содержимое файла как Blob (и .docx, и .txt).
  async function read(id) {
    return (await call(`${API}/files/${id}?alt=media`)).blob();
  }

  // data — Blob (например, .docx) с заданным типом.
  function multipart(metadata, data) {
    const b = 'editor' + Math.random().toString(36).slice(2);
    return {
      headers: { 'Content-Type': `multipart/related; boundary=${b}` },
      body: new Blob([
        `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
        `--${b}\r\nContent-Type: ${data.type || 'application/octet-stream'}\r\n\r\n`,
        data,
        `\r\n--${b}--`,
      ]),
    };
  }

  async function create(folderId, name, data) {
    const r = await call(`${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}`, {
      method: 'POST', ...multipart({ name, parents: [folderId], mimeType: data.type }, data),
    });
    return r.json();
  }

  // Меняет и содержимое, и имя, и тип (так старые .txt становятся .docx).
  async function update(id, name, data) {
    const r = await call(`${UPLOAD}/files/${id}?uploadType=multipart&fields=${FIELDS}`, {
      method: 'PATCH', ...multipart({ name, mimeType: data.type }, data),
    });
    return r.json();
  }

  // Удаление — в корзину Google Диска: там файл ещё 30 дней можно восстановить.
  async function trash(id) {
    try {
      await call(`${API}/files/${id}?fields=id`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trashed: true }),
      });
    } catch (e) {
      if (e.status !== 404) throw e;
    }
  }

  return {
    configured: !!clientId,
    preload: () => { if (clientId) loadGis().catch(() => {}); },
    connected: () => !!s.email,                                  // вход был и не было «выйти»
    ready: () => !!s.email && !!s.token && Date.now() < s.expires, // можно ходить на Диск прямо сейчас
    email: () => s.email,
    signIn, signOut, folder, list, meta, read, create, update, trash,
  };
})();
