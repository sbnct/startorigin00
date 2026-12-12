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

function cleanEnvValue(value: string | undefined): string {
  if (!value) return '';
  return value.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

function getSupabaseUrl(): string {
  return (
    cleanEnvValue(process.env.SUPABASE_URL) ||
    cleanEnvValue(process.env.VITE_SUPABASE_URL) ||
    'https://axjxtwdmngewjksgfbtj.supabase.co'
  ).replace(/\/+$/, '');
}

function isNonJwtSupabaseKey(token: string): boolean {
  return token.startsWith('sb_publishable_') || token.startsWith('sb_secret_');
}

function createSupabaseSafeFetch(apiKey: string): typeof fetch {
  const cleanKey = cleanEnvValue(apiKey);
  return (input, init) => {
    const headers = new Headers(
      init?.headers || (input instanceof Request ? input.headers : undefined)
    );
    if (!headers.get('apikey')?.trim()) {
      headers.set('apikey', cleanKey);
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
  const secretKey =
    cleanEnvValue(process.env.SUPABASE_SECRET_KEY) ||
    cleanEnvValue(process.env.SUPABASE_SERVICE_ROLE_KEY);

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

const SUBNOCTE_PANEL_SALT = '2bddf96386c9b3013306016350bb03d5';
const SUBNOCTE_PANEL_HASH =
  'e5513ff20fc9bddb1b69fae1b4f9afc74eaebe60060cb9b3de5eafbcaa3aa1f70983977f94595f5e25181c003b4bd3b40ed7740e869790bcbcb610130defe856';

function verifySubnoctePanelPassword(input: string): boolean {
  if (!input) return false;
  const configured = cleanEnvValue(process.env.SUBNOCTE_PANEL_PASSWORD);
  if (configured) {
    return safePasswordMatch(input, configured);
  }
  const derived = crypto.scryptSync(input, SUBNOCTE_PANEL_SALT, 64);
  const expected = Buffer.from(SUBNOCTE_PANEL_HASH, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function signSubnocteToken(userId: string): string {
  const payload = JSON.stringify({
    role: 'subnocte',
    uid: userId,
    exp: Date.now() + 1000 * 60 * 60 * 12,
  });
  const encoded = Buffer.from(payload).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifySubnocteToken(
  token: string | undefined | null,
  expectedUserId?: string | null
): boolean {
  if (!token || !token.includes('.') || !expectedUserId) return false;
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
      uid?: string;
      exp?: number;
    };
    return (
      parsed.role === 'subnocte' &&
      typeof parsed.uid === 'string' &&
      parsed.uid === expectedUserId &&
      typeof parsed.exp === 'number' &&
      parsed.exp > Date.now()
    );
  } catch {
    return false;
  }
}

function isValidUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value
  );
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
  userId: string | null;
}

async function resolveAdminActor(req: Request): Promise<AdminActor> {
  const rawHeader = req.headers['x-supabase-token'];
  const supabaseToken = (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader)?.trim();
  if (!supabaseToken || isNonJwtSupabaseKey(supabaseToken)) {
    return { isSubnocte: false, username: null, userId: null };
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
      const supabaseUrl = getSupabaseUrl();
      const publicKey =
        cleanEnvValue(process.env.VITE_SUPABASE_ANON_KEY) ||
        cleanEnvValue(process.env.VITE_SUPABASE_PUBLISHABLE_KEY) ||
        cleanEnvValue(process.env.SUPABASE_ANON_KEY) ||
        cleanEnvValue(process.env.SUPABASE_PUBLISHABLE_KEY) ||
        (supabaseUrl === 'https://axjxtwdmngewjksgfbtj.supabase.co'
          ? 'sb_publishable__oMGtli9Ka5-q7og-WOE5g_W2_8vF4T'
          : '');
      if (publicKey) {
        const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, {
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
    }

    if (!verifiedUser?.id) {
      return { isSubnocte: false, username: null, userId: null };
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
    return { isSubnocte, username, userId: verifiedUser.id };
  } catch {
    return { isSubnocte: false, username: null, userId: null };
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

  app.post('/api/admin/subnocte-login', async (req: Request, res: Response) => {
    const actor = await resolveAdminActor(req);
    if (!actor.isSubnocte || !actor.userId) {
      res.status(403).json({
        error: 'Only @subnocte can access the Subnocte moderation panel.',
      });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!verifySubnoctePanelPassword(password)) {
      res.status(401).json({ error: 'Invalid Subnocte panel password.' });
      return;
    }

    const token = signSubnocteToken(actor.userId);
    res.json({ token, username: actor.username });
  });

  const isSubnocteReportsAuthorized = (token: string | null, actor: AdminActor) =>
    Boolean(
      actor.isSubnocte &&
        actor.userId &&
        (verifySubnocteToken(token, actor.userId) || verifyAdminToken(token))
    );

  const sendReportsDbError = (res: Response, err: { message?: string }) => {
    const msg = err.message || 'Database error.';
    if (msg.toLowerCase().includes('moderation_reports')) {
      res.status(400).json({
        error:
          'Moderation reports table is missing. Run the updated SQL script in your Supabase SQL Editor first.',
      });
      return;
    }
    res.status(500).json({ error: msg });
  };

  app.get('/api/admin/reports', async (req: Request, res: Response) => {
    const token = extractToken(req);
    const actor = await resolveAdminActor(req);
    if (!isSubnocteReportsAuthorized(token, actor)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const supabaseAdmin = getSupabaseAdmin();
      const inspectUserId =
        typeof req.query?.inspectUserId === 'string'
          ? req.query.inspectUserId.trim()
          : '';
      const inspectPhotoId =
        typeof req.query?.inspectPhotoId === 'string'
          ? req.query.inspectPhotoId.trim()
          : '';

      if (inspectUserId) {
        if (!isValidUuid(inspectUserId)) {
          res.status(400).json({ error: 'Invalid user ID.' });
          return;
        }

        const [profileRes, photosRes, followersRes, followingRes, restrictedRes] =
          await Promise.all([
            supabaseAdmin
              .from('profiles')
              .select('*')
              .eq('id', inspectUserId)
              .maybeSingle(),
            supabaseAdmin
              .from('photos')
              .select('*')
              .eq('user_id', inspectUserId)
              .order('created_at', { ascending: false })
              .limit(40),
            supabaseAdmin
              .from('subscriptions')
              .select(
                'subscriber_id, profiles:subscriber_id (id, name, username, avatar_url, is_verified)'
              )
              .eq('target_user_id', inspectUserId)
              .order('created_at', { ascending: false }),
            supabaseAdmin
              .from('subscriptions')
              .select(
                'target_user_id, profiles:target_user_id (id, name, username, avatar_url, is_verified)'
              )
              .eq('subscriber_id', inspectUserId)
              .order('created_at', { ascending: false }),
            supabaseAdmin
              .from('subscription_restrictions')
              .select(
                'restricted_user_id, profiles:restricted_user_id (id, name, username, avatar_url, is_verified)'
              )
              .eq('owner_id', inspectUserId)
              .order('created_at', { ascending: false }),
          ]);

        if (profileRes.error) {
          res.status(500).json({ error: profileRes.error.message });
          return;
        }
        if (!profileRes.data) {
          res.status(404).json({ error: 'User not found.' });
          return;
        }

        const mapProfiles = (rows: unknown[] | null) =>
          (rows || [])
            .map((row) => (row as { profiles?: unknown })?.profiles)
            .filter(Boolean);

        res.json({
          user: profileRes.data,
          photos: photosRes.data || [],
          followers: mapProfiles(followersRes.data),
          following: mapProfiles(followingRes.data),
          restricted: mapProfiles(restrictedRes.data),
        });
        return;
      }

      if (inspectPhotoId) {
        if (!isValidUuid(inspectPhotoId)) {
          res.status(400).json({ error: 'Invalid photo ID.' });
          return;
        }

        const { data: photo, error } = await supabaseAdmin
          .from('photos')
          .select(
            `
            *,
            profiles:user_id (id, name, username, avatar_url, is_verified, banned_until, ban_reason)
          `
          )
          .eq('id', inspectPhotoId)
          .maybeSingle();

        if (error) {
          res.status(500).json({ error: error.message });
          return;
        }
        if (!photo) {
          res.status(404).json({ error: 'Post not found (it may already be deleted).' });
          return;
        }

        res.json({ photo });
        return;
      }

      const { data: rows, error } = await supabaseAdmin
        .from('moderation_reports')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(200);

      if (error) {
        sendReportsDbError(res, error);
        return;
      }

      const reports = (rows || []) as Array<Record<string, unknown>>;
      const userIds = Array.from(
        new Set(
          reports
            .map((r) => r.target_user_id)
            .filter((v): v is string => typeof v === 'string' && v.length > 0)
        )
      );
      const photoIds = Array.from(
        new Set(
          reports
            .map((r) => r.target_photo_id)
            .filter((v): v is string => typeof v === 'string' && v.length > 0)
        )
      );

      const [usersRes, photosRes] = await Promise.all([
        userIds.length > 0
          ? supabaseAdmin
              .from('profiles')
              .select(
                'id, name, username, email, bio, avatar_url, is_verified, banned_until, ban_reason, created_at'
              )
              .in('id', userIds)
          : Promise.resolve({ data: [], error: null }),
        photoIds.length > 0
          ? supabaseAdmin
              .from('photos')
              .select(
                `
                *,
                profiles:user_id (id, name, username, avatar_url, is_verified)
              `
              )
              .in('id', photoIds)
          : Promise.resolve({ data: [], error: null }),
      ]);

      const userMap = new Map<string, unknown>();
      for (const u of usersRes.data || []) {
        userMap.set((u as { id: string }).id, u);
      }
      const photoMap = new Map<string, unknown>();
      for (const p of photosRes.data || []) {
        photoMap.set((p as { id: string }).id, p);
      }

      const enriched = reports
        .map((r) => ({
          ...r,
          target_user:
            typeof r.target_user_id === 'string'
              ? userMap.get(r.target_user_id) || null
              : null,
          target_photo:
            typeof r.target_photo_id === 'string'
              ? photoMap.get(r.target_photo_id) || null
              : null,
        }))
        .sort((a, b) => {
          const aPending = (a as { status?: string }).status === 'pending' ? 0 : 1;
          const bPending = (b as { status?: string }).status === 'pending' ? 0 : 1;
          if (aPending !== bPending) return aPending - bPending;
          const aTime = new Date(String((a as { created_at?: string }).created_at || '')).getTime();
          const bTime = new Date(String((b as { created_at?: string }).created_at || '')).getTime();
          return bTime - aTime;
        });

      res.json({ reports: enriched });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load reports.',
      });
    }
  });

  app.post('/api/admin/reports', requireAdmin, async (req: Request, res: Response) => {
    const actor = await resolveAdminActor(req);
    const body = (req.body || {}) as Record<string, unknown>;
    const reportType =
      body.reportType === 'delete_post' ||
      body.reportType === 'ban_user' ||
      body.reportType === 'unban_user'
        ? body.reportType
        : null;
    const reason =
      typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';

    if (!reportType) {
      res.status(400).json({ error: 'Valid report type is required.' });
      return;
    }
    if (!reason) {
      res.status(400).json({ error: 'Please write a reason for @subnocte.' });
      return;
    }

    const moderatorUsername =
      actor.username && actor.username.trim() ? actor.username.trim() : 'Moderator';

    try {
      const supabaseAdmin = getSupabaseAdmin();

      if (reportType === 'delete_post') {
        const targetPhotoId =
          typeof body.targetPhotoId === 'string' ? body.targetPhotoId.trim() : '';
        if (!isValidUuid(targetPhotoId)) {
          res.status(400).json({ error: 'Valid photo ID is required.' });
          return;
        }

        const { data: photoRow, error: photoErr } = await supabaseAdmin
          .from('photos')
          .select('id, user_id, title, image_url, privacy, photo_date, created_at')
          .eq('id', targetPhotoId)
          .maybeSingle();

        if (photoErr) {
          res.status(500).json({ error: photoErr.message });
          return;
        }
        if (!photoRow) {
          res.status(404).json({ error: 'Post not found.' });
          return;
        }

        const { data: inserted, error: insertErr } = await supabaseAdmin
          .from('moderation_reports')
          .insert({
            report_type: 'delete_post',
            status: 'pending',
            reason,
            moderator_username: moderatorUsername,
            moderator_user_id: actor.userId,
            target_photo_id: photoRow.id,
            target_user_id: photoRow.user_id,
            photo_snapshot: {
              id: photoRow.id,
              title: photoRow.title,
              image_url: photoRow.image_url,
              privacy: photoRow.privacy,
              photo_date: photoRow.photo_date,
              created_at: photoRow.created_at,
            },
          })
          .select('*')
          .single();

        if (insertErr) {
          sendReportsDbError(res, insertErr);
          return;
        }

        res.status(201).json({ report: inserted });
        return;
      }

      const targetUserId =
        typeof body.targetUserId === 'string' ? body.targetUserId.trim() : '';
      if (!isValidUuid(targetUserId)) {
        res.status(400).json({ error: 'Valid user ID is required.' });
        return;
      }

      const { data: targetUser, error: userErr } = await supabaseAdmin
        .from('profiles')
        .select('id, username, banned_until')
        .eq('id', targetUserId)
        .maybeSingle();

      if (userErr) {
        res.status(500).json({ error: userErr.message });
        return;
      }
      if (!targetUser) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }

      if (reportType === 'unban_user') {
        const bannedUntilTs = targetUser.banned_until
          ? new Date(targetUser.banned_until).getTime()
          : 0;
        if (!Number.isFinite(bannedUntilTs) || bannedUntilTs <= Date.now()) {
          res.status(400).json({ error: 'This user is not currently banned.' });
          return;
        }

        const { data: inserted, error: insertErr } = await supabaseAdmin
          .from('moderation_reports')
          .insert({
            report_type: 'unban_user',
            status: 'pending',
            reason,
            moderator_username: moderatorUsername,
            moderator_user_id: actor.userId,
            target_user_id: targetUser.id,
            ban_duration_hours: null,
            ban_permanent: false,
          })
          .select('*')
          .single();

        if (insertErr) {
          sendReportsDbError(res, insertErr);
          return;
        }

        res.status(201).json({ report: inserted });
        return;
      }

      if (targetUser.username.trim().toLowerCase() === 'subnocte') {
        res.status(400).json({ error: 'Cannot create a ban report for @subnocte.' });
        return;
      }

      const permanent = body.permanent === true;
      const durationHoursRaw = Number(body.durationHours);
      let banDurationHours: number | null = null;
      if (!permanent) {
        if (!Number.isFinite(durationHoursRaw) || durationHoursRaw <= 0) {
          res.status(400).json({ error: 'Enter a valid ban duration.' });
          return;
        }
        banDurationHours = Math.min(Math.max(1, Math.round(durationHoursRaw)), 876000);
      }

      const { data: inserted, error: insertErr } = await supabaseAdmin
        .from('moderation_reports')
        .insert({
          report_type: 'ban_user',
          status: 'pending',
          reason,
          moderator_username: moderatorUsername,
          moderator_user_id: actor.userId,
          target_user_id: targetUser.id,
          ban_duration_hours: banDurationHours,
          ban_permanent: permanent,
        })
        .select('*')
        .single();

      if (insertErr) {
        sendReportsDbError(res, insertErr);
        return;
      }

      res.status(201).json({ report: inserted });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to submit report.',
      });
    }
  });

  app.patch('/api/admin/reports', async (req: Request, res: Response) => {
    const token = extractToken(req);
    const actor = await resolveAdminActor(req);
    if (!isSubnocteReportsAuthorized(token, actor)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const reportId = typeof body.reportId === 'string' ? body.reportId.trim() : '';
    const decision =
      body.decision === 'accept' || body.decision === 'decline' ? body.decision : null;

    if (!isValidUuid(reportId) || !decision) {
      res.status(400).json({ error: 'Valid report ID and decision are required.' });
      return;
    }

    try {
      const supabaseAdmin = getSupabaseAdmin();
      const { data: reportRow, error: fetchErr } = await supabaseAdmin
        .from('moderation_reports')
        .select('*')
        .eq('id', reportId)
        .maybeSingle();

      if (fetchErr) {
        sendReportsDbError(res, fetchErr);
        return;
      }
      if (!reportRow) {
        res.status(404).json({ error: 'Report not found.' });
        return;
      }
      if (reportRow.status !== 'pending') {
        res.status(409).json({ error: 'This report has already been resolved.' });
        return;
      }

      const resolvedAt = new Date().toISOString();

      if (decision === 'decline') {
        const { data: updated, error: updateErr } = await supabaseAdmin
          .from('moderation_reports')
          .update({
            status: 'declined',
            resolved_by: actor.userId,
            resolved_at: resolvedAt,
          })
          .eq('id', reportId)
          .select('*')
          .single();

        if (updateErr) {
          res.status(500).json({ error: updateErr.message });
          return;
        }
        res.json({ report: updated });
        return;
      }

      if (reportRow.report_type === 'delete_post') {
        if (reportRow.target_photo_id) {
          const { data: photoRow, error: photoFetchErr } = await supabaseAdmin
            .from('photos')
            .select('id, storage_path')
            .eq('id', reportRow.target_photo_id)
            .maybeSingle();

          if (photoFetchErr) {
            res.status(500).json({ error: photoFetchErr.message });
            return;
          }

          if (photoRow) {
            if (photoRow.storage_path) {
              await supabaseAdmin.storage
                .from('photos')
                .remove([photoRow.storage_path]);
            }
            const { error: deleteErr } = await supabaseAdmin
              .from('photos')
              .delete()
              .eq('id', photoRow.id);

            if (deleteErr) {
              res.status(500).json({ error: deleteErr.message });
              return;
            }
          }
        }
      } else if (reportRow.report_type === 'ban_user') {
        const targetUserId = reportRow.target_user_id;
        if (!targetUserId) {
          res.status(400).json({ error: 'Report has no target user.' });
          return;
        }

        const { data: targetProfile } = await supabaseAdmin
          .from('profiles')
          .select('id, username')
          .eq('id', targetUserId)
          .maybeSingle();

        if (!targetProfile) {
          res.status(404).json({ error: 'Target user not found.' });
          return;
        }
        if (targetProfile.username.trim().toLowerCase() === 'subnocte') {
          res.status(400).json({ error: 'Cannot ban @subnocte.' });
          return;
        }

        const usePermanent =
          typeof body.permanent === 'boolean'
            ? body.permanent
            : Boolean(reportRow.ban_permanent);
        const overrideHours = Number(body.durationHours);
        const hours =
          Number.isFinite(overrideHours) && overrideHours > 0
            ? Math.min(overrideHours, 876000)
            : Number(reportRow.ban_duration_hours) > 0
            ? Math.min(Number(reportRow.ban_duration_hours), 876000)
            : 24;

        let bannedUntilIso: string;
        let authBanDuration: string;
        if (usePermanent) {
          const permanentHours = 876000;
          bannedUntilIso = new Date(
            Date.now() + permanentHours * 3600_000
          ).toISOString();
          authBanDuration = `${permanentHours}h`;
        } else {
          const minutes = Math.max(1, Math.round(hours * 60));
          bannedUntilIso = new Date(Date.now() + minutes * 60_000).toISOString();
          authBanDuration = `${minutes}m`;
        }

        const banReason = (
          typeof body.reason === 'string' && body.reason.trim()
            ? body.reason.trim()
            : String(reportRow.reason || '')
        ).slice(0, 280);

        const { error: profErr } = await supabaseAdmin
          .from('profiles')
          .update({
            banned_until: bannedUntilIso,
            ban_reason: banReason,
          })
          .eq('id', targetUserId);

        if (profErr) {
          res.status(500).json({ error: profErr.message });
          return;
        }

        const { error: authErr } = await supabaseAdmin.auth.admin.updateUserById(
          targetUserId,
          { ban_duration: authBanDuration }
        );
        if (authErr) {
          res.status(500).json({ error: authErr.message });
          return;
        }
      } else if (reportRow.report_type === 'unban_user') {
        const targetUserId = reportRow.target_user_id;
        if (!targetUserId) {
          res.status(400).json({ error: 'Report has no target user.' });
          return;
        }

        const { data: targetProfile } = await supabaseAdmin
          .from('profiles')
          .select('id')
          .eq('id', targetUserId)
          .maybeSingle();

        if (!targetProfile) {
          res.status(404).json({ error: 'Target user not found.' });
          return;
        }

        const { error: profErr } = await supabaseAdmin
          .from('profiles')
          .update({
            banned_until: null,
            ban_reason: '',
          })
          .eq('id', targetUserId);

        if (profErr) {
          res.status(500).json({ error: profErr.message });
          return;
        }

        const { error: authErr } = await supabaseAdmin.auth.admin.updateUserById(
          targetUserId,
          { ban_duration: 'none' }
        );
        if (authErr) {
          res.status(500).json({ error: authErr.message });
          return;
        }
      }

      const { data: updated, error: updateErr } = await supabaseAdmin
        .from('moderation_reports')
        .update({
          status: 'accepted',
          resolved_by: actor.userId,
          resolved_at: resolvedAt,
        })
        .eq('id', reportId)
        .select('*')
        .single();

      if (updateErr) {
        res.status(500).json({ error: updateErr.message });
        return;
      }

      res.json({ report: updated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to resolve report.',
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
