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

export function validateDraft(draft, allowPointers = false) {
  if (!draft || typeof draft.id !== 'string' || !draft.id || typeof draft.source !== 'string'
      || (draft.path !== '' && !validArticlePath(draft.path)) || !Array.isArray(draft.attachments)) {
    throw new Error('草稿或文章路径无效。');
  }
  const seen = new Set();
  for (const asset of draft.attachments) {
    const pointer = allowPointers && /^[a-f0-9]{40}$/.test(asset.sha) && typeof asset.type === 'string'
      && Number.isSafeInteger(asset.size) && asset.size >= 0;
    if (!validAttachmentPath(asset.path) || (!(asset.blob instanceof Blob) && !pointer)) throw new Error('附件路径或数据无效：' + asset.path);
    const key = asset.path.normalize('NFC').toLowerCase();
    if (seen.has(key)) throw new Error('附件路径重复：' + asset.path);
    seen.add(key);
  }
}

let connection;
const storedBlobs = new WeakMap();

function database() {
  if (!connection) connection = new Promise((resolve, reject) => {
    const request = indexedDB.open('gudu-offline-writer', 2);
    request.onupgradeneeded = event => {
      const db = request.result;
      if (event.oldVersion < 1) {
        db.createObjectStore('drafts', { keyPath: 'id' });
        db.createObjectStore('assets', { keyPath: ['draftId', 'path'] }).createIndex('draftId', 'draftId');
      }
      db.createObjectStore('sync');
      request.transaction.objectStore('drafts').createIndex('pending', 'pending');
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

export function resultOf(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// Callers await only requests on this transaction. Network IO and hashing must
// finish outside it, before acquiring the local revision for replacement.
export async function draftTransaction(mode, work) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['drafts','assets','sync'], mode, mode === 'readwrite' ? { durability: 'strict' } : undefined);
    let value, cause;
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(cause ?? tx.error ?? new Error('草稿保存已中断。'));
    Promise.resolve(work({drafts:tx.objectStore('drafts'), assets:tx.objectStore('assets'), sync:tx.objectStore('sync')}))
      .then(result => { value = result; }, error => {
        cause = error;
        try { tx.abort(); } catch { reject(error); }
      });
  });
}

export function draftConflict() {
  return Object.assign(new Error('这篇草稿已在另一个窗口修改或移除，请重新打开，或把当前内容另存为新草稿。'), { code: 'CONFLICT' });
}

export function listDrafts() {
  return draftTransaction('readonly', async ({drafts}) => (await resultOf(drafts.getAll()))
    .filter(draft => !draft.deleted).map(({ id, path, title, updatedAt, revision, removalSourceSha, evicted, pending, attachments }) => ({
      id, path, title: title || '未命名文章', updatedAt, revision, removalSourceSha, evicted: !!evicted, pending: !!pending,
      cached: !evicted && attachments.every(asset => !!asset.key),
    })).sort((a,b) => b.updatedAt - a.updatedAt));
}

export function draftFields(draft) {
  const { id, title, path, source, baseSha, publish, removalSourceSha, revision, updatedAt } = draft;
  return { id, title, path, source, baseSha, publish, removalSourceSha, revision, updatedAt };
}

export async function readEditorDraft({assets}, record) {
  if (!record || record.deleted || record.evicted) return null;
  let bytes = [];
  if (record.attachments.some(asset => asset.key)) bytes = await resultOf(assets.index('draftId').getAll(record.id));
  const byPath = new Map(bytes.map(asset => [asset.path, asset]));
  const attachments = record.attachments.map(({key, ...meta}) => {
    if (!key) return meta;
    const item = byPath.get(meta.path);
    if (item?.key !== key || !(item.blob instanceof Blob)) throw new Error('本机缺少草稿附件：' + meta.path);
    storedBlobs.set(item.blob, key);
    return {...meta, blob:item.blob};
  });
  return {...draftFields(record), attachments};
}

export function getDraft(id) {
  return draftTransaction('readonly', async stores => readEditorDraft(stores, await resultOf(stores.drafts.get(id))));
}

export function removeDraftRecord({drafts,assets}, record) {
  if (!record) return;
  for (const item of record.attachments) if (item.key) assets.delete([record.id,item.path]);
  drafts.delete(record.id);
}

// Preserve unchanged local blob bytes on ordinary keystrokes, including a
// newer cached copy that arrived after a pointer-only draft entered the editor.
function saveAttachments({assets}, previous, draft) {
  const old = new Map(previous?.attachments.map(asset => [asset.path,asset]) ?? []);
  const pointers = draft.attachments.map(({blob, ...meta}) => {
    const existing = old.get(meta.path);
    old.delete(meta.path);
    if (!blob) {
      if (existing?.sha === meta.sha) return {...meta,key:existing.key};
      if (existing?.key) assets.delete([draft.id,meta.path]);
      return meta;
    }
    if (existing?.key && storedBlobs.get(blob) === existing.key) return {...existing,baseSha:meta.baseSha};
    const key = crypto.randomUUID();
    assets.put({draftId:draft.id,path:meta.path,key,blob});
    return {path:meta.path,baseSha:meta.baseSha,key};
  });
  for (const item of old.values()) if (item.key) assets.delete([draft.id,item.path]);
  return pointers;
}

export async function saveDraft(draft) {
  validateDraft(draft,true);
  const fields = structuredClone(draftFields(draft));
  const incoming = {...fields, attachments:draft.attachments.map(({blob,...meta}) => ({...structuredClone(meta),blob}))};
  const record = await draftTransaction('readwrite', async stores => {
    const previous = await resultOf(stores.drafts.get(incoming.id));
    if (previous?.deleted || previous?.evicted || (previous?.revision ?? 0) !== incoming.revision) throw draftConflict();
    const settings = await resultOf(stores.sync.get('settings'));
    const record = {...previous, ...fields, revision:fields.revision + 1, updatedAt:Date.now(),
      attachments:saveAttachments(stores,previous,incoming), pending:settings?.initialized ? 1 : 0};
    stores.drafts.put(record);
    return record;
  });
  incoming.attachments.forEach(({blob},index) => { if (blob) storedBlobs.set(blob,record.attachments[index].key); });
  return {...draftFields(record),attachments:incoming.attachments};
}

export function retainRepositoryDraft(path, sha, title, source) {
  const record = {...newDraft(source,path), title, removalSourceSha:sha, updatedAt:Date.now(), revision:1};
  validateDraft(record);
  return draftTransaction('readwrite', async ({drafts,sync}) => {
    const existing = (await resultOf(drafts.getAll())).find(item => !item.deleted && item.path === path && item.removalSourceSha === sha
      && item.source === source && !item.baseSha && !item.publish && !item.attachments.length);
    if (existing) return existing.id;
    record.pending = (await resultOf(sync.get('settings')))?.initialized ? 1 : 0;
    drafts.add(record);
    return record.id;
  });
}

export function deleteDraft(id, revision) {
  return draftTransaction('readwrite', async stores => {
    const current = await resultOf(stores.drafts.get(id));
    if (!current || current.deleted || current.revision !== revision) throw draftConflict();
    removeDraftRecord(stores,current);
    if (current.base || current.attempt) {
      stores.drafts.put({id,revision:revision + 1,base:current.base,attempt:current.attempt,deleted:true,attachments:[],pending:1});
    }
  });
}
