/**
 * setup.php - ตั้งค่าการดึงข้อมูลอัตโนมัติจาก HOSxP
 *   1) ทดสอบการเชื่อมต่อ
 *   2) ค่าของโรงพยาบาลนี้ (ชื่อ รพ. / วันเริ่มใช้ HOSxP / นิยามการนับเคส)
 *   3) ช่วงวันที่ของแต่ละเดือน
 *   4) จับคู่สิทธิการรักษา (pttype) -> กองทุน
 *
 * ค่าทั้งหมดในหน้านี้เก็บลง SQLite ไม่ต้องแก้ไฟล์ PHP
 * -> เอาแอปไปลง รพ. อื่นได้ แก้แค่ค่าเชื่อมต่อใน config.php
 */
import bcrypt from 'bcryptjs';
import type { Page } from '../web/page.js';
import { phpJson } from '../web/page.js';
import { str, type PhpVal } from '../web/phpreq.js';
import { auth_display_name, auth_init, auth_user } from '../lib/auth.js';
import {
  ct_asset, ct_case_rule, ct_data_start, ct_db, ct_default_range, ct_fund_keys, ct_is_admin,
  ct_save_sent_map, ct_save_settings, ct_sent_map, ct_setting, ct_setting_defaults,
} from '../lib/db.js';
import { hx_detect_start, hx_probe, hx_pttype_fund_map, hx_pttypes, type HxFundMap } from '../lib/hosxp_a.js';
import { hx_rule_name } from '../lib/hosxp_b.js';
import { hx_close } from '../lib/hxconn.js';
import {
  ct_secure_conf_file, ct_secure_key_damaged, ct_secure_load, ct_secure_save, hx_config_reset, type HxConfig,
} from '../lib/secureconf.js';
import { empty, h, number_format, rawurlencode, toInt } from '../lib/php.js';

/* PORT: ตัวช่วยเฉพาะหน้านี้ */
/** PHP trim() ตัดเฉพาะ " \t\n\r\0\x0B" */
const ptrim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
/** (int)$_POST['x'] - array ว่าง = 0, array มีของ = 1 */
const pint = (v: PhpVal | undefined): number =>
  typeof v === 'object' && v !== null ? (Object.keys(v).length ? 1 : 0) : toInt(v ?? 0);

/**
 * password_hash(PASSWORD_DEFAULT) / password_verify() ของ PHP
 * PORT: ตัวใน lib/auth.ts ไม่ได้ export - ใช้ bcryptjs ตรง ๆ แบบเดียวกัน (หัว $2y$ ตามที่ PHP เขียน)
 */
const password_hash = (p: string): string => bcrypt.hashSync(p, 10).replace(/^\$2a\$/, '$2y$');
const password_verify = (p: string, hash: string): boolean => {
  try { return bcrypt.compareSync(p, hash); } catch { return false; }
};

/** คีย์ของ array PHP: สตริงเลขจำนวนเต็มแบบ canonical กลายเป็น int */
const phpKey = (k: string): string | number => (/^(0|-?[1-9]\d*)$/.test(k) && Number.isSafeInteger(Number(k)) ? Number(k) : k);
const isNumStr = (s: string): boolean => /^[ \t\n\r\v\f]*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?[ \t\n\r\v\f]*$/.test(s);
const bcmp = (a: string, b: string): number => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
/** ksort() SORT_REGULAR ของ PHP 8 (เทียบคีย์ int/สตริงแบบ PHP 8) */
function ksortCmp(x: string, y: string): number {
  const a = phpKey(x), b = phpKey(y);
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === 'number' || typeof b === 'number') {
    const s = String(typeof a === 'number' ? b : a);
    if (isNumStr(s)) { const p = Number(x), q = Number(y); return p < q ? -1 : p > q ? 1 : 0; }
    const r = bcmp(String(a), String(b));
    return r < 0 ? -1 : r > 0 ? 1 : 0;
  }
  if (isNumStr(a) && isNumStr(b)) { const p = Number(a), q = Number(b); return p < q ? -1 : p > q ? 1 : 0; }
  const r = bcmp(a, b);
  return r < 0 ? -1 : r > 0 ? 1 : 0;
}
/** ค่าจาก HOSxP -> (string) */
const s_ = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? '1' : '') : String(v));

