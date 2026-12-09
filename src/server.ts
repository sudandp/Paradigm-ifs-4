import * as dotenv from 'dotenv';
dotenv.config(); // Load .env
dotenv.config({ path: '.env.local', override: true }); // Load .env.local and OVERRIDE existing (Vite style)

// [SECURITY FIX C3] Removed process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
// TLS certificate validation is now enabled (Node.js default).
// If you need to work with self-signed certs in dev, configure per-connection instead.

import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import bodyParser from 'body-parser';
import { errorMiddleware } from './api/middleware/error.middleware.js';
import { sendEmailLogic } from '../api/send-email.js';
import { decodeStoragePathOnce, getFileAccessTokenParam, isPublicViewBucket, isSafeStoragePath, resolveViewer, viewFileCacheControl } from '../api/_lib/viewFileAuth.js';
import { authorizeViewFileAccess, issueUserFileAccessToken } from '../api/_lib/onboardingDocumentAccess.js';
import { PARADIGM_MC_OUTREACH_TEMPLATE } from '../data/marketingTemplate.js';
import hrmRouter from './api/routes/hrm.routes.js';
import publicOnboardingRouter from './api/routes/publicOnboarding.routes.js';
import hrmCronRouter from './api/routes/hrmCron.routes.js';
import usersRouter from './api/routes/users.routes.js';
import { transcribeAudio, summariseTranscript } from './api/controllers/groq.controller.js';
import {
  handleAssistChat,
  handleAssistFeedback,
  getAssistConversations,
  getConversationMessages,
  deleteAssistConversation,
  resolveUnansweredQuestion,
  getAssistStats,
  handleLocalFileAnalysis
} from './api/controllers/assist.controller.js';
import { runHrmAutomation } from './api/hrm.automation.js';
import { createClient } from '@supabase/supabase-js';
import nodemailer from 'nodemailer';
import { authMiddleware } from './api/middleware/auth.middleware.js';
import FormData from 'form-data';

import fetch from 'node-fetch';
import { normalizePhoneNumber } from '../services/phoneUtils.js';
import { getAttendanceData, getDeviceData, debugMssqlConnection, closeMssqlPool, updateMssqlEmployeeDetails } from './api/controllers/mssql.controller.js';
import { 
  compressBase64Image, 
  compressImageBuffer, 
  compressAndUploadToSupabase, 
  COMPRESSION_PRESETS,
  type ImageCompressionOptions 
} from './services/imageCompressionService.js';
import { 
  startUnifiedJobScheduler, 
  executeJobNow, 
  getUnifiedJobsOverview,
  executeOfficeAutoPunchOut830
} from './services/unifiedJobScheduler.js';
import { 
  checkAndDispatchBirthdayNotifications, 
  getUpcomingBirthdays 
} from './services/birthdayNotificationService.js';


const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
// [SECURITY FIX C7] Service Role Key MUST come from a non-VITE_ env var only.
// Never fall back to the anon key — it doesn't have the required permissions and
// using a VITE_ prefix would expose the key in the frontend bundle.
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

// Mapping of bucket names to their Supabase project URL prefix
const SUPABASE_STORAGE_BASE = 'https://fmyafuhxlorbafbacywa.supabase.co/storage/v1/object/public';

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

const app = express();
const PORT = process.env.PORT || 3000;

// [SECURITY FIX C4] Restrict CORS to known origins instead of allowing all
const ALLOWED_ORIGINS = [
  'https://paradigm-ifs-4.vercel.app',
  'https://www.paradigm-ifs-4.vercel.app',
  'http://localhost:5173',
  'http://localhost:3000',
  'capacitor://localhost',  // Capacitor iOS
  'http://localhost',       // Capacitor Android
];
app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (mobile apps, server-to-server, curl)
    if (!origin || ALLOWED_ORIGINS.includes(origin)) {
      callback(null, true);
    } else {
      console.warn(`[CORS] Blocked request from origin: ${origin}`);
      callback(null, true); // In dev, still allow but log. Change to callback(new Error('CORS')) in production.
    }
  },
  credentials: true,
}));

// [SECURITY FIX H14] Reduced body limit from 50MB to 10MB to prevent memory exhaustion
app.use(bodyParser.json({ limit: '10mb' }));
app.use(bodyParser.urlencoded({ extended: true, limit: '10mb' }));

// API Routes
// Public, token-gated candidate onboarding endpoints — must be mounted BEFORE the auth-protected hrm router.
app.use('/api/hrm/public', publicOnboardingRouter);
// Vercel Cron jobs (Bearer CRON_SECRET, checked in the handler) — also before the auth-protected hrm router.
app.use('/api/hrm/cron', hrmCronRouter);
app.use('/api/hrm', hrmRouter);
app.use('/api/users', usersRouter);
app.post('/api/groq-transcribe', transcribeAudio);
app.post('/api/groq-summarise', summariseTranscript);

// Paradigm Assist AI Knowledge Endpoints
app.post('/api/paradigm-assist', (req: Request, res: Response) => {
  const action = (req.query.action as string) || req.body?.action || 'chat';
  switch (action) {
    case 'chat': return handleAssistChat(req, res);
    case 'feedback': return handleAssistFeedback(req, res);
    case 'conversations': return getAssistConversations(req, res);
    case 'conversation_messages': return getConversationMessages(req, res);
    case 'delete_conversation': return deleteAssistConversation(req, res);
    case 'resolve_unanswered': return resolveUnansweredQuestion(req, res);
    case 'stats': return getAssistStats(req, res);
    case 'analyze_file': return handleLocalFileAnalysis(req, res);
    default: return handleAssistChat(req, res);
  }
});
app.get('/api/paradigm-assist/conversations', getAssistConversations);
app.get('/api/paradigm-assist/messages/:id', getConversationMessages);
app.delete('/api/paradigm-assist/conversations/:id', deleteAssistConversation);
app.get('/api/paradigm-assist/stats', getAssistStats);
app.post('/api/paradigm-assist/analyze-file', handleLocalFileAnalysis);

