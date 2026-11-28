import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Activity,
  ArrowLeft,
  Calendar,
  Check,
  CheckSquare,
  MapPin,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  UserPlus,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  CASE_STATUS_LABELS,
  TASK_STATUS_LABELS,
  formatDisplayDate,
  hasPermission,
} from '../shared/forensicsRules';
import type {
  ActivityFeedRecord,
  AnalysisResultRecord,
  CasePriority,
  CaseRecord,
  CaseStatus,
  InvestigationNoteRecord,
  TaskRecord,
  TaskStatus,
  UserProfile,
} from '../shared/types';

interface CaseProgressSummary {
  total: number;
  pending: number;
  inProgress: number;
  review: number;
  completed: number;
  blocked: number;
  percent: number;
}

interface CaseDetailsPayload {
  caseData: CaseRecord;
  team: Array<{
    id: number;
    userId: number;
    roleInCase: string;
    assignedAt?: string;
    employeeId: string;
    name: string;
    email?: string;
    role: string;
    roleLabel: string;
    jobTitle?: string;
    unitName?: string;
    isSimulatedOnline?: boolean;
    lastActivityAt?: string | null;
    departmentName: string;
  }>;
  evidence: Array<{
    id: number;
    evidence_code: string;
    title: string;
    category: string;
    status: string;
    collected_by_name: string;
    current_custodian_name: string;
  }>;
  analyses: Array<AnalysisResultRecord & { evidence_code: string; evidence_title: string }>;
  analysisRequests: Array<{
    id: number;
    evidenceId: number;
    evidenceCode: string;
    evidenceTitle: string;
    analysisType: string;
    priority: string;
    instructions: string;
    status: string;
    requestedByName: string;
    assignedAnalystName: string | null;
    isSimulated: number;
    createdAt: string;
  }>;
  tasks: TaskRecord[];
  progress: CaseProgressSummary;
  activities: ActivityFeedRecord[];
  notes: Array<{
    id: number;
    note_type: string;
    content: string;
    is_crime_scene: number;
    location_tag: string | null;
    author_name: string;
    is_simulated?: number;
    created_at: string;
  }>;
  timeline: Array<{
    id: number;
    event_time: string;
    title: string;
    description: string;
    event_type: string;
    actor_name: string;
    evidence_code: string | null;
    is_simulated?: number;
  }>;
  suspects: Array<{
    id: number;
    full_name: string;
    alias: string | null;
    classification: string;
    known_location: string;
    notes: string;
    status: string;
  }>;
  reports: Array<{
    id: number;
    report_number: string;
    report_type: string;
    title: string;
    status: string;
    created_by_name: string;
    is_simulated?: number;
    created_at: string;
  }>;
}

interface CaseEmployeeActivityPayload {
  profile: UserProfile;
  tasks: Array<{
    id: number;
    title: string;
    description: string;
    priority: string;
    dueDate: string | null;
    status: TaskStatus;
    completedAt: string | null;
    isSimulated: number;
    createdAt: string;
  }>;
  activities: ActivityFeedRecord[];
  custodyEvents: Array<{
    id: number;
    evidenceCode: string;
    actionPerformed: string;
    newState: string;
    reason: string;
    timestamp: string;
  }>;
  notes: Array<{
    id: number;
    noteType: string;
    content: string;
    locationTag: string | null;
    createdAt: string;
  }>;
}

interface CasesViewProps {
  user: UserProfile;
  selectedCaseId: number | null;
  onSelectCase: (caseId: number | null, label: string | null) => void;
  onOpenEvidenceInAnalyzer: (evidenceId: number) => void;
  refreshSignal: number;
}

