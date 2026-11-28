import crypto from 'crypto';
import type { Express, Request, Response } from 'express';
import { db } from './db';
import {
  canUserAccessCase,
  clearSessionCookie,
  createSession,
  extractTokenFromRequest,
  getUserById,
  hashPassword,
  hashToken,
  recordAuditLog,
  requireAuth,
  requirePermission,
  resolveSessionToken,
  setSessionCookie,
  verifyPassword,
  type AuthenticatedRequest,
} from './auth';
import { getRecentActivityFeed, recordActivityEvent } from './activity';
import { getDemoStatusPayload } from './demoSimulation';
import { seedDemoWorkspace } from './seed';
import { broadcastEvent } from './ws';
import {
  getSupabaseStorageBucket,
  isSupabaseConfigured,
  requireSupabaseAdmin,
} from './supabase';
import { sbInsert, sbInsertIgnore, sbUpsert } from './supabaseDb';
import {
  allocateEmployeeId,
  allocateSequenceCode,
  asyncHandler,
  authLimiter,
  createNotification,
  getUserNamesMap,
} from './routesShared';
import {
  computeCaseProgress,
  hasPermission,
  parsePositiveIntId,
  VALID_CASE_PRIORITIES,
  VALID_CASE_STATUSES,
} from '../shared/forensicsRules';
import type { CasePriority, CaseStatus, RoleName } from '../shared/types';

