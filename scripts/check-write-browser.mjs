// Exercise the normal dev server on a free loopback port in a disposable profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

// Install inside the disposable page. None of the manager's requests or
// its test credential can leave the fixture.
function mockArticleManager(fixture) {
  const localFetch = window.fetch.bind(window);
  const name = fixture.path.split('/').at(-1);
  const state = window.managerFixture = { version: fixture.version, writes: [], failNextTree: false };
  window.fetch = async (input, options = {}) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin === location.origin) return localFetch(input, options);
    const prefix = '/repos/Gudu-Z/gudu.blog';
    if (url.origin !== 'https://api.github.com' || !url.pathname.startsWith(prefix + '/')) {
      throw Error('Unexpected external request ' + url.origin);
    }
    const route = decodeURIComponent(url.pathname.slice(prefix.length));
    const method = options.method || 'GET';
    const entry = { type: 'file', name, path: fixture.path, sha: state.version.sha };
    const json = (value, status = 200) => Response.json(value, { status });
    if (method === 'GET') {
      if (route === '/contents/content/posts') return json([entry]);
      if (route === '/contents/' + fixture.path) return json(entry);
      if (route === '/git/blobs/' + state.version.sha) return json({content: state.version.base64, encoding:'base64'});
      if (route === '/git/ref/heads/main') return json({object: {sha: 'main-commit'}});
      if (route.startsWith('/git/ref/heads/write/')) return json({}, 404);
      if (route === '/git/commits/main-commit') return json({tree: {sha: 'main-tree'}, parents: []});
      if (route === '/git/trees/main-tree') return json({truncated: false, tree: [{...entry, type: 'blob', mode: '100644'}]});
      if (route === '/pulls') return json([]);
    } else if (method === 'POST' && options.headers.Authorization === 'Bearer fixture-only') {
      if (!state.writes.length) {
        const { listDrafts, getDraft } = await import('/write/storage.mjs');
        const entries = (await listDrafts()).filter(item => item.path === fixture.path && item.removalSourceSha);
        state.beforeFirstWrite = await Promise.all(entries.map(item => getDraft(item.id)));
      }
      state.writes.push({route, body: JSON.parse(options.body)});
      if (route === '/git/trees' && state.failNextTree) {
        state.failNextTree = false;
        return json({message: 'fixture unavailable'}, 503);
      }
      if (route === '/git/trees') return json({sha: 'deletion-tree'}, 201);
      if (route === '/git/commits') return json({sha: 'deletion-commit'}, 201);
      if (route === '/git/refs') return json({}, 201);
      if (route === '/pulls') return json({number: 27, html_url: fixture.prUrl}, 201);
    }
    throw Error('Unexpected fixture request ' + method + ' ' + route);
  };
}

function fixtureVersion(source) {
  const data = Buffer.from(source);
  return { sha: createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex'),
    base64: data.toString('base64') };
}

const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium'].find(existsSync);
assert(chrome, 'Set CHROME_PATH to Chromium.');
const server = spawn(process.execPath, [fileURLToPath(new URL('./serve.mjs', import.meta.url))],
  { env: { ...process.env, PORT: '0' }, windowsHide: true, stdio: ['ignore','pipe','inherit'] });