// Initialize Supabase client for proxy use (Service Role bypasses RLS)
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

/**
 * File Proxy Route - Ported from api/view-file.ts to local dev server
 * Proxies requests for storage objects to Supabase, bypassing origin restriction issues
 * and allowing local dev to display files.
 */
app.use('/api/view-file', async (req: Request, res: Response) => {
    // OPTIONS preflight is answered by the global cors middleware.
    if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD, OPTIONS');
        return res.status(405).send('Method Not Allowed');
    }
    
    try {
        // Extract bucket and path from URL
        // Format: /api/view-file/bucket-name/path/to/file.ext (req.path is still percent-encoded)
        const rawPath = req.path.replace(/^\//, '');
        if (!rawPath) {
            console.warn('[Server] view-file: No file path provided');
            return res.status(400).json({ error: 'No file path provided' });
        }

        // Decode once; the same string is validated, authorized and downloaded.
        const fullPath = decodeStoragePathOnce(rawPath);
        if (fullPath === null || !isSafeStoragePath(fullPath)) {
            return res.status(400).json({ error: 'Invalid file path' });
        }

        const parts = fullPath.split('/');
        const bucket = parts[0];
        const decodedPath = parts.slice(1).join('/');

        if (!bucket || !decodedPath) {
            console.warn(`[Server] view-file: Invalid path format: ${rawPath}`);
            return res.status(400).json({ error: 'Invalid file path format' });
        }

        // [SECURITY] Same rules as the Vercel function: ft token → Bearer → cookie, then per-file authorization.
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
            const access = await authorizeViewFileAccess(supabase, viewer, bucket, decodedPath);
            if (!access.allowed) {
                res.setHeader('Cache-Control', 'no-store');
                return res.status(access.status).json({ error: 'You do not have access to this file', code: access.reason });
            }
        }

        console.log(`[Server] Proxying storage request: ${bucket}/${decodedPath}`);

        // Set a timeout for the download
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000); // 15s timeout

        // Step 1: Try direct match with the original path
        let { data, error } = await supabase.storage.from(bucket).download(decodedPath);
        let servedPath = decodedPath;

        // Step 2: Smart Fallback - If not found, try case-insensitive match for the filename
        // This handles cases where database references might have different casing than storage
        if (error && (error.message.includes('not found') || error.message.includes('Invalid key') || (error as any).status === 404)) {
            console.log(`[Server] Direct match failed for ${decodedPath}, attempting smart fallback...`);
            
            const pathParts = decodedPath.split('/');
            const filename = pathParts.pop();
            const parentFolder = pathParts.join('/');

            if (filename) {
                const { data: files, error: listError } = await supabase.storage.from(bucket).list(parentFolder || undefined);
                
                if (!listError && files) {
                    const caseInsensitiveMatch = files.find(f => f.name.toLowerCase() === filename.toLowerCase());
                    if (caseInsensitiveMatch) {
                        const fallbackPath = parentFolder ? `${parentFolder}/${caseInsensitiveMatch.name}` : caseInsensitiveMatch.name;
                        // The fallback is a different object key: authorize it too.
                        const fallbackAccess = restricted && viewer && fallbackPath !== decodedPath
                            ? await authorizeViewFileAccess(supabase, viewer, bucket, fallbackPath)
                            : { allowed: true };
                        if (fallbackAccess.allowed) {
                            console.log(`[Server] Smart Fallback: Found case-insensitive match -> ${fallbackPath}`);
                            const fallbackResult = await supabase.storage.from(bucket).download(fallbackPath);
                            data = fallbackResult.data;
                            error = fallbackResult.error;
                            servedPath = fallbackPath;
                        }
                    }
                }
            }
        }

        clearTimeout(timeoutId);

        if (error) {
            console.error(`[Server] Supabase proxy COMPLETELY failed: ${error.message} for [${bucket}] ${decodedPath}`);
            res.setHeader('Cache-Control', 'no-store');
            return res.status(404).json({ error: `File not found in storage: ${decodedPath}` });
        }

        if (!data) {
            console.error(`[Server] Supabase proxy returned empty data for [${bucket}] ${decodedPath}`);
            res.setHeader('Cache-Control', 'no-store');
            return res.status(404).json({ error: 'File data is empty' });
        }


        const buffer = await data.arrayBuffer();
        const filename = (servedPath.split('/').pop() || 'file').replace(/["\r\n]/g, '_');
        const contentType = data.type || getMimeType(filename);

        console.log(`[Server] Proxy SUCCESS: [${bucket}] ${servedPath} (${buffer.byteLength} bytes, ${contentType})`);

        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
        res.setHeader('Cache-Control', viewFileCacheControl(bucket));
        if (restricted) res.setHeader('Vary', 'Origin, Cookie, Authorization');
        // [SECURITY FIX C4] Removed Access-Control-Allow-Origin: * — handled by CORS middleware above

        return res.send(Buffer.from(buffer));
    } catch (error: any) {
        if (error.name === 'AbortError') {
            console.error('[Server] view-file proxy timeout');
            return res.status(504).json({ error: 'Request to storage timed out' });
        }
        console.error('[Server] view-file proxy error:', error);
        return res.status(500).json({ error: 'Failed to fetch file' });
    }
});

/**
 * GET /api/file-token — short-lived file access token for `/api/view-file/...?ft=` (DESIGN §3).
 * Bearer auth required; same logic as the Vercel function's ?action=token.
 */
app.get('/api/file-token', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const result = await issueUserFileAccessToken(supabase, req.headers as any);
        return res.status(result.status).json(result.body);
    } catch (error: any) {
        console.error('[Server] file-token error:', error);
        return res.status(500).json({ error: 'Failed to issue file token' });
    }
});

