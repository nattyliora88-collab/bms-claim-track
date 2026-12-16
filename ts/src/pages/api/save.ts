/**
 * api/save.php - บันทึกตัวเลขที่คีย์มือจากหน้าหลัก
 *
 * *** ต้องล็อกอินก่อน *** ตัวนี้เขียนทับตัวเลขในฐานได้
 * เดิมไม่ได้เช็ค ใครก็ตามในวง LAN ยิง POST มาแก้ตัวเลขได้ (เจอ 23 ก.ย. 2569)
 */
import type { Page } from '../../web/page.js';
import { auth_user } from '../../lib/auth.js';
import { ct_columns, ct_db } from '../../lib/db.js';
import { empty, pdo_float, toFloat, toInt } from '../../lib/php.js';

const page: Page = (req, out) => {
  out.header('Content-Type', 'application/json; charset=utf-8');

  if (!auth_user(req.session)) {
    out.code(401);
    throw out.json({ ok: false, error: 'ยังไม่ได้เข้าสู่ระบบ - เปิดหน้าใหม่แล้วล็อกอินก่อน' });
  }

  const pdo = ct_db();
  try {
    let input: any;
    try { input = JSON.parse(req.rawBody.toString('utf8')); } catch { input = null; }
    if (typeof input !== 'object' || input === null || empty(input['month'])) {
      throw out.json({ ok: false, error: 'ข้อมูลไม่ครบ' });
    }

    const monthId = pdo.prepare('SELECT id FROM months WHERE code = ?').pluck().get(String(input['month']));
    if (!monthId) throw out.json({ ok: false, error: 'ไม่พบเดือนที่ระบุ' });

    const keys = ct_columns().map((c) => c[0]);
    const set = keys.map((k) => `${k} = excluded.${k}`);

    const sql = `INSERT INTO claim_data (month_id, fund_id, ${keys.join(',')}, updated_at)
            VALUES (?, ?, ${keys.map(() => '?').join(',')}, datetime('now','localtime'))
            ON CONFLICT(month_id, fund_id) DO UPDATE SET ${set.join(', ')}, updated_at = excluded.updated_at`;
    const up = pdo.prepare(sql);

    const isArr = (v: unknown) => typeof v === 'object' && v !== null;
    const has = (o: any, k: string) => o[k] !== undefined && o[k] !== null; // isset()
    const rows: Record<string, any> = isArr(input['rows']) ? input['rows'] : {};
    const s: Record<string, any> = isArr(input['summary']) ? input['summary'] : {};

    pdo.transaction(() => {
      for (const [fundId, vals] of Object.entries(rows) as [string, any][]) {
        const params: number[] = [toInt(monthId), toInt(fundId)];
        for (const k of keys) params.push(isArr(vals) && has(vals, k) ? pdo_float(toFloat((vals as any)[k])) : 0);
        up.run(...params);
      }

      // ค้างชำระแยก OPD/IPD แล้ว หน้าจอจึงไม่มีช่องยอดรวมให้แก้
      // -> ถ้าส่งตัวแยกมา ให้บวกเป็นยอดรวมเอง ไม่งั้นยอดรวมจะกลายเป็น 0
      const pOpd = has(s, 'cash_pending_opd') ? toFloat(s['cash_pending_opd']) : null;
      const pIpd = has(s, 'cash_pending_ipd') ? toFloat(s['cash_pending_ipd']) : null;
      const pAll = (pOpd !== null || pIpd !== null)
        ? (pOpd ?? 0) + (pIpd ?? 0)
        : (has(s, 'cash_pending') ? toFloat(s['cash_pending']) : 0);

      pdo.prepare(`INSERT INTO month_summary
                     (month_id, cash_received, cash_pending, cash_pending_opd, cash_pending_ipd, total_revenue, updated_at)
                   VALUES (?,?,?,?,?,?, datetime('now','localtime'))
                   ON CONFLICT(month_id) DO UPDATE SET
                     cash_received    = excluded.cash_received,
                     cash_pending     = excluded.cash_pending,
                     cash_pending_opd = excluded.cash_pending_opd,
                     cash_pending_ipd = excluded.cash_pending_ipd,
                     total_revenue    = excluded.total_revenue,
                     updated_at       = excluded.updated_at`)
        .run(
          toInt(monthId),
          pdo_float(has(s, 'cash_received') ? toFloat(s['cash_received']) : 0),
          pdo_float(pAll),
          pdo_float(pOpd ?? 0),
          pdo_float(pIpd ?? 0),
          pdo_float(has(s, 'total_revenue') ? toFloat(s['total_revenue']) : 0),
        );
    })();

    throw out.json({ ok: true, saved: Object.keys(rows).length });
  } catch (e) {
    if (e && typeof e === 'object' && '__pageExit' in e) throw e;
    // transaction() ของ better-sqlite3 rollback ให้เองเมื่อมี error
    throw out.json({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
export default page;
