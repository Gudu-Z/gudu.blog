import { newDraft, listDrafts, getDraft, saveDraft, deleteDraft, retainRepositoryDraft, validArticlePath, validAttachmentPath } from './storage.mjs';
import { readArticle, createArticle, updateArticle } from './format.mjs';
import { exportDraft, importDraft } from './archive.mjs';
import { parseMarkdown } from './vendor/markdown.mjs';
import { prepareOffline, showPreview, cacheScene, isSceneCached } from './offline.mjs';
import { publishArticle, deleteRepositoryArticle, readArticle as readRemote, acceptRemoteVersion, GitHubConflict } from './github.mjs';
import { node, notify, open, input, choose, row, action } from './dialogs.mjs';
import { sceneIds, categories as catalog } from './resources.mjs';
import { draftSyncUI } from './draft-sync-ui.mjs';
import { cacheDraft, evictDraft } from './sync-engine.mjs';

const $ = id => document.getElementById(id);
const editor = $('body'), titleBox = $('title');
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const icons = {
  sync: 'M4 11a8 8 0 0 1 14-4l2 2m0-5v5h-5 M20 13a8 8 0 0 1-14 4l-2-2m0 5v-5h5',
  sidebar: 'M3 4h18v16H3z M9 4v16', file: 'M5 3h9l5 5v13H5z M14 3v6h5',
  branch: 'M6 7v10 M6 13q11 0 11-7 M6 3a2 2 0 1 0 .01 0 M6 17a2 2 0 1 0 .01 0 M17 2a2 2 0 1 0 .01 0',
  plus: 'M12 5v14 M5 12h14', folder: 'M3 7V5h7l2 2h9v12H3z',
  download: 'M12 3v12 M7 10l5 5 5-5 M4 16v4h16v-4',
  tune: 'M3 7h8m5 0h5M3 17h3m5 0h10 M11 4v6m-5 4v6',
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6', image: 'M3 4h18v16H3z M3 17l6-6 4 4 3-3 5 5 M15 8h1',
  cube: 'm12 2 9 5v10l-9 5-9-5V7z M3 7l9 5 9-5m-9 5v10', close: 'm5 5 14 14M19 5 5 19'
};
for (const el of document.querySelectorAll('[data-icon]')) {
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns,'svg'), path = document.createElementNS(ns,'path');
  svg.setAttribute('viewBox','0 0 24 24'); svg.setAttribute('aria-hidden','true');
  path.setAttribute('d',icons[el.dataset.icon]); svg.append(path); el.prepend(svg);
}
function run(fn) { return async event => { try { await fn(event); } catch (err) { notify(err.message); } }; }
const day = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0,10);
const time = stamp => new Date(stamp).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
const localKey = 'gudu-writer-current';
const currentId = () => { try { return localStorage.getItem(localKey); } catch { return null; } };
let draft, fields, dirty = 0, saved = 0, saving, saveTimer, previewTimer, composing = false;
let deferredSync;
let renderedList;
const cloud = draftSyncUI({ flush, reset: () => activate(fresh(), { blank: true }), refresh: refreshAfterSync });
const categories = catalog.map(c => c.name);
const narrow = matchMedia('(max-width:720px)'), drawer = matchMedia('(max-width:960px)');
// Keep the insertion tools above the iOS keyboard as Safari changes its visual viewport.
function keyboardSize() {
  const view = window.visualViewport;
  if (view && view.scale === 1) document.body.style.height = view.height + 'px';
}
window.visualViewport?.addEventListener('resize',keyboardSize);
keyboardSize();
function mode(value) {
  if (narrow.matches && value === 'split') value = 'edit';
  document.body.dataset.mode = value;
  for (const b of document.querySelectorAll('button[data-mode]')) b.setAttribute('aria-pressed',String(b.dataset.mode === value));
  if (draft && value !== 'edit') renderPreview();
}
narrow.addEventListener('change', () => mode(narrow.matches ? 'edit' : 'split'));
for (const b of document.querySelectorAll('button[data-mode]')) b.onclick = () => mode(b.dataset.mode);
function library(show) {
  document.body.classList.toggle('library-open', drawer.matches && show);
  document.body.classList.toggle('hide-library', !drawer.matches && !show);
  $('library-toggle').setAttribute('aria-expanded',String(show));
}
$('library-toggle').onclick = () => library($('library-toggle').getAttribute('aria-expanded') !== 'true');
$('scrim').onclick = () => library(false);
drawer.addEventListener('change', () => library(!drawer.matches));
library(!drawer.matches); mode(narrow.matches ? 'edit' : 'split');
function network() { $('net').textContent = navigator.onLine ? '在线' : '离线写作'; }
window.addEventListener('online',network); window.addEventListener('offline',network); network();

