<?php
/**
 * stm.php - ใบแจ้งยอดจาก สกส. (STM)
 *
 * ตอบคำถามที่ตารางหลักตอบไม่ได้: "ที่เราส่งไป สกส. รับเข้างวดแล้วเท่าไหร่"
 *   - แต่ละงวดมีกี่ใบ ยอดเท่าไหร่ ครบกำหนดเมื่อไหร่
 *   - ใบในงวดนั้นโยงกลับมาหาใบที่เราส่งได้ครบไหม
 *   - ใบที่เราส่งไปแล้วแต่ยังไม่โผล่ในงวดไหนเลย = ต้องตาม
 *
 * ยอด "ได้รับเงินจริง" อ่านจากช่อง paid ซึ่งตอนนี้เป็น 0 ทุกใบ
 * (ไฟล์ที่ได้มาเป็นใบแจ้งยอด ยังไม่ใช่ใบแจ้งการโอน) พอไฟล์รอบจ่ายเงินมาถึง
 * ตัวเลขจะขึ้นเองโดยไม่ต้องแก้โค้ด
 */
@set_time_limit(0);

require_once __DIR__ . '/lib/auth.php';
auth_require();
require_once __DIR__ . '/lib/db.php';
require_once __DIR__ . '/lib/hosxp.php';

$pdo  = ct_db();
$err  = '';
$list = [];
$pick = trim($_GET['stm'] ?? '');
$only = ($_GET['only'] ?? '') === 'no' ? 'no' : '';
$items = [];

try {
    $list = hx_stm_list();
    if ($pick !== '') $items = hx_stm_items($pick, $only);
} catch (Throwable $e) {
    $err = 'อ่านข้อมูลใบแจ้งยอดไม่ได้: ' . $e->getMessage();
}

// เดือนที่เปิดอยู่ ใช้หา "ใบที่ส่งแล้วแต่ยังไม่เข้างวด"
$months = $pdo->query("SELECT * FROM months WHERE date_from <> '' ORDER BY sort_key")->fetchAll();
$code   = $_GET['m'] ?? '';
$cur    = null;
foreach ($months as $m) if ($m['code'] === $code) $cur = $m;
if (!$cur) { $today = date('Y-m-d'); foreach ($months as $m) if ($m['date_from'] <= $today) $cur = $m; }
$miss = ['cases' => 0, 'amount' => 0.0];
if ($cur && !$err) {
    try { $miss = hx_stm_missing($cur['date_from'], $cur['date_to']); }
    catch (Throwable $e) { $err = $err ?: $e->getMessage(); }
}

$totItem = 0; $totMatch = 0; $totAmt = 0.0; $totMatchAmt = 0.0; $totPaid = 0.0;
foreach ($list as $r) {
    $totItem     += (int)$r['n_item'];
    $totMatch    += (int)$r['n_match'];
    $totAmt      += (float)$r['amt_item'];
    $totMatchAmt += (float)$r['amt_match'];
    $totPaid     += (float)$r['amt_paid'];
}
$kind = ['COCD' => 'ผู้ป่วยนอก', 'EOCD' => 'ผู้ป่วยนอก (เพิ่มเติม)',
         'POCD' => 'ผู้ป่วยนอก (ย้อนหลัง)', 'CIGN' => 'ผู้ป่วยใน'];
?>
<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ใบแจ้งยอดจาก สกส. (STM)</title>
<link rel="stylesheet" href="<?= ct_asset('assets/style.css') ?>">
</head>
<body>

