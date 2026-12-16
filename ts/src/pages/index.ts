/**
 * โหมดดึงสดตามช่วงวันที่ยิง HOSxP จริง ใช้เวลา 60-140 วินาทีต่อเดือน
 * php.ini บางเครื่องตั้ง max_execution_time = 60 -> หน้าขาวกลางคัน ไม่บอกอะไรเลย
 * (29 ก.ย. 2569 เจอตอนทดสอบบน XAMPP - php.ini ของชุดพกพาตั้ง 0 ไว้อยู่แล้ว)
 * โหมดรายเดือน/รวมเดือนอ่าน SQLite อย่างเดียว บรรทัดนี้ไม่มีผลอะไรกับมัน
 *
 * PORT: @set_time_limit(0) ตัดออก - Node ไม่มีเวลาจำกัดต่อคำขอ
 */
import type { Page } from '../web/page.js';
import type { PhpVal } from '../web/phpreq.js';
import { str } from '../web/phpreq.js';
import { auth_display_name, auth_user } from '../lib/auth.js';
import {
  ct_db, ct_data_start, ct_months_rows, ct_months_summary, ct_month_rows, ct_sum_rows, ct_columns, ct_groups,
  ct_setting, ct_asset, ct_is_admin, ct_million, ct_num, CT_VERSION, CT_VERSION_DATE,
} from '../lib/db.js';
import { ct_fund_grid } from '../lib/grid.js';
import { ct_compute, ct_rows_from_compute } from '../lib/compute.js';
import { date, h, number_format, parseYmd, php_float_str, round, strtotime, time, toFloat, toInt, urlencode } from '../lib/php.js';

type Row = Record<string, any>;

/* PORT: trim() ของ PHP ตัดเฉพาะ " \t\n\r\0\x0B" (String.trim() ของ JS กินช่องว่าง Unicode ด้วย) */
const ptrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

/**
 * PORT: เทียบสตริงแบบ PHP 8 (`<` `>` `<=` `>=` ของสตริงสองตัว)
 * ถ้าเป็นสตริงตัวเลขทั้งคู่ PHP เทียบเป็นตัวเลข ไม่งั้นเทียบไบต์ (strcmp) - คืน -1 / 0 / 1
 */
const NUMERIC = /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\v\f]*$/;
function pcmp(a: unknown, b: unknown): number {
  const x = String(a ?? ''), y = String(b ?? '');
  if (NUMERIC.test(x) && NUMERIC.test(y)) {
    const p = Number(x.trim()), q = Number(y.trim());
    return p < q ? -1 : p > q ? 1 : 0;
  }
  return Math.sign(Buffer.compare(Buffer.from(x, 'utf8'), Buffer.from(y, 'utf8')));
}

/** PORT: <?= $float ?> = (string)$float */
const pf = (n: number): string => php_float_str(n);

/** PHP (int) ของค่าจาก $_GET - array ว่าง = 0, array มีของ = 1 */
const intGet = (v: PhpVal | undefined): number =>
  typeof v === 'object' && v !== null ? (Object.keys(v).length ? 1 : 0) : toInt(v ?? 0);

/** date('Y-m-d', strtotime($d . ' +1 day')) - แปลงไม่ได้ = date('Y-m-d', false) */
function nextDay(d: string): string {
  const t = parseYmd(d);
  if (!t) return date('Y-m-d', new Date(0));
  t.setDate(t.getDate() + 1);
  return date('Y-m-d', t);
}

