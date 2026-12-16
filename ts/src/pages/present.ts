/**
 * present.php - สไลด์นำเสนอผู้บริหาร "กองทุนละหน้า"
 *
 * ทำไมแยกจาก index.php / compare.php: สองหน้านั้นเป็นหน้าทำงาน มีตัวกรอง ปุ่มดึงข้อมูล
 * และตารางเต็มทุกช่อง เอาขึ้นจอโปรเจกเตอร์แล้วอ่านไม่ทัน
 *
 * ***หน้านี้ต้องดูแวบเดียวรู้เรื่อง*** (mazza 1 พ.ย. 2569 "ตัวเลขมันลายตา")
 * รอบแรกใส่การ์ด 5 ใบ + กราฟ 4 ชุด + ตารางเต็มไว้ทุกสไลด์ = 40 กว่าตัวเลขต่อหน้า
 * รอบนี้ตัดเหลือ "เลขใหญ่ตัวเดียวที่ต้องจำ + เลขประกอบ 3 ตัว + แท่ง 3 เดือน 1 ชุด"
 * ของที่ตัดออกไม่ได้หายไปไหน อยู่ที่ index.php กับ compare.php ครบอยู่แล้ว
 * ***อยากเพิ่มอะไรให้ไปเพิ่มหน้านั้น ไม่ใช่ยัดกลับเข้ามาที่นี่***
 * ดู [[feedback-dashboard-keep-it-simple]]
 *
 * ***ตัวเลขทั้งหมดอ่านจาก SQLite ที่ sync ไว้ ไม่ยิง HOSxP เลย***
 * เปิดกลางที่ประชุมต้องขึ้นทันที ไม่ใช่รอ 137 วินาทีแล้วค้างทั้งห้อง
 *
 * ***ตัวชี้วัดหลักคือ "อัตราผ่าน จากเคสที่รู้ผลแล้ว" = ผ่าน / (ผ่าน + ติด C)***
 * ไม่ใช่ ผ่าน / ส่งเบิก แบบ compare.php เพราะฐาน "ส่งเบิก" รวมเคสที่ปลายทางยังไม่ตอบกลับ
 * เดือนที่กองรอผลเยอะจึงถูกกดให้ดูแย่เอง - 31 ต.ค. 2569 วัดได้ว่าฐานเดิมทำให้ ต.ค. ได้
 * 87.3% ส่วน ก.ย. ได้ 55.7% ต่างกัน 31.6 จุด ทั้งที่ ก.ย. แค่ยังไม่มีไฟล์ตอบกลับ UC
 *
 * พิมพ์ออกมาได้ PDF หน้าละกองทุนเลย (ทุกสไลด์อยู่ใน DOM ตลอด ซ่อนด้วย CSS เท่านั้น)
 *
 * PORT: ฟังก์ชันวาดกล่องอยู่ที่ present/fns.ts, คำอธิบายปุ่ม i อยู่ที่ present/defs.ts,
 *       ก้อน CSS/JS นิ่งคัดลอกด้วยสคริปต์ไว้ที่ present/css.ts กับ present/static.ts
 */
import net from 'node:net';
import type { Page } from '../web/page.js';
import { auth_display_name, auth_user } from '../lib/auth.js';
import {
  CT_CALC_VERSION, CT_VERSION, ct_asset, ct_data_start, ct_db, ct_derive_check, ct_derive_wait,
  ct_million, ct_month_calc_version, ct_month_rows, ct_months_rows, ct_months_summary,
  ct_notsent_split, ct_setting, ct_sum_rows, type CtMonthsSummary,
} from '../lib/db.js';
import { ct_fund_grid, ct_grid_fund_totals, ct_grid_month, ct_grid_panel, ct_grid_split, type GridSplit } from '../lib/grid.js';
import { hx, hx_live_by_month } from '../lib/hosxp.js';
import { hx_config } from '../lib/secureconf.js';
import { date, empty, h, number_format, php_float_str, round, strtotime, time, toFloat, toInt, urlencode } from '../lib/php.js';
import { PRESENT_CSS } from './present/css.js';
import { PRESENT_CTRL_TAIL, PRESENT_TAIL } from './present/static.js';
import { ct_ib, ct_chip_fund_rows, ct_fund_src, ct_rows_src, ct_src_defs, type SrcDef } from './present/defs.js';
import {
  claimstates, claimstates_sum, ct_c_block, ct_chip_block, ct_donut_block, ct_grid_chip_block,
  ct_grid_donut_block, ct_live_floor, ct_pending_label, ct_sum3_block, ct_unit, type Row,
} from './present/fns.js';

type Month = Row & { sum: Record<string, number>; rows: Row[]; calcv: string };

/**
 * ฐานขั้นต่ำก่อนจะยอมประกาศอัตราผ่าน
 *
 * ***ต้องมีทั้งสองเงื่อนไข*** ไม่งั้นได้ตัวเลขที่ถูกเลขคณิตแต่ผิดความหมาย
 * 31 ต.ค. 2569: UC IPD ส.ค. ส่งไป 3,008 ราย รู้ผลแค่ 1 ราย (ติด C) อีก 3,007 รอผล
 * คิดตรง ๆ ได้ 0% ซึ่งอ่านว่า "ตกหมดทั้งกอง" ทั้งที่ความจริงคือยังไม่รู้ผลเลย
 */
const CT_RATE_MIN_N   = 20;     // รู้ผลอย่างน้อยกี่ราย
const CT_RATE_MIN_FRC = 0.05;   // และต้องเป็นอย่างน้อยกี่ส่วนของที่ส่งไป

/**
 * ***ยังไม่ปิดรอบ -> ส่วนต่างเชิงปริมาณห้ามลงสี***
 *
 * "สิ้นเดือนแล้ว" ไม่เท่ากับ "ส่งเบิกครบแล้ว" การส่งตามหลังวันจำหน่ายเป็นเดือน
 * 1 พ.ย. 2569 เจอตอนทดสอบ: ต.ค. เพิ่งปิดไปวันเดียว ระบบถือว่าปิดแล้วเลยขึ้น
 * -3,927 ราย สีแดงเต็มการ์ด ทั้งที่เคลม ต.ค. ยังทยอยส่งอีกเป็นเดือน
 * เลยใช้เกณฑ์เดียวกับ compare.php คือต้องพ้นสิ้นเดือนมา CT_SETTLE_DAYS วัน
 *
 * ส่วน "อัตราผ่าน" ไม่ต้องรอ เพราะฐานเป็นเคสที่รู้ผลแล้ว ไม่ขึ้นกับว่าส่งครบหรือยัง
 */
const CT_SETTLE_DAYS = 45;

/* PORT: แทน @fsockopen(HX_HOST, HX_PORT, ..., 1.5) - ต่อ TCP ได้ภายในเวลาที่กำหนดไหม
   host ว่าง = PHP ต่อไม่ได้ (Failed to parse address) ต้องคืน false ด้วย ไม่ใช่ไปต่อ localhost */
