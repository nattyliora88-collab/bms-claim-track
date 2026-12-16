/**
 * cron_sync.ts - ดึงข้อมูลจาก HOSxP อัตโนมัติ (สั่งจาก Task Scheduler)
 *
 * ใช้ตรรกะเดียวกับปุ่ม "ดึงจาก HOSxP -> ยืนยัน" ในหน้าเว็บทุกอย่าง
 * เขียนทับเฉพาะช่องที่ดึงอัตโนมัติได้ ช่องที่คีย์มือไม่ถูกแตะ
 *
 * วิธีใช้:
 *   node dist/cron_sync.js              -> เดือนที่ครอบวันนี้
 *   node dist/cron_sync.js 2569-09      -> ระบุเดือน
 *   node dist/cron_sync.js all          -> ทุกเดือนตั้งแต่วันเริ่มใช้ HOSxP XE
 *   node dist/cron_sync.js stale        -> เฉพาะเดือนที่ยังเป็นข้อมูลชุดเก่า (คนละเวอร์ชันกับโค้ด)
 *   node dist/cron_sync.js auto         -> โหมดของตัววนทุก 30 นาที (scripts/sync.cmd) ดูด้านล่าง
 *
 * ***โหมด auto*** (mazza 2 ธ.ค. 2569 "ให้มันเช็คข้อมูลเองโดยไม่ต้องกด sync")
 * ชุดนี้จะเอาไปใช้ที่ รพ. อื่นเพื่อเทียบกับ BMS Claim Fusion ที่อ่านสดจาก HOSxP
 * ถ้าต้องรอให้มีคนกด SYNC_ALL.bat ตัวเลขเดือนเก่าจะค้างแล้วเทียบกันไม่ได้
 *
 *   ทุกรอบ      เดือนนี้ + เดือนที่แล้ว + เดือนที่เป็นข้อมูลชุดเก่า (เหมือนไม่ใส่พารามิเตอร์)
 *   รอบกลางคืน  ช่วง 01:00-04:59 บวกเดือนเก่าที่ดึงครั้งล่าสุดเกิน CT_AUTO_FULL_HOURS ชั่วโมง
 *
 * ***ไม่ต้องเก็บหมุดว่า "ทำรอบเต็มไปแล้วหรือยัง"*** ใช้เวลาดึงล่าสุดใน sync_log ตัดสินเอง
 * รอบ 01:00 เดือนเก่าทุกเดือนเกิน 20 ชม. จึงถูกดึงครบ พอรอบ 01:30 มาถึงก็สดแล้ว เลยข้าม
 * วิธีนี้ทนไฟดับ / ปิดเครื่องข้ามวัน เพราะไม่ได้ผูกกับ "วันนี้ทำแล้วหรือยัง"
 *
 * ***กลางคืนเท่านั้น*** รอบเต็มยิง HOSxP หลายเดือนติดกัน ห้ามไปทับช่วงพีค 08:00-16:00
 *
 * รันจากเว็บไม่ได้ (กันคนเรียกมั่ว) - CLI เท่านั้น
 *
 * (ย้ายจาก cron_sync.php)
 */
import fs from 'node:fs';
import type Database from 'better-sqlite3';
import { CT_ROOT } from './lib/paths.js';
import { ct_db, ct_data_start, ct_month_calc_version, CT_CALC_VERSION } from './lib/db.js';
import { hx_close } from './lib/hosxp.js';
import { ct_compute, ct_apply, ct_month_for } from './lib/compute.js';
import { date, number_format, time, toFloat, toInt } from './lib/php.js';

type Db = Database.Database;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

/** ช่วงเวลาที่ยอมให้ทำรอบเก็บเดือนเก่า (ชั่วโมงแบบ 24 ชม. ปลายทางรวมด้วย) */
const CT_AUTO_FULL_FROM  = 1;
const CT_AUTO_FULL_TO    = 4;
/** เดือนเก่าที่ดึงล่าสุดเกินกี่ชั่วโมงจึงถือว่าถึงรอบ (น้อยกว่า 24 เพื่อไม่ให้เลื่อนวันไปเรื่อย ๆ) */
const CT_AUTO_FULL_HOURS = 20;

