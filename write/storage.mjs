const safePart = part => part.length > 0 && !part.startsWith('.') && !part.endsWith('.') && part.trim() === part
  && !/[\\:%?#\x00-\x1f\x7f<>"|*]/.test(part);
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const image = /\.(?:png|jpe?g|gif|webp|avif)$/i;

export function validArticlePath(path) {
  if (typeof path !== 'string') return false;
  const parts = path.split('/');
  return parts.length === 3 && parts[0] === 'content' && parts[1] === 'posts'
    && safePart(parts[2]) && /\.(?:md|markdown)$/i.test(parts[2]);
}

export function validAttachmentPath(path) {
  if (typeof path !== 'string') return false;
  const parts = path.split('/');
  if (parts.length < 4 || parts[0] !== 'assets' || !slug.test(parts[2]) || !parts.every(safePart)) return false;
  const filename = parts.at(-1);
  if (parts[1] === 'posts') return image.test(filename);
  if (parts[1] !== 'minecraft' || ['resource-packs', 'vanilla-resources'].includes(parts[2])) return false;
  return (parts.length === 4 && filename === 'scene.json') || image.test(filename) || /\.(?:litematica?|nbt)$/i.test(filename);
}

export function newDraft(source = '', path = '') {
  return { id: crypto.randomUUID(), title: '', path, source, attachments: [], baseSha: null, publish: null, revision: 0, updatedAt: 0 };
}

export function validateDraft(draft) {
  if (!draft || typeof draft.id !== 'string' || !draft.id || typeof draft.source !== 'string'
      || (draft.path !== '' && !validArticlePath(draft.path)) || !Array.isArray(draft.attachments)) {
    throw new Error('草稿或文章路径无效。');
  }
  const seen = new Set();
  for (const asset of draft.attachments) {
    if (!validAttachmentPath(asset.path) || !(asset.blob instanceof Blob)) throw new Error('附件路径或数据无效：' + asset.path);
    const key = asset.path.normalize('NFC').toLowerCase();
    if (seen.has(key)) throw new Error('附件路径重复：' + asset.path);
    seen.add(key);
  }
}

let connection;
// Each association is made only after a successful read or committed write.
// Changing the text should never rewrite the bytes of the same photographs.
const storedBlobs = new WeakMap();

function database() {
  if (!connection) connection = new Promise((resolve, reject) => {
    const request = indexedDB.open('gudu-offline-writer', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('drafts', { keyPath: 'id' });
      request.result.createObjectStore('assets', { keyPath: ['draftId', 'path'] })
        .createIndex('draftId', 'draftId');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = null; };
      db.onclose = () => { connection = null; };
      resolve(db);
    };
    request.onerror = () => { connection = null; reject(request.error); };
  });
  return connection;
}

async function transaction(mode, work) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['drafts', 'assets'], mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
    let result, error;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(error ?? tx.error ?? new Error('草稿保存已中断。'));
    const fail = cause => { error = cause; tx.abort(); };
    try { work(tx.objectStore('drafts'), tx.objectStore('assets'), value => { result = value; }, fail); }
    catch (cause) { fail(cause); }
  });
}

function conflict() {
  return Object.assign(new Error('这篇草稿已在另一个窗口修改或移除，请重新打开，或把当前内容另存为新草稿。'), { code: 'CONFLICT' });
}

export function listDrafts() {
  return transaction('readonly', (drafts, assets, done) => {
    const request = drafts.getAll();
    request.onsuccess = () => done(request.result.map(({ id, path, title, updatedAt, revision, removalSourceSha }) =>
      ({ id, path, title: title || '未命名文章', updatedAt, revision, removalSourceSha })).sort((a, b) => b.updatedAt - a.updatedAt));
  });
}

export function getDraft(id) {
  return transaction('readonly', (drafts, assets, done, fail) => {
    const request = drafts.get(id);
    request.onsuccess = () => {
      const draft = request.result;
      if (!draft) { done(null); return; }
      const bytes = assets.index('draftId').getAll(id);
      bytes.onsuccess = () => {
        const byPath = new Map(bytes.result.map(asset => [asset.path, asset]));
        for (const asset of draft.attachments) {
          const stored = byPath.get(asset.path);
          if (!stored) { fail(new Error('本机缺少草稿附件：' + asset.path)); return; }
          asset.blob = stored.blob;
          storedBlobs.set(asset.blob, stored.key);
          delete asset.key;
        }
        done(draft);
      };
    };
  });
}

export async function saveDraft(draft) {
  validateDraft(draft);
  // Snapshot fields before opening IndexedDB, even while the editor keeps typing.
  const { attachments, ...fields } = draft;
  const record = structuredClone(fields);
  const payloads = attachments.map(({ blob, ...meta }) => ({ blob, meta: structuredClone(meta) }));
  record.revision = draft.revision + 1;
  record.updatedAt = Date.now();
  await transaction('readwrite', (drafts, assets, done, fail) => {
    const request = drafts.get(record.id);
    request.onsuccess = () => {
      const previous = request.result;
      if ((previous?.revision ?? 0) !== record.revision - 1) { fail(conflict()); return; }
      const old = new Map(previous?.attachments.map(asset => [asset.path, asset]) ?? []);
      record.attachments = payloads.map(({ blob, meta }) => {
        const existing = old.get(meta.path);
        old.delete(meta.path);
        const key = existing?.key && storedBlobs.get(blob) === existing.key ? existing.key : crypto.randomUUID();
        if (key !== existing?.key) assets.put({ draftId: record.id, path: meta.path, key, blob });
        return { ...meta, key };
      });
      for (const path of old.keys()) assets.delete([record.id, path]);
      drafts.put(record);
      done();
    };
  });
  return { ...record, attachments: payloads.map(({ blob, meta }, index) => {
    storedBlobs.set(blob, record.attachments[index].key);
    return { ...meta, blob };
  }) };
}

// Read and insert in one transaction: retries and simultaneous tabs share the
// same intact copy, and a previous copy that the author edited is kept.
export function retainRepositoryDraft(path, sha, title, source) {
  const record = { ...newDraft(source, path), title, removalSourceSha: sha, updatedAt: Date.now(), revision: 1 };
  validateDraft(record);
  return transaction('readwrite', (drafts, assets, done) => {
    const request = drafts.getAll();
    request.onsuccess = () => {
      const existing = request.result.find(item => item.path === path && item.removalSourceSha === sha
        && item.source === source && !item.baseSha && !item.publish && !item.attachments.length);
      if (existing) { done(existing.id); return; }
      drafts.add(record);
      done(record.id);
    };
  });
}

export function deleteDraft(id, revision) {
  return transaction('readwrite', (drafts, assets, done, fail) => {
    const request = drafts.get(id);
    request.onsuccess = () => {
      const current = request.result;
      if (!current || current.revision !== revision) { fail(conflict()); return; }
      for (const { path } of current.attachments) assets.delete([id, path]);
      drafts.delete(id);
      done();
    };
  });
}
