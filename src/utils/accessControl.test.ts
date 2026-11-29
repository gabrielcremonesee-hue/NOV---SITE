import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OFFICIAL_ADMIN_EMAIL,
  canAccessCertificateTab,
  hasCoursePurchaseAccess,
  isFullCourseCompletedForCertificate,
  isOfficialAdminAccount,
  resolveCourseActionGate,
} from './accessControl';

test('isOfficialAdminAccount strictly allows only the official FerveC ADM email', () => {
  assert.equal(
    isOfficialAdminAccount({
      email: OFFICIAL_ADMIN_EMAIL,
      authSource: 'local',
      isOfflinePhase1: true,
    }),
    true
  );
  assert.equal(
    isOfficialAdminAccount({
      email: 'FERVECRGASTRONOMIA@GMAIL.COM',
      authSource: 'supabase',
      isOfflinePhase1: false,
      serverCanAccessAdmin: true,
    }),
    true
  );
  assert.equal(
    isOfficialAdminAccount({
      email: 'aluno@example.com',
      authSource: 'local',
      isOfflinePhase1: true,
    }),
    false
  );
  assert.equal(
    isOfficialAdminAccount({
      email: null,
      authSource: null,
      isOfflinePhase1: true,
    }),
    false
  );
  // In connected mode, local profile or missing server admin claim cannot enter ADM
  assert.equal(
    isOfficialAdminAccount({
      email: OFFICIAL_ADMIN_EMAIL,
      authSource: 'local',
      isOfflinePhase1: false,
      serverCanAccessAdmin: true,
    }),
    false
  );
  assert.equal(
    isOfficialAdminAccount({
      email: OFFICIAL_ADMIN_EMAIL,
      authSource: 'supabase',
      isOfflinePhase1: false,
      serverCanAccessAdmin: false,
    }),
    false
  );
});

test('resolveCourseActionGate routes guests to login, unpaid users to payments, and purchasers/ADM through', () => {
  assert.equal(
    resolveCourseActionGate({
      isAuthenticated: false,
      isAdmin: false,
      hasCoursePurchase: false,
    }),
    'login'
  );
  assert.equal(
    resolveCourseActionGate({
      isAuthenticated: true,
      isAdmin: false,
      hasCoursePurchase: false,
    }),
    'payments'
  );
  assert.equal(
    resolveCourseActionGate({
      isAuthenticated: true,
      isAdmin: false,
      hasCoursePurchase: true,
    }),
    'allow'
  );
  assert.equal(
    resolveCourseActionGate({
      isAuthenticated: true,
      isAdmin: true,
      hasCoursePurchase: false,
    }),
    'allow'
  );
});

test('hasCoursePurchaseAccess unlocks for ADM, workspace enrollment, payment enrollment, or provisional entitlement', () => {
  assert.equal(hasCoursePurchaseAccess({ isAdmin: false }), false);
  assert.equal(hasCoursePurchaseAccess({ isAdmin: true }), true);
  assert.equal(
    hasCoursePurchaseAccess({ isAdmin: false, hasProvisionalEntitlement: true }),
    true
  );
  assert.equal(
    hasCoursePurchaseAccess({ isAdmin: false, paymentIsEnrolled: true }),
    true
  );
  assert.equal(
    hasCoursePurchaseAccess({ isAdmin: false, workspaceIsEnrolled: true }),
    true
  );
});

test('isFullCourseCompletedForCertificate requires all modules completed and passed', () => {
  const partialCourse = {
    completedModulesCount: 1,
    modules: [
      { certificateUnlocked: true, examPassed: true },
      { certificateUnlocked: false, examPassed: false },
      { certificateUnlocked: false, examPassed: false },
      { certificateUnlocked: false, examPassed: false },
      { certificateUnlocked: false, examPassed: false },
      { certificateUnlocked: false, examPassed: false },
    ],
  } as Parameters<typeof isFullCourseCompletedForCertificate>[0];

  assert.equal(isFullCourseCompletedForCertificate(partialCourse), false);

  const completeCourse = {
    completedModulesCount: 6,
    modules: Array.from({ length: 6 }, () => ({
      certificateUnlocked: true,
      examPassed: true,
    })),
  } as Parameters<typeof isFullCourseCompletedForCertificate>[0];

  assert.equal(isFullCourseCompletedForCertificate(completeCourse), true);
});

test('canAccessCertificateTab allows ADM normally and locks students until full course completion', () => {
  assert.equal(
    canAccessCertificateTab({
      isAdmin: true,
      hasCoursePurchase: false,
      isFullCourseCompleted: false,
    }),
    true
  );
  assert.equal(
    canAccessCertificateTab({
      isAdmin: false,
      hasCoursePurchase: false,
      isFullCourseCompleted: true,
    }),
    false
  );
  assert.equal(
    canAccessCertificateTab({
      isAdmin: false,
      hasCoursePurchase: true,
      isFullCourseCompleted: false,
    }),
    false
  );
  assert.equal(
    canAccessCertificateTab({
      isAdmin: false,
      hasCoursePurchase: true,
      isFullCourseCompleted: true,
    }),
    true
  );
});