/* PORT: `if (PHP_SAPI !== 'cli') { http_response_code(403); exit(...); }` ตัดออก
   ไฟล์นี้เป็นโปรแกรม command line ของ Node อยู่แล้ว ไม่มีทางเรียกผ่านเว็บ */

const t0  = performance.now();
const now = date('Y-m-d H:i:s');   /* PORT: ของเดิมตั้งไว้แต่ไม่ได้ใช้ - คงไว้ให้เทียบบรรทัดได้ */
void now;
const pdo = ct_db();

function say(s: string): void { process.stdout.write(date('H:i:s') + `  ${s}\n`); }

/** PHP trim() ตัดเฉพาะ " \t\n\r\0\x0B" */
function ptrim(s: string): string {
  return s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
}

/**
 * ***กันดึงซ้อนกัน*** (mazza 11 ธ.ค. 2569 "กด SYNC_ALL แล้วนานมาก ... ไม่กระทบหน้างาน")
 *
 * ตัววนทุก 30 นาที (scripts\sync.cmd -> โหมด auto) กับ SYNC_ALL.bat (โหมด all)
 * เป็นคนละ process ถ้าชนกันจะยิง HOSxP พร้อมกันสองชุด และแย่งเขียน SQLite ไฟล์เดียวกัน
 * วัดจาก tmp\sync.log วันที่ 11 ธ.ค. 69 รอบอัตโนมัติยืดจาก 299 เป็น 389 วินาที
 * ระหว่างที่ SYNC_ALL ทำงานอยู่ (ช้าลง 30% ทั้งที่ดึงเดือนเดิม)
 *
 * กติกา
 *   งานที่คนสั่งเอง (all / stale / ระบุเดือน)  ยึดล็อกแล้วทำเลย ถือว่าสำคัญกว่า
 *   รอบอัตโนมัติ (auto)                        เจอล็อกของคนอื่น = ข้ามรอบนี้ ไม่ต้องรอ
 *                                              อีก 30 นาทีก็มาใหม่ ไม่มีอะไรเสียหาย
 *
 * ***ล็อกเป็นไฟล์ text ข้าง ๆ ฐาน ไม่ใช่ตารางในฐาน*** ฐานเปิดข้ามเครื่องไม่ได้ (WAL)
 * แต่ไฟล์ธรรมดาอ่าน/เขียนผ่านแชร์ได้ จะได้ปลดล็อกจากเครื่องอื่นตอนฉุกเฉินได้ด้วย
 * หมดอายุใน CT_SYNC_LOCK_MIN นาที และต่ออายุทุกเดือนที่ดึงเสร็จ -> ไฟดับกลางคันไม่ค้าง
 */
const CT_SYNC_LOCK_MIN = 30;
function ct_sync_lock_path(): string { return CT_ROOT + '/data/sync.lock'; }

/** ใครถืออยู่ ('' = ว่าง) · ล็อกที่เกินอายุถือว่าเจ้าของตายไปแล้ว เก็บกวาดให้เลย */
function ct_sync_lock_owner(): string {
  const f = ct_sync_lock_path();
  let st: fs.Stats;
  try { st = fs.statSync(f); } catch { return ''; }
  if (!st.isFile()) return '';
  const t = Math.floor(st.mtimeMs / 1000);
  if (t <= 0 || t < time() - CT_SYNC_LOCK_MIN * 60) { try { fs.unlinkSync(f); } catch { /* @unlink */ } return ''; }
  try { return ptrim(fs.readFileSync(f, 'utf8')); } catch { return ''; }
}
function ct_sync_lock_take(who: string): void {
  try { fs.writeFileSync(ct_sync_lock_path(), who + ' | pid ' + process.pid + ' | ' + date('Y-m-d H:i:s')); } catch { /* @file_put_contents */ }
}
function ct_sync_lock_touch(): void {
  /* touch() ของ PHP สร้างไฟล์ให้ถ้ายังไม่มี */
  const f = ct_sync_lock_path();
  try { fs.closeSync(fs.openSync(f, 'a')); const d = new Date(); fs.utimesSync(f, d, d); } catch { /* @touch */ }
}

/** ***ปลดเฉพาะล็อกของตัวเอง*** ถ้าระหว่างนั้นมีคนกด SYNC_ALL แล้วยึดไป อย่าไปปลดให้เขา */
function ct_sync_lock_free(): void {
  if (ct_sync_lock_owner().includes('pid ' + process.pid + ' ')) { try { fs.unlinkSync(ct_sync_lock_path()); } catch { /* @unlink */ } }
}

