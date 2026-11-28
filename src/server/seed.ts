import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { allocateNextEmployeeId, db } from './db';
import { hashPassword, recordAuditLog } from './auth';
import {
  deletePrivateEvidenceFile,
  evidenceObjectExists,
  savePrivateEvidenceBuffer,
  STORAGE_ROOT,
} from './storage';
import { getSupabaseStorageBucket, isSupabaseConfigured, requireSupabaseAdmin } from './supabase';
import {
  sbAllocateNextEmployeeId,
  sbCount,
  sbInsert,
  sbInsertIgnore,
  sbUpsert,
} from './supabaseDb';

export const GENERATED_ASSETS = {
  warehouseBreakin: 'src/assets/images/evidence_warehouse_breakin_1795539106007.jpg',
  warehouseComparison: 'src/assets/images/evidence_warehouse_comparison_1795539106179.jpg',
  surveillanceSedan: 'src/assets/images/evidence_surveillance_sedan_1795539107444.jpg',
  shippingManifest: 'src/assets/images/evidence_shipping_manifest_1795539108370.jpg',
  riversideCctvMp4: 'src/assets/media/demo_riverside_cctv.mp4',
};

export const DEMO_CASE_NUMBER = 'CASE-DEMO-2026-001';
export const DEMO_ENV_CODE = 'DEMO-UNIT-01';

async function getRoleId(name: string): Promise<number> {
  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    const { data, error } = await sb.from('roles').select('id').eq('name', name).single();
    if (error || !data) throw new Error(`Role "${name}" not found in Supabase.`);
    return Number(data.id);
  }
  const row = db.prepare(`SELECT id FROM roles WHERE name = ?`).get(name) as { id: number };
  return row.id;
}

async function getDeptId(code: string): Promise<number> {
  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    const { data, error } = await sb.from('departments').select('id').eq('code', code).single();
    if (error || !data) throw new Error(`Department "${code}" not found in Supabase.`);
    return Number(data.id);
  }
  const row = db.prepare(`SELECT id FROM departments WHERE code = ?`).get(code) as { id: number };
  return row.id;
}

export async function provisionAdminFromEnv(): Promise<void> {
  const adminPassword = process.env.INITIAL_ADMIN_PASSWORD?.trim();
  const adminEmail = (process.env.INITIAL_ADMIN_EMAIL?.trim() || 'admin@aegis-agency.local').toLowerCase();
  const adminName = process.env.INITIAL_ADMIN_NAME?.trim() || 'Director Elena Sterling';

  if (!adminPassword) return;

  const roleId = await getRoleId('SUPER_ADMIN');
  const deptId = await getDeptId('ADM');
  const pwHash = hashPassword(adminPassword);

  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    const { data: existing } = await sb
      .from('users')
      .select('id')
      .eq('email', adminEmail)
      .maybeSingle();

    if (existing) {
      await sb
        .from('users')
        .update({ password_hash: pwHash, status: 'ACTIVE' })
        .eq('id', existing.id);
    } else {
      const employeeId = await sbAllocateNextEmployeeId(1);
      await sbInsert('users', {
        employee_id: employeeId,
        name: adminName,
        email: adminEmail,
        password_hash: pwHash,
        role_id: roleId,
        department_id: deptId,
        investigation_domain: 'Agency Governance',
        status: 'ACTIVE',
        is_demo: false,
        created_at: new Date().toISOString(),
      });
    }
    return;
  }

  const existing = db.prepare(`SELECT id FROM users WHERE email = ?`).get(adminEmail) as
    | { id: number }
    | undefined;

  if (existing) {
    db.prepare(`UPDATE users SET password_hash = ?, status = 'ACTIVE' WHERE id = ?`).run(
      pwHash,
      existing.id
    );
  } else {
    const employeeId = allocateNextEmployeeId(1);
    db.prepare(
      `INSERT INTO users (employee_id, name, email, password_hash, role_id, department_id, investigation_domain, status, is_demo, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', 0, ?)`
    ).run(employeeId, adminName, adminEmail, pwHash, roleId, deptId, 'Agency Governance', new Date().toISOString());
  }
}

export function buildInventoryDiscrepancyReport(): Buffer {
  const lines = [
    '====================================================================',
    'DEMO DATA — RIVERSIDE INDUSTRIAL ESTATE INVENTORY DISCREPANCY AUDIT',
    'Case Reference: CASE-DEMO-2026-001 (Fictional Testing Scenario)',
    'Warehouse Zone: Bay 3 High-Value Storage',
    '====================================================================',
    '',
    '1. AUDIT SUMMARY',
    '   Opening Pallet Count (2026-11-21 18:00): 24 sealed crates',
    '   Closing Pallet Count (2026-11-22 06:15): 22 sealed crates',
    '   Variance: 2 pallets (SKU-RW-408 & SKU-RW-412) unaccounted for',
    '',
    '2. DOOR TELEMETRY NOTES',
    '   - 01:42:08 UTC: Side service shutter latch contact interrupted',
    '   - 01:48:33 UTC: Motion zone B3-West registered 47-second activity',
    '   - Note: All identifiers, SKUs, and timestamps represent synthetic DEMO DATA.',
    '',
    'Prepared by: Sneha Reddy (Case Manager, Digital Investigation Unit)',
  ];
  return Buffer.from(lines.join('\n'), 'utf8');
}

export function buildKeycardAccessCsv(): Buffer {
  const rows = [
    'timestamp_utc,badge_id,holder_label,door_zone,event_result,demo_flag',
    '2026-11-22T01:15:10Z,DIU-BADGE-091,[DEMO] Night Shift Guard,Main Lobby Gate,GRANTED,DEMO_DATA',
    '2026-11-22T01:41:52Z,DIU-BADGE-UNASSGN,[DEMO] Maintenance Override,Bay 3 Exterior Door,DENIED_PIN_MISMATCH,DEMO_DATA',
    '2026-11-22T01:42:05Z,NONE,[DEMO] Unbadged Forced Latch,Bay 3 Exterior Door,DOOR_FORCED_OPEN,DEMO_DATA',
    '2026-11-22T01:55:19Z,DIU-BADGE-114,[DEMO] Third-Party Courier,Perimeter South Gate,EXIT_DETECTED,DEMO_DATA',
  ];
  return Buffer.from(rows.join('\n'), 'utf8');
}

