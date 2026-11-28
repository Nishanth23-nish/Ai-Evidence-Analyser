import { db } from './db';
import { recordAuditLog } from './auth';
import { recordActivityEvent, getRecentActivityFeed } from './activity';
import { DEMO_CASE_NUMBER, DEMO_ENV_CODE, resetDemoWorkspace, seedDemoWorkspace } from './seed';
import { broadcastEvent } from './ws';
import { computeCaseProgress } from '../shared/forensicsRules';
import { isSupabaseConfigured, requireSupabaseAdmin } from './supabase';
import { sbCount, sbInsert } from './supabaseDb';
import type { DemoSimulationLifecycle, DemoSimulationState, UserProfile } from '../shared/types';

const STEP_LABELS = [
  'Idle — Ready to launch Digital Investigation Unit simulation',
  'Step 1/9: Team mobilization & Digital Investigation Unit briefing (Sneha Reddy)',
  'Step 2/9: Vault SHA-256 custody verification across EVD-DEMO-001..005 (Rahul Menon)',
  'Step 3/9: Bay 3 forced-entry toolmark comparison logged (Karthik Raj)',
  'Step 4/9: Night-shift supervisor interview completed (Arjun Kumar)',
  'Step 5/9: Perimeter gate CCTV clip EVD-DEMO-002 AI analysis completed (Priya Sharma)',
  'Step 6/9: Keycard CSV correlation task reviewed & approved (Sneha Reddy)',
  'Step 7/9: Consolidated access timeline & EVD-DEMO-004 analysis finalized (Meera Nair)',
  'Step 8/9: Preliminary investigation report RPT-DEMO-2026-001 submitted (Sneha Reddy)',
  'Step 9/9: Final report approved & CASE-DEMO-2026-001 marked Report Submitted',
];

let simulationTimer: ReturnType<typeof setTimeout> | null = null;
let stepInFlight = false;
let simulationEpoch = 0;

function clearSimulationTimer(): void {
  simulationEpoch += 1;
  if (simulationTimer) {
    clearTimeout(simulationTimer);
    simulationTimer = null;
  }
}

export function stopDemoSimulationTimerOnShutdown(): void {
  clearSimulationTimer();
}

async function getDemoCaseRow(): Promise<{ id: number; case_number: string } | undefined> {
  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    const { data } = await sb
      .from('cases')
      .select('id, case_number')
      .eq('case_number', DEMO_CASE_NUMBER)
      .eq('is_demo', true)
      .maybeSingle();
    return data ? { id: Number(data.id), case_number: String(data.case_number) } : undefined;
  }
  return db
    .prepare(`SELECT id, case_number FROM cases WHERE case_number = ? AND is_demo = 1`)
    .get(DEMO_CASE_NUMBER) as { id: number; case_number: string } | undefined;
}

interface DemoEnvRow {
  code: string;
  name: string;
  status: DemoSimulationLifecycle;
  speed_multiplier: number;
  current_step: number;
  total_steps: number;
  active_case_id: number | null;
  started_at: string | null;
  updated_at: string;
}

async function getDemoEnvRow(): Promise<DemoEnvRow | undefined> {
  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    const { data } = await sb
      .from('demo_environments')
      .select('*')
      .eq('code', DEMO_ENV_CODE)
      .maybeSingle();
    if (!data) return undefined;
    return {
      code: String(data.code),
      name: String(data.name),
      status: data.status as DemoSimulationLifecycle,
      speed_multiplier: Number(data.speed_multiplier ?? 1),
      current_step: Number(data.current_step ?? 0),
      total_steps: Number(data.total_steps ?? 9),
      active_case_id: data.active_case_id != null ? Number(data.active_case_id) : null,
      started_at: data.started_at ?? null,
      updated_at: String(data.updated_at),
    };
  }
  return db.prepare(`SELECT * FROM demo_environments WHERE code = ?`).get(DEMO_ENV_CODE) as
    | DemoEnvRow
    | undefined;
}

async function getDemoUserByEmpId(empId: string): Promise<{
  id: number;
  employeeId: string;
  name: string;
  jobTitle: string;
  departmentName: string;
} | null> {
  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    const { data } = await sb
      .from('users')
      .select('id, employee_id, name, job_title, departments(name)')
      .eq('employee_id', empId)
      .eq('is_demo', true)
      .maybeSingle();
    if (!data) return null;
    const dAny = data as unknown as {
      id: number;
      employee_id: string;
      name: string;
      job_title: string;
      departments: { name: string } | { name: string }[] | null;
    };
    const dept = Array.isArray(dAny.departments) ? dAny.departments[0] : dAny.departments;
    return {
      id: Number(dAny.id),
      employeeId: String(dAny.employee_id),
      name: String(dAny.name),
      jobTitle: String(dAny.job_title || ''),
      departmentName: String(dept?.name || ''),
    };
  }

  const row = db
    .prepare(
      `SELECT u.id, u.employee_id as employeeId, u.name, u.job_title as jobTitle, d.name as departmentName
       FROM users u
       JOIN departments d ON u.department_id = d.id
       WHERE u.employee_id = ? AND u.is_demo = 1`
    )
    .get(empId) as
    | { id: number; employeeId: string; name: string; jobTitle: string; departmentName: string }
    | undefined;
  return row ?? null;
}

export async function getDemoSimulationState(): Promise<DemoSimulationState> {
  const caseRow = await getDemoCaseRow();
  const env = await getDemoEnvRow();
  if (!caseRow || !env) {
    return {
      seeded: false,
      environmentCode: DEMO_ENV_CODE,
      environmentName: 'Digital Investigation Unit — Riverside Simulation',
      status: 'IDLE',
      speedMultiplier: 1,
      currentStep: 0,
      totalSteps: 9,
      currentStepLabel: STEP_LABELS[0],
      demoCaseId: null,
      demoCaseNumber: null,
      startedAt: null,
      updatedAt: null,
    };
  }
  const stepIdx = Math.max(0, Math.min(STEP_LABELS.length - 1, env.current_step));
  return {
    seeded: true,
    environmentCode: env.code,
    environmentName: env.name,
    status: env.status,
    speedMultiplier: env.speed_multiplier,
    currentStep: env.current_step,
    totalSteps: env.total_steps,
    currentStepLabel: STEP_LABELS[stepIdx] || STEP_LABELS[0],
    demoCaseId: caseRow.id,
    demoCaseNumber: caseRow.case_number,
    startedAt: env.started_at,
    updatedAt: env.updated_at,
  };
}

