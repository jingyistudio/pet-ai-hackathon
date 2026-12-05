import { sql } from '../../lib/db.js';
import { ensureReady } from '../../lib/init.js';
import { requireAuth } from '../../lib/auth.js';
import { corsPreflight, json, error, readJson } from '../../lib/http.js';

export default async function handler(req, res) {
  corsPreflight(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });

  try {
    await ensureReady();
    let userId = null;
    try {
      const auth = await requireAuth(req);
      userId = auth.userId;
    } catch {
      /* anonymous leads allowed */
    }

    const body = await readJson(req);
    const contact = (body.contact || '').trim();
    if (!contact) return json(res, 400, { error: 'contact required' });

    // M0 §1.5-2：切境内前(DATA_RESIDENCY!=='cn')禁写真实 PII，列与 payload 一并脱敏，
    // 绝不让真实中国手机号/地址进 Neon/Vercel（出境）。
    const inCN = process.env.DATA_RESIDENCY === 'cn';
    const HOLD = '[内测·境内库就绪前不入库]';
    const sContact = inCN ? contact : HOLD;
    const sName = inCN ? (body.name || '') : HOLD;
    const sAddr = inCN ? (body.address || body.addr || '') : HOLD;
    const sNote = inCN ? (body.note || '') : '';
    const sPayload = inCN ? body : { source: body.source || 'shop', product: body.product || '', petId: body.petId || null, piiHeld: true };

    const { rows } = await sql`
      INSERT INTO leads (
        user_id, pet_id, source, product, contact, name, address, note, payload
      ) VALUES (
        ${userId},
        ${body.petId || null},
        ${body.source || 'shop'},
        ${body.product || ''},
        ${sContact},
        ${sName},
        ${sAddr},
        ${sNote},
        ${JSON.stringify(sPayload)}::jsonb
      )
      RETURNING id
    `;

    return json(res, 201, { ok: true, id: rows[0].id });
  } catch (e) {
    return error(res, e);
  }
}
