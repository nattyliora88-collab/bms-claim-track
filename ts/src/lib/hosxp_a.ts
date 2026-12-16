/**
 * claim_track / lib/hosxp.php - อ่านข้อมูลจาก HOSxP (read-only ล้วน)
 *
 * ดึงเฉพาะ 2 คอลัมน์: จำนวนเคสทั้งหมด + ยอดเงินทั้งหมดใน HOSxP
 * คอลัมน์สถานะการเบิก (ส่งเบิก / ผ่าน A / ติด C / รอตรวจสอบ) ไม่แตะ
 * เพราะมาจากไฟล์ตอบกลับของแต่ละกองทุน คนละแหล่งกัน
 *
 * PORT: ไฟล์นี้ = บรรทัด 1-1700 ของ lib/hosxp.php (hx_text ถึง hx_status_sources)
 *   hx() อยู่ที่ hxconn.ts · บรรทัด 1701 ถึงท้ายไฟล์อยู่ที่ hosxp_b.ts
 *
 * PORT: ชนิดข้อมูลที่ต่างจาก array ของ PHP (ดู PORTING.md ข้อ 8)
 *   - ชุดคีย์ [key => true] / array_flip(...)  -> Set<string> (ค่าสตริงตรงตามที่ฐานคืน)
 *   - array ที่คีย์เป็น pttype / vn / an ซึ่งลำดับมีผล -> Map<string, ...>
 *     (PHP เก็บลำดับตามที่ใส่ ส่วน JS object เอาคีย์ตัวเลขขึ้นก่อน)
 *   - array ที่คีย์เป็นชื่อ (fund code, ชื่อคอลัมน์) -> object ธรรมดา
 */
import crypto from 'node:crypto';
import iconv from 'iconv-lite';
import { hx, type HxConn, type Row } from './hxconn.js';
import { hx_config } from './secureconf.js';
import { empty, php_float_str, toFloat, toInt } from './php.js';
import { ct_hip_map, ct_save_settings, ct_sent_map, ct_setting } from './db.js';
import {
  hx_drop_ids, hx_drop_thirdparty, hx_eclaim_sent_status, hx_fund_batch_status, hx_noclaim_ids,
  hx_norequest_ids, hx_reqfund_ids, hx_reqfund_on, hx_rule_cond, hx_sss_ca_exclude,
  hx_sss_offchannel_ids, hx_thirdparty_ids, hx_uc2_ids,
} from './hosxp_b.js';

/* ---------- ตัวช่วยเลียนแบบ PHP (ไม่ export - กันชื่อชนกับ hosxp_b.ts ใน barrel) ---------- */

type KeySet = ReadonlySet<string>;
type Sec = 'OPD' | 'IPD';

/** (string)$v ของ PHP: null -> '' · true -> '1' · false -> '' */
function str(v: unknown): string {
  if (v === null || v === undefined || v === false) return '';
  if (v === true) return '1';
  /* PORTING ข้อ 10: (string)$float ของ PHP ใช้ 14 หลักนัยสำคัญ */
  if (typeof v === 'number' && !Number.isInteger(v)) return php_float_str(v);
  return String(v);
}

/** trim() ของ PHP ตัดแค่ " \t\n\r\0\x0B" (String.trim ของ JS ตัด NBSP / ช่องว่าง Unicode ด้วย) */
function ptrim(s: string): string {
  return s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
}

/** strtoupper() ของ PHP 8 แปลงแค่ a-z */
function pupper(s: string): string {
  return s.replace(/[a-z]+/g, (m) => m.toUpperCase());
}

/** $arr[$k] ?? null สำหรับ object ที่ได้จาก db.ts (กัน key อย่าง 'constructor' ไปเจอ prototype) */
function own<T>(o: Record<string, T> | undefined | null, k: string): T | undefined {
  return o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
}

/** array_flip(fetchAll(PDO::FETCH_COLUMN)) - PHP ข้ามค่า null (flip ไม่ได้) */
function flipSet(col: unknown[]): Set<string> {
  const s = new Set<string>();
  for (const v of col) if (v !== null && v !== undefined) s.add(str(v));
  return s;
}

/** $a + $b + ... ของชุดคีย์ - ลำดับตามที่เจอครั้งแรกเหมือน PHP */
function union(...sets: KeySet[]): Set<string> {
  const o = new Set<string>();
  for (const s of sets) for (const k of s) o.add(k);
  return o;
}

