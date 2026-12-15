<?php
/**
 * setup.php - ตั้งค่าการดึงข้อมูลอัตโนมัติจาก HOSxP
 *   1) ทดสอบการเชื่อมต่อ
 *   2) ค่าของโรงพยาบาลนี้ (ชื่อ รพ. / วันเริ่มใช้ HOSxP / นิยามการนับเคส)
 *   3) ช่วงวันที่ของแต่ละเดือน
 *   4) จับคู่สิทธิการรักษา (pttype) -> กองทุน
 *
 * ค่าทั้งหมดในหน้านี้เก็บลง SQLite ไม่ต้องแก้ไฟล์ PHP
 * -> เอาแอปไปลง รพ. อื่นได้ แก้แค่ค่าเชื่อมต่อใน config.php
 */
require_once __DIR__ . '/lib/auth.php';
auth_require();
require_once __DIR__ . '/lib/db.php';
require_once __DIR__ . '/lib/hosxp.php';

$pdo  = ct_db();
$msg  = '';
$FUND = ct_fund_keys();

/**
 * หน้านี้แก้นิยาม/ช่วงวันที่ของทั้งระบบ คนที่ล็อกอินมาดูตัวเลขไม่ควรแก้ได้
 * เปิดได้เฉพาะบัญชีที่เป็นผู้ดูแล (role=admin หรืออยู่ในช่อง "ผู้ใช้ที่เป็นผู้ดูแล")
 * ปุ่ม "ตั้งค่า" บนหัวจอก็ซ่อนให้แล้ว อันนี้กันคนพิมพ์ URL ตรงเข้ามา
 */