export async function seedDemoWorkspace(initiatorUserId: number): Promise<{
  seeded: boolean;
  message: string;
  demoCaseId: number;
}> {
  const now = new Date();
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600 * 1000).toISOString();
  const daysFromNow = (d: number) =>
    new Date(now.getTime() + d * 86400 * 1000).toISOString().slice(0, 10);

  const randomDemoHash = () => hashPassword(crypto.randomBytes(24).toString('hex'));

  const demoEmployees = [
    {
      employeeId: 'EMP-DEMO-001',
      name: 'Arjun Kumar',
      email: 'arjun.kumar@diu-demo.local',
      role: 'INVESTIGATOR',
      jobTitle: 'Investigator',
      dept: 'INV',
      domain: 'Field Investigation & Witness Interviews',
      roleInCase: 'Lead Investigator',
      online: true,
    },
    {
      employeeId: 'EMP-DEMO-002',
      name: 'Priya Sharma',
      email: 'priya.sharma@diu-demo.local',
      role: 'FORENSIC_ANALYST',
      jobTitle: 'Forensic Analyst',
      dept: 'DFD',
      domain: 'CCTV Video & AI Visual Examination',
      roleInCase: 'Forensic Analyst',
      online: true,
    },
    {
      employeeId: 'EMP-DEMO-003',
      name: 'Rahul Menon',
      email: 'rahul.menon@diu-demo.local',
      role: 'EVIDENCE_MANAGER',
      jobTitle: 'Evidence Manager',
      dept: 'EVM',
      domain: 'Vault Intake, SHA-256 Sealing & Custody',
      roleInCase: 'Evidence Manager',
      online: true,
    },
    {
      employeeId: 'EMP-DEMO-004',
      name: 'Sneha Reddy',
      email: 'sneha.reddy@diu-demo.local',
      role: 'CASE_MANAGER',
      jobTitle: 'Case Manager',
      dept: 'CMG',
      domain: 'Case Oversight, Task Approvals & Reports',
      roleInCase: 'Case Manager',
      online: true,
    },
    {
      employeeId: 'EMP-DEMO-005',
      name: 'Karthik Raj',
      email: 'karthik.raj@diu-demo.local',
      role: 'INVESTIGATOR',
      jobTitle: 'Crime Scene Analyst',
      dept: 'CSD',
      domain: 'Crime Scene Documentation & Toolmark Capture',
      roleInCase: 'Crime Scene Analyst',
      online: true,
    },
    {
      employeeId: 'EMP-DEMO-006',
      name: 'Meera Nair',
      email: 'meera.nair@diu-demo.local',
      role: 'FORENSIC_ANALYST',
      jobTitle: 'Digital Evidence Analyst',
      dept: 'DFD',
      domain: 'Access Logs, CSV Correlation & Document OCR',
      roleInCase: 'Digital Evidence Analyst',
      online: true,
    },
  ];

  const loadAssetBuffer = (params: {
    code: string;
    assetRelativePath?: string;
    bufferOverride?: Buffer;
  }): Buffer => {
    if (params.bufferOverride) return params.bufferOverride;
    if (params.assetRelativePath) {
      const fullAsset = path.resolve(process.cwd(), params.assetRelativePath);
      if (fs.existsSync(fullAsset)) {
        return fs.readFileSync(fullAsset);
      }
    }
    return Buffer.from(`Demo forensic asset ${params.code}`, 'utf8');
  };

  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    const { data: existingDemoCase } = await sb
      .from('cases')
      .select('id')
      .eq('case_number', DEMO_CASE_NUMBER)
      .eq('is_demo', true)
      .maybeSingle();

    if (existingDemoCase) {
      await sb
        .from('agency_settings')
        .upsert(
          { key: 'demo_mode_enabled', value: 'true', updated_at: now.toISOString() },
          { onConflict: 'key' }
        );
      return {
        seeded: false,
        message: 'Digital Investigation Unit demo workspace is already provisioned.',
        demoCaseId: Number(existingDemoCase.id),
      };
    }

    const userIds: Record<string, number> = {};
    for (const emp of demoEmployees) {
      const roleId = await getRoleId(emp.role);
      const deptId = await getDeptId(emp.dept);
      const { data: existingEmp } = await sb
        .from('users')
        .select('id')
        .eq('email', emp.email)
        .maybeSingle();

      if (existingEmp) {
        const { error: updErr } = await sb
          .from('users')
          .update({
            name: emp.name,
            role_id: roleId,
            department_id: deptId,
            job_title: emp.jobTitle,
            unit_name: 'Digital Investigation Unit',
            is_simulated_online: emp.online,
            status: 'ACTIVE',
            is_demo: true,
          })
          .eq('id', existingEmp.id);
        if (updErr) throw new Error(`Supabase demo employee update failed: ${updErr.message}`);
        userIds[emp.employeeId] = Number(existingEmp.id);
      } else {
        const insertedEmp = await sbInsert<{ id: number }>('users', {
          employee_id: emp.employeeId,
          name: emp.name,
          email: emp.email,
          password_hash: randomDemoHash(),
          role_id: roleId,
          department_id: deptId,
          investigation_domain: emp.domain,
          job_title: emp.jobTitle,
          unit_name: 'Digital Investigation Unit',
          is_simulated_online: emp.online,
          status: 'ACTIVE',
          is_demo: true,
          last_activity_at: hoursAgo(1),
          created_at: hoursAgo(48),
        });
        userIds[emp.employeeId] = Number(insertedEmp.id);
      }
    }

    const arjunId = userIds['EMP-DEMO-001'];
    const priyaId = userIds['EMP-DEMO-002'];
    const rahulId = userIds['EMP-DEMO-003'];
    const snehaId = userIds['EMP-DEMO-004'];
    const karthikId = userIds['EMP-DEMO-005'];
    const meeraId = userIds['EMP-DEMO-006'];

    const insertedCase = await sbInsert<{ id: number }>('cases', {
      case_number: DEMO_CASE_NUMBER,
      title: '[DEMO DATA] Riverside Warehouse Incident',
      description:
        '[DEMO DATA] Fictional property investigation at Fictional Riverside Industrial Estate Bay 3 involving forced service door entry, perimeter gate CCTV anomalies, keycard access overrides, and missing pallet inventory.',
      incident_category: 'Property Investigation',
      incident_date: '2026-11-22',
      incident_location: 'Fictional Riverside Industrial Estate',
      priority: 'HIGH',
      status: 'UNDER_INVESTIGATION',
      deadline: daysFromNow(7),
      created_by: arjunId,
      case_manager_id: snehaId,
      is_demo: true,
      created_at: hoursAgo(24),
      updated_at: hoursAgo(1),
    });
    const demoCaseId = Number(insertedCase.id);

    for (const emp of demoEmployees) {
      await sbInsertIgnore(
        'case_assignments',
        {
          case_id: demoCaseId,
          user_id: userIds[emp.employeeId],
          role_in_case: emp.roleInCase,
          assigned_by: snehaId,
          assigned_at: hoursAgo(23),
        },
        'case_id,user_id'
      );
    }

    const registerDemoEvidenceSb = async (params: {
      code: string;
      title: string;
      category: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT' | 'DIGITAL_LOG';
      description: string;
      collectedBy: number;
      location: string;
      custodian: number;
      status: 'COLLECTED' | 'REGISTERED' | 'UNDER_EXAMINATION' | 'EXAMINATION_COMPLETED';
      assetRelativePath?: string;
      bufferOverride?: Buffer;
      filename: string;
      mimeType: string;
      hoursOffset: number;
    }): Promise<number> => {
      const buf = loadAssetBuffer(params);
      const evRow = await sbInsert<{ id: number }>('evidence', {
        evidence_code: params.code,
        case_id: demoCaseId,
        title: params.title,
        category: params.category,
        description: params.description,
        collected_by: params.collectedBy,
        collection_location: params.location,
        collection_timestamp: hoursAgo(params.hoursOffset + 1),
        storage_location: 'Digital Investigation Unit · Encrypted Vault Node 01',
        current_custodian_id: params.custodian,
        status: params.status,
        preservation_hold: true,
        documentation_complete: true,
        is_demo: true,
        created_at: hoursAgo(params.hoursOffset),
      });
      const evId = Number(evRow.id);

      const saved = await savePrivateEvidenceBuffer(
        params.code,
        1,
        params.filename,
        buf,
        params.mimeType
      );
      await sbInsert('evidence_files', {
        evidence_id: evId,
        version: 1,
        original_filename: params.filename,
        stored_path: saved.storedPath,
        mime_type: params.mimeType,
        file_size: saved.fileSize,
        sha256_hash: saved.sha256Hash,
        metadata_json: {
          source: 'DEMO DATA Digital Investigation Unit Intake',
          originalFormat: params.mimeType,
          byteLength: saved.fileSize,
          isDemo: true,
        },
        uploaded_by: params.collectedBy,
        uploaded_at: hoursAgo(params.hoursOffset),
      });

      await sbInsert('chain_of_custody', {
        evidence_id: evId,
        actor_user_id: params.collectedBy,
        action_performed: 'DEMO_EVIDENCE_INTAKE_SEALED',
        previous_state: 'FIELD_COLLECTION',
        new_state: 'REGISTERED',
        reason: 'Fictional evidence intake sealed with SHA-256 hash',
        integrity_hash: saved.sha256Hash,
        verified: true,
        timestamp: hoursAgo(params.hoursOffset),
      });

      if (params.custodian !== params.collectedBy) {
        await sbInsert('chain_of_custody', {
          evidence_id: evId,
          actor_user_id: rahulId,
          action_performed: 'CUSTODY_ASSIGNED',
          previous_state: 'REGISTERED',
          new_state: params.status,
          reason: 'Assigned to Digital Investigation Unit custodian/analyst',
          integrity_hash: saved.sha256Hash,
          verified: true,
          timestamp: hoursAgo(params.hoursOffset - 0.5),
        });
      }
      return evId;
    };

    const ev1 = await registerDemoEvidenceSb({
      code: 'EVD-DEMO-001',
      title: '[DEMO DATA] Bay 3 Warehouse Entry Door Photograph',
      category: 'IMAGE',
      description:
        'High-resolution scene photograph of forced latch marks and concrete threshold residue at Fictional Riverside Industrial Estate Bay 3.',
      collectedBy: karthikId,
      location: 'Riverside Estate Bay 3 Exterior Door',
      custodian: rahulId,
      status: 'REGISTERED',
      assetRelativePath: GENERATED_ASSETS.warehouseBreakin,
      filename: 'bay3_entry_door_scene.jpg',
      mimeType: 'image/jpeg',
      hoursOffset: 18,
    });
    const ev2 = await registerDemoEvidenceSb({
      code: 'EVD-DEMO-002',
      title: '[DEMO DATA] Perimeter Gate CCTV Footage Clip',
      category: 'VIDEO',
      description:
        'Extracted MP4 CCTV clip showing perimeter roadway vehicle approach near Fictional Riverside Industrial Estate gate.',
      collectedBy: arjunId,
      location: 'Perimeter Gate Camera #02',
      custodian: priyaId,
      status: 'UNDER_EXAMINATION',
      assetRelativePath: GENERATED_ASSETS.riversideCctvMp4,
      filename: 'riverside_gate_cctv_clip.mp4',
      mimeType: 'video/mp4',
      hoursOffset: 16,
    });
    await registerDemoEvidenceSb({
      code: 'EVD-DEMO-003',
      title: '[DEMO DATA] Bay 3 Inventory Discrepancy Report',
      category: 'DOCUMENT',
      description:
        'Warehouse manager variance sheet detailing two missing high-value storage pallets after overnight intrusion.',
      collectedBy: snehaId,
      location: 'Riverside Estate Operations Desk',
      custodian: rahulId,
      status: 'REGISTERED',
      bufferOverride: buildInventoryDiscrepancyReport(),
      filename: 'bay3_inventory_discrepancy_report.txt',
      mimeType: 'text/plain',
      hoursOffset: 14,
    });
    const ev4 = await registerDemoEvidenceSb({
      code: 'EVD-DEMO-004',
      title: '[DEMO DATA] Keycard Access Log Export (CSV)',
      category: 'DIGITAL_LOG',
      description:
        'Electronic access controller export showing denied maintenance badge PIN and unbadged latch event at 01:42 UTC.',
      collectedBy: meeraId,
      location: 'Security Access Server Node B',
      custodian: meeraId,
      status: 'UNDER_EXAMINATION',
      bufferOverride: buildKeycardAccessCsv(),
      filename: 'riverside_badge_access_log.csv',
      mimeType: 'text/csv',
      hoursOffset: 12,
    });
    await registerDemoEvidenceSb({
      code: 'EVD-DEMO-005',
      title: '[DEMO DATA] Bay 3 Baseline Security Door Reference Photo',
      category: 'IMAGE',
      description:
        'Pre-incident daylight inspection photo of intact Bay 3 steel door assembly used for comparative damage analysis.',
      collectedBy: karthikId,
      location: 'Riverside Estate Bay 3 Exterior Door',
      custodian: rahulId,
      status: 'REGISTERED',
      assetRelativePath: GENERATED_ASSETS.warehouseComparison,
      filename: 'bay3_baseline_reference.jpg',
      mimeType: 'image/jpeg',
      hoursOffset: 10,
    });

    await sbInsert('analysis_requests', {
      evidence_id: ev2,
      case_id: demoCaseId,
      requested_by: arjunId,
      assigned_analyst_id: priyaId,
      analysis_type: 'VIDEO',
      priority: 'HIGH',
      instructions: 'Inspect vehicle approach window and timestamp consistency in CCTV clip.',
      status: 'PENDING',
      is_demo: true,
      is_simulated: false,
      created_at: hoursAgo(8),
    });

    await sbInsert('analysis_requests', {
      evidence_id: ev4,
      case_id: demoCaseId,
      requested_by: snehaId,
      assigned_analyst_id: meeraId,
      analysis_type: 'DOCUMENT',
      priority: 'HIGH',
      instructions: 'Correlate keycard CSV timestamps against Bay 3 forced door alarm.',
      status: 'IN_PROGRESS',
      is_demo: true,
      is_simulated: false,
      created_at: hoursAgo(7),
    });

    await sbInsert('tasks', {
      case_id: demoCaseId,
      title: '[DEMO DATA] Interview night-shift supervisor & verify perimeter logs',
      description:
        'Conduct follow-up interview with facility guard and document timeline between 01:15 and 02:00 UTC.',
      assigned_to: arjunId,
      assigned_by: snehaId,
      priority: 'HIGH',
      due_date: daysFromNow(2),
      status: 'IN_PROGRESS',
      completed_at: null,
      is_demo: true,
      is_simulated: false,
      created_at: hoursAgo(10),
    });
    await sbInsert('tasks', {
      case_id: demoCaseId,
      title: '[DEMO DATA] Document Bay 3 forced-entry scene & pry mark geometry',
      description:
        'Capture calibrated photographs of Bay 3 door strike damage and upload EVD-DEMO-001 & EVD-DEMO-005.',
      assigned_to: karthikId,
      assigned_by: snehaId,
      priority: 'HIGH',
      due_date: daysFromNow(1),
      status: 'COMPLETED',
      completed_at: hoursAgo(8),
      is_demo: true,
      is_simulated: false,
      created_at: hoursAgo(16),
    });
    await sbInsert('tasks', {
      case_id: demoCaseId,
      title: '[DEMO DATA] Seal & SHA-256 verify EVD-DEMO-001..005 in digital vault',
      description:
        'Verify cryptographic intake hashes and maintain unbroken custody chain across all Riverside items.',
      assigned_to: rahulId,
      assigned_by: snehaId,
      priority: 'MEDIUM',
      due_date: daysFromNow(2),
      status: 'COMPLETED',
      completed_at: hoursAgo(6),
      is_demo: true,
      is_simulated: false,
      created_at: hoursAgo(14),
    });
    await sbInsert('tasks', {
      case_id: demoCaseId,
      title: '[DEMO DATA] Examine Perimeter Gate CCTV clip (EVD-DEMO-002)',
      description:
        'Run forensic video inspection on EVD-DEMO-002 and document vehicle timing leads.',
      assigned_to: priyaId,
      assigned_by: snehaId,
      priority: 'HIGH',
      due_date: daysFromNow(2),
      status: 'IN_PROGRESS',
      completed_at: null,
      is_demo: true,
      is_simulated: false,
      created_at: hoursAgo(8),
    });
    const meeraTaskRow = await sbInsert<{ id: number }>('tasks', {
      case_id: demoCaseId,
      title: '[DEMO DATA] Correlate keycard CSV anomalies (EVD-DEMO-004)',
      description:
        'Cross-reference DIU-BADGE-UNASSGN denied attempt and 01:42:05 door force event for Case Manager sign-off.',
      assigned_to: meeraId,
      assigned_by: snehaId,
      priority: 'HIGH',
      due_date: daysFromNow(3),
      status: 'REVIEW',
      completed_at: null,
      is_demo: true,
      is_simulated: false,
      created_at: hoursAgo(9),
    });
    const meeraTaskId = Number(meeraTaskRow.id);

    await sbInsert('task_comments', {
      task_id: meeraTaskId,
      user_id: meeraId,
      author_name: 'Meera Nair',
      author_role: 'Digital Evidence Analyst',
      comment:
        'Completed correlation of badge export EVD-DEMO-004: unauthorized PIN attempt preceded latch override by 13 seconds. Submitted for Case Manager approval.',
      comment_type: 'SUBMISSION',
      is_simulated: false,
      created_at: hoursAgo(3),
    });

    await sbInsert('tasks', {
      case_id: demoCaseId,
      title: '[DEMO DATA] Review investigation readiness & compile preliminary report',
      description:
        'Review analyst submissions and approve final CASE-DEMO-2026-001 summary report.',
      assigned_to: snehaId,
      assigned_by: arjunId,
      priority: 'MEDIUM',
      due_date: daysFromNow(5),
      status: 'OPEN',
      completed_at: null,
      is_demo: true,
      is_simulated: false,
      created_at: hoursAgo(6),
    });

    await sbInsert('suspects_pois', {
      case_id: demoCaseId,
      full_name: '[DEMO DATA] Unverified Night Courier Driver',
      alias: 'Gate Exit 01:55 UTC',
      classification: 'PERSON_OF_INTEREST',
      physical_description: 'Fictional placeholder linked to badge DIU-BADGE-114 exit log',
      known_location: 'Fictional Riverside Industrial Estate South Gate',
      notes: 'Logged exiting 13 minutes after Bay 3 door contact event in synthetic CSV log.',
      status: 'ACTIVE_INQUIRY',
      created_by: arjunId,
      created_at: hoursAgo(9),
    });

    await sbInsert('investigation_notes', {
      case_id: demoCaseId,
      author_id: karthikId,
      note_type: 'OBSERVATION',
      content:
        '[DEMO DATA] Initial scene sweep confirmed fresh tool scrapes on Bay 3 deadbolt strike plate; preserved EVD-DEMO-001 and EVD-DEMO-005 for forensic comparison.',
      is_crime_scene: true,
      location_tag: 'Bay 3 Service Shutter',
      is_demo: true,
      is_simulated: false,
      created_at: hoursAgo(15),
    });

    await sbInsert('investigation_timeline', {
      case_id: demoCaseId,
      event_time: '2026-11-22T01:42:05Z',
      title: '[DEMO DATA] Bay 3 Forced Latch Event',
      description: 'Keycard controller recorded denied override PIN followed by forced door contact.',
      event_type: 'INCIDENT_EVENT',
      actor_id: meeraId,
      evidence_id: ev4,
      is_demo: true,
      is_simulated: false,
      created_at: hoursAgo(11),
    });

    await sbInsert('investigation_timeline', {
      case_id: demoCaseId,
      event_time: '2026-11-22T06:30:00Z',
      title: '[DEMO DATA] Vault SHA-256 Sealing Completed',
      description: 'Evidence Manager Rahul Menon verified intake checksums for EVD-DEMO-001..005.',
      event_type: 'EVIDENCE_INTAKE',
      actor_id: rahulId,
      evidence_id: ev1,
      is_demo: true,
      is_simulated: false,
      created_at: hoursAgo(9),
    });

    const { data: existingEnv } = await sb
      .from('demo_environments')
      .select('id')
      .eq('code', DEMO_ENV_CODE)
      .maybeSingle();
    if (existingEnv) {
      await sb
        .from('demo_environments')
        .update({
          status: 'IDLE',
          current_step: 0,
          active_case_id: demoCaseId,
          started_at: null,
          updated_at: now.toISOString(),
        })
        .eq('code', DEMO_ENV_CODE);
    } else {
      await sbInsert('demo_environments', {
        code: DEMO_ENV_CODE,
        name: 'Digital Investigation Unit — Riverside Simulation',
        status: 'IDLE',
        speed_multiplier: 1.0,
        current_step: 0,
        total_steps: 9,
        active_case_id: demoCaseId,
        started_at: null,
        updated_at: now.toISOString(),
      });
    }

    await sbInsert('activity_feed', {
      user_id: karthikId,
      employee_id: 'EMP-DEMO-005',
      employee_name: 'Karthik Raj',
      employee_role: 'Crime Scene Analyst',
      department_name: 'Crime Scene Documentation',
      action: 'SCENE_DOCUMENTATION_SEALED',
      details: '[DEMO DATA] Captured Bay 3 door entry & baseline photographs (EVD-DEMO-001, EVD-DEMO-005).',
      case_id: demoCaseId,
      case_number: DEMO_CASE_NUMBER,
      entity_type: 'EVIDENCE',
      entity_id: 'EVD-DEMO-001',
      status: 'COMPLETED',
      is_demo: true,
      is_simulated: false,
      created_at: hoursAgo(8),
    });
    await sbInsert('activity_feed', {
      user_id: rahulId,
      employee_id: 'EMP-DEMO-003',
      employee_name: 'Rahul Menon',
      employee_role: 'Evidence Manager',
      department_name: 'Evidence Management',
      action: 'VAULT_CHECKSUM_VERIFIED',
      details: '[DEMO DATA] Sealed 5 Riverside Warehouse evidence items with SHA-256 custody hashes.',
      case_id: demoCaseId,
      case_number: DEMO_CASE_NUMBER,
      entity_type: 'EVIDENCE',
      entity_id: 'EVD-DEMO-001..005',
      status: 'COMPLETED',
      is_demo: true,
      is_simulated: false,
      created_at: hoursAgo(6),
    });
    await sbInsert('activity_feed', {
      user_id: meeraId,
      employee_id: 'EMP-DEMO-006',
      employee_name: 'Meera Nair',
      employee_role: 'Digital Evidence Analyst',
      department_name: 'Digital Forensics Department',
      action: 'TASK_SUBMITTED_FOR_REVIEW',
      details: '[DEMO DATA] Submitted keycard CSV correlation findings for Case Manager approval.',
      case_id: demoCaseId,
      case_number: DEMO_CASE_NUMBER,
      entity_type: 'TASK',
      entity_id: String(meeraTaskId),
      status: 'UNDER_REVIEW',
      is_demo: true,
      is_simulated: false,
      created_at: hoursAgo(3),
    });

    if (initiatorUserId > 0) {
      await sbInsert('notifications', {
        user_id: initiatorUserId,
        title: 'Digital Investigation Unit Provisioned',
        message:
          '[DEMO DATA] 6 demo employees, CASE-DEMO-2026-001 (Riverside Warehouse Incident), and 5 evidence items are ready.',
        category: 'SYSTEM',
        related_case_id: demoCaseId,
        related_evidence_id: ev1,
        is_read: false,
        created_at: now.toISOString(),
      });
    }
    await sbInsert('notifications', {
      user_id: priyaId,
      title: 'Forensic Video Analysis Assigned',
      message: '[DEMO DATA] Assigned CCTV clip EVD-DEMO-002 examination on CASE-DEMO-2026-001.',
      category: 'ANALYSIS_REQUEST',
      related_case_id: demoCaseId,
      related_evidence_id: ev2,
      is_read: false,
      created_at: hoursAgo(2),
    });

    await sbUpsert(
      'agency_settings',
      { key: 'demo_mode_enabled', value: 'true', updated_at: now.toISOString() },
      'key'
    );

    await recordAuditLog({
      action: 'DEMO_WORKSPACE_SEEDED',
      entityType: 'SYSTEM',
      entityId: DEMO_CASE_NUMBER,
      details:
        'Provisioned Digital Investigation Unit (6 demo employees), CASE-DEMO-2026-001, 5 evidence items, and initial tasks.',
    });

    return {
      seeded: true,
      message:
        'Digital Investigation Unit (6 employees), CASE-DEMO-2026-001, and 5 evidence records provisioned.',
      demoCaseId,
    };
  }

  // SQLite branch (only when Supabase is NOT configured)
  const existingDemoCase = db
    .prepare(`SELECT id FROM cases WHERE case_number = ? AND is_demo = 1`)
    .get(DEMO_CASE_NUMBER) as { id: number } | undefined;

  if (existingDemoCase) {
    db.prepare(`UPDATE agency_settings SET value = 'true', updated_at = ? WHERE key = 'demo_mode_enabled'`).run(
      now.toISOString()
    );
    return {
      seeded: false,
      message: 'Digital Investigation Unit demo workspace is already provisioned.',
      demoCaseId: existingDemoCase.id,
    };
  }

  const userIds: Record<string, number> = {};
  const insertUser = db.prepare(
    `INSERT INTO users (
       employee_id, name, email, password_hash, role_id, department_id,
       investigation_domain, job_title, unit_name, is_simulated_online,
       status, is_demo, last_activity_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Digital Investigation Unit', ?, 'ACTIVE', 1, ?, ?)
     ON CONFLICT(email) DO UPDATE SET
       name = excluded.name,
       role_id = excluded.role_id,
       department_id = excluded.department_id,
       job_title = excluded.job_title,
       unit_name = excluded.unit_name,
       is_simulated_online = excluded.is_simulated_online,
       status = 'ACTIVE',
       is_demo = 1`
  );

  for (const emp of demoEmployees) {
    insertUser.run(
      emp.employeeId,
      emp.name,
      emp.email,
      randomDemoHash(),
      await getRoleId(emp.role),
      await getDeptId(emp.dept),
      emp.domain,
      emp.jobTitle,
      emp.online ? 1 : 0,
      hoursAgo(1),
      hoursAgo(48)
    );
    const row = db.prepare(`SELECT id FROM users WHERE email = ?`).get(emp.email) as { id: number };
    userIds[emp.employeeId] = row.id;
  }

  const arjunId = userIds['EMP-DEMO-001'];
  const priyaId = userIds['EMP-DEMO-002'];
  const rahulId = userIds['EMP-DEMO-003'];
  const snehaId = userIds['EMP-DEMO-004'];
  const karthikId = userIds['EMP-DEMO-005'];
  const meeraId = userIds['EMP-DEMO-006'];

  const demoCaseId = db
    .prepare(
      `INSERT INTO cases (
        case_number, title, description, incident_category, incident_date, incident_location,
        priority, status, deadline, created_by, case_manager_id, is_demo, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'HIGH', 'UNDER_INVESTIGATION', ?, ?, ?, 1, ?, ?)`
    )
    .run(
      DEMO_CASE_NUMBER,
      '[DEMO DATA] Riverside Warehouse Incident',
      '[DEMO DATA] Fictional property investigation at Fictional Riverside Industrial Estate Bay 3 involving forced service door entry, perimeter gate CCTV anomalies, keycard access overrides, and missing pallet inventory.',
      'Property Investigation',
      '2026-11-22',
      'Fictional Riverside Industrial Estate',
      daysFromNow(7),
      arjunId,
      snehaId,
      hoursAgo(24),
      hoursAgo(1)
    ).lastInsertRowid as number;

  const assignStmt = db.prepare(
    `INSERT OR IGNORE INTO case_assignments (case_id, user_id, role_in_case, assigned_by, assigned_at)
     VALUES (?, ?, ?, ?, ?)`
  );
  for (const emp of demoEmployees) {
    assignStmt.run(demoCaseId, userIds[emp.employeeId], emp.roleInCase, snehaId, hoursAgo(23));
  }

  const registerDemoEvidence = async (params: {
    code: string;
    title: string;
    category: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'DOCUMENT' | 'DIGITAL_LOG';
    description: string;
    collectedBy: number;
    location: string;
    custodian: number;
    status: 'COLLECTED' | 'REGISTERED' | 'UNDER_EXAMINATION' | 'EXAMINATION_COMPLETED';
    assetRelativePath?: string;
    bufferOverride?: Buffer;
    filename: string;
    mimeType: string;
    hoursOffset: number;
  }): Promise<number> => {
    const buf = loadAssetBuffer(params);
    const evId = db
      .prepare(
        `INSERT INTO evidence (
          evidence_code, case_id, title, category, description, collected_by,
          collection_location, collection_timestamp, storage_location, current_custodian_id,
          status, preservation_hold, documentation_complete, is_demo, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1, ?)`
      )
      .run(
        params.code,
        demoCaseId,
        params.title,
        params.category,
        params.description,
        params.collectedBy,
        params.location,
        hoursAgo(params.hoursOffset + 1),
        'Digital Investigation Unit · Encrypted Vault Node 01',
        params.custodian,
        params.status,
        hoursAgo(params.hoursOffset)
      ).lastInsertRowid as number;

    const saved = await savePrivateEvidenceBuffer(
      params.code,
      1,
      params.filename,
      buf,
      params.mimeType
    );
    const metadata = JSON.stringify({
      source: 'DEMO DATA Digital Investigation Unit Intake',
      originalFormat: params.mimeType,
      byteLength: saved.fileSize,
      isDemo: true,
    });

    db.prepare(
      `INSERT INTO evidence_files (evidence_id, version, original_filename, stored_path, mime_type, file_size, sha256_hash, metadata_json, uploaded_by, uploaded_at)
       VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      evId,
      params.filename,
      saved.storedPath,
      params.mimeType,
      saved.fileSize,
      saved.sha256Hash,
      metadata,
      params.collectedBy,
      hoursAgo(params.hoursOffset)
    );

    db.prepare(
      `INSERT INTO chain_of_custody (evidence_id, actor_user_id, action_performed, previous_state, new_state, reason, integrity_hash, verified, timestamp)
       VALUES (?, ?, 'DEMO_EVIDENCE_INTAKE_SEALED', 'FIELD_COLLECTION', 'REGISTERED', 'Fictional evidence intake sealed with SHA-256 hash', ?, 1, ?)`
    ).run(evId, params.collectedBy, saved.sha256Hash, hoursAgo(params.hoursOffset));

    if (params.custodian !== params.collectedBy) {
      db.prepare(
        `INSERT INTO chain_of_custody (evidence_id, actor_user_id, action_performed, previous_state, new_state, reason, integrity_hash, verified, timestamp)
         VALUES (?, ?, 'CUSTODY_ASSIGNED', 'REGISTERED', ?, 'Assigned to Digital Investigation Unit custodian/analyst', ?, 1, ?)`
      ).run(evId, rahulId, params.status, saved.sha256Hash, hoursAgo(params.hoursOffset - 0.5));
    }

    return evId;
  };

  const ev1 = await registerDemoEvidence({
    code: 'EVD-DEMO-001',
    title: '[DEMO DATA] Bay 3 Warehouse Entry Door Photograph',
    category: 'IMAGE',
    description:
      'High-resolution scene photograph of forced latch marks and concrete threshold residue at Fictional Riverside Industrial Estate Bay 3.',
    collectedBy: karthikId,
    location: 'Riverside Estate Bay 3 Exterior Door',
    custodian: rahulId,
    status: 'REGISTERED',
    assetRelativePath: GENERATED_ASSETS.warehouseBreakin,
    filename: 'bay3_entry_door_scene.jpg',
    mimeType: 'image/jpeg',
    hoursOffset: 18,
  });

  const ev2 = await registerDemoEvidence({
    code: 'EVD-DEMO-002',
    title: '[DEMO DATA] Perimeter Gate CCTV Footage Clip',
    category: 'VIDEO',
    description:
      'Extracted MP4 CCTV clip showing perimeter roadway vehicle approach near Fictional Riverside Industrial Estate gate.',
    collectedBy: arjunId,
    location: 'Perimeter Gate Camera #02',
    custodian: priyaId,
    status: 'UNDER_EXAMINATION',
    assetRelativePath: GENERATED_ASSETS.riversideCctvMp4,
    filename: 'riverside_gate_cctv_clip.mp4',
    mimeType: 'video/mp4',
    hoursOffset: 16,
  });

  await registerDemoEvidence({
    code: 'EVD-DEMO-003',
    title: '[DEMO DATA] Bay 3 Inventory Discrepancy Report',
    category: 'DOCUMENT',
    description:
      'Warehouse manager variance sheet detailing two missing high-value storage pallets after overnight intrusion.',
    collectedBy: snehaId,
    location: 'Riverside Estate Operations Desk',
    custodian: rahulId,
    status: 'REGISTERED',
    bufferOverride: buildInventoryDiscrepancyReport(),
    filename: 'bay3_inventory_discrepancy_report.txt',
    mimeType: 'text/plain',
    hoursOffset: 14,
  });

  const ev4 = await registerDemoEvidence({
    code: 'EVD-DEMO-004',
    title: '[DEMO DATA] Keycard Access Log Export (CSV)',
    category: 'DIGITAL_LOG',
    description:
      'Electronic access controller export showing denied maintenance badge PIN and unbadged latch event at 01:42 UTC.',
    collectedBy: meeraId,
    location: 'Security Access Server Node B',
    custodian: meeraId,
    status: 'UNDER_EXAMINATION',
    bufferOverride: buildKeycardAccessCsv(),
    filename: 'riverside_badge_access_log.csv',
    mimeType: 'text/csv',
    hoursOffset: 12,
  });

  await registerDemoEvidence({
    code: 'EVD-DEMO-005',
    title: '[DEMO DATA] Bay 3 Baseline Security Door Reference Photo',
    category: 'IMAGE',
    description:
      'Pre-incident daylight inspection photo of intact Bay 3 steel door assembly used for comparative damage analysis.',
    collectedBy: karthikId,
    location: 'Riverside Estate Bay 3 Exterior Door',
    custodian: rahulId,
    status: 'REGISTERED',
    assetRelativePath: GENERATED_ASSETS.warehouseComparison,
    filename: 'bay3_baseline_reference.jpg',
    mimeType: 'image/jpeg',
    hoursOffset: 10,
  });

  db.prepare(
    `INSERT INTO analysis_requests (evidence_id, case_id, requested_by, assigned_analyst_id, analysis_type, priority, instructions, status, is_demo, created_at)
     VALUES (?, ?, ?, ?, 'VIDEO', 'HIGH', 'Inspect vehicle approach window and timestamp consistency in CCTV clip.', 'PENDING', 1, ?)`
  ).run(ev2, demoCaseId, arjunId, priyaId, hoursAgo(8));

  db.prepare(
    `INSERT INTO analysis_requests (evidence_id, case_id, requested_by, assigned_analyst_id, analysis_type, priority, instructions, status, is_demo, created_at)
     VALUES (?, ?, ?, ?, 'DOCUMENT', 'HIGH', 'Correlate keycard CSV timestamps against Bay 3 forced door alarm.', 'IN_PROGRESS', 1, ?)`
  ).run(ev4, demoCaseId, snehaId, meeraId, hoursAgo(7));

  const insertTask = db.prepare(
    `INSERT INTO tasks (case_id, title, description, assigned_to, assigned_by, priority, due_date, status, completed_at, is_demo, is_simulated, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?)`
  );

  insertTask.run(
    demoCaseId,
    '[DEMO DATA] Interview night-shift supervisor & verify perimeter logs',
    'Conduct follow-up interview with facility guard and document timeline between 01:15 and 02:00 UTC.',
    arjunId,
    snehaId,
    'HIGH',
    daysFromNow(2),
    'IN_PROGRESS',
    null,
    hoursAgo(10)
  );
  insertTask.run(
    demoCaseId,
    '[DEMO DATA] Document Bay 3 forced-entry scene & pry mark geometry',
    'Capture calibrated photographs of Bay 3 door strike damage and upload EVD-DEMO-001 & EVD-DEMO-005.',
    karthikId,
    snehaId,
    'HIGH',
    daysFromNow(1),
    'COMPLETED',
    hoursAgo(8),
    hoursAgo(16)
  );
  insertTask.run(
    demoCaseId,
    '[DEMO DATA] Seal & SHA-256 verify EVD-DEMO-001..005 in digital vault',
    'Verify cryptographic intake hashes and maintain unbroken custody chain across all Riverside items.',
    rahulId,
    snehaId,
    'MEDIUM',
    daysFromNow(2),
    'COMPLETED',
    hoursAgo(6),
    hoursAgo(14)
  );
  insertTask.run(
    demoCaseId,
    '[DEMO DATA] Examine Perimeter Gate CCTV clip (EVD-DEMO-002)',
    'Run forensic video inspection on EVD-DEMO-002 and document vehicle timing leads.',
    priyaId,
    snehaId,
    'HIGH',
    daysFromNow(2),
    'IN_PROGRESS',
    null,
    hoursAgo(8)
  );

  const meeraTaskId = Number(
    insertTask.run(
      demoCaseId,
      '[DEMO DATA] Correlate keycard CSV anomalies (EVD-DEMO-004)',
      'Cross-reference DIU-BADGE-UNASSGN denied attempt and 01:42:05 door force event for Case Manager sign-off.',
      meeraId,
      snehaId,
      'HIGH',
      daysFromNow(3),
      'REVIEW',
      null,
      hoursAgo(9)
    ).lastInsertRowid
  );

  db.prepare(
    `INSERT INTO task_comments (task_id, user_id, author_name, author_role, comment, comment_type, is_simulated, created_at)
     VALUES (?, ?, 'Meera Nair', 'Digital Evidence Analyst', ?, 'SUBMISSION', 0, ?)`
  ).run(
    meeraTaskId,
    meeraId,
    'Completed correlation of badge export EVD-DEMO-004: unauthorized PIN attempt preceded latch override by 13 seconds. Submitted for Case Manager approval.',
    hoursAgo(3)
  );

  insertTask.run(
    demoCaseId,
    '[DEMO DATA] Review investigation readiness & compile preliminary report',
    'Review analyst submissions and approve final CASE-DEMO-2026-001 summary report.',
    snehaId,
    arjunId,
    'MEDIUM',
    daysFromNow(5),
    'OPEN',
    null,
    hoursAgo(6)
  );

  db.prepare(
    `INSERT INTO suspects_pois (case_id, full_name, alias, classification, physical_description, known_location, notes, status, created_by, created_at)
     VALUES (?, ?, ?, 'PERSON_OF_INTEREST', ?, ?, ?, 'ACTIVE_INQUIRY', ?, ?)`
  ).run(
    demoCaseId,
    '[DEMO DATA] Unverified Night Courier Driver',
    'Gate Exit 01:55 UTC',
    'Fictional placeholder linked to badge DIU-BADGE-114 exit log',
    'Fictional Riverside Industrial Estate South Gate',
    'Logged exiting 13 minutes after Bay 3 door contact event in synthetic CSV log.',
    arjunId,
    hoursAgo(9)
  );

  db.prepare(
    `INSERT INTO investigation_notes (case_id, author_id, note_type, content, is_crime_scene, location_tag, is_demo, is_simulated, created_at)
     VALUES (?, ?, 'OBSERVATION', ?, 1, 'Bay 3 Service Shutter', 1, 0, ?)`
  ).run(
    demoCaseId,
    karthikId,
    '[DEMO DATA] Initial scene sweep confirmed fresh tool scrapes on Bay 3 deadbolt strike plate; preserved EVD-DEMO-001 and EVD-DEMO-005 for forensic comparison.',
    hoursAgo(15)
  );

  db.prepare(
    `INSERT INTO investigation_timeline (case_id, event_time, title, description, event_type, actor_id, evidence_id, is_demo, is_simulated, created_at)
     VALUES (?, '2026-11-22T01:42:05Z', ?, ?, 'INCIDENT_EVENT', ?, ?, 1, 0, ?)`
  ).run(
    demoCaseId,
    '[DEMO DATA] Bay 3 Forced Latch Event',
    'Keycard controller recorded denied override PIN followed by forced door contact.',
    meeraId,
    ev4,
    hoursAgo(11)
  );

  db.prepare(
    `INSERT INTO investigation_timeline (case_id, event_time, title, description, event_type, actor_id, evidence_id, is_demo, is_simulated, created_at)
     VALUES (?, '2026-11-22T06:30:00Z', ?, ?, 'EVIDENCE_INTAKE', ?, ?, 1, 0, ?)`
  ).run(
    demoCaseId,
    '[DEMO DATA] Vault SHA-256 Sealing Completed',
    'Evidence Manager Rahul Menon verified intake checksums for EVD-DEMO-001..005.',
    rahulId,
    ev1,
    hoursAgo(9)
  );

  db.prepare(
    `INSERT INTO demo_environments (code, name, status, speed_multiplier, current_step, total_steps, active_case_id, started_at, updated_at)
     VALUES (?, 'Digital Investigation Unit — Riverside Simulation', 'IDLE', 1.0, 0, 9, ?, NULL, ?)
     ON CONFLICT(code) DO UPDATE SET
       status = 'IDLE',
       current_step = 0,
       active_case_id = excluded.active_case_id,
       started_at = NULL,
       updated_at = excluded.updated_at`
  ).run(DEMO_ENV_CODE, demoCaseId, now.toISOString());

  const insertActivity = db.prepare(
    `INSERT INTO activity_feed (
      user_id, employee_id, employee_name, employee_role, department_name,
      action, details, case_id, case_number, entity_type, entity_id,
      status, is_demo, is_simulated, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?)`
  );

  insertActivity.run(
    karthikId,
    'EMP-DEMO-005',
    'Karthik Raj',
    'Crime Scene Analyst',
    'Crime Scene Documentation',
    'SCENE_DOCUMENTATION_SEALED',
    '[DEMO DATA] Captured Bay 3 door entry & baseline photographs (EVD-DEMO-001, EVD-DEMO-005).',
    demoCaseId,
    DEMO_CASE_NUMBER,
    'EVIDENCE',
    'EVD-DEMO-001',
    'COMPLETED',
    hoursAgo(8)
  );
  insertActivity.run(
    rahulId,
    'EMP-DEMO-003',
    'Rahul Menon',
    'Evidence Manager',
    'Evidence Management',
    'VAULT_CHECKSUM_VERIFIED',
    '[DEMO DATA] Sealed 5 Riverside Warehouse evidence items with SHA-256 custody hashes.',
    demoCaseId,
    DEMO_CASE_NUMBER,
    'EVIDENCE',
    'EVD-DEMO-001..005',
    'COMPLETED',
    hoursAgo(6)
  );
  insertActivity.run(
    meeraId,
    'EMP-DEMO-006',
    'Meera Nair',
    'Digital Evidence Analyst',
    'Digital Forensics Department',
    'TASK_SUBMITTED_FOR_REVIEW',
    '[DEMO DATA] Submitted keycard CSV correlation findings for Case Manager approval.',
    demoCaseId,
    DEMO_CASE_NUMBER,
    'TASK',
    String(meeraTaskId),
    'UNDER_REVIEW',
    hoursAgo(3)
  );

  const insertNotif = db.prepare(
    `INSERT INTO notifications (user_id, title, message, category, related_case_id, related_evidence_id, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
  );
  insertNotif.run(
    initiatorUserId,
    'Digital Investigation Unit Provisioned',
    '[DEMO DATA] 6 demo employees, CASE-DEMO-2026-001 (Riverside Warehouse Incident), and 5 evidence items are ready.',
    'SYSTEM',
    demoCaseId,
    ev1,
    now.toISOString()
  );
  insertNotif.run(
    priyaId,
    'Forensic Video Analysis Assigned',
    '[DEMO DATA] Assigned CCTV clip EVD-DEMO-002 examination on CASE-DEMO-2026-001.',
    'ANALYSIS_REQUEST',
    demoCaseId,
    ev2,
    hoursAgo(2)
  );

  db.prepare(`UPDATE agency_settings SET value = 'true', updated_at = ? WHERE key = 'demo_mode_enabled'`).run(
    now.toISOString()
  );

  await recordAuditLog({
    action: 'DEMO_WORKSPACE_SEEDED',
    entityType: 'SYSTEM',
    entityId: DEMO_CASE_NUMBER,
    details:
      'Provisioned Digital Investigation Unit (6 demo employees), CASE-DEMO-2026-001, 5 evidence items, and initial tasks.',
  });

  return {
    seeded: true,
    message:
      'Digital Investigation Unit (6 employees), CASE-DEMO-2026-001, and 5 evidence records provisioned.',
    demoCaseId,
  };
}

export async function resetDemoWorkspace(initiatorUserId: number): Promise<{
  reset: boolean;
  message: string;
  demoCaseId: number;
}> {
  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();

    const { data: demoUsersData } = await sb.from('users').select('id').eq('is_demo', true);
    const demoUserIds = (demoUsersData || []).map((r) => Number(r.id));

    const { data: demoCasesData } = await sb.from('cases').select('id').eq('is_demo', true);
    const demoCaseIds = (demoCasesData || []).map((r) => Number(r.id));

    const { data: demoEvidenceDirect } = await sb
      .from('evidence')
      .select('id, case_id')
      .eq('is_demo', true);
    const evIdSet = new Set<number>((demoEvidenceDirect || []).map((r) => Number(r.id)));
    if (demoCaseIds.length > 0) {
      const { data: demoEvByCase } = await sb
        .from('evidence')
        .select('id')
        .in('case_id', demoCaseIds);
      for (const r of demoEvByCase || []) evIdSet.add(Number(r.id));
    }
    const demoEvidenceIds = Array.from(evIdSet);

    if (demoEvidenceIds.length > 0) {
      const { data: demoFiles } = await sb
        .from('evidence_files')
        .select('stored_path')
        .in('evidence_id', demoEvidenceIds);
      for (const f of demoFiles || []) {
        await deletePrivateEvidenceFile(String(f.stored_path));
      }
    }

    // Delete simulated / demo activity, demo_environments, tasks, etc.
    await sb.from('activity_feed').delete().eq('is_demo', true);
    await sb.from('activity_feed').delete().eq('is_simulated', true);
    if (demoCaseIds.length > 0) {
      await sb.from('activity_feed').delete().in('case_id', demoCaseIds);
    }

    await sb.from('demo_environments').delete().eq('code', DEMO_ENV_CODE);

    // Collect demo task IDs before deleting tasks
    const demoTaskIdSet = new Set<number>();
    const { data: demoTasksDirect } = await sb
      .from('tasks')
      .select('id')
      .or('is_demo.eq.true,is_simulated.eq.true');
    for (const r of demoTasksDirect || []) demoTaskIdSet.add(Number(r.id));
    if (demoCaseIds.length > 0) {
      const { data: demoTasksByCase } = await sb
        .from('tasks')
        .select('id')
        .in('case_id', demoCaseIds);
      for (const r of demoTasksByCase || []) demoTaskIdSet.add(Number(r.id));
    }
    const demoTaskIds = Array.from(demoTaskIdSet);
    if (demoTaskIds.length > 0) {
      await sb.from('task_comments').delete().in('task_id', demoTaskIds);
      await sb.from('tasks').delete().in('id', demoTaskIds);
    }

    await sb.from('reports').delete().or('is_demo.eq.true,is_simulated.eq.true');
    await sb.from('analysis_results').delete().or('is_demo.eq.true,is_simulated.eq.true');
    await sb.from('analysis_requests').delete().or('is_demo.eq.true,is_simulated.eq.true');
    await sb.from('investigation_timeline').delete().or('is_demo.eq.true,is_simulated.eq.true');
    await sb.from('investigation_notes').delete().or('is_demo.eq.true,is_simulated.eq.true');

    if (demoCaseIds.length > 0) {
      await sb.from('reports').delete().in('case_id', demoCaseIds);
      await sb.from('analysis_results').delete().in('case_id', demoCaseIds);
      await sb.from('analysis_requests').delete().in('case_id', demoCaseIds);
      await sb.from('investigation_timeline').delete().in('case_id', demoCaseIds);
      await sb.from('investigation_notes').delete().in('case_id', demoCaseIds);
      await sb.from('suspects_pois').delete().in('case_id', demoCaseIds);
      await sb.from('case_assignments').delete().in('case_id', demoCaseIds);
    }

    if (demoEvidenceIds.length > 0) {
      await sb.from('evidence_transfers').delete().in('evidence_id', demoEvidenceIds);
      await sb.from('chain_of_custody').delete().in('evidence_id', demoEvidenceIds);
      await sb.from('evidence_files').delete().in('evidence_id', demoEvidenceIds);
      await sb.from('evidence').delete().in('id', demoEvidenceIds);
    }

    if (demoCaseIds.length > 0) {
      await sb.from('cases').delete().in('id', demoCaseIds);
    }

    if (demoUserIds.length > 0) {
      await sb.from('audit_logs').update({ user_id: null }).in('user_id', demoUserIds);
      await sb
        .from('cases')
        .update({ created_by: initiatorUserId })
        .in('created_by', demoUserIds);
      await sb
        .from('cases')
        .update({ case_manager_id: null })
        .in('case_manager_id', demoUserIds);
      await sb.from('password_resets').delete().in('user_id', demoUserIds);
      await sb.from('sessions').delete().in('user_id', demoUserIds);
      await sb.from('notifications').delete().in('user_id', demoUserIds);
      await sb.from('users').delete().in('id', demoUserIds);
    }

    const seeded = await seedDemoWorkspace(initiatorUserId);

    await recordAuditLog({
      action: 'DEMO_WORKSPACE_RESET',
      entityType: 'SYSTEM',
      entityId: DEMO_CASE_NUMBER,
      details:
        'Reset isolated DEMO DATA workspace and restored initial CASE-DEMO-2026-001 baseline; production records untouched.',
    });

    return {
      reset: true,
      message: 'Demo testing environment reset to baseline (real agency data untouched).',
      demoCaseId: seeded.demoCaseId,
    };
  }

  // SQLite branch
  const demoFiles = db
    .prepare(
      `SELECT ef.stored_path
       FROM evidence_files ef
       JOIN evidence e ON ef.evidence_id = e.id
       WHERE e.is_demo = 1`
    )
    .all() as Array<{ stored_path: string }>;

  for (const f of demoFiles) {
    await deletePrivateEvidenceFile(f.stored_path);
  }

  db.transaction(() => {
    const demoUserIdsSql = `SELECT id FROM users WHERE is_demo = 1`;
    const demoCaseIdsSql = `SELECT id FROM cases WHERE is_demo = 1`;
    const demoEvidenceIdsSql = `SELECT id FROM evidence WHERE is_demo = 1 OR case_id IN (${demoCaseIdsSql})`;

    db.prepare(`DELETE FROM activity_feed WHERE is_demo = 1 OR is_simulated = 1 OR case_id IN (${demoCaseIdsSql})`).run();
    db.prepare(`DELETE FROM demo_environments WHERE code = ?`).run(DEMO_ENV_CODE);
    db.prepare(
      `DELETE FROM task_comments WHERE task_id IN (SELECT id FROM tasks WHERE is_demo = 1 OR is_simulated = 1 OR case_id IN (${demoCaseIdsSql}))`
    ).run();
    db.prepare(`DELETE FROM reports WHERE is_demo = 1 OR is_simulated = 1 OR case_id IN (${demoCaseIdsSql})`).run();
    db.prepare(`DELETE FROM analysis_results WHERE is_demo = 1 OR is_simulated = 1 OR case_id IN (${demoCaseIdsSql})`).run();
    db.prepare(`DELETE FROM analysis_requests WHERE is_demo = 1 OR is_simulated = 1 OR case_id IN (${demoCaseIdsSql})`).run();
    db.prepare(`DELETE FROM tasks WHERE is_demo = 1 OR is_simulated = 1 OR case_id IN (${demoCaseIdsSql})`).run();
    db.prepare(`DELETE FROM investigation_timeline WHERE is_demo = 1 OR is_simulated = 1 OR case_id IN (${demoCaseIdsSql})`).run();
    db.prepare(`DELETE FROM investigation_notes WHERE is_demo = 1 OR is_simulated = 1 OR case_id IN (${demoCaseIdsSql})`).run();
    db.prepare(`DELETE FROM suspects_pois WHERE case_id IN (${demoCaseIdsSql})`).run();
    db.prepare(`DELETE FROM evidence_transfers WHERE evidence_id IN (${demoEvidenceIdsSql})`).run();
    db.prepare(`DELETE FROM chain_of_custody WHERE evidence_id IN (${demoEvidenceIdsSql})`).run();
    db.prepare(`DELETE FROM evidence_files WHERE evidence_id IN (${demoEvidenceIdsSql})`).run();
    db.prepare(`DELETE FROM evidence WHERE is_demo = 1 OR case_id IN (${demoCaseIdsSql})`).run();
    db.prepare(`DELETE FROM cases WHERE is_demo = 1`).run();

    db.prepare(`UPDATE audit_logs SET user_id = NULL WHERE user_id IN (${demoUserIdsSql})`).run();
    db.prepare(`UPDATE cases SET created_by = ? WHERE created_by IN (${demoUserIdsSql})`).run(initiatorUserId);
    db.prepare(`UPDATE cases SET case_manager_id = NULL WHERE case_manager_id IN (${demoUserIdsSql})`).run();

    db.prepare(`DELETE FROM password_resets WHERE user_id IN (${demoUserIdsSql})`).run();
    db.prepare(`DELETE FROM sessions WHERE user_id IN (${demoUserIdsSql})`).run();
    db.prepare(`DELETE FROM notifications WHERE user_id IN (${demoUserIdsSql})`).run();
    db.prepare(`DELETE FROM users WHERE is_demo = 1`).run();
  })();

  const seeded = await seedDemoWorkspace(initiatorUserId);

  await recordAuditLog({
    action: 'DEMO_WORKSPACE_RESET',
    entityType: 'SYSTEM',
    entityId: DEMO_CASE_NUMBER,
    details:
      'Reset isolated DEMO DATA workspace and restored initial CASE-DEMO-2026-001 baseline; production records untouched.',
  });

  return {
    reset: true,
    message: 'Demo testing environment reset to baseline (real agency data untouched).',
    demoCaseId: seeded.demoCaseId,
  };
}

