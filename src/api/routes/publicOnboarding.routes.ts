import express from 'express';
import { expressCandidateGuard } from '../lib/candidateToken.js';
import {
  getPublicSupabase,
  OFFER_ALLOWED_STATUSES,
  ONBOARDING_ALLOWED_STATUSES,
  getCandidateInfo,
  sendCandidateOtp,
  verifyCandidateOtp,
  getOffer,
  respondToOffer,
  getDraft,
  patchDraft,
  createUploadUrl,
  createDownloadUrl,
  createFileAccessToken,
  getLookups,
  acknowledgePolicy,
  submitOnboarding,
} from '../controllers/publicOnboarding.controller.js';
import {
  listPublicPositions,
  getPublicReferrer,
  submitReferralLink,
  getPublicPosition,
  createResumeUploadUrl,
  submitApplication,
  getApplyChallenge,
} from '../controllers/hrmAts.controller.js';

/**
 * Public, unauthenticated, token-gated candidate endpoints (CONTRACT §5).
 * Mounted at /api/hrm/public BEFORE the auth-protected hrm router.
 */
const router = express.Router();

// Own parser so the limit is consistent regardless of the host app's parser (no-op if already parsed).
router.use(express.json({ limit: '1mb' }));
router.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  next();
});

const offerGuard = expressCandidateGuard(getPublicSupabase, 'offer', { allowStatuses: OFFER_ALLOWED_STATUSES });
const onboardingGuard = expressCandidateGuard(getPublicSupabase, 'onboarding', { allowStatuses: ONBOARDING_ALLOWED_STATUSES });

// Token info + OTP (no session)
router.get('/candidate/:token', getCandidateInfo);
router.post('/candidate/:token/otp/send', sendCandidateOtp);
router.post('/candidate/:token/otp/verify', verifyCandidateOtp);

// Offer (session)
router.get('/offer/:token', offerGuard, getOffer);
router.post('/offer/:token/respond', offerGuard, respondToOffer);

// Onboarding (session)
router.get('/onboarding/:token/draft', onboardingGuard, getDraft);
router.patch('/onboarding/:token/draft', onboardingGuard, patchDraft);
router.post('/onboarding/:token/upload-url', onboardingGuard, createUploadUrl);
router.post('/onboarding/:token/download-url', onboardingGuard, createDownloadUrl);
router.post('/onboarding/:token/file-token', onboardingGuard, createFileAccessToken);
router.get('/onboarding/:token/lookups', onboardingGuard, getLookups);
router.post('/onboarding/:token/acknowledge', onboardingGuard, acknowledgePolicy);
router.post('/onboarding/:token/submit', onboardingGuard, submitOnboarding);

// Job applications (no token: open positions + apply form)
router.get('/positions', listPublicPositions);
router.get('/referrer', getPublicReferrer);
router.post('/referral', submitReferralLink);
router.get('/positions/:id', getPublicPosition);
// ALTCHA proof-of-work challenge; both POSTs below need a fresh solved payload (body field `altcha`).
router.get('/apply/challenge', getApplyChallenge);
router.post('/apply/resume-upload-url', createResumeUploadUrl);
router.post('/apply', submitApplication);

// Never fall through to the authenticated hrm router.
router.use((_req, res) => {
  res.status(404).json({ error: 'Not found', code: 'not_found' });
});

export default router;
