import { useCallback, useEffect, useState, type DragEvent, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  Building2,
  Calendar,
  CheckCircle2,
  Download,
  Eye,
  FileUp,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  countActiveVaultFilters,
  EVIDENCE_STATUS_LABELS,
  formatBytes,
  formatDisplayDate,
  hasPermission,
  type EvidenceVaultFilters,
} from '../shared/forensicsRules';
import type {
  CaseRecord,
  ChainOfCustodyRecord,
  DepartmentRecord,
  EvidenceCategory,
  EvidenceRecord,
  EvidenceStatus,
  EvidenceTransferRecord,
  UserProfile,
} from '../shared/types';

const EVIDENCE_TYPE_OPTIONS: Array<{ value: EvidenceCategory; label: string }> = [
  { value: 'IMAGE', label: 'Image' },
  { value: 'VIDEO', label: 'Video' },
  { value: 'AUDIO', label: 'Audio' },
  { value: 'DOCUMENT', label: 'Document / PDF' },
  { value: 'DIGITAL_LOG', label: 'Digital Log' },
  { value: 'PHYSICAL_RECORD', label: 'Physical Record' },
];

const INITIAL_FILTERS: EvidenceVaultFilters = {
  search: '',
  categories: [],
  statuses: [],
  departmentIds: [],
  dateFrom: '',
  dateTo: '',
};

interface EvidenceVaultViewProps {
  user: UserProfile;
  mode: 'vault' | 'custody';
  agencyName: string;
  refreshSignal: number;
  onOpenInAnalyzer: (evidenceId: number) => void;
}

