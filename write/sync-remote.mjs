import { encodeBase64, gitBlobSha, repositoryClient } from './github.mjs';
import { validArticlePath, validAttachmentPath } from './storage.mjs';

export const draftBranch = 'writer-drafts';
const ref = '/git/ref/heads/' + draftBranch;
const writableRef = '/git/refs/heads/' + draftBranch;
const idPattern = /^[a-z0-9][a-z0-9-]{7,63}$/i;
const shaPattern = /^[a-f0-9]{40}$/;
const assetHashes = new WeakMap();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function check(condition, message = '草稿同步数据格式无效。') {
  if (!condition) throw new Error(message);
}

function validId(id) {
  return typeof id === 'string' && idPattern.test(id) && !Object.hasOwn(Object.prototype, id);
}

function sha(value) {
  check(typeof value === 'string' && shaPattern.test(value), '草稿的 Git 文件版本无效。');
  return value;
}

const optionalSha = value => value == null ? null : sha(value);
const file = (path, hash) => ({ path, mode: '100644', type: 'blob', sha: hash });
const draftPath = id => 'drafts/' + id + '/article.md';
const assetPath = hash => 'assets/' + hash;
const stale = () => Object.assign(new Error('其他设备已经更新草稿，请重新同步。'), { code: 'STALE' });

// Publication state is needed to update the same PR on another device.
// Only article paths, Git object IDs and the public PR number/URL belong here.
function publication(state, id) {
  if (state == null) return null;
  check(typeof state === 'object' && !Array.isArray(state));
  const result = {};
  if (state.branch != null) {
    const prefix = 'write/' + id;
    check(typeof state.branch === 'string' && (state.branch === prefix ||
      (state.branch.startsWith(prefix + '-') && /^\d+$/.test(state.branch.slice(prefix.length + 1)))));
    result.branch = state.branch;
  }
  if (state.prNumber != null) {
    check(Number.isSafeInteger(state.prNumber) && state.prNumber > 0);
    result.prNumber = state.prNumber;
    result.prUrl = 'https://github.com/Gudu-Z/gudu.blog/pull/' + state.prNumber;
  }
  for (const key of ['base', 'last', 'pending', 'adopt']) {
    if (state[key] == null) continue;
    check(typeof state[key] === 'object' && !Array.isArray(state[key]));
    result[key] = Object.fromEntries(Object.keys(state[key]).sort().map(path => {
      check(validArticlePath(path) || validAttachmentPath(path));
      return [path, optionalSha(state[key][path])];
    }));
  }
  return result;
}

function attachment(asset) {
  check(asset && validAttachmentPath(asset.path) && typeof asset.type === 'string' &&
    Number.isSafeInteger(asset.size) && asset.size >= 0, '草稿附件的路径或属性无效。');
  return { path: asset.path, sha: sha(asset.sha), size: asset.size, type: asset.type, baseSha: optionalSha(asset.baseSha) };
}

async function entryFor(draft, sourceSha, attachments) {
  check(validId(draft.id) && typeof draft.title === 'string' && (draft.path === '' || validArticlePath(draft.path)) &&
    Number.isSafeInteger(draft.updatedAt) && draft.updatedAt >= 0);
  const paths = attachments.map(item => item.path.normalize('NFC').toLowerCase());
  check(new Set(paths).size === paths.length, '草稿里有重复的附件路径。');
  const entry = {
    id: draft.id, title: draft.title, path: draft.path, updatedAt: draft.updatedAt,
    baseSha: optionalSha(draft.baseSha), publish: publication(draft.publish, draft.id),
    removalSourceSha: optionalSha(draft.removalSourceSha), sourceSha: sha(sourceSha), attachments,
  };
  return { ...entry, version: await gitBlobSha(JSON.stringify(entry)) };
}

export async function describeDraft(draft) {
  check(draft && typeof draft.source === 'string' && Array.isArray(draft.attachments));
  const attachments = [];
  for (const asset of draft.attachments) {
    const blob = asset.blob;
    if (!(blob instanceof Blob)) {
      attachments.push(attachment(asset));
      continue;
    }
    check(blob.size <= 100 * 1024 * 1024, 'GitHub 草稿的单个附件不能超过 100 MiB：' + asset.path);
    // Hash one attachment at a time to limit peak memory on phones.
    let hash = assetHashes.get(blob);
    if (!hash) {
      hash = await gitBlobSha(blob);
      assetHashes.set(blob, hash);
    }
    attachments.push(attachment({ ...asset, sha: hash, size: blob.size, type: blob.type }));
  }
  return entryFor(draft, await gitBlobSha(draft.source), attachments);
}

async function parseIndex(blob) {
  const manifest = JSON.parse(decoder.decode(await blob.arrayBuffer()));
  check(manifest?.format === 'gudu-writer-drafts' && manifest.version === 1 && Array.isArray(manifest.drafts),
    '无法识别草稿分支的索引格式。');
  const entries = Object.create(null);
  for (const record of manifest.drafts) {
    check(record && Array.isArray(record.attachments));
    const entry = await entryFor(record, record.sourceSha, record.attachments.map(attachment));
    check(entry.version === record.version && !Object.hasOwn(entries, entry.id), '草稿索引校验失败。');
    entries[entry.id] = entry;
  }
  return entries;
}

function assetRefs(entries) {
  return new Set(Object.values(entries).flatMap(entry => entry.attachments.map(asset => asset.sha)));
}

