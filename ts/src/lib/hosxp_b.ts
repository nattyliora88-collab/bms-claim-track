/**
 * hosxp_b.ts - lib/hosxp.php บรรทัด 1701 ถึงท้ายไฟล์ (hx_ipd_fund_ans ... hx_sss_ca_visits)
 * ย้ายแบบ 1 ต่อ 1 ดูกติกาที่ PORTING.md
 *
 * ชุดคีย์ (array_flip / $x[$id] = true) ใช้ Set<string>
 * PHP แปลงคีย์ที่เป็นตัวเลขล้วน ('690810002433') เป็น int คีย์ ทั้งตอนใส่และตอน isset
 * จึงเทียบกันเจอเสมอ ส่วน '0010' ยังเป็นสตริง - Set<string> ของ String(id) ให้ผลเดียวกันทุกกรณี
 */
import { hx, type HxConn, type Row } from './hxconn.js';
import { toFloat, toInt, empty } from './php.js';
import { ct_setting, ct_case_rule, ct_db, ct_fdh_pull, ct_fdh_received } from './db.js';
import {
  hx_memo, hx_text, hx_pttype_fund_map, hx_amount_expr, hx_table_exists,
  hx_sent_keysets, hx_uct_ready, hx_ipt_pttype_sql,
} from './hosxp_a.js';

type Dict = Record<string, any>;
type IdSet = Set<string>;

/* ---------- ตัวช่วยภายในไฟล์ (ไม่ export - กันชื่อชนกับ hosxp_a ใน barrel) ---------- */

