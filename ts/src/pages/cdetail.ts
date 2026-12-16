/**
 * cdetail.php - "ติด C และสาเหตุ" สำหรับหน้า 2 ของชุดสไลด์นำเสนอผู้บริหาร
 *
 * ***ทำไมแยกไฟล์จาก present.php*** mazza สั่ง 1 พ.ย. 2569 "ไม่แก้หน้าที่ทำไปแล้ว"
 * present.php นิ่งแล้วและใช้นำเสนอจริง หน้านี้จึงเป็นไฟล์ใหม่ล้วน ไม่แตะของเดิม
 *
 * ***อ่านสดจาก HOSxP ทั้งหน้า*** รหัส error ไม่ได้ถูก sync ลง SQLite เลย
 * คิวรีทั้งหน้าใช้ตารางพักของแอปส่งออก วัดแล้วไม่ถึง 2 วินาที จึงไม่ต้อง cache
 * ต่อ HOSxP ไม่ได้ -> ขึ้นป้ายบอกแล้วจบ ไม่ปล่อยให้หน้าค้างกลางที่ประชุม
 *
 * ***แหล่งของแต่ละกองไม่เหมือนกัน - อย่าสลับ***
 *   ข้าราชการ  ovst_sks_sent_ma     = ประวัติการส่ง เก็บสะสม ไม่โดนล้าง -> ได้สาเหตุครบ
 *   ประกันสังคม ovst_sss_billtran    = หัวใบ สถานะปัจจุบัน
 *                                      ใบที่แก้จนผ่านแล้ว error_code ถูกล้าง (status.php ล้างเอง)
 *                                      จึงได้สาเหตุเฉพาะใบที่ยังติดอยู่ ไม่ใช่ย้อนหลังทั้งหมด
 *
 * ***CA ตัดออกเหมือนทุกหน้า*** ดู hx_sss_ca_exclude()
 */
import fs from 'node:fs';
import net from 'node:net';
import type { Page } from '../web/page.js';
import { auth_display_name, auth_user } from '../lib/auth.js';
import { CT_ROOT, ct_asset, ct_db, ct_month_rows, ct_setting, ct_sum_rows } from '../lib/db.js';
import { hx, hx_sss_ca_exclude } from '../lib/hosxp.js';
import type { Row } from '../lib/hxconn.js';
import { hx_config } from '../lib/secureconf.js';
import { date, number_format, php_float_str, round, strtotime, toFloat, toInt } from '../lib/php.js';
import { str } from '../web/phpreq.js';

type Month = Record<string, any>;
interface FundLive {
  name: string; codes: Row[]; ever: number; ever_amt: number;
  open: number; open_amt: number; coded: number; trend: Map<string, [number, number]>;
}

/** htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8') */
const hh = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[c] as string);

/** trim() ของ PHP - ตัดเฉพาะ " \t\n\r\0\x0B" */
const php_trim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
/** strtoupper() ของ PHP 8 - แปลงเฉพาะ a-z */
const php_upper = (s: string): string => s.replace(/[a-z]+/g, (x) => x.toUpperCase());

/** @fsockopen($host, $port, ..., 1.5) - ต่อได้ไหม (ปิดทันที) */
function tcp_probe(host: string, port: number, timeoutMs: number): Promise<boolean> {
  if (host === '') return Promise.resolve(false);
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (ok: boolean) => { sock.destroy(); resolve(ok); };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
  });
}

