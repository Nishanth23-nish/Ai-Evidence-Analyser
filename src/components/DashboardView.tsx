import { useEffect, useState, useCallback, useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Briefcase,
  CheckCircle2,
  FolderLock,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ScanSearch,
  Square,
  Users,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  CASE_STATUS_LABELS,
  EVIDENCE_STATUS_LABELS,
  TASK_STATUS_LABELS,
  formatDisplayDate,
} from '../shared/forensicsRules';
import type {
  ActivityFeedRecord,
  ModuleId,
  SocketConnectionStatus,
  UserProfile,
} from '../shared/types';
import type { DemoSnapshotPayload } from '../App';

interface MonitorEmployeeRow {
  id: number;
  employee_id: string;
  name: string;
  department: string;
  role: string;
  role_label: string;
  job_title?: string;
  unit_name?: string;
  is_demo?: boolean;
  is_simulated_online?: boolean;
  status: string;
  last_activity_at: string | null;
  assigned_cases: number;
  active_tasks: number;
  assigned_case_id?: number | null;
  assigned_case_number?: string | null;
  current_task_title?: string | null;
  current_task_status?: string | null;
}

interface OverviewPayload {
  stats: {
    totalEmployees: number;
    activeInvestigators: number;
    activeCases: number;
    pendingCases: number;
    completedCases: number;
    evidenceUploaded: number;
    analysesCompleted: number;
    criticalAlerts: number;
    overdueInvestigations: number;
    pendingForensicRequests: number;
  };
  charts: {
    casePriority: Array<{ name: string; value: number }>;
    caseStatus: Array<{ name: string; value: number }>;
    evidenceCategory: Array<{ name: string; value: number }>;
    workload: MonitorEmployeeRow[];
  };
  recentEvidence: Array<{
    id: number;
    evidence_code: string;
    title: string;
    category: string;
    status: string;
    case_number: string;
    custodian_name: string;
    created_at: string;
  }>;
  pendingRequests: Array<{
    id: number;
    evidence_code: string;
    evidence_title: string;
    case_number: string;
    analysis_type: string;
    priority: string;
    status: string;
  }>;
  recentActivity: Array<{
    id: number;
    user_email: string;
    action: string;
    entity_type: string;
    entity_id: string;
    details: string;
    timestamp: string;
  }>;
  activityFeed: ActivityFeedRecord[];
  demoSnapshot: DemoSnapshotPayload | null;
  myTasks: Array<{
    id: number;
    title: string;
    case_number: string;
    priority: string;
    due_date: string | null;
    status: string;
  }>;
  employeeMonitor: MonitorEmployeeRow[];
}

interface EmployeeHistoryPayload {
  profile: UserProfile;
  assignedCases: Array<{
    id: number;
    caseNumber: string;
    title: string;
    status: string;
    priority: string;
    roleInCase: string;
  }>;
  activityLogs: Array<{
    id: number;
    action: string;
    entity_id: string;
    details: string;
    timestamp: string;
  }>;
  tasks: Array<{
    id: number;
    caseNumber: string;
    title: string;
    status: string;
    priority: string;
  }>;
}

interface OnlineUser {
  id: number;
  employeeId: string;
  name: string;
  role: string;
  departmentName: string;
}

interface DashboardViewProps {
  user: UserProfile;
  onlineUsers: OnlineUser[];
  socketStatus: SocketConnectionStatus;
  onReconnectSocket: () => void;
  latestActivity: ActivityFeedRecord | null;
  liveDemoSnapshot: DemoSnapshotPayload | null;
  refreshSignal: number;
  onNavigate: (mod: ModuleId) => void;
  onOpenCase: (caseId: number) => void;
}

const PIE_COLORS = ['#06B6D4', '#3B82F6', '#F59E0B', '#EF4444', '#10B981', '#64748B'];

