// Exercise the normal dev server on a free loopback port in a disposable profile.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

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
  assert.deepEqual(errors, []);
  console.log('Writer verified at 1024px and 390px: preview, attachments, offline reload and 3D replay, backup restore, conflicting saves, and draft deletion.');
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
