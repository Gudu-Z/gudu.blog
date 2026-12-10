// Two installations of the writer share an in-memory GitHub repository.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { mockDraftRepo } from './fixtures/draft-repo.mjs';
import { withWriterBrowser } from './fixtures/writer-browser.mjs';

const token = 'writer-browser-fixture-only';
const repo = mockDraftRepo();
const errors = [];
const q = JSON.stringify;
const legacyA = '3397034e-29e3-4fdd-b262-c5c072cd7abc';
const legacyB = 'dd62abaf-b93e-4449-b508-91790753d3d3';
const drafts = "async () => (await import('/write/storage.mjs')).listDrafts()";
const current = "localStorage.getItem('gudu-writer-current')";
const saved = "document.querySelector('#saved')?.textContent.includes('已保存')";
const ready = "!document.querySelector('.workspace')?.inert && !!navigator.serviceWorker.controller";
const dialog = "document.querySelector('#sheet')";
const hasRow = title => `[...document.querySelectorAll('.draft strong')].some(el => el.textContent === ${q(title)})`;
const getDraft = id => `(await import('/write/storage.mjs')).getDraft(${q(id)})`;
const draftIs = (id, check) => `(async () => {const draft = await ${getDraft(id)}; return ${check}})()`;

async function assetCount(id) {
  return new Promise((resolve,reject) => {
    const open = indexedDB.open('gudu-offline-writer');
    open.onsuccess = () => {
      const db = open.result;
      const count = db.transaction('assets').objectStore('assets').index('draftId').count(id);
      count.onsuccess = () => { db.close(); resolve(count.result); };
      count.onerror = () => { db.close(); reject(count.error); };
    };
    open.onerror = () => reject(open.error);
  });
}

