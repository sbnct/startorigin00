import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { createClient } from '@supabase/supabase-js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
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

function getSupabaseUrl(): string {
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

function getSupabaseAdmin() {
  const supabaseUrl = getSupabaseUrl();
  const secretKey = process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl || !secretKey) {
    throw new Error(
      'SUPABASE_URL and SUPABASE_SECRET_KEY must be set in environment Secrets.'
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

function signAdminToken(): string {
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

function verifyAdminToken(token: string | undefined | null): boolean {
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
    return parsed.role === 'admin' && typeof parsed.exp === 'number' && parsed.exp > Date.now();
  } catch {
    return false;
  }
}

function safePasswordMatch(input: string, expected: string): boolean {
  const a = Buffer.from(input);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function extractToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const token = extractToken(req);
  if (!verifyAdminToken(token)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  next();
}

interface AdminActor {
  isSubnocte: boolean;
  username: string | null;
}

async function resolveAdminActor(req: Request): Promise<AdminActor> {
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

async function startServer() {
  const app = express();
  app.use(express.json());

  app.post('/api/admin/login', (req: Request, res: Response) => {
    const expectedPassword = process.env.ADMIN_PASSWORD;
    if (!expectedPassword) {
      res.status(500).json({
        error: 'ADMIN_PASSWORD is not configured in environment Secrets.',
      });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!password || !safePasswordMatch(password, expectedPassword)) {
      res.status(401).json({ error: 'Invalid admin password.' });
      return;
    }

    const token = signAdminToken();
    res.json({ token });
  });

  app.get('/api/admin/session', async (req: Request, res: Response) => {
    const valid = verifyAdminToken(extractToken(req));
    const actor = valid
      ? await resolveAdminActor(req)
      : { isSubnocte: false, username: null };
    res.json({
      authenticated: valid,
      isSubnocte: actor.isSubnocte,
      actorUsername: actor.username,
    });
  });

  app.get('/api/admin/photos', requireAdmin, async (req: Request, res: Response) => {
    try {
      const supabaseAdmin = getSupabaseAdmin();
      const actor = await resolveAdminActor(req);

      let photosQuery = supabaseAdmin
        .from('photos')
        .select(
          `
          *,
          profiles:user_id (id, name, username, avatar_url)
        `
        )
        .order('created_at', { ascending: false })
        .limit(250);

      if (!actor.isSubnocte) {
        photosQuery = photosQuery.in('privacy', ['public', 'unlisted']);
      }

      const { data: photos, error } = await photosQuery;

      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      res.json({
        photos: photos || [],
        isSubnocte: actor.isSubnocte,
        actorUsername: actor.username,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load photos.',
      });
    }
  });

  app.delete('/api/admin/photos/:id', requireAdmin, async (req: Request, res: Response) => {
    const actor = await resolveAdminActor(req);
    if (!actor.isSubnocte) {
      res.status(403).json({
        error:
          'Thank you! You can screenshot this post and send it to subnocte, so he can delete it.',
      });
      return;
    }

    const photoId = req.params.id;
    if (!photoId) {
      res.status(400).json({ error: 'Photo ID is required.' });
      return;
    }

    try {
      const supabaseAdmin = getSupabaseAdmin();
      const { data: photoRow, error: fetchErr } = await supabaseAdmin
        .from('photos')
        .select('id, storage_path')
        .eq('id', photoId)
        .maybeSingle();

      if (fetchErr) {
        res.status(500).json({ error: fetchErr.message });
        return;
      }

      if (!photoRow) {
        res.status(404).json({ error: 'Photo not found.' });
        return;
      }

      if (photoRow.storage_path) {
        await supabaseAdmin.storage.from('photos').remove([photoRow.storage_path]);
      }

      const { error: deleteErr } = await supabaseAdmin
        .from('photos')
        .delete()
        .eq('id', photoId);

      if (deleteErr) {
        res.status(500).json({ error: deleteErr.message });
        return;
      }

      res.json({ deleted: true, id: photoId });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete photo.',
      });
    }
  });

  app.get('/api/admin/users', requireAdmin, async (req: Request, res: Response) => {
    try {
      const supabaseAdmin = getSupabaseAdmin();
      const actor = await resolveAdminActor(req);
      const connectionsFor =
        typeof req.query?.connectionsFor === 'string'
          ? req.query.connectionsFor.trim()
          : '';

      if (connectionsFor) {
        if (!actor.isSubnocte) {
          res.status(403).json({
            error: 'Only @subnocte can view user followers, following, and restricted lists.',
          });
          return;
        }

        const [followersRes, followingRes, restrictedRes] = await Promise.all([
          supabaseAdmin
            .from('subscriptions')
            .select(
              'subscriber_id, profiles:subscriber_id (id, name, username, avatar_url, is_verified)'
            )
            .eq('target_user_id', connectionsFor)
            .order('created_at', { ascending: false }),
          supabaseAdmin
            .from('subscriptions')
            .select(
              'target_user_id, profiles:target_user_id (id, name, username, avatar_url, is_verified)'
            )
            .eq('subscriber_id', connectionsFor)
            .order('created_at', { ascending: false }),
          supabaseAdmin
            .from('subscription_restrictions')
            .select(
              'restricted_user_id, profiles:restricted_user_id (id, name, username, avatar_url, is_verified)'
            )
            .eq('owner_id', connectionsFor)
            .order('created_at', { ascending: false }),
        ]);

        if (followersRes.error) {
          res.status(500).json({ error: followersRes.error.message });
          return;
        }
        if (followingRes.error) {
          res.status(500).json({ error: followingRes.error.message });
          return;
        }
        if (restrictedRes.error) {
          res.status(500).json({ error: restrictedRes.error.message });
          return;
        }

        const mapProfiles = (rows: unknown[] | null) =>
          (rows || [])
            .map((row) => (row as { profiles?: unknown })?.profiles)
            .filter(Boolean);

        res.json({
          userId: connectionsFor,
          followers: mapProfiles(followersRes.data),
          following: mapProfiles(followingRes.data),
          restricted: mapProfiles(restrictedRes.data),
        });
        return;
      }

      const { data: users, error } = await supabaseAdmin
        .from('profiles')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(500);

      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      res.json({
        users: users || [],
        isSubnocte: actor.isSubnocte,
        actorUsername: actor.username,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load users.',
      });
    }
  });

  app.post('/api/admin/users', requireAdmin, async (req: Request, res: Response) => {
    const actor = await resolveAdminActor(req);
    if (!actor.isSubnocte) {
      res.status(403).json({
        error: 'Only @subnocte can ban or unban users.',
      });
      return;
    }

    const body = (req.body || {}) as {
      userId?: unknown;
      unban?: unknown;
      permanent?: unknown;
      durationHours?: unknown;
      reason?: unknown;
    };

    const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
    if (!userId) {
      res.status(400).json({ error: 'User ID is required.' });
      return;
    }

    const unban = body.unban === true;
    const permanent = body.permanent === true;
    const durationHours = Number(body.durationHours);
    const reason =
      typeof body.reason === 'string' ? body.reason.trim().slice(0, 280) : '';

    let bannedUntilIso: string | null = null;
    let authBanDuration = 'none';

    if (!unban) {
      if (permanent) {
        const permanentHours = 876000; // 100 years
        bannedUntilIso = new Date(Date.now() + permanentHours * 3600_000).toISOString();
        authBanDuration = `${permanentHours}h`;
      } else {
        if (!Number.isFinite(durationHours) || durationHours <= 0) {
          res.status(400).json({ error: 'Enter a valid ban duration.' });
          return;
        }
        const clampedHours = Math.min(durationHours, 876000);
        const minutes = Math.max(1, Math.round(clampedHours * 60));
        bannedUntilIso = new Date(Date.now() + minutes * 60_000).toISOString();
        authBanDuration = `${minutes}m`;
      }
    }

    try {
      const supabaseAdmin = getSupabaseAdmin();

      const { data: updatedUser, error: profErr } = await supabaseAdmin
        .from('profiles')
        .update({
          banned_until: bannedUntilIso,
          ban_reason: unban ? '' : reason,
        })
        .eq('id', userId)
        .select('*')
        .maybeSingle();

      if (profErr) {
        if (profErr.message?.toLowerCase().includes('banned_until')) {
          res.status(400).json({
            error:
              'Ban columns are missing on profiles. Run the updated SQL script in your Supabase SQL Editor first.',
          });
          return;
        }
        res.status(500).json({ error: profErr.message });
        return;
      }

      if (!updatedUser) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }

      const { error: authErr } = await supabaseAdmin.auth.admin.updateUserById(
        userId,
        { ban_duration: authBanDuration }
      );

      if (authErr) {
        res.status(500).json({ error: authErr.message });
        return;
      }

      res.json({ user: updatedUser });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update ban status.',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`StartOrigin server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
