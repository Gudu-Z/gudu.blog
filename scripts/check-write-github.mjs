import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse as yaml } from 'yaml';
import { readFile } from 'node:fs/promises';
import { GitHubConflict, acceptRemoteVersion, deleteRepositoryArticle, gitBlobSha, publishArticle, readArticle } from '../write/github.mjs';

const article = 'content/posts/machine.md';
const photo = 'assets/posts/machine/machine.png';
const draftId = '09c43bb2-88e2-4cc1-b94e-5f18447cb3d6';
const branch = 'write/' + draftId;

async function mockRepo() {
  const blobs = new Map(), commits = new Map(), trees = new Map(), refs = new Map(), pulls = [];
  let count = 0;
  function makeTree(files) {
    const sha = 'tree-' + (++count);
    trees.set(sha, { tree: Object.entries(files).map(([path, hash]) => ({ path, sha: hash, mode: '100644', type: 'blob' })), truncated: false });
    return sha;
  }
  function commit(tree, parents = []) {
    const sha = 'commit-' + (++count);
    commits.set(sha, { tree: { sha: tree }, parents });
    return sha;
  }
  function contents(head) {
    return Object.fromEntries(trees.get(commits.get(head).tree.sha).tree.map(e => [e.path, e.sha]));
  }
  async function blob(text) {
    const sha = await gitBlobSha(text);
    blobs.set(sha, Buffer.from(text).toString('base64'));
    return sha;
  }
  const initial = commit(makeTree({ 'README.md': await blob('保留这份文件。') }));
  refs.set('main', initial);
  const repo = {
    refs, pulls, contents, loseRefResponse: false,
    async edit(ref, path, value) {
      const parent = refs.get(ref), next = { ...contents(parent), [path]: await blob(value) };
      refs.set(ref, commit(makeTree(next), [parent]));
    },
    async fetch(url, options) {
      const u = new URL(url), p = u.pathname.replace('/repos/Gudu-Z/gudu.blog', '');
      assert.equal(u.origin, 'https://api.github.com');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.headers.Authorization, 'Bearer test-local');
      const data = options.body && JSON.parse(options.body);
      const response = (json, status = 200) => Response.json(json, { status });
      if (p === '/pulls' && !data) {
        const head = u.searchParams.get('head').split(':')[1];
        return response(pulls.filter(pr => pr.head === head).reverse().slice(0, 1));
      }
      if (p === '/pulls') {
        const pr = { ...data, state: 'open', html_url: 'https://github.com/Gudu-Z/gudu.blog/pull/17', number: 17 };
        pulls.push(pr);
        return response(pr, 201);
      }
      if (p.startsWith('/git/ref/heads/')) {
        const sha = refs.get(p.slice('/git/ref/heads/'.length));
        return sha ? response({ object: { sha } }) : response({}, 404);
      }
      if (p.startsWith('/git/trees/')) return response(trees.get(p.split('/').pop()));
      if (p.startsWith('/git/commits/')) {
        const info = commits.get(p.split('/').pop());
        return response({ ...info, parents: info.parents.map(sha => ({ sha })) });
      }
      if (p.startsWith('/git/blobs/')) return response({ content: blobs.get(p.split('/').pop()) });
      if (p.startsWith('/contents/')) return response({ sha: contents(refs.get('main'))[p.slice(10)] });
      if (p.startsWith('/compare/')) {
        const [head, main] = p.slice('/compare/'.length).split('...');
        function ancestors(sha) {
          const seen = new Set([sha]);
          for (const id of seen) for (const parent of commits.get(id).parents) seen.add(parent);
          return seen;
        }
        const headHistory = ancestors(head);
        return response({ merge_base_commit: { sha: [...ancestors(main)].find(id => headHistory.has(id)) } });
      }
      if (p === '/git/blobs') return response({ sha: await blob(Buffer.from(data.content, 'base64')) });
      if (p === '/git/trees') {
        const files = Object.fromEntries(trees.get(data.base_tree).tree.map(e => [e.path, e.sha]));
        for (const { path, sha } of data.tree) {
          if (sha === null) delete files[path];
          else files[path] = sha;
        }
        return response({ sha: makeTree(files) });
      }
      if (p === '/git/commits') return response({ sha: commit(data.tree, data.parents) });
      if (p === '/git/refs' || p.startsWith('/git/refs/heads/')) {
        const name = data.ref?.slice('refs/heads/'.length) ?? p.slice('/git/refs/heads/'.length);
        if (data.ref && refs.has(name)) return response({ message: 'Reference already exists' }, 422);
        if (!data.ref) {
          assert.equal(data.force, false);
          assert.ok(commits.get(data.sha).parents.includes(refs.get(name)));
        }
        refs.set(name, data.sha);
        if (repo.loseRefResponse) {
          repo.loseRefResponse = false;
          throw Error('断网');
        }
        return response({ object: { sha: data.sha } });
      }
      throw Error('Unexpected GitHub request: ' + options.method + ' ' + p);
    },
  };
  return repo;
}