// Seed the stores as an older, unconnected release left them. Neither device
// should clear this data on upgrade or on an unsuccessful authorization.
async function seedLegacy(id, title) {
  await new Promise((resolve, reject) => {
    const request = indexedDB.open('gudu-offline-writer', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('drafts', {keyPath:'id'});
      request.result.createObjectStore('assets', {keyPath:['draftId','path']}).createIndex('draftId','draftId');
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction(['drafts','assets'],'readwrite');
      const path = 'assets/posts/legacy/img.png';
      tx.objectStore('drafts').add({id,title,source:'---\ntitle: '+title+'\n---\n旧测试',path:'content/posts/legacy.md',
        attachments:[{path,key:'old-asset'}],revision:1,baseSha:null,publish:null,updatedAt:Date.now()});
      tx.objectStore('assets').add({draftId:id,path,key:'old-asset',blob:new Blob(['legacy asset'])});
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

// Preserve native local requests and use a DevTools binding for the fixture.
// Installed before app modules so restoration after reload follows the same path.
function installFixture() {
  window.fixtureInstalled = true;
  const native = window.fetch.bind(window), pending = new Map();
  let next = 0;
  window.finishFixture = (id, result) => {
    const resolve = pending.get(id);
    if (resolve) { pending.delete(id); resolve(result); }
  };
  window.fetch = async (input, options = {}) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.origin === location.origin) return native(input, options);
    if (url.origin !== 'https://api.github.com') throw Error('Unexpected external origin ' + url.origin);
    if (!navigator.onLine) throw new TypeError('Offline');
    const id = ++next, response = new Promise(resolve => pending.set(id,resolve));
    window.writerFixture(JSON.stringify({id,url:url.href,options}));
    const {status,base64,type} = await response;
    return new Response(Uint8Array.from(atob(base64),c => c.charCodeAt(0)),{status,headers:{'Content-Type':type}});
  };
}

function fixtureEvent(message, call) {
  if (message.method !== 'Runtime.bindingCalled' || message.params.name !== 'writerFixture') return;
  const {id,url,options} = JSON.parse(message.params.payload);
  (async () => {
    let response;
    try {
      response = new Headers(options.headers).get('Authorization') === 'Bearer ' + token
        ? await repo.fetch(url,options) : Response.json({message:'Bad credentials'},{status:401});
    } catch (error) {
      errors.push(error.message);
      response = Response.json({message:error.message},{status:500});
    }
    const result = {status:response.status,type:response.headers.get('content-type'),
      base64:Buffer.from(await response.arrayBuffer()).toString('base64')};
    await call('Runtime.evaluate', {contextId:message.params.executionContextId,
      expression:`window.finishFixture(${id},${q(result)})`});
  })().catch(error => {
    // Requests from an already-reloaded page no longer have a receiver.
    if (!/context|navigat|closed/i.test(error.message)) errors.push(error.message);
  });
}

async function waitRepo(test, label) {
  const deadline = Date.now() + 20000;
  do {
    if (test()) return;
    await sleep(100);
  } while (Date.now() < deadline);
  throw Error(label + '\n' + JSON.stringify(repo.calls.slice(-8).map(({method,path}) => [method,path])) + '\n' + errors.join('\n'));
}

async function initDevice(openPage, origin, legacyId, name, width) {
  const legacyTitle = name+' 旧草稿';
  const page = await openPage(fixtureEvent);
  const {call,click,evaluate,until} = page;
  await call('Page.enable');
  await call('Runtime.addBinding',{name:'writerFixture'});
  await call('Page.addScriptToEvaluateOnNewDocument',{source:'(' + installFixture.toString() + ')()'});
  await call('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:width<700});
  await call('Page.navigate',{url:origin+'/write/icon.png'});
  await until("location.pathname === '/write/icon.png'", 'Fixture origin available');
  await evaluate('('+seedLegacy.toString()+')('+q(legacyId)+','+q(legacyTitle)+')');
  await call('Page.navigate',{url:origin+'/write/'});
  await until(ready+' && '+hasRow(legacyTitle),'Existing data on first start');
  assert.equal(await evaluate('window.fixtureInstalled && typeof window.writerFixture'), 'function','Mock API installed before the writer');
  async function library() {
    await call('Page.bringToFront');
    if (!await evaluate("document.querySelector('#library-toggle').getAttribute('aria-expanded') === 'true'")) await click('#library-toggle');
  }
  async function row(title, button = '.draft') {
    await library();
    await until(hasRow(title),'Visible draft '+title);
    await evaluate(`[...document.querySelectorAll('.draft-row')].find(el => el.querySelector('strong').textContent === ${q(title)})
      .querySelector(${q(button)}).click()`);
  }
  async function settings() {
    await library();
    await click('#draft-sync');
    await until(dialog+'.open','Draft sync settings');
  }
  async function closeSheet() {
    if (await evaluate(dialog+'.open')) await click('#close');
    await until('!'+dialog+'.open','Closed settings');
  }
  async function connect(remember, credential = token) {
    await settings();
    await page.input('#sync-device',name);
    await page.input('#sync-token', credential);
    await evaluate(`document.querySelector('#sync-remember').checked=${remember}`);
    await click('#sync-connect');
    if (credential !== token) {
      await until(dialog+".querySelector('[role=alert]')?.textContent.includes('401')",'Authorization error');
    } else {
      await until('!'+dialog+'.open','Finish connecting this installation');
      assert.equal(await evaluate(hasRow(legacyTitle)),false,'Remove old device drafts on verified opt-in');
      assert.equal(await evaluate('('+assetCount.toString()+')('+q(legacyId)+')'),0,'Remove legacy attachment bytes at first opt-in');
    }
    await closeSheet();
  }
  const online = async value => {
    await call('Page.bringToFront');
    await call('Network.emulateNetworkConditions',{offline:!value,latency:0,downloadThroughput:value?-1:0,uploadThroughput:value?-1:0});
    await until('navigator.onLine === '+value,'Network change');
  };
  async function reload() {
    await call('Page.reload');
    await until(ready+' && '+dialog+' && '+draftsLoaded,'Workspace after page load');
  }
  async function menu(title, label) {
    await row(title,'.draft-delete');
    const button = `[...document.querySelectorAll('#sheet button')].find(el => el.textContent === ${q(label)})`;
    await until(dialog+'.open && '+button,'Draft operation '+label);
    await evaluate(button+'.click()');
    await until('!'+dialog+'.open','Draft operation completed');
  }
  async function synchronize() {
    await settings();
    await click('#sync-now');
    await until('!'+dialog+'.open','Manual synchronization');
  }
  const draftsLoaded = "!!document.querySelector('#draft-count')?.textContent";
  return {...page,connect,settings,closeSheet,online,reload,row,menu,synchronize,
    focus:async () => { await call('Page.bringToFront'); await evaluate("window.dispatchEvent(new Event('focus'))"); }};
}

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9d8AAAAASUVORK5CYII=';
async function addImage(page) {
  await page.evaluate(`{
    const bytes=Uint8Array.from(atob(${q(png)}),c=>c.charCodeAt(0));
    const transfer=new DataTransfer();
    transfer.items.add(new File([bytes],'同步.png',{type:'image/png'}));
    const input=document.querySelector('#image-input');
    input.files=transfer.files; input.dispatchEvent(new Event('change'));
  }`);
  await page.until("document.querySelector('#body').value.includes('同步.png') && "+saved,'Attachment saved');
}

await withWriterBrowser(async ({origin,openPage}) => {
  const a = await initDevice(openPage,origin,legacyA,'设备 A',1200);
  const b = await initDevice(openPage,origin,legacyB,'设备 B',390);
  assert.equal(repo.calls.length,0,'No draft API before opt-in');
  await a.connect(false,'invalid-fixture-token');
  assert.equal(await a.evaluate(hasRow('设备 A 旧草稿')),true);
  assert.equal(await a.evaluate('('+assetCount.toString()+')('+q(legacyA)+')'),1);
  await a.connect(true);
  assert.equal(await b.evaluate(hasRow('设备 B 旧草稿')),true);
  const title = '跨设备红石草稿';
  await a.input('#title',title);
  await a.input('#body','设备 A 的初稿');
  await addImage(a);
  const id = await a.evaluate(current);
  const originalBody = await a.evaluate("document.querySelector('#body').value");
  await waitRepo(() => repo.head && Object.keys(repo.files()).some(path => path.includes(id)),'Automatic upload after idle');
  await b.connect(false);
  await b.until(hasRow(title),'Cloud entry after second device enrolls');
  await b.until(draftIs(id,"draft?.source.includes('设备 A 的初稿') && !draft.attachments[0]?.blob"),'Only Markdown downloaded automatically on another device');
  await b.row(title);
  await b.until(draftIs(id,'draft?.attachments[0]?.blob instanceof Blob'),'Downloaded draft attachment');
  await b.until("document.querySelector('#body').value === "+q(originalBody),'Markdown from device A');
  assert.equal(await b.evaluate(`(async () => {const d=await ${getDraft(id)};return btoa(String.fromCharCode(...new Uint8Array(await d.attachments[0].blob.arrayBuffer())));})()`),png);
  await b.online(false);
  await b.reload();
  await b.until("document.querySelector('#body').value === "+q(originalBody),'Offline reopening on B');
  await b.click('button[data-mode="preview"]');
  await b.until("[...(document.querySelector('#preview')?.contentDocument?.images ?? [])].some(img => img.alt === '同步.png' && img.naturalWidth === 1)",'Downloaded attachment renders with no connection');
  await b.click('button[data-mode="edit"]');
  const beforeOffline = repo.head;
  const offlineBody = originalBody + '\n第二台设备离线编辑';
  await b.input('#body',offlineBody);
  await b.until(saved,'Offline save');
  await b.until("document.querySelector('#sync-status').textContent.includes('待')",'Indicate unsynchronized work');
  assert.equal(repo.head,beforeOffline);
  await b.online(true);
  await b.until("document.querySelector('#sync-status').textContent.includes('授权')",'Temporary token is forgotten on reload');
  await b.connect(false);
  await waitRepo(() => repo.head !== beforeOffline,'Queued offline changes uploaded on reauthorization');
  await a.focus();
  await a.until("document.querySelector('#body').value === "+q(offlineBody),'Focused editor pulls changes');
  await a.reload();
  await a.until(hasRow(title),'Remembered connection preserves drafts on restart');

  // Both devices edit the same base. Whichever change arrives second keeps a
  // recoverable copy, with its attachment, instead of overwriting the first.
  await b.online(false);
  await b.input('#body','B 的离线分支');
  await b.until(saved,'Offline divergent change');
  const beforeA = repo.head;
  await a.focus();
  await a.input('#body','A 的在线版本');
  await a.until(saved,'Online divergent change');
  await waitRepo(() => repo.head !== beforeA,'Online version committed');
  await b.online(true);
  const hasTwo = `(${drafts})().then(entries => entries.length === 2)`;
  await b.until(hasTwo,'Conflict preserves both draft ids');
  const entries = await b.evaluate(`(${drafts})()`);
  const copy = entries.find(entry => entry.id !== id);
  assert.match(copy.title,/冲突/);
  assert.ok(copy.title.includes('设备 B'),'Conflict names identify the editing device');
  await b.until(draftIs(copy.id,"draft.source.includes('B 的离线分支') && draft.attachments[0].blob instanceof Blob"),'Offline edit preserved with its photo');
  await b.until(draftIs(id,"draft.source.includes('A 的在线版本')"),'Remote original retained');
  await waitRepo(() => Object.keys(repo.files()).some(path => path.includes(copy.id)),'Conflict copy also uploaded');
  await a.synchronize();
  await a.until(hasRow(copy.title),'Other device sees conflict copy');

  const evictionHead = repo.head;
  await b.menu(title,'仅移除本机副本');
  await b.until(draftIs(id,'draft === null'),'Draft content evicted from local storage');
  assert.equal(await b.evaluate(hasRow(title)),true,'Online listing survives local eviction');
  assert.equal(await b.evaluate('('+assetCount.toString()+')('+q(id)+')'),0,'Eviction releases associated local assets');
  assert.equal(repo.head,evictionHead,'Local eviction leaves branch untouched');
  await b.menu(title,'下载供离线');
  await b.until(draftIs(id,"draft?.attachments[0]?.blob instanceof Blob && draft.source.includes('A 的在线版本')"),'Evicted draft and attachment restored');

  // An edit made while the original was deleted online should remain usable.
  await a.online(false);
  await a.row(title);
  await a.input('#body','删除期间仍在编辑');
  await a.until(saved,'Device A saves before seeing deletion');
  await b.menu(title,'从所有设备删除');
  await waitRepo(() => !Object.keys(repo.files()).some(path => path.includes(id)),'Shared deletion committed');
  await a.online(true);
  await a.until(`(${drafts})().then(entries => entries.length === 2 && entries.every(e => e.id !== ${q(id)}))`,'Delete/edit collision keeps fresh local copy');
  const survivor = (await a.evaluate(`(${drafts})()`)).find(entry => entry.id !== copy.id);
  await a.until(draftIs(survivor.id,"draft.source.includes('删除期间仍在编辑') && draft.attachments[0].blob instanceof Blob"),'Local edits and assets survive global deletion');
  await waitRepo(() => Object.keys(repo.files()).some(path => path.includes(survivor.id)),'Recovered copy uploaded');
  await b.focus();
  await b.until(hasRow(survivor.title)+' && !'+hasRow(title),'Deletion and recovered copy visible on second device');
  // Retaining a repository article during its removal uses a separate storage
  // operation from editing. The existing manager suite exercises that PR UI.
  const removalSha = 'abcd'.repeat(10);
  const retainedId = await a.evaluate(`(async () => (await import('/write/storage.mjs')).retainRepositoryDraft(
    'content/posts/retained.md',${q(removalSha)},'下架的文章','---\\ntitle: 下架的文章\\n---\\n原始正文'))()`);
  await a.synchronize();
  await b.focus();
  await b.until(draftIs(retainedId,`draft?.removalSourceSha === ${q(removalSha)} && draft.source.includes('原始正文')`),'Retained repository article synchronizes with its source and removal marker');
  await a.settings();
  await a.click('#sync-disconnect');
  await a.until("document.querySelector('#sync-status').textContent.includes('暂停') && !"+dialog+'.open','Pause and forget remembered authorization');
  await a.reload();
  await a.until("document.querySelector('#sync-status').textContent.includes('暂停')",'Paused state survives reload');
  assert.equal(await a.evaluate('Object.values(localStorage).includes('+q(token)+')'),false,'Remembered token removed on pause');
  assert.deepEqual(a.errors,[]);
  assert.deepEqual(b.errors,[]);
  assert.deepEqual(errors,[]);
  assert.ok(!repo.calls.some(call => call.path.includes('/pulls') || call.path.includes('/heads/main')),'Synchronization never accesses main or creates a PR');
  assert.ok(!Object.values(repo.files()).some(sha => Buffer.from(repo.blobs.get(sha)).includes(token)),'Credentials stay out of repository contents');
  console.log('Two independent writer installations passed opt-in, offline editing with attachments, reconnection, remote updates, conflict recovery, local eviction and shared deletion.');
});
