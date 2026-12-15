<?php
// claim_track - ระบบติดตามการส่งเบิกตามกองทุน
// ฐานข้อมูล SQLite + ค่าตั้งต้น

define('CT_ROOT', dirname(__DIR__));
define('CT_DB', CT_ROOT . '/data/claim_track.sqlite');

/**
 * เลขเวอร์ชันของโค้ด - โชว์ท้ายหน้าหลัก
 * มีไว้ตอบคำถาม "เครื่องนี้รันตัวใหม่หรือยัง" ได้ในวินาทีเดียว ไม่ต้องเดาจากตัวเลข
 * *** แก้โค้ดแล้วต้องขยับเลขนี้ด้วยทุกครั้ง ***
 */
define('CT_VERSION', 'v144');
define('CT_VERSION_DATE', '2026-12-15');
/**
 * ***เวอร์ชันของ "นิยามตัวเลข" แยกจากเวอร์ชันโค้ด***
 * ขยับเลขนี้เฉพาะตอนที่แก้แล้ว ***ตัวเลขที่ดึงได้เปลี่ยน*** (นิยามกล่อง / สูตร / คอลัมน์ใหม่)
 * แก้หน้าตา แก้คำอธิบาย หรือทำให้เร็วขึ้นเฉย ๆ ***ห้ามขยับ***
 * ไม่งั้นทุกเดือนจะถูกตีว่าเป็นข้อมูลชุดเก่า แล้วตัวดึงอัตโนมัติจะไล่ดึงใหม่ทั้งที่ไม่ต้อง
 * (v86 ทำให้เร็วขึ้น 33% แต่ผลลัพธ์เท่าเดิมทุกช่อง เลขนี้จึงยังเป็น v84)
 */
/**
 * ***v144 ไม่ขยับเลขนี้ทั้งที่แก้วิธีคิด*** (mazza 15 ธ.ค. 2569)
 * v144 ปลด hx_box2() ออกจากด่าน hx_uct_ready() ซึ่ง ***ที่หาดใหญ่ผลลัพธ์เท่าเดิมทุกช่อง***
 * (ที่นั่นด่านนี้เป็น true อยู่แล้ว เส้นทางเดิมทุกบรรทัด) ถ้าขยับเลขนี้จะไปสั่งให้
 * ดึงใหม่ทั้ง 16 เดือนโดยไม่ได้อะไรกลับมา - กวนฐาน prod ฟรี ๆ
 * ***รพ. ที่ลงไปแล้วและยังไม่มีตารางผล REP ต้องกด "ดึงจาก HOSxP" เองหนึ่งรอบ***
 * ต่อเดือนที่ต้องการ (ของใหม่ที่เพิ่งติดตั้งไม่ต้องทำ เพราะยังไม่มีเดือนไหนถูกคำนวณไว้)
 */
define('CT_CALC_VERSION', 'v132');

/**
 * คอลัมน์ตัวเลขทั้งหมด (ลำดับตามหน้าจอ)
 *   [key, ชื่อเต็ม, ชนิด, กลุ่ม, ชื่อสั้นบนหัวตาราง]
 *
 * หัวตารางใช้ "ชื่อสั้น" เพราะหัวกลุ่มด้านบนบอกบริบทอยู่แล้ว
 * (อยู่ใต้กลุ่ม "ติด C" ก็ไม่ต้องเขียนซ้ำว่า "จำนวนเคสติด C" แค่ "เคส" พอ)
 * ชื่อเต็มยังใช้อยู่ - โผล่ตอนเอาเมาส์ชี้หัวคอลัมน์
 */
function ct_columns() {
    return [
        // key            ชื่อเต็ม                          ชนิด   กลุ่ม  ชื่อสั้น
        ['cases_total',    'จำนวนเคสทั้งหมด',              'int',   'g1', 'เคสทั้งหมด'],
        ['cases_sent',     'จำนวนเคสส่งเบิก',              'int',   'g1', 'เคสส่งเบิก'],
        ['amount_hosxp',   'ยอดเงินทั้งหมดใน HOSxP',       'money', 'g1', 'ยอดใน HOSxP'],
        ['amount_sent',    'ยอดเงินส่งเบิก',               'money', 'g1', 'ยอดส่งเบิก'],
        ['cases_wait',     'จำนวนเคสที่รอส่ง',             'int',   'g2', 'เคส'],
        ['amount_wait',    'ยอดเงินรอส่งเบิก',             'money', 'g2', 'ยอดเงิน'],
        ['cases_pass',     'จำนวนเคสที่ผ่าน',              'int',   'g3', 'เคส'],
        ['amount_pass',    'ยอดผ่าน A',                    'money', 'g3', 'ยอดเงิน'],
        // เงินที่กองทุนจ่ายคืนจริงตามใบแจ้งยอด - คนละเรื่องกับ cash_received ใน month_summary
        // (ตัวนั้นคือยอดหน้าใบเสร็จที่ รพ. ออกเอง เงินสด/เครดิต/QR) ดู hx_stm_received()
        ['amount_recv',    'ยอดเงินที่ได้รับ (ใบแจ้งยอด)',  'money', 'g3', 'ได้รับเงิน'],
        ['cases_recv',     'จำนวนเคสที่ได้รับเงินแล้ว',     'int',   'g3', 'เคสได้รับเงิน'],
        ['cases_c',        'จำนวนเคสที่ไม่ผ่าน (ติด C)',    'int',   'g4', 'เคส'],
        ['amount_c',       'ยอดเงินที่ไม่ผ่าน (ติด C)',     'money', 'g4', 'ยอดเงิน'],
        // ยังค้างต้องแก้จริง ณ ตอนนี้ (ตารางพักของแอปส่งออก) - ลดลงเมื่อแก้หรือปิดเคส
        // ส่วน cases_c/amount_c ข้างบนเป็นยอดสะสม "เคยถูกตีกลับ" ไม่ลดลง ดู hx_c_open()
        ['cases_c_open',   'ติด C ที่ยังค้างต้องแก้',        'int',   'g4', 'ยังค้าง'],
        ['amount_c_open',  'ยอดติด C ที่ยังค้างต้องแก้',     'money', 'g4', 'ยอดยังค้าง'],
        ['cases_check',    'จำนวนเคสส่งแล้วรอตรวจสอบ',      'int',   'g5', 'เคส'],
        ['amount_check',   'ยอดเงินส่งแล้วรอตรวจสอบ',       'money', 'g5', 'ยอดเงิน'],
        // ส่งไปแล้วแต่ "ไม่มีวันได้ REP กลับ" - UC ที่เราเป็นแม่ข่ายเองและไม่เข้าเกณฑ์ FS
        // (mazza 3 พ.ย. 2569) แยกออกจาก "รอตอบ" เพราะรอไปก็ไม่มีอะไรมา ไม่ใช่งานค้าง
        ['cases_norep',    'UC เหมาจ่ายรายหัว',             'int',   'g5', 'เคส'],
        ['amount_norep',   'เหมาจ่ายรายหัว - ลูกหนี้',       'money', 'g5', 'ยอดเงิน'],
        // ชำระเงินเอง (ออกใบเสร็จ) ของก้อนเหมาจ่ายรายหัว = paidst 01 ชำระเองเบิกได้ + 03 เบิกไม่ได้
        // mazza 3 พ.ย. 2569 สั่งให้โชว์แยกในกล่องเดียวกัน
        ['cases_norep_self',  'เหมาจ่าย - ใบที่ชำระเงินเอง',  'int',   'g5', 'เคส'],
        ['amount_norep_self', 'เหมาจ่าย - ชำระเงินเอง',       'money', 'g5', 'ยอดเงิน'],
        // เงินส่วนต่างที่คนไข้จ่ายเอง ทุกกอง แยกออกใบเสร็จ / ยังไม่ออกใบเสร็จ
        // (mazza 3 พ.ย. 2569 กล่องที่ 1) ***คนละก้อนกับยอดลูกหนี้ ห้ามเอาไปบวกรวม***
        ['cases_self_rc',    'ส่วนต่าง - ออกใบเสร็จแล้ว (ใบ)',  'int',   'g5', 'เคส'],
        ['amount_self_rc',   'ส่วนต่าง - ออกใบเสร็จแล้ว',      'money', 'g5', 'ยอดเงิน'],
        ['cases_self_norc',  'ส่วนต่าง - ยังไม่ออกใบเสร็จ (ใบ)','int',   'g5', 'เคส'],
        ['amount_self_norc', 'ส่วนต่าง - ยังไม่ออกใบเสร็จ',    'money', 'g5', 'ยอดเงิน'],
        ['amount_appeal',  'ผ่านตรวจสอบขั้นต้น / ขออุทธรณ์','money', 'g5', 'ยอดอุทธรณ์'],
        // ***ไม่ประสงค์เบิก*** มีลูกหนี้จริงแต่ไม่ได้ติ๊ก request_funds = 'Y'
        // เดิมช่อง amount_nowish เป็นช่องคีย์มือที่ไม่เคยมีใครกรอก (ทั้งสองเครื่องเป็น 0 หมด)
        // 3 พ.ย. 2569 เอามาใช้เก็บค่าที่ดึงอัตโนมัติแทน และเพิ่มช่องจำนวนเคสคู่กัน
        ['cases_nowish',   'ไม่ประสงค์เบิก (เคส)',          'int',   'g6', 'ไม่ประสงค์เบิก'],
        ['amount_nowish',  'ไม่ประสงค์เบิก',               'money', 'g6', 'ไม่ประสงค์เบิก'],
        // UC 2 ในเขต - ส่งแล้วแต่อยู่ในงบเหมาจ่าย ไม่มีเงินเบิกรายครั้ง จึงไม่นับเป็นตัวหาร
        ['cases_nopay',    'UC ในเขต (เหมาจ่าย)',          'int',   'g6', 'เหมาจ่าย'],
        ['amount_nopay',   'ยอด UC ในเขต (เหมาจ่าย)',      'money', 'g6', 'ยอดเหมาจ่าย'],
    ];
}