if (!ct_is_admin()) {
    http_response_code(403);
    $me = htmlspecialchars(auth_display_name());
    $un = htmlspecialchars((string)(auth_user()['username'] ?? '-'));
    ?>
    <!doctype html>
    <html lang="th"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>หน้าตั้งค่าเปิดได้เฉพาะผู้ดูแลระบบ</title>
    <link rel="stylesheet" href="<?= ct_asset('assets/style.css') ?>"></head><body>
    <header class="topbar"><div class="wrap topbar-in">
      <div class="brand"><div class="brand-mark">CT</div><div>
        <h1>หน้าตั้งค่าเปิดได้เฉพาะผู้ดูแลระบบ</h1>
        <p class="sub">บัญชีทั่วไปดูตัวเลขได้ตามปกติ แต่แก้ค่าตั้งค่าไม่ได้</p>
      </div></div>
      <div class="topbar-act"><a class="btn ghost" href="index.php">กลับหน้าหลัก</a></div>
    </div></header>
    <main class="wrap"><section class="card"><div class="pad">
      <p class="muted">ค่าในหน้าตั้งค่ามีผลกับตัวเลขของทุกคนที่เปิดดู
        (นิยามการนับเคส ช่วงวันที่ของแต่ละเดือน การจับคู่สิทธิ)
        จึงเปิดให้แก้เฉพาะผู้ดูแลระบบ</p>
      <ul class="kv">
        <li><span>ล็อกอินอยู่ในชื่อ</span><b><?= $me ?></b></li>
        <li><span>ชื่อผู้ใช้</span><b><?= $un ?></b></li>
      </ul>
      <p class="muted">ถ้าต้องการให้บัญชีนี้แก้ได้ ให้ผู้ดูแลเอาชื่อผู้ใช้ <b><?= $un ?></b>
        ไปใส่ในช่อง "ผู้ใช้ที่เป็นผู้ดูแล" ในหน้าตั้งค่า</p>
    </div></section></main></body></html>
    <?php
    exit;
}

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $act = $_POST['action'] ?? '';
    if ($act === 'settings') {
        $kv = [];
        foreach (array_keys(ct_setting_defaults()) as $k) {
            if (isset($_POST[$k])) $kv[$k] = trim((string)$_POST[$k]);
        }
        $kv['opd_exclude_admitted'] = isset($_POST['opd_exclude_admitted']) ? '1' : '0';
        ct_save_settings($kv);
        $msg = 'บันทึกการตั้งค่าแล้ว';
    } elseif ($act === 'ranges' && (int)($_POST['del'] ?? 0) > 0) {
        /**
         * ***ลบเดือนทิ้งทั้งเดือน*** (mazza 14 ธ.ค. 2569)
         *
         * เดิมเพิ่มเดือนได้อย่างเดียว เอาออกไม่ได้ พอ ct_seed() รุ่นเก่าแถมเดือนตัวอย่าง
         * ปี 2568 ไปกับฐานใหม่ทุกชุด รพ.ที่ลงใหม่เลยมีเดือนที่ไม่ใช่ของตัวเองค้างอยู่
         * แล้วเอาออกไม่ได้นอกจากลบไฟล์ฐานทิ้งทั้งไฟล์ (เสียการตั้งค่าทั้งหมด)
         *
         * ***ต้องกวาดตารางลูกให้หมดด้วย*** claim_data กับ month_summary มี
         * ON DELETE CASCADE อยู่แล้ว (เปิด PRAGMA foreign_keys ไว้ใน ct_db())
         * แต่ notsent_case ผูกด้วย month_id เฉย ๆ ไม่มี FK ถ้าไม่ลบจะกลายเป็นขยะ
         * และ ***SQLite เอา id เดิมไปใช้ซ้ำกับเดือนที่เพิ่มทีหลังได้*** ตัวเลขจะปนกัน
         * sync_log / month_snapshot ผูกด้วย month_code กวาดทิ้งด้วยกันเลย
         */
        $did = (int)$_POST['del'];
        $mr  = $pdo->prepare("SELECT code, label FROM months WHERE id = ?");
        $mr->execute([$did]);
        /* เหลือเดือนเดียวแล้วลบทิ้ง = หน้าแรกไม่มีเดือนให้เปิด หัวรายงานว่างเปล่า
           ให้เพิ่มเดือนใหม่ก่อนค่อยลบเดือนสุดท้าย */
        $left = (int)$pdo->query("SELECT COUNT(*) FROM months")->fetchColumn();
        if ($left <= 1) {
            $msg = 'ลบไม่ได้ ต้องเหลือไว้อย่างน้อย 1 เดือน - เพิ่มเดือนใหม่ก่อนแล้วค่อยลบเดือนนี้';
        } elseif ($m = $mr->fetch()) {
            $pdo->beginTransaction();
            $pdo->prepare("DELETE FROM notsent_case   WHERE month_id   = ?")->execute([$did]);
            $pdo->prepare("DELETE FROM sync_log       WHERE month_code = ?")->execute([$m['code']]);
            $pdo->prepare("DELETE FROM month_snapshot WHERE month_code = ?")->execute([$m['code']]);
            $pdo->prepare("DELETE FROM claim_data     WHERE month_id   = ?")->execute([$did]);
            $pdo->prepare("DELETE FROM month_summary  WHERE month_id   = ?")->execute([$did]);
            $pdo->prepare("DELETE FROM months         WHERE id         = ?")->execute([$did]);
            $pdo->commit();
            $msg = 'ลบเดือน ' . $m['label'] . ' พร้อมตัวเลขของเดือนนั้นแล้ว';
        } else {
            $msg = 'ไม่เจอเดือนที่จะลบ (อาจมีคนลบไปก่อนแล้ว)';
        }
    } elseif ($act === 'ranges') {
        $up = $pdo->prepare("UPDATE months SET date_from = ?, date_to = ?, period = ? WHERE id = ?");
        foreach (($_POST['from'] ?? []) as $id => $from) {
            $to = $_POST['to'][$id] ?? '';
            $pd = trim($_POST['period'][$id] ?? '');
            $up->execute([trim($from), trim($to), $pd, (int)$id]);
        }
        $msg = 'บันทึกช่วงวันที่แล้ว';
    } elseif ($act === 'addmonth') {
        $code  = trim($_POST['code'] ?? '');
        $label = trim($_POST['label'] ?? '');
        if (preg_match('/^\d{4}-\d{2}$/', $code) && $label !== '') {
            list($f, $t) = ct_default_range($code);
            $ins = $pdo->prepare("INSERT OR IGNORE INTO months (code,label,period,sort_key,date_from,date_to)
                                  VALUES (?,?,?,?,?,?)");
            $ins->execute([$code, $label, trim($_POST['period'] ?? ''), $code, $f, $t]);
            $msg = $ins->rowCount() ? "เพิ่มเดือน $label แล้ว" : "มีเดือน $label อยู่แล้ว";
        } else {
            $msg = 'รหัสเดือนต้องเป็นรูปแบบ 2569-08 และต้องมีชื่อเดือน';
        }
    } elseif ($act === 'sentmap') {
        $rows = [];
        foreach (($_POST['sent'] ?? []) as $sec => $codes) {
            foreach ((array)$codes as $code => $fk) {
                if ($fk === '') continue;
                $rows[] = ['section' => $sec, 'code' => $code, 'fund_key' => $fk];
            }
        }
        ct_save_sent_map($rows);
        $msg = 'บันทึกการจับคู่ช่องทางส่งเบิกแล้ว (' . count($rows) . ' รหัส)';
    } elseif ($act === 'conn') {
        // ค่าเชื่อมต่อ HOSxP - เข้ารหัสเก็บไว้นอกโฟลเดอร์เว็บ ไม่เขียนลงไฟล์ .php
        $cur  = ct_secure_load();
        $pass = (string)($_POST['c_pass'] ?? '');
        $new  = [
            'driver'     => ($_POST['c_driver'] ?? 'pgsql') === 'mysql' ? 'mysql' : 'pgsql',
            'host'       => trim((string)($_POST['c_host'] ?? '')),
            'port'       => (int)($_POST['c_port'] ?? 5432),
            'name'       => trim((string)($_POST['c_name'] ?? '')),
            'user'       => trim((string)($_POST['c_user'] ?? '')),
            // เว้นว่าง = ใช้รหัสเดิม (หน้าเว็บไม่เคยส่งรหัสเดิมออกมาให้เห็น)
            'pass'       => $pass !== '' ? $pass : (string)($cur['pass'] ?? ''),
            'tis620'     => ($_POST['c_tis620'] ?? '0') === '1',
            'timeout_ms' => max(1000, (int)($_POST['c_timeout'] ?? 180000)),
        ];
        if ($new['host'] === '' || $new['name'] === '' || $new['user'] === '') {
            $msg = 'ต้องกรอก IP เครื่องฐานข้อมูล ชื่อฐาน และชื่อผู้ใช้ให้ครบ';
        } else {
            $msg = ct_secure_save($new)
                 ? 'บันทึกค่าเชื่อมต่อแล้ว (เข้ารหัสเก็บไว้นอกโฟลเดอร์เว็บ) - ต้องปิดเปิดเซิร์ฟเวอร์ใหม่ถึงจะมีผลเต็มที่'
                 : 'เขียนไฟล์ค่าเชื่อมต่อไม่สำเร็จ - ตรวจสิทธิ์เขียนโฟลเดอร์ secure\\';
        }
    } elseif ($act === 'passwd') {
        // เปลี่ยนรหัสบัญชี admin ของแอป (ตัวสำรองเวลา HOSxP ล่ม)
        $p1 = (string)($_POST['p1'] ?? '');
        $p2 = (string)($_POST['p2'] ?? '');
        if (strlen($p1) < 8)      $msg = 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัว';
        elseif ($p1 !== $p2)      $msg = 'รหัสผ่านสองช่องไม่ตรงกัน';
        else {
            auth_init()->prepare("UPDATE app_user SET pass_hash = ? WHERE username = 'admin'")
                       ->execute([password_hash($p1, PASSWORD_DEFAULT)]);
            $msg = 'เปลี่ยนรหัสผ่านบัญชี admin แล้ว';
        }
    }
    header('Location: setup.php?msg=' . rawurlencode($msg));
    exit;
}
$msg = $_GET['msg'] ?? '';

