# Security Summary

**Reviewed Files**: 22  
**Issues Resolved**: 8

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Missing Task Access & Status Validation | `src/server/routes.ts` | 1542 | `PATCH /api/tasks/:id` lacked explicit permission middleware, status enum validation, and case/assignee ownership checks. | High | Fixed | Added `requirePermission('tasks:update')`, `parsePositiveIntId`, `VALID_TASK_STATUSES` checks, `404` lookup, case/assignee authorization, and audit logging. |
| Role-Blocked Custody Transfer & Roster Leak Risk | `src/server/routes.ts` | 396 | `EvidenceVaultView` and `CasesView` called `/api/employees` (which requires `employees:view` and exposes email addresses), causing `403` failures for `EVIDENCE_MANAGER` and `INVESTIGATOR`. | Medium | Fixed | Added `GET /api/staff/directory` returning active staff identifiers, roles, and departments without email addresses, and switched non-admin roster dropdowns to it. |
| Unbounded Request Input & Missing Enum Validation | `src/server/routes.ts` | 489 | Several endpoints accepted non-numeric IDs, invalid priority/status/category strings, invalid email formats, or malformed JSON without consistent validation, risking server errors or HTML error pages. | Medium | Fixed | Enforced `parsePositiveIntId`, enum allow-lists (`VALID_CASE_STATUSES`, `VALID_CASE_PRIORITIES`, `VALID_EVIDENCE_CATEGORIES`, `VALID_EVIDENCE_STATUSES`, `VALID_ANALYSIS_TYPES`), email validation, and global JSON error/404 handlers. |
| Non-Atomic Evidence Upload & Missing-File Crash | `src/server/routes.ts` | 888 | Evidence upload wrote to disk before DB inserts without rollback cleanup on failure, and `POST /api/evidence/:id/verify` crashed with an unhandled error if a file was missing on disk. | Medium | Fixed | Wrapped evidence creation and custody logging in a transaction with automatic disk cleanup on failure, and added `404` JSON handling when vaulted files are missing. |
| Unverified `IMAGE_COMPARE` & `requestId` Ownership | `src/server/routes.ts` | 1188 | `POST /api/analysis/run` did not verify that `requestId` belonged to the target evidence item and silently fell back to single-image mode if `compareEvidenceId` was missing or invalid. | Medium | Fixed | Verified `requestId` matches `evidenceId` and enforced a distinct, hash-verified, case-accessible `compareEvidenceId` for `IMAGE_COMPARE`. |
| Unbounded AI Latency & JSON Parse Crash | `src/server/ai.ts` | 14 | Gemini API calls lacked explicit timeouts, inline payload size limits, and fenced-JSON error recovery, allowing slow or malformed AI responses to hang or crash analysis runs. | Medium | Fixed | Added 55s/30s timeouts, a 20 MB inline media size guard, `stripJsonCodeFences` + `try/catch` around `JSON.parse`, and automatic transient `503` fallback from `gemini-4-hydrogen` to `gemini-3.1-flash-lite`. |
| Client Hook & Re-Fetch Stability Bugs | `src/App.tsx`, `src/components/CasesView.tsx` | 140 | Unmemoized `onSelectCase` triggered an infinite Case Details re-fetch loop, and placing a `useCallback` below early returns in `App.tsx` caused a React hook-order crash on sign-in. | High | Fixed | Moved `handleSelectCase` above all conditional returns in `App.tsx`, stored `onSelectCase` in a `useRef` in `CasesView.tsx`, and eliminated dependency loops in `EvidenceVaultView.tsx` and `OperationsViews.tsx`. |
| WebSocket Teardown Error on Sign-Out | `src/lib/api.ts` | 124 | Signing out while the WebSocket was still in `CONNECTING` state called `ws.close()` synchronously without an `onerror` handler. | Low | Fixed | Deferred teardown close until `onopen` if still `CONNECTING` and added `ws.onerror` handling. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| API Keys & Secrets | `src/server/ai.ts` | `GEMINI_API_KEY` is read exclusively from `process.env` on the server and never bundled or sent to the browser. |
| Authentication & Sessions | `src/server/auth.ts` | Uses `crypto.scryptSync` per-user salted password hashes, `crypto.timingSafeEqual`, SHA-256 hashed session tokens, `httpOnly` + `sameSite=none` + `secure` cookies, and CSRF origin/`X-Requested-With` checks. |
| Database Queries | `src/server/db.ts`, `src/server/routes.ts` | Uses parameterized `better-sqlite3` prepared statements with WAL mode and foreign-key enforcement (`PRAGMA foreign_keys = ON`). |
| File Storage & Integrity | `src/server/storage.ts`, `src/server/routes.ts` | Stores uploaded evidence outside public static directories using randomized UUID filenames, enforces MIME/extension allow-lists and 50 MB size limits, and verifies SHA-256 digests before reads/analysis. |
| Dependency Audit | `bun.lock` | `bun audit` checked 333 packages and reported 0 known vulnerabilities. |

