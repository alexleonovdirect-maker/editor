// Резервная копия Редактора на втором Google-аккаунте.
// Запускается в Google Apps Script (script.google.com) под ВТОРОЙ почтой.
// Раз в час копирует файлы из папки «Редактор», которой поделился основной аккаунт,
// в собственную папку «Редактор — резервная копия». Копии принадлежат второму аккаунту:
// если на основном Диске что-то удалить, в резервной папке оно останется.

const SOURCE_NAME = 'Редактор';
const BACKUP_NAME = 'Редактор — резервная копия';

// Запустить один раз вручную: включает ежечасную копию и сразу делает первую.
function setup() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('backup').timeBased().everyHours(1).create();
  backup();
}

function backup() {
  const source = findShared(SOURCE_NAME);
  if (!source) {
    throw new Error('Не вижу папку «' + SOURCE_NAME + '». Проверьте, что основной аккаунт поделился ею с этой почтой.');
  }
  const target = findOrCreate(BACKUP_NAME);

  const copies = {};
  const existing = target.getFiles();
  while (existing.hasNext()) {
    const f = existing.next();
    copies[f.getName()] = f;
  }

  let added = 0, updated = 0;
  const files = source.getFiles();
  while (files.hasNext()) {
    const f = files.next();
    const name = f.getName();
    const copy = copies[name];
    if (!copy) {
      f.makeCopy(name, target);
      added++;
    } else if (f.getLastUpdated() > copy.getLastUpdated()) {
      // Прежняя копия уходит в корзину второго аккаунта (там она хранится 30 дней), на её место — свежая.
      copy.setTrashed(true);
      f.makeCopy(name, target);
      updated++;
    }
  }
  console.log('Новых: ' + added + ', обновлено: ' + updated);
}

function findShared(name) {
  const it = DriveApp.searchFolders("title = '" + name + "' and sharedWithMe = true and trashed = false");
  return it.hasNext() ? it.next() : null;
}

function findOrCreate(name) {
  const it = DriveApp.getRootFolder().getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}
