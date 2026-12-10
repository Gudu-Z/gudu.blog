import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mockDraftRepo } from './fixtures/draft-repo.mjs';
import { createDraftRemote, describeDraft, draftBranch } from '../write/sync-remote.mjs';
import { gitBlobSha } from '../write/github.mjs';

const a = 'article-001', b = 'article-002';
const token = 'fixture-public-drafts-pat';
const title = '零刻脉冲';
const source = '\uFEFF---\ntitle: 零刻脉冲\n---\n时序笔记\r\n';
const article = 'content/posts/pulse.md';
const image = 'assets/posts/pulse/截图.png';
const photo = new Blob([Uint8Array.from([0, 128, 255, 10])], { type: 'image/png' });
const asset = { path: image, blob: photo };
const makeDraft = (id, overrides = {}) => ({
  id, title, source, path: article, updatedAt: 100, attachments: [], ...overrides,
});
const writer = repo => createDraftRemote({ token, fetchImpl: repo.fetch });

test('authorize checks Contents write before migration and keeps the ref intact', async () => {
  const repo = mockDraftRepo();
  await assert.rejects(createDraftRemote({ token: '', fetchImpl: repo.fetch }).authorize(), /令牌/);
  await assert.rejects(createDraftRemote({ token: 'read-only', fetchImpl: repo.fetch }).authorize(), { status: 403 });
  assert.equal(await writer(repo).authorize(), true);
  assert.equal(repo.head, null);
  assert.equal(repo.calls.at(-1).body.content, 'gudu-writer-drafts v1');
});

test('publishes an orphan snapshot, preserves Markdown bytes and PR state, and lazily reads assets', async () => {
  const repo = mockDraftRepo(), client = writer(repo);
  const publish = { branch: 'write/' + a, prNumber: 21, prUrl: 'https://github.com/Gudu-Z/gudu.blog/pull/21',
    last: { [article]: await gitBlobSha(source) }, adopt: { [image]: null } };
  const draft = makeDraft(a, { attachments: [asset], publish, removalSourceSha: await gitBlobSha('下架时原文') });
  const privateDraft = { ...draft, token, settings: { token }, publish: { ...publish, credential: token },
    attachments: [{ ...asset, cacheKey: token }] };
  const result = await client.commit(await client.readIndex(), { upserts: [privateDraft] });
  const entry = result.entries[a];
  assert.equal(entry.version, (await describeDraft(draft)).version);
  assert.deepEqual(repo.commits.get(result.head).parents, []);
  assert.ok(repo.calls.every(call => !call.path.includes('/pulls') && !call.path.includes('main')));
  assert.deepEqual(entry.publish, publish);
  assert.equal(entry.removalSourceSha, draft.removalSourceSha);
  const files = repo.files();
  const photoSha = await gitBlobSha(photo);
  assert.deepEqual(Object.keys(files).sort(), ['assets/' + photoSha, 'drafts/' + a + '/article.md', 'index.json']);
  assert.equal(files['drafts/' + a + '/article.md'], entry.sourceSha);
  assert.ok([...repo.blobs.values()].every(bytes => !bytes.toString().includes(token)));
  assert.ok(repo.calls.every(call => !JSON.stringify(call.body || {}).includes(token)));

  const anonymous = createDraftRemote({ fetchImpl: repo.fetch });
  repo.calls.length = 0;
  const snapshot = await anonymous.readIndex();
  assert.deepEqual(snapshot.entries[a], entry);
  assert.ok(repo.calls.every(call => !call.token && !call.path.endsWith(photoSha) && !call.path.endsWith(entry.sourceSha)));
  repo.calls.length = 0;
  assert.equal(await anonymous.readIndex(snapshot), snapshot);
  assert.deepEqual(repo.calls.map(call => call.path), ['/git/ref/heads/' + draftBranch]);
  assert.equal(await anonymous.readSource(entry.sourceSha), source);
  const downloaded = await anonymous.readAttachment(entry.attachments[0]);
  assert.equal(downloaded.type, photo.type);
  assert.deepEqual(new Uint8Array(await downloaded.arrayBuffer()), new Uint8Array(await photo.arrayBuffer()));
  await assert.rejects(anonymous.commit(snapshot, { deletes: [a] }), /令牌/);
});