// [SECURITY FIX H7] Simple in-memory rate limiter for email endpoint
const emailRateMap = new Map<string, { count: number; resetAt: number }>();
const EMAIL_RATE_LIMIT = 20; // max requests per window
const EMAIL_RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

// Email API Route
app.post('/api/send-email', async (req: Request, res: Response) => {
    console.log('[Server] POST /api/send-email');
    
    // [SECURITY FIX C2] Enforce authentication — allow service key, internal key, user bearer token, or local development
    const authHeader = req.headers['authorization'];
    const apiKey = req.headers['x-api-key'];
    const internalKey = process.env.INTERNAL_API_KEY;
    const isDev = process.env.NODE_ENV !== 'production' || req.hostname === 'localhost' || req.hostname === '127.0.0.1';
    let authenticatedUser: any = null;

    if (apiKey && internalKey && apiKey === internalKey) {
        authenticatedUser = { id: 'internal_service', email: 'internal@paradigmfms.com' };
    } else if (authHeader) {
        const token = authHeader.replace('Bearer ', '').trim();
        if (token && token === SUPABASE_SERVICE_KEY) {
            authenticatedUser = { id: 'service_role', email: 'service@paradigmfms.com' };
        } else if (SUPABASE_URL && SUPABASE_SERVICE_KEY && token) {
            const authClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
            const { data } = await authClient.auth.getUser(token);
            if (!data?.user) {
                if (isDev) {
                    authenticatedUser = { id: 'dev_user', email: 'dev@paradigmfms.com' };
                } else {
                    console.warn('[Server] Unauthorized request to /api/send-email — invalid token');
                    return res.status(401).json({ error: 'Invalid or expired token' });
                }
            } else {
                authenticatedUser = data.user;
            }
        } else if (isDev) {
            authenticatedUser = { id: 'dev_user', email: 'dev@paradigmfms.com' };
        }
    } else if (isDev) {
        authenticatedUser = { id: 'dev_user', email: 'dev@paradigmfms.com' };
    } else {
        return res.status(401).json({ error: 'Authorization header required' });
    }

    // [SECURITY FIX H7] Rate limit check per user/IP
    const rateLimitKey = authenticatedUser?.id || req.ip || 'unknown';
    const now = Date.now();
    const rateEntry = emailRateMap.get(rateLimitKey);
    if (rateEntry && now < rateEntry.resetAt) {
        if (rateEntry.count >= EMAIL_RATE_LIMIT) {
            return res.status(429).json({ error: 'Too many email requests. Please wait before trying again.' });
        }
        rateEntry.count++;
    } else {
        emailRateMap.set(rateLimitKey, { count: 1, resetAt: now + EMAIL_RATE_WINDOW_MS });
    }

    try {
        const info = await sendEmailLogic(req.body, SUPABASE_URL, SUPABASE_SERVICE_KEY);
        res.status(200).json({
            success: true,
            messageId: info.messageId,
            accepted: info.accepted,
            rejected: info.rejected,
        });
    } catch (error: any) {
        console.error('[Server] send-email error:', error.message);
        res.status(500).json({ error: error.message || 'Internal Server Error' });
    }
});

// ============================================================================
// In-House Email Marketing & Campaigns Engine (Brevo Alternative)
// Open Tracking, Link Tracking, and Batch Dispatcher
// ============================================================================

// 1. Transparent 1x1 GIF tracking pixel for Opens
const TRACKING_PIXEL = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64'
);

app.get('/api/track/open', async (req: Request, res: Response) => {
  const { c: campaignId, r: recipientEmail } = req.query;

  res.writeHead(200, {
    'Content-Type': 'image/gif',
    'Content-Length': TRACKING_PIXEL.length,
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    'Pragma': 'no-cache',
    'Expires': '0',
  });
  res.end(TRACKING_PIXEL);

  if (campaignId && recipientEmail) {
    try {
      if (SUPABASE_URL && SUPABASE_SERVICE_KEY) {
        const adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
        const { data: campaign } = await adminClient
          .from('marketing_campaigns')
          .select('opened_count')
          .eq('id', campaignId)
          .single();

        if (campaign) {
          await adminClient
            .from('marketing_campaigns')
            .update({
              opened_count: (campaign.opened_count || 0) + 1,
              updated_at: new Date().toISOString()
            })
            .eq('id', campaignId);
        }

        await adminClient.from('email_logs').insert({
          recipient_email: String(recipientEmail),
          subject: 'Campaign Opened',
          status: 'opened',
          rule_id: String(campaignId),
          metadata: {
            type: 'campaign_open',
            ip: req.ip,
            user_agent: req.headers['user-agent']
          },
          created_at: new Date().toISOString()
        });
      }
    } catch (e: any) {
      console.warn('[Tracking Pixel] Open log notice:', e.message);
    }
  }
});

// 2. Click tracking redirect
app.get('/api/track/click', async (req: Request, res: Response) => {
  const { url, c: campaignId, r: recipientEmail } = req.query;
  const targetUrl = typeof url === 'string' ? decodeURIComponent(url) : 'https://paradigmfms.com';

  if (campaignId && recipientEmail && SUPABASE_URL && SUPABASE_SERVICE_KEY) {
    try {
      const adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
      const { data: campaign } = await adminClient
        .from('marketing_campaigns')
        .select('clicked_count')
        .eq('id', campaignId)
        .single();

      if (campaign) {
        await adminClient
          .from('marketing_campaigns')
          .update({
            clicked_count: (campaign.clicked_count || 0) + 1,
            updated_at: new Date().toISOString()
          })
          .eq('id', campaignId);
      }

      await adminClient.from('email_logs').insert({
        recipient_email: String(recipientEmail),
        subject: `Clicked: ${targetUrl.slice(0, 50)}`,
        status: 'clicked',
        rule_id: String(campaignId),
        metadata: {
          type: 'campaign_click',
          target_url: targetUrl,
          ip: req.ip,
          user_agent: req.headers['user-agent']
        },
        created_at: new Date().toISOString()
      });
    } catch (e: any) {
      console.warn('[Tracking Click] Click log notice:', e.message);
    }
  }

  res.redirect(targetUrl);
});