// ค่าเชื่อมต่อปัจจุบัน (ถอดรหัสมาเติมในฟอร์ม - ยกเว้นรหัสผ่านที่ไม่ส่งออกหน้าจอ)
$conn = ct_secure_load() + ['driver' => 'pgsql', 'host' => '', 'port' => 5432,
                            'name' => '', 'user' => '', 'pass' => '',
                            'tis620' => false, 'timeout_ms' => 180000];

$probe  = hx_probe();
$months = $pdo->query("SELECT * FROM months ORDER BY sort_key")->fetchAll();
$mapped = $pdo->query("SELECT pttype, fund_key FROM fund_pttype")->fetchAll(PDO::FETCH_KEY_PAIR);

$ptError = '';
$ptList  = [];
$detect  = [];
$fmap    = ['OPD' => [], 'IPD' => [], '_codes' => ['OPD' => [], 'IPD' => []], '_blank' => ['OPD' => [], 'IPD' => []]];
if ($probe['ok']) {
    try {
        $ptList = hx_pttypes();
        $fmap   = hx_pttype_fund_map();
    } catch (Throwable $e) { $ptError = $e->getMessage(); }
    if (isset($_GET['detect'])) $detect = hx_detect_start();
}
$sentMap = ct_sent_map();
$START = ct_data_start();

// บัญชี admin ยังเป็นรหัสตั้งต้นอยู่ไหม (เอาไว้เตือนบนหน้าจอ)
$pwDefault = false;
$row = auth_init()->query("SELECT pass_hash FROM app_user WHERE username = 'admin'")->fetch(PDO::FETCH_ASSOC);
if ($row) $pwDefault = password_verify('claim@1234', $row['pass_hash']);

$ruleSrc = [
    'claim' => 'fdh_claim_status (จองเคลมสำเร็จ ไม่ถูกยกเลิก)',
    'debt'  => 'rcpt_debt (มีใบแจ้งหนี้ในเดือนนั้น)',
    'all'   => 'ovst / ipt ทั้งหมดของกลุ่มสิทธิ',
];
?>
<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ตั้งค่าการดึงข้อมูลจาก HOSxP</title>
<link rel="stylesheet" href="<?= ct_asset('assets/style.css') ?>">
</head>
<body>

