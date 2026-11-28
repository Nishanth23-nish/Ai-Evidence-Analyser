import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { getSupabaseAdminClient, getSupabaseConfig, getSupabaseStorageBucket } from '../src/server/supabase';
import { STORAGE_ROOT } from '../src/server/storage';

const REQUIRED_ENV = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'] as const;

function validateEnvironment(): void {
  const missing = REQUIRED_ENV.filter((key) => !(process.env[key] || '').trim());
  if (missing.length > 0) {
    console.error(
      `[migrate-sqlite-to-supabase] Missing required environment variable(s): ${missing.join(', ')}.\n` +
        `Configure them from Supabase Dashboard -> Project Settings -> API before running this migration.`
    );
    process.exit(1);
  }
}

function toBool(v: unknown): boolean {
  return v === 1 || v === true || v === '1' || v === 'true';
}

function safeJson(raw: unknown, fallback: unknown): unknown {
  if (raw == null || raw === '') return fallback;
  if (typeof raw === 'object') return raw;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch {
      return fallback;
    }
  }
  return fallback;
}

async function upsertBatch(
  table: string,
  rows: Record<string, unknown>[],
  onConflict = 'id'
): Promise<number> {
  if (rows.length === 0) return 0;
  const supabase = getSupabaseAdminClient();
  if (!supabase) throw new Error('Supabase client unavailable');

  const chunkSize = 200;
  let migrated = 0;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const { error } = await supabase.from(table).upsert(chunk, { onConflict });
    if (error) {
      throw new Error(`Failed upserting into "${table}": ${error.message}`);
    }
    migrated += chunk.length;
  }
  return migrated;
}

async function ensureBucketExists(bucketName: string): Promise<void> {
  const supabase = getSupabaseAdminClient();
  if (!supabase) throw new Error('Supabase client unavailable');
  const { data: buckets, error: listErr } = await supabase.storage.listBuckets();
  if (listErr) {
    throw new Error(`Unable to list Supabase Storage buckets: ${listErr.message}`);
  }
  if (!buckets?.some((b) => b.name === bucketName)) {
    const { error: createErr } = await supabase.storage.createBucket(bucketName, {
      public: false,
    });
    if (createErr) {
      throw new Error(`Unable to create Supabase Storage bucket "${bucketName}": ${createErr.message}`);
    }
  }
}

