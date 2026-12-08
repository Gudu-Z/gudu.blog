import {
  draftTransaction, resultOf, draftConflict, getDraft, readEditorDraft, removeDraftRecord,
} from './storage.mjs';
import { describeDraft } from './sync-remote.mjs';
import { updateArticle } from './format.mjs';

const defaults = {initialized:false,enabled:false,deviceName:''};

export function getDraftSyncSettings() {
  return draftTransaction('readonly', async ({drafts,sync}) => ({
    ...(await resultOf(sync.get('settings')) ?? defaults), pending:await resultOf(drafts.index('pending').count(1)),
  }));
}

// Web Locks release automatically when a page closes. The lock spans the remote
// compare-and-commit and its local acknowledgement, even across browser tabs.
let serial = Promise.resolve();
function exclusive(work) {
  if (globalThis.navigator?.locks) return navigator.locks.request('gudu-writer-draft-sync',work);
  const result = serial.then(work);
  serial = result.catch(() => {});
  return result;
}

export function enableDraftSync(deviceName) {
  const name = deviceName?.trim();
  if (!name || name.length > 40) throw Error('请填写 1 到 40 个字符的设备名称。');
  return exclusive(() => draftTransaction('readwrite', async ({drafts,assets,sync}) => {
    const settings = await resultOf(sync.get('settings'));
    if (!settings?.initialized) {
      drafts.clear();
      assets.clear();
      sync.delete('index');
    }
    sync.put({initialized:true,enabled:true,deviceName:name},'settings');
  }));
}

export function pauseDraftSync() {
  return exclusive(() => draftTransaction('readwrite', async ({sync}) => {
    const settings = await resultOf(sync.get('settings'));
    if (settings) sync.put({...settings,enabled:false},'settings');
  }));
}

export function evictDraft(id, revision) {
  return draftTransaction('readwrite', async stores => {
    const record = await resultOf(stores.drafts.get(id));
    if (!record || record.deleted || record.revision !== revision) throw draftConflict();
    if (record.pending || !record.base) throw Error('请先同步这篇草稿，再移除本机副本。');
    if (record.evicted) return;
    removeDraftRecord(stores,record);
    stores.drafts.put({...record,source:null,attachments:record.base.attachments,revision:revision+1,evicted:true});
  });
}

export async function cacheDraft(id, remote) {
  const record = await draftTransaction('readonly', ({drafts}) => resultOf(drafts.get(id)));
  if (!record || record.deleted) return null;
  const needed = record.attachments.filter(asset => !asset.key);
  if (!record.evicted && !needed.length) return getDraft(id);
  if (!remote) throw Error('请联网并连接草稿同步，再下载这篇草稿。');
  const source = record.evicted ? await remote.readSource(record.base.sourceSha) : record.source;
  const downloaded = new Map();
  for (const asset of needed) downloaded.set(asset.path,await remote.readAttachment(asset));
  await draftTransaction('readwrite', async ({drafts,assets}) => {
    const current = await resultOf(drafts.get(id));
    if (!current || current.deleted || current.revision !== record.revision) throw draftConflict();
    const pointers = current.attachments.map(asset => {
      const blob = downloaded.get(asset.path);
      if (asset.key || !blob) return asset;
      const key = crypto.randomUUID();
      assets.put({draftId:id,path:asset.path,blob,key});
      return {...asset,key};
    });
    drafts.put({...current,source,evicted:false,attachments:pointers});
  });
  return getDraft(id);
}

// An acknowledged upload identifies exactly the attachment keys read before the
// network request. A subsequent keystroke or replacement file may already be
// in IndexedDB. Acknowledge the uploaded revision while preserving later edits.
function acknowledge(stores, current, entry, attempt) {
  if (current.deleted && !entry) {
    removeDraftRecord(stores,current);
    return;
  }
  const uploaded = new Map(entry.attachments.map(asset => [asset.path,asset]));
  const keys = new Map(attempt.keys);
  const attachments = current.attachments.map(asset => {
    const pointer = uploaded.get(asset.path);
    return pointer && asset.key && keys.get(asset.path) === asset.key ? {...asset,...pointer,baseSha:asset.baseSha} : asset;
  });
  stores.drafts.put({...current,base:entry,attempt:null,attachments,pending:Number(current.revision !== attempt.revision)});
}

function replaceFromRemote(stores, current, entry, source) {
  if (!entry) {
    removeDraftRecord(stores,current);
    return;
  }
  const old = new Map(current?.attachments.map(asset => [asset.path,asset]) ?? []);
  const attachments = entry.attachments.map(pointer => {
    const asset = old.get(pointer.path);
    if (asset?.key && asset.sha === pointer.sha) {
      old.delete(pointer.path);
      return {...pointer,key:asset.key};
    }
    return {...pointer};
  });
  for (const asset of old.values()) if (asset.key) stores.assets.delete([entry.id,asset.path]);
  stores.drafts.put({...entry,source,attachments,base:entry,pending:0,revision:(current?.revision ?? 0)+1,
    evicted:!!current?.evicted});
}

