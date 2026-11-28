export type RoleName =
  | 'SUPER_ADMIN'
  | 'INVESTIGATOR'
  | 'FORENSIC_ANALYST'
  | 'EVIDENCE_MANAGER'
  | 'CASE_MANAGER';

export type EmployeeStatus = 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED';

export type CasePriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export type CaseStatus =
  | 'NEW'
  | 'UNDER_INVESTIGATION'
  | 'EVIDENCE_COLLECTION'
  | 'FORENSIC_EXAMINATION'
  | 'UNDER_REVIEW'
  | 'REPORT_SUBMITTED'
  | 'CLOSED'
  | 'ARCHIVED';

export type EvidenceCategory =
  | 'IMAGE'
  | 'VIDEO'
  | 'AUDIO'
  | 'DOCUMENT'
  | 'DIGITAL_LOG'
  | 'PHYSICAL_RECORD';

export type EvidenceStatus =
  | 'COLLECTED'
  | 'REGISTERED'
  | 'UNDER_EXAMINATION'
  | 'EXAMINATION_COMPLETED'
  | 'AWAITING_REVIEW'
  | 'ARCHIVED';

export type AnalysisType =
  | 'IMAGE'
  | 'IMAGE_COMPARE'
  | 'VIDEO'
  | 'AUDIO'
  | 'DOCUMENT'
  | 'CRIME_SCENE';

export type AnalystReviewStatus =
  | 'PENDING_REVIEW'
  | 'VERIFIED_BY_ANALYST'
  | 'REVISION_REQUESTED'
  | 'REJECTED';

export type ModuleId =
  | 'overview'
  | 'cases'
  | 'crime-scene'
  | 'ai-analyzer'
  | 'image-forensics'
  | 'video-forensics'
  | 'audio-forensics'
  | 'document-intelligence'
  | 'evidence-vault'
  | 'chain-of-custody'
  | 'timeline'
  | 'suspects'
  | 'employees'
  | 'tasks'
  | 'reports'
  | 'notifications'
  | 'audit-logs'
  | 'settings';

export interface UserProfile {
  id: number;
  employeeId: string;
  name: string;
  email: string;
  role: RoleName;
  roleLabel: string;
  jobTitle?: string;
  unitName?: string;
  departmentId: number;
  departmentName: string;
  investigationDomain: string;
  status: EmployeeStatus;
  lastActivityAt: string | null;
  createdAt: string;
  isDemo?: boolean;
  isSimulatedOnline?: boolean;
}

export interface DepartmentRecord {
  id: number;
  name: string;
  code: string;
  description: string;
}

export interface CaseRecord {
  id: number;
  caseNumber: string;
  title: string;
  description: string;
  incidentCategory: string;
  incidentDate: string;
  incidentLocation: string;
  priority: CasePriority;
  status: CaseStatus;
  deadline: string | null;
  createdBy: number;
  createdByName?: string;
  caseManagerId: number | null;
  caseManagerName?: string;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
  evidenceCount?: number;
  openTasksCount?: number;
  assignedInvestigatorId?: number | null;
  assignedInvestigatorName?: string | null;
  assignedAnalystId?: number | null;
  assignedAnalystName?: string | null;
}

export interface EvidenceRecord {
  id: number;
  evidenceCode: string;
  caseId: number;
  caseNumber?: string;
  caseTitle?: string;
  title: string;
  category: EvidenceCategory;
  description: string;
  collectedBy: number;
  collectedByName?: string;
  collectionDepartmentId?: number;
  collectionDepartmentName?: string;
  collectionLocation: string;
  collectionTimestamp: string;
  storageLocation: string;
  currentCustodianId: number;
  currentCustodianName?: string;
  status: EvidenceStatus;
  preservationHold: boolean;
  documentationComplete: boolean;
  missingDocFlag: string | null;
  isDemo: boolean;
  createdAt: string;
  latestFile?: EvidenceFileRecord | null;
}

export interface EvidenceFileRecord {
  id: number;
  evidenceId: number;
  version: number;
  originalFilename: string;
  mimeType: string;
  fileSize: number;
  sha256Hash: string;
  metadataJson: string;
  uploadedBy: number;
  uploadedByName?: string;
  uploadedAt: string;
}

export interface ChainOfCustodyRecord {
  id: number;
  evidenceId: number;
  evidenceCode?: string;
  actorUserId: number;
  actorName?: string;
  actorEmployeeId?: string;
  actionPerformed: string;
  previousState: string | null;
  newState: string;
  reason: string;
  integrityHash: string | null;
  verified: boolean;
  timestamp: string;
}

export interface EvidenceTransferRecord {
  id: number;
  evidenceId: number;
  evidenceCode?: string;
  evidenceTitle?: string;
  fromUserId: number;
  fromUserName?: string;
  toUserId: number;
  toUserName?: string;
  reason: string;
  status: 'PENDING' | 'ACCEPTED' | 'COMPLETED' | 'REJECTED';
  requestedAt: string;
  completedAt: string | null;
}

export interface AnalysisFindingItem {
  category: string;
  observation: string;
  investigativeLead: string;
  confidence: 'LOW' | 'MEDIUM' | 'HIGH';
}