async function run(): Promise<void> {
  validateEnvironment();
  const config = getSupabaseConfig();
  const bucket = getSupabaseStorageBucket();
  const configuredDbPath = (process.env.SQLITE_DB_PATH || process.env.DATABASE_PATH || '').trim();
  const dbPath = /\.(db|sqlite|sqlite3)$/i.test(configuredDbPath)
    ? path.resolve(configuredDbPath)
    : path.resolve(process.cwd(), 'data', 'forensics.db');

  if (!fs.existsSync(dbPath)) {
    console.error(`[migrate-sqlite-to-supabase] SQLite database not found at ${dbPath}`);
    process.exit(1);
  }

  console.log(`[migrate-sqlite-to-supabase] Connecting to Supabase at ${config.url}`);
  const sqlite = new Database(dbPath, { readonly: true });

  const readAll = (table: string): Record<string, unknown>[] => {
    const exists = sqlite
      .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`)
      .get(table);
    if (!exists) return [];
    return sqlite.prepare(`SELECT * FROM ${table}`).all() as Record<string, unknown>[];
  };

  await upsertBatch('roles', readAll('roles'));
  await upsertBatch('departments', readAll('departments'));
  await upsertBatch(
    'users',
    readAll('users').map((r) => ({
      ...r,
      is_demo: toBool(r.is_demo),
      is_simulated_online: toBool(r.is_simulated_online),
    }))
  );
  await upsertBatch('sessions', readAll('sessions'));
  await upsertBatch('password_resets', readAll('password_resets'));
  await upsertBatch(
    'cases',
    readAll('cases').map((r) => ({ ...r, is_demo: toBool(r.is_demo) }))
  );
  await upsertBatch('case_assignments', readAll('case_assignments'));
  await upsertBatch(
    'evidence',
    readAll('evidence').map((r) => ({
      ...r,
      preservation_hold: toBool(r.preservation_hold),
      documentation_complete: toBool(r.documentation_complete),
      is_demo: toBool(r.is_demo),
    }))
  );

  const evidenceFiles = readAll('evidence_files').map((r) => ({
    ...r,
    metadata_json: safeJson(r.metadata_json, {}),
  }));
  await upsertBatch('evidence_files', evidenceFiles);

  await upsertBatch('evidence_transfers', readAll('evidence_transfers'));
  await upsertBatch(
    'chain_of_custody',
    readAll('chain_of_custody').map((r) => ({ ...r, verified: toBool(r.verified) }))
  );
  await upsertBatch(
    'analysis_requests',
    readAll('analysis_requests').map((r) => ({
      ...r,
      is_demo: toBool(r.is_demo),
      is_simulated: toBool(r.is_simulated),
    }))
  );
  await upsertBatch(
    'analysis_results',
    readAll('analysis_results').map((r) => ({
      ...r,
      ai_findings_json: safeJson(r.ai_findings_json, []),
      timeline_events_json: r.timeline_events_json ? safeJson(r.timeline_events_json, []) : null,
      grounding_sources_json: safeJson(r.grounding_sources_json, []),
      is_demo: toBool(r.is_demo),
      is_simulated: toBool(r.is_simulated),
    }))
  );
  await upsertBatch(
    'investigation_notes',
    readAll('investigation_notes').map((r) => ({
      ...r,
      is_crime_scene: toBool(r.is_crime_scene),
      is_demo: toBool(r.is_demo),
      is_simulated: toBool(r.is_simulated),
    }))
  );
  await upsertBatch(
    'investigation_timeline',
    readAll('investigation_timeline').map((r) => ({
      ...r,
      is_demo: toBool(r.is_demo),
      is_simulated: toBool(r.is_simulated),
    }))
  );
  await upsertBatch('suspects_pois', readAll('suspects_pois'));
  await upsertBatch(
    'reports',
    readAll('reports').map((r) => ({
      ...r,
      is_demo: toBool(r.is_demo),
      is_simulated: toBool(r.is_simulated),
    }))
  );
  await upsertBatch(
    'tasks',
    readAll('tasks').map((r) => ({
      ...r,
      is_demo: toBool(r.is_demo),
      is_simulated: toBool(r.is_simulated),
    }))
  );
  await upsertBatch(
    'task_comments',
    readAll('task_comments').map((r) => ({
      ...r,
      is_simulated: toBool(r.is_simulated),
    }))
  );
  await upsertBatch('demo_environments', readAll('demo_environments'));
  await upsertBatch(
    'activity_feed',
    readAll('activity_feed').map((r) => ({
      ...r,
      is_demo: toBool(r.is_demo),
      is_simulated: toBool(r.is_simulated),
    }))
  );
  await upsertBatch(
    'notifications',
    readAll('notifications').map((r) => ({ ...r, is_read: toBool(r.is_read) }))
  );
  await upsertBatch('audit_logs', readAll('audit_logs'));
  await upsertBatch('agency_settings', readAll('agency_settings'), 'key');

  // Upload physical evidence files from STORAGE_ROOT -> Supabase Storage
  await ensureBucketExists(bucket);
  const supabase = getSupabaseAdminClient()!;
  let uploadedCount = 0;
  let skippedCount = 0;

  for (const row of evidenceFiles) {
    const storedPath = String((row as { stored_path?: string }).stored_path || '');
    const mimeType = String((row as { mime_type?: string }).mime_type || 'application/octet-stream');
    const expectedSha = String((row as { sha256_hash?: string }).sha256_hash || '');
    if (!storedPath) continue;

    const fullPath = path.resolve(STORAGE_ROOT, storedPath);
    if (!fullPath.startsWith(STORAGE_ROOT + path.sep) || !fs.existsSync(fullPath)) {
      console.warn(`[migrate-sqlite-to-supabase] Missing local binary for ${storedPath}; skipping.`);
      skippedCount += 1;
      continue;
    }

    const buffer = fs.readFileSync(fullPath);
    const actualSha = crypto.createHash('sha256').update(buffer).digest('hex');
    if (expectedSha && actualSha !== expectedSha.toLowerCase()) {
      throw new Error(`SHA-256 mismatch detected on ${storedPath}: expected ${expectedSha}, got ${actualSha}`);
    }

    const { error: uploadErr } = await supabase.storage.from(bucket).upload(storedPath, buffer, {
      contentType: mimeType,
      upsert: true,
    });
    if (uploadErr) {
      throw new Error(`Storage upload failed for ${storedPath}: ${uploadErr.message}`);
    }
    uploadedCount += 1;
  }

  // Verify table row counts in Supabase match or exceed source SQLite counts
  const tablesToVerify: Array<{ table: string; sourceCount: number }> = [
    { table: 'roles', sourceCount: readAll('roles').length },
    { table: 'departments', sourceCount: readAll('departments').length },
    { table: 'users', sourceCount: readAll('users').length },
    { table: 'cases', sourceCount: readAll('cases').length },
    { table: 'case_assignments', sourceCount: readAll('case_assignments').length },
    { table: 'evidence', sourceCount: readAll('evidence').length },
    { table: 'evidence_files', sourceCount: evidenceFiles.length },
    { table: 'evidence_transfers', sourceCount: readAll('evidence_transfers').length },
    { table: 'chain_of_custody', sourceCount: readAll('chain_of_custody').length },
    { table: 'analysis_requests', sourceCount: readAll('analysis_requests').length },
    { table: 'analysis_results', sourceCount: readAll('analysis_results').length },
    { table: 'investigation_notes', sourceCount: readAll('investigation_notes').length },
    { table: 'investigation_timeline', sourceCount: readAll('investigation_timeline').length },
    { table: 'suspects_pois', sourceCount: readAll('suspects_pois').length },
    { table: 'reports', sourceCount: readAll('reports').length },
    { table: 'tasks', sourceCount: readAll('tasks').length },
    { table: 'task_comments', sourceCount: readAll('task_comments').length },
    { table: 'demo_environments', sourceCount: readAll('demo_environments').length },
    { table: 'activity_feed', sourceCount: readAll('activity_feed').length },
    { table: 'notifications', sourceCount: readAll('notifications').length },
    { table: 'audit_logs', sourceCount: readAll('audit_logs').length },
    { table: 'agency_settings', sourceCount: readAll('agency_settings').length },
  ];

  sqlite.close();

  const countResults: Array<{ table: string; source: number; target: number }> = [];
  for (const item of tablesToVerify) {
    const { count, error: cntErr } = await supabase
      .from(item.table)
      .select('*', { count: 'exact', head: true });
    if (cntErr) {
      throw new Error(`Post-migration count verification failed on "${item.table}": ${cntErr.message}`);
    }
    const targetCount = count ?? 0;
    if (targetCount < item.sourceCount) {
      throw new Error(
        `Row count mismatch on "${item.table}": expected at least ${item.sourceCount}, got ${targetCount}`
      );
    }
    countResults.push({ table: item.table, source: item.sourceCount, target: targetCount });
  }

  // Verify core FK relationships via PostgREST joins
  const [{ data: evRel, error: evRelErr }, { data: fileRel, error: fileRelErr }, { data: taskRel, error: taskRelErr }] =
    await Promise.all([
      supabase.from('evidence').select('id, cases!inner(id)').limit(500),
      supabase.from('evidence_files').select('id, evidence!inner(id)').limit(500),
      supabase.from('tasks').select('id, cases!inner(id), users!tasks_assigned_to_fkey(id)').limit(500),
    ]);
  if (evRelErr || fileRelErr || taskRelErr) {
    throw new Error(
      `Relationship verification failed: ${evRelErr?.message || fileRelErr?.message || taskRelErr?.message}`
    );
  }

  // Re-download and verify SHA-256 digests for uploaded evidence objects
  let verifiedStorageDigests = 0;
  for (const row of evidenceFiles) {
    const storedPath = String((row as { stored_path?: string }).stored_path || '');
    const expectedSha = String((row as { sha256_hash?: string }).sha256_hash || '').toLowerCase();
    if (!storedPath || !expectedSha) continue;
    const fullPath = path.resolve(STORAGE_ROOT, storedPath);
    if (!fullPath.startsWith(STORAGE_ROOT + path.sep) || !fs.existsSync(fullPath)) continue;

    const { data: signed, error: signErr } = await supabase.storage
      .from(bucket)
      .createSignedUrl(storedPath, 60);
    if (signErr || !signed?.signedUrl) {
      throw new Error(`Signed URL verification failed for ${storedPath}: ${signErr?.message}`);
    }
    const resp = await fetch(signed.signedUrl);
    if (!resp.ok) {
      throw new Error(`Storage download verification failed for ${storedPath} (HTTP ${resp.status})`);
    }
    const dlBuf = Buffer.from(await resp.arrayBuffer());
    const dlSha = crypto.createHash('sha256').update(dlBuf).digest('hex');
    if (dlSha !== expectedSha) {
      throw new Error(`Downloaded SHA-256 mismatch for ${storedPath}: expected ${expectedSha}, got ${dlSha}`);
    }
    verifiedStorageDigests += 1;
  }

  console.log(
    `[migrate-sqlite-to-supabase] Complete. Uploaded ${uploadedCount} evidence files (skipped ${skippedCount}) to bucket "${bucket}". Verified ${countResults.length} tables, FK joins (evidence=${evRel?.length ?? 0}, files=${fileRel?.length ?? 0}, tasks=${taskRel?.length ?? 0}), and ${verifiedStorageDigests} Storage SHA-256 digests.`
  );
}

run().catch((err) => {
  console.error('[migrate-sqlite-to-supabase] Migration failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
