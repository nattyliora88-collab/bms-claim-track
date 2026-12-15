<?php
/**
 * present.php - สไลด์นำเสนอผู้บริหาร "กองทุนละหน้า"
 *
 * ทำไมแยกจาก index.php / compare.php: สองหน้านั้นเป็นหน้าทำงาน มีตัวกรอง ปุ่มดึงข้อมูล
 * และตารางเต็มทุกช่อง เอาขึ้นจอโปรเจกเตอร์แล้วอ่านไม่ทัน
 *
 * ***หน้านี้ต้องดูแวบเดียวรู้เรื่อง*** (mazza 1 พ.ย. 2569 "ตัวเลขมันลายตา")
 * รอบแรกใส่การ์ด 5 ใบ + กราฟ 4 ชุด + ตารางเต็มไว้ทุกสไลด์ = 40 กว่าตัวเลขต่อหน้า
 * รอบนี้ตัดเหลือ "เลขใหญ่ตัวเดียวที่ต้องจำ + เลขประกอบ 3 ตัว + แท่ง 3 เดือน 1 ชุด"
 * ของที่ตัดออกไม่ได้หายไปไหน อยู่ที่ index.php กับ compare.php ครบอยู่แล้ว
 * ***อยากเพิ่มอะไรให้ไปเพิ่มหน้านั้น ไม่ใช่ยัดกลับเข้ามาที่นี่***
 * ดู [[feedback-dashboard-keep-it-simple]]
 *
 * ***ตัวเลขทั้งหมดอ่านจาก SQLite ที่ sync ไว้ ไม่ยิง HOSxP เลย***
 * เปิดกลางที่ประชุมต้องขึ้นทันที ไม่ใช่รอ 137 วินาทีแล้วค้างทั้งห้อง
 *
 * ***ตัวชี้วัดหลักคือ "อัตราผ่าน จากเคสที่รู้ผลแล้ว" = ผ่าน / (ผ่าน + ติด C)***
 * ไม่ใช่ ผ่าน / ส่งเบิก แบบ compare.php เพราะฐาน "ส่งเบิก" รวมเคสที่ปลายทางยังไม่ตอบกลับ
 * เดือนที่กองรอผลเยอะจึงถูกกดให้ดูแย่เอง - 31 ต.ค. 2569 วัดได้ว่าฐานเดิมทำให้ ต.ค. ได้
 * 87.3% ส่วน ก.ย. ได้ 55.7% ต่างกัน 31.6 จุด ทั้งที่ ก.ย. แค่ยังไม่มีไฟล์ตอบกลับ UC
 *
 * พิมพ์ออกมาได้ PDF หน้าละกองทุนเลย (ทุกสไลด์อยู่ใน DOM ตลอด ซ่อนด้วย CSS เท่านั้น)
 */
@set_time_limit(0);

require_once __DIR__ . '/lib/auth.php';
auth_require();
require_once __DIR__ . '/lib/db.php';
require_once __DIR__ . '/lib/grid.php';

$pdo      = ct_db();
$hospital = ct_setting('hospital_name');
$months   = $pdo->query("SELECT * FROM months WHERE date_from <> '' ORDER BY sort_key")->fetchAll();

/** เดือนที่มีข้อมูลจริง (เดือนอนาคตที่ยังว่างไม่ต้องเอามาโชว์) */
$usable = [];
foreach ($months as $m) {
    $rows = ct_month_rows($pdo, (int)$m['id']);
    $s    = ct_sum_rows($rows);
    if ($s['cases_total'] > 0 || $s['cases_sent'] > 0) {
        /* เวอร์ชันโค้ดที่ใช้ดึงเดือนนี้ - ไว้เตือนว่าเลขบนจอเป็นนิยามชุดเก่าหรือเปล่า */
        $usable[$m['code']] = $m + ['sum' => $s, 'rows' => $rows,
                                    'calcv' => ct_month_calc_version($pdo, (int)$m['id'])];
    }
}
$codes = array_keys($usable);

if (!$codes) {
    echo '<!doctype html><meta charset="utf-8"><div style="font:16px system-ui;padding:48px">'
       . '<h2>ยังไม่มีข้อมูล</h2><p>กด "ดึงจาก HOSxP" ที่หน้าหลักก่อนครับ</p>'
       . '<p><a href="index.php">กลับหน้าหลัก</a></p></div>';
    exit;
}

/**
 * ***ดึงสดจาก HOSxP เฉพาะกองที่มีแอปส่งออกเป็นเจ้าของข้อมูล*** (ข้าราชการ OPD / ประกันสังคม OPD)
 *
 * กองอื่นยังอ่านค่าที่ cron คำนวณไว้เหมือนเดิม เพราะต้องไล่นับ visit ระดับแสน
 * (157-457 วินาทีต่อเดือน) เปิดกลางห้องประชุมไม่ได้
 * สองกองนี้อ่านตารางพักของแอปส่งออก ดึงสดทั้ง 4 เดือนใช้ 0.9 วินาที จึงไม่มีเหตุผลจะ cache
 *
 * ***ล้มแล้วต้องไม่พังทั้งหน้า*** ต่อ HOSxP ไม่ได้ / ช้าเกินกำหนด ให้ใช้ค่าใน SQLite ต่อ
 * แล้วขึ้นป้ายบอกเวลาที่ข้อมูลหยุดอยู่ ห้ามปล่อยให้หน้าค้างตอนนำเสนอ
 * เช็ค socket ก่อน 1.5 วินาที เพราะ PDO ตั้ง connect timeout 15 วินาที ซึ่งนานเกินไป
 *
 * "ได้รับเงินแล้ว" (STM) ไม่ดึงสด - hx_stm_received ใช้ 40 วินาที และเข้าเป็นงวด ไม่ต้องสด
 */
/** ยกตัวหารให้ไม่น้อยกว่ายอดส่งเบิกที่ดึงสดมา - ดูเหตุผลที่ ct_compute (ตาข่ายกันพลาด) */
function ct_live_floor(array &$row): void {
    $row['cases_total']  = max((float)$row['cases_total'],  (float)$row['cases_sent']);
    $row['amount_hosxp'] = max((float)$row['amount_hosxp'], (float)$row['amount_sent']);
}
$liveAt = '';
$live   = [];
try {
    require_once __DIR__ . '/lib/hosxp.php';
    $reach = false;
    if (defined('HX_HOST') && defined('HX_PORT')) {
        $fp = @fsockopen(HX_HOST, (int)HX_PORT, $eno, $estr, 1.5);
        if ($fp) { $reach = true; fclose($fp); }
    }
    if ($reach) {
        $pdoH = hx();
        $pdoH->exec("SET statement_timeout = 5000");   // กันคิวรีช้าลากหน้าเว็บ
        $lo = min(array_map(fn($c) => $usable[$c]['date_from'], $codes));
        $hi = max(array_map(fn($c) => $usable[$c]['date_to'],   $codes));
        $raw = hx_live_by_month($lo, $hi);
        // คีย์ที่ได้เป็น ค.ศ. YYYY-MM ต้องแปลงเป็นรหัสเดือนของแอป (พ.ศ.)
        foreach ($codes as $c) {
            $k = substr($usable[$c]['date_from'], 0, 7);
            if (isset($raw[$k])) $live[$c] = $raw[$k];
        }
        if ($live) $liveAt = date('H:i');
    }
} catch (Throwable $e) { $live = []; $liveAt = ''; }

if ($live) {
    foreach ($usable as $mc => &$U) {
        foreach ($U['rows'] as &$R) {
            $fc = $R['fund']['code'];
            if (!isset($live[$mc][$fc])) continue;
            foreach ($live[$mc][$fc] as $k => $v) $R[$k] = $v;
            ct_live_floor($R);
            ct_derive_wait($R);
            /**
             * UC เอาผล REP สดมาทับ ช่อง "รอตอบ REP" ที่ sync ไว้จึงเก่า ต้องคิดใหม่
             * ***ยกเว้นกองที่อ่านตารางผล REP/STM รายเคส*** ตัวนั้นให้ "รอตอบ" มาตรง ๆ
             * จาก stage='sent' แล้ว ถ้ามาคิดเป็นเศษที่เหลืออีกจะทับของจริงทิ้ง
             */
            if ($fc === 'uc_opd' && empty($R['uct'])) ct_derive_check($R);
        }
        unset($R);
        $U['sum'] = ct_sum_rows($U['rows']);
    }
    unset($U);
}
/**
 * เดือนที่นำเสนอ - ไม่ได้ระบุมา = ***เดือนล่าสุดที่ปิดแล้ว*** ไม่ใช่เดือนล่าสุดที่มีข้อมูล
 *
 * 1 พ.ย. 2569 เจอตอนเปิดบนเครื่อง 103: cron ดึง พ.ย. ไปแล้วตั้งแต่วันแรกของเดือน
 * หน้าเลยเปิดมาเป็น "พ.ย. 69 ยอด 0.0 ล้านบาท" ซึ่งเอาขึ้นจอประชุมไม่ได้เลย
 * เดือนที่เพิ่งเริ่มยังไม่มีอะไรให้พูด ต้องเด้งไปเดือนที่จบแล้วเป็นค่าตั้งต้น
 * (ยังกดปุ่มเลือกเดือนที่กำลังเดินอยู่ได้ตามปกติ)
 */
$today  = date('Y-m-d');
$ended  = array_values(array_filter($codes, function ($c) use ($usable, $today) {
    return $usable[$c]['date_to'] < $today;
}));
$defCode = $ended ? end($ended) : end($codes);
$code = (isset($_GET['m']) && isset($usable[$_GET['m']])) ? $_GET['m'] : $defCode;
$cur  = $usable[$code];
$i    = array_search($code, $codes, true);
$prev = $i > 0 ? $usable[$codes[$i - 1]] : null;

/** 3 เดือนล่าสุดนับถึงเดือนที่เลือก (ใช้กับแท่งแนวโน้มทุกสไลด์) */
$trio = array_slice(array_slice($codes, 0, $i + 1), -3);

$S = $cur['sum'];
$P = $prev ? $prev['sum'] : null;

$pct = function ($a, $b) { return $b > 0 ? round($a * 100 / $b, 1) : null; };

/**
 * ฐานขั้นต่ำก่อนจะยอมประกาศอัตราผ่าน
 *
 * ***ต้องมีทั้งสองเงื่อนไข*** ไม่งั้นได้ตัวเลขที่ถูกเลขคณิตแต่ผิดความหมาย
 * 31 ต.ค. 2569: UC IPD ส.ค. ส่งไป 3,008 ราย รู้ผลแค่ 1 ราย (ติด C) อีก 3,007 รอผล
 * คิดตรง ๆ ได้ 0% ซึ่งอ่านว่า "ตกหมดทั้งกอง" ทั้งที่ความจริงคือยังไม่รู้ผลเลย
 */
const CT_RATE_MIN_N   = 20;     // รู้ผลอย่างน้อยกี่ราย
const CT_RATE_MIN_FRC = 0.05;   // และต้องเป็นอย่างน้อยกี่ส่วนของที่ส่งไป

/** อัตราผ่านของแถวใด ๆ (กองทุนเดียวหรือยอดรวมก็ได้) จากฐาน "เคสที่รู้ผลแล้ว" */
$rate = function (array $r) use ($pct) {
    $known = $r['cases_pass'] + $r['cases_c'];
    if ($known < CT_RATE_MIN_N) return null;
    if ($r['cases_sent'] > 0 && $known / $r['cases_sent'] < CT_RATE_MIN_FRC) return null;
    return $pct($r['cases_pass'], $known);
};

/** ทำไมถึงยังไม่มีอัตราผ่านให้ดู - ใช้เขียนป้ายแทนตัวเลข */
$rateWhy = function (array $r) {
    if ($r['cases_sent'] <= 0) return 'ยังไม่ได้ส่ง';
    if ($r['cases_pass'] + $r['cases_c'] <= 0) return 'รอผลทั้งหมด';
    return 'รู้ผลยังน้อย';
};
/** เคสที่ส่งไปแล้วแต่ปลายทางยังไม่ตอบกลับ */
$waitOf = function (array $r) { return max(0, $r['cases_sent'] - $r['cases_pass'] - $r['cases_c']); };

$passPct = $rate($S);
$waitN   = $waitOf($S);

/** ความสดของตัวเลข */
$msum   = ct_months_summary($pdo, [(int)$cur['id']]);
$synced = $msum['updated_at'] ?: (string)($pdo->query("SELECT MAX(ran_at) FROM sync_log")->fetchColumn() ?: '');
$stale  = $synced !== '' && strtotime($synced) < strtotime('-3 days');

/**
 * ***ยังไม่ปิดรอบ -> ส่วนต่างเชิงปริมาณห้ามลงสี***
 *
 * "สิ้นเดือนแล้ว" ไม่เท่ากับ "ส่งเบิกครบแล้ว" การส่งตามหลังวันจำหน่ายเป็นเดือน
 * 1 พ.ย. 2569 เจอตอนทดสอบ: ต.ค. เพิ่งปิดไปวันเดียว ระบบถือว่าปิดแล้วเลยขึ้น
 * -3,927 ราย สีแดงเต็มการ์ด ทั้งที่เคลม ต.ค. ยังทยอยส่งอีกเป็นเดือน
 * เลยใช้เกณฑ์เดียวกับ compare.php คือต้องพ้นสิ้นเดือนมา CT_SETTLE_DAYS วัน
 *
 * ส่วน "อัตราผ่าน" ไม่ต้องรอ เพราะฐานเป็นเคสที่รู้ผลแล้ว ไม่ขึ้นกับว่าส่งครบหรือยัง
 */
const CT_SETTLE_DAYS = 45;

$running  = $cur['date_to'] >= date('Y-m-d');
$daysPast = (int)((strtotime(date('Y-m-d')) - strtotime($cur['date_to'])) / 86400);
$settled  = !$running && $daysPast >= CT_SETTLE_DAYS;
$cmpQty   = $settled;

/** ป้ายบอกสถานะรอบ ติดไว้บนหัวทุกสไลด์ จะได้ไม่อ่านยอดผิด */
$stageTxt = $running  ? 'เดือนยังไม่ปิด'
          : ($settled ? '' : 'ปิดเดือนแล้ว ยังส่งเบิกตามหลัง');

/**
 * ***เส้นทางเงินต้องนับสะสมตั้งแต่วันเริ่มใช้ระบบ ไม่ใช่รายเดือน***
 * (mazza 1 พ.ย. 2569 "เริ่มนับตั้งแต่ 8 ส.ค. เป็นต้นมานะครับ")
 *
 * เหตุผลเชิงบัญชี: เงินที่ยังไม่ได้รับทบข้ามเดือนไปเรื่อย ๆ ดูรายเดือนจะไม่เห็นยอดค้างจริง
 * และยังกลบปัญหาการจับเดือนคลาดกันด้วย - ข้าราชการ OPD รายเดือน ก.ย. ได้รับ 23.0
 * แต่บันทึกว่าส่ง 13.3 (ติดลบ) พอรวมสะสมกลายเป็น ส่งเบิก 48.2 ได้รับ 48.0 ซึ่งสมเหตุผล
 * เพราะใบแจ้งยอดงวดหนึ่งจ่ายงานหลายเดือนปนกัน
 *
 * นับจากเดือนแรกที่มีข้อมูล ถึงเดือนที่กำลังเปิดดูอยู่ (ไม่ใช่ถึงปัจจุบันเสมอ)
 * เลือกดู ก.ย. ก็ได้ยอดสะสม ส.ค.+ก.ย. ไม่ใช่รวม ต.ค. เข้ามาด้วย
 */
$cumCodes = array_slice($codes, 0, $i + 1);
$cumIds   = [];
foreach ($cumCodes as $c) $cumIds[] = (int)$usable[$c]['id'];
$cumRows  = ct_months_rows($pdo, $cumIds);
$cumSum   = ct_sum_rows($cumRows);
/* ยอดสะสมต้องบวกจากเดือนที่ดึงสด ไม่ใช่ปล่อยให้อ่านค่าเก่าจาก SQLite */
if ($live) {
    foreach ($cumRows as &$CR) {
        $fc = $CR['fund']['code'];
        $agg = []; $hit = false;
        foreach ($cumCodes as $cc) {
            if (!isset($live[$cc][$fc])) continue;
            $hit = true;
            foreach ($live[$cc][$fc] as $k => $v) $agg[$k] = ($agg[$k] ?? 0) + $v;
        }
        if (!$hit) continue;
        foreach ($agg as $k => $v) $CR[$k] = $v;
        ct_live_floor($CR);
        ct_derive_wait($CR);
        if ($fc === 'uc_opd' && empty($CR['uct'])) ct_derive_check($CR);
    }
    unset($CR);
    $cumSum = ct_sum_rows($cumRows);
}
/* ยอดชำระเงินสะสมของช่วงเดียวกัน - ct_months_summary บวกให้ทุกเดือนที่ส่ง id ไป */
$msumC = ct_months_summary($pdo, $cumIds);
$cumBy    = [];
foreach ($cumRows as $cr) $cumBy[$cr['fund']['code']] = $cr;
// ป้ายต้องเป็น พ.ศ. แบบเดียวกับที่ใช้ทั้งระบบ - date() ให้ ค.ศ. ใช้วันที่ + ชื่อเดือนแรกแทน
$cumLabel = 'สะสม ' . (int)date('j', strtotime(ct_data_start())) . ' '
          . $usable[$codes[0]]['label'] . ' ถึงสิ้น ' . $cur['label'];

/** ค่าต่อกองทุนต่อเดือน - ใช้วาดแท่งแนวโน้มในสไลด์ของแต่ละกอง */
$byFund = [];
foreach ($trio as $c) {
    foreach ($usable[$c]['rows'] as $r) {
        $byFund[$r['fund']['code']][$c] = $r;
    }
}

/**
 * ลำดับสไลด์และปุ่มกองทุน - ***ต้องคงที่ทุกเดือน***
 *
 * เดิมเรียงตามยอดเงินที่ส่งเบิก ซึ่งสลับไปมาทุกเดือน ปุ่มตำแหน่งเดิมกลายเป็นคนละกอง
 * (mazza 1 พ.ย. 2569 "ทำไมเดือน ต.ค. เรียงปุ่มกองทุนไม่เหมือนกัน")
 * ตอนนำเสนอต้องกดสลับเดือนไปมา ถ้าปุ่มขยับทุกครั้งจะกดผิดและเสียจังหวะพูด
 *
 * ใช้ลำดับเดียวกับที่ตั้งไว้ในตาราง funds (ผู้ป่วยนอกก่อน แล้วผู้ป่วยใน ตาม sort_no)
 * ซึ่งเป็นลำดับเดียวกับหน้า index.php ด้วย คนใช้จะได้เห็นเรียงเหมือนกันทั้งระบบ
 *
 * ส่วนกราฟแท่งในหน้าภาพรวมยังเรียงตามยอดเงินเหมือนเดิม (ดู $chartFunds)
 * เพราะกราฟเรียงมาก-น้อยอ่านง่ายกว่า และไม่ใช่สิ่งที่ต้องกด
 */
$slideFunds = array_values(array_filter($cur['rows'], function ($r) {
    return $r['cases_total'] > 0 || $r['cases_sent'] > 0;
}));
usort($slideFunds, function ($a, $b) {
    $sa = $a['fund']['section'] === 'OPD' ? 0 : 1;
    $sb = $b['fund']['section'] === 'OPD' ? 0 : 1;
    if ($sa !== $sb) return $sa <=> $sb;
    return (int)$a['fund']['sort_no'] <=> (int)$b['fund']['sort_no'];
});

/**
 * ***หนึ่งกล่อง = หนึ่งกองทุน*** (mazza 4 พ.ย. 2569)
 * เดิมกองละ 2 กล่อง (UC OPD / UC IPD) ต้องกดไล่ทีละฝั่ง
 * ลำดับกล่องใช้ sort_no เดิม - UC / ข้าราชการ / ประกันสังคม / อปท. เหมือนหน้า index.php
 */
$fundKeyOf = function (string $code): string {
    $p = strrpos($code, '_');
    return $p === false ? $code : substr($code, 0, $p);
};
$slideGroups = [];
foreach ($slideFunds as $r) {
    $fk = $fundKeyOf((string)$r['fund']['code']);
    if (!isset($slideGroups[$fk]))
        $slideGroups[$fk] = ['name' => trim((string)preg_replace('~\s+(OPD|IPD)$~u', '',
                                               (string)$r['fund']['name'])),
                             'rows' => []];
    $slideGroups[$fk]['rows'][] = $r;
}
/** รหัสกอง -> เลขกล่อง (0 = ภาพรวม) */
$gIdx = []; $gn = 0;
foreach ($slideGroups as $fk => $G) $gIdx[$fk] = ++$gn;

/** สำหรับกราฟแท่งเท่านั้น - เรียงมาก ไป น้อย */
$chartFunds = $slideFunds;
usort($chartFunds, function ($a, $b) { return $b['amount_sent'] <=> $a['amount_sent']; });

