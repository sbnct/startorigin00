import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

export interface ApiRequestLike {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
  url?: string;
}

export interface ApiResponseLike {
  status: (code: number) => ApiResponseLike;
  json: (data: unknown) => void;
}

const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(32).toString('hex');

function getTokenSecret(): Buffer {
  const seed =
    process.env.SUPABASE_SECRET_KEY ||
    process.env.ADMIN_PASSWORD ||
    EPHEMERAL_FALLBACK_KEY;
  return crypto
    .createHash('sha256')
    .update(`startorigin-admin:${seed}`)
    .digest();
}

export function getSupabaseUrl(): string {
  return (
    process.env.SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    'https://axjxtwdmngewjksgfbtj.supabase.co'
  )
    .trim()
    .replace(/\/+$/, '');
}

function isNonJwtSupabaseKey(token: string): boolean {
  return token.startsWith('sb_publishable_') || token.startsWith('sb_secret_');
}

function createSupabaseSafeFetch(apiKey: string): typeof fetch {
  return (input, init) => {
    const headers = new Headers(
      init?.headers || (input instanceof Request ? input.headers : undefined)
    );
    if (!headers.has('apikey')) {
      headers.set('apikey', apiKey);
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
}

export function getSupabaseAdmin() {
  const supabaseUrl = getSupabaseUrl();
  const secretKey = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !secretKey) {
    throw new Error(
      'SUPABASE_URL and SUPABASE_SECRET_KEY must be set in environment variables.'
    );
  }

  return createClient(supabaseUrl, secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
    global: {
      fetch: createSupabaseSafeFetch(secretKey),
    },
  });
}

export function signAdminToken(): string {
  const payload = JSON.stringify({
    role: 'admin',
    exp: Date.now() + 1000 * 60 * 60 * 12,
  });
  const encoded = Buffer.from(payload).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyAdminToken(token: string | undefined | null): boolean {
  if (!token || !token.includes('.')) return false;
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return false;

  const expectedSig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length) return false;
  if (!crypto.timingSafeEqual(sigBuf, expectedBuf)) return false;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      role?: string;
      exp?: number;
    };
    return (
      parsed.role === 'admin' &&
      typeof parsed.exp === 'number' &&
      parsed.exp > Date.now()
    );
  } catch {
    return false;
  }
}

export function safePasswordMatch(input: string, expected: string): boolean {
  const a = Buffer.from(input);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function extractToken(req: ApiRequestLike): string | null {
  const rawHeader = req.headers.authorization;
  const authHeader = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

export function parseJsonBody(req: ApiRequestLike): Record<string, unknown> {
  if (!req.body) return {};
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  if (typeof req.body === 'object') {
    return req.body as Record<string, unknown>;
  }
  return {};
}

export interface AdminActor {
  isSubnocte: boolean;
  username: string | null;
}

export async function resolveAdminActor(req: ApiRequestLike): Promise<AdminActor> {
  const rawHeader = req.headers['x-supabase-token'];
  const supabaseToken = (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader)?.trim();
  if (!supabaseToken || isNonJwtSupabaseKey(supabaseToken)) {
    return { isSubnocte: false, username: null };
  }

  try {
    const supabaseAdmin = getSupabaseAdmin();
    let verifiedUser: {
      id: string;
      user_metadata?: Record<string, unknown>;
    } | null = null;

    const { data, error } = await supabaseAdmin.auth.getUser(supabaseToken);
    if (!error && data?.user) {
      verifiedUser = data.user;
    } else {
      const publicKey = (
        process.env.VITE_SUPABASE_ANON_KEY ||
        process.env.SUPABASE_ANON_KEY ||
        'sb_publishable__oMGtli9Ka5-q7og-WOE5g_W2_8vF4T'
      ).trim();
      const userRes = await fetch(`${getSupabaseUrl()}/auth/v1/user`, {
        headers: {
          apikey: publicKey,
          Authorization: `Bearer ${supabaseToken}`,
        },
      });
      if (userRes.ok) {
        const userJson = (await userRes.json()) as {
          id?: string;
          user_metadata?: Record<string, unknown>;
        };
        if (userJson?.id) {
          verifiedUser = {
            id: userJson.id,
            user_metadata: userJson.user_metadata,
          };
        }
      }
    }

    if (!verifiedUser?.id) {
      return { isSubnocte: false, username: null };
    }

    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('username')
      .eq('id', verifiedUser.id)
      .maybeSingle();

    const metaUsername =
      typeof verifiedUser.user_metadata?.username === 'string'
        ? verifiedUser.user_metadata.username
        : null;
    const username =
      typeof profile?.username === 'string' && profile.username.trim()
        ? profile.username
        : metaUsername;
    const isSubnocte = Boolean(
      username && username.trim().toLowerCase() === 'subnocte'
    );
    return { isSubnocte, username };
  } catch {
    return { isSubnocte: false, username: null };
  }
}
