<?php
/**
 * cron_sync.php - ดึงข้อมูลจาก HOSxP อัตโนมัติ (สั่งจาก Task Scheduler)
 *
 * ใช้ตรรกะเดียวกับปุ่ม "ดึงจาก HOSxP -> ยืนยัน" ในหน้าเว็บทุกอย่าง
 * เขียนทับเฉพาะช่องที่ดึงอัตโนมัติได้ ช่องที่คีย์มือไม่ถูกแตะ
 *
 * วิธีใช้:
 *   php cron_sync.php              -> เดือนที่ครอบวันนี้
 *   php cron_sync.php 2569-09      -> ระบุเดือน
 *   php cron_sync.php all          -> ทุกเดือนตั้งแต่วันเริ่มใช้ HOSxP XE
 *   php cron_sync.php stale        -> เฉพาะเดือนที่ยังเป็นข้อมูลชุดเก่า (คนละเวอร์ชันกับโค้ด)
 *   php cron_sync.php auto         -> โหมดของตัววนทุก 30 นาที (scripts/sync.cmd) ดูด้านล่าง
 *
 * ***โหมด auto*** (mazza 2 ธ.ค. 2569 "ให้มันเช็คข้อมูลเองโดยไม่ต้องกด sync")
 * ชุดนี้จะเอาไปใช้ที่ รพ. อื่นเพื่อเทียบกับ BMS Claim Fusion ที่อ่านสดจาก HOSxP
 * ถ้าต้องรอให้มีคนกด SYNC_ALL.bat ตัวเลขเดือนเก่าจะค้างแล้วเทียบกันไม่ได้
 *
 *   ทุกรอบ      เดือนนี้ + เดือนที่แล้ว + เดือนที่เป็นข้อมูลชุดเก่า (เหมือนไม่ใส่พารามิเตอร์)
 *   รอบกลางคืน  ช่วง 01:00-04:59 บวกเดือนเก่าที่ดึงครั้งล่าสุดเกิน CT_AUTO_FULL_HOURS ชั่วโมง
 *
 * ***ไม่ต้องเก็บหมุดว่า "ทำรอบเต็มไปแล้วหรือยัง"*** ใช้เวลาดึงล่าสุดใน sync_log ตัดสินเอง
 * รอบ 01:00 เดือนเก่าทุกเดือนเกิน 20 ชม. จึงถูกดึงครบ พอรอบ 01:30 มาถึงก็สดแล้ว เลยข้าม
 * วิธีนี้ทนไฟดับ / ปิดเครื่องข้ามวัน เพราะไม่ได้ผูกกับ "วันนี้ทำแล้วหรือยัง"
 *
 * ***กลางคืนเท่านั้น*** รอบเต็มยิง HOSxP หลายเดือนติดกัน ห้ามไปทับช่วงพีค 08:00-16:00
 *
 * รันจากเว็บไม่ได้ (กันคนเรียกมั่ว) - CLI เท่านั้น
 */

/** ช่วงเวลาที่ยอมให้ทำรอบเก็บเดือนเก่า (ชั่วโมงแบบ 24 ชม. ปลายทางรวมด้วย) */
const CT_AUTO_FULL_FROM  = 1;
const CT_AUTO_FULL_TO    = 4;
/** เดือนเก่าที่ดึงล่าสุดเกินกี่ชั่วโมงจึงถือว่าถึงรอบ (น้อยกว่า 24 เพื่อไม่ให้เลื่อนวันไปเรื่อย ๆ) */
const CT_AUTO_FULL_HOURS = 20;

if (PHP_SAPI !== 'cli') {
    http_response_code(403);
    exit("cron_sync.php รันได้จาก command line เท่านั้น\n");
}

require __DIR__ . '/lib/db.php';
require __DIR__ . '/lib/hosxp.php';
require __DIR__ . '/lib/compute.php';

$t0  = microtime(true);
$now = date('Y-m-d H:i:s');
$pdo = ct_db();

function say(string $s) { echo date('H:i:s') . "  $s\n"; }

