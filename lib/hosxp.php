<?php
/**
 * claim_track / lib/hosxp.php - อ่านข้อมูลจาก HOSxP (read-only ล้วน)
 *
 * ดึงเฉพาะ 2 คอลัมน์: จำนวนเคสทั้งหมด + ยอดเงินทั้งหมดใน HOSxP
 * คอลัมน์สถานะการเบิก (ส่งเบิก / ผ่าน A / ติด C / รอตรวจสอบ) ไม่แตะ
 * เพราะมาจากไฟล์ตอบกลับของแต่ละกองทุน คนละแหล่งกัน
 */

require_once dirname(__DIR__) . '/config.php';
require_once __DIR__ . '/db.php';

function hx(): PDO
{
    static $pdo = null;
    if ($pdo !== null) return $pdo;

    if (HX_DRIVER === 'mysql') {
        $dsn = 'mysql:host=' . HX_HOST . ';port=' . HX_PORT . ';dbname=' . HX_NAME;
    } else {
        $dsn = 'pgsql:host=' . HX_HOST . ';port=' . HX_PORT . ';dbname=' . HX_NAME;
    }
    $pdo = new PDO($dsn, HX_USER, HX_PASS, [
        PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_TIMEOUT            => 15,
    ]);

    if (HX_DRIVER === 'mysql') {
        $pdo->exec("SET NAMES utf8");
        $pdo->exec("SET SESSION MAX_EXECUTION_TIME=" . (int)HX_TIMEOUT_MS);
    } else {
        // ฐาน HOSxP เป็น server_encoding = WIN874 (ไม่ใช่ UTF8)
        // สั่ง client_encoding ให้ PostgreSQL แปลงมาเป็น UTF8 ให้ตั้งแต่ต้นทาง
        // จะได้ไม่ต้องมานั่ง iconv ทีละฟิลด์ (และไม่พลาดฟิลด์ไหน)
        $pdo->exec("SET client_encoding = 'UTF8'");
        $pdo->exec("SET statement_timeout = " . (int)HX_TIMEOUT_MS);
        $pdo->exec("SET default_transaction_read_only = on");
        // --- guard เพิ่ม 20 ต.ค. 69: ให้เห็นใน pg_stat_activity ว่ามาจาก claim_track (ไม่ขึ้นว่าง)
        //     + รอ lock ไม่เกิน 3 วิ แล้ว error กันไปขวางคิวคนอื่นตอน DB แน่น ---
        $pdo->exec("SET application_name = 'claim_track (BMS)'");
        $pdo->exec("SET lock_timeout = '3s'");
    }
    return $pdo;
}

/** แปลงข้อความไทยจากฐาน tis620 (เฉพาะ MySQL ของ HOSxP บางเครื่อง) */
function hx_text($s)
{
    if (!HX_TIS620 || $s === null || $s === '') return $s;
    $c = @iconv('TIS-620', 'UTF-8//IGNORE', (string)$s);
    return $c === false ? (string)$s : $c;
}

/** เช็คว่าต่อฐานได้ไหม + คืนข้อมูลสรุปไว้แสดงบนหน้าตั้งค่า */
function hx_probe(): array
{
    $out = ['ok' => false, 'error' => '', 'info' => []];
    try {
        $pdo = hx();
        $out['info']['ฐานข้อมูล'] = HX_DRIVER . ' // ' . HX_HOST . ':' . HX_PORT . ' / ' . HX_NAME;
        /* ***opdconfig ต้องอยู่ในรายการด้วย*** (mazza 15 ธ.ค. 2569)
           แอปอ่านรหัส รพ. ของตัวเองจากตารางนี้ (hx_hospcode) ถ้าอ่านไม่ได้
           บรรทัด "UC เหมาจ่าย" จะเป็น 0 เงียบ ๆ โดยไม่มีอะไรฟ้อง - ให้เห็นตั้งแต่ตอนติดตั้ง */
        foreach (['pttype', 'ovst', 'visit_pttype', 'ipt', 'opitemrece', 'opdconfig'] as $t) {
            try {
                $pdo->query("SELECT 1 FROM $t LIMIT 1")->fetchColumn();
                $out['info']["ตาราง $t"] = 'พบ';
            } catch (Throwable $e) {
                $out['info']["ตาราง $t"] = 'ไม่พบ / อ่านไม่ได้';
            }
        }
        $out['ok'] = true;
    } catch (Throwable $e) {
        $out['error'] = $e->getMessage();
    }
    return $out;
}