export function DashboardView({
  user,
  onlineUsers,
  socketStatus,
  onReconnectSocket,
  latestActivity,
  liveDemoSnapshot,
  refreshSignal,
  onNavigate,
  onOpenCase,
}: DashboardViewProps) {
  const [data, setData] = useState<OverviewPayload | null>(null);
  const [activityFeed, setActivityFeed] = useState<ActivityFeedRecord[]>([]);
  const [demoSnapshot, setDemoSnapshot] = useState<DemoSnapshotPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [demoNotice, setDemoNotice] = useState<string | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const [selectedEmployee, setSelectedEmployee] = useState<EmployeeHistoryPayload | null>(null);

  // Activity feed & monitoring table filters
  const [activityModeFilter, setActivityModeFilter] = useState<'ALL' | 'SIMULATED' | 'ACTUAL'>('ALL');
  const [empSearch, setEmpSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('ALL');
  const [roleFilter, setRoleFilter] = useState('ALL');
  const [caseFilter, setCaseFilter] = useState('ALL');
  const [taskStatusFilter, setTaskStatusFilter] = useState('ALL');

  const loadDashboard = useCallback(async () => {
    try {
      const res = await api.get<OverviewPayload>('/api/dashboard/overview');
      setData(res);
      setActivityFeed(Array.isArray(res.activityFeed) ? res.activityFeed : []);
      if (res.demoSnapshot) {
        setDemoSnapshot(res.demoSnapshot);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load command center metrics');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard, refreshSignal]);

  // Apply real-time WebSocket activity stream updates without polling
  useEffect(() => {
    if (!latestActivity) return;
    setActivityFeed((prev) => {
      if (prev.some((item) => item.id === latestActivity.id)) return prev;
      return [latestActivity, ...prev].slice(0, 45);
    });
  }, [latestActivity]);

  // Apply real-time WebSocket simulation snapshot updates
  useEffect(() => {
    if (!liveDemoSnapshot) return;
    setDemoSnapshot(liveDemoSnapshot);
    if (Array.isArray(liveDemoSnapshot.activities)) {
      setActivityFeed((prev) => {
        const map = new Map<number, ActivityFeedRecord>();
        for (const a of liveDemoSnapshot.activities) map.set(a.id, a);
        for (const a of prev) if (!map.has(a.id)) map.set(a.id, a);
        return Array.from(map.values())
          .sort((a, b) => b.id - a.id)
          .slice(0, 45);
      });
    }
  }, [liveDemoSnapshot]);

  const inspectEmployee = async (empId: number) => {
    try {
      const history = await api.get<EmployeeHistoryPayload>(`/api/employees/${empId}/history`);
      setSelectedEmployee(history);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not fetch employee history');
    }
  };

  const runDemoAction = async (
    endpoint: string,
    method: 'POST' | 'PATCH' = 'POST',
    body?: unknown
  ) => {
    setDemoBusy(true);
    setDemoNotice(null);
    setError(null);
    try {
      type DemoControlResponse = DemoSnapshotPayload | { status?: DemoSnapshotPayload; message?: string };
      const res =
        method === 'PATCH'
          ? await api.patch<DemoControlResponse>(endpoint, body)
          : await api.post<DemoControlResponse>(endpoint, body);
      const snapshot = 'simulation' in res ? res : res.status;
      if (snapshot) {
        setDemoSnapshot(snapshot);
      }
      if ('message' in res && typeof res.message === 'string') {
        setDemoNotice(res.message);
      }
      await loadDashboard();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo simulation control failed');
    } finally {
      setDemoBusy(false);
    }
  };

  const monitorRows = useMemo(() => {
    const base = data?.employeeMonitor ?? [];
    const simById = new Map(
      (demoSnapshot?.demoEmployees ?? []).map((e) => [e.id, e] as const)
    );
    return base.map((row) => {
      const live = simById.get(row.id);
      if (!live) return row;
      return {
        ...row,
        is_simulated_online: live.isSimulatedOnline,
        last_activity_at: live.lastActivityAt ?? row.last_activity_at,
        assigned_case_id: live.assignedCaseId ?? row.assigned_case_id,
        assigned_case_number: live.assignedCaseNumber ?? row.assigned_case_number,
        current_task_title: live.currentTaskTitle ?? row.current_task_title,
        current_task_status: live.currentTaskStatus ?? row.current_task_status,
      };
    });
  }, [data?.employeeMonitor, demoSnapshot?.demoEmployees]);

  const filterOptions = useMemo(() => {
    const depts = new Set<string>();
    const roles = new Set<string>();
    const caseNums = new Set<string>();
    for (const r of monitorRows) {
      if (r.department) depts.add(r.department);
      const roleStr = r.job_title || r.role_label;
      if (roleStr) roles.add(roleStr);
      if (r.assigned_case_number) caseNums.add(r.assigned_case_number);
    }
    return {
      departments: Array.from(depts).sort(),
      roles: Array.from(roles).sort(),
      cases: Array.from(caseNums).sort(),
    };
  }, [monitorRows]);

  const filteredMonitorRows = useMemo(() => {
    const q = empSearch.trim().toLowerCase();
    return monitorRows.filter((row) => {
      const roleStr = row.job_title || row.role_label;
      if (deptFilter !== 'ALL' && row.department !== deptFilter) return false;
      if (roleFilter !== 'ALL' && roleStr !== roleFilter) return false;
      if (caseFilter !== 'ALL' && (row.assigned_case_number || '') !== caseFilter) return false;
      if (taskStatusFilter !== 'ALL' && (row.current_task_status || 'OPEN') !== taskStatusFilter) {
        return false;
      }
      if (q) {
        const hay = `${row.employee_id} ${row.name} ${row.department} ${roleStr} ${
          row.assigned_case_number ?? ''
        } ${row.current_task_title ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [monitorRows, empSearch, deptFilter, roleFilter, caseFilter, taskStatusFilter]);

  const filteredActivities = useMemo(() => {
    return activityFeed.filter((item) => {
      if (activityModeFilter === 'SIMULATED') return item.isSimulated;
      if (activityModeFilter === 'ACTUAL') return !item.isSimulated;
      return true;
    });
  }, [activityFeed, activityModeFilter]);

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-[#0F1623] border border-[#1F2B3E] rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="h-72 bg-[#0F1623] border border-[#1F2B3E] rounded-xl animate-pulse" />
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="bg-red-950/40 border border-red-800/70 text-red-200 rounded-xl p-5 text-sm flex items-center justify-between gap-4">
        <span>{error || 'Dashboard metrics unavailable.'}</span>
        <button
          type="button"
          onClick={loadDashboard}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-900/60 hover:bg-red-800/70 border border-red-700 text-xs text-white shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Retry
        </button>
      </div>
    );
  }

  if (!data) return null;

  const isExecutive = user.role === 'SUPER_ADMIN' || user.role === 'CASE_MANAGER';
  const sim = demoSnapshot?.simulation;
  const demoStats = demoSnapshot?.stats;

  const roleHeadline: Record<UserProfile['role'], string> = {
    SUPER_ADMIN: 'Agency Forensic Command Center',
    CASE_MANAGER: 'Case Operations & Team Coordination',
    INVESTIGATOR: 'Field Investigation Workspace',
    FORENSIC_ANALYST: 'Digital Forensics & AI Examination Queue',
    EVIDENCE_MANAGER: 'Digital Evidence Vault & Custody Control',
  };

  const statCards = isExecutive
    ? [
        {
          label: 'Active Cases',
          value: data.stats.activeCases,
          sub: `${data.stats.pendingCases} pending · ${data.stats.completedCases} completed`,
        },
        {
          label: 'Total Employees',
          value: data.stats.totalEmployees,
          sub: `${data.stats.activeInvestigators} active investigators`,
        },
        {
          label: 'Evidence Sealed',
          value: data.stats.evidenceUploaded,
          sub: `${data.stats.analysesCompleted} AI analyses completed`,
        },
        {
          label: 'Critical Alerts',
          value: data.stats.criticalAlerts,
          sub: `${data.stats.overdueInvestigations} overdue deadlines`,
          alert: data.stats.criticalAlerts > 0,
        },
      ]
    : [
        {
          label: 'Accessible Cases',
          value: data.stats.activeCases,
          sub: `${data.stats.completedCases} closed or reported`,
        },
        {
          label: 'Evidence Items',
          value: data.stats.evidenceUploaded,
          sub: 'SHA-256 protected records',
        },
        {
          label: 'Forensic Analyses',
          value: data.stats.analysesCompleted,
          sub: `${data.stats.pendingForensicRequests} pending requests`,
        },
        {
          label: 'Critical Priority',
          value: data.stats.criticalAlerts,
          sub: `${data.stats.overdueInvestigations} overdue deadlines`,
          alert: data.stats.criticalAlerts > 0,
        },
      ];

  const simProgressPct =
    sim && sim.totalSteps > 0 ? Math.round((sim.currentStep / sim.totalSteps) * 100) : 0;

  return (
    <div className="space-y-6">
      {error && (
        <div className="bg-red-950/40 border border-red-800/70 text-red-200 rounded-xl px-4 py-3 text-xs flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-red-300 hover:text-white">
            Dismiss
          </button>
        </div>
      )}
      {demoNotice && (
        <div className="bg-emerald-950/40 border border-emerald-800/60 text-emerald-200 rounded-xl px-4 py-3 text-xs flex items-center justify-between gap-3">
          <span>{demoNotice}</span>
          <button type="button" onClick={() => setDemoNotice(null)} className="text-emerald-300">
            Dismiss
          </button>
        </div>
      )}

      {/* Header & Role Shortcuts */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-white tracking-tight">
            {roleHeadline[user.role]}
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Signed in as {user.name} · {user.jobTitle || user.roleLabel} · {user.departmentName}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('cases')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#121A2B] hover:bg-[#19243A] border border-[#243249] text-xs font-medium text-slate-200 whitespace-nowrap"
          >
            <Briefcase className="w-3.5 h-3.5 text-cyan-400" />
            Cases
          </button>
          <button
            type="button"
            onClick={() => onNavigate('evidence-vault')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#121A2B] hover:bg-[#19243A] border border-[#243249] text-xs font-medium text-slate-200 whitespace-nowrap"
          >
            <FolderLock className="w-3.5 h-3.5 text-blue-400" />
            Evidence Vault
          </button>
          {(user.role === 'FORENSIC_ANALYST' || user.role === 'SUPER_ADMIN' || user.role === 'INVESTIGATOR') && (
            <button
              type="button"
              onClick={() => onNavigate('ai-analyzer')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-medium text-white whitespace-nowrap"
            >
              <ScanSearch className="w-3.5 h-3.5" />
              Open AI Analyzer
            </button>
          )}
        </div>
      </div>

      {/* Super Admin Demo Investigation Testing Environment Panel */}
      {user.role === 'SUPER_ADMIN' && (
        <section
          aria-label="Demo Testing Environment Controls"
          className="bg-[#0F1623] border border-[#24344D] rounded-xl p-5 space-y-5"
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-amber-300 font-medium">
                <span>DEMO DATA · Digital Investigation Unit</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-cyan-400">
                  {sim?.demoCaseNumber || 'CASE-DEMO-2026-001'}
                </span>
                {sim?.seeded && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-slate-300">Simulation: {sim.status}</span>
                  </>
                )}
              </div>
              <h2 className="text-base font-semibold text-white">
                Interactive Demo Investigation & Multi-Role Simulation
              </h2>
              <p className="text-xs text-slate-400 max-w-3xl">
                Isolated fictional testing environment with 6 Digital Investigation Unit specialists
                collaborating on Riverside Warehouse Incident. Production records remain separate and
                untouched.
              </p>
            </div>

            {!sim?.seeded ? (
              <button
                type="button"
                disabled={demoBusy}
                onClick={() => runDemoAction('/api/demo/seed')}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap self-start lg:self-auto"
              >
                <Play className="w-4 h-4" />
                {demoBusy ? 'Provisioning...' : 'Provision Digital Investigation Unit & Demo Case'}
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {sim.status === 'RUNNING' ? (
                  <button
                    type="button"
                    disabled={demoBusy}
                    onClick={() => runDemoAction('/api/demo/simulation/pause')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap"
                  >
                    <Pause className="w-3.5 h-3.5" />
                    Pause
                  </button>
                ) : sim.status === 'PAUSED' ? (
                  <button
                    type="button"
                    disabled={demoBusy}
                    onClick={() => runDemoAction('/api/demo/simulation/resume')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Resume
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={demoBusy}
                    onClick={() => runDemoAction('/api/demo/simulation/start')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Run Demo Investigation
                  </button>
                )}

                <button
                  type="button"
                  disabled={demoBusy || (sim.status !== 'RUNNING' && sim.status !== 'PAUSED')}
                  onClick={() => runDemoAction('/api/demo/simulation/stop')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#151F31] hover:bg-[#1C2940] disabled:opacity-40 border border-[#273752] text-xs font-medium text-slate-200 whitespace-nowrap"
                >
                  <Square className="w-3.5 h-3.5 text-red-400" />
                  Stop
                </button>

                <button
                  type="button"
                  disabled={demoBusy}
                  onClick={() => runDemoAction('/api/demo/simulation/reset')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#151F31] hover:bg-[#1C2940] disabled:opacity-40 border border-[#273752] text-xs font-medium text-slate-200 whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-cyan-400" />
                  Reset Demo
                </button>

                <div className="flex items-center gap-1 bg-[#0B111C] border border-[#1E2B40] rounded-lg p-1">
                  {[0.5, 1, 2, 4].map((spd) => (
                    <button
                      key={spd}
                      type="button"
                      disabled={demoBusy}
                      onClick={() => runDemoAction('/api/demo/simulation/speed', 'PATCH', { speed: spd })}
                      className={`px-2 py-1 rounded text-[11px] font-mono tabular-nums transition-colors ${
                        sim.speedMultiplier === spd
                          ? 'bg-cyan-600 text-white'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {spd}x
                    </button>
                  ))}
                </div>

                {sim.demoCaseId && (
                  <button
                    type="button"
                    onClick={() => onOpenCase(sim.demoCaseId!)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#151F31] hover:bg-[#1E2D46] border border-cyan-500/40 text-xs font-medium text-cyan-300 whitespace-nowrap"
                  >
                    Open {sim.demoCaseNumber}
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Simulation Step Progress & 8 Requested Demo Telemetry Widgets */}
          {sim?.seeded && demoStats && (
            <div className="space-y-4 pt-3 border-t border-[#1A2436]">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300">{sim.currentStepLabel}</span>
                  <span className="font-mono tabular-nums text-cyan-400">
                    Step {sim.currentStep}/{sim.totalSteps} ({simProgressPct}%)
                  </span>
                </div>
                <div className="h-2 bg-[#0B111C] border border-[#1B273B] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-cyan-500 transition-all duration-300"
                    style={{ width: `${simProgressPct}%` }}
                  />
                </div>
              </div>

              {/* 8 Demo Telemetry Widgets */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 text-xs">
                <div className="bg-[#0B111C] border border-[#1B263B] rounded-lg p-3.5">
                  <div className="text-slate-400">1. Demo Employees Online</div>
                  <div className="text-2xl font-semibold text-white font-mono tabular-nums mt-1">
                    {demoStats.demoEmployeesOnline} / {demoSnapshot?.demoEmployees.length ?? 6}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">Digital Investigation Unit</div>
                </div>

                <div className="bg-[#0B111C] border border-[#1B263B] rounded-lg p-3.5">
                  <div className="text-slate-400">2. Active Demo Cases</div>
                  <div className="text-2xl font-semibold text-white font-mono tabular-nums mt-1">
                    {demoStats.activeDemoCases}
                  </div>
                  <div className="text-[11px] text-cyan-400 font-mono mt-1">
                    {sim.demoCaseNumber}
                  </div>
                </div>

                <div className="bg-[#0B111C] border border-[#1B263B] rounded-lg p-3.5">
                  <div className="text-slate-400">3. Tasks In Progress</div>
                  <div className="text-2xl font-semibold text-white font-mono tabular-nums mt-1">
                    {demoStats.tasksInProgress}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">Active & under review</div>
                </div>

                <div className="bg-[#0B111C] border border-[#1B263B] rounded-lg p-3.5">
                  <div className="text-slate-400">4. Completed Demo Tasks</div>
                  <div className="text-2xl font-semibold text-emerald-400 font-mono tabular-nums mt-1">
                    {demoStats.completedDemoTasks} / {demoStats.totalDemoTasks}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">Verified & signed off</div>
                </div>

                <div className="bg-[#0B111C] border border-[#1B263B] rounded-lg p-3.5">
                  <div className="text-slate-400">5. Pending Forensic Analyses</div>
                  <div className="text-2xl font-semibold text-amber-400 font-mono tabular-nums mt-1">
                    {demoStats.pendingForensicAnalyses}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">Queued examination requests</div>
                </div>

                <div className="bg-[#0B111C] border border-[#1B263B] rounded-lg p-3.5">
                  <div className="text-slate-400">6. Evidence Awaiting Review</div>
                  <div className="text-2xl font-semibold text-white font-mono tabular-nums mt-1">
                    {demoStats.evidenceAwaitingReview}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-1">EVD-DEMO vault queue</div>
                </div>

                <div className="bg-[#0B111C] border border-[#1B263B] rounded-lg p-3.5">
                  <div className="text-slate-400">7. Latest Employee Activity</div>
                  {demoStats.latestEmployeeActivity ? (
                    <>
                      <div className="font-medium text-white truncate mt-1">
                        {demoStats.latestEmployeeActivity.employeeName} ·{' '}
                        <span className="text-cyan-400">
                          {demoStats.latestEmployeeActivity.action}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 truncate mt-1">
                        {demoStats.latestEmployeeActivity.isSimulated
                          ? 'SIMULATED ACTIVITY'
                          : 'ACTUAL ACTIVITY'}{' '}
                        · {formatDisplayDate(demoStats.latestEmployeeActivity.createdAt)}
                      </div>
                    </>
                  ) : (
                    <div className="text-slate-500 mt-2">No demo activity yet</div>
                  )}
                </div>

                <div className="bg-[#0B111C] border border-[#1B263B] rounded-lg p-3.5">
                  <div className="flex items-center justify-between text-slate-400">
                    <span>8. Case Progress</span>
                    <span className="font-mono tabular-nums text-cyan-400">
                      {demoStats.caseProgressPercent}%
                    </span>
                  </div>
                  <div className="h-2 bg-[#141D2E] rounded-full overflow-hidden mt-3">
                    <div
                      className="h-full bg-emerald-500 transition-all duration-300"
                      style={{ width: `${demoStats.caseProgressPercent}%` }}
                    />
                  </div>
                  <div className="text-[11px] text-slate-400 mt-2">
                    Weighted task & review completion
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Primary KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {statCards.map((card) => (
          <div
            key={card.label}
            className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-4 flex flex-col justify-between"
          >
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>{card.label}</span>
              {card.alert && <AlertTriangle className="w-4 h-4 text-red-400" />}
            </div>
            <div className="text-3xl font-semibold text-white font-mono tabular-nums mt-2">
              {card.value}
            </div>
            <div className="text-xs text-slate-400 mt-1.5">{card.sub}</div>
          </div>
        ))}
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-sm font-semibold text-white">Team Workload & Case Distribution</h2>
              <p className="text-xs text-slate-400">Assigned cases vs active tasks per staff member</p>
            </div>
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <BarChart
                data={data.charts.workload.slice(0, 10)}
                margin={{ top: 8, right: 12, left: -16, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                <XAxis
                  dataKey="employee_id"
                  tick={{ fill: '#94A3B8', fontSize: 11 }}
                  axisLine={{ stroke: '#1E293B' }}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fill: '#94A3B8', fontSize: 11 }}
                  axisLine={{ stroke: '#1E293B' }}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0B111C',
                    borderColor: '#26344B',
                    color: '#F1F5F9',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="assigned_cases" name="Assigned Cases" fill="#06B6D4" radius={[4, 4, 0, 0]} />
                <Bar dataKey="active_tasks" name="Active Tasks" fill="#3B82F6" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-5 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 flex flex-col">
          <div className="mb-3">
            <h2 className="text-sm font-semibold text-white">Evidence Category Breakdown</h2>
            <p className="text-xs text-slate-400">Vaulted media & document distribution</p>
          </div>
          {data.charts.evidenceCategory.length === 0 ? (
            <div className="flex-1 flex items-center justify-center text-xs text-slate-500">
              No evidence records registered yet.
            </div>
          ) : (
            <div className="h-52 w-full">
              <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                <PieChart>
                  <Pie
                    data={data.charts.evidenceCategory}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={48}
                    outerRadius={78}
                    paddingAngle={3}
                  >
                    {data.charts.evidenceCategory.map((_, index) => (
                      <Cell key={index} fill={PIE_COLORS[index % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0B111C',
                      borderColor: '#26344B',
                      color: '#F1F5F9',
                      fontSize: '12px',
                    }}
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs pt-2 border-t border-[#1A2436]">
            {data.charts.evidenceCategory.map((item, idx) => (
              <div key={item.name} className="flex items-center justify-between">
                <span className="flex items-center gap-2 text-slate-300 truncate">
                  <span
                    className="w-2.5 h-2.5 rounded-sm shrink-0"
                    style={{ backgroundColor: PIE_COLORS[idx % PIE_COLORS.length] }}
                  />
                  {item.name}
                </span>
                <span className="font-mono tabular-nums text-slate-200">{item.value}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Real-Time Employee Activity Feed */}
      <section className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <Activity className="w-4 h-4 text-cyan-400" />
              Real-Time Employee Activity Feed
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Live WebSocket stream clearly separating actual agency actions from simulated demo steps
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 bg-[#0B111C] border border-[#1B263B] p-1 rounded-lg text-[11px]">
              {(
                [
                  ['ALL', 'All Activity'],
                  ['ACTUAL', 'Actual Only'],
                  ['SIMULATED', 'Simulated Only'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActivityModeFilter(id)}
                  className={`px-2.5 py-1 rounded transition-colors whitespace-nowrap ${
                    activityModeFilter === id
                      ? 'bg-cyan-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {socketStatus !== 'connected' && (
              <button
                type="button"
                onClick={onReconnectSocket}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-950/50 border border-amber-700/60 text-xs text-amber-200 hover:bg-amber-900/50"
              >
                <RefreshCw className="w-3 h-3" />
                Reconnect Stream
              </button>
            )}
          </div>
        </div>

        {filteredActivities.length === 0 ? (
          <div className="text-xs text-slate-500 py-4">
            No employee activity events recorded for the selected filter yet.
          </div>
        ) : (
          <div className="divide-y divide-[#1A2436] max-h-80 overflow-y-auto">
            {filteredActivities.slice(0, 20).map((item) => (
              <div
                key={item.id}
                className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-white">{item.employeeName}</span>
                    <span className="text-slate-500">·</span>
                    <span className="text-slate-400">{item.employeeRole}</span>
                    <span className="text-slate-500">·</span>
                    <span className="font-mono text-cyan-400">{item.action}</span>
                    <span className="text-slate-500">·</span>
                    <span
                      className={`font-mono text-[11px] ${
                        item.isSimulated ? 'text-amber-300' : 'text-emerald-400'
                      }`}
                    >
                      {item.isSimulated ? 'SIMULATED ACTIVITY' : 'ACTUAL ACTIVITY'}
                    </span>
                  </div>
                  <div className="text-slate-300 truncate">{item.details}</div>
                </div>

                <div className="flex items-center gap-3 shrink-0 font-mono text-[11px]">
                  {item.caseId && item.caseNumber && (
                    <button
                      type="button"
                      onClick={() => onOpenCase(item.caseId!)}
                      className="text-cyan-400 hover:text-cyan-300 underline-offset-2 hover:underline"
                    >
                      {item.caseNumber}
                    </button>
                  )}
                  <span className="text-slate-500 tabular-nums">
                    {formatDisplayDate(item.createdAt)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Executive Live Employee Monitoring Table */}
      {isExecutive && (
        <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#1A2436] space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  Live Employee Monitoring & Case Allocation
                </h2>
                <p className="text-xs text-slate-400">
                  Filterable supervisory roster · Production personnel and DEMO DATA unit clearly separated
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs text-cyan-400 font-mono">
                <Users className="w-3.5 h-3.5" />
                <span>{onlineUsers.length} Real Socket Sessions</span>
              </div>
            </div>

            {/* Table Filters */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 text-xs">
              <input
                type="text"
                value={empSearch}
                onChange={(e) => setEmpSearch(e.target.value)}
                placeholder="Search employee, ID, task..."
                aria-label="Filter employees by name or ID"
                className="bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-1.5 text-white placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              />
              <select
                value={deptFilter}
                onChange={(e) => setDeptFilter(e.target.value)}
                aria-label="Filter employees by department"
                className="bg-[#151E2E] border border-[#243249] rounded-lg px-2.5 py-1.5 text-white"
              >
                <option value="ALL">All Departments</option>
                {filterOptions.departments.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
              <select
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                aria-label="Filter employees by role"
                className="bg-[#151E2E] border border-[#243249] rounded-lg px-2.5 py-1.5 text-white"
              >
                <option value="ALL">All Roles</option>
                {filterOptions.roles.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <select
                value={caseFilter}
                onChange={(e) => setCaseFilter(e.target.value)}
                aria-label="Filter employees by assigned case"
                className="bg-[#151E2E] border border-[#243249] rounded-lg px-2.5 py-1.5 text-white"
              >
                <option value="ALL">All Assigned Cases</option>
                {filterOptions.cases.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select
                value={taskStatusFilter}
                onChange={(e) => setTaskStatusFilter(e.target.value)}
                aria-label="Filter employees by task status"
                className="bg-[#151E2E] border border-[#243249] rounded-lg px-2.5 py-1.5 text-white"
              >
                <option value="ALL">All Task Statuses</option>
                {Object.entries(TASK_STATUS_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>
                    {lbl}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#1A2436] text-slate-400 bg-[#0B111C]">
                  <th className="py-2.5 px-4 font-medium">Employee</th>
                  <th className="py-2.5 px-4 font-medium">Role & Unit</th>
                  <th className="py-2.5 px-4 font-medium">Assigned Case</th>
                  <th className="py-2.5 px-4 font-medium">Current Task</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium">Last Activity</th>
                  <th className="py-2.5 px-4 font-medium text-right">History</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#172133]">
                {filteredMonitorRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-6 px-4 text-center text-slate-400">
                      No employees match the current filters.
                    </td>
                  </tr>
                ) : (
                  filteredMonitorRows.map((emp) => {
                    const isRealOnline = onlineUsers.some((u) => u.id === emp.id);
                    const isSimOnline = Boolean(emp.is_demo && emp.is_simulated_online);
                    return (
                      <tr key={emp.id} className="hover:bg-[#141D2E] transition-colors">
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          <div className="font-medium text-white">
                            {emp.name}{' '}
                            {emp.is_demo && (
                              <span className="font-mono text-[10px] text-amber-300">
                                · DEMO DATA
                              </span>
                            )}
                          </div>
                          <div className="font-mono text-[11px] text-cyan-400">{emp.employee_id}</div>
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          <div className="text-slate-200">{emp.job_title || emp.role_label}</div>
                          <div className="text-[11px] text-slate-400">{emp.department}</div>
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap font-mono">
                          {emp.assigned_case_id && emp.assigned_case_number ? (
                            <button
                              type="button"
                              onClick={() => onOpenCase(emp.assigned_case_id!)}
                              className="text-cyan-400 hover:text-cyan-300 hover:underline"
                            >
                              {emp.assigned_case_number}
                            </button>
                          ) : (
                            <span className="text-slate-500">Unassigned</span>
                          )}
                        </td>
                        <td className="py-2.5 px-4 max-w-[260px]">
                          <div className="text-slate-200 truncate">
                            {emp.current_task_title || 'No active task'}
                          </div>
                          {emp.current_task_status && (
                            <div className="text-[11px] text-slate-400">
                              {TASK_STATUS_LABELS[
                                emp.current_task_status as keyof typeof TASK_STATUS_LABELS
                              ] || emp.current_task_status}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-4 whitespace-nowrap">
                          <div
                            className={`font-medium ${
                              emp.status === 'ACTIVE'
                                ? 'text-emerald-400'
                                : emp.status === 'SUSPENDED'
                                ? 'text-amber-400'
                                : 'text-red-400'
                            }`}
                          >
                            {isRealOnline
                              ? 'Live Session'
                              : isSimOnline
                              ? 'Simulated Online'
                              : emp.status}
                          </div>
                          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                            {emp.assigned_cases} cases · {emp.active_tasks} open tasks
                          </div>
                        </td>
                        <td className="py-2.5 px-4 text-slate-400 font-mono text-[11px] whitespace-nowrap">
                          {isRealOnline
                            ? 'Live Socket Active'
                            : emp.last_activity_at
                            ? formatDisplayDate(emp.last_activity_at, 'No activity yet')
                            : 'No activity yet'}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => inspectEmployee(emp.id)}
                            className="inline-flex items-center gap-1 text-cyan-400 hover:text-cyan-300 font-medium"
                          >
                            Inspect
                            <ArrowUpRight className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Lower 2-Column Workspace Feed */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Recent Evidence */}
        <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">Recently Sealed Evidence</h2>
            <button
              type="button"
              onClick={() => onNavigate('evidence-vault')}
              className="text-xs text-cyan-400 hover:text-cyan-300"
            >
              View Vault
            </button>
          </div>
          {data.recentEvidence.length === 0 ? (
            <div className="text-xs text-slate-500 py-4">No evidence uploaded yet.</div>
          ) : (
            <div className="divide-y divide-[#1A2436]">
              {data.recentEvidence.map((ev) => (
                <div key={ev.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-white truncate">{ev.title}</div>
                    <div className="text-slate-400 mt-0.5 truncate">
                      <span className="font-mono text-cyan-400">{ev.evidence_code}</span> ·{' '}
                      {ev.case_number} · Custodian: {ev.custodian_name}
                    </div>
                  </div>
                  <span className="text-[11px] text-slate-300 shrink-0">
                    {EVIDENCE_STATUS_LABELS[ev.status as keyof typeof EVIDENCE_STATUS_LABELS] ||
                      ev.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* My Tasks / Pending Requests */}
        <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white">
              {user.role === 'FORENSIC_ANALYST' ? 'Pending Forensic Requests' : 'Active Operational Tasks'}
            </h2>
            <button
              type="button"
              onClick={() => onNavigate(user.role === 'FORENSIC_ANALYST' ? 'ai-analyzer' : 'tasks')}
              className="text-xs text-cyan-400 hover:text-cyan-300"
            >
              Open Queue
            </button>
          </div>

          {user.role === 'FORENSIC_ANALYST' && data.pendingRequests.length > 0 ? (
            <div className="divide-y divide-[#1A2436]">
              {data.pendingRequests.map((r) => (
                <div key={r.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-white truncate">{r.evidence_title}</div>
                    <div className="text-slate-400 mt-0.5">
                      {r.evidence_code} · {r.analysis_type} · {r.case_number}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('ai-analyzer')}
                    className="px-2.5 py-1 rounded bg-cyan-600/20 border border-cyan-500/40 text-cyan-300 hover:bg-cyan-600/30 shrink-0"
                  >
                    Examine
                  </button>
                </div>
              ))}
            </div>
          ) : data.myTasks.length === 0 ? (
            <div className="text-xs text-slate-500 py-4">No active tasks assigned.</div>
          ) : (
            <div className="divide-y divide-[#1A2436]">
              {data.myTasks.map((t) => (
                <div key={t.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-medium text-white truncate">{t.title}</div>
                    <div className="text-slate-400 mt-0.5">
                      {t.case_number} · Priority: {t.priority}
                      {t.due_date ? ` · Due ${t.due_date}` : ''}
                    </div>
                  </div>
                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-300 shrink-0">
                    <CheckCircle2 className="w-3.5 h-3.5 text-cyan-400" />
                    {TASK_STATUS_LABELS[t.status as keyof typeof TASK_STATUS_LABELS] || t.status}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Employee Work History Modal */}
      {selectedEmployee && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="bg-[#0F1623] border border-[#243248] rounded-xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-[#1A2436] flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-white">
                  {selectedEmployee.profile.name} — Authorized Work History
                </h3>
                <p className="text-xs text-slate-400">
                  {selectedEmployee.profile.employeeId} ·{' '}
                  {selectedEmployee.profile.jobTitle || selectedEmployee.profile.roleLabel} ·{' '}
                  {selectedEmployee.profile.departmentName}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close employee history"
                onClick={() => setSelectedEmployee(null)}
                className="p-1.5 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-5 text-xs">
              <div>
                <h4 className="font-semibold text-slate-200 mb-2">Assigned Investigation Cases</h4>
                {selectedEmployee.assignedCases.length === 0 ? (
                  <p className="text-slate-500">No active case assignments.</p>
                ) : (
                  <div className="space-y-1.5">
                    {selectedEmployee.assignedCases.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          setSelectedEmployee(null);
                          onOpenCase(c.id);
                        }}
                        className="w-full text-left px-3 py-2 rounded-lg bg-[#141D2E] hover:bg-[#1B263B] flex items-center justify-between"
                      >
                        <span className="text-white truncate">{c.title}</span>
                        <span className="font-mono text-cyan-400 shrink-0 ml-2">
                          {c.caseNumber} ·{' '}
                          {CASE_STATUS_LABELS[c.status as keyof typeof CASE_STATUS_LABELS] || c.status}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <h4 className="font-semibold text-slate-200 mb-2">Assigned Tasks</h4>
                {selectedEmployee.tasks.length === 0 ? (
                  <p className="text-slate-500">No tasks assigned.</p>
                ) : (
                  <div className="space-y-1.5">
                    {selectedEmployee.tasks.map((t) => (
                      <div
                        key={t.id}
                        className="px-3 py-2 rounded-lg bg-[#141D2E] flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-white truncate">{t.title}</div>
                          <div className="text-slate-400 font-mono text-[11px]">
                            {t.caseNumber} · {t.priority}
                          </div>
                        </div>
                        <span className="text-cyan-300 shrink-0">
                          {TASK_STATUS_LABELS[t.status as keyof typeof TASK_STATUS_LABELS] || t.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <h4 className="font-semibold text-slate-200 mb-2">Recorded Audit Activity</h4>
                {selectedEmployee.activityLogs.length === 0 ? (
                  <p className="text-slate-500">No recorded activity logs yet.</p>
                ) : (
                  <div className="space-y-1.5">
                    {selectedEmployee.activityLogs.map((log) => (
                      <div key={log.id} className="px-3 py-2 rounded-lg bg-[#0B111C] border border-[#1A2436]">
                        <div className="flex items-center justify-between text-slate-300">
                          <span className="font-mono text-cyan-400">{log.action}</span>
                          <span className="font-mono text-[11px] text-slate-500">
                            {formatDisplayDate(log.timestamp)}
                          </span>
                        </div>
                        <div className="text-slate-400 mt-1">{log.details}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
