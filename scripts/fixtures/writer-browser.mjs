import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

async function connection(url, onEvent = () => {}) {
  const socket = new WebSocket(url);
  await once(socket, 'open');
  const pending = new Map();
  let serial = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (!message.id) { onEvent(message); return; }
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) request.reject(Error(message.error.message));
    else request.resolve(message.result);
  };
  socket.onclose = () => {
    for (const request of pending.values()) request.reject(Error('Browser closed'));
    pending.clear();
  };
  return {
    call(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++serial;
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    close: () => socket.close(),
  };
}

async function pageFixtures(url, onEvent) {
  const errors = [];
  const link = await connection(url, message => {
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
    onEvent?.(message, link.call);
  });
  await link.call('Runtime.enable');
  await link.call('Network.enable');
  async function evaluate(expression) {
    const reply = await link.call('Runtime.evaluate', { expression, returnByValue:true, awaitPromise:true, timeout:20000 });
    if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value;
  }
  async function until(expression, label, timeout = 20000) {
    const deadline = Date.now() + timeout;
    do {
      if (await evaluate(expression)) return;
      await sleep(100);
    } while (Date.now() < deadline);
    const status = await evaluate("document.body?.innerText.slice(-1800) + ' // ' + document.querySelector('iframe')?.contentDocument?.body?.innerText?.slice(-600)");
    throw Error(label + '\n' + status + '\n' + JSON.stringify(errors));
  }
  return { ...link, evaluate, until, errors,
    click: selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`),
    input: (selector, value) => evaluate(`{
      const field = document.querySelector(${JSON.stringify(selector)});
      field.value = ${JSON.stringify(value)}; field.dispatchEvent(new Event('input', {bubbles:true}));
    }`),
  };
}

// Each page has its own cookies, service worker, localStorage and IndexedDB.
// Host resolution is restricted to loopback, including during credential tests.
export async function withWriterBrowser(run) {
  const chrome = process.env.CHROME_PATH || ['C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome','/usr/bin/chromium'].find(existsSync);
  assert(chrome, 'Set CHROME_PATH to Chromium.');
  const parent = resolve(tmpdir()), profile = await mkdtemp(join(parent, 'gudu-write-check-'));
  const server = spawn(process.execPath, [fileURLToPath(new URL('../serve.mjs', import.meta.url))],
    { env:{...process.env,PORT:'0'}, windowsHide:true, stdio:['ignore','pipe','inherit'] });
  const output = createInterface({ input: server.stdout });
  const pages = [];
  let proc, exited, browser;
  try {
    const [line] = await once(output, 'line');
    const origin = 'http://127.0.0.1:' + line.match(/:(\d+)$/)[1];
    proc = spawn(chrome, ['--headless=new','--no-first-run','--no-default-browser-check','--remote-debugging-port=0',
      '--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-background-networking',
      '--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
      '--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader','--user-data-dir=' + profile, 'about:blank'],
      { windowsHide:true, stdio:['ignore','ignore','pipe'] });
    exited = once(proc, 'close');
    let log = '';
    proc.stderr.on('data', chunk => { log = (log + chunk).slice(-16384); });
    let endpoint;
    for (let i = 0; i < 120 && !endpoint; i++) {
      endpoint = log.match(/DevTools listening on (ws:\/\/[^\s]+)/)?.[1];
      if (!endpoint) await sleep(100);
    }
    assert(endpoint, 'Cannot start Chromium. ' + log);
    browser = await connection(endpoint);
    async function openPage(onEvent) {
      const { browserContextId } = await browser.call('Target.createBrowserContext');
      const {targetId} = await browser.call('Target.createTarget', {url:'about:blank',browserContextId});
      const page = await pageFixtures('ws://' + new URL(endpoint).host + '/devtools/page/' + targetId, onEvent);
      pages.push(page);
      return page;
    }
    await run({ origin, openPage });
  } finally {
    for (const page of pages) page.close();
    browser?.close();
    proc?.kill();
    server.kill();
    output.close();
    if (exited) await exited;
    if (dirname(resolve(profile)) === parent && basename(profile).startsWith('gudu-write-check-')) {
      await rm(profile, { recursive:true, force:true, maxRetries:5, retryDelay:200 });
    }
  }
}
