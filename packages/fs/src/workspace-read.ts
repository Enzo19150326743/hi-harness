import { constants } from 'node:fs';
import { access, lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';

export class WorkspaceReadError extends Error {
  constructor(readonly code: 'invalid_path' | 'not_found' | 'too_large' | 'invalid_utf8') {
    super(code);
  }
}

/** Resolve the configured workspace directory for comparison with an absolute file reference. */
export async function canonicalWorkspaceRoot(root: string): Promise<string> {
  if (!path.isAbsolute(root)) throw new WorkspaceReadError('invalid_path');
  try {
    return await realpath(root);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') throw new WorkspaceReadError('not_found');
    throw error;
  }
}

/** root is selected by the host after authorization; relativePath is untrusted input. */
export async function readWorkspaceText(root: string, relativePath: string): Promise<string> {
  const bytes = await readWorkspaceBytes(root, relativePath, 1_048_576);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new WorkspaceReadError('invalid_utf8');
  }
}

/** Resolve a regular file below an authorized root. A byte limit also requires read access. */
export async function resolveWorkspaceFile(
  root: string,
  relativePath: string,
  maxReadableBytes?: number,
): Promise<string> {
  if (
    !path.isAbsolute(root) ||
    path.isAbsolute(relativePath) ||
    relativePath.split(/[\\/]/).some((part) => !part || part === '.' || part === '..') ||
    /[\u0000-\u001f\u007f]/.test(relativePath)
  )
    throw new WorkspaceReadError('invalid_path');
  try {
    const base = await realpath(root);
    let filePath = base;
    for (const part of relativePath.split(path.sep)) {
      filePath = path.join(filePath, part);
      if ((await lstat(filePath)).isSymbolicLink()) throw new WorkspaceReadError('invalid_path');
    }
    const resolved = await realpath(filePath);
    const relative = path.relative(base, resolved);
    const stat = await lstat(resolved);
    if (
      !relative ||
      relative === '..' ||
      relative.startsWith('..' + path.sep) ||
      path.isAbsolute(relative) ||
      !stat.isFile()
    )
      throw new WorkspaceReadError('invalid_path');
    if (maxReadableBytes !== undefined) {
      if (stat.size > maxReadableBytes) throw new WorkspaceReadError('too_large');
      await access(resolved, constants.R_OK);
    }
    return resolved;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? ''))
      throw new WorkspaceReadError('not_found');
    throw error;
  }
}

/** Verify a regular file below an authorized root and return its canonical path and byte size. */
export async function statWorkspaceFile(
  root: string,
  relativePath: string,
  maxReadableBytes?: number,
): Promise<{ resolvedPath: string; sizeBytes: number }> {
  const resolved = await resolveWorkspaceFile(root, relativePath, maxReadableBytes);
  try {
    const stat = await lstat(resolved);
    if (!stat.isFile()) throw new WorkspaceReadError('invalid_path');
    return { resolvedPath: resolved, sizeBytes: stat.size };
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code === 'ENOENT' ||
      (error as NodeJS.ErrnoException).code === 'ENOTDIR'
    )
      throw new WorkspaceReadError('not_found');
    throw error;
  }
}

/** Bounded binary read returning both bytes and canonical resolved path in a single open. */
export async function readWorkspaceFileWithMeta(
  root: string,
  relativePath: string,
  limit: number,
): Promise<{ resolvedPath: string; bytes: Uint8Array }> {
  const resolved = await resolveWorkspaceFile(root, relativePath);
  try {
    const file = await open(
      resolved,
      constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile()) throw new WorkspaceReadError('invalid_path');
      if (stat.size > limit) throw new WorkspaceReadError('too_large');
      const bytes = Buffer.alloc(limit + 1);
      let length = 0;
      while (length < bytes.length) {
        const read = await file.read(bytes, length, bytes.length - length, length);
        if (!read.bytesRead) break;
        length += read.bytesRead;
      }
      if (length > limit) throw new WorkspaceReadError('too_large');
      return { resolvedPath: resolved, bytes: bytes.subarray(0, length) };
    } finally {
      await file.close();
    }
  } catch (error) {
    if (
      (error as NodeJS.ErrnoException).code === 'ENOENT' ||
      (error as NodeJS.ErrnoException).code === 'ENOTDIR'
    )
      throw new WorkspaceReadError('not_found');
    throw error;
  }
}

/** Bounded binary read for host-authorized artifact previews. */
export async function readWorkspaceBytes(
  root: string,
  relativePath: string,
  limit: number,
): Promise<Uint8Array> {
  return (await readWorkspaceFileWithMeta(root, relativePath, limit)).bytes;
}

const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;

/**
 * Resolve a local path candidate against an authorized workspace root, returning a safe relative path
 * (or null if outside root, UNC, cross-platform absolute mismatch, or traversal).
 */
export function toAuthorizedRelativePath(root: string, candidate: string): string | null {
  if (!root || !candidate || /[\u0000-\u001f\u007f]/.test(candidate)) return null;
  if (candidate.startsWith('\\\\') || candidate.startsWith('//')) return null;

  const isWinRoot = WINDOWS_DRIVE_RE.test(root);
  const isWinCandidate = WINDOWS_DRIVE_RE.test(candidate);
  if (isWinCandidate && !isWinRoot) return null;

  const normalizedRoot = path.resolve(root);
  const normalizedTarget =
    path.isAbsolute(candidate) || isWinCandidate
      ? path.resolve(candidate)
      : path.resolve(normalizedRoot, candidate);
  const rel = path.relative(normalizedRoot, normalizedTarget);

  if (
    !rel ||
    rel === '.' ||
    rel === '..' ||
    rel.startsWith('..' + path.sep) ||
    rel.startsWith('../') ||
    rel.startsWith('..\\') ||
    path.isAbsolute(rel)
  ) {
    return null;
  }
  return rel;
}