function tcp_reach(host: string, port: number, timeoutMs: number): Promise<boolean> {
  if (host === '' || !(port > 0 && port < 65536)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok: boolean) => { s.destroy(); resolve(ok); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

/* PORT: PHP ตั้ง "SET statement_timeout = 5000" บนคอนเนคชันของคำขอนี้ แต่ hx() ของ TS เป็น pool
   ใช้ร่วมทั้งโปรเซส ตั้งค่าแบบนั้นจะรั่วไปถึงหน้าอื่น (sync ที่ต้องรันนาน ๆ) และไม่ได้ครอบทุกคิวรี
   จึงจับเวลาครอบการดึงสดแทน - ช้าเกินกำหนดให้ถือว่าล้ม ใช้ค่าใน SQLite ต่อเหมือนกัน */
function within<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('statement timeout')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/** PHP `?:` (ค่าทางซ้ายเป็นจริงตามกติกา PHP) */
const truthy = (v: unknown): boolean => !empty(v);

const page: Page = async (req, out) => {
  // @set_time_limit(0) - Node ไม่มีเพดานเวลารันสคริปต์

  const pdo      = ct_db();
  const hospital = ct_setting('hospital_name');
  const months   = pdo.prepare("SELECT * FROM months WHERE date_from <> '' ORDER BY sort_key").all() as Row[];

  /** เดือนที่มีข้อมูลจริง (เดือนอนาคตที่ยังว่างไม่ต้องเอามาโชว์) */
  const usable = new Map<string, Month>();
  for (const m of months) {
    const rows = ct_month_rows(pdo, toInt(m['id']));
    const s    = ct_sum_rows(rows);
    if (s['cases_total'] > 0 || s['cases_sent'] > 0) {
      /* เวอร์ชันโค้ดที่ใช้ดึงเดือนนี้ - ไว้เตือนว่าเลขบนจอเป็นนิยามชุดเก่าหรือเปล่า */
      usable.set(String(m['code']), { ...{ 'sum': s, 'rows': rows,
                                           'calcv': ct_month_calc_version(pdo, toInt(m['id'])) }, ...m } as Month);
    }
  }
  const U = (c: string): Month => usable.get(c) as Month;
  const codes = [...usable.keys()];

  if (!codes.length) {
    out.echo('<!doctype html><meta charset="utf-8"><div style="font:16px system-ui;padding:48px">'
       + '<h2>ยังไม่มีข้อมูล</h2><p>กด "ดึงจาก HOSxP" ที่หน้าหลักก่อนครับ</p>'
       + '<p><a href="index.php">กลับหน้าหลัก</a></p></div>');
    throw out.exit();
  }

  /**
   * ***ดึงสดจาก HOSxP เฉพาะกองที่มีแอปส่งออกเป็นเจ้าของข้อมูล*** (ข้าราชการ OPD / ประกันสังคม OPD)
   *
   * กองอื่นยังอ่านค่าที่ cron คำนวณไว้เหมือนเดิม เพราะต้องไล่นับ visit ระดับแสน
   * (157-457 วินาทีต่อเดือน) เปิดกลางห้องประชุมไม่ได้
   * สองกองนี้อ่านตารางพักของแอปส่งออก ดึงสดทั้ง 4 เดือนใช้ 0.9 วินาที จึงไม่มีเหตุผลจะ cache
   *
   * ***ล้มแล้วต้องไม่พังทั้งหน้า*** ต่อ HOSxP ไม่ได้ / ช้าเกินกำหนด ให้ใช้ค่าใน SQLite ต่อ
   * แล้วขึ้นป้ายบอกเวลาที่ข้อมูลหยุดอยู่ ห้ามปล่อยให้หน้าค้างตอนนำเสนอ
   * เช็ค socket ก่อน 1.5 วินาที เพราะ PDO ตั้ง connect timeout 15 วินาที ซึ่งนานเกินไป
   *
   * "ได้รับเงินแล้ว" (STM) ไม่ดึงสด - hx_stm_received ใช้ 40 วินาที และเข้าเป็นงวด ไม่ต้องสด
   */
  let liveAt = '';
  let live: Record<string, Record<string, Row>> = {};
  try {
    let reach = false;
    /* PHP: defined('HX_HOST') && defined('HX_PORT') - config.php define ให้ทุกครั้งที่โหลด lib/hosxp.php */
    const cfg = hx_config();
    if (await tcp_reach(cfg.host, cfg.port, 1500)) reach = true;
    if (reach) {
      await hx();
      // SET statement_timeout = 5000 - กันคิวรีช้าลากหน้าเว็บ (ดู within() ข้างบน)
      const lo = codes.map((c) => String(U(c)['date_from'])).reduce((a, b) => (b < a ? b : a));
      const hi = codes.map((c) => String(U(c)['date_to'])).reduce((a, b) => (b > a ? b : a));
      const raw = await within(hx_live_by_month(lo, hi), 5000);
      // คีย์ที่ได้เป็น ค.ศ. YYYY-MM ต้องแปลงเป็นรหัสเดือนของแอป (พ.ศ.)
      for (const c of codes) {
        const k = String(U(c)['date_from']).substring(0, 7);
        if (raw[k] !== undefined && raw[k] !== null) live[c] = raw[k];
      }
      if (!empty(live)) liveAt = date('H:i');
    }
  } catch { live = {}; liveAt = ''; }

  if (!empty(live)) {
    for (const [mc, Um] of usable) {
      for (const R of Um.rows) {
        const fc = R['fund']['code'];
        if (live[mc]?.[fc] === undefined || live[mc][fc] === null) continue;
        for (const [k, v] of Object.entries(live[mc][fc])) R[k] = v;
        ct_live_floor(R);
        ct_derive_wait(R);
        /**
         * UC เอาผล REP สดมาทับ ช่อง "รอตอบ REP" ที่ sync ไว้จึงเก่า ต้องคิดใหม่
         * ***ยกเว้นกองที่อ่านตารางผล REP/STM รายเคส*** ตัวนั้นให้ "รอตอบ" มาตรง ๆ
         * จาก stage='sent' แล้ว ถ้ามาคิดเป็นเศษที่เหลืออีกจะทับของจริงทิ้ง
         */
        if (fc === 'uc_opd' && empty(R['uct'])) ct_derive_check(R);
      }
      Um.sum = ct_sum_rows(Um.rows);
    }
  }
  /**
   * เดือนที่นำเสนอ - ไม่ได้ระบุมา = ***เดือนล่าสุดที่ปิดแล้ว*** ไม่ใช่เดือนล่าสุดที่มีข้อมูล
   *
   * 1 พ.ย. 2569 เจอตอนเปิดบนเครื่อง 103: cron ดึง พ.ย. ไปแล้วตั้งแต่วันแรกของเดือน
   * หน้าเลยเปิดมาเป็น "พ.ย. 69 ยอด 0.0 ล้านบาท" ซึ่งเอาขึ้นจอประชุมไม่ได้เลย
   * เดือนที่เพิ่งเริ่มยังไม่มีอะไรให้พูด ต้องเด้งไปเดือนที่จบแล้วเป็นค่าตั้งต้น
   * (ยังกดปุ่มเลือกเดือนที่กำลังเดินอยู่ได้ตามปกติ)
   */
  const today   = date('Y-m-d');
  const ended   = codes.filter((c) => String(U(c)['date_to']) < today);
  const defCode = ended.length ? ended[ended.length - 1] : codes[codes.length - 1];
  const mGet    = req.get['m'];
  /* PORT: isset($usable[array]) ของ PHP 8 = TypeError -> 500 หน้าว่าง (display_errors=0) */
  if (typeof mGet === 'object') { out.code(500); throw out.exit(); }
  const code    = (mGet !== undefined && typeof mGet === 'string' && usable.has(mGet)) ? mGet : defCode;
  const cur     = U(code);
  const i       = codes.indexOf(code);
  const prev    = i > 0 ? U(codes[i - 1]) : null;

  /** 3 เดือนล่าสุดนับถึงเดือนที่เลือก (ใช้กับแท่งแนวโน้มทุกสไลด์) */
  const trio = codes.slice(0, i + 1).slice(-3);

  const S = cur.sum;
  const P = prev ? prev.sum : null;
  void P;

  const pct = (a: number, b: number): number | null => (b > 0 ? round(a * 100 / b, 1) : null);

  /** อัตราผ่านของแถวใด ๆ (กองทุนเดียวหรือยอดรวมก็ได้) จากฐาน "เคสที่รู้ผลแล้ว" */
  const rate = (r: Row): number | null => {
    const known = r['cases_pass'] + r['cases_c'];
    if (known < CT_RATE_MIN_N) return null;
    if (r['cases_sent'] > 0 && known / r['cases_sent'] < CT_RATE_MIN_FRC) return null;
    return pct(r['cases_pass'], known);
  };

  /** ทำไมถึงยังไม่มีอัตราผ่านให้ดู - ใช้เขียนป้ายแทนตัวเลข */
  const rateWhy = (r: Row): string => {
    if (r['cases_sent'] <= 0) return 'ยังไม่ได้ส่ง';
    if (r['cases_pass'] + r['cases_c'] <= 0) return 'รอผลทั้งหมด';
    return 'รู้ผลยังน้อย';
  };
  void rateWhy;
  /** เคสที่ส่งไปแล้วแต่ปลายทางยังไม่ตอบกลับ */
  const waitOf = (r: Row): number => Math.max(0, r['cases_sent'] - r['cases_pass'] - r['cases_c']);

  const passPct = rate(S);
  const waitN   = waitOf(S);
  void passPct; void waitN;

  /** ความสดของตัวเลข */
  const msum: CtMonthsSummary = ct_months_summary(pdo, [toInt(cur['id'])]);
  let synced: string;
  if (truthy(msum['updated_at'])) synced = String(msum['updated_at']);
  else {
    const mx = pdo.prepare("SELECT MAX(ran_at) FROM sync_log").pluck().get();
    synced = truthy(mx) ? String(mx) : '';
  }
  const stale = synced !== '' && (strtotime(synced) ?? 0) < time() - 3 * 86400;

  const running  = String(cur['date_to']) >= date('Y-m-d');
  const daysPast = toInt(((strtotime(date('Y-m-d')) ?? 0) - (strtotime(String(cur['date_to'])) ?? 0)) / 86400);
  const settled  = !running && daysPast >= CT_SETTLE_DAYS;
  const cmpQty   = settled;

  /** ป้ายบอกสถานะรอบ ติดไว้บนหัวทุกสไลด์ จะได้ไม่อ่านยอดผิด */
  const stageTxt = running  ? 'เดือนยังไม่ปิด'
                 : (settled ? '' : 'ปิดเดือนแล้ว ยังส่งเบิกตามหลัง');

  /**
   * ***เส้นทางเงินต้องนับสะสมตั้งแต่วันเริ่มใช้ระบบ ไม่ใช่รายเดือน***
   * (mazza 1 พ.ย. 2569 "เริ่มนับตั้งแต่ 8 ส.ค. เป็นต้นมานะครับ")
   *
   * เหตุผลเชิงบัญชี: เงินที่ยังไม่ได้รับทบข้ามเดือนไปเรื่อย ๆ ดูรายเดือนจะไม่เห็นยอดค้างจริง
   * และยังกลบปัญหาการจับเดือนคลาดกันด้วย - ข้าราชการ OPD รายเดือน ก.ย. ได้รับ 23.0
   * แต่บันทึกว่าส่ง 13.3 (ติดลบ) พอรวมสะสมกลายเป็น ส่งเบิก 48.2 ได้รับ 48.0 ซึ่งสมเหตุผล
   * เพราะใบแจ้งยอดงวดหนึ่งจ่ายงานหลายเดือนปนกัน
   *
   * นับจากเดือนแรกที่มีข้อมูล ถึงเดือนที่กำลังเปิดดูอยู่ (ไม่ใช่ถึงปัจจุบันเสมอ)
   * เลือกดู ก.ย. ก็ได้ยอดสะสม ส.ค.+ก.ย. ไม่ใช่รวม ต.ค. เข้ามาด้วย
   */
  const cumCodes = codes.slice(0, i + 1);
  const cumIds: number[] = [];
  for (const c of cumCodes) cumIds.push(toInt(U(c)['id']));
  const cumRows: Row[] = ct_months_rows(pdo, cumIds);
  let cumSum = ct_sum_rows(cumRows);
  /* ยอดสะสมต้องบวกจากเดือนที่ดึงสด ไม่ใช่ปล่อยให้อ่านค่าเก่าจาก SQLite */
  if (!empty(live)) {
    for (const CR of cumRows) {
      const fc = CR['fund']['code'];
      const agg: Record<string, number> = {}; let hit = false;
      for (const cc of cumCodes) {
        if (live[cc]?.[fc] === undefined || live[cc][fc] === null) continue;
        hit = true;
        for (const [k, v] of Object.entries(live[cc][fc])) agg[k] = (agg[k] ?? 0) + toFloat(v);
      }
      if (!hit) continue;
      for (const [k, v] of Object.entries(agg)) CR[k] = v;
      ct_live_floor(CR);
      ct_derive_wait(CR);
      if (fc === 'uc_opd' && empty(CR['uct'])) ct_derive_check(CR);
    }
    cumSum = ct_sum_rows(cumRows);
  }
  /* ยอดชำระเงินสะสมของช่วงเดียวกัน - ct_months_summary บวกให้ทุกเดือนที่ส่ง id ไป */
  const msumC = ct_months_summary(pdo, cumIds);
  const cumBy: Record<string, Row> = {};
  for (const cr of cumRows) cumBy[cr['fund']['code']] = cr;
  // ป้ายต้องเป็น พ.ศ. แบบเดียวกับที่ใช้ทั้งระบบ - date() ให้ ค.ศ. ใช้วันที่ + ชื่อเดือนแรกแทน
  const cumLabel = 'สะสม ' + toInt(date('j', new Date((strtotime(ct_data_start()) ?? 0) * 1000))) + ' '
                 + U(codes[0])['label'] + ' ถึงสิ้น ' + cur['label'];

  /** ค่าต่อกองทุนต่อเดือน - ใช้วาดแท่งแนวโน้มในสไลด์ของแต่ละกอง */
  const byFund: Record<string, Record<string, Row>> = {};
  for (const c of trio) {
    for (const r of U(c).rows) {
      (byFund[r['fund']['code']] ??= {})[c] = r;
    }
  }

  /**
   * ลำดับสไลด์และปุ่มกองทุน - ***ต้องคงที่ทุกเดือน***
   *
   * เดิมเรียงตามยอดเงินที่ส่งเบิก ซึ่งสลับไปมาทุกเดือน ปุ่มตำแหน่งเดิมกลายเป็นคนละกอง
   * (mazza 1 พ.ย. 2569 "ทำไมเดือน ต.ค. เรียงปุ่มกองทุนไม่เหมือนกัน")
   * ตอนนำเสนอต้องกดสลับเดือนไปมา ถ้าปุ่มขยับทุกครั้งจะกดผิดและเสียจังหวะพูด
   *
   * ใช้ลำดับเดียวกับที่ตั้งไว้ในตาราง funds (ผู้ป่วยนอกก่อน แล้วผู้ป่วยใน ตาม sort_no)
   * ซึ่งเป็นลำดับเดียวกับหน้า index.php ด้วย คนใช้จะได้เห็นเรียงเหมือนกันทั้งระบบ
   *
   * ส่วนกราฟแท่งในหน้าภาพรวมยังเรียงตามยอดเงินเหมือนเดิม (ดู $chartFunds)
   * เพราะกราฟเรียงมาก-น้อยอ่านง่ายกว่า และไม่ใช่สิ่งที่ต้องกด
   */
  const cmp = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);   // <=>
  const slideFunds = cur.rows.filter((r) => r['cases_total'] > 0 || r['cases_sent'] > 0);
  slideFunds.sort((a, b) => {
    const sa = a['fund']['section'] === 'OPD' ? 0 : 1;
    const sb = b['fund']['section'] === 'OPD' ? 0 : 1;
    if (sa !== sb) return cmp(sa, sb);
    return cmp(toInt(a['fund']['sort_no']), toInt(b['fund']['sort_no']));
  });

  /**
   * ***หนึ่งกล่อง = หนึ่งกองทุน*** (mazza 4 พ.ย. 2569)
   * เดิมกองละ 2 กล่อง (UC OPD / UC IPD) ต้องกดไล่ทีละฝั่ง
   * ลำดับกล่องใช้ sort_no เดิม - UC / ข้าราชการ / ประกันสังคม / อปท. เหมือนหน้า index.php
   */
  const fundKeyOf = (c: string): string => {
    const p = c.lastIndexOf('_');
    return p < 0 ? c : c.substring(0, p);
  };
  const slideGroups = new Map<string, { name: string; rows: Row[] }>();
  for (const r of slideFunds) {
    const fk = fundKeyOf(String(r['fund']['code']));
    if (!slideGroups.has(fk))
      slideGroups.set(fk, { 'name': String(r['fund']['name']).replace(/\s+(OPD|IPD)$/u, '')
                                      .replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, ''),
                            'rows': [] });
    (slideGroups.get(fk) as { rows: Row[] }).rows.push(r);
  }
  /** รหัสกอง -> เลขกล่อง (0 = ภาพรวม) */
  const gIdx = new Map<string, number>(); let gn = 0;
  for (const fk of slideGroups.keys()) gIdx.set(fk, ++gn);

  /** สำหรับกราฟแท่งเท่านั้น - เรียงมาก ไป น้อย */
  const chartFunds = [...slideFunds];
  chartFunds.sort((a, b) => cmp(b['amount_sent'], a['amount_sent']));

  const nSlides = 1 + slideGroups.size;

  // ===================================================================== HTML
  out.echo(`<!doctype html>
<html lang="th" data-cum="0">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>สรุปภาพรวมทุกกองทุน &middot; ติดตามการส่งเบิก</title>
<link rel="stylesheet" href="${ct_asset('assets/style.css')}">
`);
  out.echo(PRESENT_CSS);
  out.echo(`</head>
<body>

<header class="topbar noprint">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>สรุปภาพรวมทุกกองทุน${hospital !== '' ? ' &middot; ' + h(hospital) : ''}</h1>
        <p class="sub">ติดตามการส่งเบิกตามกองทุน</p>
      </div>
    </div>
    <div class="topbar-act">
      <a class="btn ghost" href="index.php">หน้าหลัก</a>
      <a class="btn ghost" href="compare.php">เทียบรายเดือน</a>
      <button type="button" class="btn ghost" onclick="window.print()">พิมพ์ / PDF ทุกหน้า</button>
      <span class="who">${h(auth_display_name(auth_user(req.session)))}</span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<main class="pz">

  `);
  /**
   * ***แถบเตือนเมื่อเลขบนจอมาจากนิยามคนละชุดกับโค้ด***
   *
   * หน้านี้อ่าน SQLite ล้วน ไม่ยิง HOSxP ตอนเปิด (กลางที่ประชุมรอ 3 นาทีไม่ได้)
   * พอแก้นิยามกล่องแล้วยังไม่ได้ดึงใหม่ เลขเก่าจะยังอยู่และช่องใหม่ขึ้น 0
   * โดยหน้าจอไม่บอกอะไรเลย - เสียเวลาไล่หาสาเหตุมาแล้ว 2 รอบ (28 ก.ย. / 3 พ.ย. 2569)
   */
  const staleMonths: string[] = [];
  for (const c of codes) if ((U(c).calcv ?? '') !== CT_CALC_VERSION) staleMonths.push(String(U(c)['label']));
  out.echo('  ');
  if (staleMonths.length) {
    out.echo(`  <div class="stalebar noprint">
    <b>ตัวเลขบางเดือนยังเป็นข้อมูลชุดเก่า</b> &mdash;
    ${h(staleMonths.join(' · '))}    ดึงไว้ก่อนเปลี่ยนนิยามกล่อง (นิยามตอนนี้ ${h(CT_CALC_VERSION)})
    ช่องที่เพิ่งเพิ่มจะขึ้น <b>0</b> จนกว่าจะดึงใหม่ &middot;
    กด <b>ดึงจาก HOSxP &rarr; ยืนยัน</b> ที่หน้าหลัก หรือรันตัวดึงอัตโนมัติรอบถัดไป
  </div>
  `);
  }
  out.echo(`
  <div class="ctrl noprint">
    <button type="button" class="nb" id="bPrev" title="หน้าก่อน (ลูกศรซ้าย)">&#8249;</button>
    <button type="button" class="nb" id="bNext" title="หน้าถัดไป (ลูกศรขวา)">&#8250;</button>
    <span class="pos" id="pos">หน้า 1 / ${nSlides}</span>
    <span class="sp"></span>
    <span class="lb">เดือน</span>
    `);
  for (const c of codes) {
    out.echo(`      <a class="mo ${c === code ? 'on' : ''}" href="?m=${urlencode(c)}">${h(U(c)['label'])}</a>
    `);
  }
  out.echo(PRESENT_CTRL_TAIL);
  out.echo('    ');
  for (const [fk, G] of slideGroups) {
    out.echo(`      <button type="button" data-i="${gIdx.get(fk) as number}" data-fund="${h(fk)}">${h(G.name)}</button>
    `);
  }
  out.echo(`  </div>

  <!-- ================================================================
       สไลด์ 1 - ภาพรวม
       เลขใหญ่ = ยอดเงินที่ส่งเบิก (คำถามแรกของผู้บริหารคือ "ได้เท่าไหร่")
       ================================================================ -->
  `);
  /**
   * ***ซ่อนหัวเลขใหญ่กับกล่องยอดผู้รับบริการของสไลด์ภาพรวมไว้ก่อน***
   * (mazza 4 พ.ย. 2569 "ขอให้ซ่อนไปก่อน เดี๋ยวจะให้เอาไปแสดงย่อยตามกองทุน")
   * โค้ดอยู่ครบทั้งสองก้อน เปลี่ยนตัวนี้เป็น true เมื่อไหร่ก็กลับมาเหมือนเดิม
   * ***ไม่เกี่ยวกับหัวสไลด์ของกองย่อย*** อันนั้นยังแสดงตามปกติ
   */
  const showOverviewHero = false as boolean;
  out.echo(`  <section class="slide on" data-i="0" data-fund="_all">
    `);
  ct_grid_month(toInt(cur['id']));   /* เปิดแผงตามรอย "ที่ยังไม่ส่งเบิก" */
  ct_grid_split(ct_notsent_split(pdo, toInt(cur['id'])));
  out.echo('    ');
  {
    /**
     * ***ตารางวาดสองชุด รายเดือน / สะสม*** (mazza 7 พ.ย. 2569 "ยอดสะสมทั้งหน้า ทุกยอด")
     * ซ่อนด้วย .sc-m/.sc-c เหมือนชิปกับวงโดนัท สลับทันทีไม่ต้องโหลดหน้าใหม่
     *
     * ชุดสะสมต้องสลับของสองอย่างก่อนวาด แล้วตั้งกลับให้เหมือนเดิม
     *   1 ct_grid_split  ชุดแบ่ง "ที่ยังไม่ส่งเบิก" ลง 3 บรรทัดของ UC
     *     ***เป็นข้อมูลรายเดือน*** ต้องบวกทุกเดือนในช่วงก่อน ไม่งั้นผลรวมไม่ตรงกับช่อง
     *     แล้วโค้ดจะข้ามการแบ่ง (มีเงื่อนไขกันไว้) ยอดไม่ผิดแต่ไปกองรวมบรรทัดเดียว
     *   2 ct_grid_month  ตั้งเป็น 0 เพื่อ***ปิดการกดช่อง "ที่ยังไม่ส่งเบิก"***
     *     แผงตามรอยอ่านได้ทีละเดือน ถ้าเปิดไว้จะกดเลขสะสมแล้วได้รายชื่อแค่เดือนเดียว
     *     ต้องตั้งกลับด้วย ไม่งั้น ct_grid_panel() ท้ายหน้าไม่วาดแผงให้ตารางรายเดือน
     */
    const gmSave = ct_grid_month();
    const spSave = ct_grid_split();
    out.echo('<div class="sc sc-m">'
       + ct_fund_grid(cur.rows, String(cur['label']), 'prang') + '</div>');

    const spCum: Record<string, Record<string, { n: number; a: number }>> = {};
    for (const mid of cumIds)
      for (const [fcS, gsS] of Object.entries(ct_notsent_split(pdo, mid)))
        for (const [gkS, xS] of Object.entries(gsS)) {
          const o = ((spCum[fcS] ??= {})[gkS] ??= {} as { n: number; a: number });
          o.n = (o.n ?? 0) + toFloat(xS.n);
          o.a = (o.a ?? 0) + toFloat(xS.a);
        }
    ct_grid_split(spCum as GridSplit);
    ct_grid_month(0);
    const gridNull = null;
    out.echo('<div class="sc sc-c">'
       + ct_fund_grid(cumRows, cumLabel, 'prang', gridNull, false, '') + '</div>');
    ct_grid_split(spSave);
    ct_grid_month(gmSave);
  }
  out.echo('    ');
  if (showOverviewHero) {
    out.echo(`    <div class="hero">
      <div class="hero-top">
        <div>
          <p class="eyebrow">ภาพรวมการส่งเบิก${stageTxt !== '' ? ' &middot; ' + h(stageTxt) : ''}</p>
          <h2>${h(cur['label'])}</h2>
        </div>
        <div class="pv-head">
          <span class="n">${ct_million(S['amount_sent'])}<small>ล้านบาท</small></span>
          <div class="cap">ส่งเบิกในเดือนนี้ จาก ${number_format(S['cases_sent'])} visit${ct_ib('hero_sent')}</div>
        </div>
      </div>
    </div>
    `);
  }
  out.echo(`
    `);
  {
    /* ชิป KPI - เลือกเฉพาะตัวที่ผู้บริหารถามจริง
       ***วาดสองชุด*** รายเดือน (ค่าตั้งต้น) กับ สะสม แล้วให้ CSS เลือกโชว์
       คิดสถานะรายกองก่อนแล้วค่อยบวก ห้ามคิดจากยอดรวม (ดู claimstates_sum) */
    const stM = claimstates_sum(cur.rows);
    const stC = claimstates_sum(cumRows);
    void stM; void stC;
    /* แยก OPD / IPD ด้วยตัวรวมชุดเดียวกัน ต่างกันแค่ตัวกรอง section
       ซ่อนไว้ก่อนตาม $showOverviewHero - จะยกไปแสดงย่อยตามกองทุนทีหลัง */
    if (showOverviewHero) {
      out.echo(ct_sum3_block('m', S,      ct_sum_rows(cur.rows, 'OPD'),
                                ct_sum_rows(cur.rows, 'IPD'), 'เฉพาะ ' + cur['label']));
      out.echo(ct_sum3_block('c', cumSum, ct_sum_rows(cumRows,  'OPD'),
                                ct_sum_rows(cumRows,  'IPD'), cumLabel));
    }
    /* ***กล่องชุดนี้ต้องตรงกับตารางข้างบนเสมอ*** จึงอ่านจาก ct_grid_totals ตัวเดียวกัน
       สไลด์กองย่อยยังใช้ ct_chip_block ของเดิม ไม่ได้แตะ */
    out.echo(ct_grid_chip_block('m', cur.rows, 'ภาพรวมการเบิก', 'เฉพาะ ' + cur['label']));
    out.echo(ct_grid_chip_block('c', cumRows,  'ภาพรวมการเบิก', cumLabel));
  }
  out.echo(`
    `);
  {
    /* ***โดนัทต้องตรงกับตารางข้างบน*** อ่านจาก ct_grid_totals ตัวเดียวกับตารางและกล่อง KPI */
    const [dnHeadM, dnBodyM] = ct_grid_donut_block('m', cur.rows, 'ทุกกองรวมกัน', 'เฉพาะ ' + cur['label']);
    const [dnHeadC, dnBodyC] = ct_grid_donut_block('c', cumRows,  'ทุกกองรวมกัน', cumLabel);
    out.echo(`    <section class="pbox">
      ${dnHeadM + dnHeadC}      <div class="bd dnwrap">
        ${dnBodyM + dnBodyC}        `);
  }
  {
    /**
     * ***กราฟแท่งรายกองทุน วาดสองชุด รายเดือน / สะสม*** (mazza 7 พ.ย. 2569)
     * ***ใช้ยอดเดียวกับช่องแรกของตาราง*** (mazza 4 พ.ย. 2569 "ปรับทั้งสองให้ตรงกับตาราง")
     * ของเดิมใช้ amount_sent ซึ่งเป็นคนละชุด เช่น UC OPD 21.58 ขณะที่ตารางมี 51.21
     *
     * รายชื่อกองหยิบจากชุดแถวที่ส่งเข้ามาเอง ไม่ยืมของรายเดือน
     * กองที่มียอดเฉพาะเดือนก่อน ๆ จะได้โผล่ในชุดสะสมด้วย
     * เรียงมาก -> น้อย ตามยอดของชุดนั้น ลำดับสองชุดจึงไม่จำเป็นต้องเหมือนกัน
     */
    const bars = (rows: Row[], label: string, sc: string): string => {
      const tot = ct_grid_fund_totals(rows, 'prang');
      const fsr = rows.filter((r) => (r['cases_total'] ?? 0) > 0 || (r['cases_sent'] ?? 0) > 0);
      fsr.sort((a, b) => cmp(tot[b['fund']['code']]?.['a'] ?? 0, tot[a['fund']['code']]?.['a'] ?? 0));
      let max = 0;
      for (const r of fsr) max = Math.max(max, toFloat(tot[r['fund']['code']]?.['a'] ?? 0));
      let o = '<div class="dnright sc sc-' + sc + '">'
            + '<h3>จำนวน (ผลรวม) รายกองทุน <em>ล้านบาท &middot; ' + h(label) + '</em>'
            + ct_ib('bars_fund') + '</h3>';
      for (const r of fsr) {
        const v = toFloat(tot[r['fund']['code']]?.['a'] ?? 0);
        const w = max > 0 ? round(v * 100 / max, 1) : 0;
        /* กดแท่งแล้วเด้งไปสไลด์ของกองนั้นเลย (mazza 2 พ.ย. 2569)
           role/tabindex ให้กด Tab + Enter ได้ด้วย ไม่ใช่เมาส์อย่างเดียว */
        o += '<div class="pv-mrow wide go" data-goto-fund="' + h(r['fund']['code']) + '"'
           + ' role="button" tabindex="0" title="ดูรายละเอียด ' + h(r['fund']['name']) + '">'
           + '<span class="mo">' + h(r['fund']['name']) + '</span>'
           + '<span class="mtrack"><span class="mfill" style="width:' + php_float_str(w) + '%"></span></span>'
           + '<span class="mval">' + (v > 0 ? ct_million(v) : '<small>ไม่มียอด</small>')
           + '</span></div>';
      }
      return o + '</div>';
    };
    out.echo(bars(cur.rows, String(cur['label']), 'm'));
    out.echo(bars(cumRows,  cumLabel,             'c'));
  }
  out.echo(`      </div>
    </section>

    `);
  /* ***ซ่อนกล่อง "ติด C และการแก้ไข" ของสไลด์ภาพรวมไว้ก่อน***
     (mazza 4 พ.ย. 2569 "ขอให้ซ่อนไปเลย") โค้ดอยู่ครบ เปลี่ยนเป็น true เมื่อไหร่ก็กลับมา
     ***ไม่เกี่ยวกับสไลด์กองย่อย*** อันนั้นยังแสดงตามปกติ */
  out.echo('    ');
  const showOverviewC = false as boolean;
  out.echo('    ');
  if (showOverviewC) {
    out.echo('    ' + ct_c_block('m', S,      'เฉพาะ ' + cur['label'])
           + '    ' + ct_c_block('c', cumSum, 'สะสมตั้งแต่เริ่มใช้ระบบ') + '    ');
  }
  out.echo(`
    `);
  /* ===== ยอดชำระเงิน (ยกมาจากการ์ดที่ index.php) =====
     mazza 6 พ.ย. 2569 "เอาหน้านี้มาไว้สรุปภาพรวมด้วย แต่อย่าเกะกะ · เอาตามเดือน"
     อ่านจาก $msum (month_summary ที่ sync ไว้) ของเดือน $cur เท่านั้น - ไม่รวมสะสม
     จึงไม่ติดคลาส .m/.c ปุ่ม "แสดงยอดสะสม" ไม่กระทบกล่องนี้
     โชว์เฉพาะสไลด์ภาพรวม (เป็นยอดทั้ง รพ. ไม่ใช่รายกอง)
     ไม่มีปุ่ม "ดูรายละเอียด" แบบ index.php เพราะหน้านี้เป็นหน้านำเสนอ อ่านอย่างเดียว
     ตรรกะ/นิยามตัวเลขชุดเดียวกับการ์ด "ยอดชำระเงิน" ที่ index.php เป๊ะ
     เดือนที่ยังไม่ได้ sync ยอดเงิน ($msum = 0 ทั้งก้อน) ซ่อนกล่องไปเลย ไม่ให้โชว์ 0.00 รก */
  /* ***ทำเป็นฟังก์ชัน เรียกสองรอบ รายเดือน / สะสม*** (mazza 7 พ.ย. 2569 "ทุกยอด")
     ยอดสะสมมาจาก ct_months_summary ที่บวกทุกเดือนในช่วงให้แล้ว */
  const cashBox = (ms: CtMonthsSummary, label: string, sc: string): string => {
    const csR  = toFloat(ms['cash_received']    ?? 0);
    const csPo = toFloat(ms['cash_pending_opd'] ?? 0);
    const csPi = toFloat(ms['cash_pending_ipd'] ?? 0);
    const csP  = toFloat(ms['cash_pending']     ?? 0);
    if (csR <= 0 && csP <= 0) return '';   // เดือนที่ยังไม่ได้ sync ยอดเงิน - ซ่อนไปเลย
    const csSplit = (csPo + csPi) > 0;   // ข้อมูลเก่าก่อนแยก OPD/IPD -> โชว์บรรทัดเดียว
    const tot = csR + csP;
    const seg: [string, [number, string]][] = [['รับชำระแล้ว (เงินสด / เครดิต / QR)', [csR, '#3fbf74']]];
    if (csSplit) {
      seg.push(['ค้างชำระ OPD (ไม่ได้ออกใบเสร็จ)', [csPo, '#e08b2d']]);
      seg.push(['ค้างชำระ IPD (ไม่ได้ออกใบเสร็จ)', [csPi, '#c0453f']]);
    } else {
      seg.push(['ค้างชำระ (ไม่ได้ออกใบเสร็จ)', [csP, '#e08b2d']]);
    }
    const con: string[] = []; let acc = 0.0;
    for (const [, x] of seg) {
      const p = tot > 0 ? x[0] * 100 / tot : 0;
      con.push(x[1] + ' ' + php_float_str(round(acc, 3)) + '% ' + php_float_str(round(acc + p, 3)) + '%');
      acc += p;
    }
    let o = '<section class="pbox cashbox sc sc-' + sc + '">'
          + '<h3>ยอดชำระเงิน <em>' + h(label) + '</em></h3><div class="bd"><div class="dnleft">'
          + '<div class="donut" style="background:conic-gradient(' + con.join(',') + ')">'
          + '<div class="dhole"><b>' + php_float_str(tot > 0 ? round(csR * 100 / tot, 1) : 0) + '%</b>'
          + '<span>เก็บเงินได้แล้ว</span></div></div><table class="legend">';
    for (const [nm, x] of seg) {
      o += '<tr><td class="sw"><i style="background:' + x[1] + '"></i>' + h(nm) + '</td>'
         + '<td class="am" style="color:' + x[1] + '">' + number_format(x[0], 2)
         + ' <small>บาท</small></td>'
         + '<td class="pc">' + php_float_str(tot > 0 ? round(x[0] * 100 / tot, 1) : 0) + '%</td></tr>';
    }
    return o + '<tr class="tt"><td class="sw">รวมยอดชำระเงิน</td>'
         + '<td class="am">' + number_format(tot, 2) + ' <small>บาท</small></td>'
         + '<td class="pc">100%</td></tr></table></div></div></section>';
  };
  out.echo('    ');
  out.echo(cashBox(msum,  'เฉพาะ ' + cur['label'], 'm'));
  out.echo(cashBox(msumC, cumLabel,                'c'));
  const syncTxt = synced !== '' ? h(date('j/n/Y H:i', new Date((strtotime(synced) ?? 0) * 1000))) + ' น.' : '-';
  out.echo(`
    <p class="foot">
      <b>สถานะทั้ง 5 ไม่ซ้อนกันและรวมกันได้ยอดเต็มพอดี</b> ทุกบาทอยู่ในกล่องใดกล่องหนึ่งเสมอ<br>
      <b>ตอบกลับ REP ไม่ผ่าน</b> ใช้ยอดที่ "ยังค้างต้องแก้" ไม่ใช่ยอดสะสม เพราะใบที่แก้จนผ่านแล้วถูกนับเป็นผ่านไปแล้ว<br>
      <b>ตอบกลับ STM</b> มีเฉพาะกองที่มีใบแจ้งยอด (ข้าราชการ / ประกันสังคม) UC กับ อปท. ยังไม่มีไฟล์ให้ตรวจ<br>
      <b>ยังไม่ได้ส่งเบิก</b> คือใบที่เป็นลูกหนี้ ติ๊กขอเบิกไว้แล้ว แต่ยังไม่มีร่องรอยการส่งในฐานเลยสักตาราง
      &mdash; <b>ต้องไปตามให้ส่ง</b> &middot;
      ใบที่<b>คีย์ไว้ว่าไม่เบิก</b> (<code>request_funds = 'N'</code>) ไม่อยู่ในกล่องยอดผู้รับบริการเลย
      เพราะไม่ใช่เงินที่จะไปเบิก &middot; แต่<b>ช่องที่ยังว่างไม่นับเป็นไม่เบิก</b> ว่างแปลว่ายังไม่ได้คีย์ ยังต้องไปตาม<br>
      อัตราผ่านคิดจากฐาน "เคสที่รู้ผลแล้ว" (ผ่าน &divide; ผ่าน + ติด C) เคสที่ปลายทางยังไม่ตอบกลับยังตัดสินไม่ได้
      &middot; ข้อมูล ณ ${syncTxt}      ${stale ? ' <span class="t down">(เกิน 3 วันแล้ว ควรดึงใหม่ก่อนนำเสนอ)</span>' : ''}      &middot; ${h(CT_VERSION)}    </p>
  </section>

  <!-- ================================================================
       สไลด์ที่เหลือ - กองทุนละหน้า
       เลขใหญ่ = อัตราผ่าน (คำถามของกองคือ "ส่งไปแล้วผ่านไหม")
       ================================================================ -->
  `);
  for (const r of slideFunds) {
    const fc = String(r['fund']['code']);
    let pRow: Row | null = null;
    if (prev) for (const x of prev.rows) if (x['fund']['code'] === fc) pRow = x;

    const fRate = rate(r);
    const fWait = waitOf(r);
    const secNm = r['fund']['section'] === 'OPD' ? 'ผู้ป่วยนอก' : 'ผู้ป่วยใน';
    out.echo(`  <section class="slide" data-i="${gIdx.get(fundKeyOf(fc)) as number}" data-fund="${h(fundKeyOf(fc))}">
    <div class="hero">
      <div class="hero-top">
        <div>
          <p class="eyebrow">${h(secNm)} &middot; ${h(cur['label'])}${stageTxt !== '' ? ' &middot; ' + h(stageTxt) : ''}</p>
          <h2>${h(r['fund']['name'])}${ct_ib('fund_' + fc)}</h2>
        </div>
        `);
    /**
     * ***เลขใหญ่หัวสไลด์รายกอง = ยอดเงิน ไม่ใช่ % อีกแล้ว***
     * (mazza 3 พ.ย. 2569 "ภาพรวมเป็นยอดเงิน ทำไมข้างบนกองทุนย่อยเป็น %")
     *
     * หน้าภาพรวมโชว์ยอดส่งเบิกเป็นล้านบาท พอสไลด์กองย่อยกลายเป็นเปอร์เซ็นต์
     * คนดูต้องสลับหน่วยในหัวทุกครั้งที่เลื่อนสไลด์ และเอาเลขสองหน้ามาเทียบกันไม่ได้
     * ใช้ฐานเดียวกับหน้าภาพรวมเป๊ะ (amount_sent + cases_sent) จะได้บวกข้ามหน้าได้
     *
     * อัตราผ่านไม่ได้หายไป ยังอยู่ในประโยคสรุปใต้สไลด์และกล่องตอบกลับ REP ผ่าน
     */
    out.echo(`        <div class="pv-head">
          <span class="n">${ct_million(r['amount_sent'])}<small>ล้านบาท</small></span>
          <div class="cap">ส่งเบิกในเดือนนี้ จาก ${number_format(r['cases_sent'])} ${h(ct_unit(fc))}${ct_ib('hero_sent')}</div>
        </div>
      </div>
    </div>

    `);
    /* ชิป KPI + วงโดนัท - สถานะ 5 อย่างไม่ซ้อนกัน รวมกันได้ยอดเต็มพอดี
       วาดสองชุด (รายเดือน / สะสม) แล้วให้ CSS เลือกโชว์ */
    const plab = ct_pending_label(fc);   /* ป้ายต้องบอกฐานที่นับ ดู ct_pending_label */
    const cRow = cumBy[fc] ?? r;
    const stM  = claimstates(r);
    const stC  = claimstates(cRow);
    /**
     * ***กล่องที่ 1 ของสไลด์กองย่อย = 3 ช่องเหมือนหน้าภาพรวม*** (mazza 6 พ.ย. 2569
     *  "เมื่อกดเข้ามาในแต่ละกองย่อย ขอให้แสดงแยกเฉพาะกลุ่มนั้น
     *   1 รวมทั้งหมดของเดือน 2 แยก OPD 3 แยก IPD")
     *
     * ของเดิมเป็นช่องเดียวของฝั่งนั้นฝั่งเดียว ต้องเลื่อนไปอีกสไลด์ถึงจะเห็นอีกฝั่ง
     * ***วาดครั้งเดียวที่สไลด์แรกของกอง*** กองหนึ่งมีได้สองสไลด์ (OPD/IPD)
     * ถ้าวาดทั้งสองสไลด์จะเห็นกล่องเดียวกันซ้ำสองรอบในแท็บเดียว
     *
     * ตัวเลขมาจาก ct_sum_rows() ชุดเดียวกับที่หน้าภาพรวมใช้ กรองด้วย fund.section
     * ช่องซ้าย = กลาง + ขวา ทุกบรรทัด ไม่ได้คิดสูตรใหม่
     */
    const fkG  = fundKeyOf(fc);
    const gRow = slideGroups.get(fkG)?.rows ?? [r];
    if (String(gRow[0]?.['fund']?.['code'] ?? '') === fc) {
      const gCum: Row[] = [];
      for (const gr of gRow) gCum.push(cumBy[gr['fund']['code']] ?? gr);
      out.echo(ct_sum3_block('m', ct_sum_rows(gRow), ct_sum_rows(gRow, 'OPD'),
                                ct_sum_rows(gRow, 'IPD'), 'เฉพาะ ' + cur['label']));
      out.echo(ct_sum3_block('c', ct_sum_rows(gCum), ct_sum_rows(gCum, 'OPD'),
                                ct_sum_rows(gCum, 'IPD'), cumLabel));
    }
    out.echo(ct_chip_block('m', r,    stM, 'ภาพรวมกองทุนนี้', 'เฉพาะ ' + cur['label'], plab, fc));
    out.echo(ct_chip_block('c', cRow, stC, 'ภาพรวมกองทุนนี้', cumLabel,                plab, fc));
    out.echo('    ');
    if (plab !== 'ไม่ประสงค์เบิก') {
      out.echo('      <p class="npnote">'
        + (liveAt !== ''
          ? `<b style="color:#0b7d5e">ดึงสดจาก HOSxP เมื่อ ${h(liveAt)} น.</b>
        `
          : '<b style="color:#b26a00">ต่อ HOSxP ไม่ได้ กำลังใช้ข้อมูลที่ดึงไว้ล่าสุด</b>')
        + ` &mdash;
        <b>ในคิว ยังไม่ส่ง</b> = ใบที่ระบบส่งออกเตรียมไว้แล้วแต่ยังไม่ได้ยิงออกไป
        นับจากตารางของระบบส่งออกเอง ตารางเดียวกับช่องอื่นบนสไลด์นี้ &mdash;
        <b>ไม่รวมคลินิกมะเร็ง (CA)</b> ซึ่งเบิกคนละช่องทาง มีหน้าของตัวเองในระบบส่งออก</p>
    `);
    }
    out.echo(`
    `);
    const [dnHeadM, dnBodyM] = ct_donut_block('m', stM, 'เฉพาะกองนี้', 'เฉพาะ ' + cur['label'], plab, fc);
    const [dnHeadC, dnBodyC] = ct_donut_block('c', stC, 'เฉพาะกองนี้', cumLabel,                plab, fc);
    out.echo(`    <section class="pbox">
      ${dnHeadM + dnHeadC}      <div class="bd dnwrap">
        ${dnBodyM + dnBodyC}        <div class="dnright">
<h3>ยอดเงินที่ส่งเบิก <em>ล้านบาท &middot; ${trio.length} เดือนล่าสุด</em>${ct_ib('bars_trend')}</h3>
      `);
    let max = 0;
    for (const m2 of trio) { const x = byFund[fc]?.[m2] ?? null; if (x) max = Math.max(max, toFloat(x['amount_sent'])); }
    for (const mc of trio) {
      const mr  = byFund[fc]?.[mc] ?? null;
      const v   = mr ? toFloat(mr['amount_sent']) : 0;
      const w   = max > 0 ? round(v * 100 / max, 1) : 0;
      const isN = mc === code;
      out.echo(`        <div class="pv-mrow${isN ? ' now' : ''}">
          <span class="mo">${h(U(mc)['label'])}</span>
          <span class="mtrack"><span class="mfill" style="width:${php_float_str(w)}%"></span></span>
          <span class="mval">${v > 0 ? ct_million(v) : '<small>ยังไม่ส่ง</small>'}`);
      if (v > 0 && String(U(mc)['date_to']) >= date('Y-m-d')) out.echo(' <small>ยังไม่ปิด</small>');
      out.echo(`</span>
        </div>
      `);
    }
    out.echo(`        </div>
      </div>
    </section>


    `);
    out.echo(ct_c_block('m', r,    'เฉพาะ ' + cur['label'], fc));
    out.echo('    ');
    out.echo(ct_c_block('c', cRow, 'สะสมตั้งแต่เริ่มใช้ระบบ', fc));
    out.echo(`
    `);
    /**
     * ประโยคสรุป - ประกอบจากตัวเลขจริง เขียนเฉพาะสิ่งที่ข้อมูลรองรับ
     * กองที่ไม่มีไฟล์ตอบกลับต้องบอกตรง ๆ ว่ายังไม่รู้ผล ห้ามเดาว่าผ่านหรือตก
     */
    const say: string[] = [];
    if (r['cases_sent'] <= 0) {
      say.push('ยังไม่ได้ส่งเบิกใน ' + cur['label'] + ' จากผู้รับบริการ ' + number_format(r['cases_total']) + ' ' + ct_unit(fc)
             + (running ? ' (เดือนยังไม่ปิด การส่งตามหลังวันจำหน่ายเป็นเดือนเป็นเรื่องปกติ)' : ''));
    } else {
      if (pRow && cmpQty) {
        const d = r['cases_sent'] - pRow['cases_sent'];
        if (Math.abs(d) >= 1) say.push('เบิกได้' + (d > 0 ? 'เพิ่มขึ้น ' : 'ลดลง ') + number_format(Math.abs(d))
                                     + ' ' + ct_unit(fc) + ' จาก ' + (prev as Month)['label']);
      }
      if (fRate !== null) {
        let t = 'อัตราผ่าน ' + php_float_str(fRate) + '%';
        if (pRow) {
          const pr2 = rate(pRow);
          if (pr2 !== null) {
            const dd = round(fRate - pr2, 1);
            if (Math.abs(dd) >= 0.1) t += ' (' + (dd > 0 ? 'ดีขึ้น ' : 'ลดลง ') + number_format(Math.abs(dd), 1)
                                        + ' จุด จาก ' + (prev as Month)['label'] + ')';
          }
        }
        say.push(t);
      }
      if (fWait > 0) say.push('ยังรอผลตรวจอีก ' + number_format(fWait) + ' ' + ct_unit(fc));
      if (r['cases_c'] > 0) say.push('ติด C เป็นเงิน ' + ct_million(r['amount_c']) + ' ล้านบาท');
    }
    out.echo(`    <div class="takeaway">
      <span class="k">สรุป</span>
      <span>${say.length ? say.map((x) => h(x)).join(' &middot; ') : '-'}</span>
    </div>
  </section>
  `);
  }
  out.echo(`
`);
  /**
   * คลังคำอธิบาย - ซ่อนไว้ใน DOM แล้วให้ JS คัดลอกเข้าการ์ดตอนกดปุ่ม i
   *
   * ***ไม่ยัด JSON ลง attribute*** ข้อความไทยยาว ๆ มีอัญประกาศกับ &middot; ปนอยู่เยอะ
   * ใส่ใน data-* แล้วหลุดง่ายและดีบั๊กยาก เก็บเป็น HTML ปกติแล้วโคลนเอาตรงไปตรงมากว่า
   *
   * ***ต้องเป็น <template> ไม่ใช่ <div hidden>*** 2 พ.ย. 2569 รอบแรกใช้ div hidden
   * แล้วการ์ด #srcpop (position:fixed) ไม่ถูกวาดออกมาเลย ทั้งที่ getComputedStyle
   * บอก display:block / visible / rect ถูกต้องทุกค่า พอเอาบล็อกซ่อนออกการ์ดก็โผล่ทันที
   * <template> ไม่เข้า DOM tree ตั้งแต่ต้น จึงไปยุ่งกับการวาดของใครไม่ได้
   */
  const defs = ct_src_defs(h(cumLabel), h(cur['label']));
  for (const r2 of slideFunds) {
    const c2 = String(r2['fund']['code']);
    defs['fund_' + c2] = {
      't': 'ที่มาของตัวเลข &middot; ' + h(r2['fund']['name']),
      'r': ct_fund_src(c2),
      'w': '',
    };
    /* คำอธิบายกล่องเดียวกัน แต่เป็นของกองนี้ - คีย์ "<กล่อง>@<รหัสกอง>"
       ถ้าไม่มีคีย์นี้ JS จะตกกลับไปใช้ข้อความกลางเอง (ดู open() ท้ายไฟล์) */
    for (const [ck, val] of Object.entries(ct_chip_fund_rows(c2))) {
      if (defs[ck] === undefined || defs[ck] === null) continue;
      const v: SrcDef = { ...defs[ck], 'r': [...defs[ck].r] };   /* PORT: PHP คัดลอก array */
      v['t'] += ' &middot; ' + h(r2['fund']['name']);
      /* ค่าเป็นสตริง = แทนบรรทัด "แหล่ง" อย่างเดียว
         ค่าเป็น array = แทนบรรทัดแหล่ง แล้วต่อท้ายด้วยบรรทัดเฉพาะกองอีกชุด */
      if (typeof val === 'object') {
        v['r'] = ct_rows_src(v['r'], String(val['src'] ?? ''));
        for (const extra of (val['rows'] ?? [])) v['r'].push(extra);
      } else {
        v['r'] = ct_rows_src(v['r'], String(val));
      }
      defs[ck + '@' + c2] = v;
    }
  }
  out.echo(`<template id="srcdefs">
`);
  for (const [dk, dv] of Object.entries(defs)) {
    out.echo(`  <div data-k="${h(dk)}">
    <h4>${dv['t']}</h4>
    <dl>${dv['r'].map((dr) => `<dt>${h(dr[0])}</dt><dd>${dr[1]}</dd>`).join('')}</dl>
    ${dv['w'] !== '' ? `<p class="warn">${dv['w']}</p>` : ''}  </div>
`);
  }
  out.echo(PRESENT_TAIL);
  out.echo(ct_grid_panel());
  out.echo(`</body>
</html>
`);
};
export default page;