const page: Page = async (req, out) => {
  const e = (s: string | number) => out.echo(s);

  const pdo    = ct_db();
  const months = pdo.prepare('SELECT * FROM months ORDER BY sort_key').all() as Row[];

  const code = req.get['m'] !== undefined ? req.get['m'] : '';
  let cur: Row | null = null;
  for (const m of months) if (m['code'] === code) cur = m;
  // ไม่ได้ระบุเดือนมา -> เปิดที่เดือนล่าสุดที่ "เริ่มแล้ว" ไม่ใช่เดือนอนาคตที่ยังว่าง
  if (!cur) {
    const today = date('Y-m-d');
    for (const m of months) if (m['date_from'] === '' || pcmp(m['date_from'], today) <= 0) cur = m;
    if (!cur) cur = months[0];
  }
  const c: Row = cur as Row;
  const isFuture = (c['date_from'] !== '' && pcmp(c['date_from'], date('Y-m-d')) > 0);

  /**
   * ---------- โหมดรวมหลายเดือน: ?mf=2569-08&mt=2569-09 ----------
   * อ่านจากค่าที่ sync ไว้แล้วบวกกัน ขึ้นทันที ไม่ยิง HOSxP
   * (โหมดช่วงวันที่ข้างล่างดึงสด ซึ่ง 2 เดือนใช้ 137 วินาที - ดูเหตุผลเต็มที่ ct_months_rows)
   */
  let gMf  = ptrim(str(req.get['mf']));
  let gMt  = ptrim(str(req.get['mt']));
  let mspan: Row[] | null = null;
  if (gMf !== '' && gMt !== '') {
    if (pcmp(gMf, gMt) > 0) { const tmp = gMf; gMf = gMt; gMt = tmp; }
    const pick: Row[] = [];
    for (const m of months) if (pcmp(m['code'], gMf) >= 0 && pcmp(m['code'], gMt) <= 0) pick.push(m);
    if (pick.length > 1) mspan = pick;   // เดือนเดียว = ใช้แท็บปกติอยู่แล้ว ไม่ต้องเข้าโหมดนี้
  }

  // ---------- โหมดแสดงข้อมูลตามช่วงวันที่: ดึงจาก HOSxP ตรง ๆ ไม่แตะข้อมูลที่บันทึกไว้ ----------
  const ymd   = /^\d{4}-\d{2}-\d{2}$/;
  const gFrom = ptrim(str(req.get['from']));
  const gTo   = ptrim(str(req.get['to']));

  /**
   * ช่วงวันที่ที่ใส่มา "พอดีกับเดือนเต็ม ๆ" ไหม (เช่น 8 ส.ค. ถึง 30 ก.ย. = ส.ค. + ก.ย. พอดี)
   * ถ้าพอดี ใช้ค่าที่ sync ไว้บวกกันแทน ได้ผลเท่ากันแต่ขึ้นทันที
   *
   * ทำไมต้องมี: ตอนแรกไปเพิ่มช่อง "รวมหลายเดือน" แยกอีกช่อง แต่คนใช้ก็ยังกรอกช่องวันที่
   * ตามความเคยชิน แล้วก็รอ 137 วินาทีเหมือนเดิม - แก้ที่ช่องเดิมให้ฉลาดขึ้นตรงกว่า
   * (28 ก.ย. 2569 mazza บอก "ยังนานอยู่นะครับ")
   */
  if (!mspan && ymd.test(gFrom) && ymd.test(gTo) && pcmp(gFrom, gTo) <= 0) {
    const fit: Row[] = [];
    for (const m of months) {
      if (m['date_from'] === '' || m['date_to'] === '') continue;
      if (pcmp(m['date_from'], gFrom) >= 0 && pcmp(m['date_to'], gTo) <= 0) fit.push(m);
    }
    // ต้องคลุมตั้งแต่วันแรกถึงวันสุดท้ายพอดี และเดือนต้องต่อกันไม่มีรู
    if (fit.length > 1
        && fit[0]['date_from'] === gFrom
        && fit[fit.length - 1]['date_to'] === gTo) {
      let gap = false;
      for (let i = 1; i < fit.length; i++) {
        if (nextDay(String(fit[i - 1]['date_to'])) !== fit[i]['date_from']) { gap = true; break; }
      }
      if (!gap) {
        mspan = fit;
        gMf   = fit[0]['code'];
        gMt   = fit[fit.length - 1]['code'];
      }
    }
  }

  let live = !mspan                                   // อยู่โหมดรวมเดือน ไม่ต้องดึงสด
          && (ymd.test(gFrom) && ymd.test(gTo) && pcmp(gFrom, gTo) <= 0)
          && (gFrom !== c['date_from'] || gTo !== c['date_to']);
  let liveErr = '';

  let rows: Row[] = [];
  let sm: Row = {};
  let lFrom = '', lTo = '';
  let clampLive = false;
  let tookLive = 0;
  if (live) {
    lFrom = gFrom; lTo = gTo;
    clampLive = false;
    const s0 = ct_data_start();
    if (s0 !== '' && pcmp(lFrom, s0) < 0) { lFrom = s0; clampLive = true; }
    try {
      const res = await ct_compute(pdo, lFrom, lTo);
      rows = ct_rows_from_compute(pdo, res);
      sm   = { 'cash_received':     res['pay']['received'],
               'cash_pending':      res['pay']['pending'],
               'cash_pending_opd':  res['pay']['pending_opd'],
               'cash_pending_ipd':  res['pay']['pending_ipd'],
               'total_revenue': 0, 'updated_at': null };
      tookLive = res['took'];
    } catch (err) {
      liveErr = err instanceof Error ? err.message : String(err);
      live    = false;
    }
  }

  if (!live && mspan) {
    const ids = mspan.map((m) => m['id']);
    rows = ct_months_rows(pdo, ids);
    sm   = ct_months_summary(pdo, ids) as unknown as Row;
  } else if (!live) {
    rows = ct_month_rows(pdo, c['id']);
    const r = pdo.prepare('SELECT * FROM month_summary WHERE month_id = ?').get(c['id']) as Row | undefined;
    sm = r ?? { 'cash_received': 0, 'cash_pending': 0, 'total_revenue': 0, 'updated_at': null };
  }

  const sumOPD = ct_sum_rows(rows, 'OPD');
  const sumIPD = ct_sum_rows(rows, 'IPD');
  const sumAll = ct_sum_rows(rows);

  let COLS     = ct_columns();
  const GROUPS = ct_groups();

  /**
   * ซ่อนคอลัมน์ที่ไม่มีข้อมูลเลยทั้งตาราง
   *
   * ตารางมี 15 คอลัมน์ ทุกช่อง nowrap + ตัวเลขเงิน 14 หลัก รวมแล้วกว้างเกินจอ
   * คอลัมน์ท้ายสุดเลยโดนตัดหายไป ต้องลากแถบเลื่อนตามหา (28 ก.ย. 2569 mazza แจ้ง)
   * ยอดอุทธรณ์กับไม่ประสงค์เบิกเป็นช่องคีย์มือ ปกติว่างทั้งเดือน ตัดออกได้ที่ 2 คอลัมน์
   *
   * ซ่อนเฉพาะ 2 ตัวนี้ ไม่ทำกับคอลัมน์อื่น เพราะ "ผ่าน 0" ของเดือนที่ยังไม่มีใครตอบกลับ
   * เป็นข้อมูลที่ต้องเห็น ไม่ใช่ช่องที่ไม่ได้ใช้
   */
  const optional = ['amount_appeal', 'amount_nowish'];
  // ?full=1 = โชว์ทุกคอลัมน์ ต้องมีไว้ ไม่งั้นจะคีย์ยอดอุทธรณ์ครั้งแรกไม่ได้เลย
  // (ช่องจะโผล่ก็ต่อเมื่อมีค่าแล้ว แต่จะมีค่าได้ก็ต้องคีย์ก่อน)
  const showAll = req.get['full'] !== undefined && req.get['full'] !== '0';
  const hidden: string[] = [];
  if (!showAll) {
    for (const k of optional) if (Math.abs(toFloat(sumAll[k] ?? 0)) < 0.005) hidden.push(k);
    if (hidden.length) COLS = COLS.filter((col) => !hidden.includes(col[0]));
  }

  // เดือนที่จบก่อนวันเริ่มใช้ HOSxP = ข้อมูลระบบเดิม ดึงอัตโนมัติไม่ได้ ต้องคีย์มือ
  const START    = ct_data_start();
  const isLegacy = (START !== '' && c['date_to'] !== '' && pcmp(c['date_to'], START) < 0);
  const hospital = ct_setting('hospital_name');

  const pct = (part: number, whole: unknown): number => {
    const w = toFloat(whole);
    return w > 0 ? round(part * 100 / w, 1) : 0;
  };

  // ป้ายช่วงเวลาบนหัวเรื่อง - โหมดรวมเดือนใช้ "เดือนแรก - เดือนสุดท้าย"
  const periodTxt = mspan ? mspan[0]['period'] + ' - ' + mspan[mspan.length - 1]['period'] : c['period'];
  const labelTxt  = mspan ? mspan[0]['label']  + ' - ' + mspan[mspan.length - 1]['label']  : c['label'];

  e(`<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ติดตามการส่งเบิกตามกองทุน - ${h(labelTxt)}</title>
<link rel="stylesheet" href="${ct_asset('assets/style.css')}">
</head>
<body>

<header class="topbar">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>ติดตามการส่งเบิกตามกองทุน${hospital !== '' ? ' &middot; ' + h(hospital) : ''}</h1>
        <p class="sub">สรุปการส่งเบิกประจำเดือน ${h(periodTxt)}          <span class="verbadge" title="เวอร์ชันของโค้ดบนเครื่องนี้ - ใช้เช็คว่าอัปเดตแล้วหรือยัง">${CT_VERSION}</span></p>
      </div>
    </div>
    `);
  /**
   * ***ซ่อนปุ่มที่ไม่ได้ใช้บนแถบหัว*** (mazza 7 พ.ย. 2569 "เอาซ่อนไปเลยครับไม่ได้ใช้")
   *   แก้ไขข้อมูล · นำเข้าไฟล์ส่งเบิก · ใบแจ้งยอด สกส. · ผลตอบกลับ REP
   * ซ่อนอย่างเดียว ไม่ได้ลบ ตัวหน้าเองยังเปิดตรง ๆ ด้วย URL ได้อยู่
   * (import.php ยังเข้าได้จากหน้า sync.php · rep.php ยังเข้าได้จากหน้าติด C)
   * เปลี่ยนเป็น true เมื่อไหร่ ปุ่มกลับมาครบทันที
   */
  const showExtraNav = false as boolean;
  e(`    <div class="topbar-act">
      `);
  if (!isLegacy) e(`        <a class="btn ghost" href="sync.php?m=${urlencode(c['code'])}">ดึงจาก HOSxP</a>
      `);
  e('      ');
  if (showExtraNav && !mspan) { /* โหมดรวมเดือน แก้ไม่ได้ - ถ้าบันทึกจะเอายอดรวมไปทับเดือนเดียว */
    e(`        <button type="button" class="btn ghost" id="btnEdit">แก้ไขข้อมูล</button>
      `);
  }
  e(`      <button type="button" class="btn solid hide" id="btnSave">บันทึก</button>
      <button type="button" class="btn ghost hide" id="btnCancel">ยกเลิก</button>
      <button type="button" class="btn ghost" onclick="window.print()">พิมพ์ / PDF</button>
      ${showExtraNav ? '<a class="btn ghost" href="import.php">นำเข้าไฟล์ส่งเบิก</a>' : ''}      <a class="btn ghost" href="present.php">สรุปภาพรวมทุกกองทุน</a>
      <a class="btn ghost" href="compare.php">เทียบรายเดือน</a>
      `);
  if (showExtraNav) e(`        <a class="btn ghost" href="stm.php">ใบแจ้งยอด สกส.</a>
        <a class="btn ghost" href="rep.php">ผลตอบกลับ REP</a>
      `);
  e(`      <a class="btn ghost" href="cdetail.php">ติด C และสาเหตุ</a>
      ${ct_is_admin() ? '<a class="btn ghost" href="setup.php">ตั้งค่า</a>' : ''}      <span class="who">${h(auth_display_name(auth_user(req.session)))}</span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<nav class="wrap tabs">
  `);
  for (const m of months) {
    const on  = m['code'] === c['code'];
    const old = (START !== '' && m['date_to'] !== '' && pcmp(m['date_to'], START) < 0);
    e(`    <a class="tab ${on && !live && !mspan ? 'on' : ''} ${old ? 'legacy' : ''}" href="?m=${urlencode(m['code'])}"
       ${old ? 'title="ข้อมูลระบบเดิม - คีย์มือ"' : ''}>${h(m['label'])}</a>
  `);
  }
  e(`
  <form class="range" method="get">
    <label>รวมหลายเดือน</label>
    <select name="mf">
      `);
  for (const m of months) e(`        <option value="${h(m['code'])}"${mspan && m['code'] === gMf ? ' selected' : ''}>${h(m['label'])}</option>
      `);
  e(`    </select>
    <span>ถึง</span>
    <select name="mt">
      `);
  for (const m of months) e(`        <option value="${h(m['code'])}"${mspan && m['code'] === gMt ? ' selected' : ''}>${h(m['label'])}</option>
      `);
  e(`    </select>
    <button class="btn mini" type="submit">รวมให้ดู</button>
    ${mspan ? `<a class="btn mini plain" href="?m=${urlencode(c['code'])}">กลับรายเดือน</a>` : ''}  </form>

  <form class="range" method="get">
    <input type="hidden" name="m" value="${h(c['code'])}">
    <label>ช่วงวันที่เอง</label>
    <input type="date" name="from" value="${h(live ? gFrom : c['date_from'])}">
    <span>ถึง</span>
    <input type="date" name="to" value="${h(live ? gTo : c['date_to'])}">
    <button class="btn mini" type="submit" title="ถ้าช่วงวันที่ตรงกับเดือนเต็ม ๆ จะขึ้นทันที ถ้าไม่ตรงต้องดึงสดจาก HOSxP ราว 1-2 นาทีต่อเดือน">แสดงข้อมูล</button>
    ${live ? `<a class="btn mini plain" href="?m=${urlencode(c['code'])}">กลับที่บันทึกไว้</a>` : ''}  </form>
</nav>

<main class="wrap">
  `);
  if (req.get['synced'] !== undefined) e(`    <p class="flash">ดึงข้อมูลจาก HOSxP แล้ว ${intGet(req.get['synced'])} กองทุน (จำนวนเคสทั้งหมด + ยอดเงินทั้งหมดใน HOSxP)</p>
  `);
  e('  ');
  if (liveErr !== '' && liveErr !== '0') e(`    <p class="legacy-note">ดึงสดไม่สำเร็จ: ${h(liveErr)} &mdash; แสดงข้อมูลที่บันทึกไว้แทน</p>
  `);
  e('  ');
  if (live) {
    e(`    <p class="live-note"><b>แสดงข้อมูลตามช่วงวันที่</b> ${h(lFrom)} ถึง ${h(lTo)}      &mdash; ดึงจาก HOSxP ตรง ๆ (${number_format(tookLive, 1)} วินาที) <b>ยังไม่ได้บันทึก</b>
      ช่องที่คีย์มือไว้จะไม่ขึ้นในโหมดนี้
      ${clampLive ? `<br>ตัดช่วงให้เริ่มที่ ${ct_data_start()} (วันเริ่มใช้ HOSxP XE)` : ''}    </p>
  `);
  }
  e('  ');
  if (isLegacy && !live) {
    e(`    <p class="legacy-note">เดือนนี้เป็นข้อมูล<b>ระบบเดิม</b> (ก่อนขึ้น HOSxP XE วันที่ ${h(START)}) ดึงอัตโนมัติไม่ได้ ตัวเลขมาจากการคีย์มือ</p>
  `);
  } else if (isFuture) {
    e(`    <p class="legacy-note">เดือนนี้<b>ยังไม่ถึง</b> (เริ่ม ${h(c['date_from'])}) เตรียมช่องไว้ล่วงหน้า ยังไม่มีข้อมูล</p>
  `);
  } else if (mspan) {
    e(`    <p class="live-note"><b>รวม ${mspan.length} เดือน</b>
      ${h(mspan[0]['label'])} ถึง ${h(mspan[mspan.length - 1]['label'])}      &mdash; บวกจากค่าที่ดึงไว้ล่าสุดของแต่ละเดือน ไม่ได้ยิง HOSxP ใหม่ จึงขึ้นทันที
      <b>แก้ไขตัวเลขในโหมดนี้ไม่ได้</b> ถ้าจะแก้ให้กลับไปที่แท็บรายเดือน</p>
  `);
  } else if (sumAll['cases_total'] == 0 && sumAll['amount_hosxp'] == 0) {
    e(`    <p class="legacy-note">เดือนนี้ยังไม่มีข้อมูล &mdash; กด <b>"ดึงจาก HOSxP"</b> ด้านบนเพื่อดึงจำนวนเคสและยอดเงิน</p>
  `);
  }
  e(`
  ${ct_fund_grid(rows, live ? (lFrom + ' ถึง ' + lTo) : String(c['label']), 'native')}
  <!-- ===== ตัวเลขหลัก 4 ตัว ===== -->
  `);
  // ทุกใบคิด % จาก "ยอดรวมใน HOSxP" ฐานเดียวกันหมด เทียบกันได้ตรง ๆ (หลักเดียวกับกราฟ)
  const sentPct = pct(sumAll['amount_sent'], sumAll['amount_hosxp']);
  const waitPct = pct(sumAll['amount_wait'], sumAll['amount_hosxp']);
  const passPct = pct(sumAll['amount_pass'], sumAll['amount_hosxp']);
  const ccPct   = pct(sumAll['amount_c'],    sumAll['amount_hosxp']);
  const chkPct  = pct(sumAll['amount_check'], sumAll['amount_hosxp']);
  // ผ่าน/ไม่ผ่าน/รอตรวจสอบ คิดเป็นสัดส่วนของยอดที่ส่งไปด้วย - บอกคุณภาพการส่ง
  const passOfSent = pct(sumAll['amount_pass'],  sumAll['amount_sent']);
  const ccOfSent   = pct(sumAll['amount_c'],     sumAll['amount_sent']);
  const chkOfSent  = pct(sumAll['amount_check'], sumAll['amount_sent']);
  e(`  <section class="card headline">
    <div class="hl hero">
      <span class="hl-label">ยอดรวมใน HOSxP</span>
      <span class="hl-val">${ct_million(sumAll['amount_hosxp'])} <em>ล้านบาท</em></span>
      <span class="hl-sub">${number_format(sumAll['cases_total'])} เคส &middot; ${number_format(sumAll['amount_hosxp'], 2)} บาท</span>
    </div>
    <div class="hl">
      <span class="hl-label">ส่งเบิกแล้ว</span>
      <span class="hl-val">${ct_million(sumAll['amount_sent'])} <em>ล้าน</em> <b class="tag s-sent">${pf(sentPct)}%</b></span>
      <span class="hl-sub">${number_format(sumAll['cases_sent'])} เคส</span>
    </div>
    <div class="hl">
      <span class="hl-label">รอส่ง</span>
      <span class="hl-val">${ct_million(sumAll['amount_wait'])} <em>ล้าน</em> <b class="tag s-wait">${pf(waitPct)}%</b></span>
      <span class="hl-sub">${number_format(sumAll['cases_wait'])} เคส</span>
    </div>
    <div class="hl">
      <span class="hl-label">ผ่าน (A)</span>
      <span class="hl-val">${ct_million(sumAll['amount_pass'])} <em>ล้าน</em> <b class="tag s-pass">${pf(passPct)}%</b></span>
      <span class="hl-sub">${number_format(sumAll['cases_pass'])} เคส &middot; ${pf(passOfSent)}% ของที่ส่ง</span>
    </div>
    <div class="hl">
      <span class="hl-label">ไม่ผ่าน (ติด C)</span>
      <span class="hl-val">${ct_million(sumAll['amount_c'])} <em>ล้าน</em> <b class="tag s-cc">${pf(ccPct)}%</b></span>
      <span class="hl-sub">${number_format(sumAll['cases_c'])} เคส &middot; ${pf(ccOfSent)}% ของที่ส่ง</span>
    </div>
    <div class="hl">
      <span class="hl-label">ส่งแล้วรอตรวจสอบ</span>
      <span class="hl-val">${ct_million(sumAll['amount_check'])} <em>ล้าน</em> <b class="tag s-check">${pf(chkPct)}%</b></span>
      <span class="hl-sub">${number_format(sumAll['cases_check'])} เคส &middot; ${pf(chkOfSent)}% ของที่ส่ง</span>
    </div>
  </section>

  <!-- ===== กราฟ : แผงเล็กแยกตามสถานะ (แผงละสีเดียว ไม่ต้องจำ legend) ===== -->
  `);
  // แสดงทุกกองทุนที่มีข้อมูล ถึงจะมีแค่ "เคสทั้งหมด" ก็เอามาแสดง (mazza สั่ง)
  const shown = rows.filter((r) => r['cases_total'] > 0 || r['amount_hosxp'] > 0);
  // เรียงให้ OPD/IPD ของกองทุนเดียวกันอยู่ติดกัน (UC OPD, UC IPD, ข้าราชการ OPD, ข้าราชการ IPD, ...)
  // จะได้เทียบในกองทุนเดียวกันได้ในตาเดียว ไม่ต้องกวาดข้ามกราฟ
  const cmp = (x: number, y: number) => (x < y ? -1 : x > y ? 1 : 0);
  shown.sort((a, b) => {
    const r = cmp(a['fund']['sort_no'], b['fund']['sort_no']);
    if (r !== 0) return r;
    return cmp(a['fund']['section'] === 'OPD' ? 0 : 1, b['fund']['section'] === 'OPD' ? 0 : 1);
  });

  /**
   * 4 สถานะนี้แบ่งเคสทั้งหมดได้พอดี 100% -> ทุกแท่งคิดจากฐานเดียวกัน เทียบข้ามกองทุนได้ตรง ๆ
   * 6 สถานะที่ทีมหาดใหญ่ใช้จริง: เคสทั้งหมด / ส่งเบิก / ผ่าน / ไม่ผ่าน / ส่งแล้วรอตรวจสอบ / รอส่ง
   *   -> โชว์เป็นตัวเลขใต้ชื่อกองทุนแทน
   * ลำดับสี: เอาน้ำเงินคั่นระหว่างเขียวกับแดง เลี่ยงคู่ที่คนตาบอดสีแยกยาก (ตรวจด้วย validator แล้ว)
   */
  /**
   * ฐานคิด % ต่างกันตามความหมายของแต่ละสถานะ (mazza กำหนด 24 ส.ค.)
   *   ส่งเบิก / รอส่ง                    -> เทียบ "เคสทั้งหมด"  (รวมกันได้ 100)
   *   ผ่าน / ไม่ผ่าน / ส่งแล้วรอตรวจสอบ  -> เทียบ "ยอดส่งเบิก"  (รวมกันได้ 100)
   * 'd' = ช่องที่ใช้เป็นตัวหาร
   */
  const series = [
    { 't': 'เคสทั้งหมด',        'c': 'a', 'n': 'cases_total',  'a': 'amount_hosxp', 'd': 'cases_total' },
    { 't': 'ส่งเบิก',           'c': 'v', 'n': 'cases_sent',   'a': 'amount_sent',  'd': 'cases_total' },
    // ทุกแท่งคิด % จาก "เคสทั้งหมด" ฐานเดียวกันหมด (mazza สั่ง 27 ส.ค. 2569)
    // เดิม ผ่าน/ไม่ผ่าน/รอตรวจสอบ คิดจากยอดส่งเบิก ทำให้แท่งลูกสูงล้ำแท่งแม่
    // เช่น UC ส่งเบิกแค่ 3% แต่ผ่าน 85% (ของที่ส่ง) แท่งเขียวเลยพุ่งเกือบเต็มกราฟ
    { 't': 'ผ่าน',              'c': 'g', 'n': 'cases_pass',   'a': 'amount_pass',  'd': 'cases_total' },
    { 't': 'ไม่ผ่าน',           'c': 'r', 'n': 'cases_c',      'a': 'amount_c',     'd': 'cases_total' },
    { 't': 'ส่งแล้วรอตรวจสอบ',  'c': 'b', 'n': 'cases_check',  'a': 'amount_check', 'd': 'cases_total' },
    { 't': 'รอส่ง',             'c': 'y', 'n': 'cases_wait',   'a': 'amount_wait',  'd': 'cases_total' },
  ];
  e(`  <section class="card chart">
    <div class="card-head">
      <div>
        <h2>สถานะการส่งเบิก รายกองทุน</h2>
        <p class="head-sub">เรียง OPD/IPD ของกองทุนเดียวกันไว้ติดกัน &middot; แท่งเทา "เคสทั้งหมด" เป็นเส้นอ้างอิง (100 ทุกกองทุน)<br>
          ทุกแท่งคิด % จาก<b>เคสทั้งหมด</b>ของกองทุนนั้น &mdash; เทียบกันได้ตรง ๆ ไม่มีแท่งไหนล้ำเกิน 100<br>
          <b>ส่งเบิก + รอส่ง = 100</b> &middot; <b>ผ่าน + ไม่ผ่าน + ส่งแล้วรอตรวจสอบ = ส่งเบิก</b></p>
      </div>
      <div class="legend">
        `);
  for (const s of series) e(`          <span class="lg k-${s['c']}"><i></i>${s['t']}</span>
        `);
  e(`      </div>
    </div>

    `);
  if (!shown.length) {
    e(`      <div class="pad"><p class="muted">ยังไม่มีกองทุนไหนมีข้อมูลในเดือนนี้</p></div>
    `);
  } else {
    e(`      <div class="gchart">
        <div class="gy">
          `);
    for (const t of [100, 75, 50, 25, 0]) e(`<span>${t}</span>`);
    e(`        </div>
        <div class="gcol">
          <div class="gplot">
            `);
    for (const i of [0, 1, 2, 3]) e(`<div class="gline" style="bottom:${i * 25}%"></div>`);
    e(`            <div class="ggroups">
              `);
    for (const r of shown) {
      e(`                <div class="ggroup">
                  `);
      for (const s of series) {
        const n   = toFloat(r[s['n']]);
        const den = toFloat(r[s['d']]);
        const v   = den > 0 ? n * 100 / den : 0;
        const bn  = s['d'] === 'cases_sent' ? 'ของยอดส่งเบิก' : 'ของเคสทั้งหมด';
        e(`                    <div class="gbar k-${s['c']}" tabindex="0"
                         data-tip="${h(r['fund']['name'])} &middot; ${s['t']} ${number_format(n)} เคส &middot; ${number_format(r[s['a']], 2)} บาท &middot; ${number_format(v, 1)}% ${bn}">
                      ${v >= 4 ? `<b>${pf(round(v))}</b>` : ''}                      <i style="height:${pf(Math.max(0.6, Math.min(100, v)))}%"></i>
                    </div>
                  `);
      }
      e(`                </div>
              `);
    }
    e(`            </div>
          </div>
          <div class="gxaxis">
            `);
    for (const r of shown) {
      const tot    = toFloat(r['cases_total']);
      const sentPc = tot > 0 ? r['cases_sent'] * 100 / tot : 0;
      e(`              <div class="gname" title="${h(r['fund']['name'])}">
                ${h(r['fund']['name'])}                <span>ส่งเบิก ${pf(round(sentPc))}%</span>
              </div>
            `);
    }
    e(`          </div>
        </div>
      </div>
      <p class="chart-note">ตัวเลขบนแท่งเป็น % (แสดงเฉพาะแท่งที่ &ge; 4% ที่เหลือชี้ดูได้) &middot;
        แสดงเฉพาะกองทุนที่มีข้อมูล ${shown.length} จาก ${rows.length} กองทุน</p>
    `);
  }
  const uri = req.requestUri;
  e(`  </section>


  <!-- ===== ตารางหลัก ===== -->
  <section class="card table-card">
    <div class="card-head">
      <h2>สรุปการส่งเบิกประจำเดือน ${h(periodTxt)}</h2>
      <span class="muted" id="editHint">${mspan
        ? 'ยอดรวมหลายเดือน แก้ไขไม่ได้ - ถ้าจะปรับตัวเลขให้กลับไปที่แท็บรายเดือน'
        : 'กด "แก้ไขข้อมูล" เพื่อปรับตัวเลข'}        `);
  if (hidden.length) {
    e(`          &middot; ซ่อน ${hidden.length} คอลัมน์ที่ยังไม่มีข้อมูล
          <a href="${h(uri + (!uri.includes('?') ? '?' : '&') + 'full=1')}">แสดงทุกคอลัมน์</a>
        `);
  } else if (showAll) {
    e(`          &middot; <a href="${h(uri.split('?full=1&').join('?').split('&full=1').join('').split('?full=1').join(''))}">ซ่อนคอลัมน์ที่ว่าง</a>
        `);
  }
  e(`</span>
    </div>

    <div class="table-scroll">
      <table class="grid" id="grid" data-month="${h(c['code'])}">
        <thead>
          <tr class="gr">
            <th class="sticky c-name" rowspan="2">กองทุน</th>
            `);
  const seen = new Set<string>();
  for (const col of COLS) {
    if (seen.has(col[3])) continue;
    seen.add(col[3]);
    let span = 0; for (const x of COLS) if (x[3] === col[3]) span++;
    const g = GROUPS[col[3]];
    e('<th class="g s-' + g['tone'] + '" colspan="' + span + '">' + g['label'] + '</th>');
  }
  e(`          </tr>
          <tr class="ch">
            `);
  // หัวคอลัมน์แนวนอน ใช้ "ชื่อสั้น" เพราะหัวกลุ่มด้านบนบอกบริบทแล้ว
  // ตัดได้ไม่เกิน 2 บรรทัด · เอาเมาส์ชี้เห็นชื่อเต็ม
  for (const col of COLS) {
    const g = GROUPS[col[3]];
    e('<th class="s-' + g['tone'] + ' ' + (col[2] === 'money' ? 'is-money' : 'is-int') + '"'
       + ' title="' + h(col[1]) + '">'
       + h(col[4]) + '</th>');
  }
  e(`          </tr>
        </thead>

        `);
  const renderRow = (label: string, vals: Row, fundId: unknown, cls: string): void => {
    e('<tr class="' + cls + '"' + (fundId ? ' data-fund="' + fundId + '"' : '') + '>');
    e('<th class="sticky c-name">' + h(label) + '</th>');
    for (const col of COLS) {
      const v = vals[col[0]] !== undefined && vals[col[0]] !== null ? vals[col[0]] : 0;
      e('<td class="num ' + (col[2] === 'money' ? 'is-money' : 'is-int') + '"'
         + ' data-key="' + col[0] + '" data-type="' + col[2] + '" data-v="' + pf(toFloat(v)) + '">'
         + ct_num(v, col[2]) + '</td>');
    }
    e('</tr>');
  };

  for (const [sec, sum] of [['OPD', sumOPD], ['IPD', sumIPD]] as [string, Row][]) {
    e(`          <tbody class="sec sec-${sec.toLowerCase()}">
            <tr class="sec-head"><th class="sticky c-name" colspan="${COLS.length + 1}"><span class="pill">${sec}</span></th></tr>
            `);
    for (const r of rows) {
      if (r['fund']['section'] !== sec) continue;
      renderRow(r['fund']['name'], r, r['fund']['id'], 'data-row');
    }
    renderRow('ยอดรวม ' + sec, sum, null, 'sum-row');
    e(`          </tbody>
        `);
  }
  e(`
        <tfoot>
          `);
  renderRow('รวมทั้งหมด', sumAll, null, 'grand-row');
  e(`        </tfoot>
      </table>
    </div>
  </section>

  <!-- ===== สรุปยอดชำระเงิน ===== -->
  <section class="cash-wrap">
    <article class="card cash">
      <div class="card-head"><h2>ยอดชำระเงิน</h2></div>
      <ul class="cash-list" id="cashList">
        <li>
          <span>ยอดรับชำระเงิน (เงินสด / เครดิต / QR)</span>
          <b class="num" data-sum="cash_received" data-v="${pf(toFloat(sm['cash_received']))}">${number_format(sm['cash_received'], 2)}</b>
        </li>
        `);
  // แยกค้างชำระเป็น OPD / IPD - กดเข้าไปดูได้ว่าเป็นค่าอะไรบ้าง
  // โหมดรวมเดือน: ยอดค้างชำระกดเข้าไปดูได้ทั้งช่วง ตั้งแต่ต้นเดือนแรกถึงท้ายเดือนสุดท้าย
  const pFrom = live ? lFrom : (mspan ? mspan[0]['date_from']              : c['date_from']);
  const pTo   = live ? lTo   : (mspan ? mspan[mspan.length - 1]['date_to'] : c['date_to']);
  const pOpd  = toFloat(sm['cash_pending_opd'] ?? 0);
  const pIpd  = toFloat(sm['cash_pending_ipd'] ?? 0);
  // ข้อมูลเก่าที่ยังไม่ได้ sync ใหม่จะมีแต่ยอดรวม -> โชว์บรรทัดเดียวไปก่อน
  const pSplit = (pOpd + pIpd) > 0;
  const pLink  = (sec: string): string =>
    'pending.php?section=' + sec + '&from=' + urlencode(pFrom) + '&to=' + urlencode(pTo);
  e('        ');
  if (pSplit) {
    e(`          <li>
            <span>ยอดค้างชำระ OPD (ไม่ได้ออกใบเสร็จ)
              <a class="drill" href="${pLink('OPD')}">ดูรายละเอียด</a></span>
            <b class="num warn" data-sum="cash_pending_opd" data-v="${pf(pOpd)}">${number_format(pOpd, 2)}</b>
          </li>
          <li>
            <span>ยอดค้างชำระ IPD (ไม่ได้ออกใบเสร็จ)
              <a class="drill" href="${pLink('IPD')}">ดูรายละเอียด</a></span>
            <b class="num warn" data-sum="cash_pending_ipd" data-v="${pf(pIpd)}">${number_format(pIpd, 2)}</b>
          </li>
        `);
  } else {
    e(`          <li>
            <span>ยอดค้างชำระ (ไม่ได้ออกใบเสร็จ)
              <a class="drill" href="${pLink('OPD')}">ดูรายละเอียด</a></span>
            <b class="num warn" data-sum="cash_pending" data-v="${pf(toFloat(sm['cash_pending']))}">${number_format(sm['cash_pending'], 2)}</b>
          </li>
        `);
  }
  e(`        <li class="total">
          <span>รวมยอดชำระเงิน</span>
          <b class="num">${number_format(toFloat(sm['cash_received']) + toFloat(sm['cash_pending']), 2)}</b>
        </li>
      </ul>
    </article>

    <article class="card revenue">
      <div class="card-head"><h2>ยอดรวมรายได้จากการบริการ</h2></div>
      <div class="rev-val num" data-sum="total_revenue" data-v="${pf(toFloat(sm['total_revenue']))}">${number_format(sm['total_revenue'], 2)}</div>
      <div class="rev-sub">ประจำเดือน ${h(periodTxt)}</div>
      <div class="rev-note">
        <span>ยอดใน HOSxP</span><b>${number_format(sumAll['amount_hosxp'], 2)}</b>
      </div>
    </article>
  </section>

  `);
  // บอกความสดของข้อมูล - คนที่เปิดดูจากเครื่องอื่นจะได้รู้ว่าเลขอัปเดตล่าสุดเมื่อไหร่
  const last = pdo.prepare('SELECT ran_at, detail FROM sync_log WHERE month_code = ? ORDER BY id DESC LIMIT 1')
    .get(c['code']) as Row | undefined;
  const ageMin = last ? (time() - (strtotime(String(last['ran_at'])) ?? 0)) / 60 : null;
  // เตือนที่ 2 ชั่วโมง - ระหว่างวันมีการส่งเบิกเข้ามาเรื่อย ๆ ตัวเลขที่เก่ากว่านี้
  // ทำให้เข้าใจผิดว่า "ส่งไปแล้วทำไมสถานะไม่เปลี่ยน" ทั้งที่แค่ยังไม่ได้ดึงรอบใหม่
  const stale = (ageMin !== null && ageMin > 120);
  let ageTxt = '';
  if (ageMin !== null) {
    ageTxt = ageMin < 1  ? 'เมื่อสักครู่'
           : (ageMin < 60 ? number_format(ageMin, 0) + ' นาทีที่แล้ว'
                          : number_format(ageMin / 60, 0) + ' ชั่วโมงที่แล้ว');
  }
  e(`  <p class="stamp ${stale ? 'stale' : ''}">
    `);
  if (live) {
    e(`      ดึงสดจาก HOSxP เมื่อสักครู่ (ไม่ได้บันทึก)
    `);
  } else if (last) {
    e(`      ดึงจาก HOSxP ล่าสุด <b>${h(last['ran_at'])}</b> (${ageTxt})
      ${stale ? `&mdash; ถ้าเพิ่งส่งเบิกไป สถานะจะยังไม่เปลี่ยนจนกว่าจะดึงรอบใหม่
        กด <b>"ดึงจาก HOSxP"</b> ด้านบน` : ''}    `);
  } else {
    e(`      ยังไม่เคยดึงข้อมูลเดือนนี้
    `);
  }
  e(`    &middot; ${rows.length} กองทุน
    &middot; <span class="ver" title="เวอร์ชันของโค้ดบนเครื่องนี้ - ใช้เช็คว่าอัปเดตแล้วหรือยัง">${CT_VERSION} (${CT_VERSION_DATE})</span>
    `);
  /**
   * รีเฟรชหน้าเองอัตโนมัติ - เปิดทิ้งไว้บนจอแล้วตัวเลขขยับเองไม่ต้องกด F5
   *
   * ***ห้ามเปิดในโหมดดึงสดตามช่วงวันที่*** เพราะการโหลดหน้าใหม่ในโหมดนั้น
   * = ยิง HOSxP ใหม่ทั้งชุด (60-140 วินาที) ถ้ารีเฟรชทุก 5 นาทีจะกลายเป็น
   * ถล่มฐาน production ไปเรื่อย ๆ โดยไม่มีใครรู้ตัว
   * โหมดรายเดือน/รวมเดือนอ่านจาก SQLite อย่างเดียว โหลดใหม่ถูกมาก
   */
  e('    ');
  if (!live) {
    e(`      &middot;
      <label class="autolbl" title="โหลดหน้าใหม่เองทุก 5 นาที (หยุดให้อัตโนมัติตอนกำลังแก้ไขตัวเลข)">
        <input type="checkbox" id="autoRef"> อัปเดตหน้าเอง
        <span id="autoLeft" class="muted"></span>
      </label>
    `);
  }
  e(`  </p>
</main>

<script src="${ct_asset('assets/app.js')}"></script>
</body>
</html>
`);
};
export default page;
