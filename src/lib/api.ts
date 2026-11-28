import { useCallback, useEffect, useRef, useState } from 'react';
import type { SocketConnectionStatus } from '../shared/types';

let memoryToken: string | null = null;

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...options,
    headers,
    credentials: 'include',
  });

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    if (data && typeof data === 'object' && 'error' in data) {
      const errVal = (data as Record<string, unknown>).error;
      if (typeof errVal === 'string' && errVal) {
        msg = errVal;
      }
    }
    throw new ApiError(msg, res.status);
  }

  return data as T;
}

export const api = {
  get: <T>(url: string) => request<T>(url, { method: 'GET' }),
  post: <T>(url: string, body?: unknown) =>
    request<T>(url, {
      method: 'POST',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  patch: <T>(url: string, body?: unknown) =>
    request<T>(url, {
      method: 'PATCH',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  put: <T>(url: string, body?: unknown) =>
    request<T>(url, {
      method: 'PUT',
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
  delete: <T>(url: string) => request<T>(url, { method: 'DELETE' }),
  upload: <T>(url: string, formData: FormData) =>
    request<T>(url, {
      method: 'POST',
      body: formData,
    }),
  fetchBlobUrl: async (url: string): Promise<string> => {
    const headers = new Headers();
    headers.set('X-Requested-With', 'XMLHttpRequest');
    if (memoryToken) {
      headers.set('Authorization', `Bearer ${memoryToken}`);
    }
    const res = await fetch(url, { headers, credentials: 'include' });
    if (!res.ok) {
      throw new ApiError('Unable to load protected evidence media', res.status);
    }
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  },
};

export interface SocketEvent {
  type: string;
  data: unknown;
  timestamp?: string;
}

export function useForensicSocket(
  token: string | null,
  onEvent: (event: SocketEvent) => void
): { status: SocketConnectionStatus; reconnect: () => void } {
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const [status, setStatus] = useState<SocketConnectionStatus>('disconnected');
  const [reconnectSeq, setReconnectSeq] = useState(0);

  const reconnect = useCallback(() => {
    setReconnectSeq((s) => s + 1);
  }, []);

  useEffect(() => {
    if (!token) {
      setStatus('disconnected');
      return;
    }

    let active = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = (isRetry = false) => {
      if (!active) return;
      setStatus(isRetry ? 'reconnecting' : 'connecting');
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws?token=${encodeURIComponent(token)}`;
      ws = new WebSocket(url);

      ws.onopen = () => {
        if (!active && ws && ws.readyState === WebSocket.OPEN) {
          ws.close();
          return;
        }
        if (active) setStatus('connected');
      };

      ws.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(msg.data) as SocketEvent;
          onEventRef.current(parsed);
        } catch {
          // ignore malformed socket frame
        }
      };

      ws.onerror = () => {
        // handled cleanly via onclose reconnect
      };

      ws.onclose = () => {
        if (active) {
          setStatus('reconnecting');
          reconnectTimer = setTimeout(() => connect(true), 4000);
        } else {
          setStatus('disconnected');
        }
      };
    };

    connect(false);

    return () => {
      active = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.close();
      }
      setStatus('disconnected');
    };
  }, [token, reconnectSeq]);

  return { status, reconnect };
}
