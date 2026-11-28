import type {
  AnalysisFindingItem,
  AnalysisResultRecord,
  AnalysisType,
  AnalystReviewStatus,
  CasePriority,
  CaseStatus,
  EvidenceCategory,
  EvidenceRecord,
  EvidenceStatus,
  GroundingSource,
  ModuleId,
  RoleName,
} from './types';

export const ROLE_LABELS: Record<RoleName, string> = {
  SUPER_ADMIN: 'Super Admin',
  INVESTIGATOR: 'Investigator',
  FORENSIC_ANALYST: 'Forensic Analyst',
  EVIDENCE_MANAGER: 'Evidence Manager',
  CASE_MANAGER: 'Case Manager',
};

export const CASE_STATUS_LABELS: Record<CaseStatus, string> = {
  NEW: 'New',
  UNDER_INVESTIGATION: 'Under Investigation',
  EVIDENCE_COLLECTION: 'Evidence Collection',
  FORENSIC_EXAMINATION: 'Forensic Examination',
  UNDER_REVIEW: 'Under Review',
  REPORT_SUBMITTED: 'Report Submitted',
  CLOSED: 'Closed',
  ARCHIVED: 'Archived',
};

export const EVIDENCE_STATUS_LABELS: Record<EvidenceStatus, string> = {
  COLLECTED: 'Collected',
  REGISTERED: 'Registered',
  UNDER_EXAMINATION: 'Under Examination',
  EXAMINATION_COMPLETED: 'Examination Completed',
  AWAITING_REVIEW: 'Awaiting Review',
  ARCHIVED: 'Archived',
};

export type PermissionAction =
  | 'employees:manage'
  | 'employees:view'
  | 'audit:view'
  | 'settings:manage'
  | 'cases:create'
  | 'cases:assign'
  | 'cases:view_all'
  | 'cases:update_status'
  | 'evidence:register'
  | 'evidence:transfer'
  | 'evidence:upload'
  | 'evidence:download'
  | 'analysis:run'
  | 'analysis:request'
  | 'analysis:review'
  | 'reports:create'
  | 'reports:approve'
  | 'tasks:assign'
  | 'tasks:update'
  | 'tasks:approve';

const ROLE_PERMISSIONS: Record<RoleName, PermissionAction[]> = {
  SUPER_ADMIN: [
    'employees:manage',
    'employees:view',
    'audit:view',
    'settings:manage',
    'cases:create',
    'cases:assign',
    'cases:view_all',
    'cases:update_status',
    'evidence:register',
    'evidence:transfer',
    'evidence:upload',
    'evidence:download',
    'analysis:run',
    'analysis:request',
    'analysis:review',
    'reports:create',
    'reports:approve',
    'tasks:assign',
    'tasks:update',
    'tasks:approve',
  ],
  CASE_MANAGER: [
    'employees:view',
    'cases:create',
    'cases:assign',
    'cases:view_all',
    'cases:update_status',
    'evidence:download',
    'analysis:request',
    'reports:create',
    'reports:approve',
    'tasks:assign',
    'tasks:update',
    'tasks:approve',
  ],
  INVESTIGATOR: [
    'cases:create',
    'cases:update_status',
    'evidence:upload',
    'evidence:download',
    'analysis:request',
    'reports:create',
    'tasks:update',
  ],
  FORENSIC_ANALYST: [
    'evidence:download',
    'analysis:run',
    'analysis:review',
    'reports:create',
    'tasks:update',
  ],
  EVIDENCE_MANAGER: [
    'evidence:register',
    'evidence:transfer',
    'evidence:upload',
    'evidence:download',
    'reports:create',
    'tasks:update',
  ],
};

export function hasPermission(role: RoleName, action: PermissionAction): boolean {
  return ROLE_PERMISSIONS[role]?.includes(action) ?? false;
}