function session(repo) {
  let saved = {};
  return {
    get state() { return saved; },
    set state(value) { saved = value; },
    publish(markdown, extra = []) {
      return publishArticle({ token: 'test-local', draftId, title: '测试文章', state: saved,
        files: [{ path: article, content: markdown }, ...extra], fetchImpl: repo.fetch,
        onState: async state => { saved = structuredClone(state); } });
    },
  };
}

await test('article removal submits just the selected Markdown, survives lost responses, and keeps main and the attachments', async () => {
  const repo = await mockRepo();
  const path = 'content/posts/机械 记录.md';
  await repo.edit('main', path, '准备撤下');
  await repo.edit('main', article, '关联文章');
  await repo.edit('main', photo, '共用插图');
  const before = repo.contents(repo.refs.get('main'));
  const request = { token: 'test-local', path, expectedSha: before[path], title: '机械记录', fetchImpl: repo.fetch };
  repo.loseRefResponse = true;
  await assert.rejects(deleteRepositoryArticle(request), /断网/);
  const [branch] = [...repo.refs.keys()].filter(name => name.startsWith('write/delete-'));
  const first = repo.refs.get(branch);
  const expected = { ...before };
  delete expected[path];
  assert.deepEqual(repo.contents(first), expected);
  assert.deepEqual(repo.contents(repo.refs.get('main')), before);
  await repo.edit('main', article, '最新关联文章');
  await assert.rejects(deleteRepositoryArticle({ ...request, fetchImpl: async (url, options) => {
    const result = await repo.fetch(url, options);
    if (url.endsWith('/pulls') && options.method === 'POST') throw Error('PR 回应丢失');
    return result;
  } }), /回应丢失/);
  const result = await deleteRepositoryArticle(request);
  assert.deepEqual(result, { prNumber: 17, prUrl: repo.pulls[0].html_url });
  assert.equal(repo.pulls.length, 1);
  assert.equal(repo.refs.get(branch), first);
  assert.equal(repo.pulls[0].base, 'main');
  assert.equal(repo.pulls[0].head, branch);
  assert.ok(repo.pulls[0].body.includes(path));
});

await test('a failed local backup stops article removal before any GitHub write', async () => {
  const repo = await mockRepo();
  await repo.edit('main', article, '留稿原文');
  const expectedSha = repo.contents(repo.refs.get('main'))[article];
  await assert.rejects(deleteRepositoryArticle({
    token: 'test-local', path: article, expectedSha,
    onVerified: async () => { throw Error('本机空间不足'); },
    fetchImpl: async (url, options) => {
      assert.equal(options.method, 'GET');
      return repo.fetch(url, options);
    },
  }), /本机空间不足/);
  assert.equal(repo.refs.size, 1);
});

await test('article removal rejects stale versions, missing articles, invalid paths and an altered unpublished branch', async () => {
  const repo = await mockRepo();
  const request = { token: 'test-local', path: article, expectedSha: await gitBlobSha('旧版本'), fetchImpl: repo.fetch };
  await assert.rejects(deleteRepositoryArticle(request), /找不到/);
  await repo.edit('main', article, '新版本');
  await assert.rejects(deleteRepositoryArticle(request), /已有新版本/);
  await assert.rejects(deleteRepositoryArticle({...request,path:photo}), /有效的仓库文章/);
  assert.equal(repo.refs.size, 1);
  const latest = { ...request, expectedSha: repo.contents(repo.refs.get('main'))[article] };
  repo.loseRefResponse = true;
  await assert.rejects(deleteRepositoryArticle(latest), /断网/);
  const [branch] = [...repo.refs.keys()].filter(name => name.startsWith('write/delete-'));
  await repo.edit(branch, photo, '其他修改');
  await assert.rejects(deleteRepositoryArticle(latest), /其他改动/);
  assert.equal(repo.pulls.length, 0);
  assert.equal(repo.contents(repo.refs.get('main'))[article], latest.expectedSha);
});

