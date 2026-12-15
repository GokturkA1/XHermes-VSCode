import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';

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

export function normalizeRelPath(raw: string): string {
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!cleaned || cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned) || cleaned.includes('\0')) {
    throw new Error(`Unsafe relative path in manifest.json: '${raw}'`);
  }
  const segments = cleaned.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new Error(`Unsafe relative path in manifest.json: '${raw}'`);
  }
  return segments.join('/');
}

async function assertInsideRoot(realRoot: string, candidatePath: string, label: string): Promise<string> {
  const realTarget = await fs.realpath(candidatePath);
  const rel = path.relative(realRoot, realTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Security block: '${label}' resolves outside bundle root directory.`);
  }
  return realTarget;
}

export async function packBundleFolderToBase64(dirPath: string): Promise<{
  manifest: Record<string, unknown>;
  base64Data: string;
  fileCount: number;
  sizeBytes: number;
}> {
  const absDir = path.resolve(dirPath);
  const dirStat = await fs.stat(absDir).catch(() => null);
  if (!dirStat || !dirStat.isDirectory()) {
    throw new Error(`Bundle folder not found: ${absDir}`);
  }
  const realRoot = await fs.realpath(absDir);

  const manifestPath = path.join(realRoot, 'manifest.json');
  const realManifest = await assertInsideRoot(realRoot, manifestPath, 'manifest.json').catch(() => {
    throw new Error(`manifest.json not found in ${absDir}`);
  });

  const manifestBuf = await fs.readFile(realManifest);
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifestBuf.toString('utf8'));
  } catch (err: unknown) {
    throw new Error(`Invalid manifest.json: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid manifest.json: root must be a JSON object.');
  }
  const manifest = parsed as Record<string, unknown>;

  if (manifest.manifest_version !== 1) {
    throw new Error(`Unsupported manifest_version: ${String(manifest.manifest_version)} (expected 1)`);
  }
  const id = String(manifest.id ?? '').trim();
  if (!ID_REGEX.test(id)) throw new Error(`Invalid manifest 'id': '${id}'`);
  if (!String(manifest.name ?? '').trim()) throw new Error("Manifest 'name' is required.");
  if (!String(manifest.version ?? '').trim()) throw new Error("Manifest 'version' is required.");
  const targetPackage = String(manifest.targetPackage ?? '').trim();
  if (targetPackage.toLowerCase() === 'android') {
    throw new Error("Security block: 'android' system package cannot be targeted.");
  }
  if (!PKG_REGEX.test(targetPackage)) {
    throw new Error(`Invalid manifest 'targetPackage': '${targetPackage}'`);
  }

  const entries: Array<{ name: string; data: Buffer }> = [{ name: 'manifest.json', data: manifestBuf }];
  const added = new Set<string>(['manifest.json']);

  const addFile = async (relRaw: string, requireElf = false) => {
    const rel = normalizeRelPath(relRaw);
    const full = path.join(realRoot, rel);
    const realFile = await assertInsideRoot(realRoot, full, rel);
    const st = await fs.stat(realFile);
    if (!st.isFile()) {
      throw new Error(`Referenced file missing from bundle folder: '${rel}'`);
    }
    const data = await fs.readFile(realFile);
    if (requireElf) {
      if (data.length < 4 || data[0] !== 0x7f || data[1] !== 0x45 || data[2] !== 0x4c || data[3] !== 0x46) {
        throw new Error(`File '${rel}' is not a valid ELF (.so) binary.`);
      }
    }
    if (!added.has(rel)) {
      added.add(rel);
      entries.push({ name: rel, data });
    }
  };

  if (manifest.scripts && typeof manifest.scripts === 'object' && !Array.isArray(manifest.scripts)) {
    const scripts = manifest.scripts as Record<string, unknown>;
    if (scripts.pre) await addFile(String(scripts.pre));
    if (scripts.post) await addFile(String(scripts.post));
  }

  if (Array.isArray(manifest.libraries)) {
    for (let idx = 0; idx < manifest.libraries.length; idx++) {
      const rawLib = manifest.libraries[idx];
      if (!rawLib || typeof rawLib !== 'object' || Array.isArray(rawLib)) {
        throw new Error(`libraries[${idx}] must be an object.`);
      }
      const lib = rawLib as Record<string, unknown>;
      if (!lib.file) throw new Error(`libraries[${idx}].file is required.`);
      const abi = String(lib.abi ?? 'any').trim().toLowerCase();
      if (!VALID_ABIS.has(abi)) throw new Error(`libraries[${idx}].abi '${abi}' is invalid.`);
      const stage = String(lib.loadStage ?? 'before_bundle').trim().toLowerCase();
      if (!VALID_STAGES.has(stage)) throw new Error(`libraries[${idx}].loadStage '${stage}' is invalid.`);
      await addFile(String(lib.file), true);
    }
  }

  if (Array.isArray(manifest.options)) {
    const seenKeys = new Set<string>();
    for (let idx = 0; idx < manifest.options.length; idx++) {
      const rawOpt = manifest.options[idx];
      if (!rawOpt || typeof rawOpt !== 'object' || Array.isArray(rawOpt)) {
        throw new Error(`options[${idx}] must be an object.`);
      }
      const opt = rawOpt as Record<string, unknown>;
      const key = String(opt.key ?? '').trim();
      if (!OPT_KEY_REGEX.test(key)) throw new Error(`options[${idx}].key '${key}' is invalid.`);
      if (seenKeys.has(key)) throw new Error(`Duplicate option key '${key}'.`);
      seenKeys.add(key);
      if (!String(opt.label ?? '').trim()) throw new Error(`options[${idx}].label is required.`);
      const type = String(opt.type ?? '').trim().toLowerCase();
      if (!VALID_OPT_TYPES.has(type)) throw new Error(`options[${idx}].type '${type}' is invalid.`);
      if (type === 'select' && (!Array.isArray(opt.choices) || opt.choices.length === 0)) {
        throw new Error(`options[${idx}] (select) requires a non-empty 'choices' array.`);
      }
    }
  }

  const zipBuffer = buildZipBuffer(entries);
  return {
    manifest,
    base64Data: zipBuffer.toString('base64'),
    fileCount: entries.length,
    sizeBytes: zipBuffer.length,
  };
}
