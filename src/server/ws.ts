import type { Server as HttpServer } from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import { canUserAccessCase, resolveSessionToken } from './auth';
import type { UserProfile } from '../shared/types';

interface AuthedSocket {
  ws: WebSocket;
  user: UserProfile;
}

export interface BroadcastScopeOptions {
  targetUserIds?: number[];
  caseId?: number | null;
  demoOnly?: boolean;
}

const clients = new Set<AuthedSocket>();
let activeWss: WebSocketServer | null = null;

export function setupWebSocketServer(server: HttpServer): void {
  const wss = new WebSocketServer({ server, path: '/ws' });
  activeWss = wss;

  wss.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      return;
    }
    console.error('WebSocket server error:', err.message);
  });

  wss.on('connection', async (ws, req) => {
    try {
      const url = new URL(req.url || '/ws', 'http://localhost');
      const token = url.searchParams.get('token') || '';
      const resolved = await resolveSessionToken(token);

      if (!resolved) {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(4001, 'Unauthorized');
        }
        return;
      }

      if (ws.readyState !== WebSocket.OPEN) {
        return;
      }

      const client: AuthedSocket = { ws, user: resolved.user };
      clients.add(client);

      broadcastPresence();

      ws.on('close', () => {
        clients.delete(client);
        broadcastPresence();
      });

      ws.on('error', () => {
        clients.delete(client);
      });
    } catch {
      try {
        ws.close(4001, 'Unauthorized');
      } catch {
        // ignore close failure
      }
    }
  });
}

export function closeWebSocketServer(): void {
  for (const client of clients) {
    try {
      client.ws.terminate();
    } catch {
      // ignore socket close errors during shutdown
    }
  }
  clients.clear();
  if (activeWss) {
    try {
      activeWss.close();
    } catch {
      // ignore server close errors
    }
    activeWss = null;
  }
}

export function broadcastPresence(): void {
  const onlineUsers = Array.from(clients).map((c) => ({
    id: c.user.id,
    employeeId: c.user.employeeId,
    name: c.user.name,
    role: c.user.role,
    departmentName: c.user.departmentName,
  }));

  const uniqueMap = new Map<number, (typeof onlineUsers)[number]>();
  for (const u of onlineUsers) uniqueMap.set(u.id, u);
  const payload = JSON.stringify({
    type: 'presence:update',
    data: { onlineUsers: Array.from(uniqueMap.values()) },
  });

  for (const client of clients) {
    if (
      client.ws.readyState === WebSocket.OPEN &&
      (client.user.role === 'SUPER_ADMIN' || client.user.role === 'CASE_MANAGER')
    ) {
      client.ws.send(payload);
    }
  }
}

export async function broadcastEvent(
  type: string,
  data: unknown,
  scope?: number[] | BroadcastScopeOptions
): Promise<void> {
  const opts: BroadcastScopeOptions = Array.isArray(scope)
    ? { targetUserIds: scope }
    : scope || {};

  const dataObj = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  const inferredCaseId =
    opts.caseId !== undefined
      ? opts.caseId
      : typeof dataObj?.caseId === 'number'
      ? dataObj.caseId
      : null;
  const demoOnly = opts.demoOnly || type === 'demo:simulation_update';

  const payload = JSON.stringify({ type, data, timestamp: new Date().toISOString() });

  const deliveries = Array.from(clients).map(async (client) => {
    if (client.ws.readyState !== WebSocket.OPEN) return;

    if (opts.targetUserIds && !opts.targetUserIds.includes(client.user.id)) {
      return;
    }

    if (demoOnly && client.user.role !== 'SUPER_ADMIN' && !client.user.isDemo) {
      return;
    }

    if (inferredCaseId && client.user.role !== 'SUPER_ADMIN' && client.user.role !== 'CASE_MANAGER') {
      const allowed = await canUserAccessCase(client.user, inferredCaseId).catch(() => false);
      if (!allowed) return;
    }

    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(payload);
    }
  });

  await Promise.all(deliveries);
}

export function notifyUserRealtime(userId: number, notification: unknown): void {
  void broadcastEvent('notification:new', notification, { targetUserIds: [userId] });
}
