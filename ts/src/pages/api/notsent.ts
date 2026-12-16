/**
 * api/notsent.php - ข้อมูลหลังแผง "ตามรอยที่ยังไม่ส่งเบิก"
 *
 * (mazza 4 พ.ย. 2569 "อยากตามรอยกลุ่มที่ยังไม่ได้ส่งเบิกของแต่ละเดือน
 *  ให้คลิกไปแล้วแสดงข้างล่างก่อนว่ามีสิทธิอะไร ค่อยลงไปว่ามีใครบ้าง")
 *
 * สองชั้น
 *   mode=rights  -> สรุปตามสิทธิ (ชั้นแรกที่เปิด)
 *   mode=cases   -> รายเคสของสิทธิหนึ่ง (กดบรรทัดสิทธิแล้วค่อยยิง)
 *
 * ***รายการมาจากตาราง notsent_case ที่ sync เก็บไว้***
 * เก็บจากลูปเดียวกับที่คิดตัวเลขบนจอ ไม่ได้เขียนคิวรีใหม่แยก
 * ส่วนชื่อคนไข้ / แผนก / วอร์ด ค่อยดึงสดจาก HOSxP ตอนเปิด จะได้ไม่เก็บ PII ซ้ำในฐานเรา
 *
 * ***ยอดที่ตามรอยได้อาจไม่เท่ากล่องบนตาราง*** กอง UC / อปท. ตรงเสมอเพราะใช้ฐานเดียวกัน
 * แต่ ข้าราชการ / ประกันสังคม ช่อง "ยังไม่ส่งเบิก" บนจอคิดจากส่วนต่างของอีกฐานหนึ่ง
 * จึงคืนทั้งสองเลขไปให้หน้าเว็บเขียนบอกตามจริง ไม่กลบ
 */
import type { Page } from '../../web/page.js';
import { str, type PhpVal } from '../../web/phpreq.js';
import { ct_db } from '../../lib/db.js';
import { hx, type Row } from '../../lib/hxconn.js';
import { php_float_str, toFloat, toInt } from '../../lib/php.js';

/* PORT: trim() ของ PHP ตัดเฉพาะ " \t\n\r\0\x0B" (String.trim() ของ JS กินช่องว่าง Unicode ด้วย) */
const ptrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
/** PHP (string) cast */
const pstr = (v: unknown): string =>
  v === null || v === undefined || v === false ? '' : v === true ? '1'
    : typeof v === 'number' ? php_float_str(v) : String(v);
/** PHP (int) ของค่าจาก $_GET - array ว่าง = 0, array มีของ = 1 */
const intGet = (v: PhpVal | undefined): number =>
  typeof v === 'object' && v !== null ? (Object.keys(v).length ? 1 : 0) : toInt(v ?? 0);