/** PDO::quote() - pgsql ใช้ PQescapeStringConn (standard_conforming_strings) = ซ้ำ ' อย่างเดียว */
function pdoQuote(db: HxConn, v: unknown): string {
  const s = str(v);
  if (db.driver === 'mysql') {
    return "'" + s.replace(/[\0\n\r\\'"\x1a]/g, (c) =>
      ({ '\0': '\\0', '\n': '\\n', '\r': '\\r', '\\': '\\\\', "'": "\\'", '"': '\\"', '\x1a': '\\Z' })[c] as string) + "'";
  }
  return "'" + s.replace(/'/g, "''") + "'";
}

/** (array)$x ของ PHP */
function toArr(v: unknown): unknown[] {
  if (v === null || v === undefined) return [];
  if (Array.isArray(v)) return v;
  if (typeof v === 'object') return Object.values(v as object);
  return [v];
}

/** foreach ($r as $k => $v) $r[$k] = strpos($k, 'cases') === 0 ? (int)$v : (float)$v; */
function castRow(r: Row): Record<string, number> {
  const o: Record<string, number> = {};
  for (const k of Object.keys(r)) o[k] = k.startsWith('cases') ? toInt(r[k]) : toFloat(r[k]);
  return o;
}

/* ---------- static cache ของ PHP ---------- */
/* PORT: static ใน PHP อยู่แค่หนึ่งคำขอ แต่ Node อยู่ทั้งโปรเซส
   ให้เรียก hosxp_a_reset() ตอนเริ่มคำขอ/รอบ sync ใหม่ (PORTING.md ข้อ 7) */
let pttypesCache: Row[] | null = null;
const claimVnsMemo = new Map<string, Promise<Set<string>>>();
const debtAnsMemo = new Map<string, Promise<Set<string>>>();
const debtVnsMemo = new Map<string, Promise<Set<string>>>();
const tableExistsMemo = new Map<string, boolean>();
const sentKeysetsMemo = new Map<string, Promise<Record<string, Set<string>>>>();
let uctReadyOk: boolean | null = null;
let hospcodeCache: string | null = null;
const repGateMemo = new Map<string, RepGate>();
const uctCaseMapMemo = new Map<string, Promise<Map<string, UctCase>>>();

/** ล้าง static cache ทั้งหมดของไฟล์นี้ */
export function hosxp_a_reset(): void {
  pttypesCache = null;
  claimVnsMemo.clear();
  debtAnsMemo.clear();
  debtVnsMemo.clear();
  tableExistsMemo.clear();
  sentKeysetsMemo.clear();
  uctReadyOk = null;
  hospcodeCache = null;
  repGateMemo.clear();
  uctCaseMapMemo.clear();
}

/** แปลงข้อความไทยจากฐาน tis620 (เฉพาะ MySQL ของ HOSxP บางเครื่อง) */
export function hx_text<T>(s: T): T | string {
  if (!hx_config().tis620 || s === null || s === undefined || (s as unknown) === '') return s;
  /* ทดสอบกับ PHP 8.2 จริงทั้ง 256 ไบต์แล้ว: iconv //IGNORE ทิ้งไบต์ที่แปลงไม่ได้ (ไม่คืน false)
     iconv-lite ใส่ U+FFFD แทน จึงตัดทิ้งให้ได้ผลเท่ากัน */
  return iconv.decode(Buffer.from(str(s), 'latin1'), 'tis620').replace(/\ufffd/g, '');
}

/** เช็คว่าต่อฐานได้ไหม + คืนข้อมูลสรุปไว้แสดงบนหน้าตั้งค่า */
export async function hx_probe(): Promise<{ ok: boolean; error: string; info: Record<string, string> }> {
  const out = { ok: false, error: '', info: {} as Record<string, string> };
  try {
    const pdo = await hx();
    const c = hx_config();
    out.info['ฐานข้อมูล'] = c.driver + ' // ' + c.host + ':' + c.port + ' / ' + c.name;
    /* ***opdconfig ต้องอยู่ในรายการด้วย*** (mazza 15 ธ.ค. 2569)
       แอปอ่านรหัส รพ. ของตัวเองจากตารางนี้ (hx_hospcode) ถ้าอ่านไม่ได้
       บรรทัด "UC เหมาจ่าย" จะเป็น 0 เงียบ ๆ โดยไม่มีอะไรฟ้อง - ให้เห็นตั้งแต่ตอนติดตั้ง */
    for (const t of ['pttype', 'ovst', 'visit_pttype', 'ipt', 'opitemrece', 'opdconfig']) {
      if (t === 'opdconfig' && pdo.hospcode !== undefined) {   // BMS API บล็อกตารางนี้ - รหัส รพ. มาจาก session
        out.info['ตาราง opdconfig'] = pdo.hospcode !== '' ? 'ใช้รหัส รพ. จาก session (' + pdo.hospcode + ')' : 'session ไม่มีรหัส รพ.';
        continue;
      }
      try {
        await pdo.value(`SELECT 1 FROM ${t} LIMIT 1`);
        out.info[`ตาราง ${t}`] = 'พบ';
      } catch {
        out.info[`ตาราง ${t}`] = 'ไม่พบ / อ่านไม่ได้';
      }
    }
    out.ok = true;
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  }
  return out;
}

/** รายการสิทธิการรักษาทั้งหมด (ไว้จับคู่กับกองทุน) */
export async function hx_pttypes(): Promise<Row[]> {
  if (pttypesCache !== null) return pttypesCache;
  // pttype ในฐานเป็นชนิด character (เติมช่องว่างท้าย) ต้อง TRIM ให้ตรงกับที่ใช้ join
  const rows = await (await hx()).query(`SELECT TRIM(pttype) AS pttype, name, hipdata_code,
                                UPPER(COALESCE(TRIM(sent_opd),'')) AS sent_opd,
                                UPPER(COALESCE(TRIM(sent_ipd),'')) AS sent_ipd
                         FROM pttype ORDER BY 1`);
  for (const r of rows) r.name = hx_text(r.name);
  pttypesCache = rows;
  return rows;
}

/** [pttype => ['name'=>, 'sent_opd'=>, 'sent_ipd'=>]] ไว้แสดงบนหน้าจอ */
export async function hx_pttype_info(): Promise<Map<string, { name: string; sent_opd: string; sent_ipd: string }>> {
  const out = new Map<string, { name: string; sent_opd: string; sent_ipd: string }>();
  for (const p of await hx_pttypes()) {
    out.set(str(p.pttype), {
      name:     str(p.name),
      sent_opd: str(p.sent_opd),
      sent_ipd: str(p.sent_ipd),
    });
  }
  return out;
}

export interface HxFundMap {
  OPD: Map<string, string>;
  IPD: Map<string, string>;
  _codes: Record<Sec, Map<string, number>>;
  _blank: Record<Sec, Map<string, any>>;
  _nofund: Record<Sec, Map<string, { name: any; hip: string; code: string }>>;
}

/**
 * แปลง pttype -> กองทุน
 *
 *   1) สิทธิจะถูกนับก็ต่อเมื่อตั้ง sent_opd / sent_ipd ไว้แล้ว (= สิทธินี้ส่งเบิก)
 *      ***ยกเว้นผู้ป่วยในสิทธิ ปกส.*** (hipdata_code = SSS) ที่ sent_ipd ว่างก็ยังเข้ากอง
 *      เหตุผลและตัวเลขที่วัดไว้อยู่ในคอมเมนต์ตรงจุดที่เช็ค $code === '' ข้างล่าง
 *   2) "อยู่กองทุนไหน" ตัดสินจาก pttype.hipdata_code (รหัสสิทธิมาตรฐาน)
 *      UCS->UC · OFC->ข้าราชการ · SSS/SSI->ประกันสังคม · LGO->อปท.
 *   3) ถ้า hipdata_code ว่าง/ไม่รู้จัก ค่อยถอยไปใช้รหัสช่องทางตามตาราง sent_map
 *
 * ทำไมไม่ดูรหัสช่องทางอย่างเดียว: รหัสเดียวใช้ข้ามกองทุนได้
 * ตรวจฐานจริง 23 ส.ค. 69 พบ HD (ไตเทียม) ใช้ถึง 4 กองทุน - LGO / OFC / SSS / UCS
 * ถ้า map ว่า HD = ประกันสังคม อปท.(HD) กับ UC(HD) จะเข้ากองทุนผิด
 *
 * คืน ['OPD'=>[pttype=>fund], 'IPD'=>[...], '_codes'=>[...], '_blank'=>[...], '_nofund'=>[...]]
 *
 * PORT: OPD / IPD / _codes / _blank / _nofund เป็น Map - คีย์ pttype อย่าง '10' ใน JS object
 *       จะถูกเรียงขึ้นก่อน ทำให้ลำดับรายการ IN (...) ใน SQL ของ hx_collect / hx_box2 ไม่ตรง PHP
 */
export async function hx_pttype_fund_map(): Promise<HxFundMap> {
  const sentMap = ct_sent_map() as Record<string, Record<string, string>>;
  const hipMap  = ct_hip_map() as Record<string, string>;
  const out: HxFundMap = { OPD: new Map(), IPD: new Map(),
            _codes:  { OPD: new Map(), IPD: new Map() },
            _blank:  { OPD: new Map(), IPD: new Map() },
            _nofund: { OPD: new Map(), IPD: new Map() } };

  for (const p of await hx_pttypes()) {
    const pt  = str(p.pttype);
    const hip = pupper(ptrim(str(p.hipdata_code)));
    for (const [sec, col] of [['OPD', 'sent_opd'], ['IPD', 'sent_ipd']] as [Sec, string][]) {
      const code = str(p[col]);
      /**
       * ***ปกส. ผู้ป่วยใน: รหัสช่องทางว่างก็ยังเข้ากอง*** (mazza 11 ธ.ค. 2569 "ทำ IPD เลยครับ")
       *
       * ทะเบียนสิทธิของหาดใหญ่มี hipdata_code = SSS อยู่ 139 รหัส แต่ตั้ง sent_ipd ไว้แค่
       * 34 (ปกส.หาดใหญ่) · 37 (ปกส.จังหวัด 72 ชม.) · 38 (ปกส. HD) ที่เหลือเว้นว่าง
       * บรรทัด $code === '' เดิม continue ทิ้ง ***ก่อนถึงบรรทัดที่ดู hipdata_code***
       * สิทธิอย่าง 35 ปกส.นอกเครือ / 40 นอกเครือ(รพ.สงขลา) / 36 กองทุนทดแทน /
       * 39 นอกสังกัดสาธารณสุข / 32 ทุพลภาพ จึงไม่เข้ากองไหนเลย
       *
       * ผลคือ ***เงินที่ ปกส. จ่ายคืนมาเข้าช่อง "ได้รับเงิน" แต่ลูกหนี้ไม่อยู่ในฐานกอง***
       * ช่อง "ยังไม่ได้รับเงิน" (= ฐาน - ได้รับ - ยังไม่ส่ง - รอแก้ C) จึงติดลบ
       * ส.ค. 69 ปกส. IPD ติดลบ 1.31 ล. ทั้งที่ 245 ใบที่เข้ากองถูกได้รับ 7.38 < หนี้ 7.42
       *
       * วัดด้วย hx_collect() ก่อนแก้ (ใบ / ลูกหนี้ที่จะไหลเข้าฐาน ปกส. IPD)
       *   ส.ค. 68/4.21 ล. · ก.ย. 81/4.36 · ต.ค. 78/4.29 · พ.ย. 37/2.15 · ธ.ค. 7/0.51
       *   ตัวหลักคือ pttype 35 ปกส.นอกเครือ (ส.ค. 3.30 ล. · ก.ย. 3.00 · ต.ค. 1.88)
       *   ช่องยังไม่ได้รับเงิน ส.ค. -1.31 -> +2.91 · ก.ย. +0.94 -> +5.10 · ต.ค. +0.90 -> +5.08
       *   ไม่ไปโป่งช่อง "ยังไม่ส่งเบิก" เพราะ 70/75/74 ใบมีร่องรอยส่งแล้วในชุด sss_ipd
       *
       * ***ทำเฉพาะ IPD และเฉพาะ SSS*** - ฝั่ง OPD วัดแล้วได้แค่ ก.ย. 12,390 บาท
       * (ส่วนเกิน ปกส. OPD 4.69 ล. เป็นคนละเหตุ: ใบแจ้งยอดจับกับ visit ไม่ได้ 39%)
       * กองอื่นที่ sent_ipd ว่างยังไม่แตะ เพราะยังไม่ได้วัดและ mazza ยังไม่ได้สั่ง
       */
      if (code === '') {
        out._blank[sec].set(pt, p.name);
        if (sec === 'IPD' && hip === 'SSS' && (own(hipMap, hip) ?? '') !== '')
          out[sec].set(pt, own(hipMap, hip) as string);
        continue;
      }
      out._codes[sec].set(code, (out._codes[sec].get(code) ?? 0) + 1);

      const fund = own(hipMap, hip) ?? (own(sentMap[sec], code) ?? '');
      if (fund !== '') out[sec].set(pt, fund);
      else out._nofund[sec].set(pt, { name: p.name, hip, code });
    }
  }
  return out;
}

/** นิพจน์ยอดเงินตามการตั้งค่า */
export function hx_amount_expr(alias = ''): string {
  const p = alias === '' ? '' : alias + '.';
  return ct_setting('amount_basis') === 'total'
    ? `SUM(${p}sum_price)`
    : `SUM(CASE WHEN ${p}paidst = '02' THEN ${p}sum_price ELSE 0 END)`;
}

/**
 * ตรวจหาวันเริ่มใช้ HOSxP XE จากฐานเอง
 * ดูจากตารางที่ "เกิดขึ้นตอนใช้งานจริงเท่านั้น" (ไม่ใช่ข้อมูลที่ migrate เข้ามา)
 * คืนรายการผู้สมัคร ให้คนเลือกยืนยัน ไม่ตั้งให้เองเงียบ ๆ
 */
export async function hx_detect_start(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const probes: Record<string, string> = {
    'ใบแจ้งหนี้ลูกหนี้ (rcpt_debt)':      "SELECT MIN(debt_date)::text FROM rcpt_debt",
    'การจองเคลม (fdh_claim_status)':      `SELECT MIN(fdh_reservation_datetime)::date::text FROM fdh_claim_status
                                                 WHERE fdh_reservation_status = 'Y'`,
    'ใบเสร็จ (rcpt_print)':               "SELECT MIN(rcpt_date)::text FROM rcpt_print",
  };
  for (const [label, sql] of Object.entries(probes)) {
    try {
      const v = await (await hx()).value(sql);
      if (!empty(v)) out[label] = str(v).substring(0, 10);
    } catch { /* ตารางไม่มี/คอลัมน์ไม่ตรง ก็ข้ามไป */ }
  }
  return out;
}

/** ชุด vn ที่ "มีการจองเคลม" สำเร็จและยังไม่ถูกยกเลิก */
/**
 * ===== ตัวช่วยจำผลคิวรีไว้ในหน่วยความจำ (3 พ.ย. 2569) =====
 *
 * ***ทำไมจำได้อย่างปลอดภัย*** แอปนี้อ่าน HOSxP อย่างเดียว ไม่เขียนอะไรกลับ
 * การคำนวณหนึ่งรอบใช้เวลาไม่กี่นาที ข้อมูลตอนต้นกับตอนท้ายถือเป็นชุดเดียวกัน
 * (ถ้าไม่จำ ผลสองรอบก็ต้องเท่ากันอยู่แล้ว แค่เสียเวลายิงซ้ำ)
 *
 * ***ทำไมต้องมี*** จับเวลาเดือน ส.ค. 69 แล้วพบว่าคิวรีพวกนี้ถูกยิง 2 รอบต่อเดือน
 * รอบหนึ่งจาก hx_collect อีกรอบจาก hx_box2 เสียเปล่าราว 37 วินาทีต่อเดือน
 *   hx_noclaim_ids OPD 16 วิ · IPD 18 วิ · hx_uc2_ids 3 วิ (ยิงอย่างละ 2 ครั้ง)
 * ส่วนชุดที่ไม่ผูกกับเดือน (hx_sent_keysets 5 วิ · hx_claim_vns 1.6 วิ) ถ้าดึงหลายเดือน
 * ติดกันในรอบเดียว (cron_sync all) ยิ่งคุ้ม เพราะยิงครั้งเดียวใช้ได้ทุกเดือน
 *
 * ***จำกัดจำนวนช่องที่เก็บ*** ชุดคีย์บางตัวมีหลายหมื่นรายการ ถ้าเก็บทุกเดือนไม่ปล่อย
 * cron_sync all จะกินหน่วยความจำบานปลาย เก็บไม่กี่ช่องแล้วทิ้งตัวเก่าสุด
 *
 * PORT: $memo ที่ PHP ส่งแบบอ้างอิง -> Map ที่คนเรียกถือไว้ (ระดับโมดูล)
 *       make เป็น async ได้ - จำ Promise ไว้เลย เรียกซ้อนกันระหว่างรอจะได้ไม่ยิงซ้ำ
 *       PHP: make() โยน error = ไม่จำ -> Promise ที่ reject ถูกลบออกจาก memo ให้ด้วย
 *       (ต่างเล็กน้อย: ช่องเก่าที่ถูกไล่ออกตอนใส่ Promise นั้นไม่ได้คืนกลับ - มีผลแค่ต้องยิงใหม่)
 *       array_shift ทิ้งช่องที่ใส่ก่อนสุด = ลบคีย์แรกของ Map (Map เรียงตามลำดับที่ใส่)
 */
export function hx_memo<T>(memo: Map<string, T>, key: string, make: () => T, max = 3): T {
  if (memo.has(key)) return memo.get(key) as T;
  const v = make();
  if (memo.size >= max) {
    const first = memo.keys().next();
    if (!first.done) memo.delete(first.value);
  }
  memo.set(key, v);
  if (v instanceof Promise) {
    v.catch(() => { if (memo.get(key) === v) memo.delete(key); });
  }
  return v;
}

/**
 * ***คีย์ทั้งหมดที่ช่วง d1-d2 อาจถามถึง*** (16 ธ.ค. 2569 - ย้ายไป BMS Session API / Marketplace)
 *
 * ชุดคีย์ "ทั้งตาราง" (จองเคลม 3.3 แสน vn · batch 3.2 แสน · ส่งออกแต่ละกอง ฯลฯ) เดิมลากมาทั้งหมด
 * แล้วจำไว้ใช้ทุกเดือน - บน LAN เร็ว แต่ผ่าน tunnel ของ BMS ต้องส่งหลายแสนแถวทุกรอบ (1 วัน ~220 วิ)
 * ทุกที่ที่ใช้ชุดพวกนี้ถามแค่คีย์ของช่วงที่กำลังนับ (vn ของ ovst / an และ vn ของ ipt ในช่วง)
 * จึงกรองฝั่งฐานด้วยชุดนี้ ผลการเป็นสมาชิกของคีย์ในช่วงเท่าเดิมทุกตัว
 * ผู้ป่วยในใช้ทั้ง regdate และ dchdate (ค่าตั้ง ipd_date เลือกได้สองแบบ) จึงครอบทั้งคู่
 */
function hx_scope_sql(db: HxConn, d1: string, d2: string): string {
  const a = pdoQuote(db, d1), b = pdoQuote(db, d2);
  return `SELECT vn FROM ovst WHERE vstdate BETWEEN ${a} AND ${b}
          UNION SELECT an FROM ipt WHERE regdate BETWEEN ${a} AND ${b} OR dchdate BETWEEN ${a} AND ${b}
          UNION SELECT vn FROM ipt WHERE regdate BETWEEN ${a} AND ${b} OR dchdate BETWEEN ${a} AND ${b}`;
}

export function hx_claim_vns(d1: string, d2: string): Promise<Set<string>> {
  return hx_memo(claimVnsMemo, `${d1}|${d2}`, async () => {
    const db = await hx();
    const sql = `SELECT DISTINCT vn FROM fdh_claim_status
                WHERE fdh_reservation_status = 'Y' AND COALESCE(fdh_cancel_status, 'N') <> 'Y'
                  AND vn IN (${hx_scope_sql(db, d1, d2)})`;
    return flipSet(await db.column(sql));
  }, 1);
}

/**
 * ชุด an ที่ "เป็นลูกหนี้" ฝั่งผู้ป่วยใน
 *
 * ***ห้ามใช้ rcpt_debt กับผู้ป่วยใน*** ตารางนั้นมีแต่คอลัมน์ vn และ vn ของ admission
 * แทบไม่มีใบแจ้งหนี้ผูกอยู่เลย - 23 ก.ย. 2569 วัดได้ว่า ข้าราชการ IPD ส.ค. เข้าเงื่อนไข
 * แค่ 11 จาก 282 ราย ตัวหารเลยเหลือ 11 ทั้งที่ HOSxP ส่งเบิกไปแล้ว 246 ราย
 * (UC IPD โดนแบบเดียวกัน เคสทั้งหมดขึ้น 123 ทั้งที่จำหน่ายจริงเดือนละ 3,041 ราย)
 *
 * ฝั่งผู้ป่วยในจึงดูจากรายการที่ "สิทธิเป็นคนจ่าย" (opitemrece.paidst='02') ของ an นั้นแทน
 * นิยามเดิมไม่เปลี่ยน (เป็นลูกหนี้ = มียอดที่ต้องไปเรียกเก็บจากกองทุน) แค่ผูกให้ถูกคีย์
 */
export function hx_debt_ans(d1: string, d2: string): Promise<Set<string>> {
  return hx_memo(debtAnsMemo, `${d1}|${d2}`, async () => {
    const dateCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
    const col = await (await hx()).column(`SELECT DISTINCT r.an FROM opitemrece r
                             WHERE r.paidst = '02'
                               AND r.an IN (SELECT an FROM ipt WHERE ${dateCol} BETWEEN ? AND ?)`, [d1, d2]);
    return flipSet(col);
  });
}

/** ชุด vn ที่ "เป็นลูกหนี้" (มีใบแจ้งหนี้ใน rcpt_debt ช่วงเดือนนั้น) - ใช้กับ OPD เท่านั้น */
export function hx_debt_vns(d1: string, d2: string): Promise<Set<string>> {
  return hx_memo(debtVnsMemo, `${d1}|${d2}`, async () => {
    const col = await (await hx()).column("SELECT DISTINCT vn FROM rcpt_debt WHERE debt_date BETWEEN ? AND ?", [d1, d2]);
    return flipSet(col);
  });
}

export interface HxRollRow {
  cases_all: number; amount_all: number;
  cases_claim: number; amount_claim: number;
  cases_debt: number; amount_debt: number;
  cases_all_rf: number; amount_all_rf: number;
  cases_claim_rf: number; amount_claim_rf: number;
  cases_debt_rf: number; amount_debt_rf: number;
  cases_uc2: number; amount_uc2: number;
  cases_nc: number; amount_nc: number;
}

/**
 * ดึงข้อมูลดิบของช่วงวันที่ แล้วรวมยอดต่อสิทธิใน PHP
 *
 * ทำไมยิงหลายคิวรีเล็กแทนคิวรีเดียว: ลองรวมเป็น query เดียว (join ovst + visit_pttype
 * + ipt + fdh + rcpt_debt + ยอดเงิน) แล้ว planner ของ PG เลือกแผนพัง คิวรีค้างเกิน 180 วิ
 * พอแยกเป็นคิวรีเล็ก ๆ แล้วรวมใน PHP เหลือ ~2 วินาที
 *
 * คืน [section => [pttype => [cases_all, amount_all, cases_claim, amount_claim,
 *                             cases_debt, amount_debt]]]
 *
 * PORT: [pttype => ...] เป็น Map (ลำดับตามแถวแรกที่เจอเหมือน PHP)
 */
export async function hx_collect(d1: string, d2: string, fileSent: Record<string, any> = {}):
    Promise<{ OPD: Map<string, HxRollRow>; IPD: Map<string, HxRollRow> }> {
  const claimVn = await hx_claim_vns(d1, d2);
  const debtVn  = await hx_debt_vns(d1, d2);
  const amt     = hx_amount_expr('o');
  const dateCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
  const pdo     = await hx();

  // ---------- OPD ----------
  const moneyOpd = await pdo.pairs(`SELECT o.vn, ${amt} AS amt FROM opitemrece o
                         WHERE o.vstdate BETWEEN ? AND ? AND (o.an IS NULL OR o.an = '')
                         GROUP BY o.vn`, [d1, d2]);

  const excl     = ct_setting('opd_exclude_admitted') === '1';
  const joinIpt  = excl ? "LEFT JOIN ipt i ON i.vn = v.vn" : "";
  const whereIpt = excl ? "AND i.an IS NULL" : "";
  /**
   * ***1 visit มีได้หลายสิทธิ ต้องบอกให้ชัดว่าจะเอาอันไหน***
   * (mazza 2 พ.ย. 2569 ทักจากไฟล์กระทบยอดว่า "คนไข้ชำระเงินเองไม่ควรเอามารวม")
   *
   * visit_pttype เก็บได้หลายแถวต่อ vn เช่น คนไข้มาคลินิกพิเศษ/นอกเวลา จะมีทั้ง
   * "10 ชำระเงินเอง" และ "90 บัตรทอง นอกเขต" อยู่ในวิสิตเดียวกัน
   * hx_roll หยิบ ***แถวแรกที่ฐานคืนมา*** ซึ่งเดิมไม่มี ORDER BY เลย
   * -> ลำดับที่ PostgreSQL คืนไม่มีการการันตี ตัวเลขเปลี่ยนเองได้ระหว่างรอบ sync
   * -> และถ้าดันได้แถว "ชำระเงินเอง" ซึ่งไม่ใช่กองทุน วิสิตนั้นหลุดจากตัวหาร "ทุกกอง"
   *
   * ***วัดไว้ ส.ค. 69*** UC หาย 216 visit (303,461 บาท) ทั้งที่จองเคลมครบ 76/76
   * ส่งไปแล้วครบ และ สปสช. จ่ายมาแล้ว 54,900 บาท · ปกส. 31 · ขรก. 9 · อปท. 3
   * เป็นต้นเหตุให้ "จอนับว่าส่งแล้วแต่ไม่อยู่ในตัวหาร" 89 ราย (ส่วนต่าง 1,356 vs 1,395)
   *
   * กติกาใหม่: ***สิทธิที่แมปเป็นกองได้มาก่อน*** จากนั้น request_funds='Y' ก่อน
   * แล้วปิดท้ายด้วย pttype เพื่อให้ผลคงที่ทุกครั้ง (ห้ามปล่อยให้ลำดับลอย)
   *
   * เงินไม่เปลี่ยน - hx_amount_expr นับเฉพาะ paidst='02' (ลูกหนี้สิทธิ)
   * ส่วนที่คนไข้จ่ายสดไม่เคยถูกนับตั้งแต่ต้น
   *
   * ฝั่ง IPD เจอปัญหาเดียวกันเป๊ะ แก้ที่ hx_ipt_pttype_sql() (ipt_pttype หลายแถวต่อ an)
   */
  const fundPt = [...(await hx_pttype_fund_map()).OPD.keys()];
  const ptIn   = fundPt.length ? fundPt.map((x) => pdoQuote(pdo, x)).join(',') : "''";
  const opdRows = await pdo.query(`SELECT v.vn, TRIM(COALESCE(vp.pttype, '')) AS pttype
                         FROM ovst v
                         LEFT JOIN visit_pttype vp ON vp.vn = v.vn
                         ${joinIpt}
                         WHERE v.vstdate BETWEEN ? AND ? ${whereIpt}
                         ORDER BY v.vn,
                           (CASE WHEN TRIM(COALESCE(vp.pttype,'')) IN (${ptIn}) THEN 0 ELSE 1 END),
                           (CASE WHEN TRIM(COALESCE(vp.request_funds,'')) = 'Y' THEN 0 ELSE 1 END),
                           TRIM(COALESCE(vp.pttype,''))`, [d1, d2]);
  /* ***ตัด พรบ./ประกันชีวิต ออกก่อนนับ*** ไม่ให้เข้าทั้งตัวหารและก้อนไม่ต้องเบิก */
  /* PORT: ลำดับ await ตามลำดับที่ PHP ประเมินอาร์กิวเมนต์ (ซ้ายไปขวา) */
  const opdKept = await hx_drop_thirdparty(opdRows, 'vn', d1, d2, 'OPD', fileSent);
  const opdRf   = await hx_reqfund_ids(d1, d2, 'OPD');
  const opdUc2  = await hx_uc2_ids(d1, d2);
  const opdNc   = await hx_noclaim_ids(d1, d2, 'OPD', fileSent);
  const opd = hx_roll(opdKept, 'vn', moneyOpd, claimVn, debtVn, opdRf, opdUc2, opdNc);

  // ---------- IPD ----------
  const moneyIpd = await pdo.pairs(`SELECT o.an, ${amt} AS amt FROM opitemrece o
                         WHERE o.an IN (SELECT an FROM ipt WHERE ${dateCol} BETWEEN ? AND ?)
                         GROUP BY o.an`, [d1, d2]);

  const ipdRows = await pdo.query(await hx_ipt_pttype_sql(dateCol), [d1, d2]);
  /**
   * ฝั่งผู้ป่วยในใช้ชุด an ทั้งคู่
   *   - "เป็นลูกหนี้" ผูกด้วย an (ดูเหตุผลที่ hx_debt_ans)
   *   - "มีการจองเคลม" ไม่มีสำหรับผู้ป่วยใน (fdh_claim_status เป็นการจองราย visit ของ OPD)
   *     เคสในเป็นการส่ง DRG/eClaim ตอนจำหน่าย ไม่ต้องจองล่วงหน้า
   *     จึงใช้นิยามเดียวกับลูกหนี้ = admission ที่มีรายการให้สิทธิจ่าย
   */
  const debtAn  = await hx_debt_ans(d1, d2);
  const ipdKept = await hx_drop_thirdparty(ipdRows, 'an', d1, d2, 'IPD', fileSent);
  const ipdRf   = await hx_reqfund_ids(d1, d2, 'IPD');
  const ipdNc   = await hx_noclaim_ids(d1, d2, 'IPD', fileSent);
  const ipd = hx_roll(ipdKept, 'an', moneyIpd, debtAn, debtAn, ipdRf, new Set(), ipdNc);

  return { OPD: opd, IPD: ipd };
}

/**
 * รวมแถวระดับ visit/admission -> ต่อสิทธิ
 * $idKey = 'vn' (OPD) หรือ 'an' (IPD) ; ตัดรายการซ้ำเพราะ visit_pttype มี vn ซ้ำอยู่บ้าง
 *
 * ***"แถวแรกชนะ" จึงสำคัญมาก*** คนเรียกต้อง ORDER BY มาให้เรียบร้อยว่าสิทธิไหนควรชนะ
 * ดูเหตุผลเต็มที่คิวรี OPD ใน hx_collect - ห้ามถอด ORDER BY นั้นออก
 */
export function hx_roll(rows: Row[], idKey: string, money: Record<string, any>, claimVn: KeySet, debtVn: KeySet,
                        rfIds: KeySet = new Set(), uc2Ids: KeySet = new Set(), ncIds: KeySet = new Set()):
    Map<string, HxRollRow> {
  const out = new Map<string, HxRollRow>();
  const seen = new Set<string>();
  for (const r of rows) {
    const id = str(r[idKey]);
    if (seen.has(id)) continue;
    seen.add(id);

    const pt = str(r.pttype);
    let o = out.get(pt);
    if (o === undefined) {
      // ชุด _rf = ตัดเฉพาะที่ปฏิเสธการเบิกชัดเจน (request_funds='N') ใช้กับ UC / อปท.
      o = { cases_all: 0, amount_all: 0.0,
            cases_claim: 0, amount_claim: 0.0,
            cases_debt: 0, amount_debt: 0.0,
            cases_all_rf: 0, amount_all_rf: 0.0,
            cases_claim_rf: 0, amount_claim_rf: 0.0,
            cases_debt_rf: 0, amount_debt_rf: 0.0,
            cases_uc2: 0, amount_uc2: 0.0,
            cases_nc: 0, amount_nc: 0.0 };
      out.set(pt, o);
    }
    const a  = toFloat(own(money, id) ?? 0);
    // OPD เทียบด้วย vn / IPD เทียบด้วย an - ชุดที่ส่งเข้ามาถูกทำมาให้ตรงคีย์แล้ว
    const key = idKey === 'an' ? id : str(r.vn);

    /* ไม่ต้องเบิก -> นับแยกไว้แล้วข้ามไปเลย ทุกตัวนับข้างล่างจะได้ไม่รวมมันด้วย */
    if (ncIds.has(key)) {
      o.cases_nc++; o.amount_nc += a;
      continue;
    }

    o.cases_all++;
    o.amount_all += a;
    if (claimVn.has(key)) { o.cases_claim++; o.amount_claim += a; }
    if (debtVn.has(key))  { o.cases_debt++;  o.amount_debt  += a; }
    if (rfIds.has(key)) {
      o.cases_all_rf++; o.amount_all_rf += a;
      if (claimVn.has(key)) { o.cases_claim_rf++; o.amount_claim_rf += a; }
      if (debtVn.has(key))  { o.cases_debt_rf++;  o.amount_debt_rf  += a; }
      // UC 2 นับเฉพาะที่อยู่ในฐานเดียวกับที่ uc_opd ใช้ (claim) จะได้ลบกันได้ตรง
      if (uc2Ids.has(key) && claimVn.has(key)) {
        o.cases_uc2++; o.amount_uc2 += a;
      }
    }
  }
  return out;
}

/**
 * ยอดชำระเงินของเดือน (2 บรรทัดล่างของรายงาน)
 *
 * ยอดรับชำระเงิน  = ใบเสร็จใน rcpt_print (status OK) ที่ออกในเดือนนั้น
 *                   basis 'receipt_total' = ยอดหน้าใบเสร็จทุกวิธีจ่าย (เงินสด+เครดิต+QR)
 *                   basis 'patient_paid'  = เฉพาะส่วนที่คนไข้จ่ายเอง (paidst='01')
 * ยอดค้างชำระ     = ค่าใช้จ่ายส่วนที่คนไข้จ่ายเอง (paidst='01') ของเคสที่ยังไม่มีใบเสร็จ
 *                   OPD ผูกด้วย vn (ตาม vstdate) / IPD ผูกด้วย an (ตามวันจำหน่าย - ยังนอนอยู่ไม่นับ)
 *                   IPD รวมค่าใช้จ่ายทั้ง admission เหมือนช่องยอดเงินใน HOSxP
 */
export async function hx_payment(d1: string, d2: string): Promise<{
  received: number; basis: any; by_pay_type: { name: any; bills: number; amount: number }[];
  pending_opd: number; pending_opd_n: number; pending_ipd: number; pending_ipd_n: number; pending: number;
}> {
  const pdo     = await hx();
  const dateCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
  const basis   = ct_setting('cash_basis');

  const RC = `SELECT DISTINCT vn FROM rcpt_print
           WHERE TRIM(status) = 'OK' AND vn IS NOT NULL AND TRIM(vn) <> ''`;

  // ---------- รับชำระแล้ว ----------
  let sql: string;
  if (basis === 'patient_paid') {
    sql = `SELECT COALESCE(SUM(d.rcptamt), 0)
                FROM rcpt_print_detail d
                JOIN rcpt_print p ON p.finance_number = d.finance_number
                WHERE p.bill_date_time::date BETWEEN ? AND ?
                  AND TRIM(p.status) = 'OK' AND TRIM(d.paidst) = '01'`;
  } else {
    sql = `SELECT COALESCE(SUM(p.total_amount), 0)
                FROM rcpt_print p
                WHERE p.bill_date_time::date BETWEEN ? AND ? AND TRIM(p.status) = 'OK'`;
  }
  const received = toFloat(await pdo.value(sql, [d1, d2]));

  // แยกตามวิธีจ่าย (ไว้โชว์ ไม่ได้เอาไปคิด)
  const byRows = await pdo.query(`SELECT COALESCE(m.finance_pay_type_name, '(ไม่ระบุ)') nm,
                                COUNT(*) n, COALESCE(SUM(p.total_amount), 0) t
                         FROM rcpt_print p
                         LEFT JOIN finance_pay_type m ON m.finance_pay_type_id = p.finance_pay_type_id
                         WHERE p.bill_date_time::date BETWEEN ? AND ? AND TRIM(p.status) = 'OK'
                         GROUP BY 1 ORDER BY 3 DESC`, [d1, d2]);
  const by: { name: any; bills: number; amount: number }[] = [];
  for (const r of byRows) {
    by.push({ name: hx_text(r.nm), bills: toInt(r.n), amount: toFloat(r.t) });
  }

  // ---------- ค้างชำระ : OPD ----------
  const opd = await pdo.one(`
        WITH rc AS (${RC})
        SELECT COALESCE(SUM(o.sum_price), 0) t, COUNT(DISTINCT o.vn) c
        FROM opitemrece o LEFT JOIN rc ON rc.vn = o.vn
        WHERE o.vstdate BETWEEN ? AND ? AND TRIM(o.paidst) = '01'
          AND o.vn IS NOT NULL AND TRIM(o.vn) <> ''
          AND (o.an IS NULL OR TRIM(o.an) = '')
          AND rc.vn IS NULL`, [d1, d2]);

  // ---------- ค้างชำระ : IPD (เฉพาะที่จำหน่ายแล้วในเดือนนั้น) ----------
  const ipd = await pdo.one(`
        WITH dch AS (SELECT an, vn FROM ipt WHERE ${dateCol} BETWEEN ? AND ?),
             rc  AS (${RC})
        SELECT COALESCE(SUM(o.sum_price), 0) t, COUNT(DISTINCT o.an) c
        FROM opitemrece o
        JOIN dch ON dch.an = o.an
        LEFT JOIN rc ON rc.vn = dch.vn
        WHERE TRIM(o.paidst) = '01' AND rc.vn IS NULL`, [d1, d2]);

  return {
    received:      received,
    basis:         basis,
    by_pay_type:   by,
    pending_opd:   toFloat(opd?.t), pending_opd_n: toInt(opd?.c),
    pending_ipd:   toFloat(ipd?.t), pending_ipd_n: toInt(ipd?.c),
    pending:       toFloat(opd?.t) + toFloat(ipd?.t),
  };
}

/**
 * สถานะการส่งเบิก ประกันสังคม OPD (SSOP) - รวม 2 ช่องทาง
 *
 *   ovst_sss_billtran_list_ma = staging ของแอป ssop_export
 *        คอลัมน์ vn ของตารางนี้ ***ไม่ใช่ vn จริง*** เป็น "vn_id" เช่น 690915234121_149459
 *        ต้องตัดด้วย split_part(vn,'_',1) ก่อนถึงจะเอาไปผูกกับ ovst ได้
 *   ovst_sss_billtran         = จอ สปส. ของ HOSxP เอง (vn จริง) มี process_ok เหมือนกัน
 *        23 ก.ย. 2569 เพิ่งรู้ว่าไม่เคยอ่านช่องนี้เลย ทั้งที่การเงินส่งจากจอนี้ด้วย
 *
 * เอามารวมแล้วเลือกใบล่าสุดต่อ vn - ใบที่มีผลตอบกลับมาก่อน
 *
 *   process_ok = 'Y'                -> ผ่าน (A)
 *              = 'S'                -> ส่งแล้ว รอตอบกลับ
 *              = 'N' (+ error_code) -> ไม่ผ่าน / ติด C
 *              = ว่าง               -> ยังไม่ได้ส่ง
 *   ยอดเงินใช้ claimamt (ยอดเรียกเก็บ) ทุกสถานะ - sss_amount จะมีค่าเฉพาะที่ตอบกลับแล้ว
 *
 * PORT: PHP คืน [] เมื่อไม่มีแถว -> คืน {} (เช็คด้วย empty() ของ php.ts ไม่ใช่ truthy)
 */
export async function hx_ssop_status(d1: string, d2: string): Promise<Record<string, number>> {
  let excl = ct_setting('opd_exclude_admitted') === '1'
        ? "AND NOT EXISTS (SELECT 1 FROM ipt t WHERE t.vn = o.vn)" : "";
  /* CA เบิกคนละช่องทาง ต้องตัดให้ตรงกับทุกจุด ไม่งั้น "ติด C สะสม" จะรวม CA
     แล้วช่อง "แก้แล้วผ่าน" (สะสม - ค้าง) จะพองเกินจริง ดู hx_sss_ca_exclude */
  excl += ` AND NOT EXISTS (SELECT 1 FROM clinicmember cm
                 JOIN clinic cl ON cl.clinic = cm.clinic AND cl.hosxp_clinic_type_id = 7
                 WHERE cm.hn = o.hn)`;
  const sql = `
      WITH all_sent AS (
        SELECT split_part(l.vn,'_',1)               AS vn,
               TRIM(COALESCE(l.process_ok,''))      AS process_ok,
               COALESCE(l.claimamt,0)               AS claimamt,
               COALESCE(l.reply_datetime, l.update_datetime) AS ts
        FROM ovst_sss_billtran_list_ma l
        WHERE l.dttran::date BETWEEN ? AND ?
        UNION ALL
        SELECT b.vn,
               TRIM(COALESCE(b.process_ok,'')),
               COALESCE(b.claimamt,0),
               COALESCE(b.reply_datetime, b.update_datetime)
        FROM ovst_sss_billtran b
        WHERE b.dttran::date BETWEEN ? AND ?
      ),
      last_sent AS (
        SELECT DISTINCT ON (a.vn) a.vn, a.process_ok, a.claimamt
        FROM all_sent a
        WHERE EXISTS (
              SELECT 1 FROM ovst o
              JOIN pttype p ON TRIM(p.pttype) = TRIM(o.pttype)
              WHERE o.vn = a.vn
                AND TRIM(COALESCE(p.hipdata_code,'')) = 'SSS'
                AND COALESCE(o.an,'') = ''
                AND COALESCE(TRIM(p.sent_opd),'') <> ''
                AND o.vstdate BETWEEN ? AND ?
                ${excl}
          )
        ORDER BY a.vn, (a.process_ok <> '') DESC, a.ts DESC NULLS LAST
      )
      SELECT
        COUNT(*) FILTER (WHERE TRIM(COALESCE(process_ok,'')) = 'Y')                    AS cases_pass,
        COALESCE(SUM(claimamt) FILTER (WHERE TRIM(COALESCE(process_ok,'')) = 'Y'),0)   AS amount_pass,
        COUNT(*) FILTER (WHERE TRIM(COALESCE(process_ok,'')) = 'S')                    AS cases_check,
        COALESCE(SUM(claimamt) FILTER (WHERE TRIM(COALESCE(process_ok,'')) = 'S'),0)   AS amount_check,
        COUNT(*) FILTER (WHERE TRIM(COALESCE(process_ok,'')) = 'N')                    AS cases_c,
        COALESCE(SUM(claimamt) FILTER (WHERE TRIM(COALESCE(process_ok,'')) = 'N'),0)   AS amount_c,
        COUNT(*) FILTER (WHERE TRIM(COALESCE(process_ok,'')) NOT IN ('Y','S','N'))     AS cases_wait,
        COALESCE(SUM(claimamt) FILTER (WHERE TRIM(COALESCE(process_ok,'')) NOT IN ('Y','S','N')),0) AS amount_wait,
        COUNT(*) FILTER (WHERE TRIM(COALESCE(process_ok,'')) IN ('Y','S','N'))         AS cases_sent,
        COALESCE(SUM(claimamt) FILTER (WHERE TRIM(COALESCE(process_ok,'')) IN ('Y','S','N')),0) AS amount_sent,
        COUNT(*) AS cases_all
      FROM last_sent`;
  const r = await (await hx()).one(sql, [d1, d2, d1, d2, d1, d2]);
  if (!r) return {};
  return castRow(r);
}

/**
 * สถานะการส่งเบิก ข้าราชการ OPD (CSOP)
 *
 * แบ่งหน้าที่ตารางให้ชัด - แต่ละช่องสืบกลับไปที่แถวจริงได้
 *   ovst_sks_sent_ma       = ประวัติการส่ง สะสมเรื่อย ๆ ไม่โดนล้าง
 *                            มี sent_at / zip_name / sent_staff -> รู้ว่าไปกับไฟล์ไหน วันไหน ใครส่ง
 *                            มี process_ok / error_code / reply_datetime -> รู้ผลตอบกลับด้วย
 *                            ใช้เป็นที่มาของ ส่งเบิก / ผ่าน / ไม่ผ่าน / ส่งแล้วรอตรวจสอบ
 *   ovst_sks_billtran      = จอ สกส. ของ HOSxP เอง (อีกช่องทางที่การเงินใช้ส่ง)
 *                            โครงเหมือนกัน มี process_ok / sks_accept_no / reply_datetime
 *                            ***ต้องเอามารวมกับ sent_ma ไม่ใช่เลือกอันใดอันหนึ่ง***
 *                            23 ก.ย. 2569 ช่องนี้มีใบที่แอปไม่มี 3,174 ใบใน ส.ค. เดิมหายทั้งหมด
 *                            process_ok = 'C' มีเฉพาะตารางนี้ (ติด C) -> นับรวมกับ 'N' = ไม่ผ่าน
 *   ovst_sks_billtran_list_ma = คิวงานปัจจุบัน แอป csop_export สร้างใหม่ทุกรอบ ETL ประวัติหาย
 *                            ใช้แค่ช่องเดียว: ใบที่เตรียมไว้แล้วแต่ยังไม่ได้ส่ง (รอส่ง)
 *
 * เดิมนับ "ส่งเบิก" จาก list_ma ทำให้ใบที่ส่งไปแล้วแต่ถูกล้างออกจากคิวหายไปจากยอด
 * (24 ส.ค. 2569 หายไป 614 vn / 855,525.32 บาท)
 *
 * หนึ่ง vn ส่งซ้ำได้หลายครั้ง -> เอาสถานะจากการส่งครั้งล่าสุดของ vn นั้น
 *   process_ok = 'Y'  -> ผ่าน (sks_amount = ยอดที่ สกส. รับจริง)
 *              = 'N'  -> ไม่ผ่าน / ติด C (ดูรหัสได้ที่ error_code + ovst_sks_reply_item_ma)
 *              = ว่าง -> ส่งแล้วรอตรวจสอบ (reply_datetime ยังว่าง)
 */
export async function hx_csop_status(d1: string, d2: string): Promise<Record<string, number>> {
  // ต้องกรองด้วยกฎเดียวกับ "เคสทั้งหมด" ของ ocs ไม่งั้น % เกิน 100
  // (23 ก.ย. 2569 ข้าราชการ OPD ส่งเบิก 9,093 / เคสทั้งหมด 8,748 = 104%)
  const rule = await hx_rule_cond('ocs', 'o', d1, d2);
  const excl = ct_setting('opd_exclude_admitted') === '1'
        ? "AND NOT EXISTS (SELECT 1 FROM ipt t WHERE t.vn = o.vn)" : "";
  const sql = `
      WITH all_sent AS (
        -- ช่องทางที่ 1: แอป csop_export (ประวัติการส่งของเราเอง)
        SELECT s.vn,
               TRIM(COALESCE(s.process_ok,''))                                  AS po,
               COALESCE(s.claimamt,0)                                           AS claimamt,
               COALESCE(s.sks_amount,0)                                         AS sks_amount,
               COALESCE(s.sent_at, s.reply_datetime, s.update_datetime)         AS ts
        FROM ovst_sks_sent_ma s
        WHERE s.dttran::date BETWEEN ? AND ?
        UNION ALL
        -- ช่องทางที่ 2: ส่งจากจอ สกส. ของ HOSxP เอง
        SELECT b.vn,
               TRIM(COALESCE(b.process_ok,'')),
               COALESCE(b.claimamt,0),
               COALESCE(b.sks_amount,0),
               COALESCE(b.reply_datetime, b.update_datetime)
        FROM ovst_sks_billtran b
        WHERE b.dttran::date BETWEEN ? AND ?
      ),
      last_sent AS (
        SELECT DISTINCT ON (a.vn)
               a.vn, a.po, a.claimamt, a.sks_amount
        FROM all_sent a
        WHERE EXISTS (
              SELECT 1 FROM ovst o
              JOIN pttype p ON TRIM(p.pttype) = TRIM(o.pttype)
              WHERE o.vn = a.vn
                AND TRIM(COALESCE(p.hipdata_code,'')) = 'OFC'
                AND COALESCE(o.an,'') = ''
                AND COALESCE(TRIM(p.sent_opd),'') <> ''
                AND o.vstdate BETWEEN ? AND ?
                ${excl} ${rule}
          )
        -- ใบเดียวกันส่งซ้ำได้ -> เอาใบที่มีผลตอบกลับก่อน ถ้าเท่ากันเอาครั้งล่าสุด
        ORDER BY a.vn, (a.po <> '') DESC, a.ts DESC NULLS LAST
      ),
      queue AS (
        SELECT COALESCE(b.claimamt,0) AS claimamt
        FROM ovst_sks_billtran_list_ma b
        WHERE b.dttran::date BETWEEN ? AND ?
          AND NOT EXISTS (SELECT 1 FROM ovst_sks_sent_ma s WHERE s.invno::text = b.invno::text)
      )
      SELECT
        COUNT(*) FILTER (WHERE po='Y')                        AS cases_pass,
        COALESCE(SUM(claimamt)   FILTER (WHERE po='Y'),0)     AS amount_pass,
        COALESCE(SUM(sks_amount) FILTER (WHERE po='Y'),0)     AS amount_paid,
        COUNT(*) FILTER (WHERE po IN ('N','C'))                     AS cases_c,
        COALESCE(SUM(claimamt)   FILTER (WHERE po IN ('N','C')),0)  AS amount_c,
        COUNT(*) FILTER (WHERE po NOT IN ('Y','N','C'))             AS cases_check,
        COALESCE(SUM(claimamt) FILTER (WHERE po NOT IN ('Y','N','C')),0) AS amount_check,
        COUNT(*)                                              AS cases_sent,
        COALESCE(SUM(claimamt),0)                             AS amount_sent,
        (SELECT COUNT(*) FROM queue)                          AS cases_wait,
        (SELECT COALESCE(SUM(claimamt),0) FROM queue)         AS amount_wait,
        COUNT(*)                                              AS cases_all
      FROM last_sent`;
  const r = await (await hx()).one(sql, [d1, d2, d1, d2, d1, d2, d1, d2]);
  if (!r) return {};
  return castRow(r);
}

/**
 * สถานะการส่งเบิก UC OPD (FDH / e-Claim)
 *
 * ovst_eclaim มี 2 ขาแยกกัน อย่าเอามาปนกัน
 *   moph_finance_upload_status / _datetime -> ขา FDH (Financial Data Hub กระทรวง)
 *   upload_status_code / _datetime         -> ขา e-Claim สปสช.
 * นับ "ส่งเบิก" เฉพาะที่ปลายทางตอบรับจริง (status 200) และมี datetime กำกับ
 * แถวที่แอปเตรียมไว้เฉย ๆ (ยังไม่ยิง) ไม่นับเป็นส่งเบิก -> ตกไปอยู่ "รอส่ง" ตามจริง
 *
 * ผลตรวจสอบจาก สปสช. ยังไม่มีที่ไหนเก็บ (fdh_settle_at / fdh_stm_period ยังว่างทั้งตาราง)
 * ทุกเคสที่ส่งไปแล้วจึงเป็น "ส่งแล้วรอตรวจสอบ" - ยังไม่มีเคสไหนบอกได้ว่าผ่านหรือไม่ผ่าน
 * วันไหน ovst_eclaim_sent_ma เริ่มมีข้อมูล (โครงเหมือน ovst_sks_sent_ma มี process_ok/error_code)
 * ให้ใช้ตารางนั้นแทน - โค้ดข้างล่างสลับให้เองเมื่อเจอแถวในช่วงวันที่นั้น
 *
 * ยอดเงินใช้ fdh_claim_status.fdh_act_amt (ยอดที่จองเคลมไว้) ตรวจแล้วตรงกับยอดลูกหนี้ paidst='02'
 */
/** ตารางนี้มีในฐานนี้ไหม - ถามครั้งเดียวแล้วจำไว้ ไม่ต้องถามซ้ำทุกคิวรี */
export async function hx_table_exists(t: string): Promise<boolean> {
  const m = tableExistsMemo.get(t);
  if (m !== undefined) return m;
  try {
    const r = await (await hx()).one("SELECT to_regclass(?) IS NOT NULL AS ok", ['public.' + t]);
    const ok = Boolean(r?.ok ?? false);
    tableExistsMemo.set(t, ok);
    return ok;
  } catch { tableExistsMemo.set(t, false); return false; }
}

/**
 * ***ผลตอบกลับ REP ของ สปสช. รายเคส***
 * (mazza 2 พ.ย. 2569 "จะนำเข้า REP ใหม่ จะต้องทำให้ติดตามเป็นรายคนได้แบบข้าราชการ ประกันสังคม")
 *
 * HOSxP มีเมนูนำเข้าไฟล์ REP อยู่แล้ว ลงสองตาราง
 *   rep_eclaim        หัวไฟล์ 1 แถว = 1 รอบ REP (rep_no / pass / notpass / ยอดชดเชย)
 *   rep_eclaim_detail รายเคส มี vn hn pid ชื่อ วันบริการ error_code ยอดที่ สปสช. จ่าย
 *
 * ***การแปล error_code*** (ตรวจกับหัวไฟล์แล้วตรง rep_eclaim_pass = จำนวนแถวที่เป็น '-')
 *   '-'    ผ่าน
 *   'DENY' ปลายทางปฏิเสธ - ยังมียอดจ่ายบางส่วนได้ แต่หัวไฟล์นับเป็น notpass -> ถือว่าไม่ผ่าน
 *   ตัวเลข ไม่ผ่าน มีคำอธิบายไทยใน fdh_error_code
 *
 * ***1 vn ส่งซ้ำ/อุทธรณ์ได้*** 2 พ.ย. 2569 วัดได้ 11,286 แถว / 11,268 vn
 * เช่น vn 690810002433 REP รอบ 690800216 ตอบ DENY รอบ 690800225 ตอบผ่าน
 * จึงต้องเอา ***ไฟล์ REP ใบล่าสุด*** เป็นคำตอบ ไม่ใช่ใบแรกหรือรวมกัน
 *
 * ***REP คือหลักฐานว่าส่งไปแล้ว*** เคสที่มี REP แต่ไม่เจอร่องรอยในตารางส่งฝั่งเรา
 * ต้องนับเป็น "ส่งแล้ว" ด้วย ไม่งั้นไปโผล่ช่อง "ไม่ประสงค์เบิก" ทั้งที่ปลายทางตอบกลับมาแล้ว
 *
 * เป็น CTE เปล่า ๆ ถ้ายังไม่เคยนำเข้า REP (ตารางไม่มี) -> คืนค่าว่าง แล้วให้คนเรียกข้ามไป
 */
export async function hx_rep_cte(): Promise<string> {
  if (!(await hx_table_exists('rep_eclaim_detail'))) return '';
  return `
      rep AS (
        SELECT DISTINCT ON (d.vn) d.vn,
               CASE WHEN TRIM(COALESCE(d.error_code,'')) = '-' THEN 'Y'
                    WHEN TRIM(COALESCE(d.error_code,'')) = ''  THEN ''
                    ELSE 'N' END AS st
        FROM rep_eclaim_detail d
        WHERE COALESCE(TRIM(d.vn),'') <> ''
        ORDER BY d.vn, d.rep_eclaim_detail_rep_no DESC, d.rep_eclaim_detail_id DESC
      )`;
}

export async function hx_uc_status(d1: string, d2: string): Promise<Record<string, number>> {
  const pdo = await hx();

  // fdh_claim_status ไม่มี index บน vn -> ห้ามใช้ subquery ต่อแถว (4,074 แถว = 43 วินาที)
  // รวบยอดต่อ vn ทีเดียวก่อนแล้วค่อย join
  //
  // การส่งเบิก FDH จริงอยู่ 2 ที่ ต้องรวมกัน (ซ้อนกันแค่ไม่กี่ vn)
  //   fdh_fee_schedule       -> ตัวหลัก มี req/resp ต่อเคส + ผลตอบกลับ
  //        fdh_fee_schedule_status  Y = ปลายทางรับแล้ว / N = ไม่ผ่าน
  //        fdh_status (HTTP)        200 = สำเร็จ · DUPLICATE = เคยส่งแล้ว (ก็คือเข้าระบบแล้ว)
  //                                 400 = ข้อมูลไม่ผ่าน validation · 502 = ปลายทางล่ม
  //   ovst_eclaim.moph_finance_upload_status = 200 -> ขา FDH ที่ยิงจากอีกจอ
  //   ovst_eclaim_sent_ma -> ประวัติการส่งของแอป fdh_claim (เมนู eClaim 16 แฟ้ม)
  //        ตารางนี้เก็บทุกสิทธิที่ส่งทางช่องนี้ (LGO/SRT/UCS/...) ไม่ใช่ของ UC อย่างเดียว
  //        ***ห้ามใช้แทนที่แหล่งอื่น*** ต้องเอามารวมแล้วกรองด้วย hipdata_code เสมอ
  //        (26 ส.ค. 2569 เคยเขียนให้สลับไปใช้ตัวนี้ทั้งดุ้นตอนมีข้อมูล
  //         พอแอปเริ่มส่ง LGO จริง UC เลยร่วงจาก 919 เหลือ 103 - อย่าทำอีก)
  // 1 vn ส่งซ้ำได้ -> เอาผลของการส่งครั้งล่าสุด
  const sql  = `
          WITH send AS (
            SELECT DISTINCT ON (f.vn) f.vn, TRIM(COALESCE(f.fdh_fee_schedule_status,'')) AS st
            FROM fdh_fee_schedule f
            ORDER BY f.vn, f.fdh_fee_schedule_req_date DESC
          ),
          ec AS (
            SELECT e.vn, (e.moph_finance_upload_status = 200) AS moph_sent
            FROM ovst_eclaim e
          ),
          ecs AS (
            SELECT DISTINCT ON (s.vn) s.vn, TRIM(COALESCE(s.process_ok,'')) AS st
            FROM ovst_eclaim_sent_ma s
            ORDER BY s.vn, s.sent_at DESC NULLS LAST
          ),
          -- รอบส่งแยกกอง (fund=UCCA) จากเมนูไฟล์ FDH แยกกอง ของแอป fdh_claim
          -- มีแค่รายชื่อ vn ที่ส่งไปแล้ว ไม่มีผลตอบกลับ -> ตกไปช่องส่งแล้วรอตรวจสอบ
          fb AS (
            SELECT DISTINCT i.vn FROM ovst_fund_batch_item_ma i
          ),
          fdh AS (
            SELECT f.vn, SUM(COALESCE(f.fdh_act_amt,0)) AS amt
            FROM fdh_claim_status f
            GROUP BY f.vn
          ),
          -- ตั้งต้นจากรายการที่แตะระบบ FDH แล้วเท่านั้น (ไม่กี่พัน vn)
          -- แล้วค่อย join ovst ด้วย vn (เป็น PK) - เร็วกว่ากวาด visit ทั้งเดือนมาก
          keys AS (
            SELECT vn FROM send
            UNION
            SELECT vn FROM ec
            UNION
            SELECT vn FROM ecs
            UNION
            SELECT vn FROM fb
          ),
          q AS (
            SELECT o.vn,
                   (send.vn IS NOT NULL OR COALESCE(ec.moph_sent,false)
                    OR ecs.vn IS NOT NULL OR fb.vn IS NOT NULL) AS sent,
                   COALESCE(NULLIF(send.st,''), NULLIF(ecs.st,''), '') AS st,
                   -- ยอดขอเบิกจากการจองเคลม ถ้าไม่มี (เคสที่มีแต่รอบส่งแยกกอง) ใช้ยอดลูกหนี้สิทธิแทน
                   COALESCE(NULLIF(fdh.amt,0),
                            (SELECT SUM(CASE WHEN r.paidst='02' THEN r.sum_price ELSE 0 END)
                               FROM opitemrece r WHERE r.vn = o.vn), 0) AS amt
            FROM keys k
            JOIN ovst o     ON o.vn = k.vn
            JOIN pttype p   ON TRIM(p.pttype) = TRIM(o.pttype)
            LEFT JOIN send  ON send.vn = k.vn
            LEFT JOIN ec    ON ec.vn   = k.vn
            LEFT JOIN ecs   ON ecs.vn  = k.vn
            LEFT JOIN fb    ON fb.vn   = k.vn
            LEFT JOIN fdh   ON fdh.vn  = k.vn
            WHERE TRIM(COALESCE(p.hipdata_code,'')) = 'UCS'
              AND COALESCE(TRIM(p.sent_opd),'') <> ''
              AND COALESCE(o.an,'') = ''
              AND o.vstdate BETWEEN ? AND ?
              ` + await hx_rule_cond('uc', 'o', d1, d2) + `
          )
          SELECT
            COUNT(*) FILTER (WHERE sent AND st = 'Y')                        AS cases_pass,
            COALESCE(SUM(amt) FILTER (WHERE sent AND st = 'Y'),0)            AS amount_pass,
            0                                                                AS amount_paid,
            COUNT(*) FILTER (WHERE sent AND st = 'N')                        AS cases_c,
            COALESCE(SUM(amt) FILTER (WHERE sent AND st = 'N'),0)            AS amount_c,
            COUNT(*) FILTER (WHERE sent AND st NOT IN ('Y','N'))             AS cases_check,
            COALESCE(SUM(amt) FILTER (WHERE sent AND st NOT IN ('Y','N')),0) AS amount_check,
            COUNT(*) FILTER (WHERE sent)                                     AS cases_sent,
            COALESCE(SUM(amt) FILTER (WHERE sent),0)                         AS amount_sent,
            COUNT(*) FILTER (WHERE NOT sent)                                 AS cases_wait,
            COALESCE(SUM(amt) FILTER (WHERE NOT sent),0)                     AS amount_wait,
            COUNT(*)                                                         AS cases_all
          FROM q`;
  const r = await pdo.one(sql, [d1, d2]);
  if (!r) return {};
  return hx_uc_rep_apply(castRow(r), d1, d2);
}

/**
 * เอาผลตอบกลับ REP มาทับช่อง ผ่าน / ไม่ผ่าน / รอตอบ ของ UC OPD
 *
 * ***ทำไมแยกคิวรี ไม่ยัดเข้าก้อนใหญ่*** 2 พ.ย. 2569 ลองใส่ CTE rep เข้าไปใน hx_uc_status
 * แล้ว LEFT JOIN ด้วย vn ผลคือ planner พลิกแผนทั้งก้อน (EXPLAIN cost 457 ล้าน
 * ประเมินขา fdh ไว้ 382 ล้านแถว) รันเกิน 110 วินาทีจนโดน statement_timeout ตัด
 * ***ห้ามเอากลับไปใส่ในก้อนใหญ่อีก*** คิวรีนี้ตั้งต้นจาก rep (หลักหมื่นแถว) แล้ววิ่งเข้า
 * ovst ด้วย primary key จึงเร็ว และไม่ไปแตะแผนของคิวรีเดิมที่พิสูจน์แล้วว่าเร็ว
 *
 * ***REP คือหลักฐานว่าส่งไปแล้ว*** เคสที่มี REP แต่ไม่เจอในตารางส่งฝั่งเรา ต้องบวกเพิ่ม
 * เข้า "ส่งเบิก" ด้วย (ส.ค. 69 วัดได้ 429 เคส) ไม่งั้นไปโผล่ช่อง "ไม่ประสงค์เบิก"
 * ทั้งที่ปลายทางตอบกลับมาแล้ว
 *
 * "รอตอบ REP" คิดเป็นเศษที่เหลือ (ส่งเบิก - ผ่าน - ไม่ผ่าน) ทุกบาทจึงยังอยู่ครบกล่อง
 */
export async function hx_uc_rep_apply(r: Record<string, number>, d1: string, d2: string): Promise<Record<string, number>> {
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
      /* คัดเหลือเฉพาะ UC OPD ในเดือนก่อน แล้วค่อยไปหายอดเงิน จะได้ทำงานกับหลักพันแถว */
      ucv AS (
        SELECT rep.vn, rep.st
        FROM rep
        JOIN ovst o   ON o.vn = rep.vn
        JOIN pttype p ON TRIM(p.pttype) = TRIM(o.pttype)
        WHERE TRIM(COALESCE(p.hipdata_code,'')) = 'UCS'
          AND COALESCE(TRIM(p.sent_opd),'') <> ''
          AND COALESCE(o.an,'') = ''
          AND o.vstdate BETWEEN ? AND ?
          ` + await hx_rule_cond('uc', 'o', d1, d2) + `
      ),
      /* ***fdh_claim_status ไม่มี index บน vn*** รวบยอดต่อ vn ทีเดียว
         ห้ามทำเป็น subquery ต่อแถว (2 พ.ย. 2569 เขียนแบบนั้นแล้วคิวรีนี้เกิน 110 วินาที
         เป็นกับดักตัวเดียวกับที่คอมเมนต์ในคิวรีหลักเตือนไว้) */
      fdh AS (
        SELECT c.vn, SUM(COALESCE(c.fdh_act_amt,0)) AS amt
        FROM fdh_claim_status c GROUP BY c.vn
      ),
      /* ร่องรอยการส่งฝั่งเรา - รวบเป็นชุดเดียวแล้ว LEFT JOIN ไม่ใช่ EXISTS ต่อแถว */
      snd AS (
        SELECT vn FROM fdh_fee_schedule
        UNION SELECT vn FROM ovst_eclaim WHERE moph_finance_upload_status = 200
        UNION SELECT vn FROM ovst_eclaim_sent_ma
        UNION SELECT vn FROM ovst_fund_batch_item_ma
      ),
      q AS (
        SELECT ucv.vn, ucv.st,
               /* ยอดชุดเดียวกับคิวรีหลักเป๊ะ ไม่งั้นช่องย่อยบวกไม่เท่ากับยอดส่งเบิก */
               COALESCE(NULLIF(fdh.amt,0),
                        (SELECT SUM(CASE WHEN i.paidst='02' THEN i.sum_price ELSE 0 END)
                           FROM opitemrece i WHERE i.vn = ucv.vn), 0) AS amt,
               (snd.vn IS NOT NULL) AS known
        FROM ucv
        LEFT JOIN fdh ON fdh.vn = ucv.vn
        LEFT JOIN snd ON snd.vn = ucv.vn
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
  if (!x) return r;

  r = { ...r }; /* PORT: PHP ส่ง array แบบค่า - ไม่แก้ของคนเรียก */
  r.cases_sent  += toInt(x.cases_new);
  r.amount_sent += toFloat(x.amount_new);
  r.cases_pass   = toInt(x.cases_pass);
  r.amount_pass  = toFloat(x.amount_pass);
  r.cases_c      = toInt(x.cases_c);
  r.amount_c     = toFloat(x.amount_c);
  /* ***ชิป "ตอบกลับ REP ไม่ผ่าน" อ่าน c_open ไม่ใช่ c*** (hx_c_open มีแต่ ขรก./ปกส.)
     เราใช้ผล REP ใบล่าสุด ใบที่แก้จนผ่านแล้วหลุดจากชุด N ไปเอง
     "สะสม" กับ "ยังค้าง" ของ UC จึงเป็นตัวเดียวกัน ไม่ใช่ข้อมูลคนละชุด */
  r.cases_c_open = toInt(x.cases_c);
  r.amount_c_open= toFloat(x.amount_c);
  r.cases_check  = Math.max(0, r.cases_sent  - r.cases_pass  - r.cases_c);
  r.amount_check = Math.max(0, r.amount_sent - r.amount_pass - r.amount_c);
  r.cases_all    = Math.max(toInt(r.cases_all ?? 0), r.cases_sent);
  return r;
}

/* ===================================================================
   กล่องที่ 2 "ยอดส่งเบิก" - นิยามจาก mazza 3 พ.ย. 2569
   ===================================================================
   "คนไข้มารับบริการทั้งหมดสิทธิ ที่เข้าเงื่อนไขจองเคลม / UC ทั้งรหัส 10682 และอื่น ๆ /
    เบิก FS / สิทธิข้าราชการจ่ายตรง / ประกันสังคม รพ.หาดใหญ่ / อปท.
    ที่มีค่าใช้จ่ายเป็นลูกหนี้ นับจำนวน Visit และยอดเงินที่เป็นลูกหนี้
    และมีการยืนยันในข้อมูลตารางการส่งออกจริง ๆ ทั้งหมด
    หน้ารวม = ทุกกองทุน · ปุ่มแยก = เงื่อนไขของกองนั้น"

   แปลเป็นเงื่อนไข 3 ชั้น ต้องผ่านครบทั้งสาม:
     1. สิทธิของ visit แมปเข้ากองทุนใดกองทุนหนึ่ง (ตาราง pttype -> sent code เดิม
        ซึ่งครอบคลุมรายการที่ mazza ไล่มาครบแล้ว - UC ทั้งในเขต/นอกเขต 6 สิทธิ ·
        04 ข้าราชการจ่ายตรง · 34 ประกันสังคม หาดใหญ่ · 07/25/KV อปท.)
     2. มีค่าใช้จ่ายเป็นลูกหนี้ opitemrece.paidst='02' มากกว่า 0 บาท
     3. เจอคีย์นั้นในตารางการส่งออกจริงของกองนั้น (ไล่ตามช่องทางที่กองนั้นใช้จริง)

   ***เปลี่ยนจากของเดิม 3 อย่าง***
     - ฐานเงินกลับมาเป็น "ยอดลูกหนี้" ไม่ใช่ claimamt (vn_stat.income) ของตารางผล REP
       สองฐานนี้ต่างกัน ~6% และ "ยอดใน HOSxP" ของทั้งแอปใช้ลูกหนี้มาตลอด
     - UC เลิกใช้กฎ "ต้องมีการจองเคลม" เป็นตัวตัด ใช้ "เป็นลูกหนี้ + มีร่องรอยส่ง" แทน
     - ข้าราชการ/ประกันสังคม เลิกยึดคิวของแอปส่งออก มานับ visit เหมือนกองอื่น

   ***UC เหมาจ่ายรายหัวแยกออกไปกล่องของตัวเองแล้ว*** (3 พ.ย. 2569) ใบที่ hospmain
   เป็นรหัสเราเองและไม่มีทะเบียน FS ไม่เข้าเงื่อนไข 3 ชั้นนี้เลย ไปอยู่กลุ่ม cap
   ตัวหาร (กล่อง 1) = กล่อง 2 + กล่อง 7 + ที่ยังไม่ส่ง

   ***ใบที่ไม่ผ่านชั้น 3 ไม่ได้หายไป*** ไปอยู่ "ยังไม่ส่ง" (กล่อง 8) ยกเว้น
   UC ในเขตที่เหมาจ่ายรายหัว (hx_uc2_ids) กับเคสที่ไม่ต้องเบิก (hx_noclaim_ids)
   ซึ่งตัดออกตั้งแต่ตัวหารตามที่ตกลงกันไว้ 1 พ.ย. 2569
   =================================================================== */

/** ชุดคีย์จากคิวรีหนึ่ง -> [key => true] (ตัดช่องว่างและค่าว่างทิ้ง) */
export async function hx_keyset(sql: string, args: unknown[] = []): Promise<Set<string>> {
  const col = await (await hx()).column(sql, args);
  const o = new Set<string>();
  for (const x of col) {
    const v = ptrim(str(x));
    if (v !== '') o.add(v);
  }
  return o;
}

/**
 * ตารางการส่งออกจริงของแต่ละกอง -> [fund_code => [key => true]]
 *
 * ***ต้องไล่ให้ครบทุกช่องทางที่กองนั้นใช้จริง*** กองเดียวส่งได้หลายทางและทำพร้อมกัน
 * (บทเรียน 26 ส.ค. 2569 - เคยสลับไปใช้ตารางเดียวแล้ว UC ร่วงจาก 919 เหลือ 103)
 *
 * ฝั่ง IPD ผูกด้วย an และ ***ovst_fund_batch_item_ma เก็บ an ไว้ในคอลัมน์ชื่อ vn***
 * ส่วน ovst_sks_sent_ma / ovst_sss_billtran_list_ma เก็บ vn แบบมีหางต่อท้าย (12345_1)
 * ต้องตัดด้วย split_part ก่อนเทียบ
 */
export function hx_sent_keysets(d1: string, d2: string, fileSent: Record<string, any> = {}): Promise<Record<string, Set<string>>> {
  /* ลากทั้งตารางเข้ามา (uc_claim_op_ma 84,131 แถว) และไม่ได้กรองเดือน
     ดึงหลายเดือนติดกันจึงใช้ชุดเดิมได้เลย ไม่ต้องยิงใหม่ทุกเดือน */
  /* PORT: md5(serialize($fileSent)) -> md5(JSON.stringify) ใช้เป็นคีย์ภายในเท่านั้น */
  const ck = crypto.createHash('md5').update(JSON.stringify(fileSent)).digest('hex');
  return hx_memo(sentKeysetsMemo, `${d1}|${d2}|${ck}`, () => hx_sent_keysets_raw(d1, d2, fileSent), 2);
}
export async function hx_sent_keysets_raw(d1: string, d2: string, fileSent: Record<string, any> = {}): Promise<Record<string, Set<string>>> {
  const has = (t: string) => hx_table_exists(t);
  const E: Set<string> = new Set();
  /* กรองเฉพาะคีย์ของช่วงนี้ (ดู hx_scope_sql) */
  const sc = hx_scope_sql(await hx(), d1, d2);

  const ucOp  = await has('uc_claim_op_ma') ? await hx_keyset(`SELECT key_no FROM uc_claim_op_ma WHERE TRIM(COALESCE(inscl,'')) = 'UCS' AND TRIM(key_no) IN (${sc})`) : E;
  const lgoOp = await has('uc_claim_op_ma') ? await hx_keyset(`SELECT key_no FROM uc_claim_op_ma WHERE TRIM(COALESCE(inscl,'')) = 'LGO' AND TRIM(key_no) IN (${sc})`) : E;
  const ucIp  = await has('uc_claim_ip_ma') ? await hx_keyset(`SELECT key_no FROM uc_claim_ip_ma WHERE TRIM(COALESCE(inscl,'')) = 'UCS' AND TRIM(key_no) IN (${sc})`) : E;
  const lgoIp = await has('uc_claim_ip_ma') ? await hx_keyset(`SELECT key_no FROM uc_claim_ip_ma WHERE TRIM(COALESCE(inscl,'')) = 'LGO' AND TRIM(key_no) IN (${sc})`) : E;

  const fs    = await has('fdh_fee_schedule')        ? await hx_keyset(`SELECT vn FROM fdh_fee_schedule WHERE TRIM(vn) IN (${sc})`) : E;
  const moph  = await has('ovst_eclaim')             ? await hx_keyset(`SELECT vn FROM ovst_eclaim WHERE moph_finance_upload_status = 200 AND TRIM(vn) IN (${sc})`) : E;
  const ecsV  = await has('ovst_eclaim_sent_ma')     ? await hx_keyset(`SELECT vn FROM ovst_eclaim_sent_ma WHERE TRIM(vn) IN (${sc})`) : E;
  const ecsA  = await has('ovst_eclaim_sent_ma')     ? await hx_keyset(`SELECT an FROM ovst_eclaim_sent_ma WHERE TRIM(an) IN (${sc})`) : E;
  const batch = await has('ovst_fund_batch_item_ma') ? await hx_keyset(`SELECT vn FROM ovst_fund_batch_item_ma WHERE TRIM(vn) IN (${sc})`) : E;
  const cipn  = await has('cipn_sent_ma')            ? await hx_keyset(`SELECT an FROM cipn_sent_ma WHERE TRIM(an) IN (${sc})`) : E;
  /**
   * ***cipn_sent_ma เป็นแค่ log การยิง API ไม่ใช่ร่องรอยการส่งทั้งหมด***
   * (3 พ.ย. 2569 ตรวจเจอตอน mazza ถามว่าทำไม IPD ถึงมี "ยังไม่ได้ส่งเบิก")
   *
   * ใบที่แอป AIPN เตรียมและส่งออกไปแล้วจะมี export_data_datetime ใน cipn_billtran_ma
   * ส.ค. 69 ตารางนี้มี 653 AN และ ***ทุกแถวมี export_data_datetime ครบ***
   * แต่ไปโผล่ใน cipn_sent_ma แค่ 603 AN -> 50 AN ส่งไปแล้วแต่ถูกนับว่ายังไม่ส่ง
   * (19 ใบในนั้นผ่านด่านอื่นครบจนไปโผล่ในกล่อง "ยังไม่ได้ส่งเบิก" บนจอ)
   *
   * ***เช็ค export_data_datetime ด้วย ไม่เอาทั้งตาราง*** แถวที่ยังไม่ส่งออกคือใบที่
   * แอปเตรียมไว้เฉย ๆ ถ้านับเป็นส่งแล้วจะกลายเป็นตัวเลขเกินจริงแทน
   */
  const cipnB = await has('cipn_billtran_ma')
         ? await hx_keyset(`SELECT an FROM cipn_billtran_ma WHERE export_data_datetime IS NOT NULL AND TRIM(an) IN (${sc})`) : E;
  const sks   = await has('ovst_sks_sent_ma')        ? await hx_keyset(`SELECT split_part(vn::text,'_',1) FROM ovst_sks_sent_ma WHERE TRIM(split_part(vn::text,'_',1)) IN (${sc})`) : E;
  /* ปกส. ถือว่าส่งแล้วเมื่อ process_ok เป็น S/Y/N (เกณฑ์เดียวกับจอ SSOP Export)
     ตัด CA ออกเพราะเบิกคนละช่องทาง - ใช้ชุดเดียวกับที่อื่นทั้งแอป */
  const sss   = await has('ovst_sss_billtran_list_ma')
         ? await hx_keyset(`SELECT split_part(b.vn::text,'_',1) FROM ovst_sss_billtran_list_ma b
                         WHERE TRIM(COALESCE(b.process_ok,'')) IN ('S','Y','N')
                           AND TRIM(split_part(b.vn::text,'_',1)) IN (${sc})
                           AND ` + hx_sss_ca_exclude('b')) : E;

  /* ไฟล์ที่นำเข้าเองที่หน้า import.php ก็เป็นหลักฐานการส่งเหมือนกัน */
  /* PORT: array_filter ไม่มี callback ทิ้งทั้ง '' และ '0' */
  const fileSet = (v: unknown) => new Set(toArr(v).map((x) => ptrim(str(x))).filter((x) => x !== '' && x !== '0'));
  const fvn = fileSet(fileSent.vn);
  const fan = fileSet(fileSent.an);

  const ipdCommon = union(batch, cipn, cipnB, ecsA, fan);
  return {
    'uc_opd':  union(ucOp, fs, moph, ecsV, batch, fvn),
    'lgo_opd': union(lgoOp, ecsV, batch, fvn),
    'ocs_opd': union(sks, fvn),
    'sss_opd': union(sss, fvn),
    'uc_ipd':  union(ucIp, ipdCommon),
    'lgo_ipd': union(lgoIp, ipdCommon),
    'ocs_ipd': union(ipdCommon),
    'sss_ipd': union(ipdCommon),
  };
}

/**
 * กล่อง 2 ของทุกกอง + ส่วนที่เหลือไว้ให้กล่อง 8
 *
 * @return array [fund_code => [cases_sent, amount_sent, cases_notsent, amount_notsent,
 *                              cases_nopay, amount_nopay, keys => [key => ยอดลูกหนี้]]]
 *
 * ***keys คือชุดที่กล่อง 3-6 ต้องอยู่ข้างใน*** ใบที่ไม่ได้ส่งจะมีผลตอบกลับไม่ได้
 * ct_compute เอาไปไล่สถานะรายใบต่อ จำนวนรายของ 4 กล่องจึงบวกกลับเท่ากล่อง 2 เสมอ
 *
 * PORT: keys เป็น Map<string, number> (ลำดับตามที่ใส่เหมือน PHP)
 *       ns เป็น array ของ [key, pttype, ยอด, กลุ่ม]
 */
export async function hx_box2(d1: string, d2: string, fileSent: Record<string, any> = {}): Promise<Record<string, Record<string, any>>> {
  const pdo  = await hx();
  const sent = await hx_sent_keysets(d1, d2, fileSent);
  const dCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
  const fmap = await hx_pttype_fund_map();

  /* ยอดลูกหนี้ต่อ visit / ต่อ admission */
  /**
   * ***paidst ตามตาราง paidst ของ HOSxP*** (ไล่จากฐานจริง 3 พ.ย. 2569)
   *   00 ค้างชำระ · 01 ชำระเองเบิกได้ · 02 ลูกหนี้สิทธิ
   *   03 ชำระเองเบิกไม่ได้ · 04 ส่วนลดเงินสด
   * "ลูกหนี้" ของทั้งแอปคือ 02 อย่างเดียว ส่วน "ชำระเงินเอง (ออกใบเสร็จ)" = 01 + 03
   * ซึ่งกล่อง 7 ต้องโชว์แยก (mazza 3 พ.ย. 2569)
   */
  const mOpd = new Map<string, number>(), mOwn = new Map<string, number>();
  for (const r of await pdo.query(`SELECT o.vn,
                           SUM(CASE WHEN TRIM(o.paidst) = '02' THEN o.sum_price ELSE 0 END) debt,
                           SUM(CASE WHEN TRIM(o.paidst) IN ('01','03') THEN o.sum_price ELSE 0 END) own
                         FROM opitemrece o
                         WHERE o.vstdate BETWEEN ? AND ? AND (o.an IS NULL OR o.an = '')
                         GROUP BY o.vn`, [d1, d2])) {
    const k = ptrim(str(r.vn));
    mOpd.set(k, toFloat(r.debt));
    mOwn.set(k, toFloat(r.own));
  }

  const mIpd = new Map<string, number>(), mOwnI = new Map<string, number>();
  for (const r of await pdo.query(`SELECT o.an,
                           SUM(CASE WHEN TRIM(o.paidst) = '02' THEN o.sum_price ELSE 0 END) debt,
                           SUM(CASE WHEN TRIM(o.paidst) IN ('01','03') THEN o.sum_price ELSE 0 END) own
                         FROM opitemrece o
                         WHERE o.an IN (SELECT an FROM ipt WHERE ${dCol} BETWEEN ? AND ?)
                         GROUP BY o.an`, [d1, d2])) {
    const k = ptrim(str(r.an));
    mIpd.set(k, toFloat(r.debt));
    mOwnI.set(k, toFloat(r.own));
  }

  /**
   * ***ใบที่ออกใบเสร็จแล้ว*** rcpt_print สถานะ OK
   * ฝั่งผู้ป่วยใน ***HOSxP เก็บ AN ไว้ในคอลัมน์ชื่อ vn*** ต้องเทียบด้วย an
   * ใช้คู่กับยอด paidst 01/03 เพื่อตอบว่า "ส่วนต่างที่คนไข้จ่าย เก็บเงินแล้วหรือยัง"
   */
  const rcO = await hx_keyset(`SELECT DISTINCT r.vn FROM rcpt_print r
                       WHERE TRIM(COALESCE(r.status,'')) = 'OK'
                         AND r.vn IN (SELECT o.vn FROM ovst o
                                      WHERE o.vstdate BETWEEN ? AND ? AND COALESCE(o.an,'') = '')`,
                     [d1, d2]);
  const rcI = await hx_keyset(`SELECT DISTINCT r.vn FROM rcpt_print r
                       WHERE TRIM(COALESCE(r.status,'')) = 'OK'
                         AND r.vn IN (SELECT i.an FROM ipt i WHERE i.${dCol} BETWEEN ? AND ?)`,
                     [d1, d2]);

  const out: Record<string, Record<string, any>> = {};
  const add = (fc: string, g: string, a: number) => {
    const o = (out[fc] ??= {});
    o['cases_' + g]  = (o['cases_' + g]  ?? 0) + 1;
    o['amount_' + g] = (o['amount_' + g] ?? 0) + a;
  };
  /**
   * ***เงินส่วนที่คนไข้ควักจ่ายเอง*** (paidst 01 ชำระเองเบิกได้ + 03 ชำระเองเบิกไม่ได้)
   * แยกว่าออกใบเสร็จแล้วหรือยัง - mazza 3 พ.ย. 2569 ขอไว้ในกล่องที่ 1
   * ***นับเฉพาะใบที่อยู่ในตัวหาร*** (เหมาจ่าย / ส่งเบิกแล้ว / ยังไม่ส่ง)
   * ใบที่ตัดทิ้งไปกลุ่ม nopay ไม่เอามาด้วย จะได้อยู่ฐานเดียวกับบรรทัดอื่นในกล่อง
   */
  const addSelf = (fc: string, hasRc: boolean, ownAmt: number) => {
    if (ownAmt <= 0) return;
    const g = hasRc ? 'self_rc' : 'self_norc';
    const o = (out[fc] ??= {});
    o['cases_' + g]  = (o['cases_' + g]  ?? 0) + 1;
    o['amount_' + g] = (o['amount_' + g] ?? 0) + ownAmt;
  };

  /* ---------- OPD ---------- */
  const nc   = await hx_noclaim_ids(d1, d2, 'OPD', fileSent);
  const uc2  = await hx_uc2_ids(d1, d2);
  const gate = await hx_rep_gate(d1, d2);   /* ไว้คัดก้อนเหมาจ่ายรายหัว - กล่อง 7 */
  /**
   * ***"ไม่ประสงค์เบิก" ต้องแยกออกจาก "ยังไม่ได้ส่งเบิก"*** (mazza 3 พ.ย. 2569)
   * สองอย่างนี้ต้องทำคนละเรื่องกัน: ยังไม่ส่ง = ต้องไปตามให้ส่ง ·
   * ไม่ประสงค์เบิก = ตัดสินใจไว้แล้วว่าไม่เบิก ไม่ต้องตาม
   * ถ้ายุบรวมกัน พอผู้บริหารเห็นเลขก้อนใหญ่จะถามทันทีว่า "ทำไมยังไม่ส่ง"
   * ทั้งที่ครึ่งหนึ่งไม่ได้ตั้งใจจะส่งตั้งแต่แรก
   *
   * เกณฑ์: ***มีลูกหนี้จริง และปฏิเสธการเบิกไว้ชัดเจน*** (request_funds = 'N')
   * ***ช่องว่างไม่นับ*** ว่างแปลว่าไม่ได้คีย์ ต้องไปอยู่ "ยังไม่ได้ส่งเบิก" ให้ไปตาม
   * และใช้ได้แค่กองที่ hx_reqfund_on() ยอม (UC/อปท.) ปกส./ข้าราชการ มีตารางส่งของตัวเอง
   * ฝั่ง OPD ต้องมีใบแจ้งหนี้ใน rcpt_debt ด้วย ไม่งั้นจะไปกินใบที่คนไข้จ่ายเองเข้ามา
   */
  const nr = await hx_norequest_ids(d1, d2, 'OPD'); /* ชุดที่ "ตอบ N" ไว้ชัดเจน */
  const tp = await hx_drop_ids(d1, d2, 'OPD', fileSent);  /* พรบ./ประกันชีวิต - ข้ามไปเลย */
  const dv = await hx_debt_vns(d1, d2);             /* OPD: มีใบแจ้งหนี้จริง */
  const ptIn = [...fmap.OPD.keys()].map((x) => pdoQuote(pdo, x)).join(',') || "''";
  /* ลำดับ ORDER BY ต้องตรงกับ hx_collect เป๊ะ - 1 visit มีได้หลายสิทธิ ใครชนะต้องคงที่ */
  const opdRows = await pdo.query(`SELECT v.vn, COALESCE(v.an, '') AS an, TRIM(COALESCE(vp.pttype,'')) AS pttype
                         FROM ovst v LEFT JOIN visit_pttype vp ON vp.vn = v.vn
                         WHERE v.vstdate BETWEEN ? AND ?
                         ORDER BY v.vn,
                           (CASE WHEN TRIM(COALESCE(vp.pttype,'')) IN (${ptIn}) THEN 0 ELSE 1 END),
                           (CASE WHEN TRIM(COALESCE(vp.request_funds,'')) = 'Y' THEN 0 ELSE 1 END),
                           TRIM(COALESCE(vp.pttype,''))`, [d1, d2]);
  const seen = new Set<string>();
  for (const r of opdRows) {
    const vn = str(r.vn);
    if (seen.has(vn)) continue;
    seen.add(vn);
    const fk = fmap.OPD.get(str(r.pttype)) ?? '';
    if (fk === '' || tp.has(vn)) continue;
    const fc  = fk + '_opd';
    const amt = mOpd.get(vn) ?? 0;
    /**
     * ===== กล่อง 7 "UC เหมาจ่ายรายหัว (ส่งเบิกแต่ไม่มี REP)" =====
     * นิยามจาก mazza 3 พ.ย. 2569
     *   "คนไข้ที่ visit_pttype.hospmain = 10682 แต่ไม่เข้าเงื่อนไข FS
     *    แยกในกล่องให้มี ลูกหนี้ xxxx ชำระเงินเอง (ออกใบเสร็จ) xxxx"
     *   และยืนยันขอบเขต "นับทั้งหมดครับ"
     *
     * ***กล่องนี้อยู่นอกกล่องส่งเบิก*** ไม่เช็คร่องรอยการส่งและไม่เช็คว่ามีลูกหนี้
     * เพราะเงินของคนกลุ่มนี้มาเป็นงบเหมาจ่ายรายหัวล่วงหน้า ไม่ได้เบิกรายครั้ง
     * ส.ค. 69 วัดได้ 32,599 ใบ (ลูกหนี้ 27.71 ล้าน · ชำระเงินเอง 2.82 ล้าน)
     * ของเดิมนับแค่ 1,529 ใบ เพราะไปเอาเฉพาะที่มีร่องรอยส่งและยังไม่มีผล REP
     *
     * ***ตัด visit ที่ admit ออก*** (an ไม่ว่าง) ค่าใช้จ่ายของคนไข้ในไปรวมที่ an
     * ฝั่งผู้ป่วยในไม่มีกล่องนี้ เพราะเบิกตาม DRG ได้ทุกใบ
     */
    const ownAmt = mOwn.get(vn) ?? 0;
    if (fc === 'uc_opd' && ptrim(str(r.an)) === ''
        && gate.ours.has(vn) && !gate.fs.has(vn)) {
      add(fc, 'cap', 0);                        /* นับใบ - เงินแยกสองบรรทัดข้างล่าง */
      if (amt > 0) add(fc, 'cap_debt', amt);
      if (ownAmt > 0) add(fc, 'cap_own',  ownAmt);
      addSelf(fc, rcO.has(vn), ownAmt);
      continue;
    }
    if (sent[fc]?.has(vn) && amt > 0) {
      add(fc, 'sent', amt);
      (out[fc].keys ??= new Map<string, number>()).set(vn, amt);
      addSelf(fc, rcO.has(vn), ownAmt);
      continue;
    }
    /* ไม่เจอร่องรอยส่ง - แยกสามทาง ไม่ประสงค์เบิก / ไม่ต้องตาม / ยังไม่ได้ส่ง */
    if (amt > 0 && dv.has(vn) && nr.has(vn) && hx_reqfund_on(fk)) {
      add(fc, 'nowish', amt);
      addSelf(fc, rcO.has(vn), ownAmt);
    } else if (amt <= 0 || nc.has(vn) || (fc === 'uc_opd' && uc2.has(vn))) {
      add(fc, 'nopay', amt);
    } else {
      add(fc, 'notsent', amt);
      addSelf(fc, rcO.has(vn), ownAmt);
      /**
       * เก็บไว้ให้หน้าตามรอย - เก็บสิทธิรายแถวไปด้วย จะได้สรุปตามสิทธิได้
       * ***ติดกลุ่มมาเลย*** (mazza 4 พ.ย. 2569)
       *   own  = สถานพยาบาลหลักเป็นเรา · out = เป็นที่อื่น · rest = ไม่มีสถานพยาบาลหลัก
       */
      /**
       * นอกเขตที่ยังไม่มี ADP code = เบิกรายเคสไม่ได้ตอนนี้
       * ***ลงบรรทัดไม่ประสงค์เบิก ไม่ใช่เหมาจ่าย*** (mazza 4 พ.ย. 2569
       * "เอาไปใส่ที่ไม่ประสงค์เบิกดีกว่า เผื่อเราจะตามเพื่อเก็บได้")
       * เอาไปกองเหมาจ่ายแล้วจะดูเหมือนได้เงินแล้ว ทั้งที่เงินรายหัวอยู่ที่ รพ.ต้นสังกัด
       */
      const grp = gate.ours.has(vn) ? 'own'
           : (!gate.hasmain.has(vn) ? 'rest'
           : ((gate.fsadp.has(vn) || gate.adp.has(vn)) ? 'out' : 'rest'));
      (out[fc].ns ??= []).push([vn, ptrim(str(r.pttype)), amt, grp]);
    }
  }

  /* ---------- IPD ---------- */
  const ncI = await hx_noclaim_ids(d1, d2, 'IPD', fileSent);
  const nrI = await hx_norequest_ids(d1, d2, 'IPD');
  /* ***แยกสองชุดออกจากกัน*** (mazza 5 พ.ย. 2569)
     พรบ./ประกันชีวิต = ตัดทุกกอง (ไม่ได้เบิกกองทุนรัฐ)
     CA/HD แบบ ปกส.  = ตัดเฉพาะกอง ปกส. ***ห้ามเอาไปตัด UC***
     ของเดิมรวมเป็นชุดเดียวแล้วตัดทุกกอง ทำให้คนไข้ UC ที่เป็นสมาชิกคลินิกมะเร็ง
     หลุดจากกอง UC ทั้งที่ สปสช. รับเคลมและจ่ายเงินแล้ว (ต.ค. 69 หาย 671 AN / 20.15 ล้าน) */
  const tpI   = await hx_thirdparty_ids(d1, d2, 'IPD', fileSent);
  const ssOff = await hx_sss_offchannel_ids(d1, d2, 'IPD', fileSent);
  const ipdRows = await pdo.query(await hx_ipt_pttype_sql(dCol), [d1, d2]);
  const seenAn = new Set<string>();
  for (const r of ipdRows) {
    const an = str(r.an);
    if (seenAn.has(an)) continue;      /* หลายสิทธิต่อ 1 an - แถวแรกชนะ */
    seenAn.add(an);
    const fk = fmap.IPD.get(str(r.pttype)) ?? '';
    if (fk === '' || tpI.has(an)) continue;
    if (fk === 'sss' && ssOff.has(an)) continue;   /* CA/HD เบิกคนละช่อง เฉพาะ ปกส. */
    const fc  = fk + '_ipd';
    const amt = mIpd.get(an) ?? 0;
    const ownAmt = mOwnI.get(an) ?? 0;
    if (sent[fc]?.has(an) && amt > 0) {
      add(fc, 'sent', amt);
      (out[fc].keys ??= new Map<string, number>()).set(an, amt);
      addSelf(fc, rcI.has(an), ownAmt);
      continue;
    }
    if (amt > 0 && nrI.has(an) && hx_reqfund_on(fk)) {
      add(fc, 'nowish', amt);
      addSelf(fc, rcI.has(an), ownAmt);
    } else if (amt <= 0 || ncI.has(an)) {
      add(fc, 'nopay', amt);
    } else {
      add(fc, 'notsent', amt);
      addSelf(fc, rcI.has(an), ownAmt);
      (out[fc].ns ??= []).push([an, ptrim(str(r.pttype)), amt, '']);   /* ฝั่งในไม่แยกกลุ่ม */
    }
  }

  for (const fc of Object.keys(out)) {
    const v = out[fc];
    for (const g of ['sent', 'notsent', 'nopay', 'nowish', 'cap', 'cap_debt', 'cap_own',
                     'self_rc', 'self_norc']) {
      v['cases_' + g]  = toInt(v['cases_' + g] ?? 0);
      v['amount_' + g] = toFloat(v['amount_' + g] ?? 0);
    }
    v.keys = v.keys ?? new Map<string, number>();
    v.ns   = v.ns ?? [];      /* รายการใบที่ยังไม่ส่งเบิก */
  }
  return out;
}
/**
 * ===== ผล REP + ใบแจ้งยอด STM รายเคส ของ UC และ อปท. =====
 *
 * ตาราง uc_claim_op_ma (key_no = vn) / uc_claim_ip_ma (key_no = an) สร้างจากไฟล์
 * REP 250 ไฟล์ และไฟล์ STM 16 ไฟล์ ของ สปสช. ที่นำเข้าไว้ในแอป fdh_claim
 * แล้วจับคู่กลับมาที่ HOSxP ให้แล้ว (seq / an / oldseq / เลขบัตร) - mazza 2 พ.ย. 2569
 *
 * ***เลิกอนุมานจากร่องรอยการส่ง*** ของเดิมดูว่า vn ไปโผล่ในตารางส่งหรือยัง
 * แล้วเดาสถานะเอา ทำให้ "รอตอบ REP" กลายเป็นถังขยะที่รับทุกอย่างที่ไม่รู้ผล
 * (ส.ค. 69 บวกจำนวนรายกลับได้ 47,008 ทั้งที่ส่งเบิกจริง 38,448 - เกิน 8,560 ราย)
 *
 * stage ในตารางเป็น ***ค่าเดียวต่อเคส ไม่ซ้อนกัน*** จำนวนรายจึงบวกกลับได้พอดีเสมอ:
 *   paid = ได้เงินตาม STM แล้ว · pass = REP ผ่าน · part = ผ่านบางส่วน
 *   cc   = REP ไม่ผ่าน (ติด C) · sent = ส่งแล้วยังไม่มี REP ตอบ
 *
 * ***ช่อง "ผ่าน" ของแอปเป็นยอดสะสม*** (หน้าจอคิด ผ่านแล้วรอเงิน = ผ่าน - ได้รับ)
 * แต่ stage แยก paid กับ pass ออกจากกัน ถ้าใส่ตรง ๆ จะได้ "ผ่านแล้วรอเงิน" ติดลบ
 * จึงต้องเอา paid มารวมใน cases_pass ด้วย แล้วปล่อยให้หน้าจอหักออกเอง
 *
 * ***ใช้ได้เฉพาะ UC / อปท. (และ BKK / OP Refer ซึ่งเรายังไม่มีกอง)***
 * ประกันสังคมกับข้าราชการตอบกลับคนละเส้นทาง (cipn_reply_ma / ovst_sks_billtran)
 * ในตารางนี้จึงขึ้น "รอตอบ" เกือบทั้งหมด - เอามาใช้จะกลายเป็นตัวเลขผิด
 */
export function hx_uct_funds(): Record<string, [string, string]> {
  return {
    'uc_opd':  ['uc_claim_op_ma', 'UCS'],
    'lgo_opd': ['uc_claim_op_ma', 'LGO'],
    'uc_ipd':  ['uc_claim_ip_ma', 'UCS'],
    'lgo_ipd': ['uc_claim_ip_ma', 'LGO'],
  };
}

/** ฐานไหนยังไม่ได้นำเข้า REP/STM ก็ใช้ของเดิมต่อไป (ชุดพกพา / โรงพยาบาลอื่น) */
export async function hx_uct_ready(): Promise<boolean> {
  if (uctReadyOk === null) uctReadyOk = (await hx_table_exists('uc_claim_op_ma')) && (await hx_table_exists('uc_claim_ip_ma'));
  return uctReadyOk;
}

/**
 * นิพจน์แยกช่องจาก stage - ใช้ร่วมกันทั้งแบบช่วงเดียวและแบบแยกรายเดือน
 * ***เงินแต่ละช่องคนละฐานกันโดยตั้งใจ*** ได้รับ = เงินที่โอนมาจริง ·
 * ผ่าน = ยอดอนุมัติ · ติด C = ยอดเรียกเก็บที่ถูกตีกลับ · รอตอบ = ยอดที่ขอไป
 * จำนวนรายบวกกลับได้พอดี ส่วนเงินไม่บวกกลับ (หน้าจอคิดช่อง "รอ" เป็นเศษที่เหลืออยู่แล้ว)
 */
export function hx_uct_cols(): string {
  return `
      COUNT(*)                                                              AS cases_sent,
      COALESCE(SUM(claimamt),0)                                             AS amount_sent,
      COUNT(*) FILTER (WHERE st = 'paid')                                   AS cases_recv,
      COALESCE(SUM(paid_amount) FILTER (WHERE st = 'paid'),0)               AS amount_recv,
      COUNT(*) FILTER (WHERE st IN ('pass','part','paid'))                  AS cases_pass,
      COALESCE(SUM(CASE WHEN st IN ('pass','part') THEN approve_amount
                        WHEN st = 'paid'          THEN paid_amount
                        ELSE 0 END),0)                                      AS amount_pass,
      COUNT(*) FILTER (WHERE st = 'cc')                                     AS cases_c,
      COALESCE(SUM(charge) FILTER (WHERE st = 'cc'),0)                      AS amount_c,
      COUNT(*) FILTER (WHERE st = 'sent')                                   AS cases_check,
      COALESCE(SUM(claimamt) FILTER (WHERE st = 'sent'),0)                  AS amount_check`;
}

/** ตารางย่อยที่ทำให้ค่าว่างเป็น 0 และตัดช่องว่างท้าย stage/inscl ออกก่อน */
export function hx_uct_from(tb: string): string {
  return `(SELECT to_char(servdate,'YYYY-MM') AS mo, TRIM(COALESCE(stage,'')) AS st,
                    COALESCE(claimamt,0) AS claimamt, COALESCE(charge,0) AS charge,
                    COALESCE(approve_amount,0) AS approve_amount,
                    COALESCE(paid_amount,0) AS paid_amount
               FROM ${tb}
              WHERE TRIM(COALESCE(inscl,'')) = ? AND servdate BETWEEN ? AND ?) q`;
}

/** แปลงแถวดิบเป็นชุดคอลัมน์สถานะที่แอปใช้ */
export function hx_uct_row(row: Row, keepSent = true): Record<string, number> {
  const src: Row = { ...row };
  delete src.mo;
  const r = castRow(src);
  /* ติด C ของ สปสช. ใช้ผล REP ใบล่าสุด ใบที่แก้จนผ่านแล้วหลุดจากชุดนี้ไปเอง
     "สะสม" กับ "ยังค้าง" จึงเป็นตัวเดียวกัน (เหมือนที่เคยทำไว้ใน hx_uc_rep_apply) */
  r.cases_c_open  = r.cases_c;
  r.amount_c_open = r.amount_c;
  r.cases_wait    = 0;
  r.amount_wait   = 0;
  r.cases_all     = r.cases_sent;
  r.uct           = 1;          /* ป้ายบอกว่าแถวนี้มาจากตารางรายเคส */
  /* ***บล็อกดึงสดห้ามทับ "ยอดส่งเบิก"*** กล่อง 2 มีนิยามของตัวเอง (hx_box2)
     ซึ่งกรองด้วย "เป็นลูกหนี้ + มีร่องรอยส่ง" ส่วนตารางผล REP นับทุกแถวที่มี
     ถ้าปล่อยให้ทับ ตัวเลขบนจอจะเด้งกลับไปเป็นของเก่าทุกครั้งที่เปิดหน้า */
  if (!keepSent) { delete r.cases_sent; delete r.amount_sent; delete r.cases_all; }
  return r;
}

/**
 * ***ผู้ป่วยในก็มีหลายสิทธิต่อ 1 admission เหมือนผู้ป่วยนอก*** (mazza 3 พ.ย. 2569
 * "ผู้ป่วยในใช้ an และใช้ ipt_pttype")
 *
 * ของเดิมอ่าน ipt.pttype ซึ่งเป็นคอลัมน์เดียว เลยนึกว่า 1 admission 1 สิทธิมาตลอด
 * ความจริง ipt_pttype เก็บได้หลายแถว (ส.ค. 69 มี 449 an ที่ 2 สิทธิ · 8 an ที่ 3 สิทธิ)
 * และ 244 an ที่สิทธิในตารางไม่ตรงกับคอลัมน์ ipt.pttype - คู่ที่เจอบ่อยคือ
 * 90 <-> 10 และ UC <-> 10 ซึ่งเป็นกับดักเดียวกับฝั่ง OPD เป๊ะ (ชำระเงินเองชนะสิทธิกองทุน)
 *
 * ***ลำดับต้องตายตัว*** สิทธิที่เป็นกองทุนมาก่อน แล้วค่อยเรียงตาม pttype_number (ลำดับสิทธิ)
 * ปิดท้ายด้วย pttype เพื่อให้ผลคงที่ทุกครั้ง - ipt_pttype ไม่มีคอลัมน์ request_funds
 * จึงใช้ pttype_number แทนที่ตำแหน่งนั้น
 *
 * ***ห้ามใช้ pttypeno*** (16 ธ.ค. 2569) คอลัมน์นั้นคือ "เลขที่บัตร" ไม่ใช่ลำดับสิทธิ
 * ของเดิมเรียงด้วย LPAD(pttypeno, 6) ซึ่งตัดเลขบัตรเหลือ 6 ตัว ลำดับจึงไม่มีความหมาย
 * และ BMS Session API (Marketplace) บล็อกการเรียงด้วยเลขบัตรเพราะเป็นข้อมูลส่วนบุคคล
 *
 * ถ้าฐานไหนไม่มีตาราง ipt_pttype ให้ตกกลับไปใช้ ipt.pttype เหมือนเดิม
 */
export async function hx_ipt_pttype_sql(dateCol: string): Promise<string> {
  const pdo    = await hx();
  const fundPt = [...(await hx_pttype_fund_map()).IPD.keys()];
  const ptIn   = fundPt.length ? fundPt.map((x) => pdoQuote(pdo, x)).join(',') : "''";

  if (!(await hx_table_exists('ipt_pttype'))) {
    return `SELECT i.an, i.vn, TRIM(COALESCE(i.pttype, '')) AS pttype
                  FROM ipt i WHERE i.${dateCol} BETWEEN ? AND ?`;
  }
  return `SELECT i.an, i.vn, TRIM(COALESCE(NULLIF(TRIM(tp.pttype),''), i.pttype, '')) AS pttype
              FROM ipt i
              LEFT JOIN ipt_pttype tp ON tp.an = i.an
             WHERE i.${dateCol} BETWEEN ? AND ?
             ORDER BY i.an,
               (CASE WHEN TRIM(COALESCE(tp.pttype,'')) IN (${ptIn}) THEN 0 ELSE 1 END),
               COALESCE(tp.pttype_number, 9999),
               TRIM(COALESCE(tp.pttype,''))`;
}
/**
 * ***ด่านตัดสินว่า UC ใบไหนมีสิทธิ์ได้ REP กลับ*** (mazza 3 พ.ย. 2569)
 *
 * "คนไข้ที่ส่งเบิกไปทั้งหมด กรณีเป็น UC นับเฉพาะ visit_pttype.hospmain <> 10682
 *  หรือ (hospmain = 10682 แต่เข้าเงื่อนไข FS) และมีร่องรอยการส่งเบิกจริง"
 *
 * เหตุผล: ถ้าโรงพยาบาลเราเป็น ***แม่ข่ายของคนไข้คนนั้นเอง*** และเคสนั้นไม่เข้าเกณฑ์
 * Fee Schedule เงินอยู่ในงบเหมาจ่ายรายหัวอยู่แล้ว ส่งไปก็ไม่มี REP ตอบกลับ
 * ถ้าปล่อยให้นั่งอยู่ช่อง "รอตอบ" มันจะค้างตลอดกาลและทำให้ดูเหมือนมีงานค้างที่ไม่มีจริง
 * (ส.ค. 69 วัดได้ UC OPD 1,529 ใบ 1.96 ล้าน · UC IPD 42 ใบ 1.42 ล้าน)
 *
 * ***"เข้าเงื่อนไข FS" = มีทะเบียนใน ovst_fee_schedule*** (ราย vn + nhso_fee_schedule_type_id)
 * ไม่ใช่ fdh_fee_schedule ซึ่งเป็น log การยิง API คนละเรื่องกัน
 *
 * ***hospmain เทียบแบบ "ไม่เท่ากับ"*** ไม่ใช่ "มากกว่า" (mazza ยืนยัน 3 พ.ย. 2569)
 * ถ้าใช้มากกว่าจริงจะตัดรหัสหน่วยบริการที่เลขน้อยกว่า 10682 ทิ้งไป 33 ใบในเดือน ส.ค.
 *
 * คืนชุดไว้ให้ไปตัดสินใน PHP ไม่ยัดเป็น EXISTS ต่อแถวในคิวรี เพราะต้องวิ่งกับ visit
 * หลักหมื่น ซึ่งเป็นกับดักเดิมที่เคยทำคิวรีเกิน timeout มาแล้ว
 *
 * @return array ['ours' => [vn => true], 'fs' => [vn => true], 'anvn' => [an => vn]]
 */
/**
 * รหัส รพ. ของเครื่องนี้ (opdconfig.hospitalcode)
 *
 * ***ห้าม hardcode รหัสหาดใหญ่ 10682 ที่ไหนอีก*** (mazza 14 ธ.ค. 2569)
 * พุทธบาทลงแอปแล้วคำอธิบายแถว "UC เหมาจ่าย" ขึ้นว่า hospmain = 10682
 * ซึ่งไม่ใช่รหัสของตัวเอง ตัวตรรกะอ่าน opdconfig อยู่แล้ว ผิดแค่ข้อความ
 *
 * เก็บลง app_settings ด้วยทุกครั้งที่ค่าเปลี่ยน เพราะ ***หน้าจอต้องอ่านเลขนี้ได้
 * โดยไม่ต้องเปิดคอนเนคชัน HOSxP*** (โหมดอ่านจากแคชต้องเปิดได้แม้ฐานล่ม)
 * ฝั่งแสดงผลให้ใช้ ct_setting('hosp_code') ไม่ใช่ฟังก์ชันนี้
 */
export async function hx_hospcode(): Promise<string> {
  if (hospcodeCache !== null) return hospcodeCache;
  let code: string;
  try {
    const db = await hx();
    /* BMS API บล็อก opdconfig - ใช้รหัส รพ. จาก session ของ HOSxP แทน */
    code = db.hospcode !== undefined ? ptrim(db.hospcode)
      : ptrim(str(await db.value("SELECT hospitalcode FROM opdconfig LIMIT 1")));
  } catch { code = ''; }
  hospcodeCache = code;
  if (code !== '' && code !== str(ct_setting('hosp_code'))) {
    try { ct_save_settings({ 'hosp_code': code }); } catch { /* เขียนไม่ได้ก็ไม่เป็นไร */ }
  }
  return code;
}

interface RepGate {
  ours: Set<string>; fs: Set<string>; anvn: Record<string, any>;
  hasmain: Set<string>; fsadp: Set<string>; adp: Set<string>;
}

export async function hx_rep_gate(d1: string, d2: string): Promise<RepGate> {
  /* ***จำผลไว้*** hx_box2 เรียกด่านนี้ด้วย (กล่อง 7) และ ct_compute เรียกอีกรอบ
     ถ้าไม่จำ จะยิงคิวรีนับหมื่นแถวซ้ำสองเที่ยวต่อหนึ่งเดือน */
  const ck = d1 + '|' + d2;
  const m = repGateMemo.get(ck);
  if (m !== undefined) return m;
  const pdo  = await hx();
  const hosp = await hx_hospcode();
  const dCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';

  let ours: Set<string> = hosp === '' ? new Set() : await hx_keyset(
    `SELECT DISTINCT v.vn FROM visit_pttype v JOIN ovst o ON o.vn = v.vn
          WHERE o.vstdate BETWEEN ? AND ? AND TRIM(COALESCE(v.hospmain,'')) = ?`, [d1, d2, hosp]);
  /* ผู้ป่วยในอาจรับไว้ก่อนเดือนที่กำลังนับ ต้องไล่จาก an ของเดือนนั้นแยกอีกชุด */
  if (hosp !== '') {
    ours = union(ours, await hx_keyset(
      `SELECT DISTINCT v.vn FROM visit_pttype v
              WHERE v.vn IN (SELECT vn FROM ipt WHERE ${dCol} BETWEEN ? AND ?)
                AND TRIM(COALESCE(v.hospmain,'')) = ?`, [d1, d2, hosp]));
  }

  /* ***ชุดที่มี hospmain ไม่ว่าง*** ใช้แยกกลุ่ม "ไม่มีสถานพยาบาลหลัก" ออกจากนอกเขต
     (mazza 4 พ.ย. 2569 ขอแยก UC ที่ยังไม่ส่งเบิกเป็น นอกเขต / ของเรา / ที่เหลือ) */
  const hasmain = await hx_keyset(
    `SELECT DISTINCT v.vn FROM visit_pttype v JOIN ovst o ON o.vn = v.vn
          WHERE o.vstdate BETWEEN ? AND ? AND TRIM(COALESCE(v.hospmain,'')) <> ''`, [d1, d2]);

  const fs = await hx_table_exists('ovst_fee_schedule')
      ? await hx_keyset(`SELECT DISTINCT vn FROM ovst_fee_schedule
                          WHERE TRIM(vn) IN (${hx_scope_sql(await hx(), d1, d2)})`) : new Set<string>();

  /**
   * ***ชุด "เบิก FS ได้จริง"*** = ลงทะเบียนเงื่อนไขไว้ และชนิดนั้นมี adp_code ในทะเบียนด้วย
   * (mazza 4 พ.ย. 2569 "ใน 1,551 นี้ถ้าไม่มี adp_code ของ FS ให้เอาไปไว้ที่เหมาจ่าย")
   * ***ใช้แค่ตอนจัดบรรทัดของใบที่ยังไม่ส่งเบิกเท่านั้น*** ไม่แตะกล่องเหมาจ่ายของคนไข้เรา
   * และไม่แตะยอดรวมใด ๆ  ตอนนี้ทะเบียนว่างทั้ง 61 ชนิด ชุดนี้จึงว่าง
   * พอกรอก adp_code ให้ชนิด 101-107 แล้ว sync ใหม่ กลุ่มนี้จะกลับไปบรรทัด FS เอง
   */
  const fsAdp = (await hx_table_exists('ovst_fee_schedule')) && (await hx_table_exists('nhso_fee_schedule_type'))
      ? await hx_keyset(`SELECT DISTINCT f.vn FROM ovst_fee_schedule f
                       JOIN nhso_fee_schedule_type t
                         ON t.nhso_fee_schedule_type_id = f.nhso_fee_schedule_type_id
                      WHERE TRIM(COALESCE(t.adp_code,'')) <> ''
                        AND TRIM(f.vn) IN (${hx_scope_sql(await hx(), d1, d2)})`) : new Set<string>();

  /**
   * ***ใบที่มี ADP code ติดอยู่กับรายการ*** (mazza 4 พ.ย. 2569 "3 ใบนี้ต้องไปอยู่รอเบิก")
   * ใบไหนมีรหัส ADP ถือว่าเบิกรายเคสได้ ให้คงอยู่บรรทัดรอเบิก ไม่ต้องไปกองเหมาจ่าย
   * (วัดแล้ว ส.ค. 69 ทั้งเดือนมี 790 visit ใช้เวลา 1.1 วินาที ไม่หนัก)
   */
  const adp = await hx_table_exists('drugitems')
      ? await hx_keyset(`SELECT DISTINCT r.vn FROM opitemrece r
                       JOIN drugitems d ON d.icode = r.icode
                      WHERE r.vstdate BETWEEN ? AND ?
                        AND TRIM(COALESCE(d.nhso_adp_code,'')) <> ''`, [d1, d2]) : new Set<string>();

  const anvn = await pdo.pairs(`SELECT i.an, i.vn FROM ipt i WHERE i.${dCol} BETWEEN ? AND ?`, [d1, d2]);

  const res: RepGate = { ours, fs, anvn, hasmain, fsadp: fsAdp, adp };
  repGateMemo.set(ck, res);
  return res;
}

interface UctCase { st: string; charge: number; appr: number; paid: number }

/**
 * ผลตอบกลับรายใบของกองหนึ่ง -> [key => [st, charge, appr, paid]]
 *
 * ใช้คู่กับ keys ของ hx_box2 เพื่อไล่ว่าใบที่ส่งไปแล้วแต่ละใบอยู่ขั้นไหน
 * ***ไม่กรองเดือนในคิวรีนี้*** เพราะคีย์ที่เอามาเทียบคัดเดือนมาแล้วจากกล่อง 2
 * ถ้ากรองซ้ำด้วย servdate ของอีกตาราง ใบที่วันสองฝั่งไม่ตรงกันจะหลุดหายเงียบ ๆ
 *
 * PORT: คืน Map<key, {...}>
 */
export function hx_uct_case_map(fcode: string): Promise<Map<string, UctCase>> {
  /* เรียกครบ 4 กองทุกเดือน และไม่ได้กรองเดือน - จำไว้ทั้ง 4 ชุด */
  return hx_memo(uctCaseMapMemo, fcode, () => hx_uct_case_map_raw(fcode), 4);
}
export async function hx_uct_case_map_raw(fcode: string): Promise<Map<string, UctCase>> {
  if (!(await hx_uct_ready())) return new Map();
  const def = own(hx_uct_funds(), fcode) ?? null;
  if (def === null) return new Map();
  const [tb, hip] = def;
  const rows = await (await hx()).query(`SELECT TRIM(COALESCE(key_no,'')) k, TRIM(COALESCE(stage,'')) st,
                                COALESCE(charge,0) charge, COALESCE(approve_amount,0) appr,
                                COALESCE(paid_amount,0) paid
                           FROM ${tb} WHERE TRIM(COALESCE(inscl,'')) = ?`, [hip]);
  const o = new Map<string, UctCase>();
  for (const r of rows) {
    if (r.k === '') continue;
    o.set(str(r.k), { st: r.st, charge: toFloat(r.charge),
                      appr: toFloat(r.appr), paid: toFloat(r.paid) });
  }
  return o;
}

/** ค่าทุกช่องของกองหนึ่งในช่วงวันที่หนึ่ง */
export async function hx_uct_status(fcode: string, d1: string, d2: string): Promise<Record<string, number>> {
  if (!(await hx_uct_ready())) return {};
  const def = own(hx_uct_funds(), fcode) ?? null;
  if (def === null) return {};
  const [tb, hip] = def;
  const r = await (await hx()).one("SELECT " + hx_uct_cols() + " FROM " + hx_uct_from(tb), [hip, d1, d2]);
  if (!r || toInt(r.cases_sent) === 0) return {};
  return hx_uct_row(r);
}

/** แบบแยกรายเดือน ใช้กับบล็อกดึงสดของ present.php -> [YYYY-MM][fund_code] */
export async function hx_uct_by_month(d1: string, d2: string): Promise<Record<string, Record<string, Record<string, number>>>> {
  if (!(await hx_uct_ready())) return {};
  const pdo = await hx();
  const out: Record<string, Record<string, Record<string, number>>> = {};
  for (const [fcode, def] of Object.entries(hx_uct_funds())) {
    const [tb, hip] = def;
    const rows = await pdo.query("SELECT mo, " + hx_uct_cols() + " FROM " + hx_uct_from(tb) + " GROUP BY mo", [hip, d1, d2]);
    for (const r of rows) {
      const mo = str(r.mo);
      (out[mo] ??= {})[fcode] = hx_uct_row(r, false);
    }
  }
  return out;
}

/**
 * ชุดคีย์ (vn / an) ที่มีแถวในตารางรายเคส - เอาไว้หา "ใบที่เข้าเกณฑ์แต่ยังไม่ส่ง"
 * โดยลบออกจากชุดตัวหารที่ hx_collect นับไว้ (ดู ct_compute)
 */
export async function hx_uct_keys(fcode: string, d1: string, d2: string): Promise<Set<string>> {
  if (!(await hx_uct_ready())) return new Set();
  const def = own(hx_uct_funds(), fcode) ?? null;
  if (def === null) return new Set();
  const [tb, hip] = def;
  const col = await (await hx()).column(`SELECT TRIM(COALESCE(key_no,'')) FROM ${tb}
                          WHERE TRIM(COALESCE(inscl,'')) = ? AND servdate BETWEEN ? AND ?`, [hip, d1, d2]);
  return flipSet(col);
}

type StatusFn = (d1: string, d2: string) => Promise<Record<string, any>>;

/**
 * แหล่งสถานะการส่งเบิกของแต่ละกองทุน
 * กองทุนที่ยังไม่มีแหล่ง = ไม่อยู่ใน array นี้ -> sync จะไม่แตะคอลัมน์สถานะของกองทุนนั้น
 */
export async function hx_status_sources(d1: string, d2: string, extra: Record<string, any> = {}):
    Promise<Record<string, Record<string, any>>> {
  const out: Record<string, Record<string, any>> = {};
  const src: Record<string, [string, StatusFn]> = {
    'sss_opd': ['SSOP - ovst_sss_billtran_list_ma (แอป) + ovst_sss_billtran (จอ HOSxP)', hx_ssop_status],
    'ocs_opd': ['CSOP - ovst_sks_sent_ma (แอป) + ovst_sks_billtran (จอ HOSxP) + list_ma เฉพาะคิวรอส่ง', hx_csop_status],
    'uc_opd':  ['FDH - fdh_fee_schedule (ผล Y/N) + ovst_eclaim (moph 200) + ovst_eclaim_sent_ma + ovst_fund_batch_ma (UCCA) · ยอดจาก fdh_claim_status.fdh_act_amt', hx_uc_status],
  };
  // กองทุนที่ส่งผ่านเมนู "eClaim 16 แฟ้ม" ของแอป fdh_claim -> ovst_eclaim_sent_ma
  // ถ้ายังไม่เคยส่งกองไหนผ่านช่องนี้ ฟังก์ชันจะคืน [] แล้วข้ามไป (ไฟล์นำเข้า/คีย์มือทำงานต่อ)
  const hipOf: Record<string, string> = { 'lgo': 'LGO', 'sss': 'SSS', 'ocs': 'OFC' };
  for (const [fk, label] of Object.entries({ 'lgo': 'อปท.', 'sss': 'ประกันสังคม', 'ocs': 'ข้าราชการ' })) {
    const code = fk + '_opd';                              // ตารางนี้เป็นราย vn -> OPD เท่านั้น
    if (src[code] !== undefined) continue;                 // มีแหล่งที่ดีกว่าอยู่แล้ว ไม่ทับ
    const hip = hipOf[fk];
    const ex  = own(extra, code) ?? [];
    const tag = !empty(ex.vn ?? ex.hn ?? []) ? ' + ไฟล์ที่นำเข้า' : '';
    src[code] = [`ovst_eclaim_sent_ma + ovst_fund_batch_ma (${label} OPD)${tag}`,
                 (dd1, dd2) => hx_eclaim_sent_status(hip, dd1, dd2, ex, fk)];
  }

  // ฝั่งผู้ป่วยใน - มีแต่ช่องทาง "รอบส่งแยกกอง" (ovst_eclaim_sent_ma เป็นราย vn ใช้กับ IPD ไม่ได้)
  for (const [fk, hip] of Object.entries({ 'uc': 'UCS', 'lgo': 'LGO', 'sss': 'SSS', 'ocs': 'OFC' })) {
    const code = fk + '_ipd';
    if (src[code] !== undefined) continue;
    const ex  = own(extra, code) ?? [];
    const tag = !empty(ex.an ?? []) ? ' + ไฟล์ที่นำเข้า' : '';
    src[code] = [`ovst_fund_batch_ma (รอบส่งแยกกอง) + cipn_sent_ma (ส่งจาก HOSxP) - IPD${tag}`,
                 (dd1, dd2) => {
                   return hx_fund_batch_status(hip, 'IPD', dd1, dd2, fk, ex);
                 }];
  }
  /**
   * UC / อปท. - มีผล REP + STM รายเคสแล้ว ใช้แทนการอนุมานจากร่องรอยการส่ง
   * ***เดือนที่ตารางยังไม่มีแถวของกองนั้น ให้ตกกลับไปใช้แหล่งเดิม*** ไม่ใช่คืนศูนย์
   * (ต.ค. 69 ฝั่งผู้ป่วยในยังไม่มีไฟล์ REP เลย ถ้าคืนศูนย์กองนั้นจะหายไปทั้งกอง)
   */
  if (await hx_uct_ready()) {
    for (const fc of Object.keys(hx_uct_funds())) {
      const old = src[fc] ?? null;
      src[fc] = ['ผล REP + ใบแจ้งยอด STM รายเคส (uc_claim_op_ma / uc_claim_ip_ma)',
        async (dd1, dd2) => {
          const s = await hx_uct_status(fc, dd1, dd2);
          if (!empty(s)) return s;
          return old === null ? {} : (old[1])(dd1, dd2);
        }];
    }
  }

  for (const [fund, [label, fn]] of Object.entries(src)) {
    try {
      const s = await fn(d1, d2);
      /* PORT: ['label' => $label] + $s - label อยู่หน้าและชนะคีย์ซ้ำใน $s */
      if (!empty(s)) out[fund] = Object.assign({ label }, s, { label });
    } catch { /* ตารางไม่มี = ข้ามไป */ }
  }
  return out;
}

/**
 * สถานะการส่งเบิกจาก "รอบส่งแยกกอง" ของแอป fdh_claim (เมนูไฟล์ FDH แยกกอง)
 *
 *   ovst_fund_batch_ma       1 แถว = 1 รอบที่กดส่ง (fund / set_name / ช่วงวันที่ / staff / n_visit)
 *   ovst_fund_batch_item_ma  รายชื่อ vn ในรอบนั้น
 *
 * fund ที่เห็นตอนนี้คือ UCCA (UC มะเร็งรักษาทุกที่ / ช่องทาง FDH)
 * แต่ตารางออกแบบให้ใส่กองอื่นได้ -> กรองด้วย pttype.hipdata_code ของ visit เสมอ
 * ไม่ใช่เชื่อคอลัมน์ fund (หลักการเดียวกับ ovst_eclaim_sent_ma)
 *
 * ตารางนี้เก็บแค่ "ส่งไปแล้ว" ไม่มีผลตอบกลับรายเคส -> ลงช่อง "ส่งแล้วรอตรวจสอบ" ทั้งหมด
 * ยอดเงินใช้ยอดลูกหนี้สิทธิ (paidst='02') เพราะตารางไม่ได้เก็บยอดขอเบิกไว้
 */
/**
 * ***an -> กองทุน ของเดือนนั้น ใช้ชุดเดียวกับตัวหาร*** (hx_collect -> hx_ipt_pttype_sql)
 * มีไว้ให้ตัวนับ "ส่งแล้ว" ตัดสินสิทธิด้วยกติกาเดียวกับตัวหาร
 * ของเดิมตัวนับอ่าน ipt.pttype (คอลัมน์เดียว) ส่วนตัวหารอ่าน ipt_pttype (หลายแถว แถวแรกชนะ)
 * สองอันนี้ไม่ตรงกัน 244 ใบในเดือน ส.ค. 69 -> ใบที่ไม่ตรงจะนับเข้าคนละกองกัน
 * แล้วไปโผล่เป็น "ยังไม่ส่ง" ทั้งที่ส่งไปแล้ว (3 พ.ย. 2569 ไล่เจอตอน mazza ถามเรื่อง 155)
 */
/* PORT: สองคอมเมนต์ข้างบน (บรรทัด 1682-1700 ของต้นฉบับ) เป็นคำอธิบายของ
   hx_fund_batch_status / hx_ipd_fund_ans ซึ่งอยู่ใน hosxp_b.ts */
