import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { registerCourseApiRoutes } from './courseApi';
import { singleSessionManager } from './singleSession';
import { resetDeveloperLatchForTests } from './developerAuth';

process.env.FERVEC_NO_AUTO_LISTEN = '1';

function createStatefulWithdrawalMock() {
  const courseId = '8a3c38ad-d5de-424a-868d-325420b7470b';
  const db: Record<string, Array<Record<string, unknown>>> = {
    courses: [
      {
        id: courseId,
        slug: 'massas-italianas',
        title: 'Massas Italianas',
        cuisine: 'italiana',
        price_cents: 1290,
      },
    ],
    course_modules: [],
    profiles: [
      {
        id: 'u1',
        full_name: 'Aluno Teste V5',
        cpf_masked: '***.111.222-**',
        email: 'aluno.v5@fervec.test',
        ddd: '11',
        phone: '999990000',
      },
    ],
    orders: [
      {
        id: 'ord-fail-retry',
        user_id: 'u1',
        course_id: courseId,
        status: 'paid',
        amount_cents: 1290,
        asaas_payment_id: 'pay_retry_1',
        paid_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      },
      {
        id: 'ord-second-paid',
        user_id: 'u1',
        course_id: courseId,
        status: 'paid',
        amount_cents: 1290,
        asaas_payment_id: 'pay_second_2',
        paid_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
      },
    ],
    payments: [],
    student_enrollments: [
      {
        id: 'enr-1',
        user_id: 'u1',
        course_id: courseId,
        status: 'in_progress',
      },
    ],
    withdrawal_requests: [],
    user_active_sessions: [],
    legal_acceptances: [],
    module_progress: [],
    assessment_attempts: [],
    certificates: [],
  };

  function makeClient(userId: string) {
    return {
      from(table: string) {
        const filters: Array<(r: Record<string, unknown>) => boolean> = [];
        let op: 'select' | 'insert' | 'update' | 'upsert' = 'select';
        let payload: Record<string, unknown> | null = null;
        let limitN: number | null = null;

        function exec() {
          const rows = (db[table] || []).filter((r) => !('user_id' in r) || r.user_id === userId);
          if (op === 'insert' && payload) {
            const newRow = { id: `${table}-${db[table].length + 1}`, ...payload };
            db[table].push(newRow);
            return { data: [newRow], error: null };
          }
          if (op === 'update' && payload) {
            const matches = rows.filter((r) => filters.every((f) => f(r)));
            for (const m of matches) Object.assign(m, payload);
            return { data: matches, error: null };
          }
          let matched = rows.filter((r) => filters.every((f) => f(r)));
          if (limitN !== null) matched = matched.slice(0, limitN);
          return { data: matched, error: null };
        }

        const builder: any = {
          select() {
            return builder;
          },
          insert(p: Record<string, unknown>) {
            op = 'insert';
            payload = p;
            return builder;
          },
          update(p: Record<string, unknown>) {
            op = 'update';
            payload = p;
            return builder;
          },
          eq(k: string, v: unknown) {
            filters.push((r) => r[k] === v);
            return builder;
          },
          neq(k: string, v: unknown) {
            filters.push((r) => r[k] !== v);
            return builder;
          },
          order() {
            return builder;
          },
          limit(n: number) {
            limitN = n;
            return builder;
          },
          async maybeSingle() {
            const res = exec();
            return { data: res.data[0] || null, error: null };
          },
          async single() {
            const res = exec();
            return { data: res.data[0] || null, error: null };
          },
          then(resolve: (v: { data: Record<string, unknown>[]; error: null }) => void) {
            resolve(exec());
          },
        };
        return builder;
      },
      async rpc(fnName: string, args: Record<string, unknown> = {}) {
        if (fnName === 'claim_active_session') {
          const row = {
            user_id: userId,
            session_id: String(args.p_session_id || ''),
            expires_at: args.p_expires_at ?? null,
          };
          const idx = db.user_active_sessions.findIndex((r) => r.user_id === userId);
          if (idx >= 0) db.user_active_sessions[idx] = row;
          else db.user_active_sessions.push(row);
          return { data: row, error: null };
        }
        return { data: null, error: null };
      },
    };
  }

  return { db, makeClient };
}

