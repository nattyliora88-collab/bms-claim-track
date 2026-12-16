# claim_track: ย้าย PHP เป็น TypeScript (กติกาสำหรับคนที่ port)

เป้าหมาย: **ตัวเลขทุกช่องต้องตรงกับฝั่ง PHP ทุกสตางค์** ไม่ใช่เขียนใหม่ให้สวย
ย้ายแบบ 1 ต่อ 1 ทีละฟังก์ชัน เพื่อให้เทียบกับต้นฉบับได้บรรทัดต่อบรรทัด

## โครง

| PHP | TypeScript |
|-----|-----------|
| `lib/secureconf.php`, `config.php` | `src/lib/secureconf.ts` (เสร็จแล้ว) |
| `hx()` ใน `lib/hosxp.php` | `src/lib/hxconn.ts` (เสร็จแล้ว) |
| `$_SESSION`, `PHP_SAPI` | `src/lib/context.ts` (เสร็จแล้ว) |
| `round`, `number_format`, `htmlspecialchars`, `date` ... | `src/lib/php.ts` (เสร็จแล้ว) |
| `CT_ROOT`, `CT_DB` | `src/lib/paths.ts` (เสร็จแล้ว) |
| `lib/db.php` | `src/lib/db.ts` |
| `lib/grid.php` | `src/lib/grid.ts` |
| `lib/compute.php` | `src/lib/compute.ts` |
| `lib/auth.php` | `src/lib/auth.ts` |
| `lib/hosxp.php` | `src/lib/hosxp.ts` |

## กติกา

1. **ชื่อฟังก์ชันเดิมทุกตัว** (`ct_compute`, `hx_box2` ...) export ด้วยชื่อเดิม ลำดับพารามิเตอร์เดิม
   import กันข้ามไฟล์ด้วยชื่อนี้ (`import { ct_db, ct_setting } from './db.js'`) - ใส่ `.js` ท้ายเสมอ (NodeNext)
2. **คอมเมนต์ภาษาไทยเดิมย้ายมาด้วยทั้งหมด** ห้ามตัด ห้ามย่อ (เป็นบันทึกว่าทำไมตัวเลขเป็นแบบนี้)
   ตัดได้เฉพาะคำอธิบายที่พูดถึงไวยากรณ์ PHP ล้วน ๆ
3. **SQL ห้ามแก้แม้แต่ตัวเดียว** ยกเว้นเปลี่ยน placeholder - คัดลอกสตริงคิวรีมาตรง ๆ
4. SQLite ใช้ `better-sqlite3` (sync) - `ct_db()` คืน `Database` ของ better-sqlite3
   - `$pdo->query($sql)->fetchAll()` -> `db.prepare(sql).all()`
   - `fetchColumn()` -> `db.prepare(sql).pluck().get()` (ไม่มีแถว = `undefined`; PHP คืน `false`)
   - `FETCH_KEY_PAIR` -> `Object.fromEntries(db.prepare(sql).raw().all())`
   - `beginTransaction/commit` -> `db.transaction(fn)()` หรือ `db.exec('BEGIN')` ... `COMMIT`
   - ***better-sqlite3 รับ boolean ไม่ได้*** แปลงเป็น 0/1 ก่อน bind; `undefined` ก็ไม่ได้ ใช้ `null`
5. HOSxP ใช้ `hx()` จาก `./hxconn.js` (async): `const db = await hx(); await db.query(sql, params)`
   มี `query` / `one` / `value` (fetchColumn) / `column` (FETCH_COLUMN) / `pairs` (KEY_PAIR)
   placeholder `?` และ `:name` ใช้ได้ตามเดิม ไม่ต้องแปลงเอง
   `$st = prepare(); foreach (...) $st->execute(...)` -> เรียก `db.query(sql, params)` ซ้ำ
