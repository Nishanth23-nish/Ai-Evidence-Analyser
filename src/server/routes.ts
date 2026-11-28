import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { registerAuthAndCaseRoutes } from './routesAuthAndCases';
import { registerEvidenceAndAiRoutes } from './routesEvidenceAndAi';
import { registerOperationsAndAdminRoutes } from './routesOperationsAndAdmin';

export function registerApiRoutes(app: Express): void {
  app.use('/api', express.json({ limit: '5mb' }));

  registerAuthAndCaseRoutes(app);
  registerEvidenceAndAiRoutes(app);
  registerOperationsAndAdminRoutes(app);

  // Catch-all JSON 404 for unknown API paths
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Global JSON error handler for Multer upload errors, invalid JSON bodies, and unexpected errors
  app.use('/api', (err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof multer.MulterError) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      const msg =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'Uploaded file exceeds the 50 MB vault limit.'
          : `Upload error: ${err.message}`;
      res.status(status).json({ error: msg });
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Malformed JSON request payload.' });
      return;
    }
    const msg = err instanceof Error ? err.message : 'Unexpected forensic server error.';
    if (/Unsupported forensic file MIME type/i.test(msg)) {
      res.status(400).json({ error: msg });
      return;
    }
    res.status(500).json({ error: msg });
  });
}
