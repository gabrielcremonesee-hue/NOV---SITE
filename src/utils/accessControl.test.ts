import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canAccessCertificateRoute,
  canAccessCoursesRoute,
  hasCoursePurchaseAccess,
  isOfficialAdminAccount,
  OFFICIAL_ADMIN_EMAIL,
  resolveGuardedRoute,
} from './accessControl';

test('isOfficialAdminAccount grants access exclusively to official admin account', () => {
  assert.equal(isOfficialAdminAccount({ email: OFFICIAL_ADMIN_EMAIL }), true);
  assert.equal(isOfficialAdminAccount({ email: '  FerveCRGastronomia@Gmail.COM ' }), true);
  assert.equal(isOfficialAdminAccount({ email: 'aluno@fervec.com' }), false);
  assert.equal(isOfficialAdminAccount({ email: null }), false);
});

test('visitors and unpurchased students cannot access Meus cursos and redirect to Cozinhas (sales)', () => {
  const visitor = { email: null, hasPhase1Entitlement: false };
  const unpurchasedStudent = { email: 'aluno@teste.com', hasPhase1Entitlement: false };

  assert.equal(hasCoursePurchaseAccess(visitor), false);
  assert.equal(canAccessCoursesRoute(visitor), false);
  assert.equal(canAccessCoursesRoute(unpurchasedStudent), false);

  assert.deepEqual(resolveGuardedRoute('courses', visitor), {
    allowed: false,
    targetRoute: 'sales',
    reason: 'course_purchase_required',
  });
  assert.deepEqual(resolveGuardedRoute('lesson', unpurchasedStudent), {
    allowed: false,
    targetRoute: 'sales',
    reason: 'course_purchase_required',
  });
});

test('students cannot access Certificados until the entire course is completed', () => {
  const purchasedIncomplete = {
    email: 'aluno@teste.com',
    hasPhase1Entitlement: true,
    courseCertificateUnlocked: false,
  };
  const purchasedComplete = {
    email: 'aluno@teste.com',
    hasPhase1Entitlement: true,
    courseCertificateUnlocked: true,
  };

  assert.equal(canAccessCoursesRoute(purchasedIncomplete), true);
  assert.equal(canAccessCertificateRoute(purchasedIncomplete), false);
  assert.deepEqual(resolveGuardedRoute('certificate', purchasedIncomplete), {
    allowed: false,
    targetRoute: 'progress',
    reason: 'course_completion_required',
  });
  assert.deepEqual(resolveGuardedRoute('carbonara-cert', purchasedIncomplete), {
    allowed: false,
    targetRoute: 'progress',
    reason: 'course_completion_required',
  });

  assert.equal(canAccessCertificateRoute(purchasedComplete), true);
  assert.deepEqual(resolveGuardedRoute('certificate', purchasedComplete), {
    allowed: true,
    targetRoute: 'certificate',
    reason: 'ok',
  });
});

test('admin route is blocked for non-official accounts and allowed for official admin', () => {
  assert.deepEqual(resolveGuardedRoute('admin', { email: 'aluno@teste.com' }), {
    allowed: false,
    targetRoute: 'home',
    reason: 'admin_restricted',
  });

  const adminCtx = { email: OFFICIAL_ADMIN_EMAIL };
  assert.deepEqual(resolveGuardedRoute('admin', adminCtx), {
    allowed: true,
    targetRoute: 'admin',
    reason: 'ok',
  });
  assert.deepEqual(resolveGuardedRoute('courses', adminCtx), {
    allowed: true,
    targetRoute: 'courses',
    reason: 'ok',
  });
  assert.deepEqual(resolveGuardedRoute('certificate', adminCtx), {
    allowed: true,
    targetRoute: 'certificate',
    reason: 'ok',
  });
});
