import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Briefcase,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileDown,
  FileText,
  FolderOpen,
  GitCompare,
  Globe,
  Loader2,
  Play,
  RefreshCw,
  ScanSearch,
  ShieldAlert,
  UserCheck,
} from 'lucide-react';
import { api } from '../lib/api';
import { exportForensicReportPdf } from '../lib/pdfReport';
import {
  hasPermission,
  isAuthExpiredError,
  normalizeAnalysisResult,
} from '../shared/forensicsRules';
import type {
  AnalysisResultRecord,
  AnalysisType,
  AnalystReviewStatus,
  CaseRecord,
  EvidenceRecord,
  GroundingSource,
  UserProfile,
} from '../shared/types';

interface ForensicsWorkbenchProps {
  user: UserProfile;
  agencyName: string;
  initialAnalysisType?: AnalysisType;
  preselectedEvidenceId?: number | null;
  refreshSignal: number;
  onReportCreated: () => void;
  onSessionExpired?: () => void;
}

const PROCESSING_STAGES = [
  'Validating investigation case & evidence permissions',
  'Retrieving vaulted evidence file & verifying SHA-256 digest',
  'Executing Gemini multimodal forensic analysis',
  'Structuring findings & persisting examination record',
];

function formatSafeTimestamp(value?: string | null): string {
  if (!value) return 'Timestamp unavailable';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString();
}