function fresh() {
  const item = newDraft();
  const slug = 'note-' + day() + '-' + item.id.slice(0,5);
  item.source = createArticle({title:'',slug,date:day(),category:'Minecraft',draft:false},'');
  item.path = 'content/posts/' + slug + '.md';
  return item;
}
function snapshot() {
  return {...draft, title:titleBox.value, source:updateArticle(draft.source,{title:titleBox.value},editor.value)};
}
function viewHeader() {
  $('crumb-title').textContent = titleBox.value.trim() || '未命名文章';
  $('byline').textContent = [fields.category, fields.date].filter(Boolean).join('   /   ');
  $('word-count').textContent = editor.value.replace(/\s/g,'').length.toLocaleString() + ' 字';
}
function renderPreview() {
  clearTimeout(previewTimer);
  if (!draft || document.body.dataset.mode === 'edit') return;
  const err = $('preview-error');
  try {
    const content = editor.value.trim() ? parseMarkdown(snapshot().source, draft.path).html : '';
    showPreview($('preview'), {
      html: content, title: titleBox.value || '未命名文章', attachments: draft.attachments.filter(a => a.blob),
      meta: { category: fields.category, date: fields.date, deck: fields.excerpt || fields.summary || '' },
    });
    err.hidden = true;
  } catch (e) { err.textContent = e.message; err.hidden = false; }
}
function changed() {
  dirty++; viewHeader();
  cloud.edited();
  $('saved').textContent = '正在保存…';
  clearTimeout(saveTimer); saveTimer = setTimeout(run(flush),350);
  clearTimeout(previewTimer); if (!composing) previewTimer = setTimeout(renderPreview,220);
}
async function list(entries) {
  entries ??= await listDrafts();
  const signature = JSON.stringify([draft?.id, cloud.settings.initialized, entries]);
  if (renderedList === signature) return;
  renderedList = signature;
  $('draft-count').textContent = String(entries.length);
  const nodes = entries.map(item => {
    const row = node('div',null,'draft-row');
    const b = node('button',null,'draft');
    b.setAttribute('aria-current',String(item.id === draft?.id));
    const date = new Date(item.updatedAt).toLocaleDateString('zh-CN');
    const labels = [item.removalSourceSha && '下架留稿', item.pending && '待同步', item.evicted ? '仅云端' : item.cached === false && '附件待下载', date, time(item.updatedAt)];
    b.append(node('strong',item.title || '未命名文章'),node('small',labels.filter(Boolean).join(' · ')));
    b.onclick = run(async () => {
      await flush();
      const current = draft, version = dirty;
      const next = await openStored(item.id);
      if (next && draft === current && dirty === version) await activate(next);
    });
    const label = cloud.settings.initialized ? '管理' : '删除';
    const remove = node('button',label,'draft-delete');
    remove.setAttribute('aria-label',label+'草稿「'+item.title+'」');
    remove.onclick = run(() => confirmDraftRemoval(item));
    row.append(b,remove);
    return row;
  });
  $('draft-list').replaceChildren(...nodes);
}
async function confirmDraftRemoval(item) {
  const active = item.id === draft.id;
  if (active) {
    await flush();
    if (draft.id !== item.id) throw Error('当前草稿已切换，请重新选择要删除的草稿。');
  }
  const revision = active ? draft.revision : item.revision;
  const title = active ? titleBox.value || '未命名文章' : item.title;
  if (cloud.settings.initialized) {
    const panel = open('管理草稿');
    panel.append(node('strong', title));
    if (!item.cached) panel.append(action('下载供离线', async () => {
      const next = await downloadDraft(item.id);
      if (draft.id === item.id) await activate(next);
      else await list();
      notify('正文和附件已保存到此设备。');
      return true;
    }));
    if (!item.evicted && !item.pending) panel.append(action('仅移除本机副本', async () => {
      await evictDraft(item.id, revision);
      if (draft.id === item.id) await activate(fresh(), { blank: true });
      else await list();
      return true;
    }));
    panel.append(node('p','仅移除本机副本可释放空间，之后仍可从云端下载。从所有设备删除会在同步后移除远端草稿和其他设备上的副本。Git 历史会保留。'),
      action('取消', () => true),
      action('从所有设备删除', async () => {
        await deleteDraft(item.id, revision);
        cloud.edited();
        if (draft.id === item.id) await activate(fresh(), { blank: true });
        else await list();
        notify('已在本机删除，将在同步时更新其他设备。');
        return true;
      }));
    return;
  }
  const panel = open('删除本机草稿');
  const cancel = action('取消', () => true);
  panel.append(
    node('p','确定删除「'+title+'」？这会从此设备移除这篇草稿及其本地附件。'),
    cancel,
    action('确认删除', async () => {
      try {
        await deleteDraft(item.id,revision);
      } catch (error) {
        if (error.code === 'CONFLICT') await list();
        throw error;
      }
      if (draft.id === item.id) {
        if (currentId() === item.id) {
          try { localStorage.removeItem(localKey); } catch {}
        }
        await openLastDraft();
      } else await list();
      notify('已删除本机草稿「'+title+'」。');
      return true;
    },true)
  );
  cancel.focus();
}
async function flush() {
  clearTimeout(saveTimer);
  if (saving) { await saving; return dirty !== saved ? flush() : undefined; }
  if (!draft || dirty === saved) return;
  saving = (async () => {
    while (dirty !== saved) {
      const version = dirty, item = snapshot();
      try {
        const result = await saveDraft(item);
        draft.revision = result.revision; draft.updatedAt = result.updatedAt;
        draft.title = result.title;
        saved = version;
      } catch (err) {
        $('saved').textContent = '尚未保存 · 可导出草稿包';
        if (err.code !== 'CONFLICT') throw err;
        const copy = newDraft(item.source,item.path);
        draft = {...draft,id:copy.id,revision:0,publish:null};
        notify('另一窗口已修改这篇文章。当前内容将另存为本机副本。');
      }
    }
    try { localStorage.setItem(localKey,draft.id); } catch {}
    $('saved').textContent = '已保存到此设备 · '+time(draft.updatedAt);
    cloud.edited();
    await list();
  })();
  try { await saving; } finally { saving = null; }
}
async function activate(item, { blank = false, keepDrawer = false } = {}) {
  const parsed = readArticle(item.source);
  draft = item; fields = parsed.fields;
  editor.value = parsed.body; titleBox.value = fields.title ?? '';
  dirty = item.revision || blank ? 0 : 1; saved = 0;
  if (!keepDrawer && drawer.matches) library(false);
  viewHeader(); renderPreview();
  if (dirty) await flush();
  else {
    $('saved').textContent = blank ? '输入后自动保存' : '已保存到此设备 · '+time(item.updatedAt);
    if (!blank) { try { localStorage.setItem(localKey,draft.id); } catch {} }
    await list();
  }
}
async function downloadDraft(id) {
  if (!cloud.client || !navigator.onLine) throw Error('下载草稿附件需要联网，并在「草稿同步」中授权。');
  const item = await cacheDraft(id, cloud.client);
  if (!item) throw Error('这篇草稿已被移除，请重新打开草稿箱。');
  return item;
}
async function openStored(id) {
  const item = await getDraft(id);
  if (item && item.attachments.every(a => a.blob)) return item;
  if (item && (!cloud.client || !navigator.onLine)) return item;
  try { return await downloadDraft(id); }
  catch (error) {
    if (!item) throw error;
    notify('已打开正文。附件暂未下载：' + error.message);
    return item;
  }
}
async function completeAttachments() {
  if (!draft.attachments.some(a => !a.blob)) return;
  await flush();
  const selected = draft, next = await downloadDraft(selected.id);
  if (draft !== selected || draft.revision !== next.revision || dirty !== saved) throw Error('草稿刚发生变化，请重新打开后再试。');
  draft.attachments = next.attachments;
  renderPreview();
}
async function refreshAfterSync(result) {
  const sheet = $('sheet');
  if (sheet.open && !$('sync-now') && !$('sync-connect')) {
    if (!deferredSync) {
      deferredSync = { changed: true, conflicts: [] };
      sheet.addEventListener('close', run(async () => {
        const pending = deferredSync;
        deferredSync = null;
        await refreshAfterSync(pending);
      }), { once: true });
    }
    deferredSync.conflicts.push(...result.conflicts);
    return;
  }
  const current = draft, version = dirty;
  const conflict = result.conflicts.find(entry => entry.id === current?.id);
  const id = conflict?.copyId || current?.id;
  const entries = await listDrafts();
  const selected = entries.find(entry => entry.id === id);
  if (selected && selected.id === current?.id && selected.revision === current.revision && !current.attachments.some(a => !a.blob)) {
    await list(entries);
    return;
  }
  if (current?.revision && !composing && dirty === saved && !saving) {
    let next = await getDraft(id);
    let hydrated = false;
    if (next?.attachments.some(a => !a.blob) && cloud.client && navigator.onLine) {
      try { next = await cacheDraft(id, cloud.client); hydrated = true; }
      catch (error) { notify('正文已同步，附件暂未下载：' + error.message); }
    }
    if (sheet.open && !$('sync-now') && !$('sync-connect')) return refreshAfterSync(result);
    if (draft === current && version === dirty && dirty === saved && !composing && !saving) {
      if (!next) { await activate(fresh(), { blank: true, keepDrawer: true }); return; }
      if (hydrated || next.id !== current.id || next.revision !== current.revision) {
        const start = editor.selectionStart, end = editor.selectionEnd, scroll = editor.scrollTop;
        await activate(next, { keepDrawer: true });
        if (draft === next) { editor.setSelectionRange(start,end); editor.scrollTop = scroll; }
        return;
      }
    }
  }
  await list();
}
editor.oninput = titleBox.oninput = changed;
for (const box of [editor,titleBox]) {
  box.addEventListener('compositionstart',() => { composing = true; clearTimeout(previewTimer); });
  box.addEventListener('compositionend',() => { composing = false; changed(); });
}
document.addEventListener('visibilitychange',() => { if (document.hidden) run(flush)(); });
window.addEventListener('pagehide',run(flush));
$('new').onclick = run(async () => { await flush(); await activate(fresh()); mode(narrow.matches?'edit':'split'); titleBox.focus(); });
function insert(text, selectText = '') {
  const start = editor.selectionStart, end = editor.selectionEnd;
  editor.setRangeText(text,start,end,'end');
  if (selectText) { const pos = start+text.indexOf(selectText); editor.setSelectionRange(pos,pos+selectText.length); }
  mode(document.body.dataset.mode === 'preview'?'edit':document.body.dataset.mode); editor.focus(); changed();
}
const selection = () => editor.value.slice(editor.selectionStart,editor.selectionEnd);
$('bold').onclick = () => { const s = selection() || '加粗文字'; insert('**'+s+'**',s); };
$('heading').onclick = () => { const s = selection() || '小标题'; insert('\n\n## '+s+'\n',s); };
const fence = String.fromCharCode(96).repeat(3);
$('code').onclick = () => { const s = selection() || '代码'; insert('\n\n'+fence+'\n'+s+'\n'+fence+'\n',s); };
document.addEventListener('keydown',event => {
  if (event.isComposing || !(event.ctrlKey || event.metaKey)) return;
  if (event.key.toLowerCase()==='s') { event.preventDefault(); run(flush)(); }
  if (event.key.toLowerCase()==='b' && document.activeElement===editor) { event.preventDefault(); $('bold').click(); }
});

