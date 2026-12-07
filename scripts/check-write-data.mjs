import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newDraft, validArticlePath, validAttachmentPath } from '../write/storage.mjs';
import { exportDraft, importDraft } from '../write/archive.mjs';
import { createArticle, readArticle, updateArticle } from '../write/format.mjs';

await test('editing Markdown keeps the original file, author comments and unknown metadata', () => {
  const header = '\uFEFF---\r\n# 作者注释\r\ntitle: 原标题 # 标题\r\nslug: old-id\r\nextra: true\r\ntags: [红石]\r\n---\r\n';
  const source = header + '第一段\r\n';
  assert.deepEqual(readArticle(source).fields.tags, ['红石']);
  assert.equal(updateArticle(source, { title: '原标题' }, '补充正文'), header + '补充正文');
  const changed = updateArticle(source, { title: '新标题', tags: undefined });
  assert.match(changed, /# 作者注释/);
  assert.match(changed, /# 标题/);
  assert.deepEqual(readArticle(changed), { fields: { title: '新标题', slug: 'old-id', extra: true }, body: '第一段\r\n' });
  assert.deepEqual(readArticle('一段没有 YAML 的文稿'), { fields: {}, body: '一段没有 YAML 的文稿' });
  assert.throws(() => readArticle('---\ntitle: 未完'), /结尾/);
  assert.equal(readArticle(createArticle()).fields.category, 'Minecraft');
});

await test('writer paths keep Chinese names and reject attachments outside their content directories', () => {
  assert.equal(validArticlePath('content/posts/我的 测试文章.markdown'), true);
  for (const path of ['.github/workflows/a.md','content/posts/sub/a.md','content/posts/../a.md','content/posts/.x.md'])
    assert.equal(validArticlePath(path), false, path);
  for (const path of ['assets/posts/a-1/图片.webp', 'assets/minecraft/a-1/scene.json', 'assets/minecraft/a-1/model/机器.litematic'])
    assert.equal(validAttachmentPath(path), true, path);
  for (const path of ['assets/posts/a-1/../p.png','assets/posts/a-1/a%2f.png','assets/posts/a-1/.hidden/p.png',
    'assets/posts/my/x.html','assets/minecraft/vanilla-resources/scene.json','assets/minecraft/resource-packs/example.png'])
    assert.equal(validAttachmentPath(path), false, path);
});

await test('draft ZIP round trips paths, text, binary attachments and original base revisions as a new local copy', async () => {
  const source = '\uFEFF---\r\ntitle: 气泡测试\r\n---\r\n正文 A\r\n';
  const path = 'content/posts/气泡测试.md';
  const draft = { ...newDraft(source, path), title: '气泡测试', baseSha: 'a'.repeat(40),
    publish: { branch: 'write/previous', prNumber: 10 },
    attachments: [{ path: 'assets/posts/air/截图.png', baseSha: 'b'.repeat(40), blob: new Blob([Uint8Array.of(80, 20, 19, 248)], { type: 'image/png' }) }] };
  const archive = await exportDraft(draft);
  const restored = await importDraft(archive);
  assert.equal(restored.source, source);
  assert.equal(restored.path, path);
  assert.notEqual(restored.id, draft.id);
  assert.equal(restored.baseSha, draft.baseSha);
  assert.equal(restored.publish, null);
  const [asset] = restored.attachments;
  assert.deepEqual([asset.path, asset.baseSha, asset.blob.type], [draft.attachments[0].path, 'b'.repeat(40), 'image/png']);
  assert.deepEqual([...new Uint8Array(await asset.blob.arrayBuffer())], [80, 20, 19, 248]);
  const bytes = Buffer.from(await archive.arrayBuffer());
  const index = bytes.indexOf(Buffer.from('正文 A'));
  assert.ok(index > 0);
  bytes[index + 1] ^= 1;
  await assert.rejects(importDraft(new Blob([bytes])), /校验/);
  await assert.rejects(importDraft(archive.slice(0,-1)), /损坏/);
  assert.equal((await importDraft(await exportDraft(newDraft('草稿')))).path, '');
});
