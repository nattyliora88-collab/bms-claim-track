<?php
/**
 * api/notsent.php - ข้อมูลหลังแผง "ตามรอยที่ยังไม่ส่งเบิก"
 *
 * (mazza 4 พ.ย. 2569 "อยากตามรอยกลุ่มที่ยังไม่ได้ส่งเบิกของแต่ละเดือน
 *  ให้คลิกไปแล้วแสดงข้างล่างก่อนว่ามีสิทธิอะไร ค่อยลงไปว่ามีใครบ้าง")
 *
 * สองชั้น
 *   mode=rights  -> สรุปตามสิทธิ (ชั้นแรกที่เปิด)
 *   mode=cases   -> รายเคสของสิทธิหนึ่ง (กดบรรทัดสิทธิแล้วค่อยยิง)
 *
 * ***รายการมาจากตาราง notsent_case ที่ sync เก็บไว้***
 * เก็บจากลูปเดียวกับที่คิดตัวเลขบนจอ ไม่ได้เขียนคิวรีใหม่แยก
 * ส่วนชื่อคนไข้ / แผนก / วอร์ด ค่อยดึงสดจาก HOSxP ตอนเปิด จะได้ไม่เก็บ PII ซ้ำในฐานเรา
 *
 * ***ยอดที่ตามรอยได้อาจไม่เท่ากล่องบนตาราง*** กอง UC / อปท. ตรงเสมอเพราะใช้ฐานเดียวกัน
 * แต่ ข้าราชการ / ประกันสังคม ช่อง "ยังไม่ส่งเบิก" บนจอคิดจากส่วนต่างของอีกฐานหนึ่ง
 * จึงคืนทั้งสองเลขไปให้หน้าเว็บเขียนบอกตามจริง ไม่กลบ
 */
require_once __DIR__ . '/../lib/auth.php';
auth_require();
require_once __DIR__ . '/../lib/db.php';
require_once __DIR__ . '/../lib/hosxp.php';

header('Content-Type: application/json; charset=utf-8');

$out = function (array $x): void { echo json_encode($x, JSON_UNESCAPED_UNICODE); exit; };

$pdo   = ct_db();
$month = (int)($_GET['month'] ?? 0);
$fund  = trim((string)($_GET['fund'] ?? ''));
$mode  = ($_GET['mode'] ?? 'rights') === 'cases' ? 'cases' : 'rights';
$pt    = trim((string)($_GET['pttype'] ?? ''));

if ($month <= 0 || $fund === '') $out(['error' => 'ขาดพารามิเตอร์ month หรือ fund']);

/* รับได้ทั้งกองเดียว (uc_opd) และหลายกองคั่นด้วยจุลภาค (แถวรวมทุกสิทธิ) */
$codes = array_values(array_filter(array_map('trim', explode(',', $fund))));
if (!$codes) $out(['error' => 'fund ไม่ถูกต้อง']);
$in = implode(',', array_fill(0, count($codes), '?'));

$isIpd = str_ends_with($codes[0], '_ipd');

/**
 * ***ก้อน rest ของ UC ผู้ป่วยนอกไม่อยู่ในช่อง "ที่ยังไม่ส่งเบิก" แล้ว***
 * (mazza 25 พ.ย. 2569 "ไม่ประสงค์เบิก ไม่ต้องเอามาไว้ในช่องที่ยังไม่ส่ง - เอาไว้แค่ช่องแรก")
 * บนตาราง (ct_fund_grid ใน lib/grid.php) ก้อนนี้ไปลงบรรทัดไม่ประสงค์เบิกเฉพาะช่องแรก
 * รายชื่อหลังแผงตามรอยจึงต้องตัดออกให้ตรงกัน ไม่งั้นกดช่องที่เขียน 502
 * แล้วได้รายชื่อ 2,050 คน
 *
 * ***ตัดเฉพาะ uc_opd***
 * กองอื่นของฝั่งผู้ป่วยนอกก็มีคอลัมน์ grp ติดมาด้วย (ด่าน hospmain ของ hx_rep_gate
 * เป็นเรื่องของ UC ล้วน กองอื่นจึงได้ rest แทบทั้งก้อน) ถ้าตัดทุกกองจะกินยอด
 * อปท./ปกส. หายไปทั้งแถบ · ข้อมูลเก่าที่ sync ก่อนมีคอลัมน์นี้ grp เป็นค่าว่าง
 * เงื่อนไขนี้จึงไม่ไปแตะอะไรเลย เหมือนเดิมทุกประการ
 */
