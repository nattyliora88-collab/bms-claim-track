<?php
/**
 * login.php - เข้าสู่ระบบด้วยบัญชี HOSxP (user/รหัสเดียวกับที่ใช้เข้า HOSxP)
 * มีบัญชีของแอปเองเป็นตัวสำรอง เผื่อ HOSxP ล่ม (ดูที่ lib/auth.php)
 */
require_once __DIR__ . '/lib/auth.php';

if (isset($_GET['logout'])) { auth_logout(); header('Location: login.php'); exit; }

$back = (string)($_REQUEST['back'] ?? 'index.php');
// กันพาไปเว็บนอก - รับเฉพาะ path ในแอปนี้
if ($back === '' || $back[0] !== '/' && !preg_match('~^[A-Za-z0-9_.\-]+\.php~', $back)) $back = 'index.php';
if (preg_match('~^//~', $back)) $back = 'index.php';

if (auth_user()) { header('Location: ' . $back); exit; }

$err = '';
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    if (auth_login((string)($_POST['username'] ?? ''), (string)($_POST['password'] ?? ''))) {
        header('Location: ' . $back);
        exit;
    }
    $err = 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง';
}
$notice = isset($_GET['timeout']) ? 'ไม่ได้ใช้งานนาน ระบบออกให้อัตโนมัติ เข้าใหม่อีกครั้งครับ' : '';
$hosp   = ct_setting('hospital_name');
?>
<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>เข้าสู่ระบบ &middot; ติดตามการส่งเบิกตามกองทุน</title>
<link rel="stylesheet" href="<?= ct_asset('assets/style.css') ?>">
</head>
<body class="loginbody">
<main class="loginwrap">
  <form class="logincard" method="post">
    <input type="hidden" name="back" value="<?= htmlspecialchars($back) ?>">
    <div class="logintop">
      <div class="brand-mark">CT</div>
      <h1>ติดตามการส่งเบิกตามกองทุน</h1>
      <p><?= htmlspecialchars($hosp !== '' ? $hosp : 'เข้าสู่ระบบ') ?></p>
    </div>
    <div class="loginbody-in">
      <?php if ($notice): ?><p class="flash"><?= htmlspecialchars($notice) ?></p><?php endif; ?>
      <?php if ($err): ?><p class="err-box"><?= htmlspecialchars($err) ?></p><?php endif; ?>

      <label class="loginfield">ชื่อผู้ใช้
        <input type="text" name="username" autocomplete="username" autofocus required>
        <small>ใช้บัญชีเดียวกับที่เข้า HOSxP ได้เลย</small>
      </label>

      <label class="loginfield">รหัสผ่าน
        <input type="password" name="password" autocomplete="current-password" required>
      </label>

      <button class="btn dark loginbtn" type="submit">เข้าสู่ระบบ</button>
      <p class="loginnote">ระบบนี้มีตัวเลขการเงินของโรงพยาบาล เข้าเฉพาะเจ้าหน้าที่ที่ได้รับอนุญาต</p>
    </div>
  </form>
</main>
</body>
</html>
