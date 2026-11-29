import crypto from 'node:crypto';

export interface ActiveSessionRecord {
  userId: string;
  sessionId: string;
  token: string;
  createdAt: string;
  claimedAt: string;
  lastSeenAt: string;
  expiresAt: string;
  expiresAtMs: number;
  deviceLabel?: string;
}

export interface ClaimSessionOptions {
  providedTokenOrId?: string | null;
  deviceLabel?: string;
  preserveIfValid?: boolean;
  dbSession?: {
    sessionId?: string | null;
    expiresAt?: string | null;
  } | null;
}

export type SessionVerificationResult =
  | {
      ok: true;
      sessionId: string;
      token: string;
      expiresAt: string;
    }
  | {
      ok: false;
      code:
        | 'SESSION_REQUIRED'
        | 'SESSION_INVALID'
        | 'SESSION_EXPIRED'
        | 'SESSION_SUPERSEDED';
      message: string;
    };

export interface VerifiedTokenPayload {
  sid: string;
  expMs: number;
  token: string;
}

const TOKEN_PREFIX = 'fv1';
const DUMMY_SESSION_IDS = new Set([
  'server-session',
  'browser-session',
  'guest',
  'undefined',
  'null',
]);
const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');
let warnedMissingSecret = false;

export function resolveSessionSecret(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): string {
  const configured = String(env.FERVEC_SESSION_SECRET || '').trim();
  if (configured.length >= 16) {
    return configured;
  }
  if (
    !warnedMissingSecret &&
    String(env.NODE_ENV || '').trim().toLowerCase() === 'production'
  ) {
    warnedMissingSecret = true;
    console.warn(
      '[FerveC Security] FERVEC_SESSION_SECRET ausente; usando segredo efêmero em memória.'
    );
  }
  return configured ? `${configured}:${EPHEMERAL_FALLBACK_SECRET}` : EPHEMERAL_FALLBACK_SECRET;
}

export function resolveSessionTtlSeconds(
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): number {
  const raw = Number(env.FERVEC_SESSION_TTL_SECONDS || 86400);
  if (!Number.isFinite(raw)) return 86400;
  return Math.min(2592000, Math.max(300, Math.round(raw)));
}

