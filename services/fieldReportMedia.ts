/**
 * Field report attachments: photos, training documents and training videos.
 *
 * Files go to the private `field-report-media` bucket at `<userId>/<yyyy-MM-dd>/<uuid>.<ext>`
 * (see supabase/migrations/20261217130000_field_report_media.sql). The report row keeps only the
 * storage path; viewers get short-lived signed URLs. Videos and large files use Supabase's
 * resumable (TUS) endpoint so a dropped mobile connection resumes instead of restarting.
 */
import { format } from 'date-fns';
import { v4 as uuidv4 } from 'uuid';
import { supabase, supabaseUrl } from './supabase';
import type { FieldReportEvidence } from '../types';

export const FIELD_REPORT_BUCKET = 'field-report-media';

export const DOC_MIME_TYPES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];
export const VIDEO_MIME_TYPES = ['video/mp4', 'video/quicktime', 'video/webm', 'video/3gpp'];
export const DOC_ACCEPT = '.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx';
export const VIDEO_ACCEPT = 'video/mp4,video/quicktime,video/webm,video/3gpp';

export const MAX_DOC_BYTES = 20 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
const RESUMABLE_THRESHOLD = 6 * 1024 * 1024; // Supabase: standard upload up to ~6 MB, TUS above

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/3gpp': '3gp',
};

export type AttachmentKind = 'image' | 'document' | 'video';

export function kindOf(mime: string): AttachmentKind | null {
  if (mime.startsWith('image/')) return 'image';
  if (VIDEO_MIME_TYPES.includes(mime)) return 'video';
  if (DOC_MIME_TYPES.includes(mime)) return 'document';
  return null;
}

/** Returns an error message, or null when the file is acceptable. */
export function validateAttachment(file: File, expected: 'document' | 'video'): string | null {
  const kind = kindOf(file.type);
  if (kind !== expected) {
    return expected === 'video'
      ? 'Choose an MP4, MOV, WEBM or 3GP video.'
      : 'Choose a PDF, Word, PowerPoint or Excel file.';
  }
  const max = expected === 'video' ? MAX_VIDEO_BYTES : MAX_DOC_BYTES;
  if (file.size > max) return `File is too large (max ${Math.round(max / 1024 / 1024)} MB).`;
  return null;
}

function objectPath(userId: string, mime: string, name?: string): string {
  const ext = EXT_BY_MIME[mime] ?? name?.split('.').pop()?.toLowerCase() ?? 'bin';
  return `${userId}/${format(new Date(), 'yyyy-MM-dd')}/${uuidv4()}.${ext}`;
}

async function uploadResumable(
  path: string,
  file: Blob,
  mime: string,
  onProgress?: (pct: number) => void
): Promise<void> {
  const { Upload } = await import('tus-js-client');
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Not signed in');

  await new Promise<void>((resolve, reject) => {
    const upload = new Upload(file, {
      endpoint: `${supabaseUrl}/storage/v1/upload/resumable`,
      retryDelays: [0, 3000, 5000, 10000, 20000, 30000],
      headers: { authorization: `Bearer ${token}`, 'x-upsert': 'false' },
      uploadDataDuringCreation: true,
      removeFingerprintOnSuccess: true,
      metadata: { bucketName: FIELD_REPORT_BUCKET, objectName: path, contentType: mime, cacheControl: '3600' },
      chunkSize: 6 * 1024 * 1024, // Supabase requires exactly 6 MB chunks
      onError: reject,
      onProgress: (sent, total) => onProgress?.(total ? Math.round((sent / total) * 100) : 0),
      onSuccess: () => resolve(),
    });
    // Resume an interrupted upload of the same file if one exists.
    upload.findPreviousUploads().then(prev => {
      if (prev.length) upload.resumeFromPreviousUpload(prev[0]);
      upload.start();
    });
  });
}

/** Upload a picked file or captured blob and return the evidence entry to store on the report. */
export async function uploadFieldReportAttachment(opts: {
  userId: string;
  file: Blob;
  mime: string;
  name?: string;
  category: FieldReportEvidence['category'];
  onProgress?: (pct: number) => void;
}): Promise<FieldReportEvidence> {
  const kind = kindOf(opts.mime);
  if (!kind) throw new Error('Unsupported file type');
  const path = objectPath(opts.userId, opts.mime, opts.name);

  if (opts.file.size > RESUMABLE_THRESHOLD) {
    await uploadResumable(path, opts.file, opts.mime, opts.onProgress);
  } else {
    const { error } = await supabase.storage
      .from(FIELD_REPORT_BUCKET)
      .upload(path, opts.file, { contentType: opts.mime, upsert: false });
    if (error) throw new Error(error.message);
    opts.onProgress?.(100);
  }

  return {
    url: '',
    path,
    type: kind,
    mime: opts.mime,
    size: opts.file.size,
    name: opts.name,
    timestamp: new Date().toISOString(),
    category: opts.category,
  };
}

/** Photo captured by CameraCaptureModal (base64) → compressed JPEG in storage. */
export async function uploadCapturedPhoto(userId: string, base64: string, mime: string, category: FieldReportEvidence['category']) {
  const blob = await (await fetch(`data:${mime};base64,${base64}`)).blob();
  return uploadFieldReportAttachment({ userId, file: blob, mime: mime || 'image/jpeg', category });
}

/** Signed URL for a stored attachment; legacy evidence (base64 / public URL) is returned as is. */
export async function evidenceUrl(ev: Pick<FieldReportEvidence, 'url' | 'path'>, expiresIn = 3600): Promise<string> {
  if (!ev.path) return ev.url;
  const { data, error } = await supabase.storage.from(FIELD_REPORT_BUCKET).createSignedUrl(ev.path, expiresIn);
  if (error) throw new Error(error.message);
  return data.signedUrl;
}
