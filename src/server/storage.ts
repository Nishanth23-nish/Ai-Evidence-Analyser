import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { verifySha256Match } from '../shared/forensicsRules';
import {
  getSupabaseStorageBucket,
  isSupabaseConfigured,
  requireSupabaseAdmin,
} from './supabase';

export const STORAGE_ROOT = path.resolve(process.cwd(), 'storage', 'evidence');

if (!isSupabaseConfigured() && !fs.existsSync(STORAGE_ROOT)) {
  fs.mkdirSync(STORAGE_ROOT, { recursive: true });
}

export const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/ogg',
  'audio/webm',
  'audio/mp4',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/json',
]);

export function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'evidence_file';
}

export function sanitizeRelativeStorageKey(storedRelativePath: string): string {
  const cleaned = storedRelativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || cleaned.includes('\0')) {
    throw new Error('Invalid storage path boundary');
  }
  return cleaned;
}

export function resolvePrivateStoragePath(storedRelativePath: string): string {
  const cleaned = sanitizeRelativeStorageKey(storedRelativePath);
  const resolved = path.resolve(STORAGE_ROOT, cleaned);
  if (!resolved.startsWith(STORAGE_ROOT + path.sep)) {
    throw new Error('Invalid storage path boundary');
  }
  return resolved;
}

export function computeBufferSha256(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export async function savePrivateEvidenceBuffer(
  evidenceCode: string,
  version: number,
  originalFilename: string,
  buffer: Buffer,
  mimeType = 'application/octet-stream'
): Promise<{ storedPath: string; sha256Hash: string; fileSize: number }> {
  const safeName = sanitizeFilename(originalFilename);
  const uniqueName = `${evidenceCode}_v${version}_${Date.now()}_${crypto
    .randomBytes(4)
    .toString('hex')}_${safeName}`;
  const sha256Hash = computeBufferSha256(buffer);

  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    const bucket = getSupabaseStorageBucket();
    const { error } = await sb.storage.from(bucket).upload(uniqueName, buffer, {
      contentType: mimeType || 'application/octet-stream',
      upsert: false,
    });
    if (error) {
      throw new Error(`Supabase storage upload failed: ${error.message}`);
    }
    return {
      storedPath: uniqueName,
      sha256Hash,
      fileSize: buffer.byteLength,
    };
  }

  if (!fs.existsSync(STORAGE_ROOT)) {
    fs.mkdirSync(STORAGE_ROOT, { recursive: true });
  }
  const fullPath = resolvePrivateStoragePath(uniqueName);
  fs.writeFileSync(fullPath, buffer);
  return {
    storedPath: uniqueName,
    sha256Hash,
    fileSize: buffer.byteLength,
  };
}

export async function createSignedEvidenceUrl(
  storedRelativePath: string,
  expiresInSeconds = 60
): Promise<string | null> {
  if (!isSupabaseConfigured()) {
    return null;
  }
  const cleanKey = sanitizeRelativeStorageKey(storedRelativePath);
  const sb = requireSupabaseAdmin();
  const bucket = getSupabaseStorageBucket();
  const ttl = Math.max(15, Math.min(300, Math.floor(expiresInSeconds)));
  const { data, error } = await sb.storage.from(bucket).createSignedUrl(cleanKey, ttl);
  if (error || !data?.signedUrl) {
    throw new Error(
      `Evidence binary missing or signed URL creation failed (${error?.message || 'unknown error'})`
    );
  }
  return data.signedUrl;
}

export async function readAndVerifyEvidenceFile(
  storedRelativePath: string,
  expectedSha256: string
): Promise<{ buffer: Buffer; actualHash: string; integrityValid: boolean; reason: string }> {
  let buffer: Buffer;

  if (isSupabaseConfigured()) {
    const signedUrl = await createSignedEvidenceUrl(storedRelativePath, 60);
    if (!signedUrl) {
      throw new Error('Evidence binary missing from private vault storage');
    }
    const resp = await fetch(signedUrl);
    if (!resp.ok) {
      if (resp.status === 404 || resp.status === 400) {
        throw new Error('Evidence binary missing from private vault storage');
      }
      throw new Error(`Private storage fetch failed with status ${resp.status}`);
    }
    const arr = await resp.arrayBuffer();
    buffer = Buffer.from(arr);
  } else {
    const fullPath = resolvePrivateStoragePath(storedRelativePath);
    if (!fs.existsSync(fullPath)) {
      throw new Error('Evidence binary missing from private vault storage');
    }
    buffer = fs.readFileSync(fullPath);
  }

  const actualHash = computeBufferSha256(buffer);
  const check = verifySha256Match(expectedSha256, actualHash);
  return {
    buffer,
    actualHash,
    integrityValid: check.valid,
    reason: check.reason,
  };
}

export async function evidenceObjectExists(storedRelativePath: string): Promise<boolean> {
  const cleanKey = sanitizeRelativeStorageKey(storedRelativePath);
  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    const bucket = getSupabaseStorageBucket();
    const { data, error } = await sb.storage.from(bucket).list('', {
      search: cleanKey,
      limit: 50,
    });
    if (error || !data) return false;
    return data.some((item) => item.name === cleanKey);
  }
  const fullPath = resolvePrivateStoragePath(cleanKey);
  return fs.existsSync(fullPath) && fs.statSync(fullPath).size > 0;
}

export async function deletePrivateEvidenceFile(storedRelativePath: string): Promise<void> {
  try {
    const cleanKey = sanitizeRelativeStorageKey(storedRelativePath);
    if (isSupabaseConfigured()) {
      const sb = requireSupabaseAdmin();
      const bucket = getSupabaseStorageBucket();
      await sb.storage.from(bucket).remove([cleanKey]);
      return;
    }
    const fullPath = resolvePrivateStoragePath(cleanKey);
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch {
    // ignore missing or out-of-bounds paths during cleanup
  }
}
