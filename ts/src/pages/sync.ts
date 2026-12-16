/**
 * sync.php - ดึง "จำนวนเคสทั้งหมด" และ "ยอดเงินทั้งหมดใน HOSxP" ของเดือนที่เลือก
 *
 * ขั้นตอน: พรีวิวก่อนเสมอ (เทียบค่าเดิม vs ค่าใหม่) แล้วค่อยกดยืนยัน
 * เขียนทับเฉพาะ 2 คอลัมน์นี้เท่านั้น คอลัมน์สถานะการเบิกที่คีย์ไว้ไม่ถูกแตะ
 */
/**
 * รอบหนึ่งใช้เวลา ~60-70 วินาที (ฝั่งผู้ป่วยในอย่างเดียวก็หลายพัน admission)
 * php.ini บางเครื่องตั้ง max_execution_time = 60 -> กดจากหน้าเว็บแล้วตายกลางคัน
 * 23 ก.ย. 2569 เจอตอนทดสอบบน XAMPP: Fatal error ตอนดึงผู้ป่วยใน
 * (php.ini ของชุดพกพาตั้ง 0 ไว้อยู่แล้ว บรรทัดนี้กันเครื่องที่ไม่ได้ใช้ชุดพกพา)
 *
 * PORT: @set_time_limit(0) / memory_limit ลบออก - Node ไม่มีเพดานเวลาต่อคำขอ
 */
