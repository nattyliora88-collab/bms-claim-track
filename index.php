<?php
/**
 * โหมดดึงสดตามช่วงวันที่ยิง HOSxP จริง ใช้เวลา 60-140 วินาทีต่อเดือน
 * php.ini บางเครื่องตั้ง max_execution_time = 60 -> หน้าขาวกลางคัน ไม่บอกอะไรเลย
 * (29 ก.ย. 2569 เจอตอนทดสอบบน XAMPP - php.ini ของชุดพกพาตั้ง 0 ไว้อยู่แล้ว)
 * โหมดรายเดือน/รวมเดือนอ่าน SQLite อย่างเดียว บรรทัดนี้ไม่มีผลอะไรกับมัน
 */
@set_time_limit(0);

require_once __DIR__ . '/lib/auth.php';
auth_require();
require_once __DIR__ . '/lib/db.php';
require_once __DIR__ . '/lib/grid.php';

$pdo    = ct_db();
$months = $pdo->query("SELECT * FROM months ORDER BY sort_key")->fetchAll();

$code = isset($_GET['m']) ? $_GET['m'] : '';
$cur  = null;
foreach ($months as $m) if ($m['code'] === $code) $cur = $m;
// ไม่ได้ระบุเดือนมา -> เปิดที่เดือนล่าสุดที่ "เริ่มแล้ว" ไม่ใช่เดือนอนาคตที่ยังว่าง
if (!$cur) {
    $today = date('Y-m-d');
    foreach ($months as $m) if ($m['date_from'] === '' || $m['date_from'] <= $today) $cur = $m;
    if (!$cur) $cur = reset($months);
}
$isFuture = ($cur['date_from'] !== '' && $cur['date_from'] > date('Y-m-d'));

/**
 * ---------- โหมดรวมหลายเดือน: ?mf=2569-08&mt=2569-09 ----------
 * อ่านจากค่าที่ sync ไว้แล้วบวกกัน ขึ้นทันที ไม่ยิง HOSxP
 * (โหมดช่วงวันที่ข้างล่างดึงสด ซึ่ง 2 เดือนใช้ 137 วินาที - ดูเหตุผลเต็มที่ ct_months_rows)
 */
$gMf  = trim($_GET['mf'] ?? '');
$gMt  = trim($_GET['mt'] ?? '');
$mspan = null;
if ($gMf !== '' && $gMt !== '') {
    if ($gMf > $gMt) { $tmp = $gMf; $gMf = $gMt; $gMt = $tmp; }
    $pick = [];
    foreach ($months as $m) if ($m['code'] >= $gMf && $m['code'] <= $gMt) $pick[] = $m;
    if (count($pick) > 1) $mspan = $pick;   // เดือนเดียว = ใช้แท็บปกติอยู่แล้ว ไม่ต้องเข้าโหมดนี้
}

// ---------- โหมดแสดงข้อมูลตามช่วงวันที่: ดึงจาก HOSxP ตรง ๆ ไม่แตะข้อมูลที่บันทึกไว้ ----------
$ymd    = '/^\d{4}-\d{2}-\d{2}$/';
$gFrom  = trim($_GET['from'] ?? '');
$gTo    = trim($_GET['to']   ?? '');

/**
 * ช่วงวันที่ที่ใส่มา "พอดีกับเดือนเต็ม ๆ" ไหม (เช่น 8 ส.ค. ถึง 30 ก.ย. = ส.ค. + ก.ย. พอดี)
 * ถ้าพอดี ใช้ค่าที่ sync ไว้บวกกันแทน ได้ผลเท่ากันแต่ขึ้นทันที
 *
 * ทำไมต้องมี: ตอนแรกไปเพิ่มช่อง "รวมหลายเดือน" แยกอีกช่อง แต่คนใช้ก็ยังกรอกช่องวันที่
 * ตามความเคยชิน แล้วก็รอ 137 วินาทีเหมือนเดิม - แก้ที่ช่องเดิมให้ฉลาดขึ้นตรงกว่า
 * (28 ก.ย. 2569 mazza บอก "ยังนานอยู่นะครับ")
 */
if (!$mspan && preg_match($ymd, $gFrom) && preg_match($ymd, $gTo) && $gFrom <= $gTo) {
    $fit = [];
    foreach ($months as $m) {
        if ($m['date_from'] === '' || $m['date_to'] === '') continue;
        if ($m['date_from'] >= $gFrom && $m['date_to'] <= $gTo) $fit[] = $m;
    }
    // ต้องคลุมตั้งแต่วันแรกถึงวันสุดท้ายพอดี และเดือนต้องต่อกันไม่มีรู
    if (count($fit) > 1
        && $fit[0]['date_from'] === $gFrom
        && $fit[count($fit)-1]['date_to'] === $gTo) {
        $gap = false;
        for ($i = 1; $i < count($fit); $i++) {
            if (date('Y-m-d', strtotime($fit[$i-1]['date_to'] . ' +1 day')) !== $fit[$i]['date_from']) { $gap = true; break; }
        }
        if (!$gap) {
            $mspan = $fit;
            $gMf   = $fit[0]['code'];
            $gMt   = $fit[count($fit)-1]['code'];
        }
    }
}

$live   = !$mspan                                   // อยู่โหมดรวมเดือน ไม่ต้องดึงสด
          && (preg_match($ymd, $gFrom) && preg_match($ymd, $gTo) && $gFrom <= $gTo)
          && ($gFrom !== $cur['date_from'] || $gTo !== $cur['date_to']);