const page: Page = async (req, out) => {
  out.header('Content-Type', 'application/json; charset=utf-8');

  const pdo   = ct_db();
  const month = intGet(req.get['month']);
  const fund  = ptrim(str(req.get['fund']));
  const mode  = (req.get['mode'] ?? 'rights') === 'cases' ? 'cases' : 'rights';
  const pt    = ptrim(str(req.get['pttype']));

  if (month <= 0 || fund === '') throw out.json({ 'error': 'ขาดพารามิเตอร์ month หรือ fund' });

  /* รับได้ทั้งกองเดียว (uc_opd) และหลายกองคั่นด้วยจุลภาค (แถวรวมทุกสิทธิ) */
  const codes = fund.split(',').map(ptrim).filter((x) => x !== '' && x !== '0');
  if (!codes.length) throw out.json({ 'error': 'fund ไม่ถูกต้อง' });
  const in_ = new Array(codes.length).fill('?').join(',');

  const isIpd = codes[0].endsWith('_ipd');

  /**
   * ***ก้อน rest ของ UC ผู้ป่วยนอกไม่อยู่ในช่อง "ที่ยังไม่ส่งเบิก" แล้ว***
   * (mazza 25 พ.ย. 2569 "ไม่ประสงค์เบิก ไม่ต้องเอามาไว้ในช่องที่ยังไม่ส่ง - เอาไว้แค่ช่องแรก")
   * บนตาราง (ct_fund_grid ใน lib/grid.php) ก้อนนี้ไปลงบรรทัดไม่ประสงค์เบิกเฉพาะช่องแรก
   * รายชื่อหลังแผงตามรอยจึงต้องตัดออกให้ตรงกัน ไม่งั้นกดช่องที่เขียน 502
   * แล้วได้รายชื่อ 2,050 คน
   *
   * ***ตัดเฉพาะ uc_opd***
   * กองอื่นของฝั่งผู้ป่วยนอกก็มีคอลัมน์ grp ติดมาด้วย (ด่าน hospmain ของ hx_rep_gate
   * เป็นเรื่องของ UC ล้วน กองอื่นจึงได้ rest แทบทั้งก้อน) ถ้าตัดทุกกองจะกินยอด
   * อปท./ปกส. หายไปทั้งแถบ · ข้อมูลเก่าที่ sync ก่อนมีคอลัมน์นี้ grp เป็นค่าว่าง
   * เงื่อนไขนี้จึงไม่ไปแตะอะไรเลย เหมือนเดิมทุกประการ
   */
  const noRest = " AND NOT (fund_code = 'uc_opd' AND grp = 'rest')";

  /* ---------- ชั้น 1 สรุปตามสิทธิ ---------- */
  if (mode === 'rights') {
    const rows = pdo.prepare(`SELECT pttype, COUNT(*) n, COALESCE(SUM(amount),0) a
                           FROM notsent_case
                          WHERE month_id = ? AND fund_code IN (${in_})` + noRest + `
                          GROUP BY pttype ORDER BY a DESC`).all(month, ...codes) as Record<string, unknown>[];

    /* ชื่อสิทธิจาก HOSxP - ถ้าต่อไม่ได้ก็โชว์แต่รหัส ไม่ให้แผงพัง */
    const name = new Map<string, string>();
    try {
      /* PORT: PHP สั่ง SET statement_timeout ให้คอนเนคชันของคำขอ -> withTimeout (ไม่ติดไปโดนคำขออื่น) */
      await (await hx()).withTimeout(20000, async (p) => {
        for (const x of await p.query('SELECT TRIM(pttype) c, name FROM pttype'))
          name.set(pstr(x['c']), pstr(x['name']));
      });
    } catch { /* ปล่อยว่าง */ }

    const tot = { 'n': 0, 'a': 0.0 };
    for (const r of rows) {
      r['n']    = toInt(r['n']);
      r['a']    = toFloat(r['a']);
      r['name'] = name.get(ptrim(pstr(r['pttype']))) ?? '';
      tot['n'] += r['n'] as number;
      tot['a'] += r['a'] as number;
    }
    throw out.json({ 'mode': 'rights', 'rows': rows, 'total': tot, 'ipd': isIpd });
  }

  /* ---------- ชั้น 2 รายเคสของสิทธิหนึ่ง ---------- */
  const sql = `SELECT key_no, amount, pttype FROM notsent_case
         WHERE month_id = ? AND fund_code IN (${in_})` + noRest + (pt === '' ? '' : ' AND pttype = ?')
     + ' ORDER BY amount DESC LIMIT 3000';
  const par: unknown[] = [month, ...codes];
  if (pt !== '') par.push(pt);
  const list = pdo.prepare(sql).all(...par) as Record<string, unknown>[];
  if (!list.length) throw out.json({ 'mode': 'cases', 'rows': [], 'ipd': isIpd });

  const keys = list.map((x) => x['key_no']);
  const amt  = new Map<string, number>();
  const ptOf = new Map<string, string>();
  for (const x of list) {
    amt.set(pstr(x['key_no']), toFloat(x['amount']));
    ptOf.set(pstr(x['key_no']), ptrim(pstr(x['pttype'] ?? '')));
  }

  const info = new Map<string, Row>();
  try {
    /* PORT: SET statement_timeout ของ PHP -> withTimeout */
    await (await hx()).withTimeout(60000, async (p) => {
    const ph = new Array(keys.length).fill('?').join(',');
    let q: string;
    if (isIpd) {
      /* ผู้ป่วยใน - วันที่ใช้วันจำหน่าย และบอกวอร์ดแทนแผนก */
      q = `
            SELECT i.an AS k, i.hn,
                   TRIM(COALESCE(pt.pname,'') || COALESCE(pt.fname,'') || ' ' || COALESCE(pt.lname,'')) nm,
                   i.regdate::text d1, i.dchdate::text d2,
                   COALESCE(w.name,'') place
              FROM ipt i
              LEFT JOIN patient pt ON pt.hn = i.hn
              LEFT JOIN ward    w  ON w.ward = i.ward
             WHERE i.an IN (${ph})`;
    } else {
      q = `
            SELECT o.vn AS k, o.hn,
                   TRIM(COALESCE(pt.pname,'') || COALESCE(pt.fname,'') || ' ' || COALESCE(pt.lname,'')) nm,
                   o.vstdate::text d1, NULL::text d2,
                   COALESCE(kd.department, s.name, '') place
              FROM ovst o
              LEFT JOIN patient       pt ON pt.hn = o.hn
              LEFT JOIN kskdepartment kd ON kd.depcode = o.main_dep
              LEFT JOIN spclty        s  ON s.spclty  = o.spclty
             WHERE o.vn IN (${ph})`;
    }
    for (const x of await p.query(q, keys)) info.set(pstr(x['k']), x);

    if (!isIpd) {
      /**
       * ***สถานพยาบาลหลัก*** 1 visit มีได้หลายสิทธิ เลือกแถวที่ตรงกับสิทธิที่ใช้เบิกก่อน
       * ถ้าไม่เจอค่อยใช้แถวแรกที่มี hospmain (ดู reference_hosxp_visit_pttype_multi)
       */
      const hmRows = await p.query(`
            SELECT v.vn, TRIM(COALESCE(v.pttype,'')) pt, TRIM(COALESCE(v.hospmain,'')) hm,
                   COALESCE(hc.name,'') hname
              FROM visit_pttype v
              LEFT JOIN hospcode hc ON hc.hospcode = TRIM(COALESCE(v.hospmain,''))
             WHERE v.vn IN (${ph})`, keys);
      const hm = new Map<string, string>();
      for (const x of hmRows) {
        const k = pstr(x['vn']);
        if (pstr(x['hm']) === '') continue;
        const txt = pstr(x['hm']) + (x['hname'] !== '' ? ' ' + pstr(x['hname']) : '');
        if (x['pt'] === (ptOf.get(k) ?? '')) hm.set(k, txt);        /* ตรงสิทธิ - ชนะเสมอ */
        else if (!hm.has(k))                 hm.set(k, txt);
      }

      /* ***เงื่อนไข Fee Schedule*** ใบเดียวเข้าได้หลายเงื่อนไข รวมเป็นข้อความเดียว */
      const fsRows = await p.query(`
            SELECT f.vn,
                   string_agg(DISTINCT COALESCE(NULLIF(TRIM(t.nhso_fee_schedule_type_name),''),
                                                f.nhso_fee_schedule_type_id::text), ', ') nm
              FROM ovst_fee_schedule f
              LEFT JOIN nhso_fee_schedule_type t
                     ON t.nhso_fee_schedule_type_id = f.nhso_fee_schedule_type_id
             WHERE f.vn IN (${ph})
             GROUP BY f.vn`, keys);
      const fs = new Map<string, string>();
      for (const x of fsRows) fs.set(pstr(x['vn']), pstr(x['nm']));

      for (const [k, v] of info) {
        v['hmain'] = hm.get(k) ?? '';
        v['fs']    = fs.get(k) ?? '';
      }
    }
    });
  } catch { /* ต่อ HOSxP ไม่ได้ - คืนแต่เลขกับยอด */ }

  const rows: Record<string, unknown>[] = [];
  for (const k of keys) {
    const i: Row = info.get(pstr(k)) ?? {};
    rows.push({
      'key':   k,
      'hn':    pstr(i['hn'] ?? ''),
      'name':  pstr(i['nm'] ?? ''),
      'date':  pstr(isIpd ? (i['d2'] ?? '') : (i['d1'] ?? '')),
      'place': pstr(i['place'] ?? ''),
      'hmain': pstr(i['hmain'] ?? ''),
      'fs':    pstr(i['fs'] ?? ''),
      'amt':   amt.get(pstr(k)) ?? 0,
    });
  }
  throw out.json({ 'mode': 'cases', 'rows': rows, 'ipd': isIpd, 'pttype': pt });
};
export default page;
