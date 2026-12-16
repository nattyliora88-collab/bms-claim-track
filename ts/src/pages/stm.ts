/**
 * stm.php - ใบแจ้งยอดจาก สกส. (STM)
 *
 * ตอบคำถามที่ตารางหลักตอบไม่ได้: "ที่เราส่งไป สกส. รับเข้างวดแล้วเท่าไหร่"
 *   - แต่ละงวดมีกี่ใบ ยอดเท่าไหร่ ครบกำหนดเมื่อไหร่
 *   - ใบในงวดนั้นโยงกลับมาหาใบที่เราส่งได้ครบไหม
 *   - ใบที่เราส่งไปแล้วแต่ยังไม่โผล่ในงวดไหนเลย = ต้องตาม
 *
 * ยอด "ได้รับเงินจริง" อ่านจากช่อง paid ซึ่งตอนนี้เป็น 0 ทุกใบ
 * (ไฟล์ที่ได้มาเป็นใบแจ้งยอด ยังไม่ใช่ใบแจ้งการโอน) พอไฟล์รอบจ่ายเงินมาถึง
 * ตัวเลขจะขึ้นเองโดยไม่ต้องแก้โค้ด
 */
import type { Page } from '../web/page.js';
import { auth_display_name, auth_user } from '../lib/auth.js';
import { ct_asset, ct_db } from '../lib/db.js';
import { hx_stm_items, hx_stm_list, hx_stm_missing } from '../lib/hosxp.js';
import type { Row } from '../lib/hxconn.js';
import { date, empty, h, number_format, php_float_str, round, toFloat, toInt, urlencode } from '../lib/php.js';

/** trim() ของ PHP - ตัดเฉพาะ " \t\n\r\0\x0B" (String.trim ของ JS ตัดช่องว่าง Unicode ด้วย) */
function php_trim(s: string): string {
  return s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
}

/** (string)$x ของค่าจากฐาน - null เป็น '' */
const s = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

