/**
 * lib/compute.ts - คำนวณตัวเลขทุกช่องของช่วงวันที่หนึ่ง ๆ จาก HOSxP
 *
 * ใช้ร่วมกัน 2 ที่:
 *   sync.php  - พรีวิว + บันทึกลงเดือน
 *   index.php - โหมดดูสด (เลือกช่วงวันที่เอง ไม่บันทึก)
 * เขียนแยกไว้เพื่อให้ทั้งสองหน้าได้ตัวเลขจากตรรกะเดียวกันเสมอ
 *
 * (ย้ายจาก lib/compute.php - async เฉพาะ ct_import_status / ct_compute ที่ต้องรอฐาน HOSxP)
 */
import type Database from 'better-sqlite3';
import {
  CT_CALC_VERSION, ct_columns, ct_derive_wait, ct_snapshot,
} from './db.js';
import {
  hx_pttype_fund_map, hx_pttype_info, hx_collect, hx_payment, hx_status_sources,
  hx_stm_received, hx_c_open, hx_app_basis, hx_sss_ca_visits, hx_pick, hx_uct_ready,
  hx_box2, hx_uct_funds, hx_uct_case_map, hx_match_sent,
} from './hosxp.js';
import { empty, pdo_float, toFloat, toInt } from './php.js';

type Db = Database.Database;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

/* PORT: ตัวช่วยเฉพาะไฟล์นี้ - ไม่มีใน php.ts */

/** PHP trim() ตัดเฉพาะ " \t\n\r\0\x0B" (String.trim ของ JS ตัดช่องว่าง unicode ด้วย) */
function ptrim(s: string): string {
  return s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
}

/** strtolower / strtoupper ของ PHP 8 แปลงเฉพาะ A-Z */
const plower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
const pupper = (s: string): string => s.replace(/[a-z]/g, (c) => c.toUpperCase());

/**
 * PORT: ผลจาก hosxp.ts อาจเป็น Map (ตอนคีย์เป็นตัวเลขล้วนแล้วลำดับมีผล - PORTING.md ข้อ 8)
 * หรือ object ธรรมดา - อ่านได้ทั้งสองแบบ ลำดับตามที่ฝั่งนั้นคืนมา
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function ents(x: any): [string, any][] {
  if (x === null || x === undefined) return [];
  if (x instanceof Map) return [...x.entries()].map(([k, v]) => [String(k), v]);
  return Object.entries(x);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function at(x: any, k: string): any {
  if (x === null || x === undefined) return undefined;
  if (x instanceof Map) return x.get(k);
  return x[k];
}
/** isset($a[$k]) */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function isset(x: any, k: string): boolean {
  const v = at(x, k);
  return v !== undefined && v !== null;
}

/**
 * PORT: PDO ของ PHP bind ทุกค่าใน execute([...]) เป็นสตริง (PORTING.md ข้อ 10)
 * ตัวเลข -> pdo_float() ตัดเหลือ 14 หลักแบบ PHP · สตริงส่งตามเดิม (affinity ของคอลัมน์แปลงต่อเหมือนกัน)
 * better-sqlite3 รับ boolean / undefined ไม่ได้ -> '1'/'' แบบ (string)$bool และ null
 */
function pdo_param(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === 'boolean') return v ? '1' : '';
  if (typeof v === 'number') return pdo_float(v);
  return v;
}

/** max() ของ PHP กับตัวเลข */
const max = (a: number, b: number): number => (b > a ? b : a);

/** คอลัมน์สถานะที่ดึงอัตโนมัติได้ (นอกจาก cases_total / amount_hosxp) */
export function ct_status_cols(): string[] {
  return ['cases_sent', 'amount_sent', 'cases_wait', 'amount_wait',
          'cases_notyet', 'amount_notyet',
          'cases_pass', 'amount_pass', 'cases_c', 'amount_c',
          'cases_check', 'amount_check', 'cases_norep', 'amount_norep',
          'cases_norep_self', 'amount_norep_self',
          'cases_self_rc', 'amount_self_rc', 'cases_self_norc', 'amount_self_norc',
          'amount_recv', 'cases_recv', 'cases_c_open', 'amount_c_open',
          'cases_nopay', 'amount_nopay', 'cases_nowish', 'amount_nowish'];
}

/** array_fill_keys(ct_status_cols(), 0) */
function fill_status(): Row {
  const o: Row = {};
  for (const c of ct_status_cols()) o[c] = 0;
  return o;
}

/**
 * สถานะการส่งเบิกจาก "ไฟล์ที่นำเข้า" (หน้า import.php)
 *
 * ใช้กับกองทุนที่โปรแกรมส่งเบิกไม่เขียน log กลับเข้า HOSxP เลย - ตรวจแล้วว่า
 * อปท. ส่งด้วยโปรแกรม e-Claim ของ HOSxP ซึ่ง export เป็นไฟล์อย่างเดียว
 * ไม่มีตารางไหนในฐานเก็บว่าส่งอะไรไปบ้าง จึงต้องเอาไฟล์ที่ส่งแล้วมาจับคู่ย้อนกลับ
 *
 * นับได้แค่ "ส่งเบิก" -> ลงช่อง "ส่งแล้วรอตรวจสอบ" ทั้งหมด
 * เพราะไฟล์ที่ export ไม่มีผลตอบกลับจาก สปสช. ติดมาด้วย
 * ถ้าวันไหนมีไฟล์ตอบกลับ ค่อยเพิ่มเป็นอีก file_kind แล้วแยกผ่าน/ไม่ผ่านได้
 *
 * แหล่งที่ดึงจากฐานได้เอง (hx_status_sources) มาก่อนเสมอ - อันนี้เป็นตัวเสริม
 * ให้เฉพาะกองทุนที่ยังไม่มีแหล่งจริง
 */