// A conflict copy is a new editor draft with an independent publication ID.
// Copy bytes in the same transaction before replacing or removing the original.
async function keepLocalCopy(stores, current, deviceName) {
  const id = crypto.randomUUID(), stamp = new Date(current.updatedAt).toISOString();
  const title = (current.title || '未命名文章') + '（冲突副本 · ' + deviceName + ' · ' + stamp + '）';
  let source = current.source;
  try { source = updateArticle(source,{title}); } catch { /* Keep malformed Markdown intact for manual repair. */ }
  const record = {...current,id,title,source,publish:null,revision:1,pending:1,base:null,attempt:null};
  if (current.attachments.some(asset => asset.key)) {
    const bytes = await resultOf(stores.assets.index('draftId').getAll(current.id));
    for (const item of bytes) stores.assets.put({...item,draftId:id});
  }
  stores.drafts.add(record);
  return id;
}

function sameState(left,right) {
  return left?.revision === right?.revision && left?.base?.version === right?.base?.version
    && left?.attempt?.version === right?.attempt?.version && left?.pending === right?.pending
    && !!left?.evicted === !!right?.evicted;
}
const retryLocal = () => Object.assign(Error('草稿在同步期间有新改动。'), {code:'LOCAL_CHANGED'});

async function ingest(remote, index, settings, report) {
  const records = await draftTransaction('readonly', ({drafts}) => resultOf(drafts.getAll()));
  const byId = new Map(records.map(item => [item.id,item]));
  const ids = new Set([...byId.keys(),...Object.keys(index.entries)]);
  for (const id of ids) {
    const local = byId.get(id), entry = index.entries[id], version = entry?.version ?? null;
    // The response might have been lost after GitHub already advanced the ref.
    const acknowledged = local?.attempt && local.attempt.version === version;
    if (!acknowledged && (local?.base?.version ?? null) === version && !(local?.deleted && !entry)) continue;
    let source = null;
    if (!acknowledged && entry && !local?.evicted) {
      source = !local?.pending && local?.base?.sourceSha === entry.sourceSha ? local.source : await remote.readSource(entry.sourceSha);
    }
    const result = await draftTransaction('readwrite', async stores => {
      const current = await resultOf(stores.drafts.get(id));
      if (!sameState(current,local)) throw retryLocal();
      if (acknowledged) {
        acknowledge(stores,current,entry,local.attempt);
        return;
      }
      let conflict;
      if (current?.pending && !current.deleted) {
        const copyId = await keepLocalCopy(stores,current,settings.deviceName);
        conflict = {id,copyId};
      } else if (current?.deleted && entry) {
        // Another device edited the draft after the user chose to delete it.
        // Cancel the stale deletion and retain the newer remote draft.
        conflict = {id,copyId:null};
      }
      replaceFromRemote(stores,current,entry,source);
      return conflict;
    });
    report.changed = true;
    if (result) report.conflicts.push(result);
  }
  await draftTransaction('readwrite', ({sync}) => { sync.put(index,'index'); });
}

// Persist the version of every outgoing change before talking to GitHub. On a
// retry it can be matched against the remote head, even if this tab disappeared
// or the author started the next edit while the request was in flight.
async function prepareCommit() {
  const changes = await draftTransaction('readonly', async stores => {
    const pending = await resultOf(stores.drafts.index('pending').getAll(1));
    const changes = [];
    for (const record of pending) {
      // Previously acknowledged bytes already exist in GitHub. Skip reading and
      // rehashing cached photographs when only the Markdown changed.
      const upload = {...record,attachments:record.attachments.map(asset => asset.sha ? {...asset,key:null} : asset)};
      changes.push({record,draft:await readEditorDraft(stores,upload)});
    }
    return changes;
  });
  for (const change of changes) {
    const {record,draft} = change;
    change.attempt = {revision:record.revision,version:draft ? (await describeDraft(draft)).version : null,
      keys:record.attachments.filter(asset => asset.key).map(asset => [asset.path,asset.key])};
  }
  if (changes.length) await draftTransaction('readwrite', async stores => {
    for (const {record,attempt} of changes) {
      const current = await resultOf(stores.drafts.get(record.id));
      if (!sameState(record,current)) throw retryLocal();
      stores.drafts.put({...current,attempt});
    }
  });
  return changes;
}

export function syncDrafts(remote) {
  return exclusive(async () => {
    const report = {conflicts:[],changed:false};
    for (let tries = 0; tries < 5; tries++) {
      const settings = await getDraftSyncSettings();
      if (!settings.enabled) return report;
      const previous = await draftTransaction('readonly', ({sync}) => resultOf(sync.get('index')));
      const index = await remote.readIndex(previous);
      if (index.head === previous?.head && !settings.pending) return report;
      try {
        await ingest(remote,index,settings,report);
        const changes = await prepareCommit();
        if (!changes.length) return report;
        const next = await remote.commit(index,{
          upserts:changes.filter(change => change.draft).map(change => change.draft),
          deletes:changes.filter(change => !change.draft).map(change => change.record.id),
        });
        await draftTransaction('readwrite', async stores => {
          for (const {record,attempt} of changes) {
            const current = await resultOf(stores.drafts.get(record.id));
            if (current?.attempt?.version === attempt.version) acknowledge(stores,current,next.entries[record.id],attempt);
          }
          stores.sync.put(next,'index');
        });
        report.changed = true;
        return report;
      } catch (error) {
        if (!['STALE','LOCAL_CHANGED'].includes(error.code) || tries === 4) throw error;
      }
    }
  });
}
