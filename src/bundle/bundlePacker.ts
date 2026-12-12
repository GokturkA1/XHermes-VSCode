import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';

const ID_REGEX = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const OPT_KEY_REGEX = /^[a-zA-Z0-9_.-]{1,64}$/;
const PKG_REGEX = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
const VALID_ABIS = new Set(['any', 'arm64-v8a', 'armeabi-v7a', 'x86_64', 'x86']);
const VALID_STAGES = new Set(['early', 'before_bundle', 'after_bundle']);
const VALID_OPT_TYPES = new Set(['boolean', 'string', 'number', 'select']);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function buildZipBuffer(files: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name.replace(/\\/g, '/'), 'utf8');
    const uncompressed = file.data;
    const compressed = zlib.deflateRawSync(uncompressed);
    const useDeflate = compressed.length < uncompressed.length;
    const payload = useDeflate ? compressed : uncompressed;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function normalizeRelPath(raw: string): string {
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!cleaned || cleaned.startsWith('/') || cleaned.includes('..')) {
    throw new Error(`Güvensiz yol: '${raw}'`);
  }
  return cleaned;
}

export function packBundleFolderToBuffer(dirPath: string): {
  zipBuffer: Buffer;
  manifest: Record<string, any>;
  fileCount: number;
} {
  const absDir = path.resolve(dirPath);
  const manifestPath = path.join(absDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Klasörde manifest.json bulunamadı: ${absDir}`);
  }

  const manifestBuf = fs.readFileSync(manifestPath);
  const manifest = JSON.parse(manifestBuf.toString('utf8'));
  if (manifest.manifest_version !== 1) {
    throw new Error(`Desteklenmeyen manifest_version: ${manifest.manifest_version}`);
  }
  const id = String(manifest.id || '').trim();
  if (!ID_REGEX.test(id)) throw new Error(`Geçersiz manifest 'id': '${id}'`);
  if (!String(manifest.name || '').trim()) throw new Error("Manifest 'name' alanı zorunludur.");
  if (!String(manifest.version || '').trim()) throw new Error("Manifest 'version' alanı zorunludur.");
  const targetPackage = String(manifest.targetPackage || '').trim();
  if (targetPackage.toLowerCase() === 'android' || !PKG_REGEX.test(targetPackage)) {
    throw new Error(`Geçersiz targetPackage: '${targetPackage}'`);
  }

  const entries: Array<{ name: string; data: Buffer }> = [{ name: 'manifest.json', data: manifestBuf }];
  const added = new Set<string>(['manifest.json']);

  const addFile = (relRaw: string, requireElf = false) => {
    const rel = normalizeRelPath(relRaw);
    const full = path.join(absDir, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new Error(`Eksik dosya: '${rel}'`);
    }
    const data = fs.readFileSync(full);
    if (requireElf && (data.length < 4 || data[0] !== 0x7f || data[1] !== 0x45 || data[2] !== 0x4c || data[3] !== 0x46)) {
      throw new Error(`Geçersiz ELF (.so) dosyası: '${rel}'`);
    }
    if (!added.has(rel)) {
      added.add(rel);
      entries.push({ name: rel, data });
    }
  };

  if (manifest.scripts && typeof manifest.scripts === 'object') {
    if (manifest.scripts.pre) addFile(String(manifest.scripts.pre));
    if (manifest.scripts.post) addFile(String(manifest.scripts.post));
  }

  if (Array.isArray(manifest.libraries)) {
    manifest.libraries.forEach((lib: any, idx: number) => {
      if (!lib?.file) throw new Error(`libraries[${idx}].file zorunludur.`);
      const abi = String(lib.abi || 'any').trim().toLowerCase();
      if (!VALID_ABIS.has(abi)) throw new Error(`libraries[${idx}].abi geçersiz: '${abi}'`);
      const stage = String(lib.loadStage || 'before_bundle').trim().toLowerCase();
      if (!VALID_STAGES.has(stage)) throw new Error(`libraries[${idx}].loadStage geçersiz: '${stage}'`);
      addFile(String(lib.file), true);
    });
  }

  if (Array.isArray(manifest.options)) {
    const seen = new Set<string>();
    manifest.options.forEach((opt: any, idx: number) => {
      const key = String(opt?.key || '').trim();
      if (!OPT_KEY_REGEX.test(key) || seen.has(key)) throw new Error(`options[${idx}].key geçersiz veya tekrar ediyor.`);
      seen.add(key);
      if (!String(opt?.label || '').trim()) throw new Error(`options[${idx}].label zorunludur.`);
      const type = String(opt?.type || '').trim().toLowerCase();
      if (!VALID_OPT_TYPES.has(type)) throw new Error(`options[${idx}].type geçersiz: '${type}'`);
      if (type === 'select' && (!Array.isArray(opt.choices) || opt.choices.length === 0)) {
        throw new Error(`options[${idx}] (select) için choices zorunludur.`);
      }
    });
  }

  return {
    zipBuffer: buildZipBuffer(entries),
    manifest,
    fileCount: entries.length,
  };
}