/** รายการสิทธิการรักษาทั้งหมด (ไว้จับคู่กับกองทุน) */
function hx_pttypes(): array
{
    static $cache = null;
    if ($cache !== null) return $cache;
    // pttype ในฐานเป็นชนิด character (เติมช่องว่างท้าย) ต้อง TRIM ให้ตรงกับที่ใช้ join
    $rows = hx()->query("SELECT TRIM(pttype) AS pttype, name, hipdata_code,
                                UPPER(COALESCE(TRIM(sent_opd),'')) AS sent_opd,
                                UPPER(COALESCE(TRIM(sent_ipd),'')) AS sent_ipd
                         FROM pttype ORDER BY 1")->fetchAll();
    foreach ($rows as &$r) $r['name'] = hx_text($r['name']);
    unset($r);
    $cache = $rows;
    return $rows;
}

/** [pttype => ['name'=>, 'sent_opd'=>, 'sent_ipd'=>]] ไว้แสดงบนหน้าจอ */
function hx_pttype_info(): array
{
    $out = [];
    foreach (hx_pttypes() as $p) {
        $out[(string)$p['pttype']] = [
            'name'     => (string)$p['name'],
            'sent_opd' => (string)$p['sent_opd'],
            'sent_ipd' => (string)$p['sent_ipd'],
        ];
    }
    return $out;
}

/**
 * แปลง pttype -> กองทุน
 *
 *   1) สิทธิจะถูกนับก็ต่อเมื่อตั้ง sent_opd / sent_ipd ไว้แล้ว (= สิทธินี้ส่งเบิก)
 *      ***ยกเว้นผู้ป่วยในสิทธิ ปกส.*** (hipdata_code = SSS) ที่ sent_ipd ว่างก็ยังเข้ากอง
 *      เหตุผลและตัวเลขที่วัดไว้อยู่ในคอมเมนต์ตรงจุดที่เช็ค $code === '' ข้างล่าง
 *   2) "อยู่กองทุนไหน" ตัดสินจาก pttype.hipdata_code (รหัสสิทธิมาตรฐาน)
 *      UCS->UC · OFC->ข้าราชการ · SSS/SSI->ประกันสังคม · LGO->อปท.
 *   3) ถ้า hipdata_code ว่าง/ไม่รู้จัก ค่อยถอยไปใช้รหัสช่องทางตามตาราง sent_map
 *
 * ทำไมไม่ดูรหัสช่องทางอย่างเดียว: รหัสเดียวใช้ข้ามกองทุนได้
 * ตรวจฐานจริง 23 ส.ค. 69 พบ HD (ไตเทียม) ใช้ถึง 4 กองทุน - LGO / OFC / SSS / UCS
 * ถ้า map ว่า HD = ประกันสังคม อปท.(HD) กับ UC(HD) จะเข้ากองทุนผิด
 *
 * คืน ['OPD'=>[pttype=>fund], 'IPD'=>[...], '_codes'=>[...], '_blank'=>[...], '_nofund'=>[...]]
 */
function hx_pttype_fund_map(): array
{
    $sentMap = ct_sent_map();
    $hipMap  = ct_hip_map();
    $out = ['OPD' => [], 'IPD' => [],
            '_codes'  => ['OPD' => [], 'IPD' => []],
            '_blank'  => ['OPD' => [], 'IPD' => []],
            '_nofund' => ['OPD' => [], 'IPD' => []]];

    foreach (hx_pttypes() as $p) {
        $pt  = (string)$p['pttype'];
        $hip = strtoupper(trim((string)$p['hipdata_code']));
        foreach (['OPD' => 'sent_opd', 'IPD' => 'sent_ipd'] as $sec => $col) {
            $code = (string)$p[$col];
            /**
             * ***ปกส. ผู้ป่วยใน: รหัสช่องทางว่างก็ยังเข้ากอง*** (mazza 11 ธ.ค. 2569 "ทำ IPD เลยครับ")
             *
             * ทะเบียนสิทธิของหาดใหญ่มี hipdata_code = SSS อยู่ 139 รหัส แต่ตั้ง sent_ipd ไว้แค่
             * 34 (ปกส.หาดใหญ่) · 37 (ปกส.จังหวัด 72 ชม.) · 38 (ปกส. HD) ที่เหลือเว้นว่าง
             * บรรทัด $code === '' เดิม continue ทิ้ง ***ก่อนถึงบรรทัดที่ดู hipdata_code***
             * สิทธิอย่าง 35 ปกส.นอกเครือ / 40 นอกเครือ(รพ.สงขลา) / 36 กองทุนทดแทน /
             * 39 นอกสังกัดสาธารณสุข / 32 ทุพลภาพ จึงไม่เข้ากองไหนเลย
             *
             * ผลคือ ***เงินที่ ปกส. จ่ายคืนมาเข้าช่อง "ได้รับเงิน" แต่ลูกหนี้ไม่อยู่ในฐานกอง***
             * ช่อง "ยังไม่ได้รับเงิน" (= ฐาน - ได้รับ - ยังไม่ส่ง - รอแก้ C) จึงติดลบ
             * ส.ค. 69 ปกส. IPD ติดลบ 1.31 ล. ทั้งที่ 245 ใบที่เข้ากองถูกได้รับ 7.38 < หนี้ 7.42
             *
             * วัดด้วย hx_collect() ก่อนแก้ (ใบ / ลูกหนี้ที่จะไหลเข้าฐาน ปกส. IPD)
             *   ส.ค. 68/4.21 ล. · ก.ย. 81/4.36 · ต.ค. 78/4.29 · พ.ย. 37/2.15 · ธ.ค. 7/0.51
             *   ตัวหลักคือ pttype 35 ปกส.นอกเครือ (ส.ค. 3.30 ล. · ก.ย. 3.00 · ต.ค. 1.88)
             *   ช่องยังไม่ได้รับเงิน ส.ค. -1.31 -> +2.91 · ก.ย. +0.94 -> +5.10 · ต.ค. +0.90 -> +5.08
             *   ไม่ไปโป่งช่อง "ยังไม่ส่งเบิก" เพราะ 70/75/74 ใบมีร่องรอยส่งแล้วในชุด sss_ipd
             *
             * ***ทำเฉพาะ IPD และเฉพาะ SSS*** - ฝั่ง OPD วัดแล้วได้แค่ ก.ย. 12,390 บาท
             * (ส่วนเกิน ปกส. OPD 4.69 ล. เป็นคนละเหตุ: ใบแจ้งยอดจับกับ visit ไม่ได้ 39%)
             * กองอื่นที่ sent_ipd ว่างยังไม่แตะ เพราะยังไม่ได้วัดและ mazza ยังไม่ได้สั่ง
             */
            if ($code === '') {
                $out['_blank'][$sec][$pt] = $p['name'];
                if ($sec === 'IPD' && $hip === 'SSS' && ($hipMap[$hip] ?? '') !== '')
                    $out[$sec][$pt] = $hipMap[$hip];
                continue;
            }
            $out['_codes'][$sec][$code] = ($out['_codes'][$sec][$code] ?? 0) + 1;

            $fund = $hipMap[$hip] ?? ($sentMap[$sec][$code] ?? '');
            if ($fund !== '') $out[$sec][$pt] = $fund;
            else $out['_nofund'][$sec][$pt] = ['name' => $p['name'], 'hip' => $hip, 'code' => $code];
        }
    }
    return $out;
}

/** นิพจน์ยอดเงินตามการตั้งค่า */
function hx_amount_expr(string $alias = ''): string
{
    $p = $alias === '' ? '' : $alias . '.';
    return ct_setting('amount_basis') === 'total'
        ? "SUM({$p}sum_price)"
        : "SUM(CASE WHEN {$p}paidst = '02' THEN {$p}sum_price ELSE 0 END)";
}

/**
 * ตรวจหาวันเริ่มใช้ HOSxP XE จากฐานเอง
 * ดูจากตารางที่ "เกิดขึ้นตอนใช้งานจริงเท่านั้น" (ไม่ใช่ข้อมูลที่ migrate เข้ามา)
 * คืนรายการผู้สมัคร ให้คนเลือกยืนยัน ไม่ตั้งให้เองเงียบ ๆ
 */
function hx_detect_start(): array
{
    $out = [];
    $probes = [
        'ใบแจ้งหนี้ลูกหนี้ (rcpt_debt)'      => "SELECT MIN(debt_date)::text FROM rcpt_debt",
        'การจองเคลม (fdh_claim_status)'      => "SELECT MIN(fdh_reservation_datetime)::date::text FROM fdh_claim_status
                                                 WHERE fdh_reservation_status = 'Y'",
        'ใบเสร็จ (rcpt_print)'               => "SELECT MIN(rcpt_date)::text FROM rcpt_print",
    ];
    foreach ($probes as $label => $sql) {
        try {
            $v = hx()->query($sql)->fetchColumn();
            if ($v) $out[$label] = substr((string)$v, 0, 10);
        } catch (Throwable $e) { /* ตารางไม่มี/คอลัมน์ไม่ตรง ก็ข้ามไป */ }
    }
    return $out;
}

/** ชุด vn ที่ "มีการจองเคลม" สำเร็จและยังไม่ถูกยกเลิก */
/**
 * ===== ตัวช่วยจำผลคิวรีไว้ในหน่วยความจำ (3 พ.ย. 2569) =====
 *
 * ***ทำไมจำได้อย่างปลอดภัย*** แอปนี้อ่าน HOSxP อย่างเดียว ไม่เขียนอะไรกลับ
 * การคำนวณหนึ่งรอบใช้เวลาไม่กี่นาที ข้อมูลตอนต้นกับตอนท้ายถือเป็นชุดเดียวกัน
 * (ถ้าไม่จำ ผลสองรอบก็ต้องเท่ากันอยู่แล้ว แค่เสียเวลายิงซ้ำ)
 *
 * ***ทำไมต้องมี*** จับเวลาเดือน ส.ค. 69 แล้วพบว่าคิวรีพวกนี้ถูกยิง 2 รอบต่อเดือน
 * รอบหนึ่งจาก hx_collect อีกรอบจาก hx_box2 เสียเปล่าราว 37 วินาทีต่อเดือน
 *   hx_noclaim_ids OPD 16 วิ · IPD 18 วิ · hx_uc2_ids 3 วิ (ยิงอย่างละ 2 ครั้ง)
 * ส่วนชุดที่ไม่ผูกกับเดือน (hx_sent_keysets 5 วิ · hx_claim_vns 1.6 วิ) ถ้าดึงหลายเดือน
 * ติดกันในรอบเดียว (cron_sync all) ยิ่งคุ้ม เพราะยิงครั้งเดียวใช้ได้ทุกเดือน
 *
 * ***จำกัดจำนวนช่องที่เก็บ*** ชุดคีย์บางตัวมีหลายหมื่นรายการ ถ้าเก็บทุกเดือนไม่ปล่อย
 * cron_sync all จะกินหน่วยความจำบานปลาย เก็บไม่กี่ช่องแล้วทิ้งตัวเก่าสุด
 */
function hx_memo(array &$memo, string $key, callable $make, int $max = 3)
{
    if (array_key_exists($key, $memo)) return $memo[$key];
    $v = $make();
    if (count($memo) >= $max) array_shift($memo);
    return $memo[$key] = $v;
}

function hx_claim_vns(): array
{
    static $memo = [];
    return hx_memo($memo, '1', function () {
        $sql = "SELECT DISTINCT vn FROM fdh_claim_status
                WHERE fdh_reservation_status = 'Y' AND COALESCE(fdh_cancel_status, 'N') <> 'Y'";
        return array_flip(hx()->query($sql)->fetchAll(PDO::FETCH_COLUMN));
    }, 1);
}

/**
 * ชุด an ที่ "เป็นลูกหนี้" ฝั่งผู้ป่วยใน
 *
 * ***ห้ามใช้ rcpt_debt กับผู้ป่วยใน*** ตารางนั้นมีแต่คอลัมน์ vn และ vn ของ admission
 * แทบไม่มีใบแจ้งหนี้ผูกอยู่เลย - 23 ก.ย. 2569 วัดได้ว่า ข้าราชการ IPD ส.ค. เข้าเงื่อนไข
 * แค่ 11 จาก 282 ราย ตัวหารเลยเหลือ 11 ทั้งที่ HOSxP ส่งเบิกไปแล้ว 246 ราย
 * (UC IPD โดนแบบเดียวกัน เคสทั้งหมดขึ้น 123 ทั้งที่จำหน่ายจริงเดือนละ 3,041 ราย)
 *
 * ฝั่งผู้ป่วยในจึงดูจากรายการที่ "สิทธิเป็นคนจ่าย" (opitemrece.paidst='02') ของ an นั้นแทน
 * นิยามเดิมไม่เปลี่ยน (เป็นลูกหนี้ = มียอดที่ต้องไปเรียกเก็บจากกองทุน) แค่ผูกให้ถูกคีย์
 */
function hx_debt_ans(string $d1, string $d2): array
{
    static $memo = [];
    return hx_memo($memo, "$d1|$d2", function () use ($d1, $d2) {
        $dateCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
        $st = hx()->prepare("SELECT DISTINCT r.an FROM opitemrece r
                             WHERE r.paidst = '02'
                               AND r.an IN (SELECT an FROM ipt WHERE $dateCol BETWEEN ? AND ?)");
        $st->execute([$d1, $d2]);
        return array_flip($st->fetchAll(PDO::FETCH_COLUMN));
    });
}

/** ชุด vn ที่ "เป็นลูกหนี้" (มีใบแจ้งหนี้ใน rcpt_debt ช่วงเดือนนั้น) - ใช้กับ OPD เท่านั้น */
function hx_debt_vns(string $d1, string $d2): array
{
    static $memo = [];
    return hx_memo($memo, "$d1|$d2", function () use ($d1, $d2) {
        $st = hx()->prepare("SELECT DISTINCT vn FROM rcpt_debt WHERE debt_date BETWEEN ? AND ?");
        $st->execute([$d1, $d2]);
        return array_flip($st->fetchAll(PDO::FETCH_COLUMN));
    });
}

/**
 * ดึงข้อมูลดิบของช่วงวันที่ แล้วรวมยอดต่อสิทธิใน PHP
 *
 * ทำไมยิงหลายคิวรีเล็กแทนคิวรีเดียว: ลองรวมเป็น query เดียว (join ovst + visit_pttype
 * + ipt + fdh + rcpt_debt + ยอดเงิน) แล้ว planner ของ PG เลือกแผนพัง คิวรีค้างเกิน 180 วิ
 * พอแยกเป็นคิวรีเล็ก ๆ แล้วรวมใน PHP เหลือ ~2 วินาที
 *
 * คืน [section => [pttype => [cases_all, amount_all, cases_claim, amount_claim,
 *                             cases_debt, amount_debt]]]
 */
function hx_collect(string $d1, string $d2, array $fileSent = []): array
{
    $claimVn = hx_claim_vns();
    $debtVn  = hx_debt_vns($d1, $d2);
    $amt     = hx_amount_expr('o');
    $dateCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
    $pdo     = hx();

    // ---------- OPD ----------
    $st = $pdo->prepare("SELECT o.vn, $amt AS amt FROM opitemrece o
                         WHERE o.vstdate BETWEEN ? AND ? AND (o.an IS NULL OR o.an = '')
                         GROUP BY o.vn");
    $st->execute([$d1, $d2]);
    $moneyOpd = $st->fetchAll(PDO::FETCH_KEY_PAIR);

    $excl     = ct_setting('opd_exclude_admitted') === '1';
    $joinIpt  = $excl ? "LEFT JOIN ipt i ON i.vn = v.vn" : "";
    $whereIpt = $excl ? "AND i.an IS NULL" : "";
    /**
     * ***1 visit มีได้หลายสิทธิ ต้องบอกให้ชัดว่าจะเอาอันไหน***
     * (mazza 2 พ.ย. 2569 ทักจากไฟล์กระทบยอดว่า "คนไข้ชำระเงินเองไม่ควรเอามารวม")
     *
     * visit_pttype เก็บได้หลายแถวต่อ vn เช่น คนไข้มาคลินิกพิเศษ/นอกเวลา จะมีทั้ง
     * "10 ชำระเงินเอง" และ "90 บัตรทอง นอกเขต" อยู่ในวิสิตเดียวกัน
     * hx_roll หยิบ ***แถวแรกที่ฐานคืนมา*** ซึ่งเดิมไม่มี ORDER BY เลย
     * -> ลำดับที่ PostgreSQL คืนไม่มีการการันตี ตัวเลขเปลี่ยนเองได้ระหว่างรอบ sync
     * -> และถ้าดันได้แถว "ชำระเงินเอง" ซึ่งไม่ใช่กองทุน วิสิตนั้นหลุดจากตัวหาร "ทุกกอง"
     *
     * ***วัดไว้ ส.ค. 69*** UC หาย 216 visit (303,461 บาท) ทั้งที่จองเคลมครบ 76/76
     * ส่งไปแล้วครบ และ สปสช. จ่ายมาแล้ว 54,900 บาท · ปกส. 31 · ขรก. 9 · อปท. 3
     * เป็นต้นเหตุให้ "จอนับว่าส่งแล้วแต่ไม่อยู่ในตัวหาร" 89 ราย (ส่วนต่าง 1,356 vs 1,395)
     *
     * กติกาใหม่: ***สิทธิที่แมปเป็นกองได้มาก่อน*** จากนั้น request_funds='Y' ก่อน
     * แล้วปิดท้ายด้วย pttype เพื่อให้ผลคงที่ทุกครั้ง (ห้ามปล่อยให้ลำดับลอย)
     *
     * เงินไม่เปลี่ยน - hx_amount_expr นับเฉพาะ paidst='02' (ลูกหนี้สิทธิ)
     * ส่วนที่คนไข้จ่ายสดไม่เคยถูกนับตั้งแต่ต้น
     *
     * ฝั่ง IPD เจอปัญหาเดียวกันเป๊ะ แก้ที่ hx_ipt_pttype_sql() (ipt_pttype หลายแถวต่อ an)
     */
    $fundPt = array_keys(hx_pttype_fund_map()['OPD']);
    $ptIn   = $fundPt ? implode(',', array_map([$pdo, 'quote'], $fundPt)) : "''";
    $st = $pdo->prepare("SELECT v.vn, TRIM(COALESCE(vp.pttype, '')) AS pttype
                         FROM ovst v
                         LEFT JOIN visit_pttype vp ON vp.vn = v.vn
                         $joinIpt
                         WHERE v.vstdate BETWEEN ? AND ? $whereIpt
                         ORDER BY v.vn,
                           (CASE WHEN TRIM(COALESCE(vp.pttype,'')) IN ($ptIn) THEN 0 ELSE 1 END),
                           (CASE WHEN TRIM(COALESCE(vp.request_funds,'')) = 'Y' THEN 0 ELSE 1 END),
                           TRIM(COALESCE(vp.pttype,''))");
    $st->execute([$d1, $d2]);
    /* ***ตัด พรบ./ประกันชีวิต ออกก่อนนับ*** ไม่ให้เข้าทั้งตัวหารและก้อนไม่ต้องเบิก */
    $opd = hx_roll(hx_drop_thirdparty($st->fetchAll(), 'vn', $d1, $d2, 'OPD', $fileSent),
                   'vn', $moneyOpd, $claimVn, $debtVn,
                   hx_reqfund_ids($d1, $d2, 'OPD'), hx_uc2_ids($d1, $d2),
                   hx_noclaim_ids($d1, $d2, 'OPD', $fileSent));

    // ---------- IPD ----------
    $st = $pdo->prepare("SELECT o.an, $amt AS amt FROM opitemrece o
                         WHERE o.an IN (SELECT an FROM ipt WHERE $dateCol BETWEEN ? AND ?)
                         GROUP BY o.an");
    $st->execute([$d1, $d2]);
    $moneyIpd = $st->fetchAll(PDO::FETCH_KEY_PAIR);

    $st = $pdo->prepare(hx_ipt_pttype_sql($dateCol));
    $st->execute([$d1, $d2]);
    /**
     * ฝั่งผู้ป่วยในใช้ชุด an ทั้งคู่
     *   - "เป็นลูกหนี้" ผูกด้วย an (ดูเหตุผลที่ hx_debt_ans)
     *   - "มีการจองเคลม" ไม่มีสำหรับผู้ป่วยใน (fdh_claim_status เป็นการจองราย visit ของ OPD)
     *     เคสในเป็นการส่ง DRG/eClaim ตอนจำหน่าย ไม่ต้องจองล่วงหน้า
     *     จึงใช้นิยามเดียวกับลูกหนี้ = admission ที่มีรายการให้สิทธิจ่าย
     */
    $debtAn = hx_debt_ans($d1, $d2);
    $ipd = hx_roll(hx_drop_thirdparty($st->fetchAll(), 'an', $d1, $d2, 'IPD', $fileSent),
                   'an', $moneyIpd, $debtAn, $debtAn,
                   hx_reqfund_ids($d1, $d2, 'IPD'), [],
                   hx_noclaim_ids($d1, $d2, 'IPD', $fileSent));

    return ['OPD' => $opd, 'IPD' => $ipd];
}

/**
 * รวมแถวระดับ visit/admission -> ต่อสิทธิ
 * $idKey = 'vn' (OPD) หรือ 'an' (IPD) ; ตัดรายการซ้ำเพราะ visit_pttype มี vn ซ้ำอยู่บ้าง
 *
 * ***"แถวแรกชนะ" จึงสำคัญมาก*** คนเรียกต้อง ORDER BY มาให้เรียบร้อยว่าสิทธิไหนควรชนะ
 * ดูเหตุผลเต็มที่คิวรี OPD ใน hx_collect - ห้ามถอด ORDER BY นั้นออก
 */
function hx_roll(array $rows, string $idKey, array $money, array $claimVn, array $debtVn, array $rfIds = [], array $uc2Ids = [], array $ncIds = []): array
{
    $out = [];
    $seen = [];
    foreach ($rows as $r) {
        $id = (string)$r[$idKey];
        if (isset($seen[$id])) continue;
        $seen[$id] = true;

        $pt = (string)$r['pttype'];
        if (!isset($out[$pt])) {
            // ชุด _rf = ตัดเฉพาะที่ปฏิเสธการเบิกชัดเจน (request_funds='N') ใช้กับ UC / อปท.
            $out[$pt] = ['cases_all' => 0, 'amount_all' => 0.0,
                         'cases_claim' => 0, 'amount_claim' => 0.0,
                         'cases_debt' => 0, 'amount_debt' => 0.0,
                         'cases_all_rf' => 0, 'amount_all_rf' => 0.0,
                         'cases_claim_rf' => 0, 'amount_claim_rf' => 0.0,
                         'cases_debt_rf' => 0, 'amount_debt_rf' => 0.0,
                         'cases_uc2' => 0, 'amount_uc2' => 0.0,
                         'cases_nc' => 0, 'amount_nc' => 0.0];
        }
        $a  = (float)($money[$id] ?? 0);
        // OPD เทียบด้วย vn / IPD เทียบด้วย an - ชุดที่ส่งเข้ามาถูกทำมาให้ตรงคีย์แล้ว
        $key = $idKey === 'an' ? $id : (string)$r['vn'];

        /* ไม่ต้องเบิก -> นับแยกไว้แล้วข้ามไปเลย ทุกตัวนับข้างล่างจะได้ไม่รวมมันด้วย */
        if (isset($ncIds[$key])) {
            $out[$pt]['cases_nc']++; $out[$pt]['amount_nc'] += $a;
            continue;
        }

        $out[$pt]['cases_all']++;
        $out[$pt]['amount_all'] += $a;
        if (isset($claimVn[$key])) { $out[$pt]['cases_claim']++; $out[$pt]['amount_claim'] += $a; }
        if (isset($debtVn[$key]))  { $out[$pt]['cases_debt']++;  $out[$pt]['amount_debt']  += $a; }
        if (isset($rfIds[$key])) {
            $out[$pt]['cases_all_rf']++; $out[$pt]['amount_all_rf'] += $a;
            if (isset($claimVn[$key])) { $out[$pt]['cases_claim_rf']++; $out[$pt]['amount_claim_rf'] += $a; }
            if (isset($debtVn[$key]))  { $out[$pt]['cases_debt_rf']++;  $out[$pt]['amount_debt_rf']  += $a; }
            // UC 2 นับเฉพาะที่อยู่ในฐานเดียวกับที่ uc_opd ใช้ (claim) จะได้ลบกันได้ตรง
            if (isset($uc2Ids[$key]) && isset($claimVn[$key])) {
                $out[$pt]['cases_uc2']++; $out[$pt]['amount_uc2'] += $a;
            }
        }
    }
    return $out;
}

/**
 * ยอดชำระเงินของเดือน (2 บรรทัดล่างของรายงาน)
 *
 * ยอดรับชำระเงิน  = ใบเสร็จใน rcpt_print (status OK) ที่ออกในเดือนนั้น
 *                   basis 'receipt_total' = ยอดหน้าใบเสร็จทุกวิธีจ่าย (เงินสด+เครดิต+QR)
 *                   basis 'patient_paid'  = เฉพาะส่วนที่คนไข้จ่ายเอง (paidst='01')
 * ยอดค้างชำระ     = ค่าใช้จ่ายส่วนที่คนไข้จ่ายเอง (paidst='01') ของเคสที่ยังไม่มีใบเสร็จ
 *                   OPD ผูกด้วย vn (ตาม vstdate) / IPD ผูกด้วย an (ตามวันจำหน่าย - ยังนอนอยู่ไม่นับ)
 *                   IPD รวมค่าใช้จ่ายทั้ง admission เหมือนช่องยอดเงินใน HOSxP
 */
function hx_payment(string $d1, string $d2): array
{
    $pdo     = hx();
    $dateCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
    $basis   = ct_setting('cash_basis');

    $RC = "SELECT DISTINCT vn FROM rcpt_print
           WHERE TRIM(status) = 'OK' AND vn IS NOT NULL AND TRIM(vn) <> ''";

    // ---------- รับชำระแล้ว ----------
    if ($basis === 'patient_paid') {
        $sql = "SELECT COALESCE(SUM(d.rcptamt), 0)
                FROM rcpt_print_detail d
                JOIN rcpt_print p ON p.finance_number = d.finance_number
                WHERE p.bill_date_time::date BETWEEN ? AND ?
                  AND TRIM(p.status) = 'OK' AND TRIM(d.paidst) = '01'";
    } else {
        $sql = "SELECT COALESCE(SUM(p.total_amount), 0)
                FROM rcpt_print p
                WHERE p.bill_date_time::date BETWEEN ? AND ? AND TRIM(p.status) = 'OK'";
    }
    $st = $pdo->prepare($sql);
    $st->execute([$d1, $d2]);
    $received = (float)$st->fetchColumn();

    // แยกตามวิธีจ่าย (ไว้โชว์ ไม่ได้เอาไปคิด)
    $st = $pdo->prepare("SELECT COALESCE(m.finance_pay_type_name, '(ไม่ระบุ)') nm,
                                COUNT(*) n, COALESCE(SUM(p.total_amount), 0) t
                         FROM rcpt_print p
                         LEFT JOIN finance_pay_type m ON m.finance_pay_type_id = p.finance_pay_type_id
                         WHERE p.bill_date_time::date BETWEEN ? AND ? AND TRIM(p.status) = 'OK'
                         GROUP BY 1 ORDER BY 3 DESC");
    $st->execute([$d1, $d2]);
    $by = [];
    foreach ($st->fetchAll() as $r) {
        $by[] = ['name' => hx_text($r['nm']), 'bills' => (int)$r['n'], 'amount' => (float)$r['t']];
    }

    // ---------- ค้างชำระ : OPD ----------
    $st = $pdo->prepare("
        WITH rc AS ($RC)
        SELECT COALESCE(SUM(o.sum_price), 0) t, COUNT(DISTINCT o.vn) c
        FROM opitemrece o LEFT JOIN rc ON rc.vn = o.vn
        WHERE o.vstdate BETWEEN ? AND ? AND TRIM(o.paidst) = '01'
          AND o.vn IS NOT NULL AND TRIM(o.vn) <> ''
          AND (o.an IS NULL OR TRIM(o.an) = '')
          AND rc.vn IS NULL");
    $st->execute([$d1, $d2]);
    $opd = $st->fetch();

    // ---------- ค้างชำระ : IPD (เฉพาะที่จำหน่ายแล้วในเดือนนั้น) ----------
    $st = $pdo->prepare("
        WITH dch AS (SELECT an, vn FROM ipt WHERE $dateCol BETWEEN ? AND ?),
             rc  AS ($RC)
        SELECT COALESCE(SUM(o.sum_price), 0) t, COUNT(DISTINCT o.an) c
        FROM opitemrece o
        JOIN dch ON dch.an = o.an
        LEFT JOIN rc ON rc.vn = dch.vn
        WHERE TRIM(o.paidst) = '01' AND rc.vn IS NULL");
    $st->execute([$d1, $d2]);
    $ipd = $st->fetch();

    return [
        'received'     => $received,
        'basis'        => $basis,
        'by_pay_type'  => $by,
        'pending_opd'  => (float)$opd['t'], 'pending_opd_n' => (int)$opd['c'],
        'pending_ipd'  => (float)$ipd['t'], 'pending_ipd_n' => (int)$ipd['c'],
        'pending'      => (float)$opd['t'] + (float)$ipd['t'],
    ];
}

/**
 * สถานะการส่งเบิก ประกันสังคม OPD (SSOP) - รวม 2 ช่องทาง
 *
 *   ovst_sss_billtran_list_ma = staging ของแอป ssop_export
 *        คอลัมน์ vn ของตารางนี้ ***ไม่ใช่ vn จริง*** เป็น "vn_id" เช่น 690915234121_149459
 *        ต้องตัดด้วย split_part(vn,'_',1) ก่อนถึงจะเอาไปผูกกับ ovst ได้
 *   ovst_sss_billtran         = จอ สปส. ของ HOSxP เอง (vn จริง) มี process_ok เหมือนกัน
 *        23 ก.ย. 2569 เพิ่งรู้ว่าไม่เคยอ่านช่องนี้เลย ทั้งที่การเงินส่งจากจอนี้ด้วย
 *
 * เอามารวมแล้วเลือกใบล่าสุดต่อ vn - ใบที่มีผลตอบกลับมาก่อน
 *
 *   process_ok = 'Y'                -> ผ่าน (A)
 *              = 'S'                -> ส่งแล้ว รอตอบกลับ
 *              = 'N' (+ error_code) -> ไม่ผ่าน / ติด C
 *              = ว่าง               -> ยังไม่ได้ส่ง
 *   ยอดเงินใช้ claimamt (ยอดเรียกเก็บ) ทุกสถานะ - sss_amount จะมีค่าเฉพาะที่ตอบกลับแล้ว
 */
function hx_ssop_status(string $d1, string $d2): array
{
    $excl = ct_setting('opd_exclude_admitted') === '1'
          ? "AND NOT EXISTS (SELECT 1 FROM ipt t WHERE t.vn = o.vn)" : "";
    /* CA เบิกคนละช่องทาง ต้องตัดให้ตรงกับทุกจุด ไม่งั้น "ติด C สะสม" จะรวม CA
       แล้วช่อง "แก้แล้วผ่าน" (สะสม - ค้าง) จะพองเกินจริง ดู hx_sss_ca_exclude */
    $excl .= " AND NOT EXISTS (SELECT 1 FROM clinicmember cm
                 JOIN clinic cl ON cl.clinic = cm.clinic AND cl.hosxp_clinic_type_id = 7
                 WHERE cm.hn = o.hn)";
    $sql = "
      WITH all_sent AS (
        SELECT split_part(l.vn,'_',1)               AS vn,
               TRIM(COALESCE(l.process_ok,''))      AS process_ok,
               COALESCE(l.claimamt,0)               AS claimamt,
               COALESCE(l.reply_datetime, l.update_datetime) AS ts
        FROM ovst_sss_billtran_list_ma l
        WHERE l.dttran::date BETWEEN ? AND ?
        UNION ALL
        SELECT b.vn,
               TRIM(COALESCE(b.process_ok,'')),
               COALESCE(b.claimamt,0),
               COALESCE(b.reply_datetime, b.update_datetime)
        FROM ovst_sss_billtran b
        WHERE b.dttran::date BETWEEN ? AND ?
      ),
      last_sent AS (
        SELECT DISTINCT ON (a.vn) a.vn, a.process_ok, a.claimamt
        FROM all_sent a
        WHERE EXISTS (
              SELECT 1 FROM ovst o
              JOIN pttype p ON TRIM(p.pttype) = TRIM(o.pttype)
              WHERE o.vn = a.vn
                AND TRIM(COALESCE(p.hipdata_code,'')) = 'SSS'
                AND COALESCE(o.an,'') = ''
                AND COALESCE(TRIM(p.sent_opd),'') <> ''
                AND o.vstdate BETWEEN ? AND ?
                $excl
          )
        ORDER BY a.vn, (a.process_ok <> '') DESC, a.ts DESC NULLS LAST
      )
      SELECT
        COUNT(*) FILTER (WHERE TRIM(COALESCE(process_ok,'')) = 'Y')                    AS cases_pass,
        COALESCE(SUM(claimamt) FILTER (WHERE TRIM(COALESCE(process_ok,'')) = 'Y'),0)   AS amount_pass,
        COUNT(*) FILTER (WHERE TRIM(COALESCE(process_ok,'')) = 'S')                    AS cases_check,
        COALESCE(SUM(claimamt) FILTER (WHERE TRIM(COALESCE(process_ok,'')) = 'S'),0)   AS amount_check,
        COUNT(*) FILTER (WHERE TRIM(COALESCE(process_ok,'')) = 'N')                    AS cases_c,
        COALESCE(SUM(claimamt) FILTER (WHERE TRIM(COALESCE(process_ok,'')) = 'N'),0)   AS amount_c,
        COUNT(*) FILTER (WHERE TRIM(COALESCE(process_ok,'')) NOT IN ('Y','S','N'))     AS cases_wait,
        COALESCE(SUM(claimamt) FILTER (WHERE TRIM(COALESCE(process_ok,'')) NOT IN ('Y','S','N')),0) AS amount_wait,
        COUNT(*) FILTER (WHERE TRIM(COALESCE(process_ok,'')) IN ('Y','S','N'))         AS cases_sent,
        COALESCE(SUM(claimamt) FILTER (WHERE TRIM(COALESCE(process_ok,'')) IN ('Y','S','N')),0) AS amount_sent,
        COUNT(*) AS cases_all
      FROM last_sent";
    $st = hx()->prepare($sql);
    $st->execute([$d1, $d2, $d1, $d2, $d1, $d2]);
    $r = $st->fetch();
    if (!$r) return [];
    foreach ($r as $k => $v) $r[$k] = strpos($k, 'cases') === 0 ? (int)$v : (float)$v;
    return $r;
}

/**
 * สถานะการส่งเบิก ข้าราชการ OPD (CSOP)
 *
 * แบ่งหน้าที่ตารางให้ชัด - แต่ละช่องสืบกลับไปที่แถวจริงได้
 *   ovst_sks_sent_ma       = ประวัติการส่ง สะสมเรื่อย ๆ ไม่โดนล้าง
 *                            มี sent_at / zip_name / sent_staff -> รู้ว่าไปกับไฟล์ไหน วันไหน ใครส่ง
 *                            มี process_ok / error_code / reply_datetime -> รู้ผลตอบกลับด้วย
 *                            ใช้เป็นที่มาของ ส่งเบิก / ผ่าน / ไม่ผ่าน / ส่งแล้วรอตรวจสอบ
 *   ovst_sks_billtran      = จอ สกส. ของ HOSxP เอง (อีกช่องทางที่การเงินใช้ส่ง)
 *                            โครงเหมือนกัน มี process_ok / sks_accept_no / reply_datetime
 *                            ***ต้องเอามารวมกับ sent_ma ไม่ใช่เลือกอันใดอันหนึ่ง***
 *                            23 ก.ย. 2569 ช่องนี้มีใบที่แอปไม่มี 3,174 ใบใน ส.ค. เดิมหายทั้งหมด
 *                            process_ok = 'C' มีเฉพาะตารางนี้ (ติด C) -> นับรวมกับ 'N' = ไม่ผ่าน
 *   ovst_sks_billtran_list_ma = คิวงานปัจจุบัน แอป csop_export สร้างใหม่ทุกรอบ ETL ประวัติหาย
 *                            ใช้แค่ช่องเดียว: ใบที่เตรียมไว้แล้วแต่ยังไม่ได้ส่ง (รอส่ง)
 *
 * เดิมนับ "ส่งเบิก" จาก list_ma ทำให้ใบที่ส่งไปแล้วแต่ถูกล้างออกจากคิวหายไปจากยอด
 * (24 ส.ค. 2569 หายไป 614 vn / 855,525.32 บาท)
 *
 * หนึ่ง vn ส่งซ้ำได้หลายครั้ง -> เอาสถานะจากการส่งครั้งล่าสุดของ vn นั้น
 *   process_ok = 'Y'  -> ผ่าน (sks_amount = ยอดที่ สกส. รับจริง)
 *              = 'N'  -> ไม่ผ่าน / ติด C (ดูรหัสได้ที่ error_code + ovst_sks_reply_item_ma)
 *              = ว่าง -> ส่งแล้วรอตรวจสอบ (reply_datetime ยังว่าง)
 */
function hx_csop_status(string $d1, string $d2): array
{
    // ต้องกรองด้วยกฎเดียวกับ "เคสทั้งหมด" ของ ocs ไม่งั้น % เกิน 100
    // (23 ก.ย. 2569 ข้าราชการ OPD ส่งเบิก 9,093 / เคสทั้งหมด 8,748 = 104%)
    $rule = hx_rule_cond('ocs', 'o', $d1, $d2);
    $excl = ct_setting('opd_exclude_admitted') === '1'
          ? "AND NOT EXISTS (SELECT 1 FROM ipt t WHERE t.vn = o.vn)" : "";
    $sql = "
      WITH all_sent AS (
        -- ช่องทางที่ 1: แอป csop_export (ประวัติการส่งของเราเอง)
        SELECT s.vn,
               TRIM(COALESCE(s.process_ok,''))                                  AS po,
               COALESCE(s.claimamt,0)                                           AS claimamt,
               COALESCE(s.sks_amount,0)                                         AS sks_amount,
               COALESCE(s.sent_at, s.reply_datetime, s.update_datetime)         AS ts
        FROM ovst_sks_sent_ma s
        WHERE s.dttran::date BETWEEN ? AND ?
        UNION ALL
        -- ช่องทางที่ 2: ส่งจากจอ สกส. ของ HOSxP เอง
        SELECT b.vn,
               TRIM(COALESCE(b.process_ok,'')),
               COALESCE(b.claimamt,0),
               COALESCE(b.sks_amount,0),
               COALESCE(b.reply_datetime, b.update_datetime)
        FROM ovst_sks_billtran b
        WHERE b.dttran::date BETWEEN ? AND ?
      ),
      last_sent AS (
        SELECT DISTINCT ON (a.vn)
               a.vn, a.po, a.claimamt, a.sks_amount
        FROM all_sent a
        WHERE EXISTS (
              SELECT 1 FROM ovst o
              JOIN pttype p ON TRIM(p.pttype) = TRIM(o.pttype)
              WHERE o.vn = a.vn
                AND TRIM(COALESCE(p.hipdata_code,'')) = 'OFC'
                AND COALESCE(o.an,'') = ''
                AND COALESCE(TRIM(p.sent_opd),'') <> ''
                AND o.vstdate BETWEEN ? AND ?
                $excl $rule
          )
        -- ใบเดียวกันส่งซ้ำได้ -> เอาใบที่มีผลตอบกลับก่อน ถ้าเท่ากันเอาครั้งล่าสุด
        ORDER BY a.vn, (a.po <> '') DESC, a.ts DESC NULLS LAST
      ),
      queue AS (
        SELECT COALESCE(b.claimamt,0) AS claimamt
        FROM ovst_sks_billtran_list_ma b
        WHERE b.dttran::date BETWEEN ? AND ?
          AND NOT EXISTS (SELECT 1 FROM ovst_sks_sent_ma s WHERE s.invno::text = b.invno::text)
      )
      SELECT
        COUNT(*) FILTER (WHERE po='Y')                        AS cases_pass,
        COALESCE(SUM(claimamt)   FILTER (WHERE po='Y'),0)     AS amount_pass,
        COALESCE(SUM(sks_amount) FILTER (WHERE po='Y'),0)     AS amount_paid,
        COUNT(*) FILTER (WHERE po IN ('N','C'))                     AS cases_c,
        COALESCE(SUM(claimamt)   FILTER (WHERE po IN ('N','C')),0)  AS amount_c,
        COUNT(*) FILTER (WHERE po NOT IN ('Y','N','C'))             AS cases_check,
        COALESCE(SUM(claimamt) FILTER (WHERE po NOT IN ('Y','N','C')),0) AS amount_check,
        COUNT(*)                                              AS cases_sent,
        COALESCE(SUM(claimamt),0)                             AS amount_sent,
        (SELECT COUNT(*) FROM queue)                          AS cases_wait,
        (SELECT COALESCE(SUM(claimamt),0) FROM queue)         AS amount_wait,
        COUNT(*)                                              AS cases_all
      FROM last_sent";
    $st = hx()->prepare($sql);
    $st->execute([$d1, $d2, $d1, $d2, $d1, $d2, $d1, $d2]);
    $r = $st->fetch();
    if (!$r) return [];
    foreach ($r as $k => $v) $r[$k] = strpos($k, 'cases') === 0 ? (int)$v : (float)$v;
    return $r;
}

/**
 * สถานะการส่งเบิก UC OPD (FDH / e-Claim)
 *
 * ovst_eclaim มี 2 ขาแยกกัน อย่าเอามาปนกัน
 *   moph_finance_upload_status / _datetime -> ขา FDH (Financial Data Hub กระทรวง)
 *   upload_status_code / _datetime         -> ขา e-Claim สปสช.
 * นับ "ส่งเบิก" เฉพาะที่ปลายทางตอบรับจริง (status 200) และมี datetime กำกับ
 * แถวที่แอปเตรียมไว้เฉย ๆ (ยังไม่ยิง) ไม่นับเป็นส่งเบิก -> ตกไปอยู่ "รอส่ง" ตามจริง
 *
 * ผลตรวจสอบจาก สปสช. ยังไม่มีที่ไหนเก็บ (fdh_settle_at / fdh_stm_period ยังว่างทั้งตาราง)
 * ทุกเคสที่ส่งไปแล้วจึงเป็น "ส่งแล้วรอตรวจสอบ" - ยังไม่มีเคสไหนบอกได้ว่าผ่านหรือไม่ผ่าน
 * วันไหน ovst_eclaim_sent_ma เริ่มมีข้อมูล (โครงเหมือน ovst_sks_sent_ma มี process_ok/error_code)
 * ให้ใช้ตารางนั้นแทน - โค้ดข้างล่างสลับให้เองเมื่อเจอแถวในช่วงวันที่นั้น
 *
 * ยอดเงินใช้ fdh_claim_status.fdh_act_amt (ยอดที่จองเคลมไว้) ตรวจแล้วตรงกับยอดลูกหนี้ paidst='02'
 */
/** ตารางนี้มีในฐานนี้ไหม - ถามครั้งเดียวแล้วจำไว้ ไม่ต้องถามซ้ำทุกคิวรี */
function hx_table_exists(string $t): bool
{
    static $memo = [];
    if (isset($memo[$t])) return $memo[$t];
    try {
        $st = hx()->prepare("SELECT to_regclass(?) IS NOT NULL AS ok");
        $st->execute(['public.' . $t]);
        $r = $st->fetch();
        return $memo[$t] = (bool)($r['ok'] ?? false);
    } catch (Throwable $e) { return $memo[$t] = false; }
}

/**
 * ***ผลตอบกลับ REP ของ สปสช. รายเคส***
 * (mazza 2 พ.ย. 2569 "จะนำเข้า REP ใหม่ จะต้องทำให้ติดตามเป็นรายคนได้แบบข้าราชการ ประกันสังคม")
 *
 * HOSxP มีเมนูนำเข้าไฟล์ REP อยู่แล้ว ลงสองตาราง
 *   rep_eclaim        หัวไฟล์ 1 แถว = 1 รอบ REP (rep_no / pass / notpass / ยอดชดเชย)
 *   rep_eclaim_detail รายเคส มี vn hn pid ชื่อ วันบริการ error_code ยอดที่ สปสช. จ่าย
 *
 * ***การแปล error_code*** (ตรวจกับหัวไฟล์แล้วตรง rep_eclaim_pass = จำนวนแถวที่เป็น '-')
 *   '-'    ผ่าน
 *   'DENY' ปลายทางปฏิเสธ - ยังมียอดจ่ายบางส่วนได้ แต่หัวไฟล์นับเป็น notpass -> ถือว่าไม่ผ่าน
 *   ตัวเลข ไม่ผ่าน มีคำอธิบายไทยใน fdh_error_code
 *
 * ***1 vn ส่งซ้ำ/อุทธรณ์ได้*** 2 พ.ย. 2569 วัดได้ 11,286 แถว / 11,268 vn
 * เช่น vn 690810002433 REP รอบ 690800216 ตอบ DENY รอบ 690800225 ตอบผ่าน
 * จึงต้องเอา ***ไฟล์ REP ใบล่าสุด*** เป็นคำตอบ ไม่ใช่ใบแรกหรือรวมกัน
 *
 * ***REP คือหลักฐานว่าส่งไปแล้ว*** เคสที่มี REP แต่ไม่เจอร่องรอยในตารางส่งฝั่งเรา
 * ต้องนับเป็น "ส่งแล้ว" ด้วย ไม่งั้นไปโผล่ช่อง "ไม่ประสงค์เบิก" ทั้งที่ปลายทางตอบกลับมาแล้ว
 *
 * เป็น CTE เปล่า ๆ ถ้ายังไม่เคยนำเข้า REP (ตารางไม่มี) -> คืนค่าว่าง แล้วให้คนเรียกข้ามไป
 */
function hx_rep_cte(): string
{
    if (!hx_table_exists('rep_eclaim_detail')) return '';
    return "
      rep AS (
        SELECT DISTINCT ON (d.vn) d.vn,
               CASE WHEN TRIM(COALESCE(d.error_code,'')) = '-' THEN 'Y'
                    WHEN TRIM(COALESCE(d.error_code,'')) = ''  THEN ''
                    ELSE 'N' END AS st
        FROM rep_eclaim_detail d
        WHERE COALESCE(TRIM(d.vn),'') <> ''
        ORDER BY d.vn, d.rep_eclaim_detail_rep_no DESC, d.rep_eclaim_detail_id DESC
      )";
}

function hx_uc_status(string $d1, string $d2): array
{
    $pdo = hx();

    {
        // fdh_claim_status ไม่มี index บน vn -> ห้ามใช้ subquery ต่อแถว (4,074 แถว = 43 วินาที)
        // รวบยอดต่อ vn ทีเดียวก่อนแล้วค่อย join
        //
        // การส่งเบิก FDH จริงอยู่ 2 ที่ ต้องรวมกัน (ซ้อนกันแค่ไม่กี่ vn)
        //   fdh_fee_schedule       -> ตัวหลัก มี req/resp ต่อเคส + ผลตอบกลับ
        //        fdh_fee_schedule_status  Y = ปลายทางรับแล้ว / N = ไม่ผ่าน
        //        fdh_status (HTTP)        200 = สำเร็จ · DUPLICATE = เคยส่งแล้ว (ก็คือเข้าระบบแล้ว)
        //                                 400 = ข้อมูลไม่ผ่าน validation · 502 = ปลายทางล่ม
        //   ovst_eclaim.moph_finance_upload_status = 200 -> ขา FDH ที่ยิงจากอีกจอ
        //   ovst_eclaim_sent_ma -> ประวัติการส่งของแอป fdh_claim (เมนู eClaim 16 แฟ้ม)
        //        ตารางนี้เก็บทุกสิทธิที่ส่งทางช่องนี้ (LGO/SRT/UCS/...) ไม่ใช่ของ UC อย่างเดียว
        //        ***ห้ามใช้แทนที่แหล่งอื่น*** ต้องเอามารวมแล้วกรองด้วย hipdata_code เสมอ
        //        (26 ส.ค. 2569 เคยเขียนให้สลับไปใช้ตัวนี้ทั้งดุ้นตอนมีข้อมูล
        //         พอแอปเริ่มส่ง LGO จริง UC เลยร่วงจาก 919 เหลือ 103 - อย่าทำอีก)
        // 1 vn ส่งซ้ำได้ -> เอาผลของการส่งครั้งล่าสุด
        $sql  = "
          WITH send AS (
            SELECT DISTINCT ON (f.vn) f.vn, TRIM(COALESCE(f.fdh_fee_schedule_status,'')) AS st
            FROM fdh_fee_schedule f
            ORDER BY f.vn, f.fdh_fee_schedule_req_date DESC
          ),
          ec AS (
            SELECT e.vn, (e.moph_finance_upload_status = 200) AS moph_sent
            FROM ovst_eclaim e
          ),
          ecs AS (
            SELECT DISTINCT ON (s.vn) s.vn, TRIM(COALESCE(s.process_ok,'')) AS st
            FROM ovst_eclaim_sent_ma s
            ORDER BY s.vn, s.sent_at DESC NULLS LAST
          ),
          -- รอบส่งแยกกอง (fund=UCCA) จากเมนูไฟล์ FDH แยกกอง ของแอป fdh_claim
          -- มีแค่รายชื่อ vn ที่ส่งไปแล้ว ไม่มีผลตอบกลับ -> ตกไปช่องส่งแล้วรอตรวจสอบ
          fb AS (
            SELECT DISTINCT i.vn FROM ovst_fund_batch_item_ma i
          ),
          fdh AS (
            SELECT f.vn, SUM(COALESCE(f.fdh_act_amt,0)) AS amt
            FROM fdh_claim_status f
            GROUP BY f.vn
          ),
          -- ตั้งต้นจากรายการที่แตะระบบ FDH แล้วเท่านั้น (ไม่กี่พัน vn)
          -- แล้วค่อย join ovst ด้วย vn (เป็น PK) - เร็วกว่ากวาด visit ทั้งเดือนมาก
          keys AS (
            SELECT vn FROM send
            UNION
            SELECT vn FROM ec
            UNION
            SELECT vn FROM ecs
            UNION
            SELECT vn FROM fb
          ),
          q AS (
            SELECT o.vn,
                   (send.vn IS NOT NULL OR COALESCE(ec.moph_sent,false)
                    OR ecs.vn IS NOT NULL OR fb.vn IS NOT NULL) AS sent,
                   COALESCE(NULLIF(send.st,''), NULLIF(ecs.st,''), '') AS st,
                   -- ยอดขอเบิกจากการจองเคลม ถ้าไม่มี (เคสที่มีแต่รอบส่งแยกกอง) ใช้ยอดลูกหนี้สิทธิแทน
                   COALESCE(NULLIF(fdh.amt,0),
                            (SELECT SUM(CASE WHEN r.paidst='02' THEN r.sum_price ELSE 0 END)
                               FROM opitemrece r WHERE r.vn = o.vn), 0) AS amt
            FROM keys k
            JOIN ovst o     ON o.vn = k.vn
            JOIN pttype p   ON TRIM(p.pttype) = TRIM(o.pttype)
            LEFT JOIN send  ON send.vn = k.vn
            LEFT JOIN ec    ON ec.vn   = k.vn
            LEFT JOIN ecs   ON ecs.vn  = k.vn
            LEFT JOIN fb    ON fb.vn   = k.vn
            LEFT JOIN fdh   ON fdh.vn  = k.vn
            WHERE TRIM(COALESCE(p.hipdata_code,'')) = 'UCS'
              AND COALESCE(TRIM(p.sent_opd),'') <> ''
              AND COALESCE(o.an,'') = ''
              AND o.vstdate BETWEEN ? AND ?
              " . hx_rule_cond('uc', 'o', $d1, $d2) . "
          )
          SELECT
            COUNT(*) FILTER (WHERE sent AND st = 'Y')                        AS cases_pass,
            COALESCE(SUM(amt) FILTER (WHERE sent AND st = 'Y'),0)            AS amount_pass,
            0                                                                AS amount_paid,
            COUNT(*) FILTER (WHERE sent AND st = 'N')                        AS cases_c,
            COALESCE(SUM(amt) FILTER (WHERE sent AND st = 'N'),0)            AS amount_c,
            COUNT(*) FILTER (WHERE sent AND st NOT IN ('Y','N'))             AS cases_check,
            COALESCE(SUM(amt) FILTER (WHERE sent AND st NOT IN ('Y','N')),0) AS amount_check,
            COUNT(*) FILTER (WHERE sent)                                     AS cases_sent,
            COALESCE(SUM(amt) FILTER (WHERE sent),0)                         AS amount_sent,
            COUNT(*) FILTER (WHERE NOT sent)                                 AS cases_wait,
            COALESCE(SUM(amt) FILTER (WHERE NOT sent),0)                     AS amount_wait,
            COUNT(*)                                                         AS cases_all
          FROM q";
        $st = $pdo->prepare($sql);
        $st->execute([$d1, $d2]);
    }

    $r = $st->fetch();
    if (!$r) return [];
    foreach ($r as $k => $v) $r[$k] = strpos($k, 'cases') === 0 ? (int)$v : (float)$v;
    return hx_uc_rep_apply($r, $d1, $d2);
}

/**
 * เอาผลตอบกลับ REP มาทับช่อง ผ่าน / ไม่ผ่าน / รอตอบ ของ UC OPD
 *
 * ***ทำไมแยกคิวรี ไม่ยัดเข้าก้อนใหญ่*** 2 พ.ย. 2569 ลองใส่ CTE rep เข้าไปใน hx_uc_status
 * แล้ว LEFT JOIN ด้วย vn ผลคือ planner พลิกแผนทั้งก้อน (EXPLAIN cost 457 ล้าน
 * ประเมินขา fdh ไว้ 382 ล้านแถว) รันเกิน 110 วินาทีจนโดน statement_timeout ตัด
 * ***ห้ามเอากลับไปใส่ในก้อนใหญ่อีก*** คิวรีนี้ตั้งต้นจาก rep (หลักหมื่นแถว) แล้ววิ่งเข้า
 * ovst ด้วย primary key จึงเร็ว และไม่ไปแตะแผนของคิวรีเดิมที่พิสูจน์แล้วว่าเร็ว
 *
 * ***REP คือหลักฐานว่าส่งไปแล้ว*** เคสที่มี REP แต่ไม่เจอในตารางส่งฝั่งเรา ต้องบวกเพิ่ม
 * เข้า "ส่งเบิก" ด้วย (ส.ค. 69 วัดได้ 429 เคส) ไม่งั้นไปโผล่ช่อง "ไม่ประสงค์เบิก"
 * ทั้งที่ปลายทางตอบกลับมาแล้ว
 *
 * "รอตอบ REP" คิดเป็นเศษที่เหลือ (ส่งเบิก - ผ่าน - ไม่ผ่าน) ทุกบาทจึงยังอยู่ครบกล่อง
 */
function hx_uc_rep_apply(array $r, string $d1, string $d2): array
{
    if (!hx_table_exists('rep_eclaim_detail')) return $r;

    $pdo = hx();
    $sql = "
      WITH rep AS (
        SELECT DISTINCT ON (d.vn) d.vn,
               CASE WHEN TRIM(COALESCE(d.error_code,'')) = '-' THEN 'Y'
                    WHEN TRIM(COALESCE(d.error_code,'')) = ''  THEN ''
                    ELSE 'N' END AS st
        FROM rep_eclaim_detail d
        WHERE COALESCE(TRIM(d.vn),'') <> ''
        ORDER BY d.vn, d.rep_eclaim_detail_rep_no DESC, d.rep_eclaim_detail_id DESC
      ),
      /* คัดเหลือเฉพาะ UC OPD ในเดือนก่อน แล้วค่อยไปหายอดเงิน จะได้ทำงานกับหลักพันแถว */
      ucv AS (
        SELECT rep.vn, rep.st
        FROM rep
        JOIN ovst o   ON o.vn = rep.vn
        JOIN pttype p ON TRIM(p.pttype) = TRIM(o.pttype)
        WHERE TRIM(COALESCE(p.hipdata_code,'')) = 'UCS'
          AND COALESCE(TRIM(p.sent_opd),'') <> ''
          AND COALESCE(o.an,'') = ''
          AND o.vstdate BETWEEN ? AND ?
          " . hx_rule_cond('uc', 'o', $d1, $d2) . "
      ),
      /* ***fdh_claim_status ไม่มี index บน vn*** รวบยอดต่อ vn ทีเดียว
         ห้ามทำเป็น subquery ต่อแถว (2 พ.ย. 2569 เขียนแบบนั้นแล้วคิวรีนี้เกิน 110 วินาที
         เป็นกับดักตัวเดียวกับที่คอมเมนต์ในคิวรีหลักเตือนไว้) */
      fdh AS (
        SELECT c.vn, SUM(COALESCE(c.fdh_act_amt,0)) AS amt
        FROM fdh_claim_status c GROUP BY c.vn
      ),
      /* ร่องรอยการส่งฝั่งเรา - รวบเป็นชุดเดียวแล้ว LEFT JOIN ไม่ใช่ EXISTS ต่อแถว */
      snd AS (
        SELECT vn FROM fdh_fee_schedule
        UNION SELECT vn FROM ovst_eclaim WHERE moph_finance_upload_status = 200
        UNION SELECT vn FROM ovst_eclaim_sent_ma
        UNION SELECT vn FROM ovst_fund_batch_item_ma
      ),
      q AS (
        SELECT ucv.vn, ucv.st,
               /* ยอดชุดเดียวกับคิวรีหลักเป๊ะ ไม่งั้นช่องย่อยบวกไม่เท่ากับยอดส่งเบิก */
               COALESCE(NULLIF(fdh.amt,0),
                        (SELECT SUM(CASE WHEN i.paidst='02' THEN i.sum_price ELSE 0 END)
                           FROM opitemrece i WHERE i.vn = ucv.vn), 0) AS amt,
               (snd.vn IS NOT NULL) AS known
        FROM ucv
        LEFT JOIN fdh ON fdh.vn = ucv.vn
        LEFT JOIN snd ON snd.vn = ucv.vn
      )
      SELECT COUNT(*) FILTER (WHERE st='Y')                AS cases_pass,
             COALESCE(SUM(amt) FILTER (WHERE st='Y'),0)    AS amount_pass,
             COUNT(*) FILTER (WHERE st='N')                AS cases_c,
             COALESCE(SUM(amt) FILTER (WHERE st='N'),0)    AS amount_c,
             COUNT(*) FILTER (WHERE NOT known)             AS cases_new,
             COALESCE(SUM(amt) FILTER (WHERE NOT known),0) AS amount_new
      FROM q";

    try {
        $st = $pdo->prepare($sql);
        $st->execute([$d1, $d2]);
        $x = $st->fetch();
    } catch (Throwable $e) { return $r; }
    if (!$x) return $r;

    $r['cases_sent']  += (int)$x['cases_new'];
    $r['amount_sent'] += (float)$x['amount_new'];
    $r['cases_pass']   = (int)$x['cases_pass'];
    $r['amount_pass']  = (float)$x['amount_pass'];
    $r['cases_c']      = (int)$x['cases_c'];
    $r['amount_c']     = (float)$x['amount_c'];
    /* ***ชิป "ตอบกลับ REP ไม่ผ่าน" อ่าน c_open ไม่ใช่ c*** (hx_c_open มีแต่ ขรก./ปกส.)
       เราใช้ผล REP ใบล่าสุด ใบที่แก้จนผ่านแล้วหลุดจากชุด N ไปเอง
       "สะสม" กับ "ยังค้าง" ของ UC จึงเป็นตัวเดียวกัน ไม่ใช่ข้อมูลคนละชุด */
    $r['cases_c_open'] = (int)$x['cases_c'];
    $r['amount_c_open']= (float)$x['amount_c'];
    $r['cases_check']  = max(0, $r['cases_sent']  - $r['cases_pass']  - $r['cases_c']);
    $r['amount_check'] = max(0, $r['amount_sent'] - $r['amount_pass'] - $r['amount_c']);
    $r['cases_all']    = max((int)($r['cases_all'] ?? 0), $r['cases_sent']);
    return $r;
}

/* ===================================================================
   กล่องที่ 2 "ยอดส่งเบิก" - นิยามจาก mazza 3 พ.ย. 2569
   ===================================================================
   "คนไข้มารับบริการทั้งหมดสิทธิ ที่เข้าเงื่อนไขจองเคลม / UC ทั้งรหัส 10682 และอื่น ๆ /
    เบิก FS / สิทธิข้าราชการจ่ายตรง / ประกันสังคม รพ.หาดใหญ่ / อปท.
    ที่มีค่าใช้จ่ายเป็นลูกหนี้ นับจำนวน Visit และยอดเงินที่เป็นลูกหนี้
    และมีการยืนยันในข้อมูลตารางการส่งออกจริง ๆ ทั้งหมด
    หน้ารวม = ทุกกองทุน · ปุ่มแยก = เงื่อนไขของกองนั้น"

   แปลเป็นเงื่อนไข 3 ชั้น ต้องผ่านครบทั้งสาม:
     1. สิทธิของ visit แมปเข้ากองทุนใดกองทุนหนึ่ง (ตาราง pttype -> sent code เดิม
        ซึ่งครอบคลุมรายการที่ mazza ไล่มาครบแล้ว - UC ทั้งในเขต/นอกเขต 6 สิทธิ ·
        04 ข้าราชการจ่ายตรง · 34 ประกันสังคม หาดใหญ่ · 07/25/KV อปท.)
     2. มีค่าใช้จ่ายเป็นลูกหนี้ opitemrece.paidst='02' มากกว่า 0 บาท
     3. เจอคีย์นั้นในตารางการส่งออกจริงของกองนั้น (ไล่ตามช่องทางที่กองนั้นใช้จริง)

   ***เปลี่ยนจากของเดิม 3 อย่าง***
     - ฐานเงินกลับมาเป็น "ยอดลูกหนี้" ไม่ใช่ claimamt (vn_stat.income) ของตารางผล REP
       สองฐานนี้ต่างกัน ~6% และ "ยอดใน HOSxP" ของทั้งแอปใช้ลูกหนี้มาตลอด
     - UC เลิกใช้กฎ "ต้องมีการจองเคลม" เป็นตัวตัด ใช้ "เป็นลูกหนี้ + มีร่องรอยส่ง" แทน
     - ข้าราชการ/ประกันสังคม เลิกยึดคิวของแอปส่งออก มานับ visit เหมือนกองอื่น

   ***UC เหมาจ่ายรายหัวแยกออกไปกล่องของตัวเองแล้ว*** (3 พ.ย. 2569) ใบที่ hospmain
   เป็นรหัสเราเองและไม่มีทะเบียน FS ไม่เข้าเงื่อนไข 3 ชั้นนี้เลย ไปอยู่กลุ่ม cap
   ตัวหาร (กล่อง 1) = กล่อง 2 + กล่อง 7 + ที่ยังไม่ส่ง

   ***ใบที่ไม่ผ่านชั้น 3 ไม่ได้หายไป*** ไปอยู่ "ยังไม่ส่ง" (กล่อง 8) ยกเว้น
   UC ในเขตที่เหมาจ่ายรายหัว (hx_uc2_ids) กับเคสที่ไม่ต้องเบิก (hx_noclaim_ids)
   ซึ่งตัดออกตั้งแต่ตัวหารตามที่ตกลงกันไว้ 1 พ.ย. 2569
   =================================================================== */

/** ชุดคีย์จากคิวรีหนึ่ง -> [key => true] (ตัดช่องว่างและค่าว่างทิ้ง) */
function hx_keyset(string $sql, array $args = []): array
{
    $st = hx()->prepare($sql);
    $st->execute($args);
    $o = [];
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $v) {
        $v = trim((string)$v);
        if ($v !== '') $o[$v] = true;
    }
    return $o;
}

/**
 * ตารางการส่งออกจริงของแต่ละกอง -> [fund_code => [key => true]]
 *
 * ***ต้องไล่ให้ครบทุกช่องทางที่กองนั้นใช้จริง*** กองเดียวส่งได้หลายทางและทำพร้อมกัน
 * (บทเรียน 26 ส.ค. 2569 - เคยสลับไปใช้ตารางเดียวแล้ว UC ร่วงจาก 919 เหลือ 103)
 *
 * ฝั่ง IPD ผูกด้วย an และ ***ovst_fund_batch_item_ma เก็บ an ไว้ในคอลัมน์ชื่อ vn***
 * ส่วน ovst_sks_sent_ma / ovst_sss_billtran_list_ma เก็บ vn แบบมีหางต่อท้าย (12345_1)
 * ต้องตัดด้วย split_part ก่อนเทียบ
 */
function hx_sent_keysets(array $fileSent = []): array
{
    /* ลากทั้งตารางเข้ามา (uc_claim_op_ma 84,131 แถว) และไม่ได้กรองเดือน
       ดึงหลายเดือนติดกันจึงใช้ชุดเดิมได้เลย ไม่ต้องยิงใหม่ทุกเดือน */
    static $memo = [];
    return hx_memo($memo, md5(serialize($fileSent)), fn() => hx_sent_keysets_raw($fileSent), 2);
}
function hx_sent_keysets_raw(array $fileSent = []): array
{
    $has = function (string $t) { return hx_table_exists($t); };
    $E   = [];

    $ucOp  = $has('uc_claim_op_ma') ? hx_keyset("SELECT key_no FROM uc_claim_op_ma WHERE TRIM(COALESCE(inscl,'')) = 'UCS'") : $E;
    $lgoOp = $has('uc_claim_op_ma') ? hx_keyset("SELECT key_no FROM uc_claim_op_ma WHERE TRIM(COALESCE(inscl,'')) = 'LGO'") : $E;
    $ucIp  = $has('uc_claim_ip_ma') ? hx_keyset("SELECT key_no FROM uc_claim_ip_ma WHERE TRIM(COALESCE(inscl,'')) = 'UCS'") : $E;
    $lgoIp = $has('uc_claim_ip_ma') ? hx_keyset("SELECT key_no FROM uc_claim_ip_ma WHERE TRIM(COALESCE(inscl,'')) = 'LGO'") : $E;

    $fs    = $has('fdh_fee_schedule')        ? hx_keyset("SELECT vn FROM fdh_fee_schedule") : $E;
    $moph  = $has('ovst_eclaim')             ? hx_keyset("SELECT vn FROM ovst_eclaim WHERE moph_finance_upload_status = 200") : $E;
    $ecsV  = $has('ovst_eclaim_sent_ma')     ? hx_keyset("SELECT vn FROM ovst_eclaim_sent_ma") : $E;
    $ecsA  = $has('ovst_eclaim_sent_ma')     ? hx_keyset("SELECT an FROM ovst_eclaim_sent_ma") : $E;
    $batch = $has('ovst_fund_batch_item_ma') ? hx_keyset("SELECT vn FROM ovst_fund_batch_item_ma") : $E;
    $cipn  = $has('cipn_sent_ma')            ? hx_keyset("SELECT an FROM cipn_sent_ma") : $E;
    /**
     * ***cipn_sent_ma เป็นแค่ log การยิง API ไม่ใช่ร่องรอยการส่งทั้งหมด***
     * (3 พ.ย. 2569 ตรวจเจอตอน mazza ถามว่าทำไม IPD ถึงมี "ยังไม่ได้ส่งเบิก")
     *
     * ใบที่แอป AIPN เตรียมและส่งออกไปแล้วจะมี export_data_datetime ใน cipn_billtran_ma
     * ส.ค. 69 ตารางนี้มี 653 AN และ ***ทุกแถวมี export_data_datetime ครบ***
     * แต่ไปโผล่ใน cipn_sent_ma แค่ 603 AN -> 50 AN ส่งไปแล้วแต่ถูกนับว่ายังไม่ส่ง
     * (19 ใบในนั้นผ่านด่านอื่นครบจนไปโผล่ในกล่อง "ยังไม่ได้ส่งเบิก" บนจอ)
     *
     * ***เช็ค export_data_datetime ด้วย ไม่เอาทั้งตาราง*** แถวที่ยังไม่ส่งออกคือใบที่
     * แอปเตรียมไว้เฉย ๆ ถ้านับเป็นส่งแล้วจะกลายเป็นตัวเลขเกินจริงแทน
     */
    $cipnB = $has('cipn_billtran_ma')
           ? hx_keyset("SELECT an FROM cipn_billtran_ma WHERE export_data_datetime IS NOT NULL") : $E;
    $sks   = $has('ovst_sks_sent_ma')        ? hx_keyset("SELECT split_part(vn::text,'_',1) FROM ovst_sks_sent_ma") : $E;
    /* ปกส. ถือว่าส่งแล้วเมื่อ process_ok เป็น S/Y/N (เกณฑ์เดียวกับจอ SSOP Export)
       ตัด CA ออกเพราะเบิกคนละช่องทาง - ใช้ชุดเดียวกับที่อื่นทั้งแอป */
    $sss   = $has('ovst_sss_billtran_list_ma')
           ? hx_keyset("SELECT split_part(b.vn::text,'_',1) FROM ovst_sss_billtran_list_ma b
                         WHERE TRIM(COALESCE(b.process_ok,'')) IN ('S','Y','N')
                           AND " . hx_sss_ca_exclude('b')) : $E;

    /* ไฟล์ที่นำเข้าเองที่หน้า import.php ก็เป็นหลักฐานการส่งเหมือนกัน */
    $fvn = array_flip(array_filter(array_map('trim', (array)($fileSent['vn'] ?? []))));
    $fan = array_flip(array_filter(array_map('trim', (array)($fileSent['an'] ?? []))));

    $ipdCommon = $batch + $cipn + $cipnB + $ecsA + $fan;
    return [
        'uc_opd'  => $ucOp  + $fs + $moph + $ecsV + $batch + $fvn,
        'lgo_opd' => $lgoOp + $ecsV + $batch + $fvn,
        'ocs_opd' => $sks   + $fvn,
        'sss_opd' => $sss   + $fvn,
        'uc_ipd'  => $ucIp  + $ipdCommon,
        'lgo_ipd' => $lgoIp + $ipdCommon,
        'ocs_ipd' => $ipdCommon,
        'sss_ipd' => $ipdCommon,
    ];
}

/**
 * กล่อง 2 ของทุกกอง + ส่วนที่เหลือไว้ให้กล่อง 8
 *
 * @return array [fund_code => [cases_sent, amount_sent, cases_notsent, amount_notsent,
 *                              cases_nopay, amount_nopay, keys => [key => ยอดลูกหนี้]]]
 *
 * ***keys คือชุดที่กล่อง 3-6 ต้องอยู่ข้างใน*** ใบที่ไม่ได้ส่งจะมีผลตอบกลับไม่ได้
 * ct_compute เอาไปไล่สถานะรายใบต่อ จำนวนรายของ 4 กล่องจึงบวกกลับเท่ากล่อง 2 เสมอ
 */
function hx_box2(string $d1, string $d2, array $fileSent = []): array
{
    $pdo  = hx();
    $sent = hx_sent_keysets($fileSent);
    $dCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
    $fmap = hx_pttype_fund_map();

    /* ยอดลูกหนี้ต่อ visit / ต่อ admission */
    /**
     * ***paidst ตามตาราง paidst ของ HOSxP*** (ไล่จากฐานจริง 3 พ.ย. 2569)
     *   00 ค้างชำระ · 01 ชำระเองเบิกได้ · 02 ลูกหนี้สิทธิ
     *   03 ชำระเองเบิกไม่ได้ · 04 ส่วนลดเงินสด
     * "ลูกหนี้" ของทั้งแอปคือ 02 อย่างเดียว ส่วน "ชำระเงินเอง (ออกใบเสร็จ)" = 01 + 03
     * ซึ่งกล่อง 7 ต้องโชว์แยก (mazza 3 พ.ย. 2569)
     */
    $st = $pdo->prepare("SELECT o.vn,
                           SUM(CASE WHEN TRIM(o.paidst) = '02' THEN o.sum_price ELSE 0 END) debt,
                           SUM(CASE WHEN TRIM(o.paidst) IN ('01','03') THEN o.sum_price ELSE 0 END) own
                         FROM opitemrece o
                         WHERE o.vstdate BETWEEN ? AND ? AND (o.an IS NULL OR o.an = '')
                         GROUP BY o.vn");
    $st->execute([$d1, $d2]);
    $mOpd = $mOwn = [];
    foreach ($st->fetchAll() as $r) {
        $k = trim((string)$r['vn']);
        $mOpd[$k] = (float)$r['debt'];
        $mOwn[$k] = (float)$r['own'];
    }

    $st = $pdo->prepare("SELECT o.an,
                           SUM(CASE WHEN TRIM(o.paidst) = '02' THEN o.sum_price ELSE 0 END) debt,
                           SUM(CASE WHEN TRIM(o.paidst) IN ('01','03') THEN o.sum_price ELSE 0 END) own
                         FROM opitemrece o
                         WHERE o.an IN (SELECT an FROM ipt WHERE $dCol BETWEEN ? AND ?)
                         GROUP BY o.an");
    $st->execute([$d1, $d2]);
    $mIpd = $mOwnI = [];
    foreach ($st->fetchAll() as $r) {
        $k = trim((string)$r['an']);
        $mIpd[$k]  = (float)$r['debt'];
        $mOwnI[$k] = (float)$r['own'];
    }

    /**
     * ***ใบที่ออกใบเสร็จแล้ว*** rcpt_print สถานะ OK
     * ฝั่งผู้ป่วยใน ***HOSxP เก็บ AN ไว้ในคอลัมน์ชื่อ vn*** ต้องเทียบด้วย an
     * ใช้คู่กับยอด paidst 01/03 เพื่อตอบว่า "ส่วนต่างที่คนไข้จ่าย เก็บเงินแล้วหรือยัง"
     */
    $rcO = hx_keyset("SELECT DISTINCT r.vn FROM rcpt_print r
                       WHERE TRIM(COALESCE(r.status,'')) = 'OK'
                         AND r.vn IN (SELECT o.vn FROM ovst o
                                      WHERE o.vstdate BETWEEN ? AND ? AND COALESCE(o.an,'') = '')",
                     [$d1, $d2]);
    $rcI = hx_keyset("SELECT DISTINCT r.vn FROM rcpt_print r
                       WHERE TRIM(COALESCE(r.status,'')) = 'OK'
                         AND r.vn IN (SELECT i.an FROM ipt i WHERE i.$dCol BETWEEN ? AND ?)",
                     [$d1, $d2]);

    $out = [];
    $add = function (string $fc, string $g, float $a) use (&$out) {
        $out[$fc]['cases_' . $g]  = ($out[$fc]['cases_' . $g]  ?? 0) + 1;
        $out[$fc]['amount_' . $g] = ($out[$fc]['amount_' . $g] ?? 0) + $a;
    };
    /**
     * ***เงินส่วนที่คนไข้ควักจ่ายเอง*** (paidst 01 ชำระเองเบิกได้ + 03 ชำระเองเบิกไม่ได้)
     * แยกว่าออกใบเสร็จแล้วหรือยัง - mazza 3 พ.ย. 2569 ขอไว้ในกล่องที่ 1
     * ***นับเฉพาะใบที่อยู่ในตัวหาร*** (เหมาจ่าย / ส่งเบิกแล้ว / ยังไม่ส่ง)
     * ใบที่ตัดทิ้งไปกลุ่ม nopay ไม่เอามาด้วย จะได้อยู่ฐานเดียวกับบรรทัดอื่นในกล่อง
     */
    $addSelf = function (string $fc, bool $hasRc, float $own) use (&$out) {
        if ($own <= 0) return;
        $g = $hasRc ? 'self_rc' : 'self_norc';
        $out[$fc]['cases_' . $g]  = ($out[$fc]['cases_' . $g]  ?? 0) + 1;
        $out[$fc]['amount_' . $g] = ($out[$fc]['amount_' . $g] ?? 0) + $own;
    };

    /* ---------- OPD ---------- */
    $nc   = hx_noclaim_ids($d1, $d2, 'OPD', $fileSent);
    $uc2  = hx_uc2_ids($d1, $d2);
    $gate = hx_rep_gate($d1, $d2);   /* ไว้คัดก้อนเหมาจ่ายรายหัว - กล่อง 7 */
    /**
     * ***"ไม่ประสงค์เบิก" ต้องแยกออกจาก "ยังไม่ได้ส่งเบิก"*** (mazza 3 พ.ย. 2569)
     * สองอย่างนี้ต้องทำคนละเรื่องกัน: ยังไม่ส่ง = ต้องไปตามให้ส่ง ·
     * ไม่ประสงค์เบิก = ตัดสินใจไว้แล้วว่าไม่เบิก ไม่ต้องตาม
     * ถ้ายุบรวมกัน พอผู้บริหารเห็นเลขก้อนใหญ่จะถามทันทีว่า "ทำไมยังไม่ส่ง"
     * ทั้งที่ครึ่งหนึ่งไม่ได้ตั้งใจจะส่งตั้งแต่แรก
     *
     * เกณฑ์: ***มีลูกหนี้จริง และปฏิเสธการเบิกไว้ชัดเจน*** (request_funds = 'N')
     * ***ช่องว่างไม่นับ*** ว่างแปลว่าไม่ได้คีย์ ต้องไปอยู่ "ยังไม่ได้ส่งเบิก" ให้ไปตาม
     * และใช้ได้แค่กองที่ hx_reqfund_on() ยอม (UC/อปท.) ปกส./ข้าราชการ มีตารางส่งของตัวเอง
     * ฝั่ง OPD ต้องมีใบแจ้งหนี้ใน rcpt_debt ด้วย ไม่งั้นจะไปกินใบที่คนไข้จ่ายเองเข้ามา
     */
    $nr = hx_norequest_ids($d1, $d2, 'OPD'); /* ชุดที่ "ตอบ N" ไว้ชัดเจน */
    $tp = hx_drop_ids($d1, $d2, 'OPD', $fileSent);  /* พรบ./ประกันชีวิต - ข้ามไปเลย */
    $dv = hx_debt_vns($d1, $d2);             /* OPD: มีใบแจ้งหนี้จริง */
    $ptIn = implode(',', array_map([$pdo, 'quote'], array_keys($fmap['OPD']))) ?: "''";
    /* ลำดับ ORDER BY ต้องตรงกับ hx_collect เป๊ะ - 1 visit มีได้หลายสิทธิ ใครชนะต้องคงที่ */
    $st = $pdo->prepare("SELECT v.vn, COALESCE(v.an, '') AS an, TRIM(COALESCE(vp.pttype,'')) AS pttype
                         FROM ovst v LEFT JOIN visit_pttype vp ON vp.vn = v.vn
                         WHERE v.vstdate BETWEEN ? AND ?
                         ORDER BY v.vn,
                           (CASE WHEN TRIM(COALESCE(vp.pttype,'')) IN ($ptIn) THEN 0 ELSE 1 END),
                           (CASE WHEN TRIM(COALESCE(vp.request_funds,'')) = 'Y' THEN 0 ELSE 1 END),
                           TRIM(COALESCE(vp.pttype,''))");
    $st->execute([$d1, $d2]);
    $seen = [];
    foreach ($st->fetchAll() as $r) {
        $vn = (string)$r['vn'];
        if (isset($seen[$vn])) continue;
        $seen[$vn] = true;
        $fk = $fmap['OPD'][$r['pttype']] ?? '';
        if ($fk === '' || isset($tp[$vn])) continue;
        $fc  = $fk . '_opd';
        $amt = (float)($mOpd[$vn] ?? 0);
        /**
         * ===== กล่อง 7 "UC เหมาจ่ายรายหัว (ส่งเบิกแต่ไม่มี REP)" =====
         * นิยามจาก mazza 3 พ.ย. 2569
         *   "คนไข้ที่ visit_pttype.hospmain = 10682 แต่ไม่เข้าเงื่อนไข FS
         *    แยกในกล่องให้มี ลูกหนี้ xxxx ชำระเงินเอง (ออกใบเสร็จ) xxxx"
         *   และยืนยันขอบเขต "นับทั้งหมดครับ"
         *
         * ***กล่องนี้อยู่นอกกล่องส่งเบิก*** ไม่เช็คร่องรอยการส่งและไม่เช็คว่ามีลูกหนี้
         * เพราะเงินของคนกลุ่มนี้มาเป็นงบเหมาจ่ายรายหัวล่วงหน้า ไม่ได้เบิกรายครั้ง
         * ส.ค. 69 วัดได้ 32,599 ใบ (ลูกหนี้ 27.71 ล้าน · ชำระเงินเอง 2.82 ล้าน)
         * ของเดิมนับแค่ 1,529 ใบ เพราะไปเอาเฉพาะที่มีร่องรอยส่งและยังไม่มีผล REP
         *
         * ***ตัด visit ที่ admit ออก*** (an ไม่ว่าง) ค่าใช้จ่ายของคนไข้ในไปรวมที่ an
         * ฝั่งผู้ป่วยในไม่มีกล่องนี้ เพราะเบิกตาม DRG ได้ทุกใบ
         */
        $own = (float)($mOwn[$vn] ?? 0);
        if ($fc === 'uc_opd' && trim((string)$r['an']) === ''
            && isset($gate['ours'][$vn]) && !isset($gate['fs'][$vn])) {
            $add($fc, 'cap', 0);                        /* นับใบ - เงินแยกสองบรรทัดข้างล่าง */
            if ($amt > 0) $add($fc, 'cap_debt', $amt);
            if ($own > 0) $add($fc, 'cap_own',  $own);
            $addSelf($fc, isset($rcO[$vn]), $own);
            continue;
        }
        if (isset($sent[$fc][$vn]) && $amt > 0) {
            $add($fc, 'sent', $amt);
            $out[$fc]['keys'][$vn] = $amt;
            $addSelf($fc, isset($rcO[$vn]), $own);
            continue;
        }
        /* ไม่เจอร่องรอยส่ง - แยกสามทาง ไม่ประสงค์เบิก / ไม่ต้องตาม / ยังไม่ได้ส่ง */
        if ($amt > 0 && isset($dv[$vn]) && isset($nr[$vn]) && hx_reqfund_on($fk)) {
            $add($fc, 'nowish', $amt);
            $addSelf($fc, isset($rcO[$vn]), $own);
        } elseif ($amt <= 0 || isset($nc[$vn]) || ($fc === 'uc_opd' && isset($uc2[$vn]))) {
            $add($fc, 'nopay', $amt);
        } else {
            $add($fc, 'notsent', $amt);
            $addSelf($fc, isset($rcO[$vn]), $own);
            /**
             * เก็บไว้ให้หน้าตามรอย - เก็บสิทธิรายแถวไปด้วย จะได้สรุปตามสิทธิได้
             * ***ติดกลุ่มมาเลย*** (mazza 4 พ.ย. 2569)
             *   own  = สถานพยาบาลหลักเป็นเรา · out = เป็นที่อื่น · rest = ไม่มีสถานพยาบาลหลัก
             */
            /**
             * นอกเขตที่ยังไม่มี ADP code = เบิกรายเคสไม่ได้ตอนนี้
             * ***ลงบรรทัดไม่ประสงค์เบิก ไม่ใช่เหมาจ่าย*** (mazza 4 พ.ย. 2569
             * "เอาไปใส่ที่ไม่ประสงค์เบิกดีกว่า เผื่อเราจะตามเพื่อเก็บได้")
             * เอาไปกองเหมาจ่ายแล้วจะดูเหมือนได้เงินแล้ว ทั้งที่เงินรายหัวอยู่ที่ รพ.ต้นสังกัด
             */
            $grp = isset($gate['ours'][$vn]) ? 'own'
                 : (!isset($gate['hasmain'][$vn]) ? 'rest'
                 : ((isset($gate['fsadp'][$vn]) || isset($gate['adp'][$vn])) ? 'out' : 'rest'));
            $out[$fc]['ns'][] = [$vn, trim((string)$r['pttype']), $amt, $grp];
        }
    }

    /* ---------- IPD ---------- */
    $ncI = hx_noclaim_ids($d1, $d2, 'IPD', $fileSent);
    $nrI = hx_norequest_ids($d1, $d2, 'IPD');
    /* ***แยกสองชุดออกจากกัน*** (mazza 5 พ.ย. 2569)
       พรบ./ประกันชีวิต = ตัดทุกกอง (ไม่ได้เบิกกองทุนรัฐ)
       CA/HD แบบ ปกส.  = ตัดเฉพาะกอง ปกส. ***ห้ามเอาไปตัด UC***
       ของเดิมรวมเป็นชุดเดียวแล้วตัดทุกกอง ทำให้คนไข้ UC ที่เป็นสมาชิกคลินิกมะเร็ง
       หลุดจากกอง UC ทั้งที่ สปสช. รับเคลมและจ่ายเงินแล้ว (ต.ค. 69 หาย 671 AN / 20.15 ล้าน) */
    $tpI   = hx_thirdparty_ids($d1, $d2, 'IPD', $fileSent);
    $ssOff = hx_sss_offchannel_ids($d1, $d2, 'IPD', $fileSent);
    $st  = $pdo->prepare(hx_ipt_pttype_sql($dCol));
    $st->execute([$d1, $d2]);
    $seenAn = [];
    foreach ($st->fetchAll() as $r) {
        $an = (string)$r['an'];
        if (isset($seenAn[$an])) continue;      /* หลายสิทธิต่อ 1 an - แถวแรกชนะ */
        $seenAn[$an] = true;
        $fk = $fmap['IPD'][$r['pttype']] ?? '';
        if ($fk === '' || isset($tpI[$an])) continue;
        if ($fk === 'sss' && isset($ssOff[$an])) continue;   /* CA/HD เบิกคนละช่อง เฉพาะ ปกส. */
        $fc  = $fk . '_ipd';
        $amt = (float)($mIpd[$an] ?? 0);
        $own = (float)($mOwnI[$an] ?? 0);
        if (isset($sent[$fc][$an]) && $amt > 0) {
            $add($fc, 'sent', $amt);
            $out[$fc]['keys'][$an] = $amt;
            $addSelf($fc, isset($rcI[$an]), $own);
            continue;
        }
        if ($amt > 0 && isset($nrI[$an]) && hx_reqfund_on($fk)) {
            $add($fc, 'nowish', $amt);
            $addSelf($fc, isset($rcI[$an]), $own);
        } elseif ($amt <= 0 || isset($ncI[$an])) {
            $add($fc, 'nopay', $amt);
        } else {
            $add($fc, 'notsent', $amt);
            $addSelf($fc, isset($rcI[$an]), $own);
            $out[$fc]['ns'][] = [$an, trim((string)$r['pttype']), $amt, ''];   /* ฝั่งในไม่แยกกลุ่ม */
        }
    }

    foreach ($out as $fc => $v) {
        foreach (['sent', 'notsent', 'nopay', 'nowish', 'cap', 'cap_debt', 'cap_own',
                  'self_rc', 'self_norc'] as $g) {
            $out[$fc]['cases_' . $g]  = (int)($v['cases_' . $g] ?? 0);
            $out[$fc]['amount_' . $g] = (float)($v['amount_' . $g] ?? 0);
        }
        $out[$fc]['keys'] = $v['keys'] ?? [];
        $out[$fc]['ns']   = $v['ns'] ?? [];      /* รายการใบที่ยังไม่ส่งเบิก */
    }
    return $out;
}
/**
 * ===== ผล REP + ใบแจ้งยอด STM รายเคส ของ UC และ อปท. =====
 *
 * ตาราง uc_claim_op_ma (key_no = vn) / uc_claim_ip_ma (key_no = an) สร้างจากไฟล์
 * REP 250 ไฟล์ และไฟล์ STM 16 ไฟล์ ของ สปสช. ที่นำเข้าไว้ในแอป fdh_claim
 * แล้วจับคู่กลับมาที่ HOSxP ให้แล้ว (seq / an / oldseq / เลขบัตร) - mazza 2 พ.ย. 2569
 *
 * ***เลิกอนุมานจากร่องรอยการส่ง*** ของเดิมดูว่า vn ไปโผล่ในตารางส่งหรือยัง
 * แล้วเดาสถานะเอา ทำให้ "รอตอบ REP" กลายเป็นถังขยะที่รับทุกอย่างที่ไม่รู้ผล
 * (ส.ค. 69 บวกจำนวนรายกลับได้ 47,008 ทั้งที่ส่งเบิกจริง 38,448 - เกิน 8,560 ราย)
 *
 * stage ในตารางเป็น ***ค่าเดียวต่อเคส ไม่ซ้อนกัน*** จำนวนรายจึงบวกกลับได้พอดีเสมอ:
 *   paid = ได้เงินตาม STM แล้ว · pass = REP ผ่าน · part = ผ่านบางส่วน
 *   cc   = REP ไม่ผ่าน (ติด C) · sent = ส่งแล้วยังไม่มี REP ตอบ
 *
 * ***ช่อง "ผ่าน" ของแอปเป็นยอดสะสม*** (หน้าจอคิด ผ่านแล้วรอเงิน = ผ่าน - ได้รับ)
 * แต่ stage แยก paid กับ pass ออกจากกัน ถ้าใส่ตรง ๆ จะได้ "ผ่านแล้วรอเงิน" ติดลบ
 * จึงต้องเอา paid มารวมใน cases_pass ด้วย แล้วปล่อยให้หน้าจอหักออกเอง
 *
 * ***ใช้ได้เฉพาะ UC / อปท. (และ BKK / OP Refer ซึ่งเรายังไม่มีกอง)***
 * ประกันสังคมกับข้าราชการตอบกลับคนละเส้นทาง (cipn_reply_ma / ovst_sks_billtran)
 * ในตารางนี้จึงขึ้น "รอตอบ" เกือบทั้งหมด - เอามาใช้จะกลายเป็นตัวเลขผิด
 */
function hx_uct_funds(): array
{
    return [
        'uc_opd'  => ['uc_claim_op_ma', 'UCS'],
        'lgo_opd' => ['uc_claim_op_ma', 'LGO'],
        'uc_ipd'  => ['uc_claim_ip_ma', 'UCS'],
        'lgo_ipd' => ['uc_claim_ip_ma', 'LGO'],
    ];
}

/** ฐานไหนยังไม่ได้นำเข้า REP/STM ก็ใช้ของเดิมต่อไป (ชุดพกพา / โรงพยาบาลอื่น) */
function hx_uct_ready(): bool
{
    static $ok = null;
    if ($ok === null) $ok = hx_table_exists('uc_claim_op_ma') && hx_table_exists('uc_claim_ip_ma');
    return $ok;
}

/**
 * นิพจน์แยกช่องจาก stage - ใช้ร่วมกันทั้งแบบช่วงเดียวและแบบแยกรายเดือน
 * ***เงินแต่ละช่องคนละฐานกันโดยตั้งใจ*** ได้รับ = เงินที่โอนมาจริง ·
 * ผ่าน = ยอดอนุมัติ · ติด C = ยอดเรียกเก็บที่ถูกตีกลับ · รอตอบ = ยอดที่ขอไป
 * จำนวนรายบวกกลับได้พอดี ส่วนเงินไม่บวกกลับ (หน้าจอคิดช่อง "รอ" เป็นเศษที่เหลืออยู่แล้ว)
 */
function hx_uct_cols(): string
{
    return "
      COUNT(*)                                                              AS cases_sent,
      COALESCE(SUM(claimamt),0)                                             AS amount_sent,
      COUNT(*) FILTER (WHERE st = 'paid')                                   AS cases_recv,
      COALESCE(SUM(paid_amount) FILTER (WHERE st = 'paid'),0)               AS amount_recv,
      COUNT(*) FILTER (WHERE st IN ('pass','part','paid'))                  AS cases_pass,
      COALESCE(SUM(CASE WHEN st IN ('pass','part') THEN approve_amount
                        WHEN st = 'paid'          THEN paid_amount
                        ELSE 0 END),0)                                      AS amount_pass,
      COUNT(*) FILTER (WHERE st = 'cc')                                     AS cases_c,
      COALESCE(SUM(charge) FILTER (WHERE st = 'cc'),0)                      AS amount_c,
      COUNT(*) FILTER (WHERE st = 'sent')                                   AS cases_check,
      COALESCE(SUM(claimamt) FILTER (WHERE st = 'sent'),0)                  AS amount_check";
}

/** ตารางย่อยที่ทำให้ค่าว่างเป็น 0 และตัดช่องว่างท้าย stage/inscl ออกก่อน */
function hx_uct_from(string $tb): string
{
    return "(SELECT to_char(servdate,'YYYY-MM') AS mo, TRIM(COALESCE(stage,'')) AS st,
                    COALESCE(claimamt,0) AS claimamt, COALESCE(charge,0) AS charge,
                    COALESCE(approve_amount,0) AS approve_amount,
                    COALESCE(paid_amount,0) AS paid_amount
               FROM $tb
              WHERE TRIM(COALESCE(inscl,'')) = ? AND servdate BETWEEN ? AND ?) q";
}

/** แปลงแถวดิบเป็นชุดคอลัมน์สถานะที่แอปใช้ */
function hx_uct_row(array $r, bool $keepSent = true): array
{
    unset($r['mo']);
    foreach ($r as $k => $v) $r[$k] = strpos($k, 'cases') === 0 ? (int)$v : (float)$v;
    /* ติด C ของ สปสช. ใช้ผล REP ใบล่าสุด ใบที่แก้จนผ่านแล้วหลุดจากชุดนี้ไปเอง
       "สะสม" กับ "ยังค้าง" จึงเป็นตัวเดียวกัน (เหมือนที่เคยทำไว้ใน hx_uc_rep_apply) */
    $r['cases_c_open']  = $r['cases_c'];
    $r['amount_c_open'] = $r['amount_c'];
    $r['cases_wait']    = 0;
    $r['amount_wait']   = 0;
    $r['cases_all']     = $r['cases_sent'];
    $r['uct']           = 1;          /* ป้ายบอกว่าแถวนี้มาจากตารางรายเคส */
    /* ***บล็อกดึงสดห้ามทับ "ยอดส่งเบิก"*** กล่อง 2 มีนิยามของตัวเอง (hx_box2)
       ซึ่งกรองด้วย "เป็นลูกหนี้ + มีร่องรอยส่ง" ส่วนตารางผล REP นับทุกแถวที่มี
       ถ้าปล่อยให้ทับ ตัวเลขบนจอจะเด้งกลับไปเป็นของเก่าทุกครั้งที่เปิดหน้า */
    if (!$keepSent) { unset($r['cases_sent'], $r['amount_sent'], $r['cases_all']); }
    return $r;
}

/**
 * ***ผู้ป่วยในก็มีหลายสิทธิต่อ 1 admission เหมือนผู้ป่วยนอก*** (mazza 3 พ.ย. 2569
 * "ผู้ป่วยในใช้ an และใช้ ipt_pttype")
 *
 * ของเดิมอ่าน ipt.pttype ซึ่งเป็นคอลัมน์เดียว เลยนึกว่า 1 admission 1 สิทธิมาตลอด
 * ความจริง ipt_pttype เก็บได้หลายแถว (ส.ค. 69 มี 449 an ที่ 2 สิทธิ · 8 an ที่ 3 สิทธิ)
 * และ 244 an ที่สิทธิในตารางไม่ตรงกับคอลัมน์ ipt.pttype - คู่ที่เจอบ่อยคือ
 * 90 <-> 10 และ UC <-> 10 ซึ่งเป็นกับดักเดียวกับฝั่ง OPD เป๊ะ (ชำระเงินเองชนะสิทธิกองทุน)
 *
 * ***ลำดับต้องตายตัว*** สิทธิที่เป็นกองทุนมาก่อน แล้วค่อยเรียงตาม pttype_number (ลำดับสิทธิ)
 * ปิดท้ายด้วย pttype เพื่อให้ผลคงที่ทุกครั้ง - ipt_pttype ไม่มีคอลัมน์ request_funds
 * จึงใช้ pttype_number แทนที่ตำแหน่งนั้น
 *
 * ***ห้ามใช้ pttypeno*** (16 ธ.ค. 2569) คอลัมน์นั้นคือ "เลขที่บัตร" ไม่ใช่ลำดับสิทธิ
 * ของเดิมเรียงด้วย LPAD(pttypeno, 6) ซึ่งตัดเลขบัตรเหลือ 6 ตัว ลำดับจึงไม่มีความหมาย
 * และ BMS Session API (Marketplace) บล็อกการเรียงด้วยเลขบัตรเพราะเป็นข้อมูลส่วนบุคคล
 *
 * ถ้าฐานไหนไม่มีตาราง ipt_pttype ให้ตกกลับไปใช้ ipt.pttype เหมือนเดิม
 */
function hx_ipt_pttype_sql(string $dateCol): string
{
    $pdo    = hx();
    $fundPt = array_keys(hx_pttype_fund_map()['IPD']);
    $ptIn   = $fundPt ? implode(',', array_map([$pdo, 'quote'], $fundPt)) : "''";

    if (!hx_table_exists('ipt_pttype')) {
        return "SELECT i.an, i.vn, TRIM(COALESCE(i.pttype, '')) AS pttype
                  FROM ipt i WHERE i.$dateCol BETWEEN ? AND ?";
    }
    return "SELECT i.an, i.vn, TRIM(COALESCE(NULLIF(TRIM(tp.pttype),''), i.pttype, '')) AS pttype
              FROM ipt i
              LEFT JOIN ipt_pttype tp ON tp.an = i.an
             WHERE i.$dateCol BETWEEN ? AND ?
             ORDER BY i.an,
               (CASE WHEN TRIM(COALESCE(tp.pttype,'')) IN ($ptIn) THEN 0 ELSE 1 END),
               COALESCE(tp.pttype_number, 9999),
               TRIM(COALESCE(tp.pttype,''))";
}
/**
 * ***ด่านตัดสินว่า UC ใบไหนมีสิทธิ์ได้ REP กลับ*** (mazza 3 พ.ย. 2569)
 *
 * "คนไข้ที่ส่งเบิกไปทั้งหมด กรณีเป็น UC นับเฉพาะ visit_pttype.hospmain <> 10682
 *  หรือ (hospmain = 10682 แต่เข้าเงื่อนไข FS) และมีร่องรอยการส่งเบิกจริง"
 *
 * เหตุผล: ถ้าโรงพยาบาลเราเป็น ***แม่ข่ายของคนไข้คนนั้นเอง*** และเคสนั้นไม่เข้าเกณฑ์
 * Fee Schedule เงินอยู่ในงบเหมาจ่ายรายหัวอยู่แล้ว ส่งไปก็ไม่มี REP ตอบกลับ
 * ถ้าปล่อยให้นั่งอยู่ช่อง "รอตอบ" มันจะค้างตลอดกาลและทำให้ดูเหมือนมีงานค้างที่ไม่มีจริง
 * (ส.ค. 69 วัดได้ UC OPD 1,529 ใบ 1.96 ล้าน · UC IPD 42 ใบ 1.42 ล้าน)
 *
 * ***"เข้าเงื่อนไข FS" = มีทะเบียนใน ovst_fee_schedule*** (ราย vn + nhso_fee_schedule_type_id)
 * ไม่ใช่ fdh_fee_schedule ซึ่งเป็น log การยิง API คนละเรื่องกัน
 *
 * ***hospmain เทียบแบบ "ไม่เท่ากับ"*** ไม่ใช่ "มากกว่า" (mazza ยืนยัน 3 พ.ย. 2569)
 * ถ้าใช้มากกว่าจริงจะตัดรหัสหน่วยบริการที่เลขน้อยกว่า 10682 ทิ้งไป 33 ใบในเดือน ส.ค.
 *
 * คืนชุดไว้ให้ไปตัดสินใน PHP ไม่ยัดเป็น EXISTS ต่อแถวในคิวรี เพราะต้องวิ่งกับ visit
 * หลักหมื่น ซึ่งเป็นกับดักเดิมที่เคยทำคิวรีเกิน timeout มาแล้ว
 *
 * @return array ['ours' => [vn => true], 'fs' => [vn => true], 'anvn' => [an => vn]]
 */
/**
 * รหัส รพ. ของเครื่องนี้ (opdconfig.hospitalcode)
 *
 * ***ห้าม hardcode รหัสหาดใหญ่ 10682 ที่ไหนอีก*** (mazza 14 ธ.ค. 2569)
 * พุทธบาทลงแอปแล้วคำอธิบายแถว "UC เหมาจ่าย" ขึ้นว่า hospmain = 10682
 * ซึ่งไม่ใช่รหัสของตัวเอง ตัวตรรกะอ่าน opdconfig อยู่แล้ว ผิดแค่ข้อความ
 *
 * เก็บลง app_settings ด้วยทุกครั้งที่ค่าเปลี่ยน เพราะ ***หน้าจอต้องอ่านเลขนี้ได้
 * โดยไม่ต้องเปิดคอนเนคชัน HOSxP*** (โหมดอ่านจากแคชต้องเปิดได้แม้ฐานล่ม)
 * ฝั่งแสดงผลให้ใช้ ct_setting('hosp_code') ไม่ใช่ฟังก์ชันนี้
 */
function hx_hospcode(): string
{
    static $code = null;
    if ($code !== null) return $code;
    try {
        $code = trim((string)hx()->query("SELECT hospitalcode FROM opdconfig LIMIT 1")->fetchColumn());
    } catch (Throwable $e) { $code = ''; }
    if ($code !== '' && $code !== (string)ct_setting('hosp_code')) {
        try { ct_save_settings(['hosp_code' => $code]); } catch (Throwable $e) { /* เขียนไม่ได้ก็ไม่เป็นไร */ }
    }
    return $code;
}

function hx_rep_gate(string $d1, string $d2): array
{
    /* ***จำผลไว้*** hx_box2 เรียกด่านนี้ด้วย (กล่อง 7) และ ct_compute เรียกอีกรอบ
       ถ้าไม่จำ จะยิงคิวรีนับหมื่นแถวซ้ำสองเที่ยวต่อหนึ่งเดือน */
    static $memo = [];
    $ck = $d1 . '|' . $d2;
    if (isset($memo[$ck])) return $memo[$ck];
    $pdo  = hx();
    $hosp = hx_hospcode();
    $dCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';

    $ours = $hosp === '' ? [] : hx_keyset(
        "SELECT DISTINCT v.vn FROM visit_pttype v JOIN ovst o ON o.vn = v.vn
          WHERE o.vstdate BETWEEN ? AND ? AND TRIM(COALESCE(v.hospmain,'')) = ?", [$d1, $d2, $hosp]);
    /* ผู้ป่วยในอาจรับไว้ก่อนเดือนที่กำลังนับ ต้องไล่จาก an ของเดือนนั้นแยกอีกชุด */
    if ($hosp !== '') {
        $ours += hx_keyset(
            "SELECT DISTINCT v.vn FROM visit_pttype v
              WHERE v.vn IN (SELECT vn FROM ipt WHERE $dCol BETWEEN ? AND ?)
                AND TRIM(COALESCE(v.hospmain,'')) = ?", [$d1, $d2, $hosp]);
    }

    /* ***ชุดที่มี hospmain ไม่ว่าง*** ใช้แยกกลุ่ม "ไม่มีสถานพยาบาลหลัก" ออกจากนอกเขต
       (mazza 4 พ.ย. 2569 ขอแยก UC ที่ยังไม่ส่งเบิกเป็น นอกเขต / ของเรา / ที่เหลือ) */
    $hasmain = hx_keyset(
        "SELECT DISTINCT v.vn FROM visit_pttype v JOIN ovst o ON o.vn = v.vn
          WHERE o.vstdate BETWEEN ? AND ? AND TRIM(COALESCE(v.hospmain,'')) <> ''", [$d1, $d2]);

    $fs = hx_table_exists('ovst_fee_schedule')
        ? hx_keyset("SELECT DISTINCT vn FROM ovst_fee_schedule") : [];

    /**
     * ***ชุด "เบิก FS ได้จริง"*** = ลงทะเบียนเงื่อนไขไว้ และชนิดนั้นมี adp_code ในทะเบียนด้วย
     * (mazza 4 พ.ย. 2569 "ใน 1,551 นี้ถ้าไม่มี adp_code ของ FS ให้เอาไปไว้ที่เหมาจ่าย")
     * ***ใช้แค่ตอนจัดบรรทัดของใบที่ยังไม่ส่งเบิกเท่านั้น*** ไม่แตะกล่องเหมาจ่ายของคนไข้เรา
     * และไม่แตะยอดรวมใด ๆ  ตอนนี้ทะเบียนว่างทั้ง 61 ชนิด ชุดนี้จึงว่าง
     * พอกรอก adp_code ให้ชนิด 101-107 แล้ว sync ใหม่ กลุ่มนี้จะกลับไปบรรทัด FS เอง
     */
    $fsAdp = hx_table_exists('ovst_fee_schedule') && hx_table_exists('nhso_fee_schedule_type')
        ? hx_keyset("SELECT DISTINCT f.vn FROM ovst_fee_schedule f
                       JOIN nhso_fee_schedule_type t
                         ON t.nhso_fee_schedule_type_id = f.nhso_fee_schedule_type_id
                      WHERE TRIM(COALESCE(t.adp_code,'')) <> ''") : [];

    /**
     * ***ใบที่มี ADP code ติดอยู่กับรายการ*** (mazza 4 พ.ย. 2569 "3 ใบนี้ต้องไปอยู่รอเบิก")
     * ใบไหนมีรหัส ADP ถือว่าเบิกรายเคสได้ ให้คงอยู่บรรทัดรอเบิก ไม่ต้องไปกองเหมาจ่าย
     * (วัดแล้ว ส.ค. 69 ทั้งเดือนมี 790 visit ใช้เวลา 1.1 วินาที ไม่หนัก)
     */
    $adp = hx_table_exists('drugitems')
        ? hx_keyset("SELECT DISTINCT r.vn FROM opitemrece r
                       JOIN drugitems d ON d.icode = r.icode
                      WHERE r.vstdate BETWEEN ? AND ?
                        AND TRIM(COALESCE(d.nhso_adp_code,'')) <> ''", [$d1, $d2]) : [];

    $st = $pdo->prepare("SELECT i.an, i.vn FROM ipt i WHERE i.$dCol BETWEEN ? AND ?");
    $st->execute([$d1, $d2]);
    $anvn = $st->fetchAll(PDO::FETCH_KEY_PAIR);

    return $memo[$ck] = ['ours' => $ours, 'fs' => $fs, 'anvn' => $anvn,
                        'hasmain' => $hasmain, 'fsadp' => $fsAdp, 'adp' => $adp];
}
/**
 * ผลตอบกลับรายใบของกองหนึ่ง -> [key => [st, charge, appr, paid]]
 *
 * ใช้คู่กับ keys ของ hx_box2 เพื่อไล่ว่าใบที่ส่งไปแล้วแต่ละใบอยู่ขั้นไหน
 * ***ไม่กรองเดือนในคิวรีนี้*** เพราะคีย์ที่เอามาเทียบคัดเดือนมาแล้วจากกล่อง 2
 * ถ้ากรองซ้ำด้วย servdate ของอีกตาราง ใบที่วันสองฝั่งไม่ตรงกันจะหลุดหายเงียบ ๆ
 */
function hx_uct_case_map(string $fcode): array
{
    /* เรียกครบ 4 กองทุกเดือน และไม่ได้กรองเดือน - จำไว้ทั้ง 4 ชุด */
    static $memo = [];
    return hx_memo($memo, $fcode, fn() => hx_uct_case_map_raw($fcode), 4);
}
function hx_uct_case_map_raw(string $fcode): array
{
    if (!hx_uct_ready()) return [];
    $def = hx_uct_funds()[$fcode] ?? null;
    if ($def === null) return [];
    list($tb, $hip) = $def;
    $st = hx()->prepare("SELECT TRIM(COALESCE(key_no,'')) k, TRIM(COALESCE(stage,'')) st,
                                COALESCE(charge,0) charge, COALESCE(approve_amount,0) appr,
                                COALESCE(paid_amount,0) paid
                           FROM $tb WHERE TRIM(COALESCE(inscl,'')) = ?");
    $st->execute([$hip]);
    $o = [];
    foreach ($st->fetchAll() as $r) {
        if ($r['k'] === '') continue;
        $o[$r['k']] = ['st' => $r['st'], 'charge' => (float)$r['charge'],
                       'appr' => (float)$r['appr'], 'paid' => (float)$r['paid']];
    }
    return $o;
}

/** ค่าทุกช่องของกองหนึ่งในช่วงวันที่หนึ่ง */
function hx_uct_status(string $fcode, string $d1, string $d2): array
{
    if (!hx_uct_ready()) return [];
    $def = hx_uct_funds()[$fcode] ?? null;
    if ($def === null) return [];
    list($tb, $hip) = $def;
    $st = hx()->prepare("SELECT " . hx_uct_cols() . " FROM " . hx_uct_from($tb));
    $st->execute([$hip, $d1, $d2]);
    $r = $st->fetch();
    if (!$r || (int)$r['cases_sent'] === 0) return [];
    return hx_uct_row($r);
}

/** แบบแยกรายเดือน ใช้กับบล็อกดึงสดของ present.php -> [YYYY-MM][fund_code] */
function hx_uct_by_month(string $d1, string $d2): array
{
    if (!hx_uct_ready()) return [];
    $pdo = hx();
    $out = [];
    foreach (hx_uct_funds() as $fcode => $def) {
        list($tb, $hip) = $def;
        $st = $pdo->prepare("SELECT mo, " . hx_uct_cols() . " FROM " . hx_uct_from($tb) . " GROUP BY mo");
        $st->execute([$hip, $d1, $d2]);
        foreach ($st->fetchAll() as $r) {
            $mo = $r['mo'];
            $out[$mo][$fcode] = hx_uct_row($r, false);
        }
    }
    return $out;
}

/**
 * ชุดคีย์ (vn / an) ที่มีแถวในตารางรายเคส - เอาไว้หา "ใบที่เข้าเกณฑ์แต่ยังไม่ส่ง"
 * โดยลบออกจากชุดตัวหารที่ hx_collect นับไว้ (ดู ct_compute)
 */
function hx_uct_keys(string $fcode, string $d1, string $d2): array
{
    if (!hx_uct_ready()) return [];
    $def = hx_uct_funds()[$fcode] ?? null;
    if ($def === null) return [];
    list($tb, $hip) = $def;
    $st = hx()->prepare("SELECT TRIM(COALESCE(key_no,'')) FROM $tb
                          WHERE TRIM(COALESCE(inscl,'')) = ? AND servdate BETWEEN ? AND ?");
    $st->execute([$hip, $d1, $d2]);
    return array_flip($st->fetchAll(PDO::FETCH_COLUMN));
}

/**
 * แหล่งสถานะการส่งเบิกของแต่ละกองทุน
 * กองทุนที่ยังไม่มีแหล่ง = ไม่อยู่ใน array นี้ -> sync จะไม่แตะคอลัมน์สถานะของกองทุนนั้น
 */
function hx_status_sources(string $d1, string $d2, array $extra = []): array
{
    $out = [];
    $src = [
        'sss_opd' => ['SSOP - ovst_sss_billtran_list_ma (แอป) + ovst_sss_billtran (จอ HOSxP)', 'hx_ssop_status'],
        'ocs_opd' => ['CSOP - ovst_sks_sent_ma (แอป) + ovst_sks_billtran (จอ HOSxP) + list_ma เฉพาะคิวรอส่ง', 'hx_csop_status'],
        'uc_opd'  => ['FDH - fdh_fee_schedule (ผล Y/N) + ovst_eclaim (moph 200) + ovst_eclaim_sent_ma + ovst_fund_batch_ma (UCCA) · ยอดจาก fdh_claim_status.fdh_act_amt', 'hx_uc_status'],
    ];
    // กองทุนที่ส่งผ่านเมนู "eClaim 16 แฟ้ม" ของแอป fdh_claim -> ovst_eclaim_sent_ma
    // ถ้ายังไม่เคยส่งกองไหนผ่านช่องนี้ ฟังก์ชันจะคืน [] แล้วข้ามไป (ไฟล์นำเข้า/คีย์มือทำงานต่อ)
    $hipOf = ['lgo' => 'LGO', 'sss' => 'SSS', 'ocs' => 'OFC'];
    foreach (['lgo' => 'อปท.', 'sss' => 'ประกันสังคม', 'ocs' => 'ข้าราชการ'] as $fk => $label) {
        $code = $fk . '_opd';                              // ตารางนี้เป็นราย vn -> OPD เท่านั้น
        if (isset($src[$code])) continue;                  // มีแหล่งที่ดีกว่าอยู่แล้ว ไม่ทับ
        $hip = $hipOf[$fk];
        $ex  = $extra[$code] ?? [];
        $tag = ($ex['vn'] ?? $ex['hn'] ?? []) ? ' + ไฟล์ที่นำเข้า' : '';
        $src[$code] = ["ovst_eclaim_sent_ma + ovst_fund_batch_ma ($label OPD)$tag",
                       function ($d1, $d2) use ($hip, $ex, $fk) { return hx_eclaim_sent_status($hip, $d1, $d2, $ex, $fk); }];
    }

    // ฝั่งผู้ป่วยใน - มีแต่ช่องทาง "รอบส่งแยกกอง" (ovst_eclaim_sent_ma เป็นราย vn ใช้กับ IPD ไม่ได้)
    foreach (['uc' => 'UCS', 'lgo' => 'LGO', 'sss' => 'SSS', 'ocs' => 'OFC'] as $fk => $hip) {
        $code = $fk . '_ipd';
        if (isset($src[$code])) continue;
        $ex  = $extra[$code] ?? [];
        $tag = ($ex['an'] ?? []) ? ' + ไฟล์ที่นำเข้า' : '';
        $src[$code] = ["ovst_fund_batch_ma (รอบส่งแยกกอง) + cipn_sent_ma (ส่งจาก HOSxP) - IPD$tag",
                       function ($d1, $d2) use ($hip, $fk, $ex) {
                           return hx_fund_batch_status($hip, 'IPD', $d1, $d2, $fk, $ex);
                       }];
    }
    /**
     * UC / อปท. - มีผล REP + STM รายเคสแล้ว ใช้แทนการอนุมานจากร่องรอยการส่ง
     * ***เดือนที่ตารางยังไม่มีแถวของกองนั้น ให้ตกกลับไปใช้แหล่งเดิม*** ไม่ใช่คืนศูนย์
     * (ต.ค. 69 ฝั่งผู้ป่วยในยังไม่มีไฟล์ REP เลย ถ้าคืนศูนย์กองนั้นจะหายไปทั้งกอง)
     */
    if (hx_uct_ready()) {
        foreach (array_keys(hx_uct_funds()) as $fc) {
            $old = $src[$fc] ?? null;
            $src[$fc] = ['ผล REP + ใบแจ้งยอด STM รายเคส (uc_claim_op_ma / uc_claim_ip_ma)',
                function ($d1, $d2) use ($fc, $old) {
                    $s = hx_uct_status($fc, $d1, $d2);
                    if ($s) return $s;
                    return $old === null ? [] : ($old[1])($d1, $d2);
                }];
        }
    }

    foreach ($src as $fund => list($label, $fn)) {
        try {
            $s = $fn($d1, $d2);
            if ($s) $out[$fund] = ['label' => $label] + $s;
        } catch (Throwable $e) { /* ตารางไม่มี = ข้ามไป */ }
    }
    return $out;
}

/**
 * สถานะการส่งเบิกจาก "รอบส่งแยกกอง" ของแอป fdh_claim (เมนูไฟล์ FDH แยกกอง)
 *
 *   ovst_fund_batch_ma       1 แถว = 1 รอบที่กดส่ง (fund / set_name / ช่วงวันที่ / staff / n_visit)
 *   ovst_fund_batch_item_ma  รายชื่อ vn ในรอบนั้น
 *
 * fund ที่เห็นตอนนี้คือ UCCA (UC มะเร็งรักษาทุกที่ / ช่องทาง FDH)
 * แต่ตารางออกแบบให้ใส่กองอื่นได้ -> กรองด้วย pttype.hipdata_code ของ visit เสมอ
 * ไม่ใช่เชื่อคอลัมน์ fund (หลักการเดียวกับ ovst_eclaim_sent_ma)
 *
 * ตารางนี้เก็บแค่ "ส่งไปแล้ว" ไม่มีผลตอบกลับรายเคส -> ลงช่อง "ส่งแล้วรอตรวจสอบ" ทั้งหมด
 * ยอดเงินใช้ยอดลูกหนี้สิทธิ (paidst='02') เพราะตารางไม่ได้เก็บยอดขอเบิกไว้
 */
/**
 * ***an -> กองทุน ของเดือนนั้น ใช้ชุดเดียวกับตัวหาร*** (hx_collect -> hx_ipt_pttype_sql)
 * มีไว้ให้ตัวนับ "ส่งแล้ว" ตัดสินสิทธิด้วยกติกาเดียวกับตัวหาร
 * ของเดิมตัวนับอ่าน ipt.pttype (คอลัมน์เดียว) ส่วนตัวหารอ่าน ipt_pttype (หลายแถว แถวแรกชนะ)
 * สองอันนี้ไม่ตรงกัน 244 ใบในเดือน ส.ค. 69 -> ใบที่ไม่ตรงจะนับเข้าคนละกองกัน
 * แล้วไปโผล่เป็น "ยังไม่ส่ง" ทั้งที่ส่งไปแล้ว (3 พ.ย. 2569 ไล่เจอตอน mazza ถามเรื่อง 155)
 */
function hx_ipd_fund_ans(string $d1, string $d2, string $fundKey): array
{
    static $memo = [];
    $all = hx_memo($memo, "$d1|$d2", function () use ($d1, $d2) {
        $pdo  = hx();
        $dCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
        $st   = $pdo->prepare(hx_ipt_pttype_sql($dCol));
        $st->execute([$d1, $d2]);
        $fmap = hx_pttype_fund_map();
        $seen = $out = [];
        foreach ($st->fetchAll() as $r) {
            $an = (string)$r['an'];
            if (isset($seen[$an])) continue;      /* แถวแรกชนะ - เหมือน hx_collect เป๊ะ */
            $seen[$an] = true;
            $fk = $fmap['IPD'][$r['pttype']] ?? '';
            if ($fk !== '') $out[$fk][] = $an;
        }
        return $out;
    }, 3);
    return $all[$fundKey] ?? [];
}

function hx_fund_batch_status(string $hip, string $section, string $d1, string $d2,
                              string $fundKey = '', array $extra = []): array
{
    $pdo   = hx();
    $isIpd = strtoupper($section) === 'IPD';
    $dCol  = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
    // กรองด้วยกฎเดียวกับ "เคสทั้งหมด" ไม่งั้น % เกิน 100 ได้
    // IPD ส่ง alias ของ ipt ('t') เพราะกฎฝั่งในผูกด้วย an
    $rule  = $fundKey === '' ? ''
           : ($isIpd ? hx_rule_cond($fundKey, 't', $d1, $d2, 'IPD')
                     : hx_rule_cond($fundKey, 'o', $d1, $d2));

    if ($isIpd) {
        /**
         * *** ฝั่งผู้ป่วยในเก็บเลข AN ไว้ในคอลัมน์ชื่อ vn ***
         * แอปใช้ SEQ เป็นตัวระบุ ซึ่งฝั่ง IPD คือ an ไม่ใช่ vn
         * 23 ก.ย. 2569 เจอว่ามี 3,608 ตัวที่หาใน ovst.vn ไม่เจอเลย
         * แต่ตรงกับ ipt.an ทั้งหมด -> เดิมนับ UC IPD ได้ 0 ทั้งที่ส่งไปแล้วหลายพัน
         */
        /**
         * ผู้ป่วยในมี 2 ช่องทางส่ง ต้องรวมกัน ห้ามเลือกอันใดอันหนึ่ง
         *   ovst_fund_batch_item_ma = "รอบส่งแยกกอง" ของแอป fdh_claim (เก็บ an ไว้ในคอลัมน์ vn)
         *   cipn_sent_ma            = จอส่งเบิกผู้ป่วยในของ HOSxP เอง (an + sent_datetime + kong)
         * 23 ก.ย. 2569 cipn_sent_ma มี 343 an ที่ส่งไปแล้ว (OFC 246 / SSS 95 / LGO 1 ของ ส.ค.)
         * แต่เดิมเราไม่ได้อ่านเลย ข้าราชการ IPD จึงขึ้นแค่ 4 ราย
         */
        /**
         * ช่องทางที่ 3: ไฟล์ที่นำเข้าเองที่หน้า import.php
         * บางรอบที่ส่งจาก HOSxP ไม่ได้ถูกบันทึกลง ovst_fund_batch_ma เลย
         * 23 ก.ย. 2569 สแกนทั้งฐาน 4,737 คอลัมน์ ไม่เจอชื่อรอบ 10682_REQ___20260911-152246
         * และ 10682_FS105_20260911-112717 ที่ mazza ส่งไฟล์มาให้ -> ต้องพึ่งไฟล์อย่างเดียว
         */
        $exAn = array_values(array_unique(array_filter($extra['an'] ?? [])));
        $orAn = $exAn ? "UNION SELECT unnest(ARRAY["
                      . implode(',', array_map([$pdo, 'quote'], $exAn)) . "]) AS an" : '';
        /**
         * ***cipn_billtran_ma ที่ส่งออกแล้วก็คือส่งแล้ว*** (v91 แก้ให้กล่องรายใบไปแล้ว
         * แต่ ปกส./ขรก. ไม่ได้เดินผ่านกล่องนั้น ต้องมาเพิ่มตรงนี้ด้วย)
         * ส.ค. 69 ปกส. 30 ใบ 796,791 บาท ส่งออกไปแล้วแต่ถูกนับว่ายังไม่ส่ง
         * เช็ค export_data_datetime เสมอ แถวที่ยังไม่ส่งออกคือใบที่เตรียมไว้เฉย ๆ
         */
        $cb = hx_table_exists('cipn_billtran_ma')
            ? "UNION SELECT DISTINCT b.an FROM cipn_billtran_ma b
                      WHERE b.export_data_datetime IS NOT NULL" : '';
        /* ตัดสินสิทธิด้วยชุดเดียวกับตัวหาร ถ้าไม่ได้ส่ง fundKey มาก็ใช้ของเดิม */
        $ans   = $fundKey === '' ? [] : hx_ipd_fund_ans($d1, $d2, $fundKey);
        $anIn  = $ans
               ? 'AND t.an::text IN (' . implode(',', array_map([$pdo, 'quote'], $ans)) . ')'
               : '';
        $ptCond = $ans ? '' : "AND TRIM(COALESCE(p.hipdata_code,'')) = " . $pdo->quote($hip) . "
                                 AND COALESCE(TRIM(p.sent_ipd),'') <> ''";
        $sql = "
          WITH sent AS (
            SELECT DISTINCT i.vn AS an FROM ovst_fund_batch_item_ma i
            UNION
            SELECT DISTINCT c.an FROM cipn_sent_ma c
            $cb
            $orAn
          ),
          q AS (
            SELECT t.an,
                   COALESCE((SELECT SUM(CASE WHEN r.paidst='02' THEN r.sum_price ELSE 0 END)
                               FROM opitemrece r WHERE r.an = t.an),0) AS amt,
                   /**
                    * ผลตอบกลับของผู้ป่วยในเก็บคนละที่กันตามกอง (28 ก.ย. 2569 ไล่ดูจนเจอ)
                    *   ประกันสังคม -> cipn_reply_ma.reply_status   Y=ผ่าน  N=ไม่ผ่าน
                    *                  (แอป ssop_export เขียนตอนนำเข้าไฟล์ตอบกลับ)
                    *   ข้าราชการ   -> cipn_billtran_ma.cipn_tcode  A=ผ่าน  C=ต้องแก้  T=รอ
                    *                  (แอป csop_export เขียน)
                    *   UC          -> rep_eclaim_detail (ไฟล์ REP ของ สปสช.)
                    *                  ไม่ได้อ่านตรงนี้ - ทับทีหลังที่ hx_uc_ipd_rep_apply
                    *                  เพราะ vn ของ REP ต้องวิ่งผ่าน ovst ไปหา an อีกทอด
                    * เดิมไม่ได้อ่านเลย ผู้ป่วยในเลยขึ้น 'ผ่าน' เป็น 0 ทุกกองทั้งที่ตอบกลับมาแล้ว
                    * (ข้าราชการ ส.ค. ผ่าน 226 ไม่ผ่าน 16 / ประกันสังคม ผ่าน 109 ไม่ผ่าน 38)
                    * ดู cipn_reply_ma ก่อนเพราะเป็นตารางผลตอบกลับโดยตรง
                    */
                   /* ใช้ subquery ไม่ใช่ JOIN เพราะ cipn_billtran_ma มีได้หลายแถวต่อ an
                      (แยกตาม kong) ถ้า join ตรง ๆ เคสเดียวจะถูกนับซ้ำ */
                   CASE
                     WHEN (SELECT TRIM(COALESCE(rp.reply_status,''))
                             FROM cipn_reply_ma rp WHERE rp.an = t.an LIMIT 1) = 'Y' THEN 'A'
                     WHEN (SELECT TRIM(COALESCE(rp.reply_status,''))
                             FROM cipn_reply_ma rp WHERE rp.an = t.an LIMIT 1) = 'N' THEN 'C'
                     WHEN EXISTS (SELECT 1 FROM cipn_billtran_ma bt
                                   WHERE bt.an = t.an AND TRIM(COALESCE(bt.cipn_tcode,'')) = 'A') THEN 'A'
                     WHEN EXISTS (SELECT 1 FROM cipn_billtran_ma bt
                                   WHERE bt.an = t.an AND TRIM(COALESCE(bt.cipn_tcode,'')) = 'C') THEN 'C'
                     ELSE ''
                   END AS st
            FROM sent s
            JOIN ipt t    ON t.an = s.an
            JOIN ovst o   ON o.vn = t.vn
            JOIN pttype p ON TRIM(p.pttype) = TRIM(t.pttype)
            WHERE t.$dCol BETWEEN ? AND ?
              $ptCond
              $anIn
              $rule
          )";
    } else {
        $excl  = ct_setting('opd_exclude_admitted') === '1'
               ? "AND NOT EXISTS (SELECT 1 FROM ipt t WHERE t.vn = o.vn)" : "";
        $sql = "
          WITH sent AS (
            SELECT DISTINCT i.vn FROM ovst_fund_batch_item_ma i
          ),
          q AS (
            SELECT o.vn,
                   COALESCE((SELECT SUM(CASE WHEN r.paidst='02' THEN r.sum_price ELSE 0 END)
                               FROM opitemrece r WHERE r.vn = o.vn),0) AS amt,
                   '' AS st        -- ฝั่ง OPD ช่องทางนี้ไม่มีผลตอบกลับรายเคส
            FROM sent s
            JOIN ovst o   ON o.vn = s.vn
            JOIN pttype p ON TRIM(p.pttype) = TRIM(o.pttype)
            WHERE TRIM(COALESCE(p.hipdata_code,'')) = " . $pdo->quote($hip) . "
              AND COALESCE(TRIM(p.sent_opd),'') <> ''
              AND COALESCE(o.an,'') = ''
              AND o.vstdate BETWEEN ? AND ?
              $excl $rule
          )";
    }

    // st = 'A' ผ่าน / 'C' ไม่ผ่าน / '' ส่งแล้วยังไม่มีผลตอบกลับ
    $sql .= "
      SELECT COUNT(*) FILTER (WHERE st='A')                      AS cases_pass,
             COALESCE(SUM(amt) FILTER (WHERE st='A'),0)          AS amount_pass,
             0 AS amount_paid,
             COUNT(*) FILTER (WHERE st='C')                      AS cases_c,
             COALESCE(SUM(amt) FILTER (WHERE st='C'),0)          AS amount_c,
             COUNT(*) FILTER (WHERE st NOT IN ('A','C'))         AS cases_check,
             COALESCE(SUM(amt) FILTER (WHERE st NOT IN ('A','C')),0) AS amount_check,
             COUNT(*)                  AS cases_sent,
             COALESCE(SUM(amt),0)      AS amount_sent,
             0 AS cases_wait, 0 AS amount_wait,
             COUNT(*) AS cases_all
      FROM q";

    $st = $pdo->prepare($sql);
    $st->execute([$d1, $d2]);
    $r = $st->fetch();
    if (!$r) return [];
    foreach ($r as $k => $v) $r[$k] = strpos($k, 'cases') === 0 ? (int)$v : (float)$v;
    /* ไฟล์ REP เป็นของ สปสช. เท่านั้น กองอื่นไม่เกี่ยว */
    if ($isIpd && $hip === 'UCS') $r = hx_uc_ipd_rep_apply($r, $d1, $d2, $dCol, $rule);
    return $r['cases_sent'] > 0 ? $r : [];
}

/**
 * เอาผลตอบกลับ REP มาทับช่อง ผ่าน / ไม่ผ่าน ของ ***UC ผู้ป่วยใน***
 *
 * ไฟล์ REP เก็บเป็นราย vn ไม่มีคอลัมน์ an จึงต้องวิ่ง rep.vn -> ovst.an -> ipt
 * (2 พ.ย. 2569 ส.ค. 69 มีแถว REP ที่เป็นผู้ป่วยใน 443 แถว ก.ย./ต.ค. ยังไม่มี)
 *
 * ***1 an มีได้หลาย vn*** ต้องยุบเหลือผลเดียวต่อ an ไม่งั้นเคสเดียวถูกนับซ้ำ
 * ถ้าในชุดมีทั้งผ่านและไม่ผ่าน ถือว่า ***ไม่ผ่าน*** เพราะยังมีอะไรต้องแก้อยู่
 *
 * กติกาเรื่องประสิทธิภาพเหมือน hx_uc_rep_apply - คัดให้เหลือหลักพันแถวก่อนค่อยหาเงิน
 */
function hx_uc_ipd_rep_apply(array $r, string $d1, string $d2, string $dCol, string $rule): array
{
    if (!hx_table_exists('rep_eclaim_detail')) return $r;

    $pdo = hx();
    $sql = "
      WITH rep AS (
        SELECT DISTINCT ON (d.vn) d.vn,
               CASE WHEN TRIM(COALESCE(d.error_code,'')) = '-' THEN 'Y'
                    WHEN TRIM(COALESCE(d.error_code,'')) = ''  THEN ''
                    ELSE 'N' END AS st
        FROM rep_eclaim_detail d
        WHERE COALESCE(TRIM(d.vn),'') <> ''
        ORDER BY d.vn, d.rep_eclaim_detail_rep_no DESC, d.rep_eclaim_detail_id DESC
      ),
      adm AS (
        SELECT t.an,
               MAX(CASE WHEN rep.st = 'N' THEN 2 WHEN rep.st = 'Y' THEN 1 ELSE 0 END) AS rank
        FROM rep
        JOIN ovst o   ON o.vn = rep.vn AND COALESCE(TRIM(o.an),'') <> ''
        JOIN ipt t    ON t.an = o.an
        JOIN pttype p ON TRIM(p.pttype) = TRIM(t.pttype)
        WHERE TRIM(COALESCE(p.hipdata_code,'')) = 'UCS'
          AND COALESCE(TRIM(p.sent_ipd),'') <> ''
          AND t.$dCol BETWEEN ? AND ?
          $rule
        GROUP BY t.an
      ),
      snd AS (
        SELECT DISTINCT i.vn AS an FROM ovst_fund_batch_item_ma i
        UNION
        SELECT DISTINCT c.an FROM cipn_sent_ma c
      ),
      q AS (
        SELECT adm.an,
               CASE adm.rank WHEN 2 THEN 'N' WHEN 1 THEN 'Y' ELSE '' END AS st,
               COALESCE((SELECT SUM(CASE WHEN i.paidst='02' THEN i.sum_price ELSE 0 END)
                           FROM opitemrece i WHERE i.an = adm.an),0) AS amt,
               (snd.an IS NOT NULL) AS known
        FROM adm LEFT JOIN snd ON snd.an = adm.an
      )
      SELECT COUNT(*) FILTER (WHERE st='Y')                AS cases_pass,
             COALESCE(SUM(amt) FILTER (WHERE st='Y'),0)    AS amount_pass,
             COUNT(*) FILTER (WHERE st='N')                AS cases_c,
             COALESCE(SUM(amt) FILTER (WHERE st='N'),0)    AS amount_c,
             COUNT(*) FILTER (WHERE NOT known)             AS cases_new,
             COALESCE(SUM(amt) FILTER (WHERE NOT known),0) AS amount_new
      FROM q";

    try {
        $st = $pdo->prepare($sql);
        $st->execute([$d1, $d2]);
        $x = $st->fetch();
    } catch (Throwable $e) { return $r; }
    if (!$x || ((int)$x['cases_pass'] + (int)$x['cases_c']) === 0) return $r;

    $r['cases_sent']  += (int)$x['cases_new'];
    $r['amount_sent'] += (float)$x['amount_new'];
    $r['cases_pass']   = (int)$x['cases_pass'];
    $r['amount_pass']  = (float)$x['amount_pass'];
    $r['cases_c']      = (int)$x['cases_c'];
    $r['amount_c']     = (float)$x['amount_c'];
    /* ***ชิป "ตอบกลับ REP ไม่ผ่าน" อ่าน c_open ไม่ใช่ c*** (hx_c_open มีแต่ ขรก./ปกส.)
       เราใช้ผล REP ใบล่าสุด ใบที่แก้จนผ่านแล้วหลุดจากชุด N ไปเอง
       "สะสม" กับ "ยังค้าง" ของ UC จึงเป็นตัวเดียวกัน ไม่ใช่ข้อมูลคนละชุด */
    $r['cases_c_open'] = (int)$x['cases_c'];
    $r['amount_c_open']= (float)$x['amount_c'];
    $r['cases_check']  = max(0, $r['cases_sent']  - $r['cases_pass']  - $r['cases_c']);
    $r['amount_check'] = max(0, $r['amount_sent'] - $r['amount_pass'] - $r['amount_c']);
    $r['cases_all']    = max((int)($r['cases_all'] ?? 0), $r['cases_sent']);
    return $r;
}
/**
 * สถานะการส่งเบิกของกองทุนที่ส่งผ่านเมนู "eClaim 16 แฟ้ม" ของแอป fdh_claim
 *
 * แอปนั้นบันทึกทุกครั้งที่กดส่งลง ovst_eclaim_sent_ma (โครงเลียน ovst_sks_sent_ma)
 *   sent_at / sent_staff / zip_name -> สืบได้ว่าไปกับไฟล์ zip ไหน วันไหน ใครส่ง
 *   process_ok  Y = ผ่าน / N = ไม่ผ่าน / ว่าง = ส่งแล้วรอตรวจสอบ
 *   inscl       สิทธิที่แอปบันทึกไว้ตอนส่ง (LGO / SRT / UCS ...)
 *
 * ตารางนี้ปนทุกสิทธิ จึงต้องกรองด้วย pttype.hipdata_code ของ visit เสมอ
 * ไม่ใช่เชื่อ inscl ในตาราง (บาง vn สิทธิใน HOSxP กับที่แอปบันทึกไม่ตรงกัน)
 *
 * ***OPD เท่านั้น*** ตารางนี้เก็บเป็นราย vn ไม่มีคอลัมน์ an - แอปส่งฝั่งผู้ป่วยนอกอย่างเดียว
 * และต้องตัด visit ที่ถูก admit ออกด้วยกติกาเดียวกับ hx_collect ไม่งั้นจะได้เคสที่ไม่มีอยู่
 * ในตัวหาร (26 ส.ค. 2569 เคยได้ อปท. IPD ส่งเบิก 3 ทั้งที่เคสทั้งหมดมี 2)
 */
function hx_eclaim_sent_status(string $hip, string $d1, string $d2, array $extra = [], string $fundKey = ''): array
{
    $pdo  = hx();
    $excl = ct_setting('opd_exclude_admitted') === '1'
          ? "AND NOT EXISTS (SELECT 1 FROM ipt i WHERE i.vn = o.vn)" : "";
    // กรองด้วยกฎเดียวกับ "เคสทั้งหมด" ไม่งั้น % เกิน 100 ได้
    $excl .= ' ' . ($fundKey !== '' ? hx_rule_cond($fundKey, 'o', $d1, $d2) : '');

    // รอบที่ส่งด้วยโปรแกรมอื่น (ไม่ได้ลงตาราง) เอามาจากไฟล์ที่นำเข้าที่หน้า import.php
    // ไม่มีผลตอบกลับติดมา -> นับเป็น "ส่งแล้วรอตรวจสอบ" (st ว่าง)
    $exVn = array_values(array_unique(array_filter($extra['vn'] ?? [])));
    $exHn = array_values(array_unique(array_filter($extra['hn'] ?? [])));
    $orVn = $exVn ? "OR o.vn IN (" . implode(',', array_map([$pdo, 'quote'], $exVn)) . ")" : '';
    $orHn = $exHn ? "OR o.hn IN (" . implode(',', array_map([$pdo, 'quote'], $exHn)) . ")" : '';

    $sql = "
      WITH last_sent AS (
        SELECT DISTINCT ON (s.vn) s.vn,
               TRIM(COALESCE(s.process_ok,'')) AS st,
               COALESCE(s.claimamt,0)    AS claimamt,
               COALESCE(s.paid_amount,0) AS paid_amount
        FROM ovst_eclaim_sent_ma s
        ORDER BY s.vn, s.sent_at DESC NULLS LAST
      ),
      -- รอบส่งแยกกอง (ovst_fund_batch_ma) เป็นอีกช่องทางของแอปเดียวกัน
      -- กองเดียวกันส่งได้ทั้ง 2 ช่อง จึงต้อง union ไม่ใช่เลือกอันใดอันหนึ่ง
      fb AS (
        SELECT DISTINCT i.vn FROM ovst_fund_batch_item_ma i
      ),
      q AS (
        SELECT o.vn,
               COALESCE(ls.st,'')          AS st,
               COALESCE(NULLIF(ls.claimamt,0),
                        (SELECT COALESCE(SUM(CASE WHEN r.paidst='02' THEN r.sum_price ELSE 0 END),0)
                           FROM opitemrece r WHERE r.vn = o.vn)) AS claimamt,
               COALESCE(ls.paid_amount,0)  AS paid_amount
        FROM ovst o
        JOIN pttype p     ON TRIM(p.pttype) = TRIM(o.pttype)
        LEFT JOIN last_sent ls ON ls.vn = o.vn
        LEFT JOIN fb           ON fb.vn = o.vn
        WHERE TRIM(COALESCE(p.hipdata_code,'')) = " . $pdo->quote($hip) . "
          AND COALESCE(TRIM(p.sent_opd),'') <> ''
          AND COALESCE(o.an,'') = ''
          AND o.vstdate BETWEEN ? AND ?
          $excl
          AND (ls.vn IS NOT NULL OR fb.vn IS NOT NULL $orVn $orHn)
      )
      SELECT
        COUNT(*) FILTER (WHERE st='Y')                        AS cases_pass,
        COALESCE(SUM(claimamt)    FILTER (WHERE st='Y'),0)    AS amount_pass,
        COALESCE(SUM(paid_amount) FILTER (WHERE st='Y'),0)    AS amount_paid,
        COUNT(*) FILTER (WHERE st='N')                        AS cases_c,
        COALESCE(SUM(claimamt) FILTER (WHERE st='N'),0)       AS amount_c,
        COUNT(*) FILTER (WHERE st NOT IN ('Y','N'))           AS cases_check,
        COALESCE(SUM(claimamt) FILTER (WHERE st NOT IN ('Y','N')),0) AS amount_check,
        COUNT(*)                  AS cases_sent,
        COALESCE(SUM(claimamt),0) AS amount_sent,
        0 AS cases_wait, 0 AS amount_wait,
        COUNT(*) AS cases_all
      FROM q";

    $st = $pdo->prepare($sql);
    $st->execute([$d1, $d2]);
    $r = $st->fetch();
    if (!$r) return [];
    foreach ($r as $k => $v) $r[$k] = strpos($k, 'cases') === 0 ? (int)$v : (float)$v;
    // ยังไม่มีใครส่งกองนี้ผ่านช่องทางนี้เลย -> ไม่ต้องคืนแหล่ง ปล่อยให้ไฟล์นำเข้า/คีย์มือทำงานต่อ
    return $r['cases_sent'] > 0 ? $r : [];
}

/**
 * แจกแจง "ยอดค้างชำระ (ไม่ได้ออกใบเสร็จ)" ว่าเป็นค่าอะไรบ้าง
 *
 * เงื่อนไขเดียวกับ hx_payment() เป๊ะ ๆ ตัวเลขรวมจึงตรงกับการ์ดหน้าแรกเสมอ
 *   opitemrece.paidst = '01' (ส่วนที่คนไข้ต้องจ่ายเอง)
 *   และเคสนั้นยังไม่มีใบเสร็จสถานะ OK ใน rcpt_print
 *   OPD ผูกด้วย vn / IPD ผูกด้วย an และต้องจำหน่ายในช่วงวันที่นั้น
 *
 * $mode 'income' = สรุปตามหมวดค่ารักษา · 'visit' = ไล่รายเคส (เรียงยอดมากไปน้อย)
 */
function hx_pending_detail(string $section, string $d1, string $d2,
                           string $mode = 'income', string $income = '', int $limit = 300): array
{
    $pdo     = hx();
    $dateCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
    $RC = "SELECT DISTINCT vn FROM rcpt_print
           WHERE TRIM(status) = 'OK' AND vn IS NOT NULL AND TRIM(vn) <> ''";
    $isIpd = strtoupper($section) === 'IPD';

    $filterInc = $income !== '' ? "AND TRIM(COALESCE(o.income,'')) = " . $pdo->quote($income) : '';

    if (!$isIpd) {
        $base = "FROM opitemrece o
                 LEFT JOIN rc ON rc.vn = o.vn
                 WHERE o.vstdate BETWEEN ? AND ? AND TRIM(o.paidst) = '01'
                   AND o.vn IS NOT NULL AND TRIM(o.vn) <> ''
                   AND (o.an IS NULL OR TRIM(o.an) = '')
                   AND rc.vn IS NULL $filterInc";
        $with = "WITH rc AS ($RC)";
        $args = [$d1, $d2];
        $key  = "o.vn";
    } else {
        $base = "FROM opitemrece o
                 JOIN dch ON dch.an = o.an
                 LEFT JOIN rc ON rc.vn = dch.vn
                 WHERE TRIM(o.paidst) = '01' AND rc.vn IS NULL $filterInc";
        $with = "WITH dch AS (SELECT an, vn FROM ipt WHERE $dateCol BETWEEN ? AND ?), rc AS ($RC)";
        $args = [$d1, $d2];
        $key  = "o.an";
    }

    if ($mode === 'visit') {
        $sql = "$with
                SELECT $key AS ref, MAX(o.hn) hn, MAX(o.vstdate) vstdate,
                       COUNT(*) items, COALESCE(SUM(o.sum_price),0) amount
                $base
                GROUP BY $key
                ORDER BY amount DESC
                LIMIT $limit";
        $st = $pdo->prepare($sql);
        $st->execute($args);
        $out = [];
        foreach ($st->fetchAll() as $r) {
            $out[] = ['ref' => $r['ref'], 'hn' => $r['hn'], 'vstdate' => $r['vstdate'],
                      'items' => (int)$r['items'], 'amount' => (float)$r['amount']];
        }
        return $out;
    }

    $sql = "$with
            SELECT COALESCE(NULLIF(TRIM(o.income),''),'-') AS income,
                   COUNT(*) items, COUNT(DISTINCT $key) cases,
                   COALESCE(SUM(o.sum_price),0) amount
            $base
            GROUP BY 1
            ORDER BY amount DESC";
    $st = $pdo->prepare($sql);
    $st->execute($args);
    $rows = $st->fetchAll();

    // ชื่อหมวด - income.name ขึ้นต้นด้วยรหัสอยู่แล้ว (เช่น "01 ค่าห้องและค่าอาหาร") ตัดออกให้อ่านง่าย
    $name = [];
    foreach ($pdo->query("SELECT TRIM(income) c, name n FROM income")->fetchAll() as $r) {
        $t = trim(hx_text($r['n']));
        $name[$r['c']] = trim(preg_replace('/^\s*' . preg_quote($r['c'], '/') . '\s*/u', '', $t)) ?: $t;
    }

    $out = [];
    foreach ($rows as $r) {
        $c = $r['income'];
        $out[] = ['income' => $c,
                  'name'   => $name[$c] ?? ($c === '-' ? '(ไม่ได้ระบุหมวด)' : 'หมวด ' . $c),
                  'items'  => (int)$r['items'],
                  'cases'  => (int)$r['cases'],
                  'amount' => (float)$r['amount']];
    }
    return $out;
}

/**
 * นับ visit/admission ที่ตรงกับรายชื่อจากไฟล์ส่งเบิกที่นำเข้ามา
 *
 * ใช้กับกองทุนที่ HOSxP ไม่เก็บ log การส่งกลับเข้าฐาน (อปท. ส่งด้วยโปรแกรม e-Claim
 * ซึ่ง export เป็นไฟล์อย่างเดียว) จึงต้องเอาไฟล์ที่ส่งไปแล้วมาจับคู่ย้อนกลับ
 *
 * $keys คือรายการที่อ่านได้จากไฟล์
 *   ['vn' => [...]] จับคู่ตรงตัว - ได้จากไฟล์รายวิสิต (แฟ้ม OPD/IPD) แม่นที่สุด
 *   ['hn' => [...]] จับคู่ทั้งคน - ได้จากไฟล์รายคน (แฟ้ม PAT)
 *                   ทุก visit ของคนนั้นในกองทุน+ช่วงวันที่นั้นจะถูกนับว่าส่งแล้ว
 *
 * กรองกองทุนด้วยตรรกะเดียวกับ hx_collect (hipdata_code + sent_* ต้องไม่ว่าง)
 * และคิดยอดด้วย hx_amount_expr ตัวเดียวกัน เลขจึงเทียบกับ "เคสทั้งหมด" ได้ตรง ๆ
 */
function hx_match_sent(array $keys, string $fundKey, string $section, string $d1, string $d2): array
{
    $vns = array_values(array_unique(array_filter($keys['vn'] ?? [])));
    $hns = array_values(array_unique(array_filter($keys['hn'] ?? [])));
    $ans = array_values(array_unique(array_filter($keys['an'] ?? [])));
    if (!$vns && !$hns && !$ans) return ['cases' => 0, 'amount' => 0.0, 'matched_keys' => 0];

    $pdo  = hx();
    $fmap = hx_pttype_fund_map();
    $pts  = [];
    foreach ($fmap[$section] ?? [] as $pt => $fk) if ($fk === $fundKey) $pts[] = $pt;
    if (!$pts) return ['cases' => 0, 'amount' => 0.0, 'matched_keys' => 0];

    $inPt  = implode(',', array_map([$pdo, 'quote'], $pts));
    $amt   = hx_amount_expr('r');
    $ipdDt = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';

    if ($section === 'OPD') {
        $excl  = ct_setting('opd_exclude_admitted') === '1';
        $where = ["v.vstdate BETWEEN " . $pdo->quote($d1) . " AND " . $pdo->quote($d2),
                  "TRIM(COALESCE(vp.pttype,'')) IN ($inPt)"];
        if ($excl) $where[] = "NOT EXISTS (SELECT 1 FROM ipt i WHERE i.vn = v.vn)";
        $where[] = $vns
            ? "v.vn IN (" . implode(',', array_map([$pdo, 'quote'], $vns)) . ")"
            : "v.hn IN (" . implode(',', array_map([$pdo, 'quote'], $hns)) . ")";
        $sql = "SELECT COUNT(*) AS cases,
                       COALESCE(SUM((SELECT $amt FROM opitemrece r
                                     WHERE r.vn = v.vn AND (r.an IS NULL OR r.an = ''))),0) AS amount,
                       COUNT(DISTINCT v.hn) AS matched_keys
                FROM ovst v
                LEFT JOIN visit_pttype vp ON vp.vn = v.vn
                WHERE " . implode(' AND ', $where);
    } else {
        $where = ["t.$ipdDt BETWEEN " . $pdo->quote($d1) . " AND " . $pdo->quote($d2),
                  "TRIM(COALESCE(t.pttype,'')) IN ($inPt)"];
        /**
         * ***ไฟล์ IPD.txt ของ e-Claim ใช้ AN*** ต้องผูกกับ ipt.an
         * เดิมมีแต่ t.vn / t.hn ถ้าเอา AN มาใส่ช่อง vn จะจับคู่ไม่ได้สักรายการ
         * (บทเรียนเดียวกับ ovst_fund_batch_item_ma ที่เก็บ an ไว้ในคอลัมน์ชื่อ vn)
         */
        $where[] = $ans
            ? "t.an IN (" . implode(',', array_map([$pdo, 'quote'], $ans)) . ")"
            : ($vns
                ? "t.vn IN (" . implode(',', array_map([$pdo, 'quote'], $vns)) . ")"
                : "t.hn IN (" . implode(',', array_map([$pdo, 'quote'], $hns)) . ")");
        $sql = "SELECT COUNT(*) AS cases,
                       COALESCE(SUM((SELECT $amt FROM opitemrece r WHERE r.an = t.an)),0) AS amount,
                       COUNT(DISTINCT t.hn) AS matched_keys
                FROM ipt t WHERE " . implode(' AND ', $where);
    }

    $r = $pdo->query($sql)->fetch();
    return ['cases'  => (int)($r['cases'] ?? 0),
            'amount' => (float)($r['amount'] ?? 0),
            'matched_keys' => (int)($r['matched_keys'] ?? 0)];
}

/**
 * เงื่อนไข SQL ของ "เคสทั้งหมด" ตามกฎของกองทุนนั้น (claim / debt / all)
 *
 * ***ต้องเอาไปกรองฝั่ง "ส่งเบิก" ด้วยเสมอ*** ไม่งั้นตัวเศษกับตัวหารคนละชุด
 * แล้ว % จะเกิน 100 ได้ - 1 ก.ย. 2569 อปท. ขึ้น 145% (ส่งเบิก 824 / เคสทั้งหมด 567)
 * เพราะมี 526 เคสที่ส่งไปแล้วแต่ไม่มีใบแจ้งหนี้ใน rcpt_debt เดือนนั้น จึงไม่อยู่ในตัวหาร
 *
 * $alias = ชื่อ alias ของตาราง ovst ในคิวรีนั้น
 */
/**
 * เงื่อนไข "ประสงค์เบิก" - ***ไม่ได้ปฏิเสธการเบิก*** (ไม่ใช่ "ต้องมี Y")
 * 3 พ.ย. 2569 เปลี่ยนจาก "ต้องมี request_funds = 'Y'" มาเป็น "ไม่มีแถวไหนตอบ N"
 * เพราะช่องนี้ว่างได้ ฝั่ง IPD ว่างถึง 772 AN จาก 4,352 (เป็นช่องของจอผู้ป่วยนอก)
 * ของเดิมช่องว่างถูกตีเป็นไม่ประสงค์เบิกแล้วหลุดจากตัวหารไปเงียบ ๆ (ดู hx_norequest_ids)
 *
 * ***ไม่ประสงค์เบิกต้องไม่ถูกนับตั้งแต่ฐานเคส*** (mazza 1 พ.ย. 2569 "เอามานับเฉพาะที่เป็น Y นะครับ")
 * คนไข้ที่แจ้งว่าไม่ใช้สิทธิ เราไม่ได้ส่งเบิกอยู่แล้ว ถ้ายังนับอยู่ในตัวหาร
 * % ส่งเบิกจะต่ำกว่าความจริงตลอด และกองที่คนสละสิทธิเยอะจะดูแย่โดยไม่มีเหตุ
 *
 * ***ต้องใช้ EXISTS ห้ามใช้ JOIN*** visit_pttype มีได้หลายแถวต่อ vn (คนไข้ถือหลายสิทธิ)
 * JOIN แล้วยอดเงินจะคูณจำนวนแถว (เคยโดนมาแล้วที่ SSOP clinicmember)
 *
 * ***ต้องใส่ทั้งฐานเคส (hx_collect) และฐานสถานะ (hx_rule_cond)***
 * ใส่ข้างเดียวจะได้ % ส่งเบิกเกิน 100
 *
 * ***ใช้เฉพาะ UC กับ อปท. เท่านั้น*** (mazza 1 พ.ย. 2569 "ปกส ข้าราชการไม่ต้องครับ
 * มีตารางของตัวเองอยู่ครับ") สองกองนั้นมีตารางประวัติการส่งของตัวเอง
 * (ovst_sks_sent_ma / ovst_sss_billtran) ซึ่งบอกอยู่แล้วว่าใบไหนถูกส่งจริง
 * ส่วน UC/อปท. ส่งผ่าน e-Claim/FDH ที่ไม่มีร่องรอยแบบนั้น request_funds จึงเป็นสัญญาณเดียวที่มี
 *
 * ปิดทั้งหมดได้ที่ setting request_funds_only = '0' เผื่อ รพ. ที่ไม่ได้คีย์ช่องนี้
 * (ค่าว่าง/NULL ก็ไม่นับ - 1 พ.ย. 2569 ตรวจแล้วเดือน ส.ค. เป็นต้นมามีค่าครบทุก visit)
 *
 * @param string $alias   alias ของ ovst (OPD) หรือ ipt (IPD) - ทั้งคู่มีคอลัมน์ vn
 * @param string $fundKey uc / ocs / sss / lgo
 */
function hx_reqfund_funds(): array { return ['uc', 'lgo']; }

function hx_reqfund_on(string $fundKey): bool
{
    return (string)ct_setting('request_funds_only', '1') === '1'
        && in_array($fundKey, hx_reqfund_funds(), true);
}

/**
 * ***เงื่อนไข SQL กลางของ "ปฏิเสธการเบิก"*** - ใช้ที่เดียวกันทุกจุดที่ต้องตัดสินเรื่องนี้
 * = มีแถวตอบ N และไม่มีแถวไหนตอบ Y (1 visit มีได้หลายสิทธิ ถ้าสิทธิใดขอเบิกถือว่าขอเบิก)
 * ***ห้ามใช้ NOT EXISTS(... = 'Y') เฉย ๆ*** เพราะช่องว่างจะถูกนับเป็นปฏิเสธด้วย
 * @param string $alias alias ของตารางที่มีคอลัมน์ vn (ovst หรือ ipt)
 */
function hx_norequest_sql(string $alias): string
{
    return "EXISTS (SELECT 1 FROM visit_pttype vrf WHERE vrf.vn = $alias.vn
                      AND TRIM(COALESCE(vrf.request_funds,'')) = 'N')
        AND NOT EXISTS (SELECT 1 FROM visit_pttype vrf2 WHERE vrf2.vn = $alias.vn
                          AND TRIM(COALESCE(vrf2.request_funds,'')) = 'Y')";
}

function hx_reqfund_cond(string $alias, string $fundKey): string
{
    if (!hx_reqfund_on($fundKey)) return '';
    return 'AND NOT (' . hx_norequest_sql($alias) . ')';
}

/**
 * เคสที่ "ไม่ต้องเบิก" - ต้องไม่เข้าตัวหารของกองไหนเลย
 * (mazza 1 พ.ย. 2569 "ตัดออกให้หมดที่ไม่ต้องเบิก / เอาเฉพาะที่มีลูกหนี้ต้องเบิก
 *  ถ้าชำระเองไม่ต้องเอามานับเข้าเกณฑ์")
 *
 * เหตุผลที่ตัด
 *   1 ไม่มีค่าใช้จ่าย           - ไม่มีอะไรให้เบิก
 *   2 ปฏิเสธการเบิก            - visit_pttype.request_funds = 'N' (***ช่องว่างไม่นับ***)
 *   3 ปิดเคสแล้วในคิวแอปส่งออก  - process_ok = 'X' การเงินตัดสินใจไม่เบิกแล้ว
 *   4 คนไข้จ่ายเอง             - ไม่มีลูกหนี้ (OPD: rcpt_debt / IPD: opitemrece paidst='02')
 *   5 ต้องเรียกเก็บรายอื่นก่อน  - มีสิทธิ พรบ.รถ / ประกันชีวิต พ่วง (hx_thirdparty_pttypes)
 *
 * ***กติกาสำคัญ: ห้ามตัดเคสที่มีร่องรอยการส่งแล้ว*** (ยกเว้นข้อ 3 ซึ่งชัดเจนในตัว)
 * ถ้าไม่มีข้อนี้ ตัวหารจะเล็กกว่าตัวตั้ง แล้ว % ส่งเบิกเกิน 100
 * 1 พ.ย. 2569 วัดได้ว่า ข้าราชการ ก.ย. ถ้าตัดดื้อ ๆ จะเหลือ 13,638 ทั้งที่ส่งไปแล้ว 14,420
 *
 * @return array ชุด key => true (OPD คีย์ด้วย vn / IPD คีย์ด้วย an ให้ตรงกับ hx_roll)
 */
/**
 * ***สิทธิที่ต้องเรียกเก็บจากรายอื่นก่อนกองทุน***
 * (mazza 3 พ.ย. 2569 ชี้ที่ก้อน "พรบ.รถ + บัตรทอง" กับ "ประกันชีวิต + บัตรทอง" ว่า
 *  "อันนี้ตัดออกไปเลยครับ")
 *
 * ใบที่คนไข้มีสิทธิพวกนี้พ่วงมาด้วย โรงพยาบาลต้องไปเรียกเก็บจากรายนั้นก่อน
 * ส่วนเกินวงเงินค่อยมาเบิกกองทุน ใบจึงไม่เข้ารอบส่งเบิกตั้งแต่ต้น ***ไม่ใช่งานค้างของทีมส่งเบิก***
 *
 * วัด ส.ค. 69 ได้ชัดมาก - ใบที่มีสิทธิพ่วงแทบไม่เคยเข้ารอบ e-Claim เลย
 *   กลุ่มที่ไม่เคยเข้ารอบส่ง  มีสิทธิ พรบ.รถ ร่วม  41/64 = 64.1%
 *   กลุ่มที่ส่งไปแล้ว         มีสิทธิ พรบ.รถ ร่วม  13/3067 = 0.4%
 * ต่างกัน 160 เท่า ไม่ใช่เรื่องบังเอิญ
 *
 * ***ห้ามตัดใบที่ส่งไปแล้ว*** (ส.ค. 69 มี 19 ใบ 856,537 บาทที่มี พรบ. แต่ส่งไปแล้วจริง)
 * ถ้าตัดด้วยจะได้ตัวหารเล็กกว่าตัวตั้ง แล้ว % ส่งเบิกเกิน 100 - เช็คกับชุดร่องรอยส่งก่อนทุกครั้ง
 */
/**
 * ***รหัสสิทธิเป็นของแต่ละโรงพยาบาล ห้ามฮาร์ดโค้ด*** (mazza 15 ธ.ค. 2569
 * "แก้ให้ถูกสิครับ รพ.อื่นจะได้ใช้ได้")
 *
 * ของเดิมฝังรหัสของหาดใหญ่ไว้ตรง ๆ แล้วเอาไปตัดทุกโรงพยาบาล ซึ่งผิด
 * ที่พุทธบาทรหัสชุดเดียวกันเป็นคนละสิทธิกันหมด (23 = ต้นสังกัด ขรก.จ่ายตรง กทม. ·
 * 08 = ชำระเงิน สิทธิประกันสังคม) ตัดไป 40 ใบในเดือน พ.ย. 69 โดยไม่มีเหตุผล
 *
 * ***ค่าเริ่มต้นคือรายการเดิมของหาดใหญ่*** 103 จึงไม่ขยับสักหลัก
 * โรงพยาบาลอื่นแก้ได้ในหน้าตั้งค่า ใส่ '-' = ไม่ตัดสิทธิไหนเลย
 * (ช่องว่างใช้แทน "ไม่ตัด" ไม่ได้ เพราะ ct_setting ถือว่าค่าว่าง = ใช้ค่าเริ่มต้น)
 */
function hx_thirdparty_pttypes(): array
{
    $raw = trim((string)ct_setting('thirdparty_pttypes'));
    if ($raw === '' || $raw === '-') return [];
    $out = [];
    /* รหัสสิทธิมีตัวอักษรได้ (AA / K7 / BC) ตัดด้วยอะไรก็ได้ที่ไม่ใช่ตัวเลข-ตัวอักษร */
    foreach (preg_split('/[^0-9A-Za-z_]+/', $raw) as $c) {
        $c = trim((string)$c);
        if ($c !== '') $out[$c] = true;
    }
    return array_keys($out);
}

/**
 * ตัดแถวของ พรบ./ประกันชีวิต ออกจากชุดที่จะเอาไปนับ
 * ใช้ก่อน hx_roll - เคสที่ถูกตัดจะไม่โผล่ทั้งตัวหารและก้อน "ไม่ต้องเบิก"
 * @param string $idKey 'vn' (OPD) หรือ 'an' (IPD)
 */
/**
 * ***ปกส. ผู้ป่วยใน - ใบที่ไม่ได้เบิกผ่าน AIPN*** (mazza 3 พ.ย. 2569 "ให้เหลือแต่ 34")
 * ทั้งสามอย่างนี้เป็นเงินที่มีคนเบิก แต่เบิกคนละช่องทาง ไม่ใช่งานของคิว AIPN
 *   - คลอดบุตร (มีสิทธิ 30 พ่วง)  pttype 30 ไม่มีช่องทางส่งในตาราง pttype เลย
 *   - ฟอกเลือด (สิทธิ 84 / 38)    ช่องทาง HD
 *   - คลินิกมะเร็ง (CA)           เมนู CA ของแอป SSOP
 *
 * วัด ส.ค. 69 - ใบที่มีสิทธิ 30 พ่วง 43/67 (64%) ไม่เคยเข้า AIPN เลย
 * ส่วนใบที่ไม่มี 30 ไม่เคยเข้าแค่ 16/299 (5%) ต่างกันชัดจนไม่ใช่เรื่องบังเอิญ
 *
 * ***ไม่ตัดใบที่ส่งไปแล้ว*** (คลอดบุตร 24 ใบเข้า AIPN จริง) ไม่งั้นยอดส่งเบิกจะหาย
 * และตัวหารจะเล็กกว่าตัวตั้งจน % เกิน 100
 */
function hx_sss_offchannel_ids(string $d1, string $d2, string $section, array $fileSent = []): array
{
    if (strtoupper($section) !== 'IPD') return [];
    static $memo = [];
    $ck = "$d1|$d2|" . md5(serialize($fileSent));
    return hx_memo($memo, $ck, fn() => hx_sss_offchannel_ids_raw($d1, $d2, $fileSent), 3);
}
function hx_sss_offchannel_ids_raw(string $d1, string $d2, array $fileSent = []): array
{
    $pdo  = hx();
    $dCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
    $ca   = hx_table_exists('clinicmember') && hx_table_exists('clinic')
          ? "OR EXISTS (SELECT 1 FROM clinicmember cm JOIN clinic cl ON cl.clinic = cm.clinic
                         WHERE cm.hn = i.hn AND cl.hosxp_clinic_type_id = 7)" : '';
    $st = $pdo->prepare("
        SELECT DISTINCT i.an FROM ipt i
         WHERE i.$dCol BETWEEN ? AND ?
           AND (EXISTS (SELECT 1 FROM ipt_pttype t WHERE t.an = i.an
                          AND TRIM(COALESCE(t.pttype,'')) IN ('30','84','38'))
                $ca)");
    $st->execute([$d1, $d2]);

    $ks   = hx_sent_keysets($fileSent);
    $sent = ($ks['sss_ipd'] ?? []) + ($ks['uc_ipd'] ?? []) + ($ks['ocs_ipd'] ?? []) + ($ks['lgo_ipd'] ?? []);
    $out  = [];
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $an)
        if (!isset($sent[(string)$an])) $out[(string)$an] = true;
    return $out;
}

/** ชุดที่ต้อง "หายไปทั้งก้อน" ก่อนนับ - พรบ./ประกันชีวิต + ของที่เบิกคนละช่องของ ปกส. IPD */
function hx_drop_ids(string $d1, string $d2, string $section, array $fileSent = []): array
{
    return hx_thirdparty_ids($d1, $d2, $section, $fileSent)
         + hx_sss_offchannel_ids($d1, $d2, $section, $fileSent);
}

function hx_drop_thirdparty(array $rows, string $idKey, string $d1, string $d2,
                            string $section, array $fileSent = []): array
{
    $tp = hx_drop_ids($d1, $d2, $section, $fileSent);
    if (!$tp) return $rows;
    $out = [];
    foreach ($rows as $r) if (!isset($tp[(string)($r[$idKey] ?? '')])) $out[] = $r;
    return $out;
}

function hx_thirdparty_ids(string $d1, string $d2, string $section, array $fileSent = []): array
{
    static $memo = [];
    $ck = "$d1|$d2|" . strtoupper($section) . '|' . md5(serialize($fileSent));
    return hx_memo($memo, $ck, fn() => hx_thirdparty_ids_raw($d1, $d2, $section, $fileSent), 4);
}
function hx_thirdparty_ids_raw(string $d1, string $d2, string $section, array $fileSent = []): array
{
    $pdo = hx();
    $pts = hx_thirdparty_pttypes();
    if (!$pts) return [];
    $in = implode(',', array_map([$pdo, 'quote'], $pts));

    if (strtoupper($section) === 'IPD') {
        $sfx     = '_ipd';
        $dateCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
        /* ฝั่งผู้ป่วยในสิทธิอยู่ที่ ipt_pttype - ฐานไหนไม่มีตารางนี้ตกกลับไปใช้ ipt.pttype */
        $sql = hx_table_exists('ipt_pttype')
             ? "SELECT DISTINCT t.an FROM ipt_pttype t
                 WHERE t.an IN (SELECT an FROM ipt WHERE $dateCol BETWEEN ? AND ?)
                   AND TRIM(COALESCE(t.pttype,'')) IN ($in)"
             : "SELECT DISTINCT i.an FROM ipt i
                 WHERE i.$dateCol BETWEEN ? AND ? AND TRIM(COALESCE(i.pttype,'')) IN ($in)";
    } else {
        $sfx = '_opd';
        $sql = "SELECT DISTINCT v.vn FROM visit_pttype v
                 WHERE v.vn IN (SELECT vn FROM ovst
                                 WHERE vstdate BETWEEN ? AND ? AND COALESCE(an,'') = '')
                   AND TRIM(COALESCE(v.pttype,'')) IN ($in)";
    }
    $st = $pdo->prepare($sql);
    $st->execute([$d1, $d2]);

    $ks   = hx_sent_keysets($fileSent);
    $sent = [];
    foreach (['uc', 'ocs', 'sss', 'lgo'] as $fk) $sent += $ks[$fk . $sfx] ?? [];

    $out = [];
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $id)
        if (!isset($sent[(string)$id])) $out[(string)$id] = true;
    return $out;
}

function hx_noclaim_ids(string $d1, string $d2, string $section, array $fileSent = []): array
{
    /* ยิงซ้ำ 2 รอบต่อเดือน (hx_collect + hx_box2) รอบละ 16-18 วินาที - จำไว้รอบเดียวพอ */
    static $memo = [];
    $ck = "$d1|$d2|" . strtoupper($section) . '|' . md5(serialize($fileSent));
    /**
     * ***ก้อน พรบ./ประกันชีวิต ไม่ได้อยู่ในนี้*** (mazza 3 พ.ย. 2569 "พรบ เอาออกไปเลยครับ")
     * v95 เคยเอามากองไว้ที่นี่ แล้วมันไปโผล่ที่บรรทัด "ไม่รวมเคสที่ไม่ต้องเบิก" ใต้แถวชิป
     * ซึ่งยังเห็นเลขอยู่ ต้องหายทั้งก้อนเหมือน CA ของ ปกส. จึงไปตัดที่ต้นทางแทน
     * (hx_collect / hx_box2 ข้ามไปเลยก่อนนับ - ดู hx_thirdparty_ids)
     */
    return hx_memo($memo, $ck, fn() => hx_noclaim_ids_raw($d1, $d2, $section, $fileSent), 4);
}
function hx_noclaim_ids_raw(string $d1, string $d2, string $section, array $fileSent = []): array
{
    $pdo = hx();
    if (strtoupper($section) === 'IPD') {
        $dateCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
        $sql = "
          WITH uni AS (SELECT t.an, t.vn FROM ipt t WHERE t.$dateCol BETWEEN :a AND :b),
          money AS (SELECT r.an, SUM(r.sum_price) amt FROM opitemrece r
                    WHERE r.an IN (SELECT an FROM uni) GROUP BY r.an),
          trace AS (SELECT i.vn AS an FROM ovst_fund_batch_item_ma i
                    UNION SELECT c.an FROM cipn_sent_ma c)
          SELECT u.an AS id, (SELECT t2.hn FROM ipt t2 WHERE t2.an = u.an LIMIT 1) AS hn
          FROM uni u
          LEFT JOIN money m ON m.an = u.an
          LEFT JOIN trace tr ON tr.an = u.an
          WHERE tr.an IS NULL AND (
                COALESCE(m.amt,0) <= 0
             OR (" . hx_norequest_sql('u') . ")
             OR NOT EXISTS (SELECT 1 FROM opitemrece rr WHERE rr.an = u.an AND rr.paidst = '02'))";
        $st = $pdo->prepare($sql);
        $st->execute([':a' => $d1, ':b' => $d2]);
        return hx_noclaim_minus($st->fetchAll(PDO::FETCH_ASSOC), $fileSent);
    }

    $sql = "
      WITH uni AS (
        SELECT o.vn, o.hn FROM ovst o
        WHERE COALESCE(o.an,'') = '' AND o.vstdate BETWEEN :a AND :b
      ),
      money AS (SELECT r.vn, SUM(r.sum_price) amt FROM opitemrece r
                WHERE r.vstdate BETWEEN :a2 AND :b2 AND (r.an IS NULL OR r.an = '')
                GROUP BY r.vn),
      blk AS (
        SELECT split_part(l.vn::text,'_',1) vn, TRIM(COALESCE(l.process_ok,'')) po
          FROM ovst_sks_billtran_list_ma l WHERE l.dttran::date BETWEEN :a3 AND :b3
        UNION ALL
        SELECT split_part(l.vn::text,'_',1), TRIM(COALESCE(l.process_ok,''))
          FROM ovst_sss_billtran_list_ma l WHERE l.dttran::date BETWEEN :a4 AND :b4
      ),
      bl AS (SELECT DISTINCT ON (vn) vn, po FROM blk ORDER BY vn, (po <> '') DESC),
      dbt AS (SELECT DISTINCT d.vn FROM rcpt_debt d WHERE d.debt_date BETWEEN :a5 AND :b5),
      trace AS (
        SELECT vn FROM bl
        UNION SELECT i.vn FROM ovst_fund_batch_item_ma i
        UNION SELECT f.vn FROM fdh_claim_status f WHERE f.fdh_reservation_status = 'Y'
        UNION SELECT e.vn FROM ovst_eclaim e
      )
      SELECT u.vn AS id, u.hn
      FROM uni u
      LEFT JOIN money m ON m.vn = u.vn
      LEFT JOIN bl      ON bl.vn = u.vn
      LEFT JOIN dbt     ON dbt.vn = u.vn
      LEFT JOIN trace tr ON tr.vn = u.vn
      WHERE bl.po = 'X'
         OR (tr.vn IS NULL AND (
                COALESCE(m.amt,0) <= 0
             OR dbt.vn IS NULL
             OR (" . hx_norequest_sql('u') . ")))";
    $st = $pdo->prepare($sql);
    $st->execute([':a'=>$d1, ':b'=>$d2, ':a2'=>$d1, ':b2'=>$d2, ':a3'=>$d1, ':b3'=>$d2,
                  ':a4'=>$d1, ':b4'=>$d2, ':a5'=>$d1, ':b5'=>$d2]);
    return hx_noclaim_minus($st->fetchAll(PDO::FETCH_ASSOC), $fileSent);
}

/**
 * เอาใบที่ "ส่งผ่านไฟล์ที่นำเข้าเอง" ออกจากชุดไม่ต้องเบิก
 * อปท. ส่งด้วยโปรแกรม e-Claim ของ HOSxP ซึ่ง export เป็นไฟล์ ไม่มีร่องรอยในฐานเลย
 * ต้องอาศัยไฟล์ที่นำเข้าหน้า import.php เป็นหลักฐานการส่ง
 * 1 พ.ย. 2569 ไม่มีข้อนี้ -> พ.ย. อปท. OPD ส่งเบิก 6 แต่เคสทั้งหมด 0 (% เกิน 100)
 */
/**
 * เอาใบที่ "ส่งผ่านไฟล์ที่นำเข้าเอง" ออกจากชุดไม่ต้องเบิก
 *
 * อปท. ส่งด้วยโปรแกรม e-Claim ของ HOSxP ซึ่ง export เป็นไฟล์ ไม่มีร่องรอยในฐานเลย
 * ต้องอาศัยไฟล์ที่นำเข้าหน้า import.php เป็นหลักฐานการส่ง
 * ***บางกองเก็บเป็น HN ไม่ใช่ vn/an*** (อปท. OPD มีแต่ HN 244 ราย) จึงต้องเช็คทั้งสองทาง
 * ใช้เกณฑ์เดียวกับฝั่งที่นับว่า "ส่งแล้ว" (hx_status_sources) จะได้ไม่ขัดกันเอง
 *
 * 1 พ.ย. 2569 ไม่มีข้อนี้ -> พ.ย. อปท. OPD ส่งเบิก 6 แต่เคสทั้งหมด 0 (% เกิน 100)
 *
 * @param array $rows      แถวจากคิวรี มี id กับ hn
 * @param array $fileSent  ['vn'=>[], 'an'=>[], 'hn'=>[]]
 */
function hx_noclaim_minus(array $rows, array $fileSent): array
{
    $byId = array_flip(array_merge((array)($fileSent['vn'] ?? []), (array)($fileSent['an'] ?? [])));
    $byHn = array_flip((array)($fileSent['hn'] ?? []));
    $out  = [];
    foreach ($rows as $r) {
        $id = (string)($r['id'] ?? '');
        if ($id === '') continue;
        if (isset($byId[$id])) continue;                              // ส่งแล้วด้วย vn/an
        if (isset($byHn[(string)($r['hn'] ?? '')])) continue;         // ส่งแล้วด้วย hn
        $out[$id] = true;
    }
    return $out;
}

/** กองที่ต้องตัด UC 2 ออกจากตัวหาร - ผู้ป่วยนอกเท่านั้น */
function hx_nopay_funds(): array { return ['uc_opd']; }

/**
 * ***UC 2 = ผู้ป่วยนอกสิทธิ UC ที่ขึ้นทะเบียนกับเราเอง และไม่เข้ากองพิเศษใด ๆ***
 *
 * กลุ่มนี้ "ส่งไปแล้วแต่ไม่ได้เงินรายครั้ง" เพราะอยู่ในงบเหมาจ่ายรายหัว
 * และ HOSxP ไม่เก็บสถานะการส่งรายคนให้ด้วย ถ้านับรวมเป็นตัวหาร
 * มันจะไปกองอยู่ใน "ยังไม่ส่ง" ตลอดกาล ทำให้ยอดค้างดูใหญ่เกินจริง
 * (mazza 1 พ.ย. 2569 "เป็น UC 2 เขาส่งนะครับ แต่ไม่ได้มีสถานะ และไม่ได้เงิน")
 *
 * ***ใช้กับผู้ป่วยนอกเท่านั้น*** ผู้ป่วยในจ่ายตาม DRG เบิกได้ทุกรายไม่ว่าขึ้นทะเบียนที่ไหน
 * 1 พ.ย. 2569 วัดได้ว่า UC IPD ก.ย. ในเขตส่งเบิก 45% นอกเขต 44% = อัตราเดียวกัน
 * เอาเกณฑ์นี้ไปใช้กับ IPD จะตัดเงินที่เบิกได้จริงทิ้ง 62.5 ล้านในเดือนเดียว
 *
 * "ไม่เข้ากองพิเศษ" = ไม่มีใน ovst_fund_batch_item_ma (CLOPI / SPECC / TELMED / FS9)
 * พวกที่เข้ากองพิเศษเบิกได้รายครั้ง ต้องนับตามปกติ
 */
function hx_uc2_ids(string $d1, string $d2): array
{
    static $memo = [];
    return hx_memo($memo, "$d1|$d2", fn() => hx_uc2_ids_raw($d1, $d2));
}
function hx_uc2_ids_raw(string $d1, string $d2): array
{
    $hosp = (string)hx()->query("SELECT hospitalcode FROM opdconfig LIMIT 1")->fetchColumn();
    if ($hosp === '') return [];
    $st = hx()->prepare("
        SELECT DISTINCT o.vn FROM ovst o
        WHERE o.vstdate BETWEEN ? AND ? AND COALESCE(o.an,'') = ''
          AND EXISTS (SELECT 1 FROM visit_pttype v
                       WHERE v.vn = o.vn AND TRIM(COALESCE(v.hospmain,'')) = ?)
          AND NOT EXISTS (SELECT 1 FROM ovst_fund_batch_item_ma i WHERE i.vn = o.vn)");
    $st->execute([$d1, $d2, $hosp]);
    return array_flip($st->fetchAll(PDO::FETCH_COLUMN));
}

/**
 * ชุด id ที่ "ประสงค์เบิก" ไว้ให้ hx_roll นับเป็นตัวเลขอีกชุดหนึ่ง
 *
 * ทำไมไม่กรองที่ WHERE ของ hx_collect: คำสั่งเดียวนั้นดึงมาทุกกองพร้อมกัน
 * กรองตรงนั้นจะไปตัด ข้าราชการ/ประกันสังคม ไปด้วย ซึ่งไม่ต้องการ
 * จึงนับแยกไว้เป็น cases_*_rf แล้วให้ hx_pick เลือกใช้เฉพาะกองที่ต้องการ
 *
 * @return array ชุด key => true  (OPD คีย์ด้วย vn / IPD คีย์ด้วย an ให้ตรงกับ hx_roll)
 */
function hx_reqfund_ids(string $d1, string $d2, string $section): array
{
    static $memo = [];
    return hx_memo($memo, "$d1|$d2|" . strtoupper($section),
                   fn() => hx_reqfund_ids_raw($d1, $d2, $section), 4);
}
function hx_reqfund_ids_raw(string $d1, string $d2, string $section): array
{
    $pdo = hx();
    if (strtoupper($section) === 'IPD') {
        $dateCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
        $st = $pdo->prepare("SELECT DISTINCT i.an FROM ipt i
                             WHERE i.$dateCol BETWEEN ? AND ?
                               AND NOT (" . hx_norequest_sql('i') . ")");
    } else {
        /* ฝั่งนอกต้องเป็นด้านตรงข้ามของ hx_norequest_opd_sql เป๊ะ = มีแถวตอบ Y */
        $st = $pdo->prepare("SELECT DISTINCT o.vn FROM ovst o
                             WHERE o.vstdate BETWEEN ? AND ?
                               AND EXISTS (SELECT 1 FROM visit_pttype vrf WHERE vrf.vn = o.vn
                                             AND TRIM(COALESCE(vrf.request_funds,'')) = 'Y')");
    }
    $st->execute([$d1, $d2]);
    return array_flip($st->fetchAll(PDO::FETCH_COLUMN));
}
/**
 * ***"ไม่ประสงค์เบิก" ต้องเป็น N ที่คีย์ไว้จริง ไม่ใช่ช่องว่าง***
 * (3 พ.ย. 2569 mazza ถามว่า "ผู้ป่วยในทำไมถึงยังมี UC ที่ไม่ประสงค์เบิก")
 *
 * v92 ใช้เกณฑ์ "ไม่มีแถวไหนเป็น Y" ซึ่งรวมช่องว่างเข้ามาด้วย วัด ส.ค. 69 ได้
 *   OPD  Y 82,337 · N 70 · ว่าง 191 visit        -> ช่องว่าง 0.2% พอใช้ได้
 *   IPD  Y 3,505  · N 74 · ว่าง 772 AN           -> ***ช่องว่าง 18%***
 * เพราะ request_funds เป็นช่องของจอผู้ป่วยนอก ตอน admit ไม่มีใครมาคีย์
 * ipt_pttype ไม่มีคอลัมน์ request_funds ให้ใช้เลย ฝั่ง IPD จึงไม่มีสัญญาณของตัวเอง
 *
 * ช่องว่างต้องไปอยู่ "ยังไม่ได้ส่งเบิก" (ต้องไปตาม) ไม่ใช่ "ไม่ประสงค์เบิก" (ไม่ต้องตาม)
 * ตีผิดทางนี้อันตรายกว่า เพราะเงินที่ควรตามจะถูกปิดบัญชีไปเงียบ ๆ
 *
 * @return array ชุด key => true (OPD คีย์ด้วย vn / IPD คีย์ด้วย an)
 */
/**
 * ***เงื่อนไข "ไม่ประสงค์เบิก" ของฝั่งผู้ป่วยนอก*** (mazza 4 พ.ย. 2569)
 * นับทั้ง request_funds = 'N' และ ***ช่องว่าง*** คือถือว่าไม่ขอเบิกถ้าไม่มีแถวไหนตอบ Y
 * ต่างจากฝั่งผู้ป่วยในที่ยังต้องมีแถวตอบ N ชัด ๆ (ดู hx_norequest_sql)
 * @param string $alias alias ของตารางที่มีคอลัมน์ vn
 */
function hx_norequest_opd_sql(string $alias): string
{
    return "NOT EXISTS (SELECT 1 FROM visit_pttype vrf WHERE vrf.vn = $alias.vn
                           AND TRIM(COALESCE(vrf.request_funds,'')) = 'Y')";
}

function hx_norequest_ids(string $d1, string $d2, string $section): array
{
    static $memo = [];
    return hx_memo($memo, "$d1|$d2|" . strtoupper($section),
                   fn() => hx_norequest_ids_raw($d1, $d2, $section), 4);
}
function hx_norequest_ids_raw(string $d1, string $d2, string $section): array
{
    $pdo = hx();
    /* ฝั่งใน: ต้องมีแถวตอบ N ชัด ๆ และไม่มีแถวไหนตอบ Y
       ฝั่งนอก: ไม่มีแถวไหนตอบ Y ก็พอ (N หรือ ว่าง) - mazza 4 พ.ย. 2569 */
    $cond = strtoupper($section) === 'IPD' ? hx_norequest_sql('t') : hx_norequest_opd_sql('t');
    if (strtoupper($section) === 'IPD') {
        $dateCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
        /**
         * ***ต้องเป็นสิทธิที่ใช้เบิกจริงเท่านั้น*** (mazza 5 พ.ย. 2569)
         * ของเดิมอ่าน request_funds จาก visit_pttype ของ visit ที่รับเข้า ซึ่งมีได้หลายสิทธิ
         * คนไข้คีย์ "ไม่เบิก" ไว้ที่สิทธิ 10 (ชำระเงินเอง) ตอนมา OPD พอ admit ด้วยสิทธิ UC
         * ระบบลากธงนั้นมาด้วย -> ตัดทิ้งทั้งที่ สปสช. รับเคลมและจ่ายเงินแล้ว
         * กติกาใหม่: ดูเฉพาะแถวที่ pttype ตรงกับสิทธิใน ipt_pttype ของ admission นั้น
         */
        $st = $pdo->prepare("SELECT DISTINCT t.an FROM ipt t
                              WHERE t.$dateCol BETWEEN ? AND ?
                                AND EXISTS (SELECT 1 FROM visit_pttype v
                                              JOIN ipt_pttype ip ON ip.an = t.an
                                               AND TRIM(COALESCE(ip.pttype,'')) = TRIM(COALESCE(v.pttype,''))
                                             WHERE v.vn = t.vn
                                               AND TRIM(COALESCE(v.request_funds,'')) = 'N')
                                AND NOT EXISTS (SELECT 1 FROM visit_pttype v2
                                              JOIN ipt_pttype ip2 ON ip2.an = t.an
                                               AND TRIM(COALESCE(ip2.pttype,'')) = TRIM(COALESCE(v2.pttype,''))
                                             WHERE v2.vn = t.vn
                                               AND TRIM(COALESCE(v2.request_funds,'')) = 'Y')");
    } else {
        $st = $pdo->prepare("SELECT DISTINCT t.vn FROM ovst t
                              WHERE t.vstdate BETWEEN ? AND ? AND $cond");
    }
    $st->execute([$d1, $d2]);
    return array_flip($st->fetchAll(PDO::FETCH_COLUMN));
}

function hx_rule_cond(string $fundKey, string $alias, string $d1, string $d2, string $section = 'OPD'): string
{
    $pdo = hx();

    /**
     * ฝั่งผู้ป่วยในผูกด้วย an - $alias ต้องเป็น alias ของตาราง ipt
     * ทั้งกฎ "เป็นลูกหนี้" และ "มีการจองเคลม" ใช้เงื่อนไขเดียวกัน
     * (เหตุผลอยู่ที่ hx_debt_ans / hx_collect - rcpt_debt กับ fdh_claim_status เป็นของฝั่ง OPD)
     */
    // ต่อท้ายทุกเส้นทาง - ไม่ประสงค์เบิกไม่นับ ไม่ว่ากฎนับเคสของกองนั้นจะเป็นอะไร
    $rf = hx_reqfund_cond($alias, $fundKey);

    if (strtoupper($section) === 'IPD') {
        if (ct_case_rule($fundKey) === 'all') return $rf;
        return "AND EXISTS (SELECT 1 FROM opitemrece rr
                             WHERE rr.an = $alias.an AND rr.paidst = '02') $rf";
    }

    switch (ct_case_rule($fundKey)) {
        case 'claim':
            return "AND EXISTS (SELECT 1 FROM fdh_claim_status f
                                 WHERE f.vn = $alias.vn AND f.fdh_reservation_status = 'Y'
                                   AND COALESCE(f.fdh_cancel_status,'N') <> 'Y') $rf";
        case 'debt':
            return "AND EXISTS (SELECT 1 FROM rcpt_debt dbt
                                 WHERE dbt.vn = $alias.vn
                                   AND dbt.debt_date BETWEEN " . $pdo->quote($d1) . " AND " . $pdo->quote($d2) . ") $rf";
        default:
            return $rf;
    }
}

/** เลือกตัวเลขตามนิยามของกองทุนนั้น -> ['cases'=>, 'amount'=>] */
/** กองที่ ส่งเบิก/ผ่าน มาจากแอปส่งออก (นับเป็น "ใบ") - ดู hx_app_basis() */
/**
 * ***CA (คลินิกมะเร็ง) ไม่ใช่การเบิก SSOP ปกติ - ไม่นับรวมในกองประกันสังคม***
 *
 * คนไข้ที่เป็นสมาชิกคลินิกประเภท 7 (hosxp_clinic_type_id = 7) เบิกคนละช่องทาง
 * แอป SSOP เองก็แยกหน้า "เตรียมข้อมูล CA" ออกจาก "เตรียมข้อมูล (ปกติ)" ด้วยเงื่อนไขนี้
 * (mazza 1 พ.ย. 2569 "CA มันไม่ใช่เบิก SSOP ปกติครับ เอาออกไปเลย")
 *
 * 1 พ.ย. 2569 ที่ตัดออก: ส.ค. 1,235 ใบ 1.79 ล้าน · ก.ย. 282 ใบ 0.56 ล้าน
 *
 * ***ใช้ชุดเดียวกันทุกจุดที่แตะตาราง ovst_sss_billtran_list_ma*** ไม่งั้นตัวตั้งกับตัวหารคนละฐาน
 *   hx_app_basis() / hx_c_open() / hx_stm_received() / hx_live_by_month()
 *
 * @param string $alias ชื่อย่อของตาราง *_billtran_list_ma ในคิวรีนั้น
 */
function hx_sss_ca_exclude(string $alias = 'b'): string
{
    return "NOT EXISTS (
              SELECT 1 FROM ovst ov
              JOIN clinicmember cm ON cm.hn = ov.hn
              JOIN clinic cl ON cl.clinic = cm.clinic AND cl.hosxp_clinic_type_id = 7
              WHERE ov.vn = split_part($alias.vn::text, '_', 1))";
}

function hx_app_basis_funds(): array { return ['ocs_opd', 'sss_opd']; }

function hx_pick(array $v, string $fundKey, string $fundCode = ''): array
{
    /**
     * ***กองที่ยึดตัวเลขของแอปส่งออก ต้องนับเคสทั้งหมดแบบ all เสมอ***
     * ตัวตั้ง (ส่งเบิก) มาจากคิวใบของแอป ถ้าตัวหารยังถูกกฎ debt/claim กรองอยู่
     * จะได้ตัวหารน้อยกว่าตัวตั้ง แล้ว %% ส่งเบิกเกิน 100
     * บังคับในโค้ดแทนการไปแก้ค่าตั้งค่าในฐานของแต่ละเครื่อง จะได้ไม่ต้องตามไปกดทีละที่
     * (1 พ.ย. 2569 - เครื่อง 103 ตั้ง rule_ocs = debt ไว้ ถ้าไม่บังคับตรงนี้ต้องไปแก้เองที่เครื่อง)
     */
    $rule = in_array($fundCode, hx_app_basis_funds(), true) ? 'all' : ct_case_rule($fundKey);
    // UC / อปท. ไม่นับใบที่ปฏิเสธการเบิก -> ใช้ตัวนับชุด _rf (ดู hx_reqfund_ids)
    $x = hx_reqfund_on($fundKey) ? '_rf' : '';
    if ($rule === 'claim')    $r = ['cases' => $v['cases_claim' . $x], 'amount' => $v['amount_claim' . $x]];
    elseif ($rule === 'debt') $r = ['cases' => $v['cases_debt' . $x],  'amount' => $v['amount_debt' . $x]];
    else                      $r = ['cases' => $v['cases_all' . $x],   'amount' => $v['amount_all' . $x]];

    /* UC 2 ไม่มีเงินให้เบิก ตัดออกจากตัวหาร แต่คืนยอดที่หักไว้ให้หน้าจอเขียนกำกับ */
    $r['nopay_cases'] = 0.0; $r['nopay_amount'] = 0.0;
    if (in_array($fundCode, hx_nopay_funds(), true)) {
        $r['nopay_cases']  = (float)($v['cases_uc2'] ?? 0);
        $r['nopay_amount'] = (float)($v['amount_uc2'] ?? 0);
        $r['cases']  = max(0, $r['cases']  - $r['nopay_cases']);
        $r['amount'] = max(0, $r['amount'] - $r['nopay_amount']);
    }

    /* เคสที่ไม่ต้องเบิก ถูกข้ามไปตั้งแต่ hx_roll แล้ว ตรงนี้แค่เอายอดมารวมรายงาน */
    $r['nopay_cases']  += (float)($v['cases_nc'] ?? 0);
    $r['nopay_amount'] += (float)($v['amount_nc'] ?? 0);
    return $r;
}

/** ป้ายอธิบายนิยาม (ไว้แสดงบนหน้าจอ) */
function hx_rule_label(string $fundKey): string
{
    return hx_rule_name(ct_case_rule($fundKey));
}

function hx_rule_name(string $rule): string
{
    return $rule === 'claim' ? 'มีการจองเคลม'
         : ($rule === 'debt' ? 'เป็นลูกหนี้' : 'ทุก visit / admission ของกลุ่มสิทธิ');
}

/* =====================================================================
 * ใบแจ้งยอดจาก สกส. (STM)
 *
 * ไฟล์ .xml ที่ สกส. ส่งกลับมาต่องวด ถูกนำเข้าไว้ใน HOSxP แล้ว 2 ตาราง
 *   ovst_sks_stm_ma       หัวใบ  - stm_no / account_id (COCD,EOCD,POCD) / acc_period
 *                                 / date_start..date_due / amount / item_count
 *   ovst_sks_stm_item_ma  รายใบ  - invno / sys / hn / dttran / amount / paid / rid
 *
 * ***ห้ามเชื่อคอลัมน์ matched ของตารางนั้น***
 * 29 ก.ย. 2569 ตรวจพบว่าธงนี้บอกจับคู่ไม่ได้ 4,210 รายการ แต่พอเอา invno
 * ไปหาใน ovst_sks_sent_ma เองกลับเจอ 3,898 รายการ (93%) - ธงไม่ครบ ไม่ใช่ข้อมูลหาย
 * ที่เหลือจริง ๆ คือ sys=HD (ไตเทียม ส่งคนละช่องทาง) กับ sys=1
 * ===================================================================== */

/**
 * เงื่อนไข SQL: รายการ STM นี้ตรงกับใบที่เราส่งไปหรือเปล่า
 *
 * ใบแจ้งยอดผู้ป่วยนอกกับผู้ป่วยในใช้คีย์คนละอย่าง
 *   ผู้ป่วยนอก (COCD/EOCD/POCD) invno = เลขใบแจ้งหนี้ -> ovst_sks_sent_ma.invno
 *   ผู้ป่วยใน  (CIGN)           invno = เลข AN ตรง ๆ  -> ipt.an
 * 29 ก.ย. 2569 วัดแล้ว CIGN ผูกกับ ipt.an ได้ 329/329 (100%)
 * ส่วน cipn_sent_ma ได้แค่ 61% จึงใช้ ipt.an เป็นหลัก
 */
function hx_stm_match_cond(string $alias = 'i'): string
{
    return "EXISTS (SELECT 1 FROM ovst_sks_sent_ma s  WHERE s.invno::text = $alias.invno)
         OR EXISTS (SELECT 1 FROM ovst_sks_billtran b WHERE b.invno::text = $alias.invno)
         OR EXISTS (SELECT 1 FROM ipt t              WHERE t.an::text    = $alias.invno)";
}

/** รายการใบแจ้งยอดทั้งหมด พร้อมผลจับคู่ที่คำนวณเอง */
function hx_stm_list(): array
{
    $m = hx_stm_match_cond('i');
    $sql = "
      SELECT h.stm_no, h.account_id, h.acc_period, h.date_start, h.date_end,
             h.date_due, h.date_issue, h.amount, h.item_count, h.imported_at,
             COUNT(i.*)                                          AS n_item,
             COUNT(i.*) FILTER (WHERE $m)                        AS n_match,
             COALESCE(SUM(i.amount),0)                           AS amt_item,
             COALESCE(SUM(i.amount) FILTER (WHERE $m),0)         AS amt_match,
             COALESCE(SUM(i.paid),0)                             AS amt_paid
      FROM ovst_sks_stm_ma h
      LEFT JOIN ovst_sks_stm_item_ma i ON i.stm_no = h.stm_no
      GROUP BY h.stm_no, h.account_id, h.acc_period, h.date_start, h.date_end,
               h.date_due, h.date_issue, h.amount, h.item_count, h.imported_at
      ORDER BY h.acc_period, h.account_id";
    return hx()->query($sql)->fetchAll();
}

/** รายการในใบแจ้งยอดใบหนึ่ง - $only = 'no' เอาเฉพาะที่จับคู่ไม่ได้ */
function hx_stm_items(string $stmNo, string $only = '', int $limit = 300): array
{
    $m  = hx_stm_match_cond('i');
    $wh = $only === 'no' ? "AND NOT ($m)" : ($only === 'yes' ? "AND ($m)" : '');
    $st = hx()->prepare("
      SELECT i.invno, i.sys, i.hn, i.namepat, i.dttran, i.amount, i.paid, i.rid,
             CASE WHEN $m THEN 'Y' ELSE 'N' END AS ok,
             (SELECT s.vn FROM ovst_sks_sent_ma s WHERE s.invno::text = i.invno LIMIT 1) AS vn
      FROM ovst_sks_stm_item_ma i
      WHERE i.stm_no = ? $wh
      ORDER BY i.dttran, i.invno
      LIMIT $limit");
    $st->execute([$stmNo]);
    return $st->fetchAll();
}

/**
 * ใบที่ "เราส่งไปแล้ว" ในช่วงวันที่นั้น แต่ยังไม่โผล่ในใบแจ้งยอดใบไหนเลย
 * = ยังไม่ถูกรับเข้างวด ต้องตามต่อ
 */
function hx_stm_missing(string $d1, string $d2): array
{
    $st = hx()->prepare("
      SELECT COUNT(*) AS n, COALESCE(SUM(claimamt),0) AS amt
      FROM (
        SELECT DISTINCT ON (s.invno) s.invno, COALESCE(s.claimamt,0) AS claimamt
        FROM ovst_sks_sent_ma s
        WHERE s.dttran::date BETWEEN ? AND ?
          AND NOT EXISTS (SELECT 1 FROM ovst_sks_stm_item_ma i WHERE i.invno = s.invno::text)
        ORDER BY s.invno
      ) q");
    $st->execute([$d1, $d2]);
    $r = $st->fetch();
    return ['cases' => (int)($r['n'] ?? 0), 'amount' => (float)($r['amt'] ?? 0)];
}

/**
 * ยอด ส่งเบิก / ผ่าน / รอตรวจ ตามนิยามของ "แอปที่ส่งจริง" (CSOP Export / SSOP Export)
 *
 * ***สองกองนี้ต้องเชื่อแอปเจ้าของเรื่อง ไม่ใช่คิดเอง*** (mazza 1 พ.ย. 2569 "อันไหนถูกเอาอันนั้น")
 *
 * หลักฐานว่าของเดิมผิด: ข้าราชการ OPD ก.ย. 69
 *   claim_track เดิมอ่าน ovst_sks_sent_ma.claimamt ได้ 13.31 ล้าน
 *   แต่ใบแจ้งยอด สกส. จ่ายคืนจริง 23.02 ล้าน -> รับเงินคืนเกินยอดที่ส่งไปไม่ได้
 *   ตารางพัก ovst_sks_billtran_list_ma บอก 25.28 ล้าน ซึ่งมากกว่าที่จ่ายคืน = สมเหตุผล
 *   สาเหตุ: claimamt ใน sent_ma ไม่ตรงกับใน list_ma (1,025 vs 1,752 บาท/visit)
 *   ไม่ใช่เพราะ 1 visit หลายใบ (ต่างกันแค่ 128,371 บาท ตรวจแล้ว)
 *
 * ใช้คิวรีเดียวกับหน้าแรกของแอปทั้งสองตัวเป๊ะ ๆ ตรวจแล้ว SSOP ตรงทุกหลัก
 * (36,910 ใบ / 33.56 / 33.06 / 19.29 ล้าน เท่ากับที่ขึ้นบนจอเขา)
 *
 * หน่วยเป็น "ใบ" (invno) ไม่ใช่ "ราย" (vn) - เท่ากับที่แอปเขารายงาน
 * ตัด process_ok='X' (ใบที่ปิดเคสแล้ว ไม่เบิก) ออกทุกช่อง
 *
 * ***ไม่คืน cases_c/amount_c*** ช่องนั้นยังใช้ยอดสะสม "เคยถูกตีกลับ" จากประวัติการส่ง
 * ส่วน "ยังค้างต้องแก้" อยู่ใน cases_c_open (ดู hx_c_open)
 *
 * @return array [fund_code => [cases_sent, amount_sent, cases_pass, amount_pass,
 *                              cases_check, amount_check]]
 */
function hx_app_basis(string $d1, string $d2): array
{
    $pdo = hx();
    $out = [];

    /* ---------- ข้าราชการ OPD : ส่งเบิก = มีประวัติการส่งใน ovst_sks_sent_ma ---------- */
    try {
        $st = $pdo->prepare("
          SELECT
            COUNT(*)                                                                         AS cases_queue,
            COALESCE(SUM(b.claimamt),0)                                                      AS amount_queue,
            COUNT(*) FILTER (WHERE COALESCE(sent.ok,false))                                  AS cases_sent,
            COALESCE(SUM(b.claimamt) FILTER (WHERE COALESCE(sent.ok,false)),0)               AS amount_sent,
            COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y')                      AS cases_pass,
            COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y'),0)   AS amount_pass,
            COUNT(*) FILTER (WHERE COALESCE(sent.ok,false)
                               AND TRIM(COALESCE(b.process_ok,'')) NOT IN ('Y','N'))         AS cases_check,
            COALESCE(SUM(b.claimamt) FILTER (WHERE COALESCE(sent.ok,false)
                               AND TRIM(COALESCE(b.process_ok,'')) NOT IN ('Y','N')),0)      AS amount_check
          FROM ovst_sks_billtran_list_ma b
          LEFT JOIN LATERAL (SELECT TRUE AS ok WHERE EXISTS
                 (SELECT 1 FROM ovst_sks_sent_ma s WHERE s.invno::text = b.invno::text)) sent ON TRUE
          WHERE b.dttran::date BETWEEN ? AND ?
            AND COALESCE(TRIM(b.process_ok),'') <> 'X'");
        $st->execute([$d1, $d2]);
        if ($r = $st->fetch()) $out['ocs_opd'] = $r;
    } catch (Throwable $e) { }

    /* ---------- ประกันสังคม OPD : ส่งเบิก = process_ok อยู่ใน S/Y/N ---------- */
    try {
        $st = $pdo->prepare("
          SELECT
            COUNT(*)                                                                                   AS cases_queue,
            COALESCE(SUM(b.claimamt),0)                                                                AS amount_queue,
            COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,'')) IN ('S','Y','N'))                   AS cases_sent,
            COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,'')) IN ('S','Y','N')),0) AS amount_sent,
            COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y')                                AS cases_pass,
            COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y'),0)             AS amount_pass,
            COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='S')                                AS cases_check,
            COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='S'),0)             AS amount_check
          FROM ovst_sss_billtran_list_ma b
          WHERE b.dttran::date BETWEEN ? AND ?
            AND COALESCE(TRIM(b.process_ok),'') <> 'X'
            AND " . hx_sss_ca_exclude('b'));
        $st->execute([$d1, $d2]);
        if ($r = $st->fetch()) $out['sss_opd'] = $r;
    } catch (Throwable $e) { }

    foreach ($out as $fc => $r) {
        foreach ($r as $k => $v) {
            if (is_int($k)) { unset($out[$fc][$k]); continue; }
            $out[$fc][$k] = strpos($k, 'cases') === 0 ? (int)$v : (float)$v;
        }
    }
    return $out;
}
/**
 * ติด C ที่ "ยังค้างต้องแก้จริง" ณ ตอนนี้ แยกตามกองทุน
 *
 * ***ต่างกับ cases_c/amount_c ที่เรานับอยู่*** ตัวนั้นมาจากประวัติการส่ง = "เคยถูกตีกลับ"
 * ซึ่งเป็นยอดสะสม ไม่ลดลงเลยแม้จะแก้จนผ่านไปแล้ว
 * (mazza 1 พ.ย. 2569 "เลขมันจะสูงและไม่รู้ว่าแก้อะไรไปบ้าง" - ถูกต้องตามนั้น)
 *
 * 1 พ.ย. 2569 วัดได้: ข้าราชการ OPD ส.ค.-ต.ค. เคยถูกตีกลับ 4,920 ใบ / 14.39 ล้าน
 * แต่ยังค้างจริงแค่ 2 ใบ / 4,932 บาท -> แก้ไปแล้ว 4,918 ใบ
 *
 * ทำไมตามรอย "ใบนี้เคยติด C แล้วแก้จนผ่าน" รายใบไม่ได้: ovst_sks_sent_ma เก็บแถวเดียว
 * ต่อ invno (43,665 ใบ ไม่มีใบไหนมี 2 แถว) และตอน Check Data ใบจะถูกสร้างเลขใหม่
 * จึงดูได้แค่ยอดรวม = สะสม - ค้าง (ซึ่งพอสำหรับคำถาม "แก้ไปแล้วเท่าไหร่")
 *
 * ฐานคือตารางพัก *_billtran_list_ma ซึ่งเป็น "สถานะปัจจุบันของใบ" ลดลงจริงเมื่อแก้หรือปิดเคส
 * ใช้นิยามเดียวกับ CSOP/SSOP Export เป๊ะ (ตรวจแล้ว SSOP ได้ 164 ใบ / 478,043 ตรงกับจอเขา)
 *
 * @return array [fund_code => ['cases'=>, 'amount'=>]]  กองที่ไม่มีตารางพักจะไม่มีคีย์
 */
function hx_c_open(string $d1, string $d2): array
{
    $pdo = hx();
    $out = [];
    foreach (['ocs_opd' => 'ovst_sks_billtran_list_ma',
              'sss_opd' => 'ovst_sss_billtran_list_ma'] as $fc => $tb) {
        try {
            $noCa = $fc === 'sss_opd' ? ' AND ' . hx_sss_ca_exclude('b') : '';
            $st = $pdo->prepare("SELECT COUNT(*) n, COALESCE(SUM(COALESCE(b.claimamt,0)),0) a
                                 FROM $tb b
                                 WHERE b.dttran::date BETWEEN ? AND ?
                                   AND TRIM(COALESCE(b.process_ok,'')) = 'N' $noCa");
            $st->execute([$d1, $d2]);
            $r = $st->fetch();
            $out[$fc] = ['cases' => (int)$r['n'], 'amount' => (float)$r['a']];
        } catch (Throwable $e) { /* ไม่มีตาราง = กองนี้ไม่มีคิวพัก ปล่อยว่าง */ }
    }
    return $out;
}
/**
 * ยอดเงินที่ "ได้รับจริง" ตามใบแจ้งยอด แยกตามกองทุน ของบริการในช่วงวันที่ที่ระบุ
 *
 * ***นี่คนละเรื่องกับ cash_received ใน month_summary*** ตัวนั้นคือยอดหน้าใบเสร็จ
 * ที่ รพ. ออกเอง (เงินสด/เครดิต/QR หน้าเคาน์เตอร์) ไม่ใช่เงินที่กองทุนจ่ายคืน
 * เอามาวางข้างยอดส่งเบิกไม่ได้ จะอ่านเป็น "เบิกไป X ได้คืน Y" ซึ่งผิด
 *
 * แหล่งข้อมูล = ใบแจ้งยอดที่นำเข้าไว้ที่หน้า stm.php มี 3 ตระกูล:
 *   ovst_sks_stm_item_ma  fund='CSOP' -> ข้าราชการ OPD   (วันบริการ = dttran)
 *   ovst_sks_stm_item_ma  fund='CIPN' -> ข้าราชการ IPD   (ใบเดียวกัน แยกด้วย fund)
 *   ovst_sss_stm_item_ma             -> ประกันสังคม OPD (วันบริการ = dttran)
 *   cipn_stm_item_ma                 -> ประกันสังคม IPD (วันจำหน่าย = datedsc, เงิน = reimb)
 *
 * ***UC และ อปท. ไม่มีใบแจ้งยอดเลยทั้ง OPD และ IPD*** จึงไม่มีคีย์ใน array ที่คืนออกไป
 * ต้องแยกให้ออกระหว่าง "ไม่มีข้อมูล" กับ "ได้รับ 0 บาท" - คนละความหมายกัน
 *
 * ใช้ยอดทุกรายการในใบ ไม่ใช่เฉพาะที่จับคู่กับ ovst_sks_sent_ma ได้
 * เพราะใบแจ้งยอดคือเงินที่ปลายทางจ่ายให้เราจริง ไม่ว่าตัวจับคู่ของเราจะตามเจอหรือไม่
 * (31 ต.ค. 2569 วัดได้ว่า ส.ค. จับคู่ได้ 21.06 จาก 35.73 ล้าน - ถ้าใช้เฉพาะที่จับคู่ได้ เงินหายไป 40%)
 *
 * ยืนยันแล้วว่า SUM(item.amount) = หัวใบแจ้งยอดพอดี 89,408,923.03 ทั้ง 11 ใบ
 * แปลว่า item.amount คือเงินที่แจ้งจ่ายรายใบจริง ไม่ใช่ยอดที่เราขอเบิกไป
 * (คอลัมน์ paid เป็น 0 ทั้งตาราง 33,926 แถว - ตัวนำเข้าไม่ได้เติม อย่าไปใช้)
 *
 * @return array [fund_code => ['amount'=>ยอดเงิน, 'cases'=>จำนวนใบ]]  กองที่ไม่มีใบแจ้งยอดจะไม่มีคีย์
 */
/**
 * ใบแจ้งยอด UC (สปสช.) - อยู่คนละที่กับกองอื่นทั้งหมด
 *
 * ***ไม่ได้อยู่ใน HOSxP*** แต่อยู่ใน SQLite ของระบบ fdh_claim ที่เครื่อง 106
 * (mazza 1 พ.ย. 2569 - ก่อนหน้านี้ผมหาแต่ตารางที่ชื่อมี "stm" ใน PostgreSQL เลยไม่เจอ
 *  ทำให้ UC ขึ้น "ได้รับเงิน 0" ทั้งที่ สปสช. จ่ายมาแล้วจริง)
 *
 * ตาราง eclaim_stm_case เป็นรายใบ และจับคู่กลับ HOSxP ให้แล้ว:
 *   match_vn = ผู้ป่วยนอก -> เดือนบริการใช้ admit_date
 *   match_an = ผู้ป่วยใน  -> เดือนบริการใช้ dch_date (ตรงกับที่เรานับเคส IPD)
 *   paid_total = เงินที่จ่ายจริง รวมทุกกองย่อย
 *   block normal/appeal นับทั้งคู่ เงินอุทธรณ์ก็คือเงินที่ได้รับ
 *
 * เปิดอ่านอย่างเดียว เข้าไม่ได้ให้เงียบ ห้ามทำให้ sync ทั้งรอบล้ม
 * ตั้งพาธที่ setting fdh_stm_path - ว่าง = ปิด
 */
function hx_fdh_stm_received(string $d1, string $d2): array
{
    /* อ่านจากสำเนาในฐานของเราเอง (ct_fdh_pull คัดลอกมาจากเครื่อง 106 ตอน sync)
       จะได้ไม่ต้องพึ่งแชร์ของเครื่องอื่นตอนเปิดหน้าเว็บ */
    $pdo = ct_db();
    ct_fdh_pull($pdo);
    return ct_fdh_received($pdo, $d1, $d2);
}

function hx_stm_received(string $d1, string $d2): array
{
    $pdo = hx();
    $out = [];

    /**
     * ***ข้าราชการ OPD / ประกันสังคม OPD ต้องจับคู่ "รายใบ" ด้วย invno***
     * ไม่ใช่รวมทุกรายการในใบแจ้งยอดตามช่วงวันที่
     *
     * เหตุผล: ต้องได้ตัวเลขเดียวกับ CSOP Export / SSOP Export ซึ่งเป็นระบบเจ้าของเรื่อง
     * 1 พ.ย. 2569 รันคิวรีของเขาเทียบแล้ว SSOP ตรงทุกหลัก (33.56/33.06/19.29 = 36,910 ใบ)
     * วิธีเดิม (รวมตามช่วงวันที่) ให้ ก.ย. ข้าราชการ 23.0 ล้าน ส่วนของเขาได้ 22.52 ล้าน
     * ส่วนต่างคือรายการในใบแจ้งยอดที่จับคู่กับคิวส่งของเราไม่ได้
     *
     * ฐานคือ *_billtran_list_ma (คิวใบที่เตรียมส่ง) ตัด process_ok='X' (ใบที่ปิดเคสแล้ว)
     * เดือนผูกด้วย dttran ซึ่งเป็นวันบริการ (ยืนยันแล้วว่าตรงกับ ovst.vstdate)
     */
    try {
        /* ***นับจากใบแจ้งยอดตรง ๆ ไม่ผ่านคิวส่ง*** ใบที่ไม่มีคิวก็ได้เงินจริง ต้องนับด้วย
           ฝั่งผู้ป่วยในของ สกส. อยู่ตารางเดียวกัน แยกด้วย fund = 'CIPN' จึงตัดออกตรงนี้ */
        $st = $pdo->prepare("
            SELECT COALESCE(SUM(amount),0) a, COUNT(*) n
              FROM ovst_sks_stm_item_ma
             WHERE dttran::date BETWEEN ? AND ?
               AND TRIM(COALESCE(fund,'')) <> 'CIPN'");
        $st->execute([$d1, $d2]);
        $r = $st->fetch();
        $out['ocs_opd'] = ['amount' => (float)$r['a'], 'cases' => (int)$r['n']];
    } catch (Throwable $e) { /* ยังไม่เคยนำเข้าใบแจ้งยอด = ไม่มีตาราง ปล่อยว่างไว้ */ }

    try {
        /* นับจากใบแจ้งยอดตรง ๆ เหมือน สกส. · CA ยังตัดออกเหมือนเดิม แต่ต้องตัดด้วย hn
           เพราะแถวในใบแจ้งยอดไม่มี vn ให้ใช้ (hx_sss_ca_exclude ใช้ vn) */
        $st = $pdo->prepare("
            SELECT COALESCE(SUM(amount),0) a, COUNT(*) n
              FROM ovst_sss_stm_item_ma i
             WHERE i.dttran::date BETWEEN ? AND ?
               AND NOT EXISTS (SELECT 1 FROM clinicmember cm
                                 JOIN clinic cl ON cl.clinic = cm.clinic
                                WHERE cm.hn = i.hn AND cl.hosxp_clinic_type_id = 7)");
        $st->execute([$d1, $d2]);
        $r = $st->fetch();
        $out['sss_opd'] = ['amount' => (float)$r['a'], 'cases' => (int)$r['n']];
    } catch (Throwable $e) { }

    /**
     * ข้าราชการ IPD - ใบแจ้งยอด สกส. ใบเดียวกัน แยกด้วย fund='CIPN'
     * ฝั่ง IPD ไม่มีคิว billtran_list ให้จับคู่รายใบ จึงรวมตามวันบริการ
     */
    try {
        $st = $pdo->prepare("SELECT COALESCE(SUM(amount),0) a, COUNT(*) n FROM ovst_sks_stm_item_ma
                             WHERE TRIM(COALESCE(fund,'')) = 'CIPN'
                               AND dttran::date BETWEEN ? AND ?");
        $st->execute([$d1, $d2]);
        $r = $st->fetch();
        $out['ocs_ipd'] = ['amount' => (float)$r['a'], 'cases' => (int)$r['n']];
    } catch (Throwable $e) { }
    /**
     * ประกันสังคม IPD - ผูกกับ "วันจำหน่าย" ให้ตรงกับที่เรานับเคส IPD
     * reimb = เงินที่จ่ายคืน / copay = ส่วนที่คนไข้ร่วมจ่าย (ไม่ใช่เงินที่เราได้)
     *
     * ***เดือนต้องใช้วันจำหน่ายของ ipt ไม่ใช่ของใบแจ้งยอด***
     * (mazza 11 ธ.ค. 2569 "ทำไมยอดไม่ได้รับเงินถึงติดลบครับ เดือน ก.ย." แล้วสั่งว่า
     *  "จริง ๆ มันต้องทำให้ถูกนะครับ")
     * ก.ย. 69 ใบแจ้งยอดมี 690 ใบที่ datedsc อยู่ในเดือน แต่ 197 ใบในนั้น ipt.dchdate
     * ไม่ได้อยู่ใน ก.ย. เงินจึงไปเกาะเดือนที่ฐานเคสของเราไม่มีใบนั้น ช่อง
     * "ยังไม่ได้รับเงิน" ที่เป็นเศษที่เหลือ (ยอดลูกหนี้ - ได้รับ - ยังไม่ส่ง - รอแก้ C)
     * จึงติดลบ -4.12 ล้าน  AN ที่ไม่มีใน ipt (ก.ย. 2 ใบ) ใช้วันของใบแจ้งยอดไปตามเดิม
     *
     * ***ตัด CA ให้เหมือนฝั่งผู้ป่วยนอก*** ปกส. CA เบิกคนละช่องทาง (clinic type 7)
     * ฝั่ง OPD กับชุด "ส่งแล้ว" (hx_sss_ca_exclude) ตัดอยู่แล้ว ฝั่ง IPD ไม่ได้ตัด
     * กองเดียวกันแต่สองฝั่งคนละเกณฑ์ - ก.ย. มี CA 109 ใบ 2.81 ล้าน ที่ไม่เคยอยู่ใน
     * ฐานกอง ปกส. ของเราแต่ไปบวกอยู่ในช่อง "ได้รับเงิน"
     *
     * วัดก่อน-หลังไว้แล้ว (ช่องยังไม่ได้รับเงิน): ส.ค. -5.03 -> -1.31 ·
     * ก.ย. -4.12 -> +0.94 · ต.ค. -3.03 -> +0.90 · พ.ย. -0.68 -> 0.00
     * ***ส.ค. ยังติดลบ -1.31*** วัดแล้วไม่ใช่เพราะ DRG จ่ายเกิน (ใบที่ได้เกินหนี้ตัวเอง
     * มีแค่ 33 ใบ 174,717.46) แต่เพราะ 287 ใบที่ ปกส. จ่ายมามีหนี้รวม 12.47 ล้าน
     * ขณะที่ฐาน ปกส. IPD ส.ค. ที่เรานับได้มีแค่ 9.82 ล้าน - ยังมีใบที่ได้เงินแล้วแต่
     * เกณฑ์ฐานของเดือนนั้นไม่รับเข้า (10 ใบสิทธิไม่ใช่ ปกส. 0.20 ล้าน + ที่เหลือเป็น
     * ใบสิทธิ ปกส. ที่ไม่ผ่านเกณฑ์ฐาน) ส.ค. เป็นเดือน go-live เริ่ม 8 ส.ค. ข้อมูลไม่เต็มเดือน
     * ***ยังไม่ได้แก้ส่วนนี้*** ต้องแตะเกณฑ์ฐานกอง ซึ่งขยับตัวเลขทุกกอง - รอ mazza สั่ง
     *
     * ***ไม่ได้กรองด้วยสิทธิ ipt.pttype*** ลองแล้วได้เพิ่มแค่ ก.ย. +0.94 -> +1.26
     * แต่ต้องทิ้งเงินที่ ปกส. จ่ายมาจริงให้ใบที่สิทธิใน HOSxP เป็นบัตรทอง/ชำระเงินเอง
     * (ก.ย. 175 ใบ) ซึ่งขัดกับหลักของแฟ้มนี้ว่าใบแจ้งยอดคือเงินที่ได้รับจริง
     */
    try {
        $sCol = ct_setting('ipd_date') === 'regdate' ? 'dateadm' : 'datedsc';
        $iCol = ct_setting('ipd_date') === 'regdate' ? 'regdate' : 'dchdate';
        $st = $pdo->prepare("
            SELECT COALESCE(SUM(s.reimb),0) a, COUNT(*) n
              FROM cipn_stm_item_ma s
              LEFT JOIN ipt i ON i.an = s.an
             WHERE COALESCE(i.$iCol, s.$sCol::date) BETWEEN ? AND ?
               AND NOT EXISTS (SELECT 1 FROM clinicmember cm
                                 JOIN clinic cl ON cl.clinic = cm.clinic
                                                AND cl.hosxp_clinic_type_id = 7
                                WHERE cm.hn = COALESCE(i.hn, s.hn))");
        $st->execute([$d1, $d2]);
        $r = $st->fetch();
        $out['sss_ipd'] = ['amount' => (float)$r['a'], 'cases' => (int)$r['n']];
    } catch (Throwable $e) { }

    /* UC อยู่คนละฐาน - SQLite ของ fdh_claim ที่เครื่อง 106 ต่อท้ายเข้ามา */
    foreach (hx_fdh_stm_received($d1, $d2) as $fc => $v) $out[$fc] = $v;

    return $out;
}

/**
 * ตัวเลขสดรายเดือนของกองที่มีแอปส่งออกเป็นเจ้าของข้อมูล (ข้าราชการ OPD / ประกันสังคม OPD)
 *
 * ***ทำไมต้องมีตัวนี้*** หน้า present.php อ่านจาก SQLite ที่ cron คำนวณไว้ ซึ่งจำเป็น
 * สำหรับ UC/อปท. (ต้องไล่นับ visit ระดับแสน ใช้ 157-457 วินาทีต่อเดือน) แต่สองกองนี้
 * อ่านจากตารางพักของแอปส่งออกซึ่งเล็กและมี index อยู่แล้ว ดึงสดใช้ไม่ถึงวินาที
 * พอ cache ไว้เลยกลายเป็นว่าน้องกดส่งแล้วตัวเลขบนสไลด์ไม่ขยับจนกว่าจะกด APPLY
 * (mazza 1 พ.ย. 2569 "ทำไม claim_track ถึงไม่ได้ตัวเลขจริง ๆ เหมือน app SSOP Export")
 *
 * ***ไม่รวม "ได้รับเงินแล้ว" (STM)*** hx_stm_received ใช้ 40 วินาที เอาเข้าหน้าเว็บไม่ได้
 * และใบแจ้งยอดเข้าเป็นงวด ไม่ได้เปลี่ยนรายชั่วโมง ใช้ค่าจาก cache ต่อไปไม่เสียหาย
 *
 * นิยามทุกช่องตรงกับ hx_app_basis() + hx_c_open() เป๊ะ ***แก้ที่นั่นต้องมาแก้ที่นี่ด้วย***
 *
 * @return array ['YYYY-MM' => ['ocs_opd'|'sss_opd' => [คอลัมน์สถานะ]]]
 */
/**
 * ผลตอบกลับ REP ของ UC OPD แยกรายเดือน - สำหรับ "ดึงสด" ตอนเปิดหน้าเว็บ
 *
 * ***ทำไมต้องมี*** UC เป็นกองที่ sync ไว้ใน SQLite (นับ visit ระดับแสน ใช้หลายร้อยวินาที
 * ต่อเดือน เอามาดึงสดไม่ได้) แต่พอนำเข้าไฟล์ REP ใหม่แล้วตัวเลขบนสไลด์ไม่ขยับจนกว่าจะ
 * กด APPLY ซึ่งเป็นปัญหาเดียวกับที่ mazza เคยติงเรื่อง ขรก./ปกส. (1 พ.ย. 2569)
 * คิวรีนี้ตั้งต้นจากตาราง REP ซึ่งเล็ก จึงดึงสดได้โดยไม่กวนฐาน
 *
 * ***คืนเฉพาะช่องผลตรวจ*** ไม่แตะ cases_total / cases_sent ที่ sync คำนวณไว้
 * ให้ present.php ทับเฉพาะช่องเหล่านี้แล้วปล่อยช่องอื่นตามเดิม
 *
 * ***กฎกองทุนคิดครั้งเดียวทั้งช่วง*** hx_rule_cond ของ uc ไม่ได้ผูกกับวันที่
 * (เป็น EXISTS fdh_claim_status + visit_pttype.request_funds) ถ้าวันหนึ่งกฎเปลี่ยนไป
 * ผูกวันที่เมื่อไหร่ ***ต้องกลับมาแยกคิวรีรายเดือน*** ไม่งั้นเดือนท้าย ๆ จะเพี้ยน
 */
function hx_uc_rep_by_month(string $d1, string $d2): array
{
    if (!hx_table_exists('rep_eclaim_detail')) return [];

    $pdo = hx();
    $sql = "
      WITH rep AS (
        SELECT DISTINCT ON (d.vn) d.vn,
               CASE WHEN TRIM(COALESCE(d.error_code,'')) = '-' THEN 'Y'
                    WHEN TRIM(COALESCE(d.error_code,'')) = ''  THEN ''
                    ELSE 'N' END AS st
        FROM rep_eclaim_detail d
        WHERE COALESCE(TRIM(d.vn),'') <> ''
        ORDER BY d.vn, d.rep_eclaim_detail_rep_no DESC, d.rep_eclaim_detail_id DESC
      ),
      ucv AS (
        SELECT to_char(o.vstdate,'YYYY-MM') AS mo, rep.vn, rep.st
        FROM rep
        JOIN ovst o   ON o.vn = rep.vn
        JOIN pttype p ON TRIM(p.pttype) = TRIM(o.pttype)
        WHERE TRIM(COALESCE(p.hipdata_code,'')) = 'UCS'
          AND COALESCE(TRIM(p.sent_opd),'') <> ''
          AND COALESCE(o.an,'') = ''
          AND o.vstdate BETWEEN ? AND ?
          " . hx_rule_cond('uc', 'o', $d1, $d2) . "
      ),
      fdh AS (
        SELECT c.vn, SUM(COALESCE(c.fdh_act_amt,0)) AS amt
        FROM fdh_claim_status c GROUP BY c.vn
      ),
      q AS (
        SELECT ucv.mo, ucv.st,
               COALESCE(NULLIF(fdh.amt,0),
                        (SELECT SUM(CASE WHEN i.paidst='02' THEN i.sum_price ELSE 0 END)
                           FROM opitemrece i WHERE i.vn = ucv.vn), 0) AS amt
        FROM ucv LEFT JOIN fdh ON fdh.vn = ucv.vn
      )
      SELECT mo,
             COUNT(*) FILTER (WHERE st='Y')             AS cases_pass,
             COALESCE(SUM(amt) FILTER (WHERE st='Y'),0) AS amount_pass,
             COUNT(*) FILTER (WHERE st='N')             AS cases_c,
             COALESCE(SUM(amt) FILTER (WHERE st='N'),0) AS amount_c
      FROM q GROUP BY mo";

    $st = $pdo->prepare($sql);
    $st->execute([$d1, $d2]);
    $out = [];
    foreach ($st->fetchAll() as $r) {
        $out[$r['mo']] = [
            'cases_pass'    => (int)$r['cases_pass'],
            'amount_pass'   => (float)$r['amount_pass'],
            'cases_c'       => (int)$r['cases_c'],
            'amount_c'      => (float)$r['amount_c'],
            'cases_c_open'  => (int)$r['cases_c'],
            'amount_c_open' => (float)$r['amount_c'],
        ];
    }
    return $out;
}
function hx_live_by_month(string $d1, string $d2): array
{
    $pdo = hx();
    $out = [];

    /* ข้าราชการ OPD : ส่งเบิก = มีประวัติใน ovst_sks_sent_ma (เกณฑ์เดียวกับ CSOP Export) */
    $sql = [
      'ocs_opd' => "
        SELECT to_char(b.dttran,'YYYY-MM') mo,
          COUNT(*)                                                                       AS cases_total,
          COALESCE(SUM(b.claimamt),0)                                                    AS amount_hosxp,
          COUNT(*) FILTER (WHERE sent.ok)                                                AS cases_sent,
          COALESCE(SUM(b.claimamt) FILTER (WHERE sent.ok),0)                             AS amount_sent,
          COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y')                    AS cases_pass,
          COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y'),0) AS amount_pass,
          COUNT(*) FILTER (WHERE sent.ok AND TRIM(COALESCE(b.process_ok,'')) NOT IN ('Y','N'))
                                                                                         AS cases_check,
          COALESCE(SUM(b.claimamt) FILTER (WHERE sent.ok
                      AND TRIM(COALESCE(b.process_ok,'')) NOT IN ('Y','N')),0)           AS amount_check,
          COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='N')                    AS cases_c_open,
          COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='N'),0) AS amount_c_open
        FROM ovst_sks_billtran_list_ma b
        LEFT JOIN LATERAL (SELECT TRUE AS ok WHERE EXISTS
               (SELECT 1 FROM ovst_sks_sent_ma s WHERE s.invno::text = b.invno::text)) sent ON TRUE
        WHERE b.dttran::date BETWEEN ? AND ?
          AND COALESCE(TRIM(b.process_ok),'') <> 'X'
        GROUP BY 1",

      /* ประกันสังคม OPD : ส่งเบิก = process_ok อยู่ใน S/Y/N (เกณฑ์เดียวกับ SSOP Export) */
      'sss_opd' => "
        SELECT to_char(b.dttran,'YYYY-MM') mo,
          COUNT(*)                                                                       AS cases_total,
          COALESCE(SUM(b.claimamt),0)                                                    AS amount_hosxp,
          COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,'')) IN ('S','Y','N'))       AS cases_sent,
          COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,'')) IN ('S','Y','N')),0)
                                                                                         AS amount_sent,
          COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y')                    AS cases_pass,
          COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='Y'),0) AS amount_pass,
          COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='S')                    AS cases_check,
          COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='S'),0) AS amount_check,
          COUNT(*) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='N')                    AS cases_c_open,
          COALESCE(SUM(b.claimamt) FILTER (WHERE TRIM(COALESCE(b.process_ok,''))='N'),0) AS amount_c_open
        FROM ovst_sss_billtran_list_ma b
        WHERE b.dttran::date BETWEEN ? AND ?
          AND COALESCE(TRIM(b.process_ok),'') <> 'X'
          AND " . hx_sss_ca_exclude('b') . "
        GROUP BY 1",
    ];

    foreach ($sql as $fc => $q) {
        $st = $pdo->prepare($q);
        $st->execute([$d1, $d2]);
        foreach ($st->fetchAll() as $r) {
            $mo = $r['mo'];
            unset($r['mo']);
            foreach ($r as $k => $v) $r[$k] = strpos($k, 'cases') === 0 ? (int)$v : (float)$v;
            $out[$mo][$fc] = $r;
        }
    }

    /**
     * UC OPD - ทับเฉพาะช่องผลตรวจด้วย REP สด
     * ***แยก try/catch*** ถ้าคิวรีนี้ช้าหรือล้ม ต้องไม่ลากให้ ขรก./ปกส. ร่วงไปด้วย
     * (present.php ตั้ง statement_timeout 5 วินาทีไว้ครอบทั้งบล็อกดึงสด)
     */
    /**
     * ***UC / อปท. เลิกดึงสดตั้งแต่ 3 พ.ย. 2569***
     *
     * กล่อง 2 มีนิยามของตัวเองแล้ว (hx_box2 = เป็นลูกหนี้ + มีร่องรอยส่งจริง)
     * และกล่อง 3-6 ต้องเป็นลูกย่อยของกล่อง 2 ซึ่งไล่รายใบได้เฉพาะตอน sync (~200 วินาที)
     * ถ้าปล่อยให้ดึงสดมาทับ จะได้ชุดที่ไม่ผ่านตัวกรองของกล่อง 2 แล้วเลขไม่บวกกลับ
     * (ส.ค. 69 วัดได้ว่าเกินกล่อง 2 อยู่ UC OPD 715 · UC IPD 170 · อปท. OPD 10 ราย)
     *
     * ข้าราชการกับประกันสังคมยังดึงสดเหมือนเดิม - อ่านตารางพักของแอปส่งออกตรง ๆ
     * ชุดเดียวกับที่ sync ใช้ จึงไม่มีปัญหาเรื่องฐานไม่ตรงกัน
     *
     * ฐานที่ยังไม่เคยนำเข้า REP/STM (ชุดพกพา / โรงพยาบาลอื่น) ใช้ทางเดิมต่อไป
     */
    if (!hx_uct_ready()) {
        try {
            foreach (hx_uc_rep_by_month($d1, $d2) as $mo => $v) {
                $out[$mo]['uc_opd'] = ($out[$mo]['uc_opd'] ?? []) + [];
                foreach ($v as $k => $x) $out[$mo]['uc_opd'][$k] = $x;
            }
        } catch (Throwable $e) { /* คิวรีช้าหรือยังไม่มีตาราง - ใช้ค่าจาก sync ต่อไป */ }
    }

    return $out;
}

