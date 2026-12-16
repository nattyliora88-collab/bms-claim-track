/**
 * pending.php - แจกแจง "ยอดค้างชำระ (ไม่ได้ออกใบเสร็จ)" ว่าเป็นค่าอะไรบ้าง
 *
 * เงื่อนไขเดียวกับการ์ดหน้าแรกเป๊ะ ๆ (hx_pending_detail ใช้ WHERE ชุดเดียวกับ hx_payment)
 * ยอดรวมท้ายตารางจึงต้องตรงกับตัวเลขบนการ์ดเสมอ
 */
import type { Page } from '../web/page.js';
import { str } from '../web/phpreq.js';
import { auth_display_name, auth_user } from '../lib/auth.js';
import { ct_asset, ct_db, ct_setting } from '../lib/db.js';
import { ct_month_for } from '../lib/compute.js';
import { hx_pending_detail } from '../lib/hosxp.js';
import { date, empty, h, number_format, php_float_str, round, urlencode } from '../lib/php.js';

type Row = Record<string, any>;

/** strtoupper() ของ PHP 8 แปลงแค่ a-z */
const pupper = (s: string): string => s.replace(/[a-z]+/g, (m) => m.toUpperCase());
/** trim() ของ PHP ตัดแค่ " \t\n\r\0\x0B" */
const ptrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