export function EvidenceVaultView({
  user,
  mode,
  refreshSignal,
  onOpenInAnalyzer,
}: EvidenceVaultViewProps) {
  const [evidence, setEvidence] = useState<EvidenceRecord[]>([]);
  const [cases, setCases] = useState<CaseRecord[]>([]);
  const [departments, setDepartments] = useState<DepartmentRecord[]>([]);
  const [custodyLogs, setCustodyLogs] = useState<ChainOfCustodyRecord[]>([]);
  const [transfers, setTransfers] = useState<EvidenceTransferRecord[]>([]);
  const [staff, setStaff] = useState<UserProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Advanced Filters
  const [filters, setFilters] = useState<EvidenceVaultFilters>(INITIAL_FILTERS);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  // Upload Drawer/Modal
  const [showUpload, setShowUpload] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [upCaseId, setUpCaseId] = useState('');
  const [upTitle, setUpTitle] = useState('');
  const [upCategory, setUpCategory] = useState<EvidenceCategory>('IMAGE');
  const [upLocation, setUpLocation] = useState('');
  const [upStorage, setUpStorage] = useState('Vault Sector A / Primary Encrypted Node');
  const [upDesc, setUpDesc] = useState('');
  const [uploading, setUploading] = useState(false);

  // Preview & Verify
  const [previewItem, setPreviewItem] = useState<{
    record: EvidenceRecord;
    blobUrl: string;
  } | null>(null);
  const [previewLoadingId, setPreviewLoadingId] = useState<number | null>(null);
  const [downloadLoadingId, setDownloadLoadingId] = useState<number | null>(null);
  const [verifyBanner, setVerifyBanner] = useState<{
    code: string;
    valid: boolean;
    hash: string;
    reason: string;
  } | null>(null);

  // Transfer Modal
  const [transferTarget, setTransferTarget] = useState<EvidenceRecord | null>(null);
  const [transferToUser, setTransferToUser] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [transferStorage, setTransferStorage] = useState('');
  const [transferring, setTransferring] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (filters.categories.length > 0) qs.set('category', filters.categories.join(','));
      if (filters.statuses.length > 0) qs.set('status', filters.statuses.join(','));
      if (filters.departmentIds.length > 0) qs.set('departmentId', filters.departmentIds.join(','));
      if (filters.dateFrom) qs.set('dateFrom', filters.dateFrom);
      if (filters.dateTo) qs.set('dateTo', filters.dateTo);
      if (filters.search.trim()) qs.set('search', filters.search.trim());

      const [evRows, caseRows, deptRows, custodyRes] = await Promise.all([
        api.get<EvidenceRecord[]>(`/api/evidence?${qs.toString()}`),
        api.get<CaseRecord[]>('/api/cases'),
        api.get<DepartmentRecord[]>('/api/departments'),
        api.get<{ logs: ChainOfCustodyRecord[]; transfers: EvidenceTransferRecord[] }>('/api/custody'),
      ]);
      setEvidence(evRows);
      setCases(caseRows);
      setDepartments(deptRows);
      setCustodyLogs(custodyRes.logs);
      setTransfers(custodyRes.transfers);
      if (caseRows.length > 0) {
        setUpCaseId((prev) => prev || String(caseRows[0].id));
      }
      if (hasPermission(user.role, 'evidence:transfer') || hasPermission(user.role, 'employees:view')) {
        try {
          const empRows = await api.get<UserProfile[]>('/api/staff/directory');
          setStaff(empRows.filter((e) => e.status === 'ACTIVE'));
        } catch {
          // ignore if role cannot view staff directory
        }
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load evidence vault');
    } finally {
      setLoading(false);
    }
  }, [filters, user.role]);

  useEffect(() => {
    loadData();
  }, [loadData, refreshSignal]);

  const activeFilterCount = countActiveVaultFilters(filters);

  const toggleCategoryFilter = (cat: EvidenceCategory) => {
    setFilters((prev) => ({
      ...prev,
      categories: prev.categories.includes(cat)
        ? prev.categories.filter((c) => c !== cat)
        : [...prev.categories, cat],
    }));
  };

  const toggleStatusFilter = (st: EvidenceStatus) => {
    setFilters((prev) => ({
      ...prev,
      statuses: prev.statuses.includes(st)
        ? prev.statuses.filter((s) => s !== st)
        : [...prev.statuses, st],
    }));
  };

  const toggleDepartmentFilter = (deptId: number) => {
    setFilters((prev) => ({
      ...prev,
      departmentIds: prev.departmentIds.includes(deptId)
        ? prev.departmentIds.filter((d) => d !== deptId)
        : [...prev.departmentIds, deptId],
    }));
  };

  const applyDatePreset = (days: number | null) => {
    if (days === null) {
      setFilters((prev) => ({ ...prev, dateFrom: '', dateTo: '' }));
      return;
    }
    const end = new Date();
    const start = new Date();
    start.setDate(end.getDate() - days);
    setFilters((prev) => ({
      ...prev,
      dateFrom: start.toISOString().slice(0, 10),
      dateTo: end.toISOString().slice(0, 10),
    }));
  };

  useEffect(() => {
    return () => {
      if (previewItem?.blobUrl) URL.revokeObjectURL(previewItem.blobUrl);
    };
  }, [previewItem]);

  const handleFileSelected = (file: File | undefined) => {
    if (!file) return;
    setUploadFile(file);
    if (!upTitle.trim()) {
      setUpTitle(file.name.replace(/\.[^.]+$/, ''));
    }
    if (file.type.startsWith('image/')) setUpCategory('IMAGE');
    else if (file.type.startsWith('video/')) setUpCategory('VIDEO');
    else if (file.type.startsWith('audio/')) setUpCategory('AUDIO');
    else setUpCategory('DOCUMENT');
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    handleFileSelected(e.dataTransfer.files?.[0]);
  };

  const handleUploadSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!uploadFile || !upCaseId || !upTitle.trim()) {
      setModalError('Select a case, evidence title, and file before sealing into the vault.');
      return;
    }
    setUploading(true);
    setModalError(null);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', uploadFile);
      fd.append('caseId', upCaseId);
      fd.append('title', upTitle.trim());
      fd.append('category', upCategory);
      fd.append('collectionLocation', upLocation.trim());
      fd.append('storageLocation', upStorage.trim());
      fd.append('description', upDesc.trim());

      const res = await api.upload<{ id: number; evidenceCode: string; sha256Hash: string }>(
        '/api/evidence',
        fd
      );
      setShowUpload(false);
      setUploadFile(null);
      setUpTitle('');
      setUpDesc('');
      setUpLocation('');
      setNotice(
        `Sealed ${res.evidenceCode} into private vault. SHA-256: ${res.sha256Hash.slice(0, 20)}...`
      );
      await loadData();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Evidence upload failed');
    } finally {
      setUploading(false);
    }
  };

  const handleVerifyIntegrity = async (ev: EvidenceRecord) => {
    try {
      const res = await api.post<{
        evidenceCode: string;
        actualHash: string;
        integrityValid: boolean;
        reason: string;
      }>(`/api/evidence/${ev.id}/verify`);
      setVerifyBanner({
        code: res.evidenceCode,
        valid: res.integrityValid,
        hash: res.actualHash,
        reason: res.reason,
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Integrity verification failed');
    }
  };

  const handleOpenPreview = async (ev: EvidenceRecord) => {
    if (previewLoadingId === ev.id) return;
    setPreviewLoadingId(ev.id);
    setError(null);
    try {
      const url = await api.fetchBlobUrl(`/api/evidence/${ev.id}/file`);
      setPreviewItem({ record: ev, blobUrl: url });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to preview protected file');
    } finally {
      setPreviewLoadingId(null);
    }
  };

  const handleAuthorizedDownload = async (ev: EvidenceRecord) => {
    if (downloadLoadingId === ev.id) return;
    setDownloadLoadingId(ev.id);
    setError(null);
    try {
      const url = await api.fetchBlobUrl(`/api/evidence/${ev.id}/file?download=1`);
      const a = document.createElement('a');
      a.href = url;
      a.download = ev.latestFile?.originalFilename || `${ev.evidenceCode}.bin`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authorized download failed');
    } finally {
      setDownloadLoadingId(null);
    }
  };

  const handleStatusChange = async (ev: EvidenceRecord, nextStatus: EvidenceStatus) => {
    try {
      await api.patch(`/api/evidence/${ev.id}/status`, {
        status: nextStatus,
        reason: `Status updated by ${user.name}`,
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status update rejected');
    }
  };

  const handleFlagMissingDocs = async (ev: EvidenceRecord) => {
    try {
      const flag = ev.documentationComplete
        ? 'Flagged for missing collection signature or scene scale photo'
        : null;
      await api.patch(`/api/evidence/${ev.id}/status`, {
        documentationComplete: !ev.documentationComplete,
        missingDocFlag: flag,
        reason: flag || 'Documentation deficiency resolved',
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update documentation flag');
    }
  };

  const handleTransferSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!transferTarget || !transferToUser || !transferReason.trim() || transferring) return;
    setTransferring(true);
    setModalError(null);
    try {
      await api.post(`/api/evidence/${transferTarget.id}/transfer`, {
        toUserId: Number(transferToUser),
        reason: transferReason.trim(),
        storageLocation: transferStorage.trim() || undefined,
      });
      setNotice(`Custody transferred for ${transferTarget.evidenceCode}.`);
      setTransferTarget(null);
      setTransferToUser('');
      setTransferReason('');
      setTransferStorage('');
      await loadData();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Custody transfer failed');
    } finally {
      setTransferring(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-white">
            {mode === 'custody' ? 'Chain of Custody Ledger' : 'Secure Digital Evidence Vault'}
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            {mode === 'custody'
              ? 'Immutable transfer log, custody states, and SHA-256 verification history'
              : 'Private evidence storage with SHA-256 cryptographic sealing and read-only preservation'}
          </p>
        </div>
        {hasPermission(user.role, 'evidence:upload') && (
          <button
            type="button"
            onClick={() => {
              setModalError(null);
              setShowUpload(true);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-medium text-white whitespace-nowrap self-start"
          >
            <FileUp className="w-4 h-4" />
            Upload & Seal Evidence
          </button>
        )}
      </div>

      {error && (
        <div className="bg-red-950/50 border border-red-800/70 text-red-200 text-xs px-4 py-3 rounded-lg flex items-center justify-between gap-3">
          <span>{error}</span>
          <button
            type="button"
            onClick={loadData}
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
      {verifyBanner && (
        <div
          className={`border rounded-xl p-4 text-xs flex items-start justify-between gap-4 ${
            verifyBanner.valid
              ? 'bg-emerald-950/30 border-emerald-700/60 text-emerald-200'
              : 'bg-red-950/40 border-red-700/70 text-red-200'
          }`}
        >
          <div className="space-y-1">
            <div className="font-semibold flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4" />
              {verifyBanner.code}: {verifyBanner.reason}
            </div>
            <div className="font-mono text-[11px] break-all opacity-90">
              SHA-256: {verifyBanner.hash}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setVerifyBanner(null)}
            className="text-slate-300 hover:text-white"
          >
            Close
          </button>
        </div>
      )}

      {mode === 'vault' ? (
        <div className="space-y-4">
          {/* Mobile Filter Toggle + Search Bar */}
          <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-3.5">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                aria-label="Search evidence vault"
                value={filters.search}
                onChange={(e) => setFilters((prev) => ({ ...prev, search: e.target.value }))}
                placeholder="Search EVD code, title, case, location, department..."
                className="w-full bg-[#151E2E] border border-[#243249] rounded-lg pl-8 pr-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500"
              />
            </div>
            <div className="flex items-center justify-between sm:justify-end gap-2">
              <span className="text-[11px] font-mono text-slate-400">
                {evidence.length} {evidence.length === 1 ? 'record' : 'records'}
              </span>
              <button
                type="button"
                onClick={() => setMobileFiltersOpen((v) => !v)}
                aria-expanded={mobileFiltersOpen}
                className="lg:hidden inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#151E2E] border border-[#243249] text-xs text-slate-200 hover:border-cyan-500/60"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" />
                Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
              </button>
              {activeFilterCount > 0 && (
                <button
                  type="button"
                  onClick={() => setFilters(INITIAL_FILTERS)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#151E2E] border border-[#243249] text-[11px] text-cyan-300 hover:bg-[#1B263B]"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset ({activeFilterCount})
                </button>
              )}
            </div>
          </div>

          <div className="flex flex-col lg:flex-row gap-3.5 items-start">
            {/* Advanced Filter Sidebar */}
            <aside
              aria-label="Advanced Evidence Vault Filters"
              className={`${
                mobileFiltersOpen ? 'block' : 'hidden'
              } lg:block w-full lg:w-56 shrink-0 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-3.5 space-y-4 text-xs`}
            >
              <div className="flex items-center justify-between border-b border-[#1A2436] pb-3">
                <div className="flex items-center gap-2 font-semibold text-white">
                  <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Filter Sidebar</span>
                </div>
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setFilters(INITIAL_FILTERS)}
                    className="text-[11px] text-cyan-400 hover:text-cyan-300 font-medium"
                  >
                    Clear all
                  </button>
                )}
              </div>

              {/* 1. Evidence Type */}
              <fieldset className="space-y-2">
                <legend className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Evidence Type
                </legend>
                <div className="space-y-1.5 pt-0.5">
                  {EVIDENCE_TYPE_OPTIONS.map((opt) => {
                    const checked = filters.categories.includes(opt.value);
                    return (
                      <label
                        key={opt.value}
                        className="flex items-center gap-2.5 py-1 px-2 rounded-lg hover:bg-[#151E2E] cursor-pointer text-slate-200"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleCategoryFilter(opt.value)}
                          className="rounded border-[#2A3A54] bg-[#151E2E] text-cyan-500 focus:ring-cyan-500"
                        />
                        <span>{opt.label}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              {/* 2. Collection Date Range */}
              <div className="space-y-2.5 border-t border-[#1A2436] pt-4">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-cyan-400" />
                    Collection Date Range
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() => applyDatePreset(null)}
                    className={`px-2 py-1 rounded border text-[11px] ${
                      !filters.dateFrom && !filters.dateTo
                        ? 'bg-cyan-600/20 border-cyan-500/50 text-cyan-300'
                        : 'bg-[#151E2E] border-[#243249] text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    All Dates
                  </button>
                  <button
                    type="button"
                    onClick={() => applyDatePreset(7)}
                    className="px-2 py-1 rounded border bg-[#151E2E] border-[#243249] text-[11px] text-slate-300 hover:border-cyan-500/50"
                  >
                    7 Days
                  </button>
                  <button
                    type="button"
                    onClick={() => applyDatePreset(30)}
                    className="px-2 py-1 rounded border bg-[#151E2E] border-[#243249] text-[11px] text-slate-300 hover:border-cyan-500/50"
                  >
                    30 Days
                  </button>
                </div>
                <div className="space-y-2">
                  <div>
                    <label htmlFor="vault-date-from" className="block text-[11px] text-slate-400 mb-1">
                      From Date
                    </label>
                    <input
                      id="vault-date-from"
                      type="date"
                      value={filters.dateFrom}
                      onChange={(e) =>
                        setFilters((prev) => ({ ...prev, dateFrom: e.target.value }))
                      }
                      className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500"
                    />
                  </div>
                  <div>
                    <label htmlFor="vault-date-to" className="block text-[11px] text-slate-400 mb-1">
                      To Date
                    </label>
                    <input
                      id="vault-date-to"
                      type="date"
                      value={filters.dateTo}
                      onChange={(e) =>
                        setFilters((prev) => ({ ...prev, dateTo: e.target.value }))
                      }
                      className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-500"
                    />
                  </div>
                </div>
              </div>

              {/* 3. Collection Department */}
              <fieldset className="space-y-2 border-t border-[#1A2436] pt-4">
                <legend className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                  <Building2 className="w-3.5 h-3.5 text-cyan-400" />
                  Collection Department
                </legend>
                <div className="space-y-1.5 pt-0.5 max-h-48 overflow-y-auto pr-1">
                  {departments.length === 0 ? (
                    <div className="text-[11px] text-slate-500">Loading departments...</div>
                  ) : (
                    departments.map((dept) => {
                      const checked = filters.departmentIds.includes(dept.id);
                      return (
                        <label
                          key={dept.id}
                          className="flex items-start gap-2.5 py-1 px-2 rounded-lg hover:bg-[#151E2E] cursor-pointer text-slate-200"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleDepartmentFilter(dept.id)}
                            className="mt-0.5 rounded border-[#2A3A54] bg-[#151E2E] text-cyan-500 focus:ring-cyan-500"
                          />
                          <span className="leading-snug">{dept.name}</span>
                        </label>
                      );
                    })
                  )}
                </div>
              </fieldset>

              {/* 4. Chain-of-Custody Status */}
              <fieldset className="space-y-2 border-t border-[#1A2436] pt-4">
                <legend className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Chain-of-Custody Status
                </legend>
                <div className="space-y-1.5 pt-0.5">
                  {(Object.entries(EVIDENCE_STATUS_LABELS) as Array<[EvidenceStatus, string]>).map(
                    ([statusKey, label]) => {
                      const checked = filters.statuses.includes(statusKey);
                      return (
                        <label
                          key={statusKey}
                          className="flex items-center gap-2.5 py-1 px-2 rounded-lg hover:bg-[#151E2E] cursor-pointer text-slate-200"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleStatusFilter(statusKey)}
                            className="rounded border-[#2A3A54] bg-[#151E2E] text-cyan-500 focus:ring-cyan-500"
                          />
                          <span>{label}</span>
                        </label>
                      );
                    }
                  )}
                </div>
              </fieldset>
            </aside>

            {/* Right: Evidence Vault Table */}
            <div className="w-full flex-1 min-w-0 space-y-3">
              {activeFilterCount > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-[11px] bg-[#0F1623] border border-[#1F2B3E] rounded-xl px-3.5 py-2.5">
                  <span className="text-slate-400 font-medium">Active Filters:</span>
                  {filters.categories.map((cat) => (
                    <button
                      key={`cat-${cat}`}
                      type="button"
                      onClick={() => toggleCategoryFilter(cat)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-950/50 border border-cyan-700/50 text-cyan-300"
                    >
                      <span>Type: {cat}</span>
                      <X className="w-3 h-3" />
                    </button>
                  ))}
                  {filters.departmentIds.map((deptId) => {
                    const dept = departments.find((d) => d.id === deptId);
                    return (
                      <button
                        key={`dept-${deptId}`}
                        type="button"
                        onClick={() => toggleDepartmentFilter(deptId)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-950/50 border border-cyan-700/50 text-cyan-300"
                      >
                        <span>Dept: {dept?.name || deptId}</span>
                        <X className="w-3 h-3" />
                      </button>
                    );
                  })}
                  {filters.statuses.map((st) => (
                    <button
                      key={`st-${st}`}
                      type="button"
                      onClick={() => toggleStatusFilter(st)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-950/50 border border-cyan-700/50 text-cyan-300"
                    >
                      <span>Status: {EVIDENCE_STATUS_LABELS[st]}</span>
                      <X className="w-3 h-3" />
                    </button>
                  ))}
                  {(filters.dateFrom || filters.dateTo) && (
                    <button
                      type="button"
                      onClick={() => applyDatePreset(null)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-950/50 border border-cyan-700/50 text-cyan-300"
                    >
                      <span>
                        Dates: {filters.dateFrom || '...'} to {filters.dateTo || '...'}
                      </span>
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>
              )}

              <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl overflow-hidden">
                {loading ? (
                  <div className="p-6 text-xs text-slate-400">Loading private evidence vault...</div>
                ) : evidence.length === 0 ? (
                  <div className="p-8 text-center space-y-2 text-xs text-slate-400">
                    <div>
                      {activeFilterCount > 0
                        ? 'No evidence records match your active filters.'
                        : 'No evidence records found. Upload evidence to seal it with SHA-256 verification.'}
                    </div>
                    {activeFilterCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setFilters(INITIAL_FILTERS)}
                        className="px-3 py-1.5 rounded-lg bg-[#151E2E] border border-[#243249] text-cyan-300 hover:bg-[#1B263B]"
                      >
                        Reset Vault Filters
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-[#1A2436] bg-[#0B111C] text-slate-400">
                          <th className="py-2.5 px-2.5 font-medium whitespace-nowrap">Evidence & Hash</th>
                          <th className="py-2.5 px-2.5 font-medium">Title & File</th>
                          <th className="py-2.5 px-2.5 font-medium">Case, Dept & Custodian</th>
                          <th className="py-2.5 px-2.5 font-medium">Status</th>
                          <th className="py-2.5 px-2.5 font-medium text-right whitespace-nowrap">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#172133]">
                        {evidence.map((ev) => (
                          <tr key={ev.id} className="hover:bg-[#141D2E] transition-colors">
                            <td className="py-2.5 px-2.5 font-mono whitespace-nowrap align-top">
                              <div className="text-cyan-400">{ev.evidenceCode}</div>
                              <div className="text-[10px] text-slate-400 mt-0.5">
                                {(ev.collectionTimestamp || ev.createdAt).slice(0, 10)}
                              </div>
                              <div className="text-[10px] text-slate-500 mt-0.5">
                                {ev.latestFile ? `${ev.latestFile.sha256Hash.slice(0, 10)}...` : '—'}
                              </div>
                            </td>
                            <td className="py-2.5 px-2.5 align-top max-w-[205px]">
                              <div className="font-medium text-white flex flex-wrap items-center gap-1 leading-snug">
                                <span className="break-words">{ev.title}</span>
                                {!ev.documentationComplete && (
                                  <span
                                    title={ev.missingDocFlag || 'Documentation incomplete'}
                                    className="text-amber-400 inline-flex items-center gap-0.5 text-[10px] whitespace-nowrap"
                                  >
                                    <AlertCircle className="w-3 h-3" />
                                    Incomplete
                                  </span>
                                )}
                              </div>
                              <div
                                title={`${ev.category} · ${ev.latestFile?.originalFilename || 'No file'} (${formatBytes(ev.latestFile?.fileSize || 0)})`}
                                className="text-[11px] text-slate-400 mt-0.5 truncate"
                              >
                                {ev.category} · {ev.latestFile?.originalFilename || 'No file'} (
                                {formatBytes(ev.latestFile?.fileSize || 0)})
                              </div>
                            </td>
                            <td className="py-2.5 px-2.5 align-top max-w-[145px]">
                              <div className="font-mono text-slate-200 truncate">{ev.caseNumber}</div>
                              <div
                                title={ev.collectionDepartmentName || 'Unassigned Dept'}
                                className="text-[11px] text-slate-400 truncate"
                              >
                                {ev.collectionDepartmentName || 'Unassigned Dept'}
                              </div>
                              <div
                                title={`Custodian: ${ev.currentCustodianName}`}
                                className="text-[11px] text-slate-500 truncate"
                              >
                                {ev.currentCustodianName}
                              </div>
                            </td>
                            <td className="py-2.5 px-2.5 whitespace-nowrap align-top">
                              <select
                                aria-label={`Status for ${ev.evidenceCode}`}
                                value={ev.status}
                                onChange={(e) => handleStatusChange(ev, e.target.value as EvidenceStatus)}
                                className="bg-[#151E2E] border border-[#243249] rounded px-1.5 py-1 text-[11px] text-slate-100 max-w-[116px]"
                              >
                                {Object.entries(EVIDENCE_STATUS_LABELS).map(([k, label]) => (
                                  <option key={k} value={k}>
                                    {label}
                                  </option>
                                ))}
                              </select>
                            </td>
                            <td className="py-2.5 px-2.5 text-right whitespace-nowrap align-top">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={previewLoadingId === ev.id}
                                  onClick={() => handleOpenPreview(ev)}
                                  title="Preview file"
                                  aria-label={`Preview ${ev.evidenceCode}`}
                                  className="p-1 rounded bg-[#151E2E] hover:bg-[#1E2B42] disabled:opacity-50 text-slate-200"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleVerifyIntegrity(ev)}
                                  title="Verify SHA-256 Integrity"
                                  aria-label={`Verify integrity of ${ev.evidenceCode}`}
                                  className="p-1 rounded bg-[#151E2E] hover:bg-emerald-900/40 text-emerald-400"
                                >
                                  <ShieldCheck className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={downloadLoadingId === ev.id}
                                  onClick={() => handleAuthorizedDownload(ev)}
                                  title="Authorized Download"
                                  aria-label={`Download ${ev.evidenceCode}`}
                                  className="p-1 rounded bg-[#151E2E] hover:bg-[#1E2B42] disabled:opacity-50 text-slate-200"
                                >
                                  <Download className="w-3.5 h-3.5" />
                                </button>
                                {hasPermission(user.role, 'evidence:transfer') && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setModalError(null);
                                      setTransferTarget(ev);
                                      setTransferStorage(ev.storageLocation);
                                    }}
                                    title="Transfer Custody"
                                    aria-label={`Transfer custody of ${ev.evidenceCode}`}
                                    className="p-1 rounded bg-[#151E2E] hover:bg-[#1E2B42] text-cyan-400"
                                  >
                                    <ArrowRightLeft className="w-3.5 h-3.5" />
                                  </button>
                                )}
                                {user.role === 'EVIDENCE_MANAGER' && (
                                  <button
                                    type="button"
                                    onClick={() => handleFlagMissingDocs(ev)}
                                    title={
                                      ev.documentationComplete
                                        ? 'Flag incomplete documentation'
                                        : 'Clear incomplete documentation flag'
                                    }
                                    aria-label={
                                      ev.documentationComplete
                                        ? `Flag incomplete documentation for ${ev.evidenceCode}`
                                        : `Clear documentation flag for ${ev.evidenceCode}`
                                    }
                                    className="px-1.5 py-1 rounded bg-[#151E2E] hover:bg-[#1E2B42] text-[11px] text-amber-300"
                                  >
                                    {ev.documentationComplete ? 'Flag' : 'Clear'}
                                  </button>
                                )}
                                {hasPermission(user.role, 'analysis:run') && (
                                  <button
                                    type="button"
                                    onClick={() => onOpenInAnalyzer(ev.id)}
                                    className="px-2 py-1 rounded bg-cyan-600/20 border border-cyan-500/40 text-cyan-300 hover:bg-cyan-600/30 text-[11px]"
                                  >
                                    Analyze
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* CHAIN OF CUSTODY MODE */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-8 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-4">
            <h2 className="text-sm font-semibold text-white">Immutable Custody Timeline</h2>
            {loading && custodyLogs.length === 0 ? (
              <p className="text-xs text-slate-400">Loading chain of custody ledger...</p>
            ) : custodyLogs.length === 0 ? (
              <p className="text-xs text-slate-500">No custody events logged yet.</p>
            ) : (
              <div className="space-y-2.5">
                {custodyLogs.map((log) => (
                  <div
                    key={log.id}
                    className="p-3.5 rounded-lg bg-[#131C2D] border border-[#1F2B3E] text-xs space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-cyan-400 font-medium">
                        {log.evidenceCode} · {log.actionPerformed}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">
                        {formatDisplayDate(log.timestamp)}
                      </span>
                    </div>
                    <div className="text-slate-200">
                      {log.previousState ? `${log.previousState} -> ` : ''}
                      <strong>{log.newState}</strong>
                    </div>
                    <div className="text-slate-400">
                      Actor: {log.actorName} ({log.actorEmployeeId}) · Reason: {log.reason}
                    </div>
                    {log.integrityHash && (
                      <div className="flex items-center gap-1.5 text-[11px] font-mono text-emerald-400 pt-0.5">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>SHA-256: {log.integrityHash.slice(0, 32)}...</span>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-4 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-3 self-start">
            <h2 className="text-sm font-semibold text-white">Recent Custody Transfers</h2>
            {loading && transfers.length === 0 ? (
              <p className="text-xs text-slate-400">Loading custody transfers...</p>
            ) : transfers.length === 0 ? (
              <p className="text-xs text-slate-500">No custody transfers recorded yet.</p>
            ) : (
              <div className="space-y-2.5">
                {transfers.map((t) => (
                  <div key={t.id} className="p-3 rounded-lg bg-[#131C2D] border border-[#1F2B3E] text-xs">
                    <div className="font-mono text-cyan-400">{t.evidenceCode}</div>
                    <div className="text-white mt-0.5">
                      {t.fromUserName} → {t.toUserName}
                    </div>
                    <div className="text-slate-400 mt-1">{t.reason}</div>
                    <div className="text-[11px] text-slate-500 font-mono mt-1">
                      {formatDisplayDate(t.requestedAt)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Upload Evidence Modal */}
      {showUpload && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="bg-[#0F1623] border border-[#243248] rounded-xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">Upload & Seal Digital Evidence</h2>
              <button
                type="button"
                aria-label="Close upload modal"
                onClick={() => setShowUpload(false)}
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
            <form onSubmit={handleUploadSubmit} className="space-y-3.5 text-xs">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={handleDrop}
                className={`border-2 border-dashed rounded-xl p-5 text-center transition-colors ${
                  dragOver
                    ? 'border-cyan-400 bg-cyan-950/20'
                    : 'border-[#283852] bg-[#131C2C]'
                }`}
              >
                <FileUp className="w-6 h-6 text-cyan-400 mx-auto mb-2" />
                <p className="text-slate-200 font-medium">
                  {uploadFile
                    ? `${uploadFile.name} (${formatBytes(uploadFile.size)})`
                    : 'Drag & drop evidence file here, or choose from disk'}
                </p>
                <p className="text-[11px] text-slate-400 mt-1">
                  Supports JPG, PNG, MP4, WebM, MP3, WAV, PDF, TXT/CSV up to 50 MB
                </p>
                <label className="inline-block mt-3 px-3 py-1.5 rounded-lg bg-[#1A263A] hover:bg-[#23324C] text-cyan-300 cursor-pointer">
                  Browse File
                  <input
                    type="file"
                    className="sr-only"
                    onChange={(e) => handleFileSelected(e.target.files?.[0])}
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 mb-1" htmlFor="ev-case">
                    Target Investigation Case
                  </label>
                  <select
                    id="ev-case"
                    required
                    value={upCaseId}
                    onChange={(e) => setUpCaseId(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  >
                    {cases.length === 0 ? (
                      <option value="">No accessible cases available</option>
                    ) : (
                      cases.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.caseNumber} — {c.title}
                        </option>
                      ))
                    )}
                  </select>
                </div>
                <div>
                  <label className="block text-slate-300 mb-1" htmlFor="ev-cat">
                    Evidence Category
                  </label>
                  <select
                    id="ev-cat"
                    value={upCategory}
                    onChange={(e) => setUpCategory(e.target.value as EvidenceCategory)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  >
                    <option value="IMAGE">Image</option>
                    <option value="VIDEO">Video</option>
                    <option value="AUDIO">Audio</option>
                    <option value="DOCUMENT">Document / PDF</option>
                    <option value="DIGITAL_LOG">Digital Log</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-slate-300 mb-1" htmlFor="ev-title">
                  Evidence Title
                </label>
                <input
                  id="ev-title"
                  type="text"
                  required
                  value={upTitle}
                  onChange={(e) => setUpTitle(e.target.value)}
                  placeholder="e.g. Rear Alley Camera Still 02:14"
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 mb-1" htmlFor="ev-loc">
                    Collection Location
                  </label>
                  <input
                    id="ev-loc"
                    type="text"
                    required
                    value={upLocation}
                    onChange={(e) => setUpLocation(e.target.value)}
                    placeholder="Where collected or exported"
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-300 mb-1" htmlFor="ev-store">
                    Vault Storage Location
                  </label>
                  <input
                    id="ev-store"
                    type="text"
                    value={upStorage}
                    onChange={(e) => setUpStorage(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-300 mb-1" htmlFor="ev-desc">
                  Collection Notes & Context
                </label>
                <textarea
                  id="ev-desc"
                  rows={2}
                  required
                  value={upDesc}
                  onChange={(e) => setUpDesc(e.target.value)}
                  placeholder="Condition at collection, device source, chain notes..."
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowUpload(false)}
                  className="px-4 py-2 rounded-lg bg-[#151E2E] text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={uploading || !uploadFile}
                  className="px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-medium"
                >
                  {uploading ? 'Hashing & Sealing...' : 'Seal in Vault'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Custody Transfer Modal */}
      {transferTarget && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="bg-[#0F1623] border border-[#243248] rounded-xl max-w-md w-full p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">
                Transfer Custody · {transferTarget.evidenceCode}
              </h2>
              <button
                type="button"
                aria-label="Close transfer modal"
                onClick={() => setTransferTarget(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {modalError && (
              <div className="bg-red-950/60 border border-red-800/80 text-red-200 text-xs px-3 py-2 rounded-lg">
                {modalError}
              </div>
            )}
            <form onSubmit={handleTransferSubmit} className="space-y-3">
              <div>
                <label className="block text-slate-300 mb-1">Receiving Employee</label>
                <select
                  required
                  value={transferToUser}
                  onChange={(e) => setTransferToUser(e.target.value)}
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                >
                  <option value="">Select Custodian...</option>
                  {staff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.roleLabel} · {s.employeeId})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-slate-300 mb-1">Transfer Reason (Logged)</label>
                <input
                  type="text"
                  required
                  value={transferReason}
                  onChange={(e) => setTransferReason(e.target.value)}
                  placeholder="e.g. Assigned for digital image comparison"
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-slate-300 mb-1">Updated Storage Location</label>
                <input
                  type="text"
                  value={transferStorage}
                  onChange={(e) => setTransferStorage(e.target.value)}
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setTransferTarget(null)}
                  className="px-4 py-2 rounded-lg bg-[#151E2E] text-slate-300"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={transferring}
                  className="px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-medium"
                >
                  {transferring ? 'Transferring...' : 'Confirm Transfer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Protected Evidence Preview Modal */}
      {previewItem && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="bg-[#0F1623] border border-[#243248] rounded-xl max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#1A2436] flex items-center justify-between text-xs">
              <div>
                <span className="font-mono text-cyan-400 mr-2">
                  {previewItem.record.evidenceCode}
                </span>
                <span className="font-semibold text-white">{previewItem.record.title}</span>
              </div>
              <button
                type="button"
                aria-label="Close evidence preview"
                onClick={() => {
                  URL.revokeObjectURL(previewItem.blobUrl);
                  setPreviewItem(null);
                }}
                className="p-1 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 overflow-auto flex-1 flex items-center justify-center bg-[#080C14]">
              {previewItem.record.latestFile?.mimeType.startsWith('image/') ? (
                <img
                  src={previewItem.blobUrl}
                  alt={previewItem.record.title}
                  referrerPolicy="no-referrer"
                  className="max-h-[70vh] object-contain rounded border border-[#1F2B3E]"
                />
              ) : previewItem.record.latestFile?.mimeType.startsWith('video/') ? (
                <video src={previewItem.blobUrl} controls className="max-h-[70vh] w-full rounded" />
              ) : previewItem.record.latestFile?.mimeType.startsWith('audio/') ? (
                <audio src={previewItem.blobUrl} controls className="w-full max-w-md" />
              ) : (
                <iframe
                  src={previewItem.blobUrl}
                  title={previewItem.record.title}
                  className="w-full h-[65vh] rounded border border-[#1F2B3E] bg-white"
                />
              )}
            </div>
            <div className="px-5 py-3 border-t border-[#1A2436] text-[11px] font-mono text-slate-400 flex items-center justify-between">
              <span>SHA-256: {previewItem.record.latestFile?.sha256Hash}</span>
              <span>Read-Only Original Preservation Active</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