$liveErr = '';

if ($live) {
    require_once __DIR__ . '/lib/compute.php';
    $lFrom = $gFrom; $lTo = $gTo;
    $clampLive = false;
    $s0 = ct_data_start();
    if ($s0 !== '' && $lFrom < $s0) { $lFrom = $s0; $clampLive = true; }
    try {
        $res  = ct_compute($pdo, $lFrom, $lTo);
        $rows = ct_rows_from_compute($pdo, $res);
        $sm   = ['cash_received'     => $res['pay']['received'],
                 'cash_pending'      => $res['pay']['pending'],
                 'cash_pending_opd'  => $res['pay']['pending_opd'],
                 'cash_pending_ipd'  => $res['pay']['pending_ipd'],
                 'total_revenue' => 0, 'updated_at' => null];
        $tookLive = $res['took'];
    } catch (Throwable $e) {
        $liveErr = $e->getMessage();
        $live    = false;
    }
}

if (!$live && $mspan) {
    $ids  = array_column($mspan, 'id');
    $rows = ct_months_rows($pdo, $ids);
    $sm   = ct_months_summary($pdo, $ids);
} elseif (!$live) {
    $rows = ct_month_rows($pdo, $cur['id']);
    $st = $pdo->prepare("SELECT * FROM month_summary WHERE month_id = ?");
    $st->execute([$cur['id']]);
    $sm = $st->fetch();
    if (!$sm) $sm = ['cash_received' => 0, 'cash_pending' => 0, 'total_revenue' => 0, 'updated_at' => null];
}

$sumOPD  = ct_sum_rows($rows, 'OPD');
$sumIPD  = ct_sum_rows($rows, 'IPD');
$sumAll  = ct_sum_rows($rows);

$COLS   = ct_columns();
$GROUPS = ct_groups();

/**
 * ซ่อนคอลัมน์ที่ไม่มีข้อมูลเลยทั้งตาราง
 *
 * ตารางมี 15 คอลัมน์ ทุกช่อง nowrap + ตัวเลขเงิน 14 หลัก รวมแล้วกว้างเกินจอ
 * คอลัมน์ท้ายสุดเลยโดนตัดหายไป ต้องลากแถบเลื่อนตามหา (28 ก.ย. 2569 mazza แจ้ง)
 * ยอดอุทธรณ์กับไม่ประสงค์เบิกเป็นช่องคีย์มือ ปกติว่างทั้งเดือน ตัดออกได้ที่ 2 คอลัมน์
 *
 * ซ่อนเฉพาะ 2 ตัวนี้ ไม่ทำกับคอลัมน์อื่น เพราะ "ผ่าน 0" ของเดือนที่ยังไม่มีใครตอบกลับ
 * เป็นข้อมูลที่ต้องเห็น ไม่ใช่ช่องที่ไม่ได้ใช้
 */
$optional = ['amount_appeal', 'amount_nowish'];
// ?full=1 = โชว์ทุกคอลัมน์ ต้องมีไว้ ไม่งั้นจะคีย์ยอดอุทธรณ์ครั้งแรกไม่ได้เลย
// (ช่องจะโผล่ก็ต่อเมื่อมีค่าแล้ว แต่จะมีค่าได้ก็ต้องคีย์ก่อน)
$showAll = isset($_GET['full']) && $_GET['full'] !== '0';
$hidden  = [];
if (!$showAll) {
    foreach ($optional as $k) if (abs((float)($sumAll[$k] ?? 0)) < 0.005) $hidden[] = $k;
    if ($hidden) $COLS = array_values(array_filter($COLS, function ($c) use ($hidden) {
        return !in_array($c[0], $hidden, true);
    }));
}

// เดือนที่จบก่อนวันเริ่มใช้ HOSxP = ข้อมูลระบบเดิม ดึงอัตโนมัติไม่ได้ ต้องคีย์มือ
$START    = ct_data_start();
$isLegacy = ($START !== '' && $cur['date_to'] !== '' && $cur['date_to'] < $START);
$hospital = ct_setting('hospital_name');

$pct = function ($part, $whole) {
    $whole = (float)$whole;
    return $whole > 0 ? round($part * 100 / $whole, 1) : 0;
};
?>
<?php
// ป้ายช่วงเวลาบนหัวเรื่อง - โหมดรวมเดือนใช้ "เดือนแรก - เดือนสุดท้าย"
$periodTxt = $mspan ? $mspan[0]['period'] . ' - ' . $mspan[count($mspan)-1]['period'] : $cur['period'];
$labelTxt  = $mspan ? $mspan[0]['label']  . ' - ' . $mspan[count($mspan)-1]['label']  : $cur['label'];
?>
<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ติดตามการส่งเบิกตามกองทุน - <?= htmlspecialchars($labelTxt) ?></title>
<link rel="stylesheet" href="<?= ct_asset('assets/style.css') ?>">
</head>
<body>