$h = function ($s) { return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'); };

/**
 * ส่วนต่างจากเดือนก่อนแบบสั้นที่สุด เช่น "+408 จาก ก.ย. 69"
 * $upGood บอกว่า "เพิ่มขึ้น" แปลว่าดีไหม (ติด C เพิ่ม = แย่ ต้องแดง ไม่ใช่เขียว)
 * $colour=false -> เทาล้วน ใช้กับเดือนที่ยังไม่ปิด ซึ่งเทียบปริมาณกันตรง ๆ ไม่ได้
 */
function trend(?float $d, bool $upGood, bool $colour, string $prevLabel, int $dec = 0): string {
    if ($d === null) return '';
    $zero = $dec > 0 ? abs($d) < 0.05 : abs($d) < 0.5;
    if ($zero) return '<span class="t flat">เท่าเดิม</span>';
    $cls = !$colour ? 'flat' : ((($d > 0) === $upGood) ? 'up' : 'down');
    return '<span class="t ' . $cls . '">' . ($d > 0 ? '+' : '-') . number_format(abs($d), $dec)
         . '</span> <span class="t muted">จาก ' . htmlspecialchars($prevLabel, ENT_QUOTES, 'UTF-8') . '</span>';
}

/**
 * ***กองที่มี "ใบแจ้งยอด" ให้อ่านเงินที่ได้รับจริง*** ต้องตรงกับ hx_stm_received()
 * UC และ อปท. ไม่มีใบแจ้งยอดเลย -> ต้องขึ้นว่า "ไม่มีใบแจ้งยอด" ไม่ใช่ "ได้รับ 0 บาท"
 * สองอย่างนี้คนละความหมาย ถ้าโชว์ 0 ผู้บริหารจะอ่านว่าเบิกไปแล้วไม่ได้เงินสักบาท
 */
const CT_RECV_FUNDS = ['ocs_opd', 'ocs_ipd', 'sss_opd', 'sss_ipd'];

/**
 * เส้นทางเงินของแถวหนึ่ง: ส่งเบิก -> ผ่าน -> ได้รับเงิน -> รอเงิน -> ติด C
 *
 * ***"รอเงิน" เชื่อถือได้เฉพาะตอนที่ ได้รับ <= ส่งเบิก*** ฐานตัวเลขสองฝั่งไม่เท่ากัน:
 * "ส่งเบิก" ของเราคิดจากราคาใน HOSxP ส่วน "ได้รับ" คือยอดที่กองทุนจ่ายตามเกณฑ์ของเขา
 * 1 พ.ย. 2569 วัดได้ว่า ข้าราชการ OPD ก.ย. ได้รับ 23.0 ล้าน แต่เราบันทึกว่าส่ง 13.3 ล้าน
 * (ovst_sks_sent_ma บอกว่าส่งจริง 25.6 ล้าน -> ของเราต่ำไปเอง) ลบกันแล้วติดลบ
 * กรณีแบบนี้ไม่เดาเป็น 0 แต่ขึ้นธงให้ไปกระทบยอด
 *
 * @return array [sent, pass, recv|null, wait|null, cc, flag]
 */
function moneyflow(array $r): array {
    $code = $r['fund']['code'];
    $sent = (float)$r['amount_sent'];
    $pass = (float)$r['amount_pass'];
    $cc   = (float)$r['amount_c'];
    $recv = in_array($code, CT_RECV_FUNDS, true) ? (float)($r['amount_recv'] ?? 0) : null;

    $wait = null; $flag = '';
    if ($recv === null)            $flag = 'nostm';                 // ไม่มีใบแจ้งยอดให้ดูเลย
    elseif ($recv > $sent + 1000)  $flag = 'over';                  // ได้รับมากกว่าที่เราบันทึกว่าส่ง
    else                           $wait = max(0, $sent - $recv - $cc);
    return [$sent, $pass, $recv, $wait, $cc, $flag];
}
/**
 * สัดส่วนสถานะเคลม - 5 สถานะที่ "ไม่ซ้อนกันและรวมกันได้ยอดเต็มพอดี"
 *
 * แบบนี้ผู้บริหารอ่านแล้วไม่ตกหล่น เพราะทุกบาทอยู่ในกล่องใดกล่องหนึ่งเสมอ
 * (mazza 1 พ.ย. 2569 ส่งแบบจาก Auto Check In FDH Claim มาให้ทำตาม)
 *
 * ***ติด C ต้องใช้ "ยังค้าง" ไม่ใช่ "สะสม"*** ใบที่เคยติดแล้วแก้จนผ่านถูกนับเป็น "ผ่าน"
 * ไปแล้ว ถ้าเอายอดสะสมมาใส่ด้วยจะนับซ้ำ - 1 พ.ย. 2569 วัดได้ว่าเกินไป 7.91 ล้าน
 *
 * ***"รอตอบ REP" ใช้เงินจริงของเคสที่รอ ไม่ใช่เศษที่เหลือจากการลบ*** (mazza 2 พ.ย. 2569
 * "UC IPD 493 รายแต่ตั้ง 74 ล้าน" + "ทำไมไม่ทำให้ถูกหละครับ")
 *
 * ของเดิมเอา ส่งเบิก - ได้รับ - ผ่าน - ติด C แล้วโยนเศษทั้งหมดลงช่องนี้ เงินจึงบวกครบ 100%
 * แต่เลขที่ได้ไม่ใช่เงินของเคสที่รออยู่จริง เพราะแต่ละช่องคนละฐาน:
 *   ได้รับ = เงินที่โอนมาจริง · ผ่าน = ยอดอนุมัติ · ส่งเบิก = ยอดที่ รพ. เรียกเก็บ
 * ผู้ป่วยในจ่ายตาม DRG ไม่ได้จ่ายตามที่เรียกเก็บ ส่วนต่างจึงใหญ่มากและไปกองรวมอยู่ช่องนี้
 * (ส.ค. 69 UC IPD เคสที่รู้ผลแล้ว เรียกเก็บ 73.2 ล้าน ได้จริง 21.9 ล้าน ต่าง 48.9 ล้าน
 *  ทำให้ 493 รายที่รออยู่จริง 26.0 ล้าน กลายเป็น 74.9 ล้านบนจอ = รายละ 1.5 แสน)
 *
 * ของใหม่: ช่อง "รอตอบ REP" อ่าน amount_check (เคสที่ stage='sent' จริง ๆ)
 * ส่วนต่างที่เหลือแยกออกมาเป็นช่อง ***"ส่วนต่างตามเกณฑ์กองทุน"*** เงินยังบวกครบเท่าเดิม
 * แต่ไม่มีก้อนไหนถูกติดป้ายผิดอีก
 *
 * @return array รายการ [key, ชื่อ, สี, เงิน, เคส|null]
 */
function claimstates(array $r): array
{
    /* ป้ายช่อง "รอ" ขึ้นกับว่ากองนี้ส่งไปที่ใคร - แถวยอดรวมไม่มีคีย์ fund จึงต้อง ?? '' */
    $code  = (string)($r['fund']['code'] ?? '');
    $tot   = (float)$r['amount_hosxp'];
    $sent  = (float)$r['amount_sent'];
    $pass  = (float)$r['amount_pass'];
    $cOpen = (float)($r['amount_c_open'] ?? 0);

    /**
     * ***ห้าม clamp "ได้รับเงิน" ไม่ให้เกิน "ผ่าน"***
     * UC ไม่มีตารางผลตรวจรายเคส ช่อง "ผ่าน" จึงเป็น 0 ทั้งที่ สปสช. จ่ายมาแล้วจริง
     * 1 พ.ย. 2569 วัดได้ว่า UC IPD ส.ค.+ก.ย. ผ่าน 0.00 แต่ได้รับเงิน 20.85 ล้าน
     * clamp ที่ยอดรวมทำให้เงินจริงหายไป 11 ล้าน และ "ผ่านแล้วรอเงิน" กลายเป็น 0 ทั้งแถบ
     * clamp รายกองยิ่งหนัก หายไป 29 ล้าน
     *
     * เงินที่ได้รับเป็นข้อเท็จจริงจากใบแจ้งยอด เอาเป็นก้อนแรกที่หักออกจาก "ส่งเบิก"
     * ส่วน "ผ่านแล้วรอรับเงิน" คือส่วนที่รู้ว่าผ่านแล้วแต่เงินยังไม่มา = ผ่าน - ได้รับ
     * แล้วให้ "ส่งแล้วรอตรวจ" เป็นตัวปิดยอดเหมือนเดิม ทุกบาทจึงยังอยู่ในกล่องใดกล่องหนึ่ง
     */
    $recv  = min((float)($r['amount_recv'] ?? 0), $sent);
    $passw = max(0, $pass - $recv);
    /* เศษที่เหลือหลังหักก้อนที่รู้ผลแล้ว = ที่รอจริง + ส่วนต่างตามเกณฑ์กองทุน */
    $rest  = max(0, $sent - $recv - $passw - $cOpen);
    /* ***ที่รอจริง ต้องมาจากแหล่งเดียวกับจำนวนรายในช่องเดียวกัน*** (amount_check / cases_check)
       clamp ไม่ให้เกินเศษที่เหลือ กันกรณีแหล่งคนละฐานแล้วดันเกินยอดส่งเบิก */
    $wait  = min($rest, max(0, (float)($r['amount_check'] ?? 0)));
    /**
     * ***กล่อง "UC เหมาจ่ายรายหัว" อยู่นอกกล่องส่งเบิก*** (mazza 3 พ.ย. 2569 "นับทั้งหมดครับ")
     *
     * ใบพวกนี้ไม่ได้เบิกรายครั้ง เงินมาเป็นงบเหมาจ่ายรายหัวล่วงหน้าแล้ว จึงไม่ได้
     * ไปหักจากยอดส่งเบิก แต่เป็นก้อนแยกที่บวกอยู่ใน "ยอดใน HOSxP" ของกองนั้น
     *   ยอดใน HOSxP = ยอดส่งเบิก + กล่องนี้ + ไม่ประสงค์เบิก
     *
     * ของเดิมเอาเศษที่เหลือในกล่อง 2 มาเป็นเพดานของช่องนี้ ซึ่งทำให้ตัวเลขที่ขึ้นจอ
     * ไม่ใช่ขนาดจริงของก้อน (ส.ค. 69 ขึ้น 1,529 ใบ ทั้งที่ของจริง 32,599 ใบ)
     */
    $norep  = max(0, (float)($r['amount_norep'] ?? 0));
    $gap    = max(0, $rest - $wait);
    $notyet = max(0, $tot - $sent - $norep);

    $cRecv = (float)($r['cases_recv'] ?? 0);

    /**
     * ***ชื่อที่โชว์ ใช้ภาษา REP / STM ตามที่ทีมเคลมเรียกกันจริง*** (mazza 2 พ.ย. 2569)
     * REP = ไฟล์ตอบกลับผลตรวจรายเคส · STM = ใบแจ้งยอดโอนเงิน
     * ***คีย์ (ช่องแรก) ห้ามเปลี่ยน*** โค้ดที่อื่นอ้างด้วยคีย์ ไม่ได้อ้างด้วยชื่อ
     * ***ลำดับใน array นี้คือลำดับการหักยอด ไม่ใช่ลำดับที่โชว์*** ลำดับโชว์อยู่ที่ ct_state_order()
     */
    return [
        ['recv',   'ตอบกลับ STM',          '#0d9488', $recv,  $cRecv],
        ['passw',  'ตอบกลับ REP ผ่าน',     '#72bfb6', $passw, max(0, (float)$r['cases_pass'] - $cRecv)],
        ['check',  ct_check_label($code),  '#0a3c39', $wait,  (float)($r['cases_check'] ?? 0)],
        ['cc',     'ตอบกลับ REP ไม่ผ่าน',  '#e34948', $cOpen, (float)($r['cases_c_open'] ?? 0)],
        /* UC ที่เราเป็นแม่ข่ายของคนไข้เองและไม่เข้าเกณฑ์ FS = อยู่ในงบเหมาจ่ายรายหัว
           ไม่ใช่งานค้าง ไม่ต้องไปตาม แต่ต้องเห็นว่ามีอยู่เท่าไหร่ */
        ['norep',  'UC เหมาจ่ายรายหัว',     '#6b7f9e', $norep, (float)($r['cases_norep'] ?? 0)],
        /* ไม่มีจำนวนราย (null) - เป็นส่วนต่างที่กระจายอยู่ในเคสที่รู้ผลไปแล้ว ไม่ใช่กองเคสใหม่ */
        ['gap',    'ส่วนต่างตามเกณฑ์กองทุน', '#8c9a96', $gap, null],
        /* ตัดก้อนเหมาจ่ายรายหัวออกด้วย ไม่งั้นจำนวนรายของช่องนี้จะกินก้อนนั้นไปทั้งหมด */
        ['notyet', 'ไม่ประสงค์เบิก',       '#eda100', $notyet,
                   max(0, (float)$r['cases_total'] - (float)$r['cases_sent']
                          - (float)($r['cases_norep'] ?? 0))],
    ];
}

/**
 * ***ป้ายของช่อง "รอผลตอบกลับ" ต้องบอกว่าใบไปค้างอยู่ที่ใคร*** (mazza 3 พ.ย. 2569)
 * UC / อปท. ส่งไป สปสช. · ข้าราชการไป สกส. · ประกันสังคมไปประกันสังคม
 * ใช้คำว่า "อยู่หน้าเว็บ สปสช." กับทุกกองไม่ได้ จะผิดสองกอง
 */
function ct_check_label(string $fundCode): string
{
    $fk = explode('_', $fundCode)[0];
    if ($fk === 'ocs') return 'อยู่หน้าเว็บ สกส.';
    if ($fk === 'sss') return 'อยู่หน้าเว็บ ประกันสังคม';
    return 'อยู่หน้าเว็บ สปสช.';
}

/**
 * ***ลำดับที่โชว์บนจอ*** (mazza 3 พ.ย. 2569 สั่งสลับใหม่ตอนไล่นิยามทีละกล่อง)
 *   1 ยอดผู้รับบริการรวม  2 ยอดส่งเบิก  3 ตอบกลับ STM
 *   4 ตอบกลับ REP ผ่าน  5 ตอบกลับ REP ไม่ผ่าน
 *   6 รอตอบ REP  7 ส่วนต่างตามเกณฑ์กองทุน  8 ไม่ประสงค์เบิก
 *
 * เล่าเป็นเรื่องตามลำดับที่ "รู้ผลแล้ว" ไปหา "ยังไม่รู้ผล":
 * คนมาเท่าไหร่ -> ส่งไปเท่าไหร่ -> เงินเข้าแล้วเท่าไหร่ -> ผ่าน/ไม่ผ่านเท่าไหร่
 * แล้วค่อยถึงก้อนที่ยังไม่รู้ผล (รอตอบ) กับก้อนที่ไม่ได้ตามเกณฑ์
 * (ของเดิมวาง "รอตอบ REP" ไว้ที่ 4 แทรกกลางกลุ่มที่รู้ผลแล้ว อ่านแล้วสะดุด)
 *
 * ***ต่างจากลำดับใน claimstates()*** ซึ่งเรียงตามลำดับการหักยอด (ได้รับ -> ผ่าน -> รอ -> C -> ที่เหลือ)
 * จึงต้องหยิบด้วยคีย์เสมอ ห้ามอ้าง $st[0] $st[1] อีกแล้ว
 */
/* ***ตัด gap กับ notyet ออกจากจอแล้ว*** (mazza 3 พ.ย. 2569 "ตัดสองกล่องสุดท้ายออก มันเกิน")
   claimstates() ยังคิดสองช่องนี้อยู่ เพราะกล่องที่ 1 เอา "ไม่ประสงค์เบิก" ไปใช้
   แค่ไม่เอามาวาดเป็นชิป/วงโดนัทแล้ว - อยากได้คืนเติมคีย์กลับใน array นี้ที่เดียว */
function ct_state_order(): array { return ['recv', 'passw', 'cc', 'check', 'norep']; }

/**
 * ***บรรทัดแยกย่อยในกล่อง*** ตอนนี้ขอมากล่องเดียว คือ "UC เหมาจ่ายรายหัว"
 * (mazza 3 พ.ย. 2569 "แยกในกล่องให้มี ลูกหนี้ xxxx ชำระเงินเอง(ออกใบเสร็จ) xxxx")
 *
 * ***แยกเงิน ไม่ใช่แยกใบ*** visit เดียวมีได้ทั้งรายการที่สิทธิจ่าย (paidst 02)
 * และรายการที่คนไข้ควักจ่ายเอง (paidst 01 ชำระเองเบิกได้ / 03 ชำระเองเบิกไม่ได้)
 * จำนวนใบของสองบรรทัดนี้จึงบวกกันไม่ได้ จะใส่ไว้ในปุ่ม i แทน
 *
 * ตัวเลขใหญ่ของกล่องใช้ยอดลูกหนี้ ให้ฐานเดียวกับทุกกล่องบนจอ
 */
function ct_chip_split(string $key, array $row): string
{
    if ($key !== 'norep') return '';
    $d = (float)($row['amount_norep'] ?? 0);
    $o = (float)($row['amount_norep_self'] ?? 0);
    if ($d <= 0 && $o <= 0) return '';
    return '<div class="x">ลูกหนี้ <b>' . ct_million($d) . '</b> ล้าน<br>'
         . 'ชำระเงินเอง (ออกใบเสร็จ) <b>' . ct_million($o) . '</b> ล้าน</div>';
}

/**
 * ***หน่วยนับของแต่ละจอ*** (mazza 3 พ.ย. 2569 "ผู้ป่วยในมันนับเป็น an ครับไม่ใช่ visit")
 *
 * ผู้ป่วยนอกนับครั้งที่มารับบริการ = visit · ผู้ป่วยในนับการนอนหนึ่งครั้ง = AN
 * จอที่รวมสองฝั่งเข้าด้วยกัน (หน้าภาพรวม) เขียน visit เฉย ๆ ไม่ได้ เพราะไม่จริงครึ่งหนึ่ง
 * จึงบอกตรง ๆ ว่าเป็นสองหน่วยรวมกัน
 *
 * $fund ว่าง = จอรวมทุกกอง · ลงท้าย _ipd = ผู้ป่วยใน · นอกนั้นผู้ป่วยนอก
 */
function ct_unit(string $fund = ''): string
{
    if ($fund === '') return 'visit/AN';
    return substr($fund, -4) === '_ipd' ? 'AN' : 'visit';
}

/** หยิบสถานะตามคีย์ - ไม่เจอคืนศูนย์ จะได้ไม่ fatal กลางที่ประชุม */
function ct_stx(array $st, string $key): array
{
    foreach ($st as $x) if (($x[0] ?? '') === $key) return $x;
    return [$key, '', '#86918e', 0.0, 0.0];
}

/** สีของชิปแต่ละช่อง - แยกจากสีในวงโดนัทเฉพาะ recv ไม่งั้นชนกับสีชิป "ยอดส่งเบิก" */
function ct_chip_color(string $key): string
{
    return ['recv' => '#0b7d5e', 'check' => '#0a3c39', 'passw' => '#72bfb6',
            'cc' => '#e34948', 'norep' => '#6b7f9e', 'gap' => '#8c9a96',
            'notyet' => '#eda100'][$key] ?? '#0e6157';
}

/**
 * ***บรรทัดภาษาคนใต้ทุกกล่อง*** (mazza 3 พ.ย. 2569 "เมื่อเช้ามีคำถามมา 2 คำถาม
 * ที่รอ REP คืออะไร ตอนนี้มาที่ส่วนต่างคืออะไร พรุ่งนี้ก็จะเจออีก")
 *
 * คำอธิบายเต็มอยู่ในปุ่ม i ครบทุกกล่องอยู่แล้ว ***แต่กลางที่ประชุมไม่มีใครกด***
 * เขาถามปากเปล่าแทน ต้นเหตุคือชื่อกล่องเป็นศัพท์ของทีมเคลม (REP / STM / DRG)
 * ส่วนคนดูเป็นผู้บริหาร - ต้องย้ายประโยคสำคัญออกมาอยู่บนจอ ตอบก่อนถูกถาม
 *
 * ***กติกาการเขียน*** ไม่เกิน 1 บรรทัด ไม่มีศัพท์เทคนิค ไม่มีตัวเลข
 * บอก "สถานะตอนนี้" ไม่ใช่ "วิธีคำนวณ" (วิธีคำนวณอยู่ในปุ่ม i)
 */
function ct_chip_sub(string $key, string $plab = ''): string
{
    if ($key === 'notyet') {
        return $plab === 'ในคิว ยังไม่ส่ง' ? 'เตรียมไว้แล้ว ยังไม่กดส่ง' : 'ไม่ได้ส่ง เพราะไม่ขอเบิก';
    }
    return [
        'total'  => 'คนไข้ที่ต้องตามเรื่องเบิก',
        'sent'   => 'ส่งออกไปที่กองทุนแล้ว',
        'recv'   => 'เงินเข้าบัญชีแล้ว',
        'check'  => 'อยู่ที่กองทุน ยังไม่ตอบกลับ',
        'norep'  => 'ส่งเบิกแต่ไม่มี REP',
        'passw'  => 'ผ่านแล้ว เงินยังไม่เข้า',
        'cc'     => 'ถูกตีกลับ ต้องแก้แล้วส่งใหม่',
        'gap'    => 'เบิกไป แต่ไม่ได้ตามเกณฑ์',
    ][$key] ?? '';
}

/** คีย์คำอธิบาย (ปุ่ม i) ของแต่ละสถานะ */
function ct_chip_ib(string $key): string
{
    return ['recv' => 'chip_recv', 'check' => 'chip_check', 'passw' => 'chip_passw',
            'cc' => 'chip_c', 'norep' => 'chip_norep', 'gap' => 'chip_gap',
            'notyet' => 'chip_notyet'][$key] ?? 'chip_total';
}

/**
 * สถานะรวมของหลายกอง - ***ต้องคิดรายกองแล้วค่อยบวก***
 * ถ้าเอายอดรวมมาคิดทีเดียว กองที่ "ผ่าน" เป็น 0 แต่มีเงินเข้า (UC) จะไปกลบกองอื่น
 * ทำให้ "ผ่านแล้วรอรับเงิน" ของทั้งโรงพยาบาลกลายเป็น 0 ทั้งที่ของจริงมี 18 ล้าน
 */
/**
 * ***ป้ายของช่อง "ยังไม่ส่ง" ต้องบอกฐานที่นับให้ตรง***
 *
 * กองที่มีแอปส่งออกของตัวเอง (ข้าราชการ=CSOP, ประกันสังคม=SSOP) ตัวหารคือ "คิวของแอป"
 * ยังไม่ส่ง = ใบที่อยู่ในคิวแล้ว process_ok ว่าง -> อ่านจาก *_billtran_list_ma ตรง ๆ
 * เป็นเลขจากฐานจริง ตารางเดียวกับ ส่งเบิก/ผ่าน/ติด C ที่โชว์บนสไลด์เดียวกัน
 *
 * ***แต่ห้ามเรียกมันว่า "ยังไม่ส่ง" เฉย ๆ*** เพราะการ์ด "รอส่ง" บนจอ SSOP เป็นคนละฐาน
 * ของ SSOP นับจาก visit ต้นทาง (ovst) แล้วกรองเกณฑ์เบิกได้จริงอีกชั้น
 * (ต้องมี income 03/05/17 ที่มีราคา + มีลูกหนี้ + ovstist export_code <> 5)
 * 1 พ.ย. 2569 จอ SSOP ขึ้น ส.ค. 185 / ก.ย. 41 ส่วนคิวของเรา 1,373 / 313 - คนละคำถาม
 * ตั้งชื่อให้ตรงฐาน คนอ่านจะไม่เอาไปเทียบกับเลขที่ตอบคำถามอื่น
 *
 * (mazza 1 พ.ย. 2569 "ไม่ได้เอาตัวเลขจากในฐานหรอ ทำไมต้องซ่อน" - ถูกต้อง ไม่ซ่อน)
 */
function ct_pending_label(string $fundCode): string
{
    /* ***หน้านี้ไม่โหลด lib/hosxp.php*** (อ่าน SQLite ล้วน ไม่ยิง HOSxP กลางที่ประชุม)
       จึงเรียก hx_app_basis_funds() ไม่ได้ ต้องเขียนลิสต์ซ้ำไว้ที่นี่
       ***แก้ที่ lib/hosxp.php แล้วต้องมาแก้ตรงนี้ด้วย*** (1 พ.ย. 2569 เคยพลาด -> Fatal error) */
    /* ***กองที่มีแอปส่งออกห้ามเรียก "ไม่ประสงค์เบิก"*** ใบพวกนี้แอปเตรียมไว้แล้ว
       แปลว่าตั้งใจเบิกแน่นอน แค่ยังไม่กดยิง ติดป้ายว่าไม่ประสงค์เบิกจะไม่มีใครไปตาม */
    return in_array($fundCode, ['ocs_opd', 'sss_opd'], true)
        ? 'ในคิว ยังไม่ส่ง'
        : 'ไม่ประสงค์เบิก';
}

function claimstates_sum(array $rows): array
{
    $acc = null;
    foreach ($rows as $r) {
        $st = claimstates($r);
        if ($acc === null) { $acc = $st; continue; }
        foreach ($st as $k => $x) {
            $acc[$k][3] += $x[3];
            /* ช่องที่ไม่มีจำนวนราย (null) ต้องคง null ไว้ ไม่งั้น null+null = 0 แล้วจอขึ้น "0 ราย"
               ซึ่งอ่านว่า "ไม่มีเคสเลย" คนละความหมายกับ "ช่องนี้ไม่นับเป็นเคส" */
            $acc[$k][4] = ($x[4] === null || $acc[$k][4] === null) ? null : $acc[$k][4] + $x[4];
        }
    }
    /* หน้าภาพรวมรวมหลายกองที่ส่งไปคนละปลายทาง ป้ายต้องเป็นกลาง
       (claimstates_sum หยิบป้ายจากกองแรกมาใช้ ซึ่งจะกลายเป็น "สปสช." ทั้งแถว) */
    if ($acc !== null) {
        foreach ($acc as $i => $x) if (($x[0] ?? '') === 'check') $acc[$i][1] = 'อยู่หน้าเว็บกองทุน';
    }
    return $acc ?? [];
}

/* ===================================================================
   สลับ "รายเดือน" / "ยอดสะสม"
   ===================================================================

   ***ปัญหาที่แก้*** (mazza 2 พ.ย. 2569 "มันสับสน เอาหน้าจอเป็นรายเดือนอย่างเดียวก่อน")
   สไลด์เดิมผสมสองฐานในหน้าเดียว แถบเขียวกับกราฟแท่งเป็นเดือนที่เลือก
   แต่แถวชิป วงโดนัท และกล่องติด C เป็นยอดสะสมตั้งแต่เริ่มใช้ระบบ
   คนดูบวกลบเลขข้ามกันแล้วไม่ตรง ต้องคอยอธิบายทุกครั้งว่าอันไหนฐานไหน

   ***ค่าตั้งต้น = รายเดือนล้วน*** ทั้งหน้าเป็นเดือนเดียวกันหมด เลขบวกลบกันได้ตรง
   ยอดสะสมยังดูได้แต่ต้องติ๊กเอง (เหตุผลเชิงบัญชีที่ยังต้องมีสะสม อยู่ในคำอธิบายปุ่ม i)

   ***วาดทั้งสองชุดลง DOM แล้วให้ CSS เลือกโชว์ ไม่ใช่โหลดหน้าใหม่***
   ติ๊กแล้วต้องสลับทันทีกลางที่ประชุม ถ้ารีโหลดจะต้องไปดึงสดจาก HOSxP ใหม่ทุกครั้ง
   (0.6-1.4 วินาที) และสไลด์จะเด้งกลับหน้าแรกด้วย
   =================================================================== */

/**
 * ===== กล่องที่ 1 "ยอดผู้รับบริการ" 5 บรรทัด =====
 * นิยามใหม่จาก mazza 3 พ.ย. 2569 (เขียนกล่อง 1 ใหม่ทั้งกล่อง)
 *
 *   ยอดบริการรวม          = คนไข้ที่สิทธิเข้าเงื่อนไขของกองนั้นทั้งหมด (ตัวหาร)
 *   ยอดส่งเบิกเหมาจ่าย    = hospmain เป็นรหัสเราเอง และไม่มีทะเบียน FS
 *   ยอดส่งเบิกตาม FS      = ที่ส่งเบิกรายเคสไปแล้ว (รอ REP ตอบกลับ)
 *   ไม่ประสงค์เบิก         = ส่วนที่เหลือ (รวม - เหมาจ่าย - ส่งเบิก) ตามที่ mazza เลือกไว้
 *   รับชำระเงินจากส่วนต่าง = เงินที่คนไข้ควักจ่ายเอง แยกออกใบเสร็จ / ยังไม่ออกใบเสร็จ
 *
 * ***สามบรรทัดกลางบวกกลับเท่าบรรทัดแรกเสมอ*** ทั้งจำนวน visit และยอดเงิน
 * ***บรรทัดสุดท้ายเป็นเงินคนละก้อน*** ยอดลูกหนี้สี่บรรทัดบนไม่ได้รวมเงินก้อนนี้
 * เอาไปบวกกันไม่ได้ จึงเว้นบรรทัดคั่นและไม่ใส่จำนวน visit ให้สับสน
 */
function ct_sum5_table(array $r, string $fund = '', string $unit = ''): string
{
    if ($unit === '') $unit = ct_unit($fund);
    $h = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');

    $tot  = (float)($r['cases_total'] ?? 0);   $totA = (float)($r['amount_hosxp'] ?? 0);
    $cap  = (float)($r['cases_norep'] ?? 0);   $capA = (float)($r['amount_norep'] ?? 0);
    $snt  = (float)($r['cases_sent'] ?? 0);    $sntA = (float)($r['amount_sent'] ?? 0);
    $noC  = max(0, $tot - $cap - $snt);        $noA  = max(0, $totA - $capA - $sntA);
    $rcC  = (float)($r['cases_self_rc'] ?? 0); $rcA  = (float)($r['amount_self_rc'] ?? 0);
    $nrC  = (float)($r['cases_self_norc'] ?? 0); $nrA = (float)($r['amount_self_norc'] ?? 0);

    /* ป้ายบรรทัดที่ 3 - คำว่า FS ใช้ได้กับ UC ผู้ป่วยนอกกองเดียว กองอื่นเบิกรายเคสคนละเกณฑ์ */
    $fsLab = $fund === 'uc_opd' ? 'ยอดส่งเบิกตาม FS' : 'ยอดส่งเบิกรายเคส';

    $row = function (string $nm, $v, $a, string $cls = '', string $tag = '') use ($h, $unit) {
        return '<tr' . ($cls === '' ? '' : ' class="' . $cls . '"') . '>'
             . '<td>' . $h($nm) . ($tag === '' ? '' : ' <i>' . $h($tag) . '</i>') . '</td>'
             . '<td class="q">' . ($v === null ? '' : number_format($v) . ' <small>' . $h($unit) . '</small>') . '</td>'
             . '<td class="a">' . number_format((float)$a, 2) . '</td></tr>';
    };

    $t = '<table class="sum5">'
       . '<tr class="hd"><td></td><td class="q">จำนวน (' . $h($unit) . ')</td>'
       . '<td class="a">มูลค่า (บาท)</td></tr>'
       . $row('ยอดบริการรวม', $tot, $totA, 'tot')
       . $row('ยอดส่งเบิกเหมาจ่าย', $cap, $capA, '', 'ลูกหนี้')
       . $row($fsLab, $snt, $sntA)
       . $row('ยังไม่ได้ส่งเบิก', $noC, $noA)
       . $row('รับชำระเงินจากส่วนต่างมาแล้ว', null, $rcA + $nrA, 'gap tot')
       . $row('ออกใบเสร็จแล้ว', $rcC, $rcA, 'sub')
       . $row('ยังไม่ออกใบเสร็จ', $nrC, $nrA, 'sub')
       . '</table>';
    return $t;
}

/**
 * ===== กล่องที่ 1 ของหน้าภาพรวม - แยก 3 ช่อง =====
 * (mazza 3 พ.ย. 2569 "พี่รางค์แนะนำ ... ผมจะแยก OPD/IPD เป็น 1 และ 2
 *  เพื่อให้เห็นว่ายอดทั้งหมดเป็นของอันไหนบ้าง")
 *
 * ช่องซ้าย = ทั้งหมด · กลาง = ผู้ป่วยนอก · ขวา = ผู้ป่วยใน
 * ***ซ้าย = กลาง + ขวา ทุกบรรทัด*** เพราะมาจาก ct_sum_rows() ชุดเดียวกัน
 * แค่กรองด้วย fund.section ต่างกัน ไม่ได้คิดใหม่คนละสูตร
 *
 * ***ใช้เฉพาะสไลด์ภาพรวม*** สไลด์กองย่อยแยก OPD/IPD เป็นคนละหน้าอยู่แล้ว
 * (UC OPD / UC IPD) ใส่ไปจะซ้ำของที่มีอยู่
 *
 * บรรทัด "ยอดส่งเบิกเหมาจ่าย" ของช่อง IPD เป็น 0 เสมอ (ผู้ป่วยในเบิกตาม DRG ได้ทุกใบ)
 * ***คงบรรทัดไว้ ไม่ซ่อน*** ทั้งสามช่องจะได้มีบรรทัดเท่ากัน กวาดตาข้ามช่องในแนวนอนได้
 */
function ct_sum3_block(string $scope, array $all, array $opd, array $ipd, string $label): string
{
    $h = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
    /**
     * ***แต่ละช่องเป็นการ์ดของตัวเอง*** (mazza 3 พ.ย. 2569 "ทำ 3 มิติแล้วแยกกล่องชัดเจน")
     * ของเดิมเป็นสามคอลัมน์ในกล่องเดียวคั่นด้วยเส้นบาง ๆ มองเผิน ๆ เหมือนตารางเดียวยาว ๆ
     * ยกเป็นการ์ดมีขอบ+เงา+แถบสีหัว แล้วถอดกรอบนอกออก จะได้ไม่เป็นกล่องซ้อนกล่อง
     *
     * สีไล่จากเข้มไปอ่อน: ทั้งหมด (เข้มสุด เป็นตัวตั้ง) -> ผู้ป่วยนอก -> ผู้ป่วยใน
     * อยู่ในโทนเดียวกับทั้งหน้า ไม่ได้เพิ่มสีใหม่เข้ามาให้ลายตา
     */
    $col = function (string $head, string $sub, array $r, string $cc, string $unit,
                     bool $lead = false) use ($h) {
        return '<div class="s3col' . ($lead ? ' lead' : '') . '" style="--cc:' . $cc . '">'
             . '<h4>' . $h($head) . '<span>' . $h($sub) . '</span></h4>'
             . ct_sum5_table($r, '', $unit) . '</div>';
    };
    return '<section class="pbox s3box sc sc-' . $scope . '">'
         . '<h3>ยอดผู้รับบริการ <em>' . $h($label) . '</em>' . ct_ib('box1') . '</h3>'
         . '<div class="bd s3wrap">'
         . $col('ทั้งหมด',      'ผู้ป่วยนอก + ผู้ป่วยใน', $all, '#0e6157', 'visit/AN', true)
         . $col('1 ผู้ป่วยนอก', 'OPD',                  $opd, '#0d9488', 'visit')
         . $col('2 ผู้ป่วยใน',  'IPD',                  $ipd, '#6b7f9e', 'AN')
         . '</div></section>';
}

/** กล่องที่ 1 แบบช่องเดียว - ใช้ในสไลด์กองย่อย */
function ct_sum5_block(string $scope, array $r, string $label, string $fund = ''): string
{
    $h = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
    return '<section class="pbox sc sc-' . $scope . '">'
         . '<h3>ยอดผู้รับบริการ <em>' . $h($label) . '</em>' . ct_ib('box1', $fund) . '</h3>'
         . '<div class="bd">' . ct_sum5_table($r, $fund) . '</div></section>';
}

/** แถวชิป 7 ใบ + ป้ายหัว + บรรทัด "ไม่รวมเคสที่ไม่ต้องเบิก" ของชุดตัวเลขหนึ่งชุด */
/**
 * ***กล่อง 5 ใบที่ตรงกับคอลัมน์ในตารางข้างบน*** (mazza 4 พ.ย. 2569)
 * ใช้ชื่อหัวคอลัมน์เดิมทุกคำ และเอายอด OPD + IPD มาบวกกัน
 * ตัวเลขดึงจาก ct_grid_totals() = ตัวเดียวกับแถว "รวมทุกสิทธิ" ของตาราง
 * ***ห้ามคำนวณเองซ้ำตรงนี้*** เหตุที่กล่องเก่าไม่ตรงกับตารางคือไปนับจากคนละแหล่ง
 */
function ct_grid_chip_block(string $scope, array $rows, string $head, string $label): string
{
    $h = fn($x) => htmlspecialchars((string)$x, ENT_QUOTES, 'UTF-8');
    $t = ct_grid_totals($rows, 'prang');
    $c = ct_grid_cols('prang');
    /* สีประจำช่อง ใช้ชุดเดียวกับเส้นใต้หัวคอลัมน์ในตาราง */
    $cc = ['tot' => '#4fb3a3', 'recv' => '#3fbf74', 'wait' => '#6f9bd8',
           'nosend' => '#e08b2d', 'copen' => '#e05a5a'];
    $o = '<div class="sc sc-' . $scope . '">'
       . '<p class="flowhd">' . $h($head) . ' <em>' . $h($label) . '</em>'
       . ct_ib($scope === 'c' ? 'cum' : 'mon') . '</p><div class="chips">';
    foreach ($cc as $k => $col) {
        if (!isset($t[$k])) continue;
        $o .= '<div class="chip2" style="--cc:' . $col . '">'
            . '<div class="t">' . $h($c[$k][0]) . '</div>'
            . '<div class="v">' . ct_million($t[$k]['a']) . '<small>ล้านบาท</small></div>'
            . '<div class="c">' . number_format($t[$k]['c']) . ' visit/AN</div>'
            . '</div>';
    }
    return $o . '</div></div>';
}

function ct_chip_block(string $scope, array $sum, array $st, string $head, string $label, string $plab, string $fund = ''): string
{
    $h = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
    $chips = [
        ['ยอดผู้รับบริการรวม', number_format($sum['cases_total']), ct_unit($fund), '#0e6157', null,          'chip_total',
         ct_chip_sub('total')],
        ['ยอดส่งเบิก',         ct_million($sum['amount_sent']),    'ล้านบาท', '#0d9488', $sum['cases_sent'], 'chip_sent',
         ct_chip_sub('sent')],
    ];
    foreach (ct_state_order() as $k) {
        $x  = ct_stx($st, $k);
        $nm = ($k === 'notyet' && $plab !== '') ? $plab : $x[1];
        $chips[] = [$nm, ct_million($x[3]), 'ล้านบาท', ct_chip_color($k), $x[4], ct_chip_ib($k),
                    ct_chip_sub($k, $nm), ct_chip_split($k, $sum)];
    }
    $o = '<div class="sc sc-' . $scope . '">'
       . '<p class="flowhd">' . $h($head) . ' <em>' . $h($label) . '</em>'
       . ct_ib($scope === 'c' ? 'cum' : 'mon') . '</p><div class="chips">';
    foreach ($chips as $c) {
        $o .= '<div class="chip2" style="--cc:' . $c[3] . '">'
            . '<div class="t">' . $h($c[0]) . ct_ib($c[5], $fund) . '</div>'
            . '<div class="v">' . $h($c[1]) . '<small>' . $h($c[2]) . '</small></div>'
            . '<div class="c">' . ($c[4] === null ? '&nbsp;' : number_format($c[4]) . ' ' . $h(ct_unit($fund))) . '</div>'
            . ($c[7] ?? '')
            . (($c[6] ?? '') === '' ? '' : '<div class="s">' . $h($c[6]) . '</div>')
            . '</div>';
    }
    $o .= '</div>';
    $npC = (float)($sum['cases_nopay'] ?? 0);
    if ($npC > 0) {
        $o .= '<p class="npnote">ไม่รวมเคสที่ไม่ต้องเบิก <b>' . number_format($npC) . '</b> ' . $h(ct_unit($fund)) . ' ('
            . ct_million((float)($sum['amount_nopay'] ?? 0)) . ' ล้านบาท) &mdash; ไม่มีค่าใช้จ่าย / '
            . 'คนไข้จ่ายเอง / ปิดเคสแล้ว'
            . ct_ib('nopay') . '</p>';
    }
    return $o . '</div>';
}

/**
 * วงโดนัท + ตารางสี - วาดด้วย conic-gradient ล้วน ไม่พึ่ง library (โรงพยาบาลไม่มีเน็ต)
 * ***คืนสองก้อนแยกกัน*** หัวข้อ h3 กับตัววงกลมอยู่คนละชั้นใน layout (h3 อยู่นอก .bd)
 * @return array [หัวข้อ, ตัววงกลม]
 */
/**
 * ***โดนัทที่ตรงกับตารางข้างบน*** (mazza 4 พ.ย. 2569 "ปรับทั้งสองให้ตรงกับตาราง")
 * 4 ส่วน = 4 ช่องหลังของตาราง รวมกันได้ "จำนวน (ผลรวม)" พอดี
 * ของเดิม (ct_donut_block) ใช้ 5 สถานะคนละชุด รวมได้ 138.06 ขณะที่ตารางรวม 193.53
 * ยังเก็บของเดิมไว้ เพราะสไลด์กองย่อยใช้อยู่
 */
function ct_grid_donut_block(string $scope, array $rows, string $who, string $label): array
{
    $h = fn($x) => htmlspecialchars((string)$x, ENT_QUOTES, 'UTF-8');
    $t = ct_grid_totals($rows, 'prang');
    $c = ct_grid_cols('prang');

    /**
     * ***แยกก้อน "ยังไม่ได้รับเงิน" เป็นมี REP กับไม่มี REP*** (mazza 4 พ.ย. 2569)
     * ไม่มี REP = ยอดเหมาจ่ายรายหัว ได้งบล่วงหน้าไปแล้ว ไม่มีเอกสารตอบกลับรายเคส
     *             จึง "ไม่ได้แน่นอน" ไม่ใช่เงินที่รออยู่
     * คิดจาก amount_norep ของแถวฝั่งผู้ป่วยนอก = ก้อนเดียวกับบรรทัด "เหมาจ่าย" ในตาราง
     */
    $capA = 0.0; $capC = 0.0;
    foreach ($rows as $r) {
        if (!isset($r['fund']) || strtoupper((string)$r['fund']['section']) !== 'OPD') continue;
        $capA += ct_grid_round((float)($r['amount_norep'] ?? 0));
        $capC += (float)($r['cases_norep'] ?? 0);
    }
    $t['wait_rep']   = ['a' => (float)($t['wait']['a'] ?? 0) - $capA,
                        'c' => (float)($t['wait']['c'] ?? 0) - $capC];
    $t['wait_norep'] = ['a' => $capA, 'c' => $capC];
    $c['wait_rep']   = ['ยังไม่ได้รับเงิน (ได้รับ REP)'];
    $c['wait_norep'] = ['ยังไม่ได้รับเงิน (ไม่มี REP)'];

    $cc = ['recv' => '#3fbf74', 'wait_rep' => '#6f9bd8', 'wait_norep' => '#9b87d4',
           'nosend' => '#e08b2d', 'copen' => '#e05a5a'];

    $tot = 0.0;
    foreach ($cc as $k => $x) $tot += (float)($t[$k]['a'] ?? 0);
    $recvPct = $tot > 0 ? round((float)($t['recv']['a'] ?? 0) * 100 / $tot, 1) : 0;

    $seg = []; $acc = 0.0;
    foreach ($cc as $k => $col) {
        $pc = $tot > 0 ? (float)($t[$k]['a'] ?? 0) * 100 / $tot : 0;
        $seg[] = $col . ' ' . round($acc, 3) . '% ' . round($acc + $pc, 3) . '%';
        $acc += $pc;
    }

    $head = '<h3 class="sc sc-' . $scope . '">สัดส่วนสถานะเคลม <em>ตามยอดเงิน &middot; '
          . $h($who) . ' &middot; ' . $h($label) . ' &middot; รวม ' . ct_million($tot)
          . ' ล้านบาท</em>' . ct_ib('donut') . '</h3>';

    $body = '<div class="dnleft sc sc-' . $scope . '">'
          . '<div class="donut" style="background:conic-gradient(' . implode(',', $seg) . ')">'
          . '<div class="dhole"><b>' . $recvPct . '%</b><span>ได้รับเงิน</span></div></div>'
          . '<table class="legend">';
    foreach ($cc as $k => $col) {
        $amt = (float)($t[$k]['a'] ?? 0);
        $pc  = $tot > 0 ? round($amt * 100 / $tot, 1) : 0;
        $body .= '<tr><td class="sw"><i style="background:' . $col . '"></i>' . $h($c[$k][0]) . '</td>'
               . '<td class="am" style="color:' . $col . '">' . ct_million($amt) . ' <small>ล้าน</small></td>'
               . '<td class="pc">' . $pc . '%</td>'
               . '<td class="cn">' . number_format((float)($t[$k]['c'] ?? 0)) . ' visit/AN</td></tr>';
    }
    return [$head, $body . '</table></div>'];
}

function ct_donut_block(string $scope, array $st, string $who, string $label, string $plab = '', string $fund = ''): array
{
    $h = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');

    /* เรียงตามลำดับเดียวกับแถวชิป ไม่งั้นคนอ่านต้องไล่หาว่าสีไหนคือช่องไหน */
    $show = [];
    foreach (ct_state_order() as $k) {
        $x = ct_stx($st, $k);
        if ($k === 'notyet' && $plab !== '') $x[1] = $plab;   /* ตารางสีต้องใช้ป้ายเดียวกับชิป */
        $show[] = $x;
    }
    $st = $show;

    /* ***ฐานต้องนับเฉพาะช่องที่วาดจริง*** ถ้าเอายอดรวมทุกช่องมาหาร วงกลมจะไม่ปิด
       และเปอร์เซ็นต์รวมกันไม่ถึง 100 (ตั้งแต่ตัด gap / notyet ออกจากจอ) */
    $tot = 0.0;
    foreach ($st as $x) $tot += $x[3];
    $recvPct = $tot > 0 ? round(ct_stx($st, 'recv')[3] * 100 / $tot, 1) : 0;

    $seg = []; $acc = 0.0;
    foreach ($st as $x) {
        $pc = $tot > 0 ? $x[3] * 100 / $tot : 0;
        $seg[] = $x[2] . ' ' . round($acc, 3) . '% ' . round($acc + $pc, 3) . '%';
        $acc += $pc;
    }

    $head = '<h3 class="sc sc-' . $scope . '">สัดส่วนสถานะเคลม <em>ตามยอดเงิน &middot; '
          . $h($who) . ' &middot; ' . $h($label) . ' &middot; รวม ' . ct_million($tot)
          . ' ล้านบาท</em>' . ct_ib('donut') . '</h3>';

    $body = '<div class="dnleft sc sc-' . $scope . '">'
          . '<div class="donut" style="background:conic-gradient(' . implode(',', $seg) . ')">'
          . '<div class="dhole"><b>' . $recvPct . '%</b><span>ได้รับเงิน</span></div></div>'
          . '<table class="legend">';
    foreach ($st as $x) {
        $pc = $tot > 0 ? round($x[3] * 100 / $tot, 1) : 0;
        $body .= '<tr><td class="sw"><i style="background:' . $x[2] . '"></i>' . $h($x[1]) . '</td>'
               . '<td class="am" style="color:' . $x[2] . '">' . ct_million($x[3]) . ' <small>ล้าน</small></td>'
               . '<td class="pc">' . $pc . '%</td>'
               . '<td class="cn">' . ($x[4] === null ? '' : number_format($x[4]) . ' ' . $h(ct_unit($fund))) . '</td></tr>';
    }
    return [$head, $body . '</table></div>'];
}

/** กล่อง "ติด C และการแก้ไข" ของชุดตัวเลขหนึ่งชุด */
function ct_c_block(string $scope, array $row, string $label, string $fund = ''): string
{
    $u = ct_unit($fund);
    $h = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
    $all  = (float)$row['cases_c'];
    $open = (float)($row['cases_c_open'] ?? 0);
    $fix  = max(0, $all - $open);
    $pct  = $all > 0 ? round($fix * 100 / $all) : null;

    /* ***คำบอกช่วงต้องตามสวิตช์*** ชุดสะสมใช้ "สะสม" ไม่ใช่ "ของเดือน" */
    $per = $scope === 'c' ? 'สะสม' : 'ในเดือน';
    $pe2 = $scope === 'c' ? 'สะสม' : 'ของเดือน';
    /* เงินของกล่องกลาง = ติด C ทั้งหมด ลบ ที่ยังค้าง ทั้งสามกล่องจึงบวกกลับได้ */
    /* ***ปัดก่อนลบ*** ไม่งั้นกล่องกลางจะเพี้ยน 0.01 จากกล่องซ้าย-ขวาที่ปัดแล้ว */
    $fixA = max(0, ct_grid_round((float)$row['amount_c'])
                 - ct_grid_round((float)($row['amount_c_open'] ?? 0)));

    return '<div class="sc sc-' . $scope . '">'
         . '<p class="flowhd">ติด C และการแก้ไข <em>' . $h($label) . '</em>' . ct_ib('cblock') . '</p>'
         . '<div class="cbox">'
         . '<div class="cb" style="--cc:#8a5c00"><div class="v">' . number_format($all)
         . '<small>' . $h($u) . '</small></div><div class="k">ปริมาณการติด C ' . $h($per) . '</div><div class="s">'
         . ct_million((float)$row['amount_c']) . ' ล้านบาท</div></div>'
         . '<div class="cb" style="--cc:#0d9488"><div class="v">' . number_format($fix)
         . '<small>' . $h($u) . '</small></div><div class="k">ปริมาณการแก้ผ่านแล้ว' . $h($pe2) . '</div><div class="s">'
         . ct_million($fixA) . ' ล้านบาท'
         . ($pct === null ? '' : ' &middot; ' . $pct . '% ของที่ติด C') . '</div></div>'
         . '<div class="cb" style="--cc:' . ($open > 0 ? '#e34948' : '#86918e') . '"><div class="v">'
         . number_format($open) . '<small>' . $h($u) . '</small></div>'
         . '<div class="k">ปริมาณการติด C กำลังแก้หรือรอแก้' . $h($pe2) . '</div><div class="s">'
         . ($open > 0 ? ct_million((float)($row['amount_c_open'] ?? 0)) . ' ล้านบาท' : 'เคลียร์หมดแล้ว')
         . '</div></div></div></div>';
}


/* ===================================================================
   "ตัวเลขนี้มาจากไหน" - ปุ่ม i ข้างทุกตัวเลข
   ===================================================================

   ***ปัญหาที่แก้*** (mazza 2 พ.ย. 2569 "ตัวเลขเราไม่มีคำอธิบายที่มา")
   เลขบนสไลด์สวย แต่พอผู้บริหารถามกลางห้องประชุมว่ามาจากตารางไหน
   ต้องกลับไปไล่โค้ดให้ทีละตัว ซึ่งตอบไม่ทัน

   ***ข้อความต้องตรงกับโค้ดจริงเสมอ*** แก้นิยามที่ lib/hosxp.php หรือ lib/compute.php
   แล้ว ***ต้องมาแก้ข้อความตรงนี้ด้วย*** คำอธิบายที่โกหกแย่กว่าไม่มีคำอธิบาย
   (หน้านี้ตั้งใจไม่ผูกกับ hx_status_sources() เพราะบล็อกดึงสดอาจล้มแล้วฟังก์ชันหายไป
    จึงคัดข้อความมาไว้ที่นี่ - หลักเดียวกับ ct_pending_label)

   ***ห้ามใส่เลขจริงลงในคำอธิบาย*** บอกแค่ "มาจากไหน นับยังไง" เลขเปลี่ยนทุกวัน
   เขียนเลขไว้แล้วลืมอัปเดต = คำอธิบายขัดกับตัวเลขที่อยู่ข้าง ๆ กันเอง             */

/** ป้าย "สด" / "cache" ใช้คำเดียวกันทุกที่ คนอ่านจะได้จำได้ */
function ct_sb(bool $isLive): string
{
    return $isLive
        ? '<span class="sb live">ดึงสดจาก HOSxP ตอนเปิดหน้า</span>'
        : '<span class="sb cache">ค่าที่ดึงไว้รอบล่าสุด (SQLite)</span>';
}

/**
 * แหล่งข้อมูลรายกองทุน - คัดจาก hx_status_sources() ใน lib/hosxp.php
 * ***แก้ที่นั่นแล้วต้องมาแก้ที่นี่***
 */
function ct_fund_src(string $code): array
{
    $ipd = [
        ['ส่งเบิก',   '<code>ovst_fund_batch_ma</code> + <code>ovst_fund_batch_item_ma</code> '
                    . '(รอบส่งแยกกองของแอป fdh_claim) และ <code>cipn_sent_ma</code> (ส่งตรงจาก HOSxP)'],
        ['ยอดเงิน',   'ยอดลูกหนี้สิทธิ <code>opitemrece.paidst = \'02\'</code> '
                    . 'เพราะตารางรอบส่งไม่ได้เก็บยอดขอเบิกไว้'],
        ['ผลตอบกลับ', 'ตารางรอบส่งมีแต่ "ส่งไปแล้ว" ไม่มีผลรายเคส จึงลงช่อง "รอตอบ REP" ทั้งหมด'],
        ['ความสด',    ct_sb(false)],
    ];
    $m = [
        'ocs_opd' => [
            ['ระบบเจ้าของ',  'CSOP Export (เบิกจ่ายตรงข้าราชการ ผู้ป่วยนอก)'],
            ['ส่งเบิก',      '<code>ovst_sks_sent_ma</code> - ประวัติใบที่ยิงออกไป '
                           . 'ตารางนี้ไม่เคยถูกล้าง จึงย้อนหลังได้ครบ'],
            ['ผ่าน / ติด C', '<code>ovst_sks_billtran</code> (สถานะที่เห็นบนจอ HOSxP) '
                           . 'และ <code>ovst_sks_billtran_list_ma</code> สำหรับคิวที่ยังรอส่ง'],
            ['ได้รับเงิน',   '<code>ovst_sks_stm_item_ma</code> จับคู่<b>รายใบ</b>ด้วย <code>invno</code> '
                           . 'ไม่ใช่รวมตามช่วงวันที่ (ให้ได้เลขเดียวกับ CSOP Export)'],
            ['ความสด',       ct_sb(true)],
        ],
        'sss_opd' => [
            ['ระบบเจ้าของ', 'SSOP Export (ประกันสังคม ผู้ป่วยนอก)'],
            ['ตารางหลัก',   '<code>ovst_sss_billtran_list_ma</code> - คิวใบที่แอปเตรียมไว้'],
            ['นับยังไง',    'ส่งแล้ว = <code>process_ok</code> เป็น S / Y / N &middot; '
                          . 'ติด C ที่ยังค้าง = <code>N</code> &middot; ตัด <code>X</code> (ปิดเคสแล้ว) ออก'],
            ['ได้รับเงิน',  '<code>ovst_sss_stm_item_ma</code> จับคู่รายใบด้วย <code>invno</code>'],
            ['ความสด',      ct_sb(true)],
        ],
        /**
         * ***UC / อปท. เปลี่ยนทั้งชุดตั้งแต่ 3 พ.ย. 2569 (v73)*** อย่าลืมแก้ตรงนี้
         * ถ้าแก้ hx_box2 / hx_uct_* อีก - ข้อความเก่าบอกว่าอ่าน fdh_fee_schedule
         * กับ fdh_act_amt ซึ่งเลิกใช้แล้ว คนอ่านจะไปเปิดตารางผิดตัว
         */
        'uc_opd' => [
            ['ระบบเจ้าของ', 'สปสช. ผ่านแอป fdh_claim (ไฟล์ REP + ใบแจ้งยอด STM นำเข้าเป็นรายเคส)'],
            ['นับใบยังไง',  'visit สิทธิ UC ที่<b>มีค่าใช้จ่ายเป็นลูกหนี้</b> '
                          . '(<code>opitemrece.paidst = \'02\'</code>) <b>และ</b> ยืนยันได้จากตารางส่งออกจริง'],
            ['ตารางส่งออก', '<code>uc_claim_op_ma</code> &middot; <code>fdh_fee_schedule</code> &middot; '
                          . '<code>ovst_eclaim</code> (moph 200) &middot; <code>ovst_eclaim_sent_ma</code> &middot; '
                          . '<code>ovst_fund_batch_item_ma</code> &middot; ไฟล์ที่นำเข้าเอง'],
            ['ผลรายเคส',    '<code>uc_claim_op_ma.stage</code> &mdash; <code>paid</code> ได้เงินตาม STM · '
                          . '<code>pass</code>/<code>part</code> REP ผ่าน · <code>cc</code> ติด C · '
                          . '<code>sent</code> รอผล <b>ค่าเดียวต่อใบ ไม่ซ้อนกัน</b> จำนวนรายจึงบวกกลับได้พอดี'],
            ['ยอดเงิน',     'ยอดส่งเบิก/รอตอบ = <b>ยอดลูกหนี้</b> · ได้รับ = <code>paid_amount</code> · '
                          . 'ผ่าน = <code>approve_amount</code> · ติด C = <code>charge</code>'],
            ['ความสด',      ct_sb(false) . ' - ต้องไล่ visit ทั้งเดือนเทียบกับตารางส่งออก '
                          . 'ใช้เวลา ~3.5 นาที ดึงสดกลางที่ประชุมไม่ได้'],
        ],
        'uc_ipd' => [
            ['ระบบเจ้าของ', 'สปสช. ผ่านแอป fdh_claim (ไฟล์ REP + ใบแจ้งยอด STM นำเข้าเป็นรายเคส)'],
            ['นับใบยังไง',  'admission สิทธิ UC ที่มีรายการให้สิทธิจ่าย <b>และ</b> ยืนยันได้จากตารางส่งออก '
                          . 'ผูกเดือนด้วย<b>วันจำหน่าย</b>'],
            ['ตารางส่งออก', '<code>uc_claim_ip_ma</code> &middot; <code>ovst_fund_batch_item_ma</code> '
                          . '(เก็บ <code>an</code> ไว้ในคอลัมน์ชื่อ <code>vn</code>) &middot; '
                          . '<code>cipn_sent_ma</code> &middot; <code>ovst_eclaim_sent_ma</code>'],
            ['ผลรายเคส',    '<code>uc_claim_ip_ma.stage</code> ชุดเดียวกับฝั่ง OPD'],
            ['ส่วนต่าง',    'ผู้ป่วยในจ่ายตาม <b>DRG</b> ไม่ได้จ่ายตามที่เรียกเก็บ ส่วนต่างจึงก้อนใหญ่ '
                          . 'ดูได้ที่ช่อง "ส่วนต่างตามเกณฑ์กองทุน"'],
            ['ความสด',      ct_sb(false)],
        ],
        'lgo_opd' => [
            ['ระบบเจ้าของ', 'อปท. ส่งผ่านโปรแกรม e-Claim ผลตอบกลับมาในไฟล์ REP ชุดเดียวกับ UC'],
            ['นับใบยังไง',  'เกณฑ์เดียวกับ UC OPD (เป็นลูกหนี้ + ยืนยันได้จากตารางส่งออก)'],
            ['ตารางส่งออก', '<code>uc_claim_op_ma</code> (<code>inscl = \'LGO\'</code>) &middot; '
                          . '<code>ovst_eclaim_sent_ma</code> &middot; <code>ovst_fund_batch_item_ma</code> &middot; '
                          . 'ไฟล์ e-Claim ที่นำเข้าเองที่หน้า <b>นำเข้าไฟล์</b>'],
            ['ยังไม่มี STM', 'กองนี้ยังไม่เคยได้ไฟล์ใบแจ้งยอดเลย ช่อง "ตอบกลับ STM" จึงเกือบเป็น 0 '
                          . 'ทั้งที่ REP อนุมัติไปแล้ว - ต้องขอไฟล์ STM ของกอง อปท. เพิ่ม'],
            ['ความสด',      ct_sb(false)],
        ],
        'lgo_ipd' => [
            ['ระบบเจ้าของ', 'อปท. ผู้ป่วยใน - ผลตอบกลับมาในไฟล์ REP ชุดเดียวกับ UC'],
            ['นับใบยังไง',  'เกณฑ์เดียวกับ UC IPD ผูกเดือนด้วยวันจำหน่าย'],
            ['ตารางส่งออก', '<code>uc_claim_ip_ma</code> (<code>inscl = \'LGO\'</code>) &middot; '
                          . '<code>ovst_fund_batch_item_ma</code> &middot; <code>cipn_sent_ma</code>'],
            ['ความสด',      ct_sb(false)],
        ],
    ];
    if (isset($m[$code])) return $m[$code];
    if (substr($code, -4) === '_ipd') {
        if ($code === 'ocs_ipd') {
            $ipd[] = ['ได้รับเงิน', '<code>ovst_sks_stm_item_ma</code> ที่ <code>fund = \'CIPN\'</code> '
                                  . '(ใบแจ้งยอด สกส. ใบเดียวกับ OPD แยกด้วยคอลัมน์ fund)'];
        } elseif ($code === 'sss_ipd') {
            $ipd[] = ['ได้รับเงิน', '<code>cipn_stm_item_ma.reimb</code> = เงินที่จ่ายคืน '
                                  . '(ไม่ใช่ <code>copay</code> ซึ่งเป็นส่วนที่คนไข้ร่วมจ่าย) &middot; '
                                  . 'เดือนผูกกับ<b>วันจำหน่ายใน <code>ipt</code></b> ไม่ใช่วันในใบแจ้งยอด '
                                  . '(ก.ย. 69 มี 197 ใบที่สองวันนี้ไม่ตรงกัน) &middot; '
                                  . '<b>ตัด CA ออก</b> เหมือนฝั่งผู้ป่วยนอก เพราะ ปกส. CA เบิกคนละช่องทาง'];
            $ipd[] = ['นับใบยังไง', 'admission ที่<b>สิทธิเป็นประกันสังคม</b> (<code>pttype.hipdata_code = SSS</code>) '
                                  . 'ผูกเดือนด้วย<b>วันจำหน่าย</b> &middot; '
                                  . '<b>รวมสิทธิที่ยังไม่ได้ตั้งรหัสส่งแฟ้ม</b> (<code>sent_ipd</code> ว่าง) ด้วย '
                                  . 'เช่น 35 ปกส.นอกเครือ &middot; 40 นอกเครือ (รพ.สงขลา) &middot; 36 กองทุนทดแทน &middot; '
                                  . '39 นอกสังกัดสาธารณสุข &middot; 32 ทุพลภาพ '
                                  . 'เพราะ ปกส. จ่ายเงินคืนใบพวกนี้จริง ถ้าไม่นับเข้าฐาน '
                                  . 'เงินจะเข้าช่อง "ได้รับเงิน" โดยไม่มีลูกหนี้คู่กัน แล้วช่อง "ยังไม่ได้รับเงิน" จะติดลบ '
                                  . '(ส.ค. 69 เคยติดลบ 1.31 ล้านด้วยเหตุนี้) &middot; '
                                  . '<b>ฝั่งผู้ป่วยนอกไม่ได้ทำแบบนี้</b> วัดแล้วขยับแค่หลักหมื่น'];
        } else {
            $ipd[] = ['ได้รับเงิน', 'กองนี้ยังไม่มีใบแจ้งยอดให้นำเข้า ช่องนี้จึงเป็น 0'];
        }
        return $ipd;
    }
    return [['แหล่งข้อมูล', 'ยังไม่ได้บันทึกไว้']];
}

/**
 * ***คำอธิบายกล่องเดียวกันของคนละกอง ไม่เหมือนกัน***
 * (mazza 3 พ.ย. 2569 "นิยามหรือคำอธิบายแต่ละกองไม่เหมือนกันนะครับ
 *  ตอนนี้คลิกไปที่เครื่องหมายมันจะอธิบายเงื่อนไขเดียวกันไหมครับ" - ใช่ ชุดเดียวกันหมด)
 *
 * UC / อปท. อ่านตารางผล REP+STM รายเคส ส่วน ขรก. / ปกส. อ่านตารางพักของแอปส่งออก
 * คนละตาราง คนละคำว่า "ผ่าน" ถ้าโชว์ข้อความเดียวกันคนอ่านจะไปหาตารางผิดตัว
 *
 * คืนเฉพาะบรรทัด "แหล่งของกองนี้" ของแต่ละกล่อง ที่เหลือใช้ข้อความกลางร่วมกัน
 * @return array [chip key => HTML]
 */
function ct_chip_fund_rows(string $code): array
{
    $isUct = in_array($code, ['uc_opd', 'uc_ipd', 'lgo_opd', 'lgo_ipd'], true);
    $ipd   = substr($code, -4) === '_ipd';
    $tb    = $ipd ? 'uc_claim_ip_ma' : 'uc_claim_op_ma';
    $key   = $ipd ? 'an' : 'vn';

    if ($isUct) {
        $trace = $ipd
            ? '<code>uc_claim_ip_ma</code> &middot; <code>ovst_fund_batch_item_ma</code> &middot; '
            . '<code>cipn_sent_ma</code> &middot; <code>ovst_eclaim_sent_ma</code>'
            : '<code>uc_claim_op_ma</code> &middot; <code>fdh_fee_schedule</code> &middot; '
            . '<code>ovst_eclaim</code> (moph 200) &middot; <code>ovst_eclaim_sent_ma</code> &middot; '
            . '<code>ovst_fund_batch_item_ma</code>';
        return [
            'chip_total' => 'ยอดส่งเบิก <b>+</b> ใบที่เป็นลูกหนี้แต่ยังไม่มีร่องรอยการส่ง'
                          . ($code === 'uc_opd' ? ' <b>+</b> กล่อง UC เหมาจ่ายรายหัว' : '')
                          . ' &middot; ตัดเคสที่ไม่มีลูกหนี้ / ไม่ต้องเบิก ออกแล้ว',
            'chip_sent'  => "{$key} ที่สิทธิเข้ากองนี้ <b>และ</b> มีค่าใช้จ่ายเป็นลูกหนี้ "
                          . '(<code>opitemrece.paidst = \'02\'</code>) <b>และ</b> ยืนยันได้จาก'
                          . "ตารางการส่งออกจริงตารางใดตารางหนึ่ง: $trace หรือไฟล์ที่นำเข้าเองที่หน้า <b>นำเข้าไฟล์</b>",
            /* ***อปท. ยังไม่เคยได้ไฟล์ STM เลย*** ช่องนี้จึงเกือบเป็น 0 ทั้งที่ REP อนุมัติไปแล้ว
               ต้องเขียนกำกับไว้ ไม่งั้นผู้บริหารอ่านว่า "เบิกไปแล้วไม่ได้เงินสักบาท" */
            'chip_recv'  => "<code>$tb</code> ที่ <code>stage = 'paid'</code> ยอด <code>paid_amount</code> "
                          . 'มาจากไฟล์ใบแจ้งยอด STM ที่นำเข้าในแอป fdh_claim แล้วจับคู่กลับด้วย'
                          . 'เลขบัตรประชาชน + วันบริการ (ไฟล์ STM ไม่มี SEQ ให้ผูก)'
                          . (substr($code, 0, 3) === 'lgo'
                             ? ' &middot; <b>กอง อปท. ยังไม่เคยได้ไฟล์ STM เลยสักใบ</b> ช่องนี้จึงเกือบเป็น 0 '
                             . 'ทั้งที่ REP อนุมัติไปแล้ว ไม่ได้แปลว่าไม่ได้เงิน - ต้องขอไฟล์ STM กอง อปท. เพิ่ม'
                             : ''),
            'chip_passw' => "<code>$tb</code> ที่ <code>stage</code> เป็น <code>pass</code> หรือ "
                          . "<code>part</code> ยอด <code>approve_amount</code> (ยอดอนุมัติตามไฟล์ REP)",
            'chip_c'     => "<code>$tb</code> ที่ <code>stage = 'cc'</code> ยอด <code>charge</code> "
                          . '(ยอดเรียกเก็บที่ สปสช. ตีกลับ)',
            'chip_check' => [
                'src' => "ใบที่อยู่ในกล่อง <b>ยอดส่งเบิก</b> แล้วแต่ยังไม่มีผลใน REP "
                       . "(ไม่มีแถวใน <code>$tb</code> หรือมีแต่ <code>stage = 'sent'</code>) "
                       . 'ยอดใช้<b>ยอดลูกหนี้</b> ให้ฐานเดียวกับกล่องยอดส่งเบิก'
                       . ($code === 'uc_opd'
                          ? ' &middot; <b>นับเฉพาะใบที่มีสิทธิ์ได้ REP</b> คือ '
                          . '<code>visit_pttype.hospmain &lt;&gt; ' . ct_hosp_code_label() . '</code> '
                          . 'หรือ <code>= ' . ct_hosp_code_label() . '</code> แต่มีทะเบียน '
                          . '<code>ovst_fee_schedule</code> &middot; '
                          . 'ที่เหลือไปอยู่กล่อง "UC เหมาจ่ายรายหัว"'
                          : ($code === 'uc_ipd'
                             ? ' &middot; ผู้ป่วยใน<b>ไม่ต้องเช็คเงื่อนไข FS</b> เพราะเบิกตาม DRG ทุกใบ'
                             : '')),
                /* ***เหตุที่ค้าง - mazza 3 พ.ย. 2569 สั่งให้ใส่ไว้ตรงนี้***
                   คำถามที่โดนถามซ้ำคือ "ทำไมค้างเยอะ" ต้องตอบได้ที่หน้าจอเลย
                   ไล่ UC IPD ส.ค. 69 แล้วพบว่าทุกใบมี DRG ครบและส่งไปแล้ว
                   ไม่มีใบไหนค้างที่เรา = ค้างฝั่งปลายทางล้วน */
                'rows' => [
                    ['เหตุที่ค้างอยู่กองนี้',
                     '<b>1) สปสช. ยังไม่ออกผลให้ใบพวกนี้จริง ๆ</b> ค้างที่เขา ต้องไปตามที่หน้าเว็บ สปสช. '
                   . '&middot; <b>2) มีไฟล์ REP ใหม่ที่ยังไม่ได้โหลดมานำเข้า</b> '
                   . 'เข้าหน้าเว็บ สปสช. ถ้าเจอเลข REP ที่ยังไม่เคยเห็น ให้ดาวน์โหลดมาวางในโฟลเดอร์ REP '
                   . 'แล้วนำเข้าซ้ำ (<b>นำเข้าซ้ำไม่เบิ้ล</b>) ตัวเลขก้อนนี้จะลดลงทันที'],
                    ['เช็คก่อนว่าค้างที่เราไหม',
                     'ฝั่งผู้ป่วยในต้องมี DRG ครบก่อนถึงส่งได้ &mdash; ถ้าในกล่องนี้ยังมีใบที่ไม่มี DRG '
                   . 'แปลว่าค้างที่เรา ต้องไปตามเวชระเบียนก่อน (ส.ค. 69 ตรวจแล้วมี DRG ครบ 450/450 ใบ '
                   . 'และจำหน่ายเกิน 60 วันทุกใบ = ค้างฝั่งปลายทางล้วน)'],
                ],
            ],
            'chip_norep' => $code === 'uc_opd'
                          ? 'visit สิทธิ UC ที่ <b>แม่ข่ายเป็นเรา</b> '
                          . '(<code>visit_pttype.hospmain = ' . ct_hosp_code_label() . '</code>) '
                          . '<b>และไม่มีทะเบียน</b> '
                          . '<code>ovst_fee_schedule</code> &mdash; <b>นับทุกใบ</b> ไม่เช็คร่องรอยการส่ง '
                          . 'และไม่เช็คว่ามีลูกหนี้หรือไม่ &middot; เงินแยกสองบรรทัด '
                          . 'ลูกหนี้ = <code>paidst 02</code> · ชำระเงินเอง = <code>paidst 01 + 03</code>'
                          : ($code === 'uc_ipd'
                             ? 'ผู้ป่วยในเบิกตาม <b>DRG</b> ได้ทุกใบ ไม่มีก้อนเหมาจ่ายรายหัว ช่องนี้เป็น 0'
                             : 'กองนี้ไม่มีงบเหมาจ่ายรายหัว ช่องนี้เป็น 0 เสมอ (ใช้กับ UC ผู้ป่วยนอกเท่านั้น)'),
            'chip_notyet' => "{$key} ที่เป็นลูกหนี้ของกองนี้ แต่<b>ไม่เจอในตารางการส่งออกเลยสักตาราง</b>",
        ];
    }

    if ($code === 'ocs_opd' || $code === 'sss_opd') {
        $csop = $code === 'ocs_opd';
        $lst  = $csop ? 'ovst_sks_billtran_list_ma' : 'ovst_sss_billtran_list_ma';
        $stm  = $csop ? 'ovst_sks_stm_item_ma' : 'ovst_sss_stm_item_ma';
        $app  = $csop ? 'CSOP Export' : 'SSOP Export';
        $ca   = $csop ? '' : ' &middot; ตัดคนไข้คลินิกมะเร็ง (CA) ออกทุกจุด เพราะเบิกคนละช่องทาง';
        return [
            'chip_total' => "<b>คิวใบของแอป $app</b> (<code>$lst</code> ตัด <code>process_ok = 'X'</code> "
                          . "ที่ปิดเคสแล้ว) ไม่ใช่จำนวน visit ที่เรานับเอง$ca",
            'chip_sent'  => $csop
                ? '<code>ovst_sks_sent_ma</code> = ประวัติใบที่ยิงออกไปจริง จับคู่รายใบด้วย <code>invno</code>'
                : "<code>$lst</code> ที่ <code>process_ok</code> เป็น <code>S</code> / <code>Y</code> / "
                . '<code>N</code> (เกณฑ์เดียวกับจอ SSOP Export)',
            'chip_recv'  => "<code>$stm</code> จับคู่<b>รายใบ</b>ด้วย <code>invno</code> "
                          . "ไม่ใช่รวมตามช่วงวันที่ เพื่อให้ได้เลขเดียวกับจอ $app",
            'chip_passw' => "<code>$lst</code> ที่ <code>process_ok = 'Y'</code> ยอด <code>claimamt</code>",
            'chip_c'     => "<code>$lst</code> ที่ <code>process_ok = 'N'</code> = ใบที่ถูกตีกลับและ"
                          . '<b>ยังไม่ได้แก้</b> ณ ตอนนี้ (ไม่ใช่ยอดสะสม)',
            'chip_check' => "<code>$lst</code> ที่ยิงออกไปแล้วแต่ <code>process_ok</code> ยังไม่เป็น Y/N "
                          . '= ใบยังค้างอยู่ที่ระบบปลายทาง',
            'chip_norep' => 'กองนี้ไม่มีเงื่อนไขนี้ ช่องนี้เป็น 0 เสมอ (ใช้กับ UC เท่านั้น)',
            'chip_notyet' => "<code>$lst</code> ที่ <code>process_ok</code> <b>ว่าง</b> = แอปเตรียมใบไว้แล้ว "
                           . 'แต่ยังไม่ได้กดยิง (จึงไม่เรียกว่าไม่ประสงค์เบิก)',
        ];
    }

    /* ---- ผู้ป่วยใน ขรก. / ปกส. ----
       ***ผ่าน กับ ไม่ผ่าน อ่านคอลัมน์เดียวกันแต่คนละค่า*** เขียนแยกให้ชัด
       ไม่งั้นคนอ่านต้องเดาเองว่าค่าไหนคือช่องที่กำลังดูอยู่ */
    $pass = $code === 'sss_ipd'
        ? '<code>cipn_reply_ma.reply_status = \'Y\'</code> ที่แอป ssop_export เขียนตอนนำเข้าไฟล์ตอบกลับ'
        : '<code>cipn_billtran_ma.cipn_tcode = \'A\'</code> ที่แอป csop_export เขียน';
    $fail = $code === 'sss_ipd'
        ? '<code>cipn_reply_ma.reply_status = \'N\'</code> = ไฟล์ตอบกลับบอกว่าไม่ผ่าน'
        : '<code>cipn_billtran_ma.cipn_tcode = \'C\'</code> = ต้องแก้แล้วส่งใหม่ '
        . '(<code>T</code> คือยังรอผล ไม่นับตรงนี้)';
    $stm = $code === 'sss_ipd'
        ? '<code>cipn_stm_item_ma.reimb</code> = เงินที่จ่ายคืน (ไม่ใช่ <code>copay</code> '
        . 'ซึ่งเป็นส่วนที่คนไข้ร่วมจ่าย) ผูกเดือนด้วยวันจำหน่าย'
        : '<code>ovst_sks_stm_item_ma</code> ที่ <code>fund = \'CIPN\'</code> '
        . '(ใบแจ้งยอด สกส. ใบเดียวกับ OPD แยกด้วยคอลัมน์ fund)';
    return [
        'chip_total' => 'admission ที่สิทธิเข้ากองนี้ และมีรายการที่สิทธิเป็นคนจ่าย '
                      . '(<code>opitemrece.paidst = \'02\'</code>) ผูกเดือนด้วย<b>วันจำหน่าย</b>',
        'chip_sent'  => '<code>ovst_fund_batch_item_ma</code> (รอบส่งแยกกองของแอป fdh_claim '
                      . '&mdash; ฝั่งผู้ป่วยในเก็บ <code>an</code> ไว้ในคอลัมน์ชื่อ <code>vn</code>) '
                      . 'และ <code>cipn_sent_ma</code> (ส่งตรงจากจอ HOSxP)',
        'chip_recv'  => $stm,
        'chip_passw' => $pass,
        'chip_c'     => $fail,
        'chip_check' => 'ส่งไปแล้วแต่ยังไม่มีแถวผลตอบกลับให้ <code>an</code> นั้น',
        'chip_norep' => 'กองนี้ไม่มีเงื่อนไขนี้ ช่องนี้เป็น 0 เสมอ (ใช้กับ UC เท่านั้น)',
        'chip_notyet' => 'admission ที่เป็นลูกหนี้ แต่ไม่เจอในรอบส่งและไม่เจอใน <code>cipn_sent_ma</code>',
    ];
}

/** แทนบรรทัด "แหล่ง" ด้วยข้อความของกองนั้น ถ้าไม่มีให้แทรกเป็นบรรทัดที่สอง */
function ct_rows_src(array $rows, string $html): array
{
    foreach ($rows as $i => $r) {
        if (in_array($r[0], ['แหล่ง', 'แหล่งของกองนี้', 'แหล่งข้อมูล', 'ตารางหลัก'], true)) {
            $rows[$i] = ['แหล่งของกองนี้', $html];
            return $rows;
        }
    }
    array_splice($rows, min(1, count($rows)), 0, [['แหล่งของกองนี้', $html]]);
    return $rows;
}
/**
 * คำอธิบายกลางที่ใช้ร่วมกันทุกสไลด์
 * @return array คีย์ => ['t' => หัวข้อ, 'r' => [[ป้าย, คำอธิบาย HTML], ...], 'w' => ข้อควรระวัง]
 */
function ct_src_defs(string $cum, string $mon): array
{
    $d = [];

    /* ***ห้ามเขียนตายว่า "สะสม"*** ตั้งแต่ v63 ค่าตั้งต้นเป็นรายเดือน
       ข้อความต้องบอกว่าเลขที่เห็นอยู่ขึ้นกับสวิตช์ ไม่งั้นคำอธิบายขัดกับตัวเลขข้าง ๆ */
    $range = 'ตามสวิตช์ <b>แสดงยอดสะสม</b> ที่แถบเครื่องมือด้านบน &mdash; '
           . 'ไม่ติ๊ก = <b>เฉพาะ ' . $mon . '</b> (ค่าตั้งต้น) &middot; ติ๊ก = ' . $cum;

    $d['hero_sent'] = ['t' => 'ยอดส่งเบิก ' . $mon, 'r' => [
        ['ช่วงเวลา', '<b>เฉพาะ ' . $mon . '</b> เดือนเดียว ไม่ใช่ยอดสะสม'],
        ['คิดยังไง', 'บวก "ยอดส่งเบิก" ของทั้ง 8 กองทุนในเดือนนั้น = แท่งกราฟรายกองทุนข้างล่างบวกกันพอดี'],
        ['แต่ละกอง', 'มาจากคนละตาราง เปิดสไลด์ของกองนั้น (ปุ่มกองทุนแถวบน) แล้วกดปุ่ม i ข้างชื่อกอง'],
        ['หน่วยนับ', '<b>ผู้ป่วยนอกนับเป็น visit</b> (ครั้งที่มารับบริการ) ไม่ใช่จำนวนคน '
                   . 'คนเดียวมาหลายครั้งนับหลาย visit &middot; <b>ผู้ป่วยในนับเป็น AN</b> (การนอนหนึ่งครั้ง) '
                   . '&middot; จอที่รวมสองฝั่งจะเขียนว่า visit/AN เพราะเป็นคนละหน่วยที่บวกกันอยู่'],
    ], 'w' => 'นี่คือ <b>"ส่งเบิกไปแล้วเท่าไหร่"</b> ไม่ใช่ "ได้เงินแล้วเท่าไหร่" '
            . 'เงินที่ได้รับจริงอยู่ที่ชิป <b>ตอบกลับ STM</b>'];

    $d['hero_rate'] = ['t' => 'อัตราผ่านการตรวจสอบ', 'r' => [
        ['สูตร',     'ผ่าน &divide; (ผ่าน + ติด C) &mdash; <b>ฐานคือเคสที่รู้ผลแล้วเท่านั้น</b>'],
        ['ทำไม',     'ถ้าหารด้วย "ส่งเบิกทั้งหมด" เดือนที่ปลายทางยังไม่ตอบกลับจะถูกกดให้ดูแย่เอง '
                   . 'เคยวัดได้ว่าต่างกันถึง 31.6 จุดทั้งที่งานเหมือนกัน'],
        ['ช่วงเวลา', 'เฉพาะ ' . $mon],
    ], 'w' => 'กองที่ยังไม่มีไฟล์ตอบกลับจะไม่แสดง % เพราะยังตัดสินไม่ได้ว่าผ่านหรือตก'];

    $d['mon'] = ['t' => 'ช่วงเวลาที่นับ: เฉพาะ ' . $mon, 'r' => [
        ['นับจาก',       'เดือนที่เลือกอยู่<b>เดือนเดียว</b> ทั้งสไลด์ใช้ฐานเดียวกันหมด '
                       . 'แถบเขียว แถวชิป วงโดนัท และกราฟแท่ง จึงบวกลบกันได้ตรง'],
        ['อยากดูสะสม',   'ติ๊ก <b>แสดงยอดสะสม</b> ที่แถบเครื่องมือด้านบน แถวชิป วงโดนัท '
                       . 'และกล่องติด C จะเปลี่ยนเป็นยอดสะสมตั้งแต่เริ่มใช้ระบบทันที (ไม่ต้องโหลดหน้าใหม่)'],
        ['ทำไมยังต้องมีสะสม', 'ใบแจ้งยอดงวดเดียวจ่ายงานหลายเดือนปนกัน บางเดือนจึงได้รับเงินมากกว่า '
                       . 'ยอดที่บันทึกว่าส่ง (ติดลบ) พอรวมสะสมถึงสมเหตุผล'],
    ], 'w' => 'เลขใหญ่ในแถบเขียวกับกราฟแท่งเป็น<b>รายเดือนเสมอ</b> ไม่เปลี่ยนตามสวิตช์'];

    $d['cum'] = ['t' => 'ช่วงเวลาที่นับ: ' . $cum, 'r' => [
        ['นับจาก',       'เดือนแรกที่เริ่มใช้ระบบ ถึง<b>สิ้นเดือนที่เลือกอยู่</b> ไม่รวมเดือนถัดไป'],
        ['เปลี่ยนได้',   'กดปุ่มเดือนด้านบน ช่วงนี้จะขยับตาม (เลือก ก.ย. = ส.ค. + ก.ย.)'],
        ['ทำไมต้องสะสม', 'ใบแจ้งยอดงวดเดียวจ่ายงานหลายเดือนปนกัน ดูรายเดือนจะเพี้ยน '
                       . 'เคยเจอ ขรก. OPD เดือนหนึ่งได้รับเงินมากกว่ายอดที่บันทึกว่าส่ง (ติดลบ) '
                       . 'พอรวมสะสมถึงสมเหตุผล'],
    ], 'w' => '<b>ตอนนี้กำลังผสมสองฐานอยู่</b> แถบเขียวเลขใหญ่กับกราฟแท่งยังเป็นเฉพาะเดือนที่เลือก '
            . 'ส่วนแถวชิป วงโดนัท และกล่องติด C เป็นยอดสะสม &mdash; เอาไปลบกันตรง ๆ ไม่ได้ '
            . 'ถ้าไม่อยากผสม ให้เอาติ๊ก <b>แสดงยอดสะสม</b> ออก'];

    $d['chip_total'] = ['t' => 'ยอดผู้รับบริการรวม', 'r' => [
        ['คืออะไร',         'จำนวนเคสที่เป็น<b>ตัวหาร</b>ของกองนี้ ไม่ใช่จำนวนคนไข้ทั้งโรงพยาบาล'],
        ['UC / อปท.',       'นับ visit จาก <code>ovst</code> + <code>opitemrece</code> (IPD ใช้ <code>ipt</code>) '
                          . 'ตามสิทธิที่แมปเข้ากองนั้น แล้วหักเคสที่ไม่ต้องเบิกออก'],
        ['ขรก. / ปกส. OPD', 'ใช้ <b>คิวของแอปส่งออก</b> เป็นตัวหาร ไม่ใช่จำนวน visit ที่เรานับเอง '
                          . 'เพราะ ETL ของแอปคัดตามเกณฑ์ สกส. / ประกันสังคม มาแล้ว'],
        ['ช่วงเวลา',        $range],
    ], 'w' => 'เคสที่แอปส่งออกตัดทิ้งไม่ได้หายไป ไปอยู่บรรทัด "ไม่รวมเคสที่ไม่ต้องเบิก" ใต้แถวชิป'];

    $d['box1'] = ['t' => 'ยอดผู้รับบริการ', 'r' => [
        ['ยอดบริการรวม', 'คนไข้ที่มารับบริการและ<b>สิทธิเข้าเงื่อนไขของกองนี้</b> '
                       . '(จองเคลม / UC ทั้งรหัส ' . ct_hosp_code_label() . ' และอื่น ๆ / เบิก FS / '
                       . 'ข้าราชการจ่ายตรง / ประกันสังคมที่ขึ้นทะเบียนกับเรา / อปท.) &middot; '
                       . 'ตัดเคสที่ไม่มีค่าใช้จ่ายและเคสที่ไม่ต้องเบิกออกแล้ว'],
        ['ยอดส่งเบิกเหมาจ่าย', 'UC ที่<b>เราเป็นหน่วยบริการหลักของคนไข้เอง</b> '
                            . '(<code>visit_pttype.hospmain = ' . ct_hosp_code_label() . '</code>) '
                            . 'และ<b>ไม่มีทะเบียน</b> '
                            . '<code>ovst_fee_schedule</code> &mdash; เงินอยู่ในงบเหมาจ่ายรายหัว ไม่มี REP ตอบกลับ '
                            . 'ยอดในช่องนี้คือ<b>ยอดลูกหนี้</b>'],
        ['ยอดส่งเบิกตาม FS', 'ที่<b>ส่งเบิกรายเคสออกไปแล้วจริง</b> ยืนยันได้จากตารางการส่งออก '
                          . 'กำลังรอผลตรวจ (REP) หรือรู้ผลไปแล้ว &middot; แถวชิปข้างล่างคือการแตกก้อนนี้ออกเป็นสถานะ'],
        ['ยังไม่ได้ส่งเบิก', '<b>ส่วนที่เหลือ</b> = ยอดบริการรวม &minus; เหมาจ่าย &minus; ส่งเบิกรายเคส '
                        . '&middot; คือใบที่เป็นลูกหนี้แต่<b>ยังไม่เจอร่องรอยการส่งในฐานเลยสักตาราง</b> '
                        . '&middot; <b>เป็นเงินที่ยังเบิกได้</b> ไม่ใช่ของที่ตั้งใจไม่เบิก '
                        . '&middot; รวมใบที่<b>ช่องประสงค์เบิกยังว่างอยู่</b> ด้วย ว่างแปลว่ายังไม่ได้คีย์ ไม่ใช่ปฏิเสธ'],
        ['ไม่มีบรรทัดไม่ประสงค์เบิก', 'ใบที่<b>คีย์ไว้ว่าไม่เบิก</b> '
                        . '(<code>visit_pttype.request_funds = \'N\'</code>) '
                        . '<b>ไม่อยู่ในกล่องนี้ทั้งก้อน</b> ไม่ว่าจะบรรทัดไหน '
                        . 'เพราะไม่ใช่เงินที่เราจะไปเบิก เอามานับแล้วจะดูเหมือนค้างส่ง '
                        . '&middot; ส.ค. 69 มี 5 AN 8,172 บาท (ผู้ป่วยนอกไม่มีเลย) '
                        . 'ไล่รายใบแล้ว<b>เป็นทารกแรกเกิด 4 ใบ</b> ที่ทำบัตรเป็นชำระเงินเองไว้ก่อน '
                        . 'แล้วมาใส่บัตรทองทีหลัง ตัว N ค้างอยู่บนสิทธิเดิมที่เปลี่ยนทิ้งแล้ว'],
        ['ช่องว่างไม่ใช่ไม่ประสงค์เบิก', 'ส.ค. 69 ฝั่งผู้ป่วยในช่องนี้<b>ว่างถึง 772 AN จาก 4,352</b> '
                        . 'เพราะ <code>request_funds</code> เป็นช่องของจอผู้ป่วยนอก '
                        . 'ตาราง <code>ipt_pttype</code> ไม่มีช่องนี้ให้คีย์เลย '
                        . 'ใบที่ว่างจึงอยู่ในบรรทัด "ยังไม่ได้ส่งเบิก" ซึ่ง<b>ต้องไปตาม</b> '
                        . 'ถ้าตีเป็นไม่ประสงค์เบิกจะปิดบัญชีเงินที่ยังเบิกได้ไปเงียบ ๆ '
                        . '&middot; ใช้เกณฑ์นี้เฉพาะ <b>UC กับ อปท.</b> กองอื่นมีตารางรอบส่งของตัวเองอยู่แล้ว'],
        ['ทำไมบรรทัดบนไม่เรียกว่าไม่ประสงค์เบิก', 'ไล่รายใบของ ส.ค. 69 ฝั่งผู้ป่วยในแล้ว '
                        . '<b>จำหน่ายครบทุกใบ มี DRG ครบทุกใบ และไม่มีร่องรอยส่งเลยสักช่อง</b> '
                        . 'คือยังไม่ได้ส่ง ไม่ใช่ตั้งใจไม่เบิก &middot; '
                        . 'ส่วนคนที่<b>ไม่ประสงค์เบิกจริง</b> ถูกตัดออกจากกล่องนี้ไปแล้วทั้งก้อน'],
        ['ต้องทำอะไร', 'ส่วนใหญ่เป็นใบที่จำหน่ายช่วงปลายเดือน รอบส่งตามมาทีหลัง ถือว่าปกติ '
                     . '&middot; <b>ที่ต้องไปตามคือใบที่จำหน่ายมานานแล้วแต่ยังไม่ส่ง</b> '
                     . '&middot; ส.ค. 69 ไล่รายใบแล้ว <b>ราว 1 ใน 3 ของก้อนนี้จำหน่ายก่อนกลางเดือน</b> '
                     . 'ขอรายชื่อ AN ไปไล่ใน HOSxP ได้'],
        ['สามบรรทัดกลางบวกกลับได้', 'เหมาจ่าย + ส่งเบิกรายเคส + ยังไม่ได้ส่งเบิก = ยอดบริการรวม '
                                 . 'พอดีทั้งจำนวน visit/AN และยอดเงิน '
                                 . 'และ ผู้ป่วยนอก + ผู้ป่วยใน = ทั้งหมด พอดีเช่นกัน'],
        ['รับชำระเงินจากส่วนต่าง', 'เงินที่<b>คนไข้ควักจ่ายเอง</b> '
                                . '(<code>paidst 01</code> ชำระเองเบิกได้ + <code>03</code> ชำระเองเบิกไม่ได้) '
                                . 'แยกว่าใบนั้น<b>ออกใบเสร็จแล้วหรือยัง</b> (<code>rcpt_print</code> สถานะ OK) '
                                . '&middot; ฝั่งผู้ป่วยในเทียบด้วย AN เพราะ HOSxP เก็บ AN ไว้ในคอลัมน์ชื่อ vn'],
    ], 'w' => '<b>บรรทัดสุดท้ายเป็นเงินคนละก้อน</b> สี่บรรทัดบนเป็นยอดลูกหนี้ (สิทธิเป็นคนจ่าย) '
            . 'ส่วนบรรทัดล่างเป็นเงินที่คนไข้จ่าย เอาไปบวกกันไม่ได้ &middot; '
            . '"ยังไม่ออกใบเสร็จ" ไม่ได้แปลว่าเก็บเงินไม่ได้เสมอไป บางใบออกใบเสร็จข้ามเดือน'];

    $d['chip_sent'] = ['t' => 'ยอดส่งเบิก', 'r' => [
        ['คืออะไร',  'ทุกบาทที่มีร่องรอยว่า<b>ส่งออกไปแล้ว</b> ไม่ว่าปลายทางจะตอบกลับหรือยัง'],
        ['แหล่ง',    'ต่างกันตามกอง เปิดสไลด์ของกองนั้นแล้วกดปุ่ม i ข้างชื่อกอง จะบอกตารางที่ใช้'],
        ['รวมด้วย',  'ใบที่ส่งผ่านไฟล์ e-Claim ที่นำเข้าเองที่หน้า <b>นำเข้าไฟล์</b> ก็นับเป็นส่งแล้ว'],
        ['ช่วงเวลา', $range],
    ], 'w' => ''];

    $d['chip_notyet'] = ['t' => 'ไม่ประสงค์เบิก / ในคิว ยังไม่ส่ง', 'r' => [
        ['สูตร',               'ยอดผู้รับบริการรวม &minus; ยอดส่งเบิก &mdash; ทุกบาทที่<b>ยังไม่มีร่องรอยการส่ง</b> '
                             . 'ในตารางไหนเลย (FDH / e-Claim / รอบส่งแยกกอง)'],
        ['เคสพวกนี้คือใคร',    'ส่วนใหญ่จองเคลมไว้แล้ว (<code>fdh_claim_status</code> = Y) แต่ยังไม่ได้ส่งออกไป '
                             . 'ขอรายชื่อ vn / hn / วันที่ ไปไล่ใน HOSxP ได้'],
        ['"ในคิว ยังไม่ส่ง"',  'ป้ายนี้ขึ้นเฉพาะ ขรก. / ปกส. OPD แปลว่า<b>แอปเตรียมใบไว้แล้วแต่ยังไม่กดยิง</b> '
                             . 'อ่านจาก <code>*_billtran_list_ma</code> ที่ <code>process_ok</code> ว่าง '
                             . 'สองกองนี้ไม่ใช้คำว่าไม่ประสงค์เบิก เพราะเตรียมใบแล้ว = ตั้งใจเบิกแน่นอน'],
    ], 'w' => '<b>ชื่อช่องกับนิยามในฐานไม่ตรงกันเป๊ะ</b> &mdash; คำว่า "ไม่ประสงค์เบิก" ในฐาน '
            . 'หมายถึง <code>visit_pttype.request_funds = \'N\'</code> ซึ่งเป็นคนละก้อน '
            . 'ซึ่งถูกตัดออกจากกล่องยอดผู้รับบริการไปทั้งก้อนแล้ว &middot; '
            . 'ช่องนี้คือ "ส่งไม่ทัน / ยังไม่ได้ส่ง" ไม่ใช่ "ตั้งใจไม่เบิก" &middot; '
            . '<b>อย่าเอาไปเทียบกับการ์ด "รอส่ง" บนจอ SSOP</b> ของเขานับจาก visit ต้นทางแล้วกรองอีกชั้น'];

    $d['chip_norep'] = ['t' => 'UC เหมาจ่ายรายหัว (ส่งเบิกแต่ไม่มี REP)', 'r' => [
        ['คือใคร',   'คนไข้สิทธิ UC ที่<b>โรงพยาบาลเราเป็นหน่วยบริการหลักของเขาเอง</b> '
                   . '(<code>visit_pttype.hospmain = ' . ct_hosp_code_label() . '</code>) '
                   . 'และเคสนั้น<b>ไม่เข้าเกณฑ์ Fee Schedule</b> '
                   . '(ไม่มีทะเบียนใน <code>ovst_fee_schedule</code>)'],
        ['ทำไมไม่มี REP', 'เงินของคนกลุ่มนี้ สปสช. จ่ายมาเป็น<b>งบเหมาจ่ายรายหัว</b>ล่วงหน้าแล้ว '
                        . 'ไม่ได้จ่ายรายครั้ง จึงไม่มีผลตรวจรายเคสตอบกลับมา '
                        . '<b>รอไปก็ไม่มีอะไรเข้า ไม่ใช่งานค้าง</b>'],
        ['สองบรรทัดในกล่อง', '<b>ลูกหนี้</b> = ค่ารักษาที่ลงเป็นลูกหนี้สิทธิ (<code>paidst 02</code>) '
                          . 'ก้อนนี้อยู่ในงบเหมาจ่ายแล้ว เบิกเพิ่มไม่ได้ &middot; '
                          . '<b>ชำระเงินเอง (ออกใบเสร็จ)</b> = ส่วนที่เก็บจากคนไข้ '
                          . '(<code>paidst 01</code> ชำระเองเบิกได้ + <code>03</code> ชำระเองเบิกไม่ได้) '
                          . '<b>เงินก้อนนี้เข้าโรงพยาบาลแล้ว</b>'],
        ['ใบเดียวอยู่ได้ทั้งสองบรรทัด', 'visit เดียวมีได้ทั้งรายการที่สิทธิจ่ายและรายการที่คนไข้จ่ายเอง '
                                    . 'สองบรรทัดนี้จึง<b>แยกเงิน ไม่ใช่แยกใบ</b> จำนวนใบบวกกันไม่ได้ '
                                    . '(ส.ค. 69 ทั้งกล่อง 32,599 ใบ &middot; มีลูกหนี้ 31,301 ใบ &middot; '
                                    . 'มีส่วนที่ชำระเงินเอง 12,054 ใบ ซึ่งซ้อนอยู่ในใบเดียวกัน)'],
        ['ไม่ได้อยู่ในกล่องส่งเบิก', 'กล่องนี้เป็น<b>ก้อนแยก</b> ไม่ได้ซ้อนอยู่ในกล่องยอดส่งเบิก '
                                 . 'ยอดผู้รับบริการรวม = <b>ยอดส่งเบิก + กล่องนี้ + ไม่ประสงค์เบิก</b>'],
        ['ของที่ต้องไปไล่', 'ในก้อนนี้ ส.ค. 69 มี <b>2,844 ใบที่ได้ REP กลับมาแล้วจริง</b> '
                        . '(เข้าเงินแล้ว 0.86 ล้าน) ทั้งที่ไม่มีทะเบียน FS &mdash; '
                        . 'แปลว่าเคสแบบนี้<b>เบิกได้</b> ใบอื่นที่เข้าเกณฑ์เดียวกันแต่ไม่ได้ลงทะเบียนไว้ '
                        . '<b>คือเงินที่หลุด</b> ต้องไปไล่ที่ทะเบียน Fee Schedule'],
        ['ใช้กับกองไหน', '<b>UC ผู้ป่วยนอกเท่านั้น</b> &middot; ผู้ป่วยในเบิกตาม DRG ได้ทุกใบ '
                       . 'ไม่มีเงื่อนไขนี้ &middot; อปท./ขรก./ปกส. ไม่มีงบเหมาจ่ายรายหัว ช่องนี้เป็น 0'],
    ], 'w' => '<b>"ชำระเงินเอง" ไม่ได้แปลว่าเก็บเงินคนไข้ผิด</b> คนไข้ UC จ่ายเองได้ในส่วนที่อยู่นอกสิทธิ '
            . '(ยานอกบัญชียาหลัก ห้องพิเศษ ของใช้ส่วนตัว ฯลฯ) &middot; '
            . 'แต่ถ้าตัวเลขนี้โตผิดปกติ ควรสุ่มดูว่าเก็บเงินในรายการที่สิทธิครอบคลุมอยู่หรือไม่'];

    $d['chip_check'] = ['t' => 'อยู่หน้าเว็บกองทุน (รอผลตอบกลับ)', 'r' => [
        ['REP คืออะไร', 'ไฟล์ตอบกลับผลตรวจรายเคสจากปลายทาง (สปสช. / สกส. / ประกันสังคม)'],
        ['คืออะไร', 'ส่งออกไปแล้ว ใบยัง<b>ค้างอยู่ที่ระบบของกองทุน</b> ยังไม่ตอบว่าผ่านหรือไม่ผ่าน'],
        ['สูตร',    'ยอดของใบที่อยู่ในกล่อง <b>ยอดส่งเบิก</b> แล้วแต่ยังไม่มีผลตอบกลับ '
                  . '<b>นับรายใบตรง ๆ</b> ไม่ใช่เศษที่เหลือจากการลบ'],
        ['กองที่กองอยู่ตรงนี้เยอะ', 'แปลว่าปลายทางยังไม่ส่งผลกลับมา <b>ไม่ได้แปลว่าเราช้า</b> &middot; '
                                  . 'ตารางที่ใช้ตัดสินต่างกันตามกอง กดปุ่ม i นี้บนสไลด์ของกองนั้นจะบอกตารางให้'],
    ], 'w' => ''];

    $d['chip_passw'] = ['t' => 'ตอบกลับ REP ผ่าน', 'r' => [
        ['คืออะไร', 'REP ตอบกลับว่าผ่านแล้ว แต่<b>เงินยังไม่เข้า</b> (ยังไม่พบในใบแจ้งยอด)'],
        ['สูตร',    'ยอดที่ REP บอกว่าผ่าน &minus; ยอดที่จับคู่กับใบแจ้งยอดได้แล้ว'],
        ['แปลว่า',  'เงินกำลังจะเข้า ไม่ต้องทำอะไรเพิ่ม'],
    ], 'w' => '<b>ไม่ใช่ยอดที่ผ่านทั้งหมด</b> ใบที่ผ่านแล้วและเงินเข้าแล้วถูกนับไปอยู่ช่อง '
            . '<b>ตอบกลับ STM</b> เรียบร้อย ถ้านับซ้ำทั้งสองช่องยอดจะเกิน &middot; '
            . 'ถ้าค้างตรงนี้นานผิดปกติ ให้ตรวจว่านำเข้าใบแจ้งยอดงวดล่าสุดที่หน้า <b>ใบแจ้งยอด</b> แล้วหรือยัง'];

    $d['chip_c'] = ['t' => 'ตอบกลับ REP ไม่ผ่าน', 'r' => [
        ['คืออะไร',  'ใบที่ REP ตีกลับว่าไม่ผ่าน (ติด C) และ<b>ยังไม่ได้แก้</b> ณ ตอนนี้'],
        ['แหล่ง',    '<code>ovst_sks_billtran_list_ma</code> (ขรก.) / '
                   . '<code>ovst_sss_billtran_list_ma</code> (ปกส.) ที่ <code>process_ok = \'N\'</code>'],
        ['ดูสาเหตุ', 'หน้า <b>ติด C และสาเหตุ</b> แยกรหัส error ให้ว่าติดเรื่องอะไรบ้าง'],
        ['ความสด',   ct_sb(true)],
    ], 'w' => '<b>ไม่ใช่ยอดสะสม</b> ใบที่เคยติดแล้วแก้จนผ่านถูกนับไปอยู่ "ผ่านแล้ว" เรียบร้อย '
            . 'ถ้าเอายอดสะสมมาใส่ด้วยจะนับซ้ำ (เคยวัดได้ว่าเกินไป 7.91 ล้าน)'];

    $d['chip_gap'] = ['t' => 'ส่วนต่างตามเกณฑ์กองทุน', 'r' => [
        ['คืออะไร', 'ของเคสที่<b>รู้ผลไปแล้ว</b> = ยอดที่โรงพยาบาลเรียกเก็บ &minus; เงินที่เข้าใบแจ้งยอด '
                  . 'กองทุนจ่ายตามเกณฑ์ของเขา ไม่ได้จ่ายตามที่เราเรียกเก็บ'],
        ['สูตร',    'ยอดส่งเบิก &minus; ตอบกลับ STM &minus; REP ผ่าน &minus; REP ไม่ผ่าน &minus; รอตอบ REP'],
        ['ในก้อนนี้มี 2 อย่าง', '<b>1) ถูกตัดตามเกณฑ์</b> ผู้ป่วยในจ่ายตาม DRG '
                       . '(น้ำหนักสัมพัทธ์ x อัตราฐาน) ผู้ป่วยนอกจ่ายตามรายการที่กองทุนรับ &middot; '
                       . '<b>2) ส่วนที่ต้นสังกัดจ่าย</b> (<code>approve_owner</code>) อนุมัติแล้วแต่ไม่ได้มา'
                       . 'ทางใบแจ้งยอดของ สปสช. &mdash; ส.ค. 69 UC OPD 6.34 ล้าน &middot; UC IPD ไม่มี'],
        ['ตัวอย่าง', 'ส.ค. 69 UC IPD ที่ได้เงินแล้ว 2,035 AN เรียกเก็บเฉลี่ยรายละ 26,021 บาท '
                   . 'ได้คืนเฉลี่ย 9,289 บาท = <b>35.7% ของที่เรียกเก็บ</b>'],
        ['ต้องทำอะไรไหม', '<b>ไม่ต้องตาม</b> ไม่ใช่งานค้าง เป็นส่วนต่างปกติของการเบิก '
                        . 'มีไว้ให้เห็นว่าเรียกเก็บเท่าไหร่ ได้จริงเท่าไหร่'],
    ], 'w' => '<b>ไม่ใช่เงินที่ยังรออยู่</b> ก่อนหน้านี้ก้อนนี้ถูกรวมอยู่ในช่อง "รอตอบ REP" '
            . 'ทำให้ดูเหมือนมีเงินค้างมากกว่าความเป็นจริง'];
    $d['chip_recv'] = ['t' => 'ตอบกลับ STM (เงินเข้าแล้ว)', 'r' => [
        ['STM คืออะไร', 'ใบแจ้งยอด (statement) ที่กองทุนส่งมาพร้อมการโอนเงินแต่ละงวด'],
        ['คืออะไร',     'เงินที่<b>กองทุนจ่ายคืน</b>จริงตามใบแจ้งยอด ไม่ใช่ยอดที่เราขอไป'],
        ['แหล่ง',       '<code>ovst_sks_stm_item_ma</code> (ขรก. OPD = CSOP / IPD = CIPN) &middot; '
                      . '<code>ovst_sss_stm_item_ma</code> (ปกส. OPD) &middot; '
                      . '<code>cipn_stm_item_ma</code> (ปกส. IPD) &middot; UC อ่านจากฐานของแอป fdh_claim'],
        ['นำเข้ายังไง', 'นำเข้าไฟล์ใบแจ้งยอดที่หน้า <b>ใบแจ้งยอด</b> คิดเป็นงวด นำเข้าซ้ำไม่เบิ้ล'],
        ['ความสด',      ct_sb(false) . ' - คิวรีนี้ใช้ 40 วินาที ดึงสดกลางที่ประชุมไม่ได้ '
                      . 'และใบแจ้งยอดเข้าเป็นงวด ไม่ได้เปลี่ยนรายชั่วโมง'],
    ], 'w' => '<b>คนละเรื่องกับยอดเงินหน้าใบเสร็จ</b>ที่ รพ. เก็บเองหน้าเคาน์เตอร์ &middot; '
            . 'กองที่ยัง<b>ไม่เคยได้ไฟล์ใบแจ้งยอด</b> (ตอนนี้คือ อปท. ทั้ง OPD และ IPD) '
            . 'ช่องนี้เกือบเป็น 0 ไม่ได้แปลว่าไม่ได้เงิน แปลว่ายังไม่มีไฟล์มาให้นำเข้า'];

    $d['donut'] = ['t' => 'สัดส่วนสถานะเคลม', 'r' => [
        ['คิดยังไง', 'คิดสถานะ<b>รายกองก่อน แล้วค่อยบวกกัน</b> ห้ามเอายอดรวมมาคิดทีเดียว '
                   . 'ไม่งั้นกองที่ "ผ่าน" เป็น 0 แต่มีเงินเข้าจะไปกลบกองอื่น'],
        ['หน่วย',    'ตามยอดเงิน (บาท) ไม่ใช่จำนวน visit'],
        ['บวกลงตัว', '5 สถานะไม่ซ้อนกันและรวมกันได้ยอดเต็มพอดี ทุกบาทอยู่ในกล่องใดกล่องหนึ่งเสมอ'],
        ['ช่วงเวลา', $range],
    ], 'w' => ''];

    $d['bars_fund'] = ['t' => 'ยอดเงินที่ส่งเบิกรายกองทุน', 'r' => [
        ['ช่วงเวลา',   '<b>เฉพาะ ' . $mon . '</b> ไม่ใช่ยอดสะสม (ต่างจากแถวชิปด้านบน)'],
        ['ค่าที่ใช้',  'ยอดส่งเบิกของแต่ละกอง บวกกันแล้วได้เลขใหญ่ในแถบเขียว'],
        ['เรียงยังไง', 'จากมากไปน้อย ความยาวแท่งเทียบกับกองที่มากที่สุด'],
    ], 'w' => ''];

    $d['bars_trend'] = ['t' => 'ยอดส่งเบิกรายเดือน', 'r' => [
        ['ช่วงเวลา',        'รายเดือน<b>แยกเดือน</b> นับถึงเดือนที่เลือกอยู่ ไม่ใช่ยอดสะสม'],
        ['ค่าที่ใช้',       'ยอดส่งเบิกของกองนี้ในเดือนนั้น'],
        ['ป้าย "ยังไม่ปิด"', 'เดือนที่ยังไม่จบ ตัวเลขจะขึ้นต่อได้อีก อย่าเอาไปเทียบตรง ๆ กับเดือนที่ปิดแล้ว'],
    ], 'w' => 'การส่งเบิกตามหลังวันบริการเป็นเดือน เดือนล่าสุดต่ำกว่าเดือนก่อนจึงเป็นเรื่องปกติ'];

    $d['cblock'] = ['t' => 'ติด C และการแก้ไข', 'r' => [
        ['ติด C ทั้งหมด',  'ทุกใบที่เคยถูกตีกลับในช่วงที่นับ (รายเดือน หรือ สะสม ตามสวิตช์ด้านบน)'],
        ['แก้แล้วผ่าน',    'สะสม &minus; ยังค้าง (หน้าจอคิดให้ ไม่ได้เก็บซ้ำในฐาน)'],
        ['ยังค้างต้องแก้', 'สถานะ ณ ตอนนี้ จาก <code>*_billtran_list_ma</code> ที่ <code>process_ok = \'N\'</code>'],
        ['ดูสาเหตุ',       'หน้า <b>ติด C และสาเหตุ</b> แยกตามรหัส error พร้อมคำอธิบายรหัส'],
    ], 'w' => '<b>ปกส. ย้อนหลังไม่ครบ</b> เพราะพอแก้จนผ่าน แอป SSOP ล้าง <code>error_code</code> ทิ้ง '
            . 'ส่วน ขรก. เห็นครบเพราะ <code>ovst_sks_sent_ma</code> เก็บประวัติไว้'];

    $d['nopay'] = ['t' => 'เคสที่ไม่ต้องเบิก', 'r' => [
        ['ทำไมตัดออก', 'เอามานับเป็นตัวหารจะกลายเป็น "ค้าง" ตลอดกาลทั้งที่ทำอะไรไม่ได้ '
                     . 'ตัวเลข "ยังไม่ส่ง" จะได้เหลือเฉพาะงานที่สั่งได้จริง'],
        ['มีอะไรบ้าง', 'ไม่มีค่าใช้จ่าย / คนไข้จ่ายเอง / ปิดเคสแล้ว / '
                     . 'เคสที่แอปส่งออกคัดออกตามเกณฑ์กองทุน / '
                     . '<b>ใบที่ต้องเรียกเก็บจากรายอื่นก่อน</b>'],
        ['เรียกเก็บรายอื่นก่อน', 'ใบที่คนไข้มี<b>สิทธิ พรบ.รถ หรือประกันชีวิต</b>พ่วงมาด้วย '
                              . 'ต้องไปเรียกเก็บจากรายนั้นก่อน ส่วนเกินวงเงินค่อยเบิกกองทุน '
                              . 'ใบจึงไม่เข้ารอบส่งเบิกตั้งแต่ต้น <b>ไม่ใช่งานค้างของทีมส่งเบิก</b> '
                              . '&middot; ส.ค. 69 ตัดออก 69 ใบ 3.15 ล้าน (ผู้ป่วยใน 54 ใบ 3.14 ล้าน) '
                              . '&middot; <b>เงินก้อนนี้ยังต้องมีคนตาม</b> แต่เป็นงานการเงิน/ศูนย์อุบัติเหตุ '
                              . 'ไม่ใช่งานส่งไฟล์เบิก จึงไม่ควรอยู่ในตัวเลขหน้านี้'],
        ['วัดมาแล้วว่าใช่', 'ใบที่มีสิทธิ พรบ.รถ พ่วง <b>แทบไม่เคยเข้ารอบ e-Claim เลย</b> '
                         . 'ส.ค. 69 กลุ่มที่ไม่เคยเข้ารอบส่งมี พรบ. ร่วม 64.1% '
                         . 'กลุ่มที่ส่งไปแล้วมีแค่ 0.4% ต่างกัน 160 เท่า '
                         . '&middot; <b>ใบที่ส่งไปแล้วไม่ถูกตัด</b> (19 ใบ 856,537 บาท ยังอยู่ในตัวเลขตามเดิม)'],
        ['ไม่มีไม่ประสงค์เบิกแล้ว', 'ของเดิมก้อนนั้นถูกยุบมาซ่อนอยู่บรรทัดนี้ '
                                 . '3 พ.ย. 2569 ยกออกไปเป็น<b>บรรทัดของตัวเอง</b>ในกล่องยอดผู้รับบริการแล้ว'],
        ['ไม่มี UC เหมาจ่ายรายหัวแล้ว', 'ของเดิมก้อนนั้นถูกตัดมาซ่อนอยู่บรรทัดนี้ '
                                    . '3 พ.ย. 2569 ยกออกไปเป็น<b>กล่องของตัวเอง</b>บนแถวชิปแล้ว'],
        ['ไม่หายไป',   'เก็บยอดไว้ในช่อง <code>cases_nopay</code> และเขียนกำกับไว้บรรทัดนี้เสมอ'],
    ], 'w' => '<b>คลินิกมะเร็ง (CA) ของ ปกส. ไม่ได้อยู่ในนี้</b> CA ต้องเบิกจริงแต่คนละช่องทาง '
            . 'มีเมนูของตัวเองในแอป SSOP จึงตัดออกจากหน้านี้ไปทั้งก้อน'];

    return $d;
}

/**
 * ปุ่ม i - วางไว้ท้ายป้ายชื่อของตัวเลขนั้น ๆ
 * $fund = รหัสกองทุนของสไลด์นั้น (ว่าง = หน้าภาพรวม ใช้ข้อความกลาง)
 */
function ct_ib(string $k, string $fund = ''): string
{
    if ($fund !== '') $k .= '@' . $fund;
    $k = htmlspecialchars($k, ENT_QUOTES, 'UTF-8');
    return '<button type="button" class="ib noprint" data-k="' . $k . '"'
         . ' aria-label="ตัวเลขนี้มาจากไหน" title="ตัวเลขนี้มาจากไหน">i</button>';
}

$nSlides = 1 + count($slideGroups);
?>
<!doctype html>
<html lang="th" data-cum="0">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>สรุปภาพรวมทุกกองทุน &middot; ติดตามการส่งเบิก</title>
<link rel="stylesheet" href="<?= ct_asset('assets/style.css') ?>">
<style>
/* ===== สไลด์นำเสนอ - วาดด้วย CSS ล้วน โรงพยาบาลไม่มีเน็ต ห้ามเรียก CDN =====
   กติกาของหน้านี้: หนึ่งสไลด์ = เลขใหญ่ 1 + เลขประกอบ 3 + แท่ง 1 ชุด เท่านั้น */
/* เต็มความกว้างจอ - เอาขึ้นโปรเจกเตอร์/จอใหญ่ให้อ่านจากไกลได้ (mazza 1 พ.ย. 2569) */
.pz { max-width: none; margin: 0 auto; padding: 0 28px 44px; }

/* ---------- แถบคุมสไลด์ ---------- */
.ctrl { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 16px 0 12px; }
.ctrl button.nb { border: 1px solid var(--line); background: #fff; color: var(--ink-2); cursor: pointer;
    border-radius: 10px; width: 38px; height: 38px; font-size: 17px; line-height: 1; }
.ctrl button.nb:hover:not(:disabled) { background: var(--teal-soft); border-color: var(--teal-250); }
.ctrl button.nb:disabled { opacity: .35; cursor: default; }
.ctrl .pos { font-size: 13.5px; color: var(--ink-3); font-variant-numeric: tabular-nums; min-width: 86px; }
.ctrl .sp { flex: 1; }
.ctrl .lb { font-size: 13px; color: var(--ink-3); }
.ctrl a.mo { text-decoration: none; border: 1px solid var(--line); background: #fff; color: var(--ink-2);
    border-radius: 999px; padding: 6px 14px; font-size: 13px; font-weight: 600; }
.ctrl a.mo.on { background: var(--teal-900); border-color: var(--teal-900); color: #fff; }
.dots { display: flex; gap: 5px; flex-wrap: wrap; margin: 0 0 16px; }
.dots button { border: 1px solid var(--line); background: #fff; color: var(--ink-3); cursor: pointer;
    border-radius: 8px; padding: 5px 11px; font-size: 12.5px; font-weight: 600; }
.dots button.on { background: var(--teal-900); border-color: var(--teal-900); color: #fff; }

.slide { display: none; }
.slide.on { display: block; }

/* ---------- แถบหัว: ชื่อ + เลขใหญ่ตัวเดียวที่ต้องจำ ---------- */
/* ***ไล่สีต้องเข้มพอทั้งแถบ*** ตัวหนังสือบนนี้เป็นสีขาวหมด
   1 พ.ย. 2569 รอบแรกไล่ไปจบที่มิ้นต์อ่อน #4fc9ba เลขใหญ่ชิดขวาพอดี
   ขาวบนมิ้นต์ได้คอนทราสต์ 1.9:1 มองจากหลังห้องแทบไม่เห็น
   ช่วงนี้ขาวบนสีเข้มสุด-อ่อนสุด = 10.8:1 ถึง 4.9:1 ผ่านหมด */
.hero { position: relative; overflow: hidden; border-radius: 22px; margin: 0 0 20px;
    background: linear-gradient(104deg, #0a3c39 0%, #0d5f56 52%, #11776b 100%);
    color: #fff; padding: 34px 38px 36px; box-shadow: 0 18px 44px -24px rgba(10,60,57,.65); }
.hero::before { content: ""; position: absolute; inset: 0;
    background: radial-gradient(620px 230px at 88% 16%, rgba(255,255,255,.2), transparent 62%),
                radial-gradient(420px 320px at 72% 114%, rgba(255,255,255,.13), transparent 60%); }
.hero > * { position: relative; }
.hero-top { display: flex; align-items: center; justify-content: space-between; gap: 28px; flex-wrap: wrap; }
.hero .eyebrow { font-size: 14px; font-weight: 600; color: rgba(255,255,255,.82); margin: 0 0 7px;
    letter-spacing: .3px; }
.hero h2 { margin: 0; font-size: 40px; letter-spacing: -1.1px; font-weight: 800; line-height: 1.15; }
/* เลขใหญ่: ตัวเดียวต่อสไลด์ ใหญ่พอให้อ่านจากหลังห้อง */
.pv-head { text-align: right; flex: none; }
.pv-head .n { font-size: 76px; font-weight: 800; letter-spacing: -3.4px; line-height: .95;
    font-variant-numeric: tabular-nums; display: block; }
.pv-head .n small { font-size: 29px; font-weight: 700; letter-spacing: -1px; margin-left: 5px; }
.pv-head .n.na { font-size: 38px; letter-spacing: -1px; color: rgba(255,255,255,.88); }
.pv-head .cap { font-size: 14px; color: rgba(255,255,255,.9); margin-top: 9px; line-height: 1.55; }

/* ---------- เลขประกอบ 3 ตัว ---------- */
.facts { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin: 0 0 20px; }
/* แถบเส้นทางเงิน 5 ขั้น - เล็กกว่าการ์ดหลัก ตั้งใจให้กวาดตาผ่านทีเดียวจบ */
/* ชิป KPI แถวบน - เล็ก กวาดตาผ่านทีเดียว */
.chips { display: grid; grid-template-columns: repeat(7, 1fr); gap: 8px; margin: 0 0 18px; }
/* ***flex column + margin-top:auto ที่บรรทัดล่าง*** จอแคบกว่า 1600 ชื่อกล่องยาว
   ("ตอบกลับ REP ไม่ผ่าน" / "ส่วนต่างตามเกณฑ์กองทุน") จะตกลงมา 2 บรรทัด
   ถ้าไม่ดันบรรทัดภาษาคนลงไปชิดล่าง มันจะลอยสูงต่ำไม่เท่ากันทั้งแถว อ่านแล้วรก */
.chip2 { background: #fff; border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px 11px;
         box-shadow: var(--sh); border-top: 3px solid var(--cc);
         display: flex; flex-direction: column; }
.chip2 .t { font-size: 12.5px; color: var(--ink-2); }
.chip2 .v { font-size: 23px; font-weight: 800; letter-spacing: -1px; margin-top: 3px;
            font-variant-numeric: tabular-nums; color: var(--cc); }
.chip2 .v small { font-size: 11.5px; font-weight: 600; color: var(--ink-3); margin-left: 4px; letter-spacing: 0; }
.npnote { font-size: 12.5px; color: var(--ink-3); margin: -8px 0 16px; }
/* แถบเตือนข้อมูลชุดเก่า - สีส้มอ่อน ไม่ใช่สีแดง เพราะไม่ใช่ error แค่ยังไม่ได้ดึง */
.stalebar { background: #fff6e5; border: 1px solid #f0c987; border-radius: 10px;
            padding: 10px 14px; margin: 0 0 14px; font-size: 13px; color: #7a4d00; }
.stalebar b { color: #5c3a00; }
.npnote b { color: var(--ink-2); font-variant-numeric: tabular-nums; }
.chip2 .c { font-size: 11.5px; color: var(--ink-3); margin-top: 2px; font-variant-numeric: tabular-nums; }
/* บรรทัดแยกย่อยในกล่อง - เล็กกว่าตัวเลขหลัก แต่เข้มกว่าบรรทัดภาษาคน
   เพราะเป็นตัวเลขที่เขาจะอ่านจริง ไม่ใช่คำอธิบาย */
.chip2 .x { font-size: 10.5px; line-height: 1.5; color: var(--ink-3); margin-top: 4px; }
.chip2 .x b { color: var(--ink-2); font-weight: 700; font-variant-numeric: tabular-nums; }
/* บรรทัดภาษาคน - ***ต้องอ่านออกแต่ต้องไม่แย่งสายตาจากตัวเลข*** จึงเล็กและจาง
   เส้นคั่นบาง ๆ ด้านบนบอกว่าเป็นคนละชั้นกับตัวเลข ไม่ใช่หน่วยของตัวเลข */
.chip2 .s { font-size: 11px; line-height: 1.35; color: var(--ink-3); margin-top: auto;
            padding-top: 6px; border-top: 1px dashed var(--line); }
/* วงโดนัท + ตารางคำอธิบาย */
/* ซ้าย = โดนัท + ตาราง / ขวา = กราฟแท่ง ให้เห็นจบในหน้าจอเดียว (mazza 1 พ.ย. 2569)
   จอแคบค่อยตกลงมาเรียงบนล่าง */
.dnwrap { display: grid; grid-template-columns: minmax(430px, 0.9fr) minmax(430px, 1.1fr);
          gap: 30px; align-items: start; }
.dnleft { display: flex; gap: 24px; align-items: center; flex-wrap: wrap; }
.dnright .chartt, .dnright h3 { margin-top: 0; }
.dnright h3 { padding: 0 0 10px; font-size: 13.5px; font-weight: 700; color: var(--ink-2);
              border-bottom: 1px solid var(--line-soft); display: flex;
              justify-content: space-between; gap: 10px; flex-wrap: wrap; margin: 0 0 8px; }
.dnright h3 em { font-style: normal; font-size: 12px; color: var(--ink-3); font-weight: 500; }
.donut { width: 170px; height: 170px; border-radius: 50%; flex: none; display: grid; place-items: center; }
.dhole { width: 104px; height: 104px; border-radius: 50%; background: #fff; display: grid;
         place-items: center; align-content: center; text-align: center; }
.dhole b { font-size: 25px; font-weight: 800; letter-spacing: -1px; color: var(--teal-900); }
.dhole span { font-size: 11.5px; color: var(--ink-3); }
table.legend { flex: 1; min-width: 320px; max-width: 1040px; border-collapse: collapse; font-size: 14px; }
table.legend td { padding: 9px 6px; border-bottom: 1px solid var(--line-soft); }
table.legend tr:last-child td { border-bottom: none; }
table.legend .sw { color: var(--ink); }
table.legend .sw i { display: inline-block; width: 11px; height: 11px; border-radius: 3px; margin-right: 9px; }
table.legend .am { text-align: right; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
table.legend .am small { font-weight: 500; font-size: 11.5px; color: var(--ink-3); }
table.legend .pc { text-align: right; font-weight: 700; width: 64px; font-variant-numeric: tabular-nums; }
table.legend .cn { text-align: right; color: var(--ink-3); font-size: 12.5px; width: 92px;
                   font-variant-numeric: tabular-nums; white-space: nowrap; }
/* แถวติด C - กล่องใหญ่ 3 ใบ เห็นชัดว่าติดเท่าไหร่ แก้ไปแล้วเท่าไหร่ ยังค้างเท่าไหร่ */
.cbox { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin: 0 0 18px; }
.cb { background: #fff; border: 1px solid var(--line); border-left: 5px solid var(--cc);
      border-radius: 14px; padding: 16px 18px 15px; box-shadow: var(--sh); }
.cb .v { font-size: 32px; font-weight: 800; letter-spacing: -1.3px; line-height: 1.08;
         font-variant-numeric: tabular-nums; color: var(--cc); }
.cb .v small { font-size: 14px; font-weight: 600; color: var(--ink-3); margin-left: 5px; letter-spacing: 0; }
.cb .k { font-size: 14.5px; font-weight: 600; color: var(--ink); margin-top: 4px; }
.cb .s { font-size: 12.5px; color: var(--ink-3); margin-top: 3px; }
.flowhd { margin: 0 0 8px; font-size: 14px; font-weight: 700; color: var(--ink-2); }
.flowhd em { font-style: normal; font-weight: 500; font-size: 12.5px; color: var(--ink-3); margin-left: 6px; }
.flow { display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; margin: 0 0 18px; }
.fl { background: #fff; border: 1px solid var(--line); border-radius: 13px; padding: 14px 14px 12px;
      box-shadow: var(--sh); border-top: 3px solid var(--fc, var(--teal-450)); }
.fl .v { font-size: 26px; font-weight: 800; letter-spacing: -1.1px; line-height: 1.1;
         font-variant-numeric: tabular-nums; color: var(--ink); }
.fl .v small { font-size: 12.5px; font-weight: 600; color: var(--ink-3); margin-left: 4px; letter-spacing: 0; }
.fl .v .na { font-size: 15px; font-weight: 600; color: var(--ink-3); letter-spacing: 0; }
.fl .k { font-size: 13px; color: var(--ink-2); margin-top: 4px; }
.fl.cc .v { color: #c13534; }

.fact { background: #fff; border: 1px solid var(--line); border-radius: 16px;
    padding: 20px 22px 18px; box-shadow: var(--sh); }
.fact .n { font-size: 38px; font-weight: 800; letter-spacing: -1.6px; line-height: 1.05;
    font-variant-numeric: tabular-nums; color: var(--ink); }
.fact .n small { font-size: 16px; font-weight: 600; color: var(--ink-3); margin-left: 5px; letter-spacing: 0; }
.fact .n .muted { font-size: 24px; letter-spacing: -.6px; }
.fact .lb { font-size: 14.5px; color: var(--ink-2); margin-top: 5px; }
.fact .tr { margin-top: 10px; font-size: 13px; }
.fact.alert .n { color: #c13534; }
.t.up   { color: #0d9488; font-weight: 700; }
.t.down { color: #e34948; font-weight: 700; }
.t.flat, .t.muted { color: var(--ink-3); font-weight: 600; }

/* ---------- กล่องเนื้อหาทั่วไป (ใช้กับวงโดนัท) ----------
   หน้าตาเดียวกับ .trend ให้การ์ดทั้งหน้าเสมอกัน
   ***เคยหายไปตอนรื้อหน้าใหม่รอบ v44*** markup ยังเรียก .pbox อยู่แต่ CSS ถูกลบ
   ผลคือหัวข้อกับวงโดนัทลอยบนพื้นเทา ไม่มีการ์ดขาวเหมือนกล่องอื่น */
.pbox { background: #fff; border: 1px solid var(--line); border-radius: 16px;
        box-shadow: var(--sh); margin: 0 0 18px; overflow: hidden; }
.pbox > h3 { margin: 0; padding: 15px 22px 13px; font-size: 14.5px; font-weight: 700;
             color: var(--ink-2); border-bottom: 1px solid var(--line-soft); display: flex;
             align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
.pbox > h3 em { font-style: normal; font-size: 12.5px; color: var(--ink-3); font-weight: 500; }
.pbox .bd { padding: 20px 22px 22px; }
/* ---------- ยอดชำระเงิน ----------
   ใช้ .dnleft / .donut / table.legend ชุดเดียวกับ "สัดส่วนสถานะเคลม" ข้างบน
   มีแค่ 3 คอลัมน์ (ไม่มีช่องนับ visit) จึงปล่อยให้ชื่อรายการยืดเต็มที่
   ***ยอดนี้เป็นบาทเต็ม ไม่แปลงเป็นล้าน*** เป็นยอดการเงินที่เอาไปกระทบยอดได้
   ไม่ใช่ยอดไว้ดูแนวโน้มเหมือนกล่องอื่นบนสไลด์ */
.cashbox table.legend .am { font-size: 15px; }
/* บรรทัดรวมท้ายตาราง - เส้นคาดหนาเหมือนแถวรวมของการ์ดที่ index.php
   ***ยอดรวมโชว์ที่เดียว*** ย้ายออกจากหัวการ์ดมาอยู่บรรทัดนี้แทน ไม่ให้เลขเดียวกันโผล่สองที่ */
.cashbox table.legend tr.tt td { border-top: 2px solid #c3cfcb; border-bottom: 0;
                                 padding-top: 11px; font-weight: 700; color: var(--teal-900); }
.cashbox table.legend tr.tt .am { font-size: 17px; }
/* กล่องที่ 1 - ตาราง 5 บรรทัด ตัวเลขชิดขวาทั้งสองคอลัมน์ จะได้ไล่สายตาลงล่างได้ */
/* ***ไม่ให้ตารางยืดเต็มจอ*** ป้ายอยู่ซ้ายสุด ตัวเลขอยู่ขวาสุด ห่างกันครึ่งจอแล้วกวาดตาไม่เจอ */
.sum5 { width: 100%; max-width: 680px; border-collapse: collapse; font-size: 14px; }
/* สามช่องเรียงกันในหน้าภาพรวม - ทั้งหมด / OPD / IPD
   ***ช่องซ้ายเน้นกว่าสองช่องขวา*** เพราะเป็นยอดที่ผู้บริหารถามถึงก่อน
   พอแคบกว่า 1200px ตกลงมาเรียงบนล่าง ไม่งั้นตัวเลข 14 หลักจะเบียดกันจนอ่านไม่ออก */
/* กรอบนอกโปร่ง - ความเป็นกล่องย้ายไปอยู่ที่การ์ดข้างในแทน ไม่ให้เป็นกล่องซ้อนกล่อง */
.pbox.s3box { background: transparent; border: 0; box-shadow: none; }
.pbox.s3box > h3 { padding: 0 2px 10px; border-bottom: 0; }
.pbox.s3box .bd { padding: 0; }
.s3wrap { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; align-items: start; }
.s3wrap .sum5 { max-width: none; font-size: 12.5px; }
.s3wrap .sum5 td { padding: 7px 2px; }
.s3wrap .sum5 .q { width: 78px; }
.s3wrap .sum5 .a { width: 118px; }
.s3wrap .sum5 small { display: none; }       /* หน่วยไปอยู่ที่หัวคอลัมน์แทน (PHP ใส่ให้) */
.s3wrap .sum5 i { font-size: 10px; padding: 0 5px; }
/* การ์ดแต่ละใบ - เงาเดียวกับชิปด้านล่าง หน้าตาจะได้เป็นชุดเดียวกันทั้งหน้า */
.s3col { background: #fff; border: 1px solid var(--line); border-radius: 14px;
         border-top: 3px solid var(--cc); box-shadow: var(--sh); padding: 13px 16px 15px; }
/* ช่อง "ทั้งหมด" เป็นตัวตั้ง เน้นให้เห็นก่อนอีกสองใบ */
.s3col.lead { background: #f7fbfa; }
.s3col h4 { margin: 0 0 9px; font-size: 13.5px; font-weight: 800; color: var(--cc);
            display: flex; align-items: baseline; gap: 6px; }
.s3col h4 span { font-weight: 500; color: var(--ink-3); font-size: 11.5px; }
@media (max-width: 1200px) { .s3wrap { grid-template-columns: 1fr; } }
.sum5 td { padding: 9px 2px; border-bottom: 1px solid var(--line); }
.sum5 tr:last-child td { border-bottom: 0; }
.sum5 .q, .sum5 .a { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.sum5 .q { width: 170px; color: var(--ink-2); }
.sum5 .a { width: 190px; font-weight: 700; color: var(--ink); }
.sum5 small { font-weight: 500; color: var(--ink-3); font-size: 11px; }
.sum5 i { font-style: normal; font-size: 11px; color: var(--ink-3); border: 1px solid var(--line);
          border-radius: 20px; padding: 1px 7px; margin-left: 6px; }
.sum5 .hd td { font-size: 11.5px; color: var(--ink-3); padding: 0 2px 5px; font-weight: 500; }
.sum5 .tot td { font-weight: 700; }
/* ***เงินส่วนต่างเป็นคนละก้อนกับสี่บรรทัดบน*** เว้นช่องให้เห็นชัดว่าไม่ได้บวกต่อกัน */
.sum5 .gap td { padding-top: 18px; border-top: 2px solid var(--line); }
.sum5 .sub td { font-size: 13px; color: var(--ink-2); padding-top: 6px; padding-bottom: 6px; }
.sum5 .sub td:first-child { padding-left: 20px; }
.sum5 .sub .a { font-weight: 600; }

/* ---------- แท่ง ชุดเดียว สีเดียว ---------- */
.trend { background: #fff; border: 1px solid var(--line); border-radius: 16px;
    box-shadow: var(--sh); padding: 18px 22px 20px; margin: 0 0 18px; }
.trend h3 { margin: 0 0 14px; font-size: 14.5px; font-weight: 700; color: var(--ink-2);
    display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.trend h3 em { font-style: normal; font-size: 12.5px; color: var(--ink-3); font-weight: 500; }
.pv-mrow { display: grid; grid-template-columns: 76px 1fr 128px; gap: 14px; align-items: center;
    padding: 7px 0; font-size: 15px; }
.pv-mrow.wide { grid-template-columns: 152px 1fr 112px; }
.pv-mrow .mo { color: var(--ink-2); text-align: right; font-weight: 600; }
/* ต้อง display:block ทั้งคู่ - span เป็น inline ซึ่งไม่รับ width/height
   (9 ต.ค. 2569 ลืมใส่ที่ compare.php แท่งเลยไม่ขึ้นสักอัน เห็นแต่รางเทา) */
.mtrack { display: block; height: 28px; border-radius: 7px; background: #eef3f2; overflow: hidden; }
.mfill  { display: block; height: 100%; border-radius: 7px; background: var(--teal-450); }
.pv-mrow.now .mfill { background: var(--teal-900); }
/* แถวที่กดได้ - ***ขยับ padding เข้ามาแล้วถอย margin ออก*** พื้นหลังตอน hover
   จะได้คลุมเลยขอบตัวหนังสือนิดหน่อย ไม่งั้นดูเหมือนไฮไลต์ไม่ตรงแถว */
.pv-mrow.go { cursor: pointer; border-radius: 10px; padding: 7px 10px; margin: 0 -10px;
    transition: background .12s; }
.pv-mrow.go:hover { background: #eef6f4; }
.pv-mrow.go:hover .mo { color: var(--teal-900); }
.pv-mrow.go:hover .mfill { filter: brightness(.93); }
.pv-mrow.go:focus-visible { outline: 2px solid var(--teal-900); outline-offset: 1px; background: #eef6f4; }
.mval { text-align: right; font-variant-numeric: tabular-nums; font-weight: 700; font-size: 16px; }
.mval small { color: var(--ink-3); font-weight: 500; font-size: 12px; }

/* ---------- ประโยคสรุป ---------- */
.takeaway { display: flex; gap: 14px; align-items: flex-start; background: #fbfdfc;
    border: 1px dashed var(--line); border-radius: 14px; padding: 16px 20px; font-size: 15px;
    line-height: 1.85; color: var(--ink-2); }
.takeaway .k { flex: none; background: var(--teal-900); color: #fff; border-radius: 8px;
    padding: 3px 12px; font-size: 13px; font-weight: 700; margin-top: 3px; }

.foot { font-size: 12.5px; color: var(--ink-3); margin: 16px 0 0; line-height: 1.7; }
.muted { color: var(--ink-3); }

/* ---------- ปุ่ม i "ตัวเลขนี้มาจากไหน" ----------
   ***ต้องจาง ๆ จนแทบมองไม่เห็นตอนนำเสนอ*** หน้านี้มีกติกาว่าหนึ่งสไลด์เห็นเลขน้อยที่สุด
   ปุ่มช่วยเหลือจะต้องไม่แย่งสายตาไปจากตัวเลข ชัดขึ้นเมื่อเอาเมาส์ไปวางเท่านั้น
   color: inherit -> วางบนแถบเขียว (ตัวหนังสือขาว) ก็ยังอ่านออก ไม่ต้องเขียน CSS แยก */
.ib { appearance: none; -webkit-appearance: none; box-sizing: content-box;
    width: 15px; height: 15px; padding: 0; margin-left: 7px; vertical-align: middle;
    border: 1.3px solid currentColor; border-radius: 50%; background: transparent;
    color: inherit; opacity: .34; cursor: pointer; flex: none;
    font: 700 10.5px/1 ui-sans-serif, system-ui, sans-serif; font-style: italic;
    display: inline-flex; align-items: center; justify-content: center;
    transition: opacity .13s ease, transform .13s ease; }
.ib:hover, .ib:focus-visible, .ib.on { opacity: 1; transform: scale(1.14); }
.ib:focus-visible { outline: 2px solid var(--teal-450); outline-offset: 2px; }
.hero .ib { border-width: 1.1px; opacity: .5; }

/* สลับ รายเดือน / สะสม - วาดไว้ทั้งสองชุด ซ่อนด้วย CSS จะได้สลับทันทีไม่ต้องโหลดใหม่
   ต้องมีทั้ง .sc และ .sc-m/.sc-c เพื่อให้ชนะ .dnleft ด้วยความจำเพาะ ไม่ต้องใช้ !important */
html[data-cum="0"] .sc.sc-c { display: none; }
html[data-cum="1"] .sc.sc-m { display: none; }
.ctrl .ck { display: inline-flex; align-items: center; gap: 7px; cursor: pointer;
    padding: 5px 12px; border: 1px solid #cfdedb; border-radius: 999px; background: #fff;
    font-size: 13px; color: #27403c; user-select: none; white-space: nowrap; }
.ctrl .ck:hover { border-color: #0d9488; }
.ctrl .ck input { accent-color: #0d9488; width: 15px; height: 15px; margin: 0; cursor: pointer; }
.ctrl .ck.on { background: #0d9488; border-color: #0d9488; color: #fff; }
.ctrl .ck.on input { accent-color: #fff; }

/* การ์ดคำอธิบาย - ลอยตามปุ่มที่กด ปิดด้วย Esc หรือคลิกที่ว่าง */
#srcpop { position: fixed; z-index: 90; width: min(460px, calc(100vw - 24px));
    background: #fff; border: 1px solid var(--line); border-radius: 16px;
    box-shadow: 0 26px 64px -20px rgba(10,60,57,.5), 0 2px 8px rgba(10,60,57,.08);
    padding: 17px 19px 15px; font-size: 13.5px; line-height: 1.68; color: var(--ink-2);
    max-height: calc(100vh - 28px); overflow: auto; }
#srcpop[hidden] { display: none; }
#srcpop h4 { margin: 0 0 11px; font-size: 15px; font-weight: 800; color: var(--teal-900);
    letter-spacing: -.2px; padding-right: 26px; }
#srcpop dl { margin: 0; display: grid; grid-template-columns: auto 1fr; gap: 8px 14px; align-items: start; }
#srcpop dt { color: var(--ink-3); font-size: 12.5px; font-weight: 700; padding-top: 1px;
    white-space: nowrap; text-align: right; }
#srcpop dd { margin: 0; }
#srcpop code { background: #eef4f3; color: var(--teal-900); border-radius: 5px; padding: 1px 5px;
    font-family: ui-monospace, Consolas, "Courier New", monospace; font-size: 12.3px; }
#srcpop b { color: var(--ink); }
#srcpop .sb { display: inline-block; border-radius: 999px; padding: 1.5px 10px;
    font-size: 12px; font-weight: 700; }
#srcpop .sb.live  { background: #e2f4f1; color: #0b7d5e; }
#srcpop .sb.cache { background: #fdf2e0; color: #8a5c00; }
#srcpop .warn { margin: 12px 0 0; padding-top: 11px; border-top: 1px dashed var(--line);
    font-size: 12.8px; color: #8a5c00; }
#srcpop .warn b { color: #7a4b00; }
#srcpop .cl { position: absolute; top: 11px; right: 12px; width: 24px; height: 24px; padding: 0;
    border: none; border-radius: 7px; background: transparent; color: var(--ink-3);
    font-size: 17px; line-height: 1; cursor: pointer; }
#srcpop .cl:hover { background: var(--teal-soft); color: var(--teal-900); }
@media (max-width: 820px) { #srcpop dl { grid-template-columns: 1fr; gap: 3px; }
    #srcpop dt { text-align: left; margin-top: 7px; } }

/* ---------- พิมพ์: โชว์ทุกสไลด์ หน้าละกองทุน ---------- */
@media print {
  .topbar, .ctrl, .dots, .noprint { display: none !important; }
  .pv-mrow.go { cursor: auto; padding: 7px 0; margin: 0; }
  .slide { display: block !important; break-after: page; page-break-after: always; }
  .slide:last-child { break-after: auto; page-break-after: auto; }
  .hero, .fact, .trend { -webkit-print-color-adjust: exact; print-color-adjust: exact; box-shadow: none; }
  .fact, .trend, .takeaway { break-inside: avoid; }
  body { background: #fff; }
  .pz { padding: 0; max-width: none; }
}
@media (max-width: 820px) {
  .hero { padding: 24px 22px 26px; }
  .hero h2 { font-size: 27px; }
  .pv-head { text-align: left; }
  .pv-head .n { font-size: 56px; }
  .facts { grid-template-columns: 1fr; gap: 12px; }
  .flow { grid-template-columns: repeat(2, 1fr); }
  .cbox { grid-template-columns: 1fr; }
  .chips { grid-template-columns: repeat(2, 1fr); }
  .dnwrap { grid-template-columns: 1fr; gap: 16px; }
  .fact .n { font-size: 32px; }
  .pv-mrow, .pv-mrow.wide { grid-template-columns: 64px 1fr 104px; }
}
</style>
</head>
<body>

<header class="topbar noprint">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>สรุปภาพรวมทุกกองทุน<?= $hospital !== '' ? ' &middot; ' . $h($hospital) : '' ?></h1>
        <p class="sub">ติดตามการส่งเบิกตามกองทุน</p>
      </div>
    </div>
    <div class="topbar-act">
      <a class="btn ghost" href="index.php">หน้าหลัก</a>
      <a class="btn ghost" href="compare.php">เทียบรายเดือน</a>
      <button type="button" class="btn ghost" onclick="window.print()">พิมพ์ / PDF ทุกหน้า</button>
      <span class="who"><?= $h(auth_display_name()) ?></span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<main class="pz">

  <?php
  /**
   * ***แถบเตือนเมื่อเลขบนจอมาจากนิยามคนละชุดกับโค้ด***
   *
   * หน้านี้อ่าน SQLite ล้วน ไม่ยิง HOSxP ตอนเปิด (กลางที่ประชุมรอ 3 นาทีไม่ได้)
   * พอแก้นิยามกล่องแล้วยังไม่ได้ดึงใหม่ เลขเก่าจะยังอยู่และช่องใหม่ขึ้น 0
   * โดยหน้าจอไม่บอกอะไรเลย - เสียเวลาไล่หาสาเหตุมาแล้ว 2 รอบ (28 ก.ย. / 3 พ.ย. 2569)
   */
  $staleMonths = [];
  foreach ($codes as $c) if (($usable[$c]['calcv'] ?? '') !== CT_CALC_VERSION) $staleMonths[] = $usable[$c]['label'];
  ?>
  <?php if ($staleMonths): ?>
  <div class="stalebar noprint">
    <b>ตัวเลขบางเดือนยังเป็นข้อมูลชุดเก่า</b> &mdash;
    <?= $h(implode(' · ', $staleMonths)) ?>
    ดึงไว้ก่อนเปลี่ยนนิยามกล่อง (นิยามตอนนี้ <?= $h(CT_CALC_VERSION) ?>)
    ช่องที่เพิ่งเพิ่มจะขึ้น <b>0</b> จนกว่าจะดึงใหม่ &middot;
    กด <b>ดึงจาก HOSxP &rarr; ยืนยัน</b> ที่หน้าหลัก หรือรันตัวดึงอัตโนมัติรอบถัดไป
  </div>
  <?php endif; ?>

  <div class="ctrl noprint">
    <button type="button" class="nb" id="bPrev" title="หน้าก่อน (ลูกศรซ้าย)">&#8249;</button>
    <button type="button" class="nb" id="bNext" title="หน้าถัดไป (ลูกศรขวา)">&#8250;</button>
    <span class="pos" id="pos">หน้า 1 / <?= $nSlides ?></span>
    <span class="sp"></span>
    <span class="lb">เดือน</span>
    <?php foreach ($codes as $c): ?>
      <a class="mo <?= $c === $code ? 'on' : '' ?>" href="?m=<?= urlencode($c) ?>"><?= $h($usable[$c]['label']) ?></a>
    <?php endforeach; ?>
    <span class="sp"></span>
    <label class="ck" id="lbcum" title="ค่าตั้งต้นคือเฉพาะเดือนที่เลือก ติ๊กเพื่อดูยอดสะสมตั้งแต่เริ่มใช้ระบบ">
      <input type="checkbox" id="ckcum"> แสดงยอดสะสม
    </label>
  </div>
  <script>
  /* ต้องอยู่ติดกับ checkbox เลย ไม่ใช่ท้ายหน้า - ถ้าปล่อยไปท้ายหน้า
     คนที่เคยติ๊กสะสมไว้จะเห็นเลขรายเดือนแวบหนึ่งก่อนแล้วค่อยสลับ */
  (function () {
    var box = document.getElementById('ckcum');
    if (!box) return;
    var root = document.documentElement, lab = document.getElementById('lbcum');
    function apply(on) {
      root.setAttribute('data-cum', on ? '1' : '0');
      lab.classList.toggle('on', on);
      box.checked = on;
      try { localStorage.setItem('ct_pv_cum', on ? '1' : '0'); } catch (e) {}
    }
    var saved = '0';
    try { saved = localStorage.getItem('ct_pv_cum') || '0'; } catch (e) {}
    apply(saved === '1');
    box.addEventListener('change', function () { apply(box.checked); });
  })();
  </script>

  <div class="dots noprint" id="dots">
    <button type="button" class="on" data-i="0" data-fund="_all">ภาพรวม</button>
    <?php foreach ($slideGroups as $fk => $G): ?>
      <button type="button" data-i="<?= (int)$gIdx[$fk] ?>" data-fund="<?= $h($fk) ?>"><?= $h($G['name']) ?></button>
    <?php endforeach; ?>
  </div>

  <!-- ================================================================
       สไลด์ 1 - ภาพรวม
       เลขใหญ่ = ยอดเงินที่ส่งเบิก (คำถามแรกของผู้บริหารคือ "ได้เท่าไหร่")
       ================================================================ -->
  <?php
  /**
   * ***ซ่อนหัวเลขใหญ่กับกล่องยอดผู้รับบริการของสไลด์ภาพรวมไว้ก่อน***
   * (mazza 4 พ.ย. 2569 "ขอให้ซ่อนไปก่อน เดี๋ยวจะให้เอาไปแสดงย่อยตามกองทุน")
   * โค้ดอยู่ครบทั้งสองก้อน เปลี่ยนตัวนี้เป็น true เมื่อไหร่ก็กลับมาเหมือนเดิม
   * ***ไม่เกี่ยวกับหัวสไลด์ของกองย่อย*** อันนั้นยังแสดงตามปกติ
   */
  $showOverviewHero = false;
  ?>
  <section class="slide on" data-i="0" data-fund="_all">
    <?php ct_grid_month((int)$cur['id']);   /* เปิดแผงตามรอย "ที่ยังไม่ส่งเบิก" */
          ct_grid_split(ct_notsent_split($pdo, (int)$cur['id'])); ?>
    <?php
      /**
       * ***ตารางวาดสองชุด รายเดือน / สะสม*** (mazza 7 พ.ย. 2569 "ยอดสะสมทั้งหน้า ทุกยอด")
       * ซ่อนด้วย .sc-m/.sc-c เหมือนชิปกับวงโดนัท สลับทันทีไม่ต้องโหลดหน้าใหม่
       *
       * ชุดสะสมต้องสลับของสองอย่างก่อนวาด แล้วตั้งกลับให้เหมือนเดิม
       *   1 ct_grid_split  ชุดแบ่ง "ที่ยังไม่ส่งเบิก" ลง 3 บรรทัดของ UC
       *     ***เป็นข้อมูลรายเดือน*** ต้องบวกทุกเดือนในช่วงก่อน ไม่งั้นผลรวมไม่ตรงกับช่อง
       *     แล้วโค้ดจะข้ามการแบ่ง (มีเงื่อนไขกันไว้) ยอดไม่ผิดแต่ไปกองรวมบรรทัดเดียว
       *   2 ct_grid_month  ตั้งเป็น 0 เพื่อ***ปิดการกดช่อง "ที่ยังไม่ส่งเบิก"***
       *     แผงตามรอยอ่านได้ทีละเดือน ถ้าเปิดไว้จะกดเลขสะสมแล้วได้รายชื่อแค่เดือนเดียว
       *     ต้องตั้งกลับด้วย ไม่งั้น ct_grid_panel() ท้ายหน้าไม่วาดแผงให้ตารางรายเดือน
       */
      $gmSave = ct_grid_month();
      $spSave = ct_grid_split();
      echo '<div class="sc sc-m">'
         . ct_fund_grid($cur['rows'], (string)$cur['label'], 'prang') . '</div>';

      $spCum = [];
      foreach ($cumIds as $mid)
          foreach (ct_notsent_split($pdo, $mid) as $fcS => $gsS)
              foreach ($gsS as $gkS => $xS) {
                  $spCum[$fcS][$gkS]['n'] = ($spCum[$fcS][$gkS]['n'] ?? 0) + (float)$xS['n'];
                  $spCum[$fcS][$gkS]['a'] = ($spCum[$fcS][$gkS]['a'] ?? 0) + (float)$xS['a'];
              }
      ct_grid_split($spCum);
      ct_grid_month(0);
      $gridNull = null;
      echo '<div class="sc sc-c">'
         . ct_fund_grid($cumRows, $cumLabel, 'prang', $gridNull, false, '') . '</div>';
      ct_grid_split($spSave);
      ct_grid_month($gmSave);
    ?>
    <?php if ($showOverviewHero): ?>
    <div class="hero">
      <div class="hero-top">
        <div>
          <p class="eyebrow">ภาพรวมการส่งเบิก<?= $stageTxt !== '' ? ' &middot; ' . $h($stageTxt) : '' ?></p>
          <h2><?= $h($cur['label']) ?></h2>
        </div>
        <div class="pv-head">
          <span class="n"><?= ct_million($S['amount_sent']) ?><small>ล้านบาท</small></span>
          <div class="cap">ส่งเบิกในเดือนนี้ จาก <?= number_format($S['cases_sent']) ?> visit<?= ct_ib('hero_sent') ?></div>
        </div>
      </div>
    </div>
    <?php endif; ?>

    <?php
      /* ชิป KPI - เลือกเฉพาะตัวที่ผู้บริหารถามจริง
         ***วาดสองชุด*** รายเดือน (ค่าตั้งต้น) กับ สะสม แล้วให้ CSS เลือกโชว์
         คิดสถานะรายกองก่อนแล้วค่อยบวก ห้ามคิดจากยอดรวม (ดู claimstates_sum) */
      $stM = claimstates_sum($cur['rows']);
      $stC = claimstates_sum($cumRows);
      /* แยก OPD / IPD ด้วยตัวรวมชุดเดียวกัน ต่างกันแค่ตัวกรอง section
         ซ่อนไว้ก่อนตาม $showOverviewHero - จะยกไปแสดงย่อยตามกองทุนทีหลัง */
      if ($showOverviewHero) {
          echo ct_sum3_block('m', $S,      ct_sum_rows($cur['rows'], 'OPD'),
                                  ct_sum_rows($cur['rows'], 'IPD'), 'เฉพาะ ' . $cur['label']);
          echo ct_sum3_block('c', $cumSum, ct_sum_rows($cumRows,     'OPD'),
                                  ct_sum_rows($cumRows,     'IPD'), $cumLabel);
      }
      /* ***กล่องชุดนี้ต้องตรงกับตารางข้างบนเสมอ*** จึงอ่านจาก ct_grid_totals ตัวเดียวกัน
         สไลด์กองย่อยยังใช้ ct_chip_block ของเดิม ไม่ได้แตะ */
      echo ct_grid_chip_block('m', $cur['rows'], 'ภาพรวมการเบิก', 'เฉพาะ ' . $cur['label']);
      echo ct_grid_chip_block('c', $cumRows,     'ภาพรวมการเบิก', $cumLabel);
    ?>

    <?php
      /* ***โดนัทต้องตรงกับตารางข้างบน*** อ่านจาก ct_grid_totals ตัวเดียวกับตารางและกล่อง KPI */
      [$dnHeadM, $dnBodyM] = ct_grid_donut_block('m', $cur['rows'], 'ทุกกองรวมกัน', 'เฉพาะ ' . $cur['label']);
      [$dnHeadC, $dnBodyC] = ct_grid_donut_block('c', $cumRows,     'ทุกกองรวมกัน', $cumLabel);
    ?>
    <section class="pbox">
      <?= $dnHeadM . $dnHeadC ?>
      <div class="bd dnwrap">
        <?= $dnBodyM . $dnBodyC ?>
        <?php
        /**
         * ***กราฟแท่งรายกองทุน วาดสองชุด รายเดือน / สะสม*** (mazza 7 พ.ย. 2569)
         * ***ใช้ยอดเดียวกับช่องแรกของตาราง*** (mazza 4 พ.ย. 2569 "ปรับทั้งสองให้ตรงกับตาราง")
         * ของเดิมใช้ amount_sent ซึ่งเป็นคนละชุด เช่น UC OPD 21.58 ขณะที่ตารางมี 51.21
         *
         * รายชื่อกองหยิบจากชุดแถวที่ส่งเข้ามาเอง ไม่ยืมของรายเดือน
         * กองที่มียอดเฉพาะเดือนก่อน ๆ จะได้โผล่ในชุดสะสมด้วย
         * เรียงมาก -> น้อย ตามยอดของชุดนั้น ลำดับสองชุดจึงไม่จำเป็นต้องเหมือนกัน
         */
        $bars = function (array $rows, string $label, string $sc) use ($h) {
            $tot = ct_grid_fund_totals($rows, 'prang');
            $fs  = array_values(array_filter($rows, function ($r) {
                return ($r['cases_total'] ?? 0) > 0 || ($r['cases_sent'] ?? 0) > 0;
            }));
            usort($fs, function ($a, $b) use ($tot) {
                return ($tot[$b['fund']['code']]['a'] ?? 0) <=> ($tot[$a['fund']['code']]['a'] ?? 0);
            });
            $max = 0;
            foreach ($fs as $r) $max = max($max, (float)($tot[$r['fund']['code']]['a'] ?? 0));
            $o = '<div class="dnright sc sc-' . $sc . '">'
               . '<h3>จำนวน (ผลรวม) รายกองทุน <em>ล้านบาท &middot; ' . $h($label) . '</em>'
               . ct_ib('bars_fund') . '</h3>';
            foreach ($fs as $r) {
                $v = (float)($tot[$r['fund']['code']]['a'] ?? 0);
                $w = $max > 0 ? round($v * 100 / $max, 1) : 0;
                /* กดแท่งแล้วเด้งไปสไลด์ของกองนั้นเลย (mazza 2 พ.ย. 2569)
                   role/tabindex ให้กด Tab + Enter ได้ด้วย ไม่ใช่เมาส์อย่างเดียว */
                $o .= '<div class="pv-mrow wide go" data-goto-fund="' . $h($r['fund']['code']) . '"'
                    . ' role="button" tabindex="0" title="ดูรายละเอียด ' . $h($r['fund']['name']) . '">'
                    . '<span class="mo">' . $h($r['fund']['name']) . '</span>'
                    . '<span class="mtrack"><span class="mfill" style="width:' . $w . '%"></span></span>'
                    . '<span class="mval">' . ($v > 0 ? ct_million($v) : '<small>ไม่มียอด</small>')
                    . '</span></div>';
            }
            return $o . '</div>';
        };
        echo $bars($cur['rows'], (string)$cur['label'], 'm');
        echo $bars($cumRows,     $cumLabel,            'c');
        ?>
      </div>
    </section>

    <?php /* ***ซ่อนกล่อง "ติด C และการแก้ไข" ของสไลด์ภาพรวมไว้ก่อน***
             (mazza 4 พ.ย. 2569 "ขอให้ซ่อนไปเลย") โค้ดอยู่ครบ เปลี่ยนเป็น true เมื่อไหร่ก็กลับมา
             ***ไม่เกี่ยวกับสไลด์กองย่อย*** อันนั้นยังแสดงตามปกติ */ ?>
    <?php $showOverviewC = false; ?>
    <?php if ($showOverviewC): ?>
    <?= ct_c_block('m', $S,      'เฉพาะ ' . $cur['label']) ?>
    <?= ct_c_block('c', $cumSum, 'สะสมตั้งแต่เริ่มใช้ระบบ') ?>
    <?php endif; ?>

    <?php
      /* ===== ยอดชำระเงิน (ยกมาจากการ์ดที่ index.php) =====
         mazza 6 พ.ย. 2569 "เอาหน้านี้มาไว้สรุปภาพรวมด้วย แต่อย่าเกะกะ · เอาตามเดือน"
         อ่านจาก $msum (month_summary ที่ sync ไว้) ของเดือน $cur เท่านั้น - ไม่รวมสะสม
         จึงไม่ติดคลาส .m/.c ปุ่ม "แสดงยอดสะสม" ไม่กระทบกล่องนี้
         โชว์เฉพาะสไลด์ภาพรวม (เป็นยอดทั้ง รพ. ไม่ใช่รายกอง)
         ไม่มีปุ่ม "ดูรายละเอียด" แบบ index.php เพราะหน้านี้เป็นหน้านำเสนอ อ่านอย่างเดียว
         ตรรกะ/นิยามตัวเลขชุดเดียวกับการ์ด "ยอดชำระเงิน" ที่ index.php เป๊ะ
         เดือนที่ยังไม่ได้ sync ยอดเงิน ($msum = 0 ทั้งก้อน) ซ่อนกล่องไปเลย ไม่ให้โชว์ 0.00 รก */
      /* ***ทำเป็นฟังก์ชัน เรียกสองรอบ รายเดือน / สะสม*** (mazza 7 พ.ย. 2569 "ทุกยอด")
         ยอดสะสมมาจาก ct_months_summary ที่บวกทุกเดือนในช่วงให้แล้ว */
      $cashBox = function (array $ms, string $label, string $sc) use ($h) {
          $csR  = (float)($ms['cash_received']    ?? 0);
          $csPo = (float)($ms['cash_pending_opd'] ?? 0);
          $csPi = (float)($ms['cash_pending_ipd'] ?? 0);
          $csP  = (float)($ms['cash_pending']     ?? 0);
          if ($csR <= 0 && $csP <= 0) return '';   // เดือนที่ยังไม่ได้ sync ยอดเงิน - ซ่อนไปเลย
          $csSplit = ($csPo + $csPi) > 0;   // ข้อมูลเก่าก่อนแยก OPD/IPD -> โชว์บรรทัดเดียว
          $tot = $csR + $csP;
          $seg = ['รับชำระแล้ว (เงินสด / เครดิต / QR)' => [$csR, '#3fbf74']];
          if ($csSplit) {
              $seg['ค้างชำระ OPD (ไม่ได้ออกใบเสร็จ)'] = [$csPo, '#e08b2d'];
              $seg['ค้างชำระ IPD (ไม่ได้ออกใบเสร็จ)'] = [$csPi, '#c0453f'];
          } else {
              $seg['ค้างชำระ (ไม่ได้ออกใบเสร็จ)'] = [$csP, '#e08b2d'];
          }
          $con = []; $acc = 0.0;
          foreach ($seg as $x) {
              $p = $tot > 0 ? $x[0] * 100 / $tot : 0;
              $con[] = $x[1] . ' ' . round($acc, 3) . '% ' . round($acc + $p, 3) . '%';
              $acc += $p;
          }
          $o = '<section class="pbox cashbox sc sc-' . $sc . '">'
             . '<h3>ยอดชำระเงิน <em>' . $h($label) . '</em></h3><div class="bd"><div class="dnleft">'
             . '<div class="donut" style="background:conic-gradient(' . implode(',', $con) . ')">'
             . '<div class="dhole"><b>' . ($tot > 0 ? round($csR * 100 / $tot, 1) : 0) . '%</b>'
             . '<span>เก็บเงินได้แล้ว</span></div></div><table class="legend">';
          foreach ($seg as $nm => $x) {
              $o .= '<tr><td class="sw"><i style="background:' . $x[1] . '"></i>' . $h($nm) . '</td>'
                  . '<td class="am" style="color:' . $x[1] . '">' . number_format($x[0], 2)
                  . ' <small>บาท</small></td>'
                  . '<td class="pc">' . ($tot > 0 ? round($x[0] * 100 / $tot, 1) : 0) . '%</td></tr>';
          }
          return $o . '<tr class="tt"><td class="sw">รวมยอดชำระเงิน</td>'
               . '<td class="am">' . number_format($tot, 2) . ' <small>บาท</small></td>'
               . '<td class="pc">100%</td></tr></table></div></div></section>';
      };
    ?>
    <?php
      echo $cashBox($msum,  'เฉพาะ ' . $cur['label'], 'm');
      echo $cashBox($msumC, $cumLabel,                'c');
    ?>

    <p class="foot">
      <b>สถานะทั้ง 5 ไม่ซ้อนกันและรวมกันได้ยอดเต็มพอดี</b> ทุกบาทอยู่ในกล่องใดกล่องหนึ่งเสมอ<br>
      <b>ตอบกลับ REP ไม่ผ่าน</b> ใช้ยอดที่ "ยังค้างต้องแก้" ไม่ใช่ยอดสะสม เพราะใบที่แก้จนผ่านแล้วถูกนับเป็นผ่านไปแล้ว<br>
      <b>ตอบกลับ STM</b> มีเฉพาะกองที่มีใบแจ้งยอด (ข้าราชการ / ประกันสังคม) UC กับ อปท. ยังไม่มีไฟล์ให้ตรวจ<br>
      <b>ยังไม่ได้ส่งเบิก</b> คือใบที่เป็นลูกหนี้ ติ๊กขอเบิกไว้แล้ว แต่ยังไม่มีร่องรอยการส่งในฐานเลยสักตาราง
      &mdash; <b>ต้องไปตามให้ส่ง</b> &middot;
      ใบที่<b>คีย์ไว้ว่าไม่เบิก</b> (<code>request_funds = 'N'</code>) ไม่อยู่ในกล่องยอดผู้รับบริการเลย
      เพราะไม่ใช่เงินที่จะไปเบิก &middot; แต่<b>ช่องที่ยังว่างไม่นับเป็นไม่เบิก</b> ว่างแปลว่ายังไม่ได้คีย์ ยังต้องไปตาม<br>
      อัตราผ่านคิดจากฐาน "เคสที่รู้ผลแล้ว" (ผ่าน &divide; ผ่าน + ติด C) เคสที่ปลายทางยังไม่ตอบกลับยังตัดสินไม่ได้
      &middot; ข้อมูล ณ <?= $synced !== '' ? $h(date('j/n/Y H:i', strtotime($synced))) . ' น.' : '-' ?>
      <?= $stale ? ' <span class="t down">(เกิน 3 วันแล้ว ควรดึงใหม่ก่อนนำเสนอ)</span>' : '' ?>
      &middot; <?= $h(CT_VERSION) ?>
    </p>
  </section>

  <!-- ================================================================
       สไลด์ที่เหลือ - กองทุนละหน้า
       เลขใหญ่ = อัตราผ่าน (คำถามของกองคือ "ส่งไปแล้วผ่านไหม")
       ================================================================ -->
  <?php foreach ($slideFunds as $k => $r):
    $fc   = $r['fund']['code'];
    $pRow = null;
    if ($prev) foreach ($prev['rows'] as $x) if ($x['fund']['code'] === $fc) $pRow = $x;

    $fRate = $rate($r);
    $fWait = $waitOf($r);
    $secNm = $r['fund']['section'] === 'OPD' ? 'ผู้ป่วยนอก' : 'ผู้ป่วยใน';
  ?>
  <section class="slide" data-i="<?= (int)$gIdx[$fundKeyOf($fc)] ?>" data-fund="<?= $h($fundKeyOf($fc)) ?>">
    <div class="hero">
      <div class="hero-top">
        <div>
          <p class="eyebrow"><?= $h($secNm) ?> &middot; <?= $h($cur['label']) ?><?= $stageTxt !== '' ? ' &middot; ' . $h($stageTxt) : '' ?></p>
          <h2><?= $h($r['fund']['name']) ?><?= ct_ib('fund_' . $fc) ?></h2>
        </div>
        <?php
        /**
         * ***เลขใหญ่หัวสไลด์รายกอง = ยอดเงิน ไม่ใช่ % อีกแล้ว***
         * (mazza 3 พ.ย. 2569 "ภาพรวมเป็นยอดเงิน ทำไมข้างบนกองทุนย่อยเป็น %")
         *
         * หน้าภาพรวมโชว์ยอดส่งเบิกเป็นล้านบาท พอสไลด์กองย่อยกลายเป็นเปอร์เซ็นต์
         * คนดูต้องสลับหน่วยในหัวทุกครั้งที่เลื่อนสไลด์ และเอาเลขสองหน้ามาเทียบกันไม่ได้
         * ใช้ฐานเดียวกับหน้าภาพรวมเป๊ะ (amount_sent + cases_sent) จะได้บวกข้ามหน้าได้
         *
         * อัตราผ่านไม่ได้หายไป ยังอยู่ในประโยคสรุปใต้สไลด์และกล่องตอบกลับ REP ผ่าน
         */
        ?>
        <div class="pv-head">
          <span class="n"><?= ct_million($r['amount_sent']) ?><small>ล้านบาท</small></span>
          <div class="cap">ส่งเบิกในเดือนนี้ จาก <?= number_format($r['cases_sent']) ?> <?= $h(ct_unit($fc)) ?><?= ct_ib('hero_sent') ?></div>
        </div>
      </div>
    </div>

    <?php
      /* ชิป KPI + วงโดนัท - สถานะ 5 อย่างไม่ซ้อนกัน รวมกันได้ยอดเต็มพอดี
         วาดสองชุด (รายเดือน / สะสม) แล้วให้ CSS เลือกโชว์ */
      $plab = ct_pending_label($fc);   /* ป้ายต้องบอกฐานที่นับ ดู ct_pending_label */
      $cRow = $cumBy[$fc] ?? $r;
      $stM  = claimstates($r);
      $stC  = claimstates($cRow);
      /**
       * ***กล่องที่ 1 ของสไลด์กองย่อย = 3 ช่องเหมือนหน้าภาพรวม*** (mazza 6 พ.ย. 2569
       *  "เมื่อกดเข้ามาในแต่ละกองย่อย ขอให้แสดงแยกเฉพาะกลุ่มนั้น
       *   1 รวมทั้งหมดของเดือน 2 แยก OPD 3 แยก IPD")
       *
       * ของเดิมเป็นช่องเดียวของฝั่งนั้นฝั่งเดียว ต้องเลื่อนไปอีกสไลด์ถึงจะเห็นอีกฝั่ง
       * ***วาดครั้งเดียวที่สไลด์แรกของกอง*** กองหนึ่งมีได้สองสไลด์ (OPD/IPD)
       * ถ้าวาดทั้งสองสไลด์จะเห็นกล่องเดียวกันซ้ำสองรอบในแท็บเดียว
       *
       * ตัวเลขมาจาก ct_sum_rows() ชุดเดียวกับที่หน้าภาพรวมใช้ กรองด้วย fund.section
       * ช่องซ้าย = กลาง + ขวา ทุกบรรทัด ไม่ได้คิดสูตรใหม่
       */
      $fkG  = $fundKeyOf($fc);
      $gRow = $slideGroups[$fkG]['rows'] ?? [$r];
      if ((string)($gRow[0]['fund']['code'] ?? '') === $fc) {
          $gCum = [];
          foreach ($gRow as $gr) $gCum[] = $cumBy[$gr['fund']['code']] ?? $gr;
          echo ct_sum3_block('m', ct_sum_rows($gRow), ct_sum_rows($gRow, 'OPD'),
                                  ct_sum_rows($gRow, 'IPD'), 'เฉพาะ ' . $cur['label']);
          echo ct_sum3_block('c', ct_sum_rows($gCum), ct_sum_rows($gCum, 'OPD'),
                                  ct_sum_rows($gCum, 'IPD'), $cumLabel);
      }
      echo ct_chip_block('m', $r,    $stM, 'ภาพรวมกองทุนนี้', 'เฉพาะ ' . $cur['label'], $plab, $fc);
      echo ct_chip_block('c', $cRow, $stC, 'ภาพรวมกองทุนนี้', $cumLabel,                $plab, $fc);
    ?>
    <?php if ($plab !== 'ไม่ประสงค์เบิก'): ?>
      <p class="npnote"><?php if ($liveAt !== ''): ?><b style="color:#0b7d5e">ดึงสดจาก HOSxP เมื่อ <?= $h($liveAt) ?> น.</b>
        <?php else: ?><b style="color:#b26a00">ต่อ HOSxP ไม่ได้ กำลังใช้ข้อมูลที่ดึงไว้ล่าสุด</b><?php endif; ?> &mdash;
        <b>ในคิว ยังไม่ส่ง</b> = ใบที่ระบบส่งออกเตรียมไว้แล้วแต่ยังไม่ได้ยิงออกไป
        นับจากตารางของระบบส่งออกเอง ตารางเดียวกับช่องอื่นบนสไลด์นี้ &mdash;
        <b>ไม่รวมคลินิกมะเร็ง (CA)</b> ซึ่งเบิกคนละช่องทาง มีหน้าของตัวเองในระบบส่งออก</p>
    <?php endif; ?>

    <?php
      [$dnHeadM, $dnBodyM] = ct_donut_block('m', $stM, 'เฉพาะกองนี้', 'เฉพาะ ' . $cur['label'], $plab, $fc);
      [$dnHeadC, $dnBodyC] = ct_donut_block('c', $stC, 'เฉพาะกองนี้', $cumLabel,                $plab, $fc);
    ?>
    <section class="pbox">
      <?= $dnHeadM . $dnHeadC ?>
      <div class="bd dnwrap">
        <?= $dnBodyM . $dnBodyC ?>
        <div class="dnright">
<h3>ยอดเงินที่ส่งเบิก <em>ล้านบาท &middot; <?= count($trio) ?> เดือนล่าสุด</em><?= ct_ib('bars_trend') ?></h3>
      <?php
      $max = 0;
      foreach ($trio as $m2) { $x = $byFund[$fc][$m2] ?? null; if ($x) $max = max($max, (float)$x['amount_sent']); }
      foreach ($trio as $mc):
        $mr  = $byFund[$fc][$mc] ?? null;
        $v   = $mr ? (float)$mr['amount_sent'] : 0;
        $w   = $max > 0 ? round($v * 100 / $max, 1) : 0;
        $isN = $mc === $code;
      ?>
        <div class="pv-mrow<?= $isN ? ' now' : '' ?>">
          <span class="mo"><?= $h($usable[$mc]['label']) ?></span>
          <span class="mtrack"><span class="mfill" style="width:<?= $w ?>%"></span></span>
          <span class="mval"><?= $v > 0 ? ct_million($v) : '<small>ยังไม่ส่ง</small>' ?><?php
            if ($v > 0 && $usable[$mc]['date_to'] >= date('Y-m-d')) echo ' <small>ยังไม่ปิด</small>'; ?></span>
        </div>
      <?php endforeach; ?>
        </div>
      </div>
    </section>


    <?= ct_c_block('m', $r,    'เฉพาะ ' . $cur['label'], $fc) ?>
    <?= ct_c_block('c', $cRow, 'สะสมตั้งแต่เริ่มใช้ระบบ', $fc) ?>

    <?php
    /**
     * ประโยคสรุป - ประกอบจากตัวเลขจริง เขียนเฉพาะสิ่งที่ข้อมูลรองรับ
     * กองที่ไม่มีไฟล์ตอบกลับต้องบอกตรง ๆ ว่ายังไม่รู้ผล ห้ามเดาว่าผ่านหรือตก
     */
    $say = [];
    if ($r['cases_sent'] <= 0) {
        $say[] = 'ยังไม่ได้ส่งเบิกใน ' . $cur['label'] . ' จากผู้รับบริการ ' . number_format($r['cases_total']) . ' ' . ct_unit($fc)
               . ($running ? ' (เดือนยังไม่ปิด การส่งตามหลังวันจำหน่ายเป็นเดือนเป็นเรื่องปกติ)' : '');
    } else {
        if ($pRow && $cmpQty) {
            $d = $r['cases_sent'] - $pRow['cases_sent'];
            if (abs($d) >= 1) $say[] = 'เบิกได้' . ($d > 0 ? 'เพิ่มขึ้น ' : 'ลดลง ') . number_format(abs($d))
                                     . ' ' . ct_unit($fc) . ' จาก ' . $prev['label'];
        }
        if ($fRate !== null) {
            $t = 'อัตราผ่าน ' . $fRate . '%';
            if ($pRow) {
                $pr2 = $rate($pRow);
                if ($pr2 !== null) {
                    $dd = round($fRate - $pr2, 1);
                    if (abs($dd) >= 0.1) $t .= ' (' . ($dd > 0 ? 'ดีขึ้น ' : 'ลดลง ') . number_format(abs($dd), 1)
                                              . ' จุด จาก ' . $prev['label'] . ')';
                }
            }
            $say[] = $t;
        }
        if ($fWait > 0) $say[] = 'ยังรอผลตรวจอีก ' . number_format($fWait) . ' ' . ct_unit($fc);
        if ($r['cases_c'] > 0) $say[] = 'ติด C เป็นเงิน ' . ct_million($r['amount_c']) . ' ล้านบาท';
    }
    ?>
    <div class="takeaway">
      <span class="k">สรุป</span>
      <span><?= $say ? implode(' &middot; ', array_map($h, $say)) : '-' ?></span>
    </div>
  </section>
  <?php endforeach; ?>

<?php
/**
 * คลังคำอธิบาย - ซ่อนไว้ใน DOM แล้วให้ JS คัดลอกเข้าการ์ดตอนกดปุ่ม i
 *
 * ***ไม่ยัด JSON ลง attribute*** ข้อความไทยยาว ๆ มีอัญประกาศกับ &middot; ปนอยู่เยอะ
 * ใส่ใน data-* แล้วหลุดง่ายและดีบั๊กยาก เก็บเป็น HTML ปกติแล้วโคลนเอาตรงไปตรงมากว่า
 *
 * ***ต้องเป็น <template> ไม่ใช่ <div hidden>*** 2 พ.ย. 2569 รอบแรกใช้ div hidden
 * แล้วการ์ด #srcpop (position:fixed) ไม่ถูกวาดออกมาเลย ทั้งที่ getComputedStyle
 * บอก display:block / visible / rect ถูกต้องทุกค่า พอเอาบล็อกซ่อนออกการ์ดก็โผล่ทันที
 * <template> ไม่เข้า DOM tree ตั้งแต่ต้น จึงไปยุ่งกับการวาดของใครไม่ได้
 */
$defs = ct_src_defs($h($cumLabel), $h($cur['label']));
foreach ($slideFunds as $r2) {
    $c2 = $r2['fund']['code'];
    $defs['fund_' . $c2] = [
        't' => 'ที่มาของตัวเลข &middot; ' . $h($r2['fund']['name']),
        'r' => ct_fund_src($c2),
        'w' => '',
    ];
    /* คำอธิบายกล่องเดียวกัน แต่เป็นของกองนี้ - คีย์ "<กล่อง>@<รหัสกอง>"
       ถ้าไม่มีคีย์นี้ JS จะตกกลับไปใช้ข้อความกลางเอง (ดู open() ท้ายไฟล์) */
    foreach (ct_chip_fund_rows($c2) as $ck => $val) {
        if (!isset($defs[$ck])) continue;
        $v = $defs[$ck];
        $v['t'] .= ' &middot; ' . $h($r2['fund']['name']);
        /* ค่าเป็นสตริง = แทนบรรทัด "แหล่ง" อย่างเดียว
           ค่าเป็น array = แทนบรรทัดแหล่ง แล้วต่อท้ายด้วยบรรทัดเฉพาะกองอีกชุด */
        if (is_array($val)) {
            $v['r'] = ct_rows_src($v['r'], (string)($val['src'] ?? ''));
            foreach (($val['rows'] ?? []) as $extra) $v['r'][] = $extra;
        } else {
            $v['r'] = ct_rows_src($v['r'], (string)$val);
        }
        $defs[$ck . '@' . $c2] = $v;
    }
}
?>
<template id="srcdefs">
<?php foreach ($defs as $dk => $dv): ?>
  <div data-k="<?= $h($dk) ?>">
    <h4><?= $dv['t'] ?></h4>
    <dl><?php foreach ($dv['r'] as $dr): ?><dt><?= $h($dr[0]) ?></dt><dd><?= $dr[1] ?></dd><?php endforeach; ?></dl>
    <?php if ($dv['w'] !== ''): ?><p class="warn"><?= $dv['w'] ?></p><?php endif; ?>
  </div>
<?php endforeach; ?>
</template>

<div id="srcpop" class="noprint" hidden role="dialog" aria-label="ตัวเลขนี้มาจากไหน">
  <button type="button" class="cl" aria-label="ปิด">&times;</button>
  <div class="pb"></div>
</div>

</main>

<script>
/* ===== ปุ่ม i "ตัวเลขนี้มาจากไหน" =====
   วางการ์ดด้วย position:fixed เทียบกับปุ่ม ไม่ใช่ position:absolute ในสไลด์
   เพราะสไลด์มี overflow:hidden หลายชั้น การ์ดจะโดนตัดขอบ
   ปิดเมื่อ: กดปุ่มเดิมซ้ำ / คลิกที่ว่าง / Esc / เลื่อนจอ / ย่อขยายหน้าต่าง */
(function () {
  var tpl = document.getElementById('srcdefs');
  var pop = document.getElementById('srcpop');
  if (!tpl || !tpl.content || !pop) return;
  var defs = tpl.content;
  var body = pop.querySelector('.pb');
  var cur  = null;

  function close() {
    if (cur) cur.classList.remove('on');
    pop.hidden = true;
    cur = null;
  }
  function open(btn) {
    var k = btn.getAttribute('data-k');
    var d = defs.querySelector('[data-k="' + k + '"]');
    /* ไม่มีข้อความเฉพาะกอง -> ใช้ข้อความกลาง (คีย์ก่อนเครื่องหมาย @) */
    if (!d && k.indexOf('@') > 0) d = defs.querySelector('[data-k="' + k.split('@')[0] + '"]');
    if (!d) return;
    close();
    body.innerHTML = d.innerHTML;
    pop.hidden = false;
    btn.classList.add('on');
    cur = btn;
    /* ต้องโผล่ก่อนถึงจะวัดขนาดได้ แล้วค่อยหนีบไม่ให้ล้นขอบจอ */
    var r = btn.getBoundingClientRect();
    var w = pop.offsetWidth, hh = pop.offsetHeight;
    var left = r.left + r.width / 2 - w / 2;
    left = Math.max(12, Math.min(left, window.innerWidth - w - 12));
    var top = r.bottom + 10;
    if (top + hh > window.innerHeight - 12) top = Math.max(12, r.top - hh - 10);
    pop.style.left = Math.round(left) + 'px';
    pop.style.top  = Math.round(top) + 'px';
  }

  document.addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('.ib') : null;
    if (btn) { e.preventDefault(); e.stopPropagation(); if (cur === btn) close(); else open(btn); return; }
    if (!e.target.closest || !e.target.closest('#srcpop') || e.target.closest('#srcpop .cl')) close();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
  window.addEventListener('resize', close);
  window.addEventListener('scroll', close, true);
})();
</script>

<script>
/* เลื่อนสไลด์ - ทุกสไลด์อยู่ใน DOM ตลอด ซ่อนด้วยคลาสเท่านั้น
   สั่งพิมพ์จึงได้ครบทุกหน้าโดยไม่ต้องกดไล่ทีละหน้า */
(function () {
  var slides = Array.prototype.slice.call(document.querySelectorAll('.slide'));
  var dots   = Array.prototype.slice.call(document.querySelectorAll('#dots button'));
  var months = Array.prototype.slice.call(document.querySelectorAll('.ctrl a.mo'));
  var pos    = document.getElementById('pos');
  var bPrev  = document.getElementById('bPrev');
  var bNext  = document.getElementById('bNext');
  var i = 0;
  /* ***หนึ่งกล่องมีได้หลายสไลด์*** (ผู้ป่วยนอก + ผู้ป่วยใน ของกองเดียวกัน)
     เลิกนับจากลำดับใน DOM มาเทียบ data-i แทน ไม่งั้นกดไปได้แค่ฝั่งเดียว */
  var nPages = dots.length;
  function iOf(el) { return parseInt(el.getAttribute('data-i'), 10) || 0; }
  function keyOf(c) { var p = c.lastIndexOf('_'); return p < 0 ? c : c.slice(0, p); }

  /**
   * ***จำด้วย "รหัสกองทุน" ไม่ใช่เลขหน้า*** (mazza 2 พ.ย. 2569
   * "กดอยู่กองทุนใด เมื่อไปกดเดือนอื่น ให้คงกล่องกองทุนนั้นไว้")
   *
   * เลขหน้าใช้แทนกันข้ามเดือนไม่ได้ - $slideFunds กรองกองที่ยังไม่มีข้อมูลออก
   * เดือนที่เพิ่งเริ่มจึงมีสไลด์น้อยกว่า หน้า 4 ของ ส.ค. กับของ พ.ย. คนละกองกัน
   * ถ้าเดือนใหม่ไม่มีกองนั้น ให้ตกกลับไปหน้าภาพรวม ไม่ใช่เด้งไปกองมั่ว
   */
  function fundOf(k) {
    for (var j = 0; j < slides.length; j++)
      if (iOf(slides[j]) === k) return slides[j].getAttribute('data-fund') || '_all';
    return '_all';
  }

  function show(n) {
    i = Math.max(0, Math.min(nPages - 1, n));
    slides.forEach(function (s) { s.classList.toggle('on', iOf(s) === i); });
    dots.forEach(function (d) { d.classList.toggle('on', iOf(d) === i); });
    pos.textContent = 'หน้า ' + (i + 1) + ' / ' + nPages;
    bPrev.disabled = i === 0;
    bNext.disabled = i === nPages - 1;
    /* เก็บกองทุนไว้ใน hash - กด F5 แล้วยังอยู่หน้าเดิม และส่งลิงก์ตรงเข้ากองทุนได้ */
    var fd = fundOf(i);
    if (history.replaceState) history.replaceState(null, '', '#f=' + fd);
    /* ปุ่มเดือนต้องพากองทุนปัจจุบันไปด้วย ไม่งั้นสลับเดือนแล้วเด้งกลับภาพรวม */
    months.forEach(function (a) { a.href = a.href.split('#')[0] + '#f=' + fd; });
    window.scrollTo(0, 0);
  }
  bPrev.addEventListener('click', function () { show(i - 1); });
  bNext.addEventListener('click', function () { show(i + 1); });

  /**
   * กราฟแท่ง "ยอดเงินที่ส่งเบิกรายกองทุน" ในหน้าภาพรวม - กดแล้วไปสไลด์ของกองนั้น
   * (mazza 2 พ.ย. 2569 "กดตรงกองไหน ให้ข้างบนแสดงตามกองทุนนั้นเลย")
   * หาเป้าด้วย ***รหัสกอง*** ไม่ใช่ลำดับในกราฟ เพราะกราฟเรียงตามยอดเงิน
   * ส่วนสไลด์เรียงตาม OPD ก่อน IPD - คนละลำดับกันคนละชุด
   */
  function gotoFund(code) {
    var want = keyOf(code);
    for (var k = 0; k < nPages; k++) {
      if (fundOf(k) === want) { show(k); return true; }
    }
    return false;
  }
  Array.prototype.slice.call(document.querySelectorAll('[data-goto-fund]')).forEach(function (el) {
    var code = el.getAttribute('data-goto-fund');
    el.addEventListener('click', function () { gotoFund(code); });
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') { gotoFund(code); e.preventDefault(); }
    });
  });
  dots.forEach(function (d) {
    d.addEventListener('click', function () { show(parseInt(d.getAttribute('data-i'), 10)); });
  });
  /* ลูกศรซ้าย/ขวา + PageUp/PageDown ให้รีโมตนำเสนอใช้ได้ด้วย */
  document.addEventListener('keydown', function (e) {
    var t = e.target.tagName;
    if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT') return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') { show(i + 1); e.preventDefault(); }
    if (e.key === 'ArrowLeft'  || e.key === 'PageUp')   { show(i - 1); e.preventDefault(); }
  });
  /* รองรับทั้งแบบใหม่ (#f=uc_opd) และลิงก์เก่าที่เป็นเลขหน้า (#3) */
  (function () {
    var hv = (location.hash || '').replace(/^#/, '');
    if (hv.indexOf('f=') === 0) {
      var want = keyOf(decodeURIComponent(hv.slice(2)));
      for (var k = 0; k < nPages; k++) {
        if (fundOf(k) === want) { show(k); return; }
      }
      show(0);                       /* เดือนนี้ไม่มีกองนั้น - กลับไปภาพรวม */
      return;
    }
    show(parseInt(hv, 10) || 0);
  })();
})();
</script>
<?= ct_grid_panel() ?>
</body>
</html>
