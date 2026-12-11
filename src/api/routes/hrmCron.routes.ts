import { Router } from 'express';
import { runRetention } from '../controllers/hrmCron.controller.js';

/**
 * Scheduled jobs (Vercel Cron). Authenticated by `Authorization: Bearer ${CRON_SECRET}` inside each
 * handler, NOT by the per-user authMiddleware — so this router is mounted at /api/hrm/cron BEFORE
 * the hrm router in src/server.ts and api/hrm.ts.
 */
const router = Router();

router.get('/retention', runRetention);

export default router;