$noRest = " AND NOT (fund_code = 'uc_opd' AND grp = 'rest')";

/* ---------- ชั้น 1 สรุปตามสิทธิ ---------- */
if ($mode === 'rights') {
    $st = $pdo->prepare("SELECT pttype, COUNT(*) n, COALESCE(SUM(amount),0) a
                           FROM notsent_case
                          WHERE month_id = ? AND fund_code IN ($in)" . $noRest . "
                          GROUP BY pttype ORDER BY a DESC");
    $st->execute(array_merge([$month], $codes));
    $rows = $st->fetchAll(PDO::FETCH_ASSOC);

    /* ชื่อสิทธิจาก HOSxP - ถ้าต่อไม่ได้ก็โชว์แต่รหัส ไม่ให้แผงพัง */
    $name = [];
    try {
        $p = hx();
        $p->exec("SET statement_timeout = 20000");
        foreach ($p->query("SELECT TRIM(pttype) c, name FROM pttype")->fetchAll(PDO::FETCH_ASSOC) as $x)
            $name[$x['c']] = (string)$x['name'];
    } catch (Throwable $e) { /* ปล่อยว่าง */ }

    $tot = ['n' => 0, 'a' => 0.0];
    foreach ($rows as &$r) {
        $r['n']    = (int)$r['n'];
        $r['a']    = (float)$r['a'];
        $r['name'] = $name[trim((string)$r['pttype'])] ?? '';
        $tot['n'] += $r['n'];
        $tot['a'] += $r['a'];
    }
    unset($r);
    $out(['mode' => 'rights', 'rows' => $rows, 'total' => $tot, 'ipd' => $isIpd]);
}

/* ---------- ชั้น 2 รายเคสของสิทธิหนึ่ง ---------- */
$sql = "SELECT key_no, amount, pttype FROM notsent_case
         WHERE month_id = ? AND fund_code IN ($in)" . $noRest . ($pt === '' ? '' : " AND pttype = ?")
     . " ORDER BY amount DESC LIMIT 3000";
$par = array_merge([$month], $codes);
if ($pt !== '') $par[] = $pt;
$st = $pdo->prepare($sql);
$st->execute($par);
$list = $st->fetchAll(PDO::FETCH_ASSOC);
if (!$list) $out(['mode' => 'cases', 'rows' => [], 'ipd' => $isIpd]);

$keys = array_column($list, 'key_no');
$amt  = $ptOf = [];
foreach ($list as $x) {
    $amt[(string)$x['key_no']]  = (float)$x['amount'];
    $ptOf[(string)$x['key_no']] = trim((string)($x['pttype'] ?? ''));
}

$info = [];
try {
    $p  = hx();
    $p->exec("SET statement_timeout = 60000");
    $ph = implode(',', array_fill(0, count($keys), '?'));
    if ($isIpd) {
        /* ผู้ป่วยใน - วันที่ใช้วันจำหน่าย และบอกวอร์ดแทนแผนก */
        $q = $p->prepare("
            SELECT i.an AS k, i.hn,
                   TRIM(COALESCE(pt.pname,'') || COALESCE(pt.fname,'') || ' ' || COALESCE(pt.lname,'')) nm,
                   i.regdate::text d1, i.dchdate::text d2,
                   COALESCE(w.name,'') place
              FROM ipt i
              LEFT JOIN patient pt ON pt.hn = i.hn
              LEFT JOIN ward    w  ON w.ward = i.ward
             WHERE i.an IN ($ph)");
    } else {
        $q = $p->prepare("
            SELECT o.vn AS k, o.hn,
                   TRIM(COALESCE(pt.pname,'') || COALESCE(pt.fname,'') || ' ' || COALESCE(pt.lname,'')) nm,
                   o.vstdate::text d1, NULL::text d2,
                   COALESCE(kd.department, s.name, '') place
              FROM ovst o
              LEFT JOIN patient       pt ON pt.hn = o.hn
              LEFT JOIN kskdepartment kd ON kd.depcode = o.main_dep
              LEFT JOIN spclty        s  ON s.spclty  = o.spclty
             WHERE o.vn IN ($ph)");
    }
    $q->execute($keys);
    foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $x) $info[(string)$x['k']] = $x;

    if (!$isIpd) {
        /**
         * ***สถานพยาบาลหลัก*** 1 visit มีได้หลายสิทธิ เลือกแถวที่ตรงกับสิทธิที่ใช้เบิกก่อน
         * ถ้าไม่เจอค่อยใช้แถวแรกที่มี hospmain (ดู reference_hosxp_visit_pttype_multi)
         */
        $q = $p->prepare("
            SELECT v.vn, TRIM(COALESCE(v.pttype,'')) pt, TRIM(COALESCE(v.hospmain,'')) hm,
                   COALESCE(hc.name,'') hname
              FROM visit_pttype v
              LEFT JOIN hospcode hc ON hc.hospcode = TRIM(COALESCE(v.hospmain,''))
             WHERE v.vn IN ($ph)");
        $q->execute($keys);
        $hm = [];
        foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $x) {
            $k = (string)$x['vn'];
            if ((string)$x['hm'] === '') continue;
            $txt = (string)$x['hm'] . ($x['hname'] !== '' ? ' ' . $x['hname'] : '');
            if ($x['pt'] === ($ptOf[$k] ?? '')) $hm[$k] = $txt;        /* ตรงสิทธิ - ชนะเสมอ */
            elseif (!isset($hm[$k]))            $hm[$k] = $txt;
        }

        /* ***เงื่อนไข Fee Schedule*** ใบเดียวเข้าได้หลายเงื่อนไข รวมเป็นข้อความเดียว */
        $q = $p->prepare("
            SELECT f.vn,
                   string_agg(DISTINCT COALESCE(NULLIF(TRIM(t.nhso_fee_schedule_type_name),''),
                                                f.nhso_fee_schedule_type_id::text), ', ') nm
              FROM ovst_fee_schedule f
              LEFT JOIN nhso_fee_schedule_type t
                     ON t.nhso_fee_schedule_type_id = f.nhso_fee_schedule_type_id
             WHERE f.vn IN ($ph)
             GROUP BY f.vn");
        $q->execute($keys);
        $fs = [];
        foreach ($q->fetchAll(PDO::FETCH_ASSOC) as $x) $fs[(string)$x['vn']] = (string)$x['nm'];

        foreach ($info as $k => $v) {
            $info[$k]['hmain'] = $hm[$k] ?? '';
            $info[$k]['fs']    = $fs[$k] ?? '';
        }
    }
} catch (Throwable $e) { /* ต่อ HOSxP ไม่ได้ - คืนแต่เลขกับยอด */ }

$rows = [];
foreach ($keys as $k) {
    $i = $info[$k] ?? [];
    $rows[] = [
        'key'   => $k,
        'hn'    => (string)($i['hn'] ?? ''),
        'name'  => (string)($i['nm'] ?? ''),
        'date'  => (string)($isIpd ? ($i['d2'] ?? '') : ($i['d1'] ?? '')),
        'place' => (string)($i['place'] ?? ''),
        'hmain' => (string)($i['hmain'] ?? ''),
        'fs'    => (string)($i['fs'] ?? ''),
        'amt'   => $amt[$k] ?? 0,
    ];
}
$out(['mode' => 'cases', 'rows' => $rows, 'ipd' => $isIpd, 'pttype' => $pt]);
