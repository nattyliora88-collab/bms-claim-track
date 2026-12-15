<?php
/**
 * pending.php - แจกแจง "ยอดค้างชำระ (ไม่ได้ออกใบเสร็จ)" ว่าเป็นค่าอะไรบ้าง
 *
 * เงื่อนไขเดียวกับการ์ดหน้าแรกเป๊ะ ๆ (hx_pending_detail ใช้ WHERE ชุดเดียวกับ hx_payment)
 * ยอดรวมท้ายตารางจึงต้องตรงกับตัวเลขบนการ์ดเสมอ
 */
require_once __DIR__ . '/lib/auth.php';
auth_require();
require_once __DIR__ . '/lib/db.php';
require_once __DIR__ . '/lib/hosxp.php';

$pdo     = ct_db();
$section = strtoupper($_GET['section'] ?? 'OPD') === 'IPD' ? 'IPD' : 'OPD';
$income  = trim((string)($_GET['income'] ?? ''));
$ymd     = '/^\d{4}-\d{2}-\d{2}$/';
$from    = trim((string)($_GET['from'] ?? ''));
$to      = trim((string)($_GET['to']   ?? ''));

// ไม่ได้ส่งช่วงวันที่มา -> ใช้เดือนที่ครอบวันนี้
if (!preg_match($ymd, $from) || !preg_match($ymd, $to) || $from > $to) {
    require_once __DIR__ . '/lib/compute.php';
    $m    = ct_month_for($pdo, date('Y-m-d'));
    $from = $m['date_from'] ?? date('Y-m-01');
    $to   = $m['date_to']   ?? date('Y-m-d');
}

$err = '';
$byIncome = [];
$visits   = [];
try {
    $byIncome = hx_pending_detail($section, $from, $to, 'income');
    $visits   = hx_pending_detail($section, $from, $to, 'visit', $income, 300);
} catch (Throwable $e) {
    $err = $e->getMessage();
}

$total = 0.0; $totalCases = 0; $totalItems = 0;
foreach ($byIncome as $r) { $total += $r['amount']; $totalItems += $r['items']; }
// เคสไม่ซ้ำรวม นับจากรายเคส (ตัดที่ 300 แถว ยอดรวมจึงใช้ของ byIncome)
$cutoff  = count($visits) >= 300;
$hospital = ct_setting('hospital_name');
$other    = $section === 'OPD' ? 'IPD' : 'OPD';
$incName  = '';
foreach ($byIncome as $r) if ($r['income'] === $income) $incName = $r['name'];
$qs = function (array $ex = []) use ($section, $from, $to, $income) {
    $p = ['section' => $section, 'from' => $from, 'to' => $to, 'income' => $income];
    foreach ($ex as $k => $v) $p[$k] = $v;
    if ($p['income'] === '') unset($p['income']);
    return 'pending.php?' . http_build_query($p);
};
?>
<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ยอดค้างชำระ <?= $section ?> - แจกแจงตามหมวดค่ารักษา</title>
<link rel="stylesheet" href="<?= ct_asset('assets/style.css') ?>">
</head>
<body>

