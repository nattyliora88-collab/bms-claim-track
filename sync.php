<?php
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
 */
@set_time_limit(0);
@ini_set('memory_limit', '1024M');

require_once __DIR__ . '/lib/auth.php';
auth_require();
require_once __DIR__ . '/lib/db.php';
require_once __DIR__ . '/lib/hosxp.php';
require_once __DIR__ . '/lib/compute.php';

$pdo = ct_db();

$code = $_REQUEST['m'] ?? '';
$st = $pdo->prepare("SELECT * FROM months WHERE code = ?");
$st->execute([$code]);
$month = $st->fetch();
if (!$month) { header('Location: index.php'); exit; }

$funds = $pdo->query("SELECT * FROM funds ORDER BY CASE section WHEN 'OPD' THEN 1 ELSE 2 END, sort_no")->fetchAll();

// pttype -> กองทุน อ่านจาก pttype.sent_opd / sent_ipd ใน HOSxP (ผ่านตาราง sent_map)
$fmap = ['OPD' => [], 'IPD' => [], '_codes' => ['OPD' => [], 'IPD' => []], '_blank' => ['OPD' => [], 'IPD' => []]];
$mapErr = '';
$ptInfo = [];
try {
    $fmap   = hx_pttype_fund_map();
    $ptInfo = hx_pttype_info();
} catch (Throwable $e) { $mapErr = $e->getMessage(); }
$mapped = $fmap['OPD'] + $fmap['IPD'];

$cur = ct_month_rows($pdo, $month['id']);
$curByCode = [];
foreach ($cur as $r) $curByCode[$r['fund']['code']] = $r;

$error    = '';
$calc     = [];
$took     = 0.0;
$pay      = null;
$stat     = [];
$leftover = ['OPD' => [], 'IPD' => []];

// คอลัมน์สถานะที่ดึงอัตโนมัติได้ (นอกเหนือจาก cases_total / amount_hosxp)
$STATUS_COLS = ct_status_cols();

// ยอดชำระเงินเดิมของเดือนนี้ (ไว้เทียบตอนพรีวิว)
$stSm = $pdo->prepare("SELECT * FROM month_summary WHERE month_id = ?");
$stSm->execute([$month['id']]);
$smOld = $stSm->fetch() ?: ['cash_received' => 0, 'cash_pending' => 0, 'total_revenue' => 0];

// ช่วงวันที่ที่จะใช้ยิงจริง (ตัดไม่ให้ย้อนไปก่อนวันเริ่มใช้ HOSxP ของ รพ. นี้)
$START   = ct_data_start();
$qFrom   = $month['date_from'];
$qTo     = $month['date_to'];
$clamped = false;
if ($START !== '' && $qFrom !== '' && $qFrom < $START) { $qFrom = $START; $clamped = true; }

if ($month['date_from'] === '' || $month['date_to'] === '') {
    $error = 'ยังไม่ได้ตั้งช่วงวันที่ของเดือนนี้ - ไปตั้งที่หน้า "ตั้งค่า" ก่อน';
} elseif ($START !== '' && $month['date_to'] < $START) {
    $error = 'เดือนนี้อยู่ก่อนวันเริ่มใช้ HOSxP XE (' . $START . ') ในฐานยังไม่มีข้อมูลการเงิน/การจองเคลม '
           . 'ดึงอัตโนมัติไม่ได้ ต้องคีย์มือที่หน้าหลัก';
} elseif ($mapErr !== '') {
    $error = 'อ่านช่องทางส่งเบิกจาก HOSxP ไม่ได้: ' . $mapErr;
} elseif (!$mapped) {
    $error = 'ยังไม่มีสิทธิไหนที่ตั้ง pttype.sent_opd / sent_ipd ไว้ใน HOSxP เลย '
           . '(หรือรหัสช่องทางยังไม่ได้จับคู่กับกองทุนที่หน้าตั้งค่า)';
} else {
    try {
        $res      = ct_compute($pdo, $qFrom, $qTo);
        $calc     = $res['funds'];
        $stat     = $res['stat'];
        $pay      = $res['pay'];
        $leftover = $res['leftover'];
        $took     = $res['took'];
    } catch (Throwable $e) {
        $error = $e->getMessage();
    }
}