await test('a disconnected ref update resumes on one branch and one PR, including binary attachments', async () => {
  const repo = await mockRepo(), draft = session(repo);
  const image = new Uint8Array(49001).map((_, i) => i % 256);
  repo.loseRefResponse = true;
  await assert.rejects(draft.publish('一稿', [{ path: photo, content: new Blob([image]) }]), /断网/);
  const first = repo.refs.get(branch);
  await draft.publish('一稿', [{ path: photo, content: image }]);
  assert.equal(repo.refs.get(branch), first);
  assert.equal(repo.contents(first)[photo], await gitBlobSha(image));
  await draft.publish('二稿');
  assert.equal(repo.pulls.length, 1);
  assert.equal(repo.contents(repo.refs.get(branch))[photo], await gitBlobSha(image));
  assert.equal(draft.state.prNumber, 17);
  assert.equal(JSON.stringify(draft.state).includes('test-local'), false);
  assert.equal(repo.contents(repo.refs.get('main'))[article], undefined);
});

await test('conflicts identify remote bytes and permit an explicit reconciliation with the observed version', async () => {
  const repo = await mockRepo(), draft = session(repo);
  await repo.edit('main', article, '仓库版本');
  const original = await readArticle(article, 'test-local', repo.fetch);
  assert.equal(original.text, '仓库版本');
  const conflict = async (local, source, text) => {
    let found;
    await assert.rejects(draft.publish(local), error => {
      assert.ok(error instanceof GitHubConflict);
      [found] = error.conflicts;
      assert.equal(found.source, source);
      assert.equal(found.remoteText, text);
      return true;
    });
    draft.state = acceptRemoteVersion(draft.state, found);
  };
  await conflict('本地版本', 'main', '仓库版本');
  await draft.publish('本地版本');
  await repo.edit(branch, article, '网页修改');
  await conflict('合并两份', 'branch', '网页修改');
  await draft.publish('合并两份');
  assert.equal(repo.contents(repo.refs.get(branch))[article], await gitBlobSha('合并两份'));
});

await test('the writer workflow runs base code and publishes only on a same-repository PR branch', async () => {
  const flow = yaml(await readFile(new URL('../.github/workflows/write-article.yml', import.meta.url), 'utf8'));
  assert.equal(flow.on.pull_request.branches[0], 'main');
  assert.match(flow.jobs.build.if, /head.repo.full_name == github.repository/);
  assert.ok(flow.jobs.build.steps.some(step => step.with?.ref?.includes('base.sha') && step.with.path === 'builder'));
  assert.ok(flow.jobs.build.steps.some(step => step.run?.includes('git-credential') && step.run.includes('HEAD:refs/heads/$BRANCH')));
});

await test('adopting a newer main image keeps its bytes in the PR after a retry, while rebuilt indexes use the updated homepage', async () => {
  const repo = await mockRepo(), draft = session(repo);
  const home = value => '<!-- posts:start -->' + value + '<!-- posts:end -->';
  await repo.edit('main', 'index.html', home('旧'));
  await draft.publish('原文', [{ path: photo, content: '本机照片' }]);
  await repo.edit(branch, 'index.html', home('自动生成'));
  await repo.edit('main', 'index.html', '新版页脚' + home('另一篇稿件'));
  await repo.edit('main', photo, '仓库新照片');
  let observed;
  await assert.rejects(draft.publish('续写', [{ path: photo, content: '本机照片' }]), error => {
    assert.ok(error instanceof GitHubConflict);
    [observed] = error.conflicts;
    return observed.path === photo && observed.source === 'main';
  });
  draft.state = acceptRemoteVersion(draft.state, observed, true);
  repo.loseRefResponse = true;
  await assert.rejects(draft.publish('续写'), /断网/);
  await draft.publish('续写');
  const files = repo.contents(repo.refs.get(branch));
  assert.equal(files[article], await gitBlobSha('续写'));
  assert.equal(files[photo], await gitBlobSha('仓库新照片'));
  assert.equal(files['index.html'], await gitBlobSha('新版页脚' + home('另一篇稿件')));
  assert.equal(repo.pulls.length, 1);
});
