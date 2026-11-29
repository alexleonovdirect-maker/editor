'use strict';

// ---------- Хранилище: IndexedDB (места хватает на целые книги), запасной вариант — localStorage ----------

const DB_NAME = 'editor';
const STORE = 'works';
const LS_KEY = 'editor.works';
const SAVE_DELAY_MS = 400;   // пауза в наборе, после которой текст записывается

const db = (() => {
  let conn = null;
  function open() {
    if (conn) return conn;
    conn = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return conn;
  }
  function tx(mode, fn) {
    return open().then((d) => new Promise((resolve, reject) => {
      const t = d.transaction(STORE, mode);
      const out = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(out && out.result);
      t.onerror = () => reject(t.error);
    }));
  }
  const lsAll = () => { try { return JSON.parse(localStorage.getItem(LS_KEY)) || []; } catch (e) { return []; } };
  const lsWrite = (list) => { try { localStorage.setItem(LS_KEY, JSON.stringify(list)); } catch (e) {} };
  let useLS = !('indexedDB' in window);

  return {
    async all() {
      if (!useLS) {
        try { return await tx('readonly', (s) => s.getAll()); } catch (e) { useLS = true; }
      }
      return lsAll();
    },
    async put(work) {
      if (!useLS) return tx('readwrite', (s) => s.put(work));
      lsWrite([...lsAll().filter((w) => w.id !== work.id), work]);
    },
    async remove(id) {
      if (!useLS) return tx('readwrite', (s) => s.delete(id));
      lsWrite(lsAll().filter((w) => w.id !== id));
    },
  };
})();

// Просим браузер не удалять данные при нехватке места.
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// ---------- Данные ----------

let works = [];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const findWork = (id) => works.find((w) => w.id === id);

// Отложенная запись: копим изменения и пишем, когда человек замер.
// dirty = правка ещё не отправлена на Google Диск.
const pending = new Map();
let saveTimer = null;
let localState = 'saved';                 // saving | saved | error
let paintStatus = () => {};               // обновляет строку состояния на открытом экране
function setLocal(st) { localState = st; paintStatus(); }

function touch(work) {
  work.updatedAt = Date.now();
  work.dirty = true;
  pending.set(work.id, work);
  setLocal('saving');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, SAVE_DELAY_MS);
  schedulePush();
}
// Запись без изменения даты правки — для служебных полей синхронизации.
function persistQuiet(work) { if (!pending.has(work.id)) return db.put(work); }

async function flush() {
  clearTimeout(saveTimer);
  const batch = [...pending.values()];
  pending.clear();
  if (!batch.length) return;
  try {
    await Promise.all(batch.map((w) => db.put(w)));
    if (!pending.size) setLocal('saved');
  } catch (e) {
    batch.forEach((w) => pending.set(w.id, w));
    setLocal('error');
  }
}
window.addEventListener('pagehide', flush);
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); else sync(); });