function slugOf() { return fields.slug ?? draft.path.split('/').pop().replace(/\.(md|markdown)$/i,'').toLowerCase(); }
function details() {
  const panel = open('文章信息');
  const slug = input('文章网址',slugOf()), date = input('日期',fields.date,'date');
  const names = [...new Set([...categories,fields.category].filter(Boolean))];
  const cat = choose('分类',names.map(c=>[c,c]),fields.category);
  const sub = input('子分类',fields.subcategory), tags = input('标签（用逗号分隔）',(fields.tags ?? []).join('，'));
  const excerpt = input('文章摘要',fields.excerpt ?? fields.summary);
  const hidden = input('作为仓库草稿（合并后暂不公开）',fields.draft===true,'checkbox');
  panel.append(slug.field,row(date,cat),row(sub,tags),excerpt.field,hidden.field,action('保存文章信息',async () => {
    const id = slug.control.value.trim();
    if (!ID.test(id)) throw Error('文章网址请使用小写英文、数字和连字符。');
    if (!date.control.value) throw Error('请选择文章日期。');
    const namedPath = 'content/posts/'+id+'.md';
    if (id !== slugOf() && !draft.publish?.branch && !draft.baseSha && !draft.attachments.length && draft.path === 'content/posts/'+slugOf()+'.md') draft.path = namedPath;
    const updates = {slug:id,date:date.control.value,category:cat.control.value,subcategory:sub.control.value.trim()||undefined,
      tags:tags.control.value.split(/[,，]/).map(t=>t.trim()).filter(Boolean),excerpt:excerpt.control.value.trim()||undefined,draft:hidden.control.checked};
    draft.source = updateArticle(snapshot().source,updates,editor.value);
    fields = readArticle(draft.source).fields; changed(); await flush(); return true;
  },true));
}
$('details').onclick = run(details);
function safeName(name) { return name.normalize('NFC').replace(/[\\/<>:"|?*#%\x00-\x1f]/g,'-').replace(/^\.+/,'').trim(); }
$('picture').onclick = () => $('image-input').click();
$('image-input').onchange = run(async event => {
  const files = [...event.target.files]; event.target.value = '';
  if (!ID.test(slugOf())) throw Error('请先在文章信息中设置有效的文章网址。');
  const lines = [];
  for (const file of files) {
    const name = safeName(file.name);
    const path = 'assets/posts/'+slugOf()+'/'+crypto.randomUUID().slice(0,8)+'-'+name;
    if (!validAttachmentPath(path)) throw Error('请选择 PNG、JPEG、GIF、WebP 或 AVIF 图片。');
    lines.push({file,path,name});
  }
  draft.attachments = [...draft.attachments,...lines.map(({file,path}) => ({path,blob:file}))];
  insert('\n\n'+lines.map(({path,name})=>'!['+name.replace(/[\[\]\\]/g,'')+'](/'+path.split('/').map(encodeURIComponent).join('/')+')').join('\n\n')+'\n');
  await flush();
});

function scenes() {
  const panel = open('插入红石回放');
  const localIds = draft.attachments.filter(a=>a.path.endsWith('/scene.json')).map(a=>a.path.split('/')[2]);
  const ids = [...new Set([...sceneIds,...localIds])];
  const scene = input('场景 ID',ids[0] ?? '');
  const choices = node('datalist'); choices.id = 'scene-choices';
  for (const id of ids) choices.append(new Option(id,id));
  scene.control.setAttribute('list',choices.id);
  const bookmark = input('书签（选填）');
  const speed = input('速度',20,'number'); speed.control.step = 'any'; speed.control.min = '0';
  const unit = choose('单位',[['gt/s','游戏刻 / 秒'],['s/gt','秒 / 游戏刻'],['x','倍速'],['event/s','事件 / 秒'],['phase/s','阶段 / 秒']],'gt/s');
  const level = choose('默认粒度',[['phase','阶段'],['event','事件'],['tick','游戏刻']],'phase');
  const loop = input('循环播放',false,'checkbox'), auto = input('自动播放',false,'checkbox');
  const caption = input('图注（选填）');
  const progress = node('p',''); progress.setAttribute('role','status');
  async function cacheStatus() {
    const id = scene.control.value.trim();
    if (!ID.test(id)) { progress.textContent = ''; return; }
    const ready = await isSceneCached(id,draft.attachments.filter(a => a.blob));
    if (id === scene.control.value.trim()) progress.textContent = ready ? '此场景可离线试播。' : '完整离线试播需要先下载场景和共享材质。';
  }
  scene.control.addEventListener('change',run(cacheStatus));
  const download = action('下载供离线预览',async () => {
    await completeAttachments();
    await prepareOffline();
    await cacheScene(scene.control.value.trim(),draft.attachments,message=>{progress.textContent=message;});
    await cacheStatus(); renderPreview();
  });
  const upload = input('导入录像文件（scene.json 及配套文件）','','file');
  upload.control.multiple = true;
  upload.control.onchange = run(async () => {
    const id = scene.control.value.trim();
    if (!ID.test(id)) throw Error('先填写新场景的英文 ID。');
    const files = [...upload.control.files];
    const json = files.find(f=>f.name==='scene.json');
    if (!json) throw Error('请选择名为 scene.json 的录像文件。');
    const {validateScene} = await import('../js/mc-replay.mjs');
    const parsed = validateScene(JSON.parse(await json.text()));
    // The iOS file picker returns basenames. Rebuild referenced asset paths from the recording.
    const references = [...new Set([parsed.poster,parsed.schematic,...Object.values(parsed.bookmarks??{}).map(b=>b.poster)].filter(Boolean))];
    const assets = [{path:'assets/minecraft/'+id+'/scene.json',blob:json}];
    for (const ref of references) {
      const matches = files.filter(f=>f.name===ref.split('/').at(-1));
      if (matches.length!==1) throw Error('请同时选择场景引用的文件：'+ref);
      if (references.some(other=>other!==ref && other.split('/').at(-1)===ref.split('/').at(-1))) throw Error('配套文件存在同名文件，请先给它们使用不同文件名并更新录像引用。');
      assets.push({path:'assets/minecraft/'+id+'/'+ref,blob:matches[0]});
    }
    if (assets.some(a=>!validAttachmentPath(a.path))) throw Error('录像包含不支持的文件路径。');
    draft.attachments = [...draft.attachments.filter(a=>!a.path.startsWith('assets/minecraft/'+id+'/')),...assets];
    changed(); await flush(); progress.textContent = '录像已保存在本机。下载共享材质后可离线试播。';
  });
  panel.append(scene.field,choices,bookmark.field,row(speed,unit),level.field,row(loop,auto),caption.field,upload.field,download,progress,
    action('插入正文',() => {
      const id = scene.control.value.trim(), mark = bookmark.control.value.trim();
      if (!ID.test(id) || (mark && !ID.test(mark))) throw Error('场景和书签 ID 请使用小写英文、数字和连字符。');
      if (!(speed.control.valueAsNumber > 0) || !Number.isFinite(speed.control.valueAsNumber)) throw Error('速度需要大于零。');
      const lines = ['scene: '+id,'granularity: '+level.control.value,'speed: '+speed.control.valueAsNumber,'speed-unit: '+unit.control.value];
      if (mark) lines.push('bookmark: '+mark);
      if (loop.control.checked) lines.push('loop: true');
      if (auto.control.checked) lines.push('autoplay: true');
      if (caption.control.value.trim()) lines.push('caption: '+JSON.stringify(caption.control.value.trim()));
      insert('\n\n'+fence+'mc-scene\n'+lines.join('\n')+'\n'+fence+'\n');
      return true;
    },true));
  run(cacheStatus)();
}
$('scene').onclick = run(scenes);

$('import').onclick = () => $('file-input').click();
$('file-input').onchange = run(async event => {
  const file = event.target.files[0]; event.target.value='';
  if (!file) return;
  await flush();
  if (/\.zip$/i.test(file.name)) {
    const imported = await importDraft(file);
    await flush(); await activate(imported); return;
  }
  const path = 'content/posts/'+file.name;
  if (!validArticlePath(path)) throw Error('请选择 Markdown 文件或导出的草稿 ZIP。');
  let source = await file.text();
  if (!/^\uFEFF?---[ \t]*\r?\n/.test(source)) {
    const seed = fresh();
    source = createArticle({...readArticle(seed.source).fields,title:file.name.replace(/\.(?:md|markdown)$/i,'')},source);
  }
  await flush(); await activate(newDraft(source,path));
});
$('backup').onclick = run(async () => {
  await completeAttachments();
  const item = snapshot(), panel = open('导出草稿包');
  panel.append(node('p','包含文章源文件和本地附件，可以保存到「文件」或在另一台设备导入。'));
  const url = URL.createObjectURL(await exportDraft(item));
  const link = node('a','下载草稿包'); link.href=url; link.download=(slugOf()||'article')+'.zip';
  panel.append(link);
  $('sheet').addEventListener('close',()=>setTimeout(()=>URL.revokeObjectURL(url),2000),{once:true});
});
$('remote').onclick = run(async () => {
  await flush();
  await manageArticles();
});

async function manageArticles(selectedPath = '') {
  const panel = open('管理仓库文章');
  const manual = 'manual';
  const picker = choose('仓库文章', [['','请选择文章'],[manual,'手动输入文件名…']], '');
  picker.control.id = 'repo-article';
  const filename = input('文件名（位于 content/posts）','');
  filename.control.placeholder = '例如：测试文章.md';
  filename.field.hidden = true;
  const status = node('p','正在读取 Gudu-Z/gudu.blog 的文章列表…');
  status.setAttribute('role','status');
  function selected() {
    const path = picker.control.value === manual ? 'content/posts/' + filename.control.value.trim() : picker.control.value;
    if (!validArticlePath(path)) throw Error('请选择文章，或输入完整的 Markdown 文件名。');
    return path;
  }
  const edit = action('打开编辑', async () => {
    const path = selected();
    const same = (await listDrafts()).find(item => item.path === path && !item.removalSourceSha);
    const local = same && await openStored(same.id);
    if (local) {
      await activate(local);
      notify('已打开本机已有的草稿。');
    } else {
      const { text, sha } = await readRemote(path);
      await activate({ ...newDraft(text, path), baseSha: sha });
    }
    return true;
  }, true);
  const remove = action('删除文章', async () => {
    const path = selected();
    const { text, sha } = await readRemote(path);
    reviewRemoval(path, text, sha);
  });
  function updateSelection() {
    filename.field.hidden = picker.control.value !== manual;
    const path = filename.field.hidden ? picker.control.value : 'content/posts/' + filename.control.value.trim();
    edit.disabled = remove.disabled = !validArticlePath(path);
  }
  picker.control.onchange = filename.control.oninput = updateSelection;
  updateSelection();
  panel.append(picker.field,filename.field,status,row(edit,remove));
  try {
    const response = await fetch('https://api.github.com/repos/Gudu-Z/gudu.blog/contents/content/posts?ref=main',{credentials:'omit',cache:'no-store'});
    // An empty Git directory is absent from the tree after its last article is removed.
    if (!response.ok && response.status !== 404) throw Error('读取失败');
    const entries = response.ok ? await response.json() : [];
    const paths = entries.filter(entry => entry.type === 'file' && validArticlePath(entry.path))
      .map(entry => entry.path).sort((a,b) => a.localeCompare(b,'zh-CN'));
    for (const path of paths) picker.control.add(new Option(path.split('/').pop(),path), picker.control.options.length - 1);
    if (selectedPath && !picker.control.value) {
      picker.control.value = paths.includes(selectedPath) ? selectedPath : manual;
      filename.control.value = selectedPath.split('/').pop();
      updateSelection();
    }
    status.textContent = paths.length ? 'Gudu-Z/gudu.blog · main' : '仓库中还没有文章。';
  } catch {
    if (!picker.control.value) picker.control.value = manual;
    if (selectedPath && !filename.control.value) filename.control.value = selectedPath.split('/').pop();
    updateSelection();
    status.textContent = '暂时无法读取列表。可以输入文件名打开已有的本机草稿，或联网后重试。';
  }
}

function reviewRemoval(path, text, sha) {
  const panel = open('删除仓库文章');
  let title = path.split('/').pop();
  try {
    const value = readArticle(text).fields.title;
    if (typeof value === 'string' && value.trim()) title = value.trim();
  } catch { /* A file with broken front matter can still be identified by its path and contents. */ }
  const source = node('details');
  source.append(node('summary','核对仓库中的 Markdown'),node('pre',text));
  panel.append(node('strong',title),node('p',path + ' · 文件版本 ' + sha.slice(0,8)),
    node('p','提交前会将这个版本的 Markdown 存入本机草稿箱，标为「下架留稿」。删除 PR 合并并部署后，博客会移除这篇文章，仓库里的图片和红石录像会保留。'),source);
  const token = tokenField(panel);
  const progress = node('p','');
  progress.setAttribute('role','status');
  const submit = action('创建删除 PR',async () => {
    if (!navigator.onLine) throw Error('联网后才能创建删除 PR。');
    const credential = token.value.trim();
    if (!credential) throw Error('请先输入访问令牌。');
    token.value = '';
    progress.textContent = '正在核对仓库版本并创建删除 PR…';
    let result;
    try {
      result = await deleteRepositoryArticle({path,title,expectedSha:sha,token:credential,onVerified:async () => {
        try {
          await retainRepositoryDraft(path,sha,title,text);
          cloud.edited();
        } catch (error) {
          throw Error('无法将仓库原文存入本机草稿箱，已停止提交：' + error.message);
        }
        await list();
      }});
    } finally { progress.textContent = ''; }
    const done = open('删除文章 PR');
    const link = node('a','查看 PR #' + result.prNumber);
    link.href = result.prUrl; link.target = '_blank'; link.rel = 'noopener noreferrer';
    done.append(link,node('p','仓库原文已存入本机草稿箱，标为「下架留稿」。可在 GitHub 审阅删除内容和构建结果。'));
  },true);
  const back = action('返回', async () => { await manageArticles(path); });
  panel.append(row(back,submit),progress);
  back.focus();
}

function conflicts(error, state) {
  const panel = open('远端文件已更改');
  const choices = [];
  for (const entry of error.conflicts) {
    panel.append(node('strong',entry.path),node('p',entry.source==='main'?'main 分支有新版本。':'文章 PR 分支有新版本。'));
    if (entry.remoteText != null) {
      for (const [label,text] of [['仓库版本',entry.remoteText],['本机版本',snapshot().source]]) {
        const detail = node('details'); detail.append(node('summary',label),node('pre',text)); panel.append(detail);
      }
    }
    const select = choose('这项改动',[['','请选择'],['local','使用本机版本'],...(entry.remote ? [['remote','采用仓库版本']] : [])],'');
    choices.push([entry,select.control]); panel.append(select.field);
  }
  panel.append(action('保存选择并返回提交',async () => {
    if (choices.some(([,c])=>!c.value)) throw Error('请逐项选择要保留的版本。');
    for (const [entry,choice] of choices) {
      if (choice.value==='remote') {
        if (entry.path===draft.path && typeof entry.remoteText==='string') {
          const parsed=readArticle(entry.remoteText);
          draft.source=entry.remoteText; fields=parsed.fields; editor.value=parsed.body; titleBox.value=fields.title??'';
        } else draft.attachments = draft.attachments.filter(a=>a.path!==entry.path);
      }
      state = acceptRemoteVersion(state,entry,choice.value==='remote');
    }
    draft.publish=state; changed(); await flush(); review();
  },true));
}
function tokenField(panel) {
  const token=input('GitHub 细粒度令牌','','password'); token.control.autocomplete='off'; token.control.spellcheck=false;
  const help = node('a','在 GitHub 设置此仓库的令牌');
  help.href='https://github.com/settings/personal-access-tokens/new?name=Gudu+Writer&contents=write&pull_requests=write';
  help.target='_blank'; help.rel='noopener noreferrer';
  panel.append(token.field,help,node('p','选择仓库 gudu.blog，授予 Contents 和 Pull requests 读写权限。令牌仅用于本次提交。'));
  return token.control;
}
function review() {
  const item = snapshot(), parsed = parseMarkdown(item.source,item.path), meta=parsed.attributes;
  const slug = slugOf();
  if (!meta.title?.trim() || !ID.test(slug)) throw Error('请填写文章标题，并在文章信息中设置有效的网址。');
  if (typeof meta.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(meta.date)
    || !Number.isFinite(Date.parse(meta.date)) || new Date(meta.date).toISOString().slice(0,10)!==meta.date) throw Error('请在文章信息中填写有效日期。');
  if (typeof meta.category !== 'string' || !meta.category.trim()) throw Error('请填写文章分类。');
  if (!validArticlePath(item.path)) throw Error('文章路径无效。');
  const panel = open('提交文章 PR');
  panel.append(node('p','Gudu-Z/gudu.blog → main。合并 PR 后，构建好的文章会随博客发布。'));
  if (meta.draft===true) panel.append(node('p','这篇文章标记为仓库草稿，合并后不会出现在博客中。','message'));
  const files = [{path:item.path,content:item.source},...item.attachments.map(a=>({path:a.path,content:a.blob}))];
  const paths=node('ul'); files.forEach(f=>paths.append(node('li',f.path))); panel.append(paths);
  const md=node('details'); md.append(node('summary','查看待提交的 Markdown'),node('pre',item.source)); panel.append(md);
  const token = tokenField(panel);
  const status=node('p',''); status.setAttribute('role','status'); panel.append(status);
  panel.append(action(item.publish?.prNumber?'更新文章 PR':'创建文章 PR',async () => {
    if (!navigator.onLine) throw Error('当前离线，联网后可从这里提交。');
    if (!token.value.trim()) throw Error('请先输入访问令牌。');
    const credential=token.value.trim(); token.value='';
    const checkTarget = () => {
      if (draft.id !== item.id) throw Error('当前草稿已切换，请在原草稿上重新核对提交。');
    };
    await flush(); checkTarget(); status.textContent='正在核对远端版本并提交文章…';
    const state={...draft.publish,base:{[item.path]:item.baseSha??null,...Object.fromEntries(item.attachments.map(a=>[a.path,a.baseSha??null])),...draft.publish?.base}};
    try {
      const result=await publishArticle({token:credential,draftId:item.id,title:meta.title,files,state,onState:async next=>{
        checkTarget(); draft.publish=structuredClone(next); changed(); await flush(); checkTarget();
      }});
      const done=open('PR 已提交'), link=node('a','在 GitHub 查看 PR #'+result.prNumber);
      link.href=result.prUrl; link.target='_blank'; link.rel='noopener noreferrer';
      done.append(link,node('p','可在这里继续写，下一次提交会更新这篇文章的 PR。'));
    } catch (error) {
      status.textContent='';
      if (error instanceof GitHubConflict) { checkTarget(); conflicts(error,error.state); }
      else throw error;
    }
  },true));
}
$('review').onclick=run(async()=>{await completeAttachments();await flush();review();});

async function openLastDraft() {
  const entries = await listDrafts();
  const prior = entries.find(entry => entry.id === currentId() && !entry.evicted) ?? entries.find(entry => !entry.evicted);
  const item = prior && await getDraft(prior.id);
  await activate(item || fresh(), { blank: !item });
}
async function initialize() {
  try {
    await openLastDraft();
    await cloud.initialize();
    await list();
  } catch (error) {
    if (!draft) {
      draft=fresh(); fields=readArticle(draft.source).fields;
      viewHeader(); renderPreview();
    }
    $('saved').textContent='本地草稿未就绪 · 请导出备份';
    throw error;
  } finally {
    for (const region of document.querySelectorAll('.topbar, .workspace')) region.inert=false;
  }
}
run(initialize)();
prepareOffline().then(()=>{
  $('offline-state').textContent='已可离线使用'; $('offline-dot').classList.add('ready');
}).catch(error=>{ $('offline-state').textContent='离线资源未就绪'; $('offline-state').title=error.message; });
