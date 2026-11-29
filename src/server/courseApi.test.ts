import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { PDFDocument } from 'pdf-lib';
import { registerCourseApiRoutes } from './courseApi';
import { resetDeveloperLatchForTests } from './developerAuth';
import { singleSessionManager } from './singleSession';
import { exam } from '../data/courseData';

function sessionHeaders(uid: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    'x-test-user': uid,
    'x-fervec-session-id': `sess-${uid}-12345678`,
    ...extra,
  };
}

type Row = Record<string, unknown>;

// Minimal stateful Supabase mock with strict per-user RLS semantics matching PostgreSQL tables
function createMockSupabaseDb() {
  const courseId = '8a3c38ad-d5de-424a-868d-325420b7470b';
  const frenchCourseId = '10703c7c-464d-40c2-8d14-4098494bf53a';
  const brazilCourseId = '22203c7c-464d-40c2-8d14-4098494bf53b';
  const storageUploads: Array<{ bucket: string; path: string; size: number; userId: string }> = [];
  const db: Record<string, Row[]> = {
    courses: [
      {
        id: courseId,
        slug: 'massas-italianas',
        title: 'Massas Italianas',
        cuisine: 'italiana',
        subtitle: 'A arte clássica das massas',
        description: 'Curso de 6 módulos',
        chef_name: 'Chef CREMONESE',
        level: 'Iniciante a intermediário',
      },
      {
        id: frenchCourseId,
        slug: 'cozinha-francesa',
        title: 'Cozinha Francesa',
        cuisine: 'francesa',
        subtitle: 'Bases clássicas e molhos franceses',
        description: 'Módulo em preparação',
        chef_name: 'Chef CREMONESE',
        level: 'Intermediário',
        estimated_minutes: 90,
      },
      {
        id: brazilCourseId,
        slug: 'cozinha-brasileira',
        title: 'Cozinha Brasileira',
        cuisine: 'brasileira',
        subtitle: 'Sabores regionais',
        description: 'Curso adicional',
        chef_name: 'Chef CREMONESE',
        level: 'Iniciante',
        estimated_minutes: 120,
      },
    ],
    course_modules: [
      { id: 'm1', course_id: courseId, module_key: 'carbonara', module_order: 1, title: 'Tipos de Massas', recipe_title: 'Carbonara', total_steps: 6, duration_label: '25–30 min', level: 'Iniciante' },
      { id: 'm2', course_id: courseId, module_key: 'alfredo', module_order: 2, title: 'Massas Frescas', recipe_title: 'Alfredo', total_steps: 7, duration_label: '25–35 min', level: 'Intermediária' },
      { id: 'm3', course_id: courseId, module_key: 'arrabbiata', module_order: 3, title: 'Massas Recheadas', recipe_title: 'Arrabbiata', total_steps: 7, duration_label: '30–40 min', level: 'Fácil' },
      { id: 'm4', course_id: courseId, module_key: 'pesto', module_order: 4, title: 'Molhos I', recipe_title: 'Pesto', total_steps: 7, duration_label: '20–30 min', level: 'Fácil' },
      { id: 'm5', course_id: courseId, module_key: 'ragù', module_order: 5, title: 'Molhos II', recipe_title: 'Ragù', total_steps: 8, duration_label: '90–120 min', level: 'Avançada' },
      { id: 'm6', course_id: courseId, module_key: 'sauces', module_order: 6, title: 'Especiais', recipe_title: 'Pomodoro & Burro', total_steps: 6, duration_label: '20–30 min', level: 'Iniciante' },
    ],
    profiles: [
      {
        id: 'user-a',
        full_name: 'Ana Carolina Souza',
        cpf_masked: '***.456.789-**',
        cpf_hash: 'hash-a',
        birth_date: '10/05/1995',
        age: 31,
        email: 'ana@fervec.test',
        ddd: '11',
        phone: '98888-7777',
        whatsapp_opt_in: true,
        email_opt_in: true,
      },
      {
        id: 'user-b',
        full_name: 'Bruno Henrique Lima',
        cpf_masked: '***.111.222-**',
        cpf_hash: 'hash-b',
        birth_date: '20/08/1992',
        age: 34,
        email: 'bruno@fervec.test',
        ddd: '21',
        phone: '97777-6666',
        whatsapp_opt_in: false,
        email_opt_in: false,
      },
      {
        id: 'dev-user',
        full_name: 'Desenvolvedor FerveC',
        cpf_masked: '***.722.209-**',
        cpf_hash: '14be35054df0cc5de11bc8a02374f8efc4f49aa6d273cce14c1404ce386f71cc',
        birth_date: '01/01/1995',
        age: 31,
        email: 'dev@fervec.test',
        ddd: '11',
        phone: '99999-0000',
        whatsapp_opt_in: true,
        email_opt_in: true,
      },
      {
        id: 'spoof-user',
        full_name: 'Tentativa Spoof',
        cpf_masked: '***.722.209-**',
        cpf_hash: '14be35054df0cc5de11bc8a02374f8efc4f49aa6d273cce14c1404ce386f71cc',
        birth_date: '01/01/1998',
        age: 28,
        email: 'spoof@fervec.test',
        ddd: '11',
        phone: '91111-0000',
        whatsapp_opt_in: false,
        email_opt_in: false,
      },
      {
        id: 'owner-email',
        full_name: 'FerveC Gastronomia',
        cpf_masked: '***.***.***-**',
        cpf_hash: null,
        birth_date: '01/01/2000',
        age: 18,
        email: 'fervecrgastronomia@gmail.com',
        ddd: '11',
        phone: '98888-0000',
        whatsapp_opt_in: true,
        email_opt_in: true,
      },
      {
        id: 'revoked-gabriel',
        full_name: 'Gabriel Cremonese',
        cpf_masked: '***.333.444-**',
        cpf_hash: 'old-admin-hash',
        birth_date: '01/01/1995',
        age: 31,
        email: 'gabrielcremonesee@gmail.com',
        ddd: '11',
        phone: '97777-0000',
        whatsapp_opt_in: false,
        email_opt_in: false,
      },
    ],
    student_enrollments: [],
    module_progress: [],
    assessment_attempts: [],
    certificates: [],
    orders: [
      {
        id: 'ord-paid-a',
        user_id: 'user-a',
        course_id: courseId,
        status: 'paid',
        amount_cents: 1290,
        asaas_payment_id: 'pay_seed_a',
        paid_at: '2026-11-15T12:00:00.000Z',
        created_at: '2026-11-15T11:55:00.000Z',
      },
      {
        id: 'ord-paid-b',
        user_id: 'user-b',
        course_id: courseId,
        status: 'paid',
        amount_cents: 1290,
        asaas_payment_id: 'pay_seed_b',
        paid_at: '2026-11-15T12:00:00.000Z',
        created_at: '2026-11-15T11:55:00.000Z',
      },
    ],
    payments: [],
    user_active_sessions: [],
    legal_acceptances: [],
    withdrawal_requests: [],
    coupons: [],
  };

  let idSeq = 1;

  function makeClientForUser(userId: string) {
    function from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let orderCol: string | null = null;
      let orderAsc = true;
      let limitNum: number | null = null;
      let op: 'select' | 'insert' | 'update' | 'upsert' = 'select';
      let payloadData: Row | null = null;

      function applyRls(rows: Row[]): Row[] {
        if (table === 'courses' || table === 'course_modules' || table === 'coupons') return rows;
        if (table === 'profiles') return rows.filter((r) => r.id === userId);
        return rows.filter((r) => r.user_id === userId);
      }

      const builder: Record<string, unknown> = {
        select() {
          return builder;
        },
        eq(col: string, val: unknown) {
          filters.push((r) => r[col] === val);
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          orderCol = col;
          orderAsc = opts?.ascending !== false;
          return builder;
        },
        limit(n: number) {
          limitNum = n;
          return builder;
        },
        insert(row: Row) {
          op = 'insert';
          payloadData = { id: `${table}-${idSeq++}`, ...row };
          db[table].push(payloadData);
          return builder;
        },
        update(patch: Row) {
          op = 'update';
          payloadData = patch;
          return builder;
        },
        upsert(row: Row) {
          op = 'upsert';
          const idx = db[table].findIndex((r) => r.id === row.id);
          if (idx >= 0) {
            db[table][idx] = { ...db[table][idx], ...row };
            payloadData = db[table][idx];
          } else {
            payloadData = { ...row };
            db[table].push(payloadData);
          }
          return builder;
        },
        maybeSingle() {
          const rows = execute();
          return Promise.resolve({ data: rows.data[0] ?? null, error: null });
        },
        single() {
          const rows = execute();
          return Promise.resolve({
            data: rows.data[0] ?? null,
            error: rows.data[0] ? null : { message: 'Row not found' },
          });
        },
        then(resolve: (val: { data: Row[]; error: null }) => void) {
          resolve(execute());
        },
      };

      function execute(): { data: Row[]; error: null } {
        if (op === 'insert' || op === 'upsert') {
          return { data: payloadData ? [payloadData] : [], error: null };
        }
        if (op === 'update' && payloadData) {
          const targets = applyRls(db[table]).filter((r) => filters.every((f) => f(r)));
          for (const t of targets) {
            Object.assign(t, payloadData);
          }
          return { data: targets, error: null };
        }
        let rows = applyRls(db[table]).filter((r) => filters.every((f) => f(r)));
        if (orderCol) {
          const col = orderCol;
          rows = rows.slice().sort((a, b) => {
            const av = String(a[col] ?? '');
            const bv = String(b[col] ?? '');
            return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
          });
        }
        if (limitNum !== null) rows = rows.slice(0, limitNum);
        return { data: rows, error: null };
      }

      return builder;
    }

    return {
      from,
      async rpc(fnName: string, args: Record<string, unknown> = {}) {
        if (fnName === 'claim_active_session') {
          const idx = db.user_active_sessions.findIndex((r) => r.user_id === userId);
          const row = {
            user_id: userId,
            session_id: String(args.p_session_id || ''),
            device_hint: args.p_device_hint ?? null,
            updated_at: new Date().toISOString(),
          };
          if (idx >= 0) db.user_active_sessions[idx] = row;
          else db.user_active_sessions.push(row);
          return { data: row, error: null };
        }
        if (fnName === 'clear_active_session') {
          const targetSid = String(args.p_session_id || '');
          db.user_active_sessions = db.user_active_sessions.filter(
            (r) => !(r.user_id === userId && r.session_id === targetSid)
          );
          return { data: true, error: null };
        }
        return { data: null, error: null };
      },
      storage: {
        from(bucket: string) {
          return {
            async upload(path: string, bytes: Uint8Array) {
              storageUploads.push({
                bucket,
                path,
                size: bytes.byteLength,
                userId,
              });
              return { data: { path }, error: null };
            },
          };
        },
      },
    };
  }

  return { db, storageUploads, makeClientForUser };
}