/**
 * รายการ vn / hn ที่นำเข้ามาจากไฟล์ แยกตามกองทุน
 * ส่งเข้าไปให้ฝั่ง HOSxP รวมกับที่ดึงจากฐานได้ ในคำสั่งเดียว
 * -> ไฟล์กับฐานเป็น "คนละรอบส่ง" ของกองเดียวกันได้ ต้องนับรวมกัน ไม่ใช่เลือกอันใดอันหนึ่ง
 * คืน [fund_code => ['vn'=>[...], 'hn'=>[...]]]
 */
export function ct_import_keys(pdo: Db): Record<string, { vn: string[]; hn: string[]; an: string[] }> {
  let rows: Row[];
  try {
    rows = pdo.prepare(`SELECT b.fund_key, b.section, r.hn, r.vn, r.an
                             FROM eclaim_row r JOIN eclaim_batch b ON b.id = r.batch_id`).all() as Row[];
  } catch { return {}; }

  const out: Record<string, { vn: string[]; hn: string[]; an: string[] }> = {};
  for (const r of rows) {
    const code = String(r.fund_key ?? '') + '_' + plower(String(r.section ?? ''));
    if (out[code] === undefined) out[code] = { vn: [], hn: [], an: [] };
    if (ptrim(String(r.vn ?? '')) !== '') out[code].vn.push(ptrim(String(r.vn)));
    if (ptrim(String(r.hn ?? '')) !== '') out[code].hn.push(ptrim(String(r.hn)));
    if (ptrim(String(r.an ?? '')) !== '') out[code].an.push(ptrim(String(r.an)));
  }
  for (const v of Object.values(out)) {
    v.vn = [...new Set(v.vn)];
    v.hn = [...new Set(v.hn)];
    v.an = [...new Set(v.an)];
  }
  return out;
}

export async function ct_import_status(pdo: Db, d1: string, d2: string): Promise<Record<string, Row>> {
  let batches: Row[];
  try {
    batches = pdo.prepare('SELECT * FROM eclaim_batch ORDER BY id').all() as Row[];
  } catch { return {}; }
  if (!batches.length) return {};

  // รวมรายการของกองทุน+section เดียวกันจากทุกไฟล์เข้าด้วยกัน (ส่งหลายรอบได้)
  const bag: Record<string, { hn: string[]; vn: string[]; an: string[]; files: string[]; rows: number }> = {};
  const stKey = pdo.prepare('SELECT hn, vn, an FROM eclaim_row WHERE batch_id = ?');
  for (const b of batches) {
    const fcode = String(b.fund_key ?? '') + '_' + plower(String(b.section ?? ''));
    if (bag[fcode] === undefined) bag[fcode] = { hn: [], vn: [], an: [], files: [], rows: 0 };
    for (const r of stKey.all(toInt(b.id)) as Row[]) {
      if (ptrim(String(r.vn ?? '')) !== '') bag[fcode].vn.push(ptrim(String(r.vn)));
      if (ptrim(String(r.hn ?? '')) !== '') bag[fcode].hn.push(ptrim(String(r.hn)));
      if (ptrim(String(r.an ?? '')) !== '') bag[fcode].an.push(ptrim(String(r.an)));
    }
    bag[fcode].files.push(String(b.file_name ?? '') + ' (' + String(b.file_kind ?? '') + ', ' + String(b.imported_at ?? '') + ')');
    bag[fcode].rows += toInt(b.row_count);
  }

  const out: Record<string, Row> = {};
  for (const [fcode, v] of Object.entries(bag)) {
    const parts = fcode.split('_');
    const fundKey = parts[0];
    const sec = parts[1] ?? 'opd';
    const m = await hx_match_sent({ vn: v.vn, hn: v.hn, an: v.an },
                                  fundKey, pupper(sec), d1, d2);
    const how = !empty(v.an) ? ' [จับคู่ด้วย an ราย admission]'
              : (!empty(v.vn) ? ' [จับคู่ด้วย vn รายวิสิต]' : ' [จับคู่ด้วย hn รายคน]');
    out[fcode] = {
      label:        'นำเข้าจากไฟล์ e-Claim - ' + v.files.join(' · ') + how,
      from_import:  true,
      import_rows:  v.rows,
      matched_keys: m.matched_keys,
      cases_sent:   m.cases,  amount_sent:  m.amount,
      cases_check:  m.cases,  amount_check: m.amount,
      cases_pass:   0, amount_pass: 0,
      cases_c:      0, amount_c:    0,
      cases_wait:   0, amount_wait: 0,
      cases_all:    m.cases,
    };
  }
  return out;
}

/**
 * คำนวณทั้งชุดสำหรับช่วง $d1..$d2
 * คืน [
 *   'funds'    => [fund_code => ['cases','amount','cases_all', ...คอลัมน์สถานะ]],
 *   'stat'     => [fund_code => ตัวเลขดิบจากระบบส่งออก],
 *   'pay'      => ยอดชำระเงิน,
 *   'leftover' => สิทธิที่ยังไม่ถูกนับ,
 *   'fmap'     => ตาราง pttype -> กองทุน,
 *   'took'     => วินาทีที่ใช้,
 * ]
 */
