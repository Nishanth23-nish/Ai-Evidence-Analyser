import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from './db';
import { isSupabaseConfigured, requireSupabaseAdmin } from './supabase';
import { sbInsert } from './supabaseDb';
import { hasPermission, type PermissionAction } from '../shared/forensicsRules';
import type { RoleName, UserProfile } from '../shared/types';

export const SESSION_COOKIE_NAME = 'aea_session';

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export async function createSession(
  userId: number,
  ipAddress: string,
  userAgent: string
): Promise<{ rawToken: string; expiresAt: string }> {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const now = new Date().toISOString();

  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    const { data: ttlRow } = await sb
      .from('agency_settings')
      .select('value')
      .eq('key', 'session_ttl_hours')
      .maybeSingle();
    const hours = Math.max(1, Math.min(72, Number(ttlRow?.value ?? 12) || 12));
    const expiresAt = new Date(Date.now() + hours * 3600 * 1000).toISOString();

    await sbInsert('sessions', {
      token_hash: tokenHash,
      user_id: userId,
      expires_at: expiresAt,
      ip_address: ipAddress,
      user_agent: userAgent.slice(0, 240),
      created_at: now,
    });

    await sb.from('users').update({ last_activity_at: now }).eq('id', userId);
    return { rawToken, expiresAt };
  }

  const ttlRow = db
    .prepare(`SELECT value FROM agency_settings WHERE key = 'session_ttl_hours'`)
    .get() as { value: string } | undefined;
  const hours = Math.max(1, Math.min(72, Number(ttlRow?.value ?? 12) || 12));
  const expiresAt = new Date(Date.now() + hours * 3600 * 1000).toISOString();

  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, expires_at, ip_address, user_agent, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(tokenHash, userId, expiresAt, ipAddress, userAgent.slice(0, 240), now);

  db.prepare(`UPDATE users SET last_activity_at = ? WHERE id = ?`).run(now, userId);

  return { rawToken, expiresAt };
}

export function setSessionCookie(res: Response, rawToken: string, expiresAt: string): void {
  const expires = new Date(expiresAt);
  const opts = {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    expires,
    path: '/',
  };
  res.cookie(SESSION_COOKIE_NAME, rawToken, opts as never);
}

export function clearSessionCookie(res: Response): void {
  const opts = {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    path: '/',
  };
  res.clearCookie(SESSION_COOKIE_NAME, opts as never);
}

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const out: Record<string, string> = {};
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = decodeURIComponent(pair.slice(idx + 1).trim());
    if (key) out[key] = val;
  }
  return out;
}

