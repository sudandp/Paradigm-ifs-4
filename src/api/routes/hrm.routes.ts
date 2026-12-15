import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.middleware.js';
import {
  logCall,
  getCalls,
  moveStage,
  saveScreening,
  getScreening,
  getFeed,
  getQueue,
  assignHr,
  deleteCandidates,
  createLetter,
  getLetter,
  getLetters,
  updateLetterDraft,
  issueLetter,
  approveLetter,
  revokeLetter,
  getTemplates,
  updateTemplate,
  getFunnelReport,
  getLeaderboardReport,
  getKpisReport
} from '../controllers/hrm.controller.js';
import { getReportDataset, markBonusPaid } from '../controllers/hrmReports.controller.js';
import {
  getCandidateOnboarding,
  sendOffer,
  sendOnboardingLink,
  resendOnboardingLink,
  revokeOnboardingLink,
  requestOnboardingChanges,
  verifyOnboarding,
  getAssignableRoles,
  markCandidateJoined,
  bulkSendOnboardingLinks
} from '../controllers/hrmOnboarding.controller.js';
import {
  listPositions,
  savePosition,
  getCandidateAts,
  verifyCandidateAts,
  saveFeedback
} from '../controllers/hrmAts.controller.js';
// ── Interview scheduling (hrmInterview.controller.ts) ──
import {
  listInterviews,
  scheduleInterview,
  updateInterview
} from '../controllers/hrmInterview.controller.js';
// ── Employee referral share link (job applications) ──
import { getReferralLink } from '../lib/referralLink.js';
// ── Late-arrival gate (office staff after the cutoff) ──
import {
  getLateArrivalStatus,
  sendLateArrivalRequest,
  useLateArrivalPermission,
  skipLateArrival,
  listLateArrivals,
  reviewLateArrival,
  editLateArrival,
  deleteLateArrival,
  retriggerLateArrival,
  createLateArrival,
  applyLateArrivalRule
} from '../controllers/lateArrival.controller.js';

const router = Router();

// Apply authMiddleware globally to all hrm routes
router.use(authMiddleware);

// Late-arrival gate: any signed-in user checks their own status / unlocks; review is role-checked inside.
router.get('/late-arrival/status', getLateArrivalStatus);
router.post('/late-arrival/request', sendLateArrivalRequest);
router.post('/late-arrival/permission', useLateArrivalPermission);
router.post('/late-arrival/skip', skipLateArrival);
router.get('/late-arrival', listLateArrivals);
router.patch('/late-arrival/:id/review', reviewLateArrival);
router.post('/late-arrival/manage', createLateArrival);
router.post('/late-arrival/apply-rule', applyLateArrivalRule);
router.patch('/late-arrival/:id', editLateArrival);
router.delete('/late-arrival/:id', deleteLateArrival);
router.post('/late-arrival/:id/retrigger', retriggerLateArrival);

// Call logs
router.post('/calls', logCall);
router.get('/calls', getCalls);

// Candidate self-onboarding (bulk route registered before /candidates/:id/* param routes)
router.post('/candidates/bulk-send-onboarding-links', bulkSendOnboardingLinks);
router.post('/candidates/bulk-delete', deleteCandidates); // admin only (checked in controller)
router.get('/candidates/:id/onboarding', getCandidateOnboarding);
router.post('/candidates/:id/send-offer', sendOffer);
router.post('/candidates/:id/send-onboarding-link', sendOnboardingLink);
router.post('/candidates/:id/resend-onboarding-link', resendOnboardingLink);
router.delete('/candidates/:id/onboarding-link', revokeOnboardingLink);
router.post('/candidates/:id/mark-joined', markCandidateJoined);
router.post('/onboarding/:submissionId/request-changes', requestOnboardingChanges);
router.get('/onboarding/assignable-roles', getAssignableRoles);
router.post('/onboarding/:submissionId/verify', verifyOnboarding);

// Positions, ATS score and HR feedback rounds
router.get('/positions', listPositions);
router.post('/positions', savePosition);
router.put('/positions/:id', savePosition);
router.get('/candidates/:id/ats', getCandidateAts);
router.put('/candidates/:id/ats', verifyCandidateAts);
router.put('/candidates/:id/feedback/:round', saveFeedback);

// ── Round-2 interview scheduling ──
router.get('/candidates/:id/interviews', listInterviews);
router.post('/candidates/:id/interviews', scheduleInterview);
router.put('/interviews/:interviewId', updateInterview);
// ── end interview scheduling ──

// ── Employee referral share link: any authenticated, active user (not HR-only) ──
router.get('/referral-link', getReferralLink);

// Candidate Stage transitions
router.patch('/candidates/:id/stage', moveStage);

// Screening Forms
router.post('/screening/:candidateId', saveScreening);
router.get('/screening/:candidateId', getScreening);

// Feed & Activity Logs
router.get('/feed/:candidateId', getFeed);

// HR Call Queue & Assignment
router.get('/queue', getQueue);
router.patch('/candidates/assign', assignHr);

// Letter Templates (Admin only)
router.get('/letters/templates', getTemplates);
router.put('/letters/templates/:type', updateTemplate);

// Letters Management
router.post('/letters', createLetter);
router.get('/letters', getLetters);
router.get('/letters/:id', getLetter);
router.put('/letters/:id', updateLetterDraft);
router.patch('/letters/:id/issue', issueLetter);
router.patch('/letters/:id/approve', approveLetter);
router.patch('/letters/:id/revoke', revokeLetter);

// Reports & KPIs
router.get('/reports/funnel', getFunnelReport);
router.get('/reports/leaderboard', getLeaderboardReport);
router.get('/reports/kpis', getKpisReport);
router.get('/reports/dataset', getReportDataset); // HR/admin only (checked in controller)
router.post('/reports/bonus/mark-paid', markBonusPaid); // admin only

export default router;
