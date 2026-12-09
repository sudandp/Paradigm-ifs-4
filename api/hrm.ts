import express from 'express';
import cors from 'cors';
import hrmRouter from '../src/api/routes/hrm.routes.js';
import publicOnboardingRouter from '../src/api/routes/publicOnboarding.routes.js';
import hrmCronRouter from '../src/api/routes/hrmCron.routes.js';
import usersRouter from '../src/api/routes/users.routes.js';
import { errorMiddleware } from '../src/api/middleware/error.middleware.js';

const app = express();

app.use(cors());

// Public, token-gated candidate endpoints. Mounted BEFORE the default JSON parser (own 1mb limit)
// and BEFORE the auth-protected hrm router so its router-level authMiddleware never runs for them.
app.use('/api/hrm/public', publicOnboardingRouter);
// Vercel Cron jobs: authenticated by Bearer CRON_SECRET inside the handler, so also mounted before the hrm router.
app.use('/api/hrm/cron', hrmCronRouter);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Mount routers: both HRM and Users routes are served by this serverless function
app.use('/api/hrm', hrmRouter);
app.use('/api/users', usersRouter);

// Error handling middleware
app.use(errorMiddleware);

export default app;
