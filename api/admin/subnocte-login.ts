import {
  ApiRequestLike,
  ApiResponseLike,
  parseJsonBody,
  resolveAdminActor,
  signSubnocteToken,
  verifySubnoctePanelPassword,
} from '../_admin.js';

export default async function handler(req: ApiRequestLike, res: ApiResponseLike) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  const actor = await resolveAdminActor(req);
  if (!actor.isSubnocte || !actor.userId) {
    res.status(403).json({
      error: 'Only @subnocte can access the Subnocte moderation panel.',
    });
    return;
  }

  const body = parseJsonBody(req);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!verifySubnoctePanelPassword(password)) {
    res.status(401).json({ error: 'Invalid Subnocte panel password.' });
    return;
  }

  const token = signSubnocteToken(actor.userId);
  res.status(200).json({ token, username: actor.username });
}
