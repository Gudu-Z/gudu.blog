import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { draftBranch } from '../../write/sync-remote.mjs';

const gitHash = (type, bytes) => createHash('sha1').update(type + ' ' + bytes.length + '\0').update(bytes).digest('hex');

// Models immutable objects and a non-force branch ref. All requests are in memory.
export function mockDraftRepo() {
  const blobs = new Map(), trees = new Map(), commits = new Map(), calls = [];
  let head = null, sequence = 0;
  const id = () => (++sequence).toString(16).padStart(40, '0');
  const response = (json, status = 200) => Response.json(json, { status });
  function saveBlob(bytes) {
    const sha = gitHash('blob', bytes);
    blobs.set(sha, bytes);
    return sha;
  }
  const repo = {
    get head() { return head; },
    calls, blobs, commits, loseRefResponse: false, beforeRef: null,
    files(at = head) { return at ? { ...trees.get(commits.get(at).tree) } : {}; },
    async fetch(input, options = {}) {
      const url = new URL(input);
      const scope = '/repos/Gudu-Z/gudu.blog';
      assert.equal(url.origin, 'https://api.github.com');
      assert.ok(url.pathname.startsWith(scope + '/'));
      const path = url.pathname.slice(scope.length);
      const method = options.method || 'GET';
      const body = options.body && JSON.parse(options.body);
      const headers = new Headers(options.headers);
      const token = (headers.get('Authorization') || '').replace(/^Bearer /, '');
      calls.push({ path, method, body, token });
      if (method !== 'GET' && (!token || token === 'read-only')) return response({ message: 'Write access required' }, 403);
      if (path === '/git/ref/heads/' + draftBranch && method === 'GET') {
        return head ? response({ object: { sha: head } }) : response({ message: 'Not found' }, 404);
      }
      if (path === '/git/blobs' && method === 'POST') {
        return response({ sha: saveBlob(Buffer.from(body.content, body.encoding === 'base64' ? 'base64' : 'utf8')) }, 201);
      }
      if (path.startsWith('/git/blobs/') && method === 'GET') {
        const sha = path.split('/').pop(), bytes = blobs.get(sha);
        if (!bytes) return response({ message: 'Blob not found' }, 404);
        if (headers.get('Accept') === 'application/vnd.github.raw+json') {
          return new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } });
        }
        return response({ sha, content: bytes.toString('base64'), encoding: 'base64', size: bytes.length });
      }
      if (path === '/git/trees' && method === 'POST') {
        const files = body.base_tree ? { ...trees.get(body.base_tree) } : {};
        if (body.base_tree) assert.ok(trees.has(body.base_tree));
        for (const item of body.tree) {
          assert.equal(item.type, 'blob');
          assert.equal(item.mode, '100644');
          if (Object.hasOwn(item, 'content')) {
            assert.ok(!Object.hasOwn(item, 'sha'));
            files[item.path] = saveBlob(Buffer.from(item.content));
          } else if (item.sha === null) {
            if (!files[item.path]) return response({ message: 'Missing tree entry' }, 422);
            delete files[item.path];
          } else {
            if (!blobs.has(item.sha)) return response({ message: 'Missing blob' }, 422);
            files[item.path] = item.sha;
          }
        }
        const sha = id();
        trees.set(sha, files);
        return response({ sha }, 201);
      }
      if (path.startsWith('/git/trees/') && method === 'GET') {
        const tree = trees.get(path.split('/').pop());
        if (!tree) return response({ message: 'Missing tree' }, 404);
        return response({ tree: Object.entries(tree).filter(([name]) => !name.includes('/')).map(([name, sha]) =>
          ({ path: name, type: 'blob', mode: '100644', sha })) });
      }
      if (path === '/git/commits' && method === 'POST') {
        assert.ok(trees.has(body.tree));
        const sha = id();
        commits.set(sha, body);
        return response({ sha }, 201);
      }
      if (path.startsWith('/git/commits/') && method === 'GET') {
        const commit = commits.get(path.split('/').pop());
        if (!commit) return response({ message: 'Missing commit' }, 404);
        return response({ ...commit, tree: { sha: commit.tree } });
      }
      if ((path === '/git/refs' && method === 'POST') || (path === '/git/refs/heads/' + draftBranch && method === 'PATCH')) {
        if (repo.beforeRef) {
          const hook = repo.beforeRef;
          repo.beforeRef = null;
          await hook();
        }
        const commit = commits.get(body.sha);
        assert.ok(commit);
        if (body.ref) {
          assert.equal(body.ref, 'refs/heads/' + draftBranch);
          if (head) return response({ message: 'Reference already exists' }, 422);
          assert.deepEqual(commit.parents, []);
        } else {
          assert.equal(body.force, false);
          if (!commit.parents.includes(head)) return response({ message: 'Not a fast-forward' }, 422);
        }
        head = body.sha;
        if (repo.loseRefResponse) {
          repo.loseRefResponse = false;
          throw new TypeError('连接中断，服务器响应丢失');
        }
        return response({ object: { sha: head } });
      }
      throw Error('Unexpected draft GitHub request ' + method + ' ' + path);
    },
  };
  return repo;
}