<header class="topbar">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>ใบแจ้งยอดจาก สกส. (STM)</h1>
        <p class="sub">เทียบว่าที่เราส่งไป ถูกรับเข้างวดแล้วเท่าไหร่</p>
      </div>
    </div>
    <div class="topbar-act">
      <a class="btn ghost" href="index.php">กลับหน้าหลัก</a>
      <button type="button" class="btn ghost" onclick="window.print()">พิมพ์ / PDF</button>
      <span class="who"><?= htmlspecialchars(auth_display_name()) ?></span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<main class="wrap">
  <?php if ($err): ?><p class="err-box"><?= htmlspecialchars($err) ?></p><?php endif; ?>

  <?php if (!$list && !$err): ?>
    <p class="legacy-note">ยังไม่มีใบแจ้งยอดในระบบ &mdash;
      นำเข้าไฟล์ <code>.xml</code> ที่ สกส. ส่งมาด้วยโปรแกรม CSOP Export ก่อน
      แล้วหน้านี้จะอ่านให้เองโดยอัตโนมัติ</p>
  <?php else: ?>

  <section class="card">
    <div class="card-head">
      <div>
        <h2>ใบแจ้งยอดทั้งหมด <?= count($list) ?> ใบ</h2>
        <p class="head-sub">กดที่ชื่อใบเพื่อดูรายการข้างใน</p>
      </div>
      <span class="tag <?= $totMatch === $totItem ? 's-sent' : 's-unsent' ?>">
        โยงกลับได้ <?= $totItem ? round($totMatch * 100 / $totItem) : 0 ?>%
      </span>
    </div>
    <div class="table-scroll">
      <table class="grid">
        <thead>
          <tr class="ch">
            <th class="sticky c-name">ใบแจ้งยอด</th>
            <th>ประเภท</th><th>งวด</th><th>ช่วงวันที่</th><th>ครบกำหนด</th>
            <th>จำนวนใบ</th><th>โยงกลับได้</th><th>ยอดในใบ</th><th>ยอดที่โยงกลับได้</th><th>ได้รับเงินจริง</th>
          </tr>
        </thead>
        <tbody>
        <?php foreach ($list as $r):
          $ni = (int)$r['n_item']; $nm = (int)$r['n_match']; $gap = $ni - $nm; ?>
          <tr class="data-row">
            <th class="sticky c-name">
              <a href="?stm=<?= urlencode($r['stm_no']) ?>"><?= htmlspecialchars($r['stm_no']) ?></a>
            </th>
            <td style="text-align:left"><?= htmlspecialchars($kind[$r['account_id']] ?? $r['account_id']) ?></td>
            <td><?= htmlspecialchars($r['acc_period']) ?></td>
            <td style="text-align:left"><?= htmlspecialchars(trim($r['date_start'] . ' - ' . $r['date_end'])) ?></td>
            <td style="text-align:left"><?= htmlspecialchars((string)$r['date_due']) ?></td>
            <td><?= number_format($ni) ?></td>
            <td<?= $gap ? ' class="num warn"' : '' ?>>
              <?= number_format($nm) ?><?php if ($gap): ?> <span class="muted">(ขาด <?= number_format($gap) ?>)</span><?php endif; ?>
            </td>
            <td><?= number_format((float)$r['amt_item'], 2) ?></td>
            <td><?= number_format((float)$r['amt_match'], 2) ?></td>
            <td><?= (float)$r['amt_paid'] > 0 ? number_format((float)$r['amt_paid'], 2) : '-' ?></td>
          </tr>
        <?php endforeach; ?>
        </tbody>
        <tfoot>
          <tr>
            <th class="sticky c-name">รวม</th>
            <td colspan="4"></td>
            <td><?= number_format($totItem) ?></td>
            <td><?= number_format($totMatch) ?></td>
            <td><?= number_format($totAmt, 2) ?></td>
            <td><?= number_format($totMatchAmt, 2) ?></td>
            <td><?= $totPaid > 0 ? number_format($totPaid, 2) : '-' ?></td>
          </tr>
        </tfoot>
      </table>
    </div>
    <div class="pad">
      <p class="muted"><b>"โยงกลับได้"</b> = ใบในงวดนั้นหาใบที่เราส่งไปเจอ (ผู้ป่วยนอกเทียบด้วยเลขใบแจ้งหนี้
        ผู้ป่วยในเทียบด้วยเลข AN) &middot; ที่โยงไม่ได้ส่วนใหญ่เป็นรายการไตเทียม (sys=HD)
        ซึ่งส่งคนละช่องทาง ไม่ได้ผ่านระบบนี้
        &middot; <b>"ได้รับเงินจริง"</b> ยังเป็น <code>-</code> เพราะไฟล์ที่ได้มาเป็นใบแจ้งยอด
        ยังไม่ใช่ใบแจ้งการโอนเงิน พอไฟล์รอบจ่ายเงินมาถึงช่องนี้จะขึ้นเอง</p>
    </div>
  </section>

  <section class="card">
    <div class="card-head">
      <div>
        <h2>ใบที่ส่งไปแล้วแต่ยังไม่เข้างวดไหนเลย</h2>
        <p class="head-sub">ผู้ป่วยนอก ข้าราชการ &middot; นับจากวันที่ทำใบแจ้งหนี้</p>
      </div>
      <form method="get" class="range">
        <select name="m">
          <?php foreach ($months as $m): ?>
            <option value="<?= htmlspecialchars($m['code']) ?>"<?= $cur && $m['code'] === $cur['code'] ? ' selected' : '' ?>><?= htmlspecialchars($m['label']) ?></option>
          <?php endforeach; ?>
        </select>
        <button class="btn mini" type="submit">ดู</button>
      </form>
    </div>
    <div class="pad">
      <p style="font-size:30px;font-weight:700;margin:0 0 4px" class="num">
        <?= number_format($miss['cases']) ?> <em style="font-size:16px;font-weight:600;color:var(--ink-3);font-style:normal">ใบ</em>
      </p>
      <p class="muted" style="margin:0">รวม <b><?= number_format($miss['amount'], 2) ?></b> บาท
        &middot; ส่งออกไปแล้วแต่ยังไม่ปรากฏในใบแจ้งยอดใบใด
        อาจเป็นงวดที่ สกส. ยังไม่ออกใบ หรือหลุดไปจริง ต้องไปตามที่โปรแกรมส่งเบิก</p>
    </div>
  </section>

  <?php if ($pick && $items): ?>
  <section class="card">
    <div class="card-head">
      <div>
        <h2>รายการใน <?= htmlspecialchars($pick) ?></h2>
        <p class="head-sub">แสดงไม่เกิน 300 รายการ</p>
      </div>
      <span>
        <a class="btn mini <?= $only === '' ? 'solid' : 'plain' ?>" href="?stm=<?= urlencode($pick) ?>">ทั้งหมด</a>
        <a class="btn mini <?= $only === 'no' ? 'solid' : 'plain' ?>" href="?stm=<?= urlencode($pick) ?>&only=no">เฉพาะที่โยงกลับไม่ได้</a>
      </span>
    </div>
    <div class="table-scroll">
      <table class="grid">
        <thead><tr class="ch">
          <th class="sticky c-name">เลขที่</th><th>ระบบ</th><th>HN</th><th>ชื่อ</th>
          <th>วันที่</th><th>ยอดตั้งเบิก</th><th>ได้รับจริง</th><th>งวด</th><th>โยงกลับ</th>
        </tr></thead>
        <tbody>
        <?php foreach ($items as $r): ?>
          <tr class="data-row">
            <th class="sticky c-name"><?= htmlspecialchars((string)$r['invno']) ?></th>
            <td><?= htmlspecialchars((string)$r['sys']) ?></td>
            <td><?= htmlspecialchars((string)$r['hn']) ?></td>
            <td style="text-align:left"><?= htmlspecialchars((string)$r['namepat']) ?></td>
            <td><?= htmlspecialchars(substr((string)$r['dttran'], 0, 10)) ?></td>
            <td><?= number_format((float)$r['amount'], 2) ?></td>
            <td><?= (float)$r['paid'] > 0 ? number_format((float)$r['paid'], 2) : '-' ?></td>
            <td><?= htmlspecialchars((string)$r['rid']) ?></td>
            <td><?= $r['ok'] === 'Y' ? 'ได้' : '<b class="num warn">ไม่ได้</b>' ?></td>
          </tr>
        <?php endforeach; ?>
        </tbody>
      </table>
    </div>
  </section>
  <?php endif; ?>

  <?php endif; ?>
</main>
</body>
</html>