// ---------- Слова и склонения ----------

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
const fmt = (n) => n.toLocaleString('ru-RU');
const countWords = (s) => (String(s || '').match(/[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*/gu) || []).length;
const wordsLabel = (n) => `${fmt(n)} ${plural(n, 'слово', 'слова', 'слов')}`;
const dateLabel = (t) => new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
const nameOf = (doc) => doc.title.trim() || 'Без названия';

// Документы из первой версии (книги с главами) превращаются в один текст.
function normalize(doc) {
  if (Array.isArray(doc.chapters)) {
    const parts = doc.chapters.map((c, i) =>
      doc.chapters.length > 1 ? `${c.title.trim() || `Глава ${i + 1}`}\n\n${c.text}` : c.text);
    doc.text = parts.join('\n\n\n');
    delete doc.chapters;
    delete doc.kind;
    db.put(doc);
  }
  if (typeof doc.text !== 'string') doc.text = '';
  return doc;
}

// ---------- Построение разметки ----------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}

const app = document.getElementById('app');
const show = (...nodes) => app.replaceChildren(...nodes.filter((n) => n != null && n !== false));

// Поле растёт по тексту. Во время набора оно только растёт (без промежуточного сжатия — иначе страница
// на миг укорачивается и экран дёргается). Подогнать точно, в том числе уменьшить, — fit = true.
function autosize(ta, fit = false) {
  if (!fit) {
    if (ta.scrollHeight > ta.clientHeight) ta.style.height = ta.scrollHeight + 'px';
    return;
  }
  const y = window.scrollY;
  ta.style.height = 'auto';
  ta.style.height = ta.scrollHeight + 'px';
  window.scrollTo(0, y);
}

// Строка, где стоит курсор, не уходит под клавиатуру и строку состояния: страница сдвигается ровно настолько,
// чтобы строка встала над ними, — по строчке за раз, без рывков.
// Положение курсора меряем «зеркалом»: невидимым блоком с тем же текстом и той же шириной.
const mirror = h('div', { 'aria-hidden': 'true' });
Object.assign(mirror.style, { position: 'absolute', top: '0', left: '-9999px', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', wordBreak: 'normal' });
let caretFrame = 0;
const touchScreen = () => matchMedia('(pointer: coarse)').matches;

function keepCaretVisible(ta) {
  cancelAnimationFrame(caretFrame);
  caretFrame = requestAnimationFrame(() => {
    if (document.activeElement !== ta) return;
    if (!mirror.isConnected) document.body.append(mirror);
    const cs = getComputedStyle(ta);
    Object.assign(mirror.style, { width: ta.clientWidth + 'px', font: cs.font, lineHeight: cs.lineHeight, letterSpacing: cs.letterSpacing, padding: cs.padding });
    const mark = h('span', {}, '​');
    mirror.replaceChildren(ta.value.slice(0, ta.selectionEnd), mark);
    const lineH = mark.offsetHeight || 28;

    const vv = window.visualViewport;
    const viewH = vv ? vv.height : window.innerHeight;
    const viewTop = vv ? vv.offsetTop : 0;
    const status = app.querySelector('.status');
    const bottom = viewH - (status ? status.offsetHeight : 0) - Math.round(lineH * 0.5);  // нижняя граница видимого
    const caretY = ta.getBoundingClientRect().top + mark.offsetTop - viewTop;            // от верха видимой области

    const bar = app.querySelector('.bar');
    const top = Math.max(0, bar ? bar.getBoundingClientRect().bottom - viewTop : 0) + Math.round(lineH * 0.5); // под верхней строкой

    let shift = 0;
    if (caretY + lineH > bottom) shift = caretY + lineH - bottom;     // строка ушла вниз — подтянуть ровно до границы
    else if (caretY < top) shift = caretY - top;                     // ушла вверх под верхнюю строку
    if (Math.abs(shift) >= 1) window.scrollBy(0, Math.round(shift));
  });
}

if (window.visualViewport) {
  // Клавиатура появилась или сменила высоту.
  visualViewport.addEventListener('resize', () => {
    const ta = document.activeElement;
    if (ta && ta.classList && ta.classList.contains('text')) keepCaretVisible(ta);
  });
}

// ---------- Экран: список документов ----------

function renderLibrary() {
  app.className = 'screen';
  paintStatus = () => { const old = app.querySelector('.account'); if (old) old.replaceWith(accountLine()); };
  document.title = 'Редактор';
  const sorted = [...works].sort((a, b) => b.updatedAt - a.updatedAt);
  const n = works.length;
  const input = h('input', { type: 'text', placeholder: 'новый документ', enterkeyhint: 'done', maxLength: 200 });

  show(
    h('header', {},
      h('h1', {}, 'Тексты'),
      h('p', { class: 'meta' }, n ? `${n} ${plural(n, 'документ', 'документа', 'документов')}` : ''),
      accountLine(),
      importButton()),
    h('ul', { class: 'list' }, sorted.map((d) => h('li', { class: 'row' },
      h('a', { class: 'open', href: `#/d/${d.id}` },
        h('span', { class: 'name' }, nameOf(d)),
        h('span', { class: 'sub' }, `${wordsLabel(countWords(d.text))} · ${dateLabel(d.updatedAt)}`)),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Удалить', onclick: () => removeDoc(d) }, '×')))),
    n ? null : h('p', { class: 'empty' }, 'документов пока нет — создайте первый ниже'),
    h('form', {
      class: 'add', autocomplete: 'off',
      onsubmit: (e) => {
        e.preventDefault();
        const d = { id: uid(), title: input.value.trim(), text: '', createdAt: Date.now(), updatedAt: Date.now() };
        works.push(d);
        db.put(d);
        location.hash = `#/d/${d.id}`;
      },
    },
      input,
      h('button', { class: 'plus', type: 'submit', 'aria-label': 'Создать' }, '+')),
  );
}

// ---------- Открыть файл: .docx (Word, Pages → Экспортировать → Word) или .txt ----------

function importButton() {
  const picker = h('input', {
    type: 'file', accept: '.docx,.txt,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain',
    multiple: true, hidden: true,
    onchange: () => { const files = [...picker.files]; picker.value = ''; importFiles(files); },
  });
  return h('p', { class: 'meta import' },
    h('button', { class: 'pill', type: 'button', onclick: () => picker.click() }, 'Открыть файл'),
    ' Word (.docx) или .txt',
    picker);
}

async function importFiles(files) {
  const added = [];
  const failed = [];
  for (const file of files) {
    const base = file.name.replace(/\.(docx|txt)$/i, '').trim();
    try {
      let title = '', text = '';
      if (/\.docx$/i.test(file.name)) ({ title, text } = await Docx.read(file));
      else if (/\.txt$/i.test(file.name) || file.type === 'text/plain') text = (await file.text()).replace(/\r\n?/g, '\n');
      else throw new Error('нужен файл .docx или .txt');
      const d = { id: uid(), title: title || base, text, createdAt: Date.now(), updatedAt: Date.now() };
      works.push(d);
      touch(d);
      added.push(d);
    } catch (e) {
      failed.push(`«${file.name}»: ${e.message}`);
    }
  }
  await flush();
  if (failed.length) alert('Не получилось открыть:\n' + failed.join('\n'));
  if (added.length === 1) location.hash = `#/d/${added[0].id}`;
  else route();
}

async function removeDoc(d) {
  if (!confirm(`Удалить «${nameOf(d)}» насовсем? Вернуть не получится.`)) return;
  works = works.filter((x) => x !== d);
  pending.delete(d.id);
  if (d.driveId) addTombstone(d.driveId);
  await db.remove(d.id);
  route();
  sync();
}

// ---------- Экран: документ ----------

function renderEditor(doc) {
  app.className = 'screen editing';
  document.title = nameOf(doc);

  const state = h('span', { class: 'state' });
  const words = h('span', {}, wordsLabel(countWords(doc.text)));
  paintStatus = () => state.replaceChildren(statusLine());
  paintStatus();

  const text = h('textarea', {
    class: 'text', value: doc.text, spellcheck: true,
    placeholder: 'Начните писать…', 'aria-label': 'Текст',
    oninput: () => {
      doc.text = text.value;
      words.textContent = wordsLabel(countWords(doc.text));
      autosize(text);
      keepCaretVisible(text);
      touch(doc);
    },
    // На телефоне при касании текста выезжает клавиатура — поднимаем строку сразу и после того, как она выехала.
    onfocus: () => { if (touchScreen()) setTimeout(() => keepCaretVisible(text), 350); },
    onblur: () => autosize(text, true),
  });

  const title = h('textarea', {
    class: 'title-input', rows: 1, value: doc.title, placeholder: 'Название',
    spellcheck: false, 'aria-label': 'Название',
    oninput: () => { doc.title = title.value.replace(/\n/g, ' '); title.value = doc.title; autosize(title, true); touch(doc); },
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); text.focus(); } },
  });
  requestAnimationFrame(() => { autosize(title, true); autosize(text, true); });

  show(
    h('div', { class: 'bar' },
      h('a', { class: 'back', href: '#/' }, '‹ тексты'),
      h('div', { class: 'actions' },
        h('button', { class: 'pill', type: 'button', onclick: () => exportPDF(doc) }, 'PDF'),
        h('button', { class: 'pill', type: 'button', onclick: () => exportPages(doc) }, 'Pages'))),
    title,
    text,
    h('div', { class: 'status' }, state, words),
  );
  if (!doc.title) title.focus(); else if (!doc.text) text.focus();
}

// ---------- Выгрузка ----------

function fileName(doc) {
  return nameOf(doc).replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 120) || 'Без названия';
}

// PDF: браузер печатает подготовленную вёрстку, в окне печати выбирается «Сохранить как PDF».
function exportPDF(doc) {
  flush();
  const box = document.getElementById('print');
  const paragraphs = String(doc.text || '').split(/\r?\n/).map((line) => h('p', {}, line || ' '));
  box.replaceChildren(h('section', { class: 'p-chapter' }, doc.title.trim() ? h('h2', {}, doc.title.trim()) : null, paragraphs));

  // Имя файла PDF браузер берёт из заголовка страницы.
  const prev = document.title;
  document.title = fileName(doc);
  const restore = () => { document.title = prev; box.replaceChildren(); window.removeEventListener('afterprint', restore); };
  window.addEventListener('afterprint', restore);
  window.print();
}

// Pages: файл .docx — Pages открывает его как свой документ.
async function exportPages(doc) {
  flush();
  const blob = Docx.build(doc.title.trim(), doc.text);
  const name = fileName(doc) + '.docx';
  const file = new File([blob], name, { type: blob.type });

  // На телефоне удобнее системное меню «Поделиться» (там есть «Открыть в Pages» и «Сохранить в Файлы»).
  const touchDevice = matchMedia('(pointer: coarse)').matches;
  if (touchDevice && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------- Google Диск: синхронизация ----------
// Каждый документ — файл «Название.txt» в папке «Редактор» на Google Диске.
// Сначала всё пишется на устройство, затем, когда есть связь, уходит на Диск.

const PUSH_DELAY_MS = 2000;     // пауза в наборе, после которой правка уходит на Диск
const TRASH_KEY = 'editor.trash';
let syncState = Drive.connected() ? 'syncing' : 'off';   // off | syncing | ok | offline | relogin
let busy = null;                // идущая синхронизация (одна за раз)
let again = false;              // за время работы появились новые правки
let pushTimer = null;

const tombstones = () => { try { return JSON.parse(localStorage.getItem(TRASH_KEY)) || []; } catch (e) { return []; } };
const saveTombstones = (ids) => { try { localStorage.setItem(TRASH_KEY, JSON.stringify(ids)); } catch (e) {} };
const addTombstone = (id) => saveTombstones([...new Set([...tombstones(), id])]);

// На Диске каждый документ — файл Word «Название.docx» (его открывают Pages, Word и Google Документы).
// Ранние версии писали .txt: такие файлы читаются как раньше и при следующей отправке становятся .docx.
const driveName = (doc) => fileName(doc) + '.docx';
const driveBody = (title, text) => Docx.build(title.trim(), text);
const isDocx = (f) => /\.docx$/i.test(f.name) || /wordprocessingml/.test(f.mimeType || '');
const titleFromName = (name) => { const t = name.replace(/\.(txt|docx)$/i, '').trim(); return t === 'Без названия' ? '' : t; };

async function readRemote(f) {
  const blob = await Drive.read(f.id);
  if (isDocx(f)) return (await Docx.read(blob)).text;
  return new TextDecoder('utf-8').decode(await blob.arrayBuffer());
}

function setSync(st) { syncState = st; paintStatus(); }

function schedulePush() {
  if (!Drive.connected()) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => sync({ pushOnly: true }), PUSH_DELAY_MS);
}

function sync(opts = {}) {
  if (!Drive.connected()) { setSync('off'); return Promise.resolve(); }
  if (!Drive.ready()) { setSync('relogin'); return Promise.resolve(); }
  if (busy) { again = true; return busy; }
  busy = (async () => {
    setSync('syncing');
    try {
      await flush();
      const changed = opts.pushOnly ? await push() : await fullSync();
      setSync('ok');
      if (changed) refreshScreen();
    } catch (e) {
      setSync(e.auth ? 'relogin' : 'offline');
    } finally {
      busy = null;
      if (again) { again = false; sync(); }
    }
  })();
  return busy;
}

// Отправить на Диск все неотправленные правки и новые документы. Возвращает true, если поменялся список.
async function push() {
  const { id: folderId, created } = await Drive.folder();
  if (created) detachAll();
  let changed = false;

  for (const fileId of tombstones()) {
    await Drive.trash(fileId);
    saveTombstones(tombstones().filter((x) => x !== fileId));
  }

  for (const doc of works.filter((d) => d.dirty || !d.driveId)) {
    const title = doc.title, text = doc.text, name = driveName(doc);
    const body = driveBody(title, text);
    let f;
    if (doc.driveId) {
      const m = await Drive.meta(doc.driveId);
      if (m && !m.trashed && m.modifiedTime !== doc.driveModified) {
        // Файл успели поменять на другом устройстве — разбираемся при полной синхронизации.
        again = true;
        continue;
      }
      f = m && !m.trashed ? await Drive.update(doc.driveId, name, body) : await Drive.create(folderId, name, body);
    } else {
      f = await Drive.create(folderId, name, body);
      changed = true;
    }
    if (!works.includes(doc)) { await Drive.trash(f.id); continue; }   // документ удалили, пока шла загрузка
    doc.driveId = f.id;
    doc.driveModified = f.modifiedTime;
    if (doc.title === title && doc.text === text) doc.dirty = false;  // если пока грузили, правок не было
    await persistQuiet(doc);
  }
  return changed;
}

// Полная сверка: забрать с Диска новое и изменённое, убрать удалённое, отправить своё.
async function fullSync() {
  const { id: folderId, created } = await Drive.folder();
  if (created) detachAll();
  for (const fileId of tombstones()) {
    await Drive.trash(fileId);
    saveTombstones(tombstones().filter((x) => x !== fileId));
  }
  const remote = await Drive.list(folderId);
  const remoteIds = new Set(remote.map((f) => f.id));
  let changed = false;

  for (const f of remote) {
    const doc = works.find((d) => d.driveId === f.id);
    if (doc && doc.driveModified === f.modifiedTime) {
      // Старый .txt без новых правок — переотправим, и он станет .docx.
      if (!isDocx(f) && !doc.dirty) { doc.dirty = true; await persistQuiet(doc); }
      continue;
    }
    let text;
    try {
      text = await readRemote(f);
    } catch (e) {
      if (e instanceof Error && 'status' in e) throw e;   // ошибка связи с Диском
      continue;                                          // файл не читается (повреждён) — не трогаем его
    }
    const at = Date.parse(f.modifiedTime) || Date.now();
    if (!doc) {
      const d = { id: uid(), title: titleFromName(f.name), text, createdAt: at, updatedAt: at, driveId: f.id, driveModified: f.modifiedTime, dirty: false };
      works.push(d);
      await db.put(d);
    } else {
      if (doc.dirty && doc.text !== text) {
        // Один документ правили в двух местах: версия с Диска остаётся, своя — отдельной копией.
        const copy = { id: uid(), title: `${doc.title.trim() || 'Без названия'} (копия с этого устройства)`, text: doc.text, createdAt: Date.now(), updatedAt: Date.now(), dirty: true };
        works.push(copy);
        await db.put(copy);
      }
      pending.delete(doc.id);
      Object.assign(doc, { title: titleFromName(f.name), text, updatedAt: at, driveModified: f.modifiedTime, dirty: false });
      await db.put(doc);
    }
    changed = true;
  }

  // Файла на Диске больше нет — его удалили на другом устройстве (или в самом Диске).
  for (const doc of [...works]) {
    if (!doc.driveId || remoteIds.has(doc.driveId)) continue;
    if (doc.dirty) {
      doc.driveId = null;            // здесь есть свежие правки — загрузим документ заново
    } else {
      works = works.filter((d) => d !== doc);
      pending.delete(doc.id);
      await db.remove(doc.id);
    }
    changed = true;
  }

  return (await push()) || changed;
}

// Папку на Диске создали заново или вошли другим аккаунтом — всё своё загружаем как новые файлы.
function detachAll() {
  for (const d of works) { d.driveId = null; d.driveModified = null; d.dirty = true; db.put(d); }
  saveTombstones([]);
}

function refreshScreen() {
  const [, id] = location.hash.replace(/^#\/?/, '').split('/');
  if (!id) return route();
  const doc = findWork(id);
  if (!doc) return route();
  // Открытый документ: подменяем текст, только если человек сейчас его не печатает.
  const ta = app.querySelector('.text');
  const title = app.querySelector('.title-input');
  if (ta && document.activeElement !== ta && ta.value !== doc.text) { ta.value = doc.text; autosize(ta, true); }
  if (title && document.activeElement !== title && title.value !== doc.title) { title.value = doc.title; autosize(title, true); }
  paintStatus();
}

async function signIn() {
  try {
    const { switched } = await Drive.signIn();
    if (switched) detachAll();
    paintStatus();
    await sync();
  } catch (e) {
    setSync(Drive.connected() ? 'relogin' : 'off');
    if (!e.auth || !/popup_closed|access_denied/.test(e.message)) alert('Не получилось войти в Google: ' + e.message);
  }
}

function signOut() {
  if (!confirm('Выйти из Google? Тексты останутся на этом устройстве, но перестанут попадать на Google Диск.')) return;
  Drive.signOut();
  setSync('off');
}

// Строка на главном экране: кнопка входа или чей Диск подключён.
function accountLine() {
  if (!Drive.configured) return h('p', { class: 'meta account' }, 'хранится на этом устройстве');
  if (!Drive.connected()) {
    return h('p', { class: 'meta account' },
      h('button', { class: 'pill', type: 'button', onclick: signIn }, 'Войти через Google'),
      ' чтобы хранить тексты на Google Диске');
  }
  return h('p', { class: 'meta account' },
    `Google Диск · ${Drive.email()} · `,
    syncState === 'relogin'
      ? h('button', { class: 'link', type: 'button', onclick: signIn }, 'войти снова')
      : syncLabel(),
    ' · ',
    h('button', { class: 'link', type: 'button', onclick: signOut }, 'выйти'));
}

function syncLabel() {
  return { syncing: 'синхронизирую…', ok: 'синхронизировано', offline: 'нет связи', off: '' }[syncState] || '';
}

// Строка внизу редактора.
function statusLine() {
  if (localState === 'saving') return 'сохраняю…';
  if (localState === 'error') return 'не удалось сохранить';
  if (!Drive.connected()) return 'сохранено на устройстве';
  if (syncState === 'relogin') {
    const f = document.createDocumentFragment();
    f.append('сохранено на устройстве · ', h('button', { class: 'link', type: 'button', onclick: signIn }, 'войти в Google'));
    return f;
  }
  if (syncState === 'offline') return 'нет связи — сохранено на устройстве';
  if (syncState === 'syncing') return 'отправляю на Диск…';
  return 'сохранено на Google Диске';
}

// ---------- Маршруты: #/ и #/d/<id> ----------

function route() {
  flush();
  paintStatus = () => {};
  const [, id] = location.hash.replace(/^#\/?/, '').split('/');
  const doc = id && findWork(id);
  window.scrollTo(0, 0);
  return doc ? renderEditor(doc) : renderLibrary();
}

window.addEventListener('hashchange', route);

db.all().then((list) => { works = (list || []).map(normalize); route(); sync(); });
Drive.preload();
window.addEventListener('online', () => sync());

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
