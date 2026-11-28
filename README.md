# AI Evidence Analyzer

**Intelligence Behind Every Evidence** — Full-stack digital forensic investigation, chain-of-custody, and AI-assisted evidence examination platform for private investigative agencies.

## Project Architecture

- **Frontend**: React 19 + TypeScript + Tailwind CSS v4 + Recharts + Lucide + jsPDF (`src/App.tsx`, `src/components/*`, `src/lib/*`).
- **Backend**: Node.js + Express + `ws` WebSocket server (`server.ts`, `src/server/*`) running on port 3000 with Vite middleware in development and static `dist/` serving in production.
- **Database**: Persistent SQLite database (`better-sqlite3`, `WAL` mode, foreign keys enforced) stored at `data/forensics.db` (or `DATABASE_PATH`).
- **Private Evidence Storage**: Encrypted/protected local vault under `storage/evidence/` outside `public/` and `dist/`. Files are streamed only after session authentication, case-access checks, and SHA-256 verification.
- **AI Engine**: Server-side `@google/genai` SDK calling `gemini-4-hydrogen` (image, image comparison, video, document OCR, crime scene) and `gemini-3.5-transcribe` (audio speech transcription).

## Installation & Development

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## Environment Variables

Configure via environment secrets or `.env` (see `.env.example`):

- `GEMINI_API_KEY`: Server-side Google Gemini API key (never exposed to browser code).
- `APP_URL`: Public application URL.
- `INITIAL_ADMIN_EMAIL` / `INITIAL_ADMIN_PASSWORD` / `INITIAL_ADMIN_NAME`: Optional environment-based initial Super Admin provisioning. If unset, the application presents a one-time in-app Super Admin setup form on first launch.
- `DATABASE_PATH`: Optional SQLite database file path (defaults to `./data/forensics.db`).

## Database & Demo Workspace Setup

- Schema initializes automatically on startup (`src/server/db.ts`) with 21 normalized tables covering users, roles, departments, cases, assignments, evidence, evidence versions, transfers, chain of custody, analysis requests/results, notes, timeline, suspects/POIs, reports, tasks, notifications, audit logs, and agency settings.
- During initial setup (or in **Settings** as Super Admin), you can optionally seed **DEMO DATA** records (7 demo staff across roles, 3 fictional cases, and 5 vaulted evidence files with SHA-256 hashes).

## Verification & Deployment

```bash
npx --yes tsx --test src/shared/forensicsRules.test.ts
npm run lint
npm run build
npm start
```