test('Withdrawal gateway failure records refund_failed, allows retry preserving protocolCode, and keeps enrollment if another paid order exists', async () => {
  resetDeveloperLatchForTests();
  singleSessionManager.resetForTests();

  const { db, makeClient } = createStatefulWithdrawalMock();
  const app = express();
  app.use(express.json());
  registerCourseApiRoutes(app, {
    resolveAuth: async (req) => {
      const uid = String(req.headers['x-test-user'] || '');
      if (!uid) return null;
      return {
        supabase: makeClient(uid) as never,
        user: {
          id: uid,
          email: 'aluno.v5@fervec.test',
          email_confirmed_at: '2026-11-28T00:00:00.000Z',
          created_at: '2026-11-28T00:00:00.000Z',
        } as never,
      };
    },
  });

  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  const prevAsaasKey = process.env.ASAAS_SANDBOX_API_KEY;
  const prevAsaasEnv = process.env.ASAAS_ENVIRONMENT;
  const origFetch = globalThis.fetch;

  let refundAttemptCount = 0;
  try {
    process.env.ASAAS_ENVIRONMENT = 'sandbox';
    process.env.ASAAS_SANDBOX_API_KEY = '$aact_hmlg_test_mock_key';

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('api-sandbox.asaas.com/v3/payments/pay_retry_1/refund')) {
        refundAttemptCount += 1;
        if (refundAttemptCount === 1) {
          return new Response(JSON.stringify({ errors: [{ description: 'Gateway timeout' }] }), {
            status: 502,
          });
        }
        return new Response(JSON.stringify({ id: 'pay_retry_1', status: 'REFUNDED' }), {
          status: 200,
        });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    const claimRes = await origFetch(`${baseUrl}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'u1' },
      body: JSON.stringify({}),
    });
    const claimJson = (await claimRes.json()) as { sessionId: string };
    assert.ok(claimJson.sessionId.startsWith('fv1.'));

    // First attempt: Asaas 502 -> refund_failed + enrollment preserved because ord-second-paid exists
    const w1 = await origFetch(`${baseUrl}/api/orders/ord-fail-retry/withdraw`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': 'u1',
        'x-fervec-session-id': claimJson.sessionId,
      },
      body: JSON.stringify({ reason: 'Desistência' }),
    });
    assert.equal(w1.status, 200);
    const w1Json = (await w1.json()) as {
      protocolCode: string;
      withdrawalStatus: string;
      status: string;
    };
    assert.match(w1Json.protocolCode, /^ARR-[A-F0-9]{8}$/);
    assert.equal(w1Json.withdrawalStatus, 'refund_failed');
    assert.equal(w1Json.status, 'refund_requested');
    assert.equal(db.student_enrollments[0].status, 'in_progress');

    // Check course-summary exposes latestWithdrawal + launchLock
    const summaryRes = await origFetch(`${baseUrl}/api/payments/course-summary`, {
      headers: { 'x-test-user': 'u1', 'x-fervec-session-id': claimJson.sessionId },
    });
    const summaryJson = (await summaryRes.json()) as {
      latestWithdrawal?: { status: string; protocolCode: string } | null;
      launchLock?: { locked: boolean };
    };
    assert.equal(summaryJson.latestWithdrawal?.protocolCode, w1Json.protocolCode);
    assert.equal(summaryJson.latestWithdrawal?.status, 'refund_failed');
    assert.equal(typeof summaryJson.launchLock?.locked, 'boolean');

    // Retry while refund_failed succeeds and preserves original ARR-* protocol
    const w2 = await origFetch(`${baseUrl}/api/orders/ord-fail-retry/withdraw`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': 'u1',
        'x-fervec-session-id': claimJson.sessionId,
      },
      body: JSON.stringify({ reason: 'Retentativa' }),
    });
    assert.equal(w2.status, 200);
    const w2Json = (await w2.json()) as {
      protocolCode: string;
      withdrawalStatus: string;
      status: string;
    };
    assert.equal(w2Json.protocolCode, w1Json.protocolCode);
    assert.equal(w2Json.withdrawalStatus, 'refunded');
    assert.equal(w2Json.status, 'refunded');

    // Subsequent duplicate after refunded is blocked with 409 ALREADY_REQUESTED
    const w3 = await origFetch(`${baseUrl}/api/orders/ord-fail-retry/withdraw`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': 'u1',
        'x-fervec-session-id': claimJson.sessionId,
      },
      body: JSON.stringify({}),
    });
    assert.equal(w3.status, 409);
  } finally {
    globalThis.fetch = origFetch;
    if (prevAsaasKey === undefined) delete process.env.ASAAS_SANDBOX_API_KEY;
    else process.env.ASAAS_SANDBOX_API_KEY = prevAsaasKey;
    if (prevAsaasEnv === undefined) delete process.env.ASAAS_ENVIRONMENT;
    else process.env.ASAAS_ENVIRONMENT = prevAsaasEnv;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('/api/library/book enforces HMAC signed single-session token via shared enforceClaimedSession', async () => {
  singleSessionManager.resetForTests();
  const { makeClient } = createStatefulWithdrawalMock();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fervec-lib-sec-'));
  const fakePdfPath = path.join(tmpDir, 'book.pdf');
  fs.writeFileSync(fakePdfPath, '%PDF-1.4\n%fervec-test\n', 'utf8');

  const { createFervecExpressApp } = await import('../../server');
  const app = createFervecExpressApp({
    privateBookPath: fakePdfPath,
    resolveSupabaseAuth: (async (req: express.Request) => {
      const uid = String(req.headers['x-test-user'] || '');
      if (!uid) return null;
      return {
        supabase: makeClient(uid) as never,
        user: {
          id: uid,
          email: 'aluno.v5@fervec.test',
          email_confirmed_at: '2026-11-28T00:00:00.000Z',
          created_at: '2026-11-28T00:00:00.000Z',
        } as never,
      };
    }) as never,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Unsigned token must return 401 SESSION_INVALID
    const forgedRes = await fetch(`${baseUrl}/api/library/book`, {
      headers: {
        'x-test-user': 'u1',
        'x-fervec-session-id': 'unsigned-forged-token-999',
      },
    });
    assert.equal(forgedRes.status, 401);
    const forgedJson = (await forgedRes.json()) as { code?: string };
    assert.equal(forgedJson.code, 'SESSION_INVALID');

    // Claim legitimate session, then access /api/library/book with entitlement
    const claimRes = await fetch(`${baseUrl}/api/session/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-test-user': 'u1' },
      body: JSON.stringify({}),
    });
    const claimJson = (await claimRes.json()) as { sessionId: string };
    const bookRes = await fetch(`${baseUrl}/api/library/book`, {
      headers: {
        'x-test-user': 'u1',
        'x-fervec-session-id': claimJson.sessionId,
      },
    });
    assert.equal(bookRes.status, 200);
    assert.equal(bookRes.headers.get('content-type'), 'application/pdf');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Legal consolidated HTML document matches platform runtime truth (R$ 0 chef, R$ 12,90, session keys, conditional cards)', () => {
  const htmlPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/fervec_x5f_gastronomia_x5f_documento_x5f_unico__1___1__f38fd1c7.html'
  );
  const html = fs.readFileSync(htmlPath, 'utf8');
  assert.equal(html.includes('IA só para imagens'), false);
  assert.equal(html.includes('*Valor referencial de catálogo'), false);
  assert.equal(html.includes('Pendente de confirmação comercial'), false);
  assert.equal(html.includes('x-fervec-session-id / fervec_session'), false);
  assert.ok(html.includes('Chef em texto R$ 0 + 4 vozes nativas'));
  assert.ok(html.includes('R$ 12,90'));
  assert.ok(html.includes('FERVEC_ALLOW_PAID_AI=false'));
});