6. **async เฉพาะฟังก์ชันที่ต้องรอฐาน HOSxP** (คำนวณจาก call graph ของ PHP แล้ว):
   - hosxp ASYNC: hx_probe hx_pttypes hx_pttype_info hx_pttype_fund_map hx_detect_start hx_claim_vns
     hx_debt_ans hx_debt_vns hx_collect hx_payment hx_ssop_status hx_csop_status hx_table_exists hx_rep_cte
     hx_uc_status hx_uc_rep_apply hx_keyset hx_sent_keysets hx_sent_keysets_raw hx_box2 hx_uct_ready
     hx_ipt_pttype_sql hx_hospcode hx_rep_gate hx_uct_case_map hx_uct_case_map_raw hx_uct_status
     hx_uct_by_month hx_uct_keys hx_status_sources hx_ipd_fund_ans hx_fund_batch_status hx_uc_ipd_rep_apply
     hx_eclaim_sent_status hx_pending_detail hx_match_sent hx_sss_offchannel_ids hx_sss_offchannel_ids_raw
     hx_drop_ids hx_drop_thirdparty hx_thirdparty_ids hx_thirdparty_ids_raw hx_noclaim_ids hx_noclaim_ids_raw
     hx_uc2_ids hx_uc2_ids_raw hx_reqfund_ids hx_reqfund_ids_raw hx_norequest_ids hx_norequest_ids_raw
     hx_rule_cond hx_stm_list hx_stm_items hx_stm_missing hx_app_basis hx_c_open hx_stm_received
     hx_uc_rep_by_month hx_live_by_month hx_sss_ca_visits
   - hosxp SYNC: hx_text hx_amount_expr hx_memo hx_roll hx_uct_funds hx_uct_cols hx_uct_from hx_uct_row
     hx_reqfund_funds hx_reqfund_on hx_norequest_sql hx_reqfund_cond hx_thirdparty_pttypes hx_noclaim_minus
     hx_nopay_funds hx_norequest_opd_sql hx_sss_ca_exclude hx_app_basis_funds hx_pick hx_rule_label
     hx_rule_name hx_stm_match_cond hx_fdh_stm_received
   - compute ASYNC: ct_import_status ct_compute · ที่เหลือ sync
   - auth ASYNC: auth_login_hosxp auth_login · ที่เหลือ sync
   - db.ts / grid.ts: sync ทั้งไฟล์
   ถ้าเจอว่ารายการนี้ผิด (ฟังก์ชัน sync ต้องแตะ HOSxP) ให้เปลี่ยนเป็น async แล้วจดไว้ในรายงาน
7. `static $cache` ใน PHP อยู่แค่หนึ่งคำขอ แต่ Node อยู่ทั้งโปรเซส: แคชที่ต้องหมดอายุต่อคำขอ
   (เช่น `ct_setting`, `hx_memo`) ให้ export ฟังก์ชัน `..._reset()` ไว้ แล้วเขียนหมายเหตุ `/* PORT: */`
8. ***ความต่างของ PHP กับ JS ที่ทำให้ตัวเลขเพี้ยน*** - ใช้ตัวช่วยใน `php.ts` เสมอ
   - `round()` -> `round()` จาก php.ts (ห้าม `Math.round` / `toFixed`)
   - `number_format()` -> `number_format()` จาก php.ts
   - `(float)$x` / `(int)$x` -> `toFloat()` / `toInt()` (สตริงตัวเลขจากฐานต้องแปลงก่อนบวก ไม่งั้นต่อสตริง)
   - `empty()` -> `empty()`; `isset($a[$k])` -> `a[k] !== undefined && a[k] !== null`
   - `htmlspecialchars` -> `h()`
   - array ของ PHP ที่ใช้คีย์สตริง -> `Record<string, T>`; ***ลำดับคีย์ของ JS object ไม่เหมือน PHP***
     ถ้าคีย์เป็นตัวเลขล้วน (เช่น pttype '10', vn) JS จะเรียงคีย์ตัวเลขขึ้นก่อน ถ้าลำดับมีผลต่อผลลัพธ์/หน้าจอ ใช้ `Map`
   - `array_flip`/`isset` เป็นเซ็ต -> `Set<string>`; ระวังคีย์ '0010' vs 10 (PHP แปลงสตริงตัวเลขเป็น int คีย์)
   - `==` ของ PHP เทียบหลวม; ใช้ `===` แต่แปลงชนิดให้ตรงก่อน
   - `strcmp`/`sort` ของสตริงไทย: `sort()` ของ PHP เทียบไบต์ UTF-8 ไม่ใช่ locale
9. ห้ามทิ้ง TODO / stub - port ไม่ได้ให้เขียน `throw new Error('PORT: ...')` และบอกในรายงาน
10. ***ค่า float ที่เขียนลง SQLite ต้องผ่าน `pdo_float()` จาก php.ts*** - PDO ของ PHP bind ทุกค่าเป็นสตริง
    ทศนิยมเลยถูกตัดเหลือ 14 หลักก่อนลงฐาน (-1140.1499999999999 -> -1140.15) better-sqlite3 เก็บเต็ม
    ถ้าไม่ผ่านตัวนี้ฐานจะไม่ตรงกับ PHP · `(string)$float` -> `php_float_str()`

