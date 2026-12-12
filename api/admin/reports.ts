import {
  AdminActor,
  ApiRequestLike,
  ApiResponseLike,
  extractToken,
  formatModBannedError,
  getSupabaseAdmin,
  isValidUuid,
  parseJsonBody,
  resolveAdminActor,
  verifyAdminToken,
  verifySubnocteToken,
} from '../_admin.js';

function getQueryParam(req: ApiRequestLike, name: string): string {
  const raw = req.query?.[name];
  const fromQuery = (Array.isArray(raw) ? raw[0] : raw || '').trim();
  if (fromQuery) return fromQuery;
  if (req.url) {
    try {
      const parsed = new URL(req.url, 'http://localhost');
      return (parsed.searchParams.get(name) || '').trim();
    } catch {
      return '';
    }
  }
  return '';
}

function isReviewerAuthorized(token: string | null, actor: AdminActor): boolean {
  if (!actor.canModerateDirect || actor.isModBanned || !actor.userId) return false;
  return verifySubnocteToken(token, actor.userId) || verifyAdminToken(token);
}

function isPublicOrUnlisted(privacy: unknown): boolean {
  return privacy === 'public' || privacy === 'unlisted';
}

function handleReportsDbError(res: ApiResponseLike, err: { message?: string }) {
  const msg = err.message || 'Database error.';
  if (msg.toLowerCase().includes('moderation_reports')) {
    res.status(400).json({
      error:
        'Moderation reports table is missing. Run the updated SQL script in your Supabase SQL Editor first.',
    });
    return;
  }
  res.status(500).json({ error: msg });
}

