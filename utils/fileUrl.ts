import { useSyncExternalStore } from 'react';
import { UploadedFile } from '../types';
import { Capacitor } from '@capacitor/core';
import { getApiUrl } from './apiClient';
import {
  getFileAccessToken,
  getFileAccessTokenVersion,
  subscribeFileAccessToken,
  ensureFileAccessToken,
} from './fileAccessToken';

/**
 * Utility functions for professional file URL handling.
 * Converts raw Supabase storage URLs to proxy URLs served through our own domain.
 *
 * Private buckets (PRIVATE_PROXY_BUCKETS, see docs/private-documents/DESIGN.md §6) are
 * ALWAYS served through `/api/view-file/<bucket>/<path>?ft=<file access token>` — on web,
 * in dev and on native (absolute URL via getApiUrl). What gets stored in the DB / JSON is
 * the token-free canonical URL (`toCanonicalStorageUrl`), never a tokenized one.
 *
 * For other buckets the legacy behaviour is kept: on native/dev the raw Supabase public URL
 * is used directly; public buckets are not proxied on web.
 */

const PROJECT_URL = (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_SUPABASE_URL) || (typeof process !== 'undefined' && process.env?.VITE_SUPABASE_URL) || 'https://fmyafuhxlorbafbacywa.supabase.co';
const STORAGE_ENDPOINT = '/storage/v1/object/public';
// Prefix without trailing slash for more flexible matching
const SUPABASE_STORAGE_PREFIX = `${PROJECT_URL.replace(/\/$/, '')}${STORAGE_ENDPOINT}`;

/** Buckets whose objects must always be read through the authenticated proxy with a file token. */
export const PRIVATE_PROXY_BUCKETS = ['onboarding-documents'];

/**
 * Upload classification (DESIGN §5): new uploads go to `${uid}/${purpose}/…` so the
 * view-file proxy can authorize them by path.
 */
export type UploadPurpose = 'identity' | 'leave' | 'ops';

/** Default bucket for bare storage paths found on UploadedFile-like objects. */
const DEFAULT_PRIVATE_BUCKET = 'onboarding-documents';

export type StorageFileLike = {
  url?: string | null;
  preview?: string | null;
  path?: string | null;
  [key: string]: any;
};

const isPrivateBucket = (bucket: string) => PRIVATE_PROXY_BUCKETS.includes(bucket);

const safeDecode = (s: string): string => {
  try { return decodeURIComponent(s); } catch { return s; }
};

const isNativeRuntime = (): boolean =>
  Capacitor.isNativePlatform() ||
  (typeof navigator !== 'undefined' && navigator.userAgent.includes('ParadigmApp'));