export function CasesView({
  user,
  selectedCaseId,
  onSelectCase,
  onOpenEvidenceInAnalyzer,
  refreshSignal,
}: CasesViewProps) {
  const [cases, setCases] = useState<CaseRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [priorityFilter, setPriorityFilter] = useState('ALL');

  // Create Case Modal
  const [showCreate, setShowCreate] = useState(false);
  const [staffList, setStaffList] = useState<UserProfile[]>([]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [incidentCategory, setIncidentCategory] = useState('Commercial Burglary');
  const [incidentDate, setIncidentDate] = useState(new Date().toISOString().slice(0, 10));
  const [incidentLocation, setIncidentLocation] = useState('');
  const [priority, setPriority] = useState<CasePriority>('HIGH');
  const [deadline, setDeadline] = useState('');
  const [assignedInvestigatorId, setAssignedInvestigatorId] = useState('');
  const [assignedAnalystId, setAssignedAnalystId] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Case Details state
  const [details, setDetails] = useState<CaseDetailsPayload | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsTab, setDetailsTab] = useState<
    'overview' | 'tasks' | 'evidence' | 'activity' | 'timeline' | 'notes' | 'suspects' | 'reports'
  >('overview');
  const [modalError, setModalError] = useState<string | null>(null);

  // Selected Team Member Activity Modal
  const [selectedMemberActivity, setSelectedMemberActivity] =
    useState<CaseEmployeeActivityPayload | null>(null);
  const [memberActivityLoading, setMemberActivityLoading] = useState(false);
  const [memberActivityError, setMemberActivityError] = useState<string | null>(null);

  // Sub-forms inside Case Details
  const [noteContent, setNoteContent] = useState('');
  const [noteType, setNoteType] = useState<InvestigationNoteRecord['noteType']>('OBSERVATION');
  const [noteLocationTag, setNoteLocationTag] = useState('');
  const [submittingNote, setSubmittingNote] = useState(false);

  const [tlTitle, setTlTitle] = useState('');
  const [tlTime, setTlTime] = useState(new Date().toISOString().slice(0, 16));
  const [tlDesc, setTlDesc] = useState('');
  const [submittingTimeline, setSubmittingTimeline] = useState(false);

  const [assignUserId, setAssignUserId] = useState('');
  const [assignRoleLabel, setAssignRoleLabel] = useState('Investigator');
  const [submittingAssign, setSubmittingAssign] = useState(false);

  // Inline Case Task creation & comments
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskDesc, setNewTaskDesc] = useState('');
  const [newTaskAssignee, setNewTaskAssignee] = useState('');
  const [newTaskPriority, setNewTaskPriority] = useState<CasePriority>('MEDIUM');
  const [newTaskDue, setNewTaskDue] = useState('');
  const [submittingTask, setSubmittingTask] = useState(false);
  const [taskCommentDrafts, setTaskCommentDrafts] = useState<Record<number, string>>({});

  const onSelectCaseRef = useRef(onSelectCase);
  useEffect(() => {
    onSelectCaseRef.current = onSelectCase;
  }, [onSelectCase]);

  const loadCases = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (priorityFilter !== 'ALL') qs.set('priority', priorityFilter);
      if (search.trim()) qs.set('search', search.trim());
      const rows = await api.get<CaseRecord[]>(`/api/cases?${qs.toString()}`);
      setCases(rows);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load cases');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, priorityFilter, search]);

  const loadStaff = useCallback(async () => {
    if (
      !hasPermission(user.role, 'cases:assign') &&
      !hasPermission(user.role, 'cases:create') &&
      !hasPermission(user.role, 'tasks:assign')
    ) {
      return;
    }
    try {
      const rows = await api.get<UserProfile[]>('/api/staff/directory');
      setStaffList(rows.filter((s) => s.status === 'ACTIVE'));
    } catch {
      // ignore if user role cannot load staff roster
    }
  }, [user.role]);

  const loadCaseDetails = useCallback(async (id: number) => {
    setDetailsLoading(true);
    try {
      const res = await api.get<CaseDetailsPayload>(`/api/cases/${id}`);
      setDetails(res);
      setError(null);
      onSelectCaseRef.current(id, res.caseData.caseNumber);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load case details');
    } finally {
      setDetailsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCases();
    loadStaff();
  }, [loadCases, loadStaff, refreshSignal]);

  useEffect(() => {
    if (selectedCaseId) {
      loadCaseDetails(selectedCaseId);
    } else {
      setDetails(null);
      setDetailsLoading(false);
    }
  }, [selectedCaseId, loadCaseDetails, refreshSignal]);

  const handleInspectTeamMember = async (caseId: number, userId: number) => {
    setMemberActivityLoading(true);
    setMemberActivityError(null);
    setSelectedMemberActivity(null);
    try {
      const res = await api.get<CaseEmployeeActivityPayload>(
        `/api/cases/${caseId}/employees/${userId}/activity`
      );
      setSelectedMemberActivity(res);
    } catch (err) {
      setMemberActivityError(
        err instanceof Error ? err.message : 'Unable to load employee case activity'
      );
    } finally {
      setMemberActivityLoading(false);
    }
  };

  const handleCreateCase = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setModalError(null);
    setError(null);
    try {
      const created = await api.post<{ id: number; caseNumber: string }>('/api/cases', {
        title,
        description,
        incidentCategory,
        incidentDate,
        incidentLocation,
        priority,
        deadline: deadline || undefined,
        assignedInvestigatorId: assignedInvestigatorId ? Number(assignedInvestigatorId) : undefined,
        assignedAnalystId: assignedAnalystId ? Number(assignedAnalystId) : undefined,
      });
      setShowCreate(false);
      setTitle('');
      setDescription('');
      setIncidentLocation('');
      await loadCases();
      onSelectCaseRef.current(created.id, created.caseNumber);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to create case');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (newStatus: CaseStatus) => {
    if (!details) return;
    setError(null);
    try {
      await api.patch(`/api/cases/${details.caseData.id}`, { status: newStatus });
      await loadCaseDetails(details.caseData.id);
      await loadCases();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update case status');
    }
  };

  const handlePriorityChange = async (newPriority: CasePriority) => {
    if (!details) return;
    setError(null);
    try {
      await api.patch(`/api/cases/${details.caseData.id}`, { priority: newPriority });
      await loadCaseDetails(details.caseData.id);
      await loadCases();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update case priority');
    }
  };

  const handleAddNote = async (e: FormEvent) => {
    e.preventDefault();
    if (!details || !noteContent.trim() || submittingNote) return;
    setSubmittingNote(true);
    setError(null);
    try {
      await api.post(`/api/cases/${details.caseData.id}/notes`, {
        content: noteContent,
        noteType,
        isCrimeScene: noteType === 'OBSERVATION',
        locationTag: noteLocationTag,
      });
      setNoteContent('');
      setNoteLocationTag('');
      await loadCaseDetails(details.caseData.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save case note');
    } finally {
      setSubmittingNote(false);
    }
  };

  const handleAddTimeline = async (e: FormEvent) => {
    e.preventDefault();
    if (!details || !tlTitle.trim() || submittingTimeline) return;
    setSubmittingTimeline(true);
    setError(null);
    try {
      await api.post(`/api/cases/${details.caseData.id}/timeline`, {
        eventTime: tlTime,
        title: tlTitle,
        description: tlDesc,
        eventType: 'INVESTIGATION_EVENT',
      });
      setTlTitle('');
      setTlDesc('');
      await loadCaseDetails(details.caseData.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add timeline event');
    } finally {
      setSubmittingTimeline(false);
    }
  };

  const handleAssignMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!details || !assignUserId || submittingAssign) return;
    setSubmittingAssign(true);
    setError(null);
    try {
      await api.post(`/api/cases/${details.caseData.id}/assign`, {
        userId: Number(assignUserId),
        roleInCase: assignRoleLabel,
      });
      setAssignUserId('');
      await loadCaseDetails(details.caseData.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to assign team member');
    } finally {
      setSubmittingAssign(false);
    }
  };

  const handleCreateCaseTask = async (e: FormEvent) => {
    e.preventDefault();
    if (!details || !newTaskTitle.trim() || !newTaskAssignee || submittingTask) return;
    setSubmittingTask(true);
    setError(null);
    try {
      await api.post('/api/tasks', {
        caseId: details.caseData.id,
        title: newTaskTitle.trim(),
        description: newTaskDesc.trim(),
        assignedTo: Number(newTaskAssignee),
        priority: newTaskPriority,
        dueDate: newTaskDue || undefined,
      });
      setNewTaskTitle('');
      setNewTaskDesc('');
      setNewTaskAssignee('');
      setNewTaskDue('');
      await loadCaseDetails(details.caseData.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create task');
    } finally {
      setSubmittingTask(false);
    }
  };

  const handleCaseTaskStatus = async (taskId: number, nextStatus: TaskStatus) => {
    if (!details) return;
    setError(null);
    try {
      const comment = taskCommentDrafts[taskId]?.trim();
      await api.patch(`/api/tasks/${taskId}`, {
        status: nextStatus,
        ...(comment ? { comment } : {}),
      });
      if (comment) {
        setTaskCommentDrafts((prev) => ({ ...prev, [taskId]: '' }));
      }
      await loadCaseDetails(details.caseData.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update task status');
    }
  };

  const handleAddCaseTaskComment = async (taskId: number) => {
    if (!details) return;
    const comment = taskCommentDrafts[taskId]?.trim();
    if (!comment) return;
    setError(null);
    try {
      await api.post(`/api/tasks/${taskId}/comments`, { comment });
      setTaskCommentDrafts((prev) => ({ ...prev, [taskId]: '' }));
      await loadCaseDetails(details.caseData.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to post task comment');
    }
  };

  const handleReviewCaseTask = async (taskId: number, decision: 'APPROVE' | 'REJECT') => {
    if (!details) return;
    setError(null);
    try {
      const comment = taskCommentDrafts[taskId]?.trim();
      await api.post(`/api/tasks/${taskId}/review`, {
        decision,
        ...(comment ? { comment } : {}),
      });
      if (comment) {
        setTaskCommentDrafts((prev) => ({ ...prev, [taskId]: '' }));
      }
      await loadCaseDetails(details.caseData.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to review task');
    }
  };

  // CASE DETAILS LOADING / ERROR GUARD
  if (selectedCaseId && !details) {
    return (
      <div className="space-y-4">
        <button
          type="button"
          onClick={() => onSelectCaseRef.current(null, null)}
          className="inline-flex items-center gap-1.5 text-xs text-cyan-400 hover:text-cyan-300"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to All Cases
        </button>
        {detailsLoading ? (
          <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-6 text-xs text-slate-400">
            Loading case dossier...
          </div>
        ) : (
          <div className="bg-red-950/50 border border-red-800/70 text-red-200 text-xs px-4 py-4 rounded-xl flex items-center justify-between gap-3">
            <span>{error || 'Unable to load case details.'}</span>
            <button
              type="button"
              onClick={() => loadCaseDetails(selectedCaseId)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-900/60 hover:bg-red-800/70 border border-red-700 text-white"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </button>
          </div>
        )}
      </div>
    );
  }

  // CASE DETAILS LIVE WORKSPACE
  if (selectedCaseId && details) {
    const c = details.caseData;
    const pendingReportsCount = details.reports.filter((r) => r.status === 'SUBMITTED').length;
    const pendingApprovals = details.progress.review + pendingReportsCount;

    return (
      <div className="space-y-6">
        {error && (
          <div className="bg-red-950/50 border border-red-800/70 text-red-200 text-xs px-4 py-3 rounded-lg flex items-center justify-between gap-3">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)} className="text-red-300 hover:text-white">
              Dismiss
            </button>
          </div>
        )}

        {c.isDemo && (
          <div className="bg-amber-950/35 border border-amber-700/50 text-amber-200 text-xs px-4 py-2.5 rounded-lg flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong className="font-semibold">DEMO DATA WORKSPACE</strong> · Fictional investigation
              case assigned to the Digital Investigation Unit. Kept isolated from real agency files.
            </span>
            <span className="font-mono text-amber-300">{c.caseNumber}</span>
          </div>
        )}

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <button
              type="button"
              onClick={() => onSelectCase(null, null)}
              className="inline-flex items-center gap-1.5 text-xs text-cyan-400 hover:text-cyan-300"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to All Cases
            </button>
            <h1 className="text-xl font-semibold text-white">{c.title}</h1>
            <div className="text-xs text-slate-400 flex flex-wrap items-center gap-2">
              <span className="font-mono text-cyan-400">{c.caseNumber}</span>
              <span>·</span>
              <span>{c.incidentCategory}</span>
              <span>·</span>
              <span>Location: {c.incidentLocation}</span>
              <span>·</span>
              <span className="font-mono text-slate-300">
                Pending Approvals: {pendingApprovals}
              </span>
            </div>
          </div>

          {hasPermission(user.role, 'cases:update_status') && (
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <label className="text-xs text-slate-400" htmlFor="case-priority-select">
                  Priority:
                </label>
                <select
                  id="case-priority-select"
                  value={c.priority}
                  onChange={(e) => handlePriorityChange(e.target.value as CasePriority)}
                  className="bg-[#0F1623] border border-[#243248] rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500"
                >
                  <option value="LOW">Low</option>
                  <option value="MEDIUM">Medium</option>
                  <option value="HIGH">High</option>
                  <option value="CRITICAL">Critical</option>
                </select>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs text-slate-400" htmlFor="case-status-select">
                  Status:
                </label>
                <select
                  id="case-status-select"
                  value={c.status}
                  onChange={(e) => handleStatusChange(e.target.value as CaseStatus)}
                  className="bg-[#0F1623] border border-[#243248] rounded-lg px-3 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500"
                >
                  {Object.entries(CASE_STATUS_LABELS).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </div>

        {/* Live Case Progress Banner */}
        <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-white">Live Case Execution Progress</span>
            <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] tabular-nums text-slate-300">
              <span>{details.progress.completed} Completed</span>
              <span>·</span>
              <span className="text-amber-300">{details.progress.review} Under Review</span>
              <span>·</span>
              <span className="text-cyan-300">{details.progress.inProgress} In Progress</span>
              <span>·</span>
              <span>{details.progress.pending} Pending</span>
              {details.progress.blocked > 0 && (
                <>
                  <span>·</span>
                  <span className="text-red-400">{details.progress.blocked} Blocked</span>
                </>
              )}
              <span className="text-emerald-400 font-semibold">{details.progress.percent}%</span>
            </div>
          </div>
          <div className="h-2 bg-[#0B111C] border border-[#1B273B] rounded-full overflow-hidden">
            <div
              className="h-full bg-cyan-500 transition-all duration-300"
              style={{ width: `${details.progress.percent}%` }}
            />
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="flex items-center gap-1 bg-[#0F1623] border border-[#1F2B3E] p-1 rounded-lg overflow-x-auto">
          {(
            [
              ['overview', 'Overview & Team'],
              ['tasks', `Tasks & Approvals (${details.tasks.length})`],
              ['evidence', `Evidence (${details.evidence.length})`],
              ['activity', `Live Activity (${details.activities.length})`],
              ['timeline', `Timeline (${details.timeline.length})`],
              ['notes', `Scene & Case Notes (${details.notes.length})`],
              ['suspects', `Suspects & POIs (${details.suspects.length})`],
              ['reports', `Reports (${details.reports.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setDetailsTab(id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors ${
                detailsTab === id
                  ? 'bg-cyan-600 text-white'
                  : 'text-slate-300 hover:text-white hover:bg-[#172235]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {detailsTab === 'overview' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-4">
              <h2 className="text-sm font-semibold text-white">Incident Summary</h2>
              <p className="text-sm text-slate-300 leading-relaxed">{c.description}</p>
              <div className="grid grid-cols-2 gap-4 pt-3 border-t border-[#1A2436] text-xs">
                <div>
                  <div className="text-slate-500">Incident Date</div>
                  <div className="text-slate-200 font-mono mt-0.5">{c.incidentDate}</div>
                </div>
                <div>
                  <div className="text-slate-500">Deadline</div>
                  <div className="text-slate-200 font-mono mt-0.5">{c.deadline || 'Unscheduled'}</div>
                </div>
                <div>
                  <div className="text-slate-500">Case Manager</div>
                  <div className="text-slate-200 mt-0.5">{c.caseManagerName || 'Unassigned'}</div>
                </div>
                <div>
                  <div className="text-slate-500">Created By</div>
                  <div className="text-slate-200 mt-0.5">{c.createdByName || 'Staff'}</div>
                </div>
              </div>
            </div>

            <div className="lg:col-span-5 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-white">Assigned Investigation Team</h2>
                <span className="text-[11px] text-slate-400">Click member to inspect case activity</span>
              </div>
              <div className="space-y-2">
                {details.team.length === 0 ? (
                  <p className="text-xs text-slate-500">No personnel assigned yet.</p>
                ) : (
                  details.team.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => handleInspectTeamMember(c.id, m.userId)}
                      className="w-full text-left px-3 py-2 rounded-lg bg-[#141D2E] hover:bg-[#1B273E] border border-[#1F2B3E] hover:border-cyan-500/40 flex items-center justify-between text-xs transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-white truncate">{m.name}</div>
                        <div className="text-slate-400 truncate">
                          {m.jobTitle || m.roleInCase} · {m.departmentName}
                        </div>
                      </div>
                      <span className="font-mono text-cyan-400 shrink-0 ml-2">{m.employeeId}</span>
                    </button>
                  ))
                )}
              </div>

              {hasPermission(user.role, 'cases:assign') && staffList.length > 0 && (
                <form onSubmit={handleAssignMember} className="pt-3 border-t border-[#1A2436] space-y-2.5">
                  <div className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
                    <UserPlus className="w-3.5 h-3.5 text-cyan-400" />
                    Assign Team Member
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <select
                      value={assignUserId}
                      onChange={(e) => setAssignUserId(e.target.value)}
                      className="bg-[#151E2E] border border-[#243249] rounded-lg px-2.5 py-1.5 text-xs text-white"
                    >
                      <option value="">Select Employee...</option>
                      {staffList.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.jobTitle || s.roleLabel})
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={assignRoleLabel}
                      onChange={(e) => setAssignRoleLabel(e.target.value)}
                      placeholder="Role in case"
                      className="bg-[#151E2E] border border-[#243249] rounded-lg px-2.5 py-1.5 text-xs text-white"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={submittingAssign || !assignUserId}
                    className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-xs font-medium text-white"
                  >
                    {submittingAssign ? 'Assigning...' : 'Assign to Case'}
                  </button>
                </form>
              )}
            </div>
          </div>
        )}

        {detailsTab === 'tasks' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-8 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-semibold text-white">Case Tasks & Supervisory Review</h2>
              {details.tasks.length === 0 ? (
                <p className="text-xs text-slate-500">No tasks created for this case yet.</p>
              ) : (
                <div className="space-y-3">
                  {details.tasks.map((t) => (
                    <div
                      key={t.id}
                      className="p-4 rounded-lg bg-[#131C2D] border border-[#1F2B3E] text-xs space-y-2.5"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                        <div className="space-y-0.5">
                          <div className="font-medium text-white flex flex-wrap items-center gap-2">
                            <span>{t.title}</span>
                            {t.isSimulated && (
                              <span className="font-mono text-[10px] text-amber-300">
                                · SIMULATED ACTIVITY
                              </span>
                            )}
                          </div>
                          <div className="text-slate-400">
                            Assignee: <span className="text-slate-200">{t.assignedToName}</span> (
                            {t.assignedToRole}) · Priority: {t.priority}
                            {t.dueDate ? ` · Due ${t.dueDate}` : ''}
                            {t.completedAt ? ` · Completed ${formatDisplayDate(t.completedAt)}` : ''}
                          </div>
                          {t.description && <p className="text-slate-300 pt-1">{t.description}</p>}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <select
                            aria-label={`Status for ${t.title}`}
                            value={t.status}
                            onChange={(e) => handleCaseTaskStatus(t.id, e.target.value as TaskStatus)}
                            className="bg-[#0B111C] border border-[#243249] rounded-lg px-2.5 py-1.5 text-xs text-white"
                          >
                            {Object.entries(TASK_STATUS_LABELS).map(([k, lbl]) => (
                              <option key={k} value={k}>
                                {lbl}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Quick Review Controls */}
                      {hasPermission(user.role, 'tasks:approve') && t.status === 'REVIEW' && (
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => handleReviewCaseTask(t.id, 'APPROVE')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-600 text-white font-medium"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Approve Completion
                          </button>
                          <button
                            type="button"
                            onClick={() => handleReviewCaseTask(t.id, 'REJECT')}
                            className="px-2.5 py-1 rounded bg-amber-700 hover:bg-amber-600 text-white font-medium"
                          >
                            Return for Revision
                          </button>
                        </div>
                      )}

                      {/* Task Comments */}
                      {t.comments && t.comments.length > 0 && (
                        <div className="pt-2 border-t border-[#1E2A3F] space-y-1.5">
                          {t.comments.map((cm) => (
                            <div
                              key={cm.id}
                              className="px-2.5 py-1.5 rounded bg-[#0B111C] border border-[#192336]"
                            >
                              <div className="flex items-center justify-between text-[11px] text-slate-400">
                                <span className="text-cyan-400 font-medium">
                                  {cm.authorName} · {cm.authorRole} ({cm.commentType})
                                </span>
                                <span className="font-mono">{formatDisplayDate(cm.createdAt)}</span>
                              </div>
                              <div className="text-slate-200 mt-0.5">{cm.comment}</div>
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="flex items-center gap-2 pt-1">
                        <input
                          type="text"
                          value={taskCommentDrafts[t.id] || ''}
                          onChange={(e) =>
                            setTaskCommentDrafts((prev) => ({ ...prev, [t.id]: e.target.value }))
                          }
                          placeholder="Add progress note or review comment..."
                          className="flex-1 bg-[#0B111C] border border-[#243249] rounded-lg px-2.5 py-1.5 text-xs text-white"
                        />
                        <button
                          type="button"
                          onClick={() => handleAddCaseTaskComment(t.id)}
                          disabled={!taskCommentDrafts[t.id]?.trim()}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#1A263C] hover:bg-[#233350] disabled:opacity-40 text-cyan-300"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          Comment
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {hasPermission(user.role, 'tasks:assign') && (
              <form
                onSubmit={handleCreateCaseTask}
                className="lg:col-span-4 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-3 self-start text-xs"
              >
                <h3 className="text-sm font-semibold text-white flex items-center gap-1.5">
                  <CheckSquare className="w-4 h-4 text-cyan-400" />
                  Assign Case Task
                </h3>
                <select
                  required
                  value={newTaskAssignee}
                  onChange={(e) => setNewTaskAssignee(e.target.value)}
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                >
                  <option value="">Select Employee...</option>
                  {staffList.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.jobTitle || s.roleLabel})
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  required
                  value={newTaskTitle}
                  onChange={(e) => setNewTaskTitle(e.target.value)}
                  placeholder="Task title"
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                />
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={newTaskPriority}
                    onChange={(e) => setNewTaskPriority(e.target.value as CasePriority)}
                    className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  >
                    <option value="LOW">Low</option>
                    <option value="MEDIUM">Medium</option>
                    <option value="HIGH">High</option>
                    <option value="CRITICAL">Critical</option>
                  </select>
                  <input
                    type="date"
                    value={newTaskDue}
                    onChange={(e) => setNewTaskDue(e.target.value)}
                    className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                </div>
                <textarea
                  rows={3}
                  value={newTaskDesc}
                  onChange={(e) => setNewTaskDesc(e.target.value)}
                  placeholder="Instructions & acceptance criteria..."
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                />
                <button
                  type="submit"
                  disabled={submittingTask}
                  className="w-full py-2 px-4 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-medium"
                >
                  {submittingTask ? 'Assigning...' : 'Create Task'}
                </button>
              </form>
            )}
          </div>
        )}

        {detailsTab === 'evidence' && (
          <div className="space-y-5">
            <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-semibold text-white">Case Evidence Collection</h2>
              {details.evidence.length === 0 ? (
                <p className="text-xs text-slate-500">No evidence registered for this case yet.</p>
              ) : (
                <div className="divide-y divide-[#1A2436]">
                  {details.evidence.map((ev) => (
                    <div
                      key={ev.id}
                      className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div>
                        <div className="font-medium text-white">{ev.title}</div>
                        <div className="text-slate-400 mt-0.5">
                          <span className="font-mono text-cyan-400">{ev.evidence_code}</span> ·{' '}
                          {ev.category} · Status: {ev.status} · Custodian:{' '}
                          {ev.current_custodian_name}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenEvidenceInAnalyzer(ev.id)}
                        className="px-3 py-1.5 rounded-lg bg-[#162135] hover:bg-[#1E2C47] border border-[#273854] text-cyan-300 whitespace-nowrap self-start"
                      >
                        Inspect in Analyzer
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {details.analysisRequests.length > 0 && (
              <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-3">
                <h3 className="text-sm font-semibold text-white">Forensic Analysis Queue</h3>
                <div className="divide-y divide-[#1A2436] text-xs">
                  {details.analysisRequests.map((reqItem) => (
                    <div
                      key={reqItem.id}
                      className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div>
                        <div className="text-white font-medium">
                          {reqItem.evidenceCode} — {reqItem.evidenceTitle}
                        </div>
                        <div className="text-slate-400 mt-0.5">
                          {reqItem.analysisType} · Analyst:{' '}
                          {reqItem.assignedAnalystName || 'Unassigned'} · {reqItem.instructions}
                        </div>
                      </div>
                      <span className="font-mono text-cyan-400 shrink-0">{reqItem.status}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {detailsTab === 'activity' && (
          <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Activity className="w-4 h-4 text-cyan-400" />
              Case Live Activity Stream
            </h2>
            {details.activities.length === 0 ? (
              <p className="text-xs text-slate-500">No case activity recorded yet.</p>
            ) : (
              <div className="divide-y divide-[#1A2436] text-xs">
                {details.activities.map((act) => (
                  <div
                    key={act.id}
                    className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-white">{act.employeeName}</span>
                        <span className="text-slate-400">{act.employeeRole}</span>
                        <span className="font-mono text-cyan-400">{act.action}</span>
                        <span
                          className={`font-mono text-[11px] ${
                            act.isSimulated ? 'text-amber-300' : 'text-emerald-400'
                          }`}
                        >
                          {act.isSimulated ? 'SIMULATED ACTIVITY' : 'ACTUAL ACTIVITY'}
                        </span>
                      </div>
                      <div className="text-slate-300 mt-0.5">{act.details}</div>
                    </div>
                    <span className="font-mono text-[11px] text-slate-500 shrink-0">
                      {formatDisplayDate(act.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {detailsTab === 'timeline' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-4">
              <h2 className="text-sm font-semibold text-white">Chronological Investigation Timeline</h2>
              {details.timeline.length === 0 ? (
                <p className="text-xs text-slate-500">No timeline events recorded yet.</p>
              ) : (
                <div className="space-y-3">
                  {details.timeline.map((ev) => (
                    <div key={ev.id} className="p-3 rounded-lg bg-[#131C2D] border border-[#1F2B3E] text-xs">
                      <div className="flex items-center justify-between text-slate-400">
                        <span className="font-mono text-cyan-400">{ev.event_time}</span>
                        <span>{ev.event_type}</span>
                      </div>
                      <div className="font-medium text-white mt-1">{ev.title}</div>
                      {ev.description && <p className="text-slate-300 mt-1">{ev.description}</p>}
                      <div className="text-[11px] text-slate-500 mt-1.5">
                        Recorded by {ev.actor_name}
                        {ev.evidence_code ? ` · Ref: ${ev.evidence_code}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <form
              onSubmit={handleAddTimeline}
              className="lg:col-span-5 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-3 self-start"
            >
              <h3 className="text-sm font-semibold text-white">Add Timeline Event</h3>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Event Timestamp</label>
                <input
                  type="datetime-local"
                  required
                  value={tlTime}
                  onChange={(e) => setTlTime(e.target.value)}
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Event Title</label>
                <input
                  type="text"
                  required
                  value={tlTitle}
                  onChange={(e) => setTlTitle(e.target.value)}
                  placeholder="Witness interview completed"
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Details</label>
                <textarea
                  rows={3}
                  value={tlDesc}
                  onChange={(e) => setTlDesc(e.target.value)}
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-xs text-white"
                />
              </div>
              <button
                type="submit"
                disabled={submittingTimeline}
                className="w-full py-2 px-4 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-xs font-medium text-white"
              >
                {submittingTimeline ? 'Saving Event...' : 'Add to Case Timeline'}
              </button>
            </form>
          </div>
        )}

        {detailsTab === 'notes' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-3">
              <h2 className="text-sm font-semibold text-white">Scene Observations & Analyst Communication</h2>
              {details.notes.length === 0 ? (
                <p className="text-xs text-slate-500">No notes recorded yet.</p>
              ) : (
                <div className="space-y-3">
                  {details.notes.map((n) => (
                    <div key={n.id} className="p-3 rounded-lg bg-[#131C2D] border border-[#1F2B3E] text-xs">
                      <div className="flex items-center justify-between text-slate-400">
                        <span className="font-medium text-cyan-400">
                          {n.author_name} · {n.note_type}
                        </span>
                        <span className="font-mono text-[11px]">
                          {formatDisplayDate(n.created_at)}
                        </span>
                      </div>
                      <p className="text-slate-200 mt-1.5 leading-relaxed">{n.content}</p>
                      {n.location_tag && (
                        <div className="text-[11px] text-slate-400 mt-1.5">
                          Location Tag: {n.location_tag}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <form
              onSubmit={handleAddNote}
              className="lg:col-span-5 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-3 self-start"
            >
              <h3 className="text-sm font-semibold text-white">Record Observation / Note</h3>
              <select
                value={noteType}
                onChange={(e) => setNoteType(e.target.value as InvestigationNoteRecord['noteType'])}
                className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-xs text-white"
              >
                <option value="OBSERVATION">Crime Scene Observation</option>
                <option value="FINDING">Investigative Finding</option>
                <option value="MESSAGE">Analyst / Team Message</option>
                <option value="NOTE">General Case Note</option>
              </select>
              <input
                type="text"
                value={noteLocationTag}
                onChange={(e) => setNoteLocationTag(e.target.value)}
                placeholder="Optional scene zone or location tag"
                className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-xs text-white"
              />
              <textarea
                rows={4}
                required
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                placeholder="Enter factual observations or analyst instructions..."
                className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-xs text-white"
              />
              <button
                type="submit"
                disabled={submittingNote}
                className="w-full py-2 px-4 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-xs font-medium text-white"
              >
                {submittingNote ? 'Saving Note...' : 'Save Case Note'}
              </button>
            </form>
          </div>
        )}

        {detailsTab === 'suspects' && (
          <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-semibold text-white">Suspects & Persons of Interest</h2>
            {details.suspects.length === 0 ? (
              <p className="text-xs text-slate-500">No subjects linked to this case.</p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {details.suspects.map((s) => (
                  <div key={s.id} className="p-3.5 rounded-lg bg-[#131C2D] border border-[#1F2B3E] text-xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-white">{s.full_name}</span>
                      <span className="text-amber-400 font-mono text-[11px]">{s.classification}</span>
                    </div>
                    {s.alias && <div className="text-slate-400">Alias: {s.alias}</div>}
                    <div className="text-slate-400">Location: {s.known_location || 'Unknown'}</div>
                    <p className="text-slate-300 pt-1">{s.notes}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {detailsTab === 'reports' && (
          <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-3">
            <h2 className="text-sm font-semibold text-white">Submitted Reports</h2>
            {details.reports.length === 0 ? (
              <p className="text-xs text-slate-500">No reports filed for this case yet.</p>
            ) : (
              <div className="divide-y divide-[#1A2436]">
                {details.reports.map((r) => (
                  <div key={r.id} className="py-2.5 flex items-center justify-between text-xs">
                    <div>
                      <div className="font-medium text-white">{r.title}</div>
                      <div className="text-slate-400">
                        <span className="font-mono text-cyan-400">{r.report_number}</span> ·{' '}
                        {r.report_type} · Author: {r.created_by_name}
                      </div>
                    </div>
                    <span className="text-slate-300">{r.status}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Team Member Case Activity Modal */}
        {(selectedMemberActivity || memberActivityLoading || memberActivityError) && (
          <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
            <div className="bg-[#0F1623] border border-[#243248] rounded-xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden">
              <div className="px-5 py-4 border-b border-[#1A2436] flex items-center justify-between">
                <div>
                  <h3 className="text-base font-semibold text-white">
                    {selectedMemberActivity
                      ? `${selectedMemberActivity.profile.name} — Case Activity`
                      : memberActivityError
                      ? 'Unable to Load Employee Activity'
                      : 'Loading Employee Activity...'}
                  </h3>
                  {selectedMemberActivity && (
                    <p className="text-xs text-slate-400">
                      {selectedMemberActivity.profile.employeeId} ·{' '}
                      {selectedMemberActivity.profile.jobTitle ||
                        selectedMemberActivity.profile.roleLabel}{' '}
                      · {selectedMemberActivity.profile.departmentName}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  aria-label="Close case employee activity"
                  onClick={() => {
                    setSelectedMemberActivity(null);
                    setMemberActivityError(null);
                  }}
                  className="p-1.5 text-slate-400 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-5 overflow-y-auto space-y-4 text-xs">
                {memberActivityLoading ? (
                  <div className="text-slate-400">Loading specialist activity for {c.caseNumber}...</div>
                ) : memberActivityError || !selectedMemberActivity ? (
                  <div className="bg-red-950/50 border border-red-800/70 text-red-200 px-4 py-3 rounded-lg">
                    {memberActivityError || 'Employee activity payload unavailable.'}
                  </div>
                ) : (
                  <>
                    <div>
                      <h4 className="font-semibold text-slate-200 mb-2">Assigned Case Tasks</h4>
                      {selectedMemberActivity.tasks.length === 0 ? (
                        <p className="text-slate-500">No tasks assigned on this case.</p>
                      ) : (
                        <div className="space-y-1.5">
                          {selectedMemberActivity.tasks.map((t) => (
                            <div
                              key={t.id}
                              className="px-3 py-2 rounded-lg bg-[#141D2E] flex items-center justify-between gap-2"
                            >
                              <span className="text-white">{t.title}</span>
                              <span className="font-mono text-cyan-300 shrink-0">
                                {TASK_STATUS_LABELS[t.status] || t.status}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div>
                      <h4 className="font-semibold text-slate-200 mb-2">Recent Case Actions</h4>
                      {selectedMemberActivity.activities.length === 0 ? (
                        <p className="text-slate-500">No activity feed events logged yet.</p>
                      ) : (
                        <div className="space-y-1.5">
                          {selectedMemberActivity.activities.map((a) => (
                            <div
                              key={a.id}
                              className="px-3 py-2 rounded-lg bg-[#0B111C] border border-[#1A2436]"
                            >
                              <div className="flex items-center justify-between">
                                <span className="font-mono text-cyan-400">{a.action}</span>
                                <span className="font-mono text-[11px] text-slate-500">
                                  {a.isSimulated ? 'SIMULATED ACTIVITY' : 'ACTUAL ACTIVITY'} ·{' '}
                                  {formatDisplayDate(a.createdAt)}
                                </span>
                              </div>
                              <div className="text-slate-300 mt-1">{a.details}</div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {selectedMemberActivity.custodyEvents.length > 0 && (
                      <div>
                        <h4 className="font-semibold text-slate-200 mb-2">Chain of Custody Actions</h4>
                        <div className="space-y-1.5">
                          {selectedMemberActivity.custodyEvents.map((ev) => (
                            <div
                              key={ev.id}
                              className="px-3 py-2 rounded-lg bg-[#0B111C] border border-[#1A2436]"
                            >
                              <div className="flex items-center justify-between font-mono text-[11px]">
                                <span className="text-cyan-400">
                                  {ev.evidenceCode} · {ev.actionPerformed}
                                </span>
                                <span className="text-slate-500">
                                  {formatDisplayDate(ev.timestamp)}
                                </span>
                              </div>
                              <div className="text-slate-300 mt-1">{ev.reason}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // CASE LIST VIEW
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-white">Investigation Case Management</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Track active agency investigations, team assignments, priorities, and deadlines
          </p>
        </div>
        {hasPermission(user.role, 'cases:create') && (
          <button
            type="button"
            onClick={() => {
              setModalError(null);
              setShowCreate(true);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-medium text-white whitespace-nowrap self-start"
          >
            <Plus className="w-4 h-4" />
            New Investigation Case
          </button>
        )}
      </div>

      {error && (
        <div className="bg-red-950/50 border border-red-800/70 text-red-200 text-xs px-4 py-3 rounded-lg flex items-center justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={loadCases}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-900/60 hover:bg-red-800/70 border border-red-700 text-white"
          >
            <RefreshCw className="w-3 h-3" />
            Retry
          </button>
        </div>
      )}

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-3.5">
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by Case #, title, location..."
            className="w-full bg-[#151E2E] border border-[#243249] rounded-lg pl-8 pr-3 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter cases by status"
          className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-1.5 text-xs text-white"
        >
          <option value="ALL">All Statuses</option>
          {Object.entries(CASE_STATUS_LABELS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <select
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value)}
          aria-label="Filter cases by priority"
          className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-1.5 text-xs text-white"
        >
          <option value="ALL">All Priorities</option>
          <option value="CRITICAL">Critical</option>
          <option value="HIGH">High</option>
          <option value="MEDIUM">Medium</option>
          <option value="LOW">Low</option>
        </select>
      </div>

      {/* Cases Table */}
      <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-6 text-xs text-slate-400">Loading authorized cases...</div>
        ) : cases.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <div className="text-sm font-medium text-slate-200">No investigation cases match</div>
            <p className="text-xs text-slate-400">
              Create a new case or adjust your search filters.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#1A2436] bg-[#0B111C] text-slate-400">
                  <th className="py-2.5 px-4 font-medium">Case Number</th>
                  <th className="py-2.5 px-4 font-medium">Title & Category</th>
                  <th className="py-2.5 px-4 font-medium">Location</th>
                  <th className="py-2.5 px-4 font-medium">Priority</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Evidence</th>
                  <th className="py-2.5 px-4 font-medium">Deadline</th>
                  <th className="py-2.5 px-4 font-medium text-right">Open</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#172133]">
                {cases.map((c) => (
                  <tr key={c.id} className="hover:bg-[#141D2E] transition-colors">
                    <td className="py-3 px-4 font-mono text-cyan-400 whitespace-nowrap">
                      {c.caseNumber}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-white">
                        {c.title}{' '}
                        {c.isDemo && (
                          <span className="font-mono text-[10px] text-amber-300">· DEMO DATA</span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400">{c.incidentCategory}</div>
                    </td>
                    <td className="py-3 px-4 text-slate-300">
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3 h-3 text-slate-500 shrink-0" />
                        <span className="truncate max-w-[180px]">{c.incidentLocation}</span>
                      </span>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={`font-medium ${
                          c.priority === 'CRITICAL'
                            ? 'text-red-400'
                            : c.priority === 'HIGH'
                            ? 'text-amber-400'
                            : c.priority === 'MEDIUM'
                            ? 'text-cyan-300'
                            : 'text-slate-400'
                        }`}
                      >
                        {c.priority}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-slate-200 whitespace-nowrap">
                      {CASE_STATUS_LABELS[c.status] || c.status}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                      {c.evidenceCount ?? 0}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-400 whitespace-nowrap">
                      {c.deadline ? (
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="w-3 h-3" />
                          {c.deadline}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onSelectCase(c.id, c.caseNumber)}
                        className="px-2.5 py-1 rounded bg-[#162135] hover:bg-cyan-600 text-cyan-300 hover:text-white transition-colors"
                      >
                        Open Dossier
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create Case Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="bg-[#0F1623] border border-[#243248] rounded-xl max-w-xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">Create Investigation Case</h2>
              <button
                type="button"
                aria-label="Close create case modal"
                onClick={() => setShowCreate(false)}
                className="p-1 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {modalError && (
              <div className="bg-red-950/60 border border-red-800/80 text-red-200 text-xs px-3 py-2 rounded-lg">
                {modalError}
              </div>
            )}
            <form onSubmit={handleCreateCase} className="space-y-3.5 text-xs">
              <div>
                <label className="block text-slate-300 mb-1" htmlFor="new-case-title">
                  Case Title
                </label>
                <input
                  id="new-case-title"
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Midtown Data Vault Unauthorized Access"
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 mb-1" htmlFor="new-case-cat">
                    Incident Category
                  </label>
                  <input
                    id="new-case-cat"
                    type="text"
                    required
                    value={incidentCategory}
                    onChange={(e) => setIncidentCategory(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 mb-1" htmlFor="new-case-priority">
                    Priority
                  </label>
                  <select
                    id="new-case-priority"
                    value={priority}
                    onChange={(e) => setPriority(e.target.value as CasePriority)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  >
                    <option value="LOW">Low</option>
                    <option value="MEDIUM">Medium</option>
                    <option value="HIGH">High</option>
                    <option value="CRITICAL">Critical</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 mb-1" htmlFor="new-case-date">
                    Incident Date
                  </label>
                  <input
                    id="new-case-date"
                    type="date"
                    required
                    value={incidentDate}
                    onChange={(e) => setIncidentDate(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 mb-1" htmlFor="new-case-deadline">
                    Target Deadline
                  </label>
                  <input
                    id="new-case-deadline"
                    type="date"
                    value={deadline}
                    onChange={(e) => setDeadline(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                </div>
              </div>
              <div>
                <label className="block text-slate-300 mb-1" htmlFor="new-case-loc">
                  Incident Location
                </label>
                <input
                  id="new-case-loc"
                  type="text"
                  required
                  value={incidentLocation}
                  onChange={(e) => setIncidentLocation(e.target.value)}
                  placeholder="Street address, facility bay, or coordinates"
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1" htmlFor="new-case-desc">
                  Case Description
                </label>
                <textarea
                  id="new-case-desc"
                  rows={3}
                  required
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Summarize initial report, scope, and immediate objectives..."
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                />
              </div>
              {staffList.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-300 mb-1">Assign Investigator</label>
                    <select
                      value={assignedInvestigatorId}
                      onChange={(e) => setAssignedInvestigatorId(e.target.value)}
                      className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                    >
                      <option value="">Optional...</option>
                      {staffList
                        .filter((s) => s.role === 'INVESTIGATOR')
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-300 mb-1">Assign Forensic Analyst</label>
                    <select
                      value={assignedAnalystId}
                      onChange={(e) => setAssignedAnalystId(e.target.value)}
                      className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                    >
                      <option value="">Optional...</option>
                      {staffList
                        .filter((s) => s.role === 'FORENSIC_ANALYST')
                        .map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                    </select>
                  </div>
                </div>
              )}
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-4 py-2 rounded-lg bg-[#151E2E] text-slate-300 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-medium"
                >
                  {submitting ? 'Creating Case...' : 'Create Case'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