test('End-to-end DB, exam grading, certificate auto-release, PDF, failed student block, 2nd copy, and cross-user isolation', async () => {
  const { db, storageUploads, makeClientForUser } = createMockSupabaseDb();
  const app = express();
  app.use(express.json());

  resetDeveloperLatchForTests();
  singleSessionManager.resetForTests();
  registerCourseApiRoutes(app, {
    resolveAuth: async (req) => {
      const uid = req.headers['x-test-user'] as string | undefined;
      if (!uid) return null;
      return {
        supabase: makeClientForUser(uid) as never,
        user: {
          id: uid,
          email:
            uid === 'dev-user'
              ? 'dev@fervec.test'
              : uid === 'owner-email'
                ? 'fervecrgastronomia@gmail.com'
                : uid === 'revoked-gabriel'
                  ? 'gabrielcremonesee@gmail.com'
                  : uid === 'spoof-user'
                    ? 'spoof@fervec.test'
                    : uid === 'user-a'
                      ? 'ana@fervec.test'
                      : uid === 'user-unpaid'
                        ? 'unpaid@fervec.test'
                        : 'bruno@fervec.test',
          created_at:
            uid === 'spoof-user' || uid === 'owner-email'
              ? '2026-11-18T10:00:00.000Z'
              : '2026-11-15T12:00:00.000Z',
          email_confirmed_at: '2026-11-18T10:05:00.000Z',
          app_metadata:
            uid === 'revoked-gabriel'
              ? { role: 'developer_admin', fervec_developer: true }
              : {},
          user_metadata: {},
        } as never,
      };
    },
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Test 1: Registration/profile data recovered per authenticated user + exact non-rounded workload
    const wsA = await fetch(`${baseUrl}/api/workspace/state`, {
      headers: sessionHeaders('user-a'),
    });
    assert.equal(wsA.status, 200);
    const wsAData = (await wsA.json()) as Record<string, any>;
    assert.equal(wsAData.profile.full_name, 'Ana Carolina Souza');
    assert.equal(wsAData.profile.cpf_masked, '***.456.789-**');
    assert.equal(wsAData.workloadMinutes, 248);
    assert.equal(wsAData.workloadLabel, '4 horas e 8 minutos');
    assert.equal(wsAData.eligibleForCertificate, false);
    assert.equal(wsAData.certificate, null);
    assert.deepEqual(wsAData.certificates, []);

    // Sync Student A module steps & review (partial course: only module 1 of 6)
    const syncA = await fetch(`${baseUrl}/api/progress/sync`, {
      method: 'POST',
      headers: sessionHeaders('user-a', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        moduleKey: 'carbonara',
        currentStage: 5,
        doneSteps: [0, 1, 2, 3, 4, 5],
        reviewDone: true,
        lessonFinished: true,
        workFinished: true,
      }),
    });
    assert.equal(syncA.status, 200);

    // Test 2: Passing only 1 module's exam MUST NOT unlock certificate (remaining 5 modules pending)
    const passingAnswers = exam.map((q) => q.correct);
    const partialPassRes = await fetch(`${baseUrl}/api/assessments/submit`, {
      method: 'POST',
      headers: sessionHeaders('user-a', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        moduleKey: 'carbonara',
        attemptType: 'exam',
        answers: passingAnswers,
      }),
    });
    assert.equal(partialPassRes.status, 200);
    const partialPassJson = (await partialPassRes.json()) as Record<string, any>;
    assert.equal(partialPassJson.score, 100);
    assert.equal(partialPassJson.passed, true);
    assert.equal(partialPassJson.certificateUnlocked, false);
    assert.equal(partialPassJson.certificate, null);
    assert.equal(db.certificates.length, 0);

    const blockedPartialIssue = await fetch(`${baseUrl}/api/certificates/issue`, {
      method: 'POST',
      headers: sessionHeaders('user-a', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ courseSlug: 'massas-italianas' }),
    });
    assert.equal(blockedPartialIssue.status, 403);

    // Test 3: Student A completes ALL 6 modules (steps, work, review, exam >= 70%) -> auto certificate unlocked
    for (const mod of db.course_modules) {
      if (mod.module_key === 'carbonara') continue;
      const totalSteps = Number(mod.total_steps || 6);
      const doneSteps = Array.from({ length: totalSteps }, (_, idx) => idx);
      await fetch(`${baseUrl}/api/progress/sync`, {
        method: 'POST',
        headers: sessionHeaders('user-a', { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          moduleKey: mod.module_key,
          currentStage: totalSteps - 1,
          doneSteps,
          reviewDone: true,
          lessonFinished: true,
          workFinished: true,
        }),
      });
      await fetch(`${baseUrl}/api/assessments/submit`, {
        method: 'POST',
        headers: sessionHeaders('user-a', { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          moduleKey: mod.module_key,
          attemptType: 'work',
          answers: [0, 0, 0, 0, 0, 0],
        }),
      });
    }

    for (const modKey of ['alfredo', 'arrabbiata', 'pesto', 'ragù']) {
      const mRes = await fetch(`${baseUrl}/api/assessments/submit`, {
        method: 'POST',
        headers: sessionHeaders('user-a', { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          moduleKey: modKey,
          attemptType: 'exam',
          answers: passingAnswers,
        }),
      });
      assert.equal(mRes.status, 200);
      const mJson = (await mRes.json()) as Record<string, any>;
      assert.equal(mJson.passed, true);
      assert.equal(mJson.certificateUnlocked, false);
    }

    const passRes = await fetch(`${baseUrl}/api/assessments/submit`, {
      method: 'POST',
      headers: sessionHeaders('user-a', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        moduleKey: 'sauces',
        attemptType: 'exam',
        answers: passingAnswers,
      }),
    });
    assert.equal(passRes.status, 200);
    const passJson = (await passRes.json()) as Record<string, any>;
    assert.equal(passJson.score, 100);
    assert.equal(passJson.passed, true);
    assert.equal(passJson.certificateUnlocked, true);
    assert.ok(passJson.certificate?.certificate_code);
    assert.equal(passJson.certificate.student_name_snapshot, 'Ana Carolina Souza');
    assert.equal(passJson.certificate.course_title_snapshot, 'Massas Italianas');
    assert.equal(passJson.certificate.cpfMasked, '***.456.789-**');
    assert.equal(passJson.certificate.workloadMinutes, 248);
    assert.equal(passJson.certificate.workloadLabel, '4 horas e 8 minutos');

    const certCodeA = passJson.certificate.certificate_code as string;
    assert.equal(db.certificates.length, 1);

    // Verify GET /api/certificates returns Student A's certificate list (regular student, not just admin)
    const listCertsARes = await fetch(`${baseUrl}/api/certificates`, {
      headers: sessionHeaders('user-a'),
    });
    assert.equal(listCertsARes.status, 200);
    const listCertsA = (await listCertsARes.json()) as Record<string, any>;
    assert.equal(listCertsA.certificates.length, 1);
    assert.equal(listCertsA.certificates[0].certificate_code, certCodeA);
    assert.equal(listCertsA.certificates[0].workloadLabel, '4 horas e 8 minutos');

    // Backdate Student A completion_at in DB to verify completionDate != issued_at is preserved
    const enrollA = db.student_enrollments.find((e) => e.user_id === 'user-a');
    assert.ok(enrollA);
    enrollA.completed_at = '2026-10-05T15:30:00.000Z';

    const listCertsAAfterDate = await fetch(`${baseUrl}/api/certificates`, {
      headers: sessionHeaders('user-a'),
    });
    const listCertsADated = (await listCertsAAfterDate.json()) as Record<string, any>;
    assert.equal(listCertsADated.certificates[0].completionDate, '05/10/2026');

    // Test 4: Generate & download real PDF certificate for Student A + verify Storage upload invocation
    const pdfRes = await fetch(`${baseUrl}/api/certificates/${certCodeA}/pdf`, {
      headers: sessionHeaders('user-a'),
    });
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');
    const parsedPdf = await PDFDocument.load(pdfBuf);
    assert.equal(parsedPdf.getPageCount(), 1);
    assert.ok(
      storageUploads.some(
        (u) => u.bucket === 'certificates' && u.path === `user-a/${certCodeA}.pdf` && u.size > 50_000
      )
    );

    // Test 6: 2nd copy (2ª via) & concurrent requests return existing certificate WITHOUT duplicates
    const [concurrent1, concurrent2] = await Promise.all([
      fetch(`${baseUrl}/api/certificates/issue`, {
        method: 'POST',
        headers: sessionHeaders('user-a', { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ courseSlug: 'massas-italianas' }),
      }),
      fetch(`${baseUrl}/api/certificates/issue`, {
        method: 'POST',
        headers: sessionHeaders('user-a', { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ courseSlug: 'massas-italianas' }),
      }),
    ]);
    assert.equal(concurrent1.status, 200);
    assert.equal(concurrent2.status, 200);
    const secondIssueJson = (await concurrent1.json()) as Record<string, any>;
    assert.equal(secondIssueJson.alreadyIssued, true);
    assert.equal(secondIssueJson.certificate.certificate_code, certCodeA);
    assert.equal(db.certificates.length, 1);
    assert.equal(secondIssueJson.certificates.length, 1);

    // Test 5: Student B completes module & FAILS exam (< 70%) -> blocked from issuing/downloading certificate
    await fetch(`${baseUrl}/api/progress/sync`, {
      method: 'POST',
      headers: sessionHeaders('user-b', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        moduleKey: 'carbonara',
        currentStage: 5,
        doneSteps: [0, 1, 2, 3, 4, 5],
        reviewDone: true,
        lessonFinished: true,
        workFinished: false,
      }),
    });
    const failingAnswers = exam.map((q) => (q.correct + 1) % 4); // 0%
    const failRes = await fetch(`${baseUrl}/api/assessments/submit`, {
      method: 'POST',
      headers: sessionHeaders('user-b', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        moduleKey: 'carbonara',
        attemptType: 'exam',
        answers: failingAnswers,
      }),
    });
    assert.equal(failRes.status, 200);
    const failJson = (await failRes.json()) as Record<string, any>;
    assert.equal(failJson.score, 0);
    assert.equal(failJson.passed, false);
    assert.equal(failJson.certificateUnlocked, false);
    assert.equal(failJson.certificate, null);

    const blockedIssueB = await fetch(`${baseUrl}/api/certificates/issue`, {
      method: 'POST',
      headers: sessionHeaders('user-b', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ courseSlug: 'massas-italianas' }),
    });
    assert.equal(blockedIssueB.status, 403);
    assert.equal(db.certificates.length, 1);

    // Test 7: Student B CANNOT view/download Student A's certificate PDF, and unauthenticated user gets 401
    const crossUserPdf = await fetch(`${baseUrl}/api/certificates/${certCodeA}/pdf`, {
      headers: sessionHeaders('user-b'),
    });
    assert.equal(crossUserPdf.status, 403);

    const unauthPdf = await fetch(`${baseUrl}/api/certificates/${certCodeA}/pdf`);
    assert.equal(unauthPdf.status, 401);

    const unauthIssue = await fetch(`${baseUrl}/api/certificates/issue`, { method: 'POST' });
    assert.equal(unauthIssue.status, 401);

    // Test 8: Normal user sending spoofed CPF/flags in request body CANNOT gain developer privileges
    const spoofBodyRes = await fetch(`${baseUrl}/api/certificates/issue`, {
      method: 'POST',
      headers: sessionHeaders('user-b', {
        'Content-Type': 'application/json',
        'x-cpf': '102.722.209-90',
      }),
      body: JSON.stringify({
        courseSlug: 'cozinha-francesa',
        cpf: '102.722.209-90',
        isDeveloper: true,
        bypassExam: true,
      }),
    });
    assert.equal(spoofBodyRes.status, 403);

    // Test 9: Exclusive developer account (CPF 102.722.209-90) can emit & download PDF for ANY course without exam
    const devWsRes = await fetch(`${baseUrl}/api/workspace/state`, {
      headers: sessionHeaders('dev-user'),
    });
    assert.equal(devWsRes.status, 200);
    const devWs = (await devWsRes.json()) as Record<string, any>;
    assert.equal(devWs.permissions.isDeveloperAdmin, true);
    assert.equal(devWs.permissions.canBypassExamForCertificates, true);
    assert.equal(devWs.eligibleForCertificate, true);
    assert.equal(devWs.courses.length, 3);

    // Concurrent emission on Cozinha Francesa (90 min -> "1 hora e 30 minutos") prevents duplicate DB inserts
    const [devFrenchIssue, devFrenchConcurrent] = await Promise.all([
      fetch(`${baseUrl}/api/certificates/issue`, {
        method: 'POST',
        headers: sessionHeaders('dev-user', { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ courseSlug: 'cozinha-francesa' }),
      }),
      fetch(`${baseUrl}/api/certificates/issue`, {
        method: 'POST',
        headers: sessionHeaders('dev-user', { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ courseSlug: 'cozinha-francesa' }),
      }),
    ]);
    assert.equal(devFrenchIssue.status, 200);
    assert.equal(devFrenchConcurrent.status, 200);
    const devFrenchJson = (await devFrenchIssue.json()) as Record<string, any>;
    const devFrenchConcurrentJson = (await devFrenchConcurrent.json()) as Record<string, any>;
    assert.equal(devFrenchJson.grantedByDeveloperAdmin, true);
    assert.equal(devFrenchJson.certificate.course_title_snapshot, 'Cozinha Francesa');
    assert.equal(devFrenchJson.certificate.cpfMasked, '***.722.209-**');
    assert.equal(devFrenchJson.certificate.workloadMinutes, 90);
    assert.equal(devFrenchJson.certificate.workloadLabel, '1 hora e 30 minutos');
    assert.equal(
      devFrenchConcurrentJson.certificate.certificate_code,
      devFrenchJson.certificate.certificate_code
    );
    assert.equal(
      db.certificates.filter((c) => c.user_id === 'dev-user' && c.course_id === '10703c7c-464d-40c2-8d14-4098494bf53a').length,
      1
    );

    // Admin issues Cozinha Brasileira (120 min -> "2 horas")
    const devBrazilIssue = await fetch(`${baseUrl}/api/certificates/issue`, {
      method: 'POST',
      headers: sessionHeaders('dev-user', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ courseSlug: 'cozinha-brasileira' }),
    });
    assert.equal(devBrazilIssue.status, 200);
    const devBrazilJson = (await devBrazilIssue.json()) as Record<string, any>;
    assert.equal(devBrazilJson.certificate.workloadMinutes, 120);
    assert.equal(devBrazilJson.certificate.workloadLabel, '2 horas');
    assert.equal(devBrazilJson.certificates.length, 2);

    const devFrenchPdf = await fetch(
      `${baseUrl}/api/certificates/${devFrenchJson.certificate.certificate_code}/pdf`,
      { headers: sessionHeaders('dev-user') }
    );
    assert.equal(devFrenchPdf.status, 200);
    const devPdfBytes = Buffer.from(await devFrenchPdf.arrayBuffer());
    assert.equal(devPdfBytes.subarray(0, 5).toString('ascii'), '%PDF-');

    // Second issue for same course returns 2ª via without duplicate row
    const devFrench2 = await fetch(`${baseUrl}/api/certificates/issue`, {
      method: 'POST',
      headers: sessionHeaders('dev-user', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ courseSlug: 'cozinha-francesa' }),
    });
    assert.equal(devFrench2.status, 200);
    const devFrench2Json = (await devFrench2.json()) as Record<string, any>;
    assert.equal(devFrench2Json.alreadyIssued, true);
    assert.equal(
      devFrench2Json.certificate.certificate_code,
      devFrenchJson.certificate.certificate_code
    );

    // Other users cannot download developer's certificate PDF or claim developer privilege via post-cutoff signup
    const crossDevPdf = await fetch(
      `${baseUrl}/api/certificates/${devFrenchJson.certificate.certificate_code}/pdf`,
      { headers: sessionHeaders('user-b') }
    );
    assert.equal(crossDevPdf.status, 403);

    const spoofAccountRes = await fetch(`${baseUrl}/api/certificates/issue`, {
      method: 'POST',
      headers: sessionHeaders('spoof-user', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ courseSlug: 'cozinha-francesa' }),
    });
    assert.equal(spoofAccountRes.status, 403);

    // Test 10: Official primary admin (fervecrgastronomia@gmail.com) gets bound profile (masked/hashed CPF + 09/11/2000), Admin Panel permission & revokes old admin gabrielcremonesee@gmail.com
    const ownerWsRes = await fetch(`${baseUrl}/api/workspace/state`, {
      headers: sessionHeaders('owner-email'),
    });
    assert.equal(ownerWsRes.status, 200);
    const ownerWs = (await ownerWsRes.json()) as Record<string, any>;
    assert.equal(ownerWs.permissions.isDeveloperAdmin, true);
    assert.equal(ownerWs.permissions.canBypassExamForCertificates, true);
    assert.equal(ownerWs.permissions.canAccessAdminPanel, true);
    assert.equal(ownerWs.eligibleForCertificate, true);
    assert.equal(ownerWs.profile.cpf_masked, '***.722.209-**');
    assert.equal(ownerWs.profile.cpf_hash, '14be35054df0cc5de11bc8a02374f8efc4f49aa6d273cce14c1404ce386f71cc');
    assert.equal(ownerWs.profile.birth_date, '09/11/2000');
    assert.equal(ownerWs.profile.age, 26);
    assert.doesNotMatch(JSON.stringify(ownerWs), /102\.?722\.?209-?90/);

    const ownerIssueRes = await fetch(`${baseUrl}/api/certificates/issue`, {
      method: 'POST',
      headers: sessionHeaders('owner-email', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ courseSlug: 'massas-italianas' }),
    });
    assert.equal(ownerIssueRes.status, 200);
    const ownerIssueJson = (await ownerIssueRes.json()) as Record<string, any>;
    assert.equal(ownerIssueJson.grantedByDeveloperAdmin, true);
    assert.equal(ownerIssueJson.certificate.studentName, 'FerveC Gastronomia');
    assert.equal(ownerIssueJson.certificates.length, 1);

    const ownerPdfRes = await fetch(
      `${baseUrl}/api/certificates/${ownerIssueJson.certificate.certificate_code}/pdf`,
      { headers: sessionHeaders('owner-email') }
    );
    assert.equal(ownerPdfRes.status, 200);
    const ownerPdfBuf = Buffer.from(await ownerPdfRes.arrayBuffer());
    assert.equal(ownerPdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    // Old admin gabrielcremonesee@gmail.com retains account/profile data but loses ALL admin privileges
    const revokedWsRes = await fetch(`${baseUrl}/api/workspace/state`, {
      headers: sessionHeaders('revoked-gabriel'),
    });
    assert.equal(revokedWsRes.status, 200);
    const revokedWs = (await revokedWsRes.json()) as Record<string, any>;
    assert.equal(revokedWs.profile.email, 'gabrielcremonesee@gmail.com');
    assert.equal(revokedWs.permissions.isDeveloperAdmin, false);
    assert.equal(revokedWs.permissions.canAccessAdminPanel, false);
    assert.equal(revokedWs.permissions.canBypassExamForCertificates, false);

    const revokedCertBlock = await fetch(`${baseUrl}/api/certificates/issue`, {
      method: 'POST',
      headers: sessionHeaders('revoked-gabriel', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ courseSlug: 'massas-italianas' }),
    });
    assert.equal(revokedCertBlock.status, 403);

    // Test 11: Regular student with pre-existing completed status in module_progress / student_enrollments
    db.profiles.push({
      id: 'user-completed-db',
      full_name: 'Carla Beatriz Nunes',
      cpf_masked: '***.999.888-**',
      cpf_hash: 'hash-carla',
      email: 'carla@fervec.test',
    });
    db.student_enrollments.push({
      id: 'enr-carla',
      user_id: 'user-completed-db',
      course_id: '8a3c38ad-d5de-424a-868d-325420b7470b',
      status: 'completed',
      last_module_key: 'carbonara',
      enrolled_at: '2026-10-01T10:00:00.000Z',
      completed_at: '2026-10-12T18:00:00.000Z',
      updated_at: '2026-10-12T18:00:00.000Z',
    });
    for (const [idx, mod] of db.course_modules.entries()) {
      const totalSteps = Number(mod.total_steps || 6);
      db.module_progress.push({
        id: `mp-carla-${idx + 1}`,
        user_id: 'user-completed-db',
        course_id: '8a3c38ad-d5de-424a-868d-325420b7470b',
        module_key: mod.module_key,
        current_stage: totalSteps - 1,
        done_steps: Array.from({ length: totalSteps }, (_, sIdx) => sIdx),
        mise_checks: [0, 1, 2],
        review_done: true,
        lesson_finished: true,
        work_finished: true,
        exam_status: 'passed',
        updated_at: '2026-10-12T18:00:00.000Z',
      });
    }

    const carlaWsRes = await fetch(`${baseUrl}/api/workspace/state`, {
      headers: sessionHeaders('user-completed-db'),
    });
    assert.equal(carlaWsRes.status, 200);
    const carlaWs = (await carlaWsRes.json()) as Record<string, any>;
    assert.equal(carlaWs.eligibleForCertificate, true);

    const carlaIssueRes = await fetch(`${baseUrl}/api/certificates/issue`, {
      method: 'POST',
      headers: sessionHeaders('user-completed-db', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ courseSlug: 'massas-italianas' }),
    });
    assert.equal(carlaIssueRes.status, 200);
    const carlaIssueJson = (await carlaIssueRes.json()) as Record<string, any>;
    assert.equal(carlaIssueJson.certificate.studentName, 'Carla Beatriz Nunes');
    assert.equal(carlaIssueJson.certificate.completionDate, '12/10/2026');

    // Test 12: Unpaid student CANNOT sync progress, submit exams, inspect paid content, or issue certificates, and transitions cleanly upon paid order
    db.profiles.push({
      id: 'user-unpaid',
      full_name: 'Pedro Sem Pagamento',
      cpf_masked: '***.555.444-**',
      cpf_hash: 'hash-unpaid',
      birth_date: '10/10/1994',
      age: 32,
      email: 'unpaid@fervec.test',
      ddd: '11',
      phone: '96666-5555',
      whatsapp_opt_in: false,
      email_opt_in: false,
    });

    const unpaidWsRes = await fetch(`${baseUrl}/api/workspace/state`, {
      headers: sessionHeaders('user-unpaid'),
    });
    assert.equal(unpaidWsRes.status, 200);
    const unpaidWs = (await unpaidWsRes.json()) as Record<string, any>;
    assert.equal(unpaidWs.isEnrolled, false);
    assert.equal(unpaidWs.enrollment, null);

    const unpaidContentBlock = await fetch(`${baseUrl}/api/course/content`, {
      headers: sessionHeaders('user-unpaid'),
    });
    assert.equal(unpaidContentBlock.status, 403);

    const unpaidQuestionsBlock = await fetch(
      `${baseUrl}/api/assessments/questions?moduleKey=carbonara&attemptType=work`,
      { headers: sessionHeaders('user-unpaid') }
    );
    assert.equal(unpaidQuestionsBlock.status, 403);

    const unpaidSyncBlock = await fetch(`${baseUrl}/api/progress/sync`, {
      method: 'POST',
      headers: sessionHeaders('user-unpaid', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ moduleKey: 'carbonara', currentStage: 1, doneSteps: [0] }),
    });
    assert.equal(unpaidSyncBlock.status, 403);

    const unpaidExamBlock = await fetch(`${baseUrl}/api/assessments/submit`, {
      method: 'POST',
      headers: sessionHeaders('user-unpaid', { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ moduleKey: 'carbonara', attemptType: 'exam', answers: exam.map((q) => q.correct) }),
    });
    assert.equal(unpaidExamBlock.status, 403);

    const unpaidSummaryRes = await fetch(`${baseUrl}/api/payments/course-summary?courseSlug=massas-italianas`, {
      headers: sessionHeaders('user-unpaid'),
    });
    assert.equal(unpaidSummaryRes.status, 200);
    const unpaidSummary = (await unpaidSummaryRes.json()) as Record<string, any>;
    assert.equal(unpaidSummary.isEnrolled, false);
    assert.equal(unpaidSummary.customerProfile.hasAsaasCustomerId, false);
    assert.equal(unpaidSummary.priceCents, 1290);

    db.orders.push({
      id: '11111111-1111-4111-8111-111111111111',
      user_id: 'user-unpaid',
      course_id: '8a3c38ad-d5de-424a-868d-325420b7470b',
      status: 'paid',
      amount_cents: 1290,
      asaas_payment_id: 'pay_sandbox_unpaid',
      paid_at: new Date().toISOString(),
      created_at: new Date().toISOString(),
    });
    db.payments.push({
      id: 'p-1',
      order_id: '11111111-1111-4111-8111-111111111111',
      user_id: 'user-unpaid',
      asaas_payment_id: 'pay_sandbox_unpaid',
      status: 'RECEIVED',
      billing_type: 'PIX',
      value_cents: 1290,
      due_date: '2026-11-19',
      created_at: new Date().toISOString(),
    });
    const profUnpaid = db.profiles.find((p) => p.id === 'user-unpaid');
    if (profUnpaid) profUnpaid.asaas_customer_id = 'cus_000005492817';

    const paidStatusRes = await fetch(`${baseUrl}/api/payments/status/11111111-1111-4111-8111-111111111111`, {
      headers: sessionHeaders('user-unpaid'),
    });
    assert.equal(paidStatusRes.status, 200);
    const paidStatus = (await paidStatusRes.json()) as Record<string, any>;
    assert.equal(paidStatus.orderStatus, 'paid');
    assert.equal(paidStatus.isEnrolled, true);

    const paidSummaryRes = await fetch(`${baseUrl}/api/payments/course-summary?courseSlug=massas-italianas`, {
      headers: sessionHeaders('user-unpaid'),
    });
    const paidSummary = (await paidSummaryRes.json()) as Record<string, any>;
    assert.equal(paidSummary.isEnrolled, true);
    assert.equal(paidSummary.customerProfile.hasAsaasCustomerId, true);

    // Test 13: Paid user accesses sanitized questions (zero correct/why leaked) & protected course content
    const paidQuestionsRes = await fetch(
      `${baseUrl}/api/assessments/questions?moduleKey=carbonara&attemptType=work`,
      { headers: sessionHeaders('user-unpaid') }
    );
    assert.equal(paidQuestionsRes.status, 200);
    const paidQuestionsRaw = await paidQuestionsRes.text();
    assert.doesNotMatch(paidQuestionsRaw, /correctOptionId|"correct"\s*:|"why"\s*:/);

    const paidContentRes = await fetch(`${baseUrl}/api/course/content`, {
      headers: sessionHeaders('user-unpaid'),
    });
    assert.equal(paidContentRes.status, 200);

    // Test 14: Single-session enforcement rejects missing/dummy header (401) & replaced session via DB + memory (409)
    const missingSidRes = await fetch(`${baseUrl}/api/workspace/state`, {
      headers: { 'x-test-user': 'user-unpaid' },
    });
    assert.equal(missingSidRes.status, 401);
    const missingSidJson = (await missingSidRes.json()) as Record<string, any>;
    assert.equal(missingSidJson.code, 'SESSION_REQUIRED');

    const dummySidRes = await fetch(`${baseUrl}/api/workspace/state`, {
      headers: { 'x-test-user': 'user-unpaid', 'x-fervec-session-id': 'server-session' },
    });
    assert.equal(dummySidRes.status, 401);

    const claimNewDevice = await fetch(`${baseUrl}/api/session/claim`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': 'user-unpaid',
        'x-fervec-session-id': 'sess-new-device-99999',
      },
      body: JSON.stringify({ deviceLabel: 'Second Browser' }),
    });
    assert.equal(claimNewDevice.status, 200);

    // Even after memory cache reset (simulated cold start), DB user_active_sessions rejects old session
    singleSessionManager.resetForTests();
    const kickedOldSidRes = await fetch(`${baseUrl}/api/workspace/state`, {
      headers: sessionHeaders('user-unpaid'),
    });
    assert.equal(kickedOldSidRes.status, 409);
    const kickedJson = (await kickedOldSidRes.json()) as Record<string, any>;
    assert.equal(kickedJson.code, 'SESSION_REPLACED_OTHER_DEVICE');

    // Test 15: Legal acceptance records acceptance_kind & marketing preferences in DB
    const legalRes = await fetch(`${baseUrl}/api/legal/accept`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': 'user-unpaid',
        'x-fervec-session-id': 'sess-new-device-99999',
      },
      body: JSON.stringify({
        courseSlug: 'massas-italianas',
        acceptanceKind: 'checkout',
        marketingWhatsapp: true,
        marketingEmail: false,
      }),
    });
    assert.equal(legalRes.status, 200);
    const legalRow = db.legal_acceptances.find((r) => r.user_id === 'user-unpaid');
    assert.ok(legalRow);
    assert.equal(legalRow.acceptance_kind, 'checkout');
    assert.equal(legalRow.marketing_whatsapp, true);
    assert.equal(legalRow.marketing_email, false);

    // Test 16: Art. 49 CDC withdrawal creates ARR-* protocol, revokes enrollment, blocks duplicate, preserves attempts & certificates
    const withdrawRes = await fetch(`${baseUrl}/api/orders/11111111-1111-4111-8111-111111111111/withdraw`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': 'user-unpaid',
        'x-fervec-session-id': 'sess-new-device-99999',
      },
      body: JSON.stringify({ reason: 'Desistência dentro de 7 dias' }),
    });
    assert.equal(withdrawRes.status, 200);
    const withdrawJson = (await withdrawRes.json()) as Record<string, any>;
    assert.match(withdrawJson.protocolCode || '', /^ARR-[A-F0-9]{8}$/);
    assert.equal(withdrawJson.status, 'refund_requested');

    const canceledEnr = db.student_enrollments.find((e) => e.user_id === 'user-unpaid');
    assert.equal(canceledEnr?.status, 'canceled');

    const dupWithdrawRes = await fetch(`${baseUrl}/api/orders/11111111-1111-4111-8111-111111111111/withdraw`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-test-user': 'user-unpaid',
        'x-fervec-session-id': 'sess-new-device-99999',
      },
      body: JSON.stringify({ reason: 'Tentativa duplicada' }),
    });
    assert.equal(dupWithdrawRes.status, 409);
    const dupWithdrawJson = (await dupWithdrawRes.json()) as Record<string, any>;
    assert.equal(dupWithdrawJson.code, 'ALREADY_REQUESTED');

    // Auditability preserved: existing assessment attempts & certificates for Student A untouched
    assert.ok(db.assessment_attempts.some((a) => a.user_id === 'user-a'));
    assert.ok(db.certificates.some((c) => c.user_id === 'user-a'));

    // Test 17: Offline local PDF endpoint blocks incomplete modules (403) and generates real PDF when all 6 modules are complete or for official admin
    const partialLocalPdf = await fetch(`${baseUrl}/api/certificates/render-local-pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        studentName: 'Aluno Incompleto',
        studentEmail: 'aluno@fervec.test',
        cpfMasked: '***.111.222-**',
        completedModules: [
          { moduleKey: 'carbonara', lessonCompleted: true, workCompleted: true, reviewCompleted: true, examPassed: true },
        ],
      }),
    });
    assert.equal(partialLocalPdf.status, 403);

    const fullLocalPdf = await fetch(`${baseUrl}/api/certificates/render-local-pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        studentName: 'Aluno Completo',
        studentEmail: 'aluno@fervec.test',
        cpfMasked: '***.111.222-**',
        courseTitle: 'Massas Italianas',
        workloadLabel: '4 horas e 8 minutos',
        completionDate: '28/11/2026',
        certificateCode: 'FC-2026-TEST01',
        completedModules: ['carbonara', 'alfredo', 'arrabbiata', 'pesto', 'ragù', 'sauces'].map((moduleKey) => ({
          moduleKey,
          lessonCompleted: true,
          workCompleted: true,
          reviewCompleted: true,
          examPassed: true,
        })),
      }),
    });
    assert.equal(fullLocalPdf.status, 200);
    assert.equal(fullLocalPdf.headers.get('content-type'), 'application/pdf');
    const localPdfBuf = Buffer.from(await fullLocalPdf.arrayBuffer());
    assert.equal(localPdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');

    const adminLocalPdf = await fetch(`${baseUrl}/api/certificates/render-local-pdf`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        studentName: 'FerveC Gastronomia',
        studentEmail: 'fervecrgastronomia@gmail.com',
        cpfMasked: '***.722.209-**',
      }),
    });
    assert.equal(adminLocalPdf.status, 200);
    const adminLocalPdfBuf = Buffer.from(await adminLocalPdf.arrayBuffer());
    assert.equal(adminLocalPdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});