test('Admin governance view formats structured launchLock blockers cleanly without [object Object]', async () => {
  const { renderAdminDashboard } = await import('../components/adminView');
  const { evaluateProductionLaunchLock } = await import('./coursePricing');
  const launchLock = evaluateProductionLaunchLock({});
  const html = renderAdminDashboard({
    activeTab: 'overview',
    mobileMenuOpen: false,
    adminDisplayName: 'Admin',
    adminEmail: 'admin@fervec.test',
    accounts: [],
    coupons: [],
    demoOrders: [],
    activities: [],
    courseProgress: {
      overallPct: 0,
      completedModulesCount: 0,
      inProgressModulesCount: 0,
      availableModulesCount: 1,
      lockedModulesCount: 5,
      modules: [],
      certificateEligible: false,
    } as never,
    assessments: [],
    couponDraft: {
      code: '',
      discountPercent: 10,
      validityDays: 7,
      maxUses: 100,
      courseScope: 'massas-italianas',
    },
    voiceConfig: { voiceId: 'antonio', speed: 1, pitch: 1 } as never,
    voiceTestPhrase: 'Teste de voz',
    voiceStatusLabel: 'Pronto',
    availableVoices: [],
    serverTelemetry: {
      launchLock,
      priceConfirmation: { confirmed: false, note: 'Aguarda' },
    },
  });
  assert.equal(html.includes('[object Object]'), false);
  assert.ok(html.includes('FERVEC_PRICE_CONFIRMED'));
});