export default async function handler(req: ApiRequestLike, res: ApiResponseLike) {
  const token = extractToken(req);

  if (req.method === 'GET') {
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
    if (!isReviewerAuthorized(token, actor)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const supabaseAdmin = getSupabaseAdmin();
      const inspectUserId = getQueryParam(req, 'inspectUserId');
      const inspectPhotoId = getQueryParam(req, 'inspectPhotoId');

      if (inspectUserId) {
        if (!isValidUuid(inspectUserId)) {
          res.status(400).json({ error: 'Invalid user ID.' });
          return;
        }

        let photosQuery = supabaseAdmin
          .from('photos')
          .select('*')
          .eq('user_id', inspectUserId)
          .order('created_at', { ascending: false })
          .limit(40);
        if (!actor.isSubnocte) {
          photosQuery = photosQuery.in('privacy', ['public', 'unlisted']);
        }

        const [profileRes, photosRes, followersRes, followingRes, restrictedRes] =
          await Promise.all([
            supabaseAdmin
              .from('profiles')
              .select('*')
              .eq('id', inspectUserId)
              .maybeSingle(),
            photosQuery,
            actor.isSubnocte
              ? supabaseAdmin
                  .from('subscriptions')
                  .select(
                    'subscriber_id, profiles:subscriber_id (id, name, username, avatar_url, is_verified)'
                  )
                  .eq('target_user_id', inspectUserId)
                  .order('created_at', { ascending: false })
              : Promise.resolve({ data: [], error: null }),
            actor.isSubnocte
              ? supabaseAdmin
                  .from('subscriptions')
                  .select(
                    'target_user_id, profiles:target_user_id (id, name, username, avatar_url, is_verified)'
                  )
                  .eq('subscriber_id', inspectUserId)
                  .order('created_at', { ascending: false })
              : Promise.resolve({ data: [], error: null }),
            actor.isSubnocte
              ? supabaseAdmin
                  .from('subscription_restrictions')
                  .select(
                    'restricted_user_id, profiles:restricted_user_id (id, name, username, avatar_url, is_verified)'
                  )
                  .eq('owner_id', inspectUserId)
                  .order('created_at', { ascending: false })
              : Promise.resolve({ data: [], error: null }),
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

        res.status(200).json({
          user: profileRes.data,
          photos: photosRes.data || [],
          followers: actor.isSubnocte ? mapProfiles(followersRes.data) : [],
          following: actor.isSubnocte ? mapProfiles(followingRes.data) : [],
          restricted: actor.isSubnocte ? mapProfiles(restrictedRes.data) : [],
          canViewConnections: actor.isSubnocte,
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
        if (!actor.isSubnocte && !isPublicOrUnlisted(photo.privacy)) {
          res.status(403).json({
            error: 'Only @subnocte can view private, limited, or followers-only photos.',
          });
          return;
        }

        res.status(200).json({ photo });
        return;
      }

      const { data: rows, error } = await supabaseAdmin
        .from('moderation_reports')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(200);

      if (error) {
        handleReportsDbError(res, error);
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
        .map((r) => {
          const targetPhoto =
            typeof r.target_photo_id === 'string'
              ? (photoMap.get(r.target_photo_id) as Record<string, unknown> | undefined) ||
                null
              : null;
          const snapshot = (r.photo_snapshot as Record<string, unknown> | null) || null;
          const effectivePrivacy = targetPhoto?.privacy ?? snapshot?.privacy;
          const photoRestricted =
            !actor.isSubnocte &&
            Boolean(effectivePrivacy) &&
            !isPublicOrUnlisted(effectivePrivacy);

          return {
            ...r,
            photo_restricted: photoRestricted,
            photo_snapshot: photoRestricted
              ? {
                  ...(snapshot || {}),
                  image_url: '',
                  title: 'Private / Restricted Post (@subnocte only)',
                }
              : snapshot,
            target_user:
              typeof r.target_user_id === 'string'
                ? userMap.get(r.target_user_id) || null
                : null,
            target_photo: photoRestricted ? null : targetPhoto,
          };
        })
        .sort((a, b) => {
          const aPending = (a as { status?: string }).status === 'pending' ? 0 : 1;
          const bPending = (b as { status?: string }).status === 'pending' ? 0 : 1;
          if (aPending !== bPending) return aPending - bPending;
          const aTime = new Date(String((a as { created_at?: string }).created_at || '')).getTime();
          const bTime = new Date(String((b as { created_at?: string }).created_at || '')).getTime();
          return bTime - aTime;
        });

      res.status(200).json({
        reports: enriched,
        isSubnocte: actor.isSubnocte,
        isW1nterxd: actor.isW1nterxd,
        isGgez: actor.isGgez,
        isLeadMod: actor.isLeadMod,
        actorUsername: actor.username,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to load reports.',
      });
    }
    return;
  }

  if (req.method === 'POST') {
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
    const body = parseJsonBody(req);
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
          handleReportsDbError(res, insertErr);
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
          handleReportsDbError(res, insertErr);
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
        handleReportsDbError(res, insertErr);
        return;
      }

      res.status(201).json({ report: inserted });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to submit report.',
      });
    }
    return;
  }

  if (req.method === 'PATCH') {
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
    if (!isReviewerAuthorized(token, actor)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const body = parseJsonBody(req);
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
        handleReportsDbError(res, fetchErr);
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
        res.status(200).json({ report: updated });
        return;
      }

      if (reportRow.report_type === 'delete_post') {
        if (reportRow.target_photo_id) {
          const { data: photoRow, error: photoFetchErr } = await supabaseAdmin
            .from('photos')
            .select('id, storage_path, privacy')
            .eq('id', reportRow.target_photo_id)
            .maybeSingle();

          if (photoFetchErr) {
            res.status(500).json({ error: photoFetchErr.message });
            return;
          }

          if (photoRow) {
            if (!actor.isSubnocte && !isPublicOrUnlisted(photoRow.privacy)) {
              res.status(403).json({
                error:
                  'Only @subnocte can delete private, limited, or followers-only posts.',
              });
              return;
            }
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
        if (actor.userId && targetProfile.id === actor.userId) {
          res.status(400).json({ error: 'Cannot ban your own account.' });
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

      res.status(200).json({ report: updated });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to resolve report.',
      });
    }
    return;
  }

  res.status(405).json({ error: 'Method not allowed.' });
}
