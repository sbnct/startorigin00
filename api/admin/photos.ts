import {
  ApiRequestLike,
  ApiResponseLike,
  extractToken,
  formatModBannedError,
  getSupabaseAdmin,
  resolveAdminActor,
  verifyAdminToken,
} from '../_admin.js';

export default async function handler(req: ApiRequestLike, res: ApiResponseLike) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  const token = extractToken(req);
  if (!verifyAdminToken(token)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  try {
    const supabaseAdmin = getSupabaseAdmin();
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

    res.status(200).json({
      photos: photos || [],
      isSubnocte: actor.isSubnocte,
      isW1nterxd: actor.isW1nterxd,
      isGgez: actor.isGgez,
      isLeadMod: actor.isLeadMod,
      canModerateDirect: actor.canModerateDirect,
      actorUsername: actor.username,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load photos.',
    });
  }
}