const page: Page = async (req, out) => {
  // @set_time_limit(0) - Node ไม่มีเวลาจำกัดต่อคำขอ

  const pdo = ct_db();
  let err = '';
  let list: Row[] = [];
  const gStm = req.get['stm'];
  /* PORT: trim(array) ของ PHP 8 = TypeError -> หน้า 500 */
  if (gStm !== undefined && typeof gStm !== 'string') { out.code(500); throw out.exit(); }
  const pick = php_trim(gStm ?? '');
  const only = (req.get['only'] ?? '') === 'no' ? 'no' : '';
  let items: Row[] = [];

  try {
    list = await hx_stm_list();
    if (pick !== '') items = await hx_stm_items(pick, only);
  } catch (e) {
    err = 'อ่านข้อมูลใบแจ้งยอดไม่ได้: ' + (e instanceof Error ? e.message : String(e));
  }

  // เดือนที่เปิดอยู่ ใช้หา "ใบที่ส่งแล้วแต่ยังไม่เข้างวด"
  const months = pdo.prepare("SELECT * FROM months WHERE date_from <> '' ORDER BY sort_key").all() as Record<string, any>[];
  const code = req.get['m'] ?? '';
  let cur: Record<string, any> | null = null;
  for (const m of months) if (m['code'] === code) cur = m;
  if (!cur) { const today = date('Y-m-d'); for (const m of months) if (m['date_from'] <= today) cur = m; }
  let miss = { cases: 0, amount: 0.0 };
  if (cur && !err) {
    try { miss = await hx_stm_missing(cur['date_from'], cur['date_to']); }
    catch (e) { err = err || (e instanceof Error ? e.message : String(e)); }
  }

  let totItem = 0; let totMatch = 0; let totAmt = 0.0; let totMatchAmt = 0.0; let totPaid = 0.0;
  for (const r of list) {
    totItem     += toInt(r['n_item']);
    totMatch    += toInt(r['n_match']);
    totAmt      += toFloat(r['amt_item']);
    totMatchAmt += toFloat(r['amt_match']);
    totPaid     += toFloat(r['amt_paid']);
  }
  const kind: Record<string, string> = { 'COCD': 'ผู้ป่วยนอก', 'EOCD': 'ผู้ป่วยนอก (เพิ่มเติม)',
           'POCD': 'ผู้ป่วยนอก (ย้อนหลัง)', 'CIGN': 'ผู้ป่วยใน' };

  out.echo(`<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ใบแจ้งยอดจาก สกส. (STM)</title>
<link rel="stylesheet" href="${ct_asset('assets/style.css')}">
</head>
<body>

<header class="topbar">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>ใบแจ้งยอดจาก สกส. (STM)</h1>
        <p class="sub">เทียบว่าที่เราส่งไป ถูกรับเข้างวดแล้วเท่าไหร่</p>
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
  `);
  if (err) out.echo(`<p class="err-box">${h(err)}</p>`);
  out.echo('\n  ');

  if (!list.length && !err) {
    out.echo(`    <p class="legacy-note">ยังไม่มีใบแจ้งยอดในระบบ &mdash;
      นำเข้าไฟล์ <code>.xml</code> ที่ สกส. ส่งมาด้วยโปรแกรม CSOP Export ก่อน
      แล้วหน้านี้จะอ่านให้เองโดยอัตโนมัติ</p>
  `);
  } else {
    out.echo(`
  <section class="card">
    <div class="card-head">
      <div>
        <h2>ใบแจ้งยอดทั้งหมด ${list.length} ใบ</h2>
        <p class="head-sub">กดที่ชื่อใบเพื่อดูรายการข้างใน</p>
      </div>
      <span class="tag ${totMatch === totItem ? 's-sent' : 's-unsent'}">
        โยงกลับได้ ${totItem ? php_float_str(round(totMatch * 100 / totItem)) : 0}%
      </span>
    </div>
    <div class="table-scroll">
      <table class="grid">
        <thead>
          <tr class="ch">
            <th class="sticky c-name">ใบแจ้งยอด</th>
            <th>ประเภท</th><th>งวด</th><th>ช่วงวันที่</th><th>ครบกำหนด</th>
            <th>จำนวนใบ</th><th>โยงกลับได้</th><th>ยอดในใบ</th><th>ยอดที่โยงกลับได้</th><th>ได้รับเงินจริง</th>
          </tr>
        </thead>
        <tbody>
        `);
    for (const r of list) {
      const ni = toInt(r['n_item']); const nm = toInt(r['n_match']); const gap = ni - nm;
      out.echo(`          <tr class="data-row">
            <th class="sticky c-name">
              <a href="?stm=${urlencode(s(r['stm_no']))}">${h(r['stm_no'])}</a>
            </th>
            <td style="text-align:left">${h(kind[s(r['account_id'])] ?? r['account_id'])}</td>
            <td>${h(r['acc_period'])}</td>
            <td style="text-align:left">${h(php_trim(s(r['date_start']) + ' - ' + s(r['date_end'])))}</td>
            <td style="text-align:left">${h(s(r['date_due']))}</td>
            <td>${number_format(ni)}</td>
            <td${gap ? ' class="num warn"' : ''}>
              ${number_format(nm)}${gap ? ` <span class="muted">(ขาด ${number_format(gap)})</span>` : ''}            </td>
            <td>${number_format(toFloat(r['amt_item']), 2)}</td>
            <td>${number_format(toFloat(r['amt_match']), 2)}</td>
            <td>${toFloat(r['amt_paid']) > 0 ? number_format(toFloat(r['amt_paid']), 2) : '-'}</td>
          </tr>
        `);
    }
    out.echo(`        </tbody>
        <tfoot>
          <tr>
            <th class="sticky c-name">รวม</th>
            <td colspan="4"></td>
            <td>${number_format(totItem)}</td>
            <td>${number_format(totMatch)}</td>
            <td>${number_format(totAmt, 2)}</td>
            <td>${number_format(totMatchAmt, 2)}</td>
            <td>${totPaid > 0 ? number_format(totPaid, 2) : '-'}</td>
          </tr>
        </tfoot>
      </table>
    </div>
    <div class="pad">
      <p class="muted"><b>"โยงกลับได้"</b> = ใบในงวดนั้นหาใบที่เราส่งไปเจอ (ผู้ป่วยนอกเทียบด้วยเลขใบแจ้งหนี้
        ผู้ป่วยในเทียบด้วยเลข AN) &middot; ที่โยงไม่ได้ส่วนใหญ่เป็นรายการไตเทียม (sys=HD)
        ซึ่งส่งคนละช่องทาง ไม่ได้ผ่านระบบนี้
        &middot; <b>"ได้รับเงินจริง"</b> ยังเป็น <code>-</code> เพราะไฟล์ที่ได้มาเป็นใบแจ้งยอด
        ยังไม่ใช่ใบแจ้งการโอนเงิน พอไฟล์รอบจ่ายเงินมาถึงช่องนี้จะขึ้นเอง</p>
    </div>
  </section>

  <section class="card">
    <div class="card-head">
      <div>
        <h2>ใบที่ส่งไปแล้วแต่ยังไม่เข้างวดไหนเลย</h2>
        <p class="head-sub">ผู้ป่วยนอก ข้าราชการ &middot; นับจากวันที่ทำใบแจ้งหนี้</p>
      </div>
      <form method="get" class="range">
        <select name="m">
          `);
    for (const m of months) {
      out.echo(`            <option value="${h(m['code'])}"${cur && m['code'] === cur['code'] ? ' selected' : ''}>${h(m['label'])}</option>
          `);
    }
    out.echo(`        </select>
        <button class="btn mini" type="submit">ดู</button>
      </form>
    </div>
    <div class="pad">
      <p style="font-size:30px;font-weight:700;margin:0 0 4px" class="num">
        ${number_format(miss.cases)} <em style="font-size:16px;font-weight:600;color:var(--ink-3);font-style:normal">ใบ</em>
      </p>
      <p class="muted" style="margin:0">รวม <b>${number_format(miss.amount, 2)}</b> บาท
        &middot; ส่งออกไปแล้วแต่ยังไม่ปรากฏในใบแจ้งยอดใบใด
        อาจเป็นงวดที่ สกส. ยังไม่ออกใบ หรือหลุดไปจริง ต้องไปตามที่โปรแกรมส่งเบิก</p>
    </div>
  </section>

  `);
    if (!empty(pick) && items.length) {
      out.echo(`  <section class="card">
    <div class="card-head">
      <div>
        <h2>รายการใน ${h(pick)}</h2>
        <p class="head-sub">แสดงไม่เกิน 300 รายการ</p>
      </div>
      <span>
        <a class="btn mini ${only === '' ? 'solid' : 'plain'}" href="?stm=${urlencode(pick)}">ทั้งหมด</a>
        <a class="btn mini ${only === 'no' ? 'solid' : 'plain'}" href="?stm=${urlencode(pick)}&only=no">เฉพาะที่โยงกลับไม่ได้</a>
      </span>
    </div>
    <div class="table-scroll">
      <table class="grid">
        <thead><tr class="ch">
          <th class="sticky c-name">เลขที่</th><th>ระบบ</th><th>HN</th><th>ชื่อ</th>
          <th>วันที่</th><th>ยอดตั้งเบิก</th><th>ได้รับจริง</th><th>งวด</th><th>โยงกลับ</th>
        </tr></thead>
        <tbody>
        `);
      for (const r of items) {
        out.echo(`          <tr class="data-row">
            <th class="sticky c-name">${h(s(r['invno']))}</th>
            <td>${h(s(r['sys']))}</td>
            <td>${h(s(r['hn']))}</td>
            <td style="text-align:left">${h(s(r['namepat']))}</td>
            <td>${h(s(r['dttran']).substring(0, 10))}</td>
            <td>${number_format(toFloat(r['amount']), 2)}</td>
            <td>${toFloat(r['paid']) > 0 ? number_format(toFloat(r['paid']), 2) : '-'}</td>
            <td>${h(s(r['rid']))}</td>
            <td>${r['ok'] === 'Y' ? 'ได้' : '<b class="num warn">ไม่ได้</b>'}</td>
          </tr>
        `);
      }
      out.echo(`        </tbody>
      </table>
    </div>
  </section>
  `);
    }
    out.echo('\n  ');
  }
  out.echo(`</main>
</body>
</html>
`);
};
export default page;
