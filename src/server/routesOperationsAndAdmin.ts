import { ZipArchiveBuilder } from './zipArchive';
import fs from 'fs';
import path from 'path';
import type { Express, Response } from 'express';
import { db, DB_PATH } from './db';
import {
  canUserAccessCase,
  getUserById,
  hashPassword,
  recordAuditLog,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from './auth';
import { getRecentActivityFeed, recordActivityEvent } from './activity';
import {
  getDemoStatusPayload,
  pauseDemoSimulation,
  resetDemoSimulation,
  resumeDemoSimulation,
  setDemoSimulationSpeed,
  startDemoSimulation,
  stopDemoSimulation,
} from './demoSimulation';
import { ensureEvidenceVaultFilesOnDisk, GENERATED_ASSETS, seedDemoWorkspace } from './seed';
import { sanitizeRelativeStorageKey, STORAGE_ROOT } from './storage';
import { broadcastEvent } from './ws';
import {
  getSupabaseStorageBucket,
  isSupabaseConfigured,
  requireSupabaseAdmin,
} from './supabase';
import { sbInsert, sbUpsert } from './supabaseDb';
import {
  allocateEmployeeId,
  allocateSequenceCode,
  asyncHandler,
  createNotification,
  getNextSequenceNumber,
  getUserNamesMap,
} from './routesShared';
import {
  hasPermission,
  parsePositiveIntId,
  VALID_CASE_PRIORITIES,
  VALID_TASK_STATUSES,
} from '../shared/forensicsRules';
import type { CasePriority, RoleName, TaskStatus } from '../shared/types';

const BACKUP_TABLES = [
  'roles',
  'departments',
  'users',
  'sessions',
  'password_resets',
  'cases',
  'case_assignments',
  'evidence',
  'evidence_files',
  'evidence_transfers',
  'chain_of_custody',
  'analysis_requests',
  'analysis_results',
  'investigation_notes',
  'investigation_timeline',
  'suspects_pois',
  'reports',
  'tasks',
  'task_comments',
  'demo_environments',
  'activity_feed',
  'notifications',
  'audit_logs',
  'agency_settings',
] as const;

export function registerOperationsAndAdminRoutes(app: Express): void {
  // =========================================================================
  // EMPLOYEES & DEPARTMENTS
  // =========================================================================
  app.get(
    '/api/departments',
    requireAuth,
    asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data, error } = await sb.from('departments').select('*').order('id', { ascending: true });
        if (error) throw new Error(`Supabase departments lookup failed: ${error.message}`);
        res.json(data || []);
        return;
      }
      res.json(db.prepare(`SELECT * FROM departments ORDER BY id ASC`).all());
    })
  );

  app.get(
    '/api/staff/directory',
    requireAuth,
    asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data, error } = await sb
          .from('users')
          .select(
            'id, employee_id, name, status, job_title, unit_name, is_demo, is_simulated_online, department_id, roles(name, label), departments(name)'
          )
          .eq('status', 'ACTIVE')
          .order('is_demo', { ascending: true })
          .order('name', { ascending: true });
        if (error) throw new Error(`Supabase staff directory lookup failed: ${error.message}`);

        res.json(
          (data || []).map((r) => {
            const rAny = r as unknown as {
              id: number;
              employee_id: string;
              name: string;
              status: string;
              job_title: string;
              unit_name: string;
              is_demo: boolean;
              is_simulated_online: boolean;
              department_id: number;
              roles: { name: string; label: string } | { name: string; label: string }[] | null;
              departments: { name: string } | { name: string }[] | null;
            };
            const roleObj = Array.isArray(rAny.roles) ? rAny.roles[0] : rAny.roles;
            const deptObj = Array.isArray(rAny.departments) ? rAny.departments[0] : rAny.departments;
            return {
              id: Number(rAny.id),
              employeeId: rAny.employee_id,
              name: rAny.name,
              status: rAny.status,
              role: roleObj?.name || 'INVESTIGATOR',
              roleLabel: roleObj?.label || 'Investigator',
              jobTitle: rAny.job_title || roleObj?.label || '',
              unitName: rAny.unit_name || '',
              isDemo: Boolean(rAny.is_demo),
              isSimulatedOnline: Boolean(rAny.is_simulated_online),
              departmentId: Number(rAny.department_id),
              departmentName: deptObj?.name || '',
            };
          })
        );
        return;
      }

      const rows = db
        .prepare(
          `SELECT u.id, u.employee_id as employeeId, u.name, u.status,
                  r.name as role, r.label as roleLabel,
                  u.job_title as jobTitle, u.unit_name as unitName,
                  u.is_demo as isDemo, u.is_simulated_online as isSimulatedOnline,
                  d.id as departmentId, d.name as departmentName
           FROM users u
           JOIN roles r ON u.role_id = r.id
           JOIN departments d ON u.department_id = d.id
           WHERE u.status = 'ACTIVE'
           ORDER BY u.is_demo ASC, u.name ASC`
        )
        .all() as Array<Record<string, unknown>>;
      res.json(
        rows.map((r) => ({
          ...r,
          isDemo: Boolean(r.isDemo),
          isSimulatedOnline: Boolean(r.isSimulatedOnline),
        }))
      );
    })
  );

  app.get(
    '/api/employees',
    requireAuth,
    requirePermission('employees:view'),
    asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: users, error } = await sb
          .from('users')
          .select(
            'id, employee_id, name, email, investigation_domain, status, is_demo, job_title, unit_name, is_simulated_online, last_activity_at, created_at, department_id, roles(name, label), departments(name)'
          )
          .order('is_demo', { ascending: true })
          .order('id', { ascending: true });
        if (error) throw new Error(`Supabase employees query failed: ${error.message}`);

        const [{ data: caRows }, { data: taskRows }] = await Promise.all([
          sb.from('case_assignments').select('user_id'),
          sb.from('tasks').select('assigned_to, status'),
        ]);

        const caseCounts = new Map<number, number>();
        for (const ca of caRows || []) {
          const uid = Number(ca.user_id);
          caseCounts.set(uid, (caseCounts.get(uid) || 0) + 1);
        }

        const activeTaskCounts = new Map<number, number>();
        for (const t of taskRows || []) {
          if (t.status !== 'COMPLETED') {
            const uid = Number(t.assigned_to);
            activeTaskCounts.set(uid, (activeTaskCounts.get(uid) || 0) + 1);
          }
        }

        res.json(
          (users || []).map((u) => {
            const uAny = u as unknown as {
              id: number;
              employee_id: string;
              name: string;
              email: string;
              investigation_domain: string;
              status: string;
              is_demo: boolean;
              job_title: string;
              unit_name: string;
              is_simulated_online: boolean;
              last_activity_at: string | null;
              created_at: string;
              department_id: number;
              roles: { name: string; label: string } | { name: string; label: string }[] | null;
              departments: { name: string } | { name: string }[] | null;
            };
            const roleObj = Array.isArray(uAny.roles) ? uAny.roles[0] : uAny.roles;
            const deptObj = Array.isArray(uAny.departments) ? uAny.departments[0] : uAny.departments;
            const uid = Number(uAny.id);
            return {
              id: uid,
              employeeId: uAny.employee_id,
              name: uAny.name,
              email: uAny.email,
              investigationDomain: uAny.investigation_domain,
              status: uAny.status,
              isDemo: Boolean(uAny.is_demo),
              jobTitle: uAny.job_title,
              unitName: uAny.unit_name,
              isSimulatedOnline: Boolean(uAny.is_simulated_online),
              lastActivityAt: uAny.last_activity_at,
              createdAt: uAny.created_at,
              role: roleObj?.name || 'INVESTIGATOR',
              roleLabel: roleObj?.label || 'Investigator',
              departmentId: Number(uAny.department_id),
              departmentName: deptObj?.name || '',
              assignedCasesCount: caseCounts.get(uid) || 0,
              activeTasksCount: activeTaskCounts.get(uid) || 0,
            };
          })
        );
        return;
      }

      const rows = db
        .prepare(
          `SELECT u.id, u.employee_id as employeeId, u.name, u.email, u.investigation_domain as investigationDomain,
                  u.status, u.is_demo as isDemo, u.job_title as jobTitle, u.unit_name as unitName,
                  u.is_simulated_online as isSimulatedOnline, u.last_activity_at as lastActivityAt, u.created_at as createdAt,
                  r.name as role, r.label as roleLabel, d.id as departmentId, d.name as departmentName,
                  (SELECT COUNT(*) FROM case_assignments ca WHERE ca.user_id = u.id) as assignedCasesCount,
                  (SELECT COUNT(*) FROM tasks t WHERE t.assigned_to = u.id AND t.status != 'COMPLETED') as activeTasksCount
           FROM users u
           JOIN roles r ON u.role_id = r.id
           JOIN departments d ON u.department_id = d.id
           ORDER BY u.is_demo ASC, u.id ASC`
        )
        .all() as Array<Record<string, unknown>>;
      res.json(
        rows.map((r) => ({
          ...r,
          isDemo: Boolean(r.isDemo),
          isSimulatedOnline: Boolean(r.isSimulatedOnline),
        }))
      );
    })
  );

  app.post(
    '/api/employees',
    requireAuth,
    requirePermission('employees:manage'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const { name, email, password, role, departmentId, investigationDomain } = req.body as {
        name?: string;
        email?: string;
        password?: string;
        role?: RoleName;
        departmentId?: number;
        investigationDomain?: string;
      };

      const parsedDeptId = parsePositiveIntId(departmentId);
      if (!name?.trim() || !email?.trim() || !password || password.length < 8 || !role || !parsedDeptId) {
        res.status(400).json({
          error: 'Name, email, password (min 8 chars), role, and valid department are required.',
        });
        return;
      }

      const cleanEmail = email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
        res.status(400).json({ error: 'Valid work email format is required.' });
        return;
      }

      let roleId: number | null = null;
      let deptValid = false;
      let emailExists = false;

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const [{ data: roleRow }, { data: deptRow }, { data: userRow }] = await Promise.all([
          sb.from('roles').select('id').eq('name', role).maybeSingle(),
          sb.from('departments').select('id').eq('id', parsedDeptId).maybeSingle(),
          sb.from('users').select('id').eq('email', cleanEmail).maybeSingle(),
        ]);
        roleId = roleRow ? Number(roleRow.id) : null;
        deptValid = Boolean(deptRow);
        emailExists = Boolean(userRow);
      } else {
        const r = db.prepare(`SELECT id FROM roles WHERE name = ?`).get(role) as { id: number } | undefined;
        roleId = r ? r.id : null;
        deptValid = Boolean(db.prepare(`SELECT id FROM departments WHERE id = ?`).get(parsedDeptId));
        emailExists = Boolean(db.prepare(`SELECT id FROM users WHERE email = ?`).get(cleanEmail));
      }

      if (!roleId) {
        res.status(400).json({ error: 'Invalid role' });
        return;
      }
      if (!deptValid) {
        res.status(400).json({ error: 'Invalid department ID' });
        return;
      }
      if (emailExists) {
        res.status(409).json({ error: 'An employee with this email already exists.' });
        return;
      }

      const empId = await allocateEmployeeId(await getNextSequenceNumber('users'));
      const now = new Date().toISOString();
      let newId: number;

      if (isSupabaseConfigured()) {
        const ins = await sbInsert<{ id: number }>('users', {
          employee_id: empId,
          name: name.trim(),
          email: cleanEmail,
          password_hash: hashPassword(password),
          role_id: roleId,
          department_id: parsedDeptId,
          investigation_domain: (investigationDomain || 'General Investigations').trim(),
          status: 'ACTIVE',
          is_demo: false,
          created_at: now,
        });
        newId = Number(ins.id);
      } else {
        const r = db
          .prepare(
            `INSERT INTO users (employee_id, name, email, password_hash, role_id, department_id, investigation_domain, status, is_demo, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 0, ?)`
          )
          .run(
            empId,
            name.trim(),
            cleanEmail,
            hashPassword(password),
            roleId,
            parsedDeptId,
            (investigationDomain || 'General Investigations').trim(),
            now
          );
        newId = Number(r.lastInsertRowid);
      }

      await recordAuditLog({
        user: req.user,
        action: 'EMPLOYEE_REGISTERED',
        entityType: 'USER',
        entityId: empId,
        details: `Registered ${name.trim()} (${role}) in department #${parsedDeptId}.`,
        ipAddress: req.ip || '',
      });

      res.status(201).json({ id: newId, employeeId: empId });
    })
  );

  app.patch(
    '/api/employees/:id',
    requireAuth,
    requirePermission('employees:manage'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const targetId = parsePositiveIntId(req.params.id);
      if (!targetId) {
        res.status(400).json({ error: 'Invalid employee ID.' });
        return;
      }

      let existing: { id: number; employee_id: string } | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('users')
          .select('id, employee_id')
          .eq('id', targetId)
          .maybeSingle();
        if (data) existing = { id: Number(data.id), employee_id: String(data.employee_id) };
      } else {
        existing = db.prepare(`SELECT id, employee_id FROM users WHERE id = ?`).get(targetId) as typeof existing;
      }

      if (!existing) {
        res.status(404).json({ error: 'Employee not found.' });
        return;
      }

      const { status, role, departmentId, investigationDomain } = req.body as {
        status?: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED';
        role?: RoleName;
        departmentId?: number;
        investigationDomain?: string;
      };

      if (status !== undefined && !['ACTIVE', 'SUSPENDED', 'DEACTIVATED'].includes(status)) {
        res.status(400).json({ error: 'Invalid employee status.' });
        return;
      }

      if (targetId === req.user!.id && status && status !== 'ACTIVE') {
        res.status(400).json({ error: 'Super Admin cannot suspend or deactivate their own active session.' });
        return;
      }

      let roleId: number | null = null;
      if (role !== undefined) {
        if (isSupabaseConfigured()) {
          const sb = requireSupabaseAdmin();
          const { data } = await sb.from('roles').select('id').eq('name', role).maybeSingle();
          if (!data) {
            res.status(400).json({ error: 'Invalid role specified.' });
            return;
          }
          roleId = Number(data.id);
        } else {
          const r = db.prepare(`SELECT id FROM roles WHERE name = ?`).get(role) as { id: number } | undefined;
          if (!r) {
            res.status(400).json({ error: 'Invalid role specified.' });
            return;
          }
          roleId = r.id;
        }
      }

      let validDeptId: number | null = null;
      if (departmentId !== undefined) {
        validDeptId = parsePositiveIntId(departmentId);
        let deptOk = false;
        if (validDeptId) {
          if (isSupabaseConfigured()) {
            const sb = requireSupabaseAdmin();
            const { data } = await sb.from('departments').select('id').eq('id', validDeptId).maybeSingle();
            deptOk = Boolean(data);
          } else {
            deptOk = Boolean(db.prepare(`SELECT id FROM departments WHERE id = ?`).get(validDeptId));
          }
        }
        if (!validDeptId || !deptOk) {
          res.status(400).json({ error: 'Invalid department ID specified.' });
          return;
        }
      }

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const upd: Record<string, unknown> = {};
        if (status) upd.status = status;
        if (roleId !== null) upd.role_id = roleId;
        if (validDeptId !== null) upd.department_id = validDeptId;
        if (investigationDomain?.trim()) upd.investigation_domain = investigationDomain.trim();
        if (Object.keys(upd).length > 0) {
          const { error } = await sb.from('users').update(upd).eq('id', targetId);
          if (error) throw new Error(`Supabase employee update failed: ${error.message}`);
        }
        if (status && status !== 'ACTIVE') {
          await sb.from('sessions').delete().eq('user_id', targetId);
        }
      } else {
        db.prepare(
          `UPDATE users
           SET status = COALESCE(?, status),
               role_id = COALESCE(?, role_id),
               department_id = COALESCE(?, department_id),
               investigation_domain = COALESCE(?, investigation_domain)
           WHERE id = ?`
        ).run(status || null, roleId, validDeptId, investigationDomain?.trim() || null, targetId);

        if (status && status !== 'ACTIVE') {
          db.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(targetId);
        }
      }

      await recordAuditLog({
        user: req.user,
        action: 'EMPLOYEE_UPDATED',
        entityType: 'USER',
        entityId: existing.employee_id,
        details: `Updated employee status=${status || 'unchanged'}, role=${role || 'unchanged'}.`,
        ipAddress: req.ip || '',
      });

      res.json({ ok: true });
    })
  );

  app.get(
    '/api/employees/:id/history',
    requireAuth,
    requirePermission('employees:view'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const targetId = parsePositiveIntId(req.params.id);
      if (!targetId) {
        res.status(400).json({ error: 'Invalid employee ID.' });
        return;
      }
      const profile = await getUserById(targetId);
      if (!profile) {
        res.status(404).json({ error: 'Employee not found' });
        return;
      }

      let assignedCases: unknown[] = [];
      let activityLogs: unknown[] = [];
      let tasks: unknown[] = [];

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const [{ data: caRows }, { data: logRows }, { data: taskRows }] = await Promise.all([
          sb
            .from('case_assignments')
            .select('role_in_case, cases(id, case_number, title, status, priority)')
            .eq('user_id', targetId),
          sb
            .from('audit_logs')
            .select('*')
            .eq('user_id', targetId)
            .order('id', { ascending: false })
            .limit(30),
          sb
            .from('tasks')
            .select('id, case_id, title, status, priority, due_date, cases(case_number)')
            .eq('assigned_to', targetId),
        ]);

        assignedCases = (caRows || []).map((r) => {
          const c = Array.isArray(r.cases) ? r.cases[0] : r.cases;
          const cObj = c as { id?: number; case_number?: string; title?: string; status?: string; priority?: string } | null;
          return {
            id: Number(cObj?.id || 0),
            caseNumber: cObj?.case_number || '',
            title: cObj?.title || '',
            status: cObj?.status || '',
            priority: cObj?.priority || '',
            roleInCase: r.role_in_case,
          };
        });
        activityLogs = logRows || [];
        tasks = (taskRows || []).map((t) => {
          const c = Array.isArray(t.cases) ? t.cases[0] : t.cases;
          return {
            id: Number(t.id),
            caseId: Number(t.case_id),
            caseNumber: (c as { case_number?: string } | null)?.case_number || '',
            title: t.title,
            status: t.status,
            priority: t.priority,
            dueDate: t.due_date,
          };
        });
      } else {
        assignedCases = db
          .prepare(
            `SELECT c.id, c.case_number as caseNumber, c.title, c.status, c.priority, ca.role_in_case as roleInCase
             FROM case_assignments ca JOIN cases c ON ca.case_id = c.id
             WHERE ca.user_id = ?`
          )
          .all(targetId);

        activityLogs = db
          .prepare(`SELECT * FROM audit_logs WHERE user_id = ? ORDER BY id DESC LIMIT 30`)
          .all(targetId);

        tasks = db
          .prepare(
            `SELECT t.id, t.case_id as caseId, c.case_number as caseNumber, t.title, t.status, t.priority, t.due_date as dueDate
             FROM tasks t JOIN cases c ON t.case_id = c.id WHERE t.assigned_to = ?`
          )
          .all(targetId);
      }

      await recordAuditLog({
        user: req.user,
        action: 'EMPLOYEE_PROFILE_REVIEWED',
        entityType: 'USER',
        entityId: profile.employeeId,
        details: `Authorized supervisory review of ${profile.name} work history.`,
        ipAddress: req.ip || '',
      });

      res.json({ profile, assignedCases, activityLogs, tasks });
    })
  );

  // =========================================================================
  // TASKS, REPORTS, NOTIFICATIONS, AUDIT LOGS, SETTINGS
  // =========================================================================
  app.get(
    '/api/tasks',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const user = req.user!;
      const caseIdFilter = parsePositiveIntId(req.query.caseId);

      const statusOrder: Record<string, number> = {
        REVIEW: 1,
        IN_PROGRESS: 2,
        OPEN: 3,
        BLOCKED: 4,
        COMPLETED: 5,
      };

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        let query = sb
          .from('tasks')
          .select('*, cases(case_number, title)')
          .order('created_at', { ascending: false });
        if (caseIdFilter) {
          query = query.eq('case_id', caseIdFilter);
        }
        const { data: rows, error } = await query;
        if (error) throw new Error(`Supabase tasks lookup failed: ${error.message}`);

        const usersMap = await getUserNamesMap();
        const visibleTasks: Array<Record<string, unknown>> = [];

        for (const t of rows || []) {
          const caseId = Number(t.case_id);
          const assignedTo = Number(t.assigned_to);
          const canSee =
            user.role === 'SUPER_ADMIN' ||
            user.role === 'CASE_MANAGER' ||
            assignedTo === user.id ||
            (await canUserAccessCase(user, caseId));
          if (!canSee) continue;

          const cObj = Array.isArray(t.cases) ? t.cases[0] : t.cases;
          const assignee = usersMap.get(assignedTo);
          const assigner = usersMap.get(Number(t.assigned_by));

          visibleTasks.push({
            id: Number(t.id),
            caseId,
            caseNumber: (cObj as { case_number?: string } | null)?.case_number || '',
            caseTitle: (cObj as { title?: string } | null)?.title || '',
            title: t.title,
            description: t.description,
            assignedTo,
            assignedToName: assignee?.name || 'Staff',
            assignedToRole: assignee?.jobTitle || assignee?.roleLabel || '',
            assignedBy: Number(t.assigned_by),
            assignedByName: assigner?.name || 'Supervisor',
            priority: t.priority,
            dueDate: t.due_date,
            status: t.status,
            completedAt: t.completed_at,
            isDemo: Boolean(t.is_demo),
            isSimulated: Boolean(t.is_simulated),
            createdAt: t.created_at,
          });
        }

        visibleTasks.sort((a, b) => {
          const ordA = statusOrder[String(a.status)] ?? 5;
          const ordB = statusOrder[String(b.status)] ?? 5;
          if (ordA !== ordB) return ordA - ordB;
          return String(b.createdAt).localeCompare(String(a.createdAt));
        });

        const taskIds = visibleTasks.map((t) => Number(t.id));
        const commentsByTask = new Map<number, Array<Record<string, unknown>>>();
        if (taskIds.length > 0) {
          const { data: commentRows } = await sb
            .from('task_comments')
            .select('*')
            .in('task_id', taskIds)
            .order('id', { ascending: true });
          for (const cm of commentRows || []) {
            const tid = Number(cm.task_id);
            if (!commentsByTask.has(tid)) commentsByTask.set(tid, []);
            commentsByTask.get(tid)!.push({
              id: Number(cm.id),
              taskId: tid,
              userId: cm.user_id != null ? Number(cm.user_id) : null,
              authorName: cm.author_name,
              authorRole: cm.author_role,
              comment: cm.comment,
              commentType: cm.comment_type,
              isSimulated: Boolean(cm.is_simulated),
              createdAt: cm.created_at,
            });
          }
        }

        res.json(
          visibleTasks.map((t) => ({
            ...t,
            comments: commentsByTask.get(Number(t.id)) || [],
          }))
        );
        return;
      }

      const rows = db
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
           ${caseIdFilter ? 'WHERE t.case_id = ?' : ''}
           ORDER BY CASE t.status WHEN 'REVIEW' THEN 1 WHEN 'IN_PROGRESS' THEN 2 WHEN 'OPEN' THEN 3 WHEN 'BLOCKED' THEN 4 ELSE 5 END, t.created_at DESC`
        )
        .all(...(caseIdFilter ? [caseIdFilter] : [])) as Array<{
        id: number;
        caseId: number;
        assignedTo: number;
        isDemo: number;
        isSimulated: number;
      }>;

      const visible = [];
      for (const t of rows) {
        const canSee =
          user.role === 'SUPER_ADMIN' ||
          user.role === 'CASE_MANAGER' ||
          t.assignedTo === user.id ||
          (await canUserAccessCase(user, t.caseId));
        if (!canSee) continue;
        const comments = db
          .prepare(
            `SELECT id, task_id as taskId, user_id as userId, author_name as authorName,
                    author_role as authorRole, comment, comment_type as commentType,
                    is_simulated as isSimulated, created_at as createdAt
             FROM task_comments WHERE task_id = ? ORDER BY id ASC`
          )
          .all(t.id) as Array<{ isSimulated: number }>;
        visible.push({
          ...t,
          isDemo: Boolean(t.isDemo),
          isSimulated: Boolean(t.isSimulated),
          comments: comments.map((cm) => ({ ...cm, isSimulated: Boolean(cm.isSimulated) })),
        });
      }
      res.json(visible);
    })
  );

  app.post(
    '/api/tasks',
    requireAuth,
    requirePermission('tasks:assign'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const { caseId, title, description, assignedTo, priority, dueDate } = req.body as {
        caseId?: number;
        title?: string;
        description?: string;
        assignedTo?: number;
        priority?: CasePriority;
        dueDate?: string;
      };
      const parsedCaseId = parsePositiveIntId(caseId);
      const parsedAssignee = parsePositiveIntId(assignedTo);
      if (!parsedCaseId || !title?.trim() || !parsedAssignee) {
        res.status(400).json({ error: 'Valid case, task title, and assignee are required.' });
        return;
      }

      let caseRow: { id: number; case_number: string; is_demo: boolean | number } | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('cases')
          .select('id, case_number, is_demo')
          .eq('id', parsedCaseId)
          .maybeSingle();
        if (data) {
          caseRow = {
            id: Number(data.id),
            case_number: String(data.case_number),
            is_demo: Boolean(data.is_demo),
          };
        }
      } else {
        caseRow = db
          .prepare(`SELECT id, case_number, is_demo FROM cases WHERE id = ?`)
          .get(parsedCaseId) as typeof caseRow;
      }

      if (!caseRow) {
        res.status(404).json({ error: 'Target case not found.' });
        return;
      }
      if (!(await canUserAccessCase(req.user!, parsedCaseId))) {
        res.status(403).json({ error: 'Access denied to target case.' });
        return;
      }
      const assigneeUser = await getUserById(parsedAssignee);
      if (!assigneeUser || assigneeUser.status !== 'ACTIVE') {
        res.status(400).json({ error: 'Task assignee must be an active employee.' });
        return;
      }

      const validPriority: CasePriority =
        priority && VALID_CASE_PRIORITIES.includes(priority) ? priority : 'MEDIUM';

      const now = new Date().toISOString();
      let newTaskId: number;

      if (isSupabaseConfigured()) {
        const ins = await sbInsert<{ id: number }>('tasks', {
          case_id: parsedCaseId,
          title: title.trim(),
          description: (description || '').trim(),
          assigned_to: parsedAssignee,
          assigned_by: req.user!.id,
          priority: validPriority,
          due_date: dueDate || null,
          status: 'OPEN',
          is_demo: Boolean(caseRow.is_demo),
          is_simulated: false,
          created_at: now,
        });
        newTaskId = Number(ins.id);
      } else {
        const r = db
          .prepare(
            `INSERT INTO tasks (case_id, title, description, assigned_to, assigned_by, priority, due_date, status, is_demo, is_simulated, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, 0, ?)`
          )
          .run(
            parsedCaseId,
            title.trim(),
            (description || '').trim(),
            parsedAssignee,
            req.user!.id,
            validPriority,
            dueDate || null,
            caseRow.is_demo ? 1 : 0,
            now
          );
        newTaskId = Number(r.lastInsertRowid);
      }

      await createNotification({
        userId: parsedAssignee,
        title: 'New Task Assigned',
        message: `${req.user!.name} assigned "${title.trim()}".`,
        category: 'TASK_ASSIGNED',
        relatedCaseId: parsedCaseId,
      });

      await recordAuditLog({
        user: req.user,
        action: 'TASK_CREATED',
        entityType: 'CASE',
        entityId: caseRow.case_number,
        details: `Assigned task "${title.trim()}" to ${assigneeUser.name}.`,
        ipAddress: req.ip || '',
      });

      await recordActivityEvent({
        user: req.user,
        action: 'TASK_ASSIGNED',
        details: `Assigned "${title.trim()}" (${validPriority}) to ${assigneeUser.name}.`,
        caseId: parsedCaseId,
        caseNumber: caseRow.case_number,
        entityType: 'TASK',
        entityId: newTaskId,
        isDemo: Boolean(caseRow.is_demo),
        isSimulated: false,
      });

      await broadcastEvent('task:updated', { taskId: newTaskId, caseId: parsedCaseId }, { caseId: parsedCaseId });
      await broadcastEvent('case:updated', { caseId: parsedCaseId, caseNumber: caseRow.case_number }, { caseId: parsedCaseId });
      res.status(201).json({ id: newTaskId });
    })
  );

  app.patch(
    '/api/tasks/:id',
    requireAuth,
    requirePermission('tasks:update'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const taskId = parsePositiveIntId(req.params.id);
      if (!taskId) {
        res.status(400).json({ error: 'Invalid task ID.' });
        return;
      }
      const { status, priority, dueDate, assignedTo, comment } = req.body as {
        status?: TaskStatus;
        priority?: CasePriority;
        dueDate?: string | null;
        assignedTo?: number;
        comment?: string;
      };
      if (status !== undefined && !VALID_TASK_STATUSES.includes(status)) {
        res.status(400).json({ error: 'Valid task status is required.' });
        return;
      }
      if (priority !== undefined && !VALID_CASE_PRIORITIES.includes(priority)) {
        res.status(400).json({ error: 'Valid task priority is required.' });
        return;
      }

      let existing:
        | {
            id: number;
            case_id: number;
            assigned_to: number;
            title: string;
            status: TaskStatus;
            priority: CasePriority;
            is_demo: boolean | number;
            case_number: string;
          }
        | undefined;

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('tasks')
          .select('id, case_id, assigned_to, title, status, priority, is_demo, cases(case_number)')
          .eq('id', taskId)
          .maybeSingle();
        if (data) {
          const cObj = Array.isArray(data.cases) ? data.cases[0] : data.cases;
          existing = {
            id: Number(data.id),
            case_id: Number(data.case_id),
            assigned_to: Number(data.assigned_to),
            title: String(data.title),
            status: data.status as TaskStatus,
            priority: data.priority as CasePriority,
            is_demo: Boolean(data.is_demo),
            case_number: String((cObj as { case_number?: string } | null)?.case_number || ''),
          };
        }
      } else {
        existing = db
          .prepare(
            `SELECT t.id, t.case_id, t.assigned_to, t.title, t.status, t.priority, t.is_demo, c.case_number
             FROM tasks t JOIN cases c ON t.case_id = c.id WHERE t.id = ?`
          )
          .get(taskId) as typeof existing;
      }

      if (!existing) {
        res.status(404).json({ error: 'Task not found.' });
        return;
      }

      const user = req.user!;
      const canModify =
        user.role === 'SUPER_ADMIN' ||
        user.role === 'CASE_MANAGER' ||
        existing.assigned_to === user.id ||
        (await canUserAccessCase(user, existing.case_id));
      if (!canModify) {
        res.status(403).json({ error: 'Access denied to update this task.' });
        return;
      }

      let validAssigneeId: number | null = null;
      if (assignedTo !== undefined) {
        if (!hasPermission(user.role, 'tasks:assign')) {
          res.status(403).json({ error: 'Only supervisors can reassign tasks.' });
          return;
        }
        validAssigneeId = parsePositiveIntId(assignedTo);
        const assignee = validAssigneeId ? await getUserById(validAssigneeId) : null;
        if (!assignee || assignee.status !== 'ACTIVE') {
          res.status(400).json({ error: 'Selected assignee must be an active employee.' });
          return;
        }
      }

      const now = new Date().toISOString();
      const nextStatus = status ?? existing.status;
      const completedAt =
        nextStatus === 'COMPLETED' ? now : status && status !== 'COMPLETED' ? null : undefined;

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const upd: Record<string, unknown> = {};
        if (status) upd.status = status;
        if (priority) upd.priority = priority;
        if (dueDate !== undefined) upd.due_date = dueDate;
        if (validAssigneeId !== null) upd.assigned_to = validAssigneeId;
        if (completedAt !== undefined) upd.completed_at = completedAt;
        if (Object.keys(upd).length > 0) {
          const { error: updErr } = await sb.from('tasks').update(upd).eq('id', taskId);
          if (updErr) throw new Error(`Supabase task update failed: ${updErr.message}`);
        }

        if (comment?.trim()) {
          const commentType = nextStatus === 'REVIEW' ? 'SUBMISSION' : 'COMMENT';
          await sbInsert('task_comments', {
            task_id: taskId,
            user_id: user.id,
            author_name: user.name,
            author_role: user.jobTitle || user.roleLabel,
            comment: comment.trim(),
            comment_type: commentType,
            is_simulated: false,
            created_at: now,
          });
        }

        if (status && status !== existing.status && (status === 'COMPLETED' || status === 'REVIEW')) {
          await sbInsert('investigation_timeline', {
            case_id: existing.case_id,
            event_time: now,
            title: `Task ${status === 'COMPLETED' ? 'Completed' : 'Submitted for Review'}`,
            description: `${user.name} updated "${existing.title}" to ${status}.`,
            event_type: 'TASK_PROGRESS',
            actor_id: user.id,
            is_demo: Boolean(existing.is_demo),
            is_simulated: false,
            created_at: now,
          });
        }
      } else {
        db.prepare(
          `UPDATE tasks
           SET status = COALESCE(?, status),
               priority = COALESCE(?, priority),
               due_date = COALESCE(?, due_date),
               assigned_to = COALESCE(?, assigned_to),
               completed_at = CASE WHEN ? = 'COMPLETED' THEN ? WHEN ? IS NOT NULL THEN NULL ELSE completed_at END
           WHERE id = ?`
        ).run(
          status || null,
          priority || null,
          dueDate === undefined ? null : dueDate,
          validAssigneeId,
          nextStatus,
          now,
          completedAt === null ? 'RESET' : null,
          taskId
        );

        if (comment?.trim()) {
          const commentType = nextStatus === 'REVIEW' ? 'SUBMISSION' : 'COMMENT';
          db.prepare(
            `INSERT INTO task_comments (task_id, user_id, author_name, author_role, comment, comment_type, is_simulated, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
          ).run(
            taskId,
            user.id,
            user.name,
            user.jobTitle || user.roleLabel,
            comment.trim(),
            commentType,
            now
          );
        }

        if (status && status !== existing.status && (status === 'COMPLETED' || status === 'REVIEW')) {
          db.prepare(
            `INSERT INTO investigation_timeline (case_id, event_time, title, description, event_type, actor_id, is_demo, is_simulated, created_at)
             VALUES (?, ?, ?, ?, 'TASK_PROGRESS', ?, ?, 0, ?)`
          ).run(
            existing.case_id,
            now,
            `Task ${status === 'COMPLETED' ? 'Completed' : 'Submitted for Review'}`,
            `${user.name} updated "${existing.title}" to ${status}.`,
            user.id,
            existing.is_demo ? 1 : 0,
            now
          );
        }
      }

      await recordAuditLog({
        user,
        action: 'TASK_STATUS_UPDATED',
        entityType: 'TASK',
        entityId: taskId,
        details: `Updated "${existing.title}" (${status ? `status=${status}` : `priority=${priority}`}).`,
        ipAddress: req.ip || '',
      });

      await recordActivityEvent({
        user,
        action: status === 'COMPLETED' ? 'TASK_COMPLETED' : 'TASK_UPDATED',
        details: `${user.name} updated "${existing.title}" to ${nextStatus}${priority ? ` (${priority})` : ''}.`,
        caseId: existing.case_id,
        caseNumber: existing.case_number,
        entityType: 'TASK',
        entityId: taskId,
        status: nextStatus,
        isDemo: Boolean(existing.is_demo),
        isSimulated: false,
      });

      await broadcastEvent(
        'task:updated',
        { taskId, caseId: existing.case_id, status: nextStatus },
        { caseId: existing.case_id }
      );
      await broadcastEvent(
        'case:updated',
        { caseId: existing.case_id, caseNumber: existing.case_number },
        { caseId: existing.case_id }
      );
      res.json({ ok: true, status: nextStatus });
    })
  );

  app.delete(
    '/api/tasks/:id',
    requireAuth,
    requirePermission('tasks:assign'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const taskId = parsePositiveIntId(req.params.id);
      if (!taskId) {
        res.status(400).json({ error: 'Invalid task ID.' });
        return;
      }

      let existing:
        | { id: number; case_id: number; title: string; is_demo: boolean | number; case_number: string }
        | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('tasks')
          .select('id, case_id, title, is_demo, cases(case_number)')
          .eq('id', taskId)
          .maybeSingle();
        if (data) {
          const cObj = Array.isArray(data.cases) ? data.cases[0] : data.cases;
          existing = {
            id: Number(data.id),
            case_id: Number(data.case_id),
            title: String(data.title),
            is_demo: Boolean(data.is_demo),
            case_number: String((cObj as { case_number?: string } | null)?.case_number || ''),
          };
        }
      } else {
        existing = db
          .prepare(
            `SELECT t.id, t.case_id, t.title, t.is_demo, c.case_number
             FROM tasks t JOIN cases c ON t.case_id = c.id WHERE t.id = ?`
          )
          .get(taskId) as typeof existing;
      }

      if (!existing) {
        res.status(404).json({ error: 'Task not found.' });
        return;
      }

      if (!(await canUserAccessCase(req.user!, existing.case_id))) {
        res.status(403).json({ error: 'Access denied to delete this task.' });
        return;
      }

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        await sb.from('task_comments').delete().eq('task_id', taskId);
        const { error: delErr } = await sb.from('tasks').delete().eq('id', taskId);
        if (delErr) throw new Error(`Supabase task delete failed: ${delErr.message}`);
      } else {
        db.transaction(() => {
          db.prepare(`DELETE FROM task_comments WHERE task_id = ?`).run(taskId);
          db.prepare(`DELETE FROM tasks WHERE id = ?`).run(taskId);
        })();
      }

      await recordAuditLog({
        user: req.user,
        action: 'TASK_DELETED',
        entityType: 'TASK',
        entityId: taskId,
        details: `Deleted task "${existing.title}" on ${existing.case_number}.`,
        ipAddress: req.ip || '',
      });

      await recordActivityEvent({
        user: req.user,
        action: 'TASK_DELETED',
        details: `Removed task "${existing.title}" from ${existing.case_number}.`,
        caseId: existing.case_id,
        caseNumber: existing.case_number,
        entityType: 'TASK',
        entityId: taskId,
        isDemo: Boolean(existing.is_demo),
        isSimulated: false,
      });

      await broadcastEvent('task:updated', { taskId, caseId: existing.case_id, deleted: true }, { caseId: existing.case_id });
      await broadcastEvent('case:updated', { caseId: existing.case_id, caseNumber: existing.case_number }, { caseId: existing.case_id });
      res.json({ ok: true, id: taskId });
    })
  );

  app.post(
    '/api/tasks/:id/comments',
    requireAuth,
    requirePermission('tasks:update'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const taskId = parsePositiveIntId(req.params.id);
      if (!taskId) {
        res.status(400).json({ error: 'Invalid task ID.' });
        return;
      }
      const { comment, commentType } = req.body as {
        comment?: string;
        commentType?: 'COMMENT' | 'SUBMISSION';
      };
      if (!comment?.trim()) {
        res.status(400).json({ error: 'Comment text is required.' });
        return;
      }

      let taskRow:
        | { id: number; case_id: number; assigned_to: number; title: string; is_demo: boolean | number; case_number: string }
        | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('tasks')
          .select('id, case_id, assigned_to, title, is_demo, cases(case_number)')
          .eq('id', taskId)
          .maybeSingle();
        if (data) {
          const cObj = Array.isArray(data.cases) ? data.cases[0] : data.cases;
          taskRow = {
            id: Number(data.id),
            case_id: Number(data.case_id),
            assigned_to: Number(data.assigned_to),
            title: String(data.title),
            is_demo: Boolean(data.is_demo),
            case_number: String((cObj as { case_number?: string } | null)?.case_number || ''),
          };
        }
      } else {
        taskRow = db
          .prepare(
            `SELECT t.id, t.case_id, t.assigned_to, t.title, t.is_demo, c.case_number
             FROM tasks t JOIN cases c ON t.case_id = c.id WHERE t.id = ?`
          )
          .get(taskId) as typeof taskRow;
      }

      if (!taskRow) {
        res.status(404).json({ error: 'Task not found.' });
        return;
      }
      const user = req.user!;
      if (
        user.role !== 'SUPER_ADMIN' &&
        user.role !== 'CASE_MANAGER' &&
        taskRow.assigned_to !== user.id &&
        !(await canUserAccessCase(user, taskRow.case_id))
      ) {
        res.status(403).json({ error: 'Access denied to comment on this task.' });
        return;
      }

      const now = new Date().toISOString();
      const validType = commentType === 'SUBMISSION' ? 'SUBMISSION' : 'COMMENT';
      let commentId: number;

      if (isSupabaseConfigured()) {
        const ins = await sbInsert<{ id: number }>('task_comments', {
          task_id: taskId,
          user_id: user.id,
          author_name: user.name,
          author_role: user.jobTitle || user.roleLabel,
          comment: comment.trim(),
          comment_type: validType,
          is_simulated: false,
          created_at: now,
        });
        commentId = Number(ins.id);
      } else {
        const ins = db
          .prepare(
            `INSERT INTO task_comments (task_id, user_id, author_name, author_role, comment, comment_type, is_simulated, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
          )
          .run(
            taskId,
            user.id,
            user.name,
            user.jobTitle || user.roleLabel,
            comment.trim(),
            validType,
            now
          );
        commentId = Number(ins.lastInsertRowid);
      }

      await recordActivityEvent({
        user,
        action: 'TASK_COMMENT_ADDED',
        details: `Commented on "${taskRow.title}": ${comment.trim().slice(0, 90)}`,
        caseId: taskRow.case_id,
        caseNumber: taskRow.case_number,
        entityType: 'TASK',
        entityId: taskId,
        isDemo: Boolean(taskRow.is_demo),
        isSimulated: false,
      });

      await broadcastEvent('task:updated', { taskId, caseId: taskRow.case_id }, { caseId: taskRow.case_id });
      res.status(201).json({ id: commentId });
    })
  );

  app.post(
    '/api/tasks/:id/review',
    requireAuth,
    requirePermission('tasks:approve'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const taskId = parsePositiveIntId(req.params.id);
      if (!taskId) {
        res.status(400).json({ error: 'Invalid task ID.' });
        return;
      }
      const { decision, comment, returnStatus } = req.body as {
        decision?: 'APPROVE' | 'REJECT';
        comment?: string;
        returnStatus?: 'IN_PROGRESS' | 'BLOCKED' | 'OPEN';
      };
      if (decision !== 'APPROVE' && decision !== 'REJECT') {
        res.status(400).json({ error: 'Decision must be APPROVE or REJECT.' });
        return;
      }

      let taskRow:
        | { id: number; case_id: number; assigned_to: number; title: string; is_demo: boolean | number; case_number: string }
        | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('tasks')
          .select('id, case_id, assigned_to, title, is_demo, cases(case_number)')
          .eq('id', taskId)
          .maybeSingle();
        if (data) {
          const cObj = Array.isArray(data.cases) ? data.cases[0] : data.cases;
          taskRow = {
            id: Number(data.id),
            case_id: Number(data.case_id),
            assigned_to: Number(data.assigned_to),
            title: String(data.title),
            is_demo: Boolean(data.is_demo),
            case_number: String((cObj as { case_number?: string } | null)?.case_number || ''),
          };
        }
      } else {
        taskRow = db
          .prepare(
            `SELECT t.id, t.case_id, t.assigned_to, t.title, t.is_demo, c.case_number
             FROM tasks t JOIN cases c ON t.case_id = c.id WHERE t.id = ?`
          )
          .get(taskId) as typeof taskRow;
      }

      if (!taskRow) {
        res.status(404).json({ error: 'Task not found.' });
        return;
      }

      const now = new Date().toISOString();
      const nextStatus: TaskStatus =
        decision === 'APPROVE'
          ? 'COMPLETED'
          : returnStatus && ['IN_PROGRESS', 'BLOCKED', 'OPEN'].includes(returnStatus)
          ? returnStatus
          : 'IN_PROGRESS';

      const commentText =
        comment?.trim() ||
        (decision === 'APPROVE'
          ? 'Approved task completion after supervisory review.'
          : 'Returned for follow-up revisions.');

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        await sb
          .from('tasks')
          .update({
            status: nextStatus,
            completed_at: decision === 'APPROVE' ? now : null,
          })
          .eq('id', taskId);

        await sbInsert('task_comments', {
          task_id: taskId,
          user_id: req.user!.id,
          author_name: req.user!.name,
          author_role: req.user!.jobTitle || req.user!.roleLabel,
          comment: commentText,
          comment_type: decision === 'APPROVE' ? 'REVIEW_APPROVAL' : 'REVIEW_REJECTION',
          is_simulated: false,
          created_at: now,
        });

        await sbInsert('investigation_timeline', {
          case_id: taskRow.case_id,
          event_time: now,
          title: `Task ${decision === 'APPROVE' ? 'Approved' : 'Returned'}`,
          description: `${req.user!.name} ${decision === 'APPROVE' ? 'approved' : 'returned'} "${taskRow.title}".`,
          event_type: 'TASK_REVIEW',
          actor_id: req.user!.id,
          is_demo: Boolean(taskRow.is_demo),
          is_simulated: false,
          created_at: now,
        });
      } else {
        db.prepare(`UPDATE tasks SET status = ?, completed_at = ? WHERE id = ?`).run(
          nextStatus,
          decision === 'APPROVE' ? now : null,
          taskId
        );

        db.prepare(
          `INSERT INTO task_comments (task_id, user_id, author_name, author_role, comment, comment_type, is_simulated, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
        ).run(
          taskId,
          req.user!.id,
          req.user!.name,
          req.user!.jobTitle || req.user!.roleLabel,
          commentText,
          decision === 'APPROVE' ? 'REVIEW_APPROVAL' : 'REVIEW_REJECTION',
          now
        );

        db.prepare(
          `INSERT INTO investigation_timeline (case_id, event_time, title, description, event_type, actor_id, is_demo, is_simulated, created_at)
           VALUES (?, ?, ?, ?, 'TASK_REVIEW', ?, ?, 0, ?)`
        ).run(
          taskRow.case_id,
          now,
          `Task ${decision === 'APPROVE' ? 'Approved' : 'Returned'}`,
          `${req.user!.name} ${decision === 'APPROVE' ? 'approved' : 'returned'} "${taskRow.title}".`,
          req.user!.id,
          taskRow.is_demo ? 1 : 0,
          now
        );
      }

      await createNotification({
        userId: taskRow.assigned_to,
        title: `Task ${decision === 'APPROVE' ? 'Approved' : 'Returned'}: ${taskRow.case_number}`,
        message: `${req.user!.name} ${decision === 'APPROVE' ? 'approved' : 'requested revisions on'} "${taskRow.title}".`,
        category: 'TASK_REVIEW',
        relatedCaseId: taskRow.case_id,
      });

      await recordAuditLog({
        user: req.user,
        action: decision === 'APPROVE' ? 'TASK_APPROVED' : 'TASK_REJECTED',
        entityType: 'TASK',
        entityId: taskId,
        details: `${decision} "${taskRow.title}": ${commentText}`,
        ipAddress: req.ip || '',
      });

      await recordActivityEvent({
        user: req.user,
        action: decision === 'APPROVE' ? 'TASK_REVIEW_APPROVED' : 'TASK_REVIEW_RETURNED',
        details: `${decision === 'APPROVE' ? 'Approved' : 'Returned'} "${taskRow.title}" (${nextStatus}).`,
        caseId: taskRow.case_id,
        caseNumber: taskRow.case_number,
        entityType: 'TASK',
        entityId: taskId,
        status: nextStatus,
        isDemo: Boolean(taskRow.is_demo),
        isSimulated: false,
      });

      await broadcastEvent(
        'task:updated',
        { taskId, caseId: taskRow.case_id, status: nextStatus },
        { caseId: taskRow.case_id }
      );
      await broadcastEvent(
        'case:updated',
        { caseId: taskRow.case_id, caseNumber: taskRow.case_number },
        { caseId: taskRow.case_id }
      );
      res.json({ ok: true, status: nextStatus });
    })
  );

  app.get(
    '/api/reports',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: rows, error } = await sb
          .from('reports')
          .select('*, cases(case_number, title), evidence(evidence_code)')
          .order('created_at', { ascending: false });
        if (error) throw new Error(`Supabase reports lookup failed: ${error.message}`);

        const usersMap = await getUserNamesMap();
        const visible = [];
        for (const r of rows || []) {
          const caseId = Number(r.case_id);
          if (!(await canUserAccessCase(req.user!, caseId))) continue;
          const cObj = Array.isArray(r.cases) ? r.cases[0] : r.cases;
          const evObj = Array.isArray(r.evidence) ? r.evidence[0] : r.evidence;
          visible.push({
            id: Number(r.id),
            reportNumber: r.report_number,
            caseId,
            caseNumber: (cObj as { case_number?: string } | null)?.case_number || '',
            caseTitle: (cObj as { title?: string } | null)?.title || '',
            evidenceId: r.evidence_id != null ? Number(r.evidence_id) : null,
            evidenceCode: (evObj as { evidence_code?: string } | null)?.evidence_code ?? null,
            analysisResultId: r.analysis_result_id != null ? Number(r.analysis_result_id) : null,
            reportType: r.report_type,
            title: r.title,
            humanConclusions: r.human_conclusions,
            aiContentSummary: r.ai_content_summary,
            status: r.status,
            createdBy: Number(r.created_by),
            createdByName: usersMap.get(Number(r.created_by))?.name || 'Staff',
            reviewedBy: r.reviewed_by != null ? Number(r.reviewed_by) : null,
            reviewedByName:
              r.reviewed_by != null ? usersMap.get(Number(r.reviewed_by))?.name ?? null : null,
            isDemo: Boolean(r.is_demo),
            isSimulated: Boolean(r.is_simulated),
            createdAt: r.created_at,
            updatedAt: r.updated_at,
          });
        }
        res.json(visible);
        return;
      }

      const rows = db
        .prepare(
          `SELECT r.id, r.report_number as reportNumber, r.case_id as caseId,
                  c.case_number as caseNumber, c.title as caseTitle,
                  r.evidence_id as evidenceId, e.evidence_code as evidenceCode,
                  r.analysis_result_id as analysisResultId, r.report_type as reportType,
                  r.title, r.human_conclusions as humanConclusions,
                  r.ai_content_summary as aiContentSummary, r.status,
                  r.created_by as createdBy, u1.name as createdByName,
                  r.reviewed_by as reviewedBy, u2.name as reviewedByName,
                  r.is_demo as isDemo, r.is_simulated as isSimulated,
                  r.created_at as createdAt, r.updated_at as updatedAt
           FROM reports r
           JOIN cases c ON r.case_id = c.id
           LEFT JOIN evidence e ON r.evidence_id = e.id
           JOIN users u1 ON r.created_by = u1.id
           LEFT JOIN users u2 ON r.reviewed_by = u2.id
           ORDER BY r.created_at DESC`
        )
        .all() as Array<{ caseId: number; isDemo: number; isSimulated: number }>;

      const visible = [];
      for (const r of rows) {
        if (await canUserAccessCase(req.user!, r.caseId)) {
          visible.push({ ...r, isDemo: Boolean(r.isDemo), isSimulated: Boolean(r.isSimulated) });
        }
      }
      res.json(visible);
    })
  );

  app.post(
    '/api/reports',
    requireAuth,
    requirePermission('reports:create'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const { caseId, evidenceId, analysisResultId, reportType, title, humanConclusions, aiContentSummary } =
        req.body as {
          caseId?: number;
          evidenceId?: number;
          analysisResultId?: number;
          reportType?: string;
          title?: string;
          humanConclusions?: string;
          aiContentSummary?: string;
        };

      const parsedCaseId = parsePositiveIntId(caseId);
      if (!parsedCaseId || !reportType?.trim() || !title?.trim() || !humanConclusions?.trim()) {
        res.status(400).json({
          error: 'Valid Case ID, report type, title, and human-authored conclusions are required.',
        });
        return;
      }

      let caseRow: { id: number; case_number: string; is_demo: boolean | number } | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('cases')
          .select('id, case_number, is_demo')
          .eq('id', parsedCaseId)
          .maybeSingle();
        if (data) {
          caseRow = {
            id: Number(data.id),
            case_number: String(data.case_number),
            is_demo: Boolean(data.is_demo),
          };
        }
      } else {
        caseRow = db
          .prepare(`SELECT id, case_number, is_demo FROM cases WHERE id = ?`)
          .get(parsedCaseId) as typeof caseRow;
      }

      if (!caseRow) {
        res.status(404).json({ error: 'Target case not found.' });
        return;
      }

      if (!(await canUserAccessCase(req.user!, parsedCaseId))) {
        res.status(403).json({ error: 'Access denied to case' });
        return;
      }

      let validEvidenceId: number | null = null;
      if (evidenceId !== undefined && evidenceId !== null) {
        validEvidenceId = parsePositiveIntId(evidenceId);
        let evOk = false;
        if (validEvidenceId) {
          if (isSupabaseConfigured()) {
            const sb = requireSupabaseAdmin();
            const { data } = await sb
              .from('evidence')
              .select('id')
              .eq('id', validEvidenceId)
              .eq('case_id', parsedCaseId)
              .maybeSingle();
            evOk = Boolean(data);
          } else {
            evOk = Boolean(
              db.prepare(`SELECT id FROM evidence WHERE id = ? AND case_id = ?`).get(validEvidenceId, parsedCaseId)
            );
          }
        }
        if (!validEvidenceId || !evOk) {
          res.status(400).json({ error: 'Referenced evidence does not belong to target case.' });
          return;
        }
      }

      let validAnalysisId: number | null = null;
      if (analysisResultId !== undefined && analysisResultId !== null) {
        validAnalysisId = parsePositiveIntId(analysisResultId);
        let arOk = false;
        if (validAnalysisId) {
          if (isSupabaseConfigured()) {
            const sb = requireSupabaseAdmin();
            const { data } = await sb
              .from('analysis_results')
              .select('id')
              .eq('id', validAnalysisId)
              .eq('case_id', parsedCaseId)
              .maybeSingle();
            arOk = Boolean(data);
          } else {
            arOk = Boolean(
              db
                .prepare(`SELECT id FROM analysis_results WHERE id = ? AND case_id = ?`)
                .get(validAnalysisId, parsedCaseId)
            );
          }
        }
        if (!validAnalysisId || !arOk) {
          res.status(400).json({ error: 'Referenced analysis result does not belong to target case.' });
          return;
        }
      }

      const now = new Date().toISOString();
      const reportNumber = await allocateSequenceCode(
        'reports',
        'report_number',
        'RPT',
        new Date().getFullYear()
      );
      let newReportId: number;

      if (isSupabaseConfigured()) {
        const ins = await sbInsert<{ id: number }>('reports', {
          report_number: reportNumber,
          case_id: parsedCaseId,
          evidence_id: validEvidenceId,
          analysis_result_id: validAnalysisId,
          report_type: reportType.trim(),
          title: title.trim(),
          human_conclusions: humanConclusions.trim(),
          ai_content_summary: (aiContentSummary || '').trim(),
          status: 'SUBMITTED',
          created_by: req.user!.id,
          is_demo: Boolean(caseRow.is_demo),
          is_simulated: false,
          created_at: now,
          updated_at: now,
        });
        newReportId = Number(ins.id);
      } else {
        const r = db
          .prepare(
            `INSERT INTO reports (report_number, case_id, evidence_id, analysis_result_id, report_type, title, human_conclusions, ai_content_summary, status, created_by, is_demo, is_simulated, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SUBMITTED', ?, ?, 0, ?, ?)`
          )
          .run(
            reportNumber,
            parsedCaseId,
            validEvidenceId,
            validAnalysisId,
            reportType.trim(),
            title.trim(),
            humanConclusions.trim(),
            (aiContentSummary || '').trim(),
            req.user!.id,
            caseRow.is_demo ? 1 : 0,
            now,
            now
          );
        newReportId = Number(r.lastInsertRowid);
      }

      await recordAuditLog({
        user: req.user,
        action: 'REPORT_GENERATED',
        entityType: 'REPORT',
        entityId: reportNumber,
        details: `Generated ${reportType.trim()} (${title.trim()}).`,
        ipAddress: req.ip || '',
      });

      await recordActivityEvent({
        user: req.user,
        action: 'REPORT_SUBMITTED',
        details: `Submitted ${reportType.trim()} ${reportNumber} on ${caseRow.case_number}.`,
        caseId: parsedCaseId,
        caseNumber: caseRow.case_number,
        entityType: 'REPORT',
        entityId: reportNumber,
        isDemo: Boolean(caseRow.is_demo),
        isSimulated: false,
      });

      await broadcastEvent('case:updated', { caseId: parsedCaseId, caseNumber: caseRow.case_number }, { caseId: parsedCaseId });
      res.status(201).json({ id: newReportId, reportNumber });
    })
  );

  app.patch(
    '/api/reports/:id/status',
    requireAuth,
    requirePermission('reports:approve'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const reportId = parsePositiveIntId(req.params.id);
      if (!reportId) {
        res.status(400).json({ error: 'Invalid report ID.' });
        return;
      }
      const { status } = req.body as { status?: 'APPROVED' | 'REVISION_REQUESTED' };
      if (!status || !['APPROVED', 'REVISION_REQUESTED'].includes(status)) {
        res.status(400).json({ error: 'Invalid report review status.' });
        return;
      }

      let rpt:
        | { report_number: string; created_by: number; case_id: number; is_demo: boolean | number }
        | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('reports')
          .select('report_number, created_by, case_id, is_demo')
          .eq('id', reportId)
          .maybeSingle();
        if (data) {
          rpt = {
            report_number: String(data.report_number),
            created_by: Number(data.created_by),
            case_id: Number(data.case_id),
            is_demo: Boolean(data.is_demo),
          };
        }
      } else {
        rpt = db
          .prepare(`SELECT report_number, created_by, case_id, is_demo FROM reports WHERE id = ?`)
          .get(reportId) as typeof rpt;
      }

      if (!rpt) {
        res.status(404).json({ error: 'Report not found' });
        return;
      }

      const now = new Date().toISOString();
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        await sb
          .from('reports')
          .update({ status, reviewed_by: req.user!.id, updated_at: now })
          .eq('id', reportId);
      } else {
        db.prepare(`UPDATE reports SET status = ?, reviewed_by = ?, updated_at = ? WHERE id = ?`).run(
          status,
          req.user!.id,
          now,
          reportId
        );
      }

      await createNotification({
        userId: rpt.created_by,
        title: `Report ${rpt.report_number} ${status === 'APPROVED' ? 'Approved' : 'Needs Revision'}`,
        message: `${req.user!.name} marked ${rpt.report_number} as ${status}.`,
        category: 'REPORT_REVIEW',
        relatedCaseId: rpt.case_id,
      });

      await recordAuditLog({
        user: req.user,
        action: 'REPORT_STATUS_UPDATED',
        entityType: 'REPORT',
        entityId: rpt.report_number,
        details: `Report marked ${status}.`,
        ipAddress: req.ip || '',
      });

      await recordActivityEvent({
        user: req.user,
        action: 'REPORT_STATUS_UPDATED',
        details: `Marked ${rpt.report_number} as ${status}.`,
        caseId: rpt.case_id,
        entityType: 'REPORT',
        entityId: rpt.report_number,
        isDemo: Boolean(rpt.is_demo),
        isSimulated: false,
      });

      await broadcastEvent('case:updated', { caseId: rpt.case_id }, { caseId: rpt.case_id });
      res.json({ ok: true });
    })
  );

  app.get(
    '/api/notifications',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data, error } = await sb
          .from('notifications')
          .select('*')
          .eq('user_id', req.user!.id)
          .order('created_at', { ascending: false })
          .limit(50);
        if (error) throw new Error(`Supabase notifications lookup failed: ${error.message}`);
        res.json(
          (data || []).map((r) => ({
            id: Number(r.id),
            userId: Number(r.user_id),
            title: r.title,
            message: r.message,
            category: r.category,
            relatedCaseId: r.related_case_id != null ? Number(r.related_case_id) : null,
            relatedEvidenceId: r.related_evidence_id != null ? Number(r.related_evidence_id) : null,
            isRead: Boolean(r.is_read),
            createdAt: r.created_at,
          }))
        );
        return;
      }

      const rows = db
        .prepare(
          `SELECT id, user_id as userId, title, message, category,
                  related_case_id as relatedCaseId, related_evidence_id as relatedEvidenceId,
                  is_read as isRead, created_at as createdAt
           FROM notifications
           WHERE user_id = ?
           ORDER BY created_at DESC LIMIT 50`
        )
        .all(req.user!.id) as Array<{ isRead: number }>;
      res.json(rows.map((r) => ({ ...r, isRead: Boolean(r.isRead) })));
    })
  );

  app.patch(
    '/api/notifications/:id/read',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const notifId = parsePositiveIntId(req.params.id);
      if (!notifId) {
        res.status(400).json({ error: 'Invalid notification ID.' });
        return;
      }
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        await sb
          .from('notifications')
          .update({ is_read: true })
          .eq('id', notifId)
          .eq('user_id', req.user!.id);
      } else {
        db.prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?`).run(
          notifId,
          req.user!.id
        );
      }
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/notifications/read-all',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        await sb.from('notifications').update({ is_read: true }).eq('user_id', req.user!.id);
      } else {
        db.prepare(`UPDATE notifications SET is_read = 1 WHERE user_id = ?`).run(req.user!.id);
      }
      res.json({ ok: true });
    })
  );

  app.get(
    '/api/audit-logs',
    requireAuth,
    requirePermission('audit:view'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const action = String(req.query.action || '').trim();
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        let query = sb
          .from('audit_logs')
          .select('*')
          .order('id', { ascending: false })
          .limit(200);
        if (action) {
          query = query.ilike('action', `%${action}%`);
        }
        const { data, error } = await query;
        if (error) throw new Error(`Supabase audit_logs lookup failed: ${error.message}`);
        res.json(
          (data || []).map((r) => ({
            id: Number(r.id),
            userId: r.user_id != null ? Number(r.user_id) : null,
            userEmail: r.user_email,
            roleName: r.role_name,
            action: r.action,
            entityType: r.entity_type,
            entityId: r.entity_id,
            details: r.details,
            ipAddress: r.ip_address,
            timestamp: r.timestamp,
          }))
        );
        return;
      }

      const baseSelect = `
        SELECT id, user_id as userId, user_email as userEmail, role_name as roleName,
               action, entity_type as entityType, entity_id as entityId,
               details, ip_address as ipAddress, timestamp
        FROM audit_logs
      `;
      const rows = action
        ? db.prepare(`${baseSelect} WHERE action LIKE ? ORDER BY id DESC LIMIT 200`).all(`%${action}%`)
        : db.prepare(`${baseSelect} ORDER BY id DESC LIMIT 200`).all();
      res.json(rows);
    })
  );

  app.get(
    '/api/settings',
    requireAuth,
    asyncHandler(async (_req: AuthenticatedRequest, res: Response) => {
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data, error } = await sb.from('agency_settings').select('key, value');
        if (error) throw new Error(`Supabase agency_settings lookup failed: ${error.message}`);
        const settings: Record<string, string> = {};
        for (const r of data || []) settings[String(r.key)] = String(r.value);
        res.json(settings);
        return;
      }

      const rows = db.prepare(`SELECT key, value, updated_at FROM agency_settings`).all() as Array<{
        key: string;
        value: string;
        updated_at: string;
      }>;
      const settings: Record<string, string> = {};
      for (const r of rows) settings[r.key] = r.value;
      res.json(settings);
    })
  );

  app.put(
    '/api/settings',
    requireAuth,
    requirePermission('settings:manage'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const updates = req.body as Record<string, string>;
      if (updates.evidence_retention_days !== undefined) {
        const days = Number(updates.evidence_retention_days);
        if (!Number.isInteger(days) || days < 1 || days > 36500) {
          res.status(400).json({ error: 'Evidence retention days must be an integer between 1 and 36500.' });
          return;
        }
      }
      if (updates.session_ttl_hours !== undefined) {
        const hrs = Number(updates.session_ttl_hours);
        if (!Number.isInteger(hrs) || hrs < 1 || hrs > 72) {
          res.status(400).json({ error: 'Session TTL hours must be an integer between 1 and 72.' });
          return;
        }
      }
      if (
        updates.demo_mode_enabled !== undefined &&
        !['true', 'false'].includes(String(updates.demo_mode_enabled))
      ) {
        res.status(400).json({ error: 'demo_mode_enabled must be "true" or "false".' });
        return;
      }

      const now = new Date().toISOString();
      const allowedKeys = [
        'agency_name',
        'evidence_retention_days',
        'require_preservation_hold_on_active_cases',
        'session_ttl_hours',
        'demo_mode_enabled',
      ];

      if (isSupabaseConfigured()) {
        for (const k of allowedKeys) {
          if (updates[k] !== undefined) {
            await sbUpsert(
              'agency_settings',
              { key: k, value: String(updates[k]).trim(), updated_at: now },
              'key'
            );
          }
        }
      } else {
        const stmt = db.prepare(
          `INSERT INTO agency_settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        );
        for (const k of allowedKeys) {
          if (updates[k] !== undefined) {
            stmt.run(k, String(updates[k]).trim(), now);
          }
        }
      }

      await recordAuditLog({
        user: req.user,
        action: 'SETTINGS_UPDATED',
        entityType: 'SYSTEM',
        entityId: 'agency_settings',
        details: 'Agency configuration updated.',
        ipAddress: req.ip || '',
      });
      res.json({ ok: true });
    })
  );

  app.get(
    '/api/activities',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const caseId = parsePositiveIntId(req.query.caseId);
      const userId = parsePositiveIntId(req.query.userId);
      const onlyDemo = req.query.demoOnly === '1';
      const limit = Math.min(100, Math.max(10, Number(req.query.limit || 50) || 50));

      if (caseId && !(await canUserAccessCase(req.user!, caseId))) {
        res.status(403).json({ error: 'Access denied to case activity.' });
        return;
      }

      const feed = await getRecentActivityFeed({ limit, caseId, userId, onlyDemo });
      if (req.user!.role === 'SUPER_ADMIN' || req.user!.role === 'CASE_MANAGER') {
        res.json(feed);
        return;
      }
      const filtered = [];
      for (const item of feed) {
        if (
          item.userId === req.user!.id ||
          (item.caseId !== null && (await canUserAccessCase(req.user!, item.caseId)))
        ) {
          filtered.push(item);
        }
      }
      res.json(filtered);
    })
  );

  app.get(
    '/api/demo/status',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      if (req.user!.role !== 'SUPER_ADMIN' && !req.user!.isDemo) {
        res.status(403).json({ error: 'Demo environment status is restricted to Super Admins and Demo personnel.' });
        return;
      }
      res.json(await getDemoStatusPayload());
    })
  );

  app.post(
    '/api/demo/seed',
    requireAuth,
    requirePermission('settings:manage'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const result = await seedDemoWorkspace(req.user!.id);
      const status = await getDemoStatusPayload();
      await broadcastEvent('demo:simulation_update', status, { demoOnly: true });
      await broadcastEvent('case:updated', { action: 'demo_seeded', caseId: result.demoCaseId }, { demoOnly: true });
      res.json({ ...result, status });
    })
  );

  app.post(
    '/api/demo/simulation/start',
    requireAuth,
    requirePermission('settings:manage'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      res.json(await startDemoSimulation(req.user!));
    })
  );

  app.post(
    '/api/demo/simulation/pause',
    requireAuth,
    requirePermission('settings:manage'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      res.json(await pauseDemoSimulation(req.user!));
    })
  );

  app.post(
    '/api/demo/simulation/resume',
    requireAuth,
    requirePermission('settings:manage'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      res.json(await resumeDemoSimulation(req.user!));
    })
  );

  app.post(
    '/api/demo/simulation/stop',
    requireAuth,
    requirePermission('settings:manage'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      res.json(await stopDemoSimulation(req.user!));
    })
  );

  app.post(
    '/api/demo/simulation/reset',
    requireAuth,
    requirePermission('settings:manage'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      res.json(await resetDemoSimulation(req.user!));
    })
  );

  app.patch(
    '/api/demo/simulation/speed',
    requireAuth,
    requirePermission('settings:manage'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const speed = Number((req.body as { speed?: number }).speed);
      if (![0.5, 1, 2, 4].includes(speed)) {
        res.status(400).json({ error: 'Speed must be 0.5, 1, 2, or 4.' });
        return;
      }
      res.json(await setDemoSimulationSpeed(req.user!, speed));
    })
  );

  app.get(
    '/api/admin/export-backup',
    requireAuth,
    requirePermission('settings:manage'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        if (req.user!.role !== 'SUPER_ADMIN') {
          res.status(403).json({ error: 'Super Admin access required for full agency backup export.' });
          return;
        }

        await ensureEvidenceVaultFilesOnDisk();

        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupFilename = `aegis-forensics-backup-${timestamp}.zip`;

        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${backupFilename}"`);

        const archive = new ZipArchiveBuilder();
        archive.on('error', (err: Error) => {
          if (!res.headersSent) {
            res.status(500).json({ error: err.message });
          }
        });

        archive.pipe(res);

        if (isSupabaseConfigured()) {
          const sb = requireSupabaseAdmin();
          const bucket = getSupabaseStorageBucket();

          const manifest = {
            exportedAt: new Date().toISOString(),
            backend: 'supabase-postgres',
            storageBucket: bucket,
            tables: {} as Record<string, number>,
          };

          let evidenceFilePaths: string[] = [];

          for (const table of BACKUP_TABLES) {
            const { data, error } = await sb.from(table).select('*');
            if (error) {
              throw new Error(`Supabase export failed on table "${table}": ${error.message}`);
            }
            const rows = data || [];
            manifest.tables[table] = rows.length;
            archive.append(Buffer.from(JSON.stringify(rows, null, 2), 'utf8'), {
              name: `supabase-export/${table}.json`,
            });
            if (table === 'evidence_files') {
              evidenceFilePaths = rows
                .map((r) => String((r as { stored_path?: string }).stored_path || '').trim())
                .filter(Boolean);
            }
          }

          archive.append(Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'), {
            name: 'supabase-export/manifest.json',
          });

          const downloadedKeys = new Set<string>();
          const { data: bucketObjects } = await sb.storage.from(bucket).list('', { limit: 1000 });
          const allKeys = Array.from(
            new Set([
              ...evidenceFilePaths,
              ...(bucketObjects || []).map((o) => o.name).filter(Boolean),
            ])
          );

          for (const key of allKeys) {
            try {
              const cleanKey = sanitizeRelativeStorageKey(key);
              if (downloadedKeys.has(cleanKey)) continue;
              const { data: blob, error: dlErr } = await sb.storage.from(bucket).download(cleanKey);
              if (dlErr || !blob) continue;
              const buf = Buffer.from(await blob.arrayBuffer());
              archive.append(buf, { name: `storage/evidence/${cleanKey}` });
              downloadedKeys.add(cleanKey);
            } catch {
              // skip invalid path
            }
          }

          for (const relativePath of Object.values(GENERATED_ASSETS)) {
            const assetFullPath = path.resolve(process.cwd(), relativePath);
            if (fs.existsSync(assetFullPath) && fs.statSync(assetFullPath).isFile()) {
              archive.file(assetFullPath, { name: relativePath });
            }
          }

          await archive.finalize();

          await recordAuditLog({
            user: req.user,
            action: 'AGENCY_BACKUP_EXPORTED',
            entityType: 'SYSTEM',
            entityId: 'BACKUP_ZIP',
            details: `Exported Supabase Postgres tables (${BACKUP_TABLES.length}), private storage objects (${downloadedKeys.size}), and forensic assets.`,
            ipAddress: req.ip || '',
          });
          return;
        }

        // SQLite + Local FS branch
        const tempBackupDir = path.join(path.dirname(DB_PATH), 'backups');
        if (!fs.existsSync(tempBackupDir)) {
          fs.mkdirSync(tempBackupDir, { recursive: true });
        }
        const tempBackupPath = path.join(tempBackupDir, `forensics-backup-${Date.now()}.db`);
        await db.backup(tempBackupPath);

        if (fs.existsSync(tempBackupPath)) {
          archive.file(tempBackupPath, { name: 'data/forensics.db' });
        }

        if (fs.existsSync(STORAGE_ROOT)) {
          const files = fs.readdirSync(STORAGE_ROOT);
          for (const filename of files) {
            const fullFilePath = path.join(STORAGE_ROOT, filename);
            if (fs.statSync(fullFilePath).isFile()) {
              archive.file(fullFilePath, { name: `storage/evidence/${filename}` });
            }
          }
        }

        for (const relativePath of Object.values(GENERATED_ASSETS)) {
          const assetFullPath = path.resolve(process.cwd(), relativePath);
          if (fs.existsSync(assetFullPath) && fs.statSync(assetFullPath).isFile()) {
            archive.file(assetFullPath, { name: relativePath });
          }
        }

        const cleanupTemp = () => {
          try {
            if (fs.existsSync(tempBackupPath)) {
              fs.unlinkSync(tempBackupPath);
            }
          } catch {
            // ignore temp cleanup failure
          }
        };

        res.on('close', cleanupTemp);

        try {
          await archive.finalize();
        } finally {
          cleanupTemp();
        }

        await recordAuditLog({
          user: req.user,
          action: 'AGENCY_BACKUP_EXPORTED',
          entityType: 'SYSTEM',
          entityId: 'BACKUP_ZIP',
          details: 'Exported complete agency SQLite database, evidence vault files, and referenced forensic assets.',
          ipAddress: req.ip || '',
        });
      } catch (err) {
        if (!res.headersSent) {
          res.status(500).json({ error: err instanceof Error ? err.message : 'Backup export failed' });
        }
      }
    }
  );
}