export async function getUserById(userId: number): Promise<UserProfile | null> {
  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    const { data: row, error } = await sb
      .from('users')
      .select(
        'id, employee_id, name, email, investigation_domain, status, is_demo, job_title, unit_name, is_simulated_online, last_activity_at, created_at, department_id, roles(name, label), departments(id, name)'
      )
      .eq('id', userId)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase user lookup failed: ${error.message}`);
    }
    if (!row) return null;

    const rAny = row as unknown as {
      id: number;
      employee_id: string;
      name: string;
      email: string;
      investigation_domain: string;
      status: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED';
      is_demo: boolean;
      job_title: string;
      unit_name: string;
      is_simulated_online: boolean;
      last_activity_at: string | null;
      created_at: string;
      department_id: number;
      roles: { name: RoleName; label: string } | { name: RoleName; label: string }[] | null;
      departments: { id: number; name: string } | { id: number; name: string }[] | null;
    };
    const roleObj = Array.isArray(rAny.roles) ? rAny.roles[0] : rAny.roles;
    const deptObj = Array.isArray(rAny.departments) ? rAny.departments[0] : rAny.departments;
    if (!roleObj || !deptObj) return null;

    return {
      id: rAny.id,
      employeeId: rAny.employee_id,
      name: rAny.name,
      email: rAny.email,
      role: roleObj.name,
      roleLabel: roleObj.label,
      jobTitle: rAny.job_title || roleObj.label,
      unitName: rAny.unit_name || undefined,
      departmentId: deptObj.id,
      departmentName: deptObj.name,
      investigationDomain: rAny.investigation_domain,
      status: rAny.status,
      isDemo: Boolean(rAny.is_demo),
      isSimulatedOnline: Boolean(rAny.is_simulated_online),
      lastActivityAt: rAny.last_activity_at,
      createdAt: rAny.created_at,
    };
  }

  const row = db
    .prepare(
      `SELECT u.id, u.employee_id, u.name, u.email, u.investigation_domain, u.status,
              u.is_demo, u.job_title, u.unit_name, u.is_simulated_online,
              u.last_activity_at, u.created_at,
              r.name as role, r.label as role_label,
              d.id as department_id, d.name as department_name
       FROM users u
       JOIN roles r ON u.role_id = r.id
       JOIN departments d ON u.department_id = d.id
       WHERE u.id = ?`
    )
    .get(userId) as
    | {
        id: number;
        employee_id: string;
        name: string;
        email: string;
        investigation_domain: string;
        status: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED';
        is_demo: number;
        job_title: string;
        unit_name: string;
        is_simulated_online: number;
        last_activity_at: string | null;
        created_at: string;
        role: RoleName;
        role_label: string;
        department_id: number;
        department_name: string;
      }
    | undefined;

  if (!row) return null;
  return {
    id: row.id,
    employeeId: row.employee_id,
    name: row.name,
    email: row.email,
    role: row.role,
    roleLabel: row.role_label,
    jobTitle: row.job_title || row.role_label,
    unitName: row.unit_name || undefined,
    departmentId: row.department_id,
    departmentName: row.department_name,
    investigationDomain: row.investigation_domain,
    status: row.status,
    isDemo: Boolean(row.is_demo),
    isSimulatedOnline: Boolean(row.is_simulated_online),
    lastActivityAt: row.last_activity_at,
    createdAt: row.created_at,
  };
}

export async function resolveSessionToken(
  rawToken: string
): Promise<{ user: UserProfile; tokenHash: string } | null> {
  if (!rawToken || rawToken.length < 16) return null;
  const tokenHash = hashToken(rawToken);

  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    const { data: sess, error } = await sb
      .from('sessions')
      .select('user_id, expires_at')
      .eq('token_hash', tokenHash)
      .maybeSingle();

    if (error) {
      throw new Error(`Supabase session resolution failed: ${error.message}`);
    }
    if (!sess) return null;

    if (new Date(sess.expires_at).getTime() <= Date.now()) {
      await sb.from('sessions').delete().eq('token_hash', tokenHash);
      return null;
    }

    const user = await getUserById(Number(sess.user_id));
    if (!user || user.status !== 'ACTIVE') return null;
    return { user, tokenHash };
  }

  const sess = db
    .prepare(`SELECT user_id, expires_at FROM sessions WHERE token_hash = ?`)
    .get(tokenHash) as { user_id: number; expires_at: string } | undefined;

  if (!sess) return null;
  if (new Date(sess.expires_at).getTime() <= Date.now()) {
    db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
    return null;
  }

  const user = await getUserById(sess.user_id);
  if (!user || user.status !== 'ACTIVE') return null;
  return { user, tokenHash };
}

export interface AuthenticatedRequest extends Request {
  user?: UserProfile;
  sessionTokenHash?: string;
}

export function extractTokenFromRequest(req: Request): { token: string | null; viaCookie: boolean } {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return { token, viaCookie: false };
  }
  const cookies = parseCookieHeader(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    return { token: cookies[SESSION_COOKIE_NAME], viaCookie: true };
  }
  return { token: null, viaCookie: false };
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const { token, viaCookie } = extractTokenFromRequest(req);
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    // CSRF check for cookie-authenticated state-changing requests
    if (viaCookie && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const hasCustomHeader = req.headers['x-requested-with'] === 'XMLHttpRequest';
      const origin = req.headers.origin;
      const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
      let originMatches = false;
      if (origin && host) {
        try {
          originMatches = new URL(origin).host === host;
        } catch {
          originMatches = false;
        }
      }
      if (!hasCustomHeader && !originMatches) {
        res.status(403).json({ error: 'CSRF validation failed' });
        return;
      }
    }

    const resolved = await resolveSessionToken(token);
    if (!resolved) {
      res.status(401).json({ error: 'Session expired or account inactive' });
      return;
    }

    req.user = resolved.user;
    req.sessionTokenHash = resolved.tokenHash;

    const now = new Date().toISOString();
    if (isSupabaseConfigured()) {
      const sb = requireSupabaseAdmin();
      await sb.from('users').update({ last_activity_at: now }).eq('id', resolved.user.id);
    } else {
      db.prepare(`UPDATE users SET last_activity_at = ? WHERE id = ?`).run(now, resolved.user.id);
    }
    next();
  } catch (err) {
    next(err);
  }
}

export function requirePermission(action: PermissionAction) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!hasPermission(req.user.role, action)) {
      res.status(403).json({ error: `Permission denied for action: ${action}` });
      return;
    }
    next();
  };
}

export async function recordAuditLog(params: {
  user?: UserProfile | null;
  userEmail?: string;
  roleName?: string;
  action: string;
  entityType: string;
  entityId: string | number;
  details: string;
  ipAddress?: string;
}): Promise<void> {
  const timestamp = new Date().toISOString();

  if (isSupabaseConfigured()) {
    await sbInsert('audit_logs', {
      user_id: params.user?.id ?? null,
      user_email: params.user?.email ?? params.userEmail ?? 'system',
      role_name: params.user?.role ?? params.roleName ?? 'SYSTEM',
      action: params.action,
      entity_type: params.entityType,
      entity_id: String(params.entityId),
      details: params.details,
      ip_address: params.ipAddress ?? '',
      timestamp,
    });
    return;
  }

  db.prepare(
    `INSERT INTO audit_logs (user_id, user_email, role_name, action, entity_type, entity_id, details, ip_address, timestamp)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.user?.id ?? null,
    params.user?.email ?? params.userEmail ?? 'system',
    params.user?.role ?? params.roleName ?? 'SYSTEM',
    params.action,
    params.entityType,
    String(params.entityId),
    params.details,
    params.ipAddress ?? '',
    timestamp
  );
}

