import { useCallback, useEffect, useState } from 'react';
import { api, setAuthToken, useForensicSocket, type SocketEvent } from './lib/api';
import { isAuthExpiredError } from './shared/forensicsRules';
import type {
  ActivityFeedRecord,
  DemoSimulationState,
  ModuleId,
  NotificationRecord,
  UserProfile,
} from './shared/types';
import { LoginScreen, type BootstrapStatus } from './components/LoginScreen';
import { ShellLayout } from './components/ShellLayout';
import { DashboardView } from './components/DashboardView';
import { CasesView } from './components/CasesView';
import { EvidenceVaultView } from './components/EvidenceVaultView';
import { ForensicsWorkbench } from './components/ForensicsWorkbench';
import { OperationsViews } from './components/OperationsViews';
import { ForensicErrorBoundary } from './components/ErrorBoundary';

export interface DemoSnapshotPayload {
  simulation: DemoSimulationState;
  demoEmployees: Array<{
    id: number;
    employeeId: string;
    name: string;
    email: string;
    role: string;
    roleLabel: string;
    jobTitle: string;
    unitName: string;
    departmentName: string;
    status: string;
    isSimulatedOnline: boolean;
    lastActivityAt: string | null;
    assignedCaseId: number | null;
    assignedCaseNumber: string | null;
    roleInCase: string;
    currentTaskTitle: string;
    currentTaskStatus: string;
  }>;
  stats: {
    demoEmployeesOnline: number;
    activeDemoCases: number;
    tasksInProgress: number;
    completedDemoTasks: number;
    totalDemoTasks: number;
    pendingForensicAnalyses: number;
    evidenceAwaitingReview: number;
    caseProgressPercent: number;
    latestEmployeeActivity: ActivityFeedRecord | null;
  };
  activities: ActivityFeedRecord[];
}

