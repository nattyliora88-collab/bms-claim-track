/**
 * rep.php - "ผลตอบกลับ REP รายคน" ของ สปสช.
 *
 * ***ทำไมต้องมีหน้านี้*** mazza 2 พ.ย. 2569 "เดี๋ยวผมจะนำเข้า REP ใหม่
 * จะต้องทำให้ติดตามเป็นรายคนได้แบบข้าราชการ ประกันสังคม"
 * ที่ผ่านมา UC บอกได้แค่ยอดรวมว่าส่งไปเท่าไร ไม่มีหน้าไหนบอกว่า "ใครติด" และ "ติดเพราะอะไร"
 *
 * ***แหล่งข้อมูล*** HOSxP มีเมนูนำเข้าไฟล์ REP อยู่แล้ว ลงสองตารางนี้
 *   rep_eclaim        หัวไฟล์ 1 แถว = 1 รอบ REP
 *   rep_eclaim_detail รายเคส vn hn pid ชื่อ วันบริการ error_code ยอดที่ สปสช. จ่าย
 * เรา ***อ่านอย่างเดียว*** ไม่เขียนกลับ ไม่แตะเมนูนำเข้าของ HOSxP
 *
 * ***การแปล error_code*** ตรวจกับหัวไฟล์แล้วตรง (rep_eclaim_pass = จำนวนแถวที่เป็น '-')
 *   '-'    ผ่าน
 *   'DENY' ไม่ผ่าน - ปลายทางปฏิเสธ รหัสเหตุผลอยู่ที่ deny_hc / deny_ip / deny_dmis
 *          ***ยังมียอดจ่ายได้บางส่วน*** (2 พ.ย. 2569 DENY 1,865 เคส มียอดจ่าย 1,857)
 *          แปลว่าปฏิเสธบางรายการในใบ ไม่ใช่ตกทั้งใบ - แต่หัวไฟล์นับเป็น notpass
 *   ตัวเลข ไม่ผ่าน คำอธิบายไทยอยู่ใน fdh_error_code
 *
 * ***1 vn ส่งซ้ำ/อุทธรณ์ได้*** เอาไฟล์ REP ใบล่าสุดเป็นคำตอบ (ดู hx_rep_cte)
 * ตารางรายคนข้างล่างโชว์ "ผลล่าสุด" เพื่อไม่ให้คนไปตามเคสที่แก้ผ่านไปแล้ว
 *
 * ดึงสดทั้งหน้า - ตารางเล็ก (หลักหมื่นแถว) ไม่ต้อง cache
 * ต่อ HOSxP ไม่ได้ -> ขึ้นป้ายบอกแล้วจบ ไม่ปล่อยให้หน้าค้าง
 */
import type { Page } from '../web/page.js';
import { str } from '../web/phpreq.js';
import { auth_display_name, auth_user } from '../lib/auth.js';
import { ct_asset, ct_db, ct_setting } from '../lib/db.js';
import { hx, hx_table_exists, hx_text } from '../lib/hosxp.js';
import { date, empty, h, number_format, php_float_str, round, toFloat, toInt, urlencode } from '../lib/php.js';

type Row = Record<string, any>;

/** strtoupper() ของ PHP 8 แปลงแค่ a-z */
const pupper = (s: string): string => s.replace(/[a-z]+/g, (m) => m.toUpperCase());
/** trim() ของ PHP ตัดแค่ " \t\n\r\0\x0B" */
const ptrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
/** (string)$v ของค่าจากฐาน (null -> '') */
const sv = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

/** http_build_query() - คีย์/ค่าเข้ารหัสแบบ urlencode คั่นด้วย & */
function http_build_query(p: [string, string][]): string {
  return p.map(([k, v]) => urlencode(k) + '=' + urlencode(v)).join('&');
}

