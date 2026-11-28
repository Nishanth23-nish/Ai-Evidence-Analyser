import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Bell,
  Check,
  CheckSquare,
  Clock,
  FileDown,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import { api, getAuthToken } from '../lib/api';
import { exportForensicReportPdf } from '../lib/pdfReport';
import {
  formatDisplayDate,
  hasPermission,
  TASK_STATUS_LABELS,
  VALID_TASK_STATUSES,
} from '../shared/forensicsRules';
import type {
  AuditLogRecord,
  CasePriority,
  CaseRecord,
  DepartmentRecord,
  ModuleId,
  NotificationRecord,
  ReportRecord,
  RoleName,
  SuspectPoiRecord,
  TaskRecord,
  UserProfile,
} from '../shared/types';

interface OperationsViewsProps {
  module: Extract<
    ModuleId,
    | 'timeline'
    | 'suspects'
    | 'employees'
    | 'tasks'
    | 'reports'
    | 'notifications'
    | 'audit-logs'
    | 'settings'
  >;
  user: UserProfile;
  agencyName: string;
  onAgencyNameUpdated: (name: string) => void;
  onNotificationsChanged: () => void;
  onOpenCase: (caseId: number) => void;
  refreshSignal: number;
}

export function OperationsViews({
  module,
  user,
  agencyName,
  onAgencyNameUpdated,
  onNotificationsChanged,
  onOpenCase,
  refreshSignal,
}: OperationsViewsProps) {
  const [cases, setCases] = useState<CaseRecord[]>([]);
  const [employees, setEmployees] = useState<(UserProfile & { assignedCasesCount?: number; activeTasksCount?: number })[]>([]);
  const [departments, setDepartments] = useState<DepartmentRecord[]>([]);
  const [suspects, setSuspects] = useState<SuspectPoiRecord[]>([]);
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [reports, setReports] = useState<ReportRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // Suspect creation
  const [showAddSuspect, setShowAddSuspect] = useState(false);
  const [susCaseId, setSusCaseId] = useState('');
  const [susName, setSusName] = useState('');
  const [susAlias, setSusAlias] = useState('');
  const [susClass, setSusClass] = useState<'SUSPECT' | 'PERSON_OF_INTEREST' | 'WITNESS'>('PERSON_OF_INTEREST');
  const [susLoc, setSusLoc] = useState('');
  const [susNotes, setSusNotes] = useState('');

  // Employee creation
  const [showAddEmp, setShowAddEmp] = useState(false);
  const [empName, setEmpName] = useState('');
  const [empEmail, setEmpEmail] = useState('');
  const [empPassword, setEmpPassword] = useState('');
  const [empRole, setEmpRole] = useState<RoleName>('INVESTIGATOR');
  const [empDeptId, setEmpDeptId] = useState('1');
  const [empDomain, setEmpDomain] = useState('Field Investigations');

  // Task creation & filters/comments
  const [showAddTask, setShowAddTask] = useState(false);
  const [taskCaseId, setTaskCaseId] = useState('');
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDesc, setTaskDesc] = useState('');
  const [taskAssignee, setTaskAssignee] = useState('');
  const [taskPriority, setTaskPriority] = useState<CasePriority>('MEDIUM');
  const [taskDue, setTaskDue] = useState('');
  const [taskSearch, setTaskSearch] = useState('');
  const [taskStatusFilter, setTaskStatusFilter] = useState<'ALL' | TaskRecord['status']>('ALL');
  const [taskPriorityFilter, setTaskPriorityFilter] = useState<'ALL' | CasePriority>('ALL');
  const [expandedTaskComments, setExpandedTaskComments] = useState<Record<number, boolean>>({});
  const [taskCommentDrafts, setTaskCommentDrafts] = useState<Record<number, string>>({});
  const [taskActionBusyId, setTaskActionBusyId] = useState<number | null>(null);

  // Report creation
  const [showAddReport, setShowAddReport] = useState(false);
  const [rptCaseId, setRptCaseId] = useState('');
  const [rptType, setRptType] = useState('Investigation Report');
  const [rptTitle, setRptTitle] = useState('');
  const [rptConclusions, setRptConclusions] = useState('');
  const [rptAiSummary, setRptAiSummary] = useState('');

  // Audit filter
  const [auditFilter, setAuditFilter] = useState('');

  // Password change
  const [currPw, setCurrPw] = useState('');
  const [newPw, setNewPw] = useState('');

  const loadModuleData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const caseList = await api.get<CaseRecord[]>('/api/cases');
      setCases(caseList);
      if (caseList.length > 0) {
        const firstId = String(caseList[0].id);
        setSusCaseId((prev) => prev || firstId);
        setTaskCaseId((prev) => prev || firstId);
        setRptCaseId((prev) => prev || firstId);
      }

      if (module === 'suspects') {
        setSuspects(await api.get<SuspectPoiRecord[]>('/api/suspects'));
      } else if (module === 'employees') {
        const [emps, depts] = await Promise.all([
          api.get<UserProfile[]>('/api/employees'),
          api.get<DepartmentRecord[]>('/api/departments'),
        ]);
        setEmployees(emps);
        setDepartments(depts);
      } else if (module === 'tasks') {
        const tRows = await api.get<TaskRecord[]>('/api/tasks');
        setTasks(tRows);
        if (hasPermission(user.role, 'tasks:assign') || hasPermission(user.role, 'employees:view')) {
          const emps = await api.get<UserProfile[]>('/api/staff/directory');
          setEmployees(emps.filter((e) => e.status === 'ACTIVE'));
        }
      } else if (module === 'reports') {
        setReports(await api.get<ReportRecord[]>('/api/reports'));
      } else if (module === 'notifications') {
        setNotifications(await api.get<NotificationRecord[]>('/api/notifications'));
      } else if (module === 'audit-logs') {
        const qs = auditFilter.trim() ? `?action=${encodeURIComponent(auditFilter.trim())}` : '';
        setAuditLogs(await api.get<AuditLogRecord[]>(`/api/audit-logs${qs}`));
      } else if (module === 'settings') {
        setSettings(await api.get<Record<string, string>>('/api/settings'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load module data');
    } finally {
      setLoading(false);
    }
  }, [module, auditFilter, user.role]);

  useEffect(() => {
    loadModuleData();
  }, [loadModuleData, refreshSignal]);

  const handleAddSuspect = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setModalError(null);
    try {
      await api.post('/api/suspects', {
        caseId: Number(susCaseId),
        fullName: susName,
        alias: susAlias,
        classification: susClass,
        knownLocation: susLoc,
        notes: susNotes,
      });
      setShowAddSuspect(false);
      setSusName('');
      setSusAlias('');
      setSusLoc('');
      setSusNotes('');
      await loadModuleData();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to create subject record');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddEmployee = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setModalError(null);
    try {
      await api.post('/api/employees', {
        name: empName,
        email: empEmail,
        password: empPassword,
        role: empRole,
        departmentId: Number(empDeptId),
        investigationDomain: empDomain,
      });
      setShowAddEmp(false);
      setEmpName('');
      setEmpEmail('');
      setEmpPassword('');
      setNotice('Employee account created and logged.');
      await loadModuleData();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to register employee');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateEmpStatus = async (empId: number, status: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED') => {
    setError(null);
    try {
      await api.patch(`/api/employees/${empId}`, { status });
      await loadModuleData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update employee status');
    }
  };

  const handleCreateTask = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setModalError(null);
    try {
      await api.post('/api/tasks', {
        caseId: Number(taskCaseId),
        title: taskTitle,
        description: taskDesc,
        assignedTo: Number(taskAssignee),
        priority: taskPriority,
        dueDate: taskDue || undefined,
      });
      setShowAddTask(false);
      setTaskTitle('');
      setTaskDesc('');
      await loadModuleData();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to assign task');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTaskStatus = async (taskId: number, status: TaskRecord['status']) => {
    setError(null);
    setTaskActionBusyId(taskId);
    try {
      await api.patch(`/api/tasks/${taskId}`, { status });
      setNotice(`Task status updated to ${TASK_STATUS_LABELS[status]}.`);
      await loadModuleData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update task status');
    } finally {
      setTaskActionBusyId(null);
    }
  };

  const handleTaskReview = async (
    taskId: number,
    decision: 'APPROVE' | 'REJECT',
    returnStatus: 'IN_PROGRESS' | 'BLOCKED' = 'IN_PROGRESS'
  ) => {
    setError(null);
    setTaskActionBusyId(taskId);
    try {
      const comment = (taskCommentDrafts[taskId] || '').trim() || undefined;
      await api.post(`/api/tasks/${taskId}/review`, { decision, comment, returnStatus });
      if (comment) {
        setTaskCommentDrafts((prev) => ({ ...prev, [taskId]: '' }));
      }
      setNotice(decision === 'APPROVE' ? 'Task review approved and marked Completed.' : 'Task returned for revision.');
      await loadModuleData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to process task review');
    } finally {
      setTaskActionBusyId(null);
    }
  };

  const handleAddTaskComment = async (taskId: number, e: FormEvent) => {
    e.preventDefault();
    const comment = (taskCommentDrafts[taskId] || '').trim();
    if (!comment || taskActionBusyId === taskId) return;
    setError(null);
    setTaskActionBusyId(taskId);
    try {
      await api.post(`/api/tasks/${taskId}/comments`, { comment, commentType: 'COMMENT' });
      setTaskCommentDrafts((prev) => ({ ...prev, [taskId]: '' }));
      setExpandedTaskComments((prev) => ({ ...prev, [taskId]: true }));
      await loadModuleData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to post task comment');
    } finally {
      setTaskActionBusyId(null);
    }
  };

  const handleDeleteTask = async (taskId: number, title: string) => {
    setError(null);
    setTaskActionBusyId(taskId);
    try {
      await api.delete(`/api/tasks/${taskId}`);
      setNotice(`Removed task "${title}".`);
      await loadModuleData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete task');
    } finally {
      setTaskActionBusyId(null);
    }
  };

  const handleCreateReport = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setModalError(null);
    try {
      await api.post('/api/reports', {
        caseId: Number(rptCaseId),
        reportType: rptType,
        title: rptTitle,
        humanConclusions: rptConclusions,
        aiContentSummary: rptAiSummary,
      });
      setShowAddReport(false);
      setRptTitle('');
      setRptConclusions('');
      setRptAiSummary('');
      await loadModuleData();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to create report');
    } finally {
      setSubmitting(false);
    }
  };

  const handleApproveReport = async (reportId: number, status: 'APPROVED' | 'REVISION_REQUESTED') => {
    setError(null);
    try {
      await api.patch(`/api/reports/${reportId}/status`, { status });
      setNotice(`Report status updated to ${status}.`);
      await loadModuleData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update report status');
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.put('/api/settings', settings);
      if (settings.agency_name) onAgencyNameUpdated(settings.agency_name);
      setNotice('Agency settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save settings');
    }
  };

  const handleSeedDemo = async () => {
    try {
      const res = await api.post<{ seeded: boolean; message: string }>('/api/demo/seed');
      setNotice(res.message);
      await loadModuleData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo seed failed');
    }
  };

  const handleResetDemo = async () => {
    setError(null);
    try {
      const res = await api.post<{ message?: string }>('/api/demo/simulation/reset');
      setNotice(res.message || 'Demo workspace reset cleanly.');
      await loadModuleData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo reset failed');
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/auth/change-password', {
        currentPassword: currPw,
        newPassword: newPw,
      });
      setCurrPw('');
      setNewPw('');
      setNotice('Your password has been updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password change failed');
    }
  };

  return (
    <div className="space-y-6">
      {error && (
        <div className="bg-red-950/50 border border-red-800/70 text-red-200 text-xs px-4 py-3 rounded-lg flex items-center justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={loadModuleData}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-red-900/60 hover:bg-red-800/70 border border-red-700 text-white"
          >
            <RefreshCw className="w-3 h-3" />
            Retry
          </button>
        </div>
      )}
      {notice && (
        <div className="bg-emerald-950/40 border border-emerald-800/60 text-emerald-200 text-xs px-4 py-3 rounded-lg flex items-center justify-between">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-emerald-300">
            Dismiss
          </button>
        </div>
      )}

      {/* TIMELINE MODULE */}
      {module === 'timeline' && (
        <div className="space-y-4">
          <div>
            <h1 className="text-xl font-semibold text-white">Investigation Timeline Overview</h1>
            <p className="text-xs text-slate-400 mt-0.5">
              Select a case to inspect or append chronological investigation milestones
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {cases.map((c) => (
              <div
                key={c.id}
                className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-4 flex flex-col justify-between gap-3 text-xs"
              >
                <div>
                  <div className="font-mono text-cyan-400">{c.caseNumber}</div>
                  <div className="text-sm font-semibold text-white mt-1">{c.title}</div>
                  <div className="text-slate-400 mt-1">
                    Incident: {c.incidentDate} · {c.incidentLocation}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenCase(c.id)}
                  className="inline-flex items-center gap-1.5 text-cyan-400 hover:text-cyan-300 font-medium"
                >
                  <Clock className="w-3.5 h-3.5" />
                  Open Case Chronology
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SUSPECTS & POIs */}
      {module === 'suspects' && (
        <div className="space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-xl font-semibold text-white">Suspect & Person-of-Interest Records</h1>
              <p className="text-xs text-slate-400 mt-0.5">
                Authorized subject intake records strictly linked to active investigation cases
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setModalError(null);
                setShowAddSuspect(true);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-medium text-white"
            >
              <Plus className="w-4 h-4" />
              Add Subject Record
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {suspects.length === 0 && !loading ? (
              <div className="col-span-full bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-6 text-xs text-slate-400">
                No suspect or person-of-interest records logged yet.
              </div>
            ) : (
              suspects.map((s: SuspectPoiRecord & { full_name?: string; known_location?: string }) => (
                <div key={s.id} className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-4 text-xs space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-white flex items-center gap-1.5">
                      <UserCheck className="w-4 h-4 text-cyan-400" />
                      {s.fullName || s.full_name}
                    </span>
                    <span className="font-mono text-[11px] text-amber-400">{s.classification}</span>
                  </div>
                  <div className="text-slate-400">
                    Case: <span className="font-mono text-cyan-400">{s.caseNumber}</span>
                    {s.alias ? ` · Alias: ${s.alias}` : ''}
                  </div>
                  <div className="text-slate-400">
                    Location: {s.knownLocation || s.known_location || 'Unspecified'}
                  </div>
                  <p className="text-slate-300 pt-1">{s.notes}</p>
                </div>
              ))
            )}
          </div>

          {showAddSuspect && (
            <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
              <div className="bg-[#0F1623] border border-[#243248] rounded-xl max-w-md w-full p-6 space-y-4 text-xs">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-semibold text-white">Add Subject Record</h2>
                  <button type="button" onClick={() => setShowAddSuspect(false)} className="text-slate-400">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                {modalError && (
                  <div className="bg-red-950/60 border border-red-800/80 text-red-200 text-xs px-3 py-2 rounded-lg">
                    {modalError}
                  </div>
                )}
                <form onSubmit={handleAddSuspect} className="space-y-3">
                  <select
                    required
                    value={susCaseId}
                    onChange={(e) => setSusCaseId(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  >
                    {cases.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.caseNumber} — {c.title}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    required
                    placeholder="Full Name"
                    value={susName}
                    onChange={(e) => setSusName(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="text"
                      placeholder="Alias (optional)"
                      value={susAlias}
                      onChange={(e) => setSusAlias(e.target.value)}
                      className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                    />
                    <select
                      value={susClass}
                      onChange={(e) =>
                        setSusClass(e.target.value as 'SUSPECT' | 'PERSON_OF_INTEREST' | 'WITNESS')
                      }
                      className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                    >
                      <option value="PERSON_OF_INTEREST">Person of Interest</option>
                      <option value="SUSPECT">Suspect</option>
                      <option value="WITNESS">Witness</option>
                    </select>
                  </div>
                  <input
                    type="text"
                    placeholder="Known Location"
                    value={susLoc}
                    onChange={(e) => setSusLoc(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                  <textarea
                    rows={3}
                    placeholder="Context & investigative notes..."
                    value={susNotes}
                    onChange={(e) => setSusNotes(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                  <button
                    type="submit"
                    className="w-full py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-medium"
                  >
                    Save Subject Record
                  </button>
                </form>
              </div>
            </div>
          )}
        </div>
      )}

      {/* EMPLOYEES & DEPARTMENTS */}
      {module === 'employees' && (
        <div className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-semibold text-white">Employee & Department Management</h1>
              <p className="text-xs text-slate-400 mt-0.5">
                Manage personnel across 6 agency departments, assign roles, and control account status
              </p>
            </div>
            {hasPermission(user.role, 'employees:manage') && (
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  setShowAddEmp(true);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-medium text-white self-start"
              >
                <UserPlus className="w-4 h-4" />
                Register Employee
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {departments.map((d) => (
              <div key={d.id} className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-4 text-xs">
                <div className="font-mono text-cyan-400">{d.code}</div>
                <div className="text-sm font-semibold text-white mt-0.5">{d.name}</div>
                <div className="text-slate-400 mt-1">{d.description}</div>
              </div>
            ))}
          </div>

          <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#1A2436] bg-[#0B111C] text-slate-400">
                    <th className="py-2.5 px-4 font-medium">ID</th>
                    <th className="py-2.5 px-4 font-medium">Name & Email</th>
                    <th className="py-2.5 px-4 font-medium">Department</th>
                    <th className="py-2.5 px-4 font-medium">Role</th>
                    <th className="py-2.5 px-4 font-medium">Domain</th>
                    <th className="py-2.5 px-4 font-medium">Status</th>
                    {hasPermission(user.role, 'employees:manage') && (
                      <th className="py-2.5 px-4 font-medium text-right">Access Control</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#172133]">
                  {employees.map((emp) => (
                    <tr key={emp.id} className="hover:bg-[#141D2E]">
                      <td className="py-2.5 px-4 font-mono text-cyan-400">{emp.employeeId}</td>
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-white">{emp.name}</div>
                        <div className="text-[11px] text-slate-400">{emp.email}</div>
                      </td>
                      <td className="py-2.5 px-4 text-slate-300">{emp.departmentName}</td>
                      <td className="py-2.5 px-4 text-slate-300">{emp.roleLabel}</td>
                      <td className="py-2.5 px-4 text-slate-400">{emp.investigationDomain}</td>
                      <td className="py-2.5 px-4">
                        <span
                          className={
                            emp.status === 'ACTIVE'
                              ? 'text-emerald-400'
                              : emp.status === 'SUSPENDED'
                              ? 'text-amber-400'
                              : 'text-red-400'
                          }
                        >
                          {emp.status}
                        </span>
                      </td>
                      {hasPermission(user.role, 'employees:manage') && (
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          {emp.id !== user.id && (
                            <select
                              aria-label={`Account status for ${emp.name}`}
                              value={emp.status}
                              onChange={(e) =>
                                handleUpdateEmpStatus(
                                  emp.id,
                                  e.target.value as 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED'
                                )
                              }
                              className="bg-[#151E2E] border border-[#243249] rounded px-2 py-1 text-[11px] text-white"
                            >
                              <option value="ACTIVE">Active</option>
                              <option value="SUSPENDED">Suspend</option>
                              <option value="DEACTIVATED">Deactivate</option>
                            </select>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {showAddEmp && (
            <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
              <div className="bg-[#0F1623] border border-[#243248] rounded-xl max-w-md w-full p-6 space-y-4 text-xs">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-semibold text-white">Register New Employee</h2>
                  <button type="button" onClick={() => setShowAddEmp(false)} className="text-slate-400">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                {modalError && (
                  <div className="bg-red-950/60 border border-red-800/80 text-red-200 text-xs px-3 py-2 rounded-lg">
                    {modalError}
                  </div>
                )}
                <form onSubmit={handleAddEmployee} className="space-y-3">
                  <input
                    type="text"
                    required
                    placeholder="Full Name"
                    value={empName}
                    onChange={(e) => setEmpName(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                  <input
                    type="email"
                    required
                    placeholder="Work Email"
                    value={empEmail}
                    onChange={(e) => setEmpEmail(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                  <input
                    type="password"
                    required
                    minLength={8}
                    placeholder="Initial Password (min 8 chars)"
                    value={empPassword}
                    onChange={(e) => setEmpPassword(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={empRole}
                      onChange={(e) => setEmpRole(e.target.value as RoleName)}
                      className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                    >
                      <option value="INVESTIGATOR">Investigator</option>
                      <option value="FORENSIC_ANALYST">Forensic Analyst</option>
                      <option value="EVIDENCE_MANAGER">Evidence Manager</option>
                      <option value="CASE_MANAGER">Case Manager</option>
                      <option value="SUPER_ADMIN">Super Admin</option>
                    </select>
                    <select
                      value={empDeptId}
                      onChange={(e) => setEmpDeptId(e.target.value)}
                      className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                    >
                      {departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <input
                    type="text"
                    placeholder="Investigation Domain"
                    value={empDomain}
                    onChange={(e) => setEmpDomain(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                  <button
                    type="submit"
                    className="w-full py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-medium"
                  >
                    Create Employee Account
                  </button>
                </form>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TASKS MODULE */}
      {module === 'tasks' && (() => {
        const filteredTasks = tasks.filter((t) => {
          if (taskStatusFilter !== 'ALL' && t.status !== taskStatusFilter) return false;
          if (taskPriorityFilter !== 'ALL' && t.priority !== taskPriorityFilter) return false;
          if (taskSearch.trim()) {
            const q = taskSearch.trim().toLowerCase();
            const hay = `${t.title} ${t.description} ${t.caseNumber ?? ''} ${t.caseTitle ?? ''} ${t.assignedToName ?? ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
        const canApproveTasks = hasPermission(user.role, 'tasks:approve');

        return (
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h1 className="text-xl font-semibold text-white">Task Assignment & Tracking</h1>
                <p className="text-xs text-slate-400 mt-0.5">
                  Coordinate field follow-ups, forensic examinations, supervisory reviews, and comment threads
                </p>
              </div>
              {hasPermission(user.role, 'tasks:assign') && (
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    setShowAddTask(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-medium text-white self-start whitespace-nowrap"
                >
                  <CheckSquare className="w-4 h-4" />
                  Assign Task
                </button>
              )}
            </div>

            <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-3 grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <input
                type="text"
                value={taskSearch}
                onChange={(e) => setTaskSearch(e.target.value)}
                placeholder="Search title, case, or assignee..."
                aria-label="Filter tasks by keyword"
                className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
              />
              <select
                value={taskStatusFilter}
                onChange={(e) => setTaskStatusFilter(e.target.value as 'ALL' | TaskRecord['status'])}
                aria-label="Filter tasks by status"
                className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
              >
                <option value="ALL">All Statuses</option>
                {VALID_TASK_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {TASK_STATUS_LABELS[st]}
                  </option>
                ))}
              </select>
              <select
                value={taskPriorityFilter}
                onChange={(e) => setTaskPriorityFilter(e.target.value as 'ALL' | CasePriority)}
                aria-label="Filter tasks by priority"
                className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
              >
                <option value="ALL">All Priorities</option>
                <option value="CRITICAL">Critical</option>
                <option value="HIGH">High</option>
                <option value="MEDIUM">Medium</option>
                <option value="LOW">Low</option>
              </select>
            </div>

            <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl divide-y divide-[#1A2436]">
              {filteredTasks.length === 0 ? (
                <div className="p-6 text-xs text-slate-400">No tasks match the active filters.</div>
              ) : (
                filteredTasks.map((t) => {
                  const comments = t.comments ?? [];
                  const commentsOpen = Boolean(expandedTaskComments[t.id]);
                  const isBusy = taskActionBusyId === t.id;
                  return (
                    <div key={t.id} className="p-4 space-y-3 text-xs">
                      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="font-medium text-sm text-white">{t.title}</span>
                            {t.isDemo && (
                              <span className="font-mono text-[10px] uppercase tracking-wider text-amber-300">
                                · DEMO DATA
                              </span>
                            )}
                            {t.isSimulated && (
                              <span className="font-mono text-[10px] uppercase tracking-wider text-cyan-300">
                                · SIMULATED ACTIVITY
                              </span>
                            )}
                          </div>
                          <div className="text-slate-400 font-mono tabular-nums">
                            <span className="text-cyan-400">{t.caseNumber}</span>
                            {t.caseTitle ? ` · ${t.caseTitle}` : ''} · Assignee: {t.assignedToName}
                            {t.assignedToRole ? ` (${t.assignedToRole})` : ''} · Priority: {t.priority}
                            {t.dueDate ? ` · Due ${t.dueDate}` : ''}
                            {t.completedAt ? ` · Completed ${formatDisplayDate(t.completedAt)}` : ''}
                          </div>
                          {t.description && <div className="text-slate-300 pt-0.5">{t.description}</div>}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {t.status === 'OPEN' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleTaskStatus(t.id, 'IN_PROGRESS')}
                              className="px-2.5 py-1.5 rounded-lg bg-cyan-600/20 hover:bg-cyan-600/35 border border-cyan-500/40 text-cyan-200 whitespace-nowrap disabled:opacity-50"
                            >
                              Start
                            </button>
                          )}
                          {t.status === 'IN_PROGRESS' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleTaskStatus(t.id, 'REVIEW')}
                              className="px-2.5 py-1.5 rounded-lg bg-amber-600/20 hover:bg-amber-600/35 border border-amber-500/40 text-amber-200 whitespace-nowrap disabled:opacity-50"
                            >
                              Submit for Review
                            </button>
                          )}
                          {canApproveTasks && t.status === 'REVIEW' && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleTaskReview(t.id, 'APPROVE')}
                                className="px-2.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white font-medium whitespace-nowrap disabled:opacity-50"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleTaskReview(t.id, 'REJECT', 'IN_PROGRESS')}
                                className="px-2.5 py-1.5 rounded-lg bg-rose-800/80 hover:bg-rose-700 text-white whitespace-nowrap disabled:opacity-50"
                              >
                                Return
                              </button>
                            </>
                          )}
                          <select
                            aria-label={`Task status for ${t.title}`}
                            disabled={isBusy}
                            value={t.status}
                            onChange={(e) => handleTaskStatus(t.id, e.target.value as TaskRecord['status'])}
                            className="bg-[#151E2E] border border-[#243249] rounded-lg px-2.5 py-1.5 text-xs text-white"
                          >
                            {VALID_TASK_STATUSES.map((st) => (
                              <option key={st} value={st}>
                                {TASK_STATUS_LABELS[st]}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedTaskComments((prev) => ({ ...prev, [t.id]: !commentsOpen }))
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#151E2E] hover:bg-[#1B273D] border border-[#243249] text-slate-300 whitespace-nowrap font-mono tabular-nums"
                          >
                            <MessageSquare className="w-3.5 h-3.5 text-cyan-400" />
                            Notes ({comments.length})
                          </button>
                          {hasPermission(user.role, 'tasks:assign') && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleDeleteTask(t.id, t.title)}
                              aria-label={`Delete task ${t.title}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-950/60 hover:bg-rose-900/70 border border-rose-500/30 text-rose-200 whitespace-nowrap disabled:opacity-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              Delete
                            </button>
                          )}
                        </div>
                      </div>

                      {commentsOpen && (
                        <div className="bg-[#0B111C] border border-[#1A2436] rounded-lg p-3 space-y-2.5">
                          <div className="text-[11px] font-medium text-slate-300">
                            Comments & Submission History
                          </div>
                          {comments.length === 0 ? (
                            <div className="text-slate-500">No comments or submissions recorded yet.</div>
                          ) : (
                            <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                              {comments.map((c) => (
                                <div key={c.id} className="border-b border-[#162032] last:border-b-0 pb-2 last:pb-0">
                                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                    <span className="text-slate-200 font-medium">
                                      {c.authorName} · {c.authorRole}
                                      {c.commentType !== 'COMMENT' ? ` · ${c.commentType}` : ''}
                                      {c.isSimulated ? ' · SIMULATED ACTIVITY' : ' · ACTUAL ACTIVITY'}
                                    </span>
                                    <span className="font-mono text-slate-500 tabular-nums">
                                      {formatDisplayDate(c.createdAt)}
                                    </span>
                                  </div>
                                  <p className="text-slate-300 mt-0.5">{c.comment}</p>
                                </div>
                              ))}
                            </div>
                          )}
                          <form onSubmit={(e) => handleAddTaskComment(t.id, e)} className="flex gap-2 pt-1">
                            <input
                              type="text"
                              value={taskCommentDrafts[t.id] || ''}
                              onChange={(e) =>
                                setTaskCommentDrafts((prev) => ({ ...prev, [t.id]: e.target.value }))
                              }
                              placeholder="Add task progress note, finding reference, or review comment..."
                              className="flex-1 bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-1.5 text-xs text-white"
                            />
                            <button
                              type="submit"
                              disabled={isBusy || !(taskCommentDrafts[t.id] || '').trim()}
                              className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-medium whitespace-nowrap disabled:opacity-50"
                            >
                              Post Note
                            </button>
                          </form>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>

          {showAddTask && (
            <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
              <div className="bg-[#0F1623] border border-[#243248] rounded-xl max-w-md w-full p-6 space-y-4 text-xs">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-semibold text-white">Assign Operational Task</h2>
                  <button type="button" onClick={() => setShowAddTask(false)} className="text-slate-400">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                {modalError && (
                  <div className="bg-red-950/60 border border-red-800/80 text-red-200 text-xs px-3 py-2 rounded-lg">
                    {modalError}
                  </div>
                )}
                <form onSubmit={handleCreateTask} className="space-y-3">
                  <select
                    required
                    value={taskCaseId}
                    onChange={(e) => setTaskCaseId(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  >
                    {cases.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.caseNumber} — {c.title}
                      </option>
                    ))}
                  </select>
                  <select
                    required
                    value={taskAssignee}
                    onChange={(e) => setTaskAssignee(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  >
                    <option value="">Select Employee...</option>
                    {employees.map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.name} ({emp.roleLabel})
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    required
                    placeholder="Task Title"
                    value={taskTitle}
                    onChange={(e) => setTaskTitle(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={taskPriority}
                      onChange={(e) => setTaskPriority(e.target.value as CasePriority)}
                      className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                    >
                      <option value="LOW">Low</option>
                      <option value="MEDIUM">Medium</option>
                      <option value="HIGH">High</option>
                      <option value="CRITICAL">Critical</option>
                    </select>
                    <input
                      type="date"
                      value={taskDue}
                      onChange={(e) => setTaskDue(e.target.value)}
                      className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                    />
                  </div>
                  <textarea
                    rows={2}
                    placeholder="Task instructions..."
                    value={taskDesc}
                    onChange={(e) => setTaskDesc(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                  <button
                    type="submit"
                    className="w-full py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-medium"
                  >
                    Assign Task
                  </button>
                </form>
              </div>
            </div>
          )}
          </div>
        );
      })()}

      {/* REPORTS MODULE */}
      {module === 'reports' && (
        <div className="space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-xl font-semibold text-white">Forensic Reports & PDF Documentation</h1>
              <p className="text-xs text-slate-400 mt-0.5">
                Formal investigative reports clearly distinguishing AI-assisted leads from human conclusions
              </p>
            </div>
            {hasPermission(user.role, 'reports:create') && (
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  setShowAddReport(true);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-medium text-white"
              >
                <Plus className="w-4 h-4" />
                Draft Report
              </button>
            )}
          </div>

          <div className="space-y-3">
            {reports.length === 0 ? (
              <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-6 text-xs text-slate-400">
                No formal reports generated yet.
              </div>
            ) : (
              reports.map((r) => (
                <div key={r.id} className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 text-xs space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <div className="font-mono text-cyan-400">
                        {r.reportNumber} · {r.reportType} · {r.caseNumber}
                      </div>
                      <h2 className="text-sm font-semibold text-white mt-0.5">{r.title}</h2>
                      <div className="text-slate-400 mt-0.5">
                        Prepared by {r.createdByName} · Status: <strong>{r.status}</strong>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {hasPermission(user.role, 'reports:approve') && r.status === 'SUBMITTED' && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleApproveReport(r.id, 'APPROVED')}
                            className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-600 text-white"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => handleApproveReport(r.id, 'REVISION_REQUESTED')}
                            className="px-3 py-1.5 rounded-lg bg-amber-700 hover:bg-amber-600 text-white"
                          >
                            Request Revision
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => exportForensicReportPdf({ agencyName, report: r })}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-medium"
                      >
                        <FileDown className="w-3.5 h-3.5" />
                        Download PDF
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-[#1A2436]">
                    <div>
                      <div className="text-slate-400 font-medium mb-1">Human Conclusions</div>
                      <p className="text-slate-200 leading-relaxed">{r.humanConclusions}</p>
                    </div>
                    <div>
                      <div className="text-cyan-400 font-medium mb-1">AI-Assisted Summary (Lead Only)</div>
                      <p className="text-slate-300 leading-relaxed">
                        {r.aiContentSummary || 'No AI summary attached.'}
                      </p>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          {showAddReport && (
            <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
              <div className="bg-[#0F1623] border border-[#243248] rounded-xl max-w-lg w-full p-6 space-y-4 text-xs">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-semibold text-white">Draft Formal Forensic Report</h2>
                  <button type="button" onClick={() => setShowAddReport(false)} className="text-slate-400">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                {modalError && (
                  <div className="bg-red-950/60 border border-red-800/80 text-red-200 text-xs px-3 py-2 rounded-lg">
                    {modalError}
                  </div>
                )}
                <form onSubmit={handleCreateReport} className="space-y-3">
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      required
                      value={rptCaseId}
                      onChange={(e) => setRptCaseId(e.target.value)}
                      className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                    >
                      {cases.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.caseNumber}
                        </option>
                      ))}
                    </select>
                    <select
                      value={rptType}
                      onChange={(e) => setRptType(e.target.value)}
                      className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                    >
                      <option value="Investigation Report">Investigation Report</option>
                      <option value="Evidence Examination Report">Evidence Examination Report</option>
                      <option value="Image Analysis Report">Image Analysis Report</option>
                      <option value="Video Analysis Report">Video Analysis Report</option>
                      <option value="Audio Analysis Report">Audio Analysis Report</option>
                      <option value="Chain-of-Custody Report">Chain-of-Custody Report</option>
                      <option value="Case Summary Report">Case Summary Report</option>
                      <option value="Employee Activity Report">Employee Activity Report</option>
                    </select>
                  </div>
                  <input
                    type="text"
                    required
                    placeholder="Report Title"
                    value={rptTitle}
                    onChange={(e) => setRptTitle(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                  <textarea
                    rows={3}
                    required
                    placeholder="Human Analyst / Investigator Conclusions..."
                    value={rptConclusions}
                    onChange={(e) => setRptConclusions(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                  <textarea
                    rows={2}
                    placeholder="Optional AI-Assisted Summary (labeled separately)..."
                    value={rptAiSummary}
                    onChange={(e) => setRptAiSummary(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                  <button
                    type="submit"
                    className="w-full py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-medium"
                  >
                    Submit Report
                  </button>
                </form>
              </div>
            </div>
          )}
        </div>
      )}

      {/* NOTIFICATIONS */}
      {module === 'notifications' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h1 className="text-xl font-semibold text-white">Real-Time Notifications</h1>
              <p className="text-xs text-slate-400 mt-0.5">
                Case assignments, evidence transfers, forensic completions, and security alerts
              </p>
            </div>
            <button
              type="button"
              onClick={async () => {
                setError(null);
                try {
                  await api.post('/api/notifications/read-all');
                  onNotificationsChanged();
                  await loadModuleData();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Unable to mark notifications read');
                }
              }}
              className="px-3 py-1.5 rounded-lg bg-[#151E2E] border border-[#243249] text-xs text-cyan-300"
            >
              Mark All Read
            </button>
          </div>
          <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl divide-y divide-[#1A2436]">
            {notifications.length === 0 ? (
              <div className="p-6 text-xs text-slate-400">No notifications yet.</div>
            ) : (
              notifications.map((n) => (
                <div
                  key={n.id}
                  className={`p-4 flex items-start justify-between gap-4 text-xs ${
                    n.isRead ? 'opacity-65' : 'bg-[#121C2D]'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <Bell className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold text-white">{n.title}</div>
                      <div className="text-slate-300 mt-0.5">{n.message}</div>
                      <div className="font-mono text-[11px] text-slate-500 mt-1">
                        {n.category} · {formatDisplayDate(n.createdAt)}
                      </div>
                    </div>
                  </div>
                  {!n.isRead && (
                    <button
                      type="button"
                      onClick={async () => {
                        setError(null);
                        try {
                          await api.patch(`/api/notifications/${n.id}/read`);
                          onNotificationsChanged();
                          await loadModuleData();
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Unable to mark notification read');
                        }
                      }}
                      className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300 shrink-0"
                    >
                      <Check className="w-3.5 h-3.5" />
                      Mark Read
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* AUDIT LOGS */}
      {module === 'audit-logs' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-semibold text-white">System-Wide Audit Logs</h1>
              <p className="text-xs text-slate-400 mt-0.5">
                Tamper-evident record of logins, custody changes, downloads, AI runs, and admin actions
              </p>
            </div>
            <input
              type="text"
              value={auditFilter}
              onChange={(e) => setAuditFilter(e.target.value)}
              placeholder="Filter by action (e.g. LOGIN, EVIDENCE)..."
              className="bg-[#0F1623] border border-[#1F2B3E] rounded-lg px-3 py-1.5 text-xs text-white w-full sm:w-64"
            />
          </div>
          <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl overflow-hidden">
            {auditLogs.length === 0 && !loading ? (
              <div className="p-6 text-xs text-slate-400">No audit events match your filter.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#1A2436] bg-[#0B111C] text-slate-400">
                      <th className="py-2.5 px-4 font-medium">Timestamp</th>
                      <th className="py-2.5 px-4 font-medium">Actor</th>
                      <th className="py-2.5 px-4 font-medium">Action</th>
                      <th className="py-2.5 px-4 font-medium">Target</th>
                      <th className="py-2.5 px-4 font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#172133]">
                    {auditLogs.map((log: AuditLogRecord & { user_email?: string; role_name?: string; entity_type?: string; entity_id?: string }) => (
                      <tr key={log.id} className="hover:bg-[#141D2E]">
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                          {formatDisplayDate(log.timestamp)}
                        </td>
                        <td className="py-2.5 px-4 text-slate-200 whitespace-nowrap">
                          {log.userEmail || log.user_email} ({log.roleName || log.role_name})
                        </td>
                        <td className="py-2.5 px-4 font-mono text-cyan-400 whitespace-nowrap">
                          {log.action}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-300 whitespace-nowrap">
                          {log.entityType || log.entity_type}:{log.entityId || log.entity_id}
                        </td>
                        <td className="py-2.5 px-4 text-slate-300">{log.details}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SETTINGS */}
      {module === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {hasPermission(user.role, 'settings:manage') && (
            <form
              onSubmit={handleSaveSettings}
              className="lg:col-span-7 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-4 text-xs"
            >
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <ShieldAlert className="w-4 h-4 text-cyan-400" />
                Agency Governance & Retention Policies
              </div>
              <div>
                <label className="block text-slate-300 mb-1">Agency Display Name</label>
                <input
                  type="text"
                  value={settings.agency_name || ''}
                  onChange={(e) => setSettings({ ...settings, agency_name: e.target.value })}
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 mb-1">Evidence Retention (Days)</label>
                  <input
                    type="number"
                    value={settings.evidence_retention_days || '2555'}
                    onChange={(e) =>
                      setSettings({ ...settings, evidence_retention_days: e.target.value })
                    }
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 mb-1">Session Expiration (Hours)</label>
                  <input
                    type="number"
                    min={1}
                    max={72}
                    value={settings.session_ttl_hours || '12'}
                    onChange={(e) => setSettings({ ...settings, session_ttl_hours: e.target.value })}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-3 pt-2">
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-medium"
                >
                  Save Agency Settings
                </button>
                <button
                  type="button"
                  onClick={handleSeedDemo}
                  className="px-4 py-2 rounded-lg bg-[#162135] hover:bg-[#1E2C47] border border-[#273854] text-cyan-300 whitespace-nowrap"
                >
                  Seed DEMO DATA Workspace
                </button>
                <button
                  type="button"
                  onClick={handleResetDemo}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#1A2233] hover:bg-[#242F46] border border-[#32415E] text-amber-300 whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset DEMO DATA Workspace
                </button>
                {user.role === 'SUPER_ADMIN' && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const token = getAuthToken();
                        const headers: Record<string, string> = {
                          'X-Requested-With': 'XMLHttpRequest',
                        };
                        if (token) {
                          headers['Authorization'] = `Bearer ${token}`;
                        }
                        const res = await fetch('/api/admin/export-backup', {
                          method: 'GET',
                          headers,
                          credentials: 'include',
                        });
                        if (!res.ok) {
                          const errJson = await res.json().catch(() => ({}));
                          throw new Error(errJson.error || 'Export failed');
                        }
                        const blob = await res.blob();
                        const url = window.URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `aegis-forensics-backup-${Date.now()}.zip`;
                        document.body.appendChild(a);
                        a.click();
                        window.URL.revokeObjectURL(url);
                        a.remove();
                        setNotice('Complete agency backup ZIP exported successfully.');
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Backup export failed');
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium whitespace-nowrap"
                  >
                    <FileDown className="w-4 h-4" />
                    Export Complete Agency Backup (DB & Vault ZIP)
                  </button>
                )}
              </div>
            </form>
          )}

          <form
            onSubmit={handleChangePassword}
            className="lg:col-span-5 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-4 text-xs self-start"
          >
            <h2 className="text-sm font-semibold text-white">Change Account Password</h2>
            <div>
              <label className="block text-slate-300 mb-1">Current Password</label>
              <input
                type="password"
                required
                value={currPw}
                onChange={(e) => setCurrPw(e.target.value)}
                className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
              />
            </div>
            <div>
              <label className="block text-slate-300 mb-1">New Password (min 8 chars)</label>
              <input
                type="password"
                required
                minLength={8}
                value={newPw}
                onChange={(e) => setNewPw(e.target.value)}
                className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-medium"
            >
              Update Password
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
