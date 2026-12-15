<?php
/**
 * cdetail.php - "ติด C และสาเหตุ" สำหรับหน้า 2 ของชุดสไลด์นำเสนอผู้บริหาร
 *
 * ***ทำไมแยกไฟล์จาก present.php*** mazza สั่ง 1 พ.ย. 2569 "ไม่แก้หน้าที่ทำไปแล้ว"
 * present.php นิ่งแล้วและใช้นำเสนอจริง หน้านี้จึงเป็นไฟล์ใหม่ล้วน ไม่แตะของเดิม
 *
 * ***อ่านสดจาก HOSxP ทั้งหน้า*** รหัส error ไม่ได้ถูก sync ลง SQLite เลย
 * คิวรีทั้งหน้าใช้ตารางพักของแอปส่งออก วัดแล้วไม่ถึง 2 วินาที จึงไม่ต้อง cache
 * ต่อ HOSxP ไม่ได้ -> ขึ้นป้ายบอกแล้วจบ ไม่ปล่อยให้หน้าค้างกลางที่ประชุม
 *
 * ***แหล่งของแต่ละกองไม่เหมือนกัน - อย่าสลับ***
 *   ข้าราชการ  ovst_sks_sent_ma     = ประวัติการส่ง เก็บสะสม ไม่โดนล้าง -> ได้สาเหตุครบ
 *   ประกันสังคม ovst_sss_billtran    = หัวใบ สถานะปัจจุบัน
 *                                      ใบที่แก้จนผ่านแล้ว error_code ถูกล้าง (status.php ล้างเอง)
 *                                      จึงได้สาเหตุเฉพาะใบที่ยังติดอยู่ ไม่ใช่ย้อนหลังทั้งหมด
 *
 * ***CA ตัดออกเหมือนทุกหน้า*** ดู hx_sss_ca_exclude()
 */
require_once __DIR__ . '/lib/auth.php';
auth_require();
require_once __DIR__ . '/lib/db.php';

$pdo      = ct_db();
$hospital = ct_setting('hospital_name');
$h        = fn($s) => htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');

/* ---------- เดือนที่เลือก (ใช้ชุดเดียวกับ present.php) ---------- */
$months = $pdo->query("SELECT * FROM months WHERE date_from <> '' ORDER BY sort_key")->fetchAll();
$usable = [];
foreach ($months as $m) {
    $s = ct_sum_rows(ct_month_rows($pdo, (int)$m['id']));
    if ($s['cases_total'] > 0 || $s['cases_sent'] > 0) $usable[$m['code']] = $m;
}
$codes = array_keys($usable);
if (!$codes) {
    echo '<!doctype html><meta charset="utf-8"><div style="font:16px system-ui;padding:48px">'
       . '<h2>ยังไม่มีข้อมูล</h2><p><a href="index.php">กลับหน้าหลัก</a></p></div>';
    exit;
}
$today = date('Y-m-d');
$want  = (string)($_GET['m'] ?? '');
if (!isset($usable[$want])) {
    /* ไม่ได้ระบุ = เดือนล่าสุดที่ปิดแล้ว (เหตุผลเดียวกับ present.php) */
    $want = $codes[0];
    foreach ($codes as $c) if ($usable[$c]['date_to'] < $today) $want = $c;
}
$i   = array_search($want, $codes, true);
$cur = $usable[$want];
$d1  = $usable[$codes[0]]['date_from'];
$d2  = $cur['date_to'];
$cumLabel = 'สะสม ' . (int)date('j', strtotime($d1)) . ' ' . $usable[$codes[0]]['label']
          . ' ถึงสิ้น ' . $cur['label'];

/* ---------- คำอธิบายรหัส (ชุดเดียวกับที่แอป SSOP ใช้ 265 รหัส) ---------- */
$desc = [];
$dfile = __DIR__ . '/assets/claim_checkcode.json';
if (is_file($dfile)) {
    $j = json_decode((string)file_get_contents($dfile), true);
    if (is_array($j)) foreach ($j as $k => $v) $desc[strtoupper(trim((string)$k))] = (string)$v;
}