<header class="topbar">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>ติดตามการส่งเบิกตามกองทุน<?= $hospital !== '' ? ' &middot; ' . htmlspecialchars($hospital) : '' ?></h1>
        <p class="sub">สรุปการส่งเบิกประจำเดือน <?= htmlspecialchars($periodTxt) ?>
          <span class="verbadge" title="เวอร์ชันของโค้ดบนเครื่องนี้ - ใช้เช็คว่าอัปเดตแล้วหรือยัง"><?= CT_VERSION ?></span></p>
      </div>
    </div>
    <?php
      /**
       * ***ซ่อนปุ่มที่ไม่ได้ใช้บนแถบหัว*** (mazza 7 พ.ย. 2569 "เอาซ่อนไปเลยครับไม่ได้ใช้")
       *   แก้ไขข้อมูล · นำเข้าไฟล์ส่งเบิก · ใบแจ้งยอด สกส. · ผลตอบกลับ REP
       * ซ่อนอย่างเดียว ไม่ได้ลบ ตัวหน้าเองยังเปิดตรง ๆ ด้วย URL ได้อยู่
       * (import.php ยังเข้าได้จากหน้า sync.php · rep.php ยังเข้าได้จากหน้าติด C)
       * เปลี่ยนเป็น true เมื่อไหร่ ปุ่มกลับมาครบทันที
       */
      $showExtraNav = false;
    ?>
    <div class="topbar-act">
      <?php if (!$isLegacy): ?>
        <a class="btn ghost" href="sync.php?m=<?= urlencode($cur['code']) ?>">ดึงจาก HOSxP</a>
      <?php endif; ?>
      <?php if ($showExtraNav && !$mspan): /* โหมดรวมเดือน แก้ไม่ได้ - ถ้าบันทึกจะเอายอดรวมไปทับเดือนเดียว */ ?>
        <button type="button" class="btn ghost" id="btnEdit">แก้ไขข้อมูล</button>
      <?php endif; ?>
      <button type="button" class="btn solid hide" id="btnSave">บันทึก</button>
      <button type="button" class="btn ghost hide" id="btnCancel">ยกเลิก</button>
      <button type="button" class="btn ghost" onclick="window.print()">พิมพ์ / PDF</button>
      <?php if ($showExtraNav): ?><a class="btn ghost" href="import.php">นำเข้าไฟล์ส่งเบิก</a><?php endif; ?>
      <a class="btn ghost" href="present.php">สรุปภาพรวมทุกกองทุน</a>
      <a class="btn ghost" href="compare.php">เทียบรายเดือน</a>
      <?php if ($showExtraNav): ?>
        <a class="btn ghost" href="stm.php">ใบแจ้งยอด สกส.</a>
        <a class="btn ghost" href="rep.php">ผลตอบกลับ REP</a>
      <?php endif; ?>
      <a class="btn ghost" href="cdetail.php">ติด C และสาเหตุ</a>
      <?php if (ct_is_admin()): ?><a class="btn ghost" href="setup.php">ตั้งค่า</a><?php endif; ?>
      <span class="who"><?= htmlspecialchars(auth_display_name()) ?></span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<nav class="wrap tabs">
  <?php foreach ($months as $m):
    $on  = $m['code'] === $cur['code'];
    $old = ($START !== '' && $m['date_to'] !== '' && $m['date_to'] < $START); ?>
    <a class="tab <?= $on && !$live && !$mspan ? 'on' : '' ?> <?= $old ? 'legacy' : '' ?>" href="?m=<?= urlencode($m['code']) ?>"
       <?= $old ? 'title="ข้อมูลระบบเดิม - คีย์มือ"' : '' ?>><?= htmlspecialchars($m['label']) ?></a>
  <?php endforeach; ?>

  <form class="range" method="get">
    <label>รวมหลายเดือน</label>
    <select name="mf">
      <?php foreach ($months as $m): ?>
        <option value="<?= htmlspecialchars($m['code']) ?>"<?= $mspan && $m['code'] === $gMf ? ' selected' : '' ?>><?= htmlspecialchars($m['label']) ?></option>
      <?php endforeach; ?>
    </select>
    <span>ถึง</span>
    <select name="mt">
      <?php foreach ($months as $m): ?>
        <option value="<?= htmlspecialchars($m['code']) ?>"<?= $mspan && $m['code'] === $gMt ? ' selected' : '' ?>><?= htmlspecialchars($m['label']) ?></option>
      <?php endforeach; ?>
    </select>
    <button class="btn mini" type="submit">รวมให้ดู</button>
    <?php if ($mspan): ?><a class="btn mini plain" href="?m=<?= urlencode($cur['code']) ?>">กลับรายเดือน</a><?php endif; ?>
  </form>

  <form class="range" method="get">
    <input type="hidden" name="m" value="<?= htmlspecialchars($cur['code']) ?>">
    <label>ช่วงวันที่เอง</label>
    <input type="date" name="from" value="<?= htmlspecialchars($live ? $gFrom : $cur['date_from']) ?>">
    <span>ถึง</span>
    <input type="date" name="to" value="<?= htmlspecialchars($live ? $gTo : $cur['date_to']) ?>">
    <button class="btn mini" type="submit" title="ถ้าช่วงวันที่ตรงกับเดือนเต็ม ๆ จะขึ้นทันที ถ้าไม่ตรงต้องดึงสดจาก HOSxP ราว 1-2 นาทีต่อเดือน">แสดงข้อมูล</button>
    <?php if ($live): ?><a class="btn mini plain" href="?m=<?= urlencode($cur['code']) ?>">กลับที่บันทึกไว้</a><?php endif; ?>
  </form>
</nav>