## เฟส 2: หน้าเว็บ (`<หน้า>.php` -> `src/pages/<หน้า>.ts`, `api/x.php` -> `src/pages/api/x.ts`)

ตัวอย่างที่ port แล้ว: `src/pages/login.ts`, `src/pages/api/save.ts` - อ่านก่อนเริ่ม
โครง: `src/web/page.ts` (PageReq / PageOut), `src/web/phpreq.ts` (`str()` แทน `(string)($_GET['x'] ?? '')`)

11. หน้า = `const page: Page = async (req, out) => { ... }; export default page;`
    - `$_GET` / `$_POST` / `$_REQUEST` / `$_FILES` / `php://input` -> `req.get` / `req.post` / `req.request` / `req.files` / `req.rawBody`
    - `$_SERVER['REQUEST_METHOD']` -> `req.method` · `$_SERVER['REQUEST_URI']` -> `req.requestUri`
    - `echo` / HTML นอก `<?php` -> `out.echo(...)` · `header('Location: x'); exit;` -> `throw out.redirect('x')`
    - `header('X: y')` -> `out.header('X', 'y')` · `http_response_code(n)` -> `out.code(n)` · `exit;` -> `throw out.exit()`
    - `echo json_encode($a, JSON_UNESCAPED_UNICODE); exit;` -> `throw out.json(a)` (แปลง `/` เป็น `\/` เหมือน PHP)
    - ใน `try/catch` ที่ครอบ `throw out.xxx()` ต้องโยน PageExit ต่อ: `if (e instanceof PageExit) throw e;`
    - `auth_require()` บรรทัดแรก: ตัวเซิร์ฟเวอร์ทำให้แล้ว (routes.ts) ไม่ต้องเรียกซ้ำ
    - `auth_user()` -> `auth_user(req.session)` · `auth_display_name()` -> `auth_display_name(auth_user(req.session))`
    - `@set_time_limit(0)` -> ลบได้ (Node ไม่มี) ใส่คอมเมนต์ไว้
12. ***HTML ต้องตรงกับ PHP ทุกไบต์*** (มีชุดเทียบอัตโนมัติ) กติกาช่องว่างของ PHP:
    - ***ขึ้นบรรทัดใหม่ที่อยู่ติด `?>` ทันทีถูกกลืนหาย*** (ทั้ง `?>` ของ `<?php ... ?>` และ `<?= ... ?>`)
      เช่น `<?php if ($x): ?>\n<p>` ออกมาเป็น `<p>` ไม่มี \n นำหน้า
    - ช่องว่าง/ย่อหน้าก่อน `<?php` ยังอยู่ตามเดิม
    - ใช้ template literal ก้อนใหญ่ได้ แต่ระวัง backtick, `${` และ `\` ใน CSS/JS ที่ฝังอยู่
13. `<?= $x ?>` ของค่าตัวเลข: PHP พิมพ์ float แบบ `(string)` = `php_float_str()` (ไม่ใช่ `String()`)
    `<?= true ?>` = '1', `<?= false ?>` / `<?= null ?>` = ''
14. `SET statement_timeout` รายหน้าของ PHP -> `(await hx()).withTimeout(ms, async (p) => { ... })`
    ห้าม `p.query('SET ...')` ตรง ๆ - pool ใช้ร่วมทั้งโปรเซส ค่าจะติดไปโดนคำขออื่น (เช่น sync ที่คิวรีนาน)
15. object ที่สร้างจากข้อมูลคำขอ (`req.get` / `req.post` ...) ไม่มี prototype (`Object.create(null)`)
    ใช้ `Object.hasOwn(o, k)` แทน `k in o` / `o.hasOwnProperty(k)`
16. ข้อจำกัดที่รู้ของ `phpJson()`: float ที่เป็นจำนวนเต็ม (PHP พิมพ์ `10.0`), เลขยกกำลัง (`1.0e-5`), `-0`
    ยังไม่เหมือน PHP - ตอนนี้ไม่มีหน้าไหนส่งค่าแบบนี้ ถ้าเพิ่ม API ใหม่ต้องเทียบเอง
