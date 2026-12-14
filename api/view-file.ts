import type { VercelRequest, VercelResponse } from '@vercel/node';

import { createClient } from '@supabase/supabase-js';
import {
  decodeStoragePathOnce,
  getFileAccessTokenParam,
  isPublicViewBucket,
  isSafeStoragePath,
  resolveViewer,
  viewFileCacheControl,
  viewFileCorsHeaders,
} from './_lib/viewFileAuth.js';
import { authorizeViewFileAccess, issueUserFileAccessToken } from './_lib/onboardingDocumentAccess.js';

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || '';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

function firstQueryValue(v: string | string[] | undefined): string {
  return Array.isArray(v) ? v[0] || '' : v || '';
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const cors = viewFileCorsHeaders(req.headers.origin as string | undefined);
  for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);
  // The in-app document viewer shows PDFs in an <iframe>: allow framing by this app only
  // (vercel.json exempts this route from the site-wide X-Frame-Options: DENY).
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self' https://localhost capacitor://localhost");

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD, OPTIONS');
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  try {
    // GET /api/file-token (rewritten to ?action=token): short-lived file access token for ?ft=.
    if (firstQueryValue(req.query.action as any) === 'token') {
      res.setHeader('Cache-Control', 'no-store');
      if (req.method !== 'GET') return res.status(405).json({ error: 'Method Not Allowed' });
      const result = await issueUserFileAccessToken(supabase, req.headers as any);
      return res.status(result.status).json(result.body);
    }

    const pathSegments = req.query.path;
    let filePath = '';
    
    if (!pathSegments || (Array.isArray(pathSegments) && pathSegments.length === 0)) {
       const url = req.url || '';
       const match = url.match(/\/api\/view-file\/(.*)/);
       if (!match || !match[1]) return res.status(400).json({ error: 'No file path provided' });
       filePath = match[1].split('?')[0];
    } else {
       filePath = Array.isArray(pathSegments) ? pathSegments.join('/') : pathSegments;
    }

    // Decode once; the same string is validated, authorized and downloaded.
    const decodedFullPath = decodeStoragePathOnce(filePath);
    // [SECURITY FIX C3] Path traversal protection
    if (decodedFullPath === null || !isSafeStoragePath(decodedFullPath)) {
      return res.status(400).json({ error: 'Invalid file path' });
    }

    const parts = decodedFullPath.split('/');
    const bucket = parts[0];
    const storagePath = parts.slice(1).join('/');

    if (!bucket || !storagePath) return res.status(400).json({ error: 'Invalid file path format' });

    const restricted = !isPublicViewBucket(bucket);
    let viewer: Awaited<ReturnType<typeof resolveViewer>> = null;
    if (restricted) {
      viewer = await resolveViewer(supabase, { headers: req.headers as any, query: req.query as any });
      if (!viewer) {
        res.setHeader('Cache-Control', 'no-store');
        if (getFileAccessTokenParam(req.query as any)) {
          return res.status(401).json({ error: 'File access token is invalid or expired', code: 'token_expired' });
        }
        return res.status(401).json({ error: 'Authentication required to access restricted files', code: 'auth_required' });
      }
      const access = await authorizeViewFileAccess(supabase, viewer, bucket, storagePath);
      if (!access.allowed) {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(access.status).json({ error: 'You do not have access to this file', code: access.reason });
      }
    }

    // Step 1: Try direct match
    let { data, error } = await supabase.storage.from(bucket).download(storagePath);
    let servedPath = storagePath;

    // Step 2: Smart Fallback for case-sensitivity
    if (error && (error.message.includes('not found') || error.message.includes('Invalid key'))) {
      const pathParts = storagePath.split('/');
      const filename = pathParts.pop();
      const parentFolder = pathParts.join('/');

      if (filename) {
        const { data: files } = await supabase.storage.from(bucket).list(parentFolder || undefined);
        const matchingFile = files?.find(f => f.name.toLowerCase() === filename.toLowerCase());
        if (matchingFile) {
          const fallbackPath = parentFolder ? `${parentFolder}/${matchingFile.name}` : matchingFile.name;
          // The fallback is a different object key: authorize it too.
          const fallbackAccess = restricted && viewer && fallbackPath !== storagePath
            ? await authorizeViewFileAccess(supabase, viewer, bucket, fallbackPath)
            : { allowed: true };
          if (fallbackAccess.allowed) {
            const fallbackResult = await supabase.storage.from(bucket).download(fallbackPath);
            data = fallbackResult.data;
            error = fallbackResult.error;
            servedPath = fallbackPath;
          }
        }
      }
    }

    if (error || !data) {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(404).json({ error: error?.message || 'File not found' });
    }

    const buffer = await data.arrayBuffer();
    const filename = (servedPath.split('/').pop() || 'document').replace(/["\r\n]/g, '_');
    const contentType = data.type || getMimeType(filename);


    // Set headers for inline viewing (not forced download)
    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    // Restricted files: browser-only cache (`private`), never the CDN / shared caches.
    res.setHeader('Cache-Control', viewFileCacheControl(bucket));
    if (restricted) res.setHeader('Vary', 'Origin, Cookie, Authorization');
    res.setHeader('Content-Length', String(buffer.byteLength));

    if (req.method === 'HEAD') return res.status(200).end();
    return res.send(Buffer.from(buffer));
  } catch (error: any) {
    console.error('[view-file] Proxy error:', error);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(500).json({ error: 'Failed to fetch file' });
  }
}

// MIME type lookup by extension
const MIME_TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

function getMimeType(filename: string): string {
  const ext = '.' + filename.split('.').pop()?.toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}
