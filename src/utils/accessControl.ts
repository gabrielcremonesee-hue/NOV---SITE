import type { EvaluatedCourseProgress } from './courseProgressEngine';

export const OFFICIAL_ADMIN_EMAIL = 'fervecrgastronomia@gmail.com';

export type CourseActionGateResult = 'allow' | 'login' | 'payments';

export function isOfficialAdminAccount(params: {
  email?: string | null;
  authSource?: string | null;
  isOfflinePhase1: boolean;
  serverCanAccessAdmin?: boolean;
}): boolean {
  const normalizedEmail = String(params.email || '').trim().toLowerCase();
  if (normalizedEmail !== OFFICIAL_ADMIN_EMAIL) {
    return false;
  }
  if (params.isOfflinePhase1) {
    return true;
  }
  return params.authSource === 'supabase' && Boolean(params.serverCanAccessAdmin);
}

export function hasCoursePurchaseAccess(params: {
  isAdmin: boolean;
  hasProvisionalEntitlement?: boolean;
  paymentIsEnrolled?: boolean;
  workspaceIsEnrolled?: boolean;
}): boolean {
  return Boolean(
    params.isAdmin ||
      params.workspaceIsEnrolled ||
      params.paymentIsEnrolled ||
      params.hasProvisionalEntitlement
  );
}

export function isFullCourseCompletedForCertificate(
  evaluated: Pick<EvaluatedCourseProgress, 'completedModulesCount' | 'modules'>
): boolean {
  if (!evaluated || !Array.isArray(evaluated.modules) || evaluated.modules.length === 0) {
    return false;
  }
  return (
    evaluated.completedModulesCount >= evaluated.modules.length &&
    evaluated.modules.every((mod) => Boolean(mod.certificateUnlocked && mod.examPassed))
  );
}

export function canAccessCertificateTab(params: {
  isAdmin: boolean;
  hasCoursePurchase: boolean;
  isFullCourseCompleted: boolean;
}): boolean {
  if (params.isAdmin) {
    return true;
  }
  return Boolean(params.hasCoursePurchase && params.isFullCourseCompleted);
}

export function resolveCourseActionGate(params: {
  isAuthenticated: boolean;
  isAdmin: boolean;
  hasCoursePurchase: boolean;
}): CourseActionGateResult {
  if (!params.isAuthenticated) {
    return 'login';
  }
  if (params.isAdmin || params.hasCoursePurchase) {
    return 'allow';
  }
  return 'payments';
}