const isDevRuntime = (): boolean =>
  Boolean((import.meta.env as any)?.DEV) ||
  (typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'));

/**
 * Parses a storage reference into { bucket, path } (path decoded, bucket-relative).
 * Recognises:
 *  - `<any host>/storage/v1/object/{public|sign|authenticated}/<bucket>/<path>[?query]`
 *  - `[<origin>]/api/view-file/<bucket>/<path>[?ft=…]`
 *  - `<private bucket>/<path>` (bare path prefixed with a private bucket name)
 * Returns null for anything else (plain text, blob:/data: URLs, other hosts).
 */
export function parseStorageReference(input: string): { bucket: string; path: string } | null {
  if (!input || typeof input !== 'string') return null;
  if (input.startsWith('blob:') || input.startsWith('data:')) return null;

  const clean = input.trim().replace(/([^:]\/)\/+/g, '$1');
  const stripQuery = (s: string) => s.split('#')[0].split('?')[0];

  const splitBucketPath = (rest: string) => {
    const withoutQuery = stripQuery(rest).replace(/^\/+/, '');
    const slash = withoutQuery.indexOf('/');
    if (slash <= 0) return null;
    const bucket = safeDecode(withoutQuery.slice(0, slash));
    const path = withoutQuery.slice(slash + 1).split('/').map(safeDecode).join('/');
    if (!bucket || !path) return null;
    return { bucket, path };
  };

  const storageMatch = clean.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/(.+)$/);
  if (storageMatch && /^https?:\/\//.test(clean)) {
    return splitBucketPath(storageMatch[1]);
  }

  const proxyIdx = clean.indexOf('/api/view-file/');
  if (proxyIdx === 0 || (proxyIdx > 0 && /^https?:\/\//.test(clean))) {
    return splitBucketPath(clean.slice(proxyIdx + '/api/view-file/'.length));
  }

  // Bare "<private bucket>/<path>" reference
  if (!/^[a-z]+:/i.test(clean) && !clean.startsWith('/')) {
    const firstSlash = clean.indexOf('/');
    if (firstSlash > 0 && isPrivateBucket(clean.slice(0, firstSlash))) {
      return splitBucketPath(clean);
    }
  }
  return null;
}

const encodeProxyPath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** Mirrors supabase-js getPublicUrl encoding (encodeURI) plus `?`/`#`, which encodeURI leaves alone. */
const encodeCanonicalPath = (path: string) => encodeURI(path).replace(/\?/g, '%3F').replace(/#/g, '%23');

/** Builds the token-free Supabase public-format URL for a bucket object. */
export function buildCanonicalStorageUrl(bucket: string, path: string): string {
  return `${SUPABASE_STORAGE_PREFIX}/${encodeURIComponent(bucket)}/${encodeCanonicalPath(path.replace(/^\/+/, ''))}`;
}

/**
 * Builds the authenticated proxy URL (with the current file access token) for a private
 * bucket object. Absolute on native, relative on web. Sync.
 */
export function buildPrivateProxyUrl(bucket: string, path: string): string {
  const base = getApiUrl(`/api/view-file/${encodeURIComponent(bucket)}/${encodeProxyPath(path.replace(/^\/+/, ''))}`);
  const token = getFileAccessToken();
  return token ? `${base}?ft=${encodeURIComponent(token)}` : base;
}

/** Proxy URL for a bare bucket-relative path (defaults to the onboarding-documents bucket). */
export function getProxyUrlForPath(path: string, bucket: string = DEFAULT_PRIVATE_BUCKET): string {
  if (!path) return path;
  if (/^https?:\/\//.test(path) || path.startsWith('/api/view-file/')) return getProxyUrl(path);
  if (isPrivateBucket(bucket)) return buildPrivateProxyUrl(bucket, path);
  return getProxyUrl(buildCanonicalStorageUrl(bucket, path));
}

/** Resolves an UploadedFile-like object to the storage reference / URL it points to. */
const resolveFileLike = (file: StorageFileLike): string | null => {
  const candidates = [file.url, file.preview].filter((v): v is string => typeof v === 'string' && !!v);
  // Prefer an in-memory preview (blob:/data:) — the file has not been uploaded or is being edited.
  const local = candidates.find(v => v.startsWith('blob:') || v.startsWith('data:'));
  if (local) return local;
  const path = typeof file.path === 'string' ? file.path : '';
  if (path) {
    if (/^https?:\/\//.test(path) || path.startsWith('/api/view-file/')) return path;
    if (path.startsWith('avatars/')) return buildCanonicalStorageUrl('avatars', path.slice('avatars/'.length));
    const asRef = parseStorageReference(path);
    if (asRef) return buildCanonicalStorageUrl(asRef.bucket, asRef.path);
    return buildCanonicalStorageUrl(DEFAULT_PRIVATE_BUCKET, path);
  }
  return candidates[0] || null;
};

/**
 * Convert a raw Supabase storage URL (or an UploadedFile-like object) to the URL to display.
 *
 * - Private buckets: `/api/view-file/<bucket>/<path>?ft=<current token>` on every platform.
 *   Idempotent: an already-proxied URL is re-tokenized with the current token.
 * - Other buckets: legacy behaviour (raw URL on native/dev and for public buckets on web,
 *   `/api/view-file/…` otherwise).
 * - Anything else is returned as-is.
 */
export function getProxyUrl(supabaseUrl: string): string;
export function getProxyUrl(input: string | StorageFileLike | null | undefined): string | undefined;
export function getProxyUrl(input: string | StorageFileLike | null | undefined): string | undefined {
  if (input && typeof input === 'object') {
    const resolved = resolveFileLike(input);
    return resolved ? getProxyUrl(resolved) : undefined;
  }
  const supabaseUrl = input as string;
  if (!supabaseUrl || typeof supabaseUrl !== 'string') return supabaseUrl;

  // If it's a blob: or data: URL, return as-is
  if (supabaseUrl.startsWith('blob:') || supabaseUrl.startsWith('data:')) {
    return supabaseUrl;
  }

  // Private buckets: always through the authenticated proxy with a file token.
  const ref = parseStorageReference(supabaseUrl);
  if (ref && isPrivateBucket(ref.bucket)) {
    return buildPrivateProxyUrl(ref.bucket, ref.path);
  }

  // Clean the input URL - remove any double slashes after the protocol
  const sanitizedUrl = supabaseUrl.replace(/([^:]\/)\/+/g, '$1');

  // On native platforms, skip proxy — no Express server available on device.
  const isNative = isNativeRuntime();
  const isDev = isDevRuntime();

  // If incoming URL is an /api/view-file/ proxy path and we are in dev/native, convert back to direct Supabase public URL
  if (sanitizedUrl.startsWith('/api/view-file/')) {
    const relativePath = sanitizedUrl.replace(/^\/api\/view-file\//, '');
    if (isDev || isNative) {
      return `${SUPABASE_STORAGE_PREFIX}/${relativePath}`;
    }
  }

  if (sanitizedUrl.startsWith(SUPABASE_STORAGE_PREFIX)) {
    if (isNative || isDev) {
      // Return the raw public URL — the native WebView and dev server load it directly
      return sanitizedUrl;
    }

    // Extract storage path: prefix might end with or without a slash
    let storagePath = sanitizedUrl.substring(SUPABASE_STORAGE_PREFIX.length);
    if (storagePath.startsWith('/')) {
      storagePath = storagePath.substring(1);
    }

    // Public buckets should not be proxied on web because <img> tags
    // do not send the Authorization header, causing 401 errors from the proxy.
    const publicBuckets = ['avatars', 'logo', 'background', 'public', 'documents', 'company-assets'];
    const bucket = storagePath.split('/')[0];

    if (publicBuckets.includes(bucket)) {
      return sanitizedUrl;
    }

    return `/api/view-file/${storagePath}`;
  }

  return sanitizedUrl;
}

/**
 * Token-free canonical form of a storage reference — the Supabase public-format URL.
 * This is what gets STORED in DB rows / JSON. Never store a getProxyUrl() result.
 * Non-storage strings (and blob:/data: URLs) are returned unchanged.
 */
export function toCanonicalStorageUrl(input: string): string;
export function toCanonicalStorageUrl(input: string | StorageFileLike | null | undefined): string | undefined;
export function toCanonicalStorageUrl(input: string | StorageFileLike | null | undefined): string | undefined {
  if (input && typeof input === 'object') {
    const resolved = resolveFileLike(input);
    return resolved ? toCanonicalStorageUrl(resolved) : undefined;
  }
  const value = input as string;
  if (!value || typeof value !== 'string') return value;
  if (value.startsWith('blob:') || value.startsWith('data:')) return value;
  const ref = parseStorageReference(value);
  if (!ref) return value;
  // Only rewrite our own project's storage / proxy URLs; leave foreign hosts alone.
  const isOwnStorage = value.includes('/storage/v1/object/') ? value.startsWith(PROJECT_URL.replace(/\/$/, '')) || isPrivateBucket(ref.bucket) : true;
  if (!isOwnStorage) return value;
  return buildCanonicalStorageUrl(ref.bucket, ref.path);
}

/** True when the string is a tokenized/proxied or storage URL for a private bucket. */
export function isPrivateStorageReference(input: string | null | undefined): boolean {
  if (!input || typeof input !== 'string') return false;
  const ref = parseStorageReference(input);
  return !!ref && isPrivateBucket(ref.bucket);
}

/**
 * Downloads a storage file as a Blob (PDF generation, canvas, OCR, crop/rotate).
 * Private buckets go through the proxy with a file token; a 401 triggers one token
 * refresh + retry. blob:/data:/other URLs are fetched directly.
 */
export async function fetchStorageFile(input: string | StorageFileLike): Promise<Blob> {
  const resolved = typeof input === 'string' ? input : resolveFileLike(input);
  if (!resolved) throw new Error('fetchStorageFile: no file reference');

  if (resolved.startsWith('blob:') || resolved.startsWith('data:')) {
    const res = await fetch(resolved);
    return res.blob();
  }

  if (isPrivateStorageReference(resolved)) {
    if (!getFileAccessToken()) await ensureFileAccessToken();
    let res = await fetch(getProxyUrl(resolved), { credentials: 'include' });
    if (res.status === 401) {
      await ensureFileAccessToken({ force: true });
      res = await fetch(getProxyUrl(resolved), { credentials: 'include' });
    }
    if (!res.ok) throw new Error(`Failed to fetch file (${res.status})`);
    return res.blob();
  }

  const url = getProxyUrl(resolved);
  const res = await fetch(url.startsWith('/') ? getApiUrl(url) : url);
  if (!res.ok) throw new Error(`Failed to fetch file (${res.status})`);
  return res.blob();
}

/**
 * React hook: returns a number that changes whenever the file access token rotates,
 * so components that build proxy URLs at render time re-render with the new token.
 */
export function useFileAccessTokenVersion(): number {
  return useSyncExternalStore(subscribeFileAccessToken, getFileAccessTokenVersion, getFileAccessTokenVersion);
}


/**
 * Extract a clean, human-readable filename from a storage URL or path.
 * Strips any timestamp prefix (e.g., "1774615442405_Invoice.pdf" → "Invoice.pdf").
 */
export function getCleanFilename(urlOrPath: string): string {
  if (!urlOrPath) return 'Document';
  
  try {
    // Get just the filename from the URL/path
    const decoded = decodeURIComponent(urlOrPath.split('#')[0].split('?')[0]);
    const filename = decoded.split('/').pop() || 'Document';
    
    // Strip timestamp prefix pattern: "1234567890123_filename.ext"
    const timestampPattern = /^\d{10,15}_/;
    return filename.replace(timestampPattern, '');
  } catch {
    return 'Document';
  }
}

/**
 * Detect file type from name or URL.
 */
export function getFileType(urlOrPath: string): string {
  if (!urlOrPath) return 'application/octet-stream';
  // Ignore query strings (e.g. `?ft=<token>` contains dots) and fragments
  const ext = urlOrPath.split('#')[0].split('?')[0].split('.').pop()?.toLowerCase();
  
  const mimeMap: Record<string, string> = {
    'pdf': 'application/pdf',
    'png': 'image/png',
    'jpg': 'image/jpeg',
    'jpeg': 'image/jpeg',
    'webp': 'image/webp',
    'gif': 'image/gif',
    'doc': 'application/msword',
    'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'xls': 'application/vnd.ms-excel',
    'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'csv': 'text/csv',
    'txt': 'text/plain'
  };

  return mimeMap[ext || ''] || 'application/octet-stream';
}

/**
 * Construct an UploadedFile object from a storage URL.
 */
export function getUploadedFileFromUrl(url: string, defaultName: string = 'Document'): UploadedFile | null {
  if (!url) return null;
  
  // `url` stays canonical (token-free, safe to persist); `preview` is the display URL.
  const canonicalUrl = toCanonicalStorageUrl(url);
  const proxyUrl = getProxyUrl(url);
  const name = getCleanFilename(url) || defaultName;
  const type = getFileType(url);
  
  return {
    name,
    type,
    size: 0, // Size is unknown for URLs
    preview: proxyUrl,
    url: canonicalUrl
  } as UploadedFile;
}
