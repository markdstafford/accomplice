import { crc32, inflateRawSync } from 'node:zlib';

const invalid = () => new Error('Invalid data/lab/unit_embeddings.npz');

function members(zip: Buffer): Map<string, Buffer> {
  if (zip.length < 22) throw invalid();
  const footer = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (
    footer < 0 ||
    footer + 22 > zip.length ||
    zip.readUInt16LE(footer + 4) ||
    zip.readUInt16LE(footer + 6) ||
    zip.readUInt16LE(footer + 8) !== 2 ||
    zip.readUInt16LE(footer + 10) !== 2 ||
    footer + 22 + zip.readUInt16LE(footer + 20) !== zip.length
  )
    throw invalid();
  let at = zip.readUInt32LE(footer + 16);
  if (at + zip.readUInt32LE(footer + 12) !== footer) throw invalid();
  const files = new Map<string, Buffer>();
  for (let i = 0; i < 2; i++) {
    if (at + 46 > footer || zip.readUInt32LE(at) !== 0x02014b50)
      throw invalid();
    const method = zip.readUInt16LE(at + 10);
    const flags = zip.readUInt16LE(at + 8);
    const len = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLen = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString('ascii', at + 46, at + 46 + nameLen);
    if (
      flags & 1 ||
      !['ids.npy', 'emb.npy'].includes(name) ||
      files.has(name) ||
      size > 5_000_000 ||
      local + 30 > zip.readUInt32LE(footer + 16) ||
      zip.readUInt32LE(local) !== 0x04034b50
    )
      throw invalid();
    const offset =
      local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (offset + len > zip.readUInt32LE(footer + 16)) throw invalid();
    const payload = zip.subarray(offset, offset + len);
    let result: Buffer;
    if (method === 0) result = payload;
    else if (method === 8) {
      try {
        result = inflateRawSync(payload, { maxOutputLength: 5_000_000 });
      } catch {
        throw invalid();
      }
    } else throw invalid();
    if (result.length !== size || crc32(result) !== zip.readUInt32LE(at + 16))
      throw invalid();
    files.set(name, result);
    at += 46 + nameLen + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  if (at !== footer) throw invalid();
  return files;
}

function npy(
  file: Buffer | undefined,
  dtype: string,
  shape: string,
  length: number,
): Buffer {
  if (
    !file ||
    file.length < 12 ||
    !file
      .subarray(0, 6)
      .equals(Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]))
  )
    throw invalid();
  const major = file[6];
  if ((major !== 1 && major !== 2 && major !== 3) || file[7] !== 0)
    throw invalid();
  const offset = major === 1 ? 10 : 12;
  const start =
    offset + (major === 1 ? file.readUInt16LE(8) : file.readUInt32LE(8));
  const header = file.toString('ascii', offset, start);
  const fields =
    /^\s*\{\s*'descr':\s*'([^']+)',\s*'fortran_order':\s*False,\s*'shape':\s*\(([\d, ]+)\),?\s*\}\s*$/.exec(
      header,
    );
  if (
    !fields ||
    fields[1] !== dtype ||
    fields[2]!.replaceAll(' ', '') !== shape ||
    file.length - start !== length
  )
    throw invalid();
  return file.subarray(start);
}

export function readExperimentVectors(zip: Buffer): Map<string, Float32Array> {
  const files = members(zip);
  const ids = npy(files.get('ids.npy'), '<U33', '1104,', 1104 * 33 * 4);
  const values = npy(files.get('emb.npy'), '<f4', '1104,1024', 1104 * 1024 * 4);
  const result = new Map<string, Float32Array>();
  for (let row = 0; row < 1104; row++) {
    let id = '';
    let padding = false;
    for (let col = 0; col < 33; col++) {
      const value = ids.readUInt32LE((row * 33 + col) * 4);
      if (!value) {
        padding = true;
        continue;
      }
      if (padding || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff))
        throw invalid();
      id += String.fromCodePoint(value);
    }
    if (!id || result.has(id)) throw invalid();
    const vector = new Float32Array(1024);
    let square = 0;
    for (let col = 0; col < 1024; col++) {
      const value = values.readFloatLE((row * 1024 + col) * 4);
      if (!Number.isFinite(value)) throw invalid();
      vector[col] = value;
      square += value * value;
    }
    if (Math.abs(square - 1) > 1e-3) throw invalid();
    result.set(id, vector);
  }
  return result;
}