test('shares binary storage across drafts, reuses pointers, and removes unreferenced files at the tip', async () => {
  const repo = mockDraftRepo(), client = writer(repo);
  const drafts = [makeDraft(a, { attachments: [asset] }), makeDraft(b, { attachments: [asset] })];
  const first = await client.commit(await client.readIndex(), { upserts: drafts });
  assert.equal(repo.calls.filter(call => call.path === '/git/blobs' && call.method === 'POST').length, 1);
  const pointer = first.entries[b].attachments[0];
  const second = await client.commit(first, { upserts: [makeDraft(b, { source: '新', attachments: [pointer] })], deletes: [a] });
  assert.equal(repo.files()['assets/' + pointer.sha], pointer.sha);
  assert.ok(!repo.files()['drafts/' + a + '/article.md']);
  const unchanged = await client.commit(second, { upserts: [makeDraft(b, { source: '新', attachments: [pointer] })] });
  assert.equal(unchanged.head, second.head);
  const third = await client.commit(unchanged, { deletes: [b] });
  assert.deepEqual(Object.keys(repo.files()), ['index.json']);
  assert.equal(Object.keys(third.entries).length, 0);
  assert.equal(repo.files(first.head)['assets/' + pointer.sha], pointer.sha);
});

test('first creation and subsequent fast-forward races keep the other device’s draft', async () => {
  const repo = mockDraftRepo(), left = writer(repo), right = writer(repo);
  const empty = await left.readIndex();
  repo.beforeRef = () => right.commit(empty, { upserts: [makeDraft(b)] });
  await assert.rejects(left.commit(empty, { upserts: [makeDraft(a)] }), { code: 'STALE' });
  const current = await left.readIndex();
  assert.deepEqual(Object.keys(current.entries), [b]);
  const changed = makeDraft(b, { source: '先保存这处', updatedAt: 123 });
  repo.beforeRef = () => right.commit(current, { upserts: [changed] });
  await assert.rejects(left.commit(current, { deletes: [b] }), { code: 'STALE' });
  const merged = await left.commit(await left.readIndex(), { upserts: [makeDraft(a)] });
  assert.deepEqual(Object.keys(merged.entries).sort(), [a, b]);
  assert.equal(await left.readSource(merged.entries[b].sourceSha), changed.source);
  await assert.rejects(left.commit(current, { deletes: [a] }), { code: 'STALE' });
});

test('can recognize a completed commit after losing its ref response', async () => {
  const repo = mockDraftRepo(), client = writer(repo), draft = makeDraft(a);
  const base = await client.readIndex();
  repo.loseRefResponse = true;
  await assert.rejects(client.commit(base, { upserts: [draft] }), /连接中断/);
  const remote = await client.readIndex();
  assert.equal(remote.entries[a].version, (await describeDraft(draft)).version);
  assert.equal((await client.commit(remote, { upserts: [draft] })).head, remote.head);
  assert.equal(repo.commits.size, 1);
});

test('fails closed for invalid branch contents, paths and draft identities', async () => {
  const repo = mockDraftRepo(), client = writer(repo), base = await client.readIndex();
  for (const id of ['../main', 'constructor', '__proto__']) {
    await assert.rejects(client.commit(base, { upserts: [makeDraft(id)] }));
  }
  await assert.rejects(client.commit(base, { upserts: [makeDraft(a, { attachments: [{ ...asset, path: '../README.md' }] })] }));
  await assert.rejects(client.commit(base, { upserts: [makeDraft(a)], deletes: [a] }));
  await assert.rejects(client.readIndex({ head: '1'.repeat(40), entries: {} }), /找不到/);
  const next = await client.commit(base, { upserts: [makeDraft(a)] });
  repo.blobs.set(next.entries[a].sourceSha, Buffer.from('wrong bytes'));
  await assert.rejects(client.readSource(next.entries[a].sourceSha), /校验失败/);
  repo.blobs.set(repo.files()['index.json'], Buffer.from('{}'));
  await assert.rejects(client.readIndex(), /校验失败/);
});
