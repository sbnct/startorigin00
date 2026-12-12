import {
  ApiRequestLike,
  ApiResponseLike,
  extractToken,
  formatModBannedError,
  getSupabaseAdmin,
  isValidUuid,
  parseJsonBody,
  resolveAdminActor,
  verifyAdminToken,
} from '../_admin.js';

export default async function handler(req: ApiRequestLike, res: ApiResponseLike) {
  const token = extractToken(req);
  if (!verifyAdminToken(token)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  const actor = await resolveAdminActor(req);
  if (actor.isModBanned) {
    res.status(403).json({
      error: formatModBannedError(actor),
      modBanned: true,
      modBannedUntil: actor.modBannedUntil,
      modBanReason: actor.modBanReason,
    });
    return;
  }

  if (req.method === 'GET') {
    try {
      const supabaseAdmin = getSupabaseAdmin();
      const rawConn = req.query?.connectionsFor;
      let connectionsFor = (
        Array.isArray(rawConn) ? rawConn[0] : rawConn || ''
      ).trim();

      if (!connectionsFor && req.url) {
        try {
          const parsedUrl = new URL(req.url, 'http://localhost');
          connectionsFor = (
            parsedUrl.searchParams.get('connectionsFor') || ''
          ).trim();
        } catch {
          // ignore
        }
      }

      if (connectionsFor) {
        if (!actor.isSubnocte) {
          res.status(403).json({
            error:
              'Only @subnocte can view user followers, following, and restricted lists.',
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

        res.status(200).json({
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

      res.status(200).json({
        users: users || [],
        isSubnocte: actor.isSubnocte,
        isW1nterxd: actor.isW1nterxd,
        isGgez: actor.isGgez,
        isLeadMod: actor.isLeadMod,
        canModerateDirect: actor.canModerateDirect,
        actorUsername: actor.username,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load users.',
      });
    }
    return;
  }

  if (req.method === 'POST') {
    const body = parseJsonBody(req);
    const userId = typeof body.userId === 'string' ? body.userId.trim() : '';
    if (!userId || !isValidUuid(userId)) {
      res.status(400).json({ error: 'Valid User ID is required.' });
      return;
    }

    const isModBanRequest = body.modBan === true || body.modUnban === true;

    if (isModBanRequest) {
      if (!actor.isSubnocte) {
        res.status(403).json({
          error: 'Only @subnocte can ban or unban moderators.',
        });
        return;
      }

      const modUnban = body.modUnban === true;
      const permanent = body.permanent === true;
      const durationHours = Number(body.durationHours);
      const reason =
        typeof body.reason === 'string' ? body.reason.trim().slice(0, 280) : '';

      let modBannedUntilIso: string | null = null;
      if (!modUnban) {
        if (permanent) {
          modBannedUntilIso = new Date(
            Date.now() + 876000 * 3600_000
          ).toISOString();
        } else {
          if (!Number.isFinite(durationHours) || durationHours <= 0) {
            res.status(400).json({ error: 'Enter a valid moderator ban duration.' });
            return;
          }
          const clampedHours = Math.min(durationHours, 876000);
          const minutes = Math.max(1, Math.round(clampedHours * 60));
          modBannedUntilIso = new Date(Date.now() + minutes * 60_000).toISOString();
        }
      }

      try {
        const supabaseAdmin = getSupabaseAdmin();
        const { data: targetProfile } = await supabaseAdmin
          .from('profiles')
          .select('id, username')
          .eq('id', userId)
          .maybeSingle();

        if (!targetProfile) {
          res.status(404).json({ error: 'User not found.' });
          return;
        }
        if (targetProfile.username.trim().toLowerCase() === 'subnocte') {
          res.status(400).json({ error: 'Cannot moderation-ban @subnocte.' });
          return;
        }

        const { data: updatedUser, error: profErr } = await supabaseAdmin
          .from('profiles')
          .update({
            mod_banned_until: modBannedUntilIso,
            mod_ban_reason: modUnban ? '' : reason,
          })
          .eq('id', userId)
          .select('*')
          .maybeSingle();

        if (profErr) {
          if (profErr.message?.toLowerCase().includes('mod_banned_until')) {
            res.status(400).json({
              error:
                'Moderator ban columns are missing on profiles. Run the updated SQL script in your Supabase SQL Editor first.',
            });
            return;
          }
          res.status(500).json({ error: profErr.message });
          return;
        }

        res.status(200).json({ user: updatedUser });
      } catch (err) {
        res.status(500).json({
          error:
            err instanceof Error ? err.message : 'Failed to update moderator status.',
        });
      }
      return;
    }

    if (!actor.canModerateDirect) {
      res.status(403).json({
        error: 'Only @subnocte, @w1nterxd, and @ggez can ban or unban users.',
      });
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
        const permanentHours = 876000;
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

      const { data: targetProfile } = await supabaseAdmin
        .from('profiles')
        .select('id, username')
        .eq('id', userId)
        .maybeSingle();

      if (!targetProfile) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }
      if (!unban && targetProfile.username.trim().toLowerCase() === 'subnocte') {
        res.status(400).json({ error: 'Cannot ban @subnocte.' });
        return;
      }
      if (!unban && actor.userId && targetProfile.id === actor.userId) {
        res.status(400).json({ error: 'Cannot ban your own account.' });
        return;
      }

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

      res.status(200).json({ user: updatedUser });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update ban status.',
      });
    }
    return;
  }

  res.status(405).json({ error: 'Method not allowed.' });
}