/** เดือนที่ข้อมูลในฐานถูกดึงด้วยโค้ดคนละเวอร์ชันกับตอนนี้ (รวมเดือนที่ยังไม่เคยดึง) */
function ct_stale_months(pdo: Db): Row[] {
  const all = pdo.prepare("SELECT * FROM months WHERE date_from <> '' AND date_from <= '"
                       + date('Y-m-d') + "' ORDER BY sort_key").all() as Row[];
  const out: Row[] = [];
  for (const m of all) if (ct_month_calc_version(pdo, m.id) !== CT_CALC_VERSION) out.push(m);
  return out;
}

/**
 * เวลาท้องถิ่นจากนาฬิกาของฐาน (ชุดเดียวกับที่ sync_log.ran_at ใช้)
 * $shift = ตัวปรับของ SQLite เช่น '-20 hours' · ว่าง = เวลาตอนนี้
 */
function ct_now_local(pdo: Db, shift = ''): string {
  const st = pdo.prepare("SELECT datetime('now','localtime'" + (shift === '' ? '' : ',?') + ')');
  return String(st.pluck().get(...(shift === '' ? [] : [shift])) ?? '');
}

/**
 * เดือนที่ "ถึงรอบเก็บกลางคืน" - ดึงครั้งล่าสุดเกิน CT_AUTO_FULL_HOURS ชั่วโมง
 * (ยังไม่เคยดึงเลยก็นับด้วย - รพ. ที่เพิ่งติดตั้งจะได้ครบตั้งแต่คืนแรก)
 *
 * ***ใช้นาฬิกาของ SQLite ไม่ใช่ของ PHP*** ran_at เขียนด้วย datetime('now','localtime')
 * ถ้า php.ini ของ รพ. ปลายทางตั้ง date.timezone ไว้คนละเขตกับเครื่อง เวลาสองชุดจะ
 * เหลื่อมกันเป็นชั่วโมง แล้วรอบกลางคืนไปยิง HOSxP ตอนกลางวันโดยไม่มีใครรู้
 * เทียบด้วยนาฬิกาตัวเดียวกับที่ใช้บันทึกเสมอ จะได้ไม่ขึ้นกับ php.ini
 */
function ct_months_due(pdo: Db): Row[] {
  const cut = ct_now_local(pdo, '-' + CT_AUTO_FULL_HOURS + ' hours');
  let last: Record<string, unknown> = {};
  try {
    last = Object.fromEntries(pdo.prepare('SELECT month_code, MAX(ran_at) FROM sync_log GROUP BY month_code')
                    .raw().all() as [string, unknown][]);
  } catch { last = {}; }
  const st = pdo.prepare("SELECT * FROM months WHERE date_from <> '' AND date_from <= ? ORDER BY sort_key");
  const out: Row[] = [];
  for (const m of st.all(date('Y-m-d')) as Row[]) {
    const at = String(last[String(m.code)] ?? '');
    if (at === '' || at < cut) out.push(m);
  }
  return out;
}