const page: Page = async (req, out) => {
  const pdo      = ct_db();
  const hospital = ct_setting('hospital_name');
  const h        = hh;

  /* ---------- เดือนที่เลือก (ใช้ชุดเดียวกับ present.php) ---------- */
  const months = pdo.prepare("SELECT * FROM months WHERE date_from <> '' ORDER BY sort_key").all() as Month[];
  const usable = new Map<string, Month>();
  for (const m of months) {
    const s = ct_sum_rows(ct_month_rows(pdo, toInt(m['id'])));
    if (s['cases_total'] > 0 || s['cases_sent'] > 0) usable.set(m['code'], m);
  }
  const codes = [...usable.keys()];
  if (!codes.length) {
    out.echo('<!doctype html><meta charset="utf-8"><div style="font:16px system-ui;padding:48px">'
       + '<h2>ยังไม่มีข้อมูล</h2><p><a href="index.php">กลับหน้าหลัก</a></p></div>');
    throw out.exit();
  }
  const today = date('Y-m-d');
  let want  = str(req.get['m']);
  if (!usable.has(want)) {
    /* ไม่ได้ระบุ = เดือนล่าสุดที่ปิดแล้ว (เหตุผลเดียวกับ present.php) */
    want = codes[0];
    for (const c of codes) if (usable.get(c)!['date_to'] < today) want = c;
  }
  const i   = codes.indexOf(want);
  const cur = usable.get(want)!;
  const d1: string = usable.get(codes[0])!['date_from'];
  const d2: string = cur['date_to'];
  const t1 = strtotime(d1);
  const cumLabel = 'สะสม ' + toInt(date('j', t1 === null ? new Date(0) : new Date(t1 * 1000))) + ' ' + usable.get(codes[0])!['label']
          + ' ถึงสิ้น ' + cur['label'];

  /* ---------- คำอธิบายรหัส (ชุดเดียวกับที่แอป SSOP ใช้ 265 รหัส) ---------- */
  const desc = new Map<string, string>();
  const dfile = CT_ROOT + '/assets/claim_checkcode.json';
  if (fs.existsSync(dfile) && fs.statSync(dfile).isFile()) {
    let j: unknown = null;
    try { j = JSON.parse(fs.readFileSync(dfile, 'utf8')); } catch { j = null; }
    if (typeof j === 'object' && j !== null) {
      for (const [k, v] of Object.entries(j)) desc.set(php_upper(php_trim(String(k))), String(v));
    }
  }

  /* ---------- ดึงสด ---------- */
  let live = false; let err = '';
  const F: Record<'ocs_opd' | 'sss_opd', FundLive> = {
    'ocs_opd': { name: 'ข้าราชการ OPD', codes: [], ever: 0, ever_amt: 0.0,
                  open: 0, open_amt: 0.0, coded: 0, trend: new Map() },
    'sss_opd': { name: 'ประกันสังคม OPD', codes: [], ever: 0, ever_amt: 0.0,
                  open: 0, open_amt: 0.0, coded: 0, trend: new Map() },
  };
  try {
    const cfg = hx_config();
    const ok = await tcp_probe(cfg.host, cfg.port, 1500);
    if (!ok) throw new Error('ต่อ HOSxP ไม่ได้');
    const p = await hx();
    /* PORT: PHP สั่ง SET statement_timeout = 8000 บนคอนเนคชันของคำขอนี้ แต่ hx() ของ Node เป็น pool
       ใช้ร่วมทั้งโปรเซส สั่ง SET ไปจะติดคอนเนคชันนั้นไปถึงงาน sync ที่ต้องรันนาน จึงไม่สั่ง
       (คอนเนคชันยังมี statement_timeout ตามค่าตั้งของ hx_config อยู่) */
    const ca = hx_sss_ca_exclude('b');

    /* ---- ข้าราชการ : ประวัติการส่ง เก็บสะสม จึงได้สาเหตุย้อนหลังครบ ---- */
    let r = (await p.one(`
      SELECT COUNT(*) n, COALESCE(SUM(COALESCE(claimamt,0)),0) a,
             COUNT(*) FILTER (WHERE COALESCE(TRIM(error_code),'') <> '') cd
      FROM ovst_sks_sent_ma
      WHERE dttran::date BETWEEN ? AND ? AND TRIM(COALESCE(process_ok,'')) IN ('N','C')`, [d1, d2])) ?? {};
    F['ocs_opd'].ever = toInt(r['n']); F['ocs_opd'].ever_amt = toFloat(r['a']);
    F['ocs_opd'].coded = toInt(r['cd']);

    F['ocs_opd'].codes = await p.query(`
      WITH c AS (
        SELECT s.invno, COALESCE(s.claimamt,0) amt, UPPER(TRIM(code)) code
        FROM ovst_sks_sent_ma s
        CROSS JOIN LATERAL unnest(string_to_array(COALESCE(s.error_code,''), ',')) AS code
        WHERE s.dttran::date BETWEEN ? AND ?
          AND TRIM(COALESCE(s.process_ok,'')) IN ('N','C'))
      SELECT code, COUNT(DISTINCT invno) n, COALESCE(SUM(amt),0) a
      FROM c WHERE code <> '' GROUP BY 1 ORDER BY 2 DESC, 1`, [d1, d2]);

    r = (await p.one(`
      SELECT COUNT(*) n, COALESCE(SUM(COALESCE(claimamt,0)),0) a
      FROM ovst_sks_billtran_list_ma
      WHERE dttran::date BETWEEN ? AND ? AND TRIM(COALESCE(process_ok,'')) = 'N'`, [d1, d2])) ?? {};
    F['ocs_opd'].open = toInt(r['n']); F['ocs_opd'].open_amt = toFloat(r['a']);

    /* ---- ประกันสังคม : หัวใบ เก็บสถานะปัจจุบัน (ใบที่แก้ผ่านแล้วรหัสถูกล้าง) ---- */
    r = (await p.one(`
      SELECT COUNT(*) n, COALESCE(SUM(COALESCE(b.claimamt,0)),0) a,
             COUNT(*) FILTER (WHERE COALESCE(TRIM(b.error_code),'') <> '') cd
      FROM ovst_sss_billtran b
      WHERE b.dttran::date BETWEEN ? AND ? AND TRIM(COALESCE(b.process_ok,'')) = 'N' AND ${ca}`, [d1, d2])) ?? {};
    F['sss_opd'].ever = toInt(r['n']); F['sss_opd'].ever_amt = toFloat(r['a']);
    F['sss_opd'].coded = toInt(r['cd']);

    F['sss_opd'].codes = await p.query(`
      WITH c AS (
        SELECT b.invno, COALESCE(b.claimamt,0) amt, UPPER(TRIM(code)) code
        FROM ovst_sss_billtran b
        CROSS JOIN LATERAL unnest(string_to_array(COALESCE(b.error_code,''), ',')) AS code
        WHERE b.dttran::date BETWEEN ? AND ?
          AND TRIM(COALESCE(b.process_ok,'')) = 'N' AND ${ca})
      SELECT code, COUNT(DISTINCT invno) n, COALESCE(SUM(amt),0) a
      FROM c WHERE code <> '' GROUP BY 1 ORDER BY 2 DESC, 1`, [d1, d2]);

    r = (await p.one(`
      SELECT COUNT(*) n, COALESCE(SUM(COALESCE(b.claimamt,0)),0) a
      FROM ovst_sss_billtran_list_ma b
      WHERE b.dttran::date BETWEEN ? AND ? AND TRIM(COALESCE(b.process_ok,'')) = 'N' AND ${ca}`, [d1, d2])) ?? {};
    F['sss_opd'].open = toInt(r['n']); F['sss_opd'].open_amt = toFloat(r['a']);

    /* ---- แนวโน้ม "ยังค้าง" รายเดือน ---- */
    for (const x of [['ocs_opd', 'ovst_sks_billtran_list_ma', ''],
                     ['sss_opd', 'ovst_sss_billtran_list_ma', ` AND ${ca}`]] as ['ocs_opd' | 'sss_opd', string, string][]) {
      const rows = await p.query(`SELECT to_char(b.dttran,'YYYY-MM') m, COUNT(*) n,
                                 COALESCE(SUM(COALESCE(b.claimamt,0)),0) a
                          FROM ${x[1]} b
                          WHERE b.dttran::date BETWEEN ? AND ?
                            AND TRIM(COALESCE(b.process_ok,'')) = 'N' ${x[2]}
                          GROUP BY 1 ORDER BY 1`, [d1, d2]);
      for (const t of rows) F[x[0]].trend.set(String(t['m'] ?? ''), [toInt(t['n']), toFloat(t['a'])]);
    }
    live = true;
  } catch (e) {
    err = e instanceof Error ? e.message : String(e);
  }

  const everAll = F['ocs_opd'].ever + F['sss_opd'].ever;
  const openAll = F['ocs_opd'].open + F['sss_opd'].open;
  const fixAll  = Math.max(0, everAll - openAll);
  const fixPct  = everAll > 0 ? php_float_str(round(fixAll * 100 / everAll)) : '0';
  const openAmt = F['ocs_opd'].open_amt + F['sss_opd'].open_amt;

  /* เดือนทั้งหมดที่ใช้วาดแท่งแนวโน้ม (ค.ศ. YYYY-MM -> ป้าย พ.ศ.) */
  const trendKeys = new Map<string, string>();
  for (let k = 0; k < codes.length; k++) {
    if (k > i) break;
    const c = codes[k];
    trendKeys.set(String(usable.get(c)!['date_from']).substring(0, 7), usable.get(c)!['label']);
  }

  out.echo(`<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ติด C และสาเหตุ &middot; ติดตามการส่งเบิก</title>
<link rel="stylesheet" href="${ct_asset('assets/style.css')}">
<style>
/* วาดด้วย CSS ล้วน โรงพยาบาลไม่มีเน็ต ห้ามเรียก CDN หรือฟอนต์ออนไลน์ */
.cz { max-width: none; margin: 0 auto; padding: 0 28px 44px; }

.cbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 16px 0 14px; }
.cbar a.mo { text-decoration: none; border: 1px solid var(--line); background: #fff; color: var(--ink-2);
    border-radius: 999px; padding: 6px 15px; font-size: 13px; font-weight: 600; }
.cbar a.mo.on { background: var(--teal-900); border-color: var(--teal-900); color: #fff; }
.cbar .sp { flex: 1; }
.cbar .tag { font-size: 12.5px; border-radius: 999px; padding: 5px 12px; font-weight: 600; }
.tag.okl { background: #e6f5ef; color: #0b6b4f; }
.tag.nol { background: #fdf0e3; color: #9a5b06; }

/* ---------- แถบหัว ---------- */
.chero { position: relative; overflow: hidden; border-radius: 22px; margin: 0 0 18px;
    background: linear-gradient(104deg, #7a1d22 0%, #a32c2c 54%, #c2453c 100%);
    color: #fff; padding: 30px 34px 32px; box-shadow: 0 18px 44px -24px rgba(122,29,34,.6); }
.chero::before { content: ""; position: absolute; inset: 0;
    background: radial-gradient(760px 300px at 92% -40%, rgba(255,255,255,.16), transparent 70%); }
.chero > * { position: relative; }
.chero .eyebrow { font-size: 12.5px; letter-spacing: .4px; opacity: .85; }
.chero h2 { margin: 6px 0 0; font-size: 27px; font-weight: 800; letter-spacing: -.4px; }
.chero .sub { font-size: 13.5px; opacity: .88; margin-top: 4px; }
.cnum { display: flex; gap: 40px; flex-wrap: wrap; margin-top: 20px; }
.cnum .b { min-width: 150px; }
.cnum .b .k { font-size: 12.5px; opacity: .85; }
.cnum .b .v { font-size: 38px; font-weight: 800; letter-spacing: -1.6px; line-height: 1.05;
    font-variant-numeric: tabular-nums; }
.cnum .b .v small { font-size: 14px; font-weight: 600; opacity: .85; letter-spacing: 0; margin-left: 5px; }
.cnum .b .n { font-size: 12px; opacity: .8; margin-top: 2px; font-variant-numeric: tabular-nums; }
.cnum .b.hi .v { color: #ffd9b0; }

/* ---------- การ์ดกองทุน ---------- */
.fgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(440px, 1fr)); gap: 18px; }
.fcard { background: #fff; border: 1px solid var(--line); border-radius: 18px; overflow: hidden;
    box-shadow: 0 10px 28px -22px rgba(10,60,57,.45); }
.fcard > h3 { margin: 0; padding: 15px 20px 13px; font-size: 15px; font-weight: 800; color: var(--ink);
    border-bottom: 1px solid var(--line-soft); display: flex; align-items: baseline; gap: 10px; }
.fcard > h3 em { font-style: normal; font-size: 12px; font-weight: 500; color: var(--ink-3); margin-left: auto; }
.fsum { display: flex; gap: 0; border-bottom: 1px solid var(--line-soft); }
.fsum div { flex: 1; padding: 13px 20px 14px; }
.fsum div + div { border-left: 1px solid var(--line-soft); }
.fsum .k { font-size: 12px; color: var(--ink-3); }
.fsum .v { font-size: 22px; font-weight: 800; letter-spacing: -.8px; margin-top: 2px;
    font-variant-numeric: tabular-nums; }
.fsum .n { font-size: 11.5px; color: var(--ink-3); font-variant-numeric: tabular-nums; }
.fsum .ever .v { color: var(--ink); }
.fsum .fix  .v { color: #0b7d5e; }
.fsum .open .v { color: #c0392b; }

.cwrap { padding: 14px 20px 18px; }
.cwrap .hd { font-size: 12.5px; color: var(--ink-3); margin-bottom: 10px; }
table.ct { width: 100%; border-collapse: collapse; font-size: 13px; }
table.ct th { text-align: left; font-size: 11.5px; font-weight: 600; color: var(--ink-3);
    padding: 0 6px 7px; border-bottom: 1px solid var(--line-soft); }
table.ct th.r, table.ct td.r { text-align: right; }
table.ct td { padding: 8px 6px; border-bottom: 1px solid var(--line-soft); vertical-align: top; }
table.ct tr:last-child td { border-bottom: 0; }
.code { font-weight: 800; font-size: 12.5px; color: #a32c2c; letter-spacing: .3px;
    background: #fdecea; border-radius: 6px; padding: 2px 7px; display: inline-block; }
.cdesc { color: var(--ink-2); line-height: 1.45; }
.cdesc .nodesc { color: var(--ink-3); font-style: italic; }
.bar { height: 7px; border-radius: 999px; background: var(--line-soft); overflow: hidden; margin-top: 6px; }
.bar i { display: block; height: 100%; border-radius: 999px;
    background: linear-gradient(90deg, #c2453c, #e07a63); }
td.num { font-variant-numeric: tabular-nums; white-space: nowrap; width: 66px; }
td.amt { font-variant-numeric: tabular-nums; white-space: nowrap; width: 104px; color: var(--ink-2); }
.empty { padding: 26px 8px; text-align: center; color: var(--ink-3); font-size: 13px; }

/* ---------- แท่งแนวโน้ม ---------- */
.tbox { background: #fff; border: 1px solid var(--line); border-radius: 18px; margin-top: 18px;
    box-shadow: 0 10px 28px -22px rgba(10,60,57,.45); }
.tbox h3 { margin: 0; padding: 15px 20px 13px; font-size: 15px; font-weight: 800;
    border-bottom: 1px solid var(--line-soft); display: flex; align-items: baseline; }
.tbox h3 em { font-style: normal; font-size: 12px; font-weight: 500; color: var(--ink-3); margin-left: auto; }
.trow { display: flex; align-items: center; gap: 14px; padding: 11px 20px; border-bottom: 1px solid var(--line-soft); }
.trow:last-child { border-bottom: 0; }
.trow .lb { width: 86px; font-size: 13px; color: var(--ink-2); font-weight: 600; }
.trow .tk { flex: 1; height: 22px; border-radius: 6px; background: var(--line-soft); overflow: hidden; display: flex; }
.trow .tk i { display: block; height: 100%; }
.trow .tk i.a { background: #0d5f56; }
.trow .tk i.b { background: #c2453c; }
.trow .vv { width: 190px; text-align: right; font-size: 12.5px; color: var(--ink-2);
    font-variant-numeric: tabular-nums; }
.lgnd { display: flex; gap: 16px; padding: 10px 20px 14px; font-size: 12px; color: var(--ink-3); }
.lgnd span { display: flex; align-items: center; gap: 6px; }
.lgnd i { width: 11px; height: 11px; border-radius: 3px; display: inline-block; }

.foot { font-size: 12.5px; color: var(--ink-3); margin: 16px 2px 0; line-height: 1.6; }
.foot b { color: var(--ink-2); }

@media print {
  .noprint { display: none !important; }
  .cz { padding: 0; }
  .fcard, .tbox { break-inside: avoid; box-shadow: none; }
}
</style>
</head>
<body>

<header class="topbar noprint">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>ติด C และสาเหตุ${hospital !== '' ? ' &middot; ' + h(hospital) : ''}</h1>
        <p class="sub">ติดตามการส่งเบิกตามกองทุน</p>
      </div>
    </div>
    <div class="topbar-act">
      <a class="btn ghost" href="rep.php">ผลตอบกลับ REP</a>
      <a class="btn ghost" href="present.php">สรุปภาพรวมทุกกองทุน</a>
      <a class="btn ghost" href="index.php">หน้าหลัก</a>
      <button type="button" class="btn ghost" onclick="window.print()">พิมพ์ / PDF</button>
      <span class="who">${h(auth_display_name(auth_user(req.session)))}</span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<main class="cz">

  <div class="cbar noprint">
    `);
  for (const c of codes) {
    out.echo(`      <a class="mo${c === want ? ' on' : ''}" href="?m=${h(c)}">${h(usable.get(c)!['label'])}</a>
    `);
  }
  out.echo(`    <span class="sp"></span>
    `);
  if (live) {
    out.echo(`      <span class="tag okl">ดึงสดจาก HOSxP เมื่อ ${date('H:i')} น.</span>
    `);
  } else {
    out.echo(`      <span class="tag nol">ต่อ HOSxP ไม่ได้ ยังไม่มีข้อมูลให้แสดง</span>
    `);
  }
  out.echo(`  </div>

  <section class="chero">
    <div class="eyebrow">ผู้ป่วยนอก &middot; ${h(cumLabel)}</div>
    <h2>ติด C &mdash; ควบคุมได้ แก้เป็นระบบ</h2>
    <div class="sub">นับจากใบที่ปลายทางตอบกลับว่าไม่ผ่าน แยกสาเหตุตามรหัสที่ได้รับ</div>
    <div class="cnum">
      <div class="b">
        <div class="k">เคยติด C ทั้งหมด</div>
        <div class="v">${number_format(everAll)}<small>ใบ</small></div>
        <div class="n">ข้าราชการ ${number_format(F['ocs_opd'].ever)}            &middot; ประกันสังคม ${number_format(F['sss_opd'].ever)}</div>
      </div>
      <div class="b">
        <div class="k">แก้แล้วผ่าน</div>
        <div class="v">${number_format(fixAll)}<small>ใบ</small></div>
        <div class="n">${fixPct}% ของที่ติด C</div>
      </div>
      <div class="b hi">
        <div class="k">ยังค้างต้องแก้</div>
        <div class="v">${number_format(openAll)}<small>ใบ</small></div>
        <div class="n">${number_format(openAmt, 2)} บาท</div>
      </div>
    </div>
  </section>

  `);

  if (!live) {
    out.echo(`    <div class="empty" style="background:#fff;border:1px solid var(--line);border-radius:18px">
      ต่อฐาน HOSxP ไม่ได้ จึงยังดึงสาเหตุติด C มาแสดงไม่ได้<br>
      <span style="font-size:12px">${h(Array.from(err).slice(0, 160).join(''))}</span>
    </div>
  `);
  } else {
    out.echo(`
  <div class="fgrid">
    `);
    for (const fc of ['ocs_opd', 'sss_opd'] as const) {
      const f    = F[fc];
      const fix  = Math.max(0, f.ever - f.open);
      const pct  = f.ever > 0 ? php_float_str(round(fix * 100 / f.ever)) : '0';
      const top  = toFloat(f.codes[0]?.['n'] ?? 0);
      out.echo(`      <section class="fcard">
        <h3>${h(f.name)}          <em>${fc === 'ocs_opd' ? 'จากประวัติการส่ง (ย้อนหลังครบ)' : 'จากสถานะปัจจุบันของใบ'}</em></h3>

        <div class="fsum">
          <div class="ever">
            <div class="k">เคยติด C</div>
            <div class="v">${number_format(f.ever)}</div>
            <div class="n">${number_format(f.ever_amt, 2)} บาท</div>
          </div>
          <div class="fix">
            <div class="k">แก้แล้วผ่าน</div>
            <div class="v">${number_format(fix)}</div>
            <div class="n">${pct}% ของที่ติด C</div>
          </div>
          <div class="open">
            <div class="k">ยังค้าง</div>
            <div class="v">${number_format(f.open)}</div>
            <div class="n">${number_format(f.open_amt, 2)} บาท</div>
          </div>
        </div>

        <div class="cwrap">
          `);
      if (!f.codes.length) {
        out.echo(`            <div class="empty">ไม่มีใบที่ติด C พร้อมรหัสสาเหตุในช่วงนี้</div>
          `);
      } else {
        out.echo(`            <div class="hd">สาเหตุที่พบ &mdash; หนึ่งใบมีได้หลายรหัส ผลรวมจึงมากกว่าจำนวนใบ
              (มีรหัสระบุสาเหตุ <b>${number_format(f.coded)}</b> ใบ
               จาก ${number_format(f.ever)} ใบ)</div>
            <table class="ct">
              <tr><th style="width:74px">รหัส</th><th>สาเหตุ</th>
                  <th class="r">ใบ</th><th class="r">บาท</th></tr>
              `);
        for (const c of f.codes.slice(0, 12)) {
          const n = toInt(c['n']); const w = top > 0 ? php_float_str(Math.max(2, round(n * 100 / top))) : '0';
          const code = String(c['code'] ?? '');
          out.echo(`                <tr>
                  <td><span class="code">${h(code)}</span></td>
                  <td class="cdesc">
                    `);
          if (desc.has(code)) {
            out.echo(`                      ${h(desc.get(code))}                    `);
          } else {
            out.echo(`                      <span class="nodesc">ไม่มีคำอธิบายในชุดรหัสที่มี</span>
                    `);
          }
          out.echo(`                    <div class="bar"><i style="width:${w}%"></i></div>
                  </td>
                  <td class="num r">${number_format(n)}</td>
                  <td class="amt r">${number_format(toFloat(c['a']), 2)}</td>
                </tr>
              `);
        }
        out.echo(`            </table>
            `);
        if (f.codes.length > 12) {
          out.echo(`              <div class="hd" style="margin:10px 0 0">แสดง 12 รหัสแรกจากทั้งหมด
                ${number_format(f.codes.length)} รหัส</div>
            `);
        }
        out.echo('          ');
      }
      out.echo(`        </div>
      </section>
    `);
    }
    out.echo(`  </div>

  `);
    let maxT = 0;
    for (const k of trendKeys.keys())
      maxT = Math.max(maxT, (F['ocs_opd'].trend.get(k)?.[0] ?? 0) + (F['sss_opd'].trend.get(k)?.[0] ?? 0));
    out.echo(`  <section class="tbox">
    <h3>แนวโน้มใบที่ยังค้างต้องแก้ <em>รายเดือน &middot; ตามวันที่ทำรายการ</em></h3>
    `);
    for (const [k, lb] of trendKeys) {
      const a = F['ocs_opd'].trend.get(k)?.[0] ?? 0;
      const b = F['sss_opd'].trend.get(k)?.[0] ?? 0;
      const am = (F['ocs_opd'].trend.get(k)?.[1] ?? 0) + (F['sss_opd'].trend.get(k)?.[1] ?? 0);
      out.echo(`      <div class="trow">
        <div class="lb">${h(lb)}</div>
        <div class="tk">
          <i class="a" style="width:${maxT > 0 ? php_float_str(round(a * 100 / maxT, 2)) : 0}%"></i>
          <i class="b" style="width:${maxT > 0 ? php_float_str(round(b * 100 / maxT, 2)) : 0}%"></i>
        </div>
        <div class="vv">ข้าราชการ ${number_format(a)} &middot; ประกันสังคม ${number_format(b)}          &nbsp;<b>${number_format(am, 2)}</b> บาท</div>
      </div>
    `);
    }
    out.echo(`    <div class="lgnd">
      <span><i style="background:#0d5f56"></i>ข้าราชการ</span>
      <span><i style="background:#c2453c"></i>ประกันสังคม</span>
    </div>
  </section>

  <p class="foot">
    <b>ข้าราชการ</b> อ่านจากประวัติการส่ง (<code>ovst_sks_sent_ma</code>) ซึ่งเก็บสะสมไม่โดนล้าง
    จึงเห็นสาเหตุย้อนหลังได้ครบ &mdash;
    <b>ประกันสังคม</b> อ่านจากสถานะปัจจุบันของใบ (<code>ovst_sss_billtran</code>)
    ใบที่แก้จนผ่านแล้วรหัสสาเหตุถูกล้างทิ้ง จึงเห็นเฉพาะใบที่ยังติดอยู่ ไม่ใช่ย้อนหลังทั้งหมด<br>
    ไม่รวมคลินิกมะเร็ง (CA) ซึ่งเบิกคนละช่องทาง &middot;
    คำอธิบายรหัสใช้ชุดเดียวกับระบบส่งออก SSOP (265 รหัส) รหัสที่ไม่มีในชุดจะขึ้นว่าไม่มีคำอธิบาย
  </p>

  `);
  }
  out.echo(`
</main>
</body>
</html>
`);
};
export default page;