export async function ct_compute(pdo: Db, d1: string, d2: string): Promise<Row> {
  const t0    = performance.now();
  const funds = pdo.prepare("SELECT * FROM funds ORDER BY CASE section WHEN 'OPD' THEN 1 ELSE 2 END, sort_no").all() as Row[];

  const fmap   = await hx_pttype_fund_map();
  const ptInfo = await hx_pttype_info();
  /* ใบที่ส่งผ่านไฟล์ที่นำเข้าเอง (อปท. / UC บางรอบ) ต้องนับเป็นร่องรอยการส่งด้วย
     ไม่งั้นจะถูกตัดออกจากตัวหารทั้งที่ส่งไปแล้ว */
  const impKeys = ct_import_keys(pdo);
  const fileSent: { vn: string[]; an: string[]; hn: string[] } = { vn: [], an: [], hn: [] };
  for (const k of Object.values(impKeys)) {
    for (const kk of ['vn', 'an', 'hn'] as const) {
      for (const v of (k[kk] ?? [])) if (v !== '') fileSent[kk].push(v);
    }
  }
  const src    = await hx_collect(d1, d2, fileSent);
  const pay    = await hx_payment(d1, d2);
  // ส่งรายการจากไฟล์ที่นำเข้าเข้าไปรวมในคำสั่งเดียวกับที่ดึงจากฐาน
  // (ไฟล์กับฐานเป็นคนละรอบส่งของกองเดียวกันได้ ต้องนับรวม ไม่ใช่เลือกอันใดอันหนึ่ง)
  /* PORT: PHP คัดลอก array ตอนรับค่า แก้ $stat ไม่กระทบแคชฝั่ง hosxp - JS อ้างวัตถุเดียวกัน
     จึง structuredClone ก่อนแก้ */
  const stat: Record<string, Row> = {};
  for (const [k, v] of ents(await hx_status_sources(d1, d2, impKeys))) stat[k] = structuredClone(v);
  /**
   * ยอดเงินที่ได้รับจริงตามใบแจ้งยอด (สกส. / ประกันสังคม)
   * ***กองที่ไม่มีใบแจ้งยอดจะไม่มีคีย์*** ปล่อยให้เป็น 0 ไป แต่หน้าจอต้องแยกให้ออก
   * ระหว่าง "ไม่มีข้อมูลใบแจ้งยอด" กับ "ได้รับ 0 บาท" - คนละความหมายกัน
   */
  const recv = await hx_stm_received(d1, d2);
  for (const [fcode, v] of ents(recv)) {
    /* ***กองที่อ่านตารางผล REP/STM รายเคสแล้ว ห้ามทับ*** ตัวนั้นนับเฉพาะสิทธิของกองนั้น
       ส่วน ct_fdh_received นับทุกใบในไฟล์ STM ไม่แยกสิทธิ ทับแล้วจะเกินกองไป */
    if (!empty(stat[fcode]?.uct)) continue;
    // กองที่ยังไม่มีแหล่งสถานะเลย ต้องตั้งช่องให้ครบก่อน ไม่งั้นลูปข้างล่างอ่านคีย์ที่ไม่มี
    if (!isset(stat, fcode)) stat[fcode] = fill_status();
    stat[fcode].amount_recv = v.amount;
    stat[fcode].cases_recv  = v.cases;
  }
  /**
   * ติด C ที่ยังค้างต้องแก้จริง (ยอดสะสมอยู่ใน cases_c/amount_c ซึ่งไม่ลดลงเมื่อแก้แล้ว)
   * แก้ไปแล้ว = สะสม - ค้าง ให้หน้าจอคิดเอง จะได้ไม่ต้องเก็บซ้ำซ้อน
   */
  /**
   * ***ข้าราชการ OPD / ประกันสังคม OPD ใช้ตัวเลขของแอปส่งออกเป็นหลัก***
   * ทับทีหลังสุด เพราะเป็นระบบเจ้าของเรื่อง และตรวจแล้วสอดคล้องกับใบแจ้งยอด
   * ของเดิมอ่าน ovst_sks_sent_ma ได้ยอดต่ำกว่าเงินที่รับคืนจริง (ดู hx_app_basis)
   */
  for (const [fcode, v] of ents(await hx_c_open(d1, d2))) {
    if (!isset(stat, fcode)) stat[fcode] = fill_status();
    stat[fcode].cases_c_open  = v.cases;
    stat[fcode].amount_c_open = v.amount;
  }
  // กองที่ไม่มีแหล่งในฐานเลย -> ใช้ไฟล์ล้วน
  for (const [fcode, s] of Object.entries(await ct_import_status(pdo, d1, d2))) {
    if (!isset(stat, fcode)) stat[fcode] = s;
  }

  const calc: Record<string, Row> = {};
  for (const f of funds) calc[f.code] = { cases: 0, amount: 0.0, cases_all: 0 };
  const leftover: Record<string, Row[]> = { OPD: [], IPD: [] };


  for (const [section, byPt] of ents(src)) {
    for (const [pt, v] of ents(byPt)) {
      const fk: string = at(at(fmap, section), pt) ?? '';
      if (fk === '') {
        if (v.cases_all > 0) {
          const info = at(ptInfo, pt) ?? { name: '', sent_opd: '', sent_ipd: '' };
          (leftover[section] ??= []).push({
            pttype: pt,
            name:   info.name,
            sent:   section === 'OPD' ? info.sent_opd : info.sent_ipd,
            cases:  v.cases_all,
            amount: v.amount_all,
          });
        }
        continue;
      }
      const fcode = fk + '_' + plower(section);
      if (!isset(calc, fcode)) continue;
      const pick = hx_pick(v, fk, fcode);
      calc[fcode].cases     = toFloat(calc[fcode].cases) + toFloat(pick.cases);
      calc[fcode].amount    = toFloat(calc[fcode].amount) + toFloat(pick.amount);
      calc[fcode].cases_all = toFloat(calc[fcode].cases_all) + toFloat(v.cases_all);
      calc[fcode].nopay_cases  = toFloat(calc[fcode].nopay_cases ?? 0) + toFloat(pick.nopay_cases ?? 0);
      calc[fcode].nopay_amount = toFloat(calc[fcode].nopay_amount ?? 0) + toFloat(pick.nopay_amount ?? 0);
    }
  }

  /**
   * ***กองที่มีแอปส่งออกของตัวเอง ตัวหาร = คิวของแอป*** ไม่ใช่จำนวน visit ที่เรานับเอง
   * (mazza 1 พ.ย. 2569 "ตัดออกครับ ที่อยากให้เห็นคือเน้นที่ต้องส่ง ส่งแล้ว")
   *
   * ETL ของแอปคัดตามเกณฑ์ สกส./ประกันสังคม อยู่แล้ว เคสที่ไม่เข้าคิวคือแอปตัดสินว่าเบิกไม่ได้
   * เอามานับเป็นตัวหารจะกลายเป็น "ค้าง" ตลอดกาลทั้งที่ทำอะไรไม่ได้
   * พอใช้คิวเป็นตัวหาร "ยังไม่ส่ง" จะเหลือเฉพาะ "เตรียมแล้วยังไม่ยิง" ซึ่งสั่งงานได้ทันที
   * ส่วนต่างที่ตัดออกเก็บไว้ที่ cases_nopay เหมือนเดิม ไม่หายไปเฉย ๆ
   *
   * ***ต้องอยู่หลัง $calc ถูกเติมครบแล้วเท่านั้น*** 1 พ.ย. 2569 วางไว้ก่อน $calc = []
   * -> isset($calc[$fcode]) เป็น false ทุกกอง -> continue -> บล็อกนี้ไม่เคยทำงานเลย
   * ไม่มี warning ให้เห็น เพราะมี isset() กันไว้ เจอตอน ประกันสังคม ก.ย. ยังไม่ส่ง
   * โชว์ 2,093 ใบ ทั้งที่คิวค้างจริง 313 ใบ (ตัวหารยังเป็นจำนวน visit ที่เรานับเอง)
   */
  for (const [fcode, v] of ents(await hx_app_basis(d1, d2))) {
    if (!isset(stat, fcode)) stat[fcode] = fill_status();
    for (const [k, val] of ents(v)) {
      if (k === 'cases_queue' || k === 'amount_queue') continue;
      stat[fcode][k] = val;
    }
    if (!isset(calc, fcode)) continue;
    /**
     * ***CA ของ ปกส. ต้องหายไปทั้งก้อน ไม่ใช่ย้ายไปกองใน "ไม่ต้องเบิก"***
     * CA เบิกจริงแต่คนละช่องทาง (แอป SSOP แยกหน้า "เตรียมข้อมูล CA")
     * ฝั่งคิวตัด CA ออกแล้วที่ hx_sss_ca_exclude() ถ้าตัวหารไม่ตัดด้วย
     * ส่วนต่างจะไหลไป cases_nopay แล้วติดป้ายผิดว่า "ไม่ต้องเบิก"
     * (mazza 1 พ.ย. 2569 "เราไม่เอามานับ")
     */
    if (fcode === 'sss_opd') {
      const ca = await hx_sss_ca_visits(d1, d2);
      calc[fcode].cases  = max(0, toFloat(calc[fcode].cases)  - toFloat(ca.cases));
      calc[fcode].amount = max(0, toFloat(calc[fcode].amount) - toFloat(ca.amount));
    }
    const cutC = max(0, toFloat(calc[fcode].cases)  - toFloat(at(v, 'cases_queue')));
    const cutA = max(0, toFloat(calc[fcode].amount) - toFloat(at(v, 'amount_queue')));
    calc[fcode].cases        = toFloat(at(v, 'cases_queue'));
    calc[fcode].amount       = toFloat(at(v, 'amount_queue'));
    calc[fcode].nopay_cases  = toFloat(calc[fcode].nopay_cases  ?? 0) + cutC;
    calc[fcode].nopay_amount = toFloat(calc[fcode].nopay_amount ?? 0) + cutA;
    stat[fcode].cases_nopay  = calc[fcode].nopay_cases;
    stat[fcode].amount_nopay = calc[fcode].nopay_amount;
  }


  /**
   * สถานะที่ใช้จริงมี 6 อย่าง (mazza ยืนยัน 24 ส.ค.):
   *   เคสทั้งหมด / ส่งเบิก / ผ่าน / ไม่ผ่าน / ส่งแล้วรอตรวจสอบ / รอส่ง
   *
   * "รอส่ง" = ทุกอย่างที่ยังไม่ได้ส่ง = เคสทั้งหมด - ส่งเบิก
   *   -> รวมทั้งที่ ETL ดึงเข้าระบบส่งออกแล้วรอกดส่ง และที่ยังไม่ได้ดึงเข้าไปเลย
   *   -> แถวจึงบวกลงตัวเสมอ (ส่งเบิก + รอส่ง = เคสทั้งหมด)
   *
   * ตัวเลขที่แอปส่งออก (SSOP/CSOP) โชว์คือเฉพาะก้อนแรก จึงน้อยกว่าของที่นี่
   * เก็บส่วนต่างไว้ใน wait_in_system / wait_not_in_system ให้หน้า sync แสดงตอนกระทบยอด
   */
  /**
   * ยอด UC 2 ที่หักออกจากตัวหาร เก็บไว้เขียนกำกับใต้หน้าจอ ไม่ให้หายไปเฉย ๆ
   * ***ต้องอยู่หลัง $calc ถูกเติมครบแล้วเท่านั้น*** (1 พ.ย. 2569 เคยวางไว้ก่อนหน้า
   * ตอน $calc ยังไม่มี -> Undefined variable + foreach null ตอนรันบนเครื่อง 103)
   */
  for (const [fcode, c] of Object.entries(calc)) {
    if (empty(c.nopay_cases) && empty(c.nopay_amount)) continue;
    if (!isset(stat, fcode)) stat[fcode] = fill_status();
    stat[fcode].cases_nopay  = c.nopay_cases;
    stat[fcode].amount_nopay = c.nopay_amount;
  }

  /**
   * ===== กล่องที่ 2 "ยอดส่งเบิก" ของ UC / อปท. (mazza 3 พ.ย. 2569) =====
   *
   * นิยาม: visit/admission ที่สิทธิเข้ากองนั้น + มีค่าใช้จ่ายเป็นลูกหนี้
   *        + ยืนยันได้จากตารางการส่งออกจริง (ดู hx_box2 ใน lib/hosxp.php)
   * นับเป็น visit และใช้ยอดลูกหนี้เป็นเงิน ทั้งสองอย่างเป็นฐานเดียวกับ "ยอดใน HOSxP"
   *
   * ***ใช้กับ UC และ อปท. เท่านั้น*** ข้าราชการกับประกันสังคมยังยึด "คิวของแอปส่งออก"
   * เหมือนเดิม (mazza 3 พ.ย. 2569 เลือกไว้ตอนตรวจตัวเลข) ถ้าเปลี่ยนมานับ visit
   * "ยังไม่ส่ง" ของ ปกส. OPD จะพุ่งจาก 185 เป็น 2,310 ใบ ซึ่งเป็นคนละคำถามกับที่เขาถาม
   *
   * ตัวหาร (กล่อง 1) = กล่อง 2 + กล่อง 7 (UC เหมาจ่ายรายหัว) + ที่ยังไม่ส่ง
   * ส่วนที่ตัดออกไม่ให้ตาม (ไม่มีลูกหนี้ / ไม่ต้องเบิก) ไปอยู่ cases_nopay เหมือนเดิม
   *
   * ***ต้องอยู่ก่อนบล็อกคิด cases_wait ข้างล่าง*** ไม่งั้น "ยังไม่ส่ง" ยังเป็นเลขเก่า
   */
  const notsent: Record<string, unknown[]> = {};  /* [fund_code => [[key_no, pttype, amount], ...]] */
  /**
   * ***กล่อง 2 / กล่อง 7 ต้องคิดเสมอ ห้ามผูกกับการมีตารางผล REP*** (mazza 15 ธ.ค. 2569
   * "แก้ให้ถูกสิครับ รพ.อื่นจะได้ใช้ได้")
   *
   * ***อาการเดิม*** ทั้งบล็อกนี้ถูกครอบด้วย if (hx_uct_ready()) ซึ่งเป็นจริงก็ต่อเมื่อ
   * มีตาราง uc_claim_op_ma + uc_claim_ip_ma (เกิดจากการนำเข้าไฟล์ REP/STM ของ สปสช.)
   * ***รพ. ที่ยังไม่เคยนำเข้า REP จึงไม่ได้เรียก hx_box2() เลยทั้งก้อน*** ผลคือ
   *   - บรรทัด "UC เหมาจ่าย" (cases_norep) ว่างตลอด
   *   - บรรทัด "ไม่ประสงค์เบิก" (cases_nowish) ว่างตลอด
   *   - หน้าตามรอย ($notsent) ไม่มีข้อมูล
   *   - ***รหัส รพ. ไม่เคยถูกอ่าน*** เพราะ hx_hospcode() ถูกเรียกจาก hx_rep_gate()
   *     ซึ่งถูกเรียกจาก hx_box2() ที่เดียว -> คำอธิบายบนจอขึ้น "รหัส รพ. ของเราเอง"
   * พุทธบาท 15 ธ.ค. 2569 เจอครบทั้งสี่อาการ ไล่จนเจอว่าเป็นเงื่อนไขเดียวนี้
   *
   * ตารางผล REP จำเป็นแค่กับ ***ช่องสถานะ*** (ได้รับเงิน / ผ่าน / ติด C / รอตอบ)
   * ไม่ได้จำเป็นกับการนับใบเข้าบรรทัด จึงย้ายด่านไปไว้เฉพาะตรงนั้น ($uctOk ข้างล่าง)
   *
   * ***หาดใหญ่ไม่ขยับสักหลัก*** ที่นั่น hx_uct_ready() เป็น true อยู่แล้ว
   * เส้นทางการทำงานหลังแก้จึงเหมือนเดิมทุกบรรทัด
   */
  const uctOk = await hx_uct_ready();
  const box2  = await hx_box2(d1, d2, fileSent);
  {   /* คงวงเล็บก้อนนี้ไว้เฉย ๆ เพื่อไม่ต้องย่อหน้าใหม่ทั้งร้อยบรรทัด - ตรวจ diff ได้ง่าย
         ของเดิมคือ if (hx_uct_ready()) { ... } ดูเหตุผลที่ย้ายด่านในคอมเมนต์ข้างบน */
    /* ***เก็บทุกกอง ไม่ใช่เฉพาะ UC/อปท.*** หน้าตามรอยต้องใช้ครบทุกกอง */
    for (const [fcode, b] of ents(box2))
      if (!empty(b.ns)) notsent[fcode] = b.ns;
    for (const [fcode] of ents(hx_uct_funds())) {
      if (!isset(calc, fcode) || !isset(box2, fcode)) continue;
      const b = at(box2, fcode);
      if (!isset(stat, fcode)) stat[fcode] = fill_status();
      stat[fcode].cases_sent   = b.cases_sent;
      stat[fcode].amount_sent  = b.amount_sent;
      stat[fcode].cases_nopay  = b.cases_nopay;
      stat[fcode].amount_nopay = b.amount_nopay;
      /**
       * ***กล่อง 7 "UC เหมาจ่ายรายหัว" อยู่นอกกล่องส่งเบิก*** (mazza 3 พ.ย. 2569
       * "นับทั้งหมดครับ ผมจะเอายอดที่เป็นชำระเงินเองออกมาในกล่องนี้ด้วยครับ")
       *
       * ใบพวกนี้ไม่ได้เบิกรายครั้ง เงินมาเป็นงบเหมาจ่ายรายหัวล่วงหน้าแล้ว
       * จึงไม่นับเป็น "ส่งเบิก" แต่ต้องอยู่ในตัวหาร เพราะเป็นคนไข้ที่มารับบริการจริง
       *   ยอดผู้รับบริการรวม = ยอดส่งเบิก + กล่องนี้ + ที่ยังไม่ส่ง
       *
       * เงินในกล่องแยกสองบรรทัด ลูกหนี้ (paidst 02) กับชำระเงินเอง (paidst 01/03)
       * ***ใบเดียวอยู่ได้ทั้งสองบรรทัด*** จึงเก็บจำนวนใบของชำระเงินเองแยกไว้ด้วย
       * ส่วนยอดใน HOSxP ใช้ยอดลูกหนี้เหมือนทุกกล่อง จะได้ไม่ปนฐาน
       */
      /**
       * ***ไม่ประสงค์เบิกอยู่นอกตัวหาร*** (mazza 3 พ.ย. 2569
       *  "กลุ่มนี้ไม่เอามาสิครับ เพราะเราไม่เบิกอยู่แล้วครับ")
       * มีลูกหนี้จริงแต่คีย์ไว้ว่าไม่เบิก (request_funds = 'N') ไม่ใช่งานที่ต้องตาม
       * เอาเข้าตัวหารแล้วจะดูเหมือนเราค้างส่งเบิก ทั้งที่ตัดสินใจไม่เบิกไปแล้ว
       * ยังเก็บเลขไว้เขียนเป็นหมายเหตุใต้กล่อง จะได้เห็นถ้าวันหนึ่งโตผิดปกติ
       */
      stat[fcode].cases_nowish  = toInt(b.cases_nowish ?? 0);
      stat[fcode].amount_nowish = toFloat(b.amount_nowish ?? 0);
      const cap = toInt(b.cases_cap ?? 0);
      stat[fcode].cases_norep       = cap;
      stat[fcode].amount_norep      = toFloat(b.amount_cap_debt ?? 0);
      stat[fcode].cases_norep_self  = toInt(b.cases_cap_own ?? 0);
      stat[fcode].amount_norep_self = toFloat(b.amount_cap_own ?? 0);
      calc[fcode].cases        = toFloat(b.cases_sent)  + toFloat(b.cases_notsent) + cap;
      calc[fcode].amount       = toFloat(b.amount_sent) + toFloat(b.amount_notsent)
                               + toFloat(b.amount_cap_debt ?? 0);
      calc[fcode].nopay_cases  = b.cases_nopay;
      calc[fcode].nopay_amount = b.amount_nopay;

      /**
       * ***ด่านตารางผล REP อยู่ตรงนี้ที่เดียว*** (mazza 15 ธ.ค. 2569)
       * ยังไม่เคยนำเข้า REP/STM ก็ข้ามไป ***ปล่อยให้ช่องสถานะเป็นค่าจากแหล่งเดิม***
       * (hx_status_sources ที่คิดไว้ก่อนหน้า) ห้ามปล่อยให้โค้ดข้างล่างทับเป็น 0
       * เพราะ hx_uct_case_map() คืน [] ตอนไม่พร้อม ซึ่งจะกลายเป็น "รอตอบ" ทั้งกอง
       */
      if (!uctOk) continue;

      /**
       * ***กล่อง 3-6 ต้องอยู่ในกล่อง 2 เท่านั้น*** ใบที่ไม่ได้ส่งจะมีผลตอบกลับไม่ได้
       * จึงไล่สถานะ "ทีละใบในชุดของกล่อง 2" แทนการนับจากตารางผล REP ทั้งก้อน
       * (3 พ.ย. 2569 ถ้านับทั้งก้อน ส.ค. เกินกล่อง 2 อยู่ UC OPD 715 · UC IPD 170 ราย
       *  เพราะตารางผล REP มีใบที่ไม่มีลูกหนี้ หรือสิทธิถูกจัดไปกองอื่นปนอยู่)
       *
       * ใบที่อยู่ในกล่อง 2 แต่ยังไม่มีแถวในตารางผล REP = ส่งแล้วปลายทางยังไม่ตอบ
       * ตกไปช่อง "รอตอบ REP" ซึ่งถูกต้องตามความหมาย
       *
       * เงินของแต่ละช่องยังใช้ฐานตามความหมายเดิม (ได้รับ = ที่โอนมาจริง ·
       * ผ่าน = ยอดอนุมัติ · ติด C = ยอดเรียกเก็บ) ***ยกเว้น "รอตอบ REP"***
       * ที่ใช้ยอดลูกหนี้ให้ตรงกับฐานของกล่อง 2 เพราะยังไม่มีตัวเลขจากปลายทาง
       */
      /**
       * ***ด่าน hospmain/FS ไม่อยู่ในลูปนี้แล้ว*** (3 พ.ย. 2569)
       * ก้อนเหมาจ่ายรายหัวถูกคัดออกไปเป็นกล่องของตัวเองที่ hx_box2 ก่อนถึงกล่อง 2
       * ชุด keys ที่ไล่ตรงนี้จึงเหลือแต่ใบที่ "มีสิทธิ์ได้ REP" อยู่แล้วทุกใบ
       * ที่ไม่มีผลตอบกลับ = รออยู่ที่ สปสช. จริง ๆ ไม่ต้องแยกออกอีก
       */
      const cm = await hx_uct_case_map(fcode);
      const z: Record<string, number> = { recv: 0, pass: 0, cc: 0, check: 0 };
      const a: Record<string, number> = { ...z };
      for (const [key, debt] of ents(b.keys)) {
        const r = at(cm, key) ?? null;
        const st2 = r === null ? '' : r.st;
        let g: string; let amt: number;
        if (st2 === 'paid')                          { g = 'recv';  amt = r.paid; }
        else if (st2 === 'pass' || st2 === 'part')   { g = 'pass';  amt = r.appr; }
        else if (st2 === 'cc')                       { g = 'cc';    amt = r.charge; }
        else                                         { g = 'check'; amt = toFloat(debt); }
        z[g]++;
        a[g] += toFloat(amt);
      }
      stat[fcode].cases_recv    = z.recv;
      stat[fcode].amount_recv   = a.recv;
      /* ช่อง "ผ่าน" ของแอปเป็นยอดสะสม หน้าจอหัก "ได้รับเงิน" ออกเอง */
      stat[fcode].cases_pass    = z.recv + z.pass;
      stat[fcode].amount_pass   = a.recv + a.pass;
      stat[fcode].cases_c       = z.cc;
      stat[fcode].amount_c      = a.cc;
      stat[fcode].cases_c_open  = z.cc;
      stat[fcode].amount_c_open = a.cc;
      stat[fcode].cases_check   = z.check;
      stat[fcode].amount_check  = a.check;
    }

    /**
     * ***เงินส่วนที่คนไข้จ่ายเอง - ทุกกอง ไม่ใช่เฉพาะ UC***
     * (mazza 3 พ.ย. 2569 กล่องที่ 1 บรรทัด "รับชำระเงินจากส่วนต่างมาแล้ว")
     *
     * ยอด paidst 01 (ชำระเองเบิกได้) + 03 (ชำระเองเบิกไม่ได้) ของใบที่อยู่ในตัวหาร
     * แยกว่า visit/admission นั้นมีใบเสร็จ rcpt_print สถานะ OK แล้วหรือยัง
     * ***ไม่ใช่ส่วนหนึ่งของยอดลูกหนี้*** เป็นเงินคนละก้อน บวกเข้ายอดใน HOSxP ไม่ได้
     */
    for (const [fcode, b] of ents(box2)) {
      if (!isset(stat, fcode)) continue;
      stat[fcode].cases_self_rc    = toInt(b.cases_self_rc ?? 0);
      stat[fcode].amount_self_rc   = toFloat(b.amount_self_rc ?? 0);
      stat[fcode].cases_self_norc  = toInt(b.cases_self_norc ?? 0);
      stat[fcode].amount_self_norc = toFloat(b.amount_self_norc ?? 0);
    }
  }

  for (const [fcode, s] of Object.entries(stat)) {
    if (!isset(calc, fcode)) continue;
    /* PORT: คีย์ที่ไม่มี PHP อ่านได้ null (+ warning) แล้วลบเป็น 0 - JS ได้ undefined -> NaN
       จึงใช้ ?? null / toFloat() ให้ได้ค่าเดียวกับ PHP */
    s.wait_in_system     = s.cases_wait ?? null;
    s.wait_in_system_amt = s.amount_wait ?? null;
    s.cases_wait   = max(0, toFloat(calc[fcode].cases)  - toFloat(s.cases_sent));
    s.amount_wait  = max(0, toFloat(calc[fcode].amount) - toFloat(s.amount_sent));
    s.cases_notyet  = max(0, s.cases_wait  - toFloat(s.wait_in_system));
    s.amount_notyet = max(0, s.amount_wait - toFloat(s.wait_in_system_amt));
    for (const c of ct_status_cols()) calc[fcode][c] = s[c] ?? 0;
  }

  /**
   * ตาข่ายกันพลาด - ส่งเบิกต้องไม่เกินเคสทั้งหมดเด็ดขาด ไม่งั้น %% เกิน 100 บนหน้าจอ
   * เกิดได้เมื่อแหล่งที่บอกว่า "ส่งแล้ว" กับแหล่งที่นับ "เคสทั้งหมด" ผูกกันคนละคีย์
   * (1 พ.ย. 2569 อปท. OPD พ.ย. ส่งเบิก 6 แต่เคสทั้งหมด 0 เพราะไฟล์นำเข้าจับด้วย HN)
   * ถ้าเจอ ให้ยกตัวหารขึ้นเท่าตัวตั้ง แล้วลดยอดที่ตัดออกลงตามกัน
   */
  for (const [fcode, cc] of Object.entries(calc)) {
    const sent = toFloat(stat[fcode]?.cases_sent ?? 0);
    if (sent > toFloat(cc.cases)) {
      const diff = sent - toFloat(cc.cases);
      cc.cases = sent;
      cc.nopay_cases = max(0, toFloat(cc.nopay_cases ?? 0) - diff);
      if (isset(stat, fcode)) stat[fcode].cases_nopay = cc.nopay_cases;
    }
    const sa = toFloat(stat[fcode]?.amount_sent ?? 0);
    if (sa > toFloat(cc.amount)) {
      const da = sa - toFloat(cc.amount);
      cc.amount = sa;
      cc.nopay_amount = max(0, toFloat(cc.nopay_amount ?? 0) - da);
      if (isset(stat, fcode)) stat[fcode].amount_nopay = cc.nopay_amount;
    }
  }

  for (const L of Object.values(leftover)) {
    /* usort ของ PHP 8 เรียงแบบ stable เหมือน Array.sort */
    L.sort((x, y) => { const p = toFloat(y.amount), q = toFloat(x.amount); return p < q ? -1 : (p > q ? 1 : 0); });
  }

  return { funds: calc, stat, pay, notsent,
           leftover, fmap, took: (performance.now() - t0) / 1000 };
}