const ROLE_MODULES: Record<RoleName, ModuleId[]> = {
  SUPER_ADMIN: [
    'overview',
    'cases',
    'crime-scene',
    'ai-analyzer',
    'image-forensics',
    'video-forensics',
    'audio-forensics',
    'document-intelligence',
    'evidence-vault',
    'chain-of-custody',
    'timeline',
    'suspects',
    'employees',
    'tasks',
    'reports',
    'notifications',
    'audit-logs',
    'settings',
  ],
  CASE_MANAGER: [
    'overview',
    'cases',
    'crime-scene',
    'ai-analyzer',
    'evidence-vault',
    'chain-of-custody',
    'timeline',
    'suspects',
    'employees',
    'tasks',
    'reports',
    'notifications',
    'settings',
  ],
  INVESTIGATOR: [
    'overview',
    'cases',
    'crime-scene',
    'ai-analyzer',
    'evidence-vault',
    'chain-of-custody',
    'timeline',
    'suspects',
    'tasks',
    'reports',
    'notifications',
    'settings',
  ],
  FORENSIC_ANALYST: [
    'overview',
    'cases',
    'ai-analyzer',
    'image-forensics',
    'video-forensics',
    'audio-forensics',
    'document-intelligence',
    'evidence-vault',
    'chain-of-custody',
    'timeline',
    'tasks',
    'reports',
    'notifications',
    'settings',
  ],
  EVIDENCE_MANAGER: [
    'overview',
    'cases',
    'evidence-vault',
    'chain-of-custody',
    'tasks',
    'reports',
    'notifications',
    'settings',
  ],
};

export function canAccessModule(role: RoleName, moduleId: ModuleId): boolean {
  return ROLE_MODULES[role]?.includes(moduleId) ?? false;
}

const ALLOWED_EVIDENCE_TRANSITIONS: Record<EvidenceStatus, EvidenceStatus[]> = {
  COLLECTED: ['REGISTERED', 'ARCHIVED'],
  REGISTERED: ['UNDER_EXAMINATION', 'AWAITING_REVIEW', 'ARCHIVED'],
  UNDER_EXAMINATION: ['EXAMINATION_COMPLETED', 'AWAITING_REVIEW'],
  EXAMINATION_COMPLETED: ['AWAITING_REVIEW', 'UNDER_EXAMINATION', 'ARCHIVED'],
  AWAITING_REVIEW: ['UNDER_EXAMINATION', 'ARCHIVED'],
  ARCHIVED: ['REGISTERED'],
};

export function canTransitionEvidenceStatus(
  fromStatus: EvidenceStatus,
  toStatus: EvidenceStatus
): boolean {
  if (fromStatus === toStatus) return true;
  return ALLOWED_EVIDENCE_TRANSITIONS[fromStatus]?.includes(toStatus) ?? false;
}

export function formatSequenceCode(prefix: string, year: number, seq: number): string {
  const padded = String(Math.max(1, seq)).padStart(4, '0');
  return `${prefix}-${year}-${padded}`;
}

export function verifySha256Match(expectedHash: string, actualHash: string): {
  valid: boolean;
  reason: string;
} {
  const a = expectedHash.trim().toLowerCase();
  const b = actualHash.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(a) || !/^[a-f0-9]{64}$/.test(b)) {
    return { valid: false, reason: 'Malformed SHA-256 digest' };
  }
  if (a !== b) {
    return { valid: false, reason: 'SHA-256 digest mismatch — file may be altered' };
  }
  return { valid: true, reason: 'SHA-256 digest verified intact' };
}

export function priorityWeight(priority: CasePriority): number {
  switch (priority) {
    case 'CRITICAL':
      return 4;
    case 'HIGH':
      return 3;
    case 'MEDIUM':
      return 2;
    case 'LOW':
      return 1;
  }
}