function constantTimeEqualsB64Url(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

class SingleActiveSessionManager {
  private readonly sessions = new Map<string, ActiveSessionRecord>();

  public normalizeUserKey(userId: string): string {
    return String(userId || '').trim().toLowerCase();
  }

  public createSessionId(): string {
    return crypto.randomUUID();
  }

  public signSessionToken(
    userId: string,
    sessionId: string,
    expiresAtMs: number,
    env?: Record<string, string | undefined>
  ): string {
    const key = this.normalizeUserKey(userId);
    const payload = `${key}:${sessionId}:${expiresAtMs}`;
    const sig = crypto
      .createHmac('sha256', resolveSessionSecret(env))
      .update(payload)
      .digest('base64url');
    return `${TOKEN_PREFIX}.${sessionId}.${expiresAtMs}.${sig}`;
  }

  public verifySignedSessionToken(
    userId: string,
    rawToken: string | null | undefined,
    nowMs = Date.now(),
    env?: Record<string, string | undefined>
  ):
    | { ok: true; data: VerifiedTokenPayload }
    | {
        ok: false;
        code: 'SESSION_REQUIRED' | 'SESSION_INVALID' | 'SESSION_EXPIRED';
        message: string;
      } {
    const key = this.normalizeUserKey(userId);
    const clean = String(rawToken || '').trim();
    if (!key || !clean || DUMMY_SESSION_IDS.has(clean.toLowerCase())) {
      return {
        ok: false,
        code: 'SESSION_REQUIRED',
        message:
          'Identificador de sessão ativa obrigatório. Faça login novamente para continuar.',
      };
    }

    const parts = clean.split('.');
    if (parts.length !== 4 || parts[0] !== TOKEN_PREFIX) {
      return {
        ok: false,
        code: 'SESSION_INVALID',
        message:
          'Token de sessão inválido ou não assinado pelo servidor. Faça login novamente.',
      };
    }

    const [, sid, expRaw, providedSig] = parts;
    if (
      !sid ||
      sid.length < 16 ||
      sid.length > 64 ||
      !/^[A-Za-z0-9_-]+$/.test(sid) ||
      !/^\d{10,16}$/.test(expRaw) ||
      !providedSig
    ) {
      return {
        ok: false,
        code: 'SESSION_INVALID',
        message: 'Token de sessão malformado. Faça login novamente.',
      };
    }

    const expMs = Number(expRaw);
    const expectedSig = crypto
      .createHmac('sha256', resolveSessionSecret(env))
      .update(`${key}:${sid}:${expMs}`)
      .digest('base64url');

    if (!constantTimeEqualsB64Url(providedSig, expectedSig)) {
      return {
        ok: false,
        code: 'SESSION_INVALID',
        message:
          'Assinatura de sessão inválida ou pertencente a outra conta. Faça login novamente.',
      };
    }

    if (!Number.isFinite(expMs) || nowMs >= expMs) {
      return {
        ok: false,
        code: 'SESSION_EXPIRED',
        message: 'Sua sessão expirou por segurança. Faça login novamente para continuar.',
      };
    }

    return {
      ok: true,
      data: { sid, expMs, token: clean },
    };
  }

  public activateSession(
    userId: string,
    optsOrSid?: string | ClaimSessionOptions | null,
    deviceLabelArg = '',
    env?: Record<string, string | undefined>
  ): ActiveSessionRecord & { preserved?: boolean } {
    const key = this.normalizeUserKey(userId);
    const opts: ClaimSessionOptions =
      typeof optsOrSid === 'string' || optsOrSid === undefined || optsOrSid === null
        ? { providedTokenOrId: optsOrSid, deviceLabel: deviceLabelArg }
        : optsOrSid;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const existing = this.sessions.get(key);

    if (opts.preserveIfValid && opts.providedTokenOrId) {
      const verified = this.verifySignedSessionToken(
        key,
        opts.providedTokenOrId,
        nowMs,
        env
      );
      if (verified.ok) {
        const dbMatches =
          !opts.dbSession?.sessionId ||
          opts.dbSession.sessionId === verified.data.sid;
        const dbExpired =
          opts.dbSession?.expiresAt &&
          Number.isFinite(Date.parse(opts.dbSession.expiresAt)) &&
          Date.parse(opts.dbSession.expiresAt) <= nowMs;

        if (dbMatches && !dbExpired) {
          if (existing && existing.sessionId === verified.data.sid && existing.expiresAtMs > nowMs) {
            existing.lastSeenAt = nowIso;
            return { ...existing, preserved: true };
          }
          if (existing === undefined && opts.dbSession?.sessionId === verified.data.sid) {
            const hydrated: ActiveSessionRecord = {
              userId: key,
              sessionId: verified.data.sid,
              token: verified.data.token,
              createdAt: nowIso,
              claimedAt: nowIso,
              lastSeenAt: nowIso,
              expiresAt: opts.dbSession.expiresAt || new Date(verified.data.expMs).toISOString(),
              expiresAtMs: verified.data.expMs,
              ...(opts.deviceLabel ? { deviceLabel: opts.deviceLabel } : {}),
            };
            this.sessions.set(key, hydrated);
            return { ...hydrated, preserved: true };
          }
        }
      }
    }

    const ttlMs = resolveSessionTtlSeconds(env) * 1000;
    const expiresAtMs = nowMs + ttlMs;
    const expiresAt = new Date(expiresAtMs).toISOString();

    let sessionId = this.createSessionId();
    if (
      typeof opts.providedTokenOrId === 'string' &&
      opts.providedTokenOrId.trim().length >= 16 &&
      opts.providedTokenOrId.trim().length <= 64 &&
      /^[A-Za-z0-9_-]+$/.test(opts.providedTokenOrId.trim()) &&
      !DUMMY_SESSION_IDS.has(opts.providedTokenOrId.trim().toLowerCase())
    ) {
      sessionId = opts.providedTokenOrId.trim();
    }

    const token = this.signSessionToken(key, sessionId, expiresAtMs, env);
    const record: ActiveSessionRecord = {
      userId: key,
      sessionId,
      token,
      createdAt: nowIso,
      claimedAt: nowIso,
      lastSeenAt: nowIso,
      expiresAt,
      expiresAtMs,
      ...(opts.deviceLabel ? { deviceLabel: opts.deviceLabel } : {}),
    };
    // Atomic replacement: previous device sessionId is invalidated immediately.
    this.sessions.set(key, record);
    return { ...record, preserved: false };
  }

  public claimSession(
    userId: string,
    optsOrSid?: string | ClaimSessionOptions | null,
    deviceLabel = '',
    env?: Record<string, string | undefined>
  ): ActiveSessionRecord & { preserved?: boolean } {
    return this.activateSession(userId, optsOrSid, deviceLabel, env);
  }

  public verifySession(
    userId: string,
    presentedToken?: string | null,
    options?: {
      dbSessionId?: string | null;
      dbExpiresAt?: string | null;
      dbUnavailable?: boolean;
      nowMs?: number;
      env?: Record<string, string | undefined>;
    }
  ): SessionVerificationResult {
    const key = this.normalizeUserKey(userId);
    if (!key) {
      return {
        ok: false,
        code: 'SESSION_REQUIRED',
        message: 'Identidade de usuário ausente.',
      };
    }

    const nowMs = options?.nowMs ?? Date.now();
    const tokenCheck = this.verifySignedSessionToken(
      key,
      presentedToken,
      nowMs,
      options?.env
    );
    if (!tokenCheck.ok) {
      return tokenCheck;
    }

    const { sid, expMs, token } = tokenCheck.data;

    if (options?.dbSessionId) {
      if (options.dbExpiresAt) {
        const dbExpMs = Date.parse(options.dbExpiresAt);
        if (Number.isFinite(dbExpMs) && nowMs >= dbExpMs) {
          this.sessions.delete(key);
          return {
            ok: false,
            code: 'SESSION_EXPIRED',
            message: 'Sua sessão expirou por segurança. Faça login novamente.',
          };
        }
      }

      if (options.dbSessionId !== sid) {
        // Hydrate in-memory pointer from DB authoritative active session
        this.sessions.set(key, {
          userId: key,
          sessionId: options.dbSessionId,
          token: '',
          createdAt: new Date(nowMs).toISOString(),
          claimedAt: new Date(nowMs).toISOString(),
          lastSeenAt: new Date(nowMs).toISOString(),
          expiresAt:
            options.dbExpiresAt ||
            new Date(nowMs + resolveSessionTtlSeconds(options?.env) * 1000).toISOString(),
          expiresAtMs: options.dbExpiresAt
            ? Date.parse(options.dbExpiresAt) || nowMs + 86400_000
            : nowMs + 86400_000,
        });
        return {
          ok: false,
          code: 'SESSION_SUPERSEDED',
          message:
            'Sua conta entrou em outro dispositivo ou navegador. Apenas 1 sessão simultânea é permitida; faça login novamente aqui para continuar.',
        };
      }
    }

    const existing = this.sessions.get(key);
    if (!existing) {
      // On cold-start, ONLY restore memory if DB explicitly confirms this exact sid is the active session.
      if (options?.dbSessionId && options.dbSessionId === sid) {
        const hydrated: ActiveSessionRecord = {
          userId: key,
          sessionId: sid,
          token,
          createdAt: new Date(nowMs).toISOString(),
          claimedAt: new Date(nowMs).toISOString(),
          lastSeenAt: new Date(nowMs).toISOString(),
          expiresAt: options.dbExpiresAt || new Date(expMs).toISOString(),
          expiresAtMs: expMs,
        };
        this.sessions.set(key, hydrated);
        return {
          ok: true,
          sessionId: sid,
          token,
          expiresAt: hydrated.expiresAt,
        };
      }

      return {
        ok: false,
        code: 'SESSION_REQUIRED',
        message:
          'Nenhuma sessão ativa registrada para esta conta. Faça login novamente para continuar.',
      };
    }

    if (existing.expiresAtMs <= nowMs) {
      this.sessions.delete(key);
      return {
        ok: false,
        code: 'SESSION_EXPIRED',
        message: 'Sua sessão expirou por segurança. Faça login novamente para continuar.',
      };
    }

    if (existing.sessionId !== sid) {
      return {
        ok: false,
        code: 'SESSION_SUPERSEDED',
        message:
          'Sua conta entrou em outro dispositivo ou navegador. Apenas 1 sessão simultânea é permitida; faça login novamente aqui para continuar.',
      };
    }

    existing.lastSeenAt = new Date(nowMs).toISOString();
    return {
      ok: true,
      sessionId: existing.sessionId,
      token,
      expiresAt: existing.expiresAt,
    };
  }

  public revokeSession(
    userId: string,
    presentedTokenOrSid?: string | null,
    env?: Record<string, string | undefined>
  ): { cleared: boolean; sessionId?: string } {
    const key = this.normalizeUserKey(userId);
    if (!key) return { cleared: false };
    if (!presentedTokenOrSid) {
      this.sessions.delete(key);
      return { cleared: true };
    }

    const trimmed = String(presentedTokenOrSid).trim();
    const verified = this.verifySignedSessionToken(key, trimmed, Date.now(), env);
    const targetSid = verified.ok ? verified.data.sid : null;
    if (!targetSid) {
      return { cleared: false };
    }

    const existing = this.sessions.get(key);
    if (!existing || existing.sessionId === targetSid) {
      this.sessions.delete(key);
      return { cleared: true, sessionId: targetSid };
    }
    return { cleared: false };
  }

  public clearSession(
    userId: string,
    presentedTokenOrSid?: string | null,
    env?: Record<string, string | undefined>
  ): { cleared: boolean; sessionId?: string } {
    return this.revokeSession(userId, presentedTokenOrSid, env);
  }

  public getActiveSession(userId: string): ActiveSessionRecord | null {
    return this.sessions.get(this.normalizeUserKey(userId)) || null;
  }

  public getActiveCount(): number {
    return this.sessions.size;
  }

  public resetForTests(): void {
    this.sessions.clear();
  }
}

export const singleSessionManager = new SingleActiveSessionManager();
