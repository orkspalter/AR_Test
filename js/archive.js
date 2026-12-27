// ==========================================================================
// ZIP-Archiv lesen und schreiben (ohne Kompression: Texturen und GLB sind bereits komprimiert)
// ==========================================================================
const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIR = 0x06054b50;
const UTF8_FLAG = 0x0800;
const DOS_EPOCH_DATE = 0x0021; // 01.01.1980
const MAX_ZIP_BYTES = 0xffffffff; // darüber wäre ZIP64 nötig

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// fields: [Bytezahl (2 oder 4), Wert]
function packHeader(fields) {
  const view = new DataView(new ArrayBuffer(fields.reduce((sum, [size]) => sum + size, 0)));
  let offset = 0;
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(offset, value, true);
    else view.setUint32(offset, value, true);
    offset += size;
  }
  return view.buffer;
}

export function isZipFile(file) {
  return file.slice(0, 4).arrayBuffer().then(buf => (
    buf.byteLength === 4 && new DataView(buf).getUint32(0, true) === LOCAL_HEADER
  ));
}

// entries: [{ name, blob }]
export async function createZip(entries) {
  const body = [];
  const directory = [];
  let offset = 0;
  let directorySize = 0;

  for (const { name, blob } of entries) {
    const nameBytes = new TextEncoder().encode(name);
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    const shared = [
      [2, 20], [2, UTF8_FLAG], [2, 0], [2, 0], [2, DOS_EPOCH_DATE],
      [4, crc], [4, blob.size], [4, blob.size], [2, nameBytes.length], [2, 0]
    ];
    const local = packHeader([[4, LOCAL_HEADER], ...shared]);
    const central = packHeader([
      [4, CENTRAL_HEADER], [2, 20], ...shared, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]
    ]);
    body.push(local, nameBytes, blob);
    directory.push(central, nameBytes);
    offset += local.byteLength + nameBytes.length + blob.size;
    directorySize += central.byteLength + nameBytes.length;
    if (offset + directorySize > MAX_ZIP_BYTES) throw new Error('Projekt ist größer als 4 GB.');
  }

  const end = packHeader([
    [4, END_OF_CENTRAL_DIR], [2, 0], [2, 0], [2, entries.length], [2, entries.length],
    [4, directorySize], [4, offset], [2, 0]
  ]);
  return new Blob([...body, ...directory, end], { type: 'application/zip' });
}

export function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Liefert Map: Dateiname -> Blob
export async function readZip(file) {
  const tailStart = Math.max(0, file.size - 65557);
  const tail = new DataView(await file.slice(tailStart).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== END_OF_CENTRAL_DIR) end--;
  if (end < 0) throw new Error('Archiv ist unvollständig oder beschädigt.');

  const count = tail.getUint16(end + 10, true);
  const directorySize = tail.getUint32(end + 12, true);
  const directoryStart = tail.getUint32(end + 16, true);
  const dir = new DataView(await file.slice(directoryStart, directoryStart + directorySize).arrayBuffer());

  const files = new Map();
  let pos = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > dir.byteLength || dir.getUint32(pos, true) !== CENTRAL_HEADER) {
      throw new Error('Archiv ist unvollständig oder beschädigt.');
    }
    const method = dir.getUint16(pos + 10, true);
    const size = dir.getUint32(pos + 20, true);
    const nameLength = dir.getUint16(pos + 28, true);
    const localOffset = dir.getUint32(pos + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(dir.buffer, pos + 46, nameLength));
    pos += 46 + nameLength + dir.getUint16(pos + 30, true) + dir.getUint16(pos + 32, true);

    const local = new DataView(await file.slice(localOffset, localOffset + 30).arrayBuffer());
    if (local.byteLength < 30) throw new Error('Archiv ist unvollständig oder beschädigt.');
    const start = localOffset + 30 + local.getUint16(26, true) + local.getUint16(28, true);
    const data = file.slice(start, start + size);
    if (data.size !== size) throw new Error('Archiv ist unvollständig oder beschädigt.');

    if (method === 0) files.set(name, data);
    else if (method === 8) {
      // Von Hand neu gepackte Archive sind meist komprimiert
      files.set(name, await new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob());
    } else throw new Error(`Komprimierung von „${name}“ wird nicht unterstützt.`);
  }
  return files;
}
