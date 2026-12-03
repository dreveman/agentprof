// SPDX-License-Identifier: Apache-2.0

// Minimal, deterministic POSIX TAR packing for bundled multi-recording
// examples: one archive file whose members are separate .pftrace
// recordings loaded through one buffer. Headers carry only the
// fields TraceProcessor's TAR importer needs — name, size, type flag,
// and the ustar magic — plus a correct checksum, with mode 0644, zero
// uid/gid/mtime, so packing the same members always yields the same
// bytes. This mirrors the layout Perfetto's own TraceMultipleFilesStream
// emits for multi-file loads. Member names must be short enough for the
// 100-byte name field and unique within the archive.

export interface TarMember {
  readonly name: string;
  readonly bytes: Uint8Array;
}

function writeOctal(view: DataView, offset: number, length: number, value: number): void {
  const digits = value.toString(8);
  const field = digits.padStart(length - 1, '0') + '\0';
  for (let i = 0; i < field.length; i++) view.setUint8(offset + i, field.charCodeAt(i));
}

function writeString(view: DataView, offset: number, length: number, value: string): void {
  const bytes = new TextEncoder().encode(value);
  if (bytes.length > length) throw new Error(`TAR member name too long: ${value}`);
  for (let i = 0; i < bytes.length; i++) view.setUint8(offset + i, bytes[i]);
}

export function packTar(members: ReadonlyArray<TarMember>): Uint8Array {
  const seen = new Set<string>();
  const chunks: Uint8Array[] = [];
  for (const member of members) {
    if (seen.has(member.name)) throw new Error(`Duplicate TAR member name: ${member.name}`);
    seen.add(member.name);
    const header = new Uint8Array(512);
    const view = new DataView(header.buffer);
    writeString(view, 0, 100, member.name);
    writeOctal(view, 100, 8, 0o644);
    writeOctal(view, 108, 8, 0);
    writeOctal(view, 116, 8, 0);
    writeOctal(view, 124, 12, member.bytes.length);
    writeOctal(view, 136, 12, 0);
    // Checksum field: spaces while summing, then 6 octal digits, NUL, space.
    for (let i = 148; i < 156; i++) view.setUint8(i, 32);
    header[156] = 48; // type flag '0' (regular file)
    writeString(view, 257, 6, 'ustar');
    header[263] = 48;
    header[264] = 48;
    let sum = 0;
    for (const byte of header) sum += byte;
    const checksum = sum.toString(8).padStart(6, '0');
    for (let i = 0; i < checksum.length; i++) view.setUint8(148 + i, checksum.charCodeAt(i));
    view.setUint8(154, 0);
    view.setUint8(155, 32);
    chunks.push(header, member.bytes);
    const padding = (512 - (member.bytes.length % 512)) % 512;
    if (padding > 0) chunks.push(new Uint8Array(padding));
  }
  chunks.push(new Uint8Array(1024));
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function isTarArchive(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 265 &&
    bytes[257] === 117 && // 'u'
    bytes[258] === 115 && // 's'
    bytes[259] === 116 && // 't'
    bytes[260] === 97 && // 'a'
    bytes[261] === 114 // 'r'
  );
}

function readString(bytes: Uint8Array, offset: number, length: number): string {
  let end = offset;
  while (end < offset + length && bytes[end] !== 0) end++;
  return new TextDecoder().decode(bytes.subarray(offset, end));
}

function readOctal(bytes: Uint8Array, offset: number, length: number): number {
  const text = readString(bytes, offset, length).trim();
  if (text === '') return 0;
  const value = Number.parseInt(text, 8);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid TAR size field');
  return value;
}

export function unpackTar(bytes: Uint8Array): TarMember[] {
  if (!isTarArchive(bytes)) throw new Error('Not a TAR archive');
  const members: TarMember[] = [];
  let offset = 0;
  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = readString(header, 0, 100);
    const size = readOctal(header, 124, 12);
    const typeFlag = header[156];
    if (typeFlag !== 48 && typeFlag !== 0) {
      throw new Error(`Unsupported TAR member type for ${name}`);
    }
    const start = offset + 512;
    const end = start + size;
    if (end > bytes.length) throw new Error(`Truncated TAR member: ${name}`);
    members.push({name, bytes: bytes.slice(start, end)});
    offset = start + Math.ceil(size / 512) * 512;
  }
  return members;
}