const MAX_IMAGE_DIMENSION = 8192;
const MAX_IMAGE_PIXELS = 33_554_432; // 32 megapixels

function validImageDimensions(width: number, height: number): boolean {
  return (
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    width >= 1 &&
    height >= 1 &&
    width <= MAX_IMAGE_DIMENSION &&
    height <= MAX_IMAGE_DIMENSION &&
    width * height <= MAX_IMAGE_PIXELS
  );
}

const readU16BE = (b: Uint8Array, o: number) => (b[o]! << 8) | b[o + 1]!;
const readU16LE = (b: Uint8Array, o: number) => b[o]! | (b[o + 1]! << 8);
const readU32BE = (b: Uint8Array, o: number) =>
  (((b[o]! << 24) >>> 0) | (b[o + 1]! << 16) | (b[o + 2]! << 8) | b[o + 3]!) >>> 0;
const readU32LE = (b: Uint8Array, o: number) =>
  (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | ((b[o + 3]! << 24) >>> 0)) >>> 0;

function isValidPng(bytes: Uint8Array): boolean {
  if (bytes.length < 45) return false;
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a
  )
    return false;
  let offset = 8;
  let sawIhdr = false;
  let sawIdat = false;
  let sawIend = false;
  while (offset + 12 <= bytes.length) {
    const length = readU32BE(bytes, offset);
    if (length > bytes.length - offset - 12) return false;
    const type = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!,
    );
    const dataStart = offset + 8;
    if (!sawIhdr) {
      if (type !== 'IHDR' || length !== 13) return false;
      const width = readU32BE(bytes, dataStart);
      const height = readU32BE(bytes, dataStart + 4);
      const bitDepth = bytes[dataStart + 8]!;
      const colorType = bytes[dataStart + 9]!;
      if (
        !validImageDimensions(width, height) ||
        ![1, 2, 4, 8, 16].includes(bitDepth) ||
        ![0, 2, 3, 4, 6].includes(colorType)
      )
        return false;
      sawIhdr = true;
    } else if (type === 'IDAT') {
      sawIdat = true;
    } else if (type === 'IEND') {
      if (length !== 0) return false;
      sawIend = true;
      break;
    }
    offset += 12 + length;
  }
  return sawIhdr && sawIdat && sawIend;
}

function isValidJpeg(bytes: Uint8Array): boolean {
  if (bytes.length < 32 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff)
    return false;
  let offset = 2;
  let sawSof = false;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return false;
    while (offset < bytes.length && bytes[offset] === 0xff) offset++;
    if (offset >= bytes.length) return false;
    const marker = bytes[offset++]!;
    if (marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (offset + 2 > bytes.length) return false;
    const segLen = readU16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > bytes.length) return false;
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (segLen < 7) return false;
      if (!validImageDimensions(readU16BE(bytes, offset + 5), readU16BE(bytes, offset + 3)))
        return false;
      sawSof = true;
    } else if (marker === 0xda) {
      for (let i = bytes.length - 2; i >= offset + segLen; i--) {
        if (bytes[i] === 0xff && bytes[i + 1] === 0xd9) return sawSof;
      }
      return false;
    }
    offset += segLen;
  }
  return false;
}

function isValidGif(bytes: Uint8Array): boolean {
  if (bytes.length < 20) return false;
  if (
    bytes[0] !== 0x47 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x38 ||
    (bytes[4] !== 0x37 && bytes[4] !== 0x39) ||
    bytes[5] !== 0x61
  )
    return false;
  return (
    validImageDimensions(readU16LE(bytes, 6), readU16LE(bytes, 8)) &&
    bytes[bytes.length - 1] === 0x3b
  );
}

function isValidWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 26) return false;
  if (
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  )
    return false;
  const riffSize = readU32LE(bytes, 4);
  if (riffSize < 12 || riffSize + 8 > bytes.length + 1) return false;
  const chunk = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  const chunkSize = readU32LE(bytes, 16);
  if (20 + chunkSize > bytes.length + 1) return false;
  if (chunk === 'VP8X') {
    if (chunkSize < 10 || bytes.length < 30) return false;
    const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
    const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
    return validImageDimensions(width, height);
  }
  if (chunk === 'VP8 ') {
    if (chunkSize < 10 || bytes.length < 30) return false;
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return false;
    return validImageDimensions(readU16LE(bytes, 26) & 0x3fff, readU16LE(bytes, 28) & 0x3fff);
  }
  if (chunk === 'VP8L') {
    if (chunkSize < 5 || bytes.length < 25 || bytes[20] !== 0x2f) return false;
    const bits = readU32LE(bytes, 21);
    return validImageDimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  return false;
}

/**
 * Verify real image container structure, dimensions, and pixel budget (<=8192x8192, <=32MP).
 * Allows only structurally valid PNG, JPEG, GIF, or WebP; rejects fragments, SVG, and HTML.
 */
export function sniffSafeImageMimeType(
  bytes: Uint8Array,
): 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | null {
  if (isValidPng(bytes)) return 'image/png';
  if (isValidJpeg(bytes)) return 'image/jpeg';
  if (isValidGif(bytes)) return 'image/gif';
  if (isValidWebp(bytes)) return 'image/webp';
  return null;
}
