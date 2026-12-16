/**
 * compare.php - เทียบรายเดือน (สำหรับผู้บริหาร)
 *
 * ***ตัวชี้วัดหลักคือ % ผ่าน ไม่ใช่ % ส่งเบิก*** (mazza เคาะ 9 ต.ค. 2569)
 *
 * เหตุผล: การส่งเบิกตามหลังวันจำหน่ายเป็นเดือน เอา % ส่งเบิกมาเทียบข้ามเดือนตรง ๆ
 * เดือนล่าสุดจะดูตกเสมอ ทั้งที่แค่ยังส่งไม่ครบ - 29 ก.ย. 2569 วัดได้ว่า
 * UC IPD ส.ค. 99% ก.ย. 16% ต่างกัน 83 จุด ซึ่งไม่ใช่ผลงานที่แย่ลงเลย
 * ส่วน % ผ่าน (ฐาน = ที่ส่งไปแล้ว) วัดคุณภาพของสิ่งที่ส่ง เทียบข้ามเดือนได้ตรง ๆ
 *
 * % ส่งเบิก ยังแสดงอยู่ แต่ติดป้าย "ยังไม่ปิดรอบ" ให้เดือนที่พ้นสิ้นเดือนมายังไม่ถึง
 * CT_SETTLE_DAYS วัน จะได้ไม่อ่านผิด
 *
 * เดือนยาวไม่เท่ากัน (ส.ค. 69 มี 24 วันเพราะ go-live 8 ส.ค.) ปริมาณจึงใช้เฉลี่ยต่อวัน
 */
import type { Page } from '../web/page.js';
import { auth_display_name, auth_user } from '../lib/auth.js';
import { ct_asset, ct_db, ct_month_rows, ct_setting, ct_sum_rows, type CtRow } from '../lib/db.js';
import { date, h, number_format, php_float_str, round, strtotime, time, toFloat, toInt } from '../lib/php.js';

/** พ้นสิ้นเดือนมากี่วันถึงถือว่า "ปิดรอบ" แล้ว (ใช้ติดป้ายเตือนเท่านั้น ไม่ตัดข้อมูลทิ้ง) */
const CT_SETTLE_DAYS = 45;

type Month = Record<string, any>;
type Usable = Month & { sum: Record<string, number> };
type FundRow = Record<string, any>; // 'fund' => CtFund, <รหัสเดือน> => CtRow

/** <?= $float ?> - null พิมพ์เป็น '' */
const fs = (v: number | null): string => (v === null ? '' : php_float_str(v));
/** strtotime() ที่แปลงไม่ได้ = false ซึ่งใช้ในเลขคณิตเป็น 0 */
const st = (s: string): number => strtotime(s) ?? 0;

