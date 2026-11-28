import type { Express, Response } from 'express';
import { db } from './db';
import {
  canUserAccessCase,
  getUserById,
  recordAuditLog,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from './auth';
import { runGeminiForensicAnalysis, runGeminiSearchGrounding } from './ai';
import { recordActivityEvent } from './activity';
import {
  createSignedEvidenceUrl,
  deletePrivateEvidenceFile,
  readAndVerifyEvidenceFile,
  savePrivateEvidenceBuffer,
} from './storage';
import { broadcastEvent } from './ws';
import { isSupabaseConfigured, requireSupabaseAdmin } from './supabase';
import { sbInsert } from './supabaseDb';
import {
  allocateSequenceCode,
  asyncHandler,
  createNotification,
  getUserNamesMap,
  upload,
} from './routesShared';
import {
  canTransitionEvidenceStatus,
  parsePositiveIntId,
  safeParseJsonArray,
  VALID_ANALYSIS_TYPES,
  VALID_CASE_PRIORITIES,
  VALID_EVIDENCE_CATEGORIES,
  VALID_EVIDENCE_STATUSES,
} from '../shared/forensicsRules';
import type {
  AnalysisType,
  AnalystReviewStatus,
  CasePriority,
  EvidenceCategory,
  EvidenceStatus,
} from '../shared/types';

function serializeMetadataJson(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object') return JSON.stringify(raw);
  return '{}';
}

export function registerEvidenceAndAiRoutes(app: Express): void {
  // =========================================================================
  // EVIDENCE VAULT & PRIVATE FILE ACCESS
  // =========================================================================
  app.get(
    '/api/evidence',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const { caseId, category, status, departmentId, dateFrom, dateTo, search } = req.query as Record<
        string,
        string
      >;

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        let query = sb
          .from('evidence')
          .select('*, cases(case_number, title)')
          .order('created_at', { ascending: false });

        if (caseId) {
          const parsedCase = parsePositiveIntId(caseId);
          if (parsedCase) query = query.eq('case_id', parsedCase);
        }
        if (category && category !== 'ALL') {
          const cats = category
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean);
          if (cats.length > 0) query = query.in('category', cats);
        }
        if (status && status !== 'ALL') {
          const statuses = status
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean);
          if (statuses.length > 0) query = query.in('status', statuses);
        }

        const { data: evRows, error } = await query;
        if (error) {
          throw new Error(`Supabase evidence list failed: ${error.message}`);
        }

        const usersMap = await getUserNamesMap();
        const deptFilterIds =
          departmentId && departmentId !== 'ALL'
            ? departmentId
                .split(',')
                .map((v) => Number(v.trim()))
                .filter((n) => Number.isFinite(n) && n > 0)
            : [];
        const cleanDateFrom =
          dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(dateFrom.trim()) ? dateFrom.trim() : null;
        const cleanDateTo =
          dateTo && /^\d{4}-\d{2}-\d{2}$/.test(dateTo.trim()) ? dateTo.trim() : null;
        const q = search?.trim().toLowerCase() || '';

        const filteredPre: Array<Record<string, unknown>> = [];
        for (const r of evRows || []) {
          const caseObj = Array.isArray(r.cases) ? r.cases[0] : r.cases;
          const caseNumber = String((caseObj as { case_number?: string } | null)?.case_number || '');
          const caseTitle = String((caseObj as { title?: string } | null)?.title || '');
          const collector = usersMap.get(Number(r.collected_by));
          const deptId = collector?.departmentId ?? null;
          const deptName = collector?.departmentName ?? '';

          if (deptFilterIds.length > 0 && (!deptId || !deptFilterIds.includes(deptId))) {
            continue;
          }
          const colDate = String(r.collection_timestamp || '').slice(0, 10);
          if (cleanDateFrom && colDate < cleanDateFrom) continue;
          if (cleanDateTo && colDate > cleanDateTo) continue;

          if (q) {
            const hay = `${r.evidence_code} ${r.title} ${r.collection_location} ${caseNumber} ${deptName}`.toLowerCase();
            if (!hay.includes(q)) continue;
          }

          if (await canUserAccessCase(req.user!, Number(r.case_id))) {
            filteredPre.push({ ...r, _caseNumber: caseNumber, _caseTitle: caseTitle });
          }
        }

        const evidenceIds = filteredPre.map((r) => Number(r.id));
        const filesByEvId = new Map<number, Record<string, unknown>>();
        if (evidenceIds.length > 0) {
          const { data: allFiles } = await sb
            .from('evidence_files')
            .select('*')
            .in('evidence_id', evidenceIds)
            .order('version', { ascending: false });

          for (const f of allFiles || []) {
            const evId = Number(f.evidence_id);
            if (!filesByEvId.has(evId)) {
              filesByEvId.set(evId, f);
            }
          }
        }

        const visible = filteredPre.map((r) => {
          const collector = usersMap.get(Number(r.collected_by));
          const custodian = usersMap.get(Number(r.current_custodian_id));
          const file = filesByEvId.get(Number(r.id));
          const uploader = file ? usersMap.get(Number(file.uploaded_by)) : undefined;

          return {
            id: Number(r.id),
            evidenceCode: r.evidence_code,
            caseId: Number(r.case_id),
            caseNumber: r._caseNumber,
            caseTitle: r._caseTitle,
            title: r.title,
            category: r.category,
            description: r.description,
            collectedBy: Number(r.collected_by),
            collectedByName: collector?.name || 'Staff',
            collectionDepartmentId: collector?.departmentId ?? null,
            collectionDepartmentName: collector?.departmentName || '',
            collectionLocation: r.collection_location,
            collectionTimestamp: r.collection_timestamp,
            storageLocation: r.storage_location,
            currentCustodianId: Number(r.current_custodian_id),
            currentCustodianName: custodian?.name || 'Custodian',
            status: r.status,
            preservationHold: Boolean(r.preservation_hold),
            documentationComplete: Boolean(r.documentation_complete),
            missingDocFlag: r.missing_doc_flag,
            isDemo: Boolean(r.is_demo),
            createdAt: r.created_at,
            latestFile: file
              ? {
                  id: Number(file.id),
                  evidenceId: Number(file.evidence_id),
                  version: Number(file.version),
                  originalFilename: file.original_filename,
                  mimeType: file.mime_type,
                  fileSize: Number(file.file_size),
                  sha256Hash: file.sha256_hash,
                  metadataJson: serializeMetadataJson(file.metadata_json),
                  uploadedBy: Number(file.uploaded_by),
                  uploadedByName: uploader?.name || 'Staff',
                  uploadedAt: file.uploaded_at,
                }
              : null,
          };
        });

        res.json(visible);
        return;
      }

      let sql = `
        SELECT e.*, c.case_number, c.title as case_title,
               u1.name as collected_by_name, u1.department_id as collection_department_id,
               d.name as collection_department_name,
               u2.name as current_custodian_name
        FROM evidence e
        JOIN cases c ON e.case_id = c.id
        JOIN users u1 ON e.collected_by = u1.id
        JOIN departments d ON u1.department_id = d.id
        JOIN users u2 ON e.current_custodian_id = u2.id
        WHERE 1=1
      `;
      const params: unknown[] = [];
      if (caseId) {
        sql += ` AND e.case_id = ?`;
        params.push(Number(caseId));
      }
      if (category && category !== 'ALL') {
        const cats = category
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean);
        if (cats.length > 0) {
          sql += ` AND e.category IN (${cats.map(() => '?').join(',')})`;
          params.push(...cats);
        }
      }
      if (status && status !== 'ALL') {
        const statuses = status
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean);
        if (statuses.length > 0) {
          sql += ` AND e.status IN (${statuses.map(() => '?').join(',')})`;
          params.push(...statuses);
        }
      }
      if (departmentId && departmentId !== 'ALL') {
        const deptIds = departmentId
          .split(',')
          .map((v) => Number(v.trim()))
          .filter((n) => Number.isFinite(n) && n > 0);
        if (deptIds.length > 0) {
          sql += ` AND u1.department_id IN (${deptIds.map(() => '?').join(',')})`;
          params.push(...deptIds);
        }
      }
      if (dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(dateFrom.trim())) {
        sql += ` AND substr(e.collection_timestamp, 1, 10) >= ?`;
        params.push(dateFrom.trim());
      }
      if (dateTo && /^\d{4}-\d{2}-\d{2}$/.test(dateTo.trim())) {
        sql += ` AND substr(e.collection_timestamp, 1, 10) <= ?`;
        params.push(dateTo.trim());
      }
      if (search?.trim()) {
        const like = `%${search.trim()}%`;
        sql += ` AND (e.evidence_code LIKE ? OR e.title LIKE ? OR e.collection_location LIKE ? OR c.case_number LIKE ? OR d.name LIKE ?)`;
        params.push(like, like, like, like, like);
      }
      sql += ` ORDER BY e.created_at DESC`;

      const rows = db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
      const visible: Array<Record<string, unknown>> = [];
      for (const r of rows) {
        if (!(await canUserAccessCase(req.user!, Number(r.case_id)))) continue;
        const file = db
          .prepare(
            `SELECT ef.*, u.name as uploaded_by_name
             FROM evidence_files ef
             JOIN users u ON ef.uploaded_by = u.id
             WHERE ef.evidence_id = ?
             ORDER BY ef.version DESC LIMIT 1`
          )
          .get(r.id) as Record<string, unknown> | undefined;

        visible.push({
          id: r.id,
          evidenceCode: r.evidence_code,
          caseId: r.case_id,
          caseNumber: r.case_number,
          caseTitle: r.case_title,
          title: r.title,
          category: r.category,
          description: r.description,
          collectedBy: r.collected_by,
          collectedByName: r.collected_by_name,
          collectionDepartmentId: r.collection_department_id,
          collectionDepartmentName: r.collection_department_name,
          collectionLocation: r.collection_location,
          collectionTimestamp: r.collection_timestamp,
          storageLocation: r.storage_location,
          currentCustodianId: r.current_custodian_id,
          currentCustodianName: r.current_custodian_name,
          status: r.status,
          preservationHold: Boolean(r.preservation_hold),
          documentationComplete: Boolean(r.documentation_complete),
          missingDocFlag: r.missing_doc_flag,
          isDemo: Boolean(r.is_demo),
          createdAt: r.created_at,
          latestFile: file
            ? {
                id: file.id,
                evidenceId: file.evidence_id,
                version: file.version,
                originalFilename: file.original_filename,
                mimeType: file.mime_type,
                fileSize: file.file_size,
                sha256Hash: file.sha256_hash,
                metadataJson: serializeMetadataJson(file.metadata_json),
                uploadedBy: file.uploaded_by,
                uploadedByName: file.uploaded_by_name,
                uploadedAt: file.uploaded_at,
              }
            : null,
        });
      }

      res.json(visible);
    })
  );

  app.post(
    '/api/evidence',
    requireAuth,
    requirePermission('evidence:upload'),
    upload.single('file'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const {
        caseId,
        title,
        category,
        description,
        collectionLocation,
        collectionTimestamp,
        storageLocation,
      } = req.body as Record<string, string>;

      const numCaseId = parsePositiveIntId(caseId);
      if (!numCaseId || !title?.trim() || !req.file) {
        res.status(400).json({ error: 'Valid case ID, evidence title, and evidence file are required.' });
        return;
      }

      let targetCase: { id: number; is_demo?: boolean | number } | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('cases')
          .select('id, is_demo')
          .eq('id', numCaseId)
          .maybeSingle();
        if (data) targetCase = { id: Number(data.id), is_demo: Boolean(data.is_demo) };
      } else {
        targetCase = db.prepare(`SELECT id, is_demo FROM cases WHERE id = ?`).get(numCaseId) as
          | { id: number; is_demo: number }
          | undefined;
      }

      if (!targetCase) {
        res.status(404).json({ error: 'Target investigation case not found.' });
        return;
      }

      if (!(await canUserAccessCase(req.user!, numCaseId))) {
        res.status(403).json({ error: 'Access denied for target case.' });
        return;
      }

      const cat: EvidenceCategory = VALID_EVIDENCE_CATEGORIES.includes(category as EvidenceCategory)
        ? (category as EvidenceCategory)
        : req.file.mimetype.startsWith('image/')
        ? 'IMAGE'
        : req.file.mimetype.startsWith('video/')
        ? 'VIDEO'
        : req.file.mimetype.startsWith('audio/')
        ? 'AUDIO'
        : 'DOCUMENT';

      const now = new Date().toISOString();
      const evidenceCode = await allocateSequenceCode(
        'evidence',
        'evidence_code',
        'EVD',
        new Date().getFullYear()
      );
      const docComplete = Boolean(collectionLocation?.trim() && description?.trim());
      const missingFlag = docComplete ? null : 'Incomplete collection location or description';
      const initialStatus: EvidenceStatus =
        req.user!.role === 'EVIDENCE_MANAGER' ? 'REGISTERED' : 'COLLECTED';

      const saved = await savePrivateEvidenceBuffer(
        evidenceCode,
        1,
        req.file.originalname,
        req.file.buffer,
        req.file.mimetype
      );

      const metadataObj = {
        originalName: req.file.originalname,
        mimeType: req.file.mimetype,
        byteSize: saved.fileSize,
        uploadedVia: 'Secure Vault Intake',
        sha256: saved.sha256Hash,
      };
      const isCaseDemo = Boolean(targetCase.is_demo);

      let evidenceId: number;
      try {
        if (isSupabaseConfigured()) {
          const evInserted = await sbInsert<{ id: number }>('evidence', {
            evidence_code: evidenceCode,
            case_id: numCaseId,
            title: title.trim(),
            category: cat,
            description: (description || 'Uploaded via digital intake').trim(),
            collected_by: req.user!.id,
            collection_location: (collectionLocation || 'Field / Digital Submission').trim(),
            collection_timestamp: collectionTimestamp || now,
            storage_location: (storageLocation || 'Vault Sector A / Primary Encrypted Store').trim(),
            current_custodian_id: req.user!.id,
            status: initialStatus,
            preservation_hold: true,
            documentation_complete: docComplete,
            missing_doc_flag: missingFlag,
            is_demo: isCaseDemo,
            created_at: now,
          });
          evidenceId = Number(evInserted.id);

          await sbInsert('evidence_files', {
            evidence_id: evidenceId,
            version: 1,
            original_filename: req.file.originalname,
            stored_path: saved.storedPath,
            mime_type: req.file.mimetype,
            file_size: saved.fileSize,
            sha256_hash: saved.sha256Hash,
            metadata_json: metadataObj,
            uploaded_by: req.user!.id,
            uploaded_at: now,
          });

          await sbInsert('chain_of_custody', {
            evidence_id: evidenceId,
            actor_user_id: req.user!.id,
            action_performed: 'EVIDENCE_UPLOADED_AND_SEALED',
            previous_state: 'UNREGISTERED',
            new_state: initialStatus,
            reason: 'Original binary hashed (SHA-256) and stored immutably',
            integrity_hash: saved.sha256Hash,
            verified: true,
            timestamp: now,
          });

          await sbInsert('investigation_timeline', {
            case_id: numCaseId,
            event_time: now,
            title: `Evidence Sealed: ${evidenceCode}`,
            description: `${title.trim()} (${req.file.originalname})`,
            event_type: 'EVIDENCE_INTAKE',
            actor_id: req.user!.id,
            evidence_id: evidenceId,
            is_demo: isCaseDemo,
            is_simulated: false,
            created_at: now,
          });
        } else {
          evidenceId = db.transaction(() => {
            const evRes = db
              .prepare(
                `INSERT INTO evidence (
                  evidence_code, case_id, title, category, description, collected_by,
                  collection_location, collection_timestamp, storage_location, current_custodian_id,
                  status, preservation_hold, documentation_complete, missing_doc_flag, is_demo, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`
              )
              .run(
                evidenceCode,
                numCaseId,
                title.trim(),
                cat,
                (description || 'Uploaded via digital intake').trim(),
                req.user!.id,
                (collectionLocation || 'Field / Digital Submission').trim(),
                collectionTimestamp || now,
                (storageLocation || 'Vault Sector A / Primary Encrypted Store').trim(),
                req.user!.id,
                initialStatus,
                docComplete ? 1 : 0,
                missingFlag,
                isCaseDemo ? 1 : 0,
                now
              );

            const newEvidenceId = Number(evRes.lastInsertRowid);
            db.prepare(
              `INSERT INTO evidence_files (evidence_id, version, original_filename, stored_path, mime_type, file_size, sha256_hash, metadata_json, uploaded_by, uploaded_at)
               VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              newEvidenceId,
              req.file!.originalname,
              saved.storedPath,
              req.file!.mimetype,
              saved.fileSize,
              saved.sha256Hash,
              JSON.stringify(metadataObj),
              req.user!.id,
              now
            );

            db.prepare(
              `INSERT INTO chain_of_custody (evidence_id, actor_user_id, action_performed, previous_state, new_state, reason, integrity_hash, verified, timestamp)
               VALUES (?, ?, 'EVIDENCE_UPLOADED_AND_SEALED', 'UNREGISTERED', ?, 'Original binary hashed (SHA-256) and stored immutably', ?, 1, ?)`
            ).run(newEvidenceId, req.user!.id, initialStatus, saved.sha256Hash, now);

            db.prepare(
              `INSERT INTO investigation_timeline (case_id, event_time, title, description, event_type, actor_id, evidence_id, created_at)
               VALUES (?, ?, ?, ?, 'EVIDENCE_INTAKE', ?, ?, ?)`
            ).run(
              numCaseId,
              now,
              `Evidence Sealed: ${evidenceCode}`,
              `${title.trim()} (${req.file!.originalname})`,
              req.user!.id,
              newEvidenceId,
              now
            );

            return newEvidenceId;
          })();
        }
      } catch (err) {
        await deletePrivateEvidenceFile(saved.storedPath);
        throw err;
      }

      await recordAuditLog({
        user: req.user,
        action: 'EVIDENCE_UPLOADED',
        entityType: 'EVIDENCE',
        entityId: evidenceCode,
        details: `Uploaded ${req.file.originalname} (${saved.fileSize} bytes), SHA-256 ${saved.sha256Hash.slice(0, 16)}...`,
        ipAddress: req.ip || '',
      });

      await recordActivityEvent({
        user: req.user,
        action: 'EVIDENCE_UPLOADED',
        details: `Uploaded and sealed ${evidenceCode} (${title.trim()}) with SHA-256 checksum.`,
        caseId: numCaseId,
        entityType: 'EVIDENCE',
        entityId: evidenceCode,
        isDemo: isCaseDemo || Boolean(req.user?.isDemo),
        isSimulated: false,
      });

      await broadcastEvent(
        'evidence:uploaded',
        {
          evidenceId,
          evidenceCode,
          caseId: numCaseId,
          title: title.trim(),
        },
        { caseId: numCaseId }
      );

      res.status(201).json({
        id: evidenceId,
        evidenceCode,
        sha256Hash: saved.sha256Hash,
      });
    })
  );

  app.get(
    '/api/evidence/:id/file',
    requireAuth,
    requirePermission('evidence:download'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const evidenceId = parsePositiveIntId(req.params.id);
      if (!evidenceId) {
        res.status(400).json({ error: 'Invalid evidence ID.' });
        return;
      }

      let ev: { case_id: number; evidence_code: string } | undefined;
      let file:
        | {
            stored_path: string;
            mime_type: string;
            original_filename: string;
            sha256_hash: string;
          }
        | undefined;

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: evRow } = await sb
          .from('evidence')
          .select('case_id, evidence_code')
          .eq('id', evidenceId)
          .maybeSingle();
        if (evRow) {
          ev = { case_id: Number(evRow.case_id), evidence_code: String(evRow.evidence_code) };
        }
      } else {
        ev = db.prepare(`SELECT case_id, evidence_code FROM evidence WHERE id = ?`).get(evidenceId) as
          | { case_id: number; evidence_code: string }
          | undefined;
      }

      if (!ev) {
        res.status(404).json({ error: 'Evidence not found' });
        return;
      }
      if (!(await canUserAccessCase(req.user!, ev.case_id))) {
        res.status(403).json({ error: 'Access denied to this evidence file' });
        return;
      }

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: fRow } = await sb
          .from('evidence_files')
          .select('stored_path, mime_type, original_filename, sha256_hash')
          .eq('evidence_id', evidenceId)
          .order('version', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (fRow) {
          file = {
            stored_path: String(fRow.stored_path),
            mime_type: String(fRow.mime_type),
            original_filename: String(fRow.original_filename),
            sha256_hash: String(fRow.sha256_hash),
          };
        }
      } else {
        file = db
          .prepare(
            `SELECT stored_path, mime_type, original_filename, sha256_hash
             FROM evidence_files WHERE evidence_id = ? ORDER BY version DESC LIMIT 1`
          )
          .get(evidenceId) as typeof file;
      }

      if (!file) {
        res.status(404).json({ error: 'No stored file associated with this evidence record' });
        return;
      }

      try {
        const verified = await readAndVerifyEvidenceFile(file.stored_path, file.sha256_hash);
        if (!verified.integrityValid) {
          res.status(409).json({ error: 'Integrity check failed: stored file hash mismatch' });
          return;
        }
        res.setHeader('Content-Type', file.mime_type);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('X-Evidence-SHA256', verified.actualHash);
        if (req.query.download === '1') {
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="${file.original_filename.replace(/"/g, '')}"`
          );
          await recordAuditLog({
            user: req.user,
            action: 'EVIDENCE_DOWNLOADED',
            entityType: 'EVIDENCE',
            entityId: ev.evidence_code,
            details: `Authorized download of ${file.original_filename} (SHA-256 verified).`,
            ipAddress: req.ip || '',
          });
        }
        res.send(verified.buffer);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to read evidence file';
        const status = /missing|ENOENT|not found/i.test(msg) ? 404 : 500;
        res.status(status).json({ error: msg });
      }
    })
  );

  app.get(
    '/api/evidence/:id/signed-url',
    requireAuth,
    requirePermission('evidence:download'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const evidenceId = parsePositiveIntId(req.params.id);
      if (!evidenceId) {
        res.status(400).json({ error: 'Invalid evidence ID.' });
        return;
      }

      let ev: { case_id: number; evidence_code: string } | undefined;
      let file:
        | {
            stored_path: string;
            mime_type: string;
            original_filename: string;
            sha256_hash: string;
          }
        | undefined;

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: evRow } = await sb
          .from('evidence')
          .select('case_id, evidence_code')
          .eq('id', evidenceId)
          .maybeSingle();
        if (evRow) {
          ev = { case_id: Number(evRow.case_id), evidence_code: String(evRow.evidence_code) };
        }
      } else {
        ev = db.prepare(`SELECT case_id, evidence_code FROM evidence WHERE id = ?`).get(evidenceId) as
          | { case_id: number; evidence_code: string }
          | undefined;
      }

      if (!ev) {
        res.status(404).json({ error: 'Evidence not found' });
        return;
      }
      if (!(await canUserAccessCase(req.user!, ev.case_id))) {
        res.status(403).json({ error: 'Access denied to this evidence file' });
        return;
      }

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: fRow } = await sb
          .from('evidence_files')
          .select('stored_path, mime_type, original_filename, sha256_hash')
          .eq('evidence_id', evidenceId)
          .order('version', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (fRow) {
          file = {
            stored_path: String(fRow.stored_path),
            mime_type: String(fRow.mime_type),
            original_filename: String(fRow.original_filename),
            sha256_hash: String(fRow.sha256_hash),
          };
        }
      } else {
        file = db
          .prepare(
            `SELECT stored_path, mime_type, original_filename, sha256_hash
             FROM evidence_files WHERE evidence_id = ? ORDER BY version DESC LIMIT 1`
          )
          .get(evidenceId) as typeof file;
      }

      if (!file) {
        res.status(404).json({ error: 'No stored file associated with this evidence record' });
        return;
      }

      const signedUrl = await createSignedEvidenceUrl(file.stored_path, 60);
      await recordAuditLog({
        user: req.user,
        action: 'EVIDENCE_SIGNED_URL_ISSUED',
        entityType: 'EVIDENCE',
        entityId: ev.evidence_code,
        details: `Issued short-lived signed access URL for ${file.original_filename}.`,
        ipAddress: req.ip || '',
      });

      res.json({
        signedUrl,
        fallbackDownloadPath: signedUrl ? null : `/api/evidence/${evidenceId}/file?download=1`,
        expiresInSeconds: signedUrl ? 60 : null,
        evidenceCode: ev.evidence_code,
        originalFilename: file.original_filename,
        mimeType: file.mime_type,
        sha256Hash: file.sha256_hash,
        backend: isSupabaseConfigured() ? 'supabase-storage' : 'local-fs',
      });
    })
  );

  app.post(
    '/api/evidence/:id/verify',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const evidenceId = parsePositiveIntId(req.params.id);
      if (!evidenceId) {
        res.status(400).json({ error: 'Invalid evidence ID.' });
        return;
      }

      let ev: { case_id: number; evidence_code: string; status: string } | undefined;
      let file:
        | { stored_path: string; sha256_hash: string; version: number; original_filename: string }
        | undefined;

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: evRow } = await sb
          .from('evidence')
          .select('case_id, evidence_code, status')
          .eq('id', evidenceId)
          .maybeSingle();
        if (evRow) {
          ev = {
            case_id: Number(evRow.case_id),
            evidence_code: String(evRow.evidence_code),
            status: String(evRow.status),
          };
        }
      } else {
        ev = db.prepare(`SELECT case_id, evidence_code, status FROM evidence WHERE id = ?`).get(evidenceId) as
          | { case_id: number; evidence_code: string; status: string }
          | undefined;
      }

      if (!ev) {
        res.status(404).json({ error: 'Evidence not found' });
        return;
      }
      if (!(await canUserAccessCase(req.user!, ev.case_id))) {
        res.status(403).json({ error: 'Access denied to this evidence record' });
        return;
      }

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: fRow } = await sb
          .from('evidence_files')
          .select('stored_path, sha256_hash, version, original_filename')
          .eq('evidence_id', evidenceId)
          .order('version', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (fRow) {
          file = {
            stored_path: String(fRow.stored_path),
            sha256_hash: String(fRow.sha256_hash),
            version: Number(fRow.version),
            original_filename: String(fRow.original_filename),
          };
        }
      } else {
        file = db
          .prepare(
            `SELECT stored_path, sha256_hash, version, original_filename
             FROM evidence_files WHERE evidence_id = ? ORDER BY version DESC LIMIT 1`
          )
          .get(evidenceId) as typeof file;
      }

      if (!file) {
        res.status(404).json({ error: 'No binary file found' });
        return;
      }

      let check: Awaited<ReturnType<typeof readAndVerifyEvidenceFile>>;
      try {
        check = await readAndVerifyEvidenceFile(file.stored_path, file.sha256_hash);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to verify evidence file';
        const status = /missing|ENOENT|not found/i.test(msg) ? 404 : 500;
        res.status(status).json({ error: msg });
        return;
      }

      const now = new Date().toISOString();

      if (isSupabaseConfigured()) {
        await sbInsert('chain_of_custody', {
          evidence_id: evidenceId,
          actor_user_id: req.user!.id,
          action_performed: 'INTEGRITY_CHECK',
          previous_state: ev.status,
          new_state: ev.status,
          reason: check.reason,
          integrity_hash: check.actualHash,
          verified: Boolean(check.integrityValid),
          timestamp: now,
        });
      } else {
        db.prepare(
          `INSERT INTO chain_of_custody (evidence_id, actor_user_id, action_performed, previous_state, new_state, reason, integrity_hash, verified, timestamp)
           VALUES (?, ?, 'INTEGRITY_CHECK', ?, ?, ?, ?, ?, ?)`
        ).run(
          evidenceId,
          req.user!.id,
          ev.status,
          ev.status,
          check.reason,
          check.actualHash,
          check.integrityValid ? 1 : 0,
          now
        );
      }

      await recordAuditLog({
        user: req.user,
        action: 'EVIDENCE_INTEGRITY_VERIFIED',
        entityType: 'EVIDENCE',
        entityId: ev.evidence_code,
        details: `${check.reason} (v${file.version})`,
        ipAddress: req.ip || '',
      });

      await recordActivityEvent({
        user: req.user,
        action: 'EVIDENCE_INTEGRITY_VERIFIED',
        details: `Verified SHA-256 digest on ${ev.evidence_code}: ${check.reason}`,
        caseId: ev.case_id,
        entityType: 'EVIDENCE',
        entityId: ev.evidence_code,
        isDemo: Boolean(req.user?.isDemo),
        isSimulated: false,
      });

      res.json({
        evidenceCode: ev.evidence_code,
        expectedHash: file.sha256_hash,
        actualHash: check.actualHash,
        integrityValid: check.integrityValid,
        reason: check.reason,
        verifiedAt: now,
      });
    })
  );

  app.patch(
    '/api/evidence/:id/status',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const evidenceId = parsePositiveIntId(req.params.id);
      if (!evidenceId) {
        res.status(400).json({ error: 'Invalid evidence ID.' });
        return;
      }
      const { status, reason, documentationComplete, missingDocFlag, storageLocation } = req.body as {
        status?: EvidenceStatus;
        reason?: string;
        documentationComplete?: boolean;
        missingDocFlag?: string | null;
        storageLocation?: string;
      };

      if (status !== undefined && !VALID_EVIDENCE_STATUSES.includes(status)) {
        res.status(400).json({ error: `Invalid evidence status: ${String(status)}` });
        return;
      }

      let ev: { id: number; evidence_code: string; case_id: number; status: EvidenceStatus } | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('evidence')
          .select('id, evidence_code, case_id, status')
          .eq('id', evidenceId)
          .maybeSingle();
        if (data) {
          ev = {
            id: Number(data.id),
            evidence_code: String(data.evidence_code),
            case_id: Number(data.case_id),
            status: data.status as EvidenceStatus,
          };
        }
      } else {
        ev = db
          .prepare(`SELECT id, evidence_code, case_id, status FROM evidence WHERE id = ?`)
          .get(evidenceId) as typeof ev;
      }

      if (!ev) {
        res.status(404).json({ error: 'Evidence not found' });
        return;
      }
      if (!(await canUserAccessCase(req.user!, ev.case_id))) {
        res.status(403).json({ error: 'Access denied' });
        return;
      }

      if (status && !canTransitionEvidenceStatus(ev.status, status)) {
        res.status(400).json({ error: `Invalid custody state transition: ${ev.status} -> ${status}` });
        return;
      }

      const now = new Date().toISOString();
      let sha256Hash: string | null = null;

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const updatePayload: Record<string, unknown> = {
          missing_doc_flag: missingDocFlag !== undefined ? missingDocFlag : null,
        };
        if (status) updatePayload.status = status;
        if (typeof documentationComplete === 'boolean') {
          updatePayload.documentation_complete = documentationComplete;
        }
        if (storageLocation) updatePayload.storage_location = storageLocation;

        const { error: updErr } = await sb.from('evidence').update(updatePayload).eq('id', evidenceId);
        if (updErr) {
          throw new Error(`Supabase evidence status update failed: ${updErr.message}`);
        }

        const { data: fileRow } = await sb
          .from('evidence_files')
          .select('sha256_hash')
          .eq('evidence_id', evidenceId)
          .order('version', { ascending: false })
          .limit(1)
          .maybeSingle();
        sha256Hash = fileRow?.sha256_hash ?? null;

        await sbInsert('chain_of_custody', {
          evidence_id: evidenceId,
          actor_user_id: req.user!.id,
          action_performed: 'STATUS_OR_RECORD_UPDATED',
          previous_state: ev.status,
          new_state: status || ev.status,
          reason: reason?.trim() || 'Custody record metadata updated',
          integrity_hash: sha256Hash,
          verified: true,
          timestamp: now,
        });
      } else {
        db.prepare(
          `UPDATE evidence
           SET status = COALESCE(?, status),
               documentation_complete = COALESCE(?, documentation_complete),
               missing_doc_flag = ?,
               storage_location = COALESCE(?, storage_location)
           WHERE id = ?`
        ).run(
          status || null,
          typeof documentationComplete === 'boolean' ? (documentationComplete ? 1 : 0) : null,
          missingDocFlag !== undefined ? missingDocFlag : null,
          storageLocation || null,
          evidenceId
        );

        const file = db
          .prepare(`SELECT sha256_hash FROM evidence_files WHERE evidence_id = ? ORDER BY version DESC LIMIT 1`)
          .get(evidenceId) as { sha256_hash: string } | undefined;
        sha256Hash = file?.sha256_hash || null;

        db.prepare(
          `INSERT INTO chain_of_custody (evidence_id, actor_user_id, action_performed, previous_state, new_state, reason, integrity_hash, verified, timestamp)
           VALUES (?, ?, 'STATUS_OR_RECORD_UPDATED', ?, ?, ?, ?, 1, ?)`
        ).run(
          evidenceId,
          req.user!.id,
          ev.status,
          status || ev.status,
          reason?.trim() || 'Custody record metadata updated',
          sha256Hash,
          now
        );
      }

      await recordAuditLog({
        user: req.user,
        action: 'EVIDENCE_STATUS_UPDATED',
        entityType: 'EVIDENCE',
        entityId: ev.evidence_code,
        details: `Updated status from ${ev.status} to ${status || ev.status}.`,
        ipAddress: req.ip || '',
      });

      await broadcastEvent(
        'evidence:custody_changed',
        { evidenceId, evidenceCode: ev.evidence_code, caseId: ev.case_id },
        { caseId: ev.case_id }
      );
      res.json({ ok: true });
    })
  );

  app.post(
    '/api/evidence/:id/transfer',
    requireAuth,
    requirePermission('evidence:transfer'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const evidenceId = parsePositiveIntId(req.params.id);
      if (!evidenceId) {
        res.status(400).json({ error: 'Invalid evidence ID.' });
        return;
      }
      const { toUserId, reason, storageLocation } = req.body as {
        toUserId?: number;
        reason?: string;
        storageLocation?: string;
      };
      const recipientId = parsePositiveIntId(toUserId);
      if (!recipientId || !reason?.trim()) {
        res.status(400).json({ error: 'Receiving employee and transfer reason are required.' });
        return;
      }

      let ev:
        | { id: number; evidence_code: string; case_id: number; current_custodian_id: number; status: string }
        | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('evidence')
          .select('id, evidence_code, case_id, current_custodian_id, status')
          .eq('id', evidenceId)
          .maybeSingle();
        if (data) {
          ev = {
            id: Number(data.id),
            evidence_code: String(data.evidence_code),
            case_id: Number(data.case_id),
            current_custodian_id: Number(data.current_custodian_id),
            status: String(data.status),
          };
        }
      } else {
        ev = db
          .prepare(`SELECT id, evidence_code, case_id, current_custodian_id, status FROM evidence WHERE id = ?`)
          .get(evidenceId) as typeof ev;
      }

      if (!ev) {
        res.status(404).json({ error: 'Evidence not found' });
        return;
      }

      if (!(await canUserAccessCase(req.user!, ev.case_id))) {
        res.status(403).json({ error: 'Access denied' });
        return;
      }

      const recipient = await getUserById(recipientId);
      if (!recipient || recipient.status !== 'ACTIVE') {
        res.status(400).json({ error: 'Receiving custodian must be an active employee.' });
        return;
      }

      const now = new Date().toISOString();
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        await sbInsert('evidence_transfers', {
          evidence_id: evidenceId,
          from_user_id: ev.current_custodian_id,
          to_user_id: recipient.id,
          reason: reason.trim(),
          status: 'COMPLETED',
          requested_at: now,
          completed_at: now,
        });

        const evUpd: Record<string, unknown> = { current_custodian_id: recipient.id };
        if (storageLocation) evUpd.storage_location = storageLocation;
        await sb.from('evidence').update(evUpd).eq('id', evidenceId);

        const { data: fileRow } = await sb
          .from('evidence_files')
          .select('sha256_hash')
          .eq('evidence_id', evidenceId)
          .order('version', { ascending: false })
          .limit(1)
          .maybeSingle();

        await sbInsert('chain_of_custody', {
          evidence_id: evidenceId,
          actor_user_id: req.user!.id,
          action_performed: 'CUSTODY_TRANSFERRED',
          previous_state: `Custodian #${ev.current_custodian_id}`,
          new_state: `Custodian: ${recipient.name} (${recipient.employeeId})`,
          reason: reason.trim(),
          integrity_hash: fileRow?.sha256_hash ?? null,
          verified: true,
          timestamp: now,
        });
      } else {
        db.prepare(
          `INSERT INTO evidence_transfers (evidence_id, from_user_id, to_user_id, reason, status, requested_at, completed_at)
           VALUES (?, ?, ?, ?, 'COMPLETED', ?, ?)`
        ).run(evidenceId, ev.current_custodian_id, recipient.id, reason.trim(), now, now);

        db.prepare(
          `UPDATE evidence SET current_custodian_id = ?, storage_location = COALESCE(?, storage_location) WHERE id = ?`
        ).run(recipient.id, storageLocation || null, evidenceId);

        const file = db
          .prepare(`SELECT sha256_hash FROM evidence_files WHERE evidence_id = ? ORDER BY version DESC LIMIT 1`)
          .get(evidenceId) as { sha256_hash: string } | undefined;

        db.prepare(
          `INSERT INTO chain_of_custody (evidence_id, actor_user_id, action_performed, previous_state, new_state, reason, integrity_hash, verified, timestamp)
           VALUES (?, ?, 'CUSTODY_TRANSFERRED', ?, ?, ?, ?, 1, ?)`
        ).run(
          evidenceId,
          req.user!.id,
          `Custodian #${ev.current_custodian_id}`,
          `Custodian: ${recipient.name} (${recipient.employeeId})`,
          reason.trim(),
          file?.sha256_hash || null,
          now
        );
      }

      await createNotification({
        userId: recipient.id,
        title: `Custody Transferred: ${ev.evidence_code}`,
        message: `You are now the recorded custodian for ${ev.evidence_code}. Reason: ${reason.trim()}`,
        category: 'EVIDENCE_TRANSFER',
        relatedEvidenceId: evidenceId,
      });

      await recordAuditLog({
        user: req.user,
        action: 'EVIDENCE_CUSTODY_TRANSFERRED',
        entityType: 'EVIDENCE',
        entityId: ev.evidence_code,
        details: `Transferred to ${recipient.name}: ${reason.trim()}`,
        ipAddress: req.ip || '',
      });

      await broadcastEvent(
        'evidence:custody_changed',
        { evidenceId, evidenceCode: ev.evidence_code, caseId: ev.case_id },
        { caseId: ev.case_id }
      );
      res.json({ ok: true });
    })
  );

  app.get(
    '/api/custody',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      let evidenceId: number | null = null;
      if (req.query.evidenceId !== undefined && String(req.query.evidenceId).trim() !== '') {
        evidenceId = parsePositiveIntId(req.query.evidenceId);
        if (!evidenceId) {
          res.status(400).json({ error: 'Invalid evidenceId filter.' });
          return;
        }
      }

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const usersMap = await getUserNamesMap();

        let logQuery = sb
          .from('chain_of_custody')
          .select('*, evidence(evidence_code, case_id, title)')
          .order('timestamp', { ascending: false })
          .limit(100);
        if (evidenceId) {
          logQuery = logQuery.eq('evidence_id', evidenceId);
        }
        const { data: logRows, error: logErr } = await logQuery;
        if (logErr) throw new Error(`Supabase chain_of_custody lookup failed: ${logErr.message}`);

        const { data: transferRows, error: trErr } = await sb
          .from('evidence_transfers')
          .select('*, evidence(evidence_code, case_id, title)')
          .order('requested_at', { ascending: false })
          .limit(50);
        if (trErr) throw new Error(`Supabase evidence_transfers lookup failed: ${trErr.message}`);

        const logs: Array<Record<string, unknown>> = [];
        for (const r of logRows || []) {
          const evObj = Array.isArray(r.evidence) ? r.evidence[0] : r.evidence;
          const caseId = Number((evObj as { case_id?: number } | null)?.case_id || 0);
          if (!caseId || !(await canUserAccessCase(req.user!, caseId))) continue;
          const actor = usersMap.get(Number(r.actor_user_id));
          logs.push({
            id: Number(r.id),
            evidenceId: Number(r.evidence_id),
            evidenceCode: (evObj as { evidence_code?: string } | null)?.evidence_code || '',
            caseId,
            evidenceTitle: (evObj as { title?: string } | null)?.title || '',
            actorUserId: Number(r.actor_user_id),
            actorName: actor?.name || 'Staff',
            actorEmployeeId: actor?.employeeId || '',
            actionPerformed: r.action_performed,
            previousState: r.previous_state,
            newState: r.new_state,
            reason: r.reason,
            integrityHash: r.integrity_hash,
            verified: Boolean(r.verified),
            timestamp: r.timestamp,
          });
        }

        const transfers: Array<Record<string, unknown>> = [];
        for (const t of transferRows || []) {
          const evObj = Array.isArray(t.evidence) ? t.evidence[0] : t.evidence;
          const caseId = Number((evObj as { case_id?: number } | null)?.case_id || 0);
          if (!caseId || !(await canUserAccessCase(req.user!, caseId))) continue;
          transfers.push({
            id: Number(t.id),
            evidenceId: Number(t.evidence_id),
            evidenceCode: (evObj as { evidence_code?: string } | null)?.evidence_code || '',
            evidenceTitle: (evObj as { title?: string } | null)?.title || '',
            caseId,
            fromUserId: Number(t.from_user_id),
            fromUserName: usersMap.get(Number(t.from_user_id))?.name || 'Staff',
            toUserId: Number(t.to_user_id),
            toUserName: usersMap.get(Number(t.to_user_id))?.name || 'Staff',
            reason: t.reason,
            status: t.status,
            requestedAt: t.requested_at,
            completedAt: t.completed_at,
          });
        }

        res.json({ logs, transfers });
        return;
      }

      const rows = db
        .prepare(
          `SELECT cc.id, cc.evidence_id as evidenceId, e.evidence_code as evidenceCode, e.case_id as caseId,
                  e.title as evidenceTitle, cc.actor_user_id as actorUserId,
                  u.name as actorName, u.employee_id as actorEmployeeId,
                  cc.action_performed as actionPerformed, cc.previous_state as previousState,
                  cc.new_state as newState, cc.reason, cc.integrity_hash as integrityHash,
                  cc.verified, cc.timestamp
           FROM chain_of_custody cc
           JOIN evidence e ON cc.evidence_id = e.id
           JOIN users u ON cc.actor_user_id = u.id
           ${evidenceId ? 'WHERE cc.evidence_id = ?' : ''}
           ORDER BY cc.timestamp DESC LIMIT 100`
        )
        .all(...(evidenceId ? [evidenceId] : [])) as Array<{ caseId: number; verified: number }>;

      const transfers = db
        .prepare(
          `SELECT et.id, et.evidence_id as evidenceId, e.evidence_code as evidenceCode, e.title as evidenceTitle,
                  e.case_id as caseId, et.from_user_id as fromUserId, u1.name as fromUserName,
                  et.to_user_id as toUserId, u2.name as toUserName, et.reason, et.status,
                  et.requested_at as requestedAt, et.completed_at as completedAt
           FROM evidence_transfers et
           JOIN evidence e ON et.evidence_id = e.id
           JOIN users u1 ON et.from_user_id = u1.id
           JOIN users u2 ON et.to_user_id = u2.id
           ORDER BY et.requested_at DESC LIMIT 50`
        )
        .all() as Array<{ caseId: number }>;

      const visibleLogs = [];
      for (const r of rows) {
        if (await canUserAccessCase(req.user!, r.caseId)) {
          visibleLogs.push({ ...r, verified: Boolean(r.verified) });
        }
      }
      const visibleTransfers = [];
      for (const t of transfers) {
        if (await canUserAccessCase(req.user!, t.caseId)) {
          visibleTransfers.push(t);
        }
      }

      res.json({ logs: visibleLogs, transfers: visibleTransfers });
    })
  );

  // =========================================================================
  // AI EVIDENCE ANALYSIS ENGINE (GEMINI)
  // =========================================================================
  app.get(
    '/api/analysis/results',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: rows, error } = await sb
          .from('analysis_results')
          .select('*, evidence(evidence_code, title), cases(case_number)')
          .order('created_at', { ascending: false });
        if (error) {
          throw new Error(`Supabase analysis_results lookup failed: ${error.message}`);
        }
        const usersMap = await getUserNamesMap();
        const visible: Array<Record<string, unknown>> = [];

        for (const r of rows || []) {
          const caseId = Number(r.case_id);
          if (!(await canUserAccessCase(req.user!, caseId))) continue;
          const evObj = Array.isArray(r.evidence) ? r.evidence[0] : r.evidence;
          const caseObj = Array.isArray(r.cases) ? r.cases[0] : r.cases;
          const reviewer = r.reviewed_by != null ? usersMap.get(Number(r.reviewed_by)) : undefined;

          visible.push({
            id: Number(r.id),
            requestId: r.request_id != null ? Number(r.request_id) : null,
            evidenceId: Number(r.evidence_id),
            evidenceCode: (evObj as { evidence_code?: string } | null)?.evidence_code || '',
            evidenceTitle: (evObj as { title?: string } | null)?.title || '',
            caseId,
            caseNumber: (caseObj as { case_number?: string } | null)?.case_number || '',
            analysisType: r.analysis_type,
            modelUsed: r.model_used,
            processingTimestamp: r.processing_timestamp,
            originalFileRef: r.original_file_ref,
            observedInformation: r.observed_information || '',
            aiFindings: safeParseJsonArray(r.ai_findings_json),
            potentiallyRelevantDetails: r.potentially_relevant_details || '',
            uncertaintiesLimitations: r.uncertainties_limitations || '',
            confidenceScore: Number(r.confidence_score ?? 50),
            confidenceExplanation: r.confidence_explanation || '',
            extractedText: r.extracted_text || '',
            timelineEvents: safeParseJsonArray(r.timeline_events_json),
            analystReviewStatus: r.analyst_review_status || 'PENDING_REVIEW',
            analystNotes: r.analyst_notes ?? null,
            reviewedBy: r.reviewed_by != null ? Number(r.reviewed_by) : null,
            reviewedByName: reviewer?.name ?? null,
            reviewedAt: r.reviewed_at ?? null,
            generatedReportSummary: r.generated_report_summary || '',
            groundingSummary: String(r.grounding_summary || ''),
            groundingSources: safeParseJsonArray(r.grounding_sources_json),
            createdAt: r.created_at,
          });
        }

        res.json(visible);
        return;
      }

      const rows = db
        .prepare(
          `SELECT ar.*, e.evidence_code as evidenceCode, e.title as evidenceTitle,
                  c.case_number as caseNumber, u.name as reviewedByName
           FROM analysis_results ar
           JOIN evidence e ON ar.evidence_id = e.id
           JOIN cases c ON ar.case_id = c.id
           LEFT JOIN users u ON ar.reviewed_by = u.id
           ORDER BY ar.created_at DESC`
        )
        .all() as Array<Record<string, unknown>>;

      const visible: Array<Record<string, unknown>> = [];
      for (const r of rows) {
        if (!(await canUserAccessCase(req.user!, Number(r.case_id)))) continue;
        visible.push({
          id: Number(r.id),
          requestId: r.request_id != null ? Number(r.request_id) : null,
          evidenceId: Number(r.evidence_id),
          evidenceCode: r.evidenceCode,
          evidenceTitle: r.evidenceTitle,
          caseId: Number(r.case_id),
          caseNumber: r.caseNumber,
          analysisType: r.analysis_type,
          modelUsed: r.model_used,
          processingTimestamp: r.processing_timestamp,
          originalFileRef: r.original_file_ref,
          observedInformation: r.observed_information || '',
          aiFindings: safeParseJsonArray(r.ai_findings_json),
          potentiallyRelevantDetails: r.potentially_relevant_details || '',
          uncertaintiesLimitations: r.uncertainties_limitations || '',
          confidenceScore: Number(r.confidence_score ?? 50),
          confidenceExplanation: r.confidence_explanation || '',
          extractedText: r.extracted_text || '',
          timelineEvents: safeParseJsonArray(r.timeline_events_json),
          analystReviewStatus: r.analyst_review_status || 'PENDING_REVIEW',
          analystNotes: r.analyst_notes ?? null,
          reviewedBy: r.reviewed_by != null ? Number(r.reviewed_by) : null,
          reviewedByName: r.reviewedByName ?? null,
          reviewedAt: r.reviewed_at ?? null,
          generatedReportSummary: r.generated_report_summary || '',
          groundingSummary: String(r.grounding_summary || ''),
          groundingSources: safeParseJsonArray(r.grounding_sources_json),
          createdAt: r.created_at,
        });
      }

      res.json(visible);
    })
  );

  app.get(
    '/api/analysis/requests',
    requireAuth,
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data: rows, error } = await sb
          .from('analysis_requests')
          .select('*, evidence(evidence_code, title), cases(case_number)')
          .order('created_at', { ascending: false });
        if (error) {
          throw new Error(`Supabase analysis_requests lookup failed: ${error.message}`);
        }
        const usersMap = await getUserNamesMap();
        const visible: Array<Record<string, unknown>> = [];
        for (const r of rows || []) {
          const caseId = Number(r.case_id);
          if (!(await canUserAccessCase(req.user!, caseId))) continue;
          const evObj = Array.isArray(r.evidence) ? r.evidence[0] : r.evidence;
          const caseObj = Array.isArray(r.cases) ? r.cases[0] : r.cases;
          visible.push({
            id: Number(r.id),
            evidenceId: Number(r.evidence_id),
            caseId,
            requestedBy: Number(r.requested_by),
            assignedAnalystId: r.assigned_analyst_id != null ? Number(r.assigned_analyst_id) : null,
            analysisType: r.analysis_type,
            compareEvidenceId: r.compare_evidence_id != null ? Number(r.compare_evidence_id) : null,
            priority: r.priority,
            instructions: r.instructions,
            status: r.status,
            createdAt: r.created_at,
            evidenceCode: (evObj as { evidence_code?: string } | null)?.evidence_code || '',
            evidenceTitle: (evObj as { title?: string } | null)?.title || '',
            caseNumber: (caseObj as { case_number?: string } | null)?.case_number || '',
            requestedByName: usersMap.get(Number(r.requested_by))?.name || 'Staff',
            assignedAnalystName:
              r.assigned_analyst_id != null
                ? usersMap.get(Number(r.assigned_analyst_id))?.name ?? null
                : null,
          });
        }
        res.json(visible);
        return;
      }

      const rows = db
        .prepare(
          `SELECT req.id, req.evidence_id as evidenceId, req.case_id as caseId,
                  req.requested_by as requestedBy, req.assigned_analyst_id as assignedAnalystId,
                  req.analysis_type as analysisType, req.compare_evidence_id as compareEvidenceId,
                  req.priority, req.instructions, req.status, req.created_at as createdAt,
                  e.evidence_code as evidenceCode, e.title as evidenceTitle,
                  c.case_number as caseNumber, u1.name as requestedByName, u2.name as assignedAnalystName
           FROM analysis_requests req
           JOIN evidence e ON req.evidence_id = e.id
           JOIN cases c ON req.case_id = c.id
           JOIN users u1 ON req.requested_by = u1.id
           LEFT JOIN users u2 ON req.assigned_analyst_id = u2.id
           ORDER BY req.created_at DESC`
        )
        .all() as Array<{ caseId: number }>;

      const visible = [];
      for (const r of rows) {
        if (await canUserAccessCase(req.user!, r.caseId)) visible.push(r);
      }
      res.json(visible);
    })
  );

  app.post(
    '/api/analysis/requests',
    requireAuth,
    requirePermission('analysis:request'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const { evidenceId, analysisType, compareEvidenceId, assignedAnalystId, priority, instructions } =
        req.body as {
          evidenceId?: number;
          analysisType?: AnalysisType;
          compareEvidenceId?: number;
          assignedAnalystId?: number;
          priority?: CasePriority;
          instructions?: string;
        };

      const parsedEvidenceId = parsePositiveIntId(evidenceId);
      if (!parsedEvidenceId || !analysisType || !VALID_ANALYSIS_TYPES.includes(analysisType)) {
        res.status(400).json({ error: 'Valid evidence ID and analysis type are required.' });
        return;
      }

      let ev: { id: number; case_id: number; evidence_code: string; title: string; is_demo?: boolean | number } | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('evidence')
          .select('id, case_id, evidence_code, title, is_demo')
          .eq('id', parsedEvidenceId)
          .maybeSingle();
        if (data) {
          ev = {
            id: Number(data.id),
            case_id: Number(data.case_id),
            evidence_code: String(data.evidence_code),
            title: String(data.title),
            is_demo: Boolean(data.is_demo),
          };
        }
      } else {
        ev = db
          .prepare(`SELECT id, case_id, evidence_code, title, is_demo FROM evidence WHERE id = ?`)
          .get(parsedEvidenceId) as typeof ev;
      }

      if (!ev) {
        res.status(404).json({ error: 'Evidence not found.' });
        return;
      }
      if (!(await canUserAccessCase(req.user!, ev.case_id))) {
        res.status(403).json({ error: 'Access denied to this evidence record.' });
        return;
      }

      let validatedCompareId: number | null = null;
      if (compareEvidenceId !== undefined && compareEvidenceId !== null) {
        validatedCompareId = parsePositiveIntId(compareEvidenceId);
        let cmpExists = false;
        if (validatedCompareId) {
          if (isSupabaseConfigured()) {
            const sb = requireSupabaseAdmin();
            const { data } = await sb
              .from('evidence')
              .select('id')
              .eq('id', validatedCompareId)
              .maybeSingle();
            cmpExists = Boolean(data);
          } else {
            cmpExists = Boolean(db.prepare(`SELECT id FROM evidence WHERE id = ?`).get(validatedCompareId));
          }
        }
        if (!validatedCompareId || !cmpExists) {
          res.status(400).json({ error: 'Comparison evidence ID is invalid or does not exist.' });
          return;
        }
      }

      let validatedAnalystId: number | null = null;
      if (assignedAnalystId !== undefined && assignedAnalystId !== null) {
        validatedAnalystId = parsePositiveIntId(assignedAnalystId);
        const analyst = validatedAnalystId ? await getUserById(validatedAnalystId) : null;
        if (!analyst || analyst.status !== 'ACTIVE') {
          res.status(400).json({ error: 'Assigned analyst must be an active employee.' });
          return;
        }
      }

      const validPriority: CasePriority =
        priority && VALID_CASE_PRIORITIES.includes(priority) ? priority : 'MEDIUM';

      const now = new Date().toISOString();
      let newId: number;

      if (isSupabaseConfigured()) {
        const ins = await sbInsert<{ id: number }>('analysis_requests', {
          evidence_id: ev.id,
          case_id: ev.case_id,
          requested_by: req.user!.id,
          assigned_analyst_id: validatedAnalystId,
          analysis_type: analysisType,
          compare_evidence_id: validatedCompareId,
          priority: validPriority,
          instructions: (instructions || '').trim(),
          status: 'PENDING',
          is_demo: Boolean(ev.is_demo),
          is_simulated: false,
          created_at: now,
        });
        newId = Number(ins.id);
      } else {
        const r = db
          .prepare(
            `INSERT INTO analysis_requests (evidence_id, case_id, requested_by, assigned_analyst_id, analysis_type, compare_evidence_id, priority, instructions, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?)`
          )
          .run(
            ev.id,
            ev.case_id,
            req.user!.id,
            validatedAnalystId,
            analysisType,
            validatedCompareId,
            validPriority,
            (instructions || '').trim(),
            now
          );
        newId = Number(r.lastInsertRowid);
      }

      if (validatedAnalystId) {
        await createNotification({
          userId: validatedAnalystId,
          title: `Forensic Analysis Requested: ${ev.evidence_code}`,
          message: `${req.user!.name} requested ${analysisType} examination on "${ev.title}".`,
          category: 'ANALYSIS_REQUEST',
          relatedCaseId: ev.case_id,
          relatedEvidenceId: ev.id,
        });
      }

      res.status(201).json({ id: newId });
    })
  );

  app.post(
    '/api/analysis/run',
    requireAuth,
    requirePermission('analysis:run'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const { evidenceId, analysisType, compareEvidenceId, instructions, requestId, enableSearchGrounding } =
        req.body as {
          evidenceId?: number;
          analysisType?: AnalysisType;
          compareEvidenceId?: number;
          instructions?: string;
          requestId?: number;
          enableSearchGrounding?: boolean;
        };

      const numericEvidenceId = parsePositiveIntId(evidenceId);
      if (!numericEvidenceId || !analysisType || !VALID_ANALYSIS_TYPES.includes(analysisType)) {
        res.status(400).json({ error: 'Valid evidence ID and analysis category are required.' });
        return;
      }

      let ev:
        | {
            id: number;
            case_id: number;
            evidence_code: string;
            title: string;
            status: EvidenceStatus;
            is_demo?: boolean | number;
            caseNumber: string;
          }
        | undefined;

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('evidence')
          .select('id, case_id, evidence_code, title, status, is_demo, cases(case_number)')
          .eq('id', numericEvidenceId)
          .maybeSingle();
        if (data) {
          const caseObj = Array.isArray(data.cases) ? data.cases[0] : data.cases;
          ev = {
            id: Number(data.id),
            case_id: Number(data.case_id),
            evidence_code: String(data.evidence_code),
            title: String(data.title),
            status: data.status as EvidenceStatus,
            is_demo: Boolean(data.is_demo),
            caseNumber: String((caseObj as { case_number?: string } | null)?.case_number || ''),
          };
        }
      } else {
        ev = db
          .prepare(
            `SELECT e.id, e.case_id, e.evidence_code, e.title, e.status, e.is_demo, c.case_number as caseNumber
             FROM evidence e
             JOIN cases c ON e.case_id = c.id
             WHERE e.id = ?`
          )
          .get(numericEvidenceId) as typeof ev;
      }

      if (!ev) {
        res.status(404).json({ error: 'Evidence record not found.' });
        return;
      }
      if (!(await canUserAccessCase(req.user!, ev.case_id))) {
        res.status(403).json({ error: 'Access denied to this investigation evidence.' });
        return;
      }

      let validRequestId: number | null = null;
      if (requestId !== undefined && requestId !== null) {
        validRequestId = parsePositiveIntId(requestId);
        if (!validRequestId) {
          res.status(400).json({ error: 'Invalid analysis request ID.' });
          return;
        }
        let reqExists = false;
        if (isSupabaseConfigured()) {
          const sb = requireSupabaseAdmin();
          const { data } = await sb
            .from('analysis_requests')
            .select('id')
            .eq('id', validRequestId)
            .eq('evidence_id', ev.id)
            .maybeSingle();
          reqExists = Boolean(data);
        } else {
          reqExists = Boolean(
            db.prepare(`SELECT id FROM analysis_requests WHERE id = ? AND evidence_id = ?`).get(validRequestId, ev.id)
          );
        }
        if (!reqExists) {
          res.status(400).json({ error: 'Analysis request does not match selected evidence.' });
          return;
        }
      }

      let fileRow:
        | {
            stored_path: string;
            mime_type: string;
            original_filename: string;
            sha256_hash: string;
          }
        | undefined;

      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('evidence_files')
          .select('stored_path, mime_type, original_filename, sha256_hash')
          .eq('evidence_id', ev.id)
          .order('version', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (data) {
          fileRow = {
            stored_path: String(data.stored_path),
            mime_type: String(data.mime_type),
            original_filename: String(data.original_filename),
            sha256_hash: String(data.sha256_hash),
          };
        }
      } else {
        fileRow = db
          .prepare(
            `SELECT stored_path, mime_type, original_filename, sha256_hash
             FROM evidence_files WHERE evidence_id = ? ORDER BY version DESC LIMIT 1`
          )
          .get(ev.id) as typeof fileRow;
      }

      if (!fileRow) {
        res.status(404).json({ error: 'No stored media file found for this evidence record.' });
        return;
      }

      let primaryFile;
      try {
        primaryFile = await readAndVerifyEvidenceFile(fileRow.stored_path, fileRow.sha256_hash);
        if (!primaryFile.integrityValid) {
          res.status(409).json({
            error: 'Evidence integrity verification failed prior to AI processing. Examination halted.',
          });
          return;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Storage read error';
        const status = /not found|ENOENT|missing/i.test(msg) ? 404 : 500;
        res.status(status).json({ error: `Evidence file unavailable: ${msg}` });
        return;
      }

      let comparePayload: { title: string; mimeType: string; buffer: Buffer } | null = null;
      if (analysisType === 'IMAGE_COMPARE') {
        const numericCompareId = parsePositiveIntId(compareEvidenceId);
        if (!numericCompareId || numericCompareId === ev.id) {
          res.status(400).json({ error: 'Select a distinct second evidence image for comparison analysis.' });
          return;
        }

        let cmpEv: { id: number; title: string; case_id: number } | undefined;
        let cmpFile: { stored_path: string; mime_type: string; sha256_hash: string } | undefined;
        if (isSupabaseConfigured()) {
          const sb = requireSupabaseAdmin();
          const { data } = await sb
            .from('evidence')
            .select('id, title, case_id')
            .eq('id', numericCompareId)
            .maybeSingle();
          if (data) {
            cmpEv = { id: Number(data.id), title: String(data.title), case_id: Number(data.case_id) };
          }
          const { data: fData } = await sb
            .from('evidence_files')
            .select('stored_path, mime_type, sha256_hash')
            .eq('evidence_id', numericCompareId)
            .order('version', { ascending: false })
            .limit(1)
            .maybeSingle();
          if (fData) {
            cmpFile = {
              stored_path: String(fData.stored_path),
              mime_type: String(fData.mime_type),
              sha256_hash: String(fData.sha256_hash),
            };
          }
        } else {
          cmpEv = db.prepare(`SELECT id, title, case_id FROM evidence WHERE id = ?`).get(numericCompareId) as typeof cmpEv;
          cmpFile = db
            .prepare(
              `SELECT stored_path, mime_type, sha256_hash FROM evidence_files WHERE evidence_id = ? ORDER BY version DESC LIMIT 1`
            )
            .get(numericCompareId) as typeof cmpFile;
        }

        if (!cmpEv || !(await canUserAccessCase(req.user!, cmpEv.case_id))) {
          res.status(403).json({ error: 'Comparison evidence not found or access denied.' });
          return;
        }
        if (!cmpFile) {
          res.status(404).json({ error: 'Comparison evidence file is missing.' });
          return;
        }
        try {
          const verifiedCmp = await readAndVerifyEvidenceFile(cmpFile.stored_path, cmpFile.sha256_hash);
          if (!verifiedCmp.integrityValid) {
            res.status(409).json({ error: 'Comparison evidence integrity check failed.' });
            return;
          }
          comparePayload = {
            title: cmpEv.title,
            mimeType: cmpFile.mime_type,
            buffer: verifiedCmp.buffer,
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Comparison file read error';
          res.status(/not found|ENOENT|missing/i.test(msg) ? 404 : 500).json({ error: msg });
          return;
        }
      }

      if (validRequestId) {
        if (isSupabaseConfigured()) {
          const sb = requireSupabaseAdmin();
          await sb.from('analysis_requests').update({ status: 'IN_PROGRESS' }).eq('id', validRequestId);
        } else {
          db.prepare(`UPDATE analysis_requests SET status = 'IN_PROGRESS' WHERE id = ?`).run(validRequestId);
        }
      }

      try {
        const aiResult = await runGeminiForensicAnalysis({
          analysisType,
          evidenceTitle: ev.title,
          mimeType: fileRow.mime_type,
          fileBuffer: primaryFile.buffer,
          instructions: instructions || '',
          enableSearchGrounding: Boolean(enableSearchGrounding),
          compareFile: comparePayload,
        });

        const now = new Date().toISOString();
        const fileRef = `${fileRow.original_filename} (SHA-256: ${fileRow.sha256_hash.slice(0, 16)}...)`;
        let resultId: number;

        if (isSupabaseConfigured()) {
          const sb = requireSupabaseAdmin();
          const ins = await sbInsert<{ id: number }>('analysis_results', {
            request_id: validRequestId,
            evidence_id: ev.id,
            case_id: ev.case_id,
            analysis_type: analysisType,
            model_used: aiResult.modelUsed,
            processing_timestamp: now,
            original_file_ref: fileRef,
            observed_information: aiResult.observedInformation,
            ai_findings_json: aiResult.aiFindings,
            potentially_relevant_details: aiResult.potentiallyRelevantDetails,
            uncertainties_limitations: aiResult.uncertaintiesLimitations,
            confidence_score: aiResult.confidenceScore,
            confidence_explanation: aiResult.confidenceExplanation,
            extracted_text: aiResult.extractedText,
            timeline_events_json: aiResult.timelineEvents,
            analyst_review_status: 'PENDING_REVIEW',
            generated_report_summary: aiResult.generatedReportSummary,
            grounding_summary: aiResult.groundingSummary || '',
            grounding_sources_json: aiResult.groundingSources || [],
            is_demo: Boolean(ev.is_demo),
            is_simulated: false,
            created_at: now,
          });
          resultId = Number(ins.id);

          if (validRequestId) {
            await sb.from('analysis_requests').update({ status: 'COMPLETED' }).eq('id', validRequestId);
          }
          if (ev.status === 'REGISTERED' || ev.status === 'COLLECTED') {
            await sb.from('evidence').update({ status: 'UNDER_EXAMINATION' }).eq('id', ev.id);
          }

          await sbInsert('chain_of_custody', {
            evidence_id: ev.id,
            actor_user_id: req.user!.id,
            action_performed: 'AI_ANALYSIS_DERIVATIVE_GENERATED',
            previous_state: ev.status,
            new_state: ev.status,
            reason: `AI-assisted ${analysisType} derivative created (original binary preserved read-only)`,
            integrity_hash: fileRow.sha256_hash,
            verified: true,
            timestamp: now,
          });
        } else {
          const ins = db
            .prepare(
              `INSERT INTO analysis_results (
                request_id, evidence_id, case_id, analysis_type, model_used, processing_timestamp,
                original_file_ref, observed_information, ai_findings_json, potentially_relevant_details,
                uncertainties_limitations, confidence_score, confidence_explanation, extracted_text,
                timeline_events_json, analyst_review_status, generated_report_summary,
                grounding_summary, grounding_sources_json, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_REVIEW', ?, ?, ?, ?)`
            )
            .run(
              validRequestId,
              ev.id,
              ev.case_id,
              analysisType,
              aiResult.modelUsed,
              now,
              fileRef,
              aiResult.observedInformation,
              JSON.stringify(aiResult.aiFindings),
              aiResult.potentiallyRelevantDetails,
              aiResult.uncertaintiesLimitations,
              aiResult.confidenceScore,
              aiResult.confidenceExplanation,
              aiResult.extractedText,
              JSON.stringify(aiResult.timelineEvents),
              aiResult.generatedReportSummary,
              aiResult.groundingSummary || '',
              JSON.stringify(aiResult.groundingSources || []),
              now
            );
          resultId = Number(ins.lastInsertRowid);

          if (validRequestId) {
            db.prepare(`UPDATE analysis_requests SET status = 'COMPLETED' WHERE id = ?`).run(validRequestId);
          }
          if (ev.status === 'REGISTERED' || ev.status === 'COLLECTED') {
            db.prepare(`UPDATE evidence SET status = 'UNDER_EXAMINATION' WHERE id = ?`).run(ev.id);
          }

          db.prepare(
            `INSERT INTO chain_of_custody (evidence_id, actor_user_id, action_performed, previous_state, new_state, reason, integrity_hash, verified, timestamp)
             VALUES (?, ?, 'AI_ANALYSIS_DERIVATIVE_GENERATED', ?, ?, ?, ?, 1, ?)`
          ).run(
            ev.id,
            req.user!.id,
            ev.status,
            ev.status,
            `AI-assisted ${analysisType} derivative created (original binary preserved read-only)`,
            fileRow.sha256_hash,
            now
          );
        }

        await recordAuditLog({
          user: req.user,
          action: 'AI_ANALYSIS_COMPLETED',
          entityType: 'EVIDENCE',
          entityId: ev.evidence_code,
          details: `Completed ${analysisType} analysis using ${aiResult.modelUsed} (Confidence ${aiResult.confidenceScore}/100).`,
          ipAddress: req.ip || '',
        });

        await recordActivityEvent({
          user: req.user,
          action: 'AI_ANALYSIS_COMPLETED',
          details: `Executed ${analysisType} AI examination on ${ev.evidence_code} (${aiResult.modelUsed}).`,
          caseId: ev.case_id,
          caseNumber: ev.caseNumber,
          entityType: 'EVIDENCE',
          entityId: ev.evidence_code,
          isDemo: Boolean(ev.is_demo) || Boolean(req.user?.isDemo),
          isSimulated: false,
        });

        await broadcastEvent(
          'analysis:completed',
          {
            resultId,
            evidenceId: ev.id,
            evidenceCode: ev.evidence_code,
            caseId: ev.case_id,
          },
          { caseId: ev.case_id }
        );

        res.status(201).json({
          id: resultId,
          requestId: validRequestId,
          evidenceId: ev.id,
          evidenceCode: ev.evidence_code,
          evidenceTitle: ev.title,
          caseId: ev.case_id,
          caseNumber: ev.caseNumber,
          analysisType,
          processingTimestamp: now,
          originalFileRef: fileRef,
          analystReviewStatus: 'PENDING_REVIEW',
          analystNotes: null,
          reviewedBy: null,
          reviewedByName: null,
          reviewedAt: null,
          createdAt: now,
          ...aiResult,
        });
      } catch (err) {
        if (validRequestId) {
          if (isSupabaseConfigured()) {
            const sb = requireSupabaseAdmin();
            await sb.from('analysis_requests').update({ status: 'FAILED' }).eq('id', validRequestId);
          } else {
            db.prepare(`UPDATE analysis_requests SET status = 'FAILED' WHERE id = ?`).run(validRequestId);
          }
        }
        const message = err instanceof Error ? err.message : 'Gemini AI forensic call failed.';
        const status = /\(429\)|rate limit/i.test(message)
          ? 429
          : /exceeds the 20 MB/i.test(message)
          ? 413
          : /not configured/i.test(message)
          ? 500
          : 503;
        res.status(status).json({ error: message });
      }
    })
  );

  app.post(
    '/api/analysis/search-grounding',
    requireAuth,
    requirePermission('analysis:run'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const { query, evidenceId, caseId } = req.body as {
        query?: string;
        evidenceId?: number;
        caseId?: number;
      };
      if (!query?.trim() || query.trim().length < 3) {
        res.status(400).json({ error: 'Provide a search verification query (minimum 3 characters).' });
        return;
      }

      let context = '';
      if (evidenceId !== undefined && evidenceId !== null) {
        const parsedEvId = parsePositiveIntId(evidenceId);
        if (!parsedEvId) {
          res.status(400).json({ error: 'Invalid evidence ID.' });
          return;
        }
        let ev: { id: number; case_id: number; evidence_code: string; title: string; category: string } | undefined;
        if (isSupabaseConfigured()) {
          const sb = requireSupabaseAdmin();
          const { data } = await sb
            .from('evidence')
            .select('id, case_id, evidence_code, title, category')
            .eq('id', parsedEvId)
            .maybeSingle();
          if (data) {
            ev = {
              id: Number(data.id),
              case_id: Number(data.case_id),
              evidence_code: String(data.evidence_code),
              title: String(data.title),
              category: String(data.category),
            };
          }
        } else {
          ev = db
            .prepare(`SELECT id, case_id, evidence_code, title, category FROM evidence WHERE id = ?`)
            .get(parsedEvId) as typeof ev;
        }

        if (!ev || !(await canUserAccessCase(req.user!, ev.case_id))) {
          res.status(403).json({ error: 'Evidence not found or access denied.' });
          return;
        }
        context = `Evidence ${ev.evidence_code} (${ev.category}): ${ev.title}`;
      } else if (caseId !== undefined && caseId !== null) {
        const parsedCaseId = parsePositiveIntId(caseId);
        if (!parsedCaseId) {
          res.status(400).json({ error: 'Invalid case ID.' });
          return;
        }
        let c: { id: number; case_number: string; title: string } | undefined;
        if (isSupabaseConfigured()) {
          const sb = requireSupabaseAdmin();
          const { data } = await sb
            .from('cases')
            .select('id, case_number, title')
            .eq('id', parsedCaseId)
            .maybeSingle();
          if (data) {
            c = { id: Number(data.id), case_number: String(data.case_number), title: String(data.title) };
          }
        } else {
          c = db.prepare(`SELECT id, case_number, title FROM cases WHERE id = ?`).get(parsedCaseId) as typeof c;
        }

        if (!c || !(await canUserAccessCase(req.user!, c.id))) {
          res.status(403).json({ error: 'Case not found or access denied.' });
          return;
        }
        context = `Case ${c.case_number}: ${c.title}`;
      }

      try {
        const result = await runGeminiSearchGrounding({
          query: query.trim().slice(0, 800),
          context,
        });

        await recordAuditLog({
          user: req.user,
          action: 'AI_SEARCH_GROUNDING',
          entityType: evidenceId ? 'EVIDENCE' : 'ANALYSIS',
          entityId: evidenceId || 'OSINT',
          details: `Executed Google Search grounded verification (${result.sources.length} web sources cited).`,
          ipAddress: req.ip || '',
        });

        res.json(result);
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Google Search grounding request failed.';
        const status = /\(429\)|rate limit/i.test(message)
          ? 429
          : /not configured/i.test(message)
          ? 500
          : 503;
        res.status(status).json({ error: message });
      }
    })
  );

  app.patch(
    '/api/analysis/results/:id/review',
    requireAuth,
    requirePermission('analysis:review'),
    asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
      const resultId = parsePositiveIntId(req.params.id);
      if (!resultId) {
        res.status(400).json({ error: 'Invalid analysis result ID.' });
        return;
      }
      const { analystReviewStatus, analystNotes } = req.body as {
        analystReviewStatus?: AnalystReviewStatus;
        analystNotes?: string;
      };

      const valid: AnalystReviewStatus[] = [
        'PENDING_REVIEW',
        'VERIFIED_BY_ANALYST',
        'REVISION_REQUESTED',
        'REJECTED',
      ];
      if (!analystReviewStatus || !valid.includes(analystReviewStatus)) {
        res.status(400).json({ error: 'Valid review status is required.' });
        return;
      }

      let row: { id: number; evidence_id: number; case_id: number } | undefined;
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        const { data } = await sb
          .from('analysis_results')
          .select('id, evidence_id, case_id')
          .eq('id', resultId)
          .maybeSingle();
        if (data) {
          row = {
            id: Number(data.id),
            evidence_id: Number(data.evidence_id),
            case_id: Number(data.case_id),
          };
        }
      } else {
        row = db
          .prepare(`SELECT id, evidence_id, case_id FROM analysis_results WHERE id = ?`)
          .get(resultId) as typeof row;
      }

      if (!row) {
        res.status(404).json({ error: 'Analysis result not found.' });
        return;
      }
      if (!(await canUserAccessCase(req.user!, row.case_id))) {
        res.status(403).json({ error: 'Access denied to this analysis result.' });
        return;
      }

      const now = new Date().toISOString();
      if (isSupabaseConfigured()) {
        const sb = requireSupabaseAdmin();
        await sb
          .from('analysis_results')
          .update({
            analyst_review_status: analystReviewStatus,
            analyst_notes: (analystNotes || '').trim(),
            reviewed_by: req.user!.id,
            reviewed_at: now,
          })
          .eq('id', resultId);

        if (analystReviewStatus === 'VERIFIED_BY_ANALYST') {
          await sb
            .from('evidence')
            .update({ status: 'EXAMINATION_COMPLETED' })
            .eq('id', row.evidence_id);
        }
      } else {
        db.prepare(
          `UPDATE analysis_results
           SET analyst_review_status = ?, analyst_notes = ?, reviewed_by = ?, reviewed_at = ?
           WHERE id = ?`
        ).run(analystReviewStatus, (analystNotes || '').trim(), req.user!.id, now, resultId);

        if (analystReviewStatus === 'VERIFIED_BY_ANALYST') {
          db.prepare(`UPDATE evidence SET status = 'EXAMINATION_COMPLETED' WHERE id = ?`).run(
            row.evidence_id
          );
        }
      }

      await recordAuditLog({
        user: req.user,
        action: 'ANALYSIS_REVIEWED',
        entityType: 'ANALYSIS_RESULT',
        entityId: resultId,
        details: `Analyst review status set to ${analystReviewStatus}.`,
        ipAddress: req.ip || '',
      });

      res.json({ ok: true });
    })
  );
}
