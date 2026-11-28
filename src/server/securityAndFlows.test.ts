import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aea-security-test-'));
const testDbPath = path.join(tmpDir, 'test-forensics.db');
process.env.SQLITE_DB_PATH = testDbPath;

// Loaded dynamically after SQLITE_DB_PATH is pointed to the isolated temp database
let server: http.Server;
let baseUrl = '';
let dbModule: typeof import('./db');
let storageModule: typeof import('./storage');
let supabaseModule: typeof import('./supabase');
const createdStorageFiles: string[] = [];

async function apiReq(
  method: string,
  reqPath: string,
  opts: {
    token?: string;
    body?: unknown;
    formData?: FormData;
  } = {}
): Promise<{ status: number; headers: Headers; text: string; json: any }> {
  const headers: Record<string, string> = {};
  if (opts.token) {
    headers['Authorization'] = `Bearer ${opts.token}`;
  }
  let body: BodyInit | undefined;
  if (opts.formData) {
    body = opts.formData;
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  const res = await fetch(`${baseUrl}${reqPath}`, {
    method,
    headers,
    body,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, headers: res.headers, text, json };
}

before(async () => {
  dbModule = await import('./db');
  storageModule = await import('./storage');
  supabaseModule = await import('./supabase');
  const { registerApiRoutes } = await import('./routes');

  dbModule.initDatabase();
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  registerApiRoutes(app);

  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => {
    server.once('listening', () => resolve());
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  for (const rel of createdStorageFiles) {
    storageModule?.deletePrivateEvidenceFile(rel);
  }
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  try {
    dbModule?.db.close();
  } catch {
    // ignore close error
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('critical security and investigation workflows end-to-end', async () => {
  // Verify isolated temp DB is active (never mutating production forensics.db)
  assert.equal(dbModule.DB_PATH, testDbPath);

  // 1. Bootstrap status & initial admin sign-up
  const boot0 = await apiReq('GET', '/api/auth/bootstrap-status');
  assert.equal(boot0.status, 200);
  assert.equal(boot0.json.initialized, false);

  const setupRes = await apiReq('POST', '/api/auth/setup-admin', {
    body: {
      name: 'Director Test Admin',
      email: 'admin@test-agency.local',
      password: 'StrongPassword!123',
      agencyName: 'Test Forensic Agency',
      seedDemo: false,
    },
  });
  assert.equal(setupRes.status, 201);
  const adminToken: string = setupRes.json.token;
  assert.ok(adminToken);

  // 2. Unauthenticated rejection
  const unauthMe = await apiReq('GET', '/api/auth/me');
  assert.equal(unauthMe.status, 401);
  const unauthCases = await apiReq('GET', '/api/cases');
  assert.equal(unauthCases.status, 401);
  const unauthExport = await apiReq('GET', '/api/admin/export-backup');
  assert.equal(unauthExport.status, 401);

  // 3. Provision Investigator A, Forensic Analyst A, Case Manager B, and Evidence Manager
  const invRes = await apiReq('POST', '/api/employees', {
    token: adminToken,
    body: {
      name: 'Investigator Alpha',
      email: 'inv.alpha@test-agency.local',
      password: 'InvestigatorPassword!1',
      role: 'INVESTIGATOR',
      departmentId: 1,
      investigationDomain: 'Field Intake',
    },
  });
  assert.equal(invRes.status, 201);
  const invId = invRes.json.id as number;

  const analystRes = await apiReq('POST', '/api/employees', {
    token: adminToken,
    body: {
      name: 'Analyst Beta',
      email: 'analyst.beta@test-agency.local',
      password: 'AnalystPassword!1',
      role: 'FORENSIC_ANALYST',
      departmentId: 2,
      investigationDomain: 'Digital Imaging',
    },
  });
  assert.equal(analystRes.status, 201);
  const analystId = analystRes.json.id as number;

  const cmRes = await apiReq('POST', '/api/employees', {
    token: adminToken,
    body: {
      name: 'Manager Gamma',
      email: 'manager.gamma@test-agency.local',
      password: 'ManagerPassword!1',
      role: 'CASE_MANAGER',
      departmentId: 1,
      investigationDomain: 'Case Oversight',
    },
  });
  assert.equal(cmRes.status, 201);
  const cmId = cmRes.json.id as number;

  // 4. Sign-in flow (invalid password vs valid login + logout)
  const badLogin = await apiReq('POST', '/api/auth/login', {
    body: {
      email: 'inv.alpha@test-agency.local',
      password: 'WrongPassword!99',
    },
  });
  assert.equal(badLogin.status, 401);

  const invLogin = await apiReq('POST', '/api/auth/login', {
    body: {
      email: 'inv.alpha@test-agency.local',
      password: 'InvestigatorPassword!1',
    },
  });
  assert.equal(invLogin.status, 200);
  const invToken: string = invLogin.json.token;

  const analystLogin = await apiReq('POST', '/api/auth/login', {
    body: {
      email: 'analyst.beta@test-agency.local',
      password: 'AnalystPassword!1',
    },
  });
  assert.equal(analystLogin.status, 200);
  const analystToken: string = analystLogin.json.token;

  const cmLogin = await apiReq('POST', '/api/auth/login', {
    body: {
      email: 'manager.gamma@test-agency.local',
      password: 'ManagerPassword!1',
    },
  });
  assert.equal(cmLogin.status, 200);
  const cmToken: string = cmLogin.json.token;

  // 5. Role-based access isolation
  const invAudit = await apiReq('GET', '/api/audit-logs', { token: invToken });
  assert.equal(invAudit.status, 403);
  const invEmployees = await apiReq('GET', '/api/employees', { token: invToken });
  assert.equal(invEmployees.status, 403);
  const invExport = await apiReq('GET', '/api/admin/export-backup', { token: invToken });
  assert.equal(invExport.status, 403);
  const cmExport = await apiReq('GET', '/api/admin/export-backup', { token: cmToken });
  assert.equal(cmExport.status, 403);

  // 6. Create Case A (assigned to Investigator A + Analyst A) & Case B (unassigned to either)
  const caseARes = await apiReq('POST', '/api/cases', {
    token: adminToken,
    body: {
      title: 'Case A Warehouse Entry',
      description: 'Authorized test investigation A',
      incidentCategory: 'Burglary',
      incidentDate: '2026-11-20',
      incidentLocation: 'Sector 7 Dock',
      priority: 'HIGH',
      assignedInvestigatorId: invId,
      assignedAnalystId: analystId,
    },
  });
  assert.equal(caseARes.status, 201);
  const caseAId = caseARes.json.id as number;

  const caseBRes = await apiReq('POST', '/api/cases', {
    token: adminToken,
    body: {
      title: 'Case B Confidential Executive Matter',
      description: 'Restricted investigation B',
      incidentCategory: 'Fraud',
      incidentDate: '2026-11-21',
      incidentLocation: 'HQ Vault',
      priority: 'CRITICAL',
      assignedInvestigatorId: cmId,
    },
  });
  assert.equal(caseBRes.status, 201);
  const caseBId = caseBRes.json.id as number;

  // Investigator A opens Case A cleanly
  const openCaseA = await apiReq('GET', `/api/cases/${caseAId}`, { token: invToken });
  assert.equal(openCaseA.status, 200);
  assert.equal(openCaseA.json.caseData.title, 'Case A Warehouse Entry');

  // Cross-case IDOR isolation for Case B
  const openCaseB = await apiReq('GET', `/api/cases/${caseBId}`, { token: invToken });
  assert.equal(openCaseB.status, 403);

  // 7. Upload evidence to Case A and Case B
  const evABytes = Buffer.from('CASE_A_FORENSIC_TEXT_PAYLOAD_2026', 'utf8');
  const expectedAHash = crypto.createHash('sha256').update(evABytes).digest('hex');
  const fdA = new FormData();
  fdA.append('file', new Blob([evABytes], { type: 'text/plain' }), 'case_a_log.txt');
  fdA.append('caseId', String(caseAId));
  fdA.append('title', 'Case A Access Log');
  fdA.append('category', 'DIGITAL_LOG');
  fdA.append('collectionLocation', 'Dock 7 Terminal');
  fdA.append('description', 'Exported terminal log');

  const upA = await apiReq('POST', '/api/evidence', { token: invToken, formData: fdA });
  assert.equal(upA.status, 201);
  assert.equal(upA.json.sha256Hash, expectedAHash);
  const evAId = upA.json.id as number;

  const evAFileRow = dbModule.db
    .prepare(`SELECT stored_path FROM evidence_files WHERE evidence_id = ?`)
    .get(evAId) as { stored_path: string };
  createdStorageFiles.push(evAFileRow.stored_path);

  const evBBytes = Buffer.from('CASE_B_RESTRICTED_PAYLOAD_2026', 'utf8');
  const fdB = new FormData();
  fdB.append('file', new Blob([evBBytes], { type: 'text/plain' }), 'case_b_secret.txt');
  fdB.append('caseId', String(caseBId));
  fdB.append('title', 'Case B Restricted Log');
  fdB.append('category', 'DIGITAL_LOG');
  fdB.append('collectionLocation', 'HQ Server Room');
  fdB.append('description', 'Restricted log');

  const upB = await apiReq('POST', '/api/evidence', { token: adminToken, formData: fdB });
  assert.equal(upB.status, 201);
  const evBId = upB.json.id as number;

  const evBFileRow = dbModule.db
    .prepare(`SELECT stored_path FROM evidence_files WHERE evidence_id = ?`)
    .get(evBId) as { stored_path: string };
  createdStorageFiles.push(evBFileRow.stored_path);

  // Authorized user opens & verifies Case A evidence
  const viewAFile = await apiReq('GET', `/api/evidence/${evAId}/file?download=1`, { token: invToken });
  assert.equal(viewAFile.status, 200);
  assert.equal(viewAFile.text, 'CASE_A_FORENSIC_TEXT_PAYLOAD_2026');
  assert.equal(viewAFile.headers.get('x-evidence-sha256'), expectedAHash);

  const verifyA = await apiReq('POST', `/api/evidence/${evAId}/verify`, { token: analystToken });
  assert.equal(verifyA.status, 200);
  assert.equal(verifyA.json.integrityValid, true);

  // Unauthorized user cannot view, verify, sign, or transfer Case B evidence
  assert.equal((await apiReq('GET', `/api/evidence/${evBId}/file`, { token: invToken })).status, 403);
  assert.equal((await apiReq('GET', `/api/evidence/${evBId}/signed-url`, { token: invToken })).status, 403);
  assert.equal((await apiReq('POST', `/api/evidence/${evBId}/verify`, { token: invToken })).status, 403);
  assert.equal(
    (
      await apiReq('POST', `/api/evidence/${evBId}/transfer`, {
        token: adminToken,
        body: { toUserId: cmId, reason: 'Valid admin transfer' },
      })
    ).status,
    200
  );

  // Cross-case IDOR via compareEvidenceId in analysis request
  const badCompareReq = await apiReq('POST', '/api/analysis/requests', {
    token: invToken,
    body: {
      evidenceId: evAId,
      analysisType: 'IMAGE_COMPARE',
      compareEvidenceId: evBId,
      assignedAnalystId: analystId,
      instructions: 'Cross-case leak probe',
    },
  });
  assert.equal(badCompareReq.status, 403);

  // 8. Non-executive dashboard workload must not leak other staff case/task details
  const taskB = await apiReq('POST', '/api/tasks', {
    token: adminToken,
    body: {
      caseId: caseBId,
      title: 'Confidential Case B Task',
      assignedTo: cmId,
      priority: 'CRITICAL',
    },
  });
  assert.equal(taskB.status, 201);

  const invDash = await apiReq('GET', '/api/dashboard/overview', { token: invToken });
  assert.equal(invDash.status, 200);
  assert.deepEqual(invDash.json.employeeMonitor, []);
  const cmWorkloadEntry = invDash.json.charts.workload.find((w: any) => w.id === cmId);
  assert.ok(cmWorkloadEntry);
  assert.equal(cmWorkloadEntry.assigned_case_number, null);
  assert.equal(cmWorkloadEntry.current_task_title, null);

  // 9. Running / saving / reviewing / reloading analysis results (and cross-case guard)
  // Running without GEMINI_API_KEY fails gracefully with JSON error (never crashes or leaks key)
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = '';
  const noKeyRun = await apiReq('POST', '/api/analysis/run', {
    token: analystToken,
    body: {
      evidenceId: evAId,
      analysisType: 'DOCUMENT',
      instructions: 'Analyze access log',
    },
  });
  process.env.GEMINI_API_KEY = prevKey;
  assert.equal(noKeyRun.status, 500);
  assert.match(noKeyRun.json.error, /GEMINI_API_KEY/);

  // Persist an analysis result for Case A & Case B, verify analyst review + reload persistence
  const now = new Date().toISOString();
  const resAIns = dbModule.db
    .prepare(
      `INSERT INTO analysis_results (
         evidence_id, case_id, analysis_type, model_used, processing_timestamp,
         original_file_ref, observed_information, ai_findings_json, potentially_relevant_details,
         uncertainties_limitations, confidence_score, confidence_explanation, extracted_text,
         timeline_events_json, analyst_review_status, generated_report_summary, created_at
       ) VALUES (?, ?, 'DOCUMENT', 'gemini-4-hydrogen', ?, 'case_a_log.txt', 'Observed log lines', ?, 'Details', 'None', 88, 'Clear text', 'CASE_A_FORENSIC_TEXT_PAYLOAD_2026', ?, 'PENDING_REVIEW', 'Preliminary lead', ?)`
    )
    .run(
      evAId,
      caseAId,
      now,
      JSON.stringify([
        {
          category: 'Log Anomaly',
          observation: 'Line 1 observed',
          investigativeLead: 'Check badge reader sync',
          confidence: 'HIGH',
        },
      ]),
      JSON.stringify([{ timestamp: '02:14', event: 'Entry', note: 'Terminal log' }]),
      now
    );
  const resAId = Number(resAIns.lastInsertRowid);

  const resBIns = dbModule.db
    .prepare(
      `INSERT INTO analysis_results (
         evidence_id, case_id, analysis_type, model_used, processing_timestamp,
         original_file_ref, observed_information, ai_findings_json, potentially_relevant_details,
         uncertainties_limitations, confidence_score, confidence_explanation, extracted_text,
         timeline_events_json, analyst_review_status, generated_report_summary, created_at
       ) VALUES (?, ?, 'DOCUMENT', 'gemini-4-hydrogen', ?, 'case_b_secret.txt', 'Restricted obs', '[]', 'Secret', 'None', 90, 'Clear', 'Secret', '[]', 'PENDING_REVIEW', 'Restricted', ?)`
    )
    .run(evBId, caseBId, now, now);
  const resBId = Number(resBIns.lastInsertRowid);

  // Analyst cannot review Case B result, can verify Case A result and reload it
  const reviewB = await apiReq('PATCH', `/api/analysis/results/${resBId}/review`, {
    token: analystToken,
    body: { analystReviewStatus: 'VERIFIED_BY_ANALYST', analystNotes: 'Should be forbidden' },
  });
  assert.equal(reviewB.status, 403);

  const reviewA = await apiReq('PATCH', `/api/analysis/results/${resAId}/review`, {
    token: analystToken,
    body: {
      analystReviewStatus: 'VERIFIED_BY_ANALYST',
      analystNotes: 'Verified against original SHA-256 terminal log.',
    },
  });
  assert.equal(reviewA.status, 200);

  const reloadResults = await apiReq('GET', '/api/analysis/results', { token: analystToken });
  assert.equal(reloadResults.status, 200);
  assert.equal(reloadResults.json.length, 1);
  assert.equal(reloadResults.json[0].id, resAId);
  assert.equal(reloadResults.json[0].analystReviewStatus, 'VERIFIED_BY_ANALYST');
  assert.equal(
    reloadResults.json[0].analystNotes,
    'Verified against original SHA-256 terminal log.'
  );

  // 10. Tampered file fails integrity check with HTTP 409
  const storedFullPath = storageModule.resolvePrivateStoragePath(evAFileRow.stored_path);
  fs.writeFileSync(storedFullPath, Buffer.from('TAMPERED_BYTES', 'utf8'));
  const tamperedRead = await apiReq('GET', `/api/evidence/${evAId}/file`, { token: invToken });
  assert.equal(tamperedRead.status, 409);

  // 11. Logout invalidates token
  const logoutRes = await apiReq('POST', '/api/auth/logout', { token: invToken });
  assert.equal(logoutRes.status, 200);
  const afterLogout = await apiReq('GET', '/api/auth/me', { token: invToken });
  assert.equal(afterLogout.status, 401);
});

test('storage path boundary and Supabase bucket resolution', () => {
  assert.throws(() => storageModule.sanitizeRelativeStorageKey('../.env'), /Invalid storage path boundary/);
  assert.throws(() => storageModule.resolvePrivateStoragePath('../.env'), /Invalid storage path boundary/);
  assert.throws(() => storageModule.resolvePrivateStoragePath('/'), /Invalid storage path boundary/);
  assert.equal(
    storageModule.sanitizeRelativeStorageKey('EVD-DEMO-001_v1_sample.png'),
    'EVD-DEMO-001_v1_sample.png'
  );
  assert.equal(
    storageModule.sanitizeRelativeStorageKey('dir\\EVD-DEMO-001_v1_sample.png'),
    'dir/EVD-DEMO-001_v1_sample.png'
  );

  const prevBucket = process.env.SUPABASE_STORAGE_BUCKET;
  try {
    delete process.env.SUPABASE_STORAGE_BUCKET;
    assert.equal(supabaseModule.getSupabaseStorageBucket(), 'evidence-vault');
    process.env.SUPABASE_STORAGE_BUCKET = 'Evidance';
    assert.equal(supabaseModule.getSupabaseStorageBucket(), 'Evidance');
  } finally {
    if (prevBucket === undefined) {
      delete process.env.SUPABASE_STORAGE_BUCKET;
    } else {
      process.env.SUPABASE_STORAGE_BUCKET = prevBucket;
    }
  }
});
