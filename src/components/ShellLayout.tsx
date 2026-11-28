import { useState, useEffect, useRef, type ReactNode } from 'react';
import {
  Activity,
  Bell,
  Briefcase,
  Camera,
  CheckSquare,
  Clock,
  FileSearch,
  FileText,
  FolderLock,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu,
  Mic,
  ScanSearch,
  Search,
  Settings,
  ShieldAlert,
  UserCheck,
  Users,
  Video,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { canAccessModule } from '../shared/forensicsRules';
import type { ModuleId, SocketConnectionStatus, UserProfile } from '../shared/types';
import { BrandLogo } from './BrandLogo';

interface NavItem {
  id: ModuleId;
  label: string;
  group: 'Command' | 'Forensic Lab' | 'Custody & Records' | 'Operations';
  icon: typeof LayoutDashboard;
}

const ALL_NAV_ITEMS: NavItem[] = [
  { id: 'overview', label: 'Command Center', group: 'Command', icon: LayoutDashboard },
  { id: 'cases', label: 'Case Management', group: 'Command', icon: Briefcase },
  { id: 'crime-scene', label: 'Crime Scene Analysis', group: 'Command', icon: Camera },
  { id: 'ai-analyzer', label: 'AI Evidence Analyzer', group: 'Forensic Lab', icon: ScanSearch },
  { id: 'image-forensics', label: 'Image Forensics', group: 'Forensic Lab', icon: FileSearch },
  { id: 'video-forensics', label: 'Video Forensics', group: 'Forensic Lab', icon: Video },
  { id: 'audio-forensics', label: 'Audio Forensics', group: 'Forensic Lab', icon: Mic },
  { id: 'document-intelligence', label: 'Document Intelligence', group: 'Forensic Lab', icon: FileText },
  { id: 'evidence-vault', label: 'Evidence Vault', group: 'Custody & Records', icon: FolderLock },
  { id: 'chain-of-custody', label: 'Chain of Custody', group: 'Custody & Records', icon: Link2 },
  { id: 'timeline', label: 'Investigation Timeline', group: 'Custody & Records', icon: Clock },
  { id: 'suspects', label: 'Suspects & POIs', group: 'Custody & Records', icon: UserCheck },
  { id: 'employees', label: 'Employee Management', group: 'Operations', icon: Users },
  { id: 'tasks', label: 'Task Assignment', group: 'Operations', icon: CheckSquare },
  { id: 'reports', label: 'Reports & Docs', group: 'Operations', icon: FileText },
  { id: 'notifications', label: 'Notifications', group: 'Operations', icon: Bell },
  { id: 'audit-logs', label: 'Audit Logs', group: 'Operations', icon: ShieldAlert },
  { id: 'settings', label: 'Settings', group: 'Operations', icon: Settings },
];

interface SearchResults {
  cases: Array<{ id: number; caseNumber: string; title: string; status: string; priority: string }>;
  evidence: Array<{ id: number; evidenceCode: string; title: string; caseNumber: string; category: string }>;
  employees: Array<{ id: number; employeeId: string; name: string; roleLabel: string }>;
  reports: Array<{ id: number; reportNumber: string; title: string; caseNumber: string }>;
}

interface ShellLayoutProps {
  user: UserProfile;
  agencyName: string;
  activeModule: ModuleId;
  activeCaseLabel: string | null;
  unreadNotifications: number;
  socketStatus: SocketConnectionStatus;
  onReconnectSocket: () => void;
  onSelectModule: (mod: ModuleId) => void;
  onOpenCaseFromSearch: (caseId: number) => void;
  onOpenEvidenceFromSearch: (evidenceId: number) => void;
  onLogout: () => void;
  children: ReactNode;
}

export function ShellLayout({
  user,
  agencyName,
  activeModule,
  activeCaseLabel,
  unreadNotifications,
  socketStatus,
  onReconnectSocket,
  onSelectModule,
  onOpenCaseFromSearch,
  onOpenEvidenceFromSearch,
  onLogout,
  children,
}: ShellLayoutProps) {
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResults | null>(null);
  const [searching, setSearching] = useState(false);
  const searchContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handlePointerDown = (ev: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(ev.target as Node)
      ) {
        setSearchResults(null);
      }
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setSearchResults(null);
        setSearchQuery('');
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  const allowedItems = ALL_NAV_ITEMS.filter((item) => canAccessModule(user.role, item.id));
  const groups: Array<NavItem['group']> = [
    'Command',
    'Forensic Lab',
    'Custody & Records',
    'Operations',
  ];

  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) {
      setSearchResults(null);
      return;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await api.get<SearchResults>(`/api/search?q=${encodeURIComponent(q)}`);
        setSearchResults(res);
      } catch {
        setSearchResults(null);
      } finally {
        setSearching(false);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const currentModuleTitle =
    ALL_NAV_ITEMS.find((i) => i.id === activeModule)?.label || 'Command Center';

  const renderNavContent = () => (
    <div className="flex flex-col h-full">
      <div className="px-4 py-4 border-b border-[#1A2436] flex items-center gap-3">
        <BrandLogo size={32} />
        <div className="min-w-0">
          <div className="text-sm font-semibold text-white truncate">AI Evidence Analyzer</div>
          <div className="text-[11px] text-slate-400 truncate">{agencyName}</div>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-3.5" aria-label="Primary Navigation">
        {groups.map((group) => {
          const items = allowedItems.filter((i) => i.group === group);
          if (items.length === 0) return null;
          return (
            <div key={group} className="space-y-0.5">
              <div className="px-2.5 text-[11px] font-medium text-slate-500">{group}</div>
              {items.map((item) => {
                const Icon = item.icon;
                const isActive = activeModule === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      onSelectModule(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      isActive
                        ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                        : 'text-slate-300 hover:bg-[#151E2E] hover:text-white border border-transparent'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 truncate">
                      <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-cyan-400' : 'text-slate-400'}`} />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.id === 'notifications' && unreadNotifications > 0 && (
                      <span className="font-mono text-[11px] text-cyan-400 tabular-nums">
                        {unreadNotifications}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          );
        })}
      </nav>

      <div className="p-3 border-t border-[#1A2436] space-y-2">
        <div className="px-2.5 py-2 rounded-lg bg-[#121A2A] border border-[#1E2A3E]">
          <div className="text-xs font-medium text-white truncate">{user.name}</div>
          <div className="text-[11px] text-cyan-400 truncate">
            {user.roleLabel} · {user.employeeId}
          </div>
          <div className="text-[11px] text-slate-400 truncate">{user.departmentName}</div>
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-medium text-slate-300 hover:text-white hover:bg-[#182235] border border-[#1F2B3E] transition-colors"
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign Out
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#080C14] text-slate-100 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 bg-[#0B111C] border-r border-[#1A2436] sticky top-0 h-screen">
        {renderNavContent()}
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/70"
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative w-72 max-w-[85vw] bg-[#0B111C] border-r border-[#1A2436] h-full z-10">
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              aria-label="Close navigation menu"
              className="absolute top-3 right-3 p-2 text-slate-400 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
            {renderNavContent()}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="sticky top-0 z-30 bg-[#080C14]/95 backdrop-blur border-b border-[#1A2436] px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 rounded-lg bg-[#0F1623] border border-[#1F2B3E] text-slate-300"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="font-semibold text-white whitespace-nowrap truncate">
                {currentModuleTitle}
              </span>
              {activeCaseLabel && (
                <>
                  <span className="text-slate-600 hidden sm:inline">/</span>
                  <span className="text-xs font-mono text-cyan-400 hidden sm:inline truncate">
                    {activeCaseLabel}
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Global Search (Desktop/Tablet) */}
          <div ref={searchContainerRef} className="relative flex-1 max-w-md hidden sm:block">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Global forensic search"
              placeholder="Search Case ID, Evidence ID, Location, Report..."
              className="w-full bg-[#0F1623] border border-[#1F2B3E] rounded-lg pl-9 pr-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
            />
            {searchQuery.trim().length >= 2 && (searchResults !== null || searching) && (
              <div className="absolute left-0 right-0 mt-1.5 bg-[#0F1623] border border-[#243248] rounded-xl shadow-2xl p-3 z-50 max-h-96 overflow-y-auto space-y-3">
                {searching ? (
                  <div className="text-xs text-slate-400 py-2">Searching agency records...</div>
                ) : searchResults &&
                  searchResults.cases.length === 0 &&
                  searchResults.evidence.length === 0 &&
                  searchResults.employees.length === 0 &&
                  searchResults.reports.length === 0 ? (
                  <div className="text-xs text-slate-400 py-2">
                    No matching cases, evidence, or records found.
                  </div>
                ) : (
                  searchResults && (
                    <>
                      {searchResults.cases.length > 0 && (
                        <div>
                          <div className="text-[11px] font-medium text-slate-500 mb-1">Cases</div>
                          {searchResults.cases.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => {
                                onOpenCaseFromSearch(c.id);
                                setSearchQuery('');
                                setSearchResults(null);
                              }}
                              className="w-full text-left px-2.5 py-1.5 rounded-md hover:bg-[#172133] text-xs flex items-center justify-between gap-2"
                            >
                              <span className="truncate text-white">{c.title}</span>
                              <span className="font-mono text-[11px] text-cyan-400 shrink-0">
                                {c.caseNumber}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      {searchResults.evidence.length > 0 && (
                        <div>
                          <div className="text-[11px] font-medium text-slate-500 mb-1">
                            Evidence Vault
                          </div>
                          {searchResults.evidence.map((ev) => (
                            <button
                              key={ev.id}
                              type="button"
                              onClick={() => {
                                onOpenEvidenceFromSearch(ev.id);
                                setSearchQuery('');
                                setSearchResults(null);
                              }}
                              className="w-full text-left px-2.5 py-1.5 rounded-md hover:bg-[#172133] text-xs flex items-center justify-between gap-2"
                            >
                              <span className="truncate text-white">{ev.title}</span>
                              <span className="font-mono text-[11px] text-blue-400 shrink-0">
                                {ev.evidenceCode}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      {searchResults.reports.length > 0 && (
                        <div>
                          <div className="text-[11px] font-medium text-slate-500 mb-1">Reports</div>
                          {searchResults.reports.map((r) => (
                            <button
                              key={r.id}
                              type="button"
                              onClick={() => {
                                onSelectModule('reports');
                                setSearchQuery('');
                                setSearchResults(null);
                              }}
                              className="w-full text-left px-2.5 py-1.5 rounded-md hover:bg-[#172133] text-xs flex items-center justify-between gap-2"
                            >
                              <span className="truncate text-white">{r.title}</span>
                              <span className="font-mono text-[11px] text-slate-400 shrink-0">
                                {r.reportNumber}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      {searchResults.employees.length > 0 && (
                        <div>
                          <div className="text-[11px] font-medium text-slate-500 mb-1">
                            Employees
                          </div>
                          {searchResults.employees.map((emp) => (
                            <button
                              key={emp.id}
                              type="button"
                              onClick={() => {
                                onSelectModule('employees');
                                setSearchQuery('');
                                setSearchResults(null);
                              }}
                              className="w-full text-left px-2.5 py-1.5 rounded-md hover:bg-[#172133] text-xs flex items-center justify-between gap-2"
                            >
                              <span className="truncate text-white">{emp.name}</span>
                              <span className="text-[11px] text-slate-400 shrink-0">
                                {emp.roleLabel}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )
                )}
              </div>
            )}
          </div>

          {/* Right Actions */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={socketStatus !== 'connected' ? onReconnectSocket : undefined}
              title={
                socketStatus === 'connected'
                  ? 'WebSocket stream connected'
                  : 'WebSocket disconnected — click to reconnect'
              }
              className={`hidden md:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs whitespace-nowrap ${
                socketStatus === 'connected'
                  ? 'bg-[#0F1623] border-[#1F2B3E] text-slate-300 cursor-default'
                  : 'bg-amber-950/40 border-amber-700/60 text-amber-300 hover:bg-amber-900/40 cursor-pointer'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  socketStatus === 'connected'
                    ? 'bg-emerald-400'
                    : socketStatus === 'connecting' || socketStatus === 'reconnecting'
                    ? 'bg-amber-400'
                    : 'bg-red-400'
                }`}
                aria-hidden="true"
              />
              <span>
                {socketStatus === 'connected'
                  ? 'Live Stream'
                  : socketStatus === 'reconnecting'
                  ? 'Reconnecting'
                  : socketStatus === 'connecting'
                  ? 'Connecting'
                  : 'Reconnect'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setMobileSearchOpen((v) => !v)}
              aria-label="Toggle search"
              className="sm:hidden p-1.5 rounded-lg bg-[#0F1623] border border-[#1F2B3E] text-slate-300"
            >
              <Search className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => onSelectModule('notifications')}
              aria-label="Open notifications"
              className="relative px-2.5 py-1.5 rounded-lg bg-[#0F1623] border border-[#1F2B3E] hover:border-cyan-500/40 text-xs text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
            >
              <Bell className="w-3.5 h-3.5 text-cyan-400" />
              <span className="hidden sm:inline">Alerts</span>
              {unreadNotifications > 0 && (
                <span className="font-mono tabular-nums text-[11px] text-cyan-400">
                  ({unreadNotifications})
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => onSelectModule('timeline')}
              aria-label="Open timeline activity"
              className="hidden md:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0F1623] border border-[#1F2B3E] hover:border-cyan-500/40 text-xs text-slate-200 whitespace-nowrap"
            >
              <Activity className="w-3.5 h-3.5 text-blue-400" />
              <span>Timeline</span>
            </button>
          </div>
        </header>

        {mobileSearchOpen && (
          <div className="sm:hidden px-4 py-2 bg-[#0B111C] border-b border-[#1A2436]">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Case ID, Evidence ID, Location..."
              className="w-full bg-[#0F1623] border border-[#1F2B3E] rounded-lg px-3 py-1.5 text-xs text-white"
            />
          </div>
        )}

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-6 max-w-[1600px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