/** PDO::quote() - pgsql: ครอบ ' และเบิ้ล ' (standard_conforming_strings) · mysql: mysql_real_escape_string */
function quote(db: HxConn, v: unknown): string {
  const s = v === null || v === undefined || v === false ? '' : v === true ? '1' : String(v);
  if (db.driver === 'mysql') {
    return "'" + s.replace(/[\0\n\r\\'"\x1a]/g, (c) =>
      ({ '\0': '\\0', '\n': '\\n', '\r': '\\r', '\\': '\\\\', "'": "\\'", '"': '\\"', '\x1a': '\\Z' })[c] as string) + "'";
  }
  return "'" + s.replace(/'/g, "''") + "'";
}

/** PHP trim() - ตัดเฉพาะ " \t\n\r\0\x0B" (String.trim ของ JS ตัดช่องว่างยูนิโค้ดด้วย) */
function ptrim(v: unknown): string {
  return (v === null || v === undefined || v === false ? '' : String(v)).replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
}

/** array_values(array_unique(array_filter($a))) - array_unique เทียบแบบสตริง เก็บตัวแรก */
function uniqFilter(a: unknown): any[] {
  const out: any[] = [];
  const seen = new Set<string>();
  for (const v of Array.isArray(a) ? a : a && typeof a === 'object' ? Object.values(a) : []) {
    if (empty(v)) continue;
    const k = String(v);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(v);
  }
  return out;
}

/** foreach ($r as $k => $v) $r[$k] = strpos($k, 'cases') === 0 ? (int)$v : (float)$v; */
function castRow(r: Row): Dict {
  const o: Dict = {};
  for (const [k, v] of Object.entries(r)) o[k] = k.startsWith('cases') ? toInt(v) : toFloat(v);
  return o;
}

/** ไล่คีย์ => ค่า ของ array PHP ที่ part A อาจคืนเป็น Map (ลำดับตรง PHP) หรือ object */
function entriesOf(x: unknown): [string, any][] {
  if (x instanceof Map) return [...x.entries()].map(([k, v]) => [String(k), v]);
  return x && typeof x === 'object' ? Object.entries(x) : [];
}
function getOf(x: unknown, k: string): any {
  if (x instanceof Map) return x.get(k);
  return x && typeof x === 'object' ? (x as Dict)[k] : undefined;
}
/** ชุดคีย์จาก hx_sent_keysets - รับได้ทั้ง Set และ object key => true */
function keysOf(x: unknown): string[] {
  if (x instanceof Set) return [...x].map(String);
  if (x instanceof Map) return [...x.keys()].map(String);
  return x && typeof x === 'object' ? Object.keys(x) : [];
}

/** PHP (string)$x ของค่าจาก fetchColumn (false/null = '') */
const str = (v: unknown): string => (v === null || v === undefined || v === false ? '' : String(v));

/** ค่าจาก ct_setting เทียบแบบ === ของ PHP (ค่าเป็นสตริงเสมอ) */
const setting = (k: string): string => str(ct_setting(k));

/* ---------- static caches ---------- */
/* PORT: static $memo ของ PHP อยู่แค่หนึ่งคำขอ แต่ Node อยู่ทั้งโปรเซส - เรียก hosxp_b_reset() ตอนเริ่มคำขอ/รอบ sync */
const memoIpdFundAns = new Map<string, any>();
const memoSssOffchannel = new Map<string, any>();
const memoThirdparty = new Map<string, any>();
const memoNoclaim = new Map<string, any>();
const memoUc2 = new Map<string, any>();
const memoReqfund = new Map<string, any>();
const memoNorequest = new Map<string, any>();

export function hosxp_b_reset(): void {
  for (const m of [memoIpdFundAns, memoSssOffchannel, memoThirdparty, memoNoclaim, memoUc2, memoReqfund, memoNorequest]) m.clear();
}

/**
 * hx_memo กับฟังก์ชัน async: แคชเป็น Promise
 * PORT: PHP ถ้า $make โยน exception จะไม่มีอะไรถูกจำ - ตรงนี้ลบ Promise ที่ล้มออกจากแคชให้เหมือนกัน
 */
function memoAsync<T>(memo: Map<string, any>, key: string, make: () => Promise<T>, max = 3): Promise<T> {
  const p = hx_memo(memo, key, make, max) as Promise<T>;
  p.catch(() => { if (memo.get(key) === p) memo.delete(key); });
  return p;
}

/**
 * ***an -> กองทุน ของเดือนนั้น ใช้ชุดเดียวกับตัวหาร*** (hx_collect -> hx_ipt_pttype_sql)
 * มีไว้ให้ตัวนับ "ส่งแล้ว" ตัดสินสิทธิด้วยกติกาเดียวกับตัวหาร
 * ของเดิมตัวนับอ่าน ipt.pttype (คอลัมน์เดียว) ส่วนตัวหารอ่าน ipt_pttype (หลายแถว แถวแรกชนะ)
 * สองอันนี้ไม่ตรงกัน 244 ใบในเดือน ส.ค. 69 -> ใบที่ไม่ตรงจะนับเข้าคนละกองกัน
 * แล้วไปโผล่เป็น "ยังไม่ส่ง" ทั้งที่ส่งไปแล้ว (3 พ.ย. 2569 ไล่เจอตอน mazza ถามเรื่อง 155)
 */
export async function hx_ipd_fund_ans(d1: string, d2: string, fundKey: string): Promise<string[]> {
  const all = await memoAsync<Record<string, string[]>>(memoIpdFundAns, `${d1}|${d2}`, async () => {
    const pdo  = await hx();
    const dCol = setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
    const rows = await pdo.query(await hx_ipt_pttype_sql(dCol), [d1, d2]);
    const fmap = await hx_pttype_fund_map();
    const seen = new Set<string>();
    const out: Record<string, string[]> = {};
    for (const r of rows) {
      const an = str(r['an']);
      if (seen.has(an)) continue;      /* แถวแรกชนะ - เหมือน hx_collect เป๊ะ */
      seen.add(an);
      const fk = str(getOf(getOf(fmap, 'IPD'), str(r['pttype'])) ?? '');
      if (fk !== '') (out[fk] ??= []).push(an);
    }
    return out;
  }, 3);
  return all[fundKey] ?? [];
}

export async function hx_fund_batch_status(hip: string, section: string, d1: string, d2: string,
                                           fundKey = '', extra: Dict = {}): Promise<Dict> {
  const pdo   = await hx();
  const isIpd = section.toUpperCase() === 'IPD';
  const dCol  = setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
  // กรองด้วยกฎเดียวกับ "เคสทั้งหมด" ไม่งั้น % เกิน 100 ได้
  // IPD ส่ง alias ของ ipt ('t') เพราะกฎฝั่งในผูกด้วย an
  const rule  = fundKey === '' ? ''
              : (isIpd ? await hx_rule_cond(fundKey, 't', d1, d2, 'IPD')
                       : await hx_rule_cond(fundKey, 'o', d1, d2));
  let sql: string;

  if (isIpd) {
    /**
     * *** ฝั่งผู้ป่วยในเก็บเลข AN ไว้ในคอลัมน์ชื่อ vn ***
     * แอปใช้ SEQ เป็นตัวระบุ ซึ่งฝั่ง IPD คือ an ไม่ใช่ vn
     * 23 ก.ย. 2569 เจอว่ามี 3,608 ตัวที่หาใน ovst.vn ไม่เจอเลย
     * แต่ตรงกับ ipt.an ทั้งหมด -> เดิมนับ UC IPD ได้ 0 ทั้งที่ส่งไปแล้วหลายพัน
     */
    /**
     * ผู้ป่วยในมี 2 ช่องทางส่ง ต้องรวมกัน ห้ามเลือกอันใดอันหนึ่ง
     *   ovst_fund_batch_item_ma = "รอบส่งแยกกอง" ของแอป fdh_claim (เก็บ an ไว้ในคอลัมน์ vn)
     *   cipn_sent_ma            = จอส่งเบิกผู้ป่วยในของ HOSxP เอง (an + sent_datetime + kong)
     * 23 ก.ย. 2569 cipn_sent_ma มี 343 an ที่ส่งไปแล้ว (OFC 246 / SSS 95 / LGO 1 ของ ส.ค.)
     * แต่เดิมเราไม่ได้อ่านเลย ข้าราชการ IPD จึงขึ้นแค่ 4 ราย
     */
    /**
     * ช่องทางที่ 3: ไฟล์ที่นำเข้าเองที่หน้า import.php
     * บางรอบที่ส่งจาก HOSxP ไม่ได้ถูกบันทึกลง ovst_fund_batch_ma เลย
     * 23 ก.ย. 2569 สแกนทั้งฐาน 4,737 คอลัมน์ ไม่เจอชื่อรอบ 10682_REQ___20260911-152246
     * และ 10682_FS105_20260911-112717 ที่ mazza ส่งไฟล์มาให้ -> ต้องพึ่งไฟล์อย่างเดียว
     */
    const exAn = uniqFilter(extra['an'] ?? []);
    const orAn = exAn.length ? "UNION SELECT unnest(ARRAY["
                  + exAn.map((x) => quote(pdo, x)).join(',') + "]) AS an" : '';
    /**
     * ***cipn_billtran_ma ที่ส่งออกแล้วก็คือส่งแล้ว*** (v91 แก้ให้กล่องรายใบไปแล้ว
     * แต่ ปกส./ขรก. ไม่ได้เดินผ่านกล่องนั้น ต้องมาเพิ่มตรงนี้ด้วย)
     * ส.ค. 69 ปกส. 30 ใบ 796,791 บาท ส่งออกไปแล้วแต่ถูกนับว่ายังไม่ส่ง
     * เช็ค export_data_datetime เสมอ แถวที่ยังไม่ส่งออกคือใบที่เตรียมไว้เฉย ๆ
     */
    const cb = await hx_table_exists('cipn_billtran_ma')
        ? `UNION SELECT DISTINCT b.an FROM cipn_billtran_ma b
                      WHERE b.export_data_datetime IS NOT NULL` : '';
    /* ตัดสินสิทธิด้วยชุดเดียวกับตัวหาร ถ้าไม่ได้ส่ง fundKey มาก็ใช้ของเดิม */
    const ans   = fundKey === '' ? [] : await hx_ipd_fund_ans(d1, d2, fundKey);
    const anIn  = ans.length
           ? 'AND t.an::text IN (' + ans.map((x) => quote(pdo, x)).join(',') + ')'
           : '';
    const ptCond = ans.length ? '' : "AND TRIM(COALESCE(p.hipdata_code,'')) = " + quote(pdo, hip) + `
                                 AND COALESCE(TRIM(p.sent_ipd),'') <> ''`;
    sql = `
          WITH sent AS (
            SELECT DISTINCT i.vn AS an FROM ovst_fund_batch_item_ma i
            UNION
            SELECT DISTINCT c.an FROM cipn_sent_ma c
            ${cb}
            ${orAn}
          ),
          q AS (
            SELECT t.an,
                   COALESCE((SELECT SUM(CASE WHEN r.paidst='02' THEN r.sum_price ELSE 0 END)
                               FROM opitemrece r WHERE r.an = t.an),0) AS amt,
                   /**
                    * ผลตอบกลับของผู้ป่วยในเก็บคนละที่กันตามกอง (28 ก.ย. 2569 ไล่ดูจนเจอ)
                    *   ประกันสังคม -> cipn_reply_ma.reply_status   Y=ผ่าน  N=ไม่ผ่าน
                    *                  (แอป ssop_export เขียนตอนนำเข้าไฟล์ตอบกลับ)
                    *   ข้าราชการ   -> cipn_billtran_ma.cipn_tcode  A=ผ่าน  C=ต้องแก้  T=รอ
                    *                  (แอป csop_export เขียน)
                    *   UC          -> rep_eclaim_detail (ไฟล์ REP ของ สปสช.)
                    *                  ไม่ได้อ่านตรงนี้ - ทับทีหลังที่ hx_uc_ipd_rep_apply
                    *                  เพราะ vn ของ REP ต้องวิ่งผ่าน ovst ไปหา an อีกทอด
                    * เดิมไม่ได้อ่านเลย ผู้ป่วยในเลยขึ้น 'ผ่าน' เป็น 0 ทุกกองทั้งที่ตอบกลับมาแล้ว
                    * (ข้าราชการ ส.ค. ผ่าน 226 ไม่ผ่าน 16 / ประกันสังคม ผ่าน 109 ไม่ผ่าน 38)
                    * ดู cipn_reply_ma ก่อนเพราะเป็นตารางผลตอบกลับโดยตรง
                    */
                   /* ใช้ subquery ไม่ใช่ JOIN เพราะ cipn_billtran_ma มีได้หลายแถวต่อ an
                      (แยกตาม kong) ถ้า join ตรง ๆ เคสเดียวจะถูกนับซ้ำ */
                   CASE
                     WHEN (SELECT TRIM(COALESCE(rp.reply_status,''))
                             FROM cipn_reply_ma rp WHERE rp.an = t.an LIMIT 1) = 'Y' THEN 'A'
                     WHEN (SELECT TRIM(COALESCE(rp.reply_status,''))
                             FROM cipn_reply_ma rp WHERE rp.an = t.an LIMIT 1) = 'N' THEN 'C'
                     WHEN EXISTS (SELECT 1 FROM cipn_billtran_ma bt
                                   WHERE bt.an = t.an AND TRIM(COALESCE(bt.cipn_tcode,'')) = 'A') THEN 'A'
                     WHEN EXISTS (SELECT 1 FROM cipn_billtran_ma bt
                                   WHERE bt.an = t.an AND TRIM(COALESCE(bt.cipn_tcode,'')) = 'C') THEN 'C'
                     ELSE ''
                   END AS st
            FROM sent s
            JOIN ipt t    ON t.an = s.an
            JOIN ovst o   ON o.vn = t.vn
            JOIN pttype p ON TRIM(p.pttype) = TRIM(t.pttype)
            WHERE t.${dCol} BETWEEN ? AND ?
              ${ptCond}
              ${anIn}
              ${rule}
          )`;
  } else {
    const excl  = setting('opd_exclude_admitted') === '1'
           ? "AND NOT EXISTS (SELECT 1 FROM ipt t WHERE t.vn = o.vn)" : "";
    sql = `
          WITH sent AS (
            SELECT DISTINCT i.vn FROM ovst_fund_batch_item_ma i
          ),
          q AS (
            SELECT o.vn,
                   COALESCE((SELECT SUM(CASE WHEN r.paidst='02' THEN r.sum_price ELSE 0 END)
                               FROM opitemrece r WHERE r.vn = o.vn),0) AS amt,
                   '' AS st        -- ฝั่ง OPD ช่องทางนี้ไม่มีผลตอบกลับรายเคส
            FROM sent s
            JOIN ovst o   ON o.vn = s.vn
            JOIN pttype p ON TRIM(p.pttype) = TRIM(o.pttype)
            WHERE TRIM(COALESCE(p.hipdata_code,'')) = ` + quote(pdo, hip) + `
              AND COALESCE(TRIM(p.sent_opd),'') <> ''
              AND COALESCE(o.an,'') = ''
              AND o.vstdate BETWEEN ? AND ?
              ${excl} ${rule}
          )`;
  }

  // st = 'A' ผ่าน / 'C' ไม่ผ่าน / '' ส่งแล้วยังไม่มีผลตอบกลับ
  sql += `
      SELECT COUNT(*) FILTER (WHERE st='A')                      AS cases_pass,
             COALESCE(SUM(amt) FILTER (WHERE st='A'),0)          AS amount_pass,
             0 AS amount_paid,
             COUNT(*) FILTER (WHERE st='C')                      AS cases_c,
             COALESCE(SUM(amt) FILTER (WHERE st='C'),0)          AS amount_c,
             COUNT(*) FILTER (WHERE st NOT IN ('A','C'))         AS cases_check,
             COALESCE(SUM(amt) FILTER (WHERE st NOT IN ('A','C')),0) AS amount_check,
             COUNT(*)                  AS cases_sent,
             COALESCE(SUM(amt),0)      AS amount_sent,
             0 AS cases_wait, 0 AS amount_wait,
             COUNT(*) AS cases_all
      FROM q`;

  const row = await pdo.one(sql, [d1, d2]);
  if (!row) return {};
  let r = castRow(row);
  /* ไฟล์ REP เป็นของ สปสช. เท่านั้น กองอื่นไม่เกี่ยว */
  if (isIpd && hip === 'UCS') r = await hx_uc_ipd_rep_apply(r, d1, d2, dCol, rule);
  return r['cases_sent'] > 0 ? r : {};
}

/**
 * เอาผลตอบกลับ REP มาทับช่อง ผ่าน / ไม่ผ่าน ของ ***UC ผู้ป่วยใน***
 *
 * ไฟล์ REP เก็บเป็นราย vn ไม่มีคอลัมน์ an จึงต้องวิ่ง rep.vn -> ovst.an -> ipt
 * (2 พ.ย. 2569 ส.ค. 69 มีแถว REP ที่เป็นผู้ป่วยใน 443 แถว ก.ย./ต.ค. ยังไม่มี)
 *
 * ***1 an มีได้หลาย vn*** ต้องยุบเหลือผลเดียวต่อ an ไม่งั้นเคสเดียวถูกนับซ้ำ
 * ถ้าในชุดมีทั้งผ่านและไม่ผ่าน ถือว่า ***ไม่ผ่าน*** เพราะยังมีอะไรต้องแก้อยู่
 *
 * กติกาเรื่องประสิทธิภาพเหมือน hx_uc_rep_apply - คัดให้เหลือหลักพันแถวก่อนค่อยหาเงิน
 */
export async function hx_uc_ipd_rep_apply(r: Dict, d1: string, d2: string, dCol: string, rule: string): Promise<Dict> {
  if (!(await hx_table_exists('rep_eclaim_detail'))) return r;

  const pdo = await hx();
  const sql = `
      WITH rep AS (
        SELECT DISTINCT ON (d.vn) d.vn,
               CASE WHEN TRIM(COALESCE(d.error_code,'')) = '-' THEN 'Y'
                    WHEN TRIM(COALESCE(d.error_code,'')) = ''  THEN ''
                    ELSE 'N' END AS st
        FROM rep_eclaim_detail d
        WHERE COALESCE(TRIM(d.vn),'') <> ''
        ORDER BY d.vn, d.rep_eclaim_detail_rep_no DESC, d.rep_eclaim_detail_id DESC
      ),
      adm AS (
        SELECT t.an,
               MAX(CASE WHEN rep.st = 'N' THEN 2 WHEN rep.st = 'Y' THEN 1 ELSE 0 END) AS rank
        FROM rep
        JOIN ovst o   ON o.vn = rep.vn AND COALESCE(TRIM(o.an),'') <> ''
        JOIN ipt t    ON t.an = o.an
        JOIN pttype p ON TRIM(p.pttype) = TRIM(t.pttype)
        WHERE TRIM(COALESCE(p.hipdata_code,'')) = 'UCS'
          AND COALESCE(TRIM(p.sent_ipd),'') <> ''
          AND t.${dCol} BETWEEN ? AND ?
          ${rule}
        GROUP BY t.an
      ),
      snd AS (
        SELECT DISTINCT i.vn AS an FROM ovst_fund_batch_item_ma i
        UNION
        SELECT DISTINCT c.an FROM cipn_sent_ma c
      ),
      q AS (
        SELECT adm.an,
               CASE adm.rank WHEN 2 THEN 'N' WHEN 1 THEN 'Y' ELSE '' END AS st,
               COALESCE((SELECT SUM(CASE WHEN i.paidst='02' THEN i.sum_price ELSE 0 END)
                           FROM opitemrece i WHERE i.an = adm.an),0) AS amt,
               (snd.an IS NOT NULL) AS known
        FROM adm LEFT JOIN snd ON snd.an = adm.an
      )
      SELECT COUNT(*) FILTER (WHERE st='Y')                AS cases_pass,
             COALESCE(SUM(amt) FILTER (WHERE st='Y'),0)    AS amount_pass,
             COUNT(*) FILTER (WHERE st='N')                AS cases_c,
             COALESCE(SUM(amt) FILTER (WHERE st='N'),0)    AS amount_c,
             COUNT(*) FILTER (WHERE NOT known)             AS cases_new,
             COALESCE(SUM(amt) FILTER (WHERE NOT known),0) AS amount_new
      FROM q`;

  let x: Row | null;
  try {
    x = await pdo.one(sql, [d1, d2]);
  } catch { return r; }
  if (!x || (toInt(x['cases_pass']) + toInt(x['cases_c'])) === 0) return r;

  r = { ...r };
  r['cases_sent']  = toFloat(r['cases_sent'])  + toInt(x['cases_new']);
  r['amount_sent'] = toFloat(r['amount_sent']) + toFloat(x['amount_new']);
  r['cases_pass']   = toInt(x['cases_pass']);
  r['amount_pass']  = toFloat(x['amount_pass']);
  r['cases_c']      = toInt(x['cases_c']);
  r['amount_c']     = toFloat(x['amount_c']);
  /* ***ชิป "ตอบกลับ REP ไม่ผ่าน" อ่าน c_open ไม่ใช่ c*** (hx_c_open มีแต่ ขรก./ปกส.)
     เราใช้ผล REP ใบล่าสุด ใบที่แก้จนผ่านแล้วหลุดจากชุด N ไปเอง
     "สะสม" กับ "ยังค้าง" ของ UC จึงเป็นตัวเดียวกัน ไม่ใช่ข้อมูลคนละชุด */
  r['cases_c_open'] = toInt(x['cases_c']);
  r['amount_c_open']= toFloat(x['amount_c']);
  r['cases_check']  = Math.max(0, r['cases_sent']  - r['cases_pass']  - r['cases_c']);
  r['amount_check'] = Math.max(0, r['amount_sent'] - r['amount_pass'] - r['amount_c']);
  r['cases_all']    = Math.max(toInt(r['cases_all'] ?? 0), r['cases_sent']);
  return r;
}
/**
 * สถานะการส่งเบิกของกองทุนที่ส่งผ่านเมนู "eClaim 16 แฟ้ม" ของแอป fdh_claim
 *
 * แอปนั้นบันทึกทุกครั้งที่กดส่งลง ovst_eclaim_sent_ma (โครงเลียน ovst_sks_sent_ma)
 *   sent_at / sent_staff / zip_name -> สืบได้ว่าไปกับไฟล์ zip ไหน วันไหน ใครส่ง
 *   process_ok  Y = ผ่าน / N = ไม่ผ่าน / ว่าง = ส่งแล้วรอตรวจสอบ
 *   inscl       สิทธิที่แอปบันทึกไว้ตอนส่ง (LGO / SRT / UCS ...)
 *
 * ตารางนี้ปนทุกสิทธิ จึงต้องกรองด้วย pttype.hipdata_code ของ visit เสมอ
 * ไม่ใช่เชื่อ inscl ในตาราง (บาง vn สิทธิใน HOSxP กับที่แอปบันทึกไม่ตรงกัน)
 *
 * ***OPD เท่านั้น*** ตารางนี้เก็บเป็นราย vn ไม่มีคอลัมน์ an - แอปส่งฝั่งผู้ป่วยนอกอย่างเดียว
 * และต้องตัด visit ที่ถูก admit ออกด้วยกติกาเดียวกับ hx_collect ไม่งั้นจะได้เคสที่ไม่มีอยู่
 * ในตัวหาร (26 ส.ค. 2569 เคยได้ อปท. IPD ส่งเบิก 3 ทั้งที่เคสทั้งหมดมี 2)
 */
export async function hx_eclaim_sent_status(hip: string, d1: string, d2: string, extra: Dict = {}, fundKey = ''): Promise<Dict> {
  const pdo  = await hx();
  let excl = setting('opd_exclude_admitted') === '1'
        ? "AND NOT EXISTS (SELECT 1 FROM ipt i WHERE i.vn = o.vn)" : "";
  // กรองด้วยกฎเดียวกับ "เคสทั้งหมด" ไม่งั้น % เกิน 100 ได้
  excl += ' ' + (fundKey !== '' ? await hx_rule_cond(fundKey, 'o', d1, d2) : '');

  // รอบที่ส่งด้วยโปรแกรมอื่น (ไม่ได้ลงตาราง) เอามาจากไฟล์ที่นำเข้าที่หน้า import.php
  // ไม่มีผลตอบกลับติดมา -> นับเป็น "ส่งแล้วรอตรวจสอบ" (st ว่าง)
  const exVn = uniqFilter(extra['vn'] ?? []);
  const exHn = uniqFilter(extra['hn'] ?? []);
  const orVn = exVn.length ? "OR o.vn IN (" + exVn.map((x) => quote(pdo, x)).join(',') + ")" : '';
  const orHn = exHn.length ? "OR o.hn IN (" + exHn.map((x) => quote(pdo, x)).join(',') + ")" : '';

  const sql = `
      WITH last_sent AS (
        SELECT DISTINCT ON (s.vn) s.vn,
               TRIM(COALESCE(s.process_ok,'')) AS st,
               COALESCE(s.claimamt,0)    AS claimamt,
               COALESCE(s.paid_amount,0) AS paid_amount
        FROM ovst_eclaim_sent_ma s
        ORDER BY s.vn, s.sent_at DESC NULLS LAST
      ),
      -- รอบส่งแยกกอง (ovst_fund_batch_ma) เป็นอีกช่องทางของแอปเดียวกัน
      -- กองเดียวกันส่งได้ทั้ง 2 ช่อง จึงต้อง union ไม่ใช่เลือกอันใดอันหนึ่ง
      fb AS (
        SELECT DISTINCT i.vn FROM ovst_fund_batch_item_ma i
      ),
      q AS (
        SELECT o.vn,
               COALESCE(ls.st,'')          AS st,
               COALESCE(NULLIF(ls.claimamt,0),
                        (SELECT COALESCE(SUM(CASE WHEN r.paidst='02' THEN r.sum_price ELSE 0 END),0)
                           FROM opitemrece r WHERE r.vn = o.vn)) AS claimamt,
               COALESCE(ls.paid_amount,0)  AS paid_amount
        FROM ovst o
        JOIN pttype p     ON TRIM(p.pttype) = TRIM(o.pttype)
        LEFT JOIN last_sent ls ON ls.vn = o.vn
        LEFT JOIN fb           ON fb.vn = o.vn
        WHERE TRIM(COALESCE(p.hipdata_code,'')) = ` + quote(pdo, hip) + `
          AND COALESCE(TRIM(p.sent_opd),'') <> ''
          AND COALESCE(o.an,'') = ''
          AND o.vstdate BETWEEN ? AND ?
          ${excl}
          AND (ls.vn IS NOT NULL OR fb.vn IS NOT NULL ${orVn} ${orHn})
      )
      SELECT
        COUNT(*) FILTER (WHERE st='Y')                        AS cases_pass,
        COALESCE(SUM(claimamt)    FILTER (WHERE st='Y'),0)    AS amount_pass,
        COALESCE(SUM(paid_amount) FILTER (WHERE st='Y'),0)    AS amount_paid,
        COUNT(*) FILTER (WHERE st='N')                        AS cases_c,
        COALESCE(SUM(claimamt) FILTER (WHERE st='N'),0)       AS amount_c,
        COUNT(*) FILTER (WHERE st NOT IN ('Y','N'))           AS cases_check,
        COALESCE(SUM(claimamt) FILTER (WHERE st NOT IN ('Y','N')),0) AS amount_check,
        COUNT(*)                  AS cases_sent,
        COALESCE(SUM(claimamt),0) AS amount_sent,
        0 AS cases_wait, 0 AS amount_wait,
        COUNT(*) AS cases_all
      FROM q`;

  const row = await pdo.one(sql, [d1, d2]);
  if (!row) return {};
  const r = castRow(row);
  // ยังไม่มีใครส่งกองนี้ผ่านช่องทางนี้เลย -> ไม่ต้องคืนแหล่ง ปล่อยให้ไฟล์นำเข้า/คีย์มือทำงานต่อ
  return r['cases_sent'] > 0 ? r : {};
}

/**
 * แจกแจง "ยอดค้างชำระ (ไม่ได้ออกใบเสร็จ)" ว่าเป็นค่าอะไรบ้าง
 *
 * เงื่อนไขเดียวกับ hx_payment() เป๊ะ ๆ ตัวเลขรวมจึงตรงกับการ์ดหน้าแรกเสมอ
 *   opitemrece.paidst = '01' (ส่วนที่คนไข้ต้องจ่ายเอง)
 *   และเคสนั้นยังไม่มีใบเสร็จสถานะ OK ใน rcpt_print
 *   OPD ผูกด้วย vn / IPD ผูกด้วย an และต้องจำหน่ายในช่วงวันที่นั้น
 *
 * $mode 'income' = สรุปตามหมวดค่ารักษา · 'visit' = ไล่รายเคส (เรียงยอดมากไปน้อย)
 */
export async function hx_pending_detail(section: string, d1: string, d2: string,
                                        mode = 'income', income = '', limit = 300): Promise<Dict[]> {
  const pdo     = await hx();
  const dateCol = setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
  const RC = `SELECT DISTINCT vn FROM rcpt_print
           WHERE TRIM(status) = 'OK' AND vn IS NOT NULL AND TRIM(vn) <> ''`;
  const isIpd = section.toUpperCase() === 'IPD';
  limit = Math.trunc(limit); // PHP int $limit

  const filterInc = income !== '' ? "AND TRIM(COALESCE(o.income,'')) = " + quote(pdo, income) : '';

  let base: string, withSql: string, args: unknown[], key: string;
  if (!isIpd) {
    base = `FROM opitemrece o
                 LEFT JOIN rc ON rc.vn = o.vn
                 WHERE o.vstdate BETWEEN ? AND ? AND TRIM(o.paidst) = '01'
                   AND o.vn IS NOT NULL AND TRIM(o.vn) <> ''
                   AND (o.an IS NULL OR TRIM(o.an) = '')
                   AND rc.vn IS NULL ${filterInc}`;
    withSql = `WITH rc AS (${RC})`;
    args = [d1, d2];
    key  = "o.vn";
  } else {
    base = `FROM opitemrece o
                 JOIN dch ON dch.an = o.an
                 LEFT JOIN rc ON rc.vn = dch.vn
                 WHERE TRIM(o.paidst) = '01' AND rc.vn IS NULL ${filterInc}`;
    withSql = `WITH dch AS (SELECT an, vn FROM ipt WHERE ${dateCol} BETWEEN ? AND ?), rc AS (${RC})`;
    args = [d1, d2];
    key  = "o.an";
  }

  if (mode === 'visit') {
    const sql = `${withSql}
                SELECT ${key} AS ref, MAX(o.hn) hn, MAX(o.vstdate) vstdate,
                       COUNT(*) items, COALESCE(SUM(o.sum_price),0) amount
                ${base}
                GROUP BY ${key}
                ORDER BY amount DESC
                LIMIT ${limit}`;
    const out: Dict[] = [];
    for (const r of await pdo.query(sql, args)) {
      out.push({ ref: r['ref'], hn: r['hn'], vstdate: r['vstdate'],
                 items: toInt(r['items']), amount: toFloat(r['amount']) });
    }
    return out;
  }

  const sql = `${withSql}
            SELECT COALESCE(NULLIF(TRIM(o.income),''),'-') AS income,
                   COUNT(*) items, COUNT(DISTINCT ${key}) cases,
                   COALESCE(SUM(o.sum_price),0) amount
            ${base}
            GROUP BY 1
            ORDER BY amount DESC`;
  const rows = await pdo.query(sql, args);

  // ชื่อหมวด - income.name ขึ้นต้นด้วยรหัสอยู่แล้ว (เช่น "01 ค่าห้องและค่าอาหาร") ตัดออกให้อ่านง่าย
  const name = new Map<string, string>();
  for (const r of await pdo.query("SELECT TRIM(income) c, name n FROM income")) {
    const c = str(r['c']);
    const t = ptrim(hx_text(r['n']));
    const esc = c.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&'); // preg_quote($c, '/')
    const s = ptrim(t.replace(new RegExp('^[ \\t\\n\\x0B\\f\\r]*' + esc + '[ \\t\\n\\x0B\\f\\r]*', 'u') /* PORT: \s ของ PCRE /u ไม่รวม U+00A0 แต่ของ JS รวม */, ''));
    name.set(c, s !== '' && s !== '0' ? s : t); // ?: ของ PHP - '' กับ '0' ถือเป็นเท็จ
  }

  const out: Dict[] = [];
  for (const r of rows) {
    const c = r['income'];
    out.push({ income: c,
               name:   name.get(str(c)) ?? (c === '-' ? '(ไม่ได้ระบุหมวด)' : 'หมวด ' + str(c)),
               items:  toInt(r['items']),
               cases:  toInt(r['cases']),
               amount: toFloat(r['amount']) });
  }
  return out;
}

/**
 * นับ visit/admission ที่ตรงกับรายชื่อจากไฟล์ส่งเบิกที่นำเข้ามา
 *
 * ใช้กับกองทุนที่ HOSxP ไม่เก็บ log การส่งกลับเข้าฐาน (อปท. ส่งด้วยโปรแกรม e-Claim
 * ซึ่ง export เป็นไฟล์อย่างเดียว) จึงต้องเอาไฟล์ที่ส่งไปแล้วมาจับคู่ย้อนกลับ
 *
 * $keys คือรายการที่อ่านได้จากไฟล์
 *   ['vn' => [...]] จับคู่ตรงตัว - ได้จากไฟล์รายวิสิต (แฟ้ม OPD/IPD) แม่นที่สุด
 *   ['hn' => [...]] จับคู่ทั้งคน - ได้จากไฟล์รายคน (แฟ้ม PAT)
 *                   ทุก visit ของคนนั้นในกองทุน+ช่วงวันที่นั้นจะถูกนับว่าส่งแล้ว
 *
 * กรองกองทุนด้วยตรรกะเดียวกับ hx_collect (hipdata_code + sent_* ต้องไม่ว่าง)
 * และคิดยอดด้วย hx_amount_expr ตัวเดียวกัน เลขจึงเทียบกับ "เคสทั้งหมด" ได้ตรง ๆ
 */
export async function hx_match_sent(keys: Dict, fundKey: string, section: string, d1: string, d2: string): Promise<{ cases: number; amount: number; matched_keys: number }> {
  const vns = uniqFilter(keys['vn'] ?? []);
  const hns = uniqFilter(keys['hn'] ?? []);
  const ans = uniqFilter(keys['an'] ?? []);
  if (!vns.length && !hns.length && !ans.length) return { cases: 0, amount: 0.0, matched_keys: 0 };

  const pdo  = await hx();
  const fmap = await hx_pttype_fund_map();
  const pts: string[] = [];
  /* PORT: ลำดับรหัสสิทธิใน IN (...) ตามลำดับคีย์ของ fmap - ถ้า part A คืน object ธรรมดา
     คีย์ตัวเลขจะถูกเรียงก่อน ข้อความ SQL ต่างจาก PHP แต่ผลของ IN เหมือนกัน */
  for (const [pt, fk] of entriesOf(getOf(fmap, section) ?? {})) if (fk === fundKey) pts.push(pt);
  if (!pts.length) return { cases: 0, amount: 0.0, matched_keys: 0 };

  const inPt  = pts.map((x) => quote(pdo, x)).join(',');
  const amt   = hx_amount_expr('r');
  const ipdDt = setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
  let sql: string;

  if (section === 'OPD') {
    const excl  = setting('opd_exclude_admitted') === '1';
    const where = ["v.vstdate BETWEEN " + quote(pdo, d1) + " AND " + quote(pdo, d2),
                   `TRIM(COALESCE(vp.pttype,'')) IN (${inPt})`];
    if (excl) where.push("NOT EXISTS (SELECT 1 FROM ipt i WHERE i.vn = v.vn)");
    where.push(vns.length
        ? "v.vn IN (" + vns.map((x) => quote(pdo, x)).join(',') + ")"
        : "v.hn IN (" + hns.map((x) => quote(pdo, x)).join(',') + ")");
    sql = `SELECT COUNT(*) AS cases,
                       COALESCE(SUM((SELECT ${amt} FROM opitemrece r
                                     WHERE r.vn = v.vn AND (r.an IS NULL OR r.an = ''))),0) AS amount,
                       COUNT(DISTINCT v.hn) AS matched_keys
                FROM ovst v
                LEFT JOIN visit_pttype vp ON vp.vn = v.vn
                WHERE ` + where.join(' AND ');
  } else {
    const where = [`t.${ipdDt} BETWEEN ` + quote(pdo, d1) + " AND " + quote(pdo, d2),
                   `TRIM(COALESCE(t.pttype,'')) IN (${inPt})`];
    /**
     * ***ไฟล์ IPD.txt ของ e-Claim ใช้ AN*** ต้องผูกกับ ipt.an
     * เดิมมีแต่ t.vn / t.hn ถ้าเอา AN มาใส่ช่อง vn จะจับคู่ไม่ได้สักรายการ
     * (บทเรียนเดียวกับ ovst_fund_batch_item_ma ที่เก็บ an ไว้ในคอลัมน์ชื่อ vn)
     */
    where.push(ans.length
        ? "t.an IN (" + ans.map((x) => quote(pdo, x)).join(',') + ")"
        : (vns.length
            ? "t.vn IN (" + vns.map((x) => quote(pdo, x)).join(',') + ")"
            : "t.hn IN (" + hns.map((x) => quote(pdo, x)).join(',') + ")"));
    sql = `SELECT COUNT(*) AS cases,
                       COALESCE(SUM((SELECT ${amt} FROM opitemrece r WHERE r.an = t.an)),0) AS amount,
                       COUNT(DISTINCT t.hn) AS matched_keys
                FROM ipt t WHERE ` + where.join(' AND ');
  }

  const r = (await pdo.one(sql)) ?? {};
  return { cases:  toInt(r['cases'] ?? 0),
           amount: toFloat(r['amount'] ?? 0),
           matched_keys: toInt(r['matched_keys'] ?? 0) };
}

/**
 * เงื่อนไข SQL ของ "เคสทั้งหมด" ตามกฎของกองทุนนั้น (claim / debt / all)
 *
 * ***ต้องเอาไปกรองฝั่ง "ส่งเบิก" ด้วยเสมอ*** ไม่งั้นตัวเศษกับตัวหารคนละชุด
 * แล้ว % จะเกิน 100 ได้ - 1 ก.ย. 2569 อปท. ขึ้น 145% (ส่งเบิก 824 / เคสทั้งหมด 567)
 * เพราะมี 526 เคสที่ส่งไปแล้วแต่ไม่มีใบแจ้งหนี้ใน rcpt_debt เดือนนั้น จึงไม่อยู่ในตัวหาร
 *
 * $alias = ชื่อ alias ของตาราง ovst ในคิวรีนั้น
 */
/**
 * เงื่อนไข "ประสงค์เบิก" - ***ไม่ได้ปฏิเสธการเบิก*** (ไม่ใช่ "ต้องมี Y")
 * 3 พ.ย. 2569 เปลี่ยนจาก "ต้องมี request_funds = 'Y'" มาเป็น "ไม่มีแถวไหนตอบ N"
 * เพราะช่องนี้ว่างได้ ฝั่ง IPD ว่างถึง 772 AN จาก 4,352 (เป็นช่องของจอผู้ป่วยนอก)
 * ของเดิมช่องว่างถูกตีเป็นไม่ประสงค์เบิกแล้วหลุดจากตัวหารไปเงียบ ๆ (ดู hx_norequest_ids)
 *
 * ***ไม่ประสงค์เบิกต้องไม่ถูกนับตั้งแต่ฐานเคส*** (mazza 1 พ.ย. 2569 "เอามานับเฉพาะที่เป็น Y นะครับ")
 * คนไข้ที่แจ้งว่าไม่ใช้สิทธิ เราไม่ได้ส่งเบิกอยู่แล้ว ถ้ายังนับอยู่ในตัวหาร
 * % ส่งเบิกจะต่ำกว่าความจริงตลอด และกองที่คนสละสิทธิเยอะจะดูแย่โดยไม่มีเหตุ
 *
 * ***ต้องใช้ EXISTS ห้ามใช้ JOIN*** visit_pttype มีได้หลายแถวต่อ vn (คนไข้ถือหลายสิทธิ)
 * JOIN แล้วยอดเงินจะคูณจำนวนแถว (เคยโดนมาแล้วที่ SSOP clinicmember)
 *
 * ***ต้องใส่ทั้งฐานเคส (hx_collect) และฐานสถานะ (hx_rule_cond)***
 * ใส่ข้างเดียวจะได้ % ส่งเบิกเกิน 100
 *
 * ***ใช้เฉพาะ UC กับ อปท. เท่านั้น*** (mazza 1 พ.ย. 2569 "ปกส ข้าราชการไม่ต้องครับ
 * มีตารางของตัวเองอยู่ครับ") สองกองนั้นมีตารางประวัติการส่งของตัวเอง
 * (ovst_sks_sent_ma / ovst_sss_billtran) ซึ่งบอกอยู่แล้วว่าใบไหนถูกส่งจริง
 * ส่วน UC/อปท. ส่งผ่าน e-Claim/FDH ที่ไม่มีร่องรอยแบบนั้น request_funds จึงเป็นสัญญาณเดียวที่มี
 *
 * ปิดทั้งหมดได้ที่ setting request_funds_only = '0' เผื่อ รพ. ที่ไม่ได้คีย์ช่องนี้
 * (ค่าว่าง/NULL ก็ไม่นับ - 1 พ.ย. 2569 ตรวจแล้วเดือน ส.ค. เป็นต้นมามีค่าครบทุก visit)
 *
 * @param string $alias   alias ของ ovst (OPD) หรือ ipt (IPD) - ทั้งคู่มีคอลัมน์ vn
 * @param string $fundKey uc / ocs / sss / lgo
 */
export function hx_reqfund_funds(): string[] { return ['uc', 'lgo']; }

export function hx_reqfund_on(fundKey: string): boolean {
  return str(ct_setting('request_funds_only', '1')) === '1'
      && hx_reqfund_funds().includes(fundKey);
}

/**
 * ***เงื่อนไข SQL กลางของ "ปฏิเสธการเบิก"*** - ใช้ที่เดียวกันทุกจุดที่ต้องตัดสินเรื่องนี้
 * = มีแถวตอบ N และไม่มีแถวไหนตอบ Y (1 visit มีได้หลายสิทธิ ถ้าสิทธิใดขอเบิกถือว่าขอเบิก)
 * ***ห้ามใช้ NOT EXISTS(... = 'Y') เฉย ๆ*** เพราะช่องว่างจะถูกนับเป็นปฏิเสธด้วย
 * @param string $alias alias ของตารางที่มีคอลัมน์ vn (ovst หรือ ipt)
 */
export function hx_norequest_sql(alias: string): string {
  return `EXISTS (SELECT 1 FROM visit_pttype vrf WHERE vrf.vn = ${alias}.vn
                      AND TRIM(COALESCE(vrf.request_funds,'')) = 'N')
        AND NOT EXISTS (SELECT 1 FROM visit_pttype vrf2 WHERE vrf2.vn = ${alias}.vn
                          AND TRIM(COALESCE(vrf2.request_funds,'')) = 'Y')`;
}

export function hx_reqfund_cond(alias: string, fundKey: string): string {
  if (!hx_reqfund_on(fundKey)) return '';
  return 'AND NOT (' + hx_norequest_sql(alias) + ')';
}

/**
 * เคสที่ "ไม่ต้องเบิก" - ต้องไม่เข้าตัวหารของกองไหนเลย
 * (mazza 1 พ.ย. 2569 "ตัดออกให้หมดที่ไม่ต้องเบิก / เอาเฉพาะที่มีลูกหนี้ต้องเบิก
 *  ถ้าชำระเองไม่ต้องเอามานับเข้าเกณฑ์")
 *
 * เหตุผลที่ตัด
 *   1 ไม่มีค่าใช้จ่าย           - ไม่มีอะไรให้เบิก
 *   2 ปฏิเสธการเบิก            - visit_pttype.request_funds = 'N' (***ช่องว่างไม่นับ***)
 *   3 ปิดเคสแล้วในคิวแอปส่งออก  - process_ok = 'X' การเงินตัดสินใจไม่เบิกแล้ว
 *   4 คนไข้จ่ายเอง             - ไม่มีลูกหนี้ (OPD: rcpt_debt / IPD: opitemrece paidst='02')
 *   5 ต้องเรียกเก็บรายอื่นก่อน  - มีสิทธิ พรบ.รถ / ประกันชีวิต พ่วง (hx_thirdparty_pttypes)
 *
 * ***กติกาสำคัญ: ห้ามตัดเคสที่มีร่องรอยการส่งแล้ว*** (ยกเว้นข้อ 3 ซึ่งชัดเจนในตัว)
 * ถ้าไม่มีข้อนี้ ตัวหารจะเล็กกว่าตัวตั้ง แล้ว % ส่งเบิกเกิน 100
 * 1 พ.ย. 2569 วัดได้ว่า ข้าราชการ ก.ย. ถ้าตัดดื้อ ๆ จะเหลือ 13,638 ทั้งที่ส่งไปแล้ว 14,420
 *
 * @return array ชุด key => true (OPD คีย์ด้วย vn / IPD คีย์ด้วย an ให้ตรงกับ hx_roll)
 */
/**
 * ***สิทธิที่ต้องเรียกเก็บจากรายอื่นก่อนกองทุน***
 * (mazza 3 พ.ย. 2569 ชี้ที่ก้อน "พรบ.รถ + บัตรทอง" กับ "ประกันชีวิต + บัตรทอง" ว่า
 *  "อันนี้ตัดออกไปเลยครับ")
 *
 * ใบที่คนไข้มีสิทธิพวกนี้พ่วงมาด้วย โรงพยาบาลต้องไปเรียกเก็บจากรายนั้นก่อน
 * ส่วนเกินวงเงินค่อยมาเบิกกองทุน ใบจึงไม่เข้ารอบส่งเบิกตั้งแต่ต้น ***ไม่ใช่งานค้างของทีมส่งเบิก***
 *
 * วัด ส.ค. 69 ได้ชัดมาก - ใบที่มีสิทธิพ่วงแทบไม่เคยเข้ารอบ e-Claim เลย
 *   กลุ่มที่ไม่เคยเข้ารอบส่ง  มีสิทธิ พรบ.รถ ร่วม  41/64 = 64.1%
 *   กลุ่มที่ส่งไปแล้ว         มีสิทธิ พรบ.รถ ร่วม  13/3067 = 0.4%
 * ต่างกัน 160 เท่า ไม่ใช่เรื่องบังเอิญ
 *
 * ***ห้ามตัดใบที่ส่งไปแล้ว*** (ส.ค. 69 มี 19 ใบ 856,537 บาทที่มี พรบ. แต่ส่งไปแล้วจริง)
 * ถ้าตัดด้วยจะได้ตัวหารเล็กกว่าตัวตั้ง แล้ว % ส่งเบิกเกิน 100 - เช็คกับชุดร่องรอยส่งก่อนทุกครั้ง
 */
/**
 * ***รหัสสิทธิเป็นของแต่ละโรงพยาบาล ห้ามฮาร์ดโค้ด*** (mazza 15 ธ.ค. 2569
 * "แก้ให้ถูกสิครับ รพ.อื่นจะได้ใช้ได้")
 *
 * ของเดิมฝังรหัสของหาดใหญ่ไว้ตรง ๆ แล้วเอาไปตัดทุกโรงพยาบาล ซึ่งผิด
 * ที่พุทธบาทรหัสชุดเดียวกันเป็นคนละสิทธิกันหมด (23 = ต้นสังกัด ขรก.จ่ายตรง กทม. ·
 * 08 = ชำระเงิน สิทธิประกันสังคม) ตัดไป 40 ใบในเดือน พ.ย. 69 โดยไม่มีเหตุผล
 *
 * ***ค่าเริ่มต้นคือรายการเดิมของหาดใหญ่*** 103 จึงไม่ขยับสักหลัก
 * โรงพยาบาลอื่นแก้ได้ในหน้าตั้งค่า ใส่ '-' = ไม่ตัดสิทธิไหนเลย
 * (ช่องว่างใช้แทน "ไม่ตัด" ไม่ได้ เพราะ ct_setting ถือว่าค่าว่าง = ใช้ค่าเริ่มต้น)
 */
export function hx_thirdparty_pttypes(): string[] {
  const raw = ptrim(str(ct_setting('thirdparty_pttypes')));
  if (raw === '' || raw === '-') return [];
  /* PORT: PHP เก็บเป็นคีย์ array ('10' กลายเป็น int 10) แต่ลำดับใส่ยังคงเดิม และตอน quote ได้ '10' เหมือนกัน
     Set<string> ให้ลำดับ/การตัดซ้ำเดียวกัน */
  const out = new Set<string>();
  /* รหัสสิทธิมีตัวอักษรได้ (AA / K7 / BC) ตัดด้วยอะไรก็ได้ที่ไม่ใช่ตัวเลข-ตัวอักษร */
  for (let c of raw.split(/[^0-9A-Za-z_]+/)) {
    c = ptrim(c);
    if (c !== '') out.add(c);
  }
  return [...out];
}

/**
 * ตัดแถวของ พรบ./ประกันชีวิต ออกจากชุดที่จะเอาไปนับ
 * ใช้ก่อน hx_roll - เคสที่ถูกตัดจะไม่โผล่ทั้งตัวหารและก้อน "ไม่ต้องเบิก"
 * @param string $idKey 'vn' (OPD) หรือ 'an' (IPD)
 */
/**
 * ***ปกส. ผู้ป่วยใน - ใบที่ไม่ได้เบิกผ่าน AIPN*** (mazza 3 พ.ย. 2569 "ให้เหลือแต่ 34")
 * ทั้งสามอย่างนี้เป็นเงินที่มีคนเบิก แต่เบิกคนละช่องทาง ไม่ใช่งานของคิว AIPN
 *   - คลอดบุตร (มีสิทธิ 30 พ่วง)  pttype 30 ไม่มีช่องทางส่งในตาราง pttype เลย
 *   - ฟอกเลือด (สิทธิ 84 / 38)    ช่องทาง HD
 *   - คลินิกมะเร็ง (CA)           เมนู CA ของแอป SSOP
 *
 * วัด ส.ค. 69 - ใบที่มีสิทธิ 30 พ่วง 43/67 (64%) ไม่เคยเข้า AIPN เลย
 * ส่วนใบที่ไม่มี 30 ไม่เคยเข้าแค่ 16/299 (5%) ต่างกันชัดจนไม่ใช่เรื่องบังเอิญ
 *
 * ***ไม่ตัดใบที่ส่งไปแล้ว*** (คลอดบุตร 24 ใบเข้า AIPN จริง) ไม่งั้นยอดส่งเบิกจะหาย
 * และตัวหารจะเล็กกว่าตัวตั้งจน % เกิน 100
 */
export async function hx_sss_offchannel_ids(d1: string, d2: string, section: string, fileSent: Dict = {}): Promise<IdSet> {
  if (section.toUpperCase() !== 'IPD') return new Set();
  /* PORT: คีย์แคชใช้ JSON.stringify แทน md5(serialize()) - ใช้แค่แยกช่องแคช ไม่มีผลกับตัวเลข */
  const ck = `${d1}|${d2}|` + JSON.stringify(fileSent);
  return memoAsync(memoSssOffchannel, ck, () => hx_sss_offchannel_ids_raw(d1, d2, fileSent), 3);
}
export async function hx_sss_offchannel_ids_raw(d1: string, d2: string, fileSent: Dict = {}): Promise<IdSet> {
  const pdo  = await hx();
  const dCol = setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
  const ca   = (await hx_table_exists('clinicmember')) && (await hx_table_exists('clinic'))
        ? `OR EXISTS (SELECT 1 FROM clinicmember cm JOIN clinic cl ON cl.clinic = cm.clinic
                         WHERE cm.hn = i.hn AND cl.hosxp_clinic_type_id = 7)` : '';
  const ids = await pdo.column(`
        SELECT DISTINCT i.an FROM ipt i
         WHERE i.${dCol} BETWEEN ? AND ?
           AND (EXISTS (SELECT 1 FROM ipt_pttype t WHERE t.an = i.an
                          AND TRIM(COALESCE(t.pttype,'')) IN ('30','84','38'))
                ${ca})`, [d1, d2]);

  const ks   = await hx_sent_keysets(d1, d2, fileSent);
  const sent = new Set<string>([...keysOf(getOf(ks, 'sss_ipd')), ...keysOf(getOf(ks, 'uc_ipd')),
                                ...keysOf(getOf(ks, 'ocs_ipd')), ...keysOf(getOf(ks, 'lgo_ipd'))]);
  const out: IdSet = new Set();
  for (const an of ids)
    if (!sent.has(str(an))) out.add(str(an));
  return out;
}

/** ชุดที่ต้อง "หายไปทั้งก้อน" ก่อนนับ - พรบ./ประกันชีวิต + ของที่เบิกคนละช่องของ ปกส. IPD */
export async function hx_drop_ids(d1: string, d2: string, section: string, fileSent: Dict = {}): Promise<IdSet> {
  const a = await hx_thirdparty_ids(d1, d2, section, fileSent);
  const b = await hx_sss_offchannel_ids(d1, d2, section, fileSent);
  return new Set<string>([...a, ...b]);
}

export async function hx_drop_thirdparty<T extends Dict>(rows: T[], idKey: string, d1: string, d2: string,
                                                         section: string, fileSent: Dict = {}): Promise<T[]> {
  const tp = await hx_drop_ids(d1, d2, section, fileSent);
  if (!tp.size) return rows;
  const out: T[] = [];
  for (const r of rows) if (!tp.has(str(r[idKey] ?? ''))) out.push(r);
  return out;
}

export async function hx_thirdparty_ids(d1: string, d2: string, section: string, fileSent: Dict = {}): Promise<IdSet> {
  const ck = `${d1}|${d2}|` + section.toUpperCase() + '|' + JSON.stringify(fileSent);
  return memoAsync(memoThirdparty, ck, () => hx_thirdparty_ids_raw(d1, d2, section, fileSent), 4);
}
export async function hx_thirdparty_ids_raw(d1: string, d2: string, section: string, fileSent: Dict = {}): Promise<IdSet> {
  const pdo = await hx();
  const pts = hx_thirdparty_pttypes();
  if (!pts.length) return new Set();
  const inList = pts.map((x) => quote(pdo, x)).join(',');
  let sfx: string, sql: string;

  if (section.toUpperCase() === 'IPD') {
    sfx     = '_ipd';
    const dateCol = setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
    /* ฝั่งผู้ป่วยในสิทธิอยู่ที่ ipt_pttype - ฐานไหนไม่มีตารางนี้ตกกลับไปใช้ ipt.pttype */
    sql = await hx_table_exists('ipt_pttype')
         ? `SELECT DISTINCT t.an FROM ipt_pttype t
                 WHERE t.an IN (SELECT an FROM ipt WHERE ${dateCol} BETWEEN ? AND ?)
                   AND TRIM(COALESCE(t.pttype,'')) IN (${inList})`
         : `SELECT DISTINCT i.an FROM ipt i
                 WHERE i.${dateCol} BETWEEN ? AND ? AND TRIM(COALESCE(i.pttype,'')) IN (${inList})`;
  } else {
    sfx = '_opd';
    sql = `SELECT DISTINCT v.vn FROM visit_pttype v
                 WHERE v.vn IN (SELECT vn FROM ovst
                                 WHERE vstdate BETWEEN ? AND ? AND COALESCE(an,'') = '')
                   AND TRIM(COALESCE(v.pttype,'')) IN (${inList})`;
  }
  const ids = await pdo.column(sql, [d1, d2]);

  const ks   = await hx_sent_keysets(d1, d2, fileSent);
  const sent = new Set<string>();
  for (const fk of ['uc', 'ocs', 'sss', 'lgo']) for (const k of keysOf(getOf(ks, fk + sfx))) sent.add(k);

  const out: IdSet = new Set();
  for (const id of ids)
    if (!sent.has(str(id))) out.add(str(id));
  return out;
}

export async function hx_noclaim_ids(d1: string, d2: string, section: string, fileSent: Dict = {}): Promise<IdSet> {
  /* ยิงซ้ำ 2 รอบต่อเดือน (hx_collect + hx_box2) รอบละ 16-18 วินาที - จำไว้รอบเดียวพอ */
  const ck = `${d1}|${d2}|` + section.toUpperCase() + '|' + JSON.stringify(fileSent);
  /**
   * ***ก้อน พรบ./ประกันชีวิต ไม่ได้อยู่ในนี้*** (mazza 3 พ.ย. 2569 "พรบ เอาออกไปเลยครับ")
   * v95 เคยเอามากองไว้ที่นี่ แล้วมันไปโผล่ที่บรรทัด "ไม่รวมเคสที่ไม่ต้องเบิก" ใต้แถวชิป
   * ซึ่งยังเห็นเลขอยู่ ต้องหายทั้งก้อนเหมือน CA ของ ปกส. จึงไปตัดที่ต้นทางแทน
   * (hx_collect / hx_box2 ข้ามไปเลยก่อนนับ - ดู hx_thirdparty_ids)
   */
  return memoAsync(memoNoclaim, ck, () => hx_noclaim_ids_raw(d1, d2, section, fileSent), 4);
}
export async function hx_noclaim_ids_raw(d1: string, d2: string, section: string, fileSent: Dict = {}): Promise<IdSet> {
  const pdo = await hx();
  if (section.toUpperCase() === 'IPD') {
    const dateCol = setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
    const sql = `
          WITH uni AS (SELECT t.an, t.vn FROM ipt t WHERE t.${dateCol} BETWEEN :a AND :b),
          money AS (SELECT r.an, SUM(r.sum_price) amt FROM opitemrece r
                    WHERE r.an IN (SELECT an FROM uni) GROUP BY r.an),
          trace AS (SELECT i.vn AS an FROM ovst_fund_batch_item_ma i
                    UNION SELECT c.an FROM cipn_sent_ma c)
          SELECT u.an AS id, (SELECT t2.hn FROM ipt t2 WHERE t2.an = u.an LIMIT 1) AS hn
          FROM uni u
          LEFT JOIN money m ON m.an = u.an
          LEFT JOIN trace tr ON tr.an = u.an
          WHERE tr.an IS NULL AND (
                COALESCE(m.amt,0) <= 0
             OR (` + hx_norequest_sql('u') + `)
             OR NOT EXISTS (SELECT 1 FROM opitemrece rr WHERE rr.an = u.an AND rr.paidst = '02'))`;
    return hx_noclaim_minus(await pdo.query(sql, { ':a': d1, ':b': d2 }), fileSent);
  }

  const sql = `
      WITH uni AS (
        SELECT o.vn, o.hn FROM ovst o
        WHERE COALESCE(o.an,'') = '' AND o.vstdate BETWEEN :a AND :b
      ),
      money AS (SELECT r.vn, SUM(r.sum_price) amt FROM opitemrece r
                WHERE r.vstdate BETWEEN :a2 AND :b2 AND (r.an IS NULL OR r.an = '')
                GROUP BY r.vn),
      blk AS (
        SELECT split_part(l.vn::text,'_',1) vn, TRIM(COALESCE(l.process_ok,'')) po
          FROM ovst_sks_billtran_list_ma l WHERE l.dttran::date BETWEEN :a3 AND :b3
        UNION ALL
        SELECT split_part(l.vn::text,'_',1), TRIM(COALESCE(l.process_ok,''))
          FROM ovst_sss_billtran_list_ma l WHERE l.dttran::date BETWEEN :a4 AND :b4
      ),
      bl AS (SELECT DISTINCT ON (vn) vn, po FROM blk ORDER BY vn, (po <> '') DESC),
      dbt AS (SELECT DISTINCT d.vn FROM rcpt_debt d WHERE d.debt_date BETWEEN :a5 AND :b5),
      trace AS (
        SELECT vn FROM bl
        UNION SELECT i.vn FROM ovst_fund_batch_item_ma i
        UNION SELECT f.vn FROM fdh_claim_status f WHERE f.fdh_reservation_status = 'Y'
        UNION SELECT e.vn FROM ovst_eclaim e
      )
      SELECT u.vn AS id, u.hn
      FROM uni u
      LEFT JOIN money m ON m.vn = u.vn
      LEFT JOIN bl      ON bl.vn = u.vn
      LEFT JOIN dbt     ON dbt.vn = u.vn
      LEFT JOIN trace tr ON tr.vn = u.vn
      WHERE bl.po = 'X'
         OR (tr.vn IS NULL AND (
                COALESCE(m.amt,0) <= 0
             OR dbt.vn IS NULL
             OR (` + hx_norequest_sql('u') + `)))`;
  const rows = await pdo.query(sql, { ':a': d1, ':b': d2, ':a2': d1, ':b2': d2, ':a3': d1, ':b3': d2,
                                      ':a4': d1, ':b4': d2, ':a5': d1, ':b5': d2 });
  return hx_noclaim_minus(rows, fileSent);
}

/**
 * เอาใบที่ "ส่งผ่านไฟล์ที่นำเข้าเอง" ออกจากชุดไม่ต้องเบิก
 * อปท. ส่งด้วยโปรแกรม e-Claim ของ HOSxP ซึ่ง export เป็นไฟล์ ไม่มีร่องรอยในฐานเลย
 * ต้องอาศัยไฟล์ที่นำเข้าหน้า import.php เป็นหลักฐานการส่ง
 * 1 พ.ย. 2569 ไม่มีข้อนี้ -> พ.ย. อปท. OPD ส่งเบิก 6 แต่เคสทั้งหมด 0 (% เกิน 100)
 */
/**
 * เอาใบที่ "ส่งผ่านไฟล์ที่นำเข้าเอง" ออกจากชุดไม่ต้องเบิก
 *
 * อปท. ส่งด้วยโปรแกรม e-Claim ของ HOSxP ซึ่ง export เป็นไฟล์ ไม่มีร่องรอยในฐานเลย
 * ต้องอาศัยไฟล์ที่นำเข้าหน้า import.php เป็นหลักฐานการส่ง
 * ***บางกองเก็บเป็น HN ไม่ใช่ vn/an*** (อปท. OPD มีแต่ HN 244 ราย) จึงต้องเช็คทั้งสองทาง
 * ใช้เกณฑ์เดียวกับฝั่งที่นับว่า "ส่งแล้ว" (hx_status_sources) จะได้ไม่ขัดกันเอง
 *
 * 1 พ.ย. 2569 ไม่มีข้อนี้ -> พ.ย. อปท. OPD ส่งเบิก 6 แต่เคสทั้งหมด 0 (% เกิน 100)
 *
 * @param array $rows      แถวจากคิวรี มี id กับ hn
 * @param array $fileSent  ['vn'=>[], 'an'=>[], 'hn'=>[]]
 */
export function hx_noclaim_minus(rows: Row[], fileSent: Dict): IdSet {
  /* PORT: array_flip รับเฉพาะ string/int (ค่าอื่นข้ามพร้อม warning) - กรองแบบเดียวกัน */
  const flip = (a: unknown): Set<string> => new Set(
    (Array.isArray(a) ? a : a === null || a === undefined ? [] : typeof a === 'object' ? Object.values(a) : [a])
      .filter((v) => typeof v === 'string' || (typeof v === 'number' && Number.isInteger(v))).map(String));
  const byId = new Set<string>([...flip(fileSent['vn'] ?? []), ...flip(fileSent['an'] ?? [])]);
  const byHn = flip(fileSent['hn'] ?? []);
  const out: IdSet = new Set();
  for (const r of rows) {
    const id = str(r['id'] ?? '');
    if (id === '') continue;
    if (byId.has(id)) continue;                              // ส่งแล้วด้วย vn/an
    if (byHn.has(str(r['hn'] ?? ''))) continue;              // ส่งแล้วด้วย hn
    out.add(id);
  }
  return out;
}

/** กองที่ต้องตัด UC 2 ออกจากตัวหาร - ผู้ป่วยนอกเท่านั้น */
export function hx_nopay_funds(): string[] { return ['uc_opd']; }

/**
 * ***UC 2 = ผู้ป่วยนอกสิทธิ UC ที่ขึ้นทะเบียนกับเราเอง และไม่เข้ากองพิเศษใด ๆ***
 *
 * กลุ่มนี้ "ส่งไปแล้วแต่ไม่ได้เงินรายครั้ง" เพราะอยู่ในงบเหมาจ่ายรายหัว
 * และ HOSxP ไม่เก็บสถานะการส่งรายคนให้ด้วย ถ้านับรวมเป็นตัวหาร
 * มันจะไปกองอยู่ใน "ยังไม่ส่ง" ตลอดกาล ทำให้ยอดค้างดูใหญ่เกินจริง
 * (mazza 1 พ.ย. 2569 "เป็น UC 2 เขาส่งนะครับ แต่ไม่ได้มีสถานะ และไม่ได้เงิน")
 *
 * ***ใช้กับผู้ป่วยนอกเท่านั้น*** ผู้ป่วยในจ่ายตาม DRG เบิกได้ทุกรายไม่ว่าขึ้นทะเบียนที่ไหน
 * 1 พ.ย. 2569 วัดได้ว่า UC IPD ก.ย. ในเขตส่งเบิก 45% นอกเขต 44% = อัตราเดียวกัน
 * เอาเกณฑ์นี้ไปใช้กับ IPD จะตัดเงินที่เบิกได้จริงทิ้ง 62.5 ล้านในเดือนเดียว
 *
 * "ไม่เข้ากองพิเศษ" = ไม่มีใน ovst_fund_batch_item_ma (CLOPI / SPECC / TELMED / FS9)
 * พวกที่เข้ากองพิเศษเบิกได้รายครั้ง ต้องนับตามปกติ
 */
export async function hx_uc2_ids(d1: string, d2: string): Promise<IdSet> {
  return memoAsync(memoUc2, `${d1}|${d2}`, () => hx_uc2_ids_raw(d1, d2));
}
export async function hx_uc2_ids_raw(d1: string, d2: string): Promise<IdSet> {
  const db0 = await hx();
  /* BMS API บล็อก opdconfig - ใช้รหัส รพ. จาก session ของ HOSxP แทน */
  const hosp = db0.hospcode !== undefined ? db0.hospcode
    : str(await db0.value("SELECT hospitalcode FROM opdconfig LIMIT 1"));
  if (hosp === '') return new Set();
  const ids = await (await hx()).column(`
        SELECT DISTINCT o.vn FROM ovst o
        WHERE o.vstdate BETWEEN ? AND ? AND COALESCE(o.an,'') = ''
          AND EXISTS (SELECT 1 FROM visit_pttype v
                       WHERE v.vn = o.vn AND TRIM(COALESCE(v.hospmain,'')) = ?)
          AND NOT EXISTS (SELECT 1 FROM ovst_fund_batch_item_ma i WHERE i.vn = o.vn)`, [d1, d2, hosp]);
  return new Set(ids.map(str));
}

/**
 * ชุด id ที่ "ประสงค์เบิก" ไว้ให้ hx_roll นับเป็นตัวเลขอีกชุดหนึ่ง
 *
 * ทำไมไม่กรองที่ WHERE ของ hx_collect: คำสั่งเดียวนั้นดึงมาทุกกองพร้อมกัน
 * กรองตรงนั้นจะไปตัด ข้าราชการ/ประกันสังคม ไปด้วย ซึ่งไม่ต้องการ
 * จึงนับแยกไว้เป็น cases_*_rf แล้วให้ hx_pick เลือกใช้เฉพาะกองที่ต้องการ
 *
 * @return array ชุด key => true  (OPD คีย์ด้วย vn / IPD คีย์ด้วย an ให้ตรงกับ hx_roll)
 */
export async function hx_reqfund_ids(d1: string, d2: string, section: string): Promise<IdSet> {
  return memoAsync(memoReqfund, `${d1}|${d2}|` + section.toUpperCase(),
                   () => hx_reqfund_ids_raw(d1, d2, section), 4);
}
export async function hx_reqfund_ids_raw(d1: string, d2: string, section: string): Promise<IdSet> {
  const pdo = await hx();
  let sql: string;
  if (section.toUpperCase() === 'IPD') {
    const dateCol = setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
    sql = `SELECT DISTINCT i.an FROM ipt i
                             WHERE i.${dateCol} BETWEEN ? AND ?
                               AND NOT (` + hx_norequest_sql('i') + ")";
  } else {
    /* ฝั่งนอกต้องเป็นด้านตรงข้ามของ hx_norequest_opd_sql เป๊ะ = มีแถวตอบ Y */
    sql = `SELECT DISTINCT o.vn FROM ovst o
                             WHERE o.vstdate BETWEEN ? AND ?
                               AND EXISTS (SELECT 1 FROM visit_pttype vrf WHERE vrf.vn = o.vn
                                             AND TRIM(COALESCE(vrf.request_funds,'')) = 'Y')`;
  }
  return new Set((await pdo.column(sql, [d1, d2])).map(str));
}
/**
 * ***"ไม่ประสงค์เบิก" ต้องเป็น N ที่คีย์ไว้จริง ไม่ใช่ช่องว่าง***
 * (3 พ.ย. 2569 mazza ถามว่า "ผู้ป่วยในทำไมถึงยังมี UC ที่ไม่ประสงค์เบิก")
 *
 * v92 ใช้เกณฑ์ "ไม่มีแถวไหนเป็น Y" ซึ่งรวมช่องว่างเข้ามาด้วย วัด ส.ค. 69 ได้
 *   OPD  Y 82,337 · N 70 · ว่าง 191 visit        -> ช่องว่าง 0.2% พอใช้ได้
 *   IPD  Y 3,505  · N 74 · ว่าง 772 AN           -> ***ช่องว่าง 18%***
 * เพราะ request_funds เป็นช่องของจอผู้ป่วยนอก ตอน admit ไม่มีใครมาคีย์
 * ipt_pttype ไม่มีคอลัมน์ request_funds ให้ใช้เลย ฝั่ง IPD จึงไม่มีสัญญาณของตัวเอง
 *
 * ช่องว่างต้องไปอยู่ "ยังไม่ได้ส่งเบิก" (ต้องไปตาม) ไม่ใช่ "ไม่ประสงค์เบิก" (ไม่ต้องตาม)
 * ตีผิดทางนี้อันตรายกว่า เพราะเงินที่ควรตามจะถูกปิดบัญชีไปเงียบ ๆ
 *
 * @return array ชุด key => true (OPD คีย์ด้วย vn / IPD คีย์ด้วย an)
 */
/**
 * ***เงื่อนไข "ไม่ประสงค์เบิก" ของฝั่งผู้ป่วยนอก*** (mazza 4 พ.ย. 2569)
 * นับทั้ง request_funds = 'N' และ ***ช่องว่าง*** คือถือว่าไม่ขอเบิกถ้าไม่มีแถวไหนตอบ Y
 * ต่างจากฝั่งผู้ป่วยในที่ยังต้องมีแถวตอบ N ชัด ๆ (ดู hx_norequest_sql)
 * @param string $alias alias ของตารางที่มีคอลัมน์ vn
 */
export function hx_norequest_opd_sql(alias: string): string {
  return `NOT EXISTS (SELECT 1 FROM visit_pttype vrf WHERE vrf.vn = ${alias}.vn
                           AND TRIM(COALESCE(vrf.request_funds,'')) = 'Y')`;
}

export async function hx_norequest_ids(d1: string, d2: string, section: string): Promise<IdSet> {
  return memoAsync(memoNorequest, `${d1}|${d2}|` + section.toUpperCase(),
                   () => hx_norequest_ids_raw(d1, d2, section), 4);
}
export async function hx_norequest_ids_raw(d1: string, d2: string, section: string): Promise<IdSet> {
  const pdo = await hx();
  /* ฝั่งใน: ต้องมีแถวตอบ N ชัด ๆ และไม่มีแถวไหนตอบ Y
     ฝั่งนอก: ไม่มีแถวไหนตอบ Y ก็พอ (N หรือ ว่าง) - mazza 4 พ.ย. 2569 */
  const cond = section.toUpperCase() === 'IPD' ? hx_norequest_sql('t') : hx_norequest_opd_sql('t');
  let sql: string;
  if (section.toUpperCase() === 'IPD') {
    const dateCol = setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
    /**
     * ***ต้องเป็นสิทธิที่ใช้เบิกจริงเท่านั้น*** (mazza 5 พ.ย. 2569)
     * ของเดิมอ่าน request_funds จาก visit_pttype ของ visit ที่รับเข้า ซึ่งมีได้หลายสิทธิ
     * คนไข้คีย์ "ไม่เบิก" ไว้ที่สิทธิ 10 (ชำระเงินเอง) ตอนมา OPD พอ admit ด้วยสิทธิ UC
     * ระบบลากธงนั้นมาด้วย -> ตัดทิ้งทั้งที่ สปสช. รับเคลมและจ่ายเงินแล้ว
     * กติกาใหม่: ดูเฉพาะแถวที่ pttype ตรงกับสิทธิใน ipt_pttype ของ admission นั้น
     */
    sql = `SELECT DISTINCT t.an FROM ipt t
                              WHERE t.${dateCol} BETWEEN ? AND ?
                                AND EXISTS (SELECT 1 FROM visit_pttype v
                                              JOIN ipt_pttype ip ON ip.an = t.an
                                               AND TRIM(COALESCE(ip.pttype,'')) = TRIM(COALESCE(v.pttype,''))
                                             WHERE v.vn = t.vn
                                               AND TRIM(COALESCE(v.request_funds,'')) = 'N')
                                AND NOT EXISTS (SELECT 1 FROM visit_pttype v2
                                              JOIN ipt_pttype ip2 ON ip2.an = t.an
                                               AND TRIM(COALESCE(ip2.pttype,'')) = TRIM(COALESCE(v2.pttype,''))
                                             WHERE v2.vn = t.vn
                                               AND TRIM(COALESCE(v2.request_funds,'')) = 'Y')`;
  } else {
    sql = `SELECT DISTINCT t.vn FROM ovst t
                              WHERE t.vstdate BETWEEN ? AND ? AND ${cond}`;
  }
  return new Set((await pdo.column(sql, [d1, d2])).map(str));
}

export async function hx_rule_cond(fundKey: string, alias: string, d1: string, d2: string, section = 'OPD'): Promise<string> {
  const pdo = await hx();

  /**
   * ฝั่งผู้ป่วยในผูกด้วย an - $alias ต้องเป็น alias ของตาราง ipt
   * ทั้งกฎ "เป็นลูกหนี้" และ "มีการจองเคลม" ใช้เงื่อนไขเดียวกัน
   * (เหตุผลอยู่ที่ hx_debt_ans / hx_collect - rcpt_debt กับ fdh_claim_status เป็นของฝั่ง OPD)
   */
  // ต่อท้ายทุกเส้นทาง - ไม่ประสงค์เบิกไม่นับ ไม่ว่ากฎนับเคสของกองนั้นจะเป็นอะไร
  const rf = hx_reqfund_cond(alias, fundKey);

  if (section.toUpperCase() === 'IPD') {
    if (ct_case_rule(fundKey) === 'all') return rf;
    return `AND EXISTS (SELECT 1 FROM opitemrece rr
                             WHERE rr.an = ${alias}.an AND rr.paidst = '02') ${rf}`;
  }

  switch (ct_case_rule(fundKey)) {
    case 'claim':
      return `AND EXISTS (SELECT 1 FROM fdh_claim_status f
                                 WHERE f.vn = ${alias}.vn AND f.fdh_reservation_status = 'Y'
                                   AND COALESCE(f.fdh_cancel_status,'N') <> 'Y') ${rf}`;
    case 'debt':
      return `AND EXISTS (SELECT 1 FROM rcpt_debt dbt
                                 WHERE dbt.vn = ${alias}.vn
                                   AND dbt.debt_date BETWEEN ` + quote(pdo, d1) + " AND " + quote(pdo, d2) + `) ${rf}`;
    default:
      return rf;
  }
}

/** เลือกตัวเลขตามนิยามของกองทุนนั้น -> ['cases'=>, 'amount'=>] */
/** กองที่ ส่งเบิก/ผ่าน มาจากแอปส่งออก (นับเป็น "ใบ") - ดู hx_app_basis() */
/**
 * ***CA (คลินิกมะเร็ง) ไม่ใช่การเบิก SSOP ปกติ - ไม่นับรวมในกองประกันสังคม***
 *
 * คนไข้ที่เป็นสมาชิกคลินิกประเภท 7 (hosxp_clinic_type_id = 7) เบิกคนละช่องทาง
 * แอป SSOP เองก็แยกหน้า "เตรียมข้อมูล CA" ออกจาก "เตรียมข้อมูล (ปกติ)" ด้วยเงื่อนไขนี้
 * (mazza 1 พ.ย. 2569 "CA มันไม่ใช่เบิก SSOP ปกติครับ เอาออกไปเลย")
 *
 * 1 พ.ย. 2569 ที่ตัดออก: ส.ค. 1,235 ใบ 1.79 ล้าน · ก.ย. 282 ใบ 0.56 ล้าน
 *
 * ***ใช้ชุดเดียวกันทุกจุดที่แตะตาราง ovst_sss_billtran_list_ma*** ไม่งั้นตัวตั้งกับตัวหารคนละฐาน
 *   hx_app_basis() / hx_c_open() / hx_stm_received() / hx_live_by_month()
 *
 * @param string $alias ชื่อย่อของตาราง *_billtran_list_ma ในคิวรีนั้น
 */
export function hx_sss_ca_exclude(alias = 'b'): string {
  return `NOT EXISTS (
              SELECT 1 FROM ovst ov
              JOIN clinicmember cm ON cm.hn = ov.hn
              JOIN clinic cl ON cl.clinic = cm.clinic AND cl.hosxp_clinic_type_id = 7
              WHERE ov.vn = split_part(${alias}.vn::text, '_', 1))`;
}

export function hx_app_basis_funds(): string[] { return ['ocs_opd', 'sss_opd']; }

export function hx_pick(v: Dict, fundKey: string, fundCode = ''): Dict {
  /**
   * ***กองที่ยึดตัวเลขของแอปส่งออก ต้องนับเคสทั้งหมดแบบ all เสมอ***
   * ตัวตั้ง (ส่งเบิก) มาจากคิวใบของแอป ถ้าตัวหารยังถูกกฎ debt/claim กรองอยู่
   * จะได้ตัวหารน้อยกว่าตัวตั้ง แล้ว %% ส่งเบิกเกิน 100
   * บังคับในโค้ดแทนการไปแก้ค่าตั้งค่าในฐานของแต่ละเครื่อง จะได้ไม่ต้องตามไปกดทีละที่
   * (1 พ.ย. 2569 - เครื่อง 103 ตั้ง rule_ocs = debt ไว้ ถ้าไม่บังคับตรงนี้ต้องไปแก้เองที่เครื่อง)
   */
  const rule = hx_app_basis_funds().includes(fundCode) ? 'all' : ct_case_rule(fundKey);
  // UC / อปท. ไม่นับใบที่ปฏิเสธการเบิก -> ใช้ตัวนับชุด _rf (ดู hx_reqfund_ids)
  const x = hx_reqfund_on(fundKey) ? '_rf' : '';
  /* PORT: คีย์ที่ไม่มี PHP ได้ null (+ warning) - ใช้ ?? null ให้ null - 0 = 0 เหมือน PHP */
  let r: Dict;
  if (rule === 'claim')     r = { cases: v['cases_claim' + x] ?? null, amount: v['amount_claim' + x] ?? null };
  else if (rule === 'debt') r = { cases: v['cases_debt' + x] ?? null,  amount: v['amount_debt' + x] ?? null };
  else                      r = { cases: v['cases_all' + x] ?? null,   amount: v['amount_all' + x] ?? null };

  /* UC 2 ไม่มีเงินให้เบิก ตัดออกจากตัวหาร แต่คืนยอดที่หักไว้ให้หน้าจอเขียนกำกับ */
  r['nopay_cases'] = 0.0; r['nopay_amount'] = 0.0;
  if (hx_nopay_funds().includes(fundCode)) {
    r['nopay_cases']  = toFloat(v['cases_uc2'] ?? 0);
    r['nopay_amount'] = toFloat(v['amount_uc2'] ?? 0);
    r['cases']  = Math.max(0, toFloat(r['cases'])  - r['nopay_cases']);
    r['amount'] = Math.max(0, toFloat(r['amount']) - r['nopay_amount']);
  }

  /* เคสที่ไม่ต้องเบิก ถูกข้ามไปตั้งแต่ hx_roll แล้ว ตรงนี้แค่เอายอดมารวมรายงาน */
  r['nopay_cases']  += toFloat(v['cases_nc'] ?? 0);
  r['nopay_amount'] += toFloat(v['amount_nc'] ?? 0);
  return r;
}

/** ป้ายอธิบายนิยาม (ไว้แสดงบนหน้าจอ) */
export function hx_rule_label(fundKey: string): string {
  return hx_rule_name(ct_case_rule(fundKey));
}

export function hx_rule_name(rule: string): string {
  return rule === 'claim' ? 'มีการจองเคลม'
       : (rule === 'debt' ? 'เป็นลูกหนี้' : 'ทุก visit / admission ของกลุ่มสิทธิ');
}

/* =====================================================================
 * ใบแจ้งยอดจาก สกส. (STM)
 *
 * ไฟล์ .xml ที่ สกส. ส่งกลับมาต่องวด ถูกนำเข้าไว้ใน HOSxP แล้ว 2 ตาราง
 *   ovst_sks_stm_ma       หัวใบ  - stm_no / account_id (COCD,EOCD,POCD) / acc_period
 *                                 / date_start..date_due / amount / item_count
 *   ovst_sks_stm_item_ma  รายใบ  - invno / sys / hn / dttran / amount / paid / rid
 *
 * ***ห้ามเชื่อคอลัมน์ matched ของตารางนั้น***
 * 29 ก.ย. 2569 ตรวจพบว่าธงนี้บอกจับคู่ไม่ได้ 4,210 รายการ แต่พอเอา invno
 * ไปหาใน ovst_sks_sent_ma เองกลับเจอ 3,898 รายการ (93%) - ธงไม่ครบ ไม่ใช่ข้อมูลหาย
 * ที่เหลือจริง ๆ คือ sys=HD (ไตเทียม ส่งคนละช่องทาง) กับ sys=1
 * ===================================================================== */

/**
 * เงื่อนไข SQL: รายการ STM นี้ตรงกับใบที่เราส่งไปหรือเปล่า
 *
 * ใบแจ้งยอดผู้ป่วยนอกกับผู้ป่วยในใช้คีย์คนละอย่าง
 *   ผู้ป่วยนอก (COCD/EOCD/POCD) invno = เลขใบแจ้งหนี้ -> ovst_sks_sent_ma.invno
 *   ผู้ป่วยใน  (CIGN)           invno = เลข AN ตรง ๆ  -> ipt.an
 * 29 ก.ย. 2569 วัดแล้ว CIGN ผูกกับ ipt.an ได้ 329/329 (100%)
 * ส่วน cipn_sent_ma ได้แค่ 61% จึงใช้ ipt.an เป็นหลัก
 */
export function hx_stm_match_cond(alias = 'i'): string {
  return `EXISTS (SELECT 1 FROM ovst_sks_sent_ma s  WHERE s.invno::text = ${alias}.invno)
         OR EXISTS (SELECT 1 FROM ovst_sks_billtran b WHERE b.invno::text = ${alias}.invno)
         OR EXISTS (SELECT 1 FROM ipt t              WHERE t.an::text    = ${alias}.invno)`;
}

/** รายการใบแจ้งยอดทั้งหมด พร้อมผลจับคู่ที่คำนวณเอง */
export async function hx_stm_list(): Promise<Row[]> {
  const m = hx_stm_match_cond('i');
  const sql = `
      SELECT h.stm_no, h.account_id, h.acc_period, h.date_start, h.date_end,
             h.date_due, h.date_issue, h.amount, h.item_count, h.imported_at,
             COUNT(i.*)                                          AS n_item,
             COUNT(i.*) FILTER (WHERE ${m})                        AS n_match,
             COALESCE(SUM(i.amount),0)                           AS amt_item,
             COALESCE(SUM(i.amount) FILTER (WHERE ${m}),0)         AS amt_match,
             COALESCE(SUM(i.paid),0)                             AS amt_paid
      FROM ovst_sks_stm_ma h
      LEFT JOIN ovst_sks_stm_item_ma i ON i.stm_no = h.stm_no
      GROUP BY h.stm_no, h.account_id, h.acc_period, h.date_start, h.date_end,
               h.date_due, h.date_issue, h.amount, h.item_count, h.imported_at
      ORDER BY h.acc_period, h.account_id`;
  return (await hx()).query(sql);
}

/** รายการในใบแจ้งยอดใบหนึ่ง - $only = 'no' เอาเฉพาะที่จับคู่ไม่ได้ */
export async function hx_stm_items(stmNo: string, only = '', limit = 300): Promise<Row[]> {
  const m  = hx_stm_match_cond('i');
  const wh = only === 'no' ? `AND NOT (${m})` : (only === 'yes' ? `AND (${m})` : '');
  return (await hx()).query(`
      SELECT i.invno, i.sys, i.hn, i.namepat, i.dttran, i.amount, i.paid, i.rid,
             CASE WHEN ${m} THEN 'Y' ELSE 'N' END AS ok,
             (SELECT s.vn FROM ovst_sks_sent_ma s WHERE s.invno::text = i.invno LIMIT 1) AS vn
      FROM ovst_sks_stm_item_ma i
      WHERE i.stm_no = ? ${wh}
      ORDER BY i.dttran, i.invno
      LIMIT ${Math.trunc(limit)}`, [stmNo]);
}

/**
 * ใบที่ "เราส่งไปแล้ว" ในช่วงวันที่นั้น แต่ยังไม่โผล่ในใบแจ้งยอดใบไหนเลย
 * = ยังไม่ถูกรับเข้างวด ต้องตามต่อ
 */
export async function hx_stm_missing(d1: string, d2: string): Promise<{ cases: number; amount: number }> {
  const r = (await (await hx()).one(`
      SELECT COUNT(*) AS n, COALESCE(SUM(claimamt),0) AS amt
      FROM (
        SELECT DISTINCT ON (s.invno) s.invno, COALESCE(s.claimamt,0) AS claimamt
        FROM ovst_sks_sent_ma s
        WHERE s.dttran::date BETWEEN ? AND ?
          AND NOT EXISTS (SELECT 1 FROM ovst_sks_stm_item_ma i WHERE i.invno = s.invno::text)
        ORDER BY s.invno
      ) q`, [d1, d2])) ?? {};
  return { cases: toInt(r['n'] ?? 0), amount: toFloat(r['amt'] ?? 0) };
}

/**
 * ยอด ส่งเบิก / ผ่าน / รอตรวจ ตามนิยามของ "แอปที่ส่งจริง" (CSOP Export / SSOP Export)
 *
 * ***สองกองนี้ต้องเชื่อแอปเจ้าของเรื่อง ไม่ใช่คิดเอง*** (mazza 1 พ.ย. 2569 "อันไหนถูกเอาอันนั้น")
 *
 * หลักฐานว่าของเดิมผิด: ข้าราชการ OPD ก.ย. 69
 *   claim_track เดิมอ่าน ovst_sks_sent_ma.claimamt ได้ 13.31 ล้าน
 *   แต่ใบแจ้งยอด สกส. จ่ายคืนจริง 23.02 ล้าน -> รับเงินคืนเกินยอดที่ส่งไปไม่ได้
 *   ตารางพัก ovst_sks_billtran_list_ma บอก 25.28 ล้าน ซึ่งมากกว่าที่จ่ายคืน = สมเหตุผล
 *   สาเหตุ: claimamt ใน sent_ma ไม่ตรงกับใน list_ma (1,025 vs 1,752 บาท/visit)
 *   ไม่ใช่เพราะ 1 visit หลายใบ (ต่างกันแค่ 128,371 บาท ตรวจแล้ว)
 *
 * ใช้คิวรีเดียวกับหน้าแรกของแอปทั้งสองตัวเป๊ะ ๆ ตรวจแล้ว SSOP ตรงทุกหลัก
 * (36,910 ใบ / 33.56 / 33.06 / 19.29 ล้าน เท่ากับที่ขึ้นบนจอเขา)
 *
 * หน่วยเป็น "ใบ" (invno) ไม่ใช่ "ราย" (vn) - เท่ากับที่แอปเขารายงาน
 * ตัด process_ok='X' (ใบที่ปิดเคสแล้ว ไม่เบิก) ออกทุกช่อง
 *
 * ***ไม่คืน cases_c/amount_c*** ช่องนั้นยังใช้ยอดสะสม "เคยถูกตีกลับ" จากประวัติการส่ง
 * ส่วน "ยังค้างต้องแก้" อยู่ใน cases_c_open (ดู hx_c_open)
 *
 * @return array [fund_code => [cases_sent, amount_sent, cases_pass, amount_pass,
 *                              cases_check, amount_check]]
 */
export async function hx_app_basis(d1: string, d2: string): Promise<Record<string, Dict>> {
  const pdo = await hx();
  const out: Record<string, Dict> = {};

  /* ---------- ข้าราชการ OPD : ส่งเบิก = มีประวัติการส่งใน ovst_sks_sent_ma ---------- */
  try {
    const r = await pdo.one(`
          SELECT
            COUNT(*)                                                                         AS cases_queue,
            COALESCE(SUM(b.claimamt),0)                                                      AS amount_queue,
            COUNT(*) FILTER (WHERE COALESCE(sent.ok,false))                                  AS cases_sent,
            COALESCE(SUM(b.claimamt) FILTER (WHERE COALESCE(sent.ok,false)),0)               AS amount_sent,
            COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y')                      AS cases_pass,
            COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y'),0)   AS amount_pass,
            COUNT(*) FILTER (WHERE COALESCE(sent.ok,false)
                               AND TRIM(COALESCE(b.process_ok,'')) NOT IN ('Y','N'))         AS cases_check,
            COALESCE(SUM(b.claimamt) FILTER (WHERE COALESCE(sent.ok,false)
                               AND TRIM(COALESCE(b.process_ok,'')) NOT IN ('Y','N')),0)      AS amount_check
          FROM ovst_sks_billtran_list_ma b
          LEFT JOIN LATERAL (SELECT TRUE AS ok WHERE EXISTS
                 (SELECT 1 FROM ovst_sks_sent_ma s WHERE s.invno::text = b.invno::text)) sent ON TRUE
          WHERE b.dttran::date BETWEEN ? AND ?
            AND COALESCE(TRIM(b.process_ok),'') <> 'X'`, [d1, d2]);
    if (r) out['ocs_opd'] = r;
  } catch { /* */ }

  /* ---------- ประกันสังคม OPD : ส่งเบิก = process_ok อยู่ใน S/Y/N ---------- */
  try {
    const r = await pdo.one(`
          SELECT
            COUNT(*)                                                                                   AS cases_queue,
            COALESCE(SUM(b.claimamt),0)                                                                AS amount_queue,
            COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,'')) IN ('S','Y','N'))                   AS cases_sent,
            COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,'')) IN ('S','Y','N')),0) AS amount_sent,
            COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y')                                AS cases_pass,
            COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y'),0)             AS amount_pass,
            COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='S')                                AS cases_check,
            COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='S'),0)             AS amount_check
          FROM ovst_sss_billtran_list_ma b
          WHERE b.dttran::date BETWEEN ? AND ?
            AND COALESCE(TRIM(b.process_ok),'') <> 'X'
            AND ` + hx_sss_ca_exclude('b'), [d1, d2]);
    if (r) out['sss_opd'] = r;
  } catch { /* */ }

  for (const [fc, r] of Object.entries(out)) {
    const o: Dict = {};
    for (const [k, v] of Object.entries(r)) {
      if (/^(0|-?[1-9][0-9]*)$/.test(k)) continue; // is_int($k) - คีย์ตัวเลขของ FETCH_BOTH
      o[k] = k.startsWith('cases') ? toInt(v) : toFloat(v);
    }
    out[fc] = o;
  }
  return out;
}
/**
 * ติด C ที่ "ยังค้างต้องแก้จริง" ณ ตอนนี้ แยกตามกองทุน
 *
 * ***ต่างกับ cases_c/amount_c ที่เรานับอยู่*** ตัวนั้นมาจากประวัติการส่ง = "เคยถูกตีกลับ"
 * ซึ่งเป็นยอดสะสม ไม่ลดลงเลยแม้จะแก้จนผ่านไปแล้ว
 * (mazza 1 พ.ย. 2569 "เลขมันจะสูงและไม่รู้ว่าแก้อะไรไปบ้าง" - ถูกต้องตามนั้น)
 *
 * 1 พ.ย. 2569 วัดได้: ข้าราชการ OPD ส.ค.-ต.ค. เคยถูกตีกลับ 4,920 ใบ / 14.39 ล้าน
 * แต่ยังค้างจริงแค่ 2 ใบ / 4,932 บาท -> แก้ไปแล้ว 4,918 ใบ
 *
 * ทำไมตามรอย "ใบนี้เคยติด C แล้วแก้จนผ่าน" รายใบไม่ได้: ovst_sks_sent_ma เก็บแถวเดียว
 * ต่อ invno (43,665 ใบ ไม่มีใบไหนมี 2 แถว) และตอน Check Data ใบจะถูกสร้างเลขใหม่
 * จึงดูได้แค่ยอดรวม = สะสม - ค้าง (ซึ่งพอสำหรับคำถาม "แก้ไปแล้วเท่าไหร่")
 *
 * ฐานคือตารางพัก *_billtran_list_ma ซึ่งเป็น "สถานะปัจจุบันของใบ" ลดลงจริงเมื่อแก้หรือปิดเคส
 * ใช้นิยามเดียวกับ CSOP/SSOP Export เป๊ะ (ตรวจแล้ว SSOP ได้ 164 ใบ / 478,043 ตรงกับจอเขา)
 *
 * @return array [fund_code => ['cases'=>, 'amount'=>]]  กองที่ไม่มีตารางพักจะไม่มีคีย์
 */
export async function hx_c_open(d1: string, d2: string): Promise<Record<string, { cases: number; amount: number }>> {
  const pdo = await hx();
  const out: Record<string, { cases: number; amount: number }> = {};
  for (const [fc, tb] of Object.entries({ ocs_opd: 'ovst_sks_billtran_list_ma',
                                          sss_opd: 'ovst_sss_billtran_list_ma' })) {
    try {
      const noCa = fc === 'sss_opd' ? ' AND ' + hx_sss_ca_exclude('b') : '';
      const r = await pdo.one(`SELECT COUNT(*) n, COALESCE(SUM(COALESCE(b.claimamt,0)),0) a
                                 FROM ${tb} b
                                 WHERE b.dttran::date BETWEEN ? AND ?
                                   AND TRIM(COALESCE(b.process_ok,'')) = 'N' ${noCa}`, [d1, d2]);
      out[fc] = { cases: toInt(r?.['n']), amount: toFloat(r?.['a']) };
    } catch { /* ไม่มีตาราง = กองนี้ไม่มีคิวพัก ปล่อยว่าง */ }
  }
  return out;
}
/**
 * ยอดเงินที่ "ได้รับจริง" ตามใบแจ้งยอด แยกตามกองทุน ของบริการในช่วงวันที่ที่ระบุ
 *
 * ***นี่คนละเรื่องกับ cash_received ใน month_summary*** ตัวนั้นคือยอดหน้าใบเสร็จ
 * ที่ รพ. ออกเอง (เงินสด/เครดิต/QR หน้าเคาน์เตอร์) ไม่ใช่เงินที่กองทุนจ่ายคืน
 * เอามาวางข้างยอดส่งเบิกไม่ได้ จะอ่านเป็น "เบิกไป X ได้คืน Y" ซึ่งผิด
 *
 * แหล่งข้อมูล = ใบแจ้งยอดที่นำเข้าไว้ที่หน้า stm.php มี 3 ตระกูล:
 *   ovst_sks_stm_item_ma  fund='CSOP' -> ข้าราชการ OPD   (วันบริการ = dttran)
 *   ovst_sks_stm_item_ma  fund='CIPN' -> ข้าราชการ IPD   (ใบเดียวกัน แยกด้วย fund)
 *   ovst_sss_stm_item_ma             -> ประกันสังคม OPD (วันบริการ = dttran)
 *   cipn_stm_item_ma                 -> ประกันสังคม IPD (วันจำหน่าย = datedsc, เงิน = reimb)
 *
 * ***UC และ อปท. ไม่มีใบแจ้งยอดเลยทั้ง OPD และ IPD*** จึงไม่มีคีย์ใน array ที่คืนออกไป
 * ต้องแยกให้ออกระหว่าง "ไม่มีข้อมูล" กับ "ได้รับ 0 บาท" - คนละความหมายกัน
 *
 * ใช้ยอดทุกรายการในใบ ไม่ใช่เฉพาะที่จับคู่กับ ovst_sks_sent_ma ได้
 * เพราะใบแจ้งยอดคือเงินที่ปลายทางจ่ายให้เราจริง ไม่ว่าตัวจับคู่ของเราจะตามเจอหรือไม่
 * (31 ต.ค. 2569 วัดได้ว่า ส.ค. จับคู่ได้ 21.06 จาก 35.73 ล้าน - ถ้าใช้เฉพาะที่จับคู่ได้ เงินหายไป 40%)
 *
 * ยืนยันแล้วว่า SUM(item.amount) = หัวใบแจ้งยอดพอดี 89,408,923.03 ทั้ง 11 ใบ
 * แปลว่า item.amount คือเงินที่แจ้งจ่ายรายใบจริง ไม่ใช่ยอดที่เราขอเบิกไป
 * (คอลัมน์ paid เป็น 0 ทั้งตาราง 33,926 แถว - ตัวนำเข้าไม่ได้เติม อย่าไปใช้)
 *
 * @return array [fund_code => ['amount'=>ยอดเงิน, 'cases'=>จำนวนใบ]]  กองที่ไม่มีใบแจ้งยอดจะไม่มีคีย์
 */
/**
 * ใบแจ้งยอด UC (สปสช.) - อยู่คนละที่กับกองอื่นทั้งหมด
 *
 * ***ไม่ได้อยู่ใน HOSxP*** แต่อยู่ใน SQLite ของระบบ fdh_claim ที่เครื่อง 106
 * (mazza 1 พ.ย. 2569 - ก่อนหน้านี้ผมหาแต่ตารางที่ชื่อมี "stm" ใน PostgreSQL เลยไม่เจอ
 *  ทำให้ UC ขึ้น "ได้รับเงิน 0" ทั้งที่ สปสช. จ่ายมาแล้วจริง)
 *
 * ตาราง eclaim_stm_case เป็นรายใบ และจับคู่กลับ HOSxP ให้แล้ว:
 *   match_vn = ผู้ป่วยนอก -> เดือนบริการใช้ admit_date
 *   match_an = ผู้ป่วยใน  -> เดือนบริการใช้ dch_date (ตรงกับที่เรานับเคส IPD)
 *   paid_total = เงินที่จ่ายจริง รวมทุกกองย่อย
 *   block normal/appeal นับทั้งคู่ เงินอุทธรณ์ก็คือเงินที่ได้รับ
 *
 * เปิดอ่านอย่างเดียว เข้าไม่ได้ให้เงียบ ห้ามทำให้ sync ทั้งรอบล้ม
 * ตั้งพาธที่ setting fdh_stm_path - ว่าง = ปิด
 */
export function hx_fdh_stm_received(d1: string, d2: string): Record<string, any> {
  /* อ่านจากสำเนาในฐานของเราเอง (ct_fdh_pull คัดลอกมาจากเครื่อง 106 ตอน sync)
     จะได้ไม่ต้องพึ่งแชร์ของเครื่องอื่นตอนเปิดหน้าเว็บ */
  const pdo = ct_db();
  ct_fdh_pull(pdo);
  return ct_fdh_received(pdo, d1, d2);
}

export async function hx_stm_received(d1: string, d2: string): Promise<Record<string, any>> {
  const pdo = await hx();
  const out: Record<string, any> = {};

  /**
   * ***ข้าราชการ OPD / ประกันสังคม OPD ต้องจับคู่ "รายใบ" ด้วย invno***
   * ไม่ใช่รวมทุกรายการในใบแจ้งยอดตามช่วงวันที่
   *
   * เหตุผล: ต้องได้ตัวเลขเดียวกับ CSOP Export / SSOP Export ซึ่งเป็นระบบเจ้าของเรื่อง
   * 1 พ.ย. 2569 รันคิวรีของเขาเทียบแล้ว SSOP ตรงทุกหลัก (33.56/33.06/19.29 = 36,910 ใบ)
   * วิธีเดิม (รวมตามช่วงวันที่) ให้ ก.ย. ข้าราชการ 23.0 ล้าน ส่วนของเขาได้ 22.52 ล้าน
   * ส่วนต่างคือรายการในใบแจ้งยอดที่จับคู่กับคิวส่งของเราไม่ได้
   *
   * ฐานคือ *_billtran_list_ma (คิวใบที่เตรียมส่ง) ตัด process_ok='X' (ใบที่ปิดเคสแล้ว)
   * เดือนผูกด้วย dttran ซึ่งเป็นวันบริการ (ยืนยันแล้วว่าตรงกับ ovst.vstdate)
   */
  try {
    /* ***นับจากใบแจ้งยอดตรง ๆ ไม่ผ่านคิวส่ง*** ใบที่ไม่มีคิวก็ได้เงินจริง ต้องนับด้วย
       ฝั่งผู้ป่วยในของ สกส. อยู่ตารางเดียวกัน แยกด้วย fund = 'CIPN' จึงตัดออกตรงนี้ */
    const r = await pdo.one(`
            SELECT COALESCE(SUM(amount),0) a, COUNT(*) n
              FROM ovst_sks_stm_item_ma
             WHERE dttran::date BETWEEN ? AND ?
               AND TRIM(COALESCE(fund,'')) <> 'CIPN'`, [d1, d2]);
    out['ocs_opd'] = { amount: toFloat(r?.['a']), cases: toInt(r?.['n']) };
  } catch { /* ยังไม่เคยนำเข้าใบแจ้งยอด = ไม่มีตาราง ปล่อยว่างไว้ */ }

  try {
    /* นับจากใบแจ้งยอดตรง ๆ เหมือน สกส. · CA ยังตัดออกเหมือนเดิม แต่ต้องตัดด้วย hn
       เพราะแถวในใบแจ้งยอดไม่มี vn ให้ใช้ (hx_sss_ca_exclude ใช้ vn) */
    const r = await pdo.one(`
            SELECT COALESCE(SUM(amount),0) a, COUNT(*) n
              FROM ovst_sss_stm_item_ma i
             WHERE i.dttran::date BETWEEN ? AND ?
               AND NOT EXISTS (SELECT 1 FROM clinicmember cm
                                 JOIN clinic cl ON cl.clinic = cm.clinic
                                WHERE cm.hn = i.hn AND cl.hosxp_clinic_type_id = 7)`, [d1, d2]);
    out['sss_opd'] = { amount: toFloat(r?.['a']), cases: toInt(r?.['n']) };
  } catch { /* */ }

  /**
   * ข้าราชการ IPD - ใบแจ้งยอด สกส. ใบเดียวกัน แยกด้วย fund='CIPN'
   * ฝั่ง IPD ไม่มีคิว billtran_list ให้จับคู่รายใบ จึงรวมตามวันบริการ
   */
  try {
    const r = await pdo.one(`SELECT COALESCE(SUM(amount),0) a, COUNT(*) n FROM ovst_sks_stm_item_ma
                             WHERE TRIM(COALESCE(fund,'')) = 'CIPN'
                               AND dttran::date BETWEEN ? AND ?`, [d1, d2]);
    out['ocs_ipd'] = { amount: toFloat(r?.['a']), cases: toInt(r?.['n']) };
  } catch { /* */ }
  /**
   * ประกันสังคม IPD - ผูกกับ "วันจำหน่าย" ให้ตรงกับที่เรานับเคส IPD
   * reimb = เงินที่จ่ายคืน / copay = ส่วนที่คนไข้ร่วมจ่าย (ไม่ใช่เงินที่เราได้)
   *
   * ***เดือนต้องใช้วันจำหน่ายของ ipt ไม่ใช่ของใบแจ้งยอด***
   * (mazza 11 ธ.ค. 2569 "ทำไมยอดไม่ได้รับเงินถึงติดลบครับ เดือน ก.ย." แล้วสั่งว่า
   *  "จริง ๆ มันต้องทำให้ถูกนะครับ")
   * ก.ย. 69 ใบแจ้งยอดมี 690 ใบที่ datedsc อยู่ในเดือน แต่ 197 ใบในนั้น ipt.dchdate
   * ไม่ได้อยู่ใน ก.ย. เงินจึงไปเกาะเดือนที่ฐานเคสของเราไม่มีใบนั้น ช่อง
   * "ยังไม่ได้รับเงิน" ที่เป็นเศษที่เหลือ (ยอดลูกหนี้ - ได้รับ - ยังไม่ส่ง - รอแก้ C)
   * จึงติดลบ -4.12 ล้าน  AN ที่ไม่มีใน ipt (ก.ย. 2 ใบ) ใช้วันของใบแจ้งยอดไปตามเดิม
   *
   * ***ตัด CA ให้เหมือนฝั่งผู้ป่วยนอก*** ปกส. CA เบิกคนละช่องทาง (clinic type 7)
   * ฝั่ง OPD กับชุด "ส่งแล้ว" (hx_sss_ca_exclude) ตัดอยู่แล้ว ฝั่ง IPD ไม่ได้ตัด
   * กองเดียวกันแต่สองฝั่งคนละเกณฑ์ - ก.ย. มี CA 109 ใบ 2.81 ล้าน ที่ไม่เคยอยู่ใน
   * ฐานกอง ปกส. ของเราแต่ไปบวกอยู่ในช่อง "ได้รับเงิน"
   *
   * วัดก่อน-หลังไว้แล้ว (ช่องยังไม่ได้รับเงิน): ส.ค. -5.03 -> -1.31 ·
   * ก.ย. -4.12 -> +0.94 · ต.ค. -3.03 -> +0.90 · พ.ย. -0.68 -> 0.00
   * ***ส.ค. ยังติดลบ -1.31*** วัดแล้วไม่ใช่เพราะ DRG จ่ายเกิน (ใบที่ได้เกินหนี้ตัวเอง
   * มีแค่ 33 ใบ 174,717.46) แต่เพราะ 287 ใบที่ ปกส. จ่ายมามีหนี้รวม 12.47 ล้าน
   * ขณะที่ฐาน ปกส. IPD ส.ค. ที่เรานับได้มีแค่ 9.82 ล้าน - ยังมีใบที่ได้เงินแล้วแต่
   * เกณฑ์ฐานของเดือนนั้นไม่รับเข้า (10 ใบสิทธิไม่ใช่ ปกส. 0.20 ล้าน + ที่เหลือเป็น
   * ใบสิทธิ ปกส. ที่ไม่ผ่านเกณฑ์ฐาน) ส.ค. เป็นเดือน go-live เริ่ม 8 ส.ค. ข้อมูลไม่เต็มเดือน
   * ***ยังไม่ได้แก้ส่วนนี้*** ต้องแตะเกณฑ์ฐานกอง ซึ่งขยับตัวเลขทุกกอง - รอ mazza สั่ง
   *
   * ***ไม่ได้กรองด้วยสิทธิ ipt.pttype*** ลองแล้วได้เพิ่มแค่ ก.ย. +0.94 -> +1.26
   * แต่ต้องทิ้งเงินที่ ปกส. จ่ายมาจริงให้ใบที่สิทธิใน HOSxP เป็นบัตรทอง/ชำระเงินเอง
   * (ก.ย. 175 ใบ) ซึ่งขัดกับหลักของแฟ้มนี้ว่าใบแจ้งยอดคือเงินที่ได้รับจริง
   */
  try {
    const sCol = setting('ipd_date') === 'regdate' ? 'dateadm' : 'datedsc';
    const iCol = setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
    const r = await pdo.one(`
            SELECT COALESCE(SUM(s.reimb),0) a, COUNT(*) n
              FROM cipn_stm_item_ma s
              LEFT JOIN ipt i ON i.an = s.an
             WHERE COALESCE(i.${iCol}, s.${sCol}::date) BETWEEN ? AND ?
               AND NOT EXISTS (SELECT 1 FROM clinicmember cm
                                 JOIN clinic cl ON cl.clinic = cm.clinic
                                                AND cl.hosxp_clinic_type_id = 7
                                WHERE cm.hn = COALESCE(i.hn, s.hn))`, [d1, d2]);
    out['sss_ipd'] = { amount: toFloat(r?.['a']), cases: toInt(r?.['n']) };
  } catch { /* */ }

  /* UC อยู่คนละฐาน - SQLite ของ fdh_claim ที่เครื่อง 106 ต่อท้ายเข้ามา */
  for (const [fc, v] of Object.entries(hx_fdh_stm_received(d1, d2))) out[fc] = v;

  return out;
}

/**
 * ตัวเลขสดรายเดือนของกองที่มีแอปส่งออกเป็นเจ้าของข้อมูล (ข้าราชการ OPD / ประกันสังคม OPD)
 *
 * ***ทำไมต้องมีตัวนี้*** หน้า present.php อ่านจาก SQLite ที่ cron คำนวณไว้ ซึ่งจำเป็น
 * สำหรับ UC/อปท. (ต้องไล่นับ visit ระดับแสน ใช้ 157-457 วินาทีต่อเดือน) แต่สองกองนี้
 * อ่านจากตารางพักของแอปส่งออกซึ่งเล็กและมี index อยู่แล้ว ดึงสดใช้ไม่ถึงวินาที
 * พอ cache ไว้เลยกลายเป็นว่าน้องกดส่งแล้วตัวเลขบนสไลด์ไม่ขยับจนกว่าจะกด APPLY
 * (mazza 1 พ.ย. 2569 "ทำไม claim_track ถึงไม่ได้ตัวเลขจริง ๆ เหมือน app SSOP Export")
 *
 * ***ไม่รวม "ได้รับเงินแล้ว" (STM)*** hx_stm_received ใช้ 40 วินาที เอาเข้าหน้าเว็บไม่ได้
 * และใบแจ้งยอดเข้าเป็นงวด ไม่ได้เปลี่ยนรายชั่วโมง ใช้ค่าจาก cache ต่อไปไม่เสียหาย
 *
 * นิยามทุกช่องตรงกับ hx_app_basis() + hx_c_open() เป๊ะ ***แก้ที่นั่นต้องมาแก้ที่นี่ด้วย***
 *
 * @return array ['YYYY-MM' => ['ocs_opd'|'sss_opd' => [คอลัมน์สถานะ]]]
 */
/**
 * ผลตอบกลับ REP ของ UC OPD แยกรายเดือน - สำหรับ "ดึงสด" ตอนเปิดหน้าเว็บ
 *
 * ***ทำไมต้องมี*** UC เป็นกองที่ sync ไว้ใน SQLite (นับ visit ระดับแสน ใช้หลายร้อยวินาที
 * ต่อเดือน เอามาดึงสดไม่ได้) แต่พอนำเข้าไฟล์ REP ใหม่แล้วตัวเลขบนสไลด์ไม่ขยับจนกว่าจะ
 * กด APPLY ซึ่งเป็นปัญหาเดียวกับที่ mazza เคยติงเรื่อง ขรก./ปกส. (1 พ.ย. 2569)
 * คิวรีนี้ตั้งต้นจากตาราง REP ซึ่งเล็ก จึงดึงสดได้โดยไม่กวนฐาน
 *
 * ***คืนเฉพาะช่องผลตรวจ*** ไม่แตะ cases_total / cases_sent ที่ sync คำนวณไว้
 * ให้ present.php ทับเฉพาะช่องเหล่านี้แล้วปล่อยช่องอื่นตามเดิม
 *
 * ***กฎกองทุนคิดครั้งเดียวทั้งช่วง*** hx_rule_cond ของ uc ไม่ได้ผูกกับวันที่
 * (เป็น EXISTS fdh_claim_status + visit_pttype.request_funds) ถ้าวันหนึ่งกฎเปลี่ยนไป
 * ผูกวันที่เมื่อไหร่ ***ต้องกลับมาแยกคิวรีรายเดือน*** ไม่งั้นเดือนท้าย ๆ จะเพี้ยน
 */
export async function hx_uc_rep_by_month(d1: string, d2: string): Promise<Record<string, Dict>> {
  if (!(await hx_table_exists('rep_eclaim_detail'))) return {};

  const pdo = await hx();
  const sql = `
      WITH rep AS (
        SELECT DISTINCT ON (d.vn) d.vn,
               CASE WHEN TRIM(COALESCE(d.error_code,'')) = '-' THEN 'Y'
                    WHEN TRIM(COALESCE(d.error_code,'')) = ''  THEN ''
                    ELSE 'N' END AS st
        FROM rep_eclaim_detail d
        WHERE COALESCE(TRIM(d.vn),'') <> ''
        ORDER BY d.vn, d.rep_eclaim_detail_rep_no DESC, d.rep_eclaim_detail_id DESC
      ),
      ucv AS (
        SELECT to_char(o.vstdate,'YYYY-MM') AS mo, rep.vn, rep.st
        FROM rep
        JOIN ovst o   ON o.vn = rep.vn
        JOIN pttype p ON TRIM(p.pttype) = TRIM(o.pttype)
        WHERE TRIM(COALESCE(p.hipdata_code,'')) = 'UCS'
          AND COALESCE(TRIM(p.sent_opd),'') <> ''
          AND COALESCE(o.an,'') = ''
          AND o.vstdate BETWEEN ? AND ?
          ` + await hx_rule_cond('uc', 'o', d1, d2) + `
      ),
      fdh AS (
        SELECT c.vn, SUM(COALESCE(c.fdh_act_amt,0)) AS amt
        FROM fdh_claim_status c GROUP BY c.vn
      ),
      q AS (
        SELECT ucv.mo, ucv.st,
               COALESCE(NULLIF(fdh.amt,0),
                        (SELECT SUM(CASE WHEN i.paidst='02' THEN i.sum_price ELSE 0 END)
                           FROM opitemrece i WHERE i.vn = ucv.vn), 0) AS amt
        FROM ucv LEFT JOIN fdh ON fdh.vn = ucv.vn
      )
      SELECT mo,
             COUNT(*) FILTER (WHERE st='Y')             AS cases_pass,
             COALESCE(SUM(amt) FILTER (WHERE st='Y'),0) AS amount_pass,
             COUNT(*) FILTER (WHERE st='N')             AS cases_c,
             COALESCE(SUM(amt) FILTER (WHERE st='N'),0) AS amount_c
      FROM q GROUP BY mo`;

  const out: Record<string, Dict> = {};
  for (const r of await pdo.query(sql, [d1, d2])) {
    out[str(r['mo'])] = {
      cases_pass:    toInt(r['cases_pass']),
      amount_pass:   toFloat(r['amount_pass']),
      cases_c:       toInt(r['cases_c']),
      amount_c:      toFloat(r['amount_c']),
      cases_c_open:  toInt(r['cases_c']),
      amount_c_open: toFloat(r['amount_c']),
    };
  }
  return out;
}
export async function hx_live_by_month(d1: string, d2: string): Promise<Record<string, Record<string, Dict>>> {
  const pdo = await hx();
  const out: Record<string, Record<string, Dict>> = {};

  /* ข้าราชการ OPD : ส่งเบิก = มีประวัติใน ovst_sks_sent_ma (เกณฑ์เดียวกับ CSOP Export) */
  const sql: Record<string, string> = {
    'ocs_opd': `
        SELECT to_char(b.dttran,'YYYY-MM') mo,
          COUNT(*)                                                                       AS cases_total,
          COALESCE(SUM(b.claimamt),0)                                                    AS amount_hosxp,
          COUNT(*) FILTER (WHERE sent.ok)                                                AS cases_sent,
          COALESCE(SUM(b.claimamt) FILTER (WHERE sent.ok),0)                             AS amount_sent,
          COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y')                    AS cases_pass,
          COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y'),0) AS amount_pass,
          COUNT(*) FILTER (WHERE sent.ok AND TRIM(COALESCE(b.process_ok,'')) NOT IN ('Y','N'))
                                                                                         AS cases_check,
          COALESCE(SUM(b.claimamt) FILTER (WHERE sent.ok
                      AND TRIM(COALESCE(b.process_ok,'')) NOT IN ('Y','N')),0)           AS amount_check,
          COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='N')                    AS cases_c_open,
          COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='N'),0) AS amount_c_open
        FROM ovst_sks_billtran_list_ma b
        LEFT JOIN LATERAL (SELECT TRUE AS ok WHERE EXISTS
               (SELECT 1 FROM ovst_sks_sent_ma s WHERE s.invno::text = b.invno::text)) sent ON TRUE
        WHERE b.dttran::date BETWEEN ? AND ?
          AND COALESCE(TRIM(b.process_ok),'') <> 'X'
        GROUP BY 1`,

    /* ประกันสังคม OPD : ส่งเบิก = process_ok อยู่ใน S/Y/N (เกณฑ์เดียวกับ SSOP Export) */
    'sss_opd': `
        SELECT to_char(b.dttran,'YYYY-MM') mo,
          COUNT(*)                                                                       AS cases_total,
          COALESCE(SUM(b.claimamt),0)                                                    AS amount_hosxp,
          COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,'')) IN ('S','Y','N'))       AS cases_sent,
          COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,'')) IN ('S','Y','N')),0)
                                                                                         AS amount_sent,
          COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y')                    AS cases_pass,
          COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y'),0) AS amount_pass,
          COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='S')                    AS cases_check,
          COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='S'),0) AS amount_check,
          COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='N')                    AS cases_c_open,
          COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='N'),0) AS amount_c_open
        FROM ovst_sss_billtran_list_ma b
        WHERE b.dttran::date BETWEEN ? AND ?
          AND COALESCE(TRIM(b.process_ok),'') <> 'X'
          AND ` + hx_sss_ca_exclude('b') + `
        GROUP BY 1`,
  };

  for (const [fc, q] of Object.entries(sql)) {
    for (const row of await pdo.query(q, [d1, d2])) {
      const mo = str(row['mo']);
      const { mo: _mo, ...rest } = row;
      (out[mo] ??= {})[fc] = castRow(rest);
    }
  }

  /**
   * UC OPD - ทับเฉพาะช่องผลตรวจด้วย REP สด
   * ***แยก try/catch*** ถ้าคิวรีนี้ช้าหรือล้ม ต้องไม่ลากให้ ขรก./ปกส. ร่วงไปด้วย
   * (present.php ตั้ง statement_timeout 5 วินาทีไว้ครอบทั้งบล็อกดึงสด)
   */
  /**
   * ***UC / อปท. เลิกดึงสดตั้งแต่ 3 พ.ย. 2569***
   *
   * กล่อง 2 มีนิยามของตัวเองแล้ว (hx_box2 = เป็นลูกหนี้ + มีร่องรอยส่งจริง)
   * และกล่อง 3-6 ต้องเป็นลูกย่อยของกล่อง 2 ซึ่งไล่รายใบได้เฉพาะตอน sync (~200 วินาที)
   * ถ้าปล่อยให้ดึงสดมาทับ จะได้ชุดที่ไม่ผ่านตัวกรองของกล่อง 2 แล้วเลขไม่บวกกลับ
   * (ส.ค. 69 วัดได้ว่าเกินกล่อง 2 อยู่ UC OPD 715 · UC IPD 170 · อปท. OPD 10 ราย)
   *
   * ข้าราชการกับประกันสังคมยังดึงสดเหมือนเดิม - อ่านตารางพักของแอปส่งออกตรง ๆ
   * ชุดเดียวกับที่ sync ใช้ จึงไม่มีปัญหาเรื่องฐานไม่ตรงกัน
   *
   * ฐานที่ยังไม่เคยนำเข้า REP/STM (ชุดพกพา / โรงพยาบาลอื่น) ใช้ทางเดิมต่อไป
   */
  if (!(await hx_uct_ready())) {
    try {
      for (const [mo, v] of Object.entries(await hx_uc_rep_by_month(d1, d2))) {
        (out[mo] ??= {})['uc_opd'] = { ...(out[mo]['uc_opd'] ?? {}) };
        for (const [k, x] of Object.entries(v)) out[mo]['uc_opd'][k] = x;
      }
    } catch { /* คิวรีช้าหรือยังไม่มีตาราง - ใช้ค่าจาก sync ต่อไป */ }
  }

  return out;
}

/**
 * จำนวน visit ปกส. OPD ที่เป็นคนไข้คลินิกมะเร็ง (CA) - เอาไว้ "หักทิ้ง" ไม่ใช่เอาไปนับ
 *
 * ***CA ไม่ใช่ "เคสที่ไม่ต้องเบิก"*** มันต้องเบิก แค่คนละช่องทาง จึงห้ามไปกองรวม
 * กับ cases_nopay (ไม่มีค่าใช้จ่าย / จ่ายเอง / ปิดเคส) ซึ่งจะกลายเป็นติดป้ายผิด
 * (mazza 1 พ.ย. 2569 "เอาออกไปจากที่จะนำเสนอ ให้น้องไปส่งเอง" + "เราไม่เอามานับ")
 *
 * ตัดออกจากตัวหารตั้งแต่ต้น CA จึงไม่โผล่ที่ไหนเลยบนสไลด์ ปกส.
 * ใช้เกณฑ์เดียวกับ hx_sss_ca_exclude() เป๊ะ ***แก้ที่นั่นต้องมาแก้ที่นี่ด้วย***
 *
 * @return array ['cases' =>, 'amount' =>]
 */
export async function hx_sss_ca_visits(d1: string, d2: string): Promise<{ cases: number; amount: number }> {
  try {
    const r = await (await hx()).one(`
          WITH v AS (
            SELECT o.vn
            FROM ovst o
            JOIN pttype p ON TRIM(p.pttype) = TRIM(o.pttype)
            WHERE o.vstdate BETWEEN ? AND ?
              AND COALESCE(o.an,'') = ''
              AND TRIM(COALESCE(p.hipdata_code,'')) = 'SSS'
              AND COALESCE(TRIM(p.sent_opd),'') <> ''
              AND EXISTS (SELECT 1 FROM clinicmember cm
                          JOIN clinic cl ON cl.clinic = cm.clinic AND cl.hosxp_clinic_type_id = 7
                          WHERE cm.hn = o.hn)
          )
          SELECT COUNT(*) n,
                 COALESCE((SELECT SUM(r.sum_price) FROM opitemrece r
                           WHERE r.vn IN (SELECT vn FROM v) AND COALESCE(r.an,'') = ''),0) a
          FROM v`, [d1, d2]);
    return { cases: toInt(r?.['n']), amount: toFloat(r?.['a']) };
  } catch {
    return { cases: 0, amount: 0.0 };
  }
}