/* ---------- ดึงสด ---------- */
$live = false; $err = '';
$F = [
  'ocs_opd' => ['name' => 'ข้าราชการ OPD', 'codes' => [], 'ever' => 0, 'ever_amt' => 0.0,
                'open' => 0, 'open_amt' => 0.0, 'coded' => 0, 'trend' => []],
  'sss_opd' => ['name' => 'ประกันสังคม OPD', 'codes' => [], 'ever' => 0, 'ever_amt' => 0.0,
                'open' => 0, 'open_amt' => 0.0, 'coded' => 0, 'trend' => []],
];
try {
    require_once __DIR__ . '/lib/hosxp.php';
    $ok = false;
    if (defined('HX_HOST') && defined('HX_PORT')) {
        $fp = @fsockopen(HX_HOST, (int)HX_PORT, $eno, $estr, 1.5);
        if ($fp) { $ok = true; fclose($fp); }
    }
    if (!$ok) throw new RuntimeException('ต่อ HOSxP ไม่ได้');
    $p = hx();
    $p->exec("SET statement_timeout = 8000");
    $ca = hx_sss_ca_exclude('b');

    /* ---- ข้าราชการ : ประวัติการส่ง เก็บสะสม จึงได้สาเหตุย้อนหลังครบ ---- */
    $q = $p->prepare("
      SELECT COUNT(*) n, COALESCE(SUM(COALESCE(claimamt,0)),0) a,
             COUNT(*) FILTER (WHERE COALESCE(TRIM(error_code),'') <> '') cd
      FROM ovst_sks_sent_ma
      WHERE dttran::date BETWEEN ? AND ? AND TRIM(COALESCE(process_ok,'')) IN ('N','C')");
    $q->execute([$d1, $d2]);
    $r = $q->fetch();
    $F['ocs_opd']['ever'] = (int)$r['n']; $F['ocs_opd']['ever_amt'] = (float)$r['a'];
    $F['ocs_opd']['coded'] = (int)$r['cd'];

    $q = $p->prepare("
      WITH c AS (
        SELECT s.invno, COALESCE(s.claimamt,0) amt, UPPER(TRIM(code)) code
        FROM ovst_sks_sent_ma s
        CROSS JOIN LATERAL unnest(string_to_array(COALESCE(s.error_code,''), ',')) AS code
        WHERE s.dttran::date BETWEEN ? AND ?
          AND TRIM(COALESCE(s.process_ok,'')) IN ('N','C'))
      SELECT code, COUNT(DISTINCT invno) n, COALESCE(SUM(amt),0) a
      FROM c WHERE code <> '' GROUP BY 1 ORDER BY 2 DESC, 1");
    $q->execute([$d1, $d2]);
    $F['ocs_opd']['codes'] = $q->fetchAll();

    $q = $p->prepare("
      SELECT COUNT(*) n, COALESCE(SUM(COALESCE(claimamt,0)),0) a
      FROM ovst_sks_billtran_list_ma
      WHERE dttran::date BETWEEN ? AND ? AND TRIM(COALESCE(process_ok,'')) = 'N'");
    $q->execute([$d1, $d2]);
    $r = $q->fetch();
    $F['ocs_opd']['open'] = (int)$r['n']; $F['ocs_opd']['open_amt'] = (float)$r['a'];

    /* ---- ประกันสังคม : หัวใบ เก็บสถานะปัจจุบัน (ใบที่แก้ผ่านแล้วรหัสถูกล้าง) ---- */
    $q = $p->prepare("
      SELECT COUNT(*) n, COALESCE(SUM(COALESCE(b.claimamt,0)),0) a,
             COUNT(*) FILTER (WHERE COALESCE(TRIM(b.error_code),'') <> '') cd
      FROM ovst_sss_billtran b
      WHERE b.dttran::date BETWEEN ? AND ? AND TRIM(COALESCE(b.process_ok,'')) = 'N' AND $ca");
    $q->execute([$d1, $d2]);
    $r = $q->fetch();
    $F['sss_opd']['ever'] = (int)$r['n']; $F['sss_opd']['ever_amt'] = (float)$r['a'];
    $F['sss_opd']['coded'] = (int)$r['cd'];

    $q = $p->prepare("
      WITH c AS (
        SELECT b.invno, COALESCE(b.claimamt,0) amt, UPPER(TRIM(code)) code
        FROM ovst_sss_billtran b
        CROSS JOIN LATERAL unnest(string_to_array(COALESCE(b.error_code,''), ',')) AS code
        WHERE b.dttran::date BETWEEN ? AND ?
          AND TRIM(COALESCE(b.process_ok,'')) = 'N' AND $ca)
      SELECT code, COUNT(DISTINCT invno) n, COALESCE(SUM(amt),0) a
      FROM c WHERE code <> '' GROUP BY 1 ORDER BY 2 DESC, 1");
    $q->execute([$d1, $d2]);
    $F['sss_opd']['codes'] = $q->fetchAll();

    $q = $p->prepare("
      SELECT COUNT(*) n, COALESCE(SUM(COALESCE(b.claimamt,0)),0) a
      FROM ovst_sss_billtran_list_ma b
      WHERE b.dttran::date BETWEEN ? AND ? AND TRIM(COALESCE(b.process_ok,'')) = 'N' AND $ca");
    $q->execute([$d1, $d2]);
    $r = $q->fetch();
    $F['sss_opd']['open'] = (int)$r['n']; $F['sss_opd']['open_amt'] = (float)$r['a'];

    /* ---- แนวโน้ม "ยังค้าง" รายเดือน ---- */
    foreach ([['ocs_opd', 'ovst_sks_billtran_list_ma', ''],
              ['sss_opd', 'ovst_sss_billtran_list_ma', " AND $ca"]] as $x) {
        $q = $p->prepare("SELECT to_char(b.dttran,'YYYY-MM') m, COUNT(*) n,
                                 COALESCE(SUM(COALESCE(b.claimamt,0)),0) a
                          FROM {$x[1]} b
                          WHERE b.dttran::date BETWEEN ? AND ?
                            AND TRIM(COALESCE(b.process_ok,'')) = 'N' {$x[2]}
                          GROUP BY 1 ORDER BY 1");
        $q->execute([$d1, $d2]);
        foreach ($q->fetchAll() as $t) $F[$x[0]]['trend'][$t['m']] = [(int)$t['n'], (float)$t['a']];
    }
    $live = true;
} catch (Throwable $e) {
    $err = $e->getMessage();
}

$everAll = $F['ocs_opd']['ever'] + $F['sss_opd']['ever'];
$openAll = $F['ocs_opd']['open'] + $F['sss_opd']['open'];
$fixAll  = max(0, $everAll - $openAll);
$fixPct  = $everAll > 0 ? round($fixAll * 100 / $everAll) : 0;
$openAmt = $F['ocs_opd']['open_amt'] + $F['sss_opd']['open_amt'];

/* เดือนทั้งหมดที่ใช้วาดแท่งแนวโน้ม (ค.ศ. YYYY-MM -> ป้าย พ.ศ.) */
$trendKeys = [];
foreach ($codes as $k => $c) {
    if ($k > $i) break;
    $trendKeys[substr($usable[$c]['date_from'], 0, 7)] = $usable[$c]['label'];
}
?>
<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ติด C และสาเหตุ &middot; ติดตามการส่งเบิก</title>
<link rel="stylesheet" href="<?= ct_asset('assets/style.css') ?>">
<style>
/* วาดด้วย CSS ล้วน โรงพยาบาลไม่มีเน็ต ห้ามเรียก CDN หรือฟอนต์ออนไลน์ */
.cz { max-width: none; margin: 0 auto; padding: 0 28px 44px; }

.cbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 16px 0 14px; }
.cbar a.mo { text-decoration: none; border: 1px solid var(--line); background: #fff; color: var(--ink-2);
    border-radius: 999px; padding: 6px 15px; font-size: 13px; font-weight: 600; }
.cbar a.mo.on { background: var(--teal-900); border-color: var(--teal-900); color: #fff; }
.cbar .sp { flex: 1; }
.cbar .tag { font-size: 12.5px; border-radius: 999px; padding: 5px 12px; font-weight: 600; }
.tag.okl { background: #e6f5ef; color: #0b6b4f; }
.tag.nol { background: #fdf0e3; color: #9a5b06; }

/* ---------- แถบหัว ---------- */
.chero { position: relative; overflow: hidden; border-radius: 22px; margin: 0 0 18px;
    background: linear-gradient(104deg, #7a1d22 0%, #a32c2c 54%, #c2453c 100%);
    color: #fff; padding: 30px 34px 32px; box-shadow: 0 18px 44px -24px rgba(122,29,34,.6); }
.chero::before { content: ""; position: absolute; inset: 0;
    background: radial-gradient(760px 300px at 92% -40%, rgba(255,255,255,.16), transparent 70%); }
.chero > * { position: relative; }
.chero .eyebrow { font-size: 12.5px; letter-spacing: .4px; opacity: .85; }
.chero h2 { margin: 6px 0 0; font-size: 27px; font-weight: 800; letter-spacing: -.4px; }
.chero .sub { font-size: 13.5px; opacity: .88; margin-top: 4px; }
.cnum { display: flex; gap: 40px; flex-wrap: wrap; margin-top: 20px; }
.cnum .b { min-width: 150px; }
.cnum .b .k { font-size: 12.5px; opacity: .85; }
.cnum .b .v { font-size: 38px; font-weight: 800; letter-spacing: -1.6px; line-height: 1.05;
    font-variant-numeric: tabular-nums; }
.cnum .b .v small { font-size: 14px; font-weight: 600; opacity: .85; letter-spacing: 0; margin-left: 5px; }
.cnum .b .n { font-size: 12px; opacity: .8; margin-top: 2px; font-variant-numeric: tabular-nums; }
.cnum .b.hi .v { color: #ffd9b0; }

/* ---------- การ์ดกองทุน ---------- */
.fgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(440px, 1fr)); gap: 18px; }
.fcard { background: #fff; border: 1px solid var(--line); border-radius: 18px; overflow: hidden;
    box-shadow: 0 10px 28px -22px rgba(10,60,57,.45); }
.fcard > h3 { margin: 0; padding: 15px 20px 13px; font-size: 15px; font-weight: 800; color: var(--ink);
    border-bottom: 1px solid var(--line-soft); display: flex; align-items: baseline; gap: 10px; }
.fcard > h3 em { font-style: normal; font-size: 12px; font-weight: 500; color: var(--ink-3); margin-left: auto; }
.fsum { display: flex; gap: 0; border-bottom: 1px solid var(--line-soft); }
.fsum div { flex: 1; padding: 13px 20px 14px; }
.fsum div + div { border-left: 1px solid var(--line-soft); }
.fsum .k { font-size: 12px; color: var(--ink-3); }
.fsum .v { font-size: 22px; font-weight: 800; letter-spacing: -.8px; margin-top: 2px;
    font-variant-numeric: tabular-nums; }
.fsum .n { font-size: 11.5px; color: var(--ink-3); font-variant-numeric: tabular-nums; }
.fsum .ever .v { color: var(--ink); }
.fsum .fix  .v { color: #0b7d5e; }
.fsum .open .v { color: #c0392b; }

.cwrap { padding: 14px 20px 18px; }
.cwrap .hd { font-size: 12.5px; color: var(--ink-3); margin-bottom: 10px; }
table.ct { width: 100%; border-collapse: collapse; font-size: 13px; }
table.ct th { text-align: left; font-size: 11.5px; font-weight: 600; color: var(--ink-3);
    padding: 0 6px 7px; border-bottom: 1px solid var(--line-soft); }
table.ct th.r, table.ct td.r { text-align: right; }
table.ct td { padding: 8px 6px; border-bottom: 1px solid var(--line-soft); vertical-align: top; }
table.ct tr:last-child td { border-bottom: 0; }
.code { font-weight: 800; font-size: 12.5px; color: #a32c2c; letter-spacing: .3px;
    background: #fdecea; border-radius: 6px; padding: 2px 7px; display: inline-block; }
.cdesc { color: var(--ink-2); line-height: 1.45; }
.cdesc .nodesc { color: var(--ink-3); font-style: italic; }
.bar { height: 7px; border-radius: 999px; background: var(--line-soft); overflow: hidden; margin-top: 6px; }
.bar i { display: block; height: 100%; border-radius: 999px;
    background: linear-gradient(90deg, #c2453c, #e07a63); }
td.num { font-variant-numeric: tabular-nums; white-space: nowrap; width: 66px; }
td.amt { font-variant-numeric: tabular-nums; white-space: nowrap; width: 104px; color: var(--ink-2); }
.empty { padding: 26px 8px; text-align: center; color: var(--ink-3); font-size: 13px; }

/* ---------- แท่งแนวโน้ม ---------- */
.tbox { background: #fff; border: 1px solid var(--line); border-radius: 18px; margin-top: 18px;
    box-shadow: 0 10px 28px -22px rgba(10,60,57,.45); }
.tbox h3 { margin: 0; padding: 15px 20px 13px; font-size: 15px; font-weight: 800;
    border-bottom: 1px solid var(--line-soft); display: flex; align-items: baseline; }
.tbox h3 em { font-style: normal; font-size: 12px; font-weight: 500; color: var(--ink-3); margin-left: auto; }
.trow { display: flex; align-items: center; gap: 14px; padding: 11px 20px; border-bottom: 1px solid var(--line-soft); }
.trow:last-child { border-bottom: 0; }
.trow .lb { width: 86px; font-size: 13px; color: var(--ink-2); font-weight: 600; }
.trow .tk { flex: 1; height: 22px; border-radius: 6px; background: var(--line-soft); overflow: hidden; display: flex; }
.trow .tk i { display: block; height: 100%; }
.trow .tk i.a { background: #0d5f56; }
.trow .tk i.b { background: #c2453c; }
.trow .vv { width: 190px; text-align: right; font-size: 12.5px; color: var(--ink-2);
    font-variant-numeric: tabular-nums; }
.lgnd { display: flex; gap: 16px; padding: 10px 20px 14px; font-size: 12px; color: var(--ink-3); }
.lgnd span { display: flex; align-items: center; gap: 6px; }
.lgnd i { width: 11px; height: 11px; border-radius: 3px; display: inline-block; }

.foot { font-size: 12.5px; color: var(--ink-3); margin: 16px 2px 0; line-height: 1.6; }
.foot b { color: var(--ink-2); }

@media print {
  .noprint { display: none !important; }
  .cz { padding: 0; }
  .fcard, .tbox { break-inside: avoid; box-shadow: none; }
}
</style>
</head>
<body>

<header class="topbar noprint">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>ติด C และสาเหตุ<?= $hospital !== '' ? ' &middot; ' . $h($hospital) : '' ?></h1>
        <p class="sub">ติดตามการส่งเบิกตามกองทุน</p>
      </div>
    </div>
    <div class="topbar-act">
      <a class="btn ghost" href="rep.php">ผลตอบกลับ REP</a>
      <a class="btn ghost" href="present.php">สรุปภาพรวมทุกกองทุน</a>
      <a class="btn ghost" href="index.php">หน้าหลัก</a>
      <button type="button" class="btn ghost" onclick="window.print()">พิมพ์ / PDF</button>
      <span class="who"><?= $h(auth_display_name()) ?></span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<main class="cz">

  <div class="cbar noprint">
    <?php foreach ($codes as $c): ?>
      <a class="mo<?= $c === $want ? ' on' : '' ?>" href="?m=<?= $h($c) ?>"><?= $h($usable[$c]['label']) ?></a>
    <?php endforeach; ?>
    <span class="sp"></span>
    <?php if ($live): ?>
      <span class="tag okl">ดึงสดจาก HOSxP เมื่อ <?= date('H:i') ?> น.</span>
    <?php else: ?>
      <span class="tag nol">ต่อ HOSxP ไม่ได้ ยังไม่มีข้อมูลให้แสดง</span>
    <?php endif; ?>
  </div>

  <section class="chero">
    <div class="eyebrow">ผู้ป่วยนอก &middot; <?= $h($cumLabel) ?></div>
    <h2>ติด C &mdash; ควบคุมได้ แก้เป็นระบบ</h2>
    <div class="sub">นับจากใบที่ปลายทางตอบกลับว่าไม่ผ่าน แยกสาเหตุตามรหัสที่ได้รับ</div>
    <div class="cnum">
      <div class="b">
        <div class="k">เคยติด C ทั้งหมด</div>
        <div class="v"><?= number_format($everAll) ?><small>ใบ</small></div>
        <div class="n">ข้าราชการ <?= number_format($F['ocs_opd']['ever']) ?>
            &middot; ประกันสังคม <?= number_format($F['sss_opd']['ever']) ?></div>
      </div>
      <div class="b">
        <div class="k">แก้แล้วผ่าน</div>
        <div class="v"><?= number_format($fixAll) ?><small>ใบ</small></div>
        <div class="n"><?= $fixPct ?>% ของที่ติด C</div>
      </div>
      <div class="b hi">
        <div class="k">ยังค้างต้องแก้</div>
        <div class="v"><?= number_format($openAll) ?><small>ใบ</small></div>
        <div class="n"><?= number_format($openAmt, 2) ?> บาท</div>
      </div>
    </div>
  </section>

  <?php if (!$live): ?>
    <div class="empty" style="background:#fff;border:1px solid var(--line);border-radius:18px">
      ต่อฐาน HOSxP ไม่ได้ จึงยังดึงสาเหตุติด C มาแสดงไม่ได้<br>
      <span style="font-size:12px"><?= $h(mb_substr($err, 0, 160)) ?></span>
    </div>
  <?php else: ?>

  <div class="fgrid">
    <?php foreach (['ocs_opd', 'sss_opd'] as $fc):
      $f    = $F[$fc];
      $fix  = max(0, $f['ever'] - $f['open']);
      $pct  = $f['ever'] > 0 ? round($fix * 100 / $f['ever']) : 0;
      $top  = (float)($f['codes'][0]['n'] ?? 0); ?>
      <section class="fcard">
        <h3><?= $h($f['name']) ?>
          <em><?= $fc === 'ocs_opd' ? 'จากประวัติการส่ง (ย้อนหลังครบ)' : 'จากสถานะปัจจุบันของใบ' ?></em></h3>

        <div class="fsum">
          <div class="ever">
            <div class="k">เคยติด C</div>
            <div class="v"><?= number_format($f['ever']) ?></div>
            <div class="n"><?= number_format($f['ever_amt'], 2) ?> บาท</div>
          </div>
          <div class="fix">
            <div class="k">แก้แล้วผ่าน</div>
            <div class="v"><?= number_format($fix) ?></div>
            <div class="n"><?= $pct ?>% ของที่ติด C</div>
          </div>
          <div class="open">
            <div class="k">ยังค้าง</div>
            <div class="v"><?= number_format($f['open']) ?></div>
            <div class="n"><?= number_format($f['open_amt'], 2) ?> บาท</div>
          </div>
        </div>

        <div class="cwrap">
          <?php if (!$f['codes']): ?>
            <div class="empty">ไม่มีใบที่ติด C พร้อมรหัสสาเหตุในช่วงนี้</div>
          <?php else: ?>
            <div class="hd">สาเหตุที่พบ &mdash; หนึ่งใบมีได้หลายรหัส ผลรวมจึงมากกว่าจำนวนใบ
              (มีรหัสระบุสาเหตุ <b><?= number_format($f['coded']) ?></b> ใบ
               จาก <?= number_format($f['ever']) ?> ใบ)</div>
            <table class="ct">
              <tr><th style="width:74px">รหัส</th><th>สาเหตุ</th>
                  <th class="r">ใบ</th><th class="r">บาท</th></tr>
              <?php foreach (array_slice($f['codes'], 0, 12) as $c):
                $n = (int)$c['n']; $w = $top > 0 ? max(2, round($n * 100 / $top)) : 0; ?>
                <tr>
                  <td><span class="code"><?= $h($c['code']) ?></span></td>
                  <td class="cdesc">
                    <?php if (isset($desc[$c['code']])): ?>
                      <?= $h($desc[$c['code']]) ?>
                    <?php else: ?>
                      <span class="nodesc">ไม่มีคำอธิบายในชุดรหัสที่มี</span>
                    <?php endif; ?>
                    <div class="bar"><i style="width:<?= $w ?>%"></i></div>
                  </td>
                  <td class="num r"><?= number_format($n) ?></td>
                  <td class="amt r"><?= number_format((float)$c['a'], 2) ?></td>
                </tr>
              <?php endforeach; ?>
            </table>
            <?php if (count($f['codes']) > 12): ?>
              <div class="hd" style="margin:10px 0 0">แสดง 12 รหัสแรกจากทั้งหมด
                <?= number_format(count($f['codes'])) ?> รหัส</div>
            <?php endif; ?>
          <?php endif; ?>
        </div>
      </section>
    <?php endforeach; ?>
  </div>

  <?php
    $maxT = 0;
    foreach ($trendKeys as $k => $lb)
        $maxT = max($maxT, (int)($F['ocs_opd']['trend'][$k][0] ?? 0) + (int)($F['sss_opd']['trend'][$k][0] ?? 0));
  ?>
  <section class="tbox">
    <h3>แนวโน้มใบที่ยังค้างต้องแก้ <em>รายเดือน &middot; ตามวันที่ทำรายการ</em></h3>
    <?php foreach ($trendKeys as $k => $lb):
      $a = (int)($F['ocs_opd']['trend'][$k][0] ?? 0);
      $b = (int)($F['sss_opd']['trend'][$k][0] ?? 0);
      $am = (float)($F['ocs_opd']['trend'][$k][1] ?? 0) + (float)($F['sss_opd']['trend'][$k][1] ?? 0); ?>
      <div class="trow">
        <div class="lb"><?= $h($lb) ?></div>
        <div class="tk">
          <i class="a" style="width:<?= $maxT > 0 ? round($a * 100 / $maxT, 2) : 0 ?>%"></i>
          <i class="b" style="width:<?= $maxT > 0 ? round($b * 100 / $maxT, 2) : 0 ?>%"></i>
        </div>
        <div class="vv">ข้าราชการ <?= number_format($a) ?> &middot; ประกันสังคม <?= number_format($b) ?>
          &nbsp;<b><?= number_format($am, 2) ?></b> บาท</div>
      </div>
    <?php endforeach; ?>
    <div class="lgnd">
      <span><i style="background:#0d5f56"></i>ข้าราชการ</span>
      <span><i style="background:#c2453c"></i>ประกันสังคม</span>
    </div>
  </section>

  <p class="foot">
    <b>ข้าราชการ</b> อ่านจากประวัติการส่ง (<code>ovst_sks_sent_ma</code>) ซึ่งเก็บสะสมไม่โดนล้าง
    จึงเห็นสาเหตุย้อนหลังได้ครบ &mdash;
    <b>ประกันสังคม</b> อ่านจากสถานะปัจจุบันของใบ (<code>ovst_sss_billtran</code>)
    ใบที่แก้จนผ่านแล้วรหัสสาเหตุถูกล้างทิ้ง จึงเห็นเฉพาะใบที่ยังติดอยู่ ไม่ใช่ย้อนหลังทั้งหมด<br>
    ไม่รวมคลินิกมะเร็ง (CA) ซึ่งเบิกคนละช่องทาง &middot;
    คำอธิบายรหัสใช้ชุดเดียวกับระบบส่งออก SSOP (265 รหัส) รหัสที่ไม่มีในชุดจะขึ้นว่าไม่มีคำอธิบาย
  </p>

  <?php endif; ?>

</main>
</body>
</html>