export function sanitizeConfidenceScore(score: unknown): number {
  const n = typeof score === 'number' ? score : Number(score);
  if (!Number.isFinite(n)) return 50;
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, i);
  return `${val >= 10 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}

export function isTransientAiError(err: unknown): boolean {
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;
  if (status === 429 || status === 503 || status === 502 || status === 504) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /\b(503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|ETIMEDOUT|ECONNRESET)\b/i.test(
    msg
  );
}

export function formatAiServiceError(err: unknown, modelName = 'gemini-4-hydrogen'): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown AI error');
  const trimmed = raw.trim();

  // Extract nested JSON error payload if the SDK serialized an HTTP API error body
  const jsonStart = trimmed.indexOf('{');
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(trimmed.slice(jsonStart)) as {
        error?: { code?: number; message?: string; status?: string };
        message?: string;
        code?: number;
        status?: string;
      };
      const inner = parsed.error ?? parsed;
      const code = inner.code;
      const status = (inner.status ?? '').toUpperCase();
      const innerMsg = (inner.message ?? '').trim();

      if (code === 503 || status === 'UNAVAILABLE') {
        return `The AI forensic service (${modelName}) is temporarily experiencing high demand (503). Please retry in a few moments.`;
      }
      if (code === 429 || status === 'RESOURCE_EXHAUSTED') {
        return `The AI forensic service (${modelName}) reached its temporary rate limit (429). Please wait a moment and retry.`;
      }
      if (code === 401 || code === 403 || status === 'PERMISSION_DENIED') {
        return `AI service authorization failed (${code ?? status}). Verify GEMINI_API_KEY configuration in server secrets.`;
      }
      if (innerMsg) {
        return `AI analysis error${code ? ` (${code})` : ''}: ${innerMsg}`;
      }
    } catch {
      // Fall back to plain message parsing below
    }
  }

  if (/\b503\b|UNAVAILABLE|high demand/i.test(trimmed)) {
    return `The AI forensic service (${modelName}) is temporarily experiencing high demand (503). Please retry in a few moments.`;
  }
  if (/\b429\b|RESOURCE_EXHAUSTED/i.test(trimmed)) {
    return `The AI forensic service (${modelName}) reached its temporary rate limit (429). Please wait a moment and retry.`;
  }
  return trimmed || 'Gemini AI forensic analysis failed.';
}

export interface EvidenceVaultFilters {
  search: string;
  categories: EvidenceCategory[];
  statuses: EvidenceStatus[];
  departmentIds: number[];
  dateFrom: string;
  dateTo: string;
}

export function countActiveVaultFilters(filters: EvidenceVaultFilters): number {
  let count = 0;
  if (filters.search.trim()) count += 1;
  count += filters.categories.length;
  count += filters.statuses.length;
  count += filters.departmentIds.length;
  if (filters.dateFrom) count += 1;
  if (filters.dateTo) count += 1;
  return count;
}

export function filterEvidenceRecords(
  records: EvidenceRecord[],
  filters: EvidenceVaultFilters
): EvidenceRecord[] {
  const q = filters.search.trim().toLowerCase();
  return records.filter((ev) => {
    if (filters.categories.length > 0 && !filters.categories.includes(ev.category)) {
      return false;
    }
    if (filters.statuses.length > 0 && !filters.statuses.includes(ev.status)) {
      return false;
    }
    if (
      filters.departmentIds.length > 0 &&
      (!ev.collectionDepartmentId || !filters.departmentIds.includes(ev.collectionDepartmentId))
    ) {
      return false;
    }
    const collectedDay = (ev.collectionTimestamp || ev.createdAt || '').slice(0, 10);
    if (filters.dateFrom && (!collectedDay || collectedDay < filters.dateFrom)) {
      return false;
    }
    if (filters.dateTo && (!collectedDay || collectedDay > filters.dateTo)) {
      return false;
    }
    if (q) {
      const hay = `${ev.evidenceCode} ${ev.title} ${ev.collectionLocation} ${ev.caseNumber ?? ''} ${ev.collectionDepartmentName ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function normalizeGroundingSources(
  chunks: Array<{ web?: { uri?: string; title?: string } }> | undefined | null
): GroundingSource[] {
  if (!Array.isArray(chunks)) return [];
  const seen = new Set<string>();
  const out: GroundingSource[] = [];
  for (const chunk of chunks) {
    const uri = (chunk?.web?.uri || '').trim();
    if (!uri) continue;
    try {
      const parsed = new URL(uri);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    } catch {
      continue;
    }
    if (seen.has(uri)) continue;
    seen.add(uri);
    const title = (chunk?.web?.title || '').trim() || uri;
    out.push({ title, uri });
  }
  return out;
}

export function safeParseJsonArray<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export function normalizeAnalysisResult(raw: unknown): AnalysisResultRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = Number(r.id);
  const evidenceId = Number(r.evidenceId);
  const caseId = Number(r.caseId);
  if (!Number.isFinite(id) || !Number.isFinite(evidenceId) || !Number.isFinite(caseId)) {
    return null;
  }

  const findingsRaw = safeParseJsonArray<Record<string, unknown>>(r.aiFindings);
  const aiFindings: AnalysisFindingItem[] = findingsRaw.map((f) => ({
    category: String(f?.category ?? 'General Observation'),
    observation: String(f?.observation ?? ''),
    investigativeLead: String(f?.investigativeLead ?? ''),
    confidence:
      f?.confidence === 'HIGH' || f?.confidence === 'LOW' ? f.confidence : 'MEDIUM',
  }));

  const timelineRaw = safeParseJsonArray<Record<string, unknown>>(r.timelineEvents);
  const timelineEvents = timelineRaw.map((ev) => ({
    timestamp: String(ev?.timestamp ?? '—'),
    event: String(ev?.event ?? 'Observed Event'),
    note: String(ev?.note ?? ''),
  }));

  const sourcesRaw = safeParseJsonArray<Record<string, unknown>>(r.groundingSources);
  const groundingSources: GroundingSource[] = [];
  for (const s of sourcesRaw) {
    const uri = typeof s?.uri === 'string' ? s.uri.trim() : '';
    if (!uri) continue;
    try {
      const parsedUrl = new URL(uri);
      if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') continue;
    } catch {
      continue;
    }
    groundingSources.push({
      title: typeof s?.title === 'string' && s.title.trim() ? s.title.trim() : uri,
      uri,
    });
  }

  const validTypes: AnalysisType[] = [
    'IMAGE',
    'IMAGE_COMPARE',
    'VIDEO',
    'AUDIO',
    'DOCUMENT',
    'CRIME_SCENE',
  ];
  const analysisType = validTypes.includes(r.analysisType as AnalysisType)
    ? (r.analysisType as AnalysisType)
    : 'IMAGE';

  const validReview: AnalystReviewStatus[] = [
    'PENDING_REVIEW',
    'VERIFIED_BY_ANALYST',
    'REVISION_REQUESTED',
  ];
  const analystReviewStatus = validReview.includes(r.analystReviewStatus as AnalystReviewStatus)
    ? (r.analystReviewStatus as AnalystReviewStatus)
    : 'PENDING_REVIEW';

  const nowIso = new Date().toISOString();

  return {
    id,
    requestId: r.requestId != null ? Number(r.requestId) : null,
    evidenceId,
    evidenceCode: r.evidenceCode ? String(r.evidenceCode) : `EVD-${evidenceId}`,
    evidenceTitle: r.evidenceTitle ? String(r.evidenceTitle) : 'Digital Evidence Item',
    caseId,
    caseNumber: r.caseNumber ? String(r.caseNumber) : `CASE-${caseId}`,
    analysisType,
    modelUsed: String(r.modelUsed ?? 'gemini-4-hydrogen'),
    processingTimestamp: String(r.processingTimestamp ?? r.createdAt ?? nowIso),
    originalFileRef: String(r.originalFileRef ?? 'Unavailable'),
    observedInformation: String(r.observedInformation ?? 'No direct observations recorded.'),
    aiFindings,
    potentiallyRelevantDetails: String(r.potentiallyRelevantDetails ?? 'None flagged.'),
    uncertaintiesLimitations: String(
      r.uncertaintiesLimitations ?? 'Standard forensic media and framing limitations apply.'
    ),
    confidenceScore: sanitizeConfidenceScore(r.confidenceScore),
    confidenceExplanation: String(
      r.confidenceExplanation ?? 'Confidence reflects source clarity and available context.'
    ),
    extractedText: typeof r.extractedText === 'string' ? r.extractedText : '',
    timelineEvents,
    analystReviewStatus,
    analystNotes: typeof r.analystNotes === 'string' ? r.analystNotes : null,
    reviewedBy: r.reviewedBy != null ? Number(r.reviewedBy) : null,
    reviewedByName: typeof r.reviewedByName === 'string' ? r.reviewedByName : null,
    reviewedAt: typeof r.reviewedAt === 'string' ? r.reviewedAt : null,
    generatedReportSummary: String(
      r.generatedReportSummary ?? 'AI-assisted forensic summary pending human review.'
    ),
    groundingSummary: typeof r.groundingSummary === 'string' ? r.groundingSummary : '',
    groundingSources,
    createdAt: String(r.createdAt ?? r.processingTimestamp ?? nowIso),
  };
}

