import dns from 'dns';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

try {
  dns.setDefaultResultOrder('ipv4first');
} catch {
  // Ignore on runtimes that do not support setDefaultResultOrder
}

let cachedAdminClient: SupabaseClient | null = null;

function isTransientNetworkError(message: string): boolean {
  return /fetch failed|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|network|socket/i.test(
    message
  );
}

async function withNetworkRetry<T extends { error?: { message: string } | null }>(
  operation: () => PromiseLike<T>,
  attempts = 4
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
      const msg = err instanceof Error ? err.message : String(err);
      if (!isTransientNetworkError(msg)) {
        throw err;
      }
      lastErr = err;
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
    throw new Error(
      `Supabase schema check failed (${schemaErr.message}). Apply supabase/migrations/001_initial_schema.sql first; silent fallback to SQLite is disabled.`
    );
  }

  const { data: bucket, error: bucketErr } = await withNetworkRetry(() =>
    client.storage.getBucket(storageBucket)
  );
  if (bucketErr || !bucket) {
    throw new Error(
      `Supabase private bucket "${storageBucket}" check failed (${bucketErr?.message || 'not found'}).`
    );
  }
  if (bucket.public) {
    throw new Error(
      `Security error: Supabase storage bucket "${storageBucket}" is public! It must be private (public=false).`
    );
  }
}