/**
 * ***กันดึงซ้อนกัน*** (mazza 11 ธ.ค. 2569 "กด SYNC_ALL แล้วนานมาก ... ไม่กระทบหน้างาน")
 *
 * ตัววนทุก 30 นาที (scripts\sync.cmd -> โหมด auto) กับ SYNC_ALL.bat (โหมด all)
 * เป็นคนละ process ถ้าชนกันจะยิง HOSxP พร้อมกันสองชุด และแย่งเขียน SQLite ไฟล์เดียวกัน
 * วัดจาก tmp\sync.log วันที่ 11 ธ.ค. 69 รอบอัตโนมัติยืดจาก 299 เป็น 389 วินาที
 * ระหว่างที่ SYNC_ALL ทำงานอยู่ (ช้าลง 30% ทั้งที่ดึงเดือนเดิม)
 *
 * กติกา
 *   งานที่คนสั่งเอง (all / stale / ระบุเดือน)  ยึดล็อกแล้วทำเลย ถือว่าสำคัญกว่า
 *   รอบอัตโนมัติ (auto)                        เจอล็อกของคนอื่น = ข้ามรอบนี้ ไม่ต้องรอ
 *                                              อีก 30 นาทีก็มาใหม่ ไม่มีอะไรเสียหาย
 *
 * ***ล็อกเป็นไฟล์ text ข้าง ๆ ฐาน ไม่ใช่ตารางในฐาน*** ฐานเปิดข้ามเครื่องไม่ได้ (WAL)
 * แต่ไฟล์ธรรมดาอ่าน/เขียนผ่านแชร์ได้ จะได้ปลดล็อกจากเครื่องอื่นตอนฉุกเฉินได้ด้วย
 * หมดอายุใน CT_SYNC_LOCK_MIN นาที และต่ออายุทุกเดือนที่ดึงเสร็จ -> ไฟดับกลางคันไม่ค้าง
 */
const CT_SYNC_LOCK_MIN = 30;
function ct_sync_lock_path(): string { return CT_ROOT . '/data/sync.lock'; }

/** ใครถืออยู่ ('' = ว่าง) · ล็อกที่เกินอายุถือว่าเจ้าของตายไปแล้ว เก็บกวาดให้เลย */
function ct_sync_lock_owner(): string
{
    $f = ct_sync_lock_path();
    if (!is_file($f)) return '';
    $t = (int)@filemtime($f);
    if ($t <= 0 || $t < time() - CT_SYNC_LOCK_MIN * 60) { @unlink($f); return ''; }
    return trim((string)@file_get_contents($f));
}
function ct_sync_lock_take(string $who): void
{
    @file_put_contents(ct_sync_lock_path(), $who . ' | pid ' . getmypid() . ' | ' . date('Y-m-d H:i:s'));
}
function ct_sync_lock_touch(): void { @touch(ct_sync_lock_path()); }

/** ***ปลดเฉพาะล็อกของตัวเอง*** ถ้าระหว่างนั้นมีคนกด SYNC_ALL แล้วยึดไป อย่าไปปลดให้เขา */
function ct_sync_lock_free(): void
{
    if (strpos(ct_sync_lock_owner(), 'pid ' . getmypid() . ' ') !== false) @unlink(ct_sync_lock_path());
}

/** เดือนที่ข้อมูลในฐานถูกดึงด้วยโค้ดคนละเวอร์ชันกับตอนนี้ (รวมเดือนที่ยังไม่เคยดึง) */
function ct_stale_months(PDO $pdo): array
{
    $all = $pdo->query("SELECT * FROM months WHERE date_from <> '' AND date_from <= '"
                       . date('Y-m-d') . "' ORDER BY sort_key")->fetchAll();
    $out = [];
    foreach ($all as $m) if (ct_month_calc_version($pdo, $m['id']) !== CT_CALC_VERSION) $out[] = $m;
    return $out;
}

/**
 * เวลาท้องถิ่นจากนาฬิกาของฐาน (ชุดเดียวกับที่ sync_log.ran_at ใช้)
 * $shift = ตัวปรับของ SQLite เช่น '-20 hours' · ว่าง = เวลาตอนนี้
 */
function ct_now_local(PDO $pdo, string $shift = ''): string
{
    $st = $pdo->prepare("SELECT datetime('now','localtime'" . ($shift === '' ? '' : ",?") . ")");
    $st->execute($shift === '' ? [] : [$shift]);
    return (string)$st->fetchColumn();
}

/**
 * เดือนที่ "ถึงรอบเก็บกลางคืน" - ดึงครั้งล่าสุดเกิน CT_AUTO_FULL_HOURS ชั่วโมง
 * (ยังไม่เคยดึงเลยก็นับด้วย - รพ. ที่เพิ่งติดตั้งจะได้ครบตั้งแต่คืนแรก)
 *
 * ***ใช้นาฬิกาของ SQLite ไม่ใช่ของ PHP*** ran_at เขียนด้วย datetime('now','localtime')
 * ถ้า php.ini ของ รพ. ปลายทางตั้ง date.timezone ไว้คนละเขตกับเครื่อง เวลาสองชุดจะ
 * เหลื่อมกันเป็นชั่วโมง แล้วรอบกลางคืนไปยิง HOSxP ตอนกลางวันโดยไม่มีใครรู้
 * เทียบด้วยนาฬิกาตัวเดียวกับที่ใช้บันทึกเสมอ จะได้ไม่ขึ้นกับ php.ini
 */