export function isAuthExpiredError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null && 'status' in err) {
    return Number((err as { status?: unknown }).status) === 401;
  }
  return false;
}

export const VALID_CASE_STATUSES: readonly CaseStatus[] = [
  'NEW',
  'UNDER_INVESTIGATION',
  'EVIDENCE_COLLECTION',
  'FORENSIC_EXAMINATION',
  'UNDER_REVIEW',
  'REPORT_SUBMITTED',
  'CLOSED',
  'ARCHIVED',
];

export const VALID_CASE_PRIORITIES: readonly CasePriority[] = [
  'LOW',
  'MEDIUM',
  'HIGH',
  'CRITICAL',
];

export const VALID_EVIDENCE_CATEGORIES: readonly EvidenceCategory[] = [
  'IMAGE',
  'VIDEO',
  'AUDIO',
  'DOCUMENT',
  'DIGITAL_LOG',
  'PHYSICAL_RECORD',
];

export const VALID_EVIDENCE_STATUSES: readonly EvidenceStatus[] = [
  'COLLECTED',
  'REGISTERED',
  'UNDER_EXAMINATION',
  'EXAMINATION_COMPLETED',
  'AWAITING_REVIEW',
  'ARCHIVED',
];

export const VALID_ANALYSIS_TYPES: readonly AnalysisType[] = [
  'IMAGE',
  'IMAGE_COMPARE',
  'VIDEO',
  'AUDIO',
  'DOCUMENT',
  'CRIME_SCENE',
];