/**
 * จำนวน visit ปกส. OPD ที่เป็นคนไข้คลินิกมะเร็ง (CA) - เอาไว้ "หักทิ้ง" ไม่ใช่เอาไปนับ
 *
 * ***CA ไม่ใช่ "เคสที่ไม่ต้องเบิก"*** มันต้องเบิก แค่คนละช่องทาง จึงห้ามไปกองรวม
 * กับ cases_nopay (ไม่มีค่าใช้จ่าย / จ่ายเอง / ปิดเคส) ซึ่งจะกลายเป็นติดป้ายผิด
 * (mazza 1 พ.ย. 2569 "เอาออกไปจากที่จะนำเสนอ ให้น้องไปส่งเอง" + "เราไม่เอามานับ")
 *
 * ตัดออกจากตัวหารตั้งแต่ต้น CA จึงไม่โผล่ที่ไหนเลยบนสไลด์ ปกส.
 * ใช้เกณฑ์เดียวกับ hx_sss_ca_exclude() เป๊ะ ***แก้ที่นั่นต้องมาแก้ที่นี่ด้วย***
 *
 * @return array ['cases' =>, 'amount' =>]
 */
function hx_sss_ca_visits(string $d1, string $d2): array
{
    try {
        $st = hx()->prepare("
          WITH v AS (
            SELECT o.vn
            FROM ovst o
            JOIN pttype p ON TRIM(p.pttype) = TRIM(o.pttype)
            WHERE o.vstdate BETWEEN ? AND ?
              AND COALESCE(o.an,'') = ''
              AND TRIM(COALESCE(p.hipdata_code,'')) = 'SSS'
              AND COALESCE(TRIM(p.sent_opd),'') <> ''
              AND EXISTS (SELECT 1 FROM clinicmember cm
                          JOIN clinic cl ON cl.clinic = cm.clinic AND cl.hosxp_clinic_type_id = 7
                          WHERE cm.hn = o.hn)
          )
          SELECT COUNT(*) n,
                 COALESCE((SELECT SUM(r.sum_price) FROM opitemrece r
                           WHERE r.vn IN (SELECT vn FROM v) AND COALESCE(r.an,'') = ''),0) a
          FROM v");
        $st->execute([$d1, $d2]);
        $r = $st->fetch();
        return ['cases' => (int)$r['n'], 'amount' => (float)$r['a']];
    } catch (Throwable $e) {
        return ['cases' => 0, 'amount' => 0.0];
    }
}