export function createDraftRemote({ token = '', fetchImpl = fetch } = {}) {
  const credential = token.trim();
  const request = repositoryClient(credential, fetchImpl);
  const currentHead = async () => {
    const result = await request(ref, { optional: true });
    return result ? sha(result.object.sha) : null;
  };
  const commitTree = async head => sha((await request('/git/commits/' + sha(head))).tree.sha);

  function requireToken() {
    check(credential, '请填写可写入草稿分支的 GitHub 令牌。');
  }

  async function authorize() {
    requireToken();
    // A successful public read cannot verify a fine-grained token's Contents write permission.
    await request('/git/blobs', { method: 'POST', body: { encoding: 'utf-8', content: 'gudu-writer-drafts v1' } });
    return true;
  }

  async function readBlob(hash) {
    const blob = await request('/git/blobs/' + sha(hash), { raw: true });
    check(await gitBlobSha(blob) === hash, '下载的草稿文件校验失败，请重新同步。');
    return blob;
  }

  async function readIndex(previous) {
    const head = await currentHead();
    if (previous?.head === head) return previous;
    if (!head) {
      check(!previous?.head, '找不到上次同步的草稿分支，请检查 GitHub 上的分支和访问权限。');
      return { head: null, entries: {} };
    }
    const tree = await commitTree(head);
    const root = await request('/git/trees/' + tree);
    const manifest = root.tree.find(entry => entry.path === 'index.json');
    check(manifest?.mode === '100644' && manifest.type === 'blob', '草稿分支缺少有效的 index.json。');
    const entries = await parseIndex(await readBlob(manifest.sha));
    return { head, tree, entries };
  }

  async function readSource(hash) {
    return decoder.decode(await (await readBlob(hash)).arrayBuffer());
  }

  async function readAttachment(asset) {
    const { sha: hash, size, type } = attachment(asset);
    const blob = await readBlob(hash);
    check(blob.size === size, '下载的草稿附件大小与索引不符。');
    const typed = blob.slice(0, size, type);
    assetHashes.set(typed, hash);
    return typed;
  }

  async function uploadAttachment(blob, expected) {
    const content = encodeBase64(new Uint8Array(await blob.arrayBuffer()));
    const result = await request('/git/blobs', { method: 'POST', body: { content, encoding: 'base64' } });
    check(result.sha === expected, '上传的草稿附件校验失败，请重新同步。');
  }

  async function commit(base, { upserts = [], deletes = [] }) {
    requireToken();
    check(base && (base.head === null || sha(base.head)) && base.entries);
    if (await currentHead() !== base.head) throw stale();
    const ids = [...upserts.map(draft => draft.id), ...deletes];
    check(ids.every(validId) && new Set(ids).size === ids.length, '一次同步不能多次修改同一篇草稿。');
    const entries = { ...base.entries };
    const beforeAssets = assetRefs(entries);
    const payloads = new Map(), changes = [];
    let changed = false;
    for (const id of deletes) {
      if (!Object.hasOwn(entries, id)) continue;
      delete entries[id];
      changes.push(file(draftPath(id), null));
      changed = true;
    }
    for (const draft of upserts) {
      const entry = await describeDraft(draft);
      const old = entries[entry.id];
      if (old?.version === entry.version) continue;
      if (old?.sourceSha !== entry.sourceSha) {
        // Text entries in the Git Trees API preserve the Markdown as UTF-8.
        changes.push({ path: draftPath(entry.id), type: 'blob', mode: '100644', content: draft.source });
      }
      for (const [i, asset] of entry.attachments.entries()) {
        if (draft.attachments[i].blob instanceof Blob) payloads.set(asset.sha, draft.attachments[i].blob);
      }
      entries[entry.id] = entry;
      changed = true;
    }
    if (!changed) return base;
    const afterAssets = assetRefs(entries);
    for (const hash of beforeAssets) if (!afterAssets.has(hash)) changes.push(file(assetPath(hash), null));
    for (const hash of afterAssets) {
      if (beforeAssets.has(hash)) continue;
      if (payloads.has(hash)) await uploadAttachment(payloads.get(hash), hash);
      changes.push(file(assetPath(hash), hash));
    }
    const drafts = Object.keys(entries).sort().map(id => entries[id]);
    changes.push({ path: 'index.json', type: 'blob', mode: '100644',
      content: JSON.stringify({ format: 'gudu-writer-drafts', version: 1, drafts }, null, 2) + '\n' });
    const treeBody = { tree: changes };
    if (base.head) treeBody.base_tree = base.tree ?? await commitTree(base.head);
    const tree = sha((await request('/git/trees', { method: 'POST', body: treeBody })).sha);
    const head = sha((await request('/git/commits', { method: 'POST', body: {
      message: '同步写作室草稿', tree, parents: base.head ? [base.head] : [],
    } })).sha);
    try {
      if (base.head) {
        await request(writableRef, { method: 'PATCH', body: { sha: head, force: false } });
      } else {
        await request('/git/refs', { method: 'POST', body: { ref: 'refs/heads/' + draftBranch, sha: head } });
      }
    } catch (error) {
      if (![409, 422].includes(error.status)) throw error;
      const actual = await currentHead();
      if (actual !== head) {
        if (actual !== base.head) throw stale();
        throw error;
      }
    }
    return { head, tree, entries };
  }

  return { authorize, readIndex, readSource, readAttachment, commit };
}
