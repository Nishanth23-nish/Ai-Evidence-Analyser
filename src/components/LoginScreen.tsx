import { useState, type FormEvent } from 'react';
import { Lock, Mail, ShieldCheck, KeyRound, ArrowLeft, Database } from 'lucide-react';
import { api, setAuthToken } from '../lib/api';
import type { RoleName, UserProfile } from '../shared/types';
import { BrandLogo } from './BrandLogo';

interface DemoAccount {
  id: number;
  employeeId: string;
  name: string;
  email: string;
  role: RoleName;
  roleLabel: string;
  jobTitle?: string;
  unitName?: string;
  departmentName: string;
}

export interface BootstrapStatus {
  initialized: boolean;
  demoModeEnabled: boolean;
  demoAccounts: DemoAccount[];
  geminiConfigured: boolean;
}

interface LoginScreenProps {
  bootstrap: BootstrapStatus;
  onAuthenticated: (user: UserProfile, token: string) => void;
  onRefreshBootstrap: () => Promise<void>;
}

export function LoginScreen({
  bootstrap,
  onAuthenticated,
  onRefreshBootstrap,
}: LoginScreenProps) {
  const [mode, setMode] = useState<'login' | 'setup' | 'forgot'>(
    bootstrap.initialized ? 'login' : 'setup'
  );

  // Login fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Setup fields
  const [setupName, setSetupName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [agencyName, setAgencyName] = useState('Aegis Investigative Group');
  const [seedDemo, setSeedDemo] = useState(true);

  // Forgot password fields
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotNotice, setForgotNotice] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await api.post<{ token: string; user: UserProfile }>('/api/auth/login', {
        email,
        password,
      });
      setAuthToken(res.token);
      onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in');
    } finally {
      setLoading(false);
    }
  };

  const handleSetupAdmin = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await api.post<{ token: string; user: UserProfile }>('/api/auth/setup-admin', {
        name: setupName,
        email: setupEmail,
        password: setupPassword,
        agencyName,
        seedDemo,
      });
      setAuthToken(res.token);
      await onRefreshBootstrap();
      onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Initial admin provisioning failed');
    } finally {
      setLoading(false);
    }
  };

  const handleDemoLogin = async (demoEmail: string) => {
    setError(null);
    setLoading(true);
    try {
      const res = await api.post<{ token: string; user: UserProfile }>('/api/auth/demo-login', {
        email: demoEmail,
      });
      setAuthToken(res.token);
      onAuthenticated(res.user, res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Demo sign-in failed');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setForgotNotice(null);
    setLoading(true);
    try {
      const res = await api.post<{ message: string }>('/api/auth/forgot-password', {
        email: forgotEmail,
      });
      setForgotNotice(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password recovery request failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#080C14] text-slate-100 flex flex-col justify-center px-4 py-10">
      <div className="w-full max-w-5xl mx-auto grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Briefing Panel */}
        <div className="lg:col-span-5 space-y-6 pt-2">
          <div className="flex items-center gap-3.5">
            <BrandLogo size={44} />
            <div>
              <h1 className="text-2xl font-semibold tracking-tight text-white">
                AI Evidence Analyzer
              </h1>
              <p className="text-sm text-cyan-400 font-medium">
                Intelligence Behind Every Evidence
              </p>
            </div>
          </div>

          <p className="text-sm text-slate-300 leading-relaxed max-w-md">
            Digital forensic command center for licensed investigative agencies. Maintain immutable
            SHA-256 evidence records, unbroken chain of custody, role-isolated case workflows, and
            AI-assisted scene, media, and document examination.
          </p>

          <div className="border-t border-slate-800/80 pt-5 space-y-3 text-xs text-slate-400">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
              <span>
                Cryptographic SHA-256 intake hashing preserves original files as read-only vault
                records separate from AI derivatives.
              </span>
            </div>
            <div className="flex items-start gap-2.5">
              <KeyRound className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
              <span>
                Five-role access control (Super Admin, Case Manager, Investigator, Forensic Analyst,
                Evidence Manager) enforced server-side.
              </span>
            </div>
            <div className="flex items-start gap-2.5">
              <Database className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
              <span>
                Gemini API integration:{' '}
                <strong className={bootstrap.geminiConfigured ? 'text-emerald-400' : 'text-amber-400'}>
                  {bootstrap.geminiConfigured ? 'Configured on Server' : 'Awaiting GEMINI_API_KEY Secret'}
                </strong>
              </span>
            </div>
          </div>
        </div>

        {/* Right Auth / Setup Card */}
        <div className="lg:col-span-7 bg-[#0F1623] border border-[#1F2B3E] rounded-xl p-6 sm:p-8 space-y-6">
          {!bootstrap.initialized && mode === 'setup' ? (
            <form onSubmit={handleSetupAdmin} className="space-y-5">
              <div>
                <h2 className="text-xl font-semibold text-white">
                  Initial Agency & Super Admin Setup
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Provision the primary Super Administrator account for your agency instance. This
                  one-time setup locks automatically once created.
                </p>
              </div>

              {error && (
                <div className="bg-red-950/50 border border-red-800/70 text-red-200 text-xs px-3.5 py-2.5 rounded-lg">
                  {error}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5" htmlFor="setup-agency">
                    Agency Name
                  </label>
                  <input
                    id="setup-agency"
                    type="text"
                    required
                    value={agencyName}
                    onChange={(e) => setAgencyName(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#263349] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5" htmlFor="setup-name">
                    Administrator Full Name
                  </label>
                  <input
                    id="setup-name"
                    type="text"
                    required
                    placeholder="Director Elena Sterling"
                    value={setupName}
                    onChange={(e) => setSetupName(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#263349] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5" htmlFor="setup-email">
                    Administrator Email
                  </label>
                  <input
                    id="setup-email"
                    type="email"
                    required
                    placeholder="director@agency.org"
                    value={setupEmail}
                    onChange={(e) => setSetupEmail(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#263349] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5" htmlFor="setup-pw">
                    Admin Password (min 8 chars)
                  </label>
                  <input
                    id="setup-pw"
                    type="password"
                    required
                    minLength={8}
                    placeholder="Create strong passphrase"
                    value={setupPassword}
                    onChange={(e) => setSetupPassword(e.target.value)}
                    className="w-full bg-[#151E2E] border border-[#263349] rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>

              <label className="flex items-start gap-2.5 text-xs text-slate-300 bg-[#151E2E]/70 border border-[#223047] rounded-lg p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={seedDemo}
                  onChange={(e) => setSeedDemo(e.target.checked)}
                  className="mt-0.5 rounded border-slate-600 bg-slate-800 text-cyan-500 focus:ring-cyan-500"
                />
                <span>
                  <strong className="text-white block">Load DEMO DATA Sample Workspace</strong>
                  Seeds the Digital Investigation Unit (6 fictional demo specialists across
                  Investigation, Digital Forensics, Evidence Management, Case Management, and Crime
                  Scene Documentation), CASE-DEMO-2026-001 (Riverside Warehouse Incident), and 5
                  fictional evidence records with SHA-256 hashes.
                </span>
              </label>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-sm font-medium rounded-lg transition-colors whitespace-nowrap"
              >
                {loading ? 'Provisioning Agency...' : 'Provision Super Admin & Enter Command Center'}
              </button>
            </form>
          ) : mode === 'forgot' ? (
            <form onSubmit={handleForgotPassword} className="space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-xl font-semibold text-white">Account Password Recovery</h2>
                  <p className="text-xs text-slate-400 mt-1">
                    Submit your agency email to log a verified password reset request with Super
                    Admin.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs text-cyan-400 hover:text-cyan-300 whitespace-nowrap"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  Back to Sign In
                </button>
              </div>

              {error && (
                <div className="bg-red-950/50 border border-red-800/70 text-red-200 text-xs px-3.5 py-2.5 rounded-lg">
                  {error}
                </div>
              )}
              {forgotNotice && (
                <div className="bg-emerald-950/40 border border-emerald-800/60 text-emerald-200 text-xs px-3.5 py-2.5 rounded-lg">
                  {forgotNotice}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5" htmlFor="forgot-email">
                  Registered Employee Email
                </label>
                <input
                  id="forgot-email"
                  type="email"
                  required
                  placeholder="investigator@agency.org"
                  value={forgotEmail}
                  onChange={(e) => setForgotEmail(e.target.value)}
                  className="w-full bg-[#151E2E] border border-[#263349] rounded-lg px-3 py-2.5 text-sm text-white focus:outline-none focus:border-cyan-500"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-sm font-medium rounded-lg transition-colors"
              >
                {loading ? 'Submitting Request...' : 'Request Password Recovery'}
              </button>
            </form>
          ) : (
            <div className="space-y-6">
              <form onSubmit={handleLogin} className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-xl font-semibold text-white">Employee Sign In</h2>
                    <p className="text-xs text-slate-400 mt-1">
                      Authenticate with your agency credentials to access authorized cases.
                    </p>
                  </div>
                </div>

                {error && (
                  <div className="bg-red-950/50 border border-red-800/70 text-red-200 text-xs px-3.5 py-2.5 rounded-lg">
                    {error}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5" htmlFor="login-email">
                    Work Email
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="login-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="name@agency.org"
                      className="w-full bg-[#151E2E] border border-[#263349] rounded-lg pl-9 pr-3 py-2.5 text-sm text-white focus:outline-none focus:border-cyan-500"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-xs font-medium text-slate-300" htmlFor="login-pw">
                      Password
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setMode('forgot');
                        setError(null);
                      }}
                      className="text-xs text-cyan-400 hover:text-cyan-300"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="login-pw"
                      type="password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      className="w-full bg-[#151E2E] border border-[#263349] rounded-lg pl-9 pr-3 py-2.5 text-sm text-white focus:outline-none focus:border-cyan-500"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 px-4 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-sm font-medium rounded-lg transition-colors"
                >
                  {loading ? 'Verifying Credentials...' : 'Sign In to Workspace'}
                </button>
              </form>

              {bootstrap.demoModeEnabled && bootstrap.demoAccounts.length > 0 && (
                <div className="border-t border-slate-800 pt-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-slate-300">
                      DEMO DATA Role Quick-Access (Development / Evaluation Mode)
                    </h3>
                    <span className="text-[11px] font-mono text-amber-400">DEMO MODE</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {bootstrap.demoAccounts.map((acc) => (
                      <button
                        key={acc.id}
                        type="button"
                        disabled={loading}
                        onClick={() => handleDemoLogin(acc.email)}
                        className="text-left px-3 py-2 rounded-lg bg-[#151E2E] hover:bg-[#1B273B] border border-[#253349] hover:border-cyan-500/50 transition-colors"
                      >
                        <div className="text-xs font-medium text-white truncate">{acc.name}</div>
                        <div className="text-[11px] text-cyan-400 truncate">
                          {acc.jobTitle || acc.roleLabel} · {acc.employeeId}
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">{acc.departmentName}</div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