function ct_months_due(PDO $pdo): array
{
    $cut = ct_now_local($pdo, '-' . CT_AUTO_FULL_HOURS . ' hours');
    $last = [];
    try {
        $last = $pdo->query("SELECT month_code, MAX(ran_at) FROM sync_log GROUP BY month_code")
                    ->fetchAll(PDO::FETCH_KEY_PAIR);
    } catch (Throwable $e) { $last = []; }
    $st = $pdo->prepare("SELECT * FROM months WHERE date_from <> '' AND date_from <= ? ORDER BY sort_key");
    $st->execute([date('Y-m-d')]);
    $out = [];
    foreach ($st->fetchAll() as $m) {
        $at = (string)($last[(string)$m['code']] ?? '');
        if ($at === '' || $at < $cut) $out[] = $m;
    }
    return $out;
}

$arg   = $argv[1] ?? '';
$auto  = ($arg === 'auto');
$START = ct_data_start();

/* ---------- กันดึงซ้อนกัน (ดูคำอธิบายข้างบน) ---------- */
$lockBy = ct_sync_lock_owner();
if ($auto && $lockBy !== '') {
    say('ข้ามรอบนี้ - มีตัวดึงข้อมูลอีกชุดทำงานอยู่ (' . $lockBy . ')');
    exit(0);
}
ct_sync_lock_take($auto ? 'auto' : ($arg === '' ? 'manual' : $arg));
register_shutdown_function('ct_sync_lock_free');
if (!$auto && $lockBy !== '') say('หมายเหตุ: ยึดคิวจาก ' . $lockBy . ' (งานที่สั่งเองมาก่อน)');