function resolveKnownDemoBuffer(file: {
  stored_path: string;
  original_filename: string;
  evidence_code: string | null;
}): Buffer | null {
  const code = file.evidence_code || '';
  const fn = file.original_filename || '';
  const sp = file.stored_path || '';

  if (code === 'EVD-DEMO-001' || sp.includes('bay3_entry_door_scene') || fn.includes('bay3_entry_door')) {
    const assetPath = path.resolve(process.cwd(), GENERATED_ASSETS.warehouseBreakin);
    if (fs.existsSync(assetPath)) return fs.readFileSync(assetPath);
  } else if (code === 'EVD-DEMO-002' || sp.includes('riverside_gate_cctv') || fn.includes('cctv')) {
    const assetPath = path.resolve(process.cwd(), GENERATED_ASSETS.riversideCctvMp4);
    if (fs.existsSync(assetPath)) return fs.readFileSync(assetPath);
  } else if (code === 'EVD-DEMO-003' || sp.includes('inventory_discrepancy') || fn.includes('inventory')) {
    return buildInventoryDiscrepancyReport();
  } else if (code === 'EVD-DEMO-004' || sp.includes('badge_access_log') || fn.includes('badge') || fn.includes('keycard')) {
    return buildKeycardAccessCsv();
  } else if (code === 'EVD-DEMO-005' || sp.includes('bay3_baseline_reference') || fn.includes('baseline')) {
    const assetPath = path.resolve(process.cwd(), GENERATED_ASSETS.warehouseComparison);
    if (fs.existsSync(assetPath)) return fs.readFileSync(assetPath);
  }
  return null;
}