export function ForensicsWorkbench({
  user,
  agencyName,
  initialAnalysisType = 'IMAGE',
  preselectedEvidenceId,
  refreshSignal,
  onReportCreated,
  onSessionExpired,
}: ForensicsWorkbenchProps) {
  const [casesList, setCasesList] = useState<CaseRecord[]>([]);
  const [evidenceList, setEvidenceList] = useState<EvidenceRecord[]>([]);
  const [results, setResults] = useState<AnalysisResultRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const [selectedCaseIdFilter, setSelectedCaseIdFilter] = useState<string>('ALL');
  const [selectedEvidenceId, setSelectedEvidenceId] = useState<string>('');
  const [compareEvidenceId, setCompareEvidenceId] = useState<string>('');
  const [analysisType, setAnalysisType] = useState<AnalysisType>(initialAnalysisType);
  const [instructions, setInstructions] = useState('');
  const [enableSearchGrounding, setEnableSearchGrounding] = useState(true);

  const [activeResult, setActiveResult] = useState<AnalysisResultRecord | null>(null);
  const [primaryPreviewUrl, setPrimaryPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewRetryTick, setPreviewRetryTick] = useState(0);
  const [comparePreviewUrl, setComparePreviewUrl] = useState<string | null>(null);

  const [running, setRunning] = useState(false);
  const [progressStageIdx, setProgressStageIdx] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [errorSource, setErrorSource] = useState<'load' | 'analysis' | 'other' | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // Live Google Search Grounding (OSINT Lookup)
  const [searchQuery, setSearchQuery] = useState('');
  const [searchRunning, setSearchRunning] = useState(false);
  const [searchResult, setSearchResult] = useState<{
    modelUsed: string;
    summary: string;
    sources: GroundingSource[];
    searchQueries: string[];
  } | null>(null);

  // Analyst Review State
  const [reviewNotes, setReviewNotes] = useState('');
  const [reviewSaving, setReviewSaving] = useState(false);

  // Refs to prevent hook dependency loops and duplicate concurrent submissions
  const selectedEvidenceIdRef = useRef<string>('');
  const activeResultIdRef = useRef<number | null>(null);
  const runInFlightRef = useRef<boolean>(false);

  useEffect(() => {
    selectedEvidenceIdRef.current = selectedEvidenceId;
  }, [selectedEvidenceId]);

  useEffect(() => {
    activeResultIdRef.current = activeResult?.id ?? null;
  }, [activeResult]);

  useEffect(() => {
    setAnalysisType(initialAnalysisType);
  }, [initialAnalysisType]);

  const handlePossibleAuthError = useCallback((err: unknown): boolean => {
    if (isAuthExpiredError(err)) {
      setSessionExpired(true);
      setError('Your forensic session has expired or is no longer authorized. Please sign in again.');
      setErrorSource('other');
      return true;
    }
    return false;
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [evSettled, resSettled, casesSettled] = await Promise.allSettled([
        api.get<EvidenceRecord[]>('/api/evidence'),
        api.get<unknown[]>('/api/analysis/results'),
        api.get<CaseRecord[]>('/api/cases'),
      ]);

      // Detect expired session first
      const settledList = [evSettled, resSettled, casesSettled];
      for (const s of settledList) {
        if (s.status === 'rejected' && isAuthExpiredError(s.reason)) {
          setSessionExpired(true);
          setError('Your forensic session has expired. Sign in again to continue.');
          setErrorSource('other');
          setLoading(false);
          return;
        }
      }
      setSessionExpired(false);

      const loadErrors: string[] = [];

      let evRows: EvidenceRecord[] = [];
      if (evSettled.status === 'fulfilled' && Array.isArray(evSettled.value)) {
        evRows = evSettled.value;
        setEvidenceList(evRows);
      } else if (evSettled.status === 'rejected') {
        loadErrors.push(
          evSettled.reason instanceof Error
            ? evSettled.reason.message
            : 'Unable to load vaulted evidence'
        );
      }

      let normalizedResults: AnalysisResultRecord[] = [];
      if (resSettled.status === 'fulfilled' && Array.isArray(resSettled.value)) {
        normalizedResults = resSettled.value
          .map((item) => normalizeAnalysisResult(item))
          .filter((item): item is AnalysisResultRecord => item !== null);
        setResults(normalizedResults);
      } else if (resSettled.status === 'rejected') {
        loadErrors.push(
          resSettled.reason instanceof Error
            ? resSettled.reason.message
            : 'Unable to load recorded analysis results'
        );
      }

      if (casesSettled.status === 'fulfilled' && Array.isArray(casesSettled.value)) {
        setCasesList(casesSettled.value);
      } else if (casesSettled.status === 'rejected') {
        loadErrors.push(
          casesSettled.reason instanceof Error
            ? casesSettled.reason.message
            : 'Unable to load cases'
        );
      }

      if (evRows.length > 0) {
        if (preselectedEvidenceId) {
          const pre = evRows.find((e) => e.id === preselectedEvidenceId);
          if (pre) {
            setSelectedEvidenceId(String(pre.id));
            setSelectedCaseIdFilter(String(pre.caseId));
          }
        } else if (!selectedEvidenceIdRef.current) {
          const matching = evRows.find((e) => {
            if (initialAnalysisType === 'DOCUMENT') return e.category === 'DOCUMENT';
            if (initialAnalysisType === 'AUDIO') return e.category === 'AUDIO';
            if (initialAnalysisType === 'VIDEO') return e.category === 'VIDEO';
            return e.category === 'IMAGE';
          });
          setSelectedEvidenceId(String((matching || evRows[0]).id));
        }
      }

      if (normalizedResults.length > 0) {
        const currentId = activeResultIdRef.current;
        const matchedResult =
          currentId != null ? normalizedResults.find((r) => r.id === currentId) : null;
        if (matchedResult) {
          setActiveResult(matchedResult);
        } else if (!currentId) {
          setActiveResult(normalizedResults[0]);
          setReviewNotes(normalizedResults[0].analystNotes || '');
        }
      }

      if (loadErrors.length > 0) {
        setError(loadErrors.join(' · '));
        setErrorSource('load');
      } else {
        setError(null);
        setErrorSource(null);
      }
    } catch (err) {
      if (!handlePossibleAuthError(err)) {
        setError(err instanceof Error ? err.message : 'Unable to load forensic workbench');
        setErrorSource('load');
      }
    } finally {
      setLoading(false);
    }
  }, [preselectedEvidenceId, initialAnalysisType, handlePossibleAuthError]);

  useEffect(() => {
    loadAll();
  }, [loadAll, refreshSignal]);

  // Filter evidence by chosen case
  const filteredEvidenceList = useMemo(() => {
    if (selectedCaseIdFilter === 'ALL') return evidenceList;
    return evidenceList.filter((ev) => String(ev.caseId) === selectedCaseIdFilter);
  }, [evidenceList, selectedCaseIdFilter]);

  // Keep selectedEvidenceId aligned with case filter
  useEffect(() => {
    if (selectedCaseIdFilter === 'ALL') return;
    if (filteredEvidenceList.length === 0) {
      setSelectedEvidenceId('');
      return;
    }
    const stillValid = filteredEvidenceList.some((ev) => String(ev.id) === selectedEvidenceId);
    if (!stillValid) {
      setSelectedEvidenceId(String(filteredEvidenceList[0].id));
    }
  }, [selectedCaseIdFilter, filteredEvidenceList, selectedEvidenceId]);

  const selectedEvidence = useMemo(
    () => evidenceList.find((e) => String(e.id) === selectedEvidenceId) || null,
    [evidenceList, selectedEvidenceId]
  );

  const compareEvidence = useMemo(
    () => evidenceList.find((e) => String(e.id) === compareEvidenceId) || null,
    [evidenceList, compareEvidenceId]
  );

  const selectedCaseInfo = useMemo(() => {
    const targetCaseId =
      selectedCaseIdFilter !== 'ALL'
        ? Number(selectedCaseIdFilter)
        : selectedEvidence?.caseId ?? null;
    if (!targetCaseId) return null;
    return casesList.find((c) => c.id === targetCaseId) || null;
  }, [casesList, selectedCaseIdFilter, selectedEvidence]);

  // Load authenticated blob preview for selected evidence
  useEffect(() => {
    let cancelled = false;
    let urlToRevoke: string | null = null;
    if (!selectedEvidenceId) {
      setPrimaryPreviewUrl(null);
      setPreviewError(null);
      setPreviewLoading(false);
      return;
    }
    if (selectedEvidence && !selectedEvidence.latestFile) {
      setPrimaryPreviewUrl(null);
      setPreviewError('No digital media file is currently attached to this evidence item.');
      setPreviewLoading(false);
      return;
    }

    setPreviewLoading(true);
    setPreviewError(null);
    api
      .fetchBlobUrl(`/api/evidence/${selectedEvidenceId}/file`)
      .then((url) => {
        if (cancelled) {
          URL.revokeObjectURL(url);
        } else {
          urlToRevoke = url;
          setPrimaryPreviewUrl(url);
          setPreviewError(null);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setPrimaryPreviewUrl(null);
        if (isAuthExpiredError(err)) {
          setSessionExpired(true);
          setPreviewError('Session expired while loading protected media preview.');
        } else {
          setPreviewError(
            err instanceof Error
              ? err.message
              : 'Evidence preview file could not be retrieved from vault storage.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });

    return () => {
      cancelled = true;
      if (urlToRevoke) URL.revokeObjectURL(urlToRevoke);
    };
  }, [selectedEvidenceId, selectedEvidence, previewRetryTick]);

  useEffect(() => {
    let cancelled = false;
    let urlToRevoke: string | null = null;
    if (analysisType !== 'IMAGE_COMPARE' || !compareEvidenceId) {
      setComparePreviewUrl(null);
      return;
    }
    api
      .fetchBlobUrl(`/api/evidence/${compareEvidenceId}/file`)
      .then((url) => {
        if (cancelled) {
          URL.revokeObjectURL(url);
        } else {
          urlToRevoke = url;
          setComparePreviewUrl(url);
        }
      })
      .catch(() => setComparePreviewUrl(null));

    return () => {
      cancelled = true;
      if (urlToRevoke) URL.revokeObjectURL(urlToRevoke);
    };
  }, [analysisType, compareEvidenceId]);

  const executeAnalysis = async () => {
    if (runInFlightRef.current || running) {
      return;
    }
    if (!selectedEvidenceId) {
      setError('Select an evidence item before running analysis.');
      setErrorSource('other');
      return;
    }
    if (analysisType === 'IMAGE_COMPARE' && !compareEvidenceId) {
      setError('Select a second comparison image before running comparison analysis.');
      setErrorSource('other');
      return;
    }

    runInFlightRef.current = true;
    setRunning(true);
    setProgressStageIdx(0);
    setError(null);
    setErrorSource(null);
    setNotice(null);

    const stageTimer = setInterval(() => {
      setProgressStageIdx((prev) =>
        prev < PROCESSING_STAGES.length - 1 ? prev + 1 : prev
      );
    }, 1800);

    try {
      const rawCreated = await api.post<unknown>('/api/analysis/run', {
        evidenceId: Number(selectedEvidenceId),
        analysisType,
        compareEvidenceId:
          analysisType === 'IMAGE_COMPARE' && compareEvidenceId
            ? Number(compareEvidenceId)
            : undefined,
        instructions,
        enableSearchGrounding,
      });

      const normalized = normalizeAnalysisResult(rawCreated);
      if (!normalized) {
        throw new Error('Server returned an unexpected analysis payload structure.');
      }

      setProgressStageIdx(PROCESSING_STAGES.length - 1);
      setActiveResult(normalized);
      setReviewNotes(normalized.analystNotes || '');
      setResults((prev) => [
        normalized,
        ...prev.filter((item) => item.id !== normalized.id),
      ]);
      setNotice('Gemini forensic analysis completed and saved as an AI-assisted derivative.');
      await loadAll();
    } catch (err) {
      if (!handlePossibleAuthError(err)) {
        setError(
          err instanceof Error
            ? err.message
            : 'AI forensic analysis failed. Verify server GEMINI_API_KEY configuration and retry.'
        );
        setErrorSource('analysis');
      }
    } finally {
      clearInterval(stageTimer);
      runInFlightRef.current = false;
      setRunning(false);
    }
  };

  const handleRunAnalysis = async (e: FormEvent) => {
    e.preventDefault();
    await executeAnalysis();
  };

  const handleRunSearchGrounding = async (e: FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim() || searchQuery.trim().length < 3) {
      setError('Enter a verification query (at least 3 characters) for Google Search grounding.');
      setErrorSource('other');
      return;
    }
    setSearchRunning(true);
    setError(null);
    setErrorSource(null);
    try {
      const res = await api.post<{
        modelUsed: string;
        summary: string;
        sources: GroundingSource[];
        searchQueries: string[];
      }>('/api/analysis/search-grounding', {
        query: searchQuery.trim(),
        evidenceId: selectedEvidenceId ? Number(selectedEvidenceId) : undefined,
      });
      setSearchResult({
        modelUsed: res?.modelUsed || 'gemini-4-hydrogen',
        summary: res?.summary || 'No grounded summary returned.',
        sources: Array.isArray(res?.sources) ? res.sources : [],
        searchQueries: Array.isArray(res?.searchQueries) ? res.searchQueries : [],
      });
    } catch (err) {
      if (!handlePossibleAuthError(err)) {
        setError(
          err instanceof Error ? err.message : 'Google Search grounding verification failed.'
        );
        setErrorSource('other');
      }
    } finally {
      setSearchRunning(false);
    }
  };

  const handleReviewStatus = async (status: AnalystReviewStatus) => {
    if (!activeResult) return;
    setReviewSaving(true);
    setError(null);
    setErrorSource(null);
    try {
      await api.patch(`/api/analysis/results/${activeResult.id}/review`, {
        analystReviewStatus: status,
        analystNotes: reviewNotes,
      });
      setNotice(`Review status updated to ${status}.`);
      setActiveResult({
        ...activeResult,
        analystReviewStatus: status,
        analystNotes: reviewNotes,
        reviewedByName: user.name,
      });
      await loadAll();
    } catch (err) {
      if (!handlePossibleAuthError(err)) {
        setError(err instanceof Error ? err.message : 'Unable to save review status');
        setErrorSource('other');
      }
    } finally {
      setReviewSaving(false);
    }
  };

  const handleGenerateReport = async () => {
    if (!activeResult) return;
    setError(null);
    setErrorSource(null);
    try {
      const created = await api.post<{ id: number; reportNumber: string }>('/api/reports', {
        caseId: activeResult.caseId,
        evidenceId: activeResult.evidenceId,
        analysisResultId: activeResult.id,
        reportType: `${activeResult.analysisType} Forensic Report`,
        title: `Forensic Examination: ${activeResult.evidenceTitle || activeResult.evidenceCode || `EVD-${activeResult.evidenceId}`}`,
        humanConclusions:
          activeResult.analystNotes ||
          `Analyst review status: ${activeResult.analystReviewStatus}. AI findings reviewed for corroboration.`,
        aiContentSummary: activeResult.generatedReportSummary || activeResult.observedInformation,
      });
      setNotice(`Saved official report ${created.reportNumber} to Reports & Documentation.`);
      onReportCreated();
    } catch (err) {
      if (!handlePossibleAuthError(err)) {
        setError(err instanceof Error ? err.message : 'Unable to save report');
        setErrorSource('other');
      }
    }
  };

  const handleExportPdf = () => {
    if (!activeResult) return;
    try {
      const evLabel = activeResult.evidenceCode || `EVD-${activeResult.evidenceId}`;
      exportForensicReportPdf({
        agencyName,
        report: {
          reportNumber: `AI-${evLabel}`,
          caseNumber: activeResult.caseNumber || `CASE-${activeResult.caseId}`,
          evidenceCode: evLabel,
          reportType: `${activeResult.analysisType} Examination`,
          title: `Forensic Examination — ${activeResult.evidenceTitle || evLabel}`,
          humanConclusions:
            activeResult.analystNotes ||
            `Analyst Review Status: ${activeResult.analystReviewStatus}. Pending formal human conclusion.`,
          aiContentSummary:
            activeResult.generatedReportSummary || activeResult.observedInformation,
          createdByName: user.name,
          status: 'SUBMITTED',
        },
        analysis: activeResult,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to export PDF report');
      setErrorSource('other');
    }
  };

  const canRunAi = hasPermission(user.role, 'analysis:run');
  const canReviewAi = hasPermission(user.role, 'analysis:review');

  const verifiedCount = useMemo(
    () => results.filter((r) => r.analystReviewStatus === 'VERIFIED_BY_ANALYST').length,
    [results]
  );
  const pendingReviewCount = useMemo(
    () => results.filter((r) => r.analystReviewStatus === 'PENDING_REVIEW').length,
    [results]
  );

  const activeFindings = Array.isArray(activeResult?.aiFindings) ? activeResult.aiFindings : [];
  const activeTimeline = Array.isArray(activeResult?.timelineEvents)
    ? activeResult.timelineEvents
    : [];
  const activeGroundingSources = Array.isArray(activeResult?.groundingSources)
    ? activeResult.groundingSources
    : [];
  const primaryMime = selectedEvidence?.latestFile?.mimeType || '';
  const primaryShaPrefix = (selectedEvidence?.latestFile?.sha256Hash || '').slice(0, 16);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-white">AI Evidence Analysis Engine</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Server-side Gemini multimodal forensics · Strictly separates observed facts from AI leads
          </p>
        </div>
        <div className="text-[11px] font-mono text-amber-300 bg-amber-950/30 border border-amber-800/50 px-3 py-1.5 rounded-lg">
          Investigative Leads Only — Not Standalone Proof
        </div>
      </div>

      {/* Analysis Overview Metrics */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-3.5">
          <div className="text-slate-400">Recorded Examinations</div>
          <div className="text-lg font-semibold font-mono text-white mt-1">{results.length}</div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            {evidenceList.length} vaulted items accessible
          </div>
        </div>
        <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-3.5">
          <div className="text-slate-400">Analyst Verified</div>
          <div className="text-lg font-semibold font-mono text-emerald-400 mt-1">
            {verifiedCount}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">Corroborated examinations</div>
        </div>
        <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-3.5">
          <div className="text-slate-400">Pending Review</div>
          <div className="text-lg font-semibold font-mono text-amber-300 mt-1">
            {pendingReviewCount}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">Awaiting human verification</div>
        </div>
        <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-3.5">
          <div className="text-slate-400">Active Context</div>
          <div className="text-sm font-semibold font-mono text-cyan-300 mt-1 truncate">
            {selectedCaseInfo ? selectedCaseInfo.caseNumber : 'All Active Cases'}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
            Mode: {analysisType}
          </div>
        </div>
      </div>

      {sessionExpired && (
        <div className="bg-amber-950/60 border border-amber-700/70 text-amber-100 text-xs px-4 py-3 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
            <span>
              Authentication session expired. Re-authenticate to continue querying evidence or
              running Gemini forensic analyses.
            </span>
          </div>
          {onSessionExpired && (
            <button
              type="button"
              onClick={onSessionExpired}
              className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-medium shrink-0"
            >
              Sign In Again
            </button>
          )}
        </div>
      )}

      {error && (
        <div className="bg-red-950/50 border border-red-800/70 text-red-200 text-xs px-4 py-3 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
            <span>{error}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {errorSource === 'load' && (
              <button
                type="button"
                onClick={loadAll}
                disabled={loading}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-900/60 hover:bg-red-800/70 border border-red-700 text-white font-medium"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry Loading
              </button>
            )}
            {errorSource === 'analysis' && canRunAi && (
              <button
                type="button"
                onClick={executeAnalysis}
                disabled={running}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-medium"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry Analysis
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setError(null);
                setErrorSource(null);
              }}
              className="px-2.5 py-1.5 rounded-lg border border-red-800/60 text-red-300 hover:text-white"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {notice && (
        <div className="bg-emerald-950/40 border border-emerald-800/60 text-emerald-200 text-xs px-4 py-3 rounded-lg flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-emerald-300 hover:text-white">
            Dismiss
          </button>
        </div>
      )}

      {/* Control + Preview Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: Configuration & Run */}
        <form
          onSubmit={handleRunAnalysis}
          className="lg:col-span-5 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-4 text-xs"
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <ScanSearch className="w-4 h-4 text-cyan-400" />
              Configure Examination
            </div>
            {loading && (
              <span className="inline-flex items-center gap-1 text-[11px] text-cyan-300 font-mono">
                <Loader2 className="w-3 h-3 animate-spin" />
                Syncing...
              </span>
            )}
          </div>

          <div>
            <label className="block text-slate-300 mb-1" htmlFor="ai-case-select">
              Investigation Case
            </label>
            <select
              id="ai-case-select"
              value={selectedCaseIdFilter}
              onChange={(e) => setSelectedCaseIdFilter(e.target.value)}
              className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
            >
              <option value="ALL">All Accessible Cases ({evidenceList.length} evidence items)</option>
              {casesList.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.caseNumber} · {c.title}
                </option>
              ))}
            </select>
          </div>

          {selectedCaseInfo && (
            <div className="p-3 rounded-lg bg-[#121A2A] border border-[#1E293D] space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-mono text-cyan-300 font-medium">
                  <Briefcase className="w-3.5 h-3.5" />
                  {selectedCaseInfo.caseNumber}
                </span>
                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[#0B111C] border border-[#243249] text-slate-300">
                  {selectedCaseInfo.priority} · {selectedCaseInfo.status}
                </span>
              </div>
              <div className="text-slate-200 font-medium truncate">{selectedCaseInfo.title}</div>
              <div className="text-[11px] text-slate-400 truncate">
                {selectedCaseInfo.incidentCategory} · {selectedCaseInfo.incidentLocation}
              </div>
            </div>
          )}

          <div>
            <label className="block text-slate-300 mb-1" htmlFor="ai-mode-select">
              Analysis Category / Modality
            </label>
            <select
              id="ai-mode-select"
              value={analysisType}
              onChange={(e) => setAnalysisType(e.target.value as AnalysisType)}
              className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
            >
              <option value="IMAGE">Image Forensics (Scene & Object Examination)</option>
              <option value="IMAGE_COMPARE">Compare Two Evidence Images</option>
              <option value="VIDEO">Video Recording Frame & Event Analysis</option>
              <option value="AUDIO">Audio Transcription & Speech Analysis</option>
              <option value="DOCUMENT">Document Intelligence & OCR Extraction</option>
              <option value="CRIME_SCENE">Crime Scene Spatial Synthesis</option>
            </select>
          </div>

          <div>
            <label className="block text-slate-300 mb-1" htmlFor="ai-primary-ev">
              Primary Vaulted Evidence
            </label>
            <select
              id="ai-primary-ev"
              value={selectedEvidenceId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedEvidenceId(nextId);
                if (nextId && nextId === compareEvidenceId) {
                  setCompareEvidenceId('');
                }
              }}
              disabled={filteredEvidenceList.length === 0}
              className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white disabled:opacity-50"
            >
              <option value="">
                {filteredEvidenceList.length === 0
                  ? 'No evidence items available in selected case'
                  : 'Select Evidence Item...'}
              </option>
              {filteredEvidenceList.map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.evidenceCode} · {ev.title} ({ev.category})
                </option>
              ))}
            </select>
            {filteredEvidenceList.length === 0 && !loading && (
              <p className="text-[11px] text-amber-300 mt-1">
                No evidence files belong to this case yet. Select another case or upload evidence
                in Case Management / Evidence Vault.
              </p>
            )}
          </div>

          {analysisType === 'IMAGE_COMPARE' && (
            <div>
              <label className="block text-slate-300 mb-1" htmlFor="ai-compare-ev">
                Comparison / Reference Image
              </label>
              <select
                id="ai-compare-ev"
                value={compareEvidenceId}
                onChange={(e) => setCompareEvidenceId(e.target.value)}
                className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
              >
                <option value="">Select Comparison Image...</option>
                {evidenceList
                  .filter((ev) => ev.category === 'IMAGE' && String(ev.id) !== selectedEvidenceId)
                  .map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.evidenceCode} · {ev.title}
                    </option>
                  ))}
              </select>
            </div>
          )}

          <div>
            <label className="block text-slate-300 mb-1" htmlFor="ai-instructions">
              Examination Focus / Analyst Prompt
            </label>
            <textarea
              id="ai-instructions"
              rows={3}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="e.g. Extract all stamped dates, inspect tool marks near lock plate, verify arithmetic..."
              className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
            />
          </div>

          <label className="flex items-start gap-2.5 p-2.5 rounded-lg bg-[#121A2A] border border-[#1E293D] cursor-pointer text-slate-200">
            <input
              type="checkbox"
              checked={enableSearchGrounding}
              onChange={(e) => setEnableSearchGrounding(e.target.checked)}
              className="mt-0.5 rounded border-[#2A3A54] bg-[#151E2E] text-cyan-500"
            />
            <span>
              <span className="font-medium text-white flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-cyan-400" />
                Enable Google Search Grounding
              </span>
              <span className="block text-[11px] text-slate-400 mt-0.5">
                Cross-reference observed identifiers, equipment models, or regulatory standards via
                live web citations
              </span>
            </span>
          </label>

          {running && (
            <div
              role="status"
              aria-live="polite"
              className="p-3.5 rounded-lg bg-cyan-950/30 border border-cyan-500/40 space-y-2.5"
            >
              <div className="flex items-center justify-between text-cyan-300 font-medium">
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Processing Forensic Examination
                </span>
                <span className="font-mono text-[11px]">
                  Step {progressStageIdx + 1} / {PROCESSING_STAGES.length}
                </span>
              </div>
              <div className="w-full h-1.5 bg-[#080C14] rounded-full overflow-hidden">
                <div
                  className="h-full bg-cyan-400 transition-all duration-500"
                  style={{
                    width: `${Math.round(((progressStageIdx + 1) / PROCESSING_STAGES.length) * 100)}%`,
                  }}
                />
              </div>
              <div className="text-[11px] text-slate-300">
                {PROCESSING_STAGES[progressStageIdx]}...
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-1">
            {canRunAi ? (
              <button
                type="submit"
                disabled={running || loading || !selectedEvidenceId}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-medium transition-colors"
              >
                {running ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                {running ? 'Analyzing via Gemini...' : 'Run Analysis'}
              </button>
            ) : (
              <div className="text-[11px] text-slate-400 bg-[#141D2E] border border-[#1F2B3E] rounded-lg p-3 w-full">
                Only Forensic Analysts and Super Admins execute live AI examinations. Submit a
                forensic request from Case Details or review verified findings below.
              </div>
            )}
            {analysisType !== 'IMAGE_COMPARE' && (
              <button
                type="button"
                disabled={running}
                onClick={() => setAnalysisType('IMAGE_COMPARE')}
                className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-lg bg-[#151E2E] hover:bg-[#1C283E] border border-[#243249] text-slate-200 disabled:opacity-50"
              >
                <GitCompare className="w-3.5 h-3.5 text-cyan-400" />
                Compare Evidence
              </button>
            )}
          </div>
        </form>

        {/* Right: Media Viewport */}
        <div className="lg:col-span-7 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3 text-xs">
            <span className="font-semibold text-white">
              Protected Evidence Viewport
              {selectedEvidence ? ` · ${selectedEvidence.evidenceCode}` : ''}
            </span>
            {selectedEvidence?.latestFile && (
              <span className="font-mono text-[11px] text-slate-400">
                SHA-256: {primaryShaPrefix ? `${primaryShaPrefix}...` : 'Pending digest'}
              </span>
            )}
          </div>

          <div
            className={`flex-1 min-h-[260px] bg-[#080C14] border border-[#1A2436] rounded-lg p-3 grid gap-3 ${
              analysisType === 'IMAGE_COMPARE' ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'
            } items-center justify-items-center`}
          >
            {previewLoading ? (
              <div className="flex flex-col items-center gap-2 text-xs text-slate-400 py-8">
                <Loader2 className="w-5 h-5 animate-spin text-cyan-400" />
                <span>Decrypting vaulted evidence preview...</span>
              </div>
            ) : previewError ? (
              <div className="text-center space-y-2.5 max-w-md py-6 px-4">
                <AlertTriangle className="w-6 h-6 text-amber-400 mx-auto" />
                <div className="text-xs text-amber-200">{previewError}</div>
                {selectedEvidence?.latestFile && (
                  <button
                    type="button"
                    onClick={() => setPreviewRetryTick((t) => t + 1)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#151E2E] hover:bg-[#1C283E] border border-[#243249] text-xs text-cyan-300"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Retry Preview
                  </button>
                )}
              </div>
            ) : primaryPreviewUrl && selectedEvidence ? (
              primaryMime.startsWith('image/') ? (
                <img
                  src={primaryPreviewUrl}
                  alt={selectedEvidence.title}
                  referrerPolicy="no-referrer"
                  className="max-h-72 w-full object-contain rounded"
                />
              ) : primaryMime.startsWith('video/') ? (
                <video src={primaryPreviewUrl} controls className="max-h-72 w-full rounded" />
              ) : primaryMime.startsWith('audio/') ? (
                <div className="w-full max-w-md space-y-2 text-center">
                  <div className="text-xs text-slate-300">
                    {selectedEvidence.latestFile?.originalFilename || selectedEvidence.title}
                  </div>
                  <audio src={primaryPreviewUrl} controls className="w-full" />
                </div>
              ) : (
                <iframe
                  src={primaryPreviewUrl}
                  title={selectedEvidence.title}
                  className="w-full h-72 rounded bg-white"
                />
              )
            ) : (
              <div className="text-xs text-slate-500 flex flex-col items-center gap-2 py-8">
                <FolderOpen className="w-5 h-5 text-slate-600" />
                <span>Select an evidence item to preview</span>
              </div>
            )}

            {analysisType === 'IMAGE_COMPARE' &&
              (comparePreviewUrl && compareEvidence ? (
                <img
                  src={comparePreviewUrl}
                  alt={compareEvidence.title}
                  referrerPolicy="no-referrer"
                  className="max-h-72 w-full object-contain rounded border border-cyan-500/30"
                />
              ) : (
                <div className="text-xs text-slate-500">Select comparison image</div>
              ))}
          </div>

          {selectedEvidence && (
            <div className="mt-3 pt-3 border-t border-[#1A2436] grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-slate-400">
              <div className="truncate">
                <span className="text-slate-500">File: </span>
                <span className="text-slate-200">
                  {selectedEvidence.latestFile?.originalFilename || 'No file uploaded'}
                </span>
              </div>
              <div className="truncate">
                <span className="text-slate-500">Status: </span>
                <span className="text-slate-200">{selectedEvidence.status}</span>
              </div>
              <div className="truncate">
                <span className="text-slate-500">Collected: </span>
                <span className="text-slate-200">
                  {selectedEvidence.collectionLocation || 'Recorded in vault'}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Live Google Search Grounding (OSINT & External Reference Verification) */}
      {canRunAi && (
        <div className="bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-3 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                <Globe className="w-4 h-4 text-cyan-400" />
                Google Search Grounding · External Reference & OSINT Verification
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Query up-to-date public records, shipping standards, hardware specs, or vehicle
                identifiers via gemini-4-hydrogen with Google Search citations
              </p>
            </div>
            {selectedEvidence && (
              <button
                type="button"
                onClick={() =>
                  setSearchQuery(
                    `Verify public technical or commercial reference details relevant to: ${selectedEvidence.title}`
                  )
                }
                className="self-start px-2.5 py-1 rounded bg-[#151E2E] border border-[#243249] text-[11px] text-cyan-300 hover:bg-[#1C283E]"
              >
                Prefill from {selectedEvidence.evidenceCode}
              </button>
            )}
          </div>

          <form onSubmit={handleRunSearchGrounding} className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              aria-label="Google Search grounding query"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="e.g. Verify standard freight bill of lading weight verification requirements or vehicle VIN prefix..."
              className="flex-1 bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-cyan-500"
            />
            <button
              type="submit"
              disabled={searchRunning}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#162338] hover:bg-[#1D2E49] border border-cyan-500/40 text-cyan-300 font-medium disabled:opacity-50 whitespace-nowrap"
            >
              <Globe className="w-3.5 h-3.5" />
              {searchRunning ? 'Searching Google...' : 'Verify with Google Search'}
            </button>
          </form>

          {searchResult && (
            <div className="p-4 rounded-lg bg-[#121A2A] border border-[#1E293D] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 font-mono">
                <span>Grounded Output · {searchResult.modelUsed} + googleSearch</span>
                <span>{searchResult.sources.length} cited web sources</span>
              </div>
              <p className="text-slate-200 leading-relaxed whitespace-pre-wrap">
                {searchResult.summary}
              </p>
              {searchResult.sources.length > 0 && (
                <div className="pt-2 border-t border-[#1D283B] space-y-1.5">
                  <div className="text-[11px] font-semibold text-cyan-300">
                    Google Search Grounding Sources
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {searchResult.sources.map((src) => (
                      <a
                        key={src.uri}
                        href={src.uri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0B111C] border border-[#243249] hover:border-cyan-500/60 text-cyan-300 text-[11px]"
                      >
                        <span className="truncate max-w-[240px]">{src.title}</span>
                        <ExternalLink className="w-3 h-3 shrink-0" />
                      </a>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 11-Point Structured AI Result + History */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Saved Analysis History List */}
        <div className="lg:col-span-4 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-4 space-y-3 self-start">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-white flex items-center gap-1.5">
              <Clock className="w-4 h-4 text-cyan-400" />
              Analysis History ({results.length})
            </h2>
            <button
              type="button"
              onClick={loadAll}
              disabled={loading}
              aria-label="Refresh analysis history"
              className="p-1.5 rounded-lg bg-[#151E2E] hover:bg-[#1C283E] border border-[#243249] text-slate-300 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {loading && results.length === 0 ? (
            <div className="text-xs text-slate-400 py-8 text-center">
              Loading examination records...
            </div>
          ) : results.length === 0 ? (
            <div className="text-xs text-slate-400 py-8 px-3 text-center bg-[#121A2A] border border-[#1E293D] rounded-lg">
              No AI examinations recorded yet. Select a case and evidence item above, then click{' '}
              <strong className="text-white">Run Analysis</strong>.
            </div>
          ) : (
            <div className="space-y-2 max-h-[540px] overflow-y-auto pr-1">
              {results.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setActiveResult(r);
                    setReviewNotes(r.analystNotes || '');
                  }}
                  className={`w-full text-left p-3 rounded-lg border text-xs transition-colors ${
                    activeResult?.id === r.id
                      ? 'bg-[#162236] border-cyan-500/50'
                      : 'bg-[#121A2A] border-[#1F2B3E] hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-cyan-400">
                      {r.evidenceCode || `EVD-${r.evidenceId}`}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">
                      {r.confidenceScore}% conf
                    </span>
                  </div>
                  <div className="font-medium text-white mt-1 truncate">
                    {r.evidenceTitle || r.originalFileRef || 'Digital Evidence Item'}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                    {r.analysisType} · {r.caseNumber || `CASE-${r.caseId}`} · {r.analystReviewStatus}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Active Result Full 11-Field Forensic Card */}
        <div className="lg:col-span-8 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-5 space-y-5">
          {!activeResult ? (
            <div className="text-xs text-slate-400 py-14 text-center space-y-2">
              <ScanSearch className="w-6 h-6 text-slate-600 mx-auto" />
              <p>
                Select an examination record from Analysis History or run a new analysis to inspect
                structured findings.
              </p>
            </div>
          ) : (
            <>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#1A2436] pb-4">
                <div>
                  <div className="text-xs font-mono text-cyan-400">
                    {activeResult.evidenceCode || `EVD-${activeResult.evidenceId}`} ·{' '}
                    {activeResult.analysisType} ·{' '}
                    {activeResult.caseNumber || `CASE-${activeResult.caseId}`}
                  </div>
                  <h2 className="text-base font-semibold text-white mt-0.5">
                    {activeResult.evidenceTitle || 'Forensic Examination Output'}
                  </h2>
                  <div className="text-[11px] text-slate-400 mt-0.5 font-mono">
                    Processed: {formatSafeTimestamp(activeResult.processingTimestamp)} · Model:{' '}
                    {activeResult.modelUsed || 'gemini-4-hydrogen'}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handleGenerateReport}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#162135] hover:bg-[#1E2D47] border border-[#273854] text-xs text-white"
                  >
                    <FileText className="w-3.5 h-3.5 text-cyan-400" />
                    Generate Report
                  </button>
                  <button
                    type="button"
                    onClick={handleExportPdf}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-xs font-medium text-white"
                  >
                    <FileDown className="w-3.5 h-3.5" />
                    Export PDF
                  </button>
                </div>
              </div>

              {/* Metadata Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-[#121A2A] border border-[#1E293D]">
                  <div className="text-slate-400">Original File Reference</div>
                  <div className="font-mono text-[11px] text-slate-200 mt-1 break-all">
                    {activeResult.originalFileRef || 'Unavailable'}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[#121A2A] border border-[#1E293D]">
                  <div className="text-slate-400">Confidence Indicator</div>
                  <div className="text-base font-mono font-semibold text-cyan-400 mt-0.5">
                    {activeResult.confidenceScore} / 100
                  </div>
                  <div className="w-full h-1 bg-[#080C14] rounded-full overflow-hidden my-1.5">
                    <div
                      className="h-full bg-cyan-400"
                      style={{ width: `${activeResult.confidenceScore}%` }}
                    />
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {activeResult.confidenceExplanation || 'Confidence rationale not provided.'}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-[#121A2A] border border-[#1E293D]">
                  <div className="text-slate-400">Analyst Review Status</div>
                  <div className="text-sm font-medium text-white mt-1 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-cyan-400 shrink-0" />
                    <span>{activeResult.analystReviewStatus}</span>
                  </div>
                  {activeResult.reviewedByName && (
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      Reviewed by {activeResult.reviewedByName}
                    </div>
                  )}
                </div>
              </div>

              {/* Directly Observed vs AI Findings vs Uncertainties */}
              <div className="space-y-4 text-xs">
                <div className="p-4 rounded-lg bg-[#121A2A] border border-[#1E293D] space-y-1.5">
                  <h3 className="font-semibold text-white">
                    Directly Observed Information (Factual)
                  </h3>
                  <p className="text-slate-300 leading-relaxed">
                    {activeResult.observedInformation || 'No direct visual/media observations recorded.'}
                  </p>
                </div>

                <div className="p-4 rounded-lg bg-[#121A2A] border border-[#1E293D] space-y-2.5">
                  <h3 className="font-semibold text-cyan-300">
                    AI-Generated Investigative Leads (Not Proven Forensic Fact)
                  </h3>
                  {activeFindings.length === 0 ? (
                    <p className="text-slate-400">No interpretive leads listed for this examination.</p>
                  ) : (
                    <div className="space-y-2">
                      {activeFindings.map((f, i) => (
                        <div key={i} className="p-3 rounded bg-[#0B111C] border border-[#1A2436]">
                          <div className="flex items-center justify-between text-slate-300 font-medium">
                            <span>{f.category || 'Observation'}</span>
                            <span className="font-mono text-[11px] text-cyan-400">
                              {f.confidence || 'MEDIUM'}
                            </span>
                          </div>
                          <div className="text-slate-300 mt-1">{f.observation || '—'}</div>
                          <div className="text-cyan-200/90 mt-1">
                            Lead: {f.investigativeLead || 'Pending analyst evaluation'}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {activeResult.extractedText && (
                  <div className="p-4 rounded-lg bg-[#121A2A] border border-[#1E293D] space-y-1.5">
                    <h3 className="font-semibold text-white">Extracted Text / Transcript</h3>
                    <pre className="text-[11px] font-mono text-slate-300 whitespace-pre-wrap leading-relaxed">
                      {activeResult.extractedText}
                    </pre>
                  </div>
                )}

                {activeTimeline.length > 0 && (
                  <div className="p-4 rounded-lg bg-[#121A2A] border border-[#1E293D] space-y-2">
                    <h3 className="font-semibold text-white">Media Event Timeline</h3>
                    <div className="space-y-1.5">
                      {activeTimeline.map((ev, idx) => (
                        <div key={idx} className="flex gap-3 text-slate-300">
                          <span className="font-mono text-cyan-400 shrink-0">{ev.timestamp}</span>
                          <span>
                            <strong>{ev.event}</strong> — {ev.note}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="p-4 rounded-lg bg-[#121A2A] border border-[#1E293D] space-y-1.5">
                    <h3 className="font-semibold text-white">Potentially Relevant Details</h3>
                    <p className="text-slate-300 leading-relaxed">
                      {activeResult.potentiallyRelevantDetails || 'None flagged.'}
                    </p>
                  </div>
                  <div className="p-4 rounded-lg bg-amber-950/20 border border-amber-800/40 space-y-1.5">
                    <h3 className="font-semibold text-amber-300 flex items-center gap-1.5">
                      <ShieldAlert className="w-3.5 h-3.5" />
                      Uncertainty Warnings & Limitations
                    </h3>
                    <p className="text-amber-100/90 leading-relaxed">
                      {activeResult.uncertaintiesLimitations ||
                        'Standard forensic image/media framing and resolution limitations apply.'}
                    </p>
                  </div>
                </div>

                <div className="p-4 rounded-lg bg-[#121A2A] border border-[#1E293D] space-y-1.5">
                  <h3 className="font-semibold text-white">Generated Report Summary</h3>
                  <p className="text-slate-300 leading-relaxed">
                    {activeResult.generatedReportSummary || 'Summary unavailable.'}
                  </p>
                </div>

                {(activeResult.groundingSummary || activeGroundingSources.length > 0) && (
                  <div className="p-4 rounded-lg bg-[#121A2A] border border-cyan-900/50 space-y-2.5">
                    <h3 className="font-semibold text-cyan-300 flex items-center gap-1.5">
                      <Globe className="w-3.5 h-3.5" />
                      Google Search Grounded Context (External OSINT Reference)
                    </h3>
                    {activeResult.groundingSummary && (
                      <p className="text-slate-300 leading-relaxed whitespace-pre-wrap">
                        {activeResult.groundingSummary}
                      </p>
                    )}
                    {activeGroundingSources.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {activeGroundingSources.map((src) => (
                          <a
                            key={src.uri}
                            href={src.uri}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0B111C] border border-[#243249] hover:border-cyan-500/60 text-cyan-300 text-[11px]"
                          >
                            <span className="truncate max-w-[240px]">{src.title}</span>
                            <ExternalLink className="w-3 h-3 shrink-0" />
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Human Review Bar */}
              <div className="border-t border-[#1A2436] pt-4 space-y-3 text-xs">
                <div className="font-semibold text-white flex items-center gap-1.5">
                  <UserCheck className="w-4 h-4 text-cyan-400" />
                  Human Analyst Verification
                </div>
                <textarea
                  rows={2}
                  value={reviewNotes}
                  onChange={(e) => setReviewNotes(e.target.value)}
                  placeholder="Enter human forensic examination notes or revision comments..."
                  className="w-full bg-[#151E2E] border border-[#243249] rounded-lg px-3 py-2 text-white"
                />
                <div className="flex flex-wrap gap-2">
                  {canReviewAi ? (
                    <>
                      <button
                        type="button"
                        disabled={reviewSaving}
                        onClick={() => handleReviewStatus('VERIFIED_BY_ANALYST')}
                        className="px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white font-medium"
                      >
                        Verify Findings
                      </button>
                      <button
                        type="button"
                        disabled={reviewSaving}
                        onClick={() => handleReviewStatus('REVISION_REQUESTED')}
                        className="px-3.5 py-2 rounded-lg bg-amber-700 hover:bg-amber-600 disabled:opacity-50 text-white font-medium"
                      >
                        Request Revision
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setNotice('Human analyst review requested for this result.')}
                      className="px-3.5 py-2 rounded-lg bg-[#162135] border border-[#273854] text-cyan-300"
                    >
                      Request Human Review
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