const page: Page = async (req, out) => {
  // @set_time_limit(0) - Node ไม่มีเวลาจำกัดต่อคำขอ

  const pdo = ct_db();
  const months = pdo.prepare("SELECT * FROM months WHERE date_from <> '' ORDER BY sort_key").all() as Month[];

  // เดือนที่มีข้อมูลจริงเท่านั้น
  const usable = new Map<string, Usable>();
  for (const m of months) {
    const s = ct_sum_rows(ct_month_rows(pdo, toInt(m['id'])));
    if (s['cases_total'] > 0 || s['cases_sent'] > 0) usable.set(m['code'], { ...m, sum: s });
  }

  // เลือกเดือน - ไม่ได้เลือกมา = 3 เดือนล่าสุดที่มีข้อมูล
  const gm = req.get['m'];
  const mIn: unknown[] = gm === undefined ? [] : typeof gm === 'string' ? [gm] : Object.values(gm);
  /* PORT: isset($usable[array]) ของ PHP 8 = TypeError -> หน้า 500 */
  if (mIn.some((c) => typeof c !== 'string')) { out.code(500); throw out.exit(); }
  let sel = (mIn as string[]).filter((c) => usable.has(c));
  if (!sel.length) sel = [...usable.keys()].slice(-3);

  /**
   * มุมมอง (mazza 9 ต.ค. 2569 บอกว่าสิ่งที่อยากโฟกัสคือส่วนต่าง ไม่ใช่ระดับ %)
   *   delta = แต่ละเดือน "เบิกเพิ่ม/ลด" และ "ติด C เพิ่ม/ลด" เท่าไหร่   <- ค่าเริ่มต้น
   *   pass  = % ผ่าน ของแต่ละกอง
   *   sent  = % ส่งเบิก ของแต่ละกอง
   */
  const gk = req.get['k'] ?? 'delta';
  const metric = typeof gk === 'string' && ['delta', 'pass', 'sent'].includes(gk) ? gk : 'delta';

  /** แถวต่อกองทุน ต่อเดือน */
  const byFund = new Map<string, FundRow>();
  for (const c of sel) {
    for (const r of ct_month_rows(pdo, toInt(usable.get(c)!['id']))) {
      const code = String(r['fund']['code']);
      let x = byFund.get(code);
      if (!x) { x = {}; byFund.set(code, x); }
      x['fund'] = r['fund'];
      x[c]      = r;
    }
  }

  const pct = (a: number, b: number): number | null => (b > 0 ? round(a * 100 / b, 1) : null);
  const days = (m: Month): number =>
    m['date_from'] === '' || m['date_to'] === '' ? 0
      : Math.floor((st(m['date_to']) - st(m['date_from'])) / 86400) + 1;
  /** เดือนนี้ปิดรอบแล้วหรือยัง */
  const settled = (m: Month): boolean =>
    m['date_to'] !== ''
      && (time() - st(m['date_to'])) / 86400 >= CT_SETTLE_DAYS;

  // ภาพนิ่งที่อายุเท่ากัน - ใช้ได้เมื่อสะสมพอ
  let snapAge = new Map<string, Record<string, any>[]>();
  try {
    const rows = pdo.prepare(`SELECT month_code, days_after_end, cases_sent, cases_total, cases_pass
                       FROM month_snapshot WHERE days_after_end >= 0 ORDER BY days_after_end`).all() as Record<string, any>[];
    for (const r of rows) {
      const k = String(r['month_code']);
      if (!snapAge.has(k)) snapAge.set(k, []);
      snapAge.get(k)!.push(r);
    }
  } catch { snapAge = new Map(); }
  /**
   * อายุร่วมที่ "ทุกเดือนที่เลือกมีภาพนิ่งครอบถึงจริง"
   *
   * ต้องเช็คทั้งขอบล่างและขอบบน ไม่ใช่แค่ขอบบน
   *   lo = อายุน้อยสุดที่ทุกเดือนมี (ถ้าเดือนเก่าเริ่มเก็บตอนอายุ 39 วัน จะเทียบที่ 9 วันไม่ได้)
   *   hi = อายุมากสุดที่ทุกเดือนมี
   * เทียบได้ก็ต่อเมื่อ lo <= hi แล้วใช้ hi (จุดล่าสุดที่เทียบกันได้)
   *
   * 9 ต.ค. 2569 ตอนเพิ่งเริ่มเก็บ: ส.ค. มีภาพเดียวที่อายุ 39 วัน ก.ย. มีภาพเดียวที่ 9 วัน
   * ถ้าดูแต่ขอบบนจะได้ 9 แล้วตาราง ส.ค. ว่างเปล่า ดูเหมือนข้อมูลหาย
   */
  let commonAge: number | null = null;
  if (sel.length > 1) {
    let lo: number | null = null; let hi: number | null = null;
    for (const c of sel) {
      const sa = snapAge.get(c);
      if (!sa || !sa.length) { lo = null; break; }
      const ages = sa.map((r) => toInt(r['days_after_end']));
      lo = lo === null ? Math.min(...ages) : Math.max(lo, Math.min(...ages));
      hi = hi === null ? Math.max(...ages) : Math.min(hi, Math.max(...ages));
    }
    if (lo !== null && hi !== null && lo <= hi) commonAge = hi;
  }
  const hospital = ct_setting('hospital_name');

  out.echo(`<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>เทียบรายเดือน</title>
<link rel="stylesheet" href="${ct_asset('assets/style.css')}">
<style>
/* กราฟแท่งเทียบเดือน - วาดด้วย CSS ไม่พึ่ง library ภายนอก (โรงพยาบาลไม่มีเน็ต) */
.cmp-row { display:grid; grid-template-columns:168px 1fr; gap:16px; align-items:center; padding:9px 0;
           border-bottom:1px solid var(--line-soft); }
.cmp-row:last-child { border-bottom:none; }
.cmp-name { font-size:14.5px; text-align:right; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.cmp-bars { display:flex; flex-direction:column; gap:5px; }
.cmp-bar  { display:grid; grid-template-columns:62px 1fr 108px; gap:10px; align-items:center; }
.cmp-bar .mo { font-size:12.5px; color:var(--ink-3); text-align:right; }
/* ต้อง display:block ทั้งคู่ - span เป็น inline ซึ่ง "ไม่รับ" width/height
   9 ต.ค. 2569 ลืมใส่ แท่งกราฟเลยไม่ขึ้นสักอัน เห็นแต่รางสีเทา */
/* ---------- กล่องต่อกองทุน + วงแหวน % ----------
   กล่อง = stat tile (ชื่อ + ค่าล่าสุด + ส่วนต่าง + แนวโน้ม)
   วงแหวน = มิเตอร์ของอัตราส่วนเดียวเทียบ 100% ซึ่งเป็นการใช้งานที่ถูกต้อง
   ***ไม่ใช้วงแหวน 3 วงเรียงเทียบกัน*** เพราะโดนัทเทียบค่าที่ใกล้กันอ่านยาก
   (ประกันสังคม 83/96/92 ตาเปล่าแยกไม่ออก) เดือนย้อนหลังจึงใช้แท่งแนวนอนแทน
   วาดด้วย conic-gradient ล้วน ไม่พึ่ง library ภายนอก (โรงพยาบาลไม่มีเน็ต) */
.cardgrid { display:grid; grid-template-columns:repeat(auto-fill,minmax(268px,1fr));
            gap:14px; padding:16px 18px; }
.fcard    { border:1px solid var(--line); border-radius:12px; padding:14px 16px 12px; background:#fff; }
.fcard h3 { margin:0 0 2px; font-size:14.5px; font-weight:700; }
.fcard .sub { font-size:12px; color:var(--ink-3); }
.fc-top   { display:flex; align-items:center; gap:14px; margin:10px 0 12px; }
/* วงแหวน - รูตรงกลางใช้สีพื้นการ์ด ไม่ใช่ขอบ เพื่อให้เป็นช่องว่างจริง */
.ring     { width:84px; height:84px; border-radius:50%; flex:none; display:grid; place-items:center;
            position:relative; }
.ring::after { content:""; position:absolute; inset:11px; border-radius:50%; background:#fff; }
.ring b   { position:relative; z-index:1; font-size:19px; font-weight:700; letter-spacing:-.4px; }
.fc-side  { min-width:0; }
.fc-delta { font-size:13px; font-weight:600; }
.fc-months{ display:flex; flex-direction:column; gap:6px; }
.fc-mo    { display:grid; grid-template-columns:52px 1fr 44px; gap:8px; align-items:center;
            font-size:12.5px; color:var(--ink-2); }
.fc-track { display:block; height:8px; border-radius:4px; background:var(--teal-soft); overflow:hidden; }
.fc-fill  { display:block; height:100%; border-radius:4px; }
.fc-num   { text-align:right; font-variant-numeric:tabular-nums; color:var(--ink); }
.fc-none  { color:var(--ink-3); }
.cmp-bar .vl { font-size:13.5px; font-variant-numeric:tabular-nums; }
.cmp-bar.best .cmp-fill { background:var(--teal-900); }
.nodata { color:var(--ink-3); font-size:13px; }
/* ---------- แถบตัวเลือกแบบชิป ----------
   ซ่อน input จริงไว้แต่ยังอยู่ใน DOM (ไม่ใช้ display:none กับตัวที่ยังต้องส่งค่า)
   คีย์บอร์ด Tab ยังเข้าถึงได้ผ่าน :focus-visible บน label */
.pickbar { display:flex; gap:9px; flex-wrap:wrap; align-items:center; padding:13px 18px; }
.pk-lb   { font-size:13px; color:var(--ink-3); font-weight:600; }
.pk-sep  { width:1px; height:22px; background:var(--line); margin:0 6px; }
.chip    { font-size:14px; cursor:pointer; padding:6px 15px; border-radius:999px;
           border:1px solid var(--line); background:#fff; color:var(--ink-2);
           transition:.14s ease; user-select:none; }
.chip:hover { border-color:var(--teal-250); }
.chip.on { background:var(--teal-soft); border-color:var(--teal-450); color:var(--teal-ink); font-weight:600; }
.chip input, .seg input { position:absolute; opacity:0; width:0; height:0; }
.seg     { display:inline-flex; border:1px solid var(--line); border-radius:999px; overflow:hidden; }
.seg label { font-size:14px; cursor:pointer; padding:6px 15px; color:var(--ink-2);
             transition:.14s ease; user-select:none; }
.seg label.on { background:var(--teal-450); color:#fff; font-weight:600; }
.chip:focus-within, .seg label:focus-within { outline:2px solid var(--teal-450); outline-offset:1px; }

/* ---------- แท่งสองทาง กลางเป็นศูนย์ (เพิ่ม/ลด) ----------
   ครึ่งซ้าย = ติดลบ (ชิดขวาเข้าหาแกน) ครึ่งขวา = เป็นบวก (ชิดซ้ายออกจากแกน)
   แกนกลางเป็นเส้นเทา เพื่อให้เห็นจุดศูนย์แม้แท่งจะสั้นมาก */
.dtab td.dcell { padding:7px 4px 7px 13px; width:150px; }
.dtab td.dnum  { padding:7px 13px 7px 4px; text-align:left; white-space:nowrap;
                 font-variant-numeric:tabular-nums; }
.dtab td.dnum b { font-size:14.5px; }
.dtab td.dnum .muted { font-size:11.5px; margin-left:5px; }
.dbar  { display:grid; grid-template-columns:1fr 2px 1fr; align-items:center; height:16px; }
.dneg  { display:flex; justify-content:flex-end; height:9px; }
.dpos  { display:flex; justify-content:flex-start; height:9px; }
.dneg i, .dpos i { display:block; height:100%; }
.dneg i { border-radius:4px 0 0 4px; }
.dpos i { border-radius:0 4px 4px 0; }
.dzero { background:var(--line); height:16px; }

/* ---------- ส่วนรายละเอียดที่พับเก็บได้ ----------
   เปิดหน้ามาเห็นแค่ตัวเลขหลัก + การ์ดกองทุน ส่วนตารางละเอียดพับไว้
   ใช้ details/summary ของ HTML ไม่ต้องพึ่ง JS */
.foldcard > summary { list-style:none; cursor:pointer; user-select:none;
      font-size:15px; font-weight:700; padding:13px 18px; margin-bottom:18px;
      background:#fff; border:1px solid var(--line); border-radius:var(--r);
      box-shadow:var(--sh); display:flex; align-items:center; gap:9px; }
.foldcard > summary::-webkit-details-marker { display:none; }
.foldcard > summary::before { content:"\\25B8"; color:var(--ink-3); transition:.15s ease; }
.foldcard[open] > summary::before { transform:rotate(90deg); }
.foldcard[open] > summary { margin-bottom:0; border-radius:var(--r) var(--r) 0 0; border-bottom:none; }
.foldcard[open] > .card { border-radius:0 0 var(--r) var(--r); border-top:none; }
@media print { .foldcard > summary { display:none; } .foldcard > .card { border-radius:var(--r); border-top:1px solid var(--line); } }
</style>
</head>
<body>

<header class="topbar">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>เทียบรายเดือน${hospital !== '' ? ' &middot; ' + h(hospital) : ''}</h1>
        <p class="sub">เทียบผลการส่งเบิกระหว่างเดือน</p>
      </div>
    </div>
    <div class="topbar-act">
      <a class="btn ghost" href="index.php">กลับหน้าหลัก</a>
      <button type="button" class="btn ghost" onclick="window.print()">พิมพ์ / PDF</button>
      <span class="who">${h(auth_display_name(auth_user(req.session)))}</span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<main class="wrap">

  <section class="card">
    <form method="get" class="pickbar" id="pick">
      <span class="pk-lb">เดือน</span>
      `);
  for (const [c, m] of usable) {
    const on = sel.includes(c);
    out.echo(`        <label class="chip ${on ? 'on' : ''}">
          <input type="checkbox" name="m[]" value="${h(c)}" ${on ? 'checked' : ''}>
          ${h(m['label'])}</label>
      `);
  }
  out.echo(`      <span class="pk-sep"></span>
      <span class="pk-lb">ดู</span>
      <span class="seg">
        `);
  for (const [k, lb] of [['delta', 'เพิ่ม / ลด'], ['pass', '% ผ่าน'], ['sent', '% ส่งเบิก']]) {
    out.echo(`          <label class="${metric === k ? 'on' : ''}">
            <input type="radio" name="k" value="${k}" ${metric === k ? 'checked' : ''}>${lb}</label>
        `);
  }
  out.echo(`      </span>
      <noscript><button class="btn mini" type="submit">แสดง</button></noscript>
    </form>
  </section>

  `);

  if (sel.length < 2) {
    out.echo(`    <p class="legacy-note">เลือกอย่างน้อย 2 เดือนเพื่อเทียบกัน</p>
  `);
  } else {
    out.echo('\n  ');
    // ---------- ตัวเลขหลัก 3 ตัว (เทียบเดือนล่าสุดกับเดือนก่อนหน้า) ----------
    const last = sel[sel.length - 1];
    const prev = sel[sel.length - 2];
    const uL = usable.get(last)!; const uP = usable.get(prev)!;
    const sL = uL['sum']; const sP = uP['sum'];
    const dL = Math.max(1, days(uL)); const dP = Math.max(1, days(uP));
    /**
     * เดือนล่าสุดยังไม่ปิดรอบ -> "ปริมาณต่อวัน" จะต่ำกว่าความจริงเสมอ
     * เพราะหารด้วยจำนวนวันทั้งเดือน ทั้งที่เพิ่งผ่านไปไม่กี่วันและยังทยอยส่ง
     * ไม่ติดลูกศรแดงให้ เพราะมันไม่ได้แปลว่าทำงานน้อยลง (9 ต.ค. 2569 ขึ้น ▼1,087 ซึ่งทำให้เข้าใจผิด)
     */
    const lastOpen = !settled(uL);
    const cards: [string, number | null, number | null, string, boolean, boolean][] = [
      ['ปริมาณเบิกต่อวัน', round(sL['cases_sent'] / dL), round(sP['cases_sent'] / dP), 'ราย/วัน', true, !lastOpen],
      ['% ผ่าน',    pct(sL['cases_pass'], sL['cases_sent']), pct(sP['cases_pass'], sP['cases_sent']), '%', true,  true],
      ['% ไม่ผ่าน', pct(sL['cases_c'],    sL['cases_sent']), pct(sP['cases_c'],    sP['cases_sent']), '%', false, true],
    ];
    out.echo(`  <div class="headline card">
    `);
    for (const [lb, now, was, unit, upGood, showDiff] of cards) {
      const diff = (now === null || was === null) ? null : round(now - was, 1);
      const good = diff === null || diff === 0 ? '' : ((diff > 0) === upGood ? 's-sent' : 's-cc');
      const dec = unit === '%' ? 1 : 0;
      out.echo(`      <div class="hl">
        <span class="hl-label">${lb}</span>
        <div class="hl-val">${now === null ? '-' : number_format(now, dec)}<em>${unit}</em>
          `);
      if (showDiff && diff !== null && diff !== 0) {
        out.echo(`            <span class="tag ${good}">${diff > 0 ? '▲' : '▼'} ${number_format(Math.abs(diff), dec)}</span>
          `);
      } else if (!showDiff) {
        out.echo(`            <span class="tag s-unsent" style="font-size:12.5px">ยังไม่ปิดรอบ</span>
          `);
      }
      out.echo(`        </div>
        <span class="hl-sub">${h(uL['label'])}          เทียบ ${h(uP['label'])}          ${was === null ? '' : '(เดิม ' + number_format(was, dec) + unit + ')'}          ${showDiff ? '' : '<br>ยังส่งเบิกไม่ครบเดือน เทียบกับเดือนก่อนยังไม่ได้'}</span>
      </div>
    `);
    }
    out.echo(`  </div>

  `);

    if (metric === 'delta') {
      /**
       * มุมมองหลัก: แต่ละเดือนเบิกเพิ่ม/ลดเท่าไหร่ และติด C เพิ่ม/ลดเท่าไหร่
       *
       * ใช้แท่งสองทางกลางเป็นศูนย์ เพราะงานนี้คือ "เหนือ/ใต้เส้นฐาน" ไม่ใช่ขนาด
       * ***สีเดินตามความหมาย ไม่ใช่ตามเครื่องหมาย*** เบิกเพิ่ม = ดี (เขียว)
       * แต่ติด C เพิ่ม = แย่ (แดง) ถ้าทาสีตามบวก/ลบจะสื่อกลับด้าน
       * คู่สี #0d9488 / #e34948 ผ่าน validate_palette.js (ตาบอดสี ΔE 11.9)
       *
       * เดือนที่ยังไม่ปิดรอบจะติดลบมหาศาลโดยอัตโนมัติ เพราะเคสยังทยอยส่ง
       * จึงใส่คอลัมน์ "ต่อวัน" ที่หารด้วยจำนวนวันที่ผ่านไปจริง และติดป้ายกำกับไว้
       */
      const trans: [string, string][] = [];
      for (let i = 1; i < sel.length; i++) trans.push([sel[i - 1], sel[i]]);

      // วันที่ผ่านไปจริงของแต่ละเดือน (เดือนที่ยังไม่จบ นับถึงวันนี้)
      const elapsed: Record<string, number> = {};
      for (const c of sel) {
        const m = usable.get(c)!;
        const full = Math.max(1, days(m));
        elapsed[c] = m['date_from'] === '' ? full
          : Math.min(full, Math.max(1, Math.floor((st(date('Y-m-d')) - st(m['date_from'])) / 86400) + 1));
      }

      const blocks: [string, string, string, boolean][] = [
        ['cases_sent', 'เบิกเพิ่ม / ลด', 'จำนวนเคสที่ส่งเบิก เทียบกับเดือนก่อนหน้า', true],
        ['cases_c',    'ติด C เพิ่ม / ลด', 'จำนวนเคสที่ไม่ผ่าน เทียบกับเดือนก่อนหน้า', false],
      ];
      const v = (row: FundRow, c: string, key: string): number => toFloat((row[c] as CtRow | undefined)?.[key] ?? 0);
      for (const [key, title, sub, upGood] of blocks) {
        // หาค่าสูงสุดเพื่อสเกลแท่งให้เทียบกันได้ทั้งบล็อก
        let peak = 1;
        for (const row of byFund.values()) for (const [a, b] of trans)
          peak = Math.max(peak, Math.abs(v(row, b, key) - v(row, a, key)));
        out.echo(`  <section class="card">
    <div class="card-head">
      <div><h2>${title}</h2><p class="head-sub">${sub}</p></div>
      <div class="legend">
        <span class="lg"><i style="width:12px;height:12px;border-radius:3px;display:inline-block;background:#0d9488"></i>${upGood ? 'เพิ่มขึ้น' : 'ลดลง'} (ดี)</span>
        <span class="lg"><i style="width:12px;height:12px;border-radius:3px;display:inline-block;background:#e34948"></i>${upGood ? 'ลดลง' : 'เพิ่มขึ้น'} (ต้องดู)</span>
      </div>
    </div>
    <div class="table-scroll">
      <table class="grid dtab">
        <thead><tr class="ch">
          <th class="sticky c-name">กองทุน</th>
          `);
        for (const [a, b] of trans) {
          out.echo(`            <th colspan="2">${h(usable.get(a)!['label'])} &rarr; ${h(usable.get(b)!['label'])}              ${!settled(usable.get(b)!) ? '<br><span class="muted" style="font-weight:400">ยังไม่ปิดรอบ</span>' : ''}</th>
          `);
        }
        out.echo(`        </tr></thead>
        <tbody>
        `);
        const sumRow: [number, number][] = trans.map(() => [0, 0.0]);
        for (const row of byFund.values()) {
          let any = false;
          for (const c of sel) if (v(row, c, key) > 0) any = true;
          if (!any) continue;
          out.echo(`          <tr class="data-row">
            <th class="sticky c-name">${h(row['fund']['name'])}</th>
            `);
          trans.forEach(([a, b], ti) => {
            const va = v(row, a, key);
            const vb = v(row, b, key);
            const d  = vb - va;
            const rate = vb / elapsed[b] - va / elapsed[a];
            sumRow[ti] = [sumRow[ti][0] + d, sumRow[ti][1] + rate];
            const good = d === 0 ? null : ((d > 0) === upGood);
            const hex  = good === null ? 'var(--line)' : (good ? '#0d9488' : '#e34948');
            const w    = Math.min(100, Math.abs(d) * 100 / peak);
            out.echo(`              <td class="dcell">
                <span class="dbar">
                  <span class="dneg">${d < 0 ? `<i style="width:${php_float_str(w)}%;background:${hex}"></i>` : ''}</span>
                  <span class="dzero"></span>
                  <span class="dpos">${d > 0 ? `<i style="width:${php_float_str(w)}%;background:${hex}"></i>` : ''}</span>
                </span>
              </td>
              <td class="dnum" style="color:${good === null ? 'var(--ink-3)' : (good ? 'var(--teal-ink)' : '#c22e2d')}">
                <b>${d > 0 ? '+' : ''}${number_format(d)}</b>
                <span class="muted" title="ต่อวันที่ผ่านไปจริง - เทียบกันได้แม้เดือนยังไม่จบ">
                  ${rate > 0 ? '+' : ''}${number_format(rate, 1)}/วัน</span>
              </td>
            `);
          });
          out.echo(`          </tr>
        `);
        }
        out.echo(`        </tbody>
        <tfoot><tr>
          <th class="sticky c-name">รวมทุกกอง</th>
          `);
        trans.forEach((_t, ti) => {
          const [d, rate] = sumRow[ti];
          const good = d === 0 ? null : ((d > 0) === upGood);
          out.echo(`            <td></td>
            <td class="dnum" style="color:${good === null ? 'var(--ink-3)' : (good ? 'var(--teal-ink)' : '#c22e2d')}">
              <b>${d > 0 ? '+' : ''}${number_format(d)}</b>
              <span class="muted">${rate > 0 ? '+' : ''}${number_format(rate, 1)}/วัน</span>
            </td>
          `);
        });
        out.echo(`        </tr></tfoot>
      </table>
    </div>
  </section>
  `);
      }
      out.echo(`
  <p class="legacy-note">ตัวเลขใหญ่คือ <b>จำนวนเคสที่ต่างกันจริง</b> ส่วนตัวเล็กคือ
    <b>ต่อวันที่ผ่านไปจริง</b> ซึ่งเทียบกันได้แม้เดือนยาวไม่เท่ากันหรือเดือนล่าสุดยังไม่จบ
    &mdash; เดือนที่ติดป้าย "ยังไม่ปิดรอบ" จะติดลบมากเป็นธรรมดา เพราะเคสยังทยอยส่ง ไม่ได้แปลว่าทำงานน้อยลง</p>

  `);
    } else {
      out.echo('\n  ');
      if (metric === 'sent') {
        out.echo(`    <p class="legacy-note"><b>อ่าน % ส่งเบิกด้วยความระวัง</b> &mdash;
      การส่งเบิกตามหลังวันจำหน่ายเป็นเดือน เดือนที่ยังไม่ปิดรอบจะดูต่ำกว่าความจริงเสมอ
      เพราะเคสยังทยอยส่ง ไม่ได้แปลว่าทำงานช้าลง
      ตัวที่เทียบข้ามเดือนได้ตรง ๆ คือ <b>% ผ่าน</b></p>
  `);
      }
      out.echo(`
  <section class="card">
    <div class="card-head">
      <div>
        <h2>${metric === 'pass' ? '% ผ่าน ของแต่ละกองทุน' : '% ส่งเบิก ของแต่ละกองทุน'}</h2>
        <p class="head-sub">${metric === 'pass'
            ? 'ฐาน = เคสที่ส่งเบิกไปแล้ว · วัดคุณภาพของสิ่งที่ส่ง เทียบข้ามเดือนได้'
            : 'ฐาน = เคสทั้งหมดในเดือน · เดือนที่ยังไม่ปิดรอบจะต่ำกว่าความจริง'}</p>
      </div>
      `);
      // คำอธิบายสี = เดือน (อ่อน -> เข้ม) ต้องมีเสมอเมื่อมีมากกว่า 1 ชุด
      // ไม่งั้นแยกไม่ออกว่าจุดไหนเดือนอะไร
      const RAMP0 = ['#72bfb6', '#3fa89c', '#0d9488', '#0e6157', '#0a3c39'];
      const n0 = sel.length;
      out.echo(`      <div class="legend">
        `);
      sel.forEach((c, i) => {
        const hex = n0 <= 1 ? RAMP0[RAMP0.length - 1] : RAMP0[toInt(round(i * (RAMP0.length - 1) / (n0 - 1)))];
        out.echo(`          <span class="lg"><i style="width:13px;height:13px;border-radius:50%;display:inline-block;background:${hex}"></i>${h(usable.get(c)!['label'])}</span>
        `);
      });
      out.echo(`      </div>
    </div>
    `);
      /**
       * แยกกองที่ "มีของให้ดูจริง" ออกจากกองที่ยังว่าง
       *
       * UC / อปท. ไม่มีตารางผลตอบกลับรายเคสในฐานเลย % ผ่านจึงเป็น 0 ตลอด
       * ถ้าเอามาเรียงปนกัน ผู้บริหารจะเห็น 0.0% เต็มหน้าแล้วนึกว่าผลงานแย่
       * ทั้งที่เป็นเรื่อง "ยังไม่มีข้อมูล" คนละเรื่องกับ "ทำได้แย่"
       * (9 ต.ค. 2569 mazza บอกว่าหน้าเดิมดูยาก)
       */
      const show: { row: FundRow; vals: Map<string, number | null> }[] = [];
      const empty: string[] = [];
      for (const row of byFund.values()) {
        const vals = new Map<string, number | null>();
        for (const c of sel) {
          const r = (row[c] ?? null) as CtRow | null;
          vals.set(c, !r ? null : (metric === 'pass'
            ? (r['cases_sent'] > 0 ? pct(r['cases_pass'], r['cases_sent']) : null)
            : (r['cases_total'] > 0 ? pct(r['cases_sent'], r['cases_total']) : null)));
        }
        const real = [...vals.values()].filter((x) => x !== null && x > 0);
        if (real.length) show.push({ row, vals });
        else             empty.push(row['fund']['name']);
      }
      out.echo('    ');
      /**
       * เฉดไล่ตามลำดับเดือน อ่อน -> เข้ม (ผ่าน validate_palette.js --ordinal ทุกข้อ)
       * ห้ามเริ่มอ่อนกว่า #72bfb6 - #a8d8d2 ตกเกณฑ์ที่ 1.52:1 มองแทบไม่เห็นบนพื้นขาว
       */
      const RAMP = ['#72bfb6', '#3fa89c', '#0d9488', '#0e6157', '#0a3c39'];
      const nSel = sel.length;
      const shade = (i: number): string => {
        if (nSel <= 1) return RAMP[RAMP.length - 1];
        return RAMP[toInt(round(i * (RAMP.length - 1) / (nSel - 1)))];
      };
      out.echo(`    <div class="cardgrid">
      `);
      for (const x of show) {
        const row = x.row; const vals = x.vals;
        /* PORT: $vals ของ PHP มีคีย์เป็นรหัสเดือน เลือกเดือนซ้ำ (m[]=a&m[]=a) ทับคีย์เดิม - Map ก็ทับเหมือนกัน */
        const seq = [...vals.values()].filter((y): y is number => y !== null);
        const trend = seq.length > 1 ? round(seq[seq.length - 1] - seq[0], 1) : null;
        // ค่าบนวงแหวน = เดือนล่าสุดที่มีข้อมูลจริง ไม่ใช่เดือนสุดท้ายที่เลือก
        let ringVal: number | null = null; let ringMo = ''; let ringRow: CtRow | null = null;
        for (const c of sel) if (vals.get(c) !== null) {
          ringVal = vals.get(c)!; ringMo = usable.get(c)!['label']; ringRow = row[c];
        }
        /**
         * ***ต้องดูก่อนว่า "รู้ผลแล้วหรือยัง" ค่อยตัดสินว่าดีหรือแย่***
         * UC OPD ผ่าน 0% แต่รอตรวจสอบ 100% = ยังไม่รู้ผล ไม่ใช่ตกหมด
         * ถ้าทาแดงไปเลย ผู้บริหารจะอ่านว่าเบิกไม่ผ่านทั้งก้อน ซึ่งผิดคนละขั้ว
         * เกณฑ์: รอตรวจสอบเกินครึ่ง -> ใช้สีกลาง แล้วเขียนบอกตรง ๆ ใต้วง
         */
        let unknown = false;
        if (metric === 'pass' && ringRow) {
          const sent = toFloat(ringRow['cases_sent'] ?? 0);
          const wait = toFloat(ringRow['cases_check'] ?? 0);
          unknown = sent > 0 && wait / sent > 0.5;
        }
        const ringHex = (ringVal === null || unknown) ? 'var(--teal-250)'
                 : (metric === 'pass'
                     ? (ringVal >= 80 ? '#0d9488' : (ringVal >= 50 ? '#eda100' : '#e34948'))
                     : '#0d9488');
        out.echo(`        <div class="fcard">
          <h3>${h(row['fund']['name'])}</h3>
          <div class="sub">${metric === 'pass' ? 'ผ่าน / ที่ส่งเบิก' : 'ส่งเบิก / เคสทั้งหมด'}</div>

          <div class="fc-top">
            <div class="ring" style="background:conic-gradient(${ringHex} ${ringVal === null ? 0 : php_float_str(ringVal)}%, var(--teal-soft) 0)">
              <b>${ringVal === null ? '–' : number_format(ringVal, 0) + '%'}</b>
            </div>
            <div class="fc-side">
              `);
        if (trend !== null && Math.abs(trend) >= 0.5) {
          out.echo(`                <div class="fc-delta" style="color:${trend > 0 ? 'var(--teal-ink)' : '#c22e2d'}">
                  ${trend > 0 ? '▲' : '▼'} ${number_format(Math.abs(trend), 1)} จุด</div>
                <div class="sub">จาก ${h(usable.get(sel[0])!['label'])}</div>
              `);
        } else {
          out.echo(`                <div class="sub">ยังเทียบแนวโน้มไม่ได้</div>
              `);
        }
        out.echo(`              <div class="sub" style="margin-top:6px">ล่าสุด ${h(ringMo)}</div>
              `);
        if (unknown) {
          out.echo(`                <div class="sub" style="color:var(--amber-ink);margin-top:3px">ส่วนใหญ่ยังรอตรวจสอบ<br>ยังสรุปผลไม่ได้</div>
              `);
        }
        out.echo(`            </div>
          </div>

          <div class="fc-months">
            `);
        sel.forEach((c, i) => {
          const vv = vals.get(c) ?? null; const r = (row[c] ?? null) as CtRow | null;
          // เอาเมาส์ชี้เห็นองค์ประกอบครบ กัน "ผ่าน 5%" ถูกอ่านว่า "ตก 95%"
          let base: number;
          let parts: [string, number][];
          if (metric === 'pass') {
            base = toFloat(r?.['cases_sent'] ?? 0);
            parts = [['ผ่าน', toFloat(r?.['cases_pass'] ?? 0)],
                     ['ไม่ผ่าน', toFloat(r?.['cases_c'] ?? 0)],
                     ['รอตรวจสอบ', toFloat(r?.['cases_check'] ?? 0)]];
          } else {
            base = toFloat(r?.['cases_total'] ?? 0);
            parts = [['ส่งแล้ว', toFloat(r?.['cases_sent'] ?? 0)],
                     ['ยังไม่ส่ง', toFloat(r?.['cases_wait'] ?? 0)]];
          }
          const bits: string[] = [];
          for (const [nm, n] of parts) if (n > 0) bits.push(nm + ' ' + number_format(n) + ' (' + fs(pct(n, base)) + '%)');
          const lbl = usable.get(c)!['label'];
          out.echo(`              <div class="fc-mo" title="${h(lbl + (bits.length ? ' - ' + bits.join(' · ') : ''))}">
                <span>${h(lbl)}</span>
                <span class="fc-track"><span class="fc-fill"
                  style="width:${vv === null ? 0 : php_float_str(vv)}%;background:${shade(i)}"></span></span>
                <span class="${vv === null ? 'fc-none' : 'fc-num'}">${vv === null ? '–' : number_format(vv, 1)}</span>
              </div>
            `);
        });
        out.echo(`          </div>
        </div>
      `);
      }
      out.echo('      ');
      if (!show.length) {
        out.echo(`        <p class="muted">ยังไม่มีกองทุนไหนมีข้อมูลพอเทียบในมุมนี้</p>
      `);
      }
      out.echo(`    </div>
    `);
      if (empty.length) {
        out.echo(`      <div class="pad" style="border-top:1px solid var(--line-soft)">
        <p class="muted" style="margin:0"><b>ไม่ได้แสดง ${empty.length} กอง</b>
          (${h(empty.join(' · '))})
          ${metric === 'pass'
              ? '&mdash; กองพวกนี้ยังไม่มีตารางผลตอบกลับรายเคสในฐานข้อมูล เลขจะเป็น 0 ตลอด ไม่ได้แปลว่าเบิกไม่ผ่าน'
              : '&mdash; ยังไม่มีการส่งเบิกในเดือนที่เลือก'}</p>
      </div>
    `);
      }
      out.echo(`  </section>

  `);
    }

    out.echo(`
  <details class="foldcard" open>
  <summary>ตารางเทียบรายเดือน</summary>
  <section class="card">
    <div class="card-head">
      <div><h2>ตารางเทียบ</h2>
      <p class="head-sub">ปริมาณใช้เฉลี่ยต่อวัน เพราะแต่ละเดือนยาวไม่เท่ากัน</p></div>
    </div>
    <div class="table-scroll">
      <table class="grid">
        <thead><tr class="ch">
          <th class="sticky c-name">เดือน</th>
          <th>จำนวนวัน</th><th>เคสทั้งหมด</th><th>ส่งเบิก</th><th>เฉลี่ยส่ง/วัน</th>
          <th>% ส่งเบิก</th><th>ผ่าน</th><th>% ผ่าน</th><th>ไม่ผ่าน</th><th>% ไม่ผ่าน</th><th>สถานะรอบ</th>
        </tr></thead>
        <tbody>
        `);
    for (const c of sel) {
      const m = usable.get(c)!; const s = m['sum']; const d = Math.max(1, days(m)); const ok = settled(m);
      out.echo(`          <tr class="data-row">
            <th class="sticky c-name">${h(m['label'])}</th>
            <td>${d}</td>
            <td>${number_format(s['cases_total'])}</td>
            <td>${number_format(s['cases_sent'])}</td>
            <td>${number_format(s['cases_sent'] / d, 0)}</td>
            <td>${fs(pct(s['cases_sent'], s['cases_total']))}%</td>
            <td>${number_format(s['cases_pass'])}</td>
            <td><b>${fs(pct(s['cases_pass'], s['cases_sent']))}%</b></td>
            <td>${number_format(s['cases_c'])}</td>
            <td>${fs(pct(s['cases_c'], s['cases_sent']))}%</td>
            <td style="text-align:left">${ok
                ? 'ปิดรอบแล้ว'
                : '<span class="num warn">ยังไม่ปิดรอบ</span>'}</td>
          </tr>
        `);
    }
    out.echo(`        </tbody>
      </table>
    </div>
    <div class="pad">
      <p class="muted">"ปิดรอบแล้ว" = พ้นวันสุดท้ายของเดือนมาเกิน ${CT_SETTLE_DAYS} วัน
        ซึ่งการส่งเบิกและผลตอบกลับน่าจะเข้าครบแล้ว &middot;
        เดือนที่ยังไม่ปิดรอบ ตัวเลข % ส่งเบิกจะยังวิ่งขึ้นได้อีก</p>
    </div>
  </section>

  </details>

  <details class="foldcard">
  <summary>เทียบที่อายุเท่ากัน</summary>
  <section class="card">
    <div class="card-head">
      <div><h2>เทียบที่อายุเท่ากัน</h2>
      <p class="head-sub">ดูว่าแต่ละเดือน เมื่อพ้นสิ้นเดือนมาเท่า ๆ กัน ส่งเบิกได้กี่ %</p></div>
    </div>
    <div class="pad">
      `);
    if (commonAge === null) {
      const minTaken = pdo.prepare("SELECT MIN(taken_on) FROM month_snapshot").pluck().get();
      out.echo(`        <p class="muted">ยังเทียบไม่ได้ &mdash; ระบบเพิ่งเริ่มเก็บภาพนิ่งรายวันตั้งแต่
          <b>${h(minTaken === null || minTaken === undefined ? '' : String(minTaken))}</b>
          ต้องสะสมอีกสักพักจนทุกเดือนที่เลือกมีภาพนิ่งที่อายุเท่ากัน (ราว 1-2 เดือน) แล้วหัวข้อนี้จะขึ้นเอง<br>
          วิธีนี้คือวิธีเดียวที่เทียบ % ส่งเบิกข้ามเดือนได้อย่างยุติธรรม
          เพราะตัดผลของ "เดือนล่าสุดยังส่งไม่ครบ" ออกไป</p>
      `);
    } else {
      out.echo(`        <p class="muted">เทียบ ณ วันที่พ้นสิ้นเดือนมา <b>${commonAge}</b> วัน</p>
        <table class="grid"><thead><tr class="ch">
          <th class="sticky c-name">เดือน</th><th>ส่งเบิก</th><th>% ส่งเบิก</th><th>ผ่าน</th>
        </tr></thead><tbody>
        `);
      for (const c of sel) {
        let pickRow: Record<string, any> | null = null;
        for (const r of snapAge.get(c) ?? []) if (toInt(r['days_after_end']) <= commonAge) pickRow = r;
        if (!pickRow) continue;
        out.echo(`          <tr class="data-row">
            <th class="sticky c-name">${h(usable.get(c)!['label'])}</th>
            <td>${number_format(toFloat(pickRow['cases_sent']))}</td>
            <td><b>${fs(pct(toFloat(pickRow['cases_sent']), toFloat(pickRow['cases_total'])))}%</b></td>
            <td>${number_format(toFloat(pickRow['cases_pass']))}</td>
          </tr>
        `);
      }
      out.echo(`        </tbody></table>
      `);
    }
    out.echo(`    </div>
  </section>

  </details>
  `);
  }

  out.echo(`</main>

<script>
// กดชิป/ปุ่มสลับแล้วเปลี่ยนทันที ไม่ต้องกด "แสดง" อีกที
// ถ้าปิด JS ปุ่มใน <noscript> ยังทำงานได้ตามปกติ
(function () {
  var f = document.getElementById('pick');
  if (!f) return;
  f.addEventListener('change', function (e) {
    if (e.target.name !== 'm[]' && e.target.name !== 'k') return;
    // ต้องเหลืออย่างน้อย 1 เดือน ไม่งั้นหน้าว่างโดยไม่มีทางกลับ
    if (e.target.name === 'm[]' && !f.querySelector('input[name="m[]"]:checked')) {
      e.target.checked = true;
      return;
    }
    f.submit();
  });
})();
</script>
</body>
</html>
`);
};
export default page;
