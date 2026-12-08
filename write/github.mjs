import { validArticlePath, validAttachmentPath } from './storage.mjs';

const owner = 'Gudu-Z';
const api = 'https://api.github.com/repos/' + owner + '/gudu.blog';
const branchId = /^[a-z0-9][a-z0-9-]{7,63}$/i;
const encodePath = path => path.split('/').map(encodeURIComponent).join('/');

function bytes(value) {
  if (typeof value === 'string') return new TextEncoder().encode(value);
  if (value instanceof Uint8Array) return value;
  if (value instanceof Blob) return value.arrayBuffer().then(buffer => new Uint8Array(buffer));
  throw new Error('文章或附件内容无效。');
}

export async function gitBlobSha(content) {
  const data = await bytes(content);
  const header = new TextEncoder().encode('blob ' + data.length + '\0');
  const input = new Uint8Array(header.length + data.length);
  input.set(header);
  input.set(data, header.length);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', input));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

function base64(data) {
  // Each chunk except the last must end on a base64 triplet.
  const chunks = [];
  for (let i = 0; i < data.length; i += 24576) {
    chunks.push(btoa(String.fromCharCode(...data.subarray(i, i + 24576))));
  }
  return chunks.join('');
}

function client(token, fetchImpl) {
  return async function request(path, { method = 'GET', body, optional = false, raw = false } = {}) {
    const headers = { Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetchImpl(api + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
    });
    if (optional && response.status === 404) return null;
    if (response.ok && raw) return response.blob();
    const json = await response.json();
    if (response.ok) return json;
    const error = new Error('GitHub (' + response.status + ') ' + (json.message || response.statusText));
    error.status = response.status;
    throw error;
  };
}

export { client as repositoryClient, base64 as encodeBase64 };

async function readTextBlob(request, sha) {
  const blob = await request('/git/blobs/' + sha);
  const data = Uint8Array.from(atob(blob.content), char => char.charCodeAt(0));
  return new TextDecoder().decode(data);
}

export async function readArticle(path, token = '', fetchImpl = fetch) {
  if (!validArticlePath(path)) throw new Error('文章路径无效。');
  const request = client(token, fetchImpl);
  const entry = await request('/contents/' + encodePath(path) + '?ref=main');
  return { sha: entry.sha, text: await readTextBlob(request, entry.sha) };
}

export class GitHubConflict extends Error {
  constructor(conflicts, state) {
    super('仓库里的文件已变更，请核对差异后再提交。');
    this.name = 'GitHubConflict';
    this.conflicts = conflicts;
    this.state = state;
  }
}

export function acceptRemoteVersion(state, conflict, useRemote = false) {
  const key = conflict.source === 'main' ? 'base' : 'last';
  const adopt = { ...state?.adopt };
  if (useRemote && validAttachmentPath(conflict.path)) adopt[conflict.path] = conflict.remote;
  return { ...state, adopt, [key]: { ...state?.[key], [conflict.path]: conflict.remote } };
}

async function snapshot(request, commit) {
  const info = await request('/git/commits/' + commit);
  const tree = await request('/git/trees/' + info.tree.sha + '?recursive=1');
  if (tree.truncated) throw new Error('GitHub 未返回完整文件列表。请在 GitHub 上核对该分支。');
  return { commit, tree: info.tree.sha, parents: info.parents, files: new Map(tree.tree.filter(e => e.type !== 'tree').map(e => [e.path, e])) };
}

const fileSha = (snapshot, path) => snapshot.files.get(path)?.sha ?? null;
const sameEntry = (a, b) => a?.sha === b?.sha && a?.mode === b?.mode;

// Only generated regions are interchangeable. The homepage also contains
// hand-authored text, which must survive a rebuild of either branch.
function homepageTemplate(html) {
  return html.replace(/(<!-- (posts|archive|catalog-[a-z0-9-]+):start -->)[\s\S]*?(<!-- \2:end -->)/g, '$1$3')
    .replace(/(<([a-z][\w:-]*)\b[^>]*\bdata-category-count=(["'])([a-z0-9-]+)\3[^>]*>)[^<]*(<\/\2\s*>)/gi, '$1$5');
}

async function mergeGenerated(request, path, before, current, next) {
  if (path === 'index.html' && before && current && next) {
    const [original, head, main] = await Promise.all([before, current, next].map(e => readTextBlob(request, e.sha).then(homepageTemplate)));
    if (head === original || head === main) return 'main';
    if (main === original) return 'head';
  }
  if (['js/posts-data.js', 'write/scene-catalog.mjs', 'feed.xml', 'sitemap.xml', 'robots.txt', '404.html'].includes(path)
      || /^assets\/fonts\/articles\/[a-z0-9-]+-[a-f0-9]{10}\.woff2$/.test(path)) return 'main';
  if (/^posts\/[a-z0-9-]+\.html$/.test(path)) {
    const pages = await Promise.all([current, next].filter(Boolean).map(e => readTextBlob(request, e.sha)));
    if (pages.every(html => html.includes('<!-- Generated by scripts/build-blog.mjs.'))) return 'main';
  }
  return null;
}

async function collectConflicts(request, source, paths, expected, accepted, wanted, tree, conflicts) {
  for (const path of paths) {
    const entry = tree.files.get(path);
    if (entry && (entry.mode !== '100644' || entry.type !== 'blob')) throw new Error('远端文件类型不支持：' + path);
    const remote = entry?.sha ?? null;
    const base = expected[path] ?? null;
    if (remote === base || remote === wanted[path] || (Object.hasOwn(accepted, path) && remote === accepted[path])) continue;
    const conflict = { path, source, base, remote };
    if (validArticlePath(path)) conflict.remoteText = remote ? await readTextBlob(request, remote) : '';
    conflicts.push(conflict);
  }
}

// A later main commit may have changed a source the author just reconciled.
// Make that commit a parent too, so GitHub knows the resolution is intentional.
// Carry all independent branch edits forward. Leave overlapping unrelated
// edits for GitHub's normal merge UI.
async function integrateMain(request, main, head, paths) {
  if (main.commit === head.commit) return { changes: [], parents: [head.commit] };
  const comparison = await request('/compare/' + head.commit + '...' + main.commit);
  const ancestorSha = comparison.merge_base_commit.sha;
  if (ancestorSha === main.commit) return { changes: [], parents: [head.commit] };
  const ancestor = ancestorSha === head.commit ? head : await snapshot(request, ancestorSha);
  const changes = [];
  for (const path of new Set([...ancestor.files.keys(), ...main.files.keys()])) {
    if (paths.has(path)) continue;
    const before = ancestor.files.get(path), next = main.files.get(path), current = head.files.get(path);
    if (sameEntry(next, before) || sameEntry(next, current)) continue;
    if (!sameEntry(current, before)) {
      const resolved = await mergeGenerated(request, path, before, current, next);
      if (resolved === 'head') continue;
      if (!resolved) throw new Error('main 和文章分支都改动了 ' + path + '。请先在 GitHub 上合并这处修改，再提交文章。');
    }
    changes.push({ path, type: (next ?? current).type, mode: (next ?? current).mode, sha: next?.sha ?? null });
  }
  return { changes, parents: [head.commit, main.commit] };
}

async function pulls(request, branch) {
  const query = new URLSearchParams({ state: 'all', base: 'main', head: owner + ':' + branch, sort: 'created', direction: 'desc', per_page: '1' });
  return (await request('/pulls?' + query))[0];
}

async function openArticlePull(request, branch, title, body) {
  try {
    return await request('/pulls', { method: 'POST', body: { title, body, head: branch, base: 'main' } });
  } catch (error) {
    if (error.status !== 422) throw error;
    const existing = await pulls(request, branch);
    if (existing?.state !== 'open') throw error;
    return existing;
  }
}

// A lost response can leave an unpublished branch behind. Before opening a
// PR from it, verify that its entire diff is the deletion the user approved.
async function verifyRemovalBranch(request, headSha, main, path, expectedSha) {
  const head = await snapshot(request, headSha);
  const parent = head.parents.length === 1 && head.parents[0].sha;
  const unexpected = () => new Error('待提交的删除分支已有其他改动，请在 GitHub 上检查该分支。');
  if (!parent || head.files.has(path)) throw unexpected();
  let base = main;
  if (parent !== main.commit) {
    const compare = await request('/compare/' + parent + '...' + main.commit);
    if (compare.merge_base_commit.sha !== parent) throw unexpected();
    base = await snapshot(request, parent);
  }
  const removed = base.files.get(path);
  if (removed?.type !== 'blob' || removed.mode !== '100644' || removed.sha !== expectedSha
      || head.files.size !== base.files.size - 1) throw unexpected();
  for (const [name, file] of head.files) {
    if (!sameEntry(file, base.files.get(name))) throw unexpected();
  }
}

export async function deleteRepositoryArticle({ path, expectedSha, title, token, onVerified, fetchImpl = fetch }) {
  if (!token?.trim()) throw new Error('请填写本次提交的 GitHub 令牌。');
  if (!validArticlePath(path) || !/^[a-f0-9]{40}$/.test(expectedSha)) throw new Error('请选择有效的仓库文章后再提交删除。');
  const request = client(token.trim(), fetchImpl);
  const mainRef = await request('/git/ref/heads/main');
  const main = await snapshot(request, mainRef.object.sha);
  const file = main.files.get(path);
  if (!file) throw new Error('main 中已找不到这篇文章，请刷新文章列表。');
  if (file.type !== 'blob' || file.mode !== '100644') throw new Error('远端文件类型不支持：' + path);
  if (file.sha !== expectedSha) throw new Error('文章在 main 中已有新版本，请重新选择并核对后再提交删除。');
  if (onVerified) await onVerified();

  const firstBranch = 'write/delete-' + await gitBlobSha(path + '\0' + expectedSha);
  let branch = firstBranch;
  let pr = await pulls(request, branch);
  for (let n = 2; pr?.state === 'closed'; n++) {
    branch = firstBranch + '-' + n;
    pr = await pulls(request, branch);
  }
  if (!pr) {
    const refPath = '/git/ref/heads/' + branch;
    let ref = await request(refPath, { optional: true });
    const label = '删除文章：' + (title?.trim() || path.split('/').pop());
    if (!ref) {
      const tree = await request('/git/trees', { method: 'POST', body: {
        base_tree: main.tree, tree: [{ path, mode: file.mode, type: file.type, sha: null }],
      } });
      const commit = await request('/git/commits', { method: 'POST', body: {
        message: label, tree: tree.sha, parents: [main.commit],
      } });
      try {
        await request('/git/refs', { method: 'POST', body: { ref: 'refs/heads/' + branch, sha: commit.sha } });
      } catch (error) {
        if (error.status !== 422) throw error;
        ref = await request(refPath, { optional: true });
        if (!ref) throw error;
      }
    }
    if (ref) await verifyRemovalBranch(request, ref.object.sha, main, path, expectedSha);
    pr = await openArticlePull(request, branch, label, '由写作室申请删除文章。\n\n文章源文件：' + path);
  }
  return { prUrl: pr.html_url, prNumber: pr.number };
}

export async function publishArticle({ token, draftId, title, files, state = {}, onState = async () => {}, fetchImpl = fetch }) {
  if (!token?.trim()) throw new Error('请填写本次提交的 GitHub 令牌。');
  if (!branchId.test(draftId) || !title?.trim()) throw new Error('草稿标识或文章标题无效。');
  const paths = new Set(files.map(file => file.path));
  if (paths.size !== files.length || files.filter(file => validArticlePath(file.path)).length !== 1
    || files.some(file => !validArticlePath(file.path) && !validAttachmentPath(file.path))) {
    throw new Error('一次提交需要一篇文章，以及路径各不相同的文章附件。');
  }
  const request = client(token.trim(), fetchImpl);
  let current = { ...state, base: { ...state?.base }, last: { ...state?.last } };
  const firstBranch = 'write/' + draftId;
  let branch = current.branch || firstBranch;
  if (branch !== firstBranch && !(branch.startsWith(firstBranch + '-') && /^\d+$/.test(branch.slice(firstBranch.length + 1)))) {
    throw new Error('草稿的 PR 分支标识无效。');
  }
  let pr = await pulls(request, branch);
  while (pr?.state === 'closed') {
    // Continue editing after a merge on a new branch, keeping each closed PR intact.
    branch = firstBranch + '-' + (Number(branch.slice(firstBranch.length + 1) || 1) + 1);
    current = { base: pr.merged_at ? { ...current.base, ...current.last, ...current.pending } : current.base, last: {}, branch };
    pr = await pulls(request, branch);
  }
  const refPath = '/git/ref/heads/';
  const [mainRef, headRef] = await Promise.all([request(refPath + 'main'), request(refPath + branch, { optional: true })]);
  if (!headRef && pr) throw new Error('PR 的分支已被删除，请先在 GitHub 恢复该分支。');
  const main = await snapshot(request, mainRef.object.sha);
  const head = headRef && headRef.object.sha !== main.commit ? await snapshot(request, headRef.object.sha) : main;
  const wanted = {};
  for (const file of files) wanted[file.path] = await gitBlobSha(file.content);
  const adopted = [];
  for (const [path, sha] of Object.entries(current.adopt ?? {})) {
    if (paths.has(path)) continue;
    if (!validAttachmentPath(path) || (sha !== null && !/^[a-f0-9]{40}$/.test(sha))) throw new Error('已选仓库附件无效。');
    paths.add(path);
    wanted[path] = sha;
    if (fileSha(head, path) !== sha) adopted.push({ path, sha, mode: '100644', type: 'blob' });
  }
  const conflicts = [];
  await collectConflicts(request, 'main', paths, current.base, {}, wanted, main, conflicts);
  if (headRef) {
    await collectConflicts(request, 'branch', paths, { ...current.base, ...current.last }, current.pending ?? {}, wanted, head, conflicts);
  }
  if (conflicts.length) throw new GitHubConflict(conflicts, current);
  for (const path of paths) current.base[path] = fileSha(main, path);
  current.branch = branch;
  const { changes, parents } = await integrateMain(request, main, head, paths);
  changes.push(...adopted);
  for (const file of files) {
    if (fileSha(head, file.path) === wanted[file.path]) continue;
    const blob = await request('/git/blobs', { method: 'POST', body: { encoding: 'base64', content: base64(await bytes(file.content)) } });
    if (blob.sha !== wanted[file.path]) throw new Error('上传文件的校验结果不一致，请重试。');
    changes.push({ path: file.path, type: 'blob', mode: '100644', sha: blob.sha });
  }
  if (!headRef && !changes.length) throw new Error('文章和附件已经与 main 一致。');
  if (changes.length || parents.length > 1) {
    const tree = changes.length ? (await request('/git/trees', { method: 'POST', body: { base_tree: head.tree, tree: changes } })).sha : head.tree;
    const commit = await request('/git/commits', { method: 'POST', body: { message: '文章：' + title.trim(), tree, parents } });
    current.pending = wanted;
    await onState(current);
    if (headRef) {
      await request('/git/refs/heads/' + branch, { method: 'PATCH', body: { sha: commit.sha, force: false } });
    } else {
      await request('/git/refs', { method: 'POST', body: { ref: 'refs/heads/' + branch, sha: commit.sha } });
    }
  }
  current = { ...current, last: { ...current.last, ...wanted }, pending: {}, adopt: {} };
  await onState(current);
  if (!pr) pr = await openArticlePull(request, branch, title.trim(), '由离线写作工具提交。');
  current = { ...current, prUrl: pr.html_url, prNumber: pr.number };
  await onState(current);
  return current;
}