const output = createInterface({ input: server.stdout });
const [line] = await once(output, 'line');
const origin = 'http://127.0.0.1:' + line.match(/:(\d+)$/)[1];
const parent = resolve(tmpdir()), profile = await mkdtemp(join(parent, 'gudu-write-check-'));
const proc = spawn(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
  '--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader',
  '--disable-background-networking', '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true, stdio: ['ignore','ignore','pipe'] });
const exited = once(proc, 'close');
let ws, log = '';
proc.stderr.on('data', chunk => { log = (log + chunk).slice(-16384); });
try {
  let address;
  for (let i = 0; i < 120 && !address; i++) {
    address = log.match(/DevTools listening on ws:\/\/([^/]+)/)?.[1];
    if (!address) await sleep(100);
  }
  assert(address, log);
  const [tab] = await (await fetch('http://' + address + '/json/list')).json();
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await once(ws, 'open');
  const pending = new Map(), errors = [];
  let serial = 0;
  ws.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };
  function call(method, params = {}) {
    return new Promise((done, reject) => {
      const id = ++serial;
      pending.set(id, message => message.error ? reject(new Error(message.error.message)) : done(message.result));
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const reply = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout: 20000 });
    if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value;
  }
  async function until(expression, label) {
    for (let i = 0; i < 160; i++) {
      if (await evaluate(expression)) return;
      await sleep(100);
    }
    const status = await evaluate("document.body.innerText.slice(-1800) + ' // ' + document.querySelector('iframe')?.contentDocument?.body?.innerText?.slice(-600)");
    throw new Error(label + '\n' + status + '\n' + JSON.stringify(errors));
  }
  const input = (id, value) => evaluate(`document.querySelector('${id}').value=${JSON.stringify(value)}; document.querySelector('${id}').dispatchEvent(new Event('input',{bubbles:true}))`);
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const loaded = "document.querySelector('#saved')?.textContent.includes('已保存')";
  const emptyLibrary = "document.querySelector('#saved')?.textContent === '输入后自动保存' && document.querySelector('#draft-count').textContent === '0'";
  await call('Runtime.enable');
  await call('Network.enable');
  await call('Emulation.setDeviceMetricsOverride', {width:1024,height:768,deviceScaleFactor:1,mobile:false});
  await call('Page.navigate', {url:origin+'/write/'});
  await until(emptyLibrary, 'Empty editor before first edit');
  await until("document.querySelector('#offline-state')?.textContent.includes('已可') && !!navigator.serviceWorker.controller", 'Service worker');
  assert.equal(await evaluate("document.body.dataset.mode"), 'split');
  const title = '红石机器检查', body = '## 机器测试\n\n**粗体**与图片';
  await input('#title', title);
  await input('#body', body);
  const preview = "document.querySelector('#preview')?.contentDocument";
  await until(preview + "?.querySelector('strong')?.textContent === '粗体' || [...("+preview+"?.querySelectorAll('strong')??[])].some(n=>n.textContent==='粗体')", 'Markdown rendering');
  await evaluate(`(()=>{
    const picker=document.querySelector('#image-input'), t = new DataTransfer();
    const bytes=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9d8AAAAASUVORK5CYII='),c=>c.charCodeAt(0));
    t.items.add(new File([bytes],'图片.png',{type:'image/png'}));picker.files=t.files;picker.dispatchEvent(new Event('change'));
  })()`);
  await until("[...("+preview+"?.images ?? [])].some(i=>i.alt==='图片.png' && i.naturalWidth===1)", 'Preview picture');
  await click('#scene');
  await input('#sheet input[list]', 'test4');
  await evaluate("document.querySelector('#sheet input[list]').dispatchEvent(new Event('change'));[...document.querySelectorAll('#sheet button')].find(b=>b.textContent.includes('下载供离线预览')).click()");
  await until("document.querySelector('#sheet').textContent.includes('此场景可离线试播')", 'Offline scene pack');
  await evaluate("[...document.querySelectorAll('#sheet button')].find(b=>b.textContent.includes('插入正文')).click()");
  await until(preview+"?.querySelector('.mc-canvas')?.width>0", 'Online scene canvas');
  await until(loaded, 'Saved draft');
  const savedBody = await evaluate("document.querySelector('#body').value");
  await call('Emulation.setDeviceMetricsOverride', {width:390,height:844,deviceScaleFactor:2,mobile:true});
  await until("document.body.dataset.mode==='edit'", 'Phone editing layout');
  assert.ok(await evaluate("document.documentElement.scrollWidth<=innerWidth+1"), 'Phone has no horizontal overflow');
  await click('button[data-mode="preview"]');
  await until("document.body.dataset.mode==='preview'", 'Phone preview');
  await call('Network.emulateNetworkConditions', {offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  await call('Page.reload');
  await until(loaded + " && document.querySelector('#title')?.value==='红石机器检查' && !navigator.onLine", 'Offline draft retrieval');
  assert.equal(await evaluate("document.querySelector('#body').value"), savedBody);
  await click('button[data-mode="preview"]');
  await until(preview+"?.querySelector('.mc-canvas')?.width>0", 'Offline scene');
  await until("[...("+preview+"?.images ?? [])].some(i=>i.alt==='图片.png' && i.naturalWidth===1)", 'Offline image');
  await evaluate("window.makeWriterURL = URL.createObjectURL; URL.createObjectURL = function(data){if(data.type==='application/zip') window.downloadedWriterZip=data; return window.makeWriterURL.call(URL,data)}");
  await click('#backup');
  await until("!!document.querySelector('#sheet a[download]')", 'Backup ZIP link');
  await evaluate(`(async()=>{
    const link=document.querySelector('#sheet a[download]'), t = new DataTransfer();
    const bytes=window.downloadedWriterZip;
    URL.createObjectURL=window.makeWriterURL;
    t.items.add(new File([bytes],link.download,{type:'application/zip'}));document.querySelector('#close').click();
    const picker=document.querySelector('#file-input');picker.files=t.files;picker.dispatchEvent(new Event('change'));
  })()`);
  await until("Number(document.querySelector('#draft-count').textContent)===2 && "+loaded, 'Import backup');
  assert.equal(await evaluate("document.querySelector('#body').value"), savedBody);
  const conflictCode = await evaluate(`(async()=>{
    const api=await import('/write/storage.mjs');
    const d=await api.saveDraft(api.newDraft('version one')); const unchanged=await api.getDraft(d.id);
    await api.saveDraft({...d,source:'version two'});
    try { await api.saveDraft({...unchanged,source:'stale edit'}); } catch(e) {
      const latest=await api.getDraft(d.id); await api.deleteDraft(d.id,latest.revision); return [e.code,latest.source];
    }
  })()`);
  assert.deepEqual(conflictCode, ['CONFLICT','version two']);
  const currentId = "localStorage.getItem('gudu-writer-current')";
  const importedId = await evaluate(currentId);
  const count = "document.querySelector('#draft-count').textContent";
  const dialog = "document.querySelector('#sheet')";
  const inactiveDelete = '.draft[aria-current=false] + .draft-delete';
  async function chooseInDialog(label) {
    await until(dialog + ".open && " + dialog + ".querySelector('button.primary')?.textContent === '确认删除'", 'Delete confirmation');
    await evaluate(`[...document.querySelectorAll('#sheet-body button')].find(button => button.textContent === ${JSON.stringify(label)}).click()`);
    await until('!' + dialog + '.open', 'Delete dialog closed');
  }
  await click('#library-toggle');
  await click(inactiveDelete);
  await chooseInDialog('取消');
  assert.equal(await evaluate(count), '2');
  await click(inactiveDelete);
  await chooseInDialog('确认删除');
  assert.equal(await evaluate(count), '1');
  assert.equal(await evaluate(currentId), importedId, 'Deleting another draft keeps the imported copy selected');
  await call('Page.reload');
  await until(loaded + " && " + count + " === '1'", 'Remaining draft restored offline');
  assert.equal(await evaluate(currentId), importedId);
  assert.equal(await evaluate("document.querySelector('#body').value"), savedBody);
  await click('button[data-mode="preview"]');
  await until("[...("+preview+"?.images ?? [])].some(i=>i.alt==='图片.png' && i.naturalWidth===1)", 'Surviving draft still has its image');
  await click('#library-toggle');
  await click('.draft[aria-current=true] + .draft-delete');
  await chooseInDialog('确认删除');
  await until(emptyLibrary, 'Deleted the final draft');
  await call('Page.reload');
  await until(emptyLibrary, 'Empty library persists across offline restart');
  assert.equal(await evaluate("document.querySelector('#body').value"), '');
  await input('#body','删除后继续写作');
  await until(loaded + " && " + count + " === '1'", 'First edit creates a new draft');
  assert.notEqual(await evaluate(currentId), importedId);

  // The manager acts on the repository source even if the same article has
  // an unpublished local revision. Start online using mock API responses.
  const path = 'content/posts/仓库示例.md', prUrl = 'https://github.com/Gudu-Z/gudu.blog/pull/27';
  const source = '---\ntitle: 仓库里的标题\nslug: manager-check\ndate: 2026-01-30\ncategory: Minecraft\n---\n仓库正文';
  const updatedTitle = '更新后的仓库标题';
  const updatedSource = source.replace('仓库里的标题', updatedTitle) + '\n\n重新核对的 **Markdown**。\n';
  const updatedVersion = fixtureVersion(updatedSource);
  const fixture = { path, version: fixtureVersion(source), prUrl };
  await evaluate(`(${mockArticleManager.toString()})(${JSON.stringify(fixture)})`);
  await call('Network.emulateNetworkConditions', {offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  const dialogTitle = "document.querySelector('#sheet-title').textContent";
  const managerReady = `document.querySelector('#repo-article option[value=${JSON.stringify(path)}]')`;
  const retainedIds = `(async () => (await (await import('/write/storage.mjs')).listDrafts())
    .filter(item => item.path === ${JSON.stringify(path)} && item.removalSourceSha).map(item => item.id))()`;
  function dialogButton(label) {
    return evaluate(`[...document.querySelectorAll('#sheet-body button')].find(button => button.textContent === ${JSON.stringify(label)}).click()`);
  }
  async function manage() {
    if (!await evaluate("document.body.classList.contains('library-open')")) await click('#library-toggle');
    await click('#remote');
    await until(managerReady, 'Repository article list');
    await evaluate(`(() => {
      const picker = document.querySelector('#repo-article');
      picker.value = ${JSON.stringify(path)};
      picker.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
  }
  await manage();
  await dialogButton('打开编辑');
  await until(loaded + " && document.querySelector('#body').value.trim() === '仓库正文'", 'Open repository article');
  const localId = await evaluate(currentId);
  await input('#body', '仅在本机编辑的内容');
  await until(loaded, 'Local edits saved');
  await manage();
  await dialogButton('删除文章');
  await until(dialogTitle + " === '删除仓库文章'", 'Repository deletion confirmation');
  assert.ok(await evaluate(dialog + `.innerText.includes(${JSON.stringify(path)}) && ${dialog}.innerText.includes('仓库里的标题')`));
  await dialogButton('返回');
  await until(managerReady + ` && document.querySelector('#repo-article').value === ${JSON.stringify(path)}`, 'Selection after cancel');
  assert.deepEqual(await evaluate('window.managerFixture.writes'), []);
  assert.deepEqual(await evaluate(retainedIds), [], 'Cancel leaves the draft library untouched');
  await dialogButton('删除文章');
  await until(dialogTitle + " === '删除仓库文章'", 'Reopen removal confirmation');
  await evaluate(`window.managerFixture.version = ${JSON.stringify(updatedVersion)}`);
  await input('#sheet input[type=password]', 'fixture-only');
  await dialogButton('创建删除 PR');
  await until(dialog + ".querySelector('[role=alert]')?.textContent.includes('新版本')", 'A concurrent edit requires a new review');
  assert.deepEqual(await evaluate('window.managerFixture.writes'), []);
  assert.deepEqual(await evaluate(retainedIds), [], 'An outdated removal confirmation does not create a draft');
  await dialogButton('返回');
  await until(managerReady, 'Refreshed after conflict');
  await dialogButton('删除文章');
  await until(dialogTitle + " === '删除仓库文章'", 'Confirm the latest revision');
  assert.equal(await evaluate(dialog + ".querySelector('pre').textContent"), updatedSource);
  await evaluate('window.managerFixture.failNextTree = true');
  await input('#sheet input[type=password]', 'fixture-only');
  await dialogButton('创建删除 PR');
  await until(dialog + ".querySelector('[role=alert]')?.textContent.includes('503')", 'Failed write can be retried');
  const beforeWrite = await evaluate('window.managerFixture.beforeFirstWrite');
  assert.equal(beforeWrite.length, 1, 'The reviewed original was saved before the first GitHub write');
  const [retained] = beforeWrite;
  assert.notEqual(retained.id, localId);
  assert.equal(retained.path, path);
  assert.equal(retained.title, updatedTitle);
  assert.equal(retained.source, updatedSource);
  assert.equal(retained.removalSourceSha, updatedVersion.sha);
  assert.equal(retained.baseSha, null);
  assert.equal(retained.publish, null);
  assert.deepEqual(await evaluate(retainedIds), [retained.id], 'Retained draft survives a failed PR attempt');
  await input('#sheet input[type=password]', 'fixture-only');
  await dialogButton('创建删除 PR');
  await until(`document.querySelector('#sheet a[href=${JSON.stringify(prUrl)}]')`, 'Link to the deletion PR');
  const writes = await evaluate('window.managerFixture.writes');
  assert.deepEqual(writes.map(item => item.route), ['/git/trees','/git/trees','/git/commits','/git/refs','/pulls']);
  assert.deepEqual(writes[1].body.tree, [{path, mode: '100644', type: 'blob', sha: null}]);
  assert.equal(writes[3].body.ref, 'refs/heads/' + writes[4].body.head);
  assert.match(writes[4].body.head, /^write\//);
  assert.equal(writes[4].body.base, 'main');
  assert.equal(await evaluate(currentId), localId);
  assert.equal(await evaluate("document.querySelector('#body').value"), '仅在本机编辑的内容');
  assert.equal(await evaluate(count), '3');
  assert.deepEqual(await evaluate(retainedIds), [retained.id], 'Retry reuses the retained original');
  await call('Network.emulateNetworkConditions', {offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  await call('Page.reload');
  await until(loaded + ' && ' + count + " === '3' && !navigator.onLine", 'Draft library persists offline');
  assert.equal(await evaluate("document.querySelector('#body').value"), '仅在本机编辑的内容');
  await click('#library-toggle');
  await evaluate(`[...document.querySelectorAll('#draft-list .draft')].find(button =>
    button.querySelector('strong').textContent === ${JSON.stringify(updatedTitle)}).click()`);
  await until(currentId + ' === ' + JSON.stringify(retained.id) + ' && ' + loaded, 'Open retained article offline');
  assert.equal(await evaluate("document.querySelector('#title').value"), updatedTitle);
  assert.equal(await evaluate("document.querySelector('#body').value.trim()"), '仓库正文\n\n重新核对的 **Markdown**。');
  assert.deepEqual(errors, []);
  console.log('Writer verified at 1024px and 390px: preview, attachments, offline reload and 3D replay, backup restore, conflicting saves, local draft deletion and repository removals retained offline.');
} finally {
  ws?.close();
  proc.kill();
  server.kill();
  output.close();
  await exited;
  if (dirname(resolve(profile)) === parent && basename(profile).startsWith('gudu-write-check-')) {
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
