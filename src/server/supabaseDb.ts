import { requireSupabaseAdmin } from './supabase';

export async function sbMaxId(table: string): Promise<number> {
  const sb = requireSupabaseAdmin();
  const { data, error } = await sb
    .from(table)
    .select('id')
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    throw new Error(`Supabase max(id) query failed on "${table}": ${error.message}`);
  }
  return Number((data as { id?: number } | null)?.id ?? 0);
}

/**
 * Inserts a row into a Postgres table whose IDENTITY sequence may lag behind
 * explicit-ID migrated rows by allocating max(id)+1 and retrying on 23505 PK conflict.
 */
export async function sbInsert<T = Record<string, unknown>>(
  table: string,
  row: Record<string, unknown>,
  selectCols = '*'
): Promise<T> {
  const sb = requireSupabaseAdmin();
  const hasExplicitId = row.id !== undefined && row.id !== null;

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const payload = hasExplicitId
      ? row
      : { ...row, id: (await sbMaxId(table)) + 1 + attempt };

    const { data, error } = await sb
      .from(table)
      .insert(payload)
      .select(selectCols)
      .single();

    if (!error) {
      return data as T;
    }
    if (!hasExplicitId && error.code === '23505' && attempt < 5) {
      continue;
    }
    throw new Error(`Supabase insert into "${table}" failed: ${error.message}`);
  }

  throw new Error(`Supabase insert into "${table}" exhausted ID retry attempts.`);
}

export async function sbUpsert<T = Record<string, unknown>>(
  table: string,
  row: Record<string, unknown>,
  onConflict: string,
  selectCols = '*'
): Promise<T> {
  const sb = requireSupabaseAdmin();
  const { data, error } = await sb
    .from(table)
    .upsert(row, { onConflict })
    .select(selectCols)
    .single();
  if (error) {
    throw new Error(`Supabase upsert into "${table}" failed: ${error.message}`);
  }
  return data as T;
}

export async function sbInsertIgnore(
  table: string,
  row: Record<string, unknown>,
  onConflict: string
): Promise<void> {
  const sb = requireSupabaseAdmin();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const payload =
      row.id !== undefined && row.id !== null
        ? row
        : { ...row, id: (await sbMaxId(table)) + 1 + attempt };
    const { error } = await sb
      .from(table)
      .upsert(payload, { onConflict, ignoreDuplicates: true });
    if (!error) return;
    if (error.code === '23505' && String(error.message).includes('_pkey') && attempt < 4) {
      continue;
    }
    throw new Error(`Supabase insert-ignore into "${table}" failed: ${error.message}`);
  }
}

export async function sbCount(
  table: string,
  applyFilters?: (q: any) => any
): Promise<number> {
  const sb = requireSupabaseAdmin();
  let query = sb.from(table).select('*', { count: 'exact', head: true });
  if (applyFilters) {
    query = applyFilters(query);
  }
  const { count, error } = await query;
  if (error) {
    throw new Error(`Supabase count on "${table}" failed: ${error.message}`);
  }
  return count ?? 0;
}

export async function sbAllocateNextEmployeeId(startAt = 1): Promise<string> {
  const sb = requireSupabaseAdmin();
  const { data, error } = await sb.from('users').select('employee_id');
  if (error) {
    throw new Error(`Supabase employee_id lookup failed: ${error.message}`);
  }
  const existing = new Set((data || []).map((r: { employee_id: string }) => r.employee_id));
  let seq = Math.max(1, Math.floor(startAt));
  while (seq < 100000) {
    const candidate = `EMP-${String(seq).padStart(4, '0')}`;
    if (!existing.has(candidate)) {
      return candidate;
    }
    seq += 1;
  }
  return `EMP-${Date.now()}`;
}

export async function sbAllocateNextSequenceCode(
  table: 'cases' | 'evidence' | 'reports',
  column: 'case_number' | 'evidence_code' | 'report_number',
  prefix: 'CASE' | 'EVD' | 'RPT',
  year: number = new Date().getFullYear()
): Promise<string> {
  const sb = requireSupabaseAdmin();
  const { data, error } = await sb.from(table).select(column);
  if (error) {
    throw new Error(`Supabase sequence lookup on "${table}" failed: ${error.message}`);
  }
  const existing = new Set(
    (data || []).map((r: Record<string, unknown>) => String(r[column] || ''))
  );
  let seq = Math.max(1, existing.size + 1);
  for (let attempts = 0; attempts < 5000; attempts += 1) {
    const candidate = `${prefix}-${year}-${String(seq).padStart(4, '0')}`;
    if (!existing.has(candidate)) {
      return candidate;
    }
    seq += 1;
  }
  return `${prefix}-${year}-${Date.now()}`;
}