export async function getDemoStatusPayload() {
  const simulation = await getDemoSimulationState();
  const demoCase = await getDemoCaseRow();

  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    const { data: empRows } = await sb
      .from('users')
      .select(
        'id, employee_id, name, email, job_title, unit_name, status, is_simulated_online, last_activity_at, roles(name, label), departments(name)'
      )
      .eq('is_demo', true)
      .order('employee_id', { ascending: true });

    const demoEmployees = (empRows || []).map((row) => {
      const rAny = row as unknown as {
        id: number;
        employee_id: string;
        name: string;
        email: string;
        job_title: string;
        unit_name: string;
        status: string;
        is_simulated_online: boolean;
        last_activity_at: string | null;
        roles: { name: string; label: string } | { name: string; label: string }[] | null;
        departments: { name: string } | { name: string }[] | null;
      };
      const roleObj = Array.isArray(rAny.roles) ? rAny.roles[0] : rAny.roles;
      const deptObj = Array.isArray(rAny.departments) ? rAny.departments[0] : rAny.departments;
      return {
        id: Number(rAny.id),
        employeeId: String(rAny.employee_id),
        name: String(rAny.name),
        email: String(rAny.email),
        role: String(roleObj?.name || ''),
        roleLabel: String(roleObj?.label || ''),
        jobTitle: String(rAny.job_title || roleObj?.label || ''),
        unitName: String(rAny.unit_name || ''),
        departmentName: String(deptObj?.name || ''),
        status: String(rAny.status),
        isSimulatedOnline: Boolean(rAny.is_simulated_online),
        lastActivityAt: rAny.last_activity_at,
      };
    });

    const empIds = demoEmployees.map((e) => e.id);
    const { data: allEmpTasks } =
      empIds.length > 0
        ? await sb
            .from('tasks')
            .select('id, title, status, priority, assigned_to, cases(case_number)')
            .in('assigned_to', empIds)
            .order('id', { ascending: false })
        : { data: [] as Record<string, unknown>[] };

    const { data: allEmpAssignments } =
      empIds.length > 0
        ? await sb
            .from('case_assignments')
            .select('user_id, role_in_case, cases(id, case_number)')
            .in('user_id', empIds)
            .order('case_id', { ascending: false })
        : { data: [] as Record<string, unknown>[] };

    const statusOrder: Record<string, number> = {
      IN_PROGRESS: 1,
      REVIEW: 2,
      OPEN: 3,
      BLOCKED: 4,
      COMPLETED: 5,
    };

    const enrichedEmployees = demoEmployees.map((emp) => {
      const empTasks = (allEmpTasks || [])
        .filter((t) => Number(t.assigned_to) === emp.id)
        .sort(
          (a, b) =>
            (statusOrder[String(a.status)] || 5) - (statusOrder[String(b.status)] || 5) ||
            Number(b.id) - Number(a.id)
        );
      const activeTask = empTasks[0] as
        | { id: number; title: string; status: string; priority: string }
        | undefined;
      const assignedCaseRow = (allEmpAssignments || []).find(
        (ca) => Number(ca.user_id) === emp.id
      ) as
        | {
            role_in_case: string;
            cases: { id: number; case_number: string } | { id: number; case_number: string }[] | null;
          }
        | undefined;
      const cObj = assignedCaseRow
        ? Array.isArray(assignedCaseRow.cases)
          ? assignedCaseRow.cases[0]
          : assignedCaseRow.cases
        : null;

      return {
        ...emp,
        assignedCaseId: cObj ? Number(cObj.id) : null,
        assignedCaseNumber: cObj ? String(cObj.case_number) : null,
        roleInCase: assignedCaseRow?.role_in_case ?? emp.jobTitle,
        currentTaskTitle: activeTask?.title ?? 'Awaiting task assignment',
        currentTaskStatus: activeTask?.status ?? 'OPEN',
      };
    });

    const { data: demoTasks } = demoCase
      ? await sb.from('tasks').select('status').eq('case_id', demoCase.id)
      : { data: [] as Array<{ status: string }> };

    const progress = computeCaseProgress((demoTasks || []) as Array<{ status: string }>);

    const pendingAnalyses = await sbCount('analysis_requests', (q) =>
      q.eq('is_demo', true).in('status', ['PENDING', 'IN_PROGRESS'])
    );
    const evidenceAwaitingReview = await sbCount('evidence', (q) =>
      q.eq('is_demo', true).in('status', ['COLLECTED', 'REGISTERED', 'AWAITING_REVIEW'])
    );
    const activeDemoCases = await sbCount('cases', (q) =>
      q.eq('is_demo', true).not('status', 'in', '(CLOSED,ARCHIVED)')
    );

    const latestActivity = await getRecentActivityFeed({ limit: 35, onlyDemo: true });

    return {
      simulation,
      demoEmployees: enrichedEmployees,
      stats: {
        demoEmployeesOnline: enrichedEmployees.filter((e) => e.isSimulatedOnline).length,
        activeDemoCases,
        tasksInProgress: progress.inProgress + progress.review,
        completedDemoTasks: progress.completed,
        totalDemoTasks: progress.total,
        pendingForensicAnalyses: pendingAnalyses,
        evidenceAwaitingReview,
        caseProgressPercent: progress.percent,
        latestEmployeeActivity: latestActivity[0] ?? null,
      },
      activities: latestActivity,
    };
  }

  // SQLite branch
  const demoEmployees = db
    .prepare(
      `SELECT u.id, u.employee_id as employeeId, u.name, u.email, r.name as role, r.label as roleLabel,
              u.job_title as jobTitle, u.unit_name as unitName, d.name as departmentName,
              u.status, u.is_simulated_online as isSimulatedOnline, u.last_activity_at as lastActivityAt
       FROM users u
       JOIN roles r ON u.role_id = r.id
       JOIN departments d ON u.department_id = d.id
       WHERE u.is_demo = 1
       ORDER BY u.employee_id ASC`
    )
    .all() as Array<{
    id: number;
    employeeId: string;
    name: string;
    email: string;
    role: string;
    roleLabel: string;
    jobTitle: string;
    unitName: string;
    departmentName: string;
    status: string;
    isSimulatedOnline: number;
    lastActivityAt: string | null;
  }>;

  const enrichedEmployees = demoEmployees.map((emp) => {
    const activeTask = db
      .prepare(
        `SELECT t.id, t.title, t.status, t.priority, c.case_number as caseNumber
         FROM tasks t
         JOIN cases c ON t.case_id = c.id
         WHERE t.assigned_to = ?
         ORDER BY CASE t.status WHEN 'IN_PROGRESS' THEN 1 WHEN 'REVIEW' THEN 2 WHEN 'OPEN' THEN 3 WHEN 'BLOCKED' THEN 4 ELSE 5 END, t.id DESC
         LIMIT 1`
      )
      .get(emp.id) as
      | { id: number; title: string; status: string; priority: string; caseNumber: string }
      | undefined;

    const assignedCase = db
      .prepare(
        `SELECT c.id, c.case_number as caseNumber, ca.role_in_case as roleInCase
         FROM case_assignments ca
         JOIN cases c ON ca.case_id = c.id
         WHERE ca.user_id = ?
         ORDER BY c.id DESC LIMIT 1`
      )
      .get(emp.id) as { id: number; caseNumber: string; roleInCase: string } | undefined;

    return {
      ...emp,
      isSimulatedOnline: Boolean(emp.isSimulatedOnline),
      assignedCaseId: assignedCase?.id ?? null,
      assignedCaseNumber: assignedCase?.caseNumber ?? null,
      roleInCase: assignedCase?.roleInCase ?? emp.jobTitle,
      currentTaskTitle: activeTask?.title ?? 'Awaiting task assignment',
      currentTaskStatus: activeTask?.status ?? 'OPEN',
    };
  });

  const demoTasks = demoCase
    ? (db.prepare(`SELECT status FROM tasks WHERE case_id = ?`).all(demoCase.id) as Array<{
        status: string;
      }>)
    : [];
  const progress = computeCaseProgress(demoTasks);

  const pendingAnalyses = (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM analysis_requests WHERE is_demo = 1 AND status IN ('PENDING','IN_PROGRESS')`
      )
      .get() as { c: number }
  ).c;

  const evidenceAwaitingReview = (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM evidence WHERE is_demo = 1 AND status IN ('COLLECTED','REGISTERED','AWAITING_REVIEW')`
      )
      .get() as { c: number }
  ).c;

  const activeDemoCases = (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM cases WHERE is_demo = 1 AND status NOT IN ('CLOSED','ARCHIVED')`
      )
      .get() as { c: number }
  ).c;

  const latestActivity = await getRecentActivityFeed({ limit: 35, onlyDemo: true });

  return {
    simulation,
    demoEmployees: enrichedEmployees,
    stats: {
      demoEmployeesOnline: enrichedEmployees.filter((e) => e.isSimulatedOnline).length,
      activeDemoCases,
      tasksInProgress: progress.inProgress + progress.review,
      completedDemoTasks: progress.completed,
      totalDemoTasks: progress.total,
      pendingForensicAnalyses: pendingAnalyses,
      evidenceAwaitingReview,
      caseProgressPercent: progress.percent,
      latestEmployeeActivity: latestActivity[0] ?? null,
    },
    activities: latestActivity,
  };
}

async function broadcastDemoSnapshot(): Promise<void> {
  const payload = await getDemoStatusPayload();
  await broadcastEvent('demo:simulation_update', payload, { demoOnly: true });
}

async function executeSimulationStep(stepNumber: number): Promise<void> {
  const demoCase = await getDemoCaseRow();
  if (!demoCase) return;

  const arjun = await getDemoUserByEmpId('EMP-DEMO-001');
  const priya = await getDemoUserByEmpId('EMP-DEMO-002');
  const rahul = await getDemoUserByEmpId('EMP-DEMO-003');
  const sneha = await getDemoUserByEmpId('EMP-DEMO-004');
  const karthik = await getDemoUserByEmpId('EMP-DEMO-005');
  const meera = await getDemoUserByEmpId('EMP-DEMO-006');
  if (!arjun || !priya || !rahul || !sneha || !karthik || !meera) return;

  const now = new Date().toISOString();

  const logSimulated = async (
    actor: NonNullable<typeof arjun>,
    action: string,
    details: string,
    entityType: string,
    entityId: string | number
  ) => {
    await recordActivityEvent({
      userId: actor.id,
      employeeId: actor.employeeId,
      employeeName: actor.name,
      employeeRole: actor.jobTitle,
      departmentName: actor.departmentName,
      action,
      details: `[SIMULATED ACTIVITY] ${details}`,
      caseId: demoCase.id,
      caseNumber: demoCase.case_number,
      entityType,
      entityId,
      status: 'SIMULATED ACTIVITY',
      isDemo: true,
      isSimulated: true,
      createdAt: now,
    });
  };

  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();

    if (stepNumber === 1) {
      await sb
        .from('users')
        .update({ is_simulated_online: true, last_activity_at: now })
        .eq('is_demo', true);
      await sbInsert('investigation_notes', {
        case_id: demoCase.id,
        author_id: sneha.id,
        note_type: 'MESSAGE',
        content:
          '[SIMULATED ACTIVITY] Mobilized Digital Investigation Unit on CASE-DEMO-2026-001. Parallel evidence integrity check and CCTV review initiated.',
        is_crime_scene: false,
        location_tag: 'Command Briefing',
        is_demo: true,
        is_simulated: true,
        created_at: now,
      });
      await logSimulated(
        sneha,
        'CASE_BRIEFING_STARTED',
        'Mobilized all 6 Digital Investigation Unit specialists on Riverside Warehouse Incident.',
        'CASE',
        demoCase.case_number
      );
    } else if (stepNumber === 2) {
      const { data: evRows } = await sb
        .from('evidence')
        .select('id, evidence_code, status')
        .eq('case_id', demoCase.id)
        .eq('is_demo', true);
      for (const ev of evRows || []) {
        const { data: f } = await sb
          .from('evidence_files')
          .select('sha256_hash')
          .eq('evidence_id', ev.id)
          .order('version', { ascending: false })
          .limit(1)
          .maybeSingle();
        await sbInsert('chain_of_custody', {
          evidence_id: ev.id,
          actor_user_id: rahul.id,
          action_performed: 'SIMULATED_VAULT_AUDIT',
          previous_state: ev.status,
          new_state: ev.status,
          reason: 'SIMULATED ACTIVITY: Periodic SHA-256 vault seal verification',
          integrity_hash: f?.sha256_hash || null,
          verified: true,
          timestamp: now,
        });
      }
      await logSimulated(
        rahul,
        'EVIDENCE_VAULT_VERIFIED',
        'Verified SHA-256 digests across EVD-DEMO-001 through EVD-DEMO-005 with zero discrepancies.',
        'EVIDENCE',
        'EVD-DEMO-001..005'
      );
      await broadcastEvent('evidence:custody_changed', { caseId: demoCase.id });
    } else if (stepNumber === 3) {
      await sbInsert('investigation_notes', {
        case_id: demoCase.id,
        author_id: karthik.id,
        note_type: 'FINDING',
        content:
          '[SIMULATED ACTIVITY] Comparative overlay of EVD-DEMO-001 vs EVD-DEMO-005 isolates 14mm pry bar deflection marks along upper deadbolt jamb.',
        is_crime_scene: true,
        location_tag: 'Bay 3 Steel Service Door',
        is_demo: true,
        is_simulated: true,
        created_at: now,
      });
      await sb
        .from('evidence')
        .update({ status: 'UNDER_EXAMINATION' })
        .eq('evidence_code', 'EVD-DEMO-001')
        .eq('is_demo', true);
      await logSimulated(
        karthik,
        'SCENE_COMPARISON_LOGGED',
        'Cross-referenced EVD-DEMO-001 forced-entry door marks against EVD-DEMO-005 baseline reference.',
        'EVIDENCE',
        'EVD-DEMO-001'
      );
    } else if (stepNumber === 4) {
      await sb
        .from('tasks')
        .update({ status: 'COMPLETED', completed_at: now, is_simulated: true })
        .eq('case_id', demoCase.id)
        .eq('assigned_to', arjun.id)
        .neq('status', 'COMPLETED');
      await sbInsert('investigation_timeline', {
        case_id: demoCase.id,
        event_time: '2026-11-22T01:55:19Z',
        title: '[SIMULATED ACTIVITY] Night-Shift Guard Interview Corroborated',
        description:
          'Arjun Kumar confirmed guard patrol was at North Loading Zone when Bay 3 latch alarm fired.',
        event_type: 'FIELD_INTERVIEW',
        actor_id: arjun.id,
        is_demo: true,
        is_simulated: true,
        created_at: now,
      });
      await logSimulated(
        arjun,
        'TASK_COMPLETED',
        'Completed night-shift supervisor interview and documented timeline gap at 01:42 UTC.',
        'CASE',
        demoCase.case_number
      );
      await broadcastEvent('task:updated', { caseId: demoCase.id });
    } else if (stepNumber === 5) {
      const { data: ev2 } = await sb
        .from('evidence')
        .select('id')
        .eq('evidence_code', 'EVD-DEMO-002')
        .eq('is_demo', true)
        .maybeSingle();
      if (ev2) {
        await sb
          .from('analysis_requests')
          .update({ status: 'COMPLETED', is_simulated: true })
          .eq('evidence_id', ev2.id)
          .eq('is_demo', true);
        const { data: reqRow } = await sb
          .from('analysis_requests')
          .select('id')
          .eq('evidence_id', ev2.id)
          .eq('is_demo', true)
          .limit(1)
          .maybeSingle();
        await sbInsert('analysis_results', {
          request_id: reqRow?.id ?? null,
          evidence_id: ev2.id,
          case_id: demoCase.id,
          analysis_type: 'VIDEO',
          model_used: 'DEMO_SIMULATED_EXAMINATION',
          processing_timestamp: now,
          original_file_ref: 'riverside_gate_cctv_clip.mp4',
          observed_information:
            '[SIMULATED ACTIVITY] Synthetic CCTV sequence shows unscheduled dark utility vehicle pausing near South Gate corridor prior to 01:55 exit.',
          ai_findings_json: [
            {
              category: 'Vehicle Corridor Timing',
              observation: 'Vehicle lights aligned with South Gate sensor timestamp window.',
              investigativeLead: 'Correlate exit window against badge DIU-BADGE-114.',
              confidence: 'HIGH',
            },
          ],
          potentially_relevant_details:
            '[SIMULATED ACTIVITY] Simulated timeline alignment with EVD-DEMO-004 keycard export.',
          uncertainties_limitations:
            'Simulated training sample; license plate OCR intentionally omitted.',
          confidence_score: 86,
          confidence_explanation:
            'Simulated forensic baseline verification for training evaluation.',
          extracted_text: '',
          timeline_events_json: [
            { timestamp: '01:55:19 UTC', event: 'Gate vehicle departure', note: 'SIMULATED ACTIVITY' },
          ],
          analyst_review_status: 'VERIFIED_BY_ANALYST',
          analyst_notes: 'SIMULATED ACTIVITY: Verified by Priya Sharma.',
          reviewed_by: priya.id,
          reviewed_at: now,
          generated_report_summary:
            '[SIMULATED ACTIVITY] CCTV clip EVD-DEMO-002 correlates vehicle departure window with badge exit event.',
          grounding_summary: '',
          grounding_sources_json: [],
          is_demo: true,
          is_simulated: true,
          created_at: now,
        });
        await sb.from('evidence').update({ status: 'EXAMINATION_COMPLETED' }).eq('id', ev2.id);
      }
      await sb
        .from('tasks')
        .update({ status: 'COMPLETED', completed_at: now, is_simulated: true })
        .eq('case_id', demoCase.id)
        .eq('assigned_to', priya.id)
        .neq('status', 'COMPLETED');
      await sb
        .from('cases')
        .update({ status: 'FORENSIC_EXAMINATION', updated_at: now })
        .eq('id', demoCase.id);
      await logSimulated(
        priya,
        'VIDEO_ANALYSIS_COMPLETED',
        'Completed simulated examination of EVD-DEMO-002 Perimeter Gate CCTV clip and marked task complete.',
        'EVIDENCE',
        'EVD-DEMO-002'
      );
      await broadcastEvent('task:updated', { caseId: demoCase.id });
      await broadcastEvent('analysis:completed', {
        caseId: demoCase.id,
        evidenceCode: 'EVD-DEMO-002',
      });
    } else if (stepNumber === 6) {
      const { data: meeraTask } = await sb
        .from('tasks')
        .select('id')
        .eq('case_id', demoCase.id)
        .eq('assigned_to', meera.id)
        .limit(1)
        .maybeSingle();
      if (meeraTask) {
        await sb
          .from('tasks')
          .update({ status: 'COMPLETED', completed_at: now, is_simulated: true })
          .eq('id', meeraTask.id);
        await sbInsert('task_comments', {
          task_id: meeraTask.id,
          user_id: sneha.id,
          author_name: sneha.name,
          author_role: sneha.jobTitle,
          comment:
            '[SIMULATED ACTIVITY] Case Manager reviewed keycard correlation matrix and approved completion.',
          comment_type: 'REVIEW_APPROVAL',
          is_simulated: true,
          created_at: now,
        });
      }
      await logSimulated(
        sneha,
        'TASK_REVIEW_APPROVED',
        'Approved Meera Nair keycard CSV correlation task after supervisory quality check.',
        'TASK',
        meeraTask?.id ?? demoCase.case_number
      );
      await broadcastEvent('task:updated', { caseId: demoCase.id });
    } else if (stepNumber === 7) {
      const { data: ev4 } = await sb
        .from('evidence')
        .select('id')
        .eq('evidence_code', 'EVD-DEMO-004')
        .eq('is_demo', true)
        .maybeSingle();
      if (ev4) {
        await sb
          .from('analysis_requests')
          .update({ status: 'COMPLETED', is_simulated: true })
          .eq('evidence_id', ev4.id)
          .eq('is_demo', true);
        await sb.from('evidence').update({ status: 'EXAMINATION_COMPLETED' }).eq('id', ev4.id);
      }
      await sb
        .from('evidence')
        .update({ status: 'EXAMINATION_COMPLETED' })
        .eq('evidence_code', 'EVD-DEMO-001')
        .eq('is_demo', true);
      await sbInsert('investigation_timeline', {
        case_id: demoCase.id,
        event_time: '2026-11-22T01:41:52Z',
        title: '[SIMULATED ACTIVITY] Badge Override & Gate Exit Sequence Reconstructed',
        description:
          'Meera Nair synchronized EVD-DEMO-004 badge denials with Bay 3 contact sensor and South Gate CCTV.',
        event_type: 'DIGITAL_LOG_CORRELATION',
        actor_id: meera.id,
        evidence_id: ev4?.id ?? null,
        is_demo: true,
        is_simulated: true,
        created_at: now,
      });
      await logSimulated(
        meera,
        'DIGITAL_LOG_FINALIZED',
        'Synchronized EVD-DEMO-004 badge telemetry with Bay 3 entry timeline.',
        'EVIDENCE',
        'EVD-DEMO-004'
      );
    } else if (stepNumber === 8) {
      await sb
        .from('cases')
        .update({ status: 'UNDER_REVIEW', updated_at: now })
        .eq('id', demoCase.id);
      const { data: existingRpt } = await sb
        .from('reports')
        .select('id')
        .eq('report_number', 'RPT-DEMO-2026-001')
        .maybeSingle();
      if (!existingRpt) {
        await sbInsert('reports', {
          report_number: 'RPT-DEMO-2026-001',
          case_id: demoCase.id,
          report_type: 'Case Summary Report',
          title: '[DEMO DATA] Riverside Warehouse Incident — Preliminary Investigation Report',
          human_conclusions:
            '[SIMULATED ACTIVITY] Human Team Conclusion: Consolidated physical door inspection, CCTV corridor review, and access badge logs establish an unbadged entry window at 01:42 UTC followed by a 01:55 UTC perimeter exit.',
          ai_content_summary:
            '[SIMULATED ACTIVITY] Supporting leads derived from EVD-DEMO-001, EVD-DEMO-002, and EVD-DEMO-004.',
          status: 'SUBMITTED',
          created_by: sneha.id,
          is_demo: true,
          is_simulated: true,
          created_at: now,
          updated_at: now,
        });
      }
      await logSimulated(
        sneha,
        'REPORT_SUBMITTED',
        'Compiled and submitted preliminary report RPT-DEMO-2026-001 for CASE-DEMO-2026-001.',
        'REPORT',
        'RPT-DEMO-2026-001'
      );
    } else if (stepNumber === 9) {
      await sb
        .from('reports')
        .update({ status: 'APPROVED', reviewed_by: sneha.id, updated_at: now })
        .eq('report_number', 'RPT-DEMO-2026-001');
      await sb
        .from('tasks')
        .update({ status: 'COMPLETED', completed_at: now, is_simulated: true })
        .eq('case_id', demoCase.id)
        .neq('status', 'COMPLETED');
      await sb
        .from('cases')
        .update({ status: 'REPORT_SUBMITTED', updated_at: now })
        .eq('id', demoCase.id);
      await logSimulated(
        sneha,
        'CASE_REPORT_APPROVED',
        'Approved RPT-DEMO-2026-001; all CASE-DEMO-2026-001 simulation tasks completed.',
        'CASE',
        demoCase.case_number
      );
      await broadcastEvent('task:updated', { caseId: demoCase.id });
    }

    await sb.from('cases').update({ updated_at: now }).eq('id', demoCase.id);
    await broadcastEvent('case:updated', {
      caseId: demoCase.id,
      caseNumber: demoCase.case_number,
    });
    return;
  }

  // SQLite branch
  if (stepNumber === 1) {
    db.prepare(`UPDATE users SET is_simulated_online = 1, last_activity_at = ? WHERE is_demo = 1`).run(now);
    db.prepare(
      `INSERT INTO investigation_notes (case_id, author_id, note_type, content, is_crime_scene, location_tag, is_demo, is_simulated, created_at)
       VALUES (?, ?, 'MESSAGE', ?, 0, 'Command Briefing', 1, 1, ?)`
    ).run(
      demoCase.id,
      sneha.id,
      '[SIMULATED ACTIVITY] Mobilized Digital Investigation Unit on CASE-DEMO-2026-001. Parallel evidence integrity check and CCTV review initiated.',
      now
    );
    await logSimulated(
      sneha,
      'CASE_BRIEFING_STARTED',
      'Mobilized all 6 Digital Investigation Unit specialists on Riverside Warehouse Incident.',
      'CASE',
      demoCase.case_number
    );
  } else if (stepNumber === 2) {
    const evRows = db
      .prepare(`SELECT id, evidence_code, status FROM evidence WHERE case_id = ? AND is_demo = 1`)
      .all(demoCase.id) as Array<{ id: number; evidence_code: string; status: string }>;
    for (const ev of evRows) {
      const f = db
        .prepare(`SELECT sha256_hash FROM evidence_files WHERE evidence_id = ? ORDER BY version DESC LIMIT 1`)
        .get(ev.id) as { sha256_hash: string } | undefined;
      db.prepare(
        `INSERT INTO chain_of_custody (evidence_id, actor_user_id, action_performed, previous_state, new_state, reason, integrity_hash, verified, timestamp)
         VALUES (?, ?, 'SIMULATED_VAULT_AUDIT', ?, ?, 'SIMULATED ACTIVITY: Periodic SHA-256 vault seal verification', ?, 1, ?)`
      ).run(ev.id, rahul.id, ev.status, ev.status, f?.sha256_hash || null, now);
    }
    await logSimulated(
      rahul,
      'EVIDENCE_VAULT_VERIFIED',
      'Verified SHA-256 digests across EVD-DEMO-001 through EVD-DEMO-005 with zero discrepancies.',
      'EVIDENCE',
      'EVD-DEMO-001..005'
    );
    await broadcastEvent('evidence:custody_changed', { caseId: demoCase.id });
  } else if (stepNumber === 3) {
    db.prepare(
      `INSERT INTO investigation_notes (case_id, author_id, note_type, content, is_crime_scene, location_tag, is_demo, is_simulated, created_at)
       VALUES (?, ?, 'FINDING', ?, 1, 'Bay 3 Steel Service Door', 1, 1, ?)`
    ).run(
      demoCase.id,
      karthik.id,
      '[SIMULATED ACTIVITY] Comparative overlay of EVD-DEMO-001 vs EVD-DEMO-005 isolates 14mm pry bar deflection marks along upper deadbolt jamb.',
      now
    );
    db.prepare(`UPDATE evidence SET status = 'UNDER_EXAMINATION' WHERE evidence_code = 'EVD-DEMO-001'`).run();
    await logSimulated(
      karthik,
      'SCENE_COMPARISON_LOGGED',
      'Cross-referenced EVD-DEMO-001 forced-entry door marks against EVD-DEMO-005 baseline reference.',
      'EVIDENCE',
      'EVD-DEMO-001'
    );
  } else if (stepNumber === 4) {
    db.prepare(
      `UPDATE tasks SET status = 'COMPLETED', completed_at = ?, is_simulated = 1
       WHERE case_id = ? AND assigned_to = ? AND status != 'COMPLETED'`
    ).run(now, demoCase.id, arjun.id);
    db.prepare(
      `INSERT INTO investigation_timeline (case_id, event_time, title, description, event_type, actor_id, is_demo, is_simulated, created_at)
       VALUES (?, '2026-11-22T01:55:19Z', ?, ?, 'FIELD_INTERVIEW', ?, 1, 1, ?)`
    ).run(
      demoCase.id,
      '[SIMULATED ACTIVITY] Night-Shift Guard Interview Corroborated',
      'Arjun Kumar confirmed guard patrol was at North Loading Zone when Bay 3 latch alarm fired.',
      arjun.id,
      now
    );
    await logSimulated(
      arjun,
      'TASK_COMPLETED',
      'Completed night-shift supervisor interview and documented timeline gap at 01:42 UTC.',
      'CASE',
      demoCase.case_number
    );
    await broadcastEvent('task:updated', { caseId: demoCase.id });
  } else if (stepNumber === 5) {
    const ev2 = db
      .prepare(`SELECT id FROM evidence WHERE evidence_code = 'EVD-DEMO-002'`)
      .get() as { id: number } | undefined;
    if (ev2) {
      db.prepare(
        `UPDATE analysis_requests SET status = 'COMPLETED', is_simulated = 1 WHERE evidence_id = ? AND is_demo = 1`
      ).run(ev2.id);
      const reqRow = db
        .prepare(`SELECT id FROM analysis_requests WHERE evidence_id = ? AND is_demo = 1 LIMIT 1`)
        .get(ev2.id) as { id: number } | undefined;
      db.prepare(
        `INSERT INTO analysis_results (
          request_id, evidence_id, case_id, analysis_type, model_used, processing_timestamp,
          original_file_ref, observed_information, ai_findings_json, potentially_relevant_details,
          uncertainties_limitations, confidence_score, confidence_explanation, extracted_text,
          timeline_events_json, analyst_review_status, analyst_notes, reviewed_by, reviewed_at,
          generated_report_summary, is_demo, is_simulated, created_at
        ) VALUES (?, ?, ?, 'VIDEO', 'DEMO_SIMULATED_EXAMINATION', ?, 'riverside_gate_cctv_clip.mp4', ?, ?, ?, ?, 86, ?, '', ?, 'VERIFIED_BY_ANALYST', ?, ?, ?, ?, 1, 1, ?)`
      ).run(
        reqRow?.id ?? null,
        ev2.id,
        demoCase.id,
        now,
        '[SIMULATED ACTIVITY] Synthetic CCTV sequence shows unscheduled dark utility vehicle pausing near South Gate corridor prior to 01:55 exit.',
        JSON.stringify([
          {
            category: 'Vehicle Corridor Timing',
            observation: 'Vehicle lights aligned with South Gate sensor timestamp window.',
            investigativeLead: 'Correlate exit window against badge DIU-BADGE-114.',
            confidence: 'HIGH',
          },
        ]),
        '[SIMULATED ACTIVITY] Simulated timeline alignment with EVD-DEMO-004 keycard export.',
        'Simulated training sample; license plate OCR intentionally omitted.',
        'Simulated forensic baseline verification for training evaluation.',
        JSON.stringify([{ timestamp: '01:55:19 UTC', event: 'Gate vehicle departure', note: 'SIMULATED ACTIVITY' }]),
        'SIMULATED ACTIVITY: Verified by Priya Sharma.',
        priya.id,
        now,
        '[SIMULATED ACTIVITY] CCTV clip EVD-DEMO-002 correlates vehicle departure window with badge exit event.',
        now
      );
      db.prepare(`UPDATE evidence SET status = 'EXAMINATION_COMPLETED' WHERE id = ?`).run(ev2.id);
    }
    db.prepare(
      `UPDATE tasks SET status = 'COMPLETED', completed_at = ?, is_simulated = 1
       WHERE case_id = ? AND assigned_to = ? AND status != 'COMPLETED'`
    ).run(now, demoCase.id, priya.id);
    db.prepare(`UPDATE cases SET status = 'FORENSIC_EXAMINATION', updated_at = ? WHERE id = ?`).run(
      now,
      demoCase.id
    );
    await logSimulated(
      priya,
      'VIDEO_ANALYSIS_COMPLETED',
      'Completed simulated examination of EVD-DEMO-002 Perimeter Gate CCTV clip and marked task complete.',
      'EVIDENCE',
      'EVD-DEMO-002'
    );
    await broadcastEvent('task:updated', { caseId: demoCase.id });
    await broadcastEvent('analysis:completed', { caseId: demoCase.id, evidenceCode: 'EVD-DEMO-002' });
  } else if (stepNumber === 6) {
    const meeraTask = db
      .prepare(`SELECT id FROM tasks WHERE case_id = ? AND assigned_to = ? LIMIT 1`)
      .get(demoCase.id, meera.id) as { id: number } | undefined;
    if (meeraTask) {
      db.prepare(`UPDATE tasks SET status = 'COMPLETED', completed_at = ?, is_simulated = 1 WHERE id = ?`).run(
        now,
        meeraTask.id
      );
      db.prepare(
        `INSERT INTO task_comments (task_id, user_id, author_name, author_role, comment, comment_type, is_simulated, created_at)
         VALUES (?, ?, ?, ?, ?, 'REVIEW_APPROVAL', 1, ?)`
      ).run(
        meeraTask.id,
        sneha.id,
        sneha.name,
        sneha.jobTitle,
        '[SIMULATED ACTIVITY] Case Manager reviewed keycard correlation matrix and approved completion.',
        now
      );
    }
    await logSimulated(
      sneha,
      'TASK_REVIEW_APPROVED',
      'Approved Meera Nair keycard CSV correlation task after supervisory quality check.',
      'TASK',
      meeraTask?.id ?? demoCase.case_number
    );
    await broadcastEvent('task:updated', { caseId: demoCase.id });
  } else if (stepNumber === 7) {
    const ev4 = db
      .prepare(`SELECT id FROM evidence WHERE evidence_code = 'EVD-DEMO-004'`)
      .get() as { id: number } | undefined;
    if (ev4) {
      db.prepare(
        `UPDATE analysis_requests SET status = 'COMPLETED', is_simulated = 1 WHERE evidence_id = ? AND is_demo = 1`
      ).run(ev4.id);
      db.prepare(`UPDATE evidence SET status = 'EXAMINATION_COMPLETED' WHERE id = ?`).run(ev4.id);
    }
    db.prepare(`UPDATE evidence SET status = 'EXAMINATION_COMPLETED' WHERE evidence_code = 'EVD-DEMO-001'`).run();
    db.prepare(
      `INSERT INTO investigation_timeline (case_id, event_time, title, description, event_type, actor_id, evidence_id, is_demo, is_simulated, created_at)
       VALUES (?, '2026-11-22T01:41:52Z', ?, ?, 'DIGITAL_LOG_CORRELATION', ?, ?, 1, 1, ?)`
    ).run(
      demoCase.id,
      '[SIMULATED ACTIVITY] Badge Override & Gate Exit Sequence Reconstructed',
      'Meera Nair synchronized EVD-DEMO-004 badge denials with Bay 3 contact sensor and South Gate CCTV.',
      meera.id,
      ev4?.id ?? null,
      now
    );
    await logSimulated(
      meera,
      'DIGITAL_LOG_FINALIZED',
      'Synchronized EVD-DEMO-004 badge telemetry with Bay 3 entry timeline.',
      'EVIDENCE',
      'EVD-DEMO-004'
    );
  } else if (stepNumber === 8) {
    db.prepare(`UPDATE cases SET status = 'UNDER_REVIEW', updated_at = ? WHERE id = ?`).run(now, demoCase.id);
    const existingRpt = db
      .prepare(`SELECT id FROM reports WHERE report_number = 'RPT-DEMO-2026-001'`)
      .get();
    if (!existingRpt) {
      db.prepare(
        `INSERT INTO reports (
          report_number, case_id, report_type, title, human_conclusions,
          ai_content_summary, status, created_by, is_demo, is_simulated, created_at, updated_at
        ) VALUES ('RPT-DEMO-2026-001', ?, 'Case Summary Report', ?, ?, ?, 'SUBMITTED', ?, 1, 1, ?, ?)`
      ).run(
        demoCase.id,
        '[DEMO DATA] Riverside Warehouse Incident — Preliminary Investigation Report',
        '[SIMULATED ACTIVITY] Human Team Conclusion: Consolidated physical door inspection, CCTV corridor review, and access badge logs establish an unbadged entry window at 01:42 UTC followed by a 01:55 UTC perimeter exit.',
        '[SIMULATED ACTIVITY] Supporting leads derived from EVD-DEMO-001, EVD-DEMO-002, and EVD-DEMO-004.',
        sneha.id,
        now,
        now
      );
    }
    await logSimulated(
      sneha,
      'REPORT_SUBMITTED',
      'Compiled and submitted preliminary report RPT-DEMO-2026-001 for CASE-DEMO-2026-001.',
      'REPORT',
      'RPT-DEMO-2026-001'
    );
  } else if (stepNumber === 9) {
    db.prepare(
      `UPDATE reports SET status = 'APPROVED', reviewed_by = ?, updated_at = ? WHERE report_number = 'RPT-DEMO-2026-001'`
    ).run(sneha.id, now);
    db.prepare(
      `UPDATE tasks SET status = 'COMPLETED', completed_at = ?, is_simulated = 1
       WHERE case_id = ? AND status != 'COMPLETED'`
    ).run(now, demoCase.id);
    db.prepare(`UPDATE cases SET status = 'REPORT_SUBMITTED', updated_at = ? WHERE id = ?`).run(
      now,
      demoCase.id
    );
    await logSimulated(
      sneha,
      'CASE_REPORT_APPROVED',
      'Approved RPT-DEMO-2026-001; all CASE-DEMO-2026-001 simulation tasks completed.',
      'CASE',
      demoCase.case_number
    );
    await broadcastEvent('task:updated', { caseId: demoCase.id });
  }

  db.prepare(`UPDATE cases SET updated_at = ? WHERE id = ?`).run(now, demoCase.id);
  await broadcastEvent('case:updated', { caseId: demoCase.id, caseNumber: demoCase.case_number });
}

async function updateDemoEnv(fields: Record<string, unknown>): Promise<void> {
  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    await sb.from('demo_environments').update(fields).eq('code', DEMO_ENV_CODE);
    return;
  }
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [k, v] of Object.entries(fields)) {
    sets.push(`${k} = ?`);
    params.push(v);
  }
  if (sets.length === 0) return;
  params.push(DEMO_ENV_CODE);
  db.prepare(`UPDATE demo_environments SET ${sets.join(', ')} WHERE code = ?`).run(...params);
}

async function scheduleNextStep(): Promise<void> {
  clearSimulationTimer();
  const epochAtSchedule = simulationEpoch;
  const env = await getDemoEnvRow();
  if (!env || env.status !== 'RUNNING') return;

  const delayMs = Math.max(450, Math.round(2200 / (env.speed_multiplier || 1)));
  simulationTimer = setTimeout(async () => {
    if (epochAtSchedule !== simulationEpoch || stepInFlight) {
      return;
    }
    stepInFlight = true;
    try {
      const latest = await getDemoEnvRow();
      if (!latest || latest.status !== 'RUNNING' || epochAtSchedule !== simulationEpoch) {
        return;
      }

      const nextStep = latest.current_step + 1;
      if (nextStep > latest.total_steps) {
        await updateDemoEnv({ status: 'COMPLETED', updated_at: new Date().toISOString() });
        await broadcastDemoSnapshot();
        return;
      }

      await executeSimulationStep(nextStep);
      const nextStatus: DemoSimulationLifecycle =
        nextStep >= latest.total_steps ? 'COMPLETED' : 'RUNNING';
      await updateDemoEnv({
        current_step: nextStep,
        status: nextStatus,
        updated_at: new Date().toISOString(),
      });

      await broadcastDemoSnapshot();

      if (nextStatus === 'RUNNING' && epochAtSchedule === simulationEpoch) {
        await scheduleNextStep();
      }
    } catch (err) {
      console.error('Demo simulation step failed:', err instanceof Error ? err.message : err);
    } finally {
      stepInFlight = false;
    }
  }, delayMs);
}

export async function startDemoSimulation(actor: UserProfile) {
  await seedDemoWorkspace(actor.id);
  const env = await getDemoEnvRow();
  if (env && env.current_step >= env.total_steps) {
    await resetDemoWorkspace(actor.id);
  }
  const now = new Date().toISOString();
  const demoCase = await getDemoCaseRow();
  const latestEnv = await getDemoEnvRow();
  await updateDemoEnv({
    status: 'RUNNING',
    started_at: latestEnv?.started_at || now,
    updated_at: now,
    active_case_id: demoCase?.id ?? null,
  });

  const updatedEnv = await getDemoEnvRow();
  if (updatedEnv && updatedEnv.current_step === 0) {
    await executeSimulationStep(1);
    await updateDemoEnv({ current_step: 1, updated_at: now });
  }

  await recordAuditLog({
    user: actor,
    action: 'DEMO_SIMULATION_STARTED',
    entityType: 'DEMO_ENV',
    entityId: DEMO_ENV_CODE,
    details: 'Started automated Digital Investigation Unit simulation for CASE-DEMO-2026-001.',
  });

  await scheduleNextStep();
  await broadcastDemoSnapshot();
  return getDemoStatusPayload();
}

export async function pauseDemoSimulation(actor: UserProfile) {
  clearSimulationTimer();
  const now = new Date().toISOString();
  await updateDemoEnv({ status: 'PAUSED', updated_at: now });
  await recordAuditLog({
    user: actor,
    action: 'DEMO_SIMULATION_PAUSED',
    entityType: 'DEMO_ENV',
    entityId: DEMO_ENV_CODE,
    details: 'Paused Digital Investigation Unit live simulation.',
  });
  await broadcastDemoSnapshot();
  return getDemoStatusPayload();
}

export async function resumeDemoSimulation(actor: UserProfile) {
  const env = await getDemoEnvRow();
  if (!env) {
    return startDemoSimulation(actor);
  }
  if (env.current_step >= env.total_steps) {
    return getDemoStatusPayload();
  }
  const now = new Date().toISOString();
  await updateDemoEnv({ status: 'RUNNING', updated_at: now });
  await recordAuditLog({
    user: actor,
    action: 'DEMO_SIMULATION_RESUMED',
    entityType: 'DEMO_ENV',
    entityId: DEMO_ENV_CODE,
    details: `Resumed Digital Investigation Unit simulation from step ${env.current_step}.`,
  });
  await scheduleNextStep();
  await broadcastDemoSnapshot();
  return getDemoStatusPayload();
}

export async function stopDemoSimulation(actor: UserProfile) {
  clearSimulationTimer();
  const now = new Date().toISOString();
  await updateDemoEnv({ status: 'STOPPED', updated_at: now });
  if (isSupabaseConfigured()) {
    const sb = requireSupabaseAdmin();
    await sb.from('users').update({ is_simulated_online: false }).eq('is_demo', true);
  } else {
    db.prepare(`UPDATE users SET is_simulated_online = 0 WHERE is_demo = 1`).run();
  }
  await recordAuditLog({
    user: actor,
    action: 'DEMO_SIMULATION_STOPPED',
    entityType: 'DEMO_ENV',
    entityId: DEMO_ENV_CODE,
    details: 'Stopped Digital Investigation Unit live simulation.',
  });
  await broadcastDemoSnapshot();
  return getDemoStatusPayload();
}

export async function resetDemoSimulation(actor: UserProfile) {
  clearSimulationTimer();
  await resetDemoWorkspace(actor.id);
  await broadcastDemoSnapshot();
  await broadcastEvent('case:updated', { action: 'demo_reset' }, { demoOnly: true });
  await broadcastEvent('task:updated', { action: 'demo_reset' }, { demoOnly: true });
  return getDemoStatusPayload();
}

export async function setDemoSimulationSpeed(actor: UserProfile, speedMultiplier: number) {
  const validSpeed = [0.5, 1, 2, 4].includes(speedMultiplier) ? speedMultiplier : 1;
  await updateDemoEnv({
    speed_multiplier: validSpeed,
    updated_at: new Date().toISOString(),
  });
  const env = await getDemoEnvRow();
  if (env?.status === 'RUNNING') {
    await scheduleNextStep();
  }
  await recordAuditLog({
    user: actor,
    action: 'DEMO_SIMULATION_SPEED',
    entityType: 'DEMO_ENV',
    entityId: DEMO_ENV_CODE,
    details: `Adjusted simulation speed to ${validSpeed}x.`,
  });
  await broadcastDemoSnapshot();
  return getDemoStatusPayload();
}
