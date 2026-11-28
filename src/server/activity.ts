import { db } from './db';
import { isSupabaseConfigured, requireSupabaseAdmin } from './supabase';
import { sbInsert } from './supabaseDb';
import { broadcastEvent } from './ws';
import type { ActivityFeedRecord, UserProfile } from '../shared/types';

export interface RecordActivityInput {
  user?: UserProfile | null;
  userId?: number | null;
  employeeId?: string | null;
  employeeName?: string;
  employeeRole?: string;
  departmentName?: string;
  action: string;
  details: string;
  caseId?: number | null;
  caseNumber?: string | null;
  entityType: string;
  entityId: string | number;
  status?: string;
  isDemo?: boolean;
  isSimulated?: boolean;
  createdAt?: string;
}

export async function recordActivityEvent(
  input: RecordActivityInput
): Promise<ActivityFeedRecord> {
  const createdAt = input.createdAt || new Date().toISOString();
  const userId = input.user?.id ?? input.userId ?? null;
  const employeeId = input.user?.employeeId ?? input.employeeId ?? null;
  const employeeName = input.user?.name ?? input.employeeName ?? 'System';
  const employeeRole =
    input.employeeRole ||
    input.user?.jobTitle ||
    input.user?.roleLabel ||
    input.user?.role ||
    'System';
  const departmentName = input.user?.departmentName ?? input.departmentName ?? '';
  const isDemo = input.isDemo ?? Boolean(input.user?.isDemo);
  const isSimulated = Boolean(input.isSimulated);
  const status = input.status || (isSimulated ? 'SIMULATED ACTIVITY' : 'RECORDED');

  let resolvedCaseNumber = input.caseNumber ?? null;

  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    if (!resolvedCaseNumber && input.caseId) {
      const { data: cRow } = await sb
        .from('cases')
        .select('case_number')
        .eq('id', input.caseId)
        .maybeSingle();
      if (cRow?.case_number) resolvedCaseNumber = String(cRow.case_number);
    }

    const inserted = await sbInsert<{ id: number }>('activity_feed', {
      user_id: userId,
      employee_id: employeeId,
      employee_name: employeeName,
      employee_role: employeeRole,
      department_name: departmentName,
      action: input.action,
      details: input.details,
      case_id: input.caseId ?? null,
      case_number: resolvedCaseNumber,
      entity_type: input.entityType,
      entity_id: String(input.entityId),
      status,
      is_demo: isDemo,
      is_simulated: isSimulated,
      created_at: createdAt,
    });

    if (userId) {
      await sb.from('users').update({ last_activity_at: createdAt }).eq('id', userId);
    }

    const record: ActivityFeedRecord = {
      id: Number(inserted.id),
      userId,
      employeeId,
      employeeName,
      employeeRole,
      departmentName,
      action: input.action,
      details: input.details,
      caseId: input.caseId ?? null,
      caseNumber: resolvedCaseNumber,
      entityType: input.entityType,
      entityId: String(input.entityId),
      status,
      isDemo,
      isSimulated,
      createdAt,
    };

    await broadcastEvent('activity:new', record, {
      caseId: record.caseId,
      demoOnly: record.isDemo && !record.caseId,
    });
    return record;
  }

  if (!resolvedCaseNumber && input.caseId) {
    const cRow = db
      .prepare(`SELECT case_number FROM cases WHERE id = ?`)
      .get(input.caseId) as { case_number: string } | undefined;
    if (cRow) resolvedCaseNumber = cRow.case_number;
  }

  const res = db
    .prepare(
      `INSERT INTO activity_feed (
        user_id, employee_id, employee_name, employee_role, department_name,
        action, details, case_id, case_number, entity_type, entity_id,
        status, is_demo, is_simulated, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      userId,
      employeeId,
      employeeName,
      employeeRole,
      departmentName,
      input.action,
      input.details,
      input.caseId ?? null,
      resolvedCaseNumber,
      input.entityType,
      String(input.entityId),
      status,
      isDemo ? 1 : 0,
      isSimulated ? 1 : 0,
      createdAt
    );

  if (userId) {
    db.prepare(`UPDATE users SET last_activity_at = ? WHERE id = ?`).run(createdAt, userId);
  }

  const record: ActivityFeedRecord = {
    id: Number(res.lastInsertRowid),
    userId,
    employeeId,
    employeeName,
    employeeRole,
    departmentName,
    action: input.action,
    details: input.details,
    caseId: input.caseId ?? null,
    caseNumber: resolvedCaseNumber,
    entityType: input.entityType,
    entityId: String(input.entityId),
    status,
    isDemo,
    isSimulated,
    createdAt,
  };

  await broadcastEvent('activity:new', record, {
    caseId: record.caseId,
    demoOnly: record.isDemo && !record.caseId,
  });
  return record;
}

export async function getRecentActivityFeed(options?: {
  limit?: number;
  caseId?: number | null;
  userId?: number | null;
  onlyDemo?: boolean;
}): Promise<ActivityFeedRecord[]> {
  const limit = Math.max(1, Math.min(200, options?.limit ?? 50));

  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    let query = sb
      .from('activity_feed')
      .select(
        'id, user_id, employee_id, employee_name, employee_role, department_name, action, details, case_id, case_number, entity_type, entity_id, status, is_demo, is_simulated, created_at'
      )
      .order('id', { ascending: false })
      .limit(limit);

    if (options?.caseId) {
      query = query.eq('case_id', options.caseId);
    }
    if (options?.userId) {
      query = query.eq('user_id', options.userId);
    }
    if (options?.onlyDemo) {
      query = query.eq('is_demo', true);
    }

    const { data, error } = await query;
    if (error) {
      throw new Error(`Supabase activity_feed lookup failed: ${error.message}`);
    }
    return (data || []).map((r) => ({
      id: Number(r.id),
      userId: r.user_id != null ? Number(r.user_id) : null,
      employeeId: r.employee_id ?? null,
      employeeName: String(r.employee_name || ''),
      employeeRole: String(r.employee_role || ''),
      departmentName: String(r.department_name || ''),
      action: String(r.action || ''),
      details: String(r.details || ''),
      caseId: r.case_id != null ? Number(r.case_id) : null,
      caseNumber: r.case_number ?? null,
      entityType: String(r.entity_type || ''),
      entityId: String(r.entity_id || ''),
      status: String(r.status || 'RECORDED'),
      isDemo: Boolean(r.is_demo),
      isSimulated: Boolean(r.is_simulated),
      createdAt: String(r.created_at || ''),
    }));
  }

  const clauses: string[] = [];
  const params: unknown[] = [];

  if (options?.caseId) {
    clauses.push('case_id = ?');
    params.push(options.caseId);
  }
  if (options?.userId) {
    clauses.push('user_id = ?');
    params.push(options.userId);
  }
  if (options?.onlyDemo) {
    clauses.push('is_demo = 1');
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT id, user_id as userId, employee_id as employeeId, employee_name as employeeName,
              employee_role as employeeRole, department_name as departmentName,
              action, details, case_id as caseId, case_number as caseNumber,
              entity_type as entityType, entity_id as entityId, status,
              is_demo as isDemo, is_simulated as isSimulated, created_at as createdAt
       FROM activity_feed
       ${where}
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(...params, limit) as Array<
    Omit<ActivityFeedRecord, 'isDemo' | 'isSimulated'> & { isDemo: number; isSimulated: number }
  >;

  return rows.map((r) => ({
    ...r,
    isDemo: Boolean(r.isDemo),
    isSimulated: Boolean(r.isSimulated),
  }));
}