// ---------- ยืนยันการเขียน ----------
if ($_SERVER['REQUEST_METHOD'] === 'POST' && !$error && ($_POST['action'] ?? '') === 'apply') {
    // ใช้ ct_apply() ตัวเดียวกับ cron_sync.php จะได้ไม่มีตรรกะการเขียน 2 ชุด
    $n = ct_apply($pdo, $month, $res, $qFrom, $qTo);
    header('Location: index.php?m=' . urlencode($month['code']) . '&synced=' . $n);
    exit;
}

$fmt  = function ($v, $d = 2) { return number_format((float)$v, $d); };
$diff = function ($old, $new) {
    $d = (float)$new - (float)$old;
    if (abs($d) < 0.005) return '<span class="d-same">เท่าเดิม</span>';
    return '<span class="' . ($d > 0 ? 'd-up' : 'd-down') . '">' . ($d > 0 ? '+' : '') . number_format($d, 2) . '</span>';
};
?>
<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ดึงข้อมูลจาก HOSxP - <?= htmlspecialchars($month['label']) ?></title>
<link rel="stylesheet" href="<?= ct_asset('assets/style.css') ?>">
</head>
<body>

<header class="topbar">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>ดึงข้อมูลจาก HOSxP &mdash; <?= htmlspecialchars($month['label']) ?></h1>
        <p class="sub">ช่วงวันที่ <?= htmlspecialchars($qFrom) ?> ถึง <?= htmlspecialchars($qTo) ?></p>
      </div>
    </div>
    <div class="topbar-act">
      <a class="btn ghost" href="import.php">นำเข้าไฟล์ส่งเบิก</a>
      <?php if (ct_is_admin()): ?><a class="btn ghost" href="setup.php">ตั้งค่า</a><?php endif; ?>
      <a class="btn ghost" href="index.php?m=<?= urlencode($month['code']) ?>">กลับหน้าหลัก</a>
      <span class="who"><?= htmlspecialchars(auth_display_name()) ?></span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<main class="wrap">
  <?php if ($error): ?>
    <section class="card"><div class="pad">
      <p class="err-box"><?= htmlspecialchars($error) ?></p>
      <a class="btn dark" href="setup.php">ไปหน้าตั้งค่า</a>
    </div></section>
  <?php else: ?>

    <?php if ($clamped): ?>
      <p class="flash">เดือนนี้เริ่มก่อนวันขึ้นระบบ HOSxP XE &mdash; ตัดช่วงให้เริ่มที่ <b><?= htmlspecialchars($START) ?></b> แล้ว
        (ตั้งไว้เดิม <?= htmlspecialchars($month['date_from']) ?>)</p>
    <?php endif; ?>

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
          <?php
          $tOldC = $tNewC = 0; $tOldA = $tNewA = 0.0;
          foreach ($funds as $f):
            $old = $curByCode[$f['code']] ?? ['cases_total' => 0, 'amount_hosxp' => 0];
            $new = $calc[$f['code']] ?? ['cases' => 0, 'amount' => 0];
            $tOldC += $old['cases_total'];  $tNewC += $new['cases'];
            $tOldA += $old['amount_hosxp']; $tNewA += $new['amount']; ?>
            <tr>
              <td><?= htmlspecialchars($f['name']) ?></td>
              <td class="n muted"><?= $fmt($old['cases_total'], 0) ?></td>
              <td class="n"><b><?= $fmt($new['cases'], 0) ?></b></td>
              <td class="n"><?= $diff($old['cases_total'], $new['cases']) ?></td>
              <td class="n muted"><?= $fmt($old['amount_hosxp']) ?></td>
              <td class="n"><b><?= $fmt($new['amount']) ?></b></td>
              <td class="n"><?= $diff($old['amount_hosxp'], $new['amount']) ?></td>
            </tr>
          <?php endforeach; ?>
          </tbody>
          <tfoot>
            <tr>
              <td>รวมทั้งหมด</td>
              <td class="n"><?= $fmt($tOldC, 0) ?></td><td class="n"><?= $fmt($tNewC, 0) ?></td><td class="n"><?= $diff($tOldC, $tNewC) ?></td>
              <td class="n"><?= $fmt($tOldA) ?></td><td class="n"><?= $fmt($tNewA) ?></td><td class="n"><?= $diff($tOldA, $tNewA) ?></td>
            </tr>
          </tfoot>
        </table>

        <form method="post" class="confirm">
          <input type="hidden" name="m" value="<?= htmlspecialchars($month['code']) ?>">
          <input type="hidden" name="action" value="apply">
          <button class="btn dark" type="submit">ยืนยัน บันทึกลงตาราง</button>
          <a class="btn plain" href="index.php?m=<?= urlencode($month['code']) ?>">ยกเลิก</a>
        </form>
      </div>
    </section>

    <?php if ($stat): ?>
    <section class="card">
      <div class="card-head">
        <div>
          <h2>สถานะการส่งเบิก (ดึงอัตโนมัติได้แล้ว)</h2>
          <p class="head-sub">กองทุนที่ยังไม่มีแหล่งข้อมูล คอลัมน์สถานะจะไม่ถูกแตะ ยังคีย์มือได้ตามเดิม</p>
        </div>
      </div>
      <div class="pad">
        <?php foreach ($stat as $fcode => $s):
          $fname = '';
          foreach ($funds as $f) if ($f['code'] === $fcode) $fname = $f['name']; ?>
          <h3 class="sub-h"><?= htmlspecialchars($fname) ?>
            <span class="muted"><?= htmlspecialchars($s['label']) ?></span></h3>
          <?php if (($s['cases_notyet'] ?? 0) > 0): ?>
            <p class="muted">ระบบส่งออกมีข้อมูลอยู่ <?= number_format($s['cases_all']) ?> รายการ
              แต่เคสทั้งหมดของกลุ่มสิทธินี้มี <?= number_format($s['cases_sent'] + $s['cases_wait']) ?> เคส &mdash;
              ส่วนต่าง <b><?= number_format($s['cases_notyet']) ?></b> เคส คือที่ ETL ยังไม่ได้ดึงเข้าระบบส่งออก
              จึงนับรวมอยู่ใน "รอส่ง" ด้วย (หน้าจอแอปส่งออกจะโชว์แค่
              <?= number_format($s['wait_in_system'] ?? 0) ?> เคส)</p>
          <?php endif; ?>
          <table class="plain narrow">
            <thead><tr><th>สถานะ</th><th class="n">จำนวนเคส</th><th class="n">ยอดเงิน</th></tr></thead>
            <tbody>
              <tr><td><b>ส่งเบิกแล้ว</b></td><td class="n"><b><?= number_format($s['cases_sent']) ?></b></td><td class="n"><b><?= $fmt($s['amount_sent']) ?></b></td></tr>
              <tr><td>&nbsp;&nbsp;ผ่าน (A)<?= isset($s['amount_paid']) ? ' <span class="muted">รับจริง ' . $fmt($s['amount_paid']) . '</span>' : '' ?></td>
                <td class="n"><?= number_format($s['cases_pass']) ?></td><td class="n"><?= $fmt($s['amount_pass']) ?></td></tr>
              <tr><td>&nbsp;&nbsp;ติด C</td><td class="n"><?= number_format($s['cases_c']) ?></td><td class="n"><?= $fmt($s['amount_c']) ?></td></tr>
              <tr><td>&nbsp;&nbsp;รอตอบกลับ</td><td class="n"><?= number_format($s['cases_check']) ?></td><td class="n"><?= $fmt($s['amount_check']) ?></td></tr>
              <tr><td>รอส่ง <span class="muted">= เคสทั้งหมด &minus; ส่งเบิก</span></td>
                <td class="n"><b><?= number_format($s['cases_wait']) ?></b></td>
                <td class="n"><b><?= $fmt($s['amount_wait']) ?></b></td></tr>
              <tr class="sub"><td><span class="muted">&nbsp;&nbsp;ในนั้น อยู่ในระบบส่งออกแล้ว (ตรงกับหน้าจอแอปส่งออก)</span></td>
                <td class="n muted"><?= number_format($s['wait_in_system'] ?? 0) ?></td>
                <td class="n muted"><?= $fmt($s['wait_in_system_amt'] ?? 0) ?></td></tr>
              <tr class="sub"><td><span class="muted">&nbsp;&nbsp;ในนั้น ETL ยังไม่ได้ดึงเข้าไป</span></td>
                <td class="n muted"><?= number_format($s['cases_notyet'] ?? 0) ?></td>
                <td class="n muted"><?= $fmt($s['amount_notyet'] ?? 0) ?></td></tr>
            </tbody>
            <tfoot><tr><td>รวม (= จำนวนเคสทั้งหมด)</td>
              <td class="n"><?= number_format($s['cases_sent'] + $s['cases_wait']) ?></td>
              <td class="n"><?= $fmt($s['amount_sent'] + $s['amount_wait']) ?></td></tr></tfoot>
          </table>
        <?php endforeach; ?>
      </div>
    </section>
    <?php endif; ?>

    <?php if ($pay !== null): ?>
    <section class="card">
      <div class="card-head">
        <div>
          <h2>ยอดชำระเงิน</h2>
          <p class="head-sub">
            รับชำระ = ใบเสร็จที่ออกในเดือนนี้
            (<?= $pay['basis'] === 'patient_paid' ? 'เฉพาะส่วนที่คนไข้จ่ายเอง' : 'ยอดหน้าใบเสร็จ ทุกวิธีจ่าย' ?>) &middot;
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
              <td class="n muted"><?= $fmt($smOld['cash_received']) ?></td>
              <td class="n"><b><?= $fmt($pay['received']) ?></b></td>
              <td class="n"><?= $diff($smOld['cash_received'], $pay['received']) ?></td>
            </tr>
            <tr>
              <td>ยอดค้างชำระ (ไม่ได้ออกใบเสร็จ)
                <span class="muted">OPD <?= number_format($pay['pending_opd_n']) ?> visit
                  <?= $fmt($pay['pending_opd']) ?> &middot; IPD <?= number_format($pay['pending_ipd_n']) ?> an
                  <?= $fmt($pay['pending_ipd']) ?></span></td>
              <td class="n muted"><?= $fmt($smOld['cash_pending']) ?></td>
              <td class="n"><b><?= $fmt($pay['pending']) ?></b></td>
              <td class="n"><?= $diff($smOld['cash_pending'], $pay['pending']) ?></td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td>รวมยอดชำระเงิน</td>
              <td class="n"><?= $fmt($smOld['cash_received'] + $smOld['cash_pending']) ?></td>
              <td class="n"><?= $fmt($pay['received'] + $pay['pending']) ?></td>
              <td class="n"><?= $diff($smOld['cash_received'] + $smOld['cash_pending'], $pay['received'] + $pay['pending']) ?></td>
            </tr>
          </tfoot>
        </table>

        <?php if ($pay['by_pay_type']): ?>
          <h3 class="sub-h">แยกตามวิธีจ่าย (ยอดหน้าใบเสร็จ)</h3>
          <table class="plain narrow">
            <thead><tr><th>วิธีจ่าย</th><th class="n">ใบ</th><th class="n">ยอด</th></tr></thead>
            <tbody>
            <?php foreach ($pay['by_pay_type'] as $b): ?>
              <tr>
                <td><?= htmlspecialchars($b['name']) ?></td>
                <td class="n muted"><?= number_format($b['bills']) ?></td>
                <td class="n"><?= $fmt($b['amount']) ?></td>
              </tr>
            <?php endforeach; ?>
            </tbody>
          </table>
        <?php endif; ?>
      </div>
    </section>
    <?php endif; ?>

    <!-- ผลของเงื่อนไขนับเคส : ไว้ตรวจว่ากรองแล้วเหลือเท่าไหร่ สมเหตุสมผลไหม -->
    <section class="card">
      <div class="card-head">
        <div>
          <h2>ผลของเงื่อนไขการนับเคส</h2>
          <p class="head-sub">ดึงข้อมูลใช้เวลา <?= number_format($took, 1) ?> วินาที &mdash; ถ้าคอลัมน์ "เข้าเงื่อนไข" ต่ำผิดปกติ แปลว่าฝั่งการเงินยังไม่ได้ทำรายการนั้น</p>
        </div>
      </div>
      <div class="pad">
        <table class="plain">
          <thead><tr><th>กองทุน</th><th>เงื่อนไข</th><th class="n">visit / admission ทั้งหมด</th><th class="n">เข้าเงื่อนไข</th><th class="n">คิดเป็น</th></tr></thead>
          <tbody>
          <?php foreach ($funds as $f):
            $v  = $calc[$f['code']] ?? ['cases' => 0, 'cases_all' => 0];
            $fk = explode('_', $f['code'])[0];
            $p  = $v['cases_all'] > 0 ? $v['cases'] * 100 / $v['cases_all'] : 0; ?>
            <tr>
              <td><?= htmlspecialchars($f['name']) ?></td>
              <td><?= hx_rule_label($fk) ?></td>
              <td class="n muted"><?= number_format($v['cases_all']) ?></td>
              <td class="n"><b><?= number_format($v['cases']) ?></b></td>
              <td class="n <?= $p < 20 ? 'd-down' : '' ?>"><?= $v['cases_all'] ? number_format($p, 1) . '%' : '-' ?></td>
            </tr>
          <?php endforeach; ?>
          </tbody>
        </table>
      </div>
    </section>

    <?php foreach (['OPD', 'IPD'] as $sec): if (!$leftover[$sec]) continue; ?>
      <section class="card">
        <div class="card-head">
          <div>
            <h2>สิทธิที่ยังไม่ถูกนับ &mdash; <?= $sec ?></h2>
            <p class="head-sub">ยังไม่ได้ตั้ง <code>pttype.<?= $sec === 'OPD' ? 'sent_opd' : 'sent_ipd' ?></code> ใน HOSxP
              หรือรหัสช่องทางยังไม่ได้จับคู่กับกองทุน &mdash; ยอดพวกนี้ <b>ไม่ถูกนับ</b></p>
          </div>
          <span class="muted"><?= count($leftover[$sec]) ?> สิทธิ</span>
        </div>
        <div class="pad">
          <table class="plain">
            <thead><tr><th>รหัส</th><th>ชื่อสิทธิ</th><th>sent_<?= strtolower($sec) ?></th><th class="n">เคส</th><th class="n">ยอดเงิน</th></tr></thead>
            <tbody>
            <?php foreach (array_slice($leftover[$sec], 0, 40) as $l): ?>
              <tr>
                <td class="mono"><?= $l['pttype'] === '' ? '(ไม่ระบุสิทธิ)' : htmlspecialchars($l['pttype']) ?></td>
                <td><?= htmlspecialchars($l['name']) ?></td>
                <td class="mono"><?= $l['sent'] === ''
                      ? '<span class="muted">- ยังไม่ตั้ง -</span>'
                      : htmlspecialchars($l['sent']) . ' <span class="muted">(ยังไม่จับคู่กองทุน)</span>' ?></td>
                <td class="n"><?= $fmt($l['cases'], 0) ?></td>
                <td class="n"><?= $fmt($l['amount']) ?></td>
              </tr>
            <?php endforeach; ?>
            </tbody>
          </table>
          <?php if (count($leftover[$sec]) > 40): ?>
            <p class="muted">แสดง 40 อันดับแรกจากทั้งหมด <?= count($leftover[$sec]) ?> สิทธิ (เรียงตามยอดเงิน)</p>
          <?php endif; ?>
        </div>
      </section>
    <?php endforeach; ?>

  <?php endif; ?>
</main>
</body>
</html>