/** fputcsv($out, $fields) ของ PHP 8.2 (ตัวคั่น , ครอบด้วย " escape \ ขึ้นบรรทัดด้วย \n) */
function fputcsv(fields: unknown[]): string {
  return fields.map((f) => {
    const s = sv(f);
    if (!/[,"\\\n\r\t ]/.test(s)) return s;
    let o = '"';
    let escaped = false;
    for (const ch of s) {
      if (ch === '\\') escaped = true;
      else if (!escaped && ch === '"') o += '"';
      else escaped = false;
      o += ch;
    }
    return o + '"';
  }).join(',') + '\n';
}

/**
 * ***ชุดเดียวกันทุกตารางในหน้านี้***
 * เลขหัวแถบ ตารางรหัส และตารางรายคน ต้องมาจาก WHERE ชุดเดียวกัน
 * ไม่งั้นกดเจาะรหัสแล้วจำนวนแถวไม่ตรงกับตัวเลขที่เพิ่งคลิกมา
 */
function rep_base(d1: string, d2: string, sect: string): [string, string[]] {
  /* ผลล่าสุดต่อ vn - ไฟล์ REP ใบหลังทับใบก่อน (เคสอุทธรณ์แล้วผ่าน ต้องขึ้นว่าผ่าน) */
  let sql = `
      WITH last AS (
        SELECT DISTINCT ON (d.vn) d.*
        FROM rep_eclaim_detail d
        WHERE COALESCE(TRIM(d.vn),'') <> ''
          AND d.service_datetime >= ?::date
          AND d.service_datetime <  (?::date + INTERVAL '1 day')
        ORDER BY d.vn, d.rep_eclaim_detail_rep_no DESC, d.rep_eclaim_detail_id DESC
      ),
      q AS (
        SELECT l.vn, l.hn, l.pid, l.person_name, l.service_datetime,
               l.main_funds_name, l.rep_eclaim_detail_rep_no AS rep_no,
               TRIM(COALESCE(l.error_code,'')) AS err,
               NULLIF(TRIM(COALESCE(CAST(l.deny_hc AS varchar),'')),'-')   AS deny_hc,
               NULLIF(TRIM(COALESCE(CAST(l.deny_ip AS varchar),'')),'-')   AS deny_ip,
               NULLIF(TRIM(COALESCE(CAST(l.deny_dmis AS varchar),'')),'-') AS deny_dmis,
               COALESCE(l.nhso_reimb_amount,0) AS paid,
               CASE WHEN COALESCE(TRIM(o.an),'') <> '' THEN 'IPD' ELSE 'OPD' END AS sect,
               COALESCE(NULLIF(TRIM(o.an),''),'') AS an
        FROM last l
        LEFT JOIN ovst o ON o.vn = l.vn
      )
      SELECT * FROM q`;
  const args = [d1, d2];
  if (sect !== '') { sql += " WHERE sect = ?"; args.push(sect); }
  return [sql, args];
}

const page: Page = async (req, out) => {
  const pdo      = ct_db();
  const hospital = ct_setting('hospital_name');
  const money    = (v: unknown) => number_format(toFloat(v), 2);

  /* ---------- เดือนที่เลือก (ชุดเดียวกับ present.php / cdetail.php) ---------- */
  const months = pdo.prepare("SELECT * FROM months WHERE date_from <> '' ORDER BY sort_key").all() as Row[];
  const usable = new Map<string, Row>();
  for (const m of months) if (m['date_from'] !== '' && m['date_to'] !== '') usable.set(String(m['code']), m);
  const codes = [...usable.keys()];
  if (!codes.length) {
    out.echo('<!doctype html><meta charset="utf-8"><div style="font:16px system-ui;padding:48px">'
       + '<h2>ยังไม่มีข้อมูลเดือน</h2><p><a href="index.php">กลับหน้าหลัก</a></p></div>');
    throw out.exit();
  }
  const today = date('Y-m-d');
  let want = str(req.get['m']);
  if (!usable.has(want)) {
    want = codes[0];
    /* PORT: null < 'Y-m-d' ของ PHP = '' < 'Y-m-d' (จริง) */
    for (const c of codes) if (sv(usable.get(c)!['date_to']) < today) want = c;
  }
  const cur = usable.get(want)!;
  const d1  = sv(cur['date_from']);
  const d2  = sv(cur['date_to']);

  /* ---------- ตัวกรอง ---------- */
  let only = req.get['only'] ?? '';                       /* '' ทั้งหมด / pass / fail */
  if (!(['', 'pass', 'fail'] as unknown[]).includes(only)) only = '';
  const onlyS = only as string;
  const code = pupper(ptrim(str(req.get['code'])));   /* เจาะรหัสเดียว */
  const find = ptrim(str(req.get['q']));                  /* ค้น hn / vn / เลขบัตร */
  /* PORT: strtoupper(array) ของ PHP 8 = TypeError -> 500 หน้าว่าง (display_errors=0) */
  if (typeof req.get['sec'] === 'object') { out.code(500); throw out.exit(); }
  const sect = pupper(str(req.get['sec'])) === 'IPD' ? 'IPD'
             : (pupper(str(req.get['sec'])) === 'OPD' ? 'OPD' : '');
  const csv  = req.get['csv'] !== undefined;

  let live = false; let err = '';
  let rows: Row[] = []; let byCode: Row[] = [];
  let sum = { n: 0, pass: 0, fail: 0, paid: 0.0, paid_pass: 0.0, paid_fail: 0.0, files: 0 };
  const desc = new Map<string, { d: any; f: any }>();

  try {
    if (!await hx_table_exists('rep_eclaim_detail')) {
      throw new Error('ฐานนี้ยังไม่มีตาราง rep_eclaim_detail (ยังไม่เคยนำเข้าไฟล์ REP ที่ HOSxP)');
    }
    const db = await hx();
    const [base, args] = rep_base(d1, d2, sect);

    /* 1. ยอดรวม */
    const r = (await db.one(`SELECT COUNT(*) n,
                               COUNT(*) FILTER (WHERE err = '-')  AS pass,
                               COUNT(*) FILTER (WHERE err <> '-') AS fail,
                               COALESCE(SUM(paid),0) paid,
                               COALESCE(SUM(paid) FILTER (WHERE err = '-'),0)  AS paid_pass,
                               COALESCE(SUM(paid) FILTER (WHERE err <> '-'),0) AS paid_fail,
                               COUNT(DISTINCT rep_no) AS files
                        FROM (${base}) z`, args)) ?? {};
    sum = { n: toInt(r['n']), pass: toInt(r['pass']), fail: toInt(r['fail']),
            paid: toFloat(r['paid']), paid_pass: toFloat(r['paid_pass']),
            paid_fail: toFloat(r['paid_fail']), files: toInt(r['files']) };

    /* 2. แยกตามรหัสที่ไม่ผ่าน - DENY ใช้รหัสเหตุผลจริง (deny_hc) ไม่ใช่คำว่า DENY ลอย ๆ */
    byCode = await db.query(`SELECT CASE WHEN err = 'DENY'
                                    THEN COALESCE(deny_hc, deny_ip, deny_dmis, 'DENY')
                                    ELSE err END AS code,
                               COUNT(*) n, COALESCE(SUM(paid),0) paid
                        FROM (${base}) z WHERE err <> '-'
                        GROUP BY 1 ORDER BY 2 DESC`, args);

    /* 3. คำอธิบายรหัส - ตารางของ HOSxP เอง ไม่ได้ hard code ไว้ในแอป */
    for (const x of await db.query(`SELECT TRIM(CAST(fdh_error_code AS varchar)) c, fdh_error_detail d,
                                fdh_error_correction f FROM fdh_error_code`)) {
      desc.set(pupper(sv(x['c'])), { d: hx_text(x['d']), f: hx_text(x['f']) });
    }

    /* 4. รายคน */
    const w: string[] = []; const a2 = [...args];
    if (onlyS === 'pass') w.push("err = '-'");
    if (onlyS === 'fail') w.push("err <> '-'");
    if (code !== '') {
      w.push("UPPER(CASE WHEN err = 'DENY' THEN COALESCE(deny_hc, deny_ip, deny_dmis, 'DENY') ELSE err END) = ?");
      a2.push(code);
    }
    if (find !== '') {
      w.push("(hn = ? OR vn = ? OR pid = ?)");
      a2.push(find, find, find);
    }
    const where = w.length ? ' WHERE ' + w.join(' AND ') : '';
    const lim   = csv ? '' : ' LIMIT 500';
    rows = await db.query(`SELECT * FROM (${base}) z${where} ORDER BY service_datetime, vn${lim}`, a2);
    live = true;
  } catch (e) {
    err = e instanceof Error ? e.message : String(e);
  }

  /** $desc[$c]['d'] ?? '' */
  const dget = (c: string, k: 'd' | 'f'): any => desc.get(c)?.[k] ?? '';
  /** $a ?: $b ของ PHP ('' / '0' / null = เท็จ) */
  const denyCode = (x: Row): any => (!empty(x['deny_hc']) ? x['deny_hc']
    : (!empty(x['deny_ip']) ? x['deny_ip'] : (!empty(x['deny_dmis']) ? x['deny_dmis'] : 'DENY')));

  /* ---------- ส่งออก CSV ---------- */
  if (csv && live) {
    const name = 'REP_' + want + (onlyS !== '' ? '_' + onlyS : '') + (code !== '' ? '_' + code : '') + '.csv';
    out.header('Content-Type', 'text/csv; charset=UTF-8');
    out.header('Content-Disposition', 'attachment; filename="' + name + '"');
    out.echo(Buffer.from([0xEF, 0xBB, 0xBF]));            /* BOM ให้ Excel ไทยอ่านออก */
    out.echo(fputcsv(['vn', 'an', 'hn', 'เลขบัตร', 'ชื่อ-สกุล', 'วันที่บริการ', 'OPD/IPD',
                      'กองทุนย่อย', 'ไฟล์ REP', 'ผล', 'รหัส', 'คำอธิบาย', 'ยอดที่ สปสช. จ่าย']));
    for (const r of rows) {
      const c = r['err'] === 'DENY' ? denyCode(r) : r['err'];
      out.echo(fputcsv([
        r['vn'], r['an'], r['hn'], r['pid'], hx_text(r['person_name']),
        sv(r['service_datetime']).slice(0, 16), r['sect'],
        r['main_funds_name'], r['rep_no'],
        r['err'] === '-' ? 'ผ่าน' : 'ไม่ผ่าน',
        r['err'] === '-' ? '' : c,
        r['err'] === '-' ? '' : dget(pupper(sv(c)), 'd'),
        number_format(toFloat(r['paid']), 2, '.', ''),
      ]));
    }
    throw out.exit();
  }

  const passPct = sum.n > 0 ? php_float_str(round(sum.pass * 100 / sum.n, 1)) : '0';
  const qs = (kv: Record<string, string | number>): string => {
    const p: Record<string, string | number> = { m: want, only: onlyS, code, q: find, sec: sect };
    for (const [k, v] of Object.entries(kv)) p[k] = v;
    return '?' + http_build_query(Object.entries(p).filter(([, v]) => v !== '').map(([k, v]) => [k, String(v)]));
  };

  out.echo(`<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ผลตอบกลับ REP รายคน &middot; ติดตามการส่งเบิก</title>
<link rel="stylesheet" href="${ct_asset('assets/style.css')}">
<style>
/* CSS ล้วน โรงพยาบาลไม่มีเน็ต ห้ามเรียก CDN หรือฟอนต์ออนไลน์ */
.rz { max-width: none; margin: 0 auto; padding: 0 28px 44px; }

.rbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 16px 0 14px; }
.rbar a.mo { text-decoration: none; border: 1px solid var(--line); background: #fff; color: var(--ink-2);
    border-radius: 999px; padding: 6px 15px; font-size: 13px; font-weight: 600; }
.rbar a.mo.on { background: var(--teal-900); border-color: var(--teal-900); color: #fff; }
.rbar .sp { flex: 1; }
.rbar .tag { font-size: 12.5px; border-radius: 999px; padding: 5px 12px; font-weight: 600; }
.tag.okl { background: #e6f5ef; color: #0b6b4f; }
.tag.nol { background: #fdf0e3; color: #9a5b06; }

.rhero { position: relative; overflow: hidden; border-radius: 22px; margin: 0 0 18px;
    background: linear-gradient(104deg, #0a3c39 0%, #0d6157 56%, #12857a 100%);
    color: #fff; padding: 30px 34px 32px; box-shadow: 0 18px 44px -24px rgba(10,60,57,.6); }
.rhero::before { content: ""; position: absolute; inset: 0;
    background: radial-gradient(760px 300px at 92% -40%, rgba(255,255,255,.16), transparent 70%); }
.rhero > * { position: relative; }
.rhero .eyebrow { font-size: 12.5px; letter-spacing: .4px; opacity: .85; }
.rhero h2 { margin: 6px 0 0; font-size: 27px; font-weight: 800; letter-spacing: -.4px; }
.rhero .sub { font-size: 13.5px; opacity: .88; margin-top: 4px; }
.rnum { display: flex; gap: 40px; flex-wrap: wrap; margin-top: 20px; }
.rnum .b { min-width: 140px; }
.rnum .b .k { font-size: 12.5px; opacity: .85; }
.rnum .b .v { font-size: 38px; font-weight: 800; letter-spacing: -1.6px; line-height: 1.05;
    font-variant-numeric: tabular-nums; }
.rnum .b .v small { font-size: 14px; font-weight: 600; opacity: .85; letter-spacing: 0; margin-left: 5px; }
.rnum .b .n { font-size: 12px; opacity: .8; margin-top: 2px; font-variant-numeric: tabular-nums; }
.rnum .b.bad .v { color: #ffc2b8; }

.rgrid { display: grid; grid-template-columns: 360px 1fr; gap: 18px; align-items: start; }
@media (max-width: 1100px) { .rgrid { grid-template-columns: 1fr; } }

.card { background: #fff; border: 1px solid var(--line); border-radius: 18px; overflow: hidden;
    box-shadow: 0 10px 28px -22px rgba(10,60,57,.45); }
.card > h3 { margin: 0; padding: 15px 20px 13px; font-size: 15px; font-weight: 800; color: var(--ink);
    border-bottom: 1px solid var(--line-soft); display: flex; align-items: baseline; gap: 10px; }
.card > h3 em { font-style: normal; font-size: 12px; font-weight: 500; color: var(--ink-3); margin-left: auto; }
.cbody { padding: 12px 18px 16px; }

table.rt { width: 100%; border-collapse: collapse; font-size: 13px; }
table.rt th { text-align: left; font-size: 11.5px; font-weight: 600; color: var(--ink-3);
    padding: 0 6px 7px; border-bottom: 1px solid var(--line-soft); white-space: nowrap; }
table.rt th.r, table.rt td.r { text-align: right; }
table.rt td { padding: 7px 6px; border-bottom: 1px solid var(--line-soft); vertical-align: top; }
table.rt tr:last-child td { border-bottom: 0; }
table.rt tr.hit td { background: #fffaf0; }
td.mono, th.mono { font-variant-numeric: tabular-nums; white-space: nowrap; }
.code { font-weight: 800; font-size: 12.5px; color: #a32c2c; letter-spacing: .3px;
    background: #fdecea; border-radius: 6px; padding: 2px 7px; display: inline-block; text-decoration: none; }
a.code:hover { background: #f8d7d3; }
.code.ok { color: #0b6b4f; background: #e6f5ef; }
.cdesc { color: var(--ink-2); line-height: 1.45; font-size: 12.5px; }
.cdesc .nodesc { color: var(--ink-3); font-style: italic; }
.fix { color: var(--ink-3); font-size: 12px; margin-top: 3px; }

.filt { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin: 0 0 12px; }
.filt a.pill, .filt span.pill { text-decoration: none; border: 1px solid var(--line); background: #fff;
    color: var(--ink-2); border-radius: 999px; padding: 5px 13px; font-size: 12.5px; font-weight: 600; }
.filt a.pill.on { background: var(--teal-900); border-color: var(--teal-900); color: #fff; }
.filt form { display: flex; gap: 6px; margin-left: auto; }
.filt input[type=text] { border: 1px solid var(--line); border-radius: 999px; padding: 5px 14px;
    font-size: 12.5px; font-family: inherit; width: 190px; }
.filt .btn { padding: 5px 14px; font-size: 12.5px; }

.empty { padding: 30px 8px; text-align: center; color: var(--ink-3); font-size: 13px; }
.foot { font-size: 12.5px; color: var(--ink-3); margin: 16px 2px 0; line-height: 1.6; }
.foot b { color: var(--ink-2); }
.warn { background: #fdf0e3; border: 1px solid #f0d6ab; color: #7a4a05; border-radius: 14px;
    padding: 13px 18px; font-size: 13px; line-height: 1.6; margin: 0 0 16px; }

@media print { .noprint { display: none !important; } .rz { padding: 0; } .card { box-shadow: none; } }
</style>
</head>
<body>

<header class="topbar noprint">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>ผลตอบกลับ REP รายคน${hospital !== '' ? ' &middot; ' + h(hospital) : ''}</h1>
        <p class="sub">ติดตามการส่งเบิกตามกองทุน</p>
      </div>
    </div>
    <div class="topbar-act">
      <a class="btn ghost" href="cdetail.php">ติด C และสาเหตุ</a>
      <a class="btn ghost" href="present.php">สรุปภาพรวมทุกกองทุน</a>
      <a class="btn ghost" href="index.php">หน้าหลัก</a>
      <button type="button" class="btn ghost" onclick="window.print()">พิมพ์ / PDF</button>
      <span class="who">${h(auth_display_name(auth_user(req.session)))}</span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<main class="rz">

  <div class="rbar noprint">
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
    out.echo(`      <span class="tag nol">ยังไม่มีข้อมูล REP ให้แสดง</span>
    `);
  }
  out.echo(`  </div>

  `);
  if (!live) {
    out.echo(`    <div class="warn">
      <b>ยังไม่มีผลตอบกลับ REP ในฐานข้อมูล</b><br>
      หน้านี้อ่านจากตาราง <code>rep_eclaim_detail</code> ที่ HOSxP เขียนตอนนำเข้าไฟล์ REP
      ถ้ายังไม่เคยนำเข้า หรือเพิ่งนำเข้าแล้วยังไม่ครบเดือน จะยังไม่เห็นรายชื่อ
      ${err !== '' ? `<br><span style="font-size:12px;opacity:.8">${h(err)}</span>` : ''}    </div>
  `);
  }
  out.echo(`
  <section class="rhero">
    <div class="eyebrow">สปสช. &middot; ${h(cur['label'])}${sect !== '' ? ' &middot; ' + sect : ''}</div>
    <h2>REP ตอบกลับมาแล้ว &mdash; ตามต่อได้เป็นรายคน</h2>
    <div class="sub">นับจากไฟล์ REP ที่นำเข้า HOSxP แล้ว ผลล่าสุดของแต่ละ vn (ส่งซ้ำ/อุทธรณ์ = เอาใบหลัง)</div>
    <div class="rnum">
      <div class="b">
        <div class="k">เคสที่ REP ตอบกลับ</div>
        <div class="v">${number_format(sum.n)}<small>เคส</small></div>
        <div class="n">จากไฟล์ REP ${number_format(sum.files)} ใบ</div>
      </div>
      <div class="b">
        <div class="k">ผ่าน</div>
        <div class="v">${number_format(sum.pass)}<small>เคส</small></div>
        <div class="n">${passPct}% ของที่ตอบกลับ</div>
      </div>
      <div class="b bad">
        <div class="k">ไม่ผ่าน</div>
        <div class="v">${number_format(sum.fail)}<small>เคส</small></div>
        <div class="n">ต้องแก้แล้วส่งใหม่</div>
      </div>
      <div class="b">
        <div class="k">ยอดที่ สปสช. จ่ายตาม REP</div>
        <div class="v">${number_format(sum.paid / 1000000, 2)}<small>ล้านบาท</small></div>
        <div class="n">เป็นยอดในไฟล์ REP ไม่ใช่เงินที่โอนเข้าจริง</div>
      </div>
    </div>
  </section>

  <div class="rgrid">

    <section class="card">
      <h3>สาเหตุที่ไม่ผ่าน <em>${number_format(byCode.length)} รหัส</em></h3>
      <div class="cbody">
        `);
  if (!byCode.length) {
    out.echo(`          <div class="empty">เดือนนี้ไม่มีเคสที่ REP ตอบว่าไม่ผ่าน</div>
        `);
  } else {
    out.echo(`          <table class="rt">
            <thead><tr><th>รหัส</th><th>สาเหตุ</th><th class="r mono">เคส</th></tr></thead>
            <tbody>
            `);
    for (const r of byCode) {
      const c  = pupper(sv(r['code']));
      const dd = dget(c, 'd');
      out.echo(`              <tr${c === code ? ' class="hit"' : ''}>
                <td><a class="code" href="${h(qs({ only: 'fail', code: c }))}">${h(c)}</a></td>
                <td class="cdesc">
                  `);
      if (dd !== '') {
        out.echo(`                    ${h(dd)}                    `);
        if (dget(c, 'f') !== '') {
          out.echo(`                      <div class="fix">แก้: ${h(desc.get(c)!.f)}</div>
                    `);
        }
        out.echo(`                  `);
      } else {
        out.echo(`                    <span class="nodesc">ไม่มีคำอธิบายในตาราง fdh_error_code</span>
                  `);
      }
      out.echo(`                </td>
                <td class="r mono">${number_format(toInt(r['n']))}</td>
              </tr>
            `);
    }
    out.echo(`            </tbody>
          </table>
        `);
  }
  out.echo(`      </div>
    </section>

    <section class="card">
      <h3>รายคน <em>${number_format(rows.length)} แถวที่แสดง${rows.length >= 500 ? ' (ตัดที่ 500)' : ''}</em></h3>
      <div class="cbody">

        <div class="filt noprint">
          <a class="pill${onlyS === '' ? ' on' : ''}"     href="${h(qs({ only: '', code: '' }))}">ทั้งหมด</a>
          <a class="pill${onlyS === 'fail' ? ' on' : ''}" href="${h(qs({ only: 'fail' }))}">เฉพาะไม่ผ่าน</a>
          <a class="pill${onlyS === 'pass' ? ' on' : ''}" href="${h(qs({ only: 'pass', code: '' }))}">เฉพาะผ่าน</a>
          <a class="pill${sect === '' ? ' on' : ''}"     href="${h(qs({ sec: '' }))}">OPD+IPD</a>
          <a class="pill${sect === 'OPD' ? ' on' : ''}"  href="${h(qs({ sec: 'OPD' }))}">OPD</a>
          <a class="pill${sect === 'IPD' ? ' on' : ''}"  href="${h(qs({ sec: 'IPD' }))}">IPD</a>
          <form method="get" action="rep.php">
            <input type="hidden" name="m"    value="${h(want)}">
            <input type="hidden" name="only" value="${h(onlyS)}">
            <input type="hidden" name="code" value="${h(code)}">
            <input type="hidden" name="sec"  value="${h(sect)}">
            <input type="text" name="q" value="${h(find)}" placeholder="ค้น HN / VN / เลขบัตร">
            <button class="btn ghost" type="submit">ค้น</button>
            <a class="btn ghost" href="${h(qs({ csv: 1 }))}">บันทึก CSV</a>
          </form>
        </div>

        `);
  if (!rows.length) {
    out.echo(`          <div class="empty">ไม่มีรายการตามเงื่อนไขที่เลือก</div>
        `);
  } else {
    out.echo(`          <table class="rt">
            <thead><tr>
              <th class="mono">VN</th><th class="mono">HN</th><th>ชื่อ-สกุล</th>
              <th class="mono">วันที่บริการ</th><th>ที่</th><th>กองทุนย่อย</th>
              <th>ผล</th><th>สาเหตุ</th><th class="r mono">สปสช. จ่าย</th>
            </tr></thead>
            <tbody>
            `);
    for (const r of rows) {
      const ok = r['err'] === '-';
      const c  = ok ? '' : pupper(sv(r['err'] === 'DENY' ? denyCode(r) : r['err']));
      out.echo(`              <tr>
                <td class="mono">${h(r['vn'])}</td>
                <td class="mono">${h(r['hn'])}</td>
                <td>${h(hx_text(r['person_name']))}</td>
                <td class="mono">${h(sv(r['service_datetime']).slice(0, 16))}</td>
                <td>${h(r['sect'])}${r['an'] !== '' ? ' ' + h(r['an']) : ''}</td>
                <td style="font-size:12px;color:var(--ink-3)">${h(r['main_funds_name'])}</td>
                <td><span class="code${ok ? ' ok' : ''}">${ok ? 'ผ่าน' : h(c)}</span></td>
                <td class="cdesc">${ok ? '' : h(dget(c, 'd'))}</td>
                <td class="r mono">${money(r['paid'])}</td>
              </tr>
            `);
    }
    out.echo(`            </tbody>
          </table>
        `);
  }
  out.echo(`      </div>
    </section>

  </div>

  <p class="foot">
    <b>REP</b> คือไฟล์ตอบกลับผลตรวจรายเคสจาก สปสช. นำเข้าที่ HOSxP แล้วลงตาราง
    <code>rep_eclaim</code> / <code>rep_eclaim_detail</code> &middot; หน้านี้อ่านอย่างเดียว<br>
    <b>DENY</b> คือปลายทางปฏิเสธ &mdash; ส่วนใหญ่ปฏิเสธ<b>บางรายการในใบ</b> ไม่ใช่ตกทั้งใบ
    จึงยังมียอดจ่ายติดมาด้วย แต่ไฟล์ REP นับเป็น "ไม่ผ่าน" เราจึงนับตาม<br>
    <b>ยอดที่ สปสช. จ่ายตาม REP ไม่ใช่เงินที่โอนเข้าจริง</b> เงินเข้าจริงดูที่ใบแจ้งยอด (STM)
    ซึ่งมาคนละรอบกัน
  </p>

</main>
</body>
</html>
`);
};
export default page;