const page: Page = async (req, out) => {
  const pdo     = ct_db();
  /* PORT: strtoupper(array) ของ PHP 8 = TypeError -> 500 หน้าว่าง (display_errors=0) */
  if (typeof req.get['section'] === 'object') { out.code(500); throw out.exit(); }
  const section = pupper(str(req.get['section'], 'OPD')) === 'IPD' ? 'IPD' : 'OPD';
  const income  = ptrim(str(req.get['income']));
  const ymd     = /^\d{4}-\d{2}-\d{2}$/;
  let from      = ptrim(str(req.get['from']));
  let to        = ptrim(str(req.get['to']));

  // ไม่ได้ส่งช่วงวันที่มา -> ใช้เดือนที่ครอบวันนี้
  /* PORT: $ ของ PCRE ยอมให้มี \n ปิดท้ายหนึ่งตัว แต่ trim() ตัด \n ไปแล้ว ผลจึงเท่ากัน */
  if (!ymd.test(from) || !ymd.test(to) || from > to) {
    const m = ct_month_for(pdo, date('Y-m-d'));
    from = m?.['date_from'] ?? date('Y-m-01');
    to   = m?.['date_to']   ?? date('Y-m-d');
  }

  let err = '';
  let byIncome: Row[] = [];
  let visits: Row[]   = [];
  try {
    byIncome = await hx_pending_detail(section, from, to, 'income');
    visits   = await hx_pending_detail(section, from, to, 'visit', income, 300);
  } catch (e) {
    err = e instanceof Error ? e.message : String(e);
  }

  let total = 0.0; let totalItems = 0;
  for (const r of byIncome) { total += r['amount']; totalItems += r['items']; }
  // เคสไม่ซ้ำรวม นับจากรายเคส (ตัดที่ 300 แถว ยอดรวมจึงใช้ของ byIncome)
  const cutoff   = visits.length >= 300;
  const hospital = ct_setting('hospital_name');
  const other    = section === 'OPD' ? 'IPD' : 'OPD';
  let incName    = '';
  for (const r of byIncome) if (r['income'] === income) incName = r['name'];
  const qs = (ex: Record<string, string> = {}): string => {
    const p: Record<string, string> = { section, from, to, income };
    for (const [k, v] of Object.entries(ex)) p[k] = v;
    if (p['income'] === '') delete p['income'];
    return 'pending.php?' + Object.entries(p).map(([k, v]) => urlencode(k) + '=' + urlencode(v)).join('&');
  };

  out.echo(`<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ยอดค้างชำระ ${section} - แจกแจงตามหมวดค่ารักษา</title>
<link rel="stylesheet" href="${ct_asset('assets/style.css')}">
</head>
<body>

<header class="topbar">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>ยอดค้างชำระ ${section}${hospital !== '' ? ' &middot; ' + h(hospital) : ''}</h1>
        <p class="sub">เคสที่ยังไม่ได้ออกใบเสร็จ ${h(from)} ถึง ${h(to)}</p>
      </div>
    </div>
    <div class="topbar-act">
      <a class="btn ghost" href="index.php">กลับหน้าหลัก</a>
      <a class="btn ghost" href="${qs({ section: other, income: '' })}">ดูฝั่ง ${other}</a>
      <button type="button" class="btn ghost" onclick="window.print()">พิมพ์ / PDF</button>
      <span class="who">${h(auth_display_name(auth_user(req.session)))}</span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<main class="wrap">
  ${!empty(err) ? `<p class="err-box">${h(err)}</p>` : ''}
  <section class="card">
    <div class="card-head">
      <div>
        <h2>ค้างชำระเป็นค่าอะไรบ้าง</h2>
        <p class="head-sub">
          ${section === 'OPD'
              ? 'รายการที่คนไข้ต้องจ่ายเอง (paidst = 01) ของ visit ที่ยังไม่มีใบเสร็จสถานะ OK'
              : 'รายการที่คนไข้ต้องจ่ายเอง (paidst = 01) ของ admission ที่จำหน่ายในช่วงนี้และยังไม่มีใบเสร็จ'}        </p>
      </div>
      <span class="tag s-cc">${number_format(total, 2)} บาท</span>
    </div>
    <div class="pad">
      `);
  if (!byIncome.length) {
    out.echo(`        <p class="muted">ไม่มีรายการค้างชำระในช่วงนี้</p>
      `);
  } else {
    out.echo(`      <table class="plain">
        <thead><tr>
          <th>หมวดค่ารักษา</th>
          <th class="n">${section === 'OPD' ? 'visit' : 'admission'}</th>
          <th class="n">รายการ</th>
          <th class="n">ยอดเงิน</th>
          <th class="n">สัดส่วน</th>
          <th></th>
        </tr></thead>
        <tbody>
        `);
    for (const r of byIncome) {
      const pc = total > 0 ? php_float_str(round(r['amount'] * 100 / total, 1)) : '0';
      const hl = r['income'] === income && income !== '';
      out.echo(`          <tr${hl ? ' class="hl"' : ''}>
            <td><b>${h(r['income'])}</b> ${h(r['name'])}</td>
            <td class="n">${number_format(r['cases'])}</td>
            <td class="n">${number_format(r['items'])}</td>
            <td class="n">${number_format(r['amount'], 2)}</td>
            <td class="n">${pc}%</td>
            <td class="n">
              `);
      if (hl) {
        out.echo(`                <a class="btn mini plain" href="${qs({ income: '' })}">เลิกกรอง</a>
              `);
      } else {
        out.echo(`                <a class="btn mini plain" href="${qs({ income: r['income'] })}">ดูรายเคส</a>
              `);
      }
      out.echo(`            </td>
          </tr>
        `);
    }
    out.echo(`        </tbody>
        <tfoot><tr class="total">
          <td>รวม</td><td></td>
          <td class="n">${number_format(totalItems)}</td>
          <td class="n">${number_format(total, 2)}</td>
          <td class="n">100%</td><td></td>
        </tr></tfoot>
      </table>
      <p class="muted">ตัวเลขรวมตรงกับการ์ด "ยอดค้างชำระ ${section}" บนหน้าหลัก
        เพราะใช้เงื่อนไขชุดเดียวกัน</p>
      `);
  }
  out.echo(`    </div>
  </section>

  `);
  if (visits.length) {
    out.echo(`  <section class="card">
    <div class="card-head">
      <div>
        <h2>รายเคส${income !== '' ? ' &mdash; เฉพาะหมวด ' + h(income + ' ' + incName) : ''}</h2>
        <p class="head-sub">เรียงจากยอดมากไปน้อย${cutoff ? ' &middot; แสดง 300 เคสแรก' : ''}</p>
      </div>
    </div>
    <div class="pad">
      <table class="plain">
        <thead><tr>
          <th>${section === 'OPD' ? 'VN' : 'AN'}</th>
          <th>HN</th>
          <th>วันที่</th>
          <th class="n">รายการ</th>
          <th class="n">ยอดค้าง</th>
        </tr></thead>
        <tbody>
        `);
    for (const v of visits) {
      out.echo(`          <tr>
            <td class="mono">${h(v['ref'])}</td>
            <td class="mono">${h(v['hn'])}</td>
            <td>${h(v['vstdate'] ?? '')}</td>
            <td class="n">${number_format(v['items'])}</td>
            <td class="n">${number_format(v['amount'], 2)}</td>
          </tr>
        `);
    }
    out.echo(`        </tbody>
      </table>
      `);
    if (cutoff) {
      out.echo(`        <p class="muted">มีมากกว่า 300 เคส &mdash; ตัดให้เหลือ 300 เคสที่ยอดสูงสุด
          ถ้าต้องการครบทุกเคส กดดูทีละหมวดจะได้ครบกว่า</p>
      `);
    }
    out.echo(`    </div>
  </section>
  `);
  }
  out.echo(`</main>
</body>
</html>
`);
};
export default page;
