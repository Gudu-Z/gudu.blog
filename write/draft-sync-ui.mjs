import { action, input, node, notify, open } from './dialogs.mjs';
import { createDraftRemote } from './sync-remote.mjs';
import { enableDraftSync, getDraftSyncSettings, pauseDraftSync, syncDrafts } from './sync-engine.mjs';

const credentialKey = 'gudu-writer-draft-token';
const shortTime = () => new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });

function defaultDeviceName() {
  const agent = navigator.userAgent;
  const device = /iPad/.test(agent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    ? 'iPad' : /iPhone/.test(agent) ? 'iPhone' : /Android/.test(agent) ? '安卓设备' : '电脑';
  return device + '-' + crypto.randomUUID().slice(0, 4);
}

export function draftSyncUI({ flush, reset, refresh }) {
  const status = document.getElementById('sync-status');
  const details = document.getElementById('sync-details');
  let settings = { enabled: false, initialized: false, pending: 0 };
  let client, running, timer, lastSync, reconnecting = false;

  function display(message) {
    details.hidden = !message;
    if (status.textContent !== message) status.textContent = message;
  }
  function describe() {
    if (!settings.initialized) return '';
    if (!settings.enabled) return '同步已暂停';
    if (!navigator.onLine) return settings.pending ? '待联网同步' : '离线';
    if (!client) return '同步需要授权';
    if (settings.pending) return '待同步';
    return lastSync ? '已同步 · ' + lastSync : '等待同步';
  }
  async function perform() {
    if (!client || !settings.enabled || !navigator.onLine || reconnecting) {
      display(describe());
      return;
    }
    if (running) return running;
    const work = async () => {
      settings = await getDraftSyncSettings();
      if (!settings.enabled) {
        client = null; display(describe());
        return;
      }
      display('正在同步…');
      await flush();
      const result = await syncDrafts(client);
      settings = await getDraftSyncSettings();
      await refresh(result);
      if (result.conflicts.length) notify('其他设备也改动了草稿，请在草稿箱核对保留的版本。');
      lastSync = shortTime();
      status.removeAttribute('title');
      display(describe());
    };
    running = work().catch(error => {
      if (error.status === 401) {
        client = null;
        try { localStorage.removeItem(credentialKey); } catch {}
        display('授权已失效 · 请重新授权');
      } else display(navigator.onLine ? '同步失败 · 点草稿同步重试' : '待联网同步');
      status.title = error.message;
      throw error;
    }).finally(() => { running = null; });
    return running;
  }
  function background() {
    if (document.hidden || reconnecting) return;
    const sheet = document.getElementById('sheet');
    if (sheet.open && !document.getElementById('sync-now')) return;
    perform().catch(() => {});
  }
  function edited() {
    if (!settings.initialized) return;
    settings.pending = Math.max(1, settings.pending);
    display(describe());
    clearTimeout(timer);
    if (settings.enabled && client) timer = setTimeout(background, 5000);
  }
  async function initialize() {
    settings = await getDraftSyncSettings();
    if (settings.enabled) {
      let token;
      try { token = localStorage.getItem(credentialKey); } catch {}
      if (token) client = createDraftRemote({ token });
    }
    display(describe());
    window.addEventListener('online', background);
    window.addEventListener('storage', event => {
      if (event.key === credentialKey && !event.newValue) {
        client = null; clearTimeout(timer);
        getDraftSyncSettings().then(value => { settings = value; display(describe()); });
      }
    });
    window.addEventListener('offline', () => display(describe()));
    window.addEventListener('focus', background);
    document.addEventListener('visibilitychange', background);
    setInterval(background, 30_000);
    background();
  }
  function dialog() {
    const panel = open('草稿同步');
    panel.append(node('p','草稿的正文、图片和录像直接保存在 Gudu-Z/gudu.blog 的公开分支 writer-drafts。发表文章时，再单独提交文章 PR。'));
    if (status.title) panel.append(node('p',status.title));
    if (settings.enabled && client) {
      panel.append(node('p','此设备：' + settings.deviceName));
      const sync = action('立即同步', async () => {
        if (!navigator.onLine) throw Error('请在联网后重试。');
        await perform();
        notify('已核对云端草稿。');
        return true;
      }, true);
      sync.id = 'sync-now';
      const stop = action('暂停同步并忘记令牌', async () => {
        if (running) await running.catch(() => {});
        clearTimeout(timer);
        try { localStorage.removeItem(credentialKey); } catch {}
        await pauseDraftSync();
        client = null;
        settings = await getDraftSyncSettings();
        display(describe());
        return true;
      });
      stop.id = 'sync-disconnect';
      panel.append(sync, stop);
      return;
    }
    if (!settings.initialized) panel.append(node('p','首次启用会清空这台设备上已有的测试草稿及附件，再读取云端草稿。有要保留的内容，请先导出草稿包。'));
    const name = input('设备名称（用于标记冲突副本）', settings.deviceName || defaultDeviceName());
    name.control.id = 'sync-device'; name.control.maxLength = 40;
    const token = input('GitHub 细粒度令牌', '', 'password');
    token.control.id = 'sync-token'; token.control.autocomplete = 'off'; token.control.spellcheck = false;
    const help = node('a','在 GitHub 创建草稿同步令牌');
    help.href = 'https://github.com/settings/personal-access-tokens/new?name=Gudu+Drafts&contents=write';
    help.target = '_blank'; help.rel = 'noopener noreferrer';
    const remember = input('在这台设备上记住授权', false, 'checkbox');
    remember.control.id = 'sync-remember';
    const connect = action(settings.initialized ? '恢复同步' : '启用草稿同步', async () => {
      const label = name.control.value.trim(), secret = token.control.value.trim();
      if (!label || !secret) throw Error('请填写设备名称和令牌。');
      if (!navigator.onLine) throw Error('请联网后再授权。');
      reconnecting = true;
      try {
        const next = createDraftRemote({token:secret});
        await next.authorize();
        await next.readIndex();
        await flush();
        const first = !(await getDraftSyncSettings()).initialized;
        await enableDraftSync(label);
        settings = await getDraftSyncSettings();
        client = next;
        token.control.value = '';
        if (first) await reset();
        try {
          if (remember.control.checked) localStorage.setItem(credentialKey,secret);
          else localStorage.removeItem(credentialKey);
        } catch { notify('浏览器无法保存授权，本次打开期间仍可同步。'); }
      } finally { reconnecting = false; }
      try { await perform(); }
      catch (error) { notify('授权已完成，草稿同步暂未完成：' + error.message); }
      return true;
    }, true);
    connect.id = 'sync-connect';
    panel.append(name.field, token.field, help, node('p','只选 gudu.blog 仓库，授予 Contents 读写权限。勾选记住授权后，此浏览器会保存令牌，下次打开可自动同步。'), remember.field, connect);
  }
  document.getElementById('draft-sync').onclick = dialog;
  details.onclick = dialog;
  return { initialize, edited, get client() { return client; }, get settings() { return settings; } };
}