export async function ensureEvidenceVaultFilesOnDisk(): Promise<{
  verifiedCount: number;
  restoredCount: number;
  totalFiles: number;
}> {
  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    const bucket = getSupabaseStorageBucket();

    const caseCount = await sbCount('cases');
    const evidenceCount = await sbCount('evidence');
    if (caseCount === 0 || evidenceCount === 0) {
      await seedDemoWorkspace(1);
    }

    const { data: files, error } = await sb
      .from('evidence_files')
      .select('id, stored_path, original_filename, mime_type, sha256_hash, file_size, evidence(evidence_code)');
    if (error) {
      throw new Error(`Supabase evidence_files verification query failed: ${error.message}`);
    }

    let verifiedCount = 0;
    let restoredCount = 0;

    for (const file of files || []) {
      const fAny = file as unknown as {
        id: number;
        stored_path: string;
        original_filename: string;
        mime_type: string;
        sha256_hash: string;
        file_size: number;
        evidence: { evidence_code: string } | { evidence_code: string }[] | null;
      };
      const evCode = Array.isArray(fAny.evidence)
        ? fAny.evidence[0]?.evidence_code ?? null
        : fAny.evidence?.evidence_code ?? null;

      if (await evidenceObjectExists(fAny.stored_path)) {
        verifiedCount += 1;
        continue;
      }

      const buffer = resolveKnownDemoBuffer({
        stored_path: fAny.stored_path,
        original_filename: fAny.original_filename,
        evidence_code: evCode,
      });

      if (buffer && buffer.length > 0) {
        const { error: uploadErr } = await sb.storage
          .from(bucket)
          .upload(fAny.stored_path, buffer, {
            contentType: fAny.mime_type || 'application/octet-stream',
            upsert: true,
          });
        if (uploadErr) {
          throw new Error(`Failed restoring object "${fAny.stored_path}" to Supabase Storage: ${uploadErr.message}`);
        }
        restoredCount += 1;
      }
    }

    return { verifiedCount, restoredCount, totalFiles: (files || []).length };
  }

  // SQLite + Local FS branch
  if (!fs.existsSync(STORAGE_ROOT)) {
    fs.mkdirSync(STORAGE_ROOT, { recursive: true });
  }

  const caseCount = (db.prepare(`SELECT count(*) as cnt FROM cases`).get() as { cnt: number }).cnt;
  const evidenceCount = (db.prepare(`SELECT count(*) as cnt FROM evidence`).get() as { cnt: number }).cnt;
  if (caseCount === 0 || evidenceCount === 0) {
    await seedDemoWorkspace(1);
  }

  const files = db
    .prepare(
      `SELECT ef.id, ef.stored_path, ef.original_filename, ef.mime_type, ef.sha256_hash, ef.file_size, e.evidence_code
       FROM evidence_files ef
       LEFT JOIN evidence e ON ef.evidence_id = e.id`
    )
    .all() as Array<{
      id: number;
      stored_path: string;
      original_filename: string;
      mime_type: string;
      sha256_hash: string;
      file_size: number;
      evidence_code: string | null;
    }>;

  let verifiedCount = 0;
  let restoredCount = 0;

  for (const file of files) {
    const fullPath = path.resolve(STORAGE_ROOT, file.stored_path);
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).size > 0) {
      verifiedCount++;
      continue;
    }

    const buffer = resolveKnownDemoBuffer(file);
    if (buffer && buffer.length > 0) {
      fs.writeFileSync(fullPath, buffer);
      restoredCount++;
    }
  }

  return { verifiedCount, restoredCount, totalFiles: files.length };
}
