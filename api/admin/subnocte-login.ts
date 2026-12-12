import {
  ApiRequestLike,
  ApiResponseLike,
  formatModBannedError,
  parseJsonBody,
  resolveAdminActor,
  signSubnocteToken,
  verifyLeadModPanelPassword,
  verifySubnoctePanelPassword,
} from '../_admin.js';

export default async function handler(req: ApiRequestLike, res: ApiResponseLike) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed.' });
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
  if (!actor.canModerateDirect || !actor.userId) {
    res.status(403).json({
      error: 'Only @subnocte, @w1nterxd, and @ggez can access the review panel.',
    });
    return;
  }

  const body = parseJsonBody(req);
  const password = typeof body.password === 'string' ? body.password : '';
  const isPasswordValid = actor.isSubnocte
    ? verifySubnoctePanelPassword(password)
    : verifyLeadModPanelPassword(password);
  if (!isPasswordValid) {
    res.status(401).json({
      error: actor.isSubnocte
        ? 'Invalid Subnocte panel password.'
        : 'Invalid Lead Mod panel password.',
    });
    return;
  }

  const token = signSubnocteToken(actor.userId);
  res.status(200).json({
    token,
    username: actor.username,
    isSubnocte: actor.isSubnocte,
    isW1nterxd: actor.isW1nterxd,
    isGgez: actor.isGgez,
    isLeadMod: actor.isLeadMod,
  });
}