import type { Page } from '../web/page.js';
import { str } from '../web/phpreq.js';
import { auth_display_name, auth_user } from '../lib/auth.js';
import { ct_asset, ct_data_start, ct_db, ct_is_admin, ct_month_rows } from '../lib/db.js';
import { hx_pttype_fund_map, hx_pttype_info } from '../lib/hosxp_a.js';
import { hx_rule_label } from '../lib/hosxp_b.js';
import { ct_apply, ct_compute } from '../lib/compute.js';
import { empty, h, number_format, toFloat, urlencode } from '../lib/php.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const page: Page = async (req, out) => {
  const pdo = ct_db();

  const code = str(req.request['m']);
  const st = pdo.prepare("SELECT * FROM months WHERE code = ?");
  const month = st.get(code) as Row | undefined;
  if (!month) throw out.redirect('index.php');

  const funds = pdo.prepare("SELECT * FROM funds ORDER BY CASE section WHEN 'OPD' THEN 1 ELSE 2 END, sort_no").all() as Row[];

  // pttype -> กองทุน อ่านจาก pttype.sent_opd / sent_ipd ใน HOSxP (ผ่านตาราง sent_map)
  let fmap: { OPD: Map<string, string>; IPD: Map<string, string> } = { OPD: new Map(), IPD: new Map() };
  let mapErr = '';
  try {
    fmap = await hx_pttype_fund_map();
    await hx_pttype_info();
  } catch (e) { mapErr = e instanceof Error ? e.message : String(e); }
  const mapped = fmap.OPD.size + fmap.IPD.size > 0;

  const cur = ct_month_rows(pdo, month['id']);
  const curByCode: Record<string, Row> = {};
  for (const r of cur) curByCode[r['fund']['code']] = r;

  let error = '';
  let calc: Record<string, Row> = {};
  let took = 0.0;
  let pay: Row | null = null;
  let stat: Record<string, Row> = {};
  let leftover: Record<string, Row[]> = { 'OPD': [], 'IPD': [] };
  let res: Row = {};

  // ยอดชำระเงินเดิมของเดือนนี้ (ไว้เทียบตอนพรีวิว)
  const stSm = pdo.prepare("SELECT * FROM month_summary WHERE month_id = ?");
  const smOld = (stSm.get(month['id']) as Row | undefined) ?? { 'cash_received': 0, 'cash_pending': 0, 'total_revenue': 0 };

  // ช่วงวันที่ที่จะใช้ยิงจริง (ตัดไม่ให้ย้อนไปก่อนวันเริ่มใช้ HOSxP ของ รพ. นี้)
  const START   = ct_data_start();
  let qFrom     = String(month['date_from']);
  const qTo     = String(month['date_to']);
  let clamped   = false;
  if (START !== '' && qFrom !== '' && qFrom < START) { qFrom = START; clamped = true; }

  if (month['date_from'] === '' || month['date_to'] === '') {
    error = 'ยังไม่ได้ตั้งช่วงวันที่ของเดือนนี้ - ไปตั้งที่หน้า "ตั้งค่า" ก่อน';
  } else if (START !== '' && month['date_to'] < START) {
    error = 'เดือนนี้อยู่ก่อนวันเริ่มใช้ HOSxP XE (' + START + ') ในฐานยังไม่มีข้อมูลการเงิน/การจองเคลม '
          + 'ดึงอัตโนมัติไม่ได้ ต้องคีย์มือที่หน้าหลัก';
  } else if (mapErr !== '') {
    error = 'อ่านช่องทางส่งเบิกจาก HOSxP ไม่ได้: ' + mapErr;
  } else if (!mapped) {
    error = 'ยังไม่มีสิทธิไหนที่ตั้ง pttype.sent_opd / sent_ipd ไว้ใน HOSxP เลย '
          + '(หรือรหัสช่องทางยังไม่ได้จับคู่กับกองทุนที่หน้าตั้งค่า)';
  } else {
    try {
      res      = await ct_compute(pdo, qFrom, qTo);
      calc     = res['funds'];
      stat     = res['stat'];
      pay      = res['pay'];
      leftover = res['leftover'];
      took     = res['took'];
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  // ---------- ยืนยันการเขียน ----------
  if (req.method === 'POST' && error === '' && (req.post['action'] ?? '') === 'apply') {
    // ใช้ ct_apply() ตัวเดียวกับ cron_sync.php จะได้ไม่มีตรรกะการเขียน 2 ชุด
    const n = ct_apply(pdo, month, res, qFrom, qTo);
    throw out.redirect('index.php?m=' + urlencode(month['code']) + '&synced=' + n);
  }

  const fmt = (v: unknown, d = 2): string => number_format(toFloat(v), d);
  const diff = (old: unknown, nw: unknown): string => {
    const d = toFloat(nw) - toFloat(old);
    if (Math.abs(d) < 0.005) return '<span class="d-same">เท่าเดิม</span>';
    return '<span class="' + (d > 0 ? 'd-up' : 'd-down') + '">' + (d > 0 ? '+' : '') + number_format(d, 2) + '</span>';
  };

  out.echo(`<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ดึงข้อมูลจาก HOSxP - ${h(month['label'])}</title>
<link rel="stylesheet" href="${ct_asset('assets/style.css')}">
</head>
<body>

<header class="topbar">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>ดึงข้อมูลจาก HOSxP &mdash; ${h(month['label'])}</h1>
        <p class="sub">ช่วงวันที่ ${h(qFrom)} ถึง ${h(qTo)}</p>
      </div>
    </div>
    <div class="topbar-act">
      <a class="btn ghost" href="import.php">นำเข้าไฟล์ส่งเบิก</a>
      ${ct_is_admin() ? '<a class="btn ghost" href="setup.php">ตั้งค่า</a>' : ''}      <a class="btn ghost" href="index.php?m=${urlencode(month['code'])}">กลับหน้าหลัก</a>
      <span class="who">${h(auth_display_name(auth_user(req.session)))}</span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<main class="wrap">
  `);
  if (error !== '') {
    out.echo(`    <section class="card"><div class="pad">
      <p class="err-box">${h(error)}</p>
      <a class="btn dark" href="setup.php">ไปหน้าตั้งค่า</a>
    </div></section>
  `);
  } else {
    out.echo(`
    `);
    if (clamped) {
      out.echo(`      <p class="flash">เดือนนี้เริ่มก่อนวันขึ้นระบบ HOSxP XE &mdash; ตัดช่วงให้เริ่มที่ <b>${h(START)}</b> แล้ว
        (ตั้งไว้เดิม ${h(month['date_from'])})</p>
    `);
    }
    out.echo(`
    <section class="card">
      <div class="card-head">
        <div>
          <h2>พรีวิวก่อนบันทึก</h2>
          <p class="head-sub">อัปเดตเฉพาะ "จำนวนเคสทั้งหมด" กับ "ยอดเงินทั้งหมดใน HOSxP" &mdash; คอลัมน์สถานะการเบิกที่คีย์ไว้ไม่ถูกแตะ</p>
        </div>
      </div>
      <div class="pad">
        <table class="plain compare">
          <thead>
            <tr>
              <th rowspan="2">กองทุน</th>
              <th colspan="3">จำนวนเคสทั้งหมด</th>
              <th colspan="3">ยอดเงินทั้งหมดใน HOSxP</th>
            </tr>
            <tr><th class="n">เดิม</th><th class="n">ใหม่</th><th class="n">ต่าง</th><th class="n">เดิม</th><th class="n">ใหม่</th><th class="n">ต่าง</th></tr>
          </thead>
          <tbody>
          `);
    let tOldC = 0, tNewC = 0, tOldA = 0.0, tNewA = 0.0;
    for (const f of funds) {
      const old = curByCode[f['code']] ?? { 'cases_total': 0, 'amount_hosxp': 0 };
      const nw  = calc[f['code']] ?? { 'cases': 0, 'amount': 0 };
      tOldC += toFloat(old['cases_total']);  tNewC += toFloat(nw['cases']);
      tOldA += toFloat(old['amount_hosxp']); tNewA += toFloat(nw['amount']);
      out.echo(`            <tr>
              <td>${h(f['name'])}</td>
              <td class="n muted">${fmt(old['cases_total'], 0)}</td>
              <td class="n"><b>${fmt(nw['cases'], 0)}</b></td>
              <td class="n">${diff(old['cases_total'], nw['cases'])}</td>
              <td class="n muted">${fmt(old['amount_hosxp'])}</td>
              <td class="n"><b>${fmt(nw['amount'])}</b></td>
              <td class="n">${diff(old['amount_hosxp'], nw['amount'])}</td>
            </tr>
          `);
    }
    out.echo(`          </tbody>
          <tfoot>
            <tr>
              <td>รวมทั้งหมด</td>
              <td class="n">${fmt(tOldC, 0)}</td><td class="n">${fmt(tNewC, 0)}</td><td class="n">${diff(tOldC, tNewC)}</td>
              <td class="n">${fmt(tOldA)}</td><td class="n">${fmt(tNewA)}</td><td class="n">${diff(tOldA, tNewA)}</td>
            </tr>
          </tfoot>
        </table>

        <form method="post" class="confirm">
          <input type="hidden" name="m" value="${h(month['code'])}">
          <input type="hidden" name="action" value="apply">
          <button class="btn dark" type="submit">ยืนยัน บันทึกลงตาราง</button>
          <a class="btn plain" href="index.php?m=${urlencode(month['code'])}">ยกเลิก</a>
        </form>
      </div>
    </section>

    `);
    if (!empty(stat)) {
      out.echo(`    <section class="card">
      <div class="card-head">
        <div>
          <h2>สถานะการส่งเบิก (ดึงอัตโนมัติได้แล้ว)</h2>
          <p class="head-sub">กองทุนที่ยังไม่มีแหล่งข้อมูล คอลัมน์สถานะจะไม่ถูกแตะ ยังคีย์มือได้ตามเดิม</p>
        </div>
      </div>
      <div class="pad">
        `);
      for (const [fcode, s] of Object.entries(stat)) {
        let fname = '';
        for (const f of funds) if (f['code'] === fcode) fname = f['name'];
        out.echo(`          <h3 class="sub-h">${h(fname)}            <span class="muted">${h(s['label'])}</span></h3>
          `);
        if (toFloat(s['cases_notyet'] ?? 0) > 0) {
          out.echo(`            <p class="muted">ระบบส่งออกมีข้อมูลอยู่ ${number_format(s['cases_all'])} รายการ
              แต่เคสทั้งหมดของกลุ่มสิทธินี้มี ${number_format(toFloat(s['cases_sent']) + toFloat(s['cases_wait']))} เคส &mdash;
              ส่วนต่าง <b>${number_format(s['cases_notyet'])}</b> เคส คือที่ ETL ยังไม่ได้ดึงเข้าระบบส่งออก
              จึงนับรวมอยู่ใน "รอส่ง" ด้วย (หน้าจอแอปส่งออกจะโชว์แค่
              ${number_format(s['wait_in_system'] ?? 0)} เคส)</p>
          `);
        }
        out.echo(`          <table class="plain narrow">
            <thead><tr><th>สถานะ</th><th class="n">จำนวนเคส</th><th class="n">ยอดเงิน</th></tr></thead>
            <tbody>
              <tr><td><b>ส่งเบิกแล้ว</b></td><td class="n"><b>${number_format(s['cases_sent'])}</b></td><td class="n"><b>${fmt(s['amount_sent'])}</b></td></tr>
              <tr><td>&nbsp;&nbsp;ผ่าน (A)${s['amount_paid'] !== undefined && s['amount_paid'] !== null ? ' <span class="muted">รับจริง ' + fmt(s['amount_paid']) + '</span>' : ''}</td>
                <td class="n">${number_format(s['cases_pass'])}</td><td class="n">${fmt(s['amount_pass'])}</td></tr>
              <tr><td>&nbsp;&nbsp;ติด C</td><td class="n">${number_format(s['cases_c'])}</td><td class="n">${fmt(s['amount_c'])}</td></tr>
              <tr><td>&nbsp;&nbsp;รอตอบกลับ</td><td class="n">${number_format(s['cases_check'])}</td><td class="n">${fmt(s['amount_check'])}</td></tr>
              <tr><td>รอส่ง <span class="muted">= เคสทั้งหมด &minus; ส่งเบิก</span></td>
                <td class="n"><b>${number_format(s['cases_wait'])}</b></td>
                <td class="n"><b>${fmt(s['amount_wait'])}</b></td></tr>
              <tr class="sub"><td><span class="muted">&nbsp;&nbsp;ในนั้น อยู่ในระบบส่งออกแล้ว (ตรงกับหน้าจอแอปส่งออก)</span></td>
                <td class="n muted">${number_format(s['wait_in_system'] ?? 0)}</td>
                <td class="n muted">${fmt(s['wait_in_system_amt'] ?? 0)}</td></tr>
              <tr class="sub"><td><span class="muted">&nbsp;&nbsp;ในนั้น ETL ยังไม่ได้ดึงเข้าไป</span></td>
                <td class="n muted">${number_format(s['cases_notyet'] ?? 0)}</td>
                <td class="n muted">${fmt(s['amount_notyet'] ?? 0)}</td></tr>
            </tbody>
            <tfoot><tr><td>รวม (= จำนวนเคสทั้งหมด)</td>
              <td class="n">${number_format(toFloat(s['cases_sent']) + toFloat(s['cases_wait']))}</td>
              <td class="n">${fmt(toFloat(s['amount_sent']) + toFloat(s['amount_wait']))}</td></tr></tfoot>
          </table>
        `);
      }
      out.echo(`      </div>
    </section>
    `);
    }
    out.echo(`
    `);
    if (pay !== null) {
      out.echo(`    <section class="card">
      <div class="card-head">
        <div>
          <h2>ยอดชำระเงิน</h2>
          <p class="head-sub">
            รับชำระ = ใบเสร็จที่ออกในเดือนนี้
            (${pay['basis'] === 'patient_paid' ? 'เฉพาะส่วนที่คนไข้จ่ายเอง' : 'ยอดหน้าใบเสร็จ ทุกวิธีจ่าย'}) &middot;
            ค้างชำระ = ส่วนที่คนไข้ต้องจ่ายเองของเคสที่ยังไม่ออกใบเสร็จ
          </p>
        </div>
      </div>
      <div class="pad">
        <table class="plain compare">
          <thead><tr><th>รายการ</th><th class="n">เดิม</th><th class="n">ใหม่</th><th class="n">ต่าง</th></tr></thead>
          <tbody>
            <tr>
              <td>ยอดรับชำระเงิน (เงินสด / เครดิต / QR)</td>
              <td class="n muted">${fmt(smOld['cash_received'])}</td>
              <td class="n"><b>${fmt(pay['received'])}</b></td>
              <td class="n">${diff(smOld['cash_received'], pay['received'])}</td>
            </tr>
            <tr>
              <td>ยอดค้างชำระ (ไม่ได้ออกใบเสร็จ)
                <span class="muted">OPD ${number_format(pay['pending_opd_n'])} visit
                  ${fmt(pay['pending_opd'])} &middot; IPD ${number_format(pay['pending_ipd_n'])} an
                  ${fmt(pay['pending_ipd'])}</span></td>
              <td class="n muted">${fmt(smOld['cash_pending'])}</td>
              <td class="n"><b>${fmt(pay['pending'])}</b></td>
              <td class="n">${diff(smOld['cash_pending'], pay['pending'])}</td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td>รวมยอดชำระเงิน</td>
              <td class="n">${fmt(toFloat(smOld['cash_received']) + toFloat(smOld['cash_pending']))}</td>
              <td class="n">${fmt(toFloat(pay['received']) + toFloat(pay['pending']))}</td>
              <td class="n">${diff(toFloat(smOld['cash_received']) + toFloat(smOld['cash_pending']), toFloat(pay['received']) + toFloat(pay['pending']))}</td>
            </tr>
          </tfoot>
        </table>

        `);
      if (!empty(pay['by_pay_type'])) {
        out.echo(`          <h3 class="sub-h">แยกตามวิธีจ่าย (ยอดหน้าใบเสร็จ)</h3>
          <table class="plain narrow">
            <thead><tr><th>วิธีจ่าย</th><th class="n">ใบ</th><th class="n">ยอด</th></tr></thead>
            <tbody>
            `);
        for (const b of pay['by_pay_type'] as Row[]) {
          out.echo(`              <tr>
                <td>${h(b['name'])}</td>
                <td class="n muted">${number_format(b['bills'])}</td>
                <td class="n">${fmt(b['amount'])}</td>
              </tr>
            `);
        }
        out.echo(`            </tbody>
          </table>
        `);
      }
      out.echo(`      </div>
    </section>
    `);
    }
    out.echo(`
    <!-- ผลของเงื่อนไขนับเคส : ไว้ตรวจว่ากรองแล้วเหลือเท่าไหร่ สมเหตุสมผลไหม -->
    <section class="card">
      <div class="card-head">
        <div>
          <h2>ผลของเงื่อนไขการนับเคส</h2>
          <p class="head-sub">ดึงข้อมูลใช้เวลา ${number_format(took, 1)} วินาที &mdash; ถ้าคอลัมน์ "เข้าเงื่อนไข" ต่ำผิดปกติ แปลว่าฝั่งการเงินยังไม่ได้ทำรายการนั้น</p>
        </div>
      </div>
      <div class="pad">
        <table class="plain">
          <thead><tr><th>กองทุน</th><th>เงื่อนไข</th><th class="n">visit / admission ทั้งหมด</th><th class="n">เข้าเงื่อนไข</th><th class="n">คิดเป็น</th></tr></thead>
          <tbody>
          `);
    for (const f of funds) {
      const v  = calc[f['code']] ?? { 'cases': 0, 'cases_all': 0 };
      const fk = String(f['code']).split('_')[0];
      const p  = toFloat(v['cases_all']) > 0 ? toFloat(v['cases']) * 100 / toFloat(v['cases_all']) : 0;
      out.echo(`            <tr>
              <td>${h(f['name'])}</td>
              <td>${hx_rule_label(fk)}</td>
              <td class="n muted">${number_format(v['cases_all'])}</td>
              <td class="n"><b>${number_format(v['cases'])}</b></td>
              <td class="n ${p < 20 ? 'd-down' : ''}">${!empty(v['cases_all']) ? number_format(p, 1) + '%' : '-'}</td>
            </tr>
          `);
    }
    out.echo(`          </tbody>
        </table>
      </div>
    </section>

    `);
    for (const sec of ['OPD', 'IPD']) {
      const L = leftover[sec] ?? [];
      if (!L.length) continue;
      out.echo(`      <section class="card">
        <div class="card-head">
          <div>
            <h2>สิทธิที่ยังไม่ถูกนับ &mdash; ${sec}</h2>
            <p class="head-sub">ยังไม่ได้ตั้ง <code>pttype.${sec === 'OPD' ? 'sent_opd' : 'sent_ipd'}</code> ใน HOSxP
              หรือรหัสช่องทางยังไม่ได้จับคู่กับกองทุน &mdash; ยอดพวกนี้ <b>ไม่ถูกนับ</b></p>
          </div>
          <span class="muted">${L.length} สิทธิ</span>
        </div>
        <div class="pad">
          <table class="plain">
            <thead><tr><th>รหัส</th><th>ชื่อสิทธิ</th><th>sent_${sec.toLowerCase()}</th><th class="n">เคส</th><th class="n">ยอดเงิน</th></tr></thead>
            <tbody>
            `);
      for (const l of L.slice(0, 40)) {
        out.echo(`              <tr>
                <td class="mono">${l['pttype'] === '' ? '(ไม่ระบุสิทธิ)' : h(l['pttype'])}</td>
                <td>${h(l['name'])}</td>
                <td class="mono">${l['sent'] === ''
                      ? '<span class="muted">- ยังไม่ตั้ง -</span>'
                      : h(l['sent']) + ' <span class="muted">(ยังไม่จับคู่กองทุน)</span>'}</td>
                <td class="n">${fmt(l['cases'], 0)}</td>
                <td class="n">${fmt(l['amount'])}</td>
              </tr>
            `);
      }
      out.echo(`            </tbody>
          </table>
          `);
      if (L.length > 40) {
        out.echo(`            <p class="muted">แสดง 40 อันดับแรกจากทั้งหมด ${L.length} สิทธิ (เรียงตามยอดเงิน)</p>
          `);
      }
      out.echo(`        </div>
      </section>
    `);
    }
    out.echo(`
  `);
  }
  out.echo(`</main>
</body>
</html>
`);
};
export default page;