export default function App() {
  const [bootstrap, setBootstrap] = useState<BootstrapStatus | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [agencyName, setAgencyName] = useState('Aegis Investigative Group');
  const [checkingSession, setCheckingSession] = useState(true);

  const [activeModule, setActiveModule] = useState<ModuleId>('overview');
  const [selectedCaseId, setSelectedCaseId] = useState<number | null>(null);
  const [activeCaseLabel, setActiveCaseLabel] = useState<string | null>(null);
  const [preselectedEvidenceId, setPreselectedEvidenceId] = useState<number | null>(null);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [onlineUsers, setOnlineUsers] = useState<
    Array<{ id: number; employeeId: string; name: string; role: string; departmentName: string }>
  >([]);
  const [latestActivity, setLatestActivity] = useState<ActivityFeedRecord | null>(null);
  const [liveDemoSnapshot, setLiveDemoSnapshot] = useState<DemoSnapshotPayload | null>(null);
  const [refreshSignal, setRefreshSignal] = useState(0);

  const loadBootstrap = useCallback(async () => {
    try {
      const status = await api.get<BootstrapStatus>('/api/auth/bootstrap-status');
      setBootstrap(status);
    } catch {
      setBootstrap({
        initialized: false,
        demoModeEnabled: false,
        demoAccounts: [],
        geminiConfigured: false,
      });
    }
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await api.post('/api/auth/logout');
    } catch {
      // ignore
    }
    setAuthToken(null);
    setToken(null);
    setUser(null);
    setActiveModule('overview');
    setSelectedCaseId(null);
    setActiveCaseLabel(null);
    setPreselectedEvidenceId(null);
    setLatestActivity(null);
    setLiveDemoSnapshot(null);
    await loadBootstrap();
  }, [loadBootstrap]);

  const loadSessionMetadata = useCallback(async () => {
    try {
      const [notifs, settings] = await Promise.all([
        api.get<NotificationRecord[]>('/api/notifications'),
        api.get<Record<string, string>>('/api/settings'),
      ]);
      setUnreadNotifications(notifs.filter((n) => !n.isRead).length);
      if (settings.agency_name) setAgencyName(settings.agency_name);
    } catch (err) {
      if (isAuthExpiredError(err)) {
        setAuthToken(null);
        setToken(null);
        setUser(null);
        setSelectedCaseId(null);
        setActiveCaseLabel(null);
      }
    }
  }, []);

  useEffect(() => {
    (async () => {
      await loadBootstrap();
      try {
        const me = await api.get<{
          authenticated: boolean;
          token: string | null;
          user: UserProfile | null;
        }>('/api/auth/me');
        if (me.authenticated && me.token && me.user) {
          setAuthToken(me.token);
          setToken(me.token);
          setUser(me.user);
        } else {
          setUser(null);
        }
      } catch {
        setUser(null);
      } finally {
        setCheckingSession(false);
      }
    })();
  }, [loadBootstrap]);

  useEffect(() => {
    if (user) {
      loadSessionMetadata();
    }
  }, [user, loadSessionMetadata, refreshSignal]);

  const handleSocketEvent = useCallback((ev: SocketEvent) => {
    if (ev.type === 'presence:update') {
      const payload = ev.data as {
        onlineUsers?: Array<{
          id: number;
          employeeId: string;
          name: string;
          role: string;
          departmentName: string;
        }>;
      };
      if (Array.isArray(payload.onlineUsers)) {
        setOnlineUsers(payload.onlineUsers);
      }
      return;
    }
    if (ev.type === 'activity:new') {
      if (ev.data && typeof ev.data === 'object') {
        setLatestActivity(ev.data as ActivityFeedRecord);
      }
      return;
    }
    if (ev.type === 'demo:simulation_update') {
      if (ev.data && typeof ev.data === 'object') {
        setLiveDemoSnapshot(ev.data as DemoSnapshotPayload);
      }
      return;
    }
    if (ev.type === 'notification:new') {
      setUnreadNotifications((c) => c + 1);
    }
    if (
      [
        'case:updated',
        'task:updated',
        'evidence:uploaded',
        'evidence:custody_changed',
        'analysis:completed',
      ].includes(ev.type)
    ) {
      setRefreshSignal((s) => s + 1);
    }
  }, []);

  const { status: socketStatus, reconnect: reconnectSocket } = useForensicSocket(
    token,
    handleSocketEvent
  );

  const handleSelectCase = useCallback((id: number | null, label: string | null) => {
    setSelectedCaseId(id);
    setActiveCaseLabel(label);
  }, []);

  if (checkingSession || !bootstrap) {
    return (
      <div className="min-h-screen bg-[#080C14] text-slate-300 flex items-center justify-center text-xs font-mono">
        Initializing secure forensic session...
      </div>
    );
  }

  if (!user) {
    return (
      <LoginScreen
        bootstrap={bootstrap}
        onAuthenticated={(u, t) => {
          setUser(u);
          setToken(t);
          setActiveModule('overview');
        }}
        onRefreshBootstrap={loadBootstrap}
      />
    );
  }

  const openCaseById = (caseId: number) => {
    setSelectedCaseId(caseId);
    setActiveCaseLabel(null);
    setActiveModule('cases');
  };

  const openEvidenceInAnalyzer = (evidenceId: number) => {
    setPreselectedEvidenceId(evidenceId);
    setActiveModule('ai-analyzer');
  };

  const renderActiveModule = () => {
    switch (activeModule) {
      case 'overview':
        return (
          <DashboardView
            user={user}
            onlineUsers={onlineUsers}
            socketStatus={socketStatus}
            onReconnectSocket={reconnectSocket}
            latestActivity={latestActivity}
            liveDemoSnapshot={liveDemoSnapshot}
            refreshSignal={refreshSignal}
            onNavigate={setActiveModule}
            onOpenCase={openCaseById}
          />
        );
      case 'cases':
        return (
          <CasesView
            user={user}
            selectedCaseId={selectedCaseId}
            onSelectCase={handleSelectCase}
            onOpenEvidenceInAnalyzer={openEvidenceInAnalyzer}
            refreshSignal={refreshSignal}
          />
        );
      case 'crime-scene':
        return (
          <ForensicsWorkbench
            user={user}
            agencyName={agencyName}
            initialAnalysisType="CRIME_SCENE"
            preselectedEvidenceId={preselectedEvidenceId}
            refreshSignal={refreshSignal}
            onReportCreated={() => setRefreshSignal((s) => s + 1)}
            onSessionExpired={handleLogout}
          />
        );
      case 'ai-analyzer':
        return (
          <ForensicsWorkbench
            user={user}
            agencyName={agencyName}
            initialAnalysisType="IMAGE"
            preselectedEvidenceId={preselectedEvidenceId}
            refreshSignal={refreshSignal}
            onReportCreated={() => setRefreshSignal((s) => s + 1)}
            onSessionExpired={handleLogout}
          />
        );
      case 'image-forensics':
        return (
          <ForensicsWorkbench
            user={user}
            agencyName={agencyName}
            initialAnalysisType="IMAGE"
            preselectedEvidenceId={preselectedEvidenceId}
            refreshSignal={refreshSignal}
            onReportCreated={() => setRefreshSignal((s) => s + 1)}
            onSessionExpired={handleLogout}
          />
        );
      case 'video-forensics':
        return (
          <ForensicsWorkbench
            user={user}
            agencyName={agencyName}
            initialAnalysisType="VIDEO"
            preselectedEvidenceId={preselectedEvidenceId}
            refreshSignal={refreshSignal}
            onReportCreated={() => setRefreshSignal((s) => s + 1)}
            onSessionExpired={handleLogout}
          />
        );
      case 'audio-forensics':
        return (
          <ForensicsWorkbench
            user={user}
            agencyName={agencyName}
            initialAnalysisType="AUDIO"
            preselectedEvidenceId={preselectedEvidenceId}
            refreshSignal={refreshSignal}
            onReportCreated={() => setRefreshSignal((s) => s + 1)}
            onSessionExpired={handleLogout}
          />
        );
      case 'document-intelligence':
        return (
          <ForensicsWorkbench
            user={user}
            agencyName={agencyName}
            initialAnalysisType="DOCUMENT"
            preselectedEvidenceId={preselectedEvidenceId}
            refreshSignal={refreshSignal}
            onReportCreated={() => setRefreshSignal((s) => s + 1)}
            onSessionExpired={handleLogout}
          />
        );
      case 'evidence-vault':
        return (
          <EvidenceVaultView
            user={user}
            mode="vault"
            agencyName={agencyName}
            refreshSignal={refreshSignal}
            onOpenInAnalyzer={openEvidenceInAnalyzer}
          />
        );
      case 'chain-of-custody':
        return (
          <EvidenceVaultView
            user={user}
            mode="custody"
            agencyName={agencyName}
            refreshSignal={refreshSignal}
            onOpenInAnalyzer={openEvidenceInAnalyzer}
          />
        );
      default:
        return (
          <OperationsViews
            module={activeModule}
            user={user}
            agencyName={agencyName}
            onAgencyNameUpdated={setAgencyName}
            onNotificationsChanged={loadSessionMetadata}
            onOpenCase={openCaseById}
            refreshSignal={refreshSignal}
          />
        );
    }
  };

  return (
    <ShellLayout
      user={user}
      agencyName={agencyName}
      activeModule={activeModule}
      activeCaseLabel={activeCaseLabel}
      unreadNotifications={unreadNotifications}
      socketStatus={socketStatus}
      onReconnectSocket={reconnectSocket}
      onSelectModule={(mod) => {
        setActiveModule(mod);
        if (mod !== 'cases') {
          setSelectedCaseId(null);
          setActiveCaseLabel(null);
        }
      }}
      onOpenCaseFromSearch={openCaseById}
      onOpenEvidenceFromSearch={openEvidenceInAnalyzer}
      onLogout={handleLogout}
    >
      <ForensicErrorBoundary
        moduleName="Forensic Workspace"
        resetKey={`${activeModule}:${selectedCaseId ?? ''}:${preselectedEvidenceId ?? ''}`}
        onReset={() => setRefreshSignal((s) => s + 1)}
        onNavigateHome={() => setActiveModule('overview')}
      >
        {renderActiveModule()}
      </ForensicErrorBoundary>
    </ShellLayout>
  );
}