export function registerAuthAndCaseRoutes(app: Express): void {
  // =========================================================================
  // HEALTH & BACKEND STATUS
  // =========================================================================
  app.get('/api/health', (_req: Request, res: Response) => {
    const usingSupabase = isSupabaseConfigured();
    res.json({
      ok: true,
      databaseBackend: usingSupabase ? 'supabase-postgres' : 'sqlite',
      storageBackend: usingSupabase ? 'supabase-storage' : 'local-fs',
      storageBucket: usingSupabase ? getSupabaseStorageBucket() : null,
    });
  });

  // =========================================================================
  // AUTH & BOOTSTRAP
  // =========================================================================
  app.get(
    '/api/auth/bootstrap-status',
    asyncHandler(async (_req: Request, res: Response) => {
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: superRole } = await sb
          .from('roles')
          .select('id')
          .eq('name', 'SUPER_ADMIN')
          .maybeSingle();
        const { data: adminRow } = superRole
          ? await sb
              .from('users')
              .select('id')
              .eq('role_id', superRole.id)
              .limit(1)
              .maybeSingle()
          : { data: null };

        const { data: demoSetting } = await sb
          .from('agency_settings')
          .select('value')
          .eq('key', 'demo_mode_enabled')
          .maybeSingle();

        let demoUsers: Array<Record<string, unknown>> = [];
        if (demoSetting?.value === 'true') {
          const { data: rows } = await sb
            .from('users')
            .select(
              'id, employee_id, name, email, job_title, unit_name, roles(name, label), departments(name)'
            )
            .eq('is_demo', true)
            .eq('status', 'ACTIVE')
            .order('employee_id', { ascending: true })
            .order('id', { ascending: true });

          demoUsers = (rows || []).map((r) => {
            const rAny = r as unknown as {
              id: number;
              employee_id: string;
              name: string;
              email: string;
              job_title: string;
              unit_name: string;
              roles: { name: string; label: string } | { name: string; label: string }[] | null;
              departments: { name: string } | { name: string }[] | null;
            };
            const roleObj = Array.isArray(rAny.roles) ? rAny.roles[0] : rAny.roles;
            const deptObj = Array.isArray(rAny.departments) ? rAny.departments[0] : rAny.departments;
            return {
              id: Number(rAny.id),
              employeeId: rAny.employee_id,
              name: rAny.name,
              email: rAny.email,
              role: roleObj?.name || '',
              roleLabel: roleObj?.label || '',
              jobTitle: rAny.job_title,
              unitName: rAny.unit_name,
              departmentName: deptObj?.name || '',
            };
          });
        }

        res.json({
          initialized: Boolean(adminRow),
          demoModeEnabled: demoSetting?.value === 'true',
          demoAccounts: demoUsers,
          geminiConfigured: Boolean(
            process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
          ),
        });
        return;
      }

      const adminExists = db
        .prepare(
          `SELECT u.id FROM users u JOIN roles r ON u.role_id = r.id WHERE r.name = 'SUPER_ADMIN' LIMIT 1`
        )
        .get();
      const demoSetting = db
        .prepare(`SELECT value FROM agency_settings WHERE key = 'demo_mode_enabled'`)
        .get() as { value: string } | undefined;
      const demoUsers =
        demoSetting?.value === 'true'
          ? db
              .prepare(
                `SELECT u.id, u.employee_id as employeeId, u.name, u.email, r.name as role, r.label as roleLabel,
                        u.job_title as jobTitle, u.unit_name as unitName, d.name as departmentName
                 FROM users u
                 JOIN roles r ON u.role_id = r.id
                 JOIN departments d ON u.department_id = d.id
                 WHERE u.is_demo = 1 AND u.status = 'ACTIVE'
                 ORDER BY u.employee_id ASC, u.id ASC`
              )
              .all()
          : [];

      res.json({
        initialized: Boolean(adminExists),
        demoModeEnabled: demoSetting?.value === 'true',
        demoAccounts: demoUsers,
        geminiConfigured: Boolean(
          process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
        ),
      });
    })
  );

  app.post(
    '/api/auth/setup-admin',
    authLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const { name, email, password, agencyName, seedDemo } = req.body as {
        name?: string;
        email?: string;
        password?: string;
        agencyName?: string;
        seedDemo?: boolean;
      };

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: roleRow } = await sb
          .from('roles')
          .select('id')
          .eq('name', 'SUPER_ADMIN')
          .single();
        const { data: adminExists } = roleRow
          ? await sb.from('users').select('id').eq('role_id', roleRow.id).limit(1).maybeSingle()
          : { data: null };
        if (adminExists) {
          res.status(409).json({ error: 'Agency administrator is already provisioned.' });
          return;
        }
        if (!name?.trim() || !email?.trim() || !password || password.length < 8) {
          res.status(400).json({
            error: 'Name, valid email, and a password of at least 8 characters are required.',
          });
          return;
        }
        const { data: deptRow } = await sb
          .from('departments')
          .select('id')
          .eq('code', 'ADM')
          .single();
        const cleanEmail = email.trim().toLowerCase();
        const now = new Date().toISOString();
        const employeeId = await allocateEmployeeId(1);

        const inserted = await sbInsert<{ id: number }>('users', {
          employee_id: employeeId,
          name: name.trim(),
          email: cleanEmail,
          password_hash: hashPassword(password),
          role_id: roleRow!.id,
          department_id: deptRow!.id,
          investigation_domain: 'Agency Governance & Oversight',
          status: 'ACTIVE',
          is_demo: false,
          last_activity_at: now,
          created_at: now,
        });
        const userId = Number(inserted.id);

        if (agencyName?.trim()) {
          await sbUpsert(
            'agency_settings',
            { key: 'agency_name', value: agencyName.trim(), updated_at: now },
            'key'
          );
        }

        if (seedDemo) {
          await seedDemoWorkspace(userId);
        }

        const user = (await getUserById(userId))!;
        const { rawToken, expiresAt } = await createSession(
          userId,
          req.ip || '',
          req.headers['user-agent'] || ''
        );
        setSessionCookie(res, rawToken, expiresAt);

        await recordAuditLog({
          user,
          action: 'INITIAL_ADMIN_PROVISIONED',
          entityType: 'USER',
          entityId: userId,
          details: `Super Admin provisioned${seedDemo ? ' with DEMO DATA workspace' : ''}.`,
          ipAddress: req.ip || '',
        });

        res.status(201).json({ token: rawToken, expiresAt, user });
        return;
      }

      const adminExists = db
        .prepare(
          `SELECT u.id FROM users u JOIN roles r ON u.role_id = r.id WHERE r.name = 'SUPER_ADMIN' LIMIT 1`
        )
        .get();

      if (adminExists) {
        res.status(409).json({ error: 'Agency administrator is already provisioned.' });
        return;
      }

      if (!name?.trim() || !email?.trim() || !password || password.length < 8) {
        res.status(400).json({
          error: 'Name, valid email, and a password of at least 8 characters are required.',
        });
        return;
      }

      const roleRow = db.prepare(`SELECT id FROM roles WHERE name = 'SUPER_ADMIN'`).get() as {
        id: number;
      };
      const deptRow = db.prepare(`SELECT id FROM departments WHERE code = 'ADM'`).get() as {
        id: number;
      };
      const cleanEmail = email.trim().toLowerCase();
      const now = new Date().toISOString();
      const employeeId = await allocateEmployeeId(1);

      const insertRes = db
        .prepare(
          `INSERT INTO users (employee_id, name, email, password_hash, role_id, department_id, investigation_domain, status, is_demo, last_activity_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 'Agency Governance & Oversight', 'ACTIVE', 0, ?, ?)`
        )
        .run(employeeId, name.trim(), cleanEmail, hashPassword(password), roleRow.id, deptRow.id, now, now);

      const userId = Number(insertRes.lastInsertRowid);

      if (agencyName?.trim()) {
        db.prepare(`UPDATE agency_settings SET value = ?, updated_at = ? WHERE key = 'agency_name'`).run(
          agencyName.trim(),
          now
        );
      }

      if (seedDemo) {
        await seedDemoWorkspace(userId);
      }

      const user = (await getUserById(userId))!;
      const { rawToken, expiresAt } = await createSession(
        userId,
        req.ip || '',
        req.headers['user-agent'] || ''
      );
      setSessionCookie(res, rawToken, expiresAt);

      await recordAuditLog({
        user,
        action: 'INITIAL_ADMIN_PROVISIONED',
        entityType: 'USER',
        entityId: userId,
        details: `Super Admin provisioned${seedDemo ? ' with DEMO DATA workspace' : ''}.`,
        ipAddress: req.ip || '',
      });

      res.status(201).json({ token: rawToken, expiresAt, user });
    })
  );

  app.post(
    '/api/auth/login',
    authLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const { email, password } = req.body as { email?: string; password?: string };
      if (!email?.trim() || !password) {
        res.status(400).json({ error: 'Email and password are required.' });
        return;
      }

      const cleanEmail = email.trim().toLowerCase();
      let row: { id: number; password_hash: string; status: string } | undefined;

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data, error } = await sb
          .from('users')
          .select('id, password_hash, status')
          .eq('email', cleanEmail)
          .maybeSingle();
        if (error) throw new Error(`Login lookup failed: ${error.message}`);
        if (data) {
          row = {
            id: Number(data.id),
            password_hash: String(data.password_hash),
            status: String(data.status),
          };
        }
      } else {
        row = db
          .prepare(`SELECT id, password_hash, status FROM users WHERE email = ?`)
          .get(cleanEmail) as
          | { id: number; password_hash: string; status: string }
          | undefined;
      }

      if (!row || !verifyPassword(password, row.password_hash)) {
        await recordAuditLog({
          userEmail: cleanEmail,
          roleName: 'ANONYMOUS',
          action: 'LOGIN_FAILED',
          entityType: 'AUTH',
          entityId: cleanEmail,
          details: 'Invalid email or password attempt.',
          ipAddress: req.ip || '',
        });
        res.status(401).json({ error: 'Invalid credentials.' });
        return;
      }

      if (row.status !== 'ACTIVE') {
        res.status(403).json({
          error: `Account is currently ${row.status.toLowerCase()}. Contact Super Admin.`,
        });
        return;
      }

      const user = (await getUserById(row.id))!;
      const { rawToken, expiresAt } = await createSession(
        user.id,
        req.ip || '',
        req.headers['user-agent'] || ''
      );
      setSessionCookie(res, rawToken, expiresAt);

      await recordAuditLog({
        user,
        action: 'USER_LOGIN',
        entityType: 'SESSION',
        entityId: user.employeeId,
        details: 'Authenticated session started.',
        ipAddress: req.ip || '',
      });

      await recordActivityEvent({
        user,
        action: 'EMPLOYEE_SIGNED_IN',
        details: `${user.name} (${user.roleLabel}) authenticated into the forensic workspace.`,
        entityType: 'SESSION',
        entityId: user.employeeId,
        status: 'ACTIVE',
        isDemo: Boolean(user.isDemo),
        isSimulated: false,
      });

      res.json({ token: rawToken, expiresAt, user });
    })
  );

  app.post(
    '/api/auth/demo-login',
    authLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const { email } = req.body as { email?: string };
      let demoEnabled = false;
      let demoUserId: number | null = null;

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: demoSetting } = await sb
          .from('agency_settings')
          .select('value')
          .eq('key', 'demo_mode_enabled')
          .maybeSingle();
        demoEnabled = demoSetting?.value === 'true';
        if (!demoEnabled) {
          res.status(403).json({ error: 'Demo mode is not enabled on this agency instance.' });
          return;
        }
        if (!email?.trim()) {
          res.status(400).json({ error: 'Demo account email is required.' });
          return;
        }
        const { data: uRow } = await sb
          .from('users')
          .select('id, roles(name)')
          .eq('email', email.trim().toLowerCase())
          .eq('is_demo', true)
          .eq('status', 'ACTIVE')
          .maybeSingle();
        const rawRoles = (uRow as unknown as { roles?: { name: string } | { name: string }[] | null } | null)?.roles;
        const rObj = Array.isArray(rawRoles) ? (rawRoles[0] ?? null) : (rawRoles ?? null);
        if (uRow && rObj && rObj.name !== 'SUPER_ADMIN') {
          demoUserId = Number(uRow.id);
        }
      } else {
        const demoSetting = db
          .prepare(`SELECT value FROM agency_settings WHERE key = 'demo_mode_enabled'`)
          .get() as { value: string } | undefined;
        demoEnabled = demoSetting?.value === 'true';
        if (!demoEnabled) {
          res.status(403).json({ error: 'Demo mode is not enabled on this agency instance.' });
          return;
        }
        if (!email?.trim()) {
          res.status(400).json({ error: 'Demo account email is required.' });
          return;
        }
        const row = db
          .prepare(
            `SELECT u.id, r.name as role FROM users u JOIN roles r ON u.role_id = r.id
             WHERE u.email = ? AND u.is_demo = 1 AND u.status = 'ACTIVE' AND r.name != 'SUPER_ADMIN'`
          )
          .get(email.trim().toLowerCase()) as { id: number; role: string } | undefined;
        demoUserId = row?.id ?? null;
      }

      if (!demoUserId) {
        res.status(404).json({ error: 'Demo staff account not found or inactive.' });
        return;
      }

      const user = (await getUserById(demoUserId))!;
      const { rawToken, expiresAt } = await createSession(
        user.id,
        req.ip || '',
        req.headers['user-agent'] || ''
      );
      setSessionCookie(res, rawToken, expiresAt);

      await recordAuditLog({
        user,
        action: 'DEMO_ROLE_LOGIN',
        entityType: 'SESSION',
        entityId: user.employeeId,
        details: `Signed into DEMO DATA account (${user.jobTitle || user.roleLabel}).`,
        ipAddress: req.ip || '',
      });

      await recordActivityEvent({
        user,
        action: 'DEMO_ACCOUNT_SIGNED_IN',
        details: `${user.name} (${user.jobTitle || user.roleLabel}) started a real interactive demo session.`,
        entityType: 'SESSION',
        entityId: user.employeeId,
        status: 'ACTIVE',
        isDemo: true,
        isSimulated: false,
      });

      res.json({ token: rawToken, expiresAt, user });
    })
  );

  app.post(
    '/api/auth/logout',
    asyncHandler(async (req: Request, res: Response) => {
      const { token } = extractTokenFromRequest(req);
      if (token) {
        const resolved = await resolveSessionToken(token);
        const tokenHash = hashToken(token);
        if (isSupabaseConfigured()) {
          const sb = requireSupabaseAdmin();
          await sb.from('sessions').delete().eq('token_hash', tokenHash);
        } else {
          db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
        }
        if (resolved) {
          await recordAuditLog({
            user: resolved.user,
            action: 'USER_LOGOUT',
            entityType: 'SESSION',
            entityId: resolved.user.employeeId,
            details: 'Session terminated by user.',
            ipAddress: req.ip || '',
          });
        }
      }
      clearSessionCookie(res);
      res.json({ ok: true });
    })
  );

  app.get(
    '/api/auth/me',
    asyncHandler(async (req: Request, res: Response) => {
      const { token } = extractTokenFromRequest(req);
      if (!token) {
        res.json({ authenticated: false, token: null, user: null });
        return;
      }
      const resolved = await resolveSessionToken(token);
      if (!resolved) {
        clearSessionCookie(res);
        res.json({ authenticated: false, token: null, user: null });
        return;
      }
      res.json({ authenticated: true, token, user: resolved.user });
    })
  );

  app.post(
    '/api/auth/forgot-password',
    authLimiter,
    asyncHandler(async (req: Request, res: Response) => {
      const { email } = req.body as { email?: string };
      if (!email?.trim()) {
        res.status(400).json({ error: 'Account email is required.' });
        return;
      }
      const cleanEmail = email.trim().toLowerCase();

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: userRow } = await sb
          .from('users')
          .select('id, name, email')
          .eq('email', cleanEmail)
          .eq('status', 'ACTIVE')
          .maybeSingle();

        if (userRow) {
          const resetToken = crypto.randomBytes(16).toString('hex');
          const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
          await sbInsert('password_resets', {
            user_id: Number(userRow.id),
            token_hash: hashToken(resetToken),
            expires_at: expiresAt,
            created_at: new Date().toISOString(),
          });
          const { data: roleRow } = await sb
            .from('roles')
            .select('id')
            .eq('name', 'SUPER_ADMIN')
            .maybeSingle();
          const { data: admins } = roleRow
            ? await sb
                .from('users')
                .select('id')
                .eq('role_id', roleRow.id)
                .eq('status', 'ACTIVE')
            : { data: [] as Array<{ id: number }> };
          for (const a of admins || []) {
            await createNotification({
              userId: Number(a.id),
              title: 'Password Reset Requested',
              message: `${userRow.name} (${userRow.email}) requested a password recovery token.`,
              category: 'SECURITY',
            });
          }
          await recordAuditLog({
            userEmail: cleanEmail,
            roleName: 'USER',
            action: 'PASSWORD_RESET_REQUESTED',
            entityType: 'USER',
            entityId: Number(userRow.id),
            details: 'Password recovery request logged and routed to Super Admin.',
            ipAddress: req.ip || '',
          });
        }
      } else {
        const userRow = db
          .prepare(`SELECT id, name, email FROM users WHERE email = ? AND status = 'ACTIVE'`)
          .get(cleanEmail) as { id: number; name: string; email: string } | undefined;

        if (userRow) {
          const resetToken = crypto.randomBytes(16).toString('hex');
          const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
          db.prepare(
            `INSERT INTO password_resets (user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)`
          ).run(userRow.id, hashToken(resetToken), expiresAt, new Date().toISOString());

          const admins = db
            .prepare(
              `SELECT u.id FROM users u JOIN roles r ON u.role_id = r.id WHERE r.name = 'SUPER_ADMIN' AND u.status = 'ACTIVE'`
            )
            .all() as Array<{ id: number }>;
          for (const a of admins) {
            await createNotification({
              userId: a.id,
              title: 'Password Reset Requested',
              message: `${userRow.name} (${userRow.email}) requested a password recovery token.`,
              category: 'SECURITY',
            });
          }
          await recordAuditLog({
            userEmail: cleanEmail,
            roleName: 'USER',
            action: 'PASSWORD_RESET_REQUESTED',
            entityType: 'USER',
            entityId: userRow.id,
            details: 'Password recovery request logged and routed to Super Admin.',
            ipAddress: req.ip || '',
          });
        }
      }

      res.json({
        ok: true,
        message:
          'If an active employee account matches that email, a password recovery request has been logged for agency administrator approval or token issuance.',
      });
    })
  );

  app.post(
    '/api/auth/change-password',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const { currentPassword, newPassword } = req.body as {
        currentPassword?: string;
        newPassword?: string;
      };
      if (!currentPassword || !newPassword || newPassword.length < 8) {
        res
          .status(400)
          .json({ error: 'Current password and new password (min 8 chars) required.' });
        return;
      }

      let passwordHash: string | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('users')
          .select('password_hash')
          .eq('id', req.user!.id)
          .single();
        passwordHash = data?.password_hash;
      } else {
        const row = db
          .prepare(`SELECT password_hash FROM users WHERE id = ?`)
          .get(req.user!.id) as { password_hash: string };
        passwordHash = row?.password_hash;
      }

      if (!passwordHash || !verifyPassword(currentPassword, passwordHash)) {
        res.status(401).json({ error: 'Current password is incorrect.' });
        return;
      }

      const nextHash = hashPassword(newPassword);
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        await sb.from('users').update({ password_hash: nextHash }).eq('id', req.user!.id);
      } else {
        db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(nextHash, req.user!.id);
      }

      await recordAuditLog({
        user: req.user,
        action: 'PASSWORD_CHANGED',
        entityType: 'USER',
        entityId: req.user!.id,
        details: 'User updated account password.',
        ipAddress: req.ip || '',
      });
      res.json({ ok: true });
    })
  );

  // =========================================================================
  // DASHBOARD & GLOBAL SEARCH
  // =========================================================================
  app.get(
    '/api/dashboard/overview',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const user = req.user!;

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const [
          usersMap,
          { data: casesRaw },
          { data: allUsersRaw },
          { data: evRaw },
          { data: analysesRaw },
          { data: reqsRaw },
          { data: assignmentsRaw },
          { data: tasksRaw },
          auditRes,
          feedAll,
          demoSnapshot,
        ] = await Promise.all([
          getUserNamesMap(),
          sb.from('cases').select('*').order('updated_at', { ascending: false }),
          sb
            .from('users')
            .select(
              'id, employee_id, name, department_id, job_title, unit_name, is_demo, is_simulated_online, status, last_activity_at, roles(name, label), departments(name)'
            )
            .order('is_demo', { ascending: true })
            .order('id', { ascending: true }),
          sb.from('evidence').select('*').order('created_at', { ascending: false }),
          sb.from('analysis_results').select('*').order('created_at', { ascending: false }),
          sb
            .from('analysis_requests')
            .select('*')
            .in('status', ['PENDING', 'IN_PROGRESS'])
            .order('created_at', { ascending: false }),
          sb.from('case_assignments').select('case_id, user_id').order('case_id', { ascending: false }),
          sb.from('tasks').select('*').order('created_at', { ascending: false }),
          user.role === 'SUPER_ADMIN' || user.role === 'CASE_MANAGER'
            ? sb.from('audit_logs').select('*').order('id', { ascending: false }).limit(12)
            : sb
                .from('audit_logs')
                .select('*')
                .eq('user_id', user.id)
                .order('id', { ascending: false })
                .limit(12),
          getRecentActivityFeed({ limit: 40 }),
          user.role === 'SUPER_ADMIN' ? getDemoStatusPayload() : Promise.resolve(null),
        ]);

        const allCases = (casesRaw || []).map((c) => ({
          ...c,
          created_by_name: usersMap.get(Number(c.created_by))?.name || null,
          case_manager_name: c.case_manager_id
            ? usersMap.get(Number(c.case_manager_id))?.name || null
            : null,
        }));

        const accessibleCases: Array<Record<string, unknown>> = [];
        for (const c of allCases) {
          if (await canUserAccessCase(user, Number(c.id))) {
            accessibleCases.push(c);
          }
        }
        const accessibleCaseIds = new Set(accessibleCases.map((c) => Number(c.id)));
        const caseById = new Map(allCases.map((c) => [Number(c.id), c]));

        const totalEmployees = (allUsersRaw || []).filter((u) => u.status === 'ACTIVE').length;
        const activeInvestigators = (allUsersRaw || []).filter((u) => {
          const rawRoles = (u as unknown as { roles?: { name: string } | { name: string }[] | null }).roles;
          const rObj = Array.isArray(rawRoles) ? (rawRoles[0] ?? null) : (rawRoles ?? null);
          return u.status === 'ACTIVE' && rObj?.name === 'INVESTIGATOR';
        }).length;

        const activeCases = accessibleCases.filter(
          (c) => c.status !== 'CLOSED' && c.status !== 'ARCHIVED'
        ).length;
        const pendingCases = accessibleCases.filter(
          (c) => c.status === 'NEW' || c.status === 'UNDER_REVIEW'
        ).length;
        const completedCases = accessibleCases.filter(
          (c) => c.status === 'CLOSED' || c.status === 'REPORT_SUBMITTED'
        ).length;
        const criticalAlerts = accessibleCases.filter(
          (c) => c.priority === 'CRITICAL' && c.status !== 'CLOSED' && c.status !== 'ARCHIVED'
        ).length;

        const todayStr = new Date().toISOString().slice(0, 10);
        const overdueInvestigations = accessibleCases.filter(
          (c) =>
            c.deadline &&
            String(c.deadline) < todayStr &&
            c.status !== 'CLOSED' &&
            c.status !== 'ARCHIVED'
        ).length;

        const visibleEvidence = (evRaw || [])
          .filter((e) => accessibleCaseIds.has(Number(e.case_id)))
          .map((e) => {
            const c = caseById.get(Number(e.case_id));
            return {
              ...e,
              case_number: c?.case_number || '',
              case_title: c?.title || '',
              custodian_name: usersMap.get(Number(e.current_custodian_id))?.name || '',
            };
          });

        const visibleAnalyses = (analysesRaw || []).filter((a) =>
          accessibleCaseIds.has(Number(a.case_id))
        );

        const evById = new Map((evRaw || []).map((e) => [Number(e.id), e]));
        const pendingRequests = (reqsRaw || [])
          .filter((r) => accessibleCaseIds.has(Number(r.case_id)))
          .map((r) => {
            const e = evById.get(Number(r.evidence_id));
            const c = caseById.get(Number(r.case_id));
            return {
              ...r,
              evidence_code: e?.evidence_code || '',
              evidence_title: e?.title || '',
              case_number: c?.case_number || '',
            };
          });

        const priorityMap: Record<string, number> = { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 };
        const statusMap: Record<string, number> = {};
        for (const c of accessibleCases) {
          const p = String(c.priority);
          const s = String(c.status);
          priorityMap[p] = (priorityMap[p] ?? 0) + 1;
          statusMap[s] = (statusMap[s] ?? 0) + 1;
        }
        const evidenceCatMap: Record<string, number> = {};
        for (const e of visibleEvidence) {
          const cat = String((e as { category?: string }).category || '');
          evidenceCatMap[cat] = (evidenceCatMap[cat] ?? 0) + 1;
        }

        const taskOrder: Record<string, number> = {
          IN_PROGRESS: 1,
          REVIEW: 2,
          OPEN: 3,
          BLOCKED: 4,
          COMPLETED: 5,
        };
        const workloadRows = (allUsersRaw || []).map((emp) => {
          const rawRoles = (emp as unknown as { roles?: { name: string; label: string } | { name: string; label: string }[] | null }).roles;
          const rObj = Array.isArray(rawRoles) ? (rawRoles[0] ?? null) : (rawRoles ?? null);
          const rawDepts = (emp as unknown as { departments?: { name: string } | { name: string }[] | null }).departments;
          const dObj = Array.isArray(rawDepts) ? (rawDepts[0] ?? null) : (rawDepts ?? null);
          const empId = Number(emp.id);
          const empAssigns = (assignmentsRaw || []).filter((a) => Number(a.user_id) === empId);
          const assignedCaseObj = empAssigns[0]
            ? caseById.get(Number(empAssigns[0].case_id))
            : undefined;
          const empTasks = (tasksRaw || [])
            .filter((t) => Number(t.assigned_to) === empId)
            .sort(
              (a, b) =>
                (taskOrder[String(a.status)] || 5) - (taskOrder[String(b.status)] || 5) ||
                Number(b.id) - Number(a.id)
            );
          const currentTask = empTasks[0];

          return {
            id: empId,
            employee_id: emp.employee_id,
            name: emp.name,
            department: dObj?.name || '',
            role: rObj?.name || '',
            role_label: rObj?.label || '',
            job_title: emp.job_title,
            unit_name: emp.unit_name,
            is_demo: Boolean(emp.is_demo),
            is_simulated_online: Boolean(emp.is_simulated_online),
            status: emp.status,
            last_activity_at: emp.last_activity_at,
            assigned_cases: empAssigns.length,
            active_tasks: empTasks.filter((t) => t.status !== 'COMPLETED').length,
            assigned_case_id: assignedCaseObj ? Number(assignedCaseObj.id) : null,
            assigned_case_number: assignedCaseObj ? String(assignedCaseObj.case_number) : null,
            current_task_title: currentTask?.title ?? null,
            current_task_status: currentTask?.status ?? null,
          };
        });

        const activityFeed =
          user.role === 'SUPER_ADMIN' || user.role === 'CASE_MANAGER'
            ? feedAll
            : feedAll.filter(
                (a) => a.userId === user.id || (a.caseId !== null && accessibleCaseIds.has(a.caseId))
              );

        const myTasks = (tasksRaw || [])
          .filter(
            (t) =>
              Number(t.assigned_to) === user.id ||
              user.role === 'SUPER_ADMIN' ||
              user.role === 'CASE_MANAGER'
          )
          .slice(0, 8)
          .map((t) => {
            const c = caseById.get(Number(t.case_id));
            return {
              ...t,
              case_number: c?.case_number || '',
              case_title: c?.title || '',
            };
          });

        res.json({
          stats: {
            totalEmployees,
            activeInvestigators,
            activeCases,
            pendingCases,
            completedCases,
            evidenceUploaded: visibleEvidence.length,
            analysesCompleted: visibleAnalyses.length,
            criticalAlerts,
            overdueInvestigations,
            pendingForensicRequests: pendingRequests.length,
          },
          charts: {
            casePriority: Object.entries(priorityMap).map(([name, value]) => ({ name, value })),
            caseStatus: Object.entries(statusMap).map(([name, value]) => ({ name, value })),
            evidenceCategory: Object.entries(evidenceCatMap).map(([name, value]) => ({
              name,
              value,
            })),
            workload: workloadRows,
          },
          recentEvidence: visibleEvidence.slice(0, 6),
          pendingRequests: pendingRequests.slice(0, 6),
          recentActivity: auditRes.data || [],
          activityFeed,
          demoSnapshot,
          myTasks,
          employeeMonitor:
            user.role === 'SUPER_ADMIN' || user.role === 'CASE_MANAGER' ? workloadRows : [],
        });
        return;
      }

      // SQLite branch
      const allCases = db
        .prepare(
          `SELECT c.*, u1.name as created_by_name, u2.name as case_manager_name
           FROM cases c
           LEFT JOIN users u1 ON c.created_by = u1.id
           LEFT JOIN users u2 ON c.case_manager_id = u2.id
           ORDER BY c.updated_at DESC`
        )
        .all() as Array<Record<string, unknown>>;

      const accessibleCases: Array<Record<string, unknown>> = [];
      for (const c of allCases) {
        if (await canUserAccessCase(user, Number(c.id))) {
          accessibleCases.push(c);
        }
      }
      const accessibleCaseIds = new Set(accessibleCases.map((c) => Number(c.id)));

      const totalEmployees = (
        db.prepare(`SELECT COUNT(*) as c FROM users WHERE status = 'ACTIVE'`).get() as { c: number }
      ).c;
      const activeInvestigators = (
        db
          .prepare(
            `SELECT COUNT(*) as c FROM users u JOIN roles r ON u.role_id = r.id
             WHERE r.name = 'INVESTIGATOR' AND u.status = 'ACTIVE'`
          )
          .get() as { c: number }
      ).c;

      const activeCases = accessibleCases.filter(
        (c) => c.status !== 'CLOSED' && c.status !== 'ARCHIVED'
      ).length;
      const pendingCases = accessibleCases.filter(
        (c) => c.status === 'NEW' || c.status === 'UNDER_REVIEW'
      ).length;
      const completedCases = accessibleCases.filter(
        (c) => c.status === 'CLOSED' || c.status === 'REPORT_SUBMITTED'
      ).length;
      const criticalAlerts = accessibleCases.filter(
        (c) => c.priority === 'CRITICAL' && c.status !== 'CLOSED' && c.status !== 'ARCHIVED'
      ).length;

      const todayStr = new Date().toISOString().slice(0, 10);
      const overdueInvestigations = accessibleCases.filter(
        (c) =>
          c.deadline &&
          String(c.deadline) < todayStr &&
          c.status !== 'CLOSED' &&
          c.status !== 'ARCHIVED'
      ).length;

      const allEvidence = db
        .prepare(
          `SELECT e.*, c.case_number, c.title as case_title, u.name as custodian_name
           FROM evidence e
           JOIN cases c ON e.case_id = c.id
           JOIN users u ON e.current_custodian_id = u.id
           ORDER BY e.created_at DESC`
        )
        .all() as Array<Record<string, unknown>>;
      const visibleEvidence = allEvidence.filter((e) => accessibleCaseIds.has(Number(e.case_id)));

      const allAnalyses = db
        .prepare(`SELECT * FROM analysis_results ORDER BY created_at DESC`)
        .all() as Array<Record<string, unknown>>;
      const visibleAnalyses = allAnalyses.filter((a) => accessibleCaseIds.has(Number(a.case_id)));

      const pendingRequests = db
        .prepare(
          `SELECT ar.*, e.evidence_code, e.title as evidence_title, c.case_number
           FROM analysis_requests ar
           JOIN evidence e ON ar.evidence_id = e.id
           JOIN cases c ON ar.case_id = c.id
           WHERE ar.status IN ('PENDING','IN_PROGRESS')
           ORDER BY ar.created_at DESC`
        )
        .all() as Array<Record<string, unknown>>;

      const priorityMap: Record<string, number> = { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 };
      const statusMap: Record<string, number> = {};
      for (const c of accessibleCases) {
        const p = String(c.priority);
        const s = String(c.status);
        priorityMap[p] = (priorityMap[p] ?? 0) + 1;
        statusMap[s] = (statusMap[s] ?? 0) + 1;
      }

      const evidenceCatMap: Record<string, number> = {};
      for (const e of visibleEvidence) {
        const cat = String(e.category);
        evidenceCatMap[cat] = (evidenceCatMap[cat] ?? 0) + 1;
      }

      const workloadRaw = db
        .prepare(
          `SELECT u.id, u.employee_id, u.name, d.name as department, r.name as role, r.label as role_label,
                  u.job_title, u.unit_name, u.is_demo, u.is_simulated_online,
                  u.status, u.last_activity_at,
                  (SELECT COUNT(*) FROM case_assignments ca WHERE ca.user_id = u.id) as assigned_cases,
                  (SELECT COUNT(*) FROM tasks t WHERE t.assigned_to = u.id AND t.status != 'COMPLETED') as active_tasks
           FROM users u
           JOIN departments d ON u.department_id = d.id
           JOIN roles r ON u.role_id = r.id
           ORDER BY u.is_demo ASC, u.id ASC`
        )
        .all() as Array<Record<string, unknown>>;

      const workloadRows = workloadRaw.map((emp) => {
        const assignedCase = db
          .prepare(
            `SELECT c.id, c.case_number
             FROM case_assignments ca JOIN cases c ON ca.case_id = c.id
             WHERE ca.user_id = ?
             ORDER BY c.id DESC LIMIT 1`
          )
          .get(emp.id) as { id: number; case_number: string } | undefined;

        const currentTask = db
          .prepare(
            `SELECT t.title, t.status
             FROM tasks t
             WHERE t.assigned_to = ?
             ORDER BY CASE t.status WHEN 'IN_PROGRESS' THEN 1 WHEN 'REVIEW' THEN 2 WHEN 'OPEN' THEN 3 WHEN 'BLOCKED' THEN 4 ELSE 5 END, t.id DESC
             LIMIT 1`
          )
          .get(emp.id) as { title: string; status: string } | undefined;

        return {
          ...emp,
          is_demo: Boolean(emp.is_demo),
          is_simulated_online: Boolean(emp.is_simulated_online),
          assigned_case_id: assignedCase?.id ?? null,
          assigned_case_number: assignedCase?.case_number ?? null,
          current_task_title: currentTask?.title ?? null,
          current_task_status: currentTask?.status ?? null,
        };
      });

      const recentAudit =
        user.role === 'SUPER_ADMIN' || user.role === 'CASE_MANAGER'
          ? db.prepare(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT 12`).all()
          : db
              .prepare(`SELECT * FROM audit_logs WHERE user_id = ? ORDER BY id DESC LIMIT 12`)
              .all(user.id);

      const feedAll = await getRecentActivityFeed({ limit: 40 });
      const activityFeed =
        user.role === 'SUPER_ADMIN' || user.role === 'CASE_MANAGER'
          ? feedAll
          : feedAll.filter(
              (a) => a.userId === user.id || (a.caseId !== null && accessibleCaseIds.has(a.caseId))
            );

      const myTasks = db
        .prepare(
          `SELECT t.*, c.case_number, c.title as case_title
           FROM tasks t
           JOIN cases c ON t.case_id = c.id
           WHERE t.assigned_to = ? OR ? IN ('SUPER_ADMIN','CASE_MANAGER')
           ORDER BY t.created_at DESC LIMIT 8`
        )
        .all(user.id, user.role);

      const demoSnapshot = user.role === 'SUPER_ADMIN' ? await getDemoStatusPayload() : null;

      res.json({
        stats: {
          totalEmployees,
          activeInvestigators,
          activeCases,
          pendingCases,
          completedCases,
          evidenceUploaded: visibleEvidence.length,
          analysesCompleted: visibleAnalyses.length,
          criticalAlerts,
          overdueInvestigations,
          pendingForensicRequests: pendingRequests.filter((r) =>
            accessibleCaseIds.has(Number(r.case_id))
          ).length,
        },
        charts: {
          casePriority: Object.entries(priorityMap).map(([name, value]) => ({ name, value })),
          caseStatus: Object.entries(statusMap).map(([name, value]) => ({ name, value })),
          evidenceCategory: Object.entries(evidenceCatMap).map(([name, value]) => ({
            name,
            value,
          })),
          workload: workloadRows,
        },
        recentEvidence: visibleEvidence.slice(0, 6),
        pendingRequests: pendingRequests
          .filter((r) => accessibleCaseIds.has(Number(r.case_id)))
          .slice(0, 6),
        recentActivity: recentAudit,
        activityFeed,
        demoSnapshot,
        myTasks,
        employeeMonitor:
          user.role === 'SUPER_ADMIN' || user.role === 'CASE_MANAGER' ? workloadRows : [],
      });
    })
  );

  app.get(
    '/api/search',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const q = String(req.query.q || '').trim();
      if (!q) {
        res.json({ cases: [], evidence: [], employees: [], reports: [] });
        return;
      }
      const user = req.user!;

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const qLower = q.toLowerCase();

        const [{ data: casesAll }, { data: evAll }, { data: rptAll }] = await Promise.all([
          sb
            .from('cases')
            .select('id, case_number, title, incident_location, incident_category, status, priority')
            .order('id', { ascending: false })
            .limit(100),
          sb
            .from('evidence')
            .select('id, evidence_code, title, category, case_id, collection_location, status, cases(case_number)')
            .order('id', { ascending: false })
            .limit(100),
          sb
            .from('reports')
            .select('id, report_number, title, report_type, case_id, cases(case_number)')
            .order('id', { ascending: false })
            .limit(100),
        ]);

        const cases: Array<Record<string, unknown>> = [];
        for (const c of casesAll || []) {
          const hay = `${c.case_number} ${c.title} ${c.incident_location} ${c.incident_category}`.toLowerCase();
          if (hay.includes(qLower) && (await canUserAccessCase(user, Number(c.id)))) {
            cases.push({
              id: Number(c.id),
              caseNumber: c.case_number,
              title: c.title,
              incidentLocation: c.incident_location,
              status: c.status,
              priority: c.priority,
            });
            if (cases.length >= 15) break;
          }
        }

        const evidence: Array<Record<string, unknown>> = [];
        for (const e of evAll || []) {
          const hay = `${e.evidence_code} ${e.title} ${e.category} ${e.collection_location}`.toLowerCase();
          if (hay.includes(qLower) && (await canUserAccessCase(user, Number(e.case_id)))) {
            const rawCases = (e as unknown as { cases?: { case_number: string } | { case_number: string }[] | null }).cases;
            const cObj = Array.isArray(rawCases) ? (rawCases[0] ?? null) : (rawCases ?? null);
            evidence.push({
              id: Number(e.id),
              evidenceCode: e.evidence_code,
              title: e.title,
              category: e.category,
              caseId: Number(e.case_id),
              caseNumber: cObj?.case_number || '',
              status: e.status,
            });
            if (evidence.length >= 15) break;
          }
        }

        let employees: Array<Record<string, unknown>> = [];
        if (hasPermission(user.role, 'employees:view')) {
          const { data: emps } = await sb
            .from('users')
            .select('id, employee_id, name, email, roles(label), departments(name)')
            .limit(100);
          employees = (emps || [])
            .filter((u) => `${u.name} ${u.employee_id} ${u.email}`.toLowerCase().includes(qLower))
            .slice(0, 10)
            .map((u) => {
              const rawRoles = (u as unknown as { roles?: { label: string } | { label: string }[] | null }).roles;
              const rObj = Array.isArray(rawRoles) ? (rawRoles[0] ?? null) : (rawRoles ?? null);
              const rawDepts = (u as unknown as { departments?: { name: string } | { name: string }[] | null }).departments;
              const dObj = Array.isArray(rawDepts) ? (rawDepts[0] ?? null) : (rawDepts ?? null);
              return {
                id: Number(u.id),
                employeeId: u.employee_id,
                name: u.name,
                email: u.email,
                roleLabel: rObj?.label || '',
                departmentName: dObj?.name || '',
              };
            });
        }

        const reports: Array<Record<string, unknown>> = [];
        for (const r of rptAll || []) {
          const hay = `${r.report_number} ${r.title}`.toLowerCase();
          if (hay.includes(qLower) && (await canUserAccessCase(user, Number(r.case_id)))) {
            const rawCases = (r as unknown as { cases?: { case_number: string } | { case_number: string }[] | null }).cases;
            const cObj = Array.isArray(rawCases) ? (rawCases[0] ?? null) : (rawCases ?? null);
            reports.push({
              id: Number(r.id),
              reportNumber: r.report_number,
              title: r.title,
              reportType: r.report_type,
              caseId: Number(r.case_id),
              caseNumber: cObj?.case_number || '',
            });
            if (reports.length >= 10) break;
          }
        }

        res.json({ cases, evidence, employees, reports });
        return;
      }

      const like = `%${q}%`;
      const casesRaw = db
        .prepare(
          `SELECT id, case_number as caseNumber, title, incident_location as incidentLocation, status, priority
           FROM cases
           WHERE case_number LIKE ? OR title LIKE ? OR incident_location LIKE ? OR incident_category LIKE ?
           ORDER BY id DESC LIMIT 15`
        )
        .all(like, like, like, like) as Array<{ id: number }>;
      const cases = [];
      for (const c of casesRaw) {
        if (await canUserAccessCase(user, c.id)) cases.push(c);
      }

      const evidenceRaw = db
        .prepare(
          `SELECT e.id, e.evidence_code as evidenceCode, e.title, e.category, e.case_id as caseId, c.case_number as caseNumber, e.status
           FROM evidence e JOIN cases c ON e.case_id = c.id
           WHERE e.evidence_code LIKE ? OR e.title LIKE ? OR e.category LIKE ? OR e.collection_location LIKE ?
           ORDER BY e.id DESC LIMIT 15`
        )
        .all(like, like, like, like) as Array<{ caseId: number }>;
      const evidence = [];
      for (const e of evidenceRaw) {
        if (await canUserAccessCase(user, e.caseId)) evidence.push(e);
      }

      const employees = hasPermission(user.role, 'employees:view')
        ? db
            .prepare(
              `SELECT u.id, u.employee_id as employeeId, u.name, u.email, r.label as roleLabel, d.name as departmentName
               FROM users u JOIN roles r ON u.role_id = r.id JOIN departments d ON u.department_id = d.id
               WHERE u.name LIKE ? OR u.employee_id LIKE ? OR u.email LIKE ?
               LIMIT 10`
            )
            .all(like, like, like)
        : [];

      const reportsRaw = db
        .prepare(
          `SELECT r.id, r.report_number as reportNumber, r.title, r.report_type as reportType, r.case_id as caseId, c.case_number as caseNumber
           FROM reports r JOIN cases c ON r.case_id = c.id
           WHERE r.report_number LIKE ? OR r.title LIKE ?
           LIMIT 10`
        )
        .all(like, like) as Array<{ caseId: number }>;
      const reports = [];
      for (const r of reportsRaw) {
        if (await canUserAccessCase(user, r.caseId)) reports.push(r);
      }

      res.json({ cases, evidence, employees, reports });
    })
  );

  // =========================================================================
  // CASES & CASE DETAILS
  // =========================================================================
  app.get(
    '/api/cases',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const user = req.user!;
      const { status, priority, search, dateFrom, dateTo } = req.query as Record<string, string>;

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        let query = sb.from('cases').select('*').order('updated_at', { ascending: false });
        if (status && status !== 'ALL') query = query.eq('status', status);
        if (priority && priority !== 'ALL') query = query.eq('priority', priority);
        if (dateFrom) query = query.gte('incident_date', dateFrom);
        if (dateTo) query = query.lte('incident_date', dateTo);

        const [{ data: rows }, usersMap, { data: evRows }, { data: taskRows }, { data: assignRows }] =
          await Promise.all([
            query,
            getUserNamesMap(),
            sb.from('evidence').select('id, case_id'),
            sb.from('tasks').select('id, case_id, status'),
            sb.from('case_assignments').select('case_id, user_id'),
          ]);

        const qLower = search?.trim().toLowerCase() || '';
        const filteredRows = (rows || []).filter((r) => {
          if (!qLower) return true;
          return `${r.case_number} ${r.title} ${r.incident_location} ${r.incident_category}`
            .toLowerCase()
            .includes(qLower);
        });

        const out: Array<Record<string, unknown>> = [];
        for (const r of filteredRows) {
          const cid = Number(r.id);
          if (!(await canUserAccessCase(user, cid))) continue;

          const caseAssigns = (assignRows || [])
            .filter((a) => Number(a.case_id) === cid)
            .map((a) => {
              const u = usersMap.get(Number(a.user_id));
              return {
                user_id: Number(a.user_id),
                name: u?.name || '',
                role: (u?.role || '') as RoleName,
              };
            });
          const inv = caseAssigns.find((a) => a.role === 'INVESTIGATOR');
          const ana = caseAssigns.find((a) => a.role === 'FORENSIC_ANALYST');

          out.push({
            id: cid,
            caseNumber: r.case_number,
            title: r.title,
            description: r.description,
            incidentCategory: r.incident_category,
            incidentDate: r.incident_date,
            incidentLocation: r.incident_location,
            priority: r.priority,
            status: r.status,
            deadline: r.deadline,
            createdBy: Number(r.created_by),
            createdByName: usersMap.get(Number(r.created_by))?.name ?? null,
            caseManagerId: r.case_manager_id != null ? Number(r.case_manager_id) : null,
            caseManagerName:
              r.case_manager_id != null
                ? usersMap.get(Number(r.case_manager_id))?.name ?? null
                : null,
            isDemo: Boolean(r.is_demo),
            createdAt: r.created_at,
            updatedAt: r.updated_at,
            evidenceCount: (evRows || []).filter((e) => Number(e.case_id) === cid).length,
            openTasksCount: (taskRows || []).filter(
              (t) => Number(t.case_id) === cid && t.status !== 'COMPLETED'
            ).length,
            assignedInvestigatorId: inv?.user_id ?? null,
            assignedInvestigatorName: inv?.name ?? null,
            assignedAnalystId: ana?.user_id ?? null,
            assignedAnalystName: ana?.name ?? null,
          });
        }
        res.json(out);
        return;
      }

      let sql = `
        SELECT c.*,
               u1.name as created_by_name,
               u2.name as case_manager_name,
               (SELECT COUNT(*) FROM evidence e WHERE e.case_id = c.id) as evidence_count,
               (SELECT COUNT(*) FROM tasks t WHERE t.case_id = c.id AND t.status != 'COMPLETED') as open_tasks_count
        FROM cases c
        LEFT JOIN users u1 ON c.created_by = u1.id
        LEFT JOIN users u2 ON c.case_manager_id = u2.id
        WHERE 1=1
      `;
      const params: unknown[] = [];
      if (status && status !== 'ALL') {
        sql += ` AND c.status = ?`;
        params.push(status);
      }
      if (priority && priority !== 'ALL') {
        sql += ` AND c.priority = ?`;
        params.push(priority);
      }
      if (dateFrom) {
        sql += ` AND c.incident_date >= ?`;
        params.push(dateFrom);
      }
      if (dateTo) {
        sql += ` AND c.incident_date <= ?`;
        params.push(dateTo);
      }
      if (search?.trim()) {
        const like = `%${search.trim()}%`;
        sql += ` AND (c.case_number LIKE ? OR c.title LIKE ? OR c.incident_location LIKE ? OR c.incident_category LIKE ?)`;
        params.push(like, like, like, like);
      }
      sql += ` ORDER BY c.updated_at DESC`;

      const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
      const filtered: Array<Record<string, unknown>> = [];
      for (const r of rows) {
        if (!(await canUserAccessCase(user, Number(r.id)))) continue;
        const assignments = db
          .prepare(
            `SELECT ca.user_id, u.name, r.name as role
             FROM case_assignments ca
             JOIN users u ON ca.user_id = u.id
             JOIN roles r ON u.role_id = r.id
             WHERE ca.case_id = ?`
          )
          .all(r.id) as Array<{ user_id: number; name: string; role: RoleName }>;

        const inv = assignments.find((a) => a.role === 'INVESTIGATOR');
        const ana = assignments.find((a) => a.role === 'FORENSIC_ANALYST');

        filtered.push({
          id: r.id,
          caseNumber: r.case_number,
          title: r.title,
          description: r.description,
          incidentCategory: r.incident_category,
          incidentDate: r.incident_date,
          incidentLocation: r.incident_location,
          priority: r.priority,
          status: r.status,
          deadline: r.deadline,
          createdBy: r.created_by,
          createdByName: r.created_by_name,
          caseManagerId: r.case_manager_id,
          caseManagerName: r.case_manager_name,
          isDemo: Boolean(r.is_demo),
          createdAt: r.created_at,
          updatedAt: r.updated_at,
          evidenceCount: r.evidence_count,
          openTasksCount: r.open_tasks_count,
          assignedInvestigatorId: inv?.user_id ?? null,
          assignedInvestigatorName: inv?.name ?? null,
          assignedAnalystId: ana?.user_id ?? null,
          assignedAnalystName: ana?.name ?? null,
        });
      }

      res.json(filtered);
    })
  );

  app.post(
    '/api/cases',
    requireAuth,
    requirePermission('cases:create'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const {
        title,
        description,
        incidentCategory,
        incidentDate,
        incidentLocation,
        priority,
        deadline,
        caseManagerId,
        assignedInvestigatorId,
        assignedAnalystId,
      } = req.body as {
        title?: string;
        description?: string;
        incidentCategory?: string;
        incidentDate?: string;
        incidentLocation?: string;
        priority?: CasePriority;
        deadline?: string;
        caseManagerId?: number;
        assignedInvestigatorId?: number;
        assignedAnalystId?: number;
      };

      if (
        !title?.trim() ||
        !description?.trim() ||
        !incidentCategory?.trim() ||
        !incidentLocation?.trim()
      ) {
        res.status(400).json({
          error: 'Title, description, incident category, and incident location are required.',
        });
        return;
      }

      const validPriority: CasePriority = VALID_CASE_PRIORITIES.includes(priority as CasePriority)
        ? (priority as CasePriority)
        : 'MEDIUM';

      const optionalStaffIds = [
        { label: 'Case Manager', val: caseManagerId },
        { label: 'Investigator', val: assignedInvestigatorId },
        { label: 'Forensic Analyst', val: assignedAnalystId },
      ];
      for (const entry of optionalStaffIds) {
        if (entry.val !== undefined && entry.val !== null && String(entry.val).trim() !== '') {
          const parsedId = parsePositiveIntId(entry.val);
          if (!parsedId) {
            res.status(400).json({ error: `Invalid ${entry.label} ID.` });
            return;
          }
          const staffRow = await getUserById(parsedId);
          if (!staffRow || staffRow.status !== 'ACTIVE') {
            res.status(400).json({
              error: `Selected ${entry.label} does not exist or is inactive.`,
            });
            return;
          }
        }
      }

      const now = new Date().toISOString();
      const year = new Date().getFullYear();
      const caseNumber = await allocateSequenceCode('cases', 'case_number', 'CASE', year);
      const effectiveManagerId = caseManagerId
        ? Number(caseManagerId)
        : req.user!.role === 'CASE_MANAGER'
        ? req.user!.id
        : null;

      let caseId: number;
      const assignmentsToCreate: Array<{ userId: number; label: string }> = [];
      if (req.user!.role === 'INVESTIGATOR') {
        assignmentsToCreate.push({ userId: req.user!.id, label: 'Lead Investigator' });
      }
      if (assignedInvestigatorId) {
        assignmentsToCreate.push({ userId: Number(assignedInvestigatorId), label: 'Investigator' });
      }
      if (assignedAnalystId) {
        assignmentsToCreate.push({ userId: Number(assignedAnalystId), label: 'Forensic Analyst' });
      }

      if (isSupabaseConfigured()) {
        const inserted = await sbInsert<{ id: number }>('cases', {
          case_number: caseNumber,
          title: title.trim(),
          description: description.trim(),
          incident_category: incidentCategory.trim(),
          incident_date: incidentDate || now.slice(0, 10),
          incident_location: incidentLocation.trim(),
          priority: validPriority,
          status: 'NEW',
          deadline: deadline || null,
          created_by: req.user!.id,
          case_manager_id: effectiveManagerId,
          is_demo: false,
          created_at: now,
          updated_at: now,
        });
        caseId = Number(inserted.id);

        for (const a of assignmentsToCreate) {
          await sbInsertIgnore(
            'case_assignments',
            {
              case_id: caseId,
              user_id: a.userId,
              role_in_case: a.label,
              assigned_by: req.user!.id,
              assigned_at: now,
            },
            'case_id,user_id'
          );
          if (a.userId !== req.user!.id) {
            await createNotification({
              userId: a.userId,
              title: `Assigned to ${caseNumber}`,
              message: `You were assigned as ${a.label} on "${title.trim()}".`,
              category: 'CASE_ASSIGNED',
              relatedCaseId: caseId,
            });
          }
        }

        await sbInsert('investigation_timeline', {
          case_id: caseId,
          event_time: now,
          title: `Case Opened: ${caseNumber}`,
          description: title.trim(),
          event_type: 'CASE_OPENED',
          actor_id: req.user!.id,
          is_demo: false,
          is_simulated: false,
          created_at: now,
        });
      } else {
        const pendingNotifs: Array<{ userId: number; label: string }> = [];
        caseId = db.transaction(() => {
          const result = db
            .prepare(
              `INSERT INTO cases (case_number, title, description, incident_category, incident_date, incident_location, priority, status, deadline, created_by, case_manager_id, is_demo, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'NEW', ?, ?, ?, 0, ?, ?)`
            )
            .run(
              caseNumber,
              title.trim(),
              description.trim(),
              incidentCategory.trim(),
              incidentDate || now.slice(0, 10),
              incidentLocation.trim(),
              validPriority,
              deadline || null,
              req.user!.id,
              effectiveManagerId,
              now,
              now
            );

          const newCaseId = Number(result.lastInsertRowid);
          for (const a of assignmentsToCreate) {
            db.prepare(
              `INSERT OR IGNORE INTO case_assignments (case_id, user_id, role_in_case, assigned_by, assigned_at)
               VALUES (?, ?, ?, ?, ?)`
            ).run(newCaseId, a.userId, a.label, req.user!.id, now);
            if (a.userId !== req.user!.id) {
              pendingNotifs.push({ userId: a.userId, label: a.label });
            }
          }

          db.prepare(
            `INSERT INTO investigation_timeline (case_id, event_time, title, description, event_type, actor_id, created_at)
             VALUES (?, ?, ?, ?, 'CASE_OPENED', ?, ?)`
          ).run(newCaseId, now, `Case Opened: ${caseNumber}`, title.trim(), req.user!.id, now);

          return newCaseId;
        })();

        for (const n of pendingNotifs) {
          await createNotification({
            userId: n.userId,
            title: `Assigned to ${caseNumber}`,
            message: `You were assigned as ${n.label} on "${title.trim()}".`,
            category: 'CASE_ASSIGNED',
            relatedCaseId: caseId,
          });
        }
      }

      await recordAuditLog({
        user: req.user,
        action: 'CASE_CREATED',
        entityType: 'CASE',
        entityId: caseNumber,
        details: `Created case "${title.trim()}" (${validPriority}).`,
        ipAddress: req.ip || '',
      });

      await recordActivityEvent({
        user: req.user,
        action: 'CASE_CREATED',
        details: `Opened investigation case "${title.trim()}" (${validPriority}).`,
        caseId,
        caseNumber,
        entityType: 'CASE',
        entityId: caseNumber,
        isDemo: false,
        isSimulated: false,
      });

      await broadcastEvent('case:updated', { caseId, caseNumber, action: 'created' });
      res.status(201).json({ id: caseId, caseNumber });
    })
  );

  app.get(
    '/api/cases/:id',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caseId = parsePositiveIntId(req.params.id);
      if (!caseId) {
        res.status(400).json({ error: 'Invalid case ID' });
        return;
      }
      if (!(await canUserAccessCase(req.user!, caseId))) {
        res.status(403).json({ error: 'Access denied for this investigation case.' });
        return;
      }

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: row } = await sb.from('cases').select('*').eq('id', caseId).maybeSingle();
        if (!row) {
          res.status(404).json({ error: 'Case not found' });
          return;
        }

        const [
          usersMap,
          { data: teamRaw },
          { data: evRaw },
          { data: analysesRaw },
          { data: reqsRaw },
          { data: tasksRaw },
          { data: notesRaw },
          { data: timelineRaw },
          { data: suspectsRaw },
          { data: reportsRaw },
          activities,
        ] = await Promise.all([
          getUserNamesMap(),
          sb
            .from('case_assignments')
            .select(
              'id, user_id, role_in_case, assigned_at, users(employee_id, name, email, job_title, unit_name, is_simulated_online, last_activity_at, roles(name, label), departments(name))'
            )
            .eq('case_id', caseId)
            .order('id', { ascending: true }),
          sb.from('evidence').select('*').eq('case_id', caseId).order('created_at', { ascending: false }),
          sb
            .from('analysis_results')
            .select('*')
            .eq('case_id', caseId)
            .order('created_at', { ascending: false }),
          sb
            .from('analysis_requests')
            .select('*')
            .eq('case_id', caseId)
            .order('created_at', { ascending: false }),
          sb.from('tasks').select('*').eq('case_id', caseId).order('created_at', { ascending: false }),
          sb
            .from('investigation_notes')
            .select('*')
            .eq('case_id', caseId)
            .order('created_at', { ascending: false }),
          sb
            .from('investigation_timeline')
            .select('*')
            .eq('case_id', caseId)
            .order('event_time', { ascending: false }),
          sb
            .from('suspects_pois')
            .select('*')
            .eq('case_id', caseId)
            .order('created_at', { ascending: false }),
          sb
            .from('reports')
            .select('*')
            .eq('case_id', caseId)
            .order('created_at', { ascending: false }),
          getRecentActivityFeed({ caseId, limit: 40 }),
        ]);

        const evMap = new Map((evRaw || []).map((e) => [Number(e.id), e]));

        const team = (teamRaw || []).map((m) => {
          const rawUsers = (m as unknown as { users?: Record<string, unknown> | Record<string, unknown>[] | null }).users;
          const uObj = Array.isArray(rawUsers) ? (rawUsers[0] ?? null) : (rawUsers ?? null);
          const rObj = uObj
            ? Array.isArray(uObj.roles)
              ? (uObj.roles[0] as Record<string, unknown>)
              : (uObj.roles as Record<string, unknown> | null)
            : null;
          const dObj = uObj
            ? Array.isArray(uObj.departments)
              ? (uObj.departments[0] as Record<string, unknown>)
              : (uObj.departments as Record<string, unknown> | null)
            : null;
          return {
            id: Number(m.id),
            userId: Number(m.user_id),
            roleInCase: m.role_in_case,
            assignedAt: m.assigned_at,
            employeeId: uObj?.employee_id || '',
            name: uObj?.name || '',
            email: uObj?.email || '',
            role: rObj?.name || '',
            roleLabel: rObj?.label || '',
            jobTitle: uObj?.job_title || '',
            unitName: uObj?.unit_name || '',
            isSimulatedOnline: Boolean(uObj?.is_simulated_online),
            lastActivityAt: uObj?.last_activity_at || null,
            departmentName: dObj?.name || '',
          };
        });

        const evidence = (evRaw || []).map((e) => ({
          ...e,
          collected_by_name: usersMap.get(Number(e.collected_by))?.name || '',
          current_custodian_name: usersMap.get(Number(e.current_custodian_id))?.name || '',
        }));

        const analyses = (analysesRaw || []).map((a) => {
          const ev = evMap.get(Number(a.evidence_id));
          return {
            ...a,
            evidence_code: ev?.evidence_code || '',
            evidence_title: ev?.title || '',
            reviewed_by_name: a.reviewed_by ? usersMap.get(Number(a.reviewed_by))?.name ?? null : null,
          };
        });

        const analysisRequests = (reqsRaw || []).map((reqRow) => {
          const ev = evMap.get(Number(reqRow.evidence_id));
          return {
            id: Number(reqRow.id),
            evidenceId: Number(reqRow.evidence_id),
            caseId: Number(reqRow.case_id),
            requestedBy: Number(reqRow.requested_by),
            assignedAnalystId:
              reqRow.assigned_analyst_id != null ? Number(reqRow.assigned_analyst_id) : null,
            analysisType: reqRow.analysis_type,
            priority: reqRow.priority,
            instructions: reqRow.instructions,
            status: reqRow.status,
            isDemo: Boolean(reqRow.is_demo),
            isSimulated: Boolean(reqRow.is_simulated),
            createdAt: reqRow.created_at,
            evidenceCode: ev?.evidence_code || '',
            evidenceTitle: ev?.title || '',
            requestedByName: usersMap.get(Number(reqRow.requested_by))?.name || '',
            assignedAnalystName: reqRow.assigned_analyst_id
              ? usersMap.get(Number(reqRow.assigned_analyst_id))?.name ?? null
              : null,
          };
        });

        const taskIds = (tasksRaw || []).map((t) => Number(t.id));
        const { data: allComments } =
          taskIds.length > 0
            ? await sb
                .from('task_comments')
                .select('*')
                .in('task_id', taskIds)
                .order('id', { ascending: true })
            : { data: [] as Record<string, unknown>[] };

        const statusOrder: Record<string, number> = {
          REVIEW: 1,
          IN_PROGRESS: 2,
          OPEN: 3,
          BLOCKED: 4,
          COMPLETED: 5,
        };
        const tasks = (tasksRaw || [])
          .sort((a, b) => (statusOrder[String(a.status)] || 5) - (statusOrder[String(b.status)] || 5))
          .map((t) => {
            const tid = Number(t.id);
            const assignee = usersMap.get(Number(t.assigned_to));
            const assigner = usersMap.get(Number(t.assigned_by));
            const comments = (allComments || [])
              .filter((cm) => Number(cm.task_id) === tid)
              .map((cm) => ({
                id: Number(cm.id),
                taskId: Number(cm.task_id),
                userId: cm.user_id != null ? Number(cm.user_id) : null,
                authorName: String(cm.author_name),
                authorRole: String(cm.author_role),
                comment: String(cm.comment),
                commentType: cm.comment_type,
                isSimulated: Boolean(cm.is_simulated),
                createdAt: String(cm.created_at),
              }));
            return {
              id: tid,
              caseId: Number(t.case_id),
              caseNumber: row.case_number,
              caseTitle: row.title,
              title: t.title,
              description: t.description,
              assignedTo: Number(t.assigned_to),
              assignedToName: assignee?.name || '',
              assignedToRole: assignee?.jobTitle || assignee?.roleLabel || '',
              assignedBy: Number(t.assigned_by),
              assignedByName: assigner?.name || '',
              priority: t.priority,
              dueDate: t.due_date,
              status: t.status,
              completedAt: t.completed_at,
              isDemo: Boolean(t.is_demo),
              isSimulated: Boolean(t.is_simulated),
              createdAt: t.created_at,
              comments,
            };
          });

        const notes = (notesRaw || []).map((n) => {
          const author = usersMap.get(Number(n.author_id));
          return {
            ...n,
            author_name: author?.name || '',
            author_role: author?.role || '',
          };
        });

        const timeline = (timelineRaw || []).map((tl) => {
          const ev = tl.evidence_id ? evMap.get(Number(tl.evidence_id)) : null;
          return {
            ...tl,
            actor_name: usersMap.get(Number(tl.actor_id))?.name || '',
            evidence_code: ev?.evidence_code ?? null,
          };
        });

        const suspects = (suspectsRaw || []).map((s) => ({
          ...s,
          created_by_name: usersMap.get(Number(s.created_by))?.name || '',
        }));

        const reports = (reportsRaw || []).map((rpt) => ({
          ...rpt,
          created_by_name: usersMap.get(Number(rpt.created_by))?.name || '',
          reviewed_by_name: rpt.reviewed_by ? usersMap.get(Number(rpt.reviewed_by))?.name ?? null : null,
        }));

        const progress = computeCaseProgress(tasks as Array<{ status: string }>);

        res.json({
          caseData: {
            id: Number(row.id),
            caseNumber: row.case_number,
            title: row.title,
            description: row.description,
            incidentCategory: row.incident_category,
            incidentDate: row.incident_date,
            incidentLocation: row.incident_location,
            priority: row.priority,
            status: row.status,
            deadline: row.deadline,
            createdBy: Number(row.created_by),
            createdByName: usersMap.get(Number(row.created_by))?.name ?? null,
            caseManagerId: row.case_manager_id != null ? Number(row.case_manager_id) : null,
            caseManagerName:
              row.case_manager_id != null
                ? usersMap.get(Number(row.case_manager_id))?.name ?? null
                : null,
            isDemo: Boolean(row.is_demo),
            createdAt: row.created_at,
            updatedAt: row.updated_at,
          },
          team,
          evidence,
          analyses,
          analysisRequests,
          tasks,
          progress,
          activities,
          notes,
          timeline,
          suspects,
          reports,
        });
        return;
      }

      // SQLite branch
      const row = db
        .prepare(
          `SELECT c.*, u1.name as created_by_name, u2.name as case_manager_name
           FROM cases c
           LEFT JOIN users u1 ON c.created_by = u1.id
           LEFT JOIN users u2 ON c.case_manager_id = u2.id
           WHERE c.id = ?`
        )
        .get(caseId) as Record<string, unknown> | undefined;

      if (!row) {
        res.status(404).json({ error: 'Case not found' });
        return;
      }

      const team = db
        .prepare(
          `SELECT ca.id, ca.user_id as userId, ca.role_in_case as roleInCase, ca.assigned_at as assignedAt,
                  u.employee_id as employeeId, u.name, u.email, r.name as role, r.label as roleLabel,
                  u.job_title as jobTitle, u.unit_name as unitName, u.is_simulated_online as isSimulatedOnline,
                  u.last_activity_at as lastActivityAt, d.name as departmentName
           FROM case_assignments ca
           JOIN users u ON ca.user_id = u.id
           JOIN roles r ON u.role_id = r.id
           JOIN departments d ON u.department_id = d.id
           WHERE ca.case_id = ?
           ORDER BY ca.id ASC`
        )
        .all(caseId) as Array<Record<string, unknown>>;

      const evidence = db
        .prepare(
          `SELECT e.*, u1.name as collected_by_name, u2.name as current_custodian_name
           FROM evidence e
           JOIN users u1 ON e.collected_by = u1.id
           JOIN users u2 ON e.current_custodian_id = u2.id
           WHERE e.case_id = ? ORDER BY e.created_at DESC`
        )
        .all(caseId);

      const analyses = db
        .prepare(
          `SELECT ar.*, e.evidence_code, e.title as evidence_title, u.name as reviewed_by_name
           FROM analysis_results ar
           JOIN evidence e ON ar.evidence_id = e.id
           LEFT JOIN users u ON ar.reviewed_by = u.id
           WHERE ar.case_id = ? ORDER BY ar.created_at DESC`
        )
        .all(caseId);

      const analysisRequests = db
        .prepare(
          `SELECT req.id, req.evidence_id as evidenceId, req.case_id as caseId,
                  req.requested_by as requestedBy, req.assigned_analyst_id as assignedAnalystId,
                  req.analysis_type as analysisType, req.priority, req.instructions,
                  req.status, req.is_demo as isDemo, req.is_simulated as isSimulated,
                  req.created_at as createdAt,
                  e.evidence_code as evidenceCode, e.title as evidenceTitle,
                  u1.name as requestedByName, u2.name as assignedAnalystName
           FROM analysis_requests req
           JOIN evidence e ON req.evidence_id = e.id
           JOIN users u1 ON req.requested_by = u1.id
           LEFT JOIN users u2 ON req.assigned_analyst_id = u2.id
           WHERE req.case_id = ? ORDER BY req.created_at DESC`
        )
        .all(caseId);

      const taskRows = db
        .prepare(
          `SELECT t.id, t.case_id as caseId, c.case_number as caseNumber, c.title as caseTitle,
                  t.title, t.description, t.assigned_to as assignedTo, u1.name as assignedToName,
                  COALESCE(NULLIF(u1.job_title, ''), r1.label) as assignedToRole,
                  t.assigned_by as assignedBy, u2.name as assignedByName,
                  t.priority, t.due_date as dueDate, t.status, t.completed_at as completedAt,
                  t.is_demo as isDemo, t.is_simulated as isSimulated, t.created_at as createdAt
           FROM tasks t
           JOIN cases c ON t.case_id = c.id
           JOIN users u1 ON t.assigned_to = u1.id
           JOIN roles r1 ON u1.role_id = r1.id
           JOIN users u2 ON t.assigned_by = u2.id
           WHERE t.case_id = ?
           ORDER BY CASE t.status WHEN 'REVIEW' THEN 1 WHEN 'IN_PROGRESS' THEN 2 WHEN 'OPEN' THEN 3 WHEN 'BLOCKED' THEN 4 ELSE 5 END, t.created_at DESC`
        )
        .all(caseId) as Array<{ id: number; status: string; isDemo: number; isSimulated: number }>;

      const tasks = taskRows.map((t) => {
        const comments = db
          .prepare(
            `SELECT id, task_id as taskId, user_id as userId, author_name as authorName,
                    author_role as authorRole, comment, comment_type as commentType,
                    is_simulated as isSimulated, created_at as createdAt
             FROM task_comments WHERE task_id = ? ORDER BY id ASC`
          )
          .all(t.id) as Array<{ isSimulated: number }>;
        return {
          ...t,
          isDemo: Boolean(t.isDemo),
          isSimulated: Boolean(t.isSimulated),
          comments: comments.map((cm) => ({ ...cm, isSimulated: Boolean(cm.isSimulated) })),
        };
      });

      const notes = db
        .prepare(
          `SELECT n.*, u.name as author_name, r.name as author_role
           FROM investigation_notes n
           JOIN users u ON n.author_id = u.id
           JOIN roles r ON u.role_id = r.id
           WHERE n.case_id = ? ORDER BY n.created_at DESC`
        )
        .all(caseId);

      const timeline = db
        .prepare(
          `SELECT t.*, u.name as actor_name, e.evidence_code
           FROM investigation_timeline t
           JOIN users u ON t.actor_id = u.id
           LEFT JOIN evidence e ON t.evidence_id = e.id
           WHERE t.case_id = ? ORDER BY t.event_time DESC`
        )
        .all(caseId);

      const suspects = db
        .prepare(
          `SELECT s.*, u.name as created_by_name
           FROM suspects_pois s
           JOIN users u ON s.created_by = u.id
           WHERE s.case_id = ? ORDER BY s.created_at DESC`
        )
        .all(caseId);

      const reports = db
        .prepare(
          `SELECT r.*, u1.name as created_by_name, u2.name as reviewed_by_name
           FROM reports r
           JOIN users u1 ON r.created_by = u1.id
           LEFT JOIN users u2 ON r.reviewed_by = u2.id
           WHERE r.case_id = ? ORDER BY r.created_at DESC`
        )
        .all(caseId);

      const activities = await getRecentActivityFeed({ caseId, limit: 40 });
      const progress = computeCaseProgress(tasks);

      res.json({
        caseData: {
          id: row.id,
          caseNumber: row.case_number,
          title: row.title,
          description: row.description,
          incidentCategory: row.incident_category,
          incidentDate: row.incident_date,
          incidentLocation: row.incident_location,
          priority: row.priority,
          status: row.status,
          deadline: row.deadline,
          createdBy: row.created_by,
          createdByName: row.created_by_name,
          caseManagerId: row.case_manager_id,
          caseManagerName: row.case_manager_name,
          isDemo: Boolean(row.is_demo),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
        },
        team: team.map((m) => ({ ...m, isSimulatedOnline: Boolean(m.isSimulatedOnline) })),
        evidence,
        analyses,
        analysisRequests,
        tasks,
        progress,
        activities,
        notes,
        timeline,
        suspects,
        reports,
      });
    })
  );

  app.get(
    '/api/cases/:id/employees/:userId/activity',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caseId = parsePositiveIntId(req.params.id);
      const targetUserId = parsePositiveIntId(req.params.userId);
      if (!caseId || !targetUserId) {
        res.status(400).json({ error: 'Invalid case or employee ID.' });
        return;
      }
      if (!(await canUserAccessCase(req.user!, caseId))) {
        res.status(403).json({ error: 'Access denied to this case.' });
        return;
      }
      const profile = await getUserById(targetUserId);
      if (!profile) {
        res.status(404).json({ error: 'Employee not found.' });
        return;
      }

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const [{ data: tasksRaw }, activities, { data: evs }, { data: notesRaw }] =
          await Promise.all([
            sb
              .from('tasks')
              .select('id, title, description, priority, due_date, status, completed_at, is_simulated, created_at')
              .eq('case_id', caseId)
              .eq('assigned_to', targetUserId)
              .order('created_at', { ascending: false }),
            getRecentActivityFeed({ caseId, userId: targetUserId, limit: 30 }),
            sb.from('evidence').select('id, evidence_code').eq('case_id', caseId),
            sb
              .from('investigation_notes')
              .select('id, note_type, content, location_tag, created_at')
              .eq('case_id', caseId)
              .eq('author_id', targetUserId)
              .order('created_at', { ascending: false })
              .limit(20),
          ]);

        const evMap = new Map((evs || []).map((e) => [Number(e.id), String(e.evidence_code)]));
        const evIds = Array.from(evMap.keys());
        const { data: custodyRaw } =
          evIds.length > 0
            ? await sb
                .from('chain_of_custody')
                .select('id, evidence_id, action_performed, new_state, reason, timestamp')
                .in('evidence_id', evIds)
                .eq('actor_user_id', targetUserId)
                .order('timestamp', { ascending: false })
                .limit(20)
            : { data: [] as Record<string, unknown>[] };

        const tasks = (tasksRaw || []).map((t) => ({
          id: Number(t.id),
          title: t.title,
          description: t.description,
          priority: t.priority,
          dueDate: t.due_date,
          status: t.status,
          completedAt: t.completed_at,
          isSimulated: Boolean(t.is_simulated),
          createdAt: t.created_at,
        }));
        const custodyEvents = (custodyRaw || []).map((c) => ({
          id: Number(c.id),
          evidenceCode: evMap.get(Number(c.evidence_id)) || '',
          actionPerformed: c.action_performed,
          newState: c.new_state,
          reason: c.reason,
          timestamp: c.timestamp,
        }));
        const notes = (notesRaw || []).map((n) => ({
          id: Number(n.id),
          noteType: n.note_type,
          content: n.content,
          locationTag: n.location_tag,
          createdAt: n.created_at,
        }));

        res.json({ profile, tasks, activities, custodyEvents, notes });
        return;
      }

      const tasks = db
        .prepare(
          `SELECT id, title, description, priority, due_date as dueDate, status, completed_at as completedAt, is_simulated as isSimulated, created_at as createdAt
           FROM tasks WHERE case_id = ? AND assigned_to = ? ORDER BY created_at DESC`
        )
        .all(caseId, targetUserId);
      const activities = await getRecentActivityFeed({ caseId, userId: targetUserId, limit: 30 });
      const custodyEvents = db
        .prepare(
          `SELECT cc.id, e.evidence_code as evidenceCode, cc.action_performed as actionPerformed,
                  cc.new_state as newState, cc.reason, cc.timestamp
           FROM chain_of_custody cc
           JOIN evidence e ON cc.evidence_id = e.id
           WHERE e.case_id = ? AND cc.actor_user_id = ?
           ORDER BY cc.timestamp DESC LIMIT 20`
        )
        .all(caseId, targetUserId);
      const notes = db
        .prepare(
          `SELECT id, note_type as noteType, content, location_tag as locationTag, created_at as createdAt
           FROM investigation_notes WHERE case_id = ? AND author_id = ? ORDER BY created_at DESC LIMIT 20`
        )
        .all(caseId, targetUserId);

      res.json({ profile, tasks, activities, custodyEvents, notes });
    })
  );

  app.patch(
    '/api/cases/:id',
    requireAuth,
    requirePermission('cases:update_status'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caseId = parsePositiveIntId(req.params.id);
      if (!caseId) {
        res.status(400).json({ error: 'Invalid case ID' });
        return;
      }
      if (!(await canUserAccessCase(req.user!, caseId))) {
        res.status(403).json({ error: 'Access denied' });
        return;
      }

      let existing: { case_number: string; status: CaseStatus; is_demo: boolean } | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('cases')
          .select('case_number, status, is_demo')
          .eq('id', caseId)
          .maybeSingle();
        if (data) {
          existing = {
            case_number: String(data.case_number),
            status: data.status as CaseStatus,
            is_demo: Boolean(data.is_demo),
          };
        }
      } else {
        const row = db
          .prepare(`SELECT case_number, status, is_demo FROM cases WHERE id = ?`)
          .get(caseId) as { case_number: string; status: CaseStatus; is_demo: number } | undefined;
        if (row) {
          existing = {
            case_number: row.case_number,
            status: row.status,
            is_demo: Boolean(row.is_demo),
          };
        }
      }

      if (!existing) {
        res.status(404).json({ error: 'Case not found' });
        return;
      }

      const { status, priority, deadline } = req.body as {
        status?: CaseStatus;
        priority?: CasePriority;
        deadline?: string;
      };
      if (status !== undefined && !VALID_CASE_STATUSES.includes(status)) {
        res.status(400).json({ error: `Invalid case status: ${String(status)}` });
        return;
      }
      if (priority !== undefined && !VALID_CASE_PRIORITIES.includes(priority)) {
        res.status(400).json({ error: `Invalid case priority: ${String(priority)}` });
        return;
      }
      const now = new Date().toISOString();

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const updates: Record<string, unknown> = { updated_at: now };
        if (status) updates.status = status;
        if (priority) updates.priority = priority;
        if (deadline !== undefined) updates.deadline = deadline || null;
        await sb.from('cases').update(updates).eq('id', caseId);

        if (status && status !== existing.status) {
          await sbInsert('investigation_timeline', {
            case_id: caseId,
            event_time: now,
            title: 'Case Status Updated',
            description: `${existing.status} -> ${status}`,
            event_type: 'STATUS_CHANGE',
            actor_id: req.user!.id,
            is_demo: existing.is_demo,
            is_simulated: false,
            created_at: now,
          });
        }
      } else {
        db.prepare(
          `UPDATE cases
           SET status = COALESCE(?, status),
               priority = COALESCE(?, priority),
               deadline = COALESCE(?, deadline),
               updated_at = ?
           WHERE id = ?`
        ).run(status || null, priority || null, deadline || null, now, caseId);

        if (status && status !== existing.status) {
          db.prepare(
            `INSERT INTO investigation_timeline (case_id, event_time, title, description, event_type, actor_id, created_at)
             VALUES (?, ?, ?, ?, 'STATUS_CHANGE', ?, ?)`
          ).run(
            caseId,
            now,
            `Case Status Updated`,
            `${existing.status} -> ${status}`,
            req.user!.id,
            now
          );
        }
      }

      await recordAuditLog({
        user: req.user,
        action: 'CASE_UPDATED',
        entityType: 'CASE',
        entityId: existing.case_number,
        details: `Updated case (${status || existing.status}${priority ? `, priority=${priority}` : ''}).`,
        ipAddress: req.ip || '',
      });

      await recordActivityEvent({
        user: req.user,
        action: 'CASE_UPDATED',
        details: `Updated ${existing.case_number} (${status ? `status ${status}` : ''}${priority ? ` priority ${priority}` : ''}).`,
        caseId,
        caseNumber: existing.case_number,
        entityType: 'CASE',
        entityId: existing.case_number,
        isDemo: existing.is_demo,
        isSimulated: false,
      });

      await broadcastEvent('case:updated', { caseId, caseNumber: existing.case_number });
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/cases/:id/assign',
    requireAuth,
    requirePermission('cases:assign'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caseId = parsePositiveIntId(req.params.id);
      if (!caseId) {
        res.status(400).json({ error: 'Invalid case ID.' });
        return;
      }
      const { userId, roleInCase } = req.body as { userId?: number; roleInCase?: string };
      const parsedUserId = parsePositiveIntId(userId);
      if (!parsedUserId || !roleInCase?.trim()) {
        res.status(400).json({ error: 'Valid active employee and role in case are required.' });
        return;
      }

      let caseRow: { case_number: string; title: string } | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('cases')
          .select('case_number, title')
          .eq('id', caseId)
          .maybeSingle();
        if (data) caseRow = { case_number: String(data.case_number), title: String(data.title) };
      } else {
        caseRow = db.prepare(`SELECT case_number, title FROM cases WHERE id = ?`).get(caseId) as
          | { case_number: string; title: string }
          | undefined;
      }
      if (!caseRow) {
        res.status(404).json({ error: 'Case not found' });
        return;
      }

      const assignee = await getUserById(parsedUserId);
      if (!assignee || assignee.status !== 'ACTIVE') {
        res.status(400).json({ error: 'Assigned employee not found or inactive.' });
        return;
      }

      const now = new Date().toISOString();
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: existingAssign } = await sb
          .from('case_assignments')
          .select('id')
          .eq('case_id', caseId)
          .eq('user_id', parsedUserId)
          .maybeSingle();
        if (existingAssign) {
          await sb
            .from('case_assignments')
            .update({ role_in_case: roleInCase.trim() })
            .eq('id', existingAssign.id);
        } else {
          await sbInsert('case_assignments', {
            case_id: caseId,
            user_id: parsedUserId,
            role_in_case: roleInCase.trim(),
            assigned_by: req.user!.id,
            assigned_at: now,
          });
        }
      } else {
        db.prepare(
          `INSERT INTO case_assignments (case_id, user_id, role_in_case, assigned_by, assigned_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(case_id, user_id) DO UPDATE SET role_in_case = excluded.role_in_case`
        ).run(caseId, parsedUserId, roleInCase.trim(), req.user!.id, now);
      }

      await createNotification({
        userId: parsedUserId,
        title: `Case Assignment: ${caseRow.case_number}`,
        message: `Assigned as ${roleInCase.trim()} on "${caseRow.title}".`,
        category: 'CASE_ASSIGNED',
        relatedCaseId: caseId,
      });

      await recordAuditLog({
        user: req.user,
        action: 'CASE_MEMBER_ASSIGNED',
        entityType: 'CASE',
        entityId: caseRow.case_number,
        details: `Assigned ${assignee.name} (${assignee.employeeId}) as ${roleInCase.trim()}.`,
        ipAddress: req.ip || '',
      });

      await recordActivityEvent({
        user: req.user,
        action: 'CASE_MEMBER_ASSIGNED',
        details: `Assigned ${assignee.name} as ${roleInCase.trim()} on ${caseRow.case_number}.`,
        caseId,
        caseNumber: caseRow.case_number,
        entityType: 'CASE',
        entityId: caseRow.case_number,
        isDemo: Boolean(req.user?.isDemo),
        isSimulated: false,
      });

      await broadcastEvent('case:updated', { caseId, caseNumber: caseRow.case_number });
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/cases/:id/notes',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caseId = parsePositiveIntId(req.params.id);
      if (!caseId) {
        res.status(400).json({ error: 'Invalid case ID.' });
        return;
      }

      let caseExists: { id: number; case_number: string; is_demo: boolean } | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('cases')
          .select('id, case_number, is_demo')
          .eq('id', caseId)
          .maybeSingle();
        if (data) {
          caseExists = {
            id: Number(data.id),
            case_number: String(data.case_number),
            is_demo: Boolean(data.is_demo),
          };
        }
      } else {
        const row = db
          .prepare(`SELECT id, case_number, is_demo FROM cases WHERE id = ?`)
          .get(caseId) as { id: number; case_number: string; is_demo: number } | undefined;
        if (row) {
          caseExists = {
            id: row.id,
            case_number: row.case_number,
            is_demo: Boolean(row.is_demo),
          };
        }
      }

      if (!caseExists) {
        res.status(404).json({ error: 'Case not found.' });
        return;
      }
      if (!(await canUserAccessCase(req.user!, caseId))) {
        res.status(403).json({ error: 'Access denied' });
        return;
      }

      const { content, noteType, isCrimeScene, locationTag } = req.body as {
        content?: string;
        noteType?: 'OBSERVATION' | 'NOTE' | 'FINDING' | 'MESSAGE';
        isCrimeScene?: boolean;
        locationTag?: string;
      };
      if (!content?.trim()) {
        res.status(400).json({ error: 'Note content is required.' });
        return;
      }
      const validType = ['OBSERVATION', 'NOTE', 'FINDING', 'MESSAGE'].includes(noteType || '')
        ? noteType!
        : 'NOTE';
      const now = new Date().toISOString();

      let noteId: number;
      if (isSupabaseConfigured()) {
        const ins = await sbInsert<{ id: number }>('investigation_notes', {
          case_id: caseId,
          author_id: req.user!.id,
          note_type: validType,
          content: content.trim(),
          is_crime_scene: Boolean(isCrimeScene),
          location_tag: locationTag?.trim() || null,
          is_demo: caseExists.is_demo,
          is_simulated: false,
          created_at: now,
        });
        noteId = Number(ins.id);
      } else {
        const r = db
          .prepare(
            `INSERT INTO investigation_notes (case_id, author_id, note_type, content, is_crime_scene, location_tag, is_demo, is_simulated, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
          )
          .run(
            caseId,
            req.user!.id,
            validType,
            content.trim(),
            isCrimeScene ? 1 : 0,
            locationTag?.trim() || null,
            caseExists.is_demo ? 1 : 0,
            now
          );
        noteId = Number(r.lastInsertRowid);
      }

      await recordAuditLog({
        user: req.user,
        action: 'CASE_NOTE_ADDED',
        entityType: 'CASE',
        entityId: caseId,
        details: `Added ${validType} note.`,
        ipAddress: req.ip || '',
      });

      await recordActivityEvent({
        user: req.user,
        action: 'CASE_NOTE_ADDED',
        details: `Added ${validType.toLowerCase()} note to ${caseExists.case_number}.`,
        caseId,
        caseNumber: caseExists.case_number,
        entityType: 'NOTE',
        entityId: noteId,
        isDemo: caseExists.is_demo,
        isSimulated: false,
      });

      await broadcastEvent('case:updated', { caseId });
      res.status(201).json({ id: noteId });
    })
  );

  app.post(
    '/api/cases/:id/timeline',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caseId = parsePositiveIntId(req.params.id);
      if (!caseId) {
        res.status(400).json({ error: 'Invalid case ID.' });
        return;
      }

      let caseRow: { id: number; is_demo?: boolean } | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb.from('cases').select('id, is_demo').eq('id', caseId).maybeSingle();
        if (data) caseRow = { id: Number(data.id), is_demo: Boolean(data.is_demo) };
      } else {
        caseRow = db.prepare(`SELECT id, is_demo FROM cases WHERE id = ?`).get(caseId) as
          | { id: number }
          | undefined;
      }

      if (!caseRow) {
        res.status(404).json({ error: 'Case not found.' });
        return;
      }
      if (!(await canUserAccessCase(req.user!, caseId))) {
        res.status(403).json({ error: 'Access denied' });
        return;
      }

      const { eventTime, title, description, eventType, evidenceId } = req.body as {
        eventTime?: string;
        title?: string;
        description?: string;
        eventType?: string;
        evidenceId?: number;
      };
      if (!title?.trim() || !eventTime?.trim()) {
        res.status(400).json({ error: 'Event timestamp and title are required.' });
        return;
      }
      let validatedEvidenceId: number | null = null;
      if (evidenceId !== undefined && evidenceId !== null) {
        validatedEvidenceId = parsePositiveIntId(evidenceId);
        if (!validatedEvidenceId) {
          res.status(400).json({ error: 'Invalid evidence reference ID.' });
          return;
        }
        let evExists = false;
        if (isSupabaseConfigured()) {
          const sb = requireSupabaseAdmin();
          const { data } = await sb
            .from('evidence')
            .select('id')
            .eq('id', validatedEvidenceId)
            .eq('case_id', caseId)
            .maybeSingle();
          evExists = Boolean(data);
        } else {
          evExists = Boolean(
            db
              .prepare(`SELECT id FROM evidence WHERE id = ? AND case_id = ?`)
              .get(validatedEvidenceId, caseId)
          );
        }
        if (!evExists) {
          res.status(400).json({ error: 'Referenced evidence does not belong to this case.' });
          return;
        }
      }

      const now = new Date().toISOString();
      let newId: number;
      if (isSupabaseConfigured()) {
        const ins = await sbInsert<{ id: number }>('investigation_timeline', {
          case_id: caseId,
          event_time: eventTime.trim(),
          title: title.trim(),
          description: (description || '').trim(),
          event_type: (eventType || 'INVESTIGATION_EVENT').trim(),
          actor_id: req.user!.id,
          evidence_id: validatedEvidenceId,
          is_demo: Boolean(caseRow.is_demo),
          is_simulated: false,
          created_at: now,
        });
        newId = Number(ins.id);
      } else {
        const r = db
          .prepare(
            `INSERT INTO investigation_timeline (case_id, event_time, title, description, event_type, actor_id, evidence_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            caseId,
            eventTime.trim(),
            title.trim(),
            (description || '').trim(),
            (eventType || 'INVESTIGATION_EVENT').trim(),
            req.user!.id,
            validatedEvidenceId,
            now
          );
        newId = Number(r.lastInsertRowid);
      }
      await broadcastEvent('case:updated', { caseId });
      res.status(201).json({ id: newId });
    })
  );

  // =========================================================================
  // SUSPECTS & POIs
  // =========================================================================
  app.get(
    '/api/suspects',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const [{ data: rows }, usersMap] = await Promise.all([
          sb
            .from('suspects_pois')
            .select('*, cases(case_number)')
            .order('created_at', { ascending: false }),
          getUserNamesMap(),
        ]);
        const out: Array<Record<string, unknown>> = [];
        for (const s of rows || []) {
          const cid = Number(s.case_id);
          if (!(await canUserAccessCase(req.user!, cid))) continue;
          const cObj = Array.isArray((s as { cases?: unknown }).cases)
            ? ((s as { cases: Array<{ case_number: string }> }).cases[0] ?? null)
            : ((s as { cases: { case_number: string } | null }).cases ?? null);
          out.push({
            id: Number(s.id),
            caseId: cid,
            caseNumber: cObj?.case_number || '',
            fullName: s.full_name,
            alias: s.alias,
            classification: s.classification,
            physicalDescription: s.physical_description,
            knownLocation: s.known_location,
            notes: s.notes,
            status: s.status,
            createdBy: Number(s.created_by),
            createdByName: usersMap.get(Number(s.created_by))?.name || '',
            createdAt: s.created_at,
          });
        }
        res.json(out);
        return;
      }

      const rows = db
        .prepare(
          `SELECT s.id, s.case_id as caseId, c.case_number as caseNumber,
                  s.full_name as fullName, s.alias, s.classification,
                  s.physical_description as physicalDescription,
                  s.known_location as knownLocation, s.notes, s.status,
                  s.created_by as createdBy, u.name as createdByName,
                  s.created_at as createdAt
           FROM suspects_pois s
           JOIN cases c ON s.case_id = c.id
           JOIN users u ON s.created_by = u.id
           ORDER BY s.created_at DESC`
        )
        .all() as Array<{ caseId: number }>;

      const filtered = [];
      for (const r of rows) {
        if (await canUserAccessCase(req.user!, r.caseId)) filtered.push(r);
      }
      res.json(filtered);
    })
  );

  app.post(
    '/api/suspects',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const {
        caseId,
        fullName,
        alias,
        classification,
        physicalDescription,
        knownLocation,
        notes,
        status,
      } = req.body as {
        caseId?: number;
        fullName?: string;
        alias?: string;
        classification?: 'SUSPECT' | 'PERSON_OF_INTEREST' | 'WITNESS';
        physicalDescription?: string;
        knownLocation?: string;
        notes?: string;
        status?: string;
      };

      const parsedCaseId = parsePositiveIntId(caseId);
      if (!parsedCaseId || !fullName?.trim()) {
        res.status(400).json({ error: 'Valid Case ID and subject name are required.' });
        return;
      }

      let caseExists = false;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb.from('cases').select('id').eq('id', parsedCaseId).maybeSingle();
        caseExists = Boolean(data);
      } else {
        caseExists = Boolean(db.prepare(`SELECT id FROM cases WHERE id = ?`).get(parsedCaseId));
      }
      if (!caseExists) {
        res.status(404).json({ error: 'Case not found.' });
        return;
      }
      if (!(await canUserAccessCase(req.user!, parsedCaseId))) {
        res.status(403).json({ error: 'Access denied to case' });
        return;
      }

      const validClass = ['SUSPECT', 'PERSON_OF_INTEREST', 'WITNESS'].includes(classification || '')
        ? classification!
        : 'PERSON_OF_INTEREST';

      let newId: number;
      const now = new Date().toISOString();
      if (isSupabaseConfigured()) {
        const ins = await sbInsert<{ id: number }>('suspects_pois', {
          case_id: parsedCaseId,
          full_name: fullName.trim(),
          alias: alias?.trim() || null,
          classification: validClass,
          physical_description: (physicalDescription || '').trim(),
          known_location: (knownLocation || '').trim(),
          notes: (notes || '').trim(),
          status: (status || 'ACTIVE_INQUIRY').trim(),
          created_by: req.user!.id,
          created_at: now,
        });
        newId = Number(ins.id);
      } else {
        const r = db
          .prepare(
            `INSERT INTO suspects_pois (case_id, full_name, alias, classification, physical_description, known_location, notes, status, created_by, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            parsedCaseId,
            fullName.trim(),
            alias?.trim() || null,
            validClass,
            (physicalDescription || '').trim(),
            (knownLocation || '').trim(),
            (notes || '').trim(),
            (status || 'ACTIVE_INQUIRY').trim(),
            req.user!.id,
            now
          );
        newId = Number(r.lastInsertRowid);
      }

      await recordAuditLog({
        user: req.user,
        action: 'POI_RECORD_CREATED',
        entityType: 'CASE',
        entityId: parsedCaseId,
        details: `Added ${validClass} record "${fullName.trim()}".`,
        ipAddress: req.ip || '',
      });

      res.status(201).json({ id: newId });
    })
  );
}