<header class="topbar">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>ตั้งค่าการดึงข้อมูลจาก HOSxP</h1>
        <p class="sub">แอปนี้อ่านอย่างเดียว ไม่เขียนอะไรลง HOSxP</p>
      </div>
    </div>
    <div class="topbar-act">
      <a class="btn ghost" href="index.php">กลับหน้าหลัก</a>
      <span class="who"><?= htmlspecialchars(auth_display_name()) ?></span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<main class="wrap">
  <?php if ($msg): ?><p class="flash"><?= htmlspecialchars($msg) ?></p><?php endif; ?>

  <!-- 1) การเชื่อมต่อ -->
  <section class="card">
    <div class="card-head">
      <div>
        <h2>1. การเชื่อมต่อ HOSxP</h2>
        <p class="head-sub">เก็บแบบเข้ารหัสไว้นอกโฟลเดอร์เว็บ ไม่ได้อยู่ในไฟล์ <code>config.php</code> แล้ว</p>
      </div>
      <span class="tag <?= $probe['ok'] ? 's-sent' : 's-cc' ?>"><?= $probe['ok'] ? 'ต่อได้' : 'ต่อไม่ได้' ?></span>
    </div>
    <div class="pad">
      <?php if (function_exists('ct_secure_key_damaged') && ct_secure_key_damaged()): ?>
        <p class="err-box">
          <b>ไฟล์กุญแจ <code>secure\app.key</code> เสียหาย</b> &mdash;
          ค่าเชื่อมต่อที่เข้ารหัสไว้ใน <code>secure\config.enc</code> จึงถอดไม่ได้
          ระบบ<b>ไม่ได้เขียนทับกุญแจเดิม</b> เผื่อยังกู้กลับได้<br>
          ถ้ามีสำเนา <code>app.key</code> ตัวเดิมอยู่ ให้เอามาวางคืนแล้วรีเฟรชหน้านี้ &middot;
          ถ้าไม่มีแล้ว ให้ลบทั้ง <code>app.key</code> และ <code>config.enc</code> ทิ้ง
          แล้วกรอกค่าเชื่อมต่อใหม่ในฟอร์มข้างล่าง (ระบบจะสร้างกุญแจใหม่ให้เอง)
        </p>
      <?php endif; ?>
      <?php if (!$probe['ok']): ?>
        <p class="err-box"><?= htmlspecialchars($probe['error']) ?></p>
      <?php endif; ?>
      <ul class="kv">
        <?php foreach ($probe['info'] as $k => $v): ?>
          <li><span><?= htmlspecialchars($k) ?></span><b><?= htmlspecialchars($v) ?></b></li>
        <?php endforeach; ?>
      </ul>

      <h3 class="sub-h">แก้ค่าเชื่อมต่อ</h3>
      <form method="post">
        <input type="hidden" name="action" value="conn">
        <div class="setgrid">
          <label>ชนิดฐานข้อมูล
            <select name="c_driver">
              <option value="pgsql" <?= $conn['driver'] === 'pgsql' ? 'selected' : '' ?>>PostgreSQL</option>
              <option value="mysql" <?= $conn['driver'] === 'mysql' ? 'selected' : '' ?>>MySQL / MariaDB</option>
            </select>
            <small>HOSxP XE ใช้ได้ทั้งสองแบบ</small>
          </label>
          <label>เครื่องฐานข้อมูล (IP)
            <input type="text" name="c_host" value="<?= htmlspecialchars($conn['host']) ?>" placeholder="192.168.1.100">
          </label>
          <label>พอร์ต
            <input type="number" name="c_port" value="<?= (int)$conn['port'] ?>" min="1" max="65535">
            <small>PostgreSQL 5432 &middot; MySQL 3306</small>
          </label>
          <label>ชื่อฐานข้อมูล
            <input type="text" name="c_name" value="<?= htmlspecialchars($conn['name']) ?>" placeholder="hosxp_db">
          </label>
          <label>ชื่อผู้ใช้
            <input type="text" name="c_user" value="<?= htmlspecialchars($conn['user']) ?>" autocomplete="off">
          </label>
          <label>รหัสผ่าน
            <input type="password" name="c_pass" value="" autocomplete="new-password"
                   placeholder="<?= $conn['pass'] !== '' ? 'ตั้งไว้แล้ว - เว้นว่าง = ใช้ของเดิม' : 'ยังไม่ได้ตั้ง' ?>">
            <small>เว้นว่างไว้ถ้าไม่ต้องการเปลี่ยน &middot; ระบบไม่เคยแสดงรหัสเดิมออกมา</small>
          </label>
          <label>เวลาสูงสุดต่อคิวรี (มิลลิวินาที)
            <input type="number" name="c_timeout" value="<?= (int)$conn['timeout_ms'] ?>" min="1000" step="1000">
            <small>กันคิวรีค้างยาวจนไปกวนงานคนอื่นบนฐาน</small>
          </label>
          <label>แปลงข้อความไทยเอง (TIS-620)
            <select name="c_tis620">
              <option value="0" <?= $conn['tis620'] ? '' : 'selected' ?>>ไม่ต้อง (PostgreSQL)</option>
              <option value="1" <?= $conn['tis620'] ? 'selected' : '' ?>>ต้องแปลง (MySQL tis620)</option>
            </select>
          </label>
        </div>
        <button class="btn dark" type="submit">บันทึกค่าเชื่อมต่อ</button>
      </form>

      <p class="muted" style="margin-top:14px">
        ค่าพวกนี้ถูกเข้ารหัส (AES-256-GCM) เก็บที่ <code><?= htmlspecialchars(ct_secure_conf_file()) ?></code>
        เปิดด้วย Notepad แล้วอ่านไม่ออก และอยู่นอกโฟลเดอร์ที่เว็บเสิร์ฟ จึงโหลดผ่าน URL ไม่ได้<br>
        <b>ที่กันไม่ได้คือ</b> คนที่เข้าถึงเครื่องนี้ได้ทั้งเครื่อง เพราะแอปต้องถอดรหัสเองเพื่อต่อฐาน
        &mdash; ป้องกันจริงต้องคุมสิทธิ์เข้าถึงเครื่องกับโฟลเดอร์ <code>secure\</code> ด้วย
      </p>
    </div>
  </section>

  <!-- 2) ค่าของโรงพยาบาลนี้ -->
  <section class="card">
    <div class="card-head">
      <div>
        <h2>2. ค่าของโรงพยาบาลนี้</h2>
        <p class="head-sub">เอาแอปไปลง รพ. อื่นได้ แก้แค่ค่าเชื่อมต่อใน <code>config.php</code> แล้วมาตั้งค่าหน้านี้</p>
      </div>
    </div>
    <form method="post" class="pad">
      <input type="hidden" name="action" value="settings">

      <div class="setgrid">
        <label>ชื่อโรงพยาบาล
          <input type="text" name="hospital_name" value="<?= htmlspecialchars(ct_setting('hospital_name')) ?>"
                 placeholder="เช่น โรงพยาบาลหาดใหญ่">
          <small>แสดงบนหัวรายงานและตอนพิมพ์</small>
        </label>

        <label>วันเริ่มใช้ HOSxP XE
          <input type="date" name="data_start" id="dataStart" value="<?= htmlspecialchars($START) ?>">
          <small>เดือนที่จบก่อนวันนี้จะดึงอัตโนมัติไม่ได้ (ยังคีย์มือได้) &middot; เว้นว่าง = ไม่กัน</small>
        </label>

        <label>ฐานของ "ยอดเงินทั้งหมดใน HOSxP"
          <select name="amount_basis">
            <option value="total" <?= ct_setting('amount_basis') === 'total' ? 'selected' : '' ?>>ยอดรวมทั้งใบ (sum_price)</option>
            <option value="debt"  <?= ct_setting('amount_basis') === 'debt'  ? 'selected' : '' ?>>เฉพาะยอดลูกหนี้สิทธิ (paidst=02)</option>
          </select>
          <small>ถ้าฐานยังไม่ได้ลง paidst ให้ใช้ยอดรวมทั้งใบ ไม่งั้นจะได้ 0</small>
        </label>

        <label>ยอดรับชำระเงิน นับจาก
          <select name="cash_basis">
            <option value="receipt_total" <?= ct_setting('cash_basis') === 'receipt_total' ? 'selected' : '' ?>>ยอดหน้าใบเสร็จ ทุกวิธีจ่าย (เงินสด+เครดิต+QR)</option>
            <option value="patient_paid"  <?= ct_setting('cash_basis') === 'patient_paid'  ? 'selected' : '' ?>>เฉพาะส่วนที่คนไข้จ่ายเอง (paidst=01)</option>
          </select>
          <small>ยอดหน้าใบเสร็จรวมส่วนที่กองทุนจ่ายไว้ด้วย จึงสูงกว่าเงินที่คนไข้ควักจริง</small>
        </label>

        <label>IPD นับเคสตามวัน
          <select name="ipd_date">
            <option value="dchdate" <?= ct_setting('ipd_date') === 'dchdate' ? 'selected' : '' ?>>วันจำหน่าย (dchdate)</option>
            <option value="regdate" <?= ct_setting('ipd_date') === 'regdate' ? 'selected' : '' ?>>วันรับไว้ (regdate)</option>
          </select>
          <small>ปกติเบิกหลังจำหน่าย จึงใช้วันจำหน่าย</small>
        </label>

        <label>ผู้ใช้ที่เป็นผู้ดูแล
          <input type="text" name="admin_users" value="<?= htmlspecialchars(ct_setting('admin_users')) ?>"
                 placeholder="เช่น mazza, somchai">
          <small>ชื่อผู้ใช้ HOSxP ที่ให้เข้าหน้าตั้งค่าได้ คั่นด้วยจุลภาค &middot;
            บัญชี <code>admin</code> ของแอปเป็นผู้ดูแลอยู่แล้ว &middot;
            คนอื่นจะไม่เห็นปุ่ม "ตั้งค่า" และเปิด setup.php ตรง ๆ ไม่ได้</small>
        </label>

        <label>สิทธิที่ไม่นับทุกกอง (พรบ. / ประกันชีวิต / รัฐวิสาหกิจ)
          <input type="text" name="thirdparty_pttypes"
                 value="<?= htmlspecialchars(ct_setting('thirdparty_pttypes')) ?>"
                 placeholder="เช่น 23,24,71">
          <small>ใส่ <b>รหัสสิทธิของโรงพยาบาลเรา</b> คั่นด้วยจุลภาค &middot;
            ใบไหนมีสิทธิพวกนี้พ่วงอยู่จะถูกตัดออกจากทุกกอง (ต้องเรียกเก็บต้นสังกัด/บริษัทก่อน)
            &middot; ใส่ <code>-</code> ถ้าไม่ต้องการตัดสิทธิไหนเลย &middot;
            <b>รหัสของแต่ละโรงพยาบาลไม่เหมือนกัน</b> ตรวจกับทะเบียนสิทธิของตัวเองก่อนเสมอ</small>
        </label>
      </div>

      <p class="chk">
        <label><input type="checkbox" name="opd_exclude_admitted" value="1"
               <?= ct_setting('opd_exclude_admitted') === '1' ? 'checked' : '' ?>>
          ตัด visit ที่ถูก admit ออกจากฝั่ง OPD (กันนับซ้ำกับ IPD)</label>
      </p>

      <h3 class="sub-h">นิยาม "จำนวนเคสทั้งหมด" ของแต่ละกองทุน</h3>
      <table class="plain narrow">
        <thead><tr><th>กองทุน</th><th>นับเฉพาะเคสที่</th><th>ดูจาก</th></tr></thead>
        <tbody>
        <?php foreach ($FUND as $k => $label): $curRule = ct_case_rule($k); ?>
          <tr>
            <td><b><?= $label ?></b></td>
            <td>
              <select name="rule_<?= $k ?>" data-rule>
                <?php foreach (['claim', 'debt', 'all'] as $r): ?>
                  <option value="<?= $r ?>" <?= $curRule === $r ? 'selected' : '' ?>><?= hx_rule_name($r) ?></option>
                <?php endforeach; ?>
              </select>
            </td>
            <td class="muted src"><?= $ruleSrc[$curRule] ?></td>
          </tr>
        <?php endforeach; ?>
        </tbody>
      </table>

      <button class="btn dark" type="submit">บันทึกการตั้งค่า</button>
    </form>

    <div class="pad detect-box">
      <b>ไม่รู้ว่าเริ่มใช้ HOSxP XE วันไหน?</b>
      <a class="btn plain" href="setup.php?detect=1#detect">ตรวจหาจากฐานให้</a>
      <?php if (isset($_GET['detect'])): ?>
        <div id="detect">
          <?php if (!$detect): ?>
            <p class="muted">หาไม่เจอ (ตารางที่ใช้ตรวจยังว่าง) ต้องถามทีมที่ติดตั้งเอาครับ</p>
          <?php else: ?>
            <p class="muted">วันแรกสุดที่พบในแต่ละตาราง &mdash; ตารางพวกนี้เกิดตอนใช้งานจริง ไม่ใช่ข้อมูลที่ migrate เข้ามา กดเพื่อใส่ในช่องด้านบน</p>
            <p class="detect-list">
            <?php foreach ($detect as $label => $d): ?>
              <button type="button" class="btn plain pick" data-d="<?= htmlspecialchars($d) ?>">
                <?= htmlspecialchars($d) ?> <span class="muted"><?= htmlspecialchars($label) ?></span>
              </button>
            <?php endforeach; ?>
            </p>
          <?php endif; ?>
        </div>
      <?php endif; ?>
    </div>
  </section>

  <!-- 3) ช่วงวันที่ -->
  <section class="card">
    <div class="card-head">
      <div>
        <h2>3. ช่วงวันที่ของแต่ละเดือน</h2>
        <p class="head-sub">ใช้เป็นเงื่อนไขวันที่ตอนดึงข้อมูล (ค.ศ. ปีเดียวกับที่เก็บใน HOSxP)
           <?= $START !== '' ? '&mdash; นับเฉพาะตั้งแต่ <b>' . htmlspecialchars($START) . '</b> เป็นต้นไป' : '' ?></p>
      </div>
    </div>
    <form method="post" class="pad">
      <input type="hidden" name="action" value="ranges">
      <table class="plain">
        <thead><tr><th>เดือน</th><th>ตั้งแต่</th><th>ถึง</th><th>ข้อความบนหัวรายงาน</th><th>ดึงอัตโนมัติ</th><th>ลบ</th></tr></thead>
        <tbody>
        <?php foreach ($months as $m):
          $old = ($START !== '' && $m['date_to'] !== '' && $m['date_to'] < $START);
          $cut = (!$old && $START !== '' && $m['date_from'] !== '' && $m['date_from'] < $START); ?>
          <tr>
            <td><b><?= htmlspecialchars($m['label']) ?></b></td>
            <td><input type="date" name="from[<?= $m['id'] ?>]" value="<?= htmlspecialchars($m['date_from']) ?>"></td>
            <td><input type="date" name="to[<?= $m['id'] ?>]" value="<?= htmlspecialchars($m['date_to']) ?>"></td>
            <td><input type="text" name="period[<?= $m['id'] ?>]" value="<?= htmlspecialchars($m['period']) ?>" size="24"></td>
            <td class="muted">
              <?php if ($old): ?>ไม่ได้ (ระบบเดิม ต้องคีย์มือ)
              <?php elseif ($cut): ?>ได้ แต่ตัดให้เริ่ม <?= htmlspecialchars($START) ?>
              <?php else: ?>ได้<?php endif; ?>
            </td>
            <td>
              <?php /* ปุ่มลบอยู่ในฟอร์มเดียวกับ "บันทึกช่วงวันที่" (ฟอร์มซ้อนฟอร์มไม่ได้)
                       ตัวแยกคือ name="del" ที่ติดไปกับปุ่มที่กดเท่านั้น */ ?>
              <button class="btn mini plain" type="submit" name="del" value="<?= $m['id'] ?>"
                      onclick="return confirm('ลบเดือน <?= htmlspecialchars($m['label'], ENT_QUOTES) ?> ทิ้ง?\n\nตัวเลขทุกกองทุนของเดือนนี้จะหายไปด้วย เอากลับไม่ได้\n(ถ้าเป็นเดือนที่ดึงจาก HOSxP เพิ่มเดือนใหม่แล้วกด sync ใหม่ได้)');">ลบเดือนนี้</button>
            </td>
          </tr>
        <?php endforeach; ?>
        </tbody>
      </table>
      <button class="btn dark" type="submit">บันทึกช่วงวันที่</button>
    </form>

    <form method="post" class="pad addmonth">
      <input type="hidden" name="action" value="addmonth">
      <b>เพิ่มเดือนใหม่</b>
      <input type="text" name="code"   placeholder="2569-09" size="9" required pattern="\d{4}-\d{2}">
      <input type="text" name="label"  placeholder="ก.ย. 69" size="9" required>
      <input type="text" name="period" placeholder="1 - 30 ก.ย. 2569" size="20">
      <button class="btn dark" type="submit">เพิ่ม</button>
      <span class="muted">ใส่ปี พ.ศ. ระบบจะคำนวณช่วงวันที่ ค.ศ. ให้เอง แก้ทีหลังได้</span>
    </form>
  </section>

  <!-- 4) ช่องทางส่งเบิก -> กองทุน -->
  <section class="card">
    <div class="card-head">
      <div>
        <h2>4. ช่องทางส่งเบิก เข้ากองทุน</h2>
        <p class="head-sub">แอปอ่านกองทุนจาก <code>pttype.sent_opd</code> / <code>pttype.sent_ipd</code> ที่ตั้งไว้ใน HOSxP
          แล้วแปลงรหัสช่องทางเป็นกองทุนตามตารางนี้ &mdash; ตั้งสิทธิเพิ่มใน HOSxP เมื่อไหร่ แอปเห็นทันที ไม่ต้องมาแก้ที่นี่</p>
      </div>
    </div>

    <?php if ($ptError): ?>
      <div class="pad"><p class="err-box"><?= htmlspecialchars($ptError) ?></p></div>
    <?php elseif (!$ptList): ?>
      <div class="pad"><p class="muted">ยังต่อฐานไม่ได้ จึงยังอ่านช่องทางส่งเบิกไม่ได้</p></div>
    <?php else: ?>
      <form method="post" class="pad">
        <input type="hidden" name="action" value="sentmap">
        <?php foreach (['OPD', 'IPD'] as $sec):
          $col   = $sec === 'OPD' ? 'sent_opd' : 'sent_ipd';
          $codes = $fmap['_codes'][$sec];
          ksort($codes);
          // เผื่อรหัสที่เคยจับคู่ไว้ แต่ตอนนี้ยังไม่มีสิทธิไหนใช้
          foreach ($sentMap[$sec] as $c => $fk) if (!isset($codes[$c])) $codes[$c] = 0;
          $done  = count($ptList) - count($fmap['_blank'][$sec]);
          $pctDone = count($ptList) ? $done * 100 / count($ptList) : 0; ?>
          <h3 class="sub-h"><?= $sec ?> &mdash; <code><?= $col ?></code></h3>
          <p class="muted">ตั้งค่าใน HOSxP แล้ว <b><?= number_format($done) ?></b> จาก <?= number_format(count($ptList)) ?> สิทธิ
            (<?= number_format($pctDone, 1) ?>%) &middot; ที่เหลือจะยังไม่ถูกนับเข้าตาราง</p>
          <?php if (!$codes): ?>
            <p class="muted">ยังไม่มีสิทธิไหนตั้ง <code><?= $col ?></code> ไว้เลย</p>
          <?php else: ?>
            <table class="plain narrow">
              <thead><tr><th>รหัสช่องทาง</th><th class="n">ใช้อยู่กี่สิทธิ</th><th>นับเข้ากองทุน</th></tr></thead>
              <tbody>
              <?php foreach ($codes as $c => $n): ?>
                <tr>
                  <td class="mono"><b><?= htmlspecialchars($c) ?></b></td>
                  <td class="n <?= $n ? '' : 'muted' ?>"><?= $n ? number_format($n) : 'ไม่มีสิทธิใช้แล้ว' ?></td>
                  <td>
                    <select name="sent[<?= $sec ?>][<?= htmlspecialchars($c) ?>]">
                      <option value="">- ไม่นับ -</option>
                      <?php foreach ($FUND as $k => $label): ?>
                        <option value="<?= $k ?>" <?= (($sentMap[$sec][$c] ?? '') === $k) ? 'selected' : '' ?>><?= $label ?></option>
                      <?php endforeach; ?>
                    </select>
                  </td>
                </tr>
              <?php endforeach; ?>
              </tbody>
            </table>
          <?php endif; ?>
        <?php endforeach; ?>
        <button class="btn dark" type="submit">บันทึกการจับคู่ช่องทาง</button>
      </form>

      <div class="pad">
        <details>
          <summary class="sum-toggle">ดูสิทธิที่ยังไม่ได้ตั้ง sent_opd / sent_ipd (<?= count($fmap['_blank']['OPD']) ?> / <?= count($fmap['_blank']['IPD']) ?>)</summary>
          <div class="scroll-box" style="margin-top:12px">
            <table class="plain">
              <thead><tr><th>รหัส</th><th>ชื่อสิทธิ</th><th>hipdata</th><th>sent_opd</th><th>sent_ipd</th></tr></thead>
              <tbody>
              <?php foreach ($ptList as $p):
                if ($p['sent_opd'] !== '' && $p['sent_ipd'] !== '') continue; ?>
                <tr>
                  <td class="mono"><?= htmlspecialchars((string)$p['pttype']) ?></td>
                  <td><?= htmlspecialchars((string)$p['name']) ?></td>
                  <td class="mono muted"><?= htmlspecialchars(trim((string)$p['hipdata_code'])) ?></td>
                  <td class="mono"><?= $p['sent_opd'] !== '' ? htmlspecialchars($p['sent_opd']) : '<span class="muted">-</span>' ?></td>
                  <td class="mono"><?= $p['sent_ipd'] !== '' ? htmlspecialchars($p['sent_ipd']) : '<span class="muted">-</span>' ?></td>
                </tr>
              <?php endforeach; ?>
              </tbody>
            </table>
          </div>
        </details>
      </div>
    <?php endif; ?>
  </section>

  <!-- 5) บัญชี admin ของแอป -->
  <section class="card">
    <div class="card-head">
      <div>
        <h2>5. บัญชี admin ของแอป</h2>
        <p class="head-sub">ทุกคนล็อกอินด้วยบัญชี HOSxP ได้อยู่แล้ว &mdash;
          บัญชีนี้มีไว้เป็นตัวสำรอง เผื่อ HOSxP ล่มแล้วเข้าระบบไม่ได้เลย</p>
      </div>
      <span class="tag <?= $pwDefault ? 's-cc' : 's-pass' ?>">
        <?= $pwDefault ? 'ยังเป็นรหัสตั้งต้น' : 'เปลี่ยนรหัสแล้ว' ?></span>
    </div>
    <form method="post" class="pad">
      <input type="hidden" name="action" value="passwd">
      <?php if ($pwDefault): ?>
        <p class="err-box">บัญชี <code>admin</code> ยังใช้รหัสตั้งต้น <code>claim@1234</code> อยู่
          &mdash; เปลี่ยนก่อนเอาไปให้คนอื่นใช้</p>
      <?php endif; ?>
      <div class="setgrid">
        <label>รหัสผ่านใหม่
          <input type="password" name="p1" autocomplete="new-password" minlength="8" required>
          <small>อย่างน้อย 8 ตัว</small>
        </label>
        <label>พิมพ์รหัสผ่านใหม่อีกครั้ง
          <input type="password" name="p2" autocomplete="new-password" minlength="8" required>
        </label>
      </div>
      <button class="btn dark" type="submit">เปลี่ยนรหัสผ่าน admin</button>
    </form>
  </section>

  <p class="stamp">ตั้งค่าเสร็จแล้วกลับไปหน้าหลัก แล้วกด "ดึงจาก HOSxP"</p>
</main>

<script>
// กดวันที่ที่ตรวจเจอ -> ใส่ในช่อง "วันเริ่มใช้ HOSxP XE"
document.querySelectorAll('.pick').forEach(function (b) {
  b.addEventListener('click', function () {
    var el = document.getElementById('dataStart');
    if (el) { el.value = b.dataset.d; el.focus(); el.scrollIntoView({block: 'center'}); }
  });
});

// เปลี่ยนนิยามการนับ -> อัปเดตคำอธิบาย "ดูจาก" ให้ตรง
var RULE_SRC = <?= json_encode($ruleSrc, JSON_UNESCAPED_UNICODE) ?>;
document.querySelectorAll('select[data-rule]').forEach(function (s) {
  s.addEventListener('change', function () {
    var td = s.closest('tr').querySelector('.src');
    if (td) td.textContent = RULE_SRC[s.value] || '';
  });
});

</script>
</body>
</html>
