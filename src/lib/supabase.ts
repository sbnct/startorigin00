import { createClient } from '@supabase/supabase-js';

const SUPABASE_URL =
  import.meta.env.VITE_SUPABASE_URL || 'https://axjxtwdmngewjksgfbtj.supabase.co';

const SUPABASE_PUBLISHABLE_KEY =
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  'sb_publishable__oMGtli9Ka5-q7og-WOE5g_W2_8vF4T';

const isNonJwtSupabaseKey = (token: string): boolean =>
  token.startsWith('sb_publishable_') || token.startsWith('sb_secret_');

const supabaseSafeFetch: typeof fetch = (input, init) => {
  const headers = new Headers(
    init?.headers || (input instanceof Request ? input.headers : undefined)
  );

  if (!headers.has('apikey')) {
    headers.set('apikey', SUPABASE_PUBLISHABLE_KEY);
  }

  const authHeader = headers.get('Authorization');
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    const bearerValue = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!bearerValue || isNonJwtSupabaseKey(bearerValue)) {
      headers.delete('Authorization');
    }
  }

  return fetch(input, { ...init, headers });
};

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
  global: {
    fetch: supabaseSafeFetch,
  },
});

export const SUPABASE_PROJECT_URL = SUPABASE_URL;
