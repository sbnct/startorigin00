import {
  ApiRequestLike,
  ApiResponseLike,
  extractToken,
  resolveAdminActor,
  verifyAdminToken,
} from '../_admin.js';

export default async function handler(req: ApiRequestLike, res: ApiResponseLike) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  const valid = verifyAdminToken(extractToken(req));
  const actor = valid ? await resolveAdminActor(req) : null;
  res.status(200).json({
    authenticated: valid && !actor?.isModBanned,
    isSubnocte: Boolean(actor?.isSubnocte),
    isW1nterxd: Boolean(actor?.isW1nterxd),
    isGgez: Boolean(actor?.isGgez),
    isLeadMod: Boolean(actor?.isLeadMod),
    canModerateDirect: Boolean(actor?.canModerateDirect),
    isModBanned: Boolean(actor?.isModBanned),
    modBannedUntil: actor?.modBannedUntil || null,
    modBanReason: actor?.modBanReason || '',
    actorUsername: actor?.username || null,
  });
}
