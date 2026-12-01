import { PHASE_1_OFFLINE_ONLY, SUPABASE_CONNECTED } from '../config/integrationPhase';

export const OFFICIAL_ADMIN_EMAIL = 'fervecrgastronomia@gmail.com';

export const COURSE_PROTECTED_ROUTES = new Set([
  'courses',
  'course',
  'lesson',
  'recipe',
  'recipeReview',
  'questions',
  'review',
  'exam',
]);

export const CERTIFICATE_PROTECTED_ROUTES = new Set([
  'certificate',
  'carbonara-cert',
]);

export interface AdminAccessContext {
  email?: string | null;
  authSource?: string | null;
  canAccessAdminPanel?: boolean | null;
}

export interface CourseAccessContext extends AdminAccessContext {
  hasPhase1Entitlement?: boolean;
  isEnrolledInWorkspace?: boolean;
  isEnrolledInPaymentSummary?: boolean;
}

export interface CertificateAccessContext extends CourseAccessContext {
  courseCertificateUnlocked?: boolean;
  canBypassExamForCertificates?: boolean;
  hasIssuedCertificate?: boolean;
  eligibleForServerCertificate?: boolean;
}

export function normalizeAccountEmail(email?: string | null): string {
  return String(email || '').trim().toLowerCase();
}

export function isOfficialAdminAccount(ctx: AdminAccessContext): boolean {
  const cleanEmail = normalizeAccountEmail(ctx.email);
  if (PHASE_1_OFFLINE_ONLY || !SUPABASE_CONNECTED) {
    return cleanEmail === OFFICIAL_ADMIN_EMAIL;
  }
  return ctx.authSource === 'supabase' && Boolean(ctx.canAccessAdminPanel);
}

export function hasCoursePurchaseAccess(ctx: CourseAccessContext): boolean {
  if (isOfficialAdminAccount(ctx)) return true;
  if (PHASE_1_OFFLINE_ONLY || !SUPABASE_CONNECTED) {
    return Boolean(ctx.hasPhase1Entitlement);
  }
  return Boolean(ctx.isEnrolledInWorkspace || ctx.isEnrolledInPaymentSummary);
}

export function canAccessCoursesRoute(ctx: CourseAccessContext): boolean {
  return hasCoursePurchaseAccess(ctx);
}

export function canAccessCertificateRoute(ctx: CertificateAccessContext): boolean {
  if (isOfficialAdminAccount(ctx)) return true;
  if (!hasCoursePurchaseAccess(ctx)) return false;

  if (PHASE_1_OFFLINE_ONLY || !SUPABASE_CONNECTED) {
    return Boolean(ctx.courseCertificateUnlocked);
  }

  if (ctx.canBypassExamForCertificates) return true;
  return Boolean(
    ctx.courseCertificateUnlocked &&
      (ctx.eligibleForServerCertificate || ctx.hasIssuedCertificate || ctx.courseCertificateUnlocked)
  );
}

export function isCourseProtectedRoute(route: string): boolean {
  return COURSE_PROTECTED_ROUTES.has(route);
}

export function isCertificateProtectedRoute(route: string): boolean {
  return CERTIFICATE_PROTECTED_ROUTES.has(route);
}

export function resolveGuardedRoute(
  requestedRoute: string,
  ctx: CertificateAccessContext
): {
  allowed: boolean;
  targetRoute: string;
  reason: 'ok' | 'admin_restricted' | 'course_purchase_required' | 'course_completion_required';
} {
  if (requestedRoute === 'admin' && !isOfficialAdminAccount(ctx)) {
    return { allowed: false, targetRoute: 'home', reason: 'admin_restricted' };
  }

  if (isCourseProtectedRoute(requestedRoute) && !canAccessCoursesRoute(ctx)) {
    return { allowed: false, targetRoute: 'sales', reason: 'course_purchase_required' };
  }

  if (isCertificateProtectedRoute(requestedRoute) && !canAccessCertificateRoute(ctx)) {
    return {
      allowed: false,
      targetRoute: hasCoursePurchaseAccess(ctx) ? 'progress' : 'sales',
      reason: hasCoursePurchaseAccess(ctx)
        ? 'course_completion_required'
        : 'course_purchase_required',
    };
  }

  return { allowed: true, targetRoute: requestedRoute, reason: 'ok' };
}