const page: Page = async (req, out) => {
  const pdo  = ct_db();
  let msg    = '';
  const FUND = ct_fund_keys();

  /**
   * หน้านี้แก้นิยาม/ช่วงวันที่ของทั้งระบบ คนที่ล็อกอินมาดูตัวเลขไม่ควรแก้ได้
   * เปิดได้เฉพาะบัญชีที่เป็นผู้ดูแล (role=admin หรืออยู่ในช่อง "ผู้ใช้ที่เป็นผู้ดูแล")
   * ปุ่ม "ตั้งค่า" บนหัวจอก็ซ่อนให้แล้ว อันนี้กันคนพิมพ์ URL ตรงเข้ามา
   */
  if (!ct_is_admin()) {
    out.code(403);
    const me = h(auth_display_name(auth_user(req.session)));
    const un = h(String(auth_user(req.session)?.['username'] ?? '-'));
    out.echo(`    <!doctype html>
    <html lang="th"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>หน้าตั้งค่าเปิดได้เฉพาะผู้ดูแลระบบ</title>
    <link rel="stylesheet" href="${ct_asset('assets/style.css')}"></head><body>
    <header class="topbar"><div class="wrap topbar-in">
      <div class="brand"><div class="brand-mark">CT</div><div>
        <h1>หน้าตั้งค่าเปิดได้เฉพาะผู้ดูแลระบบ</h1>
        <p class="sub">บัญชีทั่วไปดูตัวเลขได้ตามปกติ แต่แก้ค่าตั้งค่าไม่ได้</p>
      </div></div>
      <div class="topbar-act"><a class="btn ghost" href="index.php">กลับหน้าหลัก</a></div>
    </div></header>
    <main class="wrap"><section class="card"><div class="pad">
      <p class="muted">ค่าในหน้าตั้งค่ามีผลกับตัวเลขของทุกคนที่เปิดดู
        (นิยามการนับเคส ช่วงวันที่ของแต่ละเดือน การจับคู่สิทธิ)
        จึงเปิดให้แก้เฉพาะผู้ดูแลระบบ</p>
      <ul class="kv">
        <li><span>ล็อกอินอยู่ในชื่อ</span><b>${me}</b></li>
        <li><span>ชื่อผู้ใช้</span><b>${un}</b></li>
      </ul>
      <p class="muted">ถ้าต้องการให้บัญชีนี้แก้ได้ ให้ผู้ดูแลเอาชื่อผู้ใช้ <b>${un}</b>
        ไปใส่ในช่อง "ผู้ใช้ที่เป็นผู้ดูแล" ในหน้าตั้งค่า</p>
    </div></section></main></body></html>
    `);
    throw out.exit();
  }

  if (req.method === 'POST') {
    const P = req.post;
    const act = P['action'] ?? '';
    if (act === 'settings') {
      const kv: Record<string, string> = {};
      for (const k of Object.keys(ct_setting_defaults())) {
        if (P[k] !== undefined) kv[k] = ptrim(str(P[k]));
      }
      kv['opd_exclude_admitted'] = P['opd_exclude_admitted'] !== undefined ? '1' : '0';
      ct_save_settings(kv);
      msg = 'บันทึกการตั้งค่าแล้ว';
    } else if (act === 'ranges' && pint(P['del']) > 0) {
      /**
       * ***ลบเดือนทิ้งทั้งเดือน*** (mazza 14 ธ.ค. 2569)
       *
       * เดิมเพิ่มเดือนได้อย่างเดียว เอาออกไม่ได้ พอ ct_seed() รุ่นเก่าแถมเดือนตัวอย่าง
       * ปี 2568 ไปกับฐานใหม่ทุกชุด รพ.ที่ลงใหม่เลยมีเดือนที่ไม่ใช่ของตัวเองค้างอยู่
       * แล้วเอาออกไม่ได้นอกจากลบไฟล์ฐานทิ้งทั้งไฟล์ (เสียการตั้งค่าทั้งหมด)
       *
       * ***ต้องกวาดตารางลูกให้หมดด้วย*** claim_data กับ month_summary มี
       * ON DELETE CASCADE อยู่แล้ว (เปิด PRAGMA foreign_keys ไว้ใน ct_db())
       * แต่ notsent_case ผูกด้วย month_id เฉย ๆ ไม่มี FK ถ้าไม่ลบจะกลายเป็นขยะ
       * และ ***SQLite เอา id เดิมไปใช้ซ้ำกับเดือนที่เพิ่มทีหลังได้*** ตัวเลขจะปนกัน
       * sync_log / month_snapshot ผูกด้วย month_code กวาดทิ้งด้วยกันเลย
       */
      const did = pint(P['del']);
      const mr  = pdo.prepare("SELECT code, label FROM months WHERE id = ?");
      /* เหลือเดือนเดียวแล้วลบทิ้ง = หน้าแรกไม่มีเดือนให้เปิด หัวรายงานว่างเปล่า
         ให้เพิ่มเดือนใหม่ก่อนค่อยลบเดือนสุดท้าย */
      const left = toInt(pdo.prepare("SELECT COUNT(*) FROM months").pluck().get());
      let m: Record<string, unknown> | undefined;
      if (left <= 1) {
        msg = 'ลบไม่ได้ ต้องเหลือไว้อย่างน้อย 1 เดือน - เพิ่มเดือนใหม่ก่อนแล้วค่อยลบเดือนนี้';
      } else if ((m = mr.get(did) as Record<string, unknown> | undefined)) {
        const mm = m;
        pdo.transaction(() => {
          pdo.prepare("DELETE FROM notsent_case   WHERE month_id   = ?").run(did);
          pdo.prepare("DELETE FROM sync_log       WHERE month_code = ?").run(mm['code']);
          pdo.prepare("DELETE FROM month_snapshot WHERE month_code = ?").run(mm['code']);
          pdo.prepare("DELETE FROM claim_data     WHERE month_id   = ?").run(did);
          pdo.prepare("DELETE FROM month_summary  WHERE month_id   = ?").run(did);
          pdo.prepare("DELETE FROM months         WHERE id         = ?").run(did);
        })();
        msg = 'ลบเดือน ' + String(mm['label']) + ' พร้อมตัวเลขของเดือนนั้นแล้ว';
      } else {
        msg = 'ไม่เจอเดือนที่จะลบ (อาจมีคนลบไปก่อนแล้ว)';
      }
    } else if (act === 'ranges') {
      const up = pdo.prepare("UPDATE months SET date_from = ?, date_to = ?, period = ? WHERE id = ?");
      const from = P['from'];
      const to = P['to'];
      const period = P['period'];
      if (typeof from === 'object' && from !== null) {
        for (const [id, f] of Object.entries(from)) {
          const t  = typeof to === 'object' && to !== null ? str(to[id]) : '';
          const pd = ptrim(typeof period === 'object' && period !== null ? str(period[id]) : '');
          up.run(ptrim(str(f)), ptrim(t), pd, toInt(id));
        }
      }
      msg = 'บันทึกช่วงวันที่แล้ว';
    } else if (act === 'addmonth') {
      const code  = ptrim(str(P['code']));
      const label = ptrim(str(P['label']));
      if (/^\d{4}-\d{2}$/.test(code) && label !== '') {
        const [f, t] = ct_default_range(code);
        const ins = pdo.prepare(`INSERT OR IGNORE INTO months (code,label,period,sort_key,date_from,date_to)
                                  VALUES (?,?,?,?,?,?)`);
        const r = ins.run(code, label, ptrim(str(P['period'])), code, f, t);
        msg = r.changes ? `เพิ่มเดือน ${label} แล้ว` : `มีเดือน ${label} อยู่แล้ว`;
      } else {
        msg = 'รหัสเดือนต้องเป็นรูปแบบ 2569-08 และต้องมีชื่อเดือน';
      }
    } else if (act === 'sentmap') {
      const rows: Record<string, unknown>[] = [];
      const sent = P['sent'];
      if (typeof sent === 'object' && sent !== null) {
        for (const [sec, codes] of Object.entries(sent)) {
          // (array)$codes - สตริงเดี่ยวกลายเป็น [0 => สตริง]
          const arr: Record<string, PhpVal> = typeof codes === 'object' ? codes : { '0': codes };
          for (const [code, fk] of Object.entries(arr)) {
            if (fk === '') continue;
            rows.push({ 'section': sec, 'code': code, 'fund_key': fk });
          }
        }
      }
      ct_save_sent_map(rows);
      msg = 'บันทึกการจับคู่ช่องทางส่งเบิกแล้ว (' + rows.length + ' รหัส)';
    } else if (act === 'conn') {
      // ค่าเชื่อมต่อ HOSxP - เข้ารหัสเก็บไว้นอกโฟลเดอร์เว็บ ไม่เขียนลงไฟล์ .php
      const cur  = ct_secure_load();
      const pass = str(P['c_pass']);
      const nw: HxConfig = {
        'driver':     (P['c_driver'] ?? 'pgsql') === 'mysql' ? 'mysql' : 'pgsql',
        'host':       ptrim(str(P['c_host'])),
        'port':       P['c_port'] === undefined ? 5432 : pint(P['c_port']),
        'name':       ptrim(str(P['c_name'])),
        'user':       ptrim(str(P['c_user'])),
        // เว้นว่าง = ใช้รหัสเดิม (หน้าเว็บไม่เคยส่งรหัสเดิมออกมาให้เห็น)
        'pass':       pass !== '' ? pass : s_(cur['pass'] ?? ''),
        'tis620':     (P['c_tis620'] ?? '0') === '1',
        'timeout_ms': Math.max(1000, P['c_timeout'] === undefined ? 180000 : pint(P['c_timeout'])),
      };
      if (nw.host === '' || nw.name === '' || nw.user === '') {
        msg = 'ต้องกรอก IP เครื่องฐานข้อมูล ชื่อฐาน และชื่อผู้ใช้ให้ครบ';
      } else {
        const ok = ct_secure_save(nw);
        /* PORT: PHP อ่านค่าเชื่อมต่อใหม่ทุกคำขอ - Node จำค่า/คอนเนคชันไว้ทั้งโปรเซส
           ล้างทิ้งให้คำขอถัดไป (หน้าที่ redirect ไป) ต่อด้วยค่าใหม่ */
        if (ok) { hx_config_reset(); await hx_close(); }
        msg = ok
          ? 'บันทึกค่าเชื่อมต่อแล้ว (เข้ารหัสเก็บไว้นอกโฟลเดอร์เว็บ) - ต้องปิดเปิดเซิร์ฟเวอร์ใหม่ถึงจะมีผลเต็มที่'
          : 'เขียนไฟล์ค่าเชื่อมต่อไม่สำเร็จ - ตรวจสิทธิ์เขียนโฟลเดอร์ secure\\';
      }
    } else if (act === 'passwd') {
      // เปลี่ยนรหัสบัญชี admin ของแอป (ตัวสำรองเวลา HOSxP ล่ม)
      const p1 = str(P['p1']);
      const p2 = str(P['p2']);
      if (Buffer.byteLength(p1, 'utf8') < 8) msg = 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัว';
      else if (p1 !== p2)                     msg = 'รหัสผ่านสองช่องไม่ตรงกัน';
      else {
        auth_init().prepare("UPDATE app_user SET pass_hash = ? WHERE username = 'admin'")
                   .run(password_hash(p1));
        msg = 'เปลี่ยนรหัสผ่านบัญชี admin แล้ว';
      }
    }
    throw out.redirect('setup.php?msg=' + rawurlencode(msg));
  }
  msg = str(req.get['msg']);

  // ค่าเชื่อมต่อปัจจุบัน (ถอดรหัสมาเติมในฟอร์ม - ยกเว้นรหัสผ่านที่ไม่ส่งออกหน้าจอ)
  // PORT: $a + $b ของ PHP = คีย์ของ $a ชนะ
  const conn: Record<string, unknown> = { 'driver': 'pgsql', 'host': '', 'port': 5432,
                                          'name': '', 'user': '', 'pass': '',
                                          'tis620': false, 'timeout_ms': 180000, ...ct_secure_load() };

  const probe  = await hx_probe();
  const months = pdo.prepare("SELECT * FROM months ORDER BY sort_key").all() as Record<string, unknown>[];

  let ptError = '';
  let ptList: Record<string, unknown>[] = [];
  let detect: Record<string, string> = {};
  let fmap: Pick<HxFundMap, '_codes' | '_blank'> = { _codes: { OPD: new Map(), IPD: new Map() }, _blank: { OPD: new Map(), IPD: new Map() } };
  if (probe.ok) {
    try {
      ptList = await hx_pttypes();
      fmap   = await hx_pttype_fund_map();
    } catch (e) { ptError = e instanceof Error ? e.message : String(e); }
    if (req.get['detect'] !== undefined) detect = await hx_detect_start();
  }
  const sentMap = ct_sent_map();
  const START = ct_data_start();

  // บัญชี admin ยังเป็นรหัสตั้งต้นอยู่ไหม (เอาไว้เตือนบนหน้าจอ)
  let pwDefault = false;
  const row = auth_init().prepare("SELECT pass_hash FROM app_user WHERE username = 'admin'").get() as { pass_hash: string } | undefined;
  if (row) pwDefault = password_verify('claim@1234', String(row.pass_hash));

  const ruleSrc: Record<string, string> = {
    'claim': 'fdh_claim_status (จองเคลมสำเร็จ ไม่ถูกยกเลิก)',
    'debt':  'rcpt_debt (มีใบแจ้งหนี้ในเดือนนั้น)',
    'all':   'ovst / ipt ทั้งหมดของกลุ่มสิทธิ',
  };
  const sel = (b: boolean): string => (b ? 'selected' : '');

  out.echo(`<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ตั้งค่าการดึงข้อมูลจาก HOSxP</title>
<link rel="stylesheet" href="${ct_asset('assets/style.css')}">
</head>
<body>

<header class="topbar">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>ตั้งค่าการดึงข้อมูลจาก HOSxP</h1>
        <p class="sub">แอปนี้อ่านอย่างเดียว ไม่เขียนอะไรลง HOSxP</p>
      </div>
    </div>
    <div class="topbar-act">
      <a class="btn ghost" href="index.php">กลับหน้าหลัก</a>
      <span class="who">${h(auth_display_name(auth_user(req.session)))}</span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<main class="wrap">
  ${!empty(msg) ? `<p class="flash">${h(msg)}</p>` : ''}
  <!-- 1) การเชื่อมต่อ -->
  <section class="card">
    <div class="card-head">
      <div>
        <h2>1. การเชื่อมต่อ HOSxP</h2>
        <p class="head-sub">เก็บแบบเข้ารหัสไว้นอกโฟลเดอร์เว็บ ไม่ได้อยู่ในไฟล์ <code>config.php</code> แล้ว</p>
      </div>
      <span class="tag ${probe.ok ? 's-sent' : 's-cc'}">${probe.ok ? 'ต่อได้' : 'ต่อไม่ได้'}</span>
    </div>
    <div class="pad">
      `);
  if (ct_secure_key_damaged()) {
    out.echo(`        <p class="err-box">
          <b>ไฟล์กุญแจ <code>secure\\app.key</code> เสียหาย</b> &mdash;
          ค่าเชื่อมต่อที่เข้ารหัสไว้ใน <code>secure\\config.enc</code> จึงถอดไม่ได้
          ระบบ<b>ไม่ได้เขียนทับกุญแจเดิม</b> เผื่อยังกู้กลับได้<br>
          ถ้ามีสำเนา <code>app.key</code> ตัวเดิมอยู่ ให้เอามาวางคืนแล้วรีเฟรชหน้านี้ &middot;
          ถ้าไม่มีแล้ว ให้ลบทั้ง <code>app.key</code> และ <code>config.enc</code> ทิ้ง
          แล้วกรอกค่าเชื่อมต่อใหม่ในฟอร์มข้างล่าง (ระบบจะสร้างกุญแจใหม่ให้เอง)
        </p>
      `);
  }
  out.echo('      ');
  if (!probe.ok) {
    out.echo(`        <p class="err-box">${h(probe.error)}</p>
      `);
  }
  out.echo(`      <ul class="kv">
        `);
  for (const [k, v] of Object.entries(probe.info)) {
    out.echo(`          <li><span>${h(k)}</span><b>${h(v)}</b></li>
        `);
  }
  out.echo(`      </ul>

      <h3 class="sub-h">แก้ค่าเชื่อมต่อ</h3>
      <form method="post">
        <input type="hidden" name="action" value="conn">
        <div class="setgrid">
          <label>ชนิดฐานข้อมูล
            <select name="c_driver">
              <option value="pgsql" ${sel(conn['driver'] === 'pgsql')}>PostgreSQL</option>
              <option value="mysql" ${sel(conn['driver'] === 'mysql')}>MySQL / MariaDB</option>
            </select>
            <small>HOSxP XE ใช้ได้ทั้งสองแบบ</small>
          </label>
          <label>เครื่องฐานข้อมูล (IP)
            <input type="text" name="c_host" value="${h(conn['host'])}" placeholder="192.168.1.100">
          </label>
          <label>พอร์ต
            <input type="number" name="c_port" value="${toInt(conn['port'])}" min="1" max="65535">
            <small>PostgreSQL 5432 &middot; MySQL 3306</small>
          </label>
          <label>ชื่อฐานข้อมูล
            <input type="text" name="c_name" value="${h(conn['name'])}" placeholder="hosxp_db">
          </label>
          <label>ชื่อผู้ใช้
            <input type="text" name="c_user" value="${h(conn['user'])}" autocomplete="off">
          </label>
          <label>รหัสผ่าน
            <input type="password" name="c_pass" value="" autocomplete="new-password"
                   placeholder="${conn['pass'] !== '' ? 'ตั้งไว้แล้ว - เว้นว่าง = ใช้ของเดิม' : 'ยังไม่ได้ตั้ง'}">
            <small>เว้นว่างไว้ถ้าไม่ต้องการเปลี่ยน &middot; ระบบไม่เคยแสดงรหัสเดิมออกมา</small>
          </label>
          <label>เวลาสูงสุดต่อคิวรี (มิลลิวินาที)
            <input type="number" name="c_timeout" value="${toInt(conn['timeout_ms'])}" min="1000" step="1000">
            <small>กันคิวรีค้างยาวจนไปกวนงานคนอื่นบนฐาน</small>
          </label>
          <label>แปลงข้อความไทยเอง (TIS-620)
            <select name="c_tis620">
              <option value="0" ${!empty(conn['tis620']) ? '' : 'selected'}>ไม่ต้อง (PostgreSQL)</option>
              <option value="1" ${!empty(conn['tis620']) ? 'selected' : ''}>ต้องแปลง (MySQL tis620)</option>
            </select>
          </label>
        </div>
        <button class="btn dark" type="submit">บันทึกค่าเชื่อมต่อ</button>
      </form>

      <p class="muted" style="margin-top:14px">
        ค่าพวกนี้ถูกเข้ารหัส (AES-256-GCM) เก็บที่ <code>${h(ct_secure_conf_file())}</code>
        เปิดด้วย Notepad แล้วอ่านไม่ออก และอยู่นอกโฟลเดอร์ที่เว็บเสิร์ฟ จึงโหลดผ่าน URL ไม่ได้<br>
        <b>ที่กันไม่ได้คือ</b> คนที่เข้าถึงเครื่องนี้ได้ทั้งเครื่อง เพราะแอปต้องถอดรหัสเองเพื่อต่อฐาน
        &mdash; ป้องกันจริงต้องคุมสิทธิ์เข้าถึงเครื่องกับโฟลเดอร์ <code>secure\\</code> ด้วย
      </p>
    </div>
  </section>

  <!-- 2) ค่าของโรงพยาบาลนี้ -->
  <section class="card">
    <div class="card-head">
      <div>
        <h2>2. ค่าของโรงพยาบาลนี้</h2>
        <p class="head-sub">เอาแอปไปลง รพ. อื่นได้ แก้แค่ค่าเชื่อมต่อใน <code>config.php</code> แล้วมาตั้งค่าหน้านี้</p>
      </div>
    </div>
    <form method="post" class="pad">
      <input type="hidden" name="action" value="settings">

      <div class="setgrid">
        <label>ชื่อโรงพยาบาล
          <input type="text" name="hospital_name" value="${h(ct_setting('hospital_name'))}"
                 placeholder="เช่น โรงพยาบาลหาดใหญ่">
          <small>แสดงบนหัวรายงานและตอนพิมพ์</small>
        </label>

        <label>วันเริ่มใช้ HOSxP XE
          <input type="date" name="data_start" id="dataStart" value="${h(START)}">
          <small>เดือนที่จบก่อนวันนี้จะดึงอัตโนมัติไม่ได้ (ยังคีย์มือได้) &middot; เว้นว่าง = ไม่กัน</small>
        </label>

        <label>ฐานของ "ยอดเงินทั้งหมดใน HOSxP"
          <select name="amount_basis">
            <option value="total" ${sel(ct_setting('amount_basis') === 'total')}>ยอดรวมทั้งใบ (sum_price)</option>
            <option value="debt"  ${sel(ct_setting('amount_basis') === 'debt')}>เฉพาะยอดลูกหนี้สิทธิ (paidst=02)</option>
          </select>
          <small>ถ้าฐานยังไม่ได้ลง paidst ให้ใช้ยอดรวมทั้งใบ ไม่งั้นจะได้ 0</small>
        </label>

        <label>ยอดรับชำระเงิน นับจาก
          <select name="cash_basis">
            <option value="receipt_total" ${sel(ct_setting('cash_basis') === 'receipt_total')}>ยอดหน้าใบเสร็จ ทุกวิธีจ่าย (เงินสด+เครดิต+QR)</option>
            <option value="patient_paid"  ${sel(ct_setting('cash_basis') === 'patient_paid')}>เฉพาะส่วนที่คนไข้จ่ายเอง (paidst=01)</option>
          </select>
          <small>ยอดหน้าใบเสร็จรวมส่วนที่กองทุนจ่ายไว้ด้วย จึงสูงกว่าเงินที่คนไข้ควักจริง</small>
        </label>

        <label>IPD นับเคสตามวัน
          <select name="ipd_date">
            <option value="dchdate" ${sel(ct_setting('ipd_date') === 'dchdate')}>วันจำหน่าย (dchdate)</option>
            <option value="regdate" ${sel(ct_setting('ipd_date') === 'regdate')}>วันรับไว้ (regdate)</option>
          </select>
          <small>ปกติเบิกหลังจำหน่าย จึงใช้วันจำหน่าย</small>
        </label>

        <label>ผู้ใช้ที่เป็นผู้ดูแล
          <input type="text" name="admin_users" value="${h(ct_setting('admin_users'))}"
                 placeholder="เช่น mazza, somchai">
          <small>ชื่อผู้ใช้ HOSxP ที่ให้เข้าหน้าตั้งค่าได้ คั่นด้วยจุลภาค &middot;
            บัญชี <code>admin</code> ของแอปเป็นผู้ดูแลอยู่แล้ว &middot;
            คนอื่นจะไม่เห็นปุ่ม "ตั้งค่า" และเปิด setup.php ตรง ๆ ไม่ได้</small>
        </label>

        <label>สิทธิที่ไม่นับทุกกอง (พรบ. / ประกันชีวิต / รัฐวิสาหกิจ)
          <input type="text" name="thirdparty_pttypes"
                 value="${h(ct_setting('thirdparty_pttypes'))}"
                 placeholder="เช่น 23,24,71">
          <small>ใส่ <b>รหัสสิทธิของโรงพยาบาลเรา</b> คั่นด้วยจุลภาค &middot;
            ใบไหนมีสิทธิพวกนี้พ่วงอยู่จะถูกตัดออกจากทุกกอง (ต้องเรียกเก็บต้นสังกัด/บริษัทก่อน)
            &middot; ใส่ <code>-</code> ถ้าไม่ต้องการตัดสิทธิไหนเลย &middot;
            <b>รหัสของแต่ละโรงพยาบาลไม่เหมือนกัน</b> ตรวจกับทะเบียนสิทธิของตัวเองก่อนเสมอ</small>
        </label>
      </div>

      <p class="chk">
        <label><input type="checkbox" name="opd_exclude_admitted" value="1"
               ${ct_setting('opd_exclude_admitted') === '1' ? 'checked' : ''}>
          ตัด visit ที่ถูก admit ออกจากฝั่ง OPD (กันนับซ้ำกับ IPD)</label>
      </p>

      <h3 class="sub-h">นิยาม "จำนวนเคสทั้งหมด" ของแต่ละกองทุน</h3>
      <table class="plain narrow">
        <thead><tr><th>กองทุน</th><th>นับเฉพาะเคสที่</th><th>ดูจาก</th></tr></thead>
        <tbody>
        `);
  for (const [k, label] of Object.entries(FUND)) {
    const curRule = ct_case_rule(k);
    out.echo(`          <tr>
            <td><b>${label}</b></td>
            <td>
              <select name="rule_${k}" data-rule>
                `);
    for (const r of ['claim', 'debt', 'all']) {
      out.echo(`                  <option value="${r}" ${sel(curRule === r)}>${hx_rule_name(r)}</option>
                `);
    }
    out.echo(`              </select>
            </td>
            <td class="muted src">${ruleSrc[curRule] ?? ''}</td>
          </tr>
        `);
  }
  out.echo(`        </tbody>
      </table>

      <button class="btn dark" type="submit">บันทึกการตั้งค่า</button>
    </form>

    <div class="pad detect-box">
      <b>ไม่รู้ว่าเริ่มใช้ HOSxP XE วันไหน?</b>
      <a class="btn plain" href="setup.php?detect=1#detect">ตรวจหาจากฐานให้</a>
      `);
  if (req.get['detect'] !== undefined) {
    out.echo(`        <div id="detect">
          `);
    if (empty(detect)) {
      out.echo(`            <p class="muted">หาไม่เจอ (ตารางที่ใช้ตรวจยังว่าง) ต้องถามทีมที่ติดตั้งเอาครับ</p>
          `);
    } else {
      out.echo(`            <p class="muted">วันแรกสุดที่พบในแต่ละตาราง &mdash; ตารางพวกนี้เกิดตอนใช้งานจริง ไม่ใช่ข้อมูลที่ migrate เข้ามา กดเพื่อใส่ในช่องด้านบน</p>
            <p class="detect-list">
            `);
      for (const [label, d] of Object.entries(detect)) {
        out.echo(`              <button type="button" class="btn plain pick" data-d="${h(d)}">
                ${h(d)} <span class="muted">${h(label)}</span>
              </button>
            `);
      }
      out.echo(`            </p>
          `);
    }
    out.echo(`        </div>
      `);
  }
  out.echo(`    </div>
  </section>

  <!-- 3) ช่วงวันที่ -->
  <section class="card">
    <div class="card-head">
      <div>
        <h2>3. ช่วงวันที่ของแต่ละเดือน</h2>
        <p class="head-sub">ใช้เป็นเงื่อนไขวันที่ตอนดึงข้อมูล (ค.ศ. ปีเดียวกับที่เก็บใน HOSxP)
           ${START !== '' ? '&mdash; นับเฉพาะตั้งแต่ <b>' + h(START) + '</b> เป็นต้นไป' : ''}</p>
      </div>
    </div>
    <form method="post" class="pad">
      <input type="hidden" name="action" value="ranges">
      <table class="plain">
        <thead><tr><th>เดือน</th><th>ตั้งแต่</th><th>ถึง</th><th>ข้อความบนหัวรายงาน</th><th>ดึงอัตโนมัติ</th><th>ลบ</th></tr></thead>
        <tbody>
        `);
  for (const m of months) {
    const dFrom = s_(m['date_from']), dTo = s_(m['date_to']);
    const old = (START !== '' && dTo !== '' && dTo < START);
    const cut = (!old && START !== '' && dFrom !== '' && dFrom < START);
    out.echo(`          <tr>
            <td><b>${h(m['label'])}</b></td>
            <td><input type="date" name="from[${s_(m['id'])}]" value="${h(dFrom)}"></td>
            <td><input type="date" name="to[${s_(m['id'])}]" value="${h(dTo)}"></td>
            <td><input type="text" name="period[${s_(m['id'])}]" value="${h(m['period'])}" size="24"></td>
            <td class="muted">
              ${old ? 'ไม่ได้ (ระบบเดิม ต้องคีย์มือ)\n              ' : cut ? 'ได้ แต่ตัดให้เริ่ม ' + h(START) + '              ' : 'ได้'}            </td>
            <td>
                            <button class="btn mini plain" type="submit" name="del" value="${s_(m['id'])}"
                      onclick="return confirm('ลบเดือน ${h(m['label'])} ทิ้ง?\\n\\nตัวเลขทุกกองทุนของเดือนนี้จะหายไปด้วย เอากลับไม่ได้\\n(ถ้าเป็นเดือนที่ดึงจาก HOSxP เพิ่มเดือนใหม่แล้วกด sync ใหม่ได้)');">ลบเดือนนี้</button>
            </td>
          </tr>
        `);
    /* ปุ่มลบอยู่ในฟอร์มเดียวกับ "บันทึกช่วงวันที่" (ฟอร์มซ้อนฟอร์มไม่ได้)
       ตัวแยกคือ name="del" ที่ติดไปกับปุ่มที่กดเท่านั้น */
  }
  out.echo(`        </tbody>
      </table>
      <button class="btn dark" type="submit">บันทึกช่วงวันที่</button>
    </form>

    <form method="post" class="pad addmonth">
      <input type="hidden" name="action" value="addmonth">
      <b>เพิ่มเดือนใหม่</b>
      <input type="text" name="code"   placeholder="2569-09" size="9" required pattern="\\d{4}-\\d{2}">
      <input type="text" name="label"  placeholder="ก.ย. 69" size="9" required>
      <input type="text" name="period" placeholder="1 - 30 ก.ย. 2569" size="20">
      <button class="btn dark" type="submit">เพิ่ม</button>
      <span class="muted">ใส่ปี พ.ศ. ระบบจะคำนวณช่วงวันที่ ค.ศ. ให้เอง แก้ทีหลังได้</span>
    </form>
  </section>

  <!-- 4) ช่องทางส่งเบิก -> กองทุน -->
  <section class="card">
    <div class="card-head">
      <div>
        <h2>4. ช่องทางส่งเบิก เข้ากองทุน</h2>
        <p class="head-sub">แอปอ่านกองทุนจาก <code>pttype.sent_opd</code> / <code>pttype.sent_ipd</code> ที่ตั้งไว้ใน HOSxP
          แล้วแปลงรหัสช่องทางเป็นกองทุนตามตารางนี้ &mdash; ตั้งสิทธิเพิ่มใน HOSxP เมื่อไหร่ แอปเห็นทันที ไม่ต้องมาแก้ที่นี่</p>
      </div>
    </div>

    `);
  if (ptError !== '') {
    out.echo(`      <div class="pad"><p class="err-box">${h(ptError)}</p></div>
    `);
  } else if (!ptList.length) {
    out.echo(`      <div class="pad"><p class="muted">ยังต่อฐานไม่ได้ จึงยังอ่านช่องทางส่งเบิกไม่ได้</p></div>
    `);
  } else {
    out.echo(`      <form method="post" class="pad">
        <input type="hidden" name="action" value="sentmap">
        `);
    for (const sec of ['OPD', 'IPD'] as const) {
      const col   = sec === 'OPD' ? 'sent_opd' : 'sent_ipd';
      const codes = new Map([...fmap._codes[sec].entries()].sort((a, b) => ksortCmp(a[0], b[0])));
      // เผื่อรหัสที่เคยจับคู่ไว้ แต่ตอนนี้ยังไม่มีสิทธิไหนใช้
      for (const c of Object.keys(sentMap[sec])) if (!codes.has(c)) codes.set(c, 0);
      const done  = ptList.length - fmap._blank[sec].size;
      const pctDone = ptList.length ? done * 100 / ptList.length : 0;
      out.echo(`          <h3 class="sub-h">${sec} &mdash; <code>${col}</code></h3>
          <p class="muted">ตั้งค่าใน HOSxP แล้ว <b>${number_format(done)}</b> จาก ${number_format(ptList.length)} สิทธิ
            (${number_format(pctDone, 1)}%) &middot; ที่เหลือจะยังไม่ถูกนับเข้าตาราง</p>
          `);
      if (!codes.size) {
        out.echo(`            <p class="muted">ยังไม่มีสิทธิไหนตั้ง <code>${col}</code> ไว้เลย</p>
          `);
      } else {
        out.echo(`            <table class="plain narrow">
              <thead><tr><th>รหัสช่องทาง</th><th class="n">ใช้อยู่กี่สิทธิ</th><th>นับเข้ากองทุน</th></tr></thead>
              <tbody>
              `);
        for (const [c, n] of codes) {
          out.echo(`                <tr>
                  <td class="mono"><b>${h(c)}</b></td>
                  <td class="n ${n ? '' : 'muted'}">${n ? number_format(n) : 'ไม่มีสิทธิใช้แล้ว'}</td>
                  <td>
                    <select name="sent[${sec}][${h(c)}]">
                      <option value="">- ไม่นับ -</option>
                      `);
          for (const [k, label] of Object.entries(FUND)) {
            out.echo(`                        <option value="${k}" ${((sentMap[sec][c] ?? '') === k) ? 'selected' : ''}>${label}</option>
                      `);
          }
          out.echo(`                    </select>
                  </td>
                </tr>
              `);
        }
        out.echo(`              </tbody>
            </table>
          `);
      }
      out.echo('        ');
    }
    out.echo(`        <button class="btn dark" type="submit">บันทึกการจับคู่ช่องทาง</button>
      </form>

      <div class="pad">
        <details>
          <summary class="sum-toggle">ดูสิทธิที่ยังไม่ได้ตั้ง sent_opd / sent_ipd (${fmap._blank['OPD'].size} / ${fmap._blank['IPD'].size})</summary>
          <div class="scroll-box" style="margin-top:12px">
            <table class="plain">
              <thead><tr><th>รหัส</th><th>ชื่อสิทธิ</th><th>hipdata</th><th>sent_opd</th><th>sent_ipd</th></tr></thead>
              <tbody>
              `);
    for (const p of ptList) {
      const so = s_(p['sent_opd']), si = s_(p['sent_ipd']);
      if (so !== '' && si !== '') continue;
      out.echo(`                <tr>
                  <td class="mono">${h(s_(p['pttype']))}</td>
                  <td>${h(s_(p['name']))}</td>
                  <td class="mono muted">${h(ptrim(s_(p['hipdata_code'])))}</td>
                  <td class="mono">${so !== '' ? h(so) : '<span class="muted">-</span>'}</td>
                  <td class="mono">${si !== '' ? h(si) : '<span class="muted">-</span>'}</td>
                </tr>
              `);
    }
    out.echo(`              </tbody>
            </table>
          </div>
        </details>
      </div>
    `);
  }
  out.echo(`  </section>

  <!-- 5) บัญชี admin ของแอป -->
  <section class="card">
    <div class="card-head">
      <div>
        <h2>5. บัญชี admin ของแอป</h2>
        <p class="head-sub">ทุกคนล็อกอินด้วยบัญชี HOSxP ได้อยู่แล้ว &mdash;
          บัญชีนี้มีไว้เป็นตัวสำรอง เผื่อ HOSxP ล่มแล้วเข้าระบบไม่ได้เลย</p>
      </div>
      <span class="tag ${pwDefault ? 's-cc' : 's-pass'}">
        ${pwDefault ? 'ยังเป็นรหัสตั้งต้น' : 'เปลี่ยนรหัสแล้ว'}</span>
    </div>
    <form method="post" class="pad">
      <input type="hidden" name="action" value="passwd">
      ${pwDefault ? `        <p class="err-box">บัญชี <code>admin</code> ยังใช้รหัสตั้งต้น <code>claim@1234</code> อยู่
          &mdash; เปลี่ยนก่อนเอาไปให้คนอื่นใช้</p>
      ` : ''}      <div class="setgrid">
        <label>รหัสผ่านใหม่
          <input type="password" name="p1" autocomplete="new-password" minlength="8" required>
          <small>อย่างน้อย 8 ตัว</small>
        </label>
        <label>พิมพ์รหัสผ่านใหม่อีกครั้ง
          <input type="password" name="p2" autocomplete="new-password" minlength="8" required>
        </label>
      </div>
      <button class="btn dark" type="submit">เปลี่ยนรหัสผ่าน admin</button>
    </form>
  </section>

  <p class="stamp">ตั้งค่าเสร็จแล้วกลับไปหน้าหลัก แล้วกด "ดึงจาก HOSxP"</p>
</main>

<script>
// กดวันที่ที่ตรวจเจอ -> ใส่ในช่อง "วันเริ่มใช้ HOSxP XE"
document.querySelectorAll('.pick').forEach(function (b) {
  b.addEventListener('click', function () {
    var el = document.getElementById('dataStart');
    if (el) { el.value = b.dataset.d; el.focus(); el.scrollIntoView({block: 'center'}); }
  });
});

// เปลี่ยนนิยามการนับ -> อัปเดตคำอธิบาย "ดูจาก" ให้ตรง
var RULE_SRC = ${phpJson(ruleSrc)};
document.querySelectorAll('select[data-rule]').forEach(function (s) {
  s.addEventListener('change', function () {
    var td = s.closest('tr').querySelector('.src');
    if (td) td.textContent = RULE_SRC[s.value] || '';
  });
});

</script>
</body>
</html>
`);
};
export default page;
