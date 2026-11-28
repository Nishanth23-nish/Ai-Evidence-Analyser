import dns from 'dns';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

try {
  dns.setDefaultResultOrder('ipv4first');
} catch {
  // Ignore on runtimes that do not support setDefaultResultOrder
}

let cachedAdminClient: SupabaseClient | null = null;

export class SupabaseTransientNetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SupabaseTransientNetworkError';
  }
}

export function isTransientNetworkError(message: string): boolean {
  return /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|UND_ERR_|AbortError|TimeoutError|network|socket|502 Bad Gateway|503 Service Unavailable|504 Gateway/i.test(
    message
  );
}

function formatFetchErrorDetail(err: unknown): string {
  if (!(err instanceof Error)) {
    return String(err);
  }
  const cause = (err as Error & { cause?: unknown }).cause;
  if (cause && typeof cause === 'object') {
    const c = cause as { code?: string; message?: string; errno?: string | number };
    const codePart = c.code ? `${c.code}` : '';
    const msgPart = c.message && c.message !== err.message ? c.message : '';
    const detail = [codePart, msgPart].filter(Boolean).join(': ');
    if (detail) {
      return `${err.message} (${detail})`;
    }
  }
  return err.message;
}

const resilientSupabaseFetch: typeof fetch = async (input, init) => {
  const method = String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const canRetry = method === 'GET' || method === 'HEAD';
  const maxAttempts = canRetry ? 3 : 1;
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const timeoutController = new AbortController();
    const timeoutId = setTimeout(() => timeoutController.abort(), 15_000);
    const callerSignal = init?.signal;
    const onCallerAbort = () => timeoutController.abort();
    if (callerSignal) {
      if (callerSignal.aborted) {
        clearTimeout(timeoutId);
        timeoutController.abort();
      } else {
        callerSignal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }

    try {
      const response = await fetch(input, {
        ...init,
        signal: timeoutController.signal,
      });
      if (canRetry && (response.status === 502 || response.status === 503 || response.status === 504) && attempt < maxAttempts - 1) {
        await response.body?.cancel().catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 350 * Math.pow(2, attempt)));
        continue;
      }
      return response;
    } catch (err) {
      lastError = err;
      if (callerSignal?.aborted) {
        throw err;
      }
      const detail = formatFetchErrorDetail(err);
      if (!canRetry || !isTransientNetworkError(detail) || attempt >= maxAttempts - 1) {
        throw new Error(detail);
      }
      await new Promise((resolve) => setTimeout(resolve, 350 * Math.pow(2, attempt)));
    } finally {
      clearTimeout(timeoutId);
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort);
      }
    }
  }

  throw new Error(formatFetchErrorDetail(lastError));
};

async function withNetworkRetry<T extends { error?: { message: string } | null }>(
  operation: () => PromiseLike<T>,
  attempts = 5
): Promise<T> {
  let lastResult: T | undefined;
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const result = await operation();
      if (!result.error || !isTransientNetworkError(result.error.message)) {
        return result;
      }
      lastResult = result;
    } catch (err) {
      const msg = formatFetchErrorDetail(err);
      if (!isTransientNetworkError(msg)) {
        throw err;
      }
      lastErr = new Error(msg);
    }
    if (i < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, 400 * Math.pow(2, i)));
    }
  }
  if (lastResult) return lastResult;
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export function getSupabaseConfig(): {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
  storageBucket: string;
} {
  const rawUrl = (process.env.SUPABASE_URL || '').trim();
  const cleanUrl = rawUrl.replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
  const bucket = (process.env.SUPABASE_STORAGE_BUCKET || '').trim() || 'evidence-vault';

  return {
    url: cleanUrl,
    anonKey: (process.env.SUPABASE_ANON_KEY || '').trim(),
    serviceRoleKey: (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
    storageBucket: bucket,
  };
}

export function hasPartialSupabaseConfig(): boolean {
  const { url, anonKey, serviceRoleKey } = getSupabaseConfig();
  return Boolean(url || anonKey || serviceRoleKey);
}

export function isSupabaseConfigured(): boolean {
  const { url, serviceRoleKey } = getSupabaseConfig();
  if (hasPartialSupabaseConfig() && (!url || !serviceRoleKey)) {
    throw new Error(
      'Incomplete Supabase configuration: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must both be set. Refusing silent SQLite fallback.'
    );
  }
  return Boolean(url && serviceRoleKey);
}

export function getSupabaseStorageBucket(): string {
  return getSupabaseConfig().storageBucket;
}

export function getSupabaseAdminClient(): SupabaseClient | null {
  if (!isSupabaseConfigured()) {
    return null;
  }
  if (!cachedAdminClient) {
    const { url, serviceRoleKey } = getSupabaseConfig();
    cachedAdminClient = createClient(url, serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
      global: {
        fetch: resilientSupabaseFetch,
      },
    });
  }
  return cachedAdminClient;
}

export function requireSupabaseAdmin(): SupabaseClient {
  const client = getSupabaseAdminClient();
  if (!client) {
    throw new Error('Supabase admin client is not configured.');
  }
  return client;
}

export function getSupabaseUserClient(accessToken?: string): SupabaseClient | null {
  const { url, anonKey } = getSupabaseConfig();
  if (!url || !anonKey) {
    return null;
  }
  return createClient(url, anonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    global: {
      fetch: resilientSupabaseFetch,
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
    },
  });
}

export async function assertSupabaseReady(): Promise<void> {
  if (!hasPartialSupabaseConfig()) {
    return;
  }
  const { url, anonKey, serviceRoleKey, storageBucket } = getSupabaseConfig();
  if (!url || !anonKey || !serviceRoleKey) {
    throw new Error(
      'Partial Supabase environment detected: SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY are all required.'
    );
  }

  const client = requireSupabaseAdmin();
  const { error: schemaErr } = await withNetworkRetry(() =>
    client.from('roles').select('id').limit(1)
  );
  if (schemaErr) {
    if (isTransientNetworkError(schemaErr.message)) {
      throw new SupabaseTransientNetworkError(
        `Supabase schema check unreachable (${schemaErr.message}). Silent fallback to SQLite is disabled.`
      );
    }
    throw new Error(
      `Supabase schema check failed (${schemaErr.message}). Apply supabase/migrations/001_initial_schema.sql first; silent fallback to SQLite is disabled.`
    );
  }

  const { data: bucket, error: bucketErr } = await withNetworkRetry(() =>
    client.storage.getBucket(storageBucket)
  );
  if (bucketErr || !bucket) {
    const msg = bucketErr?.message || 'not found';
    if (isTransientNetworkError(msg)) {
      throw new SupabaseTransientNetworkError(
        `Supabase private bucket "${storageBucket}" unreachable (${msg}). Silent fallback to SQLite is disabled.`
      );
    }
    throw new Error(
      `Supabase private bucket "${storageBucket}" check failed (${msg}).`
    );
  }
  if (bucket.public) {
    throw new Error(
      `Security error: Supabase storage bucket "${storageBucket}" is public! It must be private (public=false).`
    );
  }
}