// tone = คีย์สีเดียวกับกราฟ (ของเดียวกันต้องสีเดียวกันทั้งหน้า)
function ct_groups() {
    return [
        'g1' => ['label' => 'ภาพรวมการส่งเบิก',      'tone' => 'neutral'],
        'g2' => ['label' => 'รอส่งเบิก',             'tone' => 'wait'],
        'g3' => ['label' => 'ผ่าน',                  'tone' => 'pass'],
        'g4' => ['label' => 'ไม่ผ่าน',               'tone' => 'cc'],
        'g5' => ['label' => 'ส่งแล้วรอตรวจสอบ',      'tone' => 'check'],
        'g6' => ['label' => 'อื่น ๆ',                'tone' => 'other'],
    ];
}

/**
 * ***ยอด "ที่ยังไม่ส่งเบิก" แยกตามกลุ่ม*** สำหรับกระจายลงบรรทัดย่อยของ UC
 * (mazza 4 พ.ย. 2569) อ่านจาก notsent_case ที่ sync เก็บไว้
 * @return array [fund_code => [grp => ['n' => ราย, 'a' => บาท]]]
 */
function ct_notsent_split(PDO $pdo, int $monthId): array
{
    $out = [];
    try {
        $st = $pdo->prepare("SELECT fund_code, grp, COUNT(*) n, COALESCE(SUM(amount),0) a
                               FROM notsent_case WHERE month_id = ? GROUP BY fund_code, grp");
        $st->execute([$monthId]);
        foreach ($st->fetchAll(PDO::FETCH_ASSOC) as $r)
            $out[(string)$r['fund_code']][(string)$r['grp']] = ['n' => (float)$r['n'], 'a' => (float)$r['a']];
    } catch (Throwable $e) { /* ยังไม่มีตาราง - คืนว่าง ตารางจะไม่กระจาย */ }
    return $out;
}

function ct_db() {
    static $pdo = null;
    if ($pdo !== null) return $pdo;

    $dir = dirname(CT_DB);
    if (!is_dir($dir)) @mkdir($dir, 0777, true);

    $fresh = !file_exists(CT_DB);
    $pdo = new PDO('sqlite:' . CT_DB);
    $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
    $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
    $pdo->exec('PRAGMA foreign_keys = ON');
    /* เว็บกับตัว sync ใช้ฐานเดียวกัน ถ้าชนกันให้รอคิว 15 วินาทีก่อนยอมแพ้
       ไม่ใส่ไว้ SQLite จะคืน "database is locked" ทันทีที่มีคนเปิดหน้าเว็บค้างไว้
       (1 พ.ย. 2569 sync ล้มทั้งเดือนเพราะเหตุนี้) */
    $pdo->exec('PRAGMA busy_timeout = 15000');

    ct_migrate($pdo);
    if ($fresh) ct_seed($pdo);
    ct_ensure_current_month($pdo);
    ct_fill_ranges($pdo);
    return $pdo;
}

/**
 * ค่าตั้งต้นของการตั้งค่าแต่ละตัว (ใช้ตอนติดตั้งใหม่ / ยังไม่เคยตั้ง)
 * ค่าจริงที่ใช้งานอยู่ในตาราง app_settings แก้ได้จากหน้า setup.php
 */
function ct_setting_defaults(): array {
    return [
        'hospital_name'         => '',            // ชื่อโรงพยาบาล (โชว์บนหัวรายงาน)
        'data_start'            => '',            // วันเริ่มใช้ HOSxP XE (ค.ศ. YYYY-MM-DD) ว่าง = ไม่กัน
        'amount_basis'          => 'total',       // total | debt
        'ipd_date'              => 'dchdate',     // dchdate | regdate
        'opd_exclude_admitted'  => '1',
        // ยอดรับชำระเงิน: receipt_total = ยอดหน้าใบเสร็จทุกวิธีจ่าย (เงินสด+เครดิต+QR)
        //                 patient_paid  = เฉพาะส่วนที่คนไข้จ่ายเอง (paidst='01')
        'cash_basis'            => 'receipt_total',
        'rule_uc'               => 'claim',       // claim | debt | all
        'rule_ocs'              => 'debt',
        'rule_sss'              => 'debt',
        'rule_lgo'              => 'debt',
        // ไฟล์ SQLite ของระบบ fdh_claim ที่เก็บใบแจ้งยอด UC (คัดลอกมาเก็บตอน sync)
        // ว่าง = ปิดการดึง  ดู ct_fdh_pull()
        'fdh_stm_path'          => '',
        // ชื่อผู้ใช้ HOSxP ที่ให้เป็นผู้ดูแล (เข้าหน้าตั้งค่าได้) คั่นด้วยจุลภาค
        'admin_users'           => '',
        /**
         * รหัส รพ. 5 หลัก (opdconfig.hospitalcode) - ***ไม่ต้องกรอกเอง ไม่มีช่องในหน้าตั้งค่า***
         * hx_hospcode() เก็บค่าให้เองตอนดึงข้อมูล เอาไว้โชว์ในคำอธิบายแถว UC เหมาจ่าย
         * (mazza 14 ธ.ค. 2569 - พุทธบาทเปิดดูแล้วคำอธิบายขึ้นรหัส 10682 ของหาดใหญ่)
         * ***หน้าจอต้องอ่านเลขนี้จาก SQLite เท่านั้น*** ห้ามเปิดคอนเนคชัน HOSxP เพื่อเอาเลขนี้
         * เพราะหน้าที่อ่านจากแคชต้องเปิดได้แม้ฐานล่ม (timeout ตั้งไว้ 180 วินาที)
         */
        'hosp_code'             => '',
        /**
         * ***สิทธิที่ตัดออกทุกกอง*** (พรบ.รถ / ประกันชีวิต / รัฐวิสาหกิจ) คั่นด้วยจุลภาค
         * ต้องเรียกเก็บจากต้นสังกัดหรือบริษัทก่อน ไม่ใช่เบิกกองทุนรัฐ
         *
         * ***รหัสสิทธิเป็นของแต่ละโรงพยาบาล*** (mazza 15 ธ.ค. 2569) ของเดิมฝังรหัส
         * หาดใหญ่ไว้ในโค้ดแล้วเอาไปตัดทุกที่ ที่พุทธบาทรหัสชุดเดียวกันเป็นคนละสิทธิ
         * ค่าเริ่มต้นข้างล่างคือรายการเดิมของหาดใหญ่ 103 จึงไม่ขยับสักหลัก
         *   23 พรบ. ประสบภัยจากรถ · 24 พรบ. (ชำระเงินเอง) · 71 ประกันชีวิต
         *   08 รัฐวิสาหกิจ · 02 รัฐวิสาหกิจ (HD) - hipdata เป็น OFC เคยถูกนับเป็นกองข้าราชการ
         * ***ใส่ '-' = ไม่ตัดสิทธิไหนเลย*** (ช่องว่างใช้ไม่ได้ ct_setting ถือว่าว่าง = ใช้ค่าเริ่มต้น)
         */
        'thirdparty_pttypes'    => '23,24,71,08,02',
    ];
}

/**
 * คนที่ล็อกอินอยู่ตอนนี้แก้การตั้งค่าได้ไหม
 *
 * คนทั่วไปล็อกอินเข้ามาดูตัวเลขได้ แต่ไม่ควรไปแก้นิยาม/ช่วงวันที่ของทั้งระบบ
 * ที่ยอมให้แก้ = บัญชีของแอปที่ตั้ง role เป็น admin
 *              หรือชื่อผู้ใช้ที่ใส่ไว้ในช่อง "ผู้ใช้ที่เป็นผู้ดูแล" ในหน้าตั้งค่า
 */
function ct_is_admin(): bool {
    if (PHP_SAPI === 'cli') return true;   // เรียกจาก command line = คนที่เข้าถึงเครื่องได้อยู่แล้ว
    $u = $_SESSION['ct_user'] ?? null;
    if (!$u) return false;
    return ct_user_is_admin((string)($u['username'] ?? ''), (string)($u['role'] ?? ''),
                            (string)ct_setting('admin_users'));
}

/** ตรรกะล้วน ๆ ของ ct_is_admin() แยกออกมาให้เทสต์ได้ */
function ct_user_is_admin(string $username, string $role, string $adminList): bool {
    if ($username === '') return false;
    if (strtolower($role) === 'admin') return true;
    foreach (explode(',', $adminList) as $a) {
        if (trim($a) !== '' && strcasecmp(trim($a), $username) === 0) return true;
    }
    return false;
}

/** ต่อท้าย asset ด้วยเวลาแก้ไขไฟล์ - แก้ CSS/JS แล้วเบราว์เซอร์เห็นทันที ไม่ต้องมานั่งไล่เลข v= */
function ct_asset(string $rel): string {
    $abs = CT_ROOT . '/' . ltrim($rel, '/');
    $t   = @filemtime($abs);
    return $rel . ($t ? '?v=' . $t : '');
}

function ct_setting(string $key, $fallback = null) {
    static $cache = null;
    if ($cache === null) {
        $cache = [];
        try { $cache = ct_db()->query("SELECT skey, value FROM app_settings")->fetchAll(PDO::FETCH_KEY_PAIR); }
        catch (Throwable $e) { $cache = []; }
    }
    if (isset($cache[$key]) && $cache[$key] !== '') return $cache[$key];
    if ($fallback !== null) return $fallback;
    $d = ct_setting_defaults();
    return $d[$key] ?? '';
}

/**
 * รหัส รพ. เอาไปแทรกในคำอธิบายบนหน้าจอ (เช่น "hospmain = 11009")
 * ยังไม่เคยดึงข้อมูลเลยก็ยังไม่มีเลข คืนคำอธิบายกลาง ๆ แทน ห้ามใส่เลขมั่ว
 * ค่าถูกเก็บโดย hx_hospcode() ตอนดึงข้อมูล - ดูเหตุผลที่ 'hosp_code' ใน ct_setting_defaults()
 */
function ct_hosp_code_label(): string {
    $c = trim((string)ct_setting('hosp_code'));
    return $c !== '' ? $c : 'รหัส รพ. ของเราเอง';
}

function ct_save_settings(array $kv): void {
    $pdo = ct_db();
    $st  = $pdo->prepare("INSERT INTO app_settings (skey, value) VALUES (?,?)
                          ON CONFLICT(skey) DO UPDATE SET value = excluded.value");
    $allowed = array_keys(ct_setting_defaults());
    $pdo->beginTransaction();
    foreach ($kv as $k => $v) {
        if (!in_array($k, $allowed, true)) continue;
        $st->execute([$k, (string)$v]);
    }
    $pdo->commit();
}

/** กฎการนับเคสของกองทุน (claim = จองเคลม, debt = เป็นลูกหนี้, all = ทุก visit) */
function ct_case_rule(string $fundKey): string {
    return ct_setting('rule_' . $fundKey, 'all');
}

/** วันเริ่มใช้ HOSxP XE - คืน '' ถ้ายังไม่ได้ตั้ง (แปลว่าไม่กันช่วงวันที่) */
function ct_data_start(): string {
    return (string)ct_setting('data_start');
}

/** กองทุน 4 กลุ่ม (ยังไม่แยก OPD/IPD) - ใช้ตอนจับคู่สิทธิ */
function ct_fund_keys(): array {
    return [
        'uc'  => 'UC',
        'ocs' => 'ข้าราชการ',
        'sss' => 'ประกันสังคม',
        'lgo' => 'อปท.',
    ];
}

/** ค่าตั้งต้นของ ช่องทางส่งเบิก -> กองทุน (ตามที่ทีมหาดใหญ่ใช้อยู่) */
function ct_sent_map_defaults(): array {
    return [
        ['OPD', 'FDH',  'uc'],    // บัตรทอง ส่งผ่าน FDH
        ['OPD', 'CSOP', 'ocs'],   // ข้าราชการ OPD
        ['OPD', 'SSOP', 'sss'],   // ประกันสังคม OPD
        ['OPD', 'HD',   'sss'],   // ประกันสังคม ไตเทียม (คีย์เอง)
        ['IPD', 'FDH',  'uc'],
        ['IPD', 'CIPN', 'ocs'],   // ข้าราชการ IPD
        ['IPD', 'AIPN', 'sss'],   // ประกันสังคม IPD
        ['IPD', 'HD',   'sss'],
    ];
}

/** อ่านตาราง sent_map -> ['OPD' => [code => fund], 'IPD' => [...]] */
function ct_sent_map(): array {
    $out = ['OPD' => [], 'IPD' => []];
    foreach (ct_db()->query("SELECT section, code, fund_key FROM sent_map") as $r) {
        $sec = strtoupper($r['section']);
        if (!isset($out[$sec])) continue;
        $out[$sec][strtoupper(trim($r['code']))] = $r['fund_key'];
    }
    return $out;
}

/** บันทึกการจับคู่ช่องทางส่งเบิก - โค้ดที่เลือก "ไม่นับ" จะถูกลบทิ้ง */
function ct_save_sent_map(array $rows): void {
    $pdo = ct_db();
    $funds = ct_fund_keys();
    $pdo->beginTransaction();
    $pdo->exec("DELETE FROM sent_map");
    $ins = $pdo->prepare("INSERT OR REPLACE INTO sent_map (section, code, fund_key) VALUES (?,?,?)");
    foreach ($rows as $r) {
        $sec  = strtoupper(trim($r['section'] ?? ''));
        $code = strtoupper(trim($r['code'] ?? ''));
        $fk   = trim($r['fund_key'] ?? '');
        if (($sec !== 'OPD' && $sec !== 'IPD') || $code === '' || !isset($funds[$fk])) continue;
        $ins->execute([$sec, $code, $fk]);
    }
    $pdo->commit();
}

/**
 * hipdata_code ของ HOSxP -> กองทุนในตาราง (ใช้เป็น "ข้อเสนอ" ให้กดตรวจก่อนบันทึก)
 * รหัสที่ไม่อยู่ในนี้ (WEL/OTH/XXX/SRT/BKK/...) ตั้งใจไม่แนะนำ ให้คนตัดสินเอง
 */
function ct_hip_map(): array {
    return [
        'UCS' => 'uc',
        /* ***WEL = กลุ่มสงเคราะห์ของ UC*** (ผู้พิการ / ผสส.อสม. / ครอบครัว อสม. / พระภิกษุ)
           สปสช. ตอบกลับมาในตาราง uc_claim_ip_ma เดียวกับ UCS และจ่ายเงินจริง
           งานประกันก็นับรวมใน "ลูกหนี้ UC IPD" (mazza 5 พ.ย. 2569) */
        'WEL' => 'uc',
        'OFC' => 'ocs',
        'SSS' => 'sss',
        'SSI' => 'sss',
        'LGO' => 'lgo',
    ];
}

/**
 * ***ขึ้นเดือนใหม่ให้แท็บโผล่เอง ไม่ต้องมีใครไปกด "เพิ่มเดือน"*** (mazza 14 ธ.ค. 2569
 * "ทำไมไม่ทำให้เข้าใจง่าย ๆ และทำง่าย ๆ")
 *
 * ***อาการเดิม*** เดือนถูกสร้างตอนติดตั้งครั้งแรกชุดเดียว พอขึ้นเดือนใหม่ไม่มีใครเพิ่ม
 * แท็บก็ไม่มี แล้ว ***ตัวดึงอัตโนมัติก็มองไม่เห็นด้วย*** เพราะมันวนจากตาราง months
 * อย่างเดียว (cron_sync: ct_month_for(วันนี้) คืน null -> ข้ามทั้งก้อน)
 * ผลคือเดือนปัจจุบันเงียบหายทั้งเดือนโดยไม่มีอะไรฟ้อง - พุทธบาทเจอกับ ธ.ค. 69
 *
 * เงื่อนไขแคบไว้: เติมเฉพาะตอนที่ ***ไม่มีเดือนไหนคร่อมวันนี้เลย*** เดือนเก่าที่คนตั้ง
 * ช่วงวันที่เองไว้ (เช่น ส.ค. 69 ที่เริ่ม 8 ส.ค. วัน go-live) ไม่ถูกแตะ
 * ข้อแลกเปลี่ยน: ถ้าลบเดือนปัจจุบันทิ้งจากหน้าตั้งค่า มันจะกลับมาใหม่ตอนเปิดหน้าถัดไป
 */
function ct_ensure_current_month(PDO $pdo): void {
    $today = date('Y-m-d');
    $st = $pdo->prepare("SELECT COUNT(*) FROM months
                          WHERE date_from <> '' AND date_from <= ? AND date_to >= ?");
    $st->execute([$today, $today]);
    if ((int)$st->fetchColumn() > 0) return;

    $row = ct_recent_month_rows(0)[0] ?? null;      /* [code, label, period, sort_key] */
    if (!$row) return;
    $pdo->prepare("INSERT OR IGNORE INTO months (code,label,period,sort_key) VALUES (?,?,?,?)")
        ->execute($row);
}

/** '2568-09' -> ['2025-09-01','2025-09-30'] (พ.ศ. -> ค.ศ.) */
function ct_default_range(string $code): array {
    if (!preg_match('/^(\d{4})-(\d{2})$/', $code, $m)) return ['', ''];
    $y = (int)$m[1]; $mo = (int)$m[2];
    if ($y > 2400) $y -= 543;
    $from = sprintf('%04d-%02d-01', $y, $mo);
    $to   = date('Y-m-t', strtotime($from));
    return [$from, $to];
}

/** เติมช่วงวันที่ให้เดือนที่ยังว่าง */
function ct_fill_ranges(PDO $pdo): void {
    $up = $pdo->prepare("UPDATE months SET date_from = ?, date_to = ? WHERE id = ?");
    foreach ($pdo->query("SELECT id, code, date_from, date_to FROM months")->fetchAll() as $m) {
        if ($m['date_from'] !== '' && $m['date_to'] !== '') continue;
        list($f, $t) = ct_default_range($m['code']);
        if ($f !== '') $up->execute([$f, $t, $m['id']]);
    }
}

function ct_migrate(PDO $pdo) {
    $pdo->exec("CREATE TABLE IF NOT EXISTS months (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT UNIQUE NOT NULL,      -- 2568-09
        label TEXT NOT NULL,            -- ก.ย. 68
        period TEXT NOT NULL DEFAULT '',-- 1 - 19 ก.ย. 2568
        sort_key TEXT NOT NULL
    )");

    $pdo->exec("CREATE TABLE IF NOT EXISTS funds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        section TEXT NOT NULL,          -- OPD / IPD
        sort_no INTEGER NOT NULL DEFAULT 0
    )");

    $cols = [];
    foreach (ct_columns() as $c) $cols[] = "{$c[0]} REAL NOT NULL DEFAULT 0";
    $pdo->exec("CREATE TABLE IF NOT EXISTS claim_data (
        month_id INTEGER NOT NULL REFERENCES months(id) ON DELETE CASCADE,
        fund_id  INTEGER NOT NULL REFERENCES funds(id)  ON DELETE CASCADE,
        " . implode(",\n        ", $cols) . ",
        updated_at TEXT,
        PRIMARY KEY (month_id, fund_id)
    )");

    // คอลัมน์ "ยังไม่เข้าระบบส่งออก" เพิ่มทีหลัง (23 ส.ค. 69) - ALTER เฉพาะถ้ายังไม่มี ข้อมูลเดิมอยู่ครบ
    $cd = array_column($pdo->query("PRAGMA table_info(claim_data)")->fetchAll(), 'name');
    if ($cd) {
        if (!in_array('cases_notyet', $cd, true))  $pdo->exec("ALTER TABLE claim_data ADD COLUMN cases_notyet REAL NOT NULL DEFAULT 0");
        if (!in_array('amount_notyet', $cd, true)) $pdo->exec("ALTER TABLE claim_data ADD COLUMN amount_notyet REAL NOT NULL DEFAULT 0");
        // ยอดเงินที่ได้รับจริงตามใบแจ้งยอด เพิ่มทีหลัง (1 พ.ย. 69) - ALTER เฉพาะถ้ายังไม่มี ข้อมูลเดิมอยู่ครบ
        if (!in_array('amount_recv', $cd, true))   $pdo->exec("ALTER TABLE claim_data ADD COLUMN amount_recv REAL NOT NULL DEFAULT 0");
        // ติด C ที่ยังค้าง เพิ่มทีหลัง (1 พ.ย. 69) - ALTER เฉพาะถ้ายังไม่มี ข้อมูลเดิมอยู่ครบ
        if (!in_array('cases_c_open', $cd, true))  $pdo->exec("ALTER TABLE claim_data ADD COLUMN cases_c_open REAL NOT NULL DEFAULT 0");
        if (!in_array('amount_c_open', $cd, true)) $pdo->exec("ALTER TABLE claim_data ADD COLUMN amount_c_open REAL NOT NULL DEFAULT 0");
        if (!in_array('cases_recv', $cd, true))    $pdo->exec("ALTER TABLE claim_data ADD COLUMN cases_recv REAL NOT NULL DEFAULT 0");
        if (!in_array('cases_nopay', $cd, true))   $pdo->exec("ALTER TABLE claim_data ADD COLUMN cases_nopay REAL NOT NULL DEFAULT 0");
        if (!in_array('amount_nopay', $cd, true))  $pdo->exec("ALTER TABLE claim_data ADD COLUMN amount_nopay REAL NOT NULL DEFAULT 0");
        // ส่งแล้วไม่ได้ REP เพิ่มทีหลัง (3 พ.ย. 69) - ALTER เฉพาะถ้ายังไม่มี ข้อมูลเดิมอยู่ครบ
        if (!in_array('cases_norep', $cd, true))   $pdo->exec("ALTER TABLE claim_data ADD COLUMN cases_norep REAL NOT NULL DEFAULT 0");
        if (!in_array('amount_norep', $cd, true))  $pdo->exec("ALTER TABLE claim_data ADD COLUMN amount_norep REAL NOT NULL DEFAULT 0");
        // ชำระเงินเองในก้อนเหมาจ่ายรายหัว เพิ่ม 3 พ.ย. 69 - ALTER เฉพาะถ้ายังไม่มี
        if (!in_array('cases_norep_self', $cd, true))  $pdo->exec("ALTER TABLE claim_data ADD COLUMN cases_norep_self REAL NOT NULL DEFAULT 0");
        if (!in_array('amount_norep_self', $cd, true)) $pdo->exec("ALTER TABLE claim_data ADD COLUMN amount_norep_self REAL NOT NULL DEFAULT 0");
        // เงินส่วนต่างที่คนไข้จ่ายเอง เพิ่ม 3 พ.ย. 69 - ALTER เฉพาะถ้ายังไม่มี
        foreach (['cases_self_rc', 'amount_self_rc', 'cases_self_norc', 'amount_self_norc'] as $c2)
            if (!in_array($c2, $cd, true)) $pdo->exec("ALTER TABLE claim_data ADD COLUMN $c2 REAL NOT NULL DEFAULT 0");
        /**
         * ***ประทับเวอร์ชันโค้ดที่ใช้ดึงไว้กับข้อมูล*** (3 พ.ย. 2569)
         * ทุกครั้งที่แก้นิยามกล่อง ข้อมูลเดือนเก่าที่ดึงไว้ก่อนหน้าจะกลายเป็นคนละความหมาย
         * และช่องที่เพิ่งเพิ่มจะขึ้น 0 ทั้งแถบ โดยไม่มีอะไรบอกว่าทำไม
         * (เจอมาแล้ว 2 รอบ 28 ก.ย. กับ 3 พ.ย. ต้องมานั่งไล่ว่าทำไมยอดเป็น 0)
         * มีช่องนี้แล้ว cron_sync จะไล่ดึงเดือนที่ยังเป็นชุดเก่าให้เองโดยไม่ต้องสั่ง
         */
        if (!in_array('cases_nowish', $cd, true))
            $pdo->exec("ALTER TABLE claim_data ADD COLUMN cases_nowish REAL NOT NULL DEFAULT 0");
        if (!in_array('calc_version', $cd, true))
            $pdo->exec("ALTER TABLE claim_data ADD COLUMN calc_version TEXT NOT NULL DEFAULT ''");
    }

    // ช่วงวันที่จริงของแต่ละเดือน (ใช้ยิง SQL ไป HOSxP) - เพิ่มทีหลัง ต้องเช็คก่อน ALTER
    $cols = array_column($pdo->query("PRAGMA table_info(months)")->fetchAll(), 'name');
    if (!in_array('date_from', $cols, true)) $pdo->exec("ALTER TABLE months ADD COLUMN date_from TEXT NOT NULL DEFAULT ''");
    if (!in_array('date_to', $cols, true))   $pdo->exec("ALTER TABLE months ADD COLUMN date_to   TEXT NOT NULL DEFAULT ''");

    // จับคู่สิทธิการรักษาใน HOSxP -> กองทุนในตาราง (ของเก่า เก็บไว้เผื่ออ้างอิง ไม่ได้ใช้แล้ว)
    $pdo->exec("CREATE TABLE IF NOT EXISTS fund_pttype (
        pttype   TEXT PRIMARY KEY,
        fund_key TEXT NOT NULL,          -- uc / ocs / sss / lgo  (ยังไม่แยก OPD-IPD)
        note     TEXT NOT NULL DEFAULT ''
    )");

    // ช่องทางส่งเบิก (pttype.sent_opd / sent_ipd ใน HOSxP) -> กองทุนในตาราง
    // ตัวนี้คือของจริงที่ใช้ตอนนี้ - ทีมหาดใหญ่ตั้งค่า sent_* ใน HOSxP แล้วแอปตามอ่าน
    $pdo->exec("CREATE TABLE IF NOT EXISTS sent_map (
        section  TEXT NOT NULL,          -- OPD / IPD
        code     TEXT NOT NULL,          -- FDH / CSOP / CIPN / SSOP / AIPN / HD / ...
        fund_key TEXT NOT NULL,          -- uc / ocs / sss / lgo
        PRIMARY KEY (section, code)
    )");
    if ((int)$pdo->query("SELECT COUNT(*) FROM sent_map")->fetchColumn() === 0) {
        $ins = $pdo->prepare("INSERT INTO sent_map (section, code, fund_key) VALUES (?,?,?)");
        foreach (ct_sent_map_defaults() as $row) $ins->execute($row);
    }

    // การตั้งค่าระดับโรงพยาบาล - แก้ในหน้าเว็บได้ ไม่ต้องแตะไฟล์ PHP
    // (แอปนี้เอาไปลง รพ. อื่นได้ แค่ตั้งค่าใหม่ ไม่ต้องแก้โค้ด)
    $pdo->exec("CREATE TABLE IF NOT EXISTS app_settings (
        skey  TEXT PRIMARY KEY,
        value TEXT NOT NULL DEFAULT ''
    )");

    /**
     * ***รายการใบที่ยังไม่ส่งเบิก*** สำหรับหน้าตามรอย (mazza 4 พ.ย. 2569)
     * เก็บตอน sync จากลูปเดียวกับที่คิดตัวเลข รายชื่อจึงตรงกับกล่องบนจอ
     * เก็บสิทธิรายแถวไว้ด้วย เพื่อสรุป "คนไข้กลุ่มไหน" ก่อนลงรายชื่อ
     * ไม่เก็บชื่อคนไข้ - ค่อยไปดึงจาก HOSxP ตอนเปิดแผง จะได้ไม่เก็บ PII ซ้ำ
     */
    $pdo->exec("CREATE TABLE IF NOT EXISTS notsent_case (
        month_id  INTEGER NOT NULL,
        fund_code TEXT    NOT NULL,
        pttype    TEXT    NOT NULL DEFAULT '',
        key_no    TEXT    NOT NULL,
        amount    REAL    NOT NULL DEFAULT 0
    )");
    $pdo->exec("CREATE INDEX IF NOT EXISTS ix_notsent_case
                 ON notsent_case (month_id, fund_code, pttype)");
    /* เพิ่มคอลัมน์กลุ่มแบบไม่ทำข้อมูลเดิมหาย (ALTER ไม่ใช่สร้างใหม่) */
    $hasGrp = false;
    foreach ($pdo->query("PRAGMA table_info(notsent_case)")->fetchAll(PDO::FETCH_ASSOC) as $c)
        if ($c['name'] === 'grp') $hasGrp = true;
    if (!$hasGrp) $pdo->exec("ALTER TABLE notsent_case ADD COLUMN grp TEXT NOT NULL DEFAULT ''");

    $pdo->exec("CREATE TABLE IF NOT EXISTS sync_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        month_code TEXT NOT NULL,
        ran_at     TEXT NOT NULL,
        detail     TEXT NOT NULL DEFAULT ''
    )");

    $pdo->exec("CREATE TABLE IF NOT EXISTS month_summary (
        month_id INTEGER PRIMARY KEY REFERENCES months(id) ON DELETE CASCADE,
        cash_received REAL NOT NULL DEFAULT 0,  -- ยอดรับชำระเงิน (เงินสด/QR)
        cash_pending  REAL NOT NULL DEFAULT 0,  -- ยอดค้างชำระ (ไม่ได้ออกใบเสร็จ)
        total_revenue REAL NOT NULL DEFAULT 0,  -- ยอดรวมรายได้จากการบริการประจำเดือน
        updated_at TEXT
    )");

    // แยกยอดค้างชำระเป็น OPD / IPD (ของเดิม cash_pending = ผลรวม ยังเก็บไว้ ไม่ลบ)
    $ms = array_column($pdo->query("PRAGMA table_info(month_summary)")->fetchAll(), 'name');
    if (!in_array('cash_pending_opd', $ms, true)) $pdo->exec("ALTER TABLE month_summary ADD COLUMN cash_pending_opd REAL NOT NULL DEFAULT 0");
    if (!in_array('cash_pending_ipd', $ms, true)) $pdo->exec("ALTER TABLE month_summary ADD COLUMN cash_pending_ipd REAL NOT NULL DEFAULT 0");

    /**
     * บันทึกการส่งเบิกที่ HOSxP ไม่ได้เก็บกลับเข้าฐาน
     * (โปรแกรม e-Claim ของ HOSxP export เป็นไฟล์อย่างเดียว ไม่เขียน log ลง DB)
     * เก็บไฟล์ที่นำเข้าไว้ทั้งดุ้นด้วย เพื่อให้ย้อนไปสอบทานได้ว่าเลขมาจากไฟล์ไหน
     */
    $pdo->exec("CREATE TABLE IF NOT EXISTS eclaim_batch (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fund_key    TEXT NOT NULL,            -- lgo / uc / ocs / sss
        section     TEXT NOT NULL DEFAULT 'OPD',
        file_name   TEXT NOT NULL DEFAULT '',
        file_kind   TEXT NOT NULL DEFAULT 'PAT',  -- PAT=รายคน (จับคู่ด้วย hn) · OPD=รายวิสิต
        date_from   TEXT NOT NULL DEFAULT '',
        date_to     TEXT NOT NULL DEFAULT '',
        note        TEXT NOT NULL DEFAULT '',
        row_count   INTEGER NOT NULL DEFAULT 0,
        raw         TEXT NOT NULL DEFAULT '',     -- เนื้อไฟล์ต้นฉบับ ไว้สอบทาน
        imported_at TEXT NOT NULL
    )");
    $pdo->exec("CREATE TABLE IF NOT EXISTS eclaim_row (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        batch_id INTEGER NOT NULL REFERENCES eclaim_batch(id) ON DELETE CASCADE,
        hn  TEXT NOT NULL DEFAULT '',
        pid TEXT NOT NULL DEFAULT '',
        vn  TEXT NOT NULL DEFAULT '',
        vstdate TEXT NOT NULL DEFAULT '',
        amount  REAL NOT NULL DEFAULT 0
    )");
    $pdo->exec("CREATE INDEX IF NOT EXISTS eclaim_row_batch ON eclaim_row(batch_id)");
    $pdo->exec("CREATE INDEX IF NOT EXISTS eclaim_row_hn    ON eclaim_row(hn)");

    /**
     * ไฟล์ส่งออกฝั่งผู้ป่วยใน (IPD.txt) ใช้ AN เป็นตัวระบุ ไม่ใช่ VN
     * 23 ก.ย. 2569 mazza ส่งไฟล์ UC IPD ทั่วไป (REQ) กับ UCEP24 (FS105) มาให้นำเข้า
     * ทั้ง 2 ชุดเป็น IPD ล้วน และรอบส่งพวกนี้ไม่มีอยู่ใน ovst_fund_batch_ma เลย
     * เพิ่มคอลัมน์ ไม่สร้างตารางใหม่ ข้อมูลที่นำเข้าไว้แล้วอยู่ครบเหมือนเดิม
     */
    $er = array_column($pdo->query("PRAGMA table_info(eclaim_row)")->fetchAll(), 'name');
    if (!in_array('an', $er, true)) $pdo->exec("ALTER TABLE eclaim_row ADD COLUMN an TEXT NOT NULL DEFAULT ''");

    /**
     * ภาพนิ่งรายวันของแต่ละเดือน - มีไว้เทียบ "ที่อายุเท่ากัน"
     *
     * ปัญหา: การส่งเบิกตามหลังวันจำหน่ายเป็นเดือน เอา % ส่งเบิกของเดือนนี้ไปเทียบ
     * กับเดือนที่แล้วตรง ๆ เดือนล่าสุดจะดูตกเสมอ ทั้งที่แค่ยังส่งไม่ครบ
     * (29 ก.ย. 2569 วัดได้ UC IPD ส.ค. 99% ก.ย. 16% = ต่าง 83 จุด ซึ่งไม่ใช่ผลงานที่แย่ลง)
     *
     * เก็บภาพนิ่งไว้ทุกวันแล้วเทียบที่ days_after_end เท่ากัน เช่น
     * "ส.ค. เมื่อพ้นสิ้นเดือนไป 30 วัน ส่งได้ 85%" vs "ก.ย. เมื่อพ้นไป 30 วัน ส่งได้ 83%"
     * แบบนี้ถึงจะเทียบกันได้จริง - แต่ต้องรอสะสมข้อมูล 1-2 เดือนก่อนใช้ได้
     *
     * วันละ 1 แถวต่อเดือน (sync วันละหลายรอบก็เขียนทับแถวเดิม)
     */
    $pdo->exec("CREATE TABLE IF NOT EXISTS month_snapshot (
        month_code     TEXT NOT NULL,
        taken_on       TEXT NOT NULL,          -- วันที่เก็บภาพ (YYYY-MM-DD)
        days_after_end INTEGER NOT NULL DEFAULT 0,  -- พ้นวันสุดท้ายของเดือนมากี่วัน (ติดลบ = ยังอยู่ในเดือน)
        cases_total    REAL NOT NULL DEFAULT 0,
        cases_sent     REAL NOT NULL DEFAULT 0,
        cases_pass     REAL NOT NULL DEFAULT 0,
        cases_c        REAL NOT NULL DEFAULT 0,
        cases_check    REAL NOT NULL DEFAULT 0,
        amount_hosxp   REAL NOT NULL DEFAULT 0,
        amount_sent    REAL NOT NULL DEFAULT 0,
        amount_pass    REAL NOT NULL DEFAULT 0,
        amount_c       REAL NOT NULL DEFAULT 0,
        PRIMARY KEY (month_code, taken_on)
    )");
}

/**
 * เก็บภาพนิ่งของเดือนนี้ไว้ 1 แถวต่อวัน (เรียกท้าย ct_apply ทุกครั้งที่ sync)
 * เงียบเสมอ ล้มก็ไม่ทำให้ sync พัง เพราะเป็นของเสริมไม่ใช่ของหลัก
 */
function ct_snapshot(PDO $pdo, array $month): void
{
    try {
        $rows = ct_month_rows($pdo, (int)$month['id']);
        $s    = ct_sum_rows($rows);
        $end  = (string)$month['date_to'];
        $days = $end !== '' ? (int)floor((strtotime(date('Y-m-d')) - strtotime($end)) / 86400) : 0;
        $pdo->prepare("INSERT INTO month_snapshot
              (month_code, taken_on, days_after_end, cases_total, cases_sent, cases_pass,
               cases_c, cases_check, amount_hosxp, amount_sent, amount_pass, amount_c)
            VALUES (?, date('now','localtime'), ?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(month_code, taken_on) DO UPDATE SET
              days_after_end = excluded.days_after_end,
              cases_total    = excluded.cases_total,  cases_sent  = excluded.cases_sent,
              cases_pass     = excluded.cases_pass,   cases_c     = excluded.cases_c,
              cases_check    = excluded.cases_check,
              amount_hosxp   = excluded.amount_hosxp, amount_sent = excluded.amount_sent,
              amount_pass    = excluded.amount_pass,  amount_c    = excluded.amount_c")
            ->execute([$month['code'], $days,
                $s['cases_total'], $s['cases_sent'], $s['cases_pass'], $s['cases_c'], $s['cases_check'],
                $s['amount_hosxp'], $s['amount_sent'], $s['amount_pass'], $s['amount_c']]);
    } catch (Throwable $e) { /* ของเสริม ล้มได้ ไม่ต้องทำให้ sync พัง */ }
}

/** กองทุนที่รับข้อมูลส่งเบิกจากไฟล์นำเข้า (HOSxP ไม่มี log ให้ดึง) */
/**
 * ใบแจ้งยอด UC (FDH / e-Claim) - คัดลอกมาเก็บไว้ในฐานของเราเอง
 *
 * ***ทำไมต้องคัดลอก ไม่อ่านสดจากเครื่อง 106***
 * (mazza 1 พ.ย. 2569 "ทำไมเราต้องไป 106 ครับ")
 *   1. หน้าเว็บต้องเปิดได้แม้ 106 ล่มหรือแชร์เข้าไม่ได้
 *   2. เครื่องที่รันอาจ map ไดรฟ์ไม่เหมือนกัน (ที่นี่ Z: ที่ 103 อาจไม่มี)
 *   3. เปิดไฟล์ SQLite ของเครื่องอื่นบ่อย ๆ ผ่าน SMB เสี่ยงล็อกชนกับตัวบอทที่เขียนอยู่
 *
 * ดึงทั้งตารางทุกครั้ง (ห้าหมื่นกว่าแถว ไม่กี่วินาที) แล้วเขียนทับของเดิม
 * ***ถ้าต้นทางเข้าไม่ได้ ต้องไม่ลบของเดิมทิ้ง*** เขียนลงตารางพักก่อนแล้วค่อยสลับ
 * ไม่งั้นวันที่ 106 ล่ม ยอด UC จะกลายเป็น 0 ทั้งหน้าโดยไม่มีใครรู้ตัว
 *
 * คืนจำนวนแถวที่ดึงมาได้ หรือ -1 ถ้าเข้าต้นทางไม่ได้ (ของเดิมยังอยู่ครบ)
 */
function ct_fdh_pull(PDO $pdo, bool $force = false): int
{
    static $done = null;
    if ($done !== null && !$force) return $done;   // รอบเดียวพอต่อการรันหนึ่งครั้ง

    $path = trim((string)ct_setting('fdh_stm_path', ''));
    if ($path === '' || !@is_file($path)) return $done = -1;

    try {
        $src = new PDO('sqlite:' . $path, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
        $rows = $src->query("SELECT docno, period, block, rep_no, tran_id, inscl,
                                    admit_date, dch_date, charge, paid_total,
                                    match_vn, match_an, match_hn, match_type, source
                             FROM eclaim_stm_case")->fetchAll(PDO::FETCH_ASSOC);
    } catch (Throwable $e) {
        return $done = -1;
    }
    if (!$rows) return $done = -1;

    /**
     * ***ห้ามใช้ DROP / ALTER ตรงนี้*** สองคำสั่งนั้นขอล็อกระดับ schema
     * ซึ่งจะไม่ได้เลยถ้ามีใครเปิดหน้าเว็บค้างไว้ (บน 103 เว็บรันตลอดเวลา)
     * 1 พ.ย. 2569 sync ก.ย. ล้มทั้งเดือนด้วย "database table is locked" เพราะข้อนี้
     *
     * ใช้ลบ-แล้วเติมใน transaction เดียวแทน ได้ผลเหมือนกันแต่เป็นคำสั่งข้อมูลธรรมดา
     * และยังคงคุณสมบัติเดิม: ของเก่าหายก็ต่อเมื่อดึงของใหม่มาได้แล้วเท่านั้น
     * (ถ้า fetch ล้มเหลว เราคืน -1 ไปตั้งแต่ข้างบน ยังไม่แตะข้อมูลเดิม)
     */
    $pdo->exec("CREATE TABLE IF NOT EXISTS fdh_stm_case (
        docno TEXT, period TEXT, block TEXT, rep_no TEXT, tran_id TEXT, inscl TEXT,
        admit_date TEXT, dch_date TEXT, charge REAL, paid_total REAL,
        match_vn TEXT, match_an TEXT, match_hn TEXT, match_type TEXT, source TEXT)");
    $pdo->exec("CREATE INDEX IF NOT EXISTS ix_fdh_vn ON fdh_stm_case(match_vn)");
    $pdo->exec("CREATE INDEX IF NOT EXISTS ix_fdh_an ON fdh_stm_case(match_an)");

    $ins = $pdo->prepare("INSERT INTO fdh_stm_case
        (docno,period,block,rep_no,tran_id,inscl,admit_date,dch_date,charge,paid_total,
         match_vn,match_an,match_hn,match_type,source)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");

    try {
        $pdo->beginTransaction();
        $pdo->exec("DELETE FROM fdh_stm_case");
        foreach ($rows as $r) {
            $ins->execute([$r['docno'], $r['period'], $r['block'], $r['rep_no'], $r['tran_id'], $r['inscl'],
                           $r['admit_date'], $r['dch_date'], (float)$r['charge'], (float)$r['paid_total'],
                           $r['match_vn'], $r['match_an'], $r['match_hn'], $r['match_type'], $r['source']]);
        }
        $pdo->commit();
    } catch (Throwable $e) {
        if ($pdo->inTransaction()) $pdo->rollBack();
        return $done = -1;        // ข้อมูลเดิมยังอยู่ครบ เพราะ rollback ทั้งก้อน
    }

    $pdo->prepare("INSERT INTO sync_log (month_code, ran_at, detail)
                   VALUES ('-', datetime('now','localtime'), ?)")
        ->execute(['ดึงใบแจ้งยอด UC (FDH) ' . count($rows) . ' ใบ จาก ' . $path]);

    return $done = count($rows);
}

/** ยอดที่ สปสช. จ่าย แยกตามเดือนบริการ - อ่านจากสำเนาในฐานเราเอง */
function ct_fdh_received(PDO $pdo, string $d1, string $d2): array
{
    $has = $pdo->query("SELECT name FROM sqlite_master WHERE type='table' AND name='fdh_stm_case'")->fetchColumn();
    if (!$has) return [];
    $out = [];
    foreach ([['uc_opd', 'match_vn', 'admit_date'], ['uc_ipd', 'match_an', 'dch_date']] as $x) {
        $st = $pdo->prepare("SELECT COUNT(*) n, COALESCE(SUM(paid_total),0) a
                             FROM fdh_stm_case
                             WHERE COALESCE({$x[1]},'') <> ''
                               AND date({$x[2]}) BETWEEN date(?) AND date(?)");
        $st->execute([$d1, $d2]);
        $r = $st->fetch(PDO::FETCH_ASSOC);
        $out[$x[0]] = ['amount' => (float)$r['a'], 'cases' => (int)$r['n']];
    }
    return $out;
}
function ct_import_funds(): array {
    return ['lgo' => 'อปท.', 'uc' => 'UC', 'ocs' => 'ข้าราชการ', 'sss' => 'ประกันสังคม'];
}

/** ชื่อเดือนไทยแบบย่อ 1 = ม.ค. */
function ct_th_month(int $m): string {
    static $t = ['', 'ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
                     'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
    return $t[$m] ?? '';
}

/**
 * เดือนย้อนหลัง N เดือน ถึงเดือนปัจจุบัน -> [[code, label, period, sort_key], ...]
 * เช่น เรียกวันที่ 14 ธ.ค. 2569 ด้วย N=3 จะได้ 2569-09 ก.ย. 69 ... ถึง 2569-12 ธ.ค. 69
 */
function ct_recent_month_rows(int $back = 3): array {
    $rows  = [];
    $month = strtotime(date('Y-m-01'));
    for ($i = $back; $i >= 0; $i--) {
        $t    = strtotime("-$i month", $month);
        $y    = (int)date('Y', $t) + 543;          // ค.ศ. -> พ.ศ.
        $mo   = (int)date('n', $t);
        $code = sprintf('%04d-%02d', $y, $mo);
        $rows[] = [$code,
                   ct_th_month($mo) . ' ' . substr((string)$y, 2),
                   '1 - ' . (int)date('t', $t) . ' ' . ct_th_month($mo) . ' ' . $y,
                   $code];
    }
    return $rows;
}

function ct_seed(PDO $pdo) {
    $funds = [
        ['uc_opd',  'UC OPD',           'OPD', 1],
        ['ocs_opd', 'ข้าราชการ OPD',    'OPD', 2],
        ['sss_opd', 'ประกันสังคม OPD',  'OPD', 3],
        ['lgo_opd', 'อปท. OPD',         'OPD', 4],
        ['uc_ipd',  'UC IPD',           'IPD', 1],
        ['ocs_ipd', 'ข้าราชการ IPD',    'IPD', 2],
        ['sss_ipd', 'ประกันสังคม IPD',  'IPD', 3],
        ['lgo_ipd', 'อปท. IPD',         'IPD', 4],
    ];
    $st = $pdo->prepare("INSERT INTO funds (code,name,section,sort_no) VALUES (?,?,?,?)");
    foreach ($funds as $f) $st->execute($f);

    /**
     * ***ฐานใหม่ต้องไม่มีตัวเลขติดไปด้วยสักตัว*** (mazza 14 ธ.ค. 2569
     * "ทำไมมีข้อมูลทดสอบไปด้วย เอาให้ รพ.ไหนไปเปิดก็ได้ข้อมูลจริงสิครับ")
     *
     * ของเดิม seed ใส่เดือน 2568-06 ถึง 2568-09 ไว้ตายตัว พร้อมตัวเลข 8 กองทุนของ
     * ก.ย. 68 (ยอดจริงของหาดใหญ่) กับ month_summary ติดไปกับชุดติดตั้งทุกชุด
     * รพ.พระพุทธบาทเปิดหน้าแรกครั้งแรกเลยเห็นแต่เดือนปี 2568 กับยอดรวม 102 ล้าน
     * ที่ไม่ใช่ของตัวเอง และหน้าตั้งค่าก็ไม่มีปุ่มลบเดือนให้เอาออก
     *
     * ตอนนี้สร้างแต่ "เดือนเปล่า" ตามวันที่ของเครื่อง (เดือนปัจจุบัน + ย้อนหลัง 3 เดือน)
     * ช่วงวันที่ ct_fill_ranges() เติมให้ต่อ ตัวเลขทุกช่องรอ sync ดึงจากฐาน รพ.นั้นเอง
     * เพิ่ม/แก้ช่วงวันที่ของเดือนทีหลังได้ที่หน้าตั้งค่า
     */
    $ins = $pdo->prepare("INSERT INTO months (code,label,period,sort_key) VALUES (?,?,?,?)");
    foreach (ct_recent_month_rows(3) as $m) $ins->execute($m);
}

/** อ่านข้อมูลของเดือน -> [fund_code => row] เติมแถวว่างให้ครบทุกกองทุน */
function ct_month_rows(PDO $pdo, $monthId) {
    $funds = $pdo->query("SELECT * FROM funds ORDER BY CASE section WHEN 'OPD' THEN 1 ELSE 2 END, sort_no")->fetchAll();
    $vals  = $pdo->prepare("SELECT * FROM claim_data WHERE month_id = ?");
    $vals->execute([$monthId]);
    $byFund = [];
    foreach ($vals->fetchAll() as $r) $byFund[$r['fund_id']] = $r;

    $keys = array_column(ct_columns(), 0);
    $out = [];
    foreach ($funds as $f) {
        $row = ['fund' => $f];
        foreach ($keys as $k) $row[$k] = isset($byFund[$f['id']]) ? (float)$byFund[$f['id']][$k] : 0.0;
        ct_derive_wait($row);
        $out[] = $row;
    }
    return $out;
}

/**
 * รวมหลายเดือนเป็นชุดเดียว - อ่านจากค่าที่ sync เก็บไว้ ไม่ยิง HOSxP เลย
 *
 * ทำไมบวกกันตรง ๆ ได้ไม่ซ้ำซ้อน: หนึ่ง visit ผูกกับ vstdate หนึ่งค่า และหนึ่ง admission
 * ผูกกับวันจำหน่ายหนึ่งค่า แต่ละเคสจึงตกอยู่ในเดือนใดเดือนหนึ่งเดียวเท่านั้น
 *
 * ทำไมต้องมี: โหมดดึงสดตามช่วงวันที่ใช้เวลา ~98 วินาทีต่อเดือน (28 ก.ย. 2569 วัดได้ว่า
 * 90% หมดไปกับ hx_status_sources ที่ต้องไล่ตารางร่องรอยการส่ง 2-4 ตารางต่อกองทุน)
 * ช่วง 2 เดือนใช้ 137 วินาที และ php -S รับทีละคำขอ คนอื่นเปิดหน้าเว็บไม่ได้ทั้งช่วงนั้น
 * ทางนี้ขึ้นทันที แลกกับการเป็นตัวเลข ณ รอบ sync ล่าสุด
 *
 * @param array $monthIds  id ของเดือนที่จะรวม
 * @return array  รูปแบบเดียวกับ ct_month_rows() เอาไปใช้แทนกันได้ทั้งหน้า
 */
function ct_months_rows(PDO $pdo, array $monthIds) {
    $monthIds = array_values(array_filter(array_map('intval', $monthIds)));
    if (!$monthIds) return [];
    if (count($monthIds) === 1) return ct_month_rows($pdo, $monthIds[0]);

    $funds = $pdo->query("SELECT * FROM funds ORDER BY CASE section WHEN 'OPD' THEN 1 ELSE 2 END, sort_no")->fetchAll();
    $in    = implode(',', array_fill(0, count($monthIds), '?'));
    $vals  = $pdo->prepare("SELECT * FROM claim_data WHERE month_id IN ($in)");
    $vals->execute($monthIds);

    $keys = array_column(ct_columns(), 0);
    $acc  = [];
    foreach ($vals->fetchAll() as $r) {
        $fid = $r['fund_id'];
        if (!isset($acc[$fid])) $acc[$fid] = array_fill_keys($keys, 0.0);
        foreach ($keys as $k) $acc[$fid][$k] += (float)$r[$k];
    }

    $out = [];
    foreach ($funds as $f) {
        $row = ['fund' => $f];
        foreach ($keys as $k) $row[$k] = $acc[$f['id']][$k] ?? 0.0;
        // คิด "รอส่ง" ใหม่จากยอดรวม ไม่ใช่เอาของแต่ละเดือนมาบวก (ผลเท่ากัน แต่กันค่าติดลบ)
        ct_derive_wait($row);
        $out[] = $row;
    }
    return $out;
}

/** รวมบรรทัดยอดชำระเงินของหลายเดือน + คืนเวลา sync ที่เก่าที่สุด (บอกความสดตามตัวที่แย่สุด) */
function ct_months_summary(PDO $pdo, array $monthIds) {
    $monthIds = array_values(array_filter(array_map('intval', $monthIds)));
    $out = ['cash_received' => 0.0, 'cash_pending' => 0.0, 'cash_pending_opd' => 0.0,
            'cash_pending_ipd' => 0.0, 'total_revenue' => 0.0, 'updated_at' => null];
    if (!$monthIds) return $out;
    $in = implode(',', array_fill(0, count($monthIds), '?'));
    $st = $pdo->prepare("SELECT * FROM month_summary WHERE month_id IN ($in)");
    $st->execute($monthIds);
    foreach ($st->fetchAll() as $r) {
        foreach (['cash_received','cash_pending','cash_pending_opd','cash_pending_ipd','total_revenue'] as $k)
            $out[$k] += (float)($r[$k] ?? 0);
        $u = $r['updated_at'] ?? null;
        if ($u && ($out['updated_at'] === null || $u < $out['updated_at'])) $out['updated_at'] = $u;
    }
    return $out;
}

/**
 * "รอส่ง" = เคสทั้งหมด - ส่งเบิก  (ตามนิยามที่ mazza กำหนด)
 *
 * คิดสดตอนอ่านทุกครั้ง ไม่เก็บลงฐาน เพราะ:
 *   1) กองที่ยังไม่มีแหล่งสถานะ (IPD ทั้ง 3 กอง) sync ไม่แตะคอลัมน์สถานะเลย
 *      ค่าที่เก็บไว้จึงเป็น 0 ทั้งส่งเบิกและรอส่ง -> เงินหายจากทั้ง 2 ช่อง
 *      (31 ส.ค. 2569 หายไป 9,242,302.79 บาท จนยอดบนการ์ดบวกไม่ครบ)
 *   2) ถ้ามีคนคีย์ "ส่งเบิก" เองในกองที่ไม่มีแหล่ง รอส่งจะขยับตามให้อัตโนมัติ
 *
 * ผลคือ ส่งเบิก + รอส่ง = เคสทั้งหมด เสมอ ทั้งการ์ด กราฟ และตาราง
 */
/**
 * คิดช่อง "รอตอบ REP" ใหม่เป็นเศษที่เหลือ (ส่งเบิก - ผ่าน - ไม่ผ่าน)
 *
 * ***ใช้กับกองที่ทับผลตรวจด้วยข้อมูลสดเท่านั้น*** ตอนนี้คือ UC OPD ที่เอาผล REP
 * มาทับทีหลัง - sync เก็บ cases_check ของรอบก่อนไว้ ถ้าไม่คิดใหม่ช่องนี้จะเป็นเลขเก่า
 * (2 พ.ย. 2569 ต.ค. 69 ส่งเบิก 260 ผ่าน 223 ไม่ผ่าน 34 แต่ช่อง "รอ" ยังขึ้น 260)
 *
 * ***ห้ามเหวี่ยงใส่ทุกกอง*** ขรก./ปกส. มีเลขช่องนี้จากคิวของแอปส่งออกโดยตรง
 * (process_ok = 'S') ซึ่งแม่นกว่าการลบยอด เอาสูตรนี้ไปทับจะเพี้ยน
 *
 * สูตรเดียวกับ hx_uc_rep_apply ฝั่ง sync เป๊ะ - แก้ที่นั่นต้องมาแก้ที่นี่ด้วย
 */
function ct_derive_check(array &$row): void {
    $row['cases_check']  = max(0, (float)$row['cases_sent']
                                - (float)($row['cases_pass']   ?? 0)
                                - (float)($row['cases_c_open'] ?? 0));
    $row['amount_check'] = max(0, (float)$row['amount_sent']
                                - (float)($row['amount_pass']   ?? 0)
                                - (float)($row['amount_c_open'] ?? 0));
}
function ct_derive_wait(array &$row): void {
    $row['cases_wait']  = max(0, (float)$row['cases_total']  - (float)$row['cases_sent']);
    $row['amount_wait'] = max(0, (float)$row['amount_hosxp'] - (float)$row['amount_sent']);
}

/**
 * เดือนนี้ข้อมูลในฐานดึงไว้ด้วยโค้ดเวอร์ชันอะไร
 * คืนค่าว่างถ้ายังไม่เคยดึง · คืนเวอร์ชันเก่าสุดที่เจอถ้าหลายกองไม่ตรงกัน
 * ใช้ขึ้นแถบเตือนบนจอ และให้ cron_sync เลือกเดือนที่ต้องดึงซ้ำ
 */
function ct_month_calc_version(PDO $pdo, $monthId): string
{
    try {
        $st = $pdo->prepare("SELECT DISTINCT COALESCE(calc_version,'') v FROM claim_data
                              WHERE month_id = ? ORDER BY v");
        $st->execute([$monthId]);
        $all = $st->fetchAll(PDO::FETCH_COLUMN);
    } catch (Throwable $e) { return ''; }
    if (!$all) return '';
    return (string)$all[0];        /* เรียงแล้ว ตัวแรกคือเก่าสุด (ว่าง = ไม่เคยประทับ) */
}

function ct_sum_rows(array $rows, $section = null) {
    $keys = array_column(ct_columns(), 0);
    $t = array_fill_keys($keys, 0.0);
    foreach ($rows as $r) {
        if ($section !== null && $r['fund']['section'] !== $section) continue;
        foreach ($keys as $k) $t[$k] += $r[$k];
    }
    return $t;
}

/**
 * ยอดเงินแบบย่อ "102.34" (หน่วยล้านบาท) ใช้ในการ์ด/กราฟ ส่วนตารางยังเป็นเลขเต็ม
 *
 * ***ทศนิยม 2 ตำแหน่ง*** (mazza 3 พ.ย. 2569 "ไม่งั้นยอดเงินหมื่นหายไปครับ")
 * ทศนิยมเดียว = ละเอียดแค่แสนบาท ช่องที่มีเงินหลักหมื่นจะโชว์ 0.0 ซึ่งอ่านว่า "ไม่มีเงิน"
 * ทั้งที่มีอยู่จริง เช่น ส่วนต่างของ อปท. IPD 83,000 บาท เคยขึ้น 0.1 / ติด C 8,583 บาท ขึ้น 0.0
 */
function ct_million($v, $dec = 2) {
    return number_format((float)$v / 1000000, $dec);
}

function ct_num($v, $type) {
    $v = (float)$v;
    if (abs($v) < 0.005) return '-';
    return $type === 'money' ? number_format($v, 2) : number_format($v);
}