/** strcmp() - เทียบไบต์ UTF-8 แบบ PHP */
function strcmp(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/* PORT: exit() ของ PHP -> ปิดคอนเนคชัน HOSxP ก่อน แล้วค่อยออก (pool ค้างไว้โปรเซสจะไม่จบเอง) */
async function main(): Promise<number> {
  const arg   = process.argv[2] ?? '';
  const auto  = (arg === 'auto');
  const START = ct_data_start();

  /* ---------- กันดึงซ้อนกัน (ดูคำอธิบายข้างบน) ---------- */
  const lockBy = ct_sync_lock_owner();
  if (auto && lockBy !== '') {
    say('ข้ามรอบนี้ - มีตัวดึงข้อมูลอีกชุดทำงานอยู่ (' + lockBy + ')');
    return 0;
  }
  ct_sync_lock_take(auto ? 'auto' : (arg === '' ? 'manual' : arg));
  /* register_shutdown_function -> process 'exit' (ทำงานทั้งตอนจบปกติ / process.exit / error ที่ไม่มีใครจับ) */
  process.on('exit', ct_sync_lock_free);
  if (!auto && lockBy !== '') say('หมายเหตุ: ยึดคิวจาก ' + lockBy + ' (งานที่สั่งเองมาก่อน)');

  // ---------- เลือกเดือนที่จะดึง ----------
  let months: Row[] = [];
  if (arg === 'all') {
    /**
     * ***เลิกตัดที่ 45 วันแล้ว*** (3 พ.ย. 2569)
     * ของเดิมตัดเดือนที่จบไปเกิน 45 วันทิ้ง เพราะคิดว่าข้อมูลนิ่งแล้ว ซึ่งไม่จริง
     *   - ไฟล์ REP / STM ของ สปสช. ทยอยเข้าข้ามไตรมาส
     *   - ทุกครั้งที่แก้นิยามกล่อง เดือนเก่าต้องคิดใหม่หมด
     * ผลคือ ส.ค. 69 ค้างที่ค่าเก่าตลอด ต้องทำ SYNC_AUG.bat มากดเอง (2 รอบแล้ว)
     * ตอนนี้ "all" = ทุกเดือนตั้งแต่วันเริ่มใช้ HOSxP จนถึงเดือนปัจจุบัน
     */
    const st = pdo.prepare("SELECT * FROM months WHERE date_from <> '' AND date_from <= ? ORDER BY sort_key");
    months = st.all(date('Y-m-d')) as Row[];
  } else if (arg === 'stale') {
    months = ct_stale_months(pdo);
    if (!months.length) { say('ทุกเดือนเป็นข้อมูลชุดล่าสุด (' + CT_CALC_VERSION + ') อยู่แล้ว ไม่ต้องดึง'); return 0; }
  } else if (arg !== '' && !auto) {
    const st = pdo.prepare('SELECT * FROM months WHERE code = ?');
    const m = st.get(arg) as Row | undefined;
    if (m) months.push(m);
  } else {
    /**
     * ไม่ระบุเดือน = เดือนนี้ + เดือนที่แล้ว
     *
     * ***ห้ามเอาเดือนที่แล้วออก*** การส่งเบิกตามหลังวันจำหน่ายเป็นเดือน
     * เคสที่จำหน่ายเดือนนี้เพิ่งส่งไปหยิบมือ ส่วนที่กำลังส่งกันจริงและผลตอบกลับ
     * ที่ทยอยเข้ามา เป็นของเดือนที่แล้วเกือบทั้งหมด
     *
     * 28 ก.ย. 2569: เดิมดึงแต่เดือนปัจจุบัน เดือน ส.ค. เลยค้างที่ค่าเก่าตลอด
     * อัปโค้ดใหม่ไปแล้วตัวเลขก็ยังไม่ขึ้น เพราะไม่มีใครสั่งดึง ส.ค. ให้
     * (ตัวนี้รันคนละ process กับตัวเว็บ ดึง 2 เดือนไม่ได้ทำให้คนอื่นเปิดหน้าเว็บช้า)
     */
    const cur = ct_month_for(pdo, date('Y-m-d'));
    if (cur) {
      // หยิบเดือนก่อนหน้าจากลำดับ ไม่ใช่จากวันที่
      // เดือนแรกเริ่มวันที่ 8 (วัน go-live) เอาวันที่ 1 ไปถามจะหาไม่เจอ
      const st = pdo.prepare(`SELECT * FROM months
                             WHERE date_from <> '' AND sort_key < ?
                             ORDER BY sort_key DESC LIMIT 1`);
      const prev = st.get(cur.sort_key) as Row | undefined;
      if (prev) months.push(prev);
      months.push(cur);
    }
    /**
     * ***บวกเดือนที่ยังเป็นข้อมูลชุดเก่าเข้าไปด้วย*** (3 พ.ย. 2569)
     * แก้นิยามกล่องทีไร เดือนเก่าก็ค้างที่ค่าเดิมทุกที ช่องที่เพิ่งเพิ่มขึ้น 0
     * แล้วต้องมานั่งไล่ว่าทำไม - ให้ตัวดึงอัตโนมัติเก็บกวาดให้เองไปเลย
     * รอบแรกหลังอัปเวอร์ชันจะนานหน่อย (ทุกเดือน) รอบต่อ ๆ ไปก็เหลือ 2 เดือนเหมือนเดิม
     */
    let extra = ct_stale_months(pdo);

    /**
     * ***รอบเก็บเดือนเก่ากลางคืน*** (โหมด auto เท่านั้น - ดูหัวไฟล์)
     * เดือนเก่าที่ข้อมูลไม่ stale ก็ยังต้องดึงซ้ำ เพราะ REP / STM / ใบแจ้งยอด
     * ทยอยเข้ามาเรื่อย ๆ ข้ามไตรมาส ตัวเลขเดือนที่จบไปแล้วจึงยังขยับได้
     */
    if (auto) {
      const h = toInt(ct_now_local(pdo).substring(11, 13));   /* ชั่วโมงจากนาฬิกาของฐาน ไม่ใช่ของ PHP */
      if (h >= CT_AUTO_FULL_FROM && h <= CT_AUTO_FULL_TO) {
        const due = ct_months_due(pdo);
        if (due.length) say('รอบเก็บเดือนเก่า (' + due.length + ' เดือน ที่ดึงล่าสุดเกิน '
                            + CT_AUTO_FULL_HOURS + ' ชม.)');
        extra = [...extra, ...due];
      }
    }

    for (const m2 of extra) {
      let dup = false;
      for (const m3 of months) if (toInt(m3.id) === toInt(m2.id)) { dup = true; break; }
      if (!dup) months.push(m2);
    }
    months.sort((a, b) => strcmp(String(a.sort_key), String(b.sort_key)));
  }

  if (!months.length) { say('ไม่พบเดือนที่จะดึง (ระบุรหัสเดือน เช่น 2569-08)'); return 1; }

  let fail = 0;
  for (const month of months) {
    let qFrom = String(month.date_from ?? '');
    const qTo = String(month.date_to ?? '');
    if (qFrom === '' || qTo === '') { say(`ข้าม ${month.label} - ยังไม่ได้ตั้งช่วงวันที่`); continue; }
    if (START !== '' && qTo < START) { say(`ข้าม ${month.label} - อยู่ก่อนวันเริ่มใช้ HOSxP XE`); continue; }
    if (START !== '' && qFrom < START) qFrom = START;

    say(`เริ่มดึง ${month.label} (${qFrom} ถึง ${qTo})`);
    try {
      const res = await ct_compute(pdo, qFrom, qTo);
      const n   = ct_apply(pdo, month, res, qFrom, qTo, '(อัตโนมัติ)');

      let c = 0; let a = 0.0; let s = 0.0;
      for (const v of Object.values(res.funds as Record<string, Row>)) {
        c += toFloat(v.cases); a += toFloat(v.amount);
        s += toFloat(v.amount_sent ?? 0);
      }
      /* PORT: sprintf('%.1f') -> number_format(x, 1, '.', '') (ต่างกันได้เฉพาะค่าที่ลงครึ่งพอดี - แค่เวลาที่ใช้) */
      say(`  เสร็จ ${n} กองทุน | ${number_format(c)} เคส | ยอดเรียกเก็บ ${number_format(a, 2)} | ส่งเบิกแล้ว ${number_format(s, 2)} | ${number_format(res.took, 1, '.', '')} วิ`);
    } catch (e) {
      fail++;
      say('  ล้มเหลว: ' + (e instanceof Error ? e.message : String(e)));
    }
    ct_sync_lock_touch();   /* ต่ออายุล็อก - เดือนที่ดึงนานกว่าอายุล็อกจะได้ไม่โดนแย่ง */
  }

  say(`จบ (${number_format((performance.now() - t0) / 1000, 1, '.', '')} วินาที)` + (fail ? ` - ล้มเหลว ${fail} เดือน` : ''));
  return fail ? 1 : 0;
}

/* PORT: set_time_limit(0) / ignore_user_abort(true) ไม่มีใน Node - โปรเซส command line ไม่มีเพดานเวลา
   และไม่มีผู้ใช้เว็บที่จะกดยกเลิกกลางคัน */
main().then(
  async (code) => { await hx_close(); process.exit(code); },
  async (e) => {
    /* PHP: error ที่ไม่มีใครจับ = Fatal error แล้วออกด้วยรหัส 255 (shutdown function ยังทำงาน) */
    process.stderr.write(String(e instanceof Error ? (e.stack ?? e.message) : e) + '\n');
    await hx_close();
    process.exit(255);
  });