/**
 * บันทึกผลลง claim_data + month_summary ของเดือนนั้น
 * เขียนทับเฉพาะช่องที่ดึงอัตโนมัติได้ ช่องที่คีย์มือไม่แตะ
 * ใช้ร่วมกันระหว่างปุ่ม "ยืนยัน" ในหน้า sync.php กับตัวดึงอัตโนมัติ cron_sync.php
 * คืนจำนวนกองทุนที่เขียน
 */
export function ct_apply(pdo: Db, month: Row, res: Row, qFrom: string, qTo: string, note = ''): number {
  const funds = pdo.prepare("SELECT * FROM funds ORDER BY CASE section WHEN 'OPD' THEN 1 ELSE 2 END, sort_no").all() as Row[];
  /* PORT: ทุกค่าที่ bind ผ่าน pdo_param() -> float ผ่าน pdo_float() (PORTING.md ข้อ 10) */
  const P = (...a: unknown[]) => a.map(pdo_param);

  /* ***ประทับเวอร์ชันโค้ดลงไปด้วย*** ดู ct_month_calc_version() ใน lib/db.php
     เดือนไหนยังเป็นเวอร์ชันเก่า = นิยามคนละชุดกับที่จอกำลังวาด ต้องดึงใหม่ */
  const upBase = pdo.prepare(`
        INSERT INTO claim_data (month_id, fund_id, cases_total, amount_hosxp, calc_version, updated_at)
        VALUES (?, ?, ?, ?, ?, datetime('now','localtime'))
        ON CONFLICT(month_id, fund_id) DO UPDATE SET
            cases_total  = excluded.cases_total,
            amount_hosxp = excluded.amount_hosxp,
            calc_version = excluded.calc_version,
            updated_at   = excluded.updated_at`);

  const cols = ct_status_cols();
  const set: string[] = [];
  for (const c of cols) set.push(`${c} = ?`);
  const upStat = pdo.prepare('UPDATE claim_data SET ' + set.join(', ')
                          + ", updated_at = datetime('now','localtime') WHERE month_id = ? AND fund_id = ?");

  /* PORT: beginTransaction/commit -> db.transaction() ซึ่ง rollback ให้เองถ้าโยน error
     (PHP ปล่อย transaction ค้างจนจบคำขอแล้ว PDO ปิดเอง - Node อยู่ทั้งโปรเซส ปล่อยค้างไม่ได้) */
  const n = pdo.transaction((): number => {

    /**
     * ***รายการใบที่ยังไม่ส่งเบิกของเดือนนี้*** ลบเฉพาะเดือนที่กำลังดึงแล้วใส่ใหม่
     * (ล้างเฉพาะของเดือนนี้ ไม่แตะเดือนอื่น) ถ้ารอบนี้ไม่มีรายการมาก็ไม่ลบของเดิมทิ้ง
     */
    if (!empty(res.notsent)) {
      pdo.prepare('DELETE FROM notsent_case WHERE month_id = ?').run(P(toInt(month.id)));
      const insNs = pdo.prepare(`INSERT INTO notsent_case (month_id, fund_code, pttype, key_no, amount, grp)
                                 VALUES (?, ?, ?, ?, ?, ?)`);
      for (const [fcode, rows] of ents(res.notsent))
        for (const x of rows as unknown[][])
          insNs.run(P(toInt(month.id), fcode, String(x[1] ?? ''),
                      String(x[0] ?? ''), toFloat(x[2] ?? 0), String(x[3] ?? '')));
    }

    let n = 0;
    for (const f of funds) {
      const v = at(res.funds, f.code) ?? null;
      if (v === null) continue;
      upBase.run(P(toInt(month.id), toInt(f.id), v.cases, v.amount, CT_CALC_VERSION));
      n++;
      if (isset(res.stat, f.code)) {
        const p: unknown[] = [];
        for (const c of cols) p.push(at(res.stat, f.code)[c] ?? 0);
        p.push(toInt(month.id));
        p.push(toInt(f.id));
        upStat.run(P(...p));
      }
    }

    if (!empty(res.pay)) {
      const got = pdo.prepare('SELECT total_revenue FROM month_summary WHERE month_id = ?').pluck().get(P(toInt(month.id)));
      const rev = toFloat(empty(got) ? 0 : got);
      pdo.prepare(`INSERT INTO month_summary
                         (month_id, cash_received, cash_pending, cash_pending_opd, cash_pending_ipd, total_revenue, updated_at)
                       VALUES (?,?,?,?,?,?, datetime('now','localtime'))
                       ON CONFLICT(month_id) DO UPDATE SET
                         cash_received    = excluded.cash_received,
                         cash_pending     = excluded.cash_pending,
                         cash_pending_opd = excluded.cash_pending_opd,
                         cash_pending_ipd = excluded.cash_pending_ipd,
                         updated_at       = excluded.updated_at`)
        .run(P(toInt(month.id), res.pay.received, res.pay.pending,
               res.pay.pending_opd, res.pay.pending_ipd, rev));
    }

    pdo.prepare("INSERT INTO sync_log (month_code, ran_at, detail) VALUES (?, datetime('now','localtime'), ?)")
      .run(P(month.code, ptrim(`อัปเดต ${n} กองทุน + ยอดชำระเงิน - ช่วง ${qFrom} ถึง ${qTo} ${note}`)));
    return n;
  })();

  // เก็บภาพนิ่งไว้เทียบ "ที่อายุเท่ากัน" ภายหลัง - ต้องอยู่นอก transaction
  // เพราะ ct_snapshot อ่าน claim_data ที่เพิ่งเขียนไป
  ct_snapshot(pdo, month);
  return n;
}

