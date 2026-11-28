import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TASK_STATUS_LABELS,
  VALID_TASK_STATUSES,
  canAccessModule,
  canTransitionEvidenceStatus,
  computeCaseProgress,
  countActiveVaultFilters,
  filterEvidenceRecords,
  formatAiServiceError,
  formatBytes,
  formatDisplayDate,
  formatSequenceCode,
  hasPermission,
  isAuthExpiredError,
  isTransientAiError,
  normalizeAnalysisResult,
  normalizeGroundingSources,
  parsePositiveIntId,
  safeParseJsonArray,
  sanitizeConfidenceScore,
  stripJsonCodeFences,
  verifySha256Match,
} from './forensicsRules';
import type { EvidenceRecord } from './types';

test('RBAC role permissions isolate privileged actions', () => {
  assert.equal(hasPermission('SUPER_ADMIN', 'employees:manage'), true);
  assert.equal(hasPermission('SUPER_ADMIN', 'audit:view'), true);
  assert.equal(hasPermission('INVESTIGATOR', 'employees:manage'), false);
  assert.equal(hasPermission('INVESTIGATOR', 'audit:view'), false);
  assert.equal(hasPermission('INVESTIGATOR', 'cases:create'), true);
  assert.equal(hasPermission('FORENSIC_ANALYST', 'analysis:run'), true);
  assert.equal(hasPermission('FORENSIC_ANALYST', 'evidence:transfer'), false);
  assert.equal(hasPermission('EVIDENCE_MANAGER', 'evidence:transfer'), true);
  assert.equal(hasPermission('CASE_MANAGER', 'reports:approve'), true);
});

test('module access matches role boundaries', () => {
  assert.equal(canAccessModule('INVESTIGATOR', 'audit-logs'), false);
  assert.equal(canAccessModule('FORENSIC_ANALYST', 'image-forensics'), true);
  assert.equal(canAccessModule('EVIDENCE_MANAGER', 'chain-of-custody'), true);
  assert.equal(canAccessModule('EVIDENCE_MANAGER', 'employees'), false);
  assert.equal(canAccessModule('SUPER_ADMIN', 'audit-logs'), true);
});

test('evidence status state machine enforces valid custody transitions', () => {
  assert.equal(canTransitionEvidenceStatus('COLLECTED', 'REGISTERED'), true);
  assert.equal(canTransitionEvidenceStatus('COLLECTED', 'EXAMINATION_COMPLETED'), false);
  assert.equal(canTransitionEvidenceStatus('REGISTERED', 'UNDER_EXAMINATION'), true);
  assert.equal(canTransitionEvidenceStatus('UNDER_EXAMINATION', 'EXAMINATION_COMPLETED'), true);
  assert.equal(canTransitionEvidenceStatus('ARCHIVED', 'REGISTERED'), true);
});

test('sequence formatting and SHA-256 integrity checks work accurately', () => {
  assert.equal(formatSequenceCode('CASE', 2026, 7), 'CASE-2026-0007');
  assert.equal(formatSequenceCode('EVD', 2026, 142), 'EVD-2026-0142');

  const validHash = 'a'.repeat(64);
  const diffHash = 'b'.repeat(64);
  assert.equal(verifySha256Match(validHash, validHash.toUpperCase()).valid, true);
  assert.equal(verifySha256Match(validHash, diffHash).valid, false);
  assert.equal(verifySha256Match('not-a-hash', validHash).valid, false);
});

test('confidence sanitization and byte formatting clamp safely', () => {
  assert.equal(sanitizeConfidenceScore(140), 100);
  assert.equal(sanitizeConfidenceScore(-12), 0);
  assert.equal(sanitizeConfidenceScore('78.6'), 79);
  assert.equal(sanitizeConfidenceScore('invalid'), 50);
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(2048), '2.0 KB');
});

test('AI error parsing classifies transient failures and strips raw JSON', () => {
  const raw503 = new Error(
    '{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}'
  );
  assert.equal(isTransientAiError(raw503), true);
  const formatted503 = formatAiServiceError(raw503, 'gemini-4-hydrogen');
  assert.equal(formatted503.includes('{'), false);
  assert.equal(formatted503.includes('503'), true);

  const raw429 = new Error('{"error":{"code":429,"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}');
  assert.equal(isTransientAiError(raw429), true);
  assert.equal(formatAiServiceError(raw429).includes('429'), true);

  assert.equal(isTransientAiError(new Error('Invalid media MIME type')), false);
  assert.equal(formatAiServiceError(new Error('Invalid media MIME type')), 'Invalid media MIME type');
});

test('evidence vault advanced filters handle type, date range, department, and custody status', () => {
  const sample: EvidenceRecord[] = [
    {
      id: 1,
      evidenceCode: 'EVD-2026-0001',
      caseId: 1,
      caseNumber: 'CASE-2026-0001',
      title: 'Warehouse CCTV Frame',
      category: 'IMAGE',
      description: 'Still image',
      collectedBy: 2,
      collectionDepartmentId: 3,
      collectionDepartmentName: 'Crime Scene Documentation',
      collectionLocation: 'Dock 4',
      collectionTimestamp: '2026-11-18T02:15:00Z',
      storageLocation: 'Vault A',
      currentCustodianId: 2,
      status: 'UNDER_EXAMINATION',
      preservationHold: true,
      documentationComplete: true,
      missingDocFlag: null,
      isDemo: true,
      createdAt: '2026-11-18T02:20:00Z',
    },
    {
      id: 2,
      evidenceCode: 'EVD-2026-0002',
      caseId: 2,
      caseNumber: 'CASE-2026-0002',
      title: 'Freight Manifest Scan',
      category: 'DOCUMENT',
      description: 'Manifest PDF',
      collectedBy: 3,
      collectionDepartmentId: 2,
      collectionDepartmentName: 'Digital Forensics Department',
      collectionLocation: 'Harbor Annex',
      collectionTimestamp: '2026-11-22T14:00:00Z',
      storageLocation: 'Vault B',
      currentCustodianId: 3,
      status: 'REGISTERED',
      preservationHold: true,
      documentationComplete: true,
      missingDocFlag: null,
      isDemo: true,
      createdAt: '2026-11-22T14:05:00Z',
    },
  ];

  const emptyFilters = {
    search: '',
    categories: [],
    statuses: [],
    departmentIds: [],
    dateFrom: '',
    dateTo: '',
  };
  assert.equal(countActiveVaultFilters(emptyFilters), 0);
  assert.equal(filterEvidenceRecords(sample, emptyFilters).length, 2);

  const combined = {
    search: 'manifest',
    categories: ['DOCUMENT' as const],
    statuses: ['REGISTERED' as const],
    departmentIds: [2],
    dateFrom: '2026-11-20',
    dateTo: '2026-11-24',
  };
  assert.equal(countActiveVaultFilters(combined), 6);
  const filtered = filterEvidenceRecords(sample, combined);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].evidenceCode, 'EVD-2026-0002');
});

test('grounding source normalizer deduplicates and rejects unsafe URLs', () => {
  const sources = normalizeGroundingSources([
    { web: { uri: 'https://example.org/forensics', title: 'Forensic Reference' } },
    { web: { uri: 'https://example.org/forensics', title: 'Duplicate' } },
    { web: { uri: 'javascript:alert(1)', title: 'Unsafe' } },
    { web: { uri: 'http://nist.gov/guide', title: '' } },
  ]);
  assert.equal(sources.length, 2);
  assert.equal(sources[0].title, 'Forensic Reference');
  assert.equal(sources[1].title, 'http://nist.gov/guide');
});

test('safeParseJsonArray and normalizeAnalysisResult guard against malformed or null payloads', () => {
  assert.deepEqual(safeParseJsonArray('null'), []);
  assert.deepEqual(safeParseJsonArray('{bad json'), []);
  assert.deepEqual(safeParseJsonArray(undefined), []);
  assert.deepEqual(safeParseJsonArray('[1, 2]'), [1, 2]);

  const normalized = normalizeAnalysisResult({
    id: '42',
    evidenceId: 4,
    caseId: 3,
    aiFindings: null,
    timelineEvents: undefined,
    groundingSources: [{ uri: 'javascript:alert(1)' }, { uri: 'https://nist.gov', title: 'NIST' }],
    confidenceScore: 155,
  });
  assert.ok(normalized);
  assert.equal(normalized!.id, 42);
  assert.deepEqual(normalized!.aiFindings, []);
  assert.deepEqual(normalized!.timelineEvents, []);
  assert.equal(normalized!.groundingSources?.length, 1);
  assert.equal(normalized!.groundingSources?.[0].uri, 'https://nist.gov');
  assert.equal(normalized!.confidenceScore, 100);
  assert.equal(normalized!.caseNumber, 'CASE-3');

  assert.equal(normalizeAnalysisResult(null), null);
  assert.equal(isAuthExpiredError({ status: 401 }), true);
  assert.equal(isAuthExpiredError({ status: 503 }), false);
});

test('parsePositiveIntId, stripJsonCodeFences, and formatDisplayDate handle edge cases', () => {
  assert.equal(parsePositiveIntId('42'), 42);
  assert.equal(parsePositiveIntId(7), 7);
  assert.equal(parsePositiveIntId('0'), null);
  assert.equal(parsePositiveIntId('-3'), null);
  assert.equal(parsePositiveIntId('12abc'), null);
  assert.equal(parsePositiveIntId(null), null);

  assert.equal(stripJsonCodeFences('```json\n{"a": 1}\n```'), '{"a": 1}');
  assert.equal(stripJsonCodeFences('  {"a": 1}  '), '{"a": 1}');

  assert.equal(formatDisplayDate(null), 'Date unavailable');
  assert.equal(formatDisplayDate('not-a-date'), 'not-a-date');
  assert.notEqual(formatDisplayDate('2026-11-25T12:00:00.000Z'), 'Invalid Date');
});

test('task lifecycle labels, BLOCKED status, tasks:approve permission, and computeCaseProgress work accurately', () => {
  assert.deepEqual([...VALID_TASK_STATUSES], ['OPEN', 'IN_PROGRESS', 'REVIEW', 'COMPLETED', 'BLOCKED']);
  assert.equal(TASK_STATUS_LABELS.OPEN, 'Pending');
  assert.equal(TASK_STATUS_LABELS.BLOCKED, 'Blocked');
  assert.equal(hasPermission('SUPER_ADMIN', 'tasks:approve'), true);
  assert.equal(hasPermission('CASE_MANAGER', 'tasks:approve'), true);
  assert.equal(hasPermission('INVESTIGATOR', 'tasks:approve'), false);

  assert.deepEqual(computeCaseProgress([]), {
    total: 0,
    pending: 0,
    inProgress: 0,
    review: 0,
    completed: 0,
    blocked: 0,
    percent: 0,
  });

  const progress = computeCaseProgress([
    { status: 'COMPLETED' },
    { status: 'REVIEW' },
    { status: 'IN_PROGRESS' },
    { status: 'OPEN' },
    { status: 'BLOCKED' },
  ]);
  assert.deepEqual(progress, {
    total: 5,
    pending: 1,
    inProgress: 1,
    review: 1,
    completed: 1,
    blocked: 1,
    percent: 43,
  });
});