export const VALID_TASK_STATUSES = [
  'OPEN',
  'IN_PROGRESS',
  'REVIEW',
  'COMPLETED',
  'BLOCKED',
] as const;

export const TASK_STATUS_LABELS: Record<(typeof VALID_TASK_STATUSES)[number], string> = {
  OPEN: 'Pending',
  IN_PROGRESS: 'In Progress',
  REVIEW: 'Under Review',
  COMPLETED: 'Completed',
  BLOCKED: 'Blocked',
};

export function computeCaseProgress(
  tasks: Array<{ status: string }>
): {
  total: number;
  pending: number;
  inProgress: number;
  review: number;
  completed: number;
  blocked: number;
  percent: number;
} {
  const total = tasks.length;
  let pending = 0;
  let inProgress = 0;
  let review = 0;
  let completed = 0;
  let blocked = 0;
  for (const t of tasks) {
    if (t.status === 'COMPLETED') completed += 1;
    else if (t.status === 'REVIEW') review += 1;
    else if (t.status === 'IN_PROGRESS') inProgress += 1;
    else if (t.status === 'BLOCKED') blocked += 1;
    else pending += 1;
  }
  const weighted = completed + review * 0.75 + inProgress * 0.4;
  const percent = total > 0 ? Math.round((weighted / total) * 100) : 0;
  return { total, pending, inProgress, review, completed, blocked, percent };
}

export function parsePositiveIntId(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

export function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i);
  return fenced ? fenced[1].trim() : trimmed;
}

export function formatDisplayDate(value: unknown, fallback = 'Date unavailable'): string {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString();
}