/** หาเดือนที่ครอบวันที่ที่ระบุ ถ้าไม่เจอ เอาเดือนล่าสุดที่เริ่มแล้ว */
export function ct_month_for(pdo: Db, date: string): Row | null {
  let st = pdo.prepare('SELECT * FROM months WHERE date_from <= ? AND date_to >= ? ORDER BY sort_key DESC LIMIT 1');
  const m = st.get(date, date) as Row | undefined;
  if (m) return m;
  st = pdo.prepare("SELECT * FROM months WHERE date_from <> '' AND date_from <= ? ORDER BY sort_key DESC LIMIT 1");
  return (st.get(date) as Row | undefined) ?? null;
}

/**
 * แปลงผลจาก ct_compute ให้อยู่ในรูปเดียวกับ ct_month_rows()
 * เพื่อให้หน้า index.php วาดตารางเดิมได้โดยไม่ต้องแก้อะไร
 */
export function ct_rows_from_compute(pdo: Db, res: Row): Row[] {
  const funds = pdo.prepare("SELECT * FROM funds ORDER BY CASE section WHEN 'OPD' THEN 1 ELSE 2 END, sort_no").all() as Row[];
  const keys  = ct_columns().map((c) => c[0]);
  const out: Row[] = [];
  for (const f of funds) {
    const v   = at(res.funds, f.code) ?? {};
    const row: Row = { fund: f };
    for (const k of keys) row[k] = 0.0;
    row.cases_total  = toFloat(v.cases ?? 0);
    row.amount_hosxp = toFloat(v.amount ?? 0);
    for (const c of ct_status_cols()) if (v[c] !== undefined && v[c] !== null) row[c] = toFloat(v[c]);
    ct_derive_wait(row);   // ให้ ส่งเบิก + รอส่ง = เคสทั้งหมด เหมือนกับโหมดอ่านจากฐาน
    out.push(row);
  }
  return out;
}