export interface AnalysisResultRecord {
  id: number;
  requestId: number | null;
  evidenceId: number;
  evidenceCode?: string;
  evidenceTitle?: string;
  caseId: number;
  caseNumber?: string;
  analysisType: AnalysisType;
  modelUsed: string;
  processingTimestamp: string;
  originalFileRef: string;
  observedInformation: string;
  aiFindings: AnalysisFindingItem[];
  potentiallyRelevantDetails: string;
  uncertaintiesLimitations: string;
  confidenceScore: number;
  confidenceExplanation: string;
  extractedText?: string;
  timelineEvents?: Array<{ timestamp: string; event: string; note: string }>;
  analystReviewStatus: AnalystReviewStatus;
  analystNotes: string | null;
  reviewedBy: number | null;
  reviewedByName?: string | null;
  reviewedAt: string | null;
  generatedReportSummary: string;
  groundingSummary?: string;
  groundingSources?: GroundingSource[];
  createdAt: string;
}

export interface GroundingSource {
  title: string;
  uri: string;
}

export interface SuspectPoiRecord {
  id: number;
  caseId: number;
  caseNumber?: string;
  fullName: string;
  alias: string | null;
  classification: 'SUSPECT' | 'PERSON_OF_INTEREST' | 'WITNESS';
  physicalDescription: string;
  knownLocation: string;
  notes: string;
  status: string;
  createdBy: number;
  createdByName?: string;
  createdAt: string;
}

export interface InvestigationNoteRecord {
  id: number;
  caseId: number;
  authorId: number;
  authorName?: string;
  authorRole?: RoleName;
  noteType: 'OBSERVATION' | 'NOTE' | 'FINDING' | 'MESSAGE';
  content: string;
  isCrimeScene: boolean;
  locationTag: string | null;
  createdAt: string;
}

export interface TimelineEventRecord {
  id: number;
  caseId: number;
  caseNumber?: string;
  eventTime: string;
  title: string;
  description: string;
  eventType: string;
  actorId: number;
  actorName?: string;
  evidenceId: number | null;
  evidenceCode?: string | null;
  createdAt: string;
}

export type TaskStatus = 'OPEN' | 'IN_PROGRESS' | 'REVIEW' | 'COMPLETED' | 'BLOCKED';

export interface TaskCommentRecord {
  id: number;
  taskId: number;
  userId: number | null;
  authorName: string;
  authorRole: string;
  comment: string;
  commentType: 'COMMENT' | 'SUBMISSION' | 'REVIEW_APPROVAL' | 'REVIEW_REJECTION';
  isSimulated: boolean;
  createdAt: string;
}

export interface TaskRecord {
  id: number;
  caseId: number;
  caseNumber?: string;
  caseTitle?: string;
  title: string;
  description: string;
  assignedTo: number;
  assignedToName?: string;
  assignedToRole?: string;
  assignedBy: number;
  assignedByName?: string;
  priority: CasePriority;
  dueDate: string | null;
  status: TaskStatus;
  completedAt?: string | null;
  isDemo?: boolean;
  isSimulated?: boolean;
  createdAt: string;
  comments?: TaskCommentRecord[];
}

export interface ReportRecord {
  id: number;
  reportNumber: string;
  caseId: number;
  caseNumber?: string;
  caseTitle?: string;
  evidenceId: number | null;
  evidenceCode?: string | null;
  analysisResultId: number | null;
  reportType: string;
  title: string;
  humanConclusions: string;
  aiContentSummary: string;
  status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REVISION_REQUESTED';
  createdBy: number;
  createdByName?: string;
  reviewedBy: number | null;
  reviewedByName?: string | null;
  isDemo?: boolean;
  isSimulated?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationRecord {
  id: number;
  userId: number;
  title: string;
  message: string;
  category: string;
  relatedCaseId: number | null;
  relatedEvidenceId: number | null;
  isRead: boolean;
  createdAt: string;
}

export interface AuditLogRecord {
  id: number;
  userId: number | null;
  userEmail: string;
  roleName: string;
  action: string;
  entityType: string;
  entityId: string;
  details: string;
  ipAddress: string;
  timestamp: string;
}

export interface ActivityFeedRecord {
  id: number;
  userId: number | null;
  employeeId: string | null;
  employeeName: string;
  employeeRole: string;
  departmentName: string;
  action: string;
  details: string;
  caseId: number | null;
  caseNumber: string | null;
  entityType: string;
  entityId: string;
  status: string;
  isDemo: boolean;
  isSimulated: boolean;
  createdAt: string;
}

export type DemoSimulationLifecycle = 'IDLE' | 'RUNNING' | 'PAUSED' | 'STOPPED' | 'COMPLETED';

export interface DemoSimulationState {
  seeded: boolean;
  environmentCode: string;
  environmentName: string;
  status: DemoSimulationLifecycle;
  speedMultiplier: number;
  currentStep: number;
  totalSteps: number;
  currentStepLabel: string;
  demoCaseId: number | null;
  demoCaseNumber: string | null;
  startedAt: string | null;
  updatedAt: string | null;
}

export type SocketConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