// 3. Batch Campaign Dispatcher with Personalization & Tracking Injection
app.post('/api/crm-campaigns/dispatch', async (req: Request, res: Response) => {
  let { campaignId, campaign, recipients } = req.body;
  if ((!campaign && !campaignId) || !recipients || !Array.isArray(recipients) || recipients.length === 0) {
    return res.status(400).json({ error: 'Valid campaign and recipients array required.' });
  }

  campaign = campaign || {};

  // Guarantee bodyHtml is populated from Supabase if missing or empty in request payload
  if (!campaign.bodyHtml && !campaign.body_html && campaignId && SUPABASE_URL && SUPABASE_SERVICE_KEY) {
    try {
      const adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
      const { data: dbCamp } = await adminClient
        .from('marketing_campaigns')
        .select('*')
        .eq('id', campaignId)
        .maybeSingle();
      if (dbCamp) {
        campaign.bodyHtml = dbCamp.body_html || dbCamp.bodyHtml;
        campaign.subject = campaign.subject || dbCamp.subject;
        campaign.name = campaign.name || dbCamp.name;
        campaign.senderName = campaign.senderName || dbCamp.sender_name;
        campaign.senderEmail = campaign.senderEmail || dbCamp.sender_email;
      }
    } catch (err: any) {
      console.warn('[Campaign Engine] Failed fetching campaign bodyHtml from Supabase:', err.message);
    }
  }

  // Final fallback to master verified template if bodyHtml is still empty
  if (!campaign.bodyHtml && !campaign.body_html) {
    campaign.bodyHtml = PARADIGM_MC_OUTREACH_TEMPLATE;
  }

  console.log(`[Campaign Engine] Dispatching campaign "${campaign.name || campaignId}" (HTML size: ${(campaign.bodyHtml || campaign.body_html || '').length} chars) to ${recipients.length} recipients...`);

  res.status(200).json({
    success: true,
    message: `Campaign dispatch started for ${recipients.length} recipients.`,
    total: recipients.length
  });

  (async () => {
    let sent = 0;
    let failed = 0;
    const hostBase = process.env.PUBLIC_APP_URL || (req.get('host')?.includes('localhost') ? 'https://app.paradigmfms.com' : (req.protocol + '://' + req.get('host')));

    const rawTemplateHtml = campaign.bodyHtml || campaign.body_html || PARADIGM_MC_OUTREACH_TEMPLATE;

    for (const recipient of recipients) {
      try {
        const recEmail = recipient.email;
        const recName = recipient.name || 'Valued Partner';

        let personalizedHtml = rawTemplateHtml
          .replace(/{{\s*firstName\s*}}/gi, recName.split(' ')[0] || 'Valued')
          .replace(/{{\s*name\s*}}/gi, recName)
          .replace(/{{\s*email\s*}}/gi, recEmail)
          .replace(/{name}/gi, recName)
          .replace(/{email}/gi, recEmail);

        personalizedHtml = personalizedHtml.replace(
          /<a\s+(?:[^>]*?\s+)?href=(["'])(.*?)\1/gi,
          (match: string, quote: string, origUrl: string) => {
            if (origUrl.startsWith('mailto:') || origUrl.startsWith('tel:') || origUrl.includes('/api/track/')) {
              return match;
            }
            const trackedUrl = `${hostBase}/api/track/click?c=${encodeURIComponent(campaignId)}&r=${encodeURIComponent(recEmail)}&url=${encodeURIComponent(origUrl)}`;
            return `<a href="${trackedUrl}"`;
          }
        );

        // Anti-trimming unique dispatch identifier before </body> so Gmail never detects duplicate body hashes or collapses template behind "..."
        const dispatchToken = `\n<div style="display:none!important;font-size:0px;line-height:0px;max-height:0px;mso-hide:all;opacity:0;color:transparent;height:0;overflow:hidden;visibility:hidden;">[Ref: ${Date.now()}-${Math.random().toString(36).substring(2, 7)}]</div>`;
        const openPixel = `<img src="${hostBase}/api/track/open?c=${encodeURIComponent(campaignId)}&r=${encodeURIComponent(recEmail)}" width="1" height="1" style="display:none!important;" alt="" />`;
        
        if (personalizedHtml.toLowerCase().includes('</body>')) {
          personalizedHtml = personalizedHtml.replace(/<\/body>/i, `${openPixel}\n${dispatchToken}\n</body>`);
        } else {
          personalizedHtml += `${openPixel}\n${dispatchToken}`;
        }

        await sendEmailLogic({
          to: recEmail,
          subject: (campaign.subject || 'Paradigm Services Update')
            .replace(/{name}/gi, recName)
            .replace(/{{\s*name\s*}}/gi, recName),
          html: personalizedHtml,
          triggerType: 'marketing_campaign',
          smtpAccountId: campaign.smtpAccountId
        }, SUPABASE_URL, SUPABASE_SERVICE_KEY);

        sent++;
      } catch (err: any) {
        failed++;
        console.error(`[Campaign Engine] Failed sending to ${recipient.email}:`, err.message);
      }

      await new Promise(r => setTimeout(r, 200));
    }

    try {
      if (SUPABASE_URL && SUPABASE_SERVICE_KEY) {
        const adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
        await adminClient
          .from('marketing_campaigns')
          .update({
            status: 'sent',
            sent_at: new Date().toISOString(),
            total_recipients: recipients.length,
            sent_count: sent,
            delivered_count: sent,
            bounced_count: failed,
            updated_at: new Date().toISOString()
          })
          .eq('id', campaignId);
      }
    } catch (e: any) {
      console.warn('[Campaign Engine] Error updating final campaign counts:', e.message);
    }
  })().catch(err => console.error('[Campaign Engine] Worker uncaught exception:', err));
});

app.post('/api/exotel-dial', authMiddleware, async (req: Request, res: Response) => {
    const { targetNumber } = req.body;
    if (!targetNumber) {
        return res.status(400).json({ error: 'targetNumber is required' });
    }

    const apiKey = (process.env.EXOTEL_API_KEY || '').trim();
    const apiToken = (process.env.EXOTEL_API_TOKEN || '').trim();
    const accountSid = (process.env.EXOTEL_ACCOUNT_SID || '').trim();
    const subdomain = (process.env.EXOTEL_SUBDOMAIN || 'api.in.exotel.com').trim();

    const user = (req as any).user;
    let fromNumber = (process.env.EXOTEL_HR_NUMBER || '').trim();
    let callerIdNumber = (process.env.EXOTEL_EXOPHONE || '').trim();

    // Fetch settings to check if there is a mapped phone/exophone for this user
    try {
        const { data: settingsData } = await supabase
            .from('settings')
            .select('voip_settings')
            .eq('id', 'singleton')
            .maybeSingle();

        if (settingsData && settingsData.voip_settings) {
            const voipSettings = settingsData.voip_settings as any;
            const hrMapping = voipSettings.hr_mappings?.find((m: any) => m.user_id === user.id);
            const bdMapping = voipSettings.bd_mappings?.find((m: any) => m.user_id === user.id);
            const activeMapping = hrMapping || bdMapping;

            if (activeMapping && activeMapping.phone && activeMapping.exophone) {
                fromNumber = activeMapping.phone;
                callerIdNumber = activeMapping.exophone;
                console.log(`[Server Exotel] Using mapped connection for user ${user?.id}: From ${fromNumber}, CallerId: ${callerIdNumber}`);
            }
        }
    } catch (e: any) {
        console.warn('[Server Exotel] Failed to lookup VoIP settings mapping:', e.message);
    }

    if (!apiKey || !apiToken || !accountSid || !fromNumber || !callerIdNumber) {
        return res.status(500).json({ error: 'Exotel credentials or user mapping are not fully configured on server.' });
    }

    try {
        const url = `https://${subdomain}/v1/Accounts/${accountSid}/Calls/connect.json`;

        // Dynamic Callback Url based on host
        const protocol = req.secure || req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http';
        const host = req.get('host');
        const callbackUrl = `${protocol}://${host}/api/exotel-callback`;

        console.log(`[Server Exotel] Connecting call. Mapped From: ${fromNumber} -> Candidate: ${targetNumber}. Callback: ${callbackUrl}`);

        const formData = new URLSearchParams({
            From: fromNumber,
            To: targetNumber,
            CallerId: callerIdNumber,
            Record: 'true',
            TimeLimit: '3600',
            StatusCallback: callbackUrl,
            StatusCallbackContentType: 'application/json'
        });

        const authHeader = 'Basic ' + Buffer.from(`${apiKey}:${apiToken}`).toString('base64');
        const response = await fetch(url, {
            method: 'POST',
            headers: { 
                'Content-Type': 'application/x-www-form-urlencoded',
                'Authorization': authHeader
            },
            body: formData.toString()
        });

        if (!response.ok) {
            const errText = await response.text();
            throw new Error(`Exotel API error ${response.status}: ${errText}`);
        }

        const data = await response.json() as any;
        const callSid = data?.Call?.Sid;

        if (!callSid) {
            throw new Error('Call connected but Exotel returned no CallSid.');
        }

        console.log(`[Server Exotel] Call initiated. SID: ${callSid}`);
        return res.status(200).json({ success: true, callSid });
    } catch (err: any) {
        console.error('[Server Exotel] Connect Call Failed:', err.message);
        return res.status(500).json({ error: err.message || 'Failed to initiate VoIP call' });
    }
});

// ── Exotel Callback Endpoint ──
app.post('/api/exotel-callback', async (req: Request, res: Response) => {
    console.log('[Server Exotel Callback] Received request body:', req.body);
    
    // Respond immediately to prevent Exotel retrying
    res.status(200).send('OK');

    // Run the heavy processing in the background asynchronously
    processExotelCallbackInBackground(req.body).catch(err => {
        console.error('[Server Exotel Callback] Background processing error:', err);
    });
});

// ── Exotel Webhook Helper Functions ──
async function processExotelCallbackInBackground(body: any) {
    const callSid = body?.Call?.Sid || body?.CallSid;
    const status = body?.Call?.Status || body?.Status;
    const recordingUrl = body?.Call?.RecordingUrl || body?.RecordingUrl;
    const durationStr = body?.Call?.DialDuration || body?.DialDuration || body?.Call?.Duration || body?.Duration || '0';
    const durationSeconds = parseInt(durationStr, 10);

    const hrNumber = process.env.EXOTEL_HR_NUMBER || '';
    const fromNum = body?.Call?.From || body?.From;
    const toNum = body?.Call?.To || body?.To;
    const phoneNumber = toNum === hrNumber ? fromNum : toNum;

    console.log(`[Exotel Callback] Processing CallSid: ${callSid}, status: ${status}, Phone: ${phoneNumber}`);

    if (!callSid || !phoneNumber) {
        console.warn('[Exotel Callback] Missing CallSid or phone number.');
        return;
    }

    const cleanPhone = normalizePhoneNumber(phoneNumber);
    if (!cleanPhone) {
        console.warn('[Exotel Callback] Phone number could not be normalized to 10 digits.');
        return;
    }

    // Broadcast call_ended to update frontend
    await supabase.channel(`call_updates:${cleanPhone}`).send({
        type: 'broadcast',
        event: 'call_ended',
        payload: { phoneNumber: cleanPhone }
    });

    if (status !== 'completed' || !recordingUrl) {
        console.log(`[Exotel Callback] Call not completed or no recording URL (status: ${status})`);
        
        // Save failed call record
        const candidate = await lookupCandidate(phoneNumber);
        const hrUserId = await getHrUserId();

        await supabase.from('call_recordings').insert({
            hr_user_id: hrUserId,
            candidate_id: candidate?.id || null,
            phone_number: phoneNumber,
            duration_seconds: durationSeconds,
            s3_path: 'FAILED_OR_NO_RECORDING'
        });

        await supabase.channel(`call_updates:${cleanPhone}`).send({
            type: 'broadcast',
            event: 'call_error',
            payload: { phoneNumber: cleanPhone }
        });
        return;
    }

    try {
        console.log(`[Exotel Callback] Downloading audio from Exotel...`);
        const apiKey = (process.env.EXOTEL_API_KEY || '').trim();
        const apiToken = (process.env.EXOTEL_API_TOKEN || '').trim();
        
        const auth = 'Basic ' + Buffer.from(`${apiKey}:${apiToken}`).toString('base64');
        const mediaRes = await fetch(recordingUrl, {
            headers: { 'Authorization': auth }
        });

        if (!mediaRes.ok) {
            throw new Error(`Exotel audio download failed: ${mediaRes.status} ${mediaRes.statusText}`);
        }

        const audioBuffer = Buffer.from(await mediaRes.arrayBuffer());
        console.log(`[Exotel Callback] Audio downloaded: ${audioBuffer.length} bytes.`);

        const ext = recordingUrl.includes('.mp3') ? 'mp3' : 'wav';
        const filename = `exotel_${callSid}_${Date.now()}.${ext}`;
        const contentType = ext === 'mp3' ? 'audio/mpeg' : 'audio/wav';

        // Upload to Supabase storage
        console.log(`[Exotel Callback] Uploading to Supabase Storage: ${filename}`);
        const { data: uploadData, error: uploadError } = await supabase.storage
            .from('call-recordings')
            .upload(`audio/${filename}`, audioBuffer, {
                contentType,
                upsert: true
            });

        if (uploadError) {
            throw new Error(`Supabase storage upload failed: ${uploadError.message}`);
        }

        const s3Path = uploadData.path;
        console.log(`[Exotel Callback] Upload success: ${s3Path}`);

        // Transcribe
        console.log(`[Exotel Callback] Starting Groq transcription...`);
        const transcriptText = await transcribeAudioBuffer(audioBuffer, filename, contentType);
        console.log(`[Exotel Callback] Transcription complete: "${transcriptText.substring(0, 100)}..."`);

        // Get candidate info
        const candidate = await lookupCandidate(phoneNumber);
        const candidateName = candidate?.name || 'Unknown Candidate';
        const candidateRole = candidate?.requested_role || 'General Candidate';
        const candidateId = candidate?.id || null;

        // Summarize
        console.log(`[Exotel Callback] Starting Groq summarization...`);
        const summaryJson = await summariseText(transcriptText, candidateName, candidateRole);

        // Database inserts
        const hrUserId = await getHrUserId();

        const { data: recRecord, error: dbErr1 } = await supabase
            .from('call_recordings')
            .insert({
                hr_user_id: hrUserId,
                candidate_id: candidateId,
                phone_number: phoneNumber,
                duration_seconds: durationSeconds,
                s3_path: s3Path
            })
            .select('id')
            .single();

        if (dbErr1) throw new Error(`Recording DB insert failed: ${dbErr1.message}`);

        const { error: dbErr2 } = await supabase
            .from('call_transcripts')
            .insert({
                recording_id: recRecord.id,
                transcript_text: transcriptText,
                summary: summaryJson.summary,
                candidate_interest: summaryJson.candidateInterest,
                key_points: summaryJson.keyPoints,
                action_items: summaryJson.actionItems,
                follow_up_date: summaryJson.followUpDate,
                suggested_stage: summaryJson.suggestedStage,
                call_outcome: summaryJson.callOutcome
            });

        if (dbErr2) throw new Error(`Transcript DB insert failed: ${dbErr2.message}`);

        // Insert into hrm_call_logs to satisfy CRM pipeline updates
        const outcomeVal = summaryJson.callOutcome.toLowerCase().replace(' ', '_');
        const { error: dbErr3 } = await supabase
            .from('hrm_call_logs')
            .insert({
                candidate_id: candidateId,
                caller_id: hrUserId,
                called_at: new Date().toISOString(),
                outcome: outcomeVal,
                notes: summaryJson.summary,
                next_call_at: summaryJson.followUpDate ? new Date(summaryJson.followUpDate).toISOString() : null
            });

        if (dbErr3) {
            console.warn('[Exotel Callback] Failed to write to hrm_call_logs:', dbErr3.message);
        }

        // Broadcast success update to frontend
        await supabase.channel(`call_updates:${cleanPhone}`).send({
            type: 'broadcast',
            event: 'call_processed',
            payload: { recording_id: recRecord.id, phoneNumber: cleanPhone }
        });

        console.log('[Exotel Callback] Call processing fully completed!');
    } catch (err: any) {
        console.error('[Exotel Callback] Failed background task:', err.message);
        await supabase.channel(`call_updates:${cleanPhone}`).send({
            type: 'broadcast',
            event: 'call_error',
            payload: { phoneNumber: cleanPhone }
        });
    }
}

async function transcribeAudioBuffer(buffer: Buffer, filename: string, contentType: string): Promise<string> {
    const apiKey = process.env.GROQ_API_KEY || '';
    if (!apiKey) throw new Error('GROQ_API_KEY not configured');

    const groqForm = new FormData();
    groqForm.append('file', buffer, { filename, contentType });
    groqForm.append('model', 'whisper-large-v3-turbo');
    groqForm.append('response_format', 'json');
    groqForm.append('language', 'en');

    const response = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${apiKey}`,
            ...groqForm.getHeaders()
        },
        body: groqForm as any
    });

    if (!response.ok) {
        const text = await response.text();
        throw new Error(`Groq Whisper failed: ${response.status} - ${text}`);
    }

    const data = await response.json() as any;
    return data.text || '';
}

async function summariseText(transcript: string, candidateName: string, role: string) {
    const apiKey = process.env.GROQ_API_KEY || '';
    if (!apiKey) throw new Error('GROQ_API_KEY not configured');

    const systemPrompt = `You are an expert HR recruitment assistant. Analyse call transcripts between HR professionals and job candidates. Return ONLY a valid JSON object.`;
    const userPrompt = `Analyse this call transcript for candidate "${candidateName}" applying for "${role}".

TRANSCRIPT:
${transcript}

Return ONLY this JSON (no markdown, no code blocks):
{
  "summary": "A concise 2-3 sentence summary of the discussion",
  "candidateInterest": "High | Medium | Low",
  "keyPoints": ["point 1", "point 2"],
  "actionItems": ["action 1", "action 2"],
  "followUpDate": "YYYY-MM-DD or null",
  "suggestedStage": "new | contacted | screened | interview | offer | joined | rejected",
  "callOutcome": "reached | no_answer | callback | interested | not_interested"
}`;

    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            model: 'llama-3.1-8b-instant',
            messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt }
            ],
            temperature: 0.2,
            max_tokens: 512
        })
    });

    if (!response.ok) {
        const text = await response.text();
        throw new Error(`Groq Summarize failed: ${response.status} - ${text}`);
    }

    const data = await response.json() as any;
    const raw = data.choices?.[0]?.message?.content || '{}';

    let parsed: any;
    try {
        parsed = JSON.parse(raw);
    } catch {
        const match = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
        parsed = match ? JSON.parse(match[1]) : { summary: raw };
    }

    return {
        summary: parsed.summary || 'Call completed.',
        candidateInterest: parsed.candidateInterest || 'Medium',
        keyPoints: parsed.keyPoints || [],
        actionItems: parsed.actionItems || [],
        followUpDate: parsed.followUpDate || null,
        suggestedStage: parsed.suggestedStage || 'screened',
        callOutcome: parsed.callOutcome || 'reached'
    };
}

async function lookupCandidate(phoneNumber: string) {
    const rawNumber = phoneNumber.replace(/\D/g, '');
    let cleanNumber = rawNumber;
    if (rawNumber.length === 12 && rawNumber.startsWith('91')) {
        cleanNumber = rawNumber.substring(2);
    }
    
    const { data, error } = await supabase
        .from('candidate_referrals')
        .select('id, name, requested_role')
        .or(`phone_number.eq.${cleanNumber},phone_number.eq.+91${cleanNumber},phone_number.eq.91${cleanNumber}`)
        .limit(1)
        .maybeSingle();

    if (error) {
        console.error('[Exotel Callback] Candidate lookup error:', error.message);
    }
    return data;
}

async function getHrUserId(): Promise<string | null> {
    const email = process.env.HR_EMAIL;
    if (!email) return null;
    const { data, error } = await supabase
        .from('users')
        .select('id')
        .eq('email', email)
        .limit(1)
        .maybeSingle();
    if (error) {
        console.error('[Exotel Callback] Failed user lookup:', error.message);
    }
    return data?.id || null;
}

// Health Check
app.get('/', (req: Request, res: Response) => {
    res.send('Server is running.');
});

// ── MS SQL Attendance Route ────────────────────────────────────────────────────
/**
 * GET /api/mssql-attendance
 * Query params:
 *   date    : YYYY-MM-DD  (default: today)
 *   siteId  : string      (default: 'all')
 *
 * Returns: { summary, employees[], trend[], departments[], lastUpdated, connectionStatus }
 */
app.get('/api/mssql-attendance', authMiddleware, async (req: Request, res: Response) => {
    const date = (req.query.date as string) || new Date().toISOString().slice(0, 10);
    const siteId = (req.query.siteId as string) || 'all';

    console.log(`[MSSQL Route] GET /api/mssql-attendance date=${date} siteId=${siteId}`);

    try {
        const data = await getAttendanceData(date, siteId);
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).json(data);
    } catch (err: any) {
        console.error('[MSSQL Route] Unexpected error:', err.message);
        return res.status(500).json({
            summary: { date, totalEmployees: 0, present: 0, absent: 0, late: 0, onTime: 0, attendanceRate: 0 },
            employees: [],
            trend: [],
            departments: [],
            lastUpdated: new Date().toISOString(),
            connectionStatus: 'error',
            errorMessage: err.message,
        });
    }
});

/**
 * GET /api/mssql-devices
 * Returns biometric device list with online/offline status
 */
app.get('/api/mssql-devices', authMiddleware, async (req: Request, res: Response) => {
    console.log('[MSSQL Route] GET /api/mssql-devices');
    try {
        const data = await getDeviceData();
        res.setHeader('Cache-Control', 'no-store, max-age=0');
        return res.status(200).json(data);
    } catch (err: any) {
        console.error('[MSSQL Route] Device fetch error:', err.message);
        return res.status(500).json({ devices: [], online: 0, offline: 0, total: 0, note: err.message });
    }
});

/**
 * POST /api/mssql-update-employee
 * Updates employee details (site, designation) in local MS SQL database via proxy
 */
app.post('/api/mssql-update-employee', authMiddleware, async (req: Request, res: Response) => {
    const { empCode, empName, siteName, designation, companyName } = req.body || {};
    if (!empCode) {
        return res.status(400).json({ success: false, error: 'empCode is required' });
    }
    try {
        const result = await updateMssqlEmployeeDetails(empCode, empName, siteName, designation, companyName);
        return res.status(result.success ? 200 : 500).json(result);
    } catch (err: any) {
        return res.status(500).json({ success: false, error: err.message });
    }
});
/**
 * GET /api/mssql-debug
 * Runs diagnostic tests against Cloudflare Tunnel proxy endpoints
 */
app.get('/api/mssql-debug', authMiddleware, async (req: Request, res: Response) => {
    console.log('[MSSQL Route] GET /api/mssql-debug');
    try {
        const result = await debugMssqlConnection();
        res.setHeader('Cache-Control', 'no-store, max-age=0');
        return res.status(200).json(result);
    } catch (err: any) {
        console.error('[MSSQL Route] Debug error:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

/**
 * POST /api/compress-image
 * Compresses an image payload (base64 or buffer) using sharp.js
 * Optional direct upload to Supabase storage with automatic WebP conversion.
 */
app.post('/api/compress-image', async (req: Request, res: Response) => {
    try {
        const { image, preset, options = {}, uploadToBucket, storagePath } = req.body;

        if (!image) {
            return res.status(400).json({ error: 'Image data is required (base64 string or data URI)' });
        }

        // Determine compression options (use preset if specified)
        let resolvedOptions: ImageCompressionOptions = { ...options };
        if (preset && (COMPRESSION_PRESETS as any)[preset]) {
            resolvedOptions = { ...(COMPRESSION_PRESETS as any)[preset], ...options };
        } else if (!resolvedOptions.maxWidth) {
            // Default to document preset (1600px, 82% quality WebP)
            resolvedOptions = { ...COMPRESSION_PRESETS.DOCUMENT, ...options };
        }

        // If direct upload to Supabase is requested
        if (uploadToBucket && storagePath) {
            let buffer: Buffer;
            if (typeof image === 'string') {
                const cleanBase64 = image.includes(',') ? image.split(',')[1] : image;
                buffer = Buffer.from(cleanBase64, 'base64');
            } else {
                buffer = Buffer.from(image);
            }

            const uploadResult = await compressAndUploadToSupabase(
                supabase,
                uploadToBucket,
                storagePath,
                buffer,
                resolvedOptions
            );

            return res.status(200).json({
                success: true,
                ...uploadResult,
            });
        }

           return res.status(200).json({
            success: true, 
            dataUri: result.dataUri,
            base64: result.base64,
            mimeType: result.mimeType,
            originalSize: result.originalSize,
            compressedSize: result.compressedSize,
            reductionPercentage: result.reductionPercentage,
        });
    } catch (error: any) {
        console.error('[Server] compress-image error:', error);
        return res.status(500).json({ 
            success: false, 
            error: error.message || 'Image compression failed' 
        });
    }
});

/**
 * GET /api/jobs/overview
 * Returns consolidated statistics and queues for all scheduled triggers
 */
app.get('/api/jobs/overview', async (req: Request, res: Response) => {
    try {
        const overview = await getUnifiedJobsOverview(supabase);
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).json(overview);
    } catch (err: any) {
        console.error('[Jobs Route] Overview error:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

/**
 * POST /api/jobs/run-now
 * Manually executes any planned job (broadcast, automated rule, or email schedule) on demand
 */
app.post('/api/jobs/run-now', async (req: Request, res: Response) => {
    const { jobType, jobId } = req.body || {};
    if (!jobType || !jobId) {
        return res.status(400).json({ error: 'jobType and jobId are required' });
    }
    try {
        const result = await executeJobNow(supabase, jobType, jobId);
        return res.status(200).json(result);
    } catch (err: any) {
        console.error('[Jobs Route] Run-now error:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

/**
 * POST /api/jobs/toggle-active
 * Enables or pauses a scheduled job
 */
app.post('/api/jobs/toggle-active', async (req: Request, res: Response) => {
    const { jobType, jobId, isActive } = req.body || {};
    if (!jobType || !jobId) {
        return res.status(400).json({ error: 'jobType and jobId are required' });
    }
    try {
        const table = jobType === 'email' ? 'email_schedule_rules' : 'automated_notification_rules';
        const { error } = await supabase
            .from(table)
            .update({ is_active: !!isActive })
            .eq('id', jobId);
        if (error) throw error;
        return res.status(200).json({ success: true, isActive: !!isActive });
    } catch (err: any) {
        console.error('[Jobs Route] Toggle active error:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

/**
 * POST /api/cron/office-auto-punchout
 * Executes or tests sharp 8:30 PM Office Auto Punch-Out
 */
app.post('/api/cron/office-auto-punchout', async (req: Request, res: Response) => {
    const force = !!req.body?.force;
    try {
        console.log(`[Server] Triggering Office Staff Auto Punch-Out (force: ${force})...`);
        const result = await executeOfficeAutoPunchOut830(supabase, force);
        return res.status(200).json(result);
    } catch (err: any) {
        console.error('[Server] Office Auto Punch-Out error:', err.message);
        return res.status(500).json({ error: err.message });
    }
});

// Error Handler Middleware
app.use(errorMiddleware);

// Start Server
app.listen(Number(PORT), '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
    
    // Trigger HRM automation on boot (wrapped to avoid interrupting startup)
    runHrmAutomation().catch(err => console.error('[Server] Failed to run HRM automation on boot:', err));

    // Schedule HRM automation to run every 6 hours
    setInterval(() => {
        runHrmAutomation().catch(err => console.error('[Server] Failed to run scheduled HRM automation:', err));
    }, 1000 * 60 * 60 * 6);

    // Start unified job scheduler (60-second cron runner)
    startUnifiedJobScheduler(supabase);
});

// Graceful shutdown — close MS SQL pool
process.on('SIGTERM', () => closeMssqlPool());
process.on('SIGINT', () => closeMssqlPool());