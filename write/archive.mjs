import { newDraft, validateDraft, validArticlePath, validAttachmentPath } from './storage.mjs';

// A stored ZIP can be opened in Files and restored without a compression
// library or a large temporary buffer. Photo and replay blobs stay as slices.
const localHeader = 0x04034b50, centralHeader = 0x02014b50, endHeader = 0x06054b50;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const table = Uint32Array.from({ length: 256 }, (_, byte) => {
  let crc = byte;
  for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc;
});

async function crc32(blob) {
  const reader = blob.stream().getReader();
  let crc = -1;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return (crc ^ -1) >>> 0;
      for (let i = 0; i < value.length; i++) crc = table[(crc ^ value[i]) & 255] ^ (crc >>> 8);
    }
  } finally { reader.releaseLock(); }
}

function baseSha(value) {
  if (value == null) return null;
  if (typeof value !== 'string' || !/^[a-f0-9]{40}$/i.test(value)) throw new Error('草稿包的仓库文件版本无效。');
  return value;
}

function header(size, signature) {
  const h = new DataView(new ArrayBuffer(size));
  h.setUint32(0, signature, true);
  return h;
}

export async function exportDraft(draft) {
  validateDraft(draft);
  const files = [], directory = [];
  const info = {
    format: 'gudu-writer', version: 1, title: draft.title || '', path: draft.path, baseSha: baseSha(draft.baseSha),
    attachments: draft.attachments.map(({ path, blob, baseSha: sha }) => ({ path, type: blob.type, baseSha: baseSha(sha) })),
  };
  const entries = [
    { path: 'draft.json', blob: new Blob([JSON.stringify(info, null, 2)]) },
    { path: draft.path || 'article.md', blob: new Blob([draft.source]) },
    ...draft.attachments,
  ];
  if (entries.length >= 65535) throw new Error('附件数量超出 ZIP 格式上限。');
  let offset = 0, centralSize = 0;
  for (const { path, blob } of entries) {
    const name = encoder.encode(path);
    if (name.length > 65535 || offset + blob.size + name.length + 30 >= 0xffffffff) throw new Error('草稿包超出 ZIP 格式上限。');
    const crc = await crc32(blob);
    const local = header(30, localHeader);
    local.setUint16(4, 20, true); // ZIP 2.0, stored, UTF-8 names
    local.setUint16(6, 0x0800, true);
    local.setUint16(12, 33, true); // 1980-01-01, the first valid DOS date
    local.setUint32(14, crc, true);
    local.setUint32(18, blob.size, true);
    local.setUint32(22, blob.size, true);
    local.setUint16(26, name.length, true);
    files.push(local, name, blob);
    const central = header(46, centralHeader);
    central.setUint16(4, 20, true);
    new Uint8Array(central.buffer, 6, 24).set(new Uint8Array(local.buffer, 4, 24));
    central.setUint32(42, offset, true);
    directory.push(central, name);
    centralSize += central.byteLength + name.length;
    offset += local.byteLength + name.length + blob.size;
  }
  if (offset + centralSize >= 0xffffffff) throw new Error('草稿包超出 ZIP 格式上限。');
  const end = header(22, endHeader);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...files, ...directory, end], { type: 'application/zip' });
}

const damaged = () => new Error('草稿包已损坏，或不是写作工具导出的 ZIP。');
async function view(blob, start, size) {
  if (start < 0 || start + size > blob.size) throw damaged();
  return new DataView(await blob.slice(start, start + size).arrayBuffer());
}

async function readEntries(file) {
  const end = await view(file, file.size - 22, 22);
  if (end.getUint32(0, true) !== endHeader || end.getUint32(4, true) !== 0 || end.getUint16(20, true) !== 0) throw damaged();
  const count = end.getUint16(10, true), dirStart = end.getUint32(16, true);
  const dirSize = end.getUint32(12, true);
  if (end.getUint16(8, true) !== count || dirStart + dirSize !== file.size - 22 || dirSize < count * 46) throw damaged();
  let cursor = dirStart;
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    const h = await view(file, cursor, 46);
    if (h.getUint32(0, true) !== centralHeader || h.getUint16(10, true) !== 0 || h.getUint16(8, true) !== 0x0800) throw damaged();
    const nameLength = h.getUint16(28, true), offset = h.getUint32(42, true), size = h.getUint32(24, true);
    const name = decoder.decode((await view(file, cursor + 46, nameLength)).buffer);
    if (entries.has(name) || h.getUint32(20, true) !== size) throw damaged();
    cursor += 46 + nameLength + h.getUint16(30, true) + h.getUint16(32, true);
    const local = await view(file, offset, 30);
    if (local.getUint32(0, true) !== localHeader || local.getUint16(26, true) !== nameLength) throw damaged();
    const localName = decoder.decode((await view(file, offset + 30, nameLength)).buffer);
    const start = offset + 30 + nameLength + local.getUint16(28, true), crc = h.getUint32(16, true);
    if (localName !== name || local.getUint32(22, true) !== size || start + size > dirStart || cursor > dirStart + dirSize) throw damaged();
    entries.set(name, { start, size, crc });
  }
  if (cursor !== dirStart + dirSize) throw damaged();
  return entries;
}

export async function importDraft(file) {
  const entries = await readEntries(file);
  async function read(path, type) {
    const entry = entries.get(path);
    if (!entry) throw damaged();
    const blob = file.slice(entry.start, entry.start + entry.size, type);
    if (await crc32(blob) !== entry.crc) throw new Error('草稿包文件校验失败：' + path);
    return blob;
  }
  const info = JSON.parse(await (await read('draft.json', 'application/json')).text());
  if (info?.format !== 'gudu-writer' || info.version !== 1 || typeof info.title !== 'string'
      || (info.path !== '' && !validArticlePath(info.path)) || !Array.isArray(info.attachments)
      || entries.size !== info.attachments.length + 2) throw damaged();
  const article = await read(info.path || 'article.md', 'text/markdown');
  const draft = newDraft(decoder.decode(await article.arrayBuffer()), info.path);
  draft.title = info.title;
  draft.baseSha = baseSha(info.baseSha);
  for (const asset of info.attachments) {
    if (!asset || !validAttachmentPath(asset.path) || typeof asset.type !== 'string') throw damaged();
    draft.attachments.push({ path: asset.path, baseSha: baseSha(asset.baseSha), blob: await read(asset.path, asset.type) });
  }
  validateDraft(draft);
  return draft;
}
