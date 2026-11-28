import type { NextFunction, Request, RequestHandler, Response } from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import { allocateNextEmployeeId, allocateNextSequenceCode, db } from './db';
import { isSupabaseConfigured, requireSupabaseAdmin } from './supabase';
import {
  sbAllocateNextEmployeeId,
  sbAllocateNextSequenceCode,
  sbCount,
  sbInsert,
} from './supabaseDb';
import { ALLOWED_MIME_TYPES } from './storage';
import { notifyUserRealtime } from './ws';
import type { AuthenticatedRequest } from './auth';

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME_TYPES.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error(`Unsupported forensic file MIME type: ${file.mimetype}`));
    }
  },
});

export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts. Please try again later.' },
});

export function asyncHandler(
  fn: (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> | void
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req as AuthenticatedRequest, res, next)).catch(next);
  };
}

export async function createNotification(params: {
  userId: number;
  title: string;
  message: string;
  category: string;
  relatedCaseId?: number | null;
  relatedEvidenceId?: number | null;
}): Promise<void> {
  const createdAt = new Date().toISOString();
  let newId: number;

  if (isSupabaseConfigured()) {
    const inserted = await sbInsert<{ id: number }>('notifications', {
      user_id: params.userId,
      title: params.title,
      message: params.message,
      category: params.category,
      related_case_id: params.relatedCaseId ?? null,
      related_evidence_id: params.relatedEvidenceId ?? null,
      is_read: false,
      created_at: createdAt,
    });
    newId = Number(inserted.id);
  } else {
    const res = db
      .prepare(
        `INSERT INTO notifications (user_id, title, message, category, related_case_id, related_evidence_id, is_read, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
      )
      .run(
        params.userId,
        params.title,
        params.message,
        params.category,
        params.relatedCaseId ?? null,
        params.relatedEvidenceId ?? null,
        createdAt
      );
    newId = Number(res.lastInsertRowid);
  }

  notifyUserRealtime(params.userId, {
    id: newId,
    userId: params.userId,
    title: params.title,
    message: params.message,
    category: params.category,
    relatedCaseId: params.relatedCaseId ?? null,
    relatedEvidenceId: params.relatedEvidenceId ?? null,
    isRead: false,
    createdAt,
  });
}

export async function getNextSequenceNumber(
  table: 'cases' | 'evidence' | 'reports' | 'users'
): Promise<number> {
  if (isSupabaseConfigured()) {
    return (await sbCount(table)) + 1;
  }
  const row = db.prepare(`SELECT COUNT(*) as cnt FROM ${table}`).get() as { cnt: number };
  return (row?.cnt ?? 0) + 1;
}

export async function allocateEmployeeId(startAt = 1): Promise<string> {
  if (isSupabaseConfigured()) {
    return sbAllocateNextEmployeeId(startAt);
  }
  return allocateNextEmployeeId(startAt);
}

export async function allocateSequenceCode(
  table: 'cases' | 'evidence' | 'reports',
  column: 'case_number' | 'evidence_code' | 'report_number',
  prefix: 'CASE' | 'EVD' | 'RPT',
  year: number = new Date().getFullYear()
): Promise<string> {
  if (isSupabaseConfigured()) {
    return sbAllocateNextSequenceCode(table, column, prefix, year);
  }
  return allocateNextSequenceCode(table, column, prefix, year);
}

export async function getUserNamesMap(): Promise<
  Map<
    number,
    {
      name: string;
      employeeId: string;
      role?: string;
      roleLabel?: string;
      jobTitle?: string;
      departmentId?: number;
      departmentName?: string;
    }
  >
> {
  const map = new Map<
    number,
    {
      name: string;
      employeeId: string;
      role?: string;
      roleLabel?: string;
      jobTitle?: string;
      departmentId?: number;
      departmentName?: string;
    }
  >();

  if (!isSupabaseConfigured()) {
    const rows = db
      .prepare(
        `SELECT u.id, u.employee_id, u.name, u.job_title, u.department_id,
                r.name as role_name, r.label as role_label, d.name as department_name
         FROM users u
         JOIN roles r ON u.role_id = r.id
         JOIN departments d ON u.department_id = d.id`
      )
      .all() as Array<{
      id: number;
      employee_id: string;
      name: string;
      job_title: string;
      department_id: number;
      role_name: string;
      role_label: string;
      department_name: string;
    }>;
    for (const u of rows) {
      map.set(Number(u.id), {
        name: String(u.name),
        employeeId: String(u.employee_id),
        role: u.role_name,
        roleLabel: u.role_label,
        jobTitle: u.job_title || u.role_label,
        departmentId: Number(u.department_id),
        departmentName: u.department_name,
      });
    }
    return map;
  }

  const sb = requireSupabaseAdmin();
  const { data, error } = await sb
    .from('users')
    .select('id, employee_id, name, job_title, department_id, roles(name, label), departments(name)');
  if (error) {
    throw new Error(`Supabase users map lookup failed: ${error.message}`);
  }
  for (const u of data || []) {
    const uAny = u as unknown as {
      id: number;
      employee_id: string;
      name: string;
      job_title: string;
      department_id: number;
      roles: { name: string; label: string } | { name: string; label: string }[] | null;
      departments: { name: string } | { name: string }[] | null;
    };
    const roleObj = Array.isArray(uAny.roles) ? uAny.roles[0] : uAny.roles;
    const deptObj = Array.isArray(uAny.departments) ? uAny.departments[0] : uAny.departments;
    map.set(Number(uAny.id), {
      name: String(uAny.name),
      employeeId: String(uAny.employee_id),
      role: roleObj?.name,
      roleLabel: roleObj?.label,
      jobTitle: uAny.job_title || roleObj?.label,
      departmentId: Number(uAny.department_id),
      departmentName: deptObj?.name,
    });
  }
  return map;
}