export async function canUserAccessCase(user: UserProfile, caseId: number): Promise<boolean> {
  if (user.role === 'SUPER_ADMIN' || user.role === 'CASE_MANAGER') {
    return true;
  }
  if (user.role === 'EVIDENCE_MANAGER') {
    // Evidence Managers can view cases so they can register & manage custody
    return true;
  }

  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    const { data: caseRow } = await sb
      .from('cases')
      .select('created_by, case_manager_id')
      .eq('id', caseId)
      .maybeSingle();
    if (!caseRow) return false;
    if (caseRow.created_by === user.id || caseRow.case_manager_id === user.id) return true;

    const { data: assigned } = await sb
      .from('case_assignments')
      .select('id')
      .eq('case_id', caseId)
      .eq('user_id', user.id)
      .limit(1)
      .maybeSingle();
    if (assigned) return true;

    if (user.role === 'FORENSIC_ANALYST') {
      const { data: reqAssigned } = await sb
        .from('analysis_requests')
        .select('id')
        .eq('case_id', caseId)
        .eq('assigned_analyst_id', user.id)
        .limit(1)
        .maybeSingle();
      if (reqAssigned) return true;
    }

    return false;
  }

  const caseRow = db
    .prepare(`SELECT created_by, case_manager_id FROM cases WHERE id = ?`)
    .get(caseId) as { created_by: number; case_manager_id: number | null } | undefined;
  if (!caseRow) return false;
  if (caseRow.created_by === user.id || caseRow.case_manager_id === user.id) return true;

  const assigned = db
    .prepare(`SELECT 1 FROM case_assignments WHERE case_id = ? AND user_id = ?`)
    .get(caseId, user.id);
  if (assigned) return true;

  if (user.role === 'FORENSIC_ANALYST') {
    const reqAssigned = db
      .prepare(`SELECT 1 FROM analysis_requests WHERE case_id = ? AND assigned_analyst_id = ?`)
      .get(caseId, user.id);
    if (reqAssigned) return true;
  }

  return false;
}