<main class="wrap">
  <?php if (isset($_GET['synced'])): ?>
    <p class="flash">ดึงข้อมูลจาก HOSxP แล้ว <?= (int)$_GET['synced'] ?> กองทุน (จำนวนเคสทั้งหมด + ยอดเงินทั้งหมดใน HOSxP)</p>
  <?php endif; ?>
  <?php if ($liveErr): ?>
    <p class="legacy-note">ดึงสดไม่สำเร็จ: <?= htmlspecialchars($liveErr) ?> &mdash; แสดงข้อมูลที่บันทึกไว้แทน</p>
  <?php endif; ?>
  <?php if ($live): ?>
    <p class="live-note"><b>แสดงข้อมูลตามช่วงวันที่</b> <?= htmlspecialchars($lFrom) ?> ถึง <?= htmlspecialchars($lTo) ?>
      &mdash; ดึงจาก HOSxP ตรง ๆ (<?= number_format($tookLive, 1) ?> วินาที) <b>ยังไม่ได้บันทึก</b>
      ช่องที่คีย์มือไว้จะไม่ขึ้นในโหมดนี้
      <?php if ($clampLive): ?><br>ตัดช่วงให้เริ่มที่ <?= ct_data_start() ?> (วันเริ่มใช้ HOSxP XE)<?php endif; ?>
    </p>
  <?php endif; ?>
  <?php if ($isLegacy && !$live): ?>
    <p class="legacy-note">เดือนนี้เป็นข้อมูล<b>ระบบเดิม</b> (ก่อนขึ้น HOSxP XE วันที่ <?= htmlspecialchars($START) ?>) ดึงอัตโนมัติไม่ได้ ตัวเลขมาจากการคีย์มือ</p>
  <?php elseif ($isFuture): ?>
    <p class="legacy-note">เดือนนี้<b>ยังไม่ถึง</b> (เริ่ม <?= htmlspecialchars($cur['date_from']) ?>) เตรียมช่องไว้ล่วงหน้า ยังไม่มีข้อมูล</p>
  <?php elseif ($mspan): ?>
    <p class="live-note"><b>รวม <?= count($mspan) ?> เดือน</b>
      <?= htmlspecialchars($mspan[0]['label']) ?> ถึง <?= htmlspecialchars($mspan[count($mspan)-1]['label']) ?>
      &mdash; บวกจากค่าที่ดึงไว้ล่าสุดของแต่ละเดือน ไม่ได้ยิง HOSxP ใหม่ จึงขึ้นทันที
      <b>แก้ไขตัวเลขในโหมดนี้ไม่ได้</b> ถ้าจะแก้ให้กลับไปที่แท็บรายเดือน</p>
  <?php elseif ($sumAll['cases_total'] == 0 && $sumAll['amount_hosxp'] == 0): ?>
    <p class="legacy-note">เดือนนี้ยังไม่มีข้อมูล &mdash; กด <b>"ดึงจาก HOSxP"</b> ด้านบนเพื่อดึงจำนวนเคสและยอดเงิน</p>
  <?php endif; ?>

  <?= ct_fund_grid($rows, $live ? ($lFrom . ' ถึง ' . $lTo) : (string)$cur['label'], 'native') ?>

  <!-- ===== ตัวเลขหลัก 4 ตัว ===== -->
  <?php
  // ทุกใบคิด % จาก "ยอดรวมใน HOSxP" ฐานเดียวกันหมด เทียบกันได้ตรง ๆ (หลักเดียวกับกราฟ)
  $sentPct = $pct($sumAll['amount_sent'], $sumAll['amount_hosxp']);
  $waitPct = $pct($sumAll['amount_wait'], $sumAll['amount_hosxp']);
  $passPct = $pct($sumAll['amount_pass'], $sumAll['amount_hosxp']);
  $ccPct   = $pct($sumAll['amount_c'],    $sumAll['amount_hosxp']);
  $chkPct  = $pct($sumAll['amount_check'], $sumAll['amount_hosxp']);
  // ผ่าน/ไม่ผ่าน/รอตรวจสอบ คิดเป็นสัดส่วนของยอดที่ส่งไปด้วย - บอกคุณภาพการส่ง
  $passOfSent = $pct($sumAll['amount_pass'],  $sumAll['amount_sent']);
  $ccOfSent   = $pct($sumAll['amount_c'],     $sumAll['amount_sent']);
  $chkOfSent  = $pct($sumAll['amount_check'], $sumAll['amount_sent']);
  ?>
  <section class="card headline">
    <div class="hl hero">
      <span class="hl-label">ยอดรวมใน HOSxP</span>
      <span class="hl-val"><?= ct_million($sumAll['amount_hosxp']) ?> <em>ล้านบาท</em></span>
      <span class="hl-sub"><?= number_format($sumAll['cases_total']) ?> เคส &middot; <?= number_format($sumAll['amount_hosxp'], 2) ?> บาท</span>
    </div>
    <div class="hl">
      <span class="hl-label">ส่งเบิกแล้ว</span>
      <span class="hl-val"><?= ct_million($sumAll['amount_sent']) ?> <em>ล้าน</em> <b class="tag s-sent"><?= $sentPct ?>%</b></span>
      <span class="hl-sub"><?= number_format($sumAll['cases_sent']) ?> เคส</span>
    </div>
    <div class="hl">
      <span class="hl-label">รอส่ง</span>
      <span class="hl-val"><?= ct_million($sumAll['amount_wait']) ?> <em>ล้าน</em> <b class="tag s-wait"><?= $waitPct ?>%</b></span>
      <span class="hl-sub"><?= number_format($sumAll['cases_wait']) ?> เคส</span>
    </div>
    <div class="hl">
      <span class="hl-label">ผ่าน (A)</span>
      <span class="hl-val"><?= ct_million($sumAll['amount_pass']) ?> <em>ล้าน</em> <b class="tag s-pass"><?= $passPct ?>%</b></span>
      <span class="hl-sub"><?= number_format($sumAll['cases_pass']) ?> เคส &middot; <?= $passOfSent ?>% ของที่ส่ง</span>
    </div>
    <div class="hl">
      <span class="hl-label">ไม่ผ่าน (ติด C)</span>
      <span class="hl-val"><?= ct_million($sumAll['amount_c']) ?> <em>ล้าน</em> <b class="tag s-cc"><?= $ccPct ?>%</b></span>
      <span class="hl-sub"><?= number_format($sumAll['cases_c']) ?> เคส &middot; <?= $ccOfSent ?>% ของที่ส่ง</span>
    </div>
    <div class="hl">
      <span class="hl-label">ส่งแล้วรอตรวจสอบ</span>
      <span class="hl-val"><?= ct_million($sumAll['amount_check']) ?> <em>ล้าน</em> <b class="tag s-check"><?= $chkPct ?>%</b></span>
      <span class="hl-sub"><?= number_format($sumAll['cases_check']) ?> เคส &middot; <?= $chkOfSent ?>% ของที่ส่ง</span>
    </div>
  </section>

  <!-- ===== กราฟ : แผงเล็กแยกตามสถานะ (แผงละสีเดียว ไม่ต้องจำ legend) ===== -->
  <?php
  // แสดงทุกกองทุนที่มีข้อมูล ถึงจะมีแค่ "เคสทั้งหมด" ก็เอามาแสดง (mazza สั่ง)
  $shown = array_values(array_filter($rows, function ($r) {
      return $r['cases_total'] > 0 || $r['amount_hosxp'] > 0;
  }));
  // เรียงให้ OPD/IPD ของกองทุนเดียวกันอยู่ติดกัน (UC OPD, UC IPD, ข้าราชการ OPD, ข้าราชการ IPD, ...)
  // จะได้เทียบในกองทุนเดียวกันได้ในตาเดียว ไม่ต้องกวาดข้ามกราฟ
  usort($shown, function ($a, $b) {
      $c = $a['fund']['sort_no'] <=> $b['fund']['sort_no'];
      if ($c !== 0) return $c;
      return ($a['fund']['section'] === 'OPD' ? 0 : 1) <=> ($b['fund']['section'] === 'OPD' ? 0 : 1);
  });

  /**
   * 4 สถานะนี้แบ่งเคสทั้งหมดได้พอดี 100% -> ทุกแท่งคิดจากฐานเดียวกัน เทียบข้ามกองทุนได้ตรง ๆ
   * 6 สถานะที่ทีมหาดใหญ่ใช้จริง: เคสทั้งหมด / ส่งเบิก / ผ่าน / ไม่ผ่าน / ส่งแล้วรอตรวจสอบ / รอส่ง
   *   -> โชว์เป็นตัวเลขใต้ชื่อกองทุนแทน
   * ลำดับสี: เอาน้ำเงินคั่นระหว่างเขียวกับแดง เลี่ยงคู่ที่คนตาบอดสีแยกยาก (ตรวจด้วย validator แล้ว)
   */
  /**
   * ฐานคิด % ต่างกันตามความหมายของแต่ละสถานะ (mazza กำหนด 24 ส.ค.)
   *   ส่งเบิก / รอส่ง                    -> เทียบ "เคสทั้งหมด"  (รวมกันได้ 100)
   *   ผ่าน / ไม่ผ่าน / ส่งแล้วรอตรวจสอบ  -> เทียบ "ยอดส่งเบิก"  (รวมกันได้ 100)
   * 'd' = ช่องที่ใช้เป็นตัวหาร
   */
  $series = [
      ['t' => 'เคสทั้งหมด',        'c' => 'a', 'n' => 'cases_total',  'a' => 'amount_hosxp', 'd' => 'cases_total'],
      ['t' => 'ส่งเบิก',           'c' => 'v', 'n' => 'cases_sent',   'a' => 'amount_sent',  'd' => 'cases_total'],
      // ทุกแท่งคิด % จาก "เคสทั้งหมด" ฐานเดียวกันหมด (mazza สั่ง 27 ส.ค. 2569)
      // เดิม ผ่าน/ไม่ผ่าน/รอตรวจสอบ คิดจากยอดส่งเบิก ทำให้แท่งลูกสูงล้ำแท่งแม่
      // เช่น UC ส่งเบิกแค่ 3% แต่ผ่าน 85% (ของที่ส่ง) แท่งเขียวเลยพุ่งเกือบเต็มกราฟ
      ['t' => 'ผ่าน',              'c' => 'g', 'n' => 'cases_pass',   'a' => 'amount_pass',  'd' => 'cases_total'],
      ['t' => 'ไม่ผ่าน',           'c' => 'r', 'n' => 'cases_c',      'a' => 'amount_c',     'd' => 'cases_total'],
      ['t' => 'ส่งแล้วรอตรวจสอบ',  'c' => 'b', 'n' => 'cases_check',  'a' => 'amount_check', 'd' => 'cases_total'],
      ['t' => 'รอส่ง',             'c' => 'y', 'n' => 'cases_wait',   'a' => 'amount_wait',  'd' => 'cases_total'],
  ];
  ?>
  <section class="card chart">
    <div class="card-head">
      <div>
        <h2>สถานะการส่งเบิก รายกองทุน</h2>
        <p class="head-sub">เรียง OPD/IPD ของกองทุนเดียวกันไว้ติดกัน &middot; แท่งเทา "เคสทั้งหมด" เป็นเส้นอ้างอิง (100 ทุกกองทุน)<br>
          ทุกแท่งคิด % จาก<b>เคสทั้งหมด</b>ของกองทุนนั้น &mdash; เทียบกันได้ตรง ๆ ไม่มีแท่งไหนล้ำเกิน 100<br>
          <b>ส่งเบิก + รอส่ง = 100</b> &middot; <b>ผ่าน + ไม่ผ่าน + ส่งแล้วรอตรวจสอบ = ส่งเบิก</b></p>
      </div>
      <div class="legend">
        <?php foreach ($series as $s): ?>
          <span class="lg k-<?= $s['c'] ?>"><i></i><?= $s['t'] ?></span>
        <?php endforeach; ?>
      </div>
    </div>

    <?php if (!$shown): ?>
      <div class="pad"><p class="muted">ยังไม่มีกองทุนไหนมีข้อมูลในเดือนนี้</p></div>
    <?php else: ?>
      <div class="gchart">
        <div class="gy">
          <?php foreach ([100, 75, 50, 25, 0] as $t): ?><span><?= $t ?></span><?php endforeach; ?>
        </div>
        <div class="gcol">
          <div class="gplot">
            <?php foreach ([0, 1, 2, 3] as $i): ?><div class="gline" style="bottom:<?= $i * 25 ?>%"></div><?php endforeach; ?>
            <div class="ggroups">
              <?php foreach ($shown as $r): ?>
                <div class="ggroup">
                  <?php foreach ($series as $s):
                    $n   = (float)$r[$s['n']];
                    $den = (float)$r[$s['d']];
                    $v   = $den > 0 ? $n * 100 / $den : 0;
                    $bn  = $s['d'] === 'cases_sent' ? 'ของยอดส่งเบิก' : 'ของเคสทั้งหมด'; ?>
                    <div class="gbar k-<?= $s['c'] ?>" tabindex="0"
                         data-tip="<?= htmlspecialchars($r['fund']['name'], ENT_QUOTES) ?> &middot; <?= $s['t'] ?> <?= number_format($n) ?> เคส &middot; <?= number_format($r[$s['a']], 2) ?> บาท &middot; <?= number_format($v, 1) ?>% <?= $bn ?>">
                      <?php if ($v >= 4): ?><b><?= round($v) ?></b><?php endif; ?>
                      <i style="height:<?= max(0.6, min(100, $v)) ?>%"></i>
                    </div>
                  <?php endforeach; ?>
                </div>
              <?php endforeach; ?>
            </div>
          </div>
          <div class="gxaxis">
            <?php foreach ($shown as $r):
              $tot    = (float)$r['cases_total'];
              $sentPc = $tot > 0 ? $r['cases_sent'] * 100 / $tot : 0; ?>
              <div class="gname" title="<?= htmlspecialchars($r['fund']['name']) ?>">
                <?= htmlspecialchars($r['fund']['name']) ?>
                <span>ส่งเบิก <?= round($sentPc) ?>%</span>
              </div>
            <?php endforeach; ?>
          </div>
        </div>
      </div>
      <p class="chart-note">ตัวเลขบนแท่งเป็น % (แสดงเฉพาะแท่งที่ &ge; 4% ที่เหลือชี้ดูได้) &middot;
        แสดงเฉพาะกองทุนที่มีข้อมูล <?= count($shown) ?> จาก <?= count($rows) ?> กองทุน</p>
    <?php endif; ?>
  </section>


  <!-- ===== ตารางหลัก ===== -->
  <section class="card table-card">
    <div class="card-head">
      <h2>สรุปการส่งเบิกประจำเดือน <?= htmlspecialchars($periodTxt) ?></h2>
      <span class="muted" id="editHint"><?= $mspan
        ? 'ยอดรวมหลายเดือน แก้ไขไม่ได้ - ถ้าจะปรับตัวเลขให้กลับไปที่แท็บรายเดือน'
        : 'กด "แก้ไขข้อมูล" เพื่อปรับตัวเลข' ?>
        <?php if ($hidden): ?>
          &middot; ซ่อน <?= count($hidden) ?> คอลัมน์ที่ยังไม่มีข้อมูล
          <a href="<?= htmlspecialchars($_SERVER['REQUEST_URI'] . (strpos($_SERVER['REQUEST_URI'], '?') === false ? '?' : '&') . 'full=1') ?>">แสดงทุกคอลัมน์</a>
        <?php elseif ($showAll): ?>
          &middot; <a href="<?= htmlspecialchars(str_replace(['?full=1&', '&full=1', '?full=1'], ['?', '', ''], $_SERVER['REQUEST_URI'])) ?>">ซ่อนคอลัมน์ที่ว่าง</a>
        <?php endif; ?></span>
    </div>

    <div class="table-scroll">
      <table class="grid" id="grid" data-month="<?= htmlspecialchars($cur['code']) ?>">
        <thead>
          <tr class="gr">
            <th class="sticky c-name" rowspan="2">กองทุน</th>
            <?php
            $seen = [];
            foreach ($COLS as $c) {
                if (isset($seen[$c[3]])) continue;
                $seen[$c[3]] = true;
                $span = 0; foreach ($COLS as $x) if ($x[3] === $c[3]) $span++;
                $g = $GROUPS[$c[3]];
                echo '<th class="g s-' . $g['tone'] . '" colspan="' . $span . '">' . $g['label'] . '</th>';
            } ?>
          </tr>
          <tr class="ch">
            <?php
            // หัวคอลัมน์แนวนอน ใช้ "ชื่อสั้น" เพราะหัวกลุ่มด้านบนบอกบริบทแล้ว
            // ตัดได้ไม่เกิน 2 บรรทัด · เอาเมาส์ชี้เห็นชื่อเต็ม
            foreach ($COLS as $c) {
                $g = $GROUPS[$c[3]];
                echo '<th class="s-' . $g['tone'] . ' ' . ($c[2] === 'money' ? 'is-money' : 'is-int') . '"'
                   . ' title="' . htmlspecialchars($c[1], ENT_QUOTES) . '">'
                   . htmlspecialchars($c[4]) . '</th>';
            } ?>
          </tr>
        </thead>

        <?php
        $renderRow = function ($label, $vals, $fundId, $cls) use ($COLS) {
            echo '<tr class="' . $cls . '"' . ($fundId ? ' data-fund="' . $fundId . '"' : '') . '>';
            echo '<th class="sticky c-name">' . htmlspecialchars($label) . '</th>';
            foreach ($COLS as $c) {
                $v = isset($vals[$c[0]]) ? $vals[$c[0]] : 0;
                echo '<td class="num ' . ($c[2] === 'money' ? 'is-money' : 'is-int') . '"'
                   . ' data-key="' . $c[0] . '" data-type="' . $c[2] . '" data-v="' . (float)$v . '">'
                   . ct_num($v, $c[2]) . '</td>';
            }
            echo '</tr>';
        };

        foreach (['OPD' => $sumOPD, 'IPD' => $sumIPD] as $sec => $sum): ?>
          <tbody class="sec sec-<?= strtolower($sec) ?>">
            <tr class="sec-head"><th class="sticky c-name" colspan="<?= count($COLS) + 1 ?>"><span class="pill"><?= $sec ?></span></th></tr>
            <?php foreach ($rows as $r) {
                if ($r['fund']['section'] !== $sec) continue;
                $renderRow($r['fund']['name'], $r, $r['fund']['id'], 'data-row');
            }
            $renderRow('ยอดรวม ' . $sec, $sum, null, 'sum-row'); ?>
          </tbody>
        <?php endforeach; ?>

        <tfoot>
          <?php $renderRow('รวมทั้งหมด', $sumAll, null, 'grand-row'); ?>
        </tfoot>
      </table>
    </div>
  </section>

  <!-- ===== สรุปยอดชำระเงิน ===== -->
  <section class="cash-wrap">
    <article class="card cash">
      <div class="card-head"><h2>ยอดชำระเงิน</h2></div>
      <ul class="cash-list" id="cashList">
        <li>
          <span>ยอดรับชำระเงิน (เงินสด / เครดิต / QR)</span>
          <b class="num" data-sum="cash_received" data-v="<?= (float)$sm['cash_received'] ?>"><?= number_format($sm['cash_received'], 2) ?></b>
        </li>
        <?php
        // แยกค้างชำระเป็น OPD / IPD - กดเข้าไปดูได้ว่าเป็นค่าอะไรบ้าง
        // โหมดรวมเดือน: ยอดค้างชำระกดเข้าไปดูได้ทั้งช่วง ตั้งแต่ต้นเดือนแรกถึงท้ายเดือนสุดท้าย
        $pFrom = $live ? $lFrom : ($mspan ? $mspan[0]['date_from']              : $cur['date_from']);
        $pTo   = $live ? $lTo   : ($mspan ? $mspan[count($mspan)-1]['date_to']   : $cur['date_to']);
        $pOpd  = (float)($sm['cash_pending_opd'] ?? 0);
        $pIpd  = (float)($sm['cash_pending_ipd'] ?? 0);
        // ข้อมูลเก่าที่ยังไม่ได้ sync ใหม่จะมีแต่ยอดรวม -> โชว์บรรทัดเดียวไปก่อน
        $pSplit = ($pOpd + $pIpd) > 0;
        $pLink  = function ($sec) use ($pFrom, $pTo) {
            return 'pending.php?section=' . $sec . '&from=' . urlencode($pFrom) . '&to=' . urlencode($pTo);
        };
        ?>
        <?php if ($pSplit): ?>
          <li>
            <span>ยอดค้างชำระ OPD (ไม่ได้ออกใบเสร็จ)
              <a class="drill" href="<?= $pLink('OPD') ?>">ดูรายละเอียด</a></span>
            <b class="num warn" data-sum="cash_pending_opd" data-v="<?= $pOpd ?>"><?= number_format($pOpd, 2) ?></b>
          </li>
          <li>
            <span>ยอดค้างชำระ IPD (ไม่ได้ออกใบเสร็จ)
              <a class="drill" href="<?= $pLink('IPD') ?>">ดูรายละเอียด</a></span>
            <b class="num warn" data-sum="cash_pending_ipd" data-v="<?= $pIpd ?>"><?= number_format($pIpd, 2) ?></b>
          </li>
        <?php else: ?>
          <li>
            <span>ยอดค้างชำระ (ไม่ได้ออกใบเสร็จ)
              <a class="drill" href="<?= $pLink('OPD') ?>">ดูรายละเอียด</a></span>
            <b class="num warn" data-sum="cash_pending" data-v="<?= (float)$sm['cash_pending'] ?>"><?= number_format($sm['cash_pending'], 2) ?></b>
          </li>
        <?php endif; ?>
        <li class="total">
          <span>รวมยอดชำระเงิน</span>
          <b class="num"><?= number_format($sm['cash_received'] + $sm['cash_pending'], 2) ?></b>
        </li>
      </ul>
    </article>

    <article class="card revenue">
      <div class="card-head"><h2>ยอดรวมรายได้จากการบริการ</h2></div>
      <div class="rev-val num" data-sum="total_revenue" data-v="<?= (float)$sm['total_revenue'] ?>"><?= number_format($sm['total_revenue'], 2) ?></div>
      <div class="rev-sub">ประจำเดือน <?= htmlspecialchars($periodTxt) ?></div>
      <div class="rev-note">
        <span>ยอดใน HOSxP</span><b><?= number_format($sumAll['amount_hosxp'], 2) ?></b>
      </div>
    </article>
  </section>

  <?php
  // บอกความสดของข้อมูล - คนที่เปิดดูจากเครื่องอื่นจะได้รู้ว่าเลขอัปเดตล่าสุดเมื่อไหร่
  $lg = $pdo->prepare("SELECT ran_at, detail FROM sync_log WHERE month_code = ? ORDER BY id DESC LIMIT 1");
  $lg->execute([$cur['code']]);
  $last = $lg->fetch();
  $ageMin = $last ? (time() - strtotime($last['ran_at'])) / 60 : null;
  // เตือนที่ 2 ชั่วโมง - ระหว่างวันมีการส่งเบิกเข้ามาเรื่อย ๆ ตัวเลขที่เก่ากว่านี้
  // ทำให้เข้าใจผิดว่า "ส่งไปแล้วทำไมสถานะไม่เปลี่ยน" ทั้งที่แค่ยังไม่ได้ดึงรอบใหม่
  $stale = ($ageMin !== null && $ageMin > 120);
  $ageTxt = '';
  if ($ageMin !== null) {
      $ageTxt = $ageMin < 1  ? 'เมื่อสักครู่'
              : ($ageMin < 60 ? number_format($ageMin, 0) . ' นาทีที่แล้ว'
                              : number_format($ageMin / 60, 0) . ' ชั่วโมงที่แล้ว');
  }
  ?>
  <p class="stamp <?= $stale ? 'stale' : '' ?>">
    <?php if ($live): ?>
      ดึงสดจาก HOSxP เมื่อสักครู่ (ไม่ได้บันทึก)
    <?php elseif ($last): ?>
      ดึงจาก HOSxP ล่าสุด <b><?= htmlspecialchars($last['ran_at']) ?></b> (<?= $ageTxt ?>)
      <?php if ($stale): ?>&mdash; ถ้าเพิ่งส่งเบิกไป สถานะจะยังไม่เปลี่ยนจนกว่าจะดึงรอบใหม่
        กด <b>"ดึงจาก HOSxP"</b> ด้านบน<?php endif; ?>
    <?php else: ?>
      ยังไม่เคยดึงข้อมูลเดือนนี้
    <?php endif; ?>
    &middot; <?= count($rows) ?> กองทุน
    &middot; <span class="ver" title="เวอร์ชันของโค้ดบนเครื่องนี้ - ใช้เช็คว่าอัปเดตแล้วหรือยัง"><?= CT_VERSION ?> (<?= CT_VERSION_DATE ?>)</span>
    <?php
    /**
     * รีเฟรชหน้าเองอัตโนมัติ - เปิดทิ้งไว้บนจอแล้วตัวเลขขยับเองไม่ต้องกด F5
     *
     * ***ห้ามเปิดในโหมดดึงสดตามช่วงวันที่*** เพราะการโหลดหน้าใหม่ในโหมดนั้น
     * = ยิง HOSxP ใหม่ทั้งชุด (60-140 วินาที) ถ้ารีเฟรชทุก 5 นาทีจะกลายเป็น
     * ถล่มฐาน production ไปเรื่อย ๆ โดยไม่มีใครรู้ตัว
     * โหมดรายเดือน/รวมเดือนอ่านจาก SQLite อย่างเดียว โหลดใหม่ถูกมาก
     */
    ?>
    <?php if (!$live): ?>
      &middot;
      <label class="autolbl" title="โหลดหน้าใหม่เองทุก 5 นาที (หยุดให้อัตโนมัติตอนกำลังแก้ไขตัวเลข)">
        <input type="checkbox" id="autoRef"> อัปเดตหน้าเอง
        <span id="autoLeft" class="muted"></span>
      </label>
    <?php endif; ?>
  </p>
</main>

<script src="<?= ct_asset('assets/app.js') ?>"></script>
</body>
</html>