<header class="topbar">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>ยอดค้างชำระ <?= $section ?><?= $hospital !== '' ? ' &middot; ' . htmlspecialchars($hospital) : '' ?></h1>
        <p class="sub">เคสที่ยังไม่ได้ออกใบเสร็จ <?= htmlspecialchars($from) ?> ถึง <?= htmlspecialchars($to) ?></p>
      </div>
    </div>
    <div class="topbar-act">
      <a class="btn ghost" href="index.php">กลับหน้าหลัก</a>
      <a class="btn ghost" href="<?= $qs(['section' => $other, 'income' => '']) ?>">ดูฝั่ง <?= $other ?></a>
      <button type="button" class="btn ghost" onclick="window.print()">พิมพ์ / PDF</button>
      <span class="who"><?= htmlspecialchars(auth_display_name()) ?></span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<main class="wrap">
  <?php if ($err): ?><p class="err-box"><?= htmlspecialchars($err) ?></p><?php endif; ?>

  <section class="card">
    <div class="card-head">
      <div>
        <h2>ค้างชำระเป็นค่าอะไรบ้าง</h2>
        <p class="head-sub">
          <?= $section === 'OPD'
              ? 'รายการที่คนไข้ต้องจ่ายเอง (paidst = 01) ของ visit ที่ยังไม่มีใบเสร็จสถานะ OK'
              : 'รายการที่คนไข้ต้องจ่ายเอง (paidst = 01) ของ admission ที่จำหน่ายในช่วงนี้และยังไม่มีใบเสร็จ' ?>
        </p>
      </div>
      <span class="tag s-cc"><?= number_format($total, 2) ?> บาท</span>
    </div>
    <div class="pad">
      <?php if (!$byIncome): ?>
        <p class="muted">ไม่มีรายการค้างชำระในช่วงนี้</p>
      <?php else: ?>
      <table class="plain">
        <thead><tr>
          <th>หมวดค่ารักษา</th>
          <th class="n"><?= $section === 'OPD' ? 'visit' : 'admission' ?></th>
          <th class="n">รายการ</th>
          <th class="n">ยอดเงิน</th>
          <th class="n">สัดส่วน</th>
          <th></th>
        </tr></thead>
        <tbody>
        <?php foreach ($byIncome as $r):
          $pc = $total > 0 ? round($r['amount'] * 100 / $total, 1) : 0; ?>
          <tr<?= $r['income'] === $income && $income !== '' ? ' class="hl"' : '' ?>>
            <td><b><?= htmlspecialchars($r['income']) ?></b> <?= htmlspecialchars($r['name']) ?></td>
            <td class="n"><?= number_format($r['cases']) ?></td>
            <td class="n"><?= number_format($r['items']) ?></td>
            <td class="n"><?= number_format($r['amount'], 2) ?></td>
            <td class="n"><?= $pc ?>%</td>
            <td class="n">
              <?php if ($r['income'] === $income && $income !== ''): ?>
                <a class="btn mini plain" href="<?= $qs(['income' => '']) ?>">เลิกกรอง</a>
              <?php else: ?>
                <a class="btn mini plain" href="<?= $qs(['income' => $r['income']]) ?>">ดูรายเคส</a>
              <?php endif; ?>
            </td>
          </tr>
        <?php endforeach; ?>
        </tbody>
        <tfoot><tr class="total">
          <td>รวม</td><td></td>
          <td class="n"><?= number_format($totalItems) ?></td>
          <td class="n"><?= number_format($total, 2) ?></td>
          <td class="n">100%</td><td></td>
        </tr></tfoot>
      </table>
      <p class="muted">ตัวเลขรวมตรงกับการ์ด "ยอดค้างชำระ <?= $section ?>" บนหน้าหลัก
        เพราะใช้เงื่อนไขชุดเดียวกัน</p>
      <?php endif; ?>
    </div>
  </section>

  <?php if ($visits): ?>
  <section class="card">
    <div class="card-head">
      <div>
        <h2>รายเคส<?= $income !== '' ? ' &mdash; เฉพาะหมวด ' . htmlspecialchars($income . ' ' . $incName) : '' ?></h2>
        <p class="head-sub">เรียงจากยอดมากไปน้อย<?= $cutoff ? ' &middot; แสดง 300 เคสแรก' : '' ?></p>
      </div>
    </div>
    <div class="pad">
      <table class="plain">
        <thead><tr>
          <th><?= $section === 'OPD' ? 'VN' : 'AN' ?></th>
          <th>HN</th>
          <th>วันที่</th>
          <th class="n">รายการ</th>
          <th class="n">ยอดค้าง</th>
        </tr></thead>
        <tbody>
        <?php foreach ($visits as $v): ?>
          <tr>
            <td class="mono"><?= htmlspecialchars($v['ref']) ?></td>
            <td class="mono"><?= htmlspecialchars($v['hn']) ?></td>
            <td><?= htmlspecialchars((string)$v['vstdate']) ?></td>
            <td class="n"><?= number_format($v['items']) ?></td>
            <td class="n"><?= number_format($v['amount'], 2) ?></td>
          </tr>
        <?php endforeach; ?>
        </tbody>
      </table>
      <?php if ($cutoff): ?>
        <p class="muted">มีมากกว่า 300 เคส &mdash; ตัดให้เหลือ 300 เคสที่ยอดสูงสุด
          ถ้าต้องการครบทุกเคส กดดูทีละหมวดจะได้ครบกว่า</p>
      <?php endif; ?>
    </div>
  </section>
  <?php endif; ?>
</main>
</body>
</html>