---

## PoC Verification

### 1. Missing Task Authorization & Status Validation
#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Permission & Ownership Check |
| Impact | High |
| Affected File | `src/server/routes.ts:1542` |
| Test Scenario | `PATCH /api/tasks/5` with invalid status `INVALID` and unauthenticated/unauthorized requests |

#### How It Was Fixed
Added `requirePermission('tasks:update')`, positive integer ID parsing, `VALID_TASK_STATUSES` allow-list checks, `404` task existence validation, and case/assignee access checks before updating the database.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `PATCH /api/tasks/:id` hits `requireAuth` and `requirePermission('tasks:update')` in `src/server/routes.ts` | Unauthenticated (`401`) and unpermitted (`403`) callers are blocked |
| 2 | `parsePositiveIntId(req.params.id)` and `VALID_TASK_STATUSES.includes(status)` validate inputs | Invalid IDs or status values return `400` JSON |
| 3 | Verifies `task.assigned_to === req.user.id || canUserAccessCase(req.user, task.case_id)` | Cross-case unauthorized updates are blocked (`403`) |

#### Conclusion
**Fix Verified** - Only authorized case staff or the assigned user can transition tasks between valid workflow states.

---

### 2. Disallowed File Upload & Malformed JSON Handling
#### Summary
| Field | Value |
|---|---|
| Issue Type | File Upload Filter & Global Error Handling |
| Impact | Medium |
| Affected File | `src/server/routes.ts:1710` |
| Test Scenario | Uploading a `.exe` binary (`application/x-msdownload`) to `/api/evidence` and sending malformed JSON `{"broken": ` to `/api/cases` |

#### How It Was Fixed
Added an Express JSON error handler that converts `MulterError` (size limits -> `413`, MIME rejections -> `400`) and `SyntaxError` JSON parse failures (`400`) into structured JSON responses instead of HTML error pages.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Malformed JSON enters Express `express.json()` middleware | Throws `SyntaxError` (`entity.parse.failed`) |
| 2 | Reaches global error handler in `src/server/routes.ts` | Returns `400` `{ "error": "Malformed JSON request payload" }` |
| 3 | `.exe` upload hits Multer `fileFilter` in `src/server/storage.ts` | Rejected cleanly with `400` JSON without writing to disk |

#### Conclusion
**Fix Verified** - Disallowed uploads and malformed payloads return clean JSON errors with zero disk pollution.

---

### 3. Role-Isolated Staff Directory for Custody Transfers
#### Summary
| Field | Value |
|---|---|
| Issue Type | Broken Authorization Boundary / PII Exposure |
| Impact | Medium |
| Affected File | `src/server/routes.ts:396`, `src/components/EvidenceVaultView.tsx:136` |
| Test Scenario | `EVIDENCE_MANAGER` requesting `/api/employees` (`403`) vs `/api/staff/directory` (`200`) |

#### How It Was Fixed
Created `GET /api/staff/directory` (gated by `requireAuth`) returning only active staff `id`, `employeeId`, `name`, `status`, `role`, `roleLabel`, `departmentId`, and `departmentName` (excluding email addresses and account histories), and pointed non-admin dropdowns to this endpoint.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | `EVIDENCE_MANAGER` calls `GET /api/employees` | Blocked with `403 Permission denied for action: employees:view` |
| 2 | `EvidenceVaultView` calls `GET /api/staff/directory` | Returns `200` with active custodians; `'email' in item === false` |
| 3 | User selects receiving employee in Transfer Custody modal | Dropdown populates all 5 active roles and transfers custody cleanly |

#### Conclusion
**Fix Verified** - Evidence Managers can transfer custody across active staff without relaxing `employees:view` restrictions or exposing employee emails.