// ---------- เลือกเดือนที่จะดึง ----------
$months = [];
if ($arg === 'all') {
    /**
     * ***เลิกตัดที่ 45 วันแล้ว*** (3 พ.ย. 2569)
     * ของเดิมตัดเดือนที่จบไปเกิน 45 วันทิ้ง เพราะคิดว่าข้อมูลนิ่งแล้ว ซึ่งไม่จริง
     *   - ไฟล์ REP / STM ของ สปสช. ทยอยเข้าข้ามไตรมาส
     *   - ทุกครั้งที่แก้นิยามกล่อง เดือนเก่าต้องคิดใหม่หมด
     * ผลคือ ส.ค. 69 ค้างที่ค่าเก่าตลอด ต้องทำ SYNC_AUG.bat มากดเอง (2 รอบแล้ว)
     * ตอนนี้ "all" = ทุกเดือนตั้งแต่วันเริ่มใช้ HOSxP จนถึงเดือนปัจจุบัน
     */
    $st = $pdo->prepare("SELECT * FROM months WHERE date_from <> '' AND date_from <= ? ORDER BY sort_key");
    $st->execute([date('Y-m-d')]);
    $months = $st->fetchAll();
} elseif ($arg === 'stale') {
    $months = ct_stale_months($pdo);
    if (!$months) { say('ทุกเดือนเป็นข้อมูลชุดล่าสุด (' . CT_CALC_VERSION . ') อยู่แล้ว ไม่ต้องดึง'); exit(0); }
} elseif ($arg !== '' && !$auto) {
    $st = $pdo->prepare("SELECT * FROM months WHERE code = ?");
    $st->execute([$arg]);
    if ($m = $st->fetch()) $months[] = $m;
} else {
    /**
     * ไม่ระบุเดือน = เดือนนี้ + เดือนที่แล้ว
     *
     * ***ห้ามเอาเดือนที่แล้วออก*** การส่งเบิกตามหลังวันจำหน่ายเป็นเดือน
     * เคสที่จำหน่ายเดือนนี้เพิ่งส่งไปหยิบมือ ส่วนที่กำลังส่งกันจริงและผลตอบกลับ
     * ที่ทยอยเข้ามา เป็นของเดือนที่แล้วเกือบทั้งหมด
     *
     * 28 ก.ย. 2569: เดิมดึงแต่เดือนปัจจุบัน เดือน ส.ค. เลยค้างที่ค่าเก่าตลอด
     * อัปโค้ดใหม่ไปแล้วตัวเลขก็ยังไม่ขึ้น เพราะไม่มีใครสั่งดึง ส.ค. ให้
     * (ตัวนี้รันคนละ process กับตัวเว็บ ดึง 2 เดือนไม่ได้ทำให้คนอื่นเปิดหน้าเว็บช้า)
     */
    $cur = ct_month_for($pdo, date('Y-m-d'));
    if ($cur) {
        // หยิบเดือนก่อนหน้าจากลำดับ ไม่ใช่จากวันที่
        // เดือนแรกเริ่มวันที่ 8 (วัน go-live) เอาวันที่ 1 ไปถามจะหาไม่เจอ
        $st = $pdo->prepare("SELECT * FROM months
                             WHERE date_from <> '' AND sort_key < ?
                             ORDER BY sort_key DESC LIMIT 1");
        $st->execute([$cur['sort_key']]);
        $prev = $st->fetch();
        if ($prev) $months[] = $prev;
        $months[] = $cur;
    }
    /**
     * ***บวกเดือนที่ยังเป็นข้อมูลชุดเก่าเข้าไปด้วย*** (3 พ.ย. 2569)
     * แก้นิยามกล่องทีไร เดือนเก่าก็ค้างที่ค่าเดิมทุกที ช่องที่เพิ่งเพิ่มขึ้น 0
     * แล้วต้องมานั่งไล่ว่าทำไม - ให้ตัวดึงอัตโนมัติเก็บกวาดให้เองไปเลย
     * รอบแรกหลังอัปเวอร์ชันจะนานหน่อย (ทุกเดือน) รอบต่อ ๆ ไปก็เหลือ 2 เดือนเหมือนเดิม
     */
    $extra = ct_stale_months($pdo);

    /**
     * ***รอบเก็บเดือนเก่ากลางคืน*** (โหมด auto เท่านั้น - ดูหัวไฟล์)
     * เดือนเก่าที่ข้อมูลไม่ stale ก็ยังต้องดึงซ้ำ เพราะ REP / STM / ใบแจ้งยอด
     * ทยอยเข้ามาเรื่อย ๆ ข้ามไตรมาส ตัวเลขเดือนที่จบไปแล้วจึงยังขยับได้
     */
    if ($auto) {
        $h = (int)substr(ct_now_local($pdo), 11, 2);   /* ชั่วโมงจากนาฬิกาของฐาน ไม่ใช่ของ PHP */
        if ($h >= CT_AUTO_FULL_FROM && $h <= CT_AUTO_FULL_TO) {
            $due = ct_months_due($pdo);
            if ($due) say('รอบเก็บเดือนเก่า (' . count($due) . ' เดือน ที่ดึงล่าสุดเกิน '
                          . CT_AUTO_FULL_HOURS . ' ชม.)');
            $extra = array_merge($extra, $due);
        }
    }

    foreach ($extra as $m2) {
        $dup = false;
        foreach ($months as $m3) if ((int)$m3['id'] === (int)$m2['id']) { $dup = true; break; }
        if (!$dup) $months[] = $m2;
    }
    usort($months, function ($a, $b) { return strcmp($a['sort_key'], $b['sort_key']); });
}

if (!$months) { say('ไม่พบเดือนที่จะดึง (ระบุรหัสเดือน เช่น 2569-08)'); exit(1); }

$fail = 0;
foreach ($months as $month) {
    $qFrom = $month['date_from'];
    $qTo   = $month['date_to'];
    if ($qFrom === '' || $qTo === '') { say("ข้าม {$month['label']} - ยังไม่ได้ตั้งช่วงวันที่"); continue; }
    if ($START !== '' && $qTo < $START) { say("ข้าม {$month['label']} - อยู่ก่อนวันเริ่มใช้ HOSxP XE"); continue; }
    if ($START !== '' && $qFrom < $START) $qFrom = $START;

    say("เริ่มดึง {$month['label']} ($qFrom ถึง $qTo)");
    try {
        $res = ct_compute($pdo, $qFrom, $qTo);
        $n   = ct_apply($pdo, $month, $res, $qFrom, $qTo, '(อัตโนมัติ)');

        $c = 0; $a = 0.0; $s = 0.0;
        foreach ($res['funds'] as $v) {
            $c += $v['cases']; $a += $v['amount'];
            $s += (float)($v['amount_sent'] ?? 0);
        }
        say(sprintf('  เสร็จ %d กองทุน | %s เคส | ยอดเรียกเก็บ %s | ส่งเบิกแล้ว %s | %.1f วิ',
            $n, number_format($c), number_format($a, 2), number_format($s, 2), $res['took']));
    } catch (Throwable $e) {
        $fail++;
        say('  ล้มเหลว: ' . $e->getMessage());
    }
    ct_sync_lock_touch();   /* ต่ออายุล็อก - เดือนที่ดึงนานกว่าอายุล็อกจะได้ไม่โดนแย่ง */
}

say(sprintf('จบ (%.1f วินาที)%s', microtime(true) - $t0, $fail ? " - ล้มเหลว $fail เดือน" : ''));
exit($fail ? 1 : 0);
