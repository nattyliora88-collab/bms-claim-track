<?php
/**
 * import.php - นำเข้าไฟล์ที่ส่งเบิกออกไปแล้ว
 *
 * มีไว้สำหรับกองทุนที่โปรแกรมส่งเบิกไม่เขียน log กลับเข้า HOSxP
 * (อปท. ส่งด้วยโปรแกรม e-Claim ของ HOSxP ซึ่ง export เป็นไฟล์อย่างเดียว
 *  ตรวจทุกตารางในฐานแล้วไม่มีที่ไหนเก็บว่าส่งอะไรไปบ้าง)
 *
 * เก็บเนื้อไฟล์ต้นฉบับไว้ด้วย เพื่อให้ย้อนกลับไปสอบทานได้ว่าเลขมาจากไฟล์ไหน
 */
/**
 * หน้านี้ยังต้องจับคู่ไฟล์ที่นำเข้ากับ HOSxP (ct_import_status) ซึ่งอาจนานถ้าไฟล์เยอะ
 * php.ini บางเครื่องตั้ง max_execution_time = 60 -> หน้าขาว ไม่มีข้อความบอกอะไรเลย
 */
@set_time_limit(0);

require_once __DIR__ . "/lib/auth.php";
auth_require();
require_once __DIR__ . '/lib/compute.php';

$pdo = ct_db();
$msg = '';
$err = '';

// ---------- ลบไฟล์ที่นำเข้า ----------
if (($_POST['action'] ?? '') === 'delete' && !empty($_POST['id'])) {
    $st = $pdo->prepare("SELECT file_name FROM eclaim_batch WHERE id = ?");
    $st->execute([(int)$_POST['id']]);
    $name = $st->fetchColumn();
    if ($name !== false) {
        $pdo->prepare("DELETE FROM eclaim_row WHERE batch_id = ?")->execute([(int)$_POST['id']]);
        $pdo->prepare("DELETE FROM eclaim_batch WHERE id = ?")->execute([(int)$_POST['id']]);
        $msg = 'ลบไฟล์ "' . $name . '" ออกแล้ว &mdash; กด "ดึงจาก HOSxP" อีกครั้งเพื่อให้ตัวเลขอัปเดต';
    }
}

// ---------- นำเข้า ----------
if (($_POST['action'] ?? '') === 'import') {
    $fundKey = (string)($_POST['fund_key'] ?? '');
    $section = ($_POST['section'] ?? 'OPD') === 'IPD' ? 'IPD' : 'OPD';
    // PAT = จับคู่ด้วย HN รายคน · VN = ราย visit (OPD) · AN = ราย admission (IPD)
    $kind    = in_array($_POST['file_kind'] ?? 'PAT', ['VN', 'AN', 'PAT'], true)
             ? (string)$_POST['file_kind'] : 'PAT';
    $name    = trim((string)($_POST['file_name'] ?? ''));
    $note    = trim((string)($_POST['note'] ?? ''));
    $raw     = (string)($_POST['content'] ?? '');

    if (!empty($_FILES['upload']['tmp_name']) && is_uploaded_file($_FILES['upload']['tmp_name'])) {
        $raw  = (string)file_get_contents($_FILES['upload']['tmp_name']);
        $name = $name !== '' ? $name : (string)$_FILES['upload']['name'];
    }
    // ไฟล์ e-Claim เป็น TIS-620 แปลงเป็น UTF-8 ก่อนเก็บ ไม่งั้นชื่อไทยเพี้ยน
    if ($raw !== '' && !mb_check_encoding($raw, 'UTF-8')) {
        $conv = @iconv('TIS-620', 'UTF-8//IGNORE', $raw);
        if ($conv !== false) $raw = $conv;
    }

    $colHn  = max(1, (int)($_POST['col_hn']  ?? 2));
    $colPid = (int)($_POST['col_pid'] ?? 10);
    $colVn  = (int)($_POST['col_vn']  ?? 0);
    // IPD.txt ของชุด e-Claim: HN|AN|DATEADM|... -> AN อยู่คอลัมน์ที่ 2
    $colAn  = (int)($_POST['col_an']  ?? 0);

    if (!isset(ct_import_funds()[$fundKey])) {
        $err = 'ยังไม่ได้เลือกกองทุน';
    } elseif (trim($raw) === '') {
        $err = 'ยังไม่มีข้อมูล &mdash; เลือกไฟล์ หรือวางเนื้อไฟล์ลงในช่องข้างล่าง';
    } else {
        $rows = [];
        foreach (preg_split('/\r\n|\r|\n/', $raw) as $line) {
            if (trim($line) === '') continue;
            $f  = explode('|', $line);
            $hn = trim($f[$colHn - 1] ?? '');
            $vn = $colVn > 0 ? trim($f[$colVn - 1] ?? '') : '';
            $an = $colAn > 0 ? trim($f[$colAn - 1] ?? '') : '';
            // ข้ามบรรทัดหัวตาราง (HN|AN|DATEADM|...) ที่ไฟล์ HOSxP ใส่มาให้
            if (strcasecmp($hn, 'HN') === 0) continue;
            if ($hn === '' && $vn === '' && $an === '') continue;
            $rows[] = ['hn' => $hn, 'vn' => $vn, 'an' => $an,
                       'pid' => $colPid > 0 ? trim($f[$colPid - 1] ?? '') : ''];
        }
        if (!$rows) {
            $err = 'อ่านไฟล์ไม่ได้เลยสักบรรทัด &mdash; ตรวจว่าคั่นด้วย | และเลขคอลัมน์ถูกต้องไหม';
        } else {
            $pdo->beginTransaction();
            $pdo->prepare("INSERT INTO eclaim_batch
                    (fund_key, section, file_name, file_kind, note, row_count, raw, imported_at)
                    VALUES (?,?,?,?,?,?,?, datetime('now','localtime'))")
                ->execute([$fundKey, $section, $name !== '' ? $name : 'วางข้อมูลเอง',
                           $kind, $note, count($rows), $raw]);
            $bid = (int)$pdo->lastInsertId();
            $ins = $pdo->prepare("INSERT INTO eclaim_row (batch_id, hn, pid, vn, an) VALUES (?,?,?,?,?)");
            foreach ($rows as $r) $ins->execute([$bid, $r['hn'], $r['pid'], $r['vn'], $r['an']]);
            $pdo->commit();
            $msg = 'นำเข้า ' . number_format(count($rows)) . ' บรรทัดแล้ว'
                 . ' &mdash; กด "ดึงจาก HOSxP" เพื่อให้ตัวเลขบนหน้าหลักอัปเดต';
        }
    }
}

$batches = $pdo->query("SELECT * FROM eclaim_batch ORDER BY id DESC")->fetchAll();

// จับคู่ให้ดูว่าไฟล์ที่นำเข้าไปแล้วตรงกับกี่เคสในเดือนล่าสุด
$preview = [];
// เดือนที่ครอบวันนี้ (ไม่ใช่เดือนท้ายสุดในตาราง ซึ่งเป็นเดือนอนาคตที่ยังว่าง)
$m = ct_month_for($pdo, date('Y-m-d'));
$dbSource = [];   // กองที่ดึงจากฐานได้แล้ว -> ไฟล์ที่นำเข้าไว้จะถูกเอาไปรวมกับของฐาน
if ($m && $batches) {
    try {
        $preview = ct_import_status($pdo, $m['date_from'], $m['date_to']);
    }
    catch (Throwable $e) { $err = $err ?: 'ต่อ HOSxP ไม่ได้: ' . $e->getMessage(); }

    /**
     * ป้าย "รวมกับที่ดึงจากฐาน" - เดิมเรียก hx_status_sources() ซึ่งยิงคิวรีหนักครบทุกกอง
     * 28 ก.ย. 2569 พอเพิ่มแหล่งข้อมูลจาก HOSxP เข้าไป ขั้นนั้นโตเป็น ~88 วินาที
     * หน้านำเข้าเลยค้างจนตาย (Maximum execution time exceeded) ทั้งที่เอาไปใช้แค่ป้ายเดียว
     * เปลี่ยนมาดูจากค่าที่ sync เก็บไว้แทน - ได้คำตอบเดียวกันแต่ไม่ต้องแตะ HOSxP เลย
     */
    $st = $pdo->prepare("SELECT f.code FROM claim_data c JOIN funds f ON f.id = c.fund_id
                         WHERE c.month_id = ? AND c.cases_sent > 0");
    $st->execute([$m['id']]);
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $fc) $dbSource[$fc] = true;
}
$fundName = [];
foreach ($pdo->query("SELECT code, name FROM funds")->fetchAll() as $f) $fundName[$f['code']] = $f['name'];
?>
<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>นำเข้าไฟล์ที่ส่งเบิกไปแล้ว</title>
<link rel="stylesheet" href="<?= ct_asset('assets/style.css') ?>">
</head>
<body>

<header class="topbar">
  <div class="wrap topbar-in">
    <div class="brand">
      <div class="brand-mark">CT</div>
      <div>
        <h1>นำเข้าไฟล์ที่ส่งเบิกไปแล้ว</h1>
        <p class="sub">สำหรับกองทุนที่โปรแกรมส่งเบิกไม่เขียนผลกลับเข้า HOSxP</p>
      </div>
    </div>
    <div class="topbar-act">
      <a class="btn ghost" href="index.php">กลับหน้าหลัก</a>
      <a class="btn ghost" href="sync.php">ดึงจาก HOSxP</a>
      <?php if (ct_is_admin()): ?><a class="btn ghost" href="setup.php">ตั้งค่า</a><?php endif; ?>
      <span class="who"><?= htmlspecialchars(auth_display_name()) ?></span>
      <a class="btn ghost" href="login.php?logout=1">ออกจากระบบ</a>
    </div>
  </div>
</header>

<main class="wrap">
  <?php if ($msg): ?><p class="flash"><?= $msg ?></p><?php endif; ?>
  <?php if ($err): ?><p class="err-box"><?= $err ?></p><?php endif; ?>

  <section class="card">
    <div class="card-head">
      <div>
        <h2>ทำไมกองนี้ต้องนำเข้าเอง</h2>
        <p class="head-sub">ข้าราชการกับประกันสังคมมีตาราง staging ใน HOSxP ระบบดึงเองได้ แต่ อปท. ไม่มี</p>
      </div>
    </div>
    <div class="pad">
      <p class="muted">อปท. ส่งด้วยโปรแกรม e-Claim ซึ่ง export เป็นไฟล์อย่างเดียว
        ไม่ได้เขียนกลับเข้าฐาน (ค้นทุกตารางในฐานแล้วไม่เจอที่ไหนเก็บไว้เลย)
        จึงต้องเอาไฟล์ที่ส่งไปแล้วมาใส่ตรงนี้ ระบบจะเก็บเนื้อไฟล์ไว้ทั้งดุ้น
        ย้อนไปสอบทานได้ว่าเลขที่เห็นมาจากไฟล์ไหน นำเข้าวันไหน</p>
      <p class="muted"><b>แฟ้ม PAT</b> เป็นรายชื่อคนไข้ ไม่มีเลข visit ระบบจะถือว่า
        <u>ทุก visit ของคนเหล่านั้น</u> ในกองทุนและช่วงเดือนนั้นส่งไปแล้ว &mdash;
        ถ้ามี<b>แฟ้มรายวิสิต</b> (มีคอลัมน์ vn) ให้ใช้ตัวนั้นแทน จะตรงเป๊ะไม่ต้องเดา</p>
    </div>
  </section>

  <section class="card">
    <div class="card-head">
      <div>
        <h2>นำเข้าไฟล์</h2>
        <p class="head-sub">ไฟล์ e-Claim คั่นด้วยเครื่องหมาย <code>|</code> บรรทัดละ 1 เคส</p>
      </div>
    </div>
    <form method="post" enctype="multipart/form-data" class="pad">
      <input type="hidden" name="action" value="import">
      <div class="setgrid">
        <label>กองทุน
          <select name="fund_key" required>
            <?php foreach (ct_import_funds() as $k => $v): ?>
              <option value="<?= $k ?>"<?= $k === 'lgo' ? ' selected' : '' ?>><?= htmlspecialchars($v) ?></option>
            <?php endforeach; ?>
          </select>
          <small>กองที่ดึงจากฐานได้อยู่แล้วจะใช้ของฐานก่อน ไฟล์นี้ไม่ไปทับ</small>
        </label>

        <label>ผู้ป่วย
          <select name="section">
            <option value="OPD">OPD</option>
            <option value="IPD">IPD</option>
          </select>
        </label>

        <label>ชนิดไฟล์
          <select name="file_kind" id="fkind">
            <option value="PAT">แฟ้มรายคน (PAT) &mdash; จับคู่ด้วย HN</option>
            <option value="VN">แฟ้มรายวิสิต (OPD.txt) &mdash; จับคู่ด้วย VN</option>
            <option value="AN">แฟ้มผู้ป่วยใน (IPD.txt) &mdash; จับคู่ด้วย AN</option>
          </select>
          <small>รายวิสิต/ราย admission แม่นกว่า เพราะรู้ว่าส่งเคสไหนไปบ้างจริง ๆ</small>
        </label>

        <label>ชื่อไฟล์ / รอบที่ส่ง
          <input type="text" name="file_name" placeholder="เช่น PAT ส.ค. 69 รอบ 1">
          <small>เว้นว่างได้ ถ้าเลือกไฟล์จะใช้ชื่อไฟล์เอง</small>
        </label>

        <label>คอลัมน์ที่เป็น HN
          <input type="number" name="col_hn" value="2" min="1">
          <small>นับจาก 1 &middot; แฟ้ม PAT ของ HOSxP อยู่ช่องที่ 2</small>
        </label>

        <label>คอลัมน์ที่เป็นเลขบัตรประชาชน
          <input type="number" name="col_pid" value="10" min="0">
          <small>0 = ไม่มี &middot; เก็บไว้เผื่อสอบทานย้อนหลัง</small>
        </label>

        <label>คอลัมน์ที่เป็น VN
          <input type="number" name="col_vn" value="0" min="0">
          <small>0 = ไม่มี (แฟ้ม PAT ไม่มี vn)</small>
        </label>

        <label>คอลัมน์ที่เป็น AN
          <input type="number" name="col_an" value="0" min="0">
          <small>0 = ไม่มี &middot; แฟ้ม IPD.txt ของ HOSxP อยู่ช่องที่ 2 (HN|AN|DATEADM|...)</small>
        </label>

        <label>หมายเหตุ
          <input type="text" name="note" placeholder="เช่น ส่งเมื่อ 25 ส.ค. 69">
        </label>

        <label>เลือกไฟล์จากเครื่อง
          <input type="file" name="upload">
          <small>รองรับ TIS-620 แปลงเป็น UTF-8 ให้เอง</small>
        </label>
      </div>

      <label class="sub-h" for="content">หรือวางเนื้อไฟล์ลงตรงนี้</label>
      <textarea id="content" name="content" rows="8" class="paste"
        placeholder="10682|490002117|90|11|19800423|2|2|201|099|3909800405964|..."></textarea>

      <button class="btn dark" type="submit">นำเข้า</button>
    </form>
  </section>

<?php if ($batches): ?>
  <section class="card">
    <div class="card-head">
      <div>
        <h2>ไฟล์ที่นำเข้าแล้ว</h2>
        <p class="head-sub">ลบได้ ถ้าลบแล้วต้องกด "ดึงจาก HOSxP" ใหม่ ตัวเลขถึงจะเปลี่ยน</p>
      </div>
    </div>
    <div class="pad">
      <table class="plain">
        <thead><tr>
          <th>กองทุน</th><th>จับคู่ด้วย</th><th>ชื่อไฟล์</th>
          <th class="n">บรรทัด</th><th>นำเข้าเมื่อ</th><th>หมายเหตุ</th><th></th>
        </tr></thead>
        <tbody>
        <?php foreach ($batches as $b): ?>
          <tr>
            <td><?= htmlspecialchars((ct_import_funds()[$b['fund_key']] ?? $b['fund_key']) . ' ' . $b['section']) ?></td>
            <td><?= $b['file_kind'] === 'VN' ? 'VN (รายวิสิต)' : 'HN (รายคน)' ?></td>
            <td><?= htmlspecialchars($b['file_name']) ?></td>
            <td class="n"><?= number_format((int)$b['row_count']) ?></td>
            <td class="muted"><?= htmlspecialchars($b['imported_at']) ?></td>
            <td class="muted"><?= htmlspecialchars($b['note']) ?></td>
            <td class="n">
              <form method="post" onsubmit="return confirm('ลบไฟล์นี้ออกจากระบบ?')">
                <input type="hidden" name="action" value="delete">
                <input type="hidden" name="id" value="<?= (int)$b['id'] ?>">
                <button class="btn mini plain" type="submit">ลบ</button>
              </form>
            </td>
          </tr>
        <?php endforeach; ?>
        </tbody>
      </table>
    </div>
  </section>
<?php endif; ?>

<?php if ($preview && $m): ?>
  <section class="card">
    <div class="card-head">
      <div>
        <h2>จับคู่กับ HOSxP ได้เท่าไหร่</h2>
        <p class="head-sub">เดือน <?= htmlspecialchars($m['label']) ?>
          (<?= htmlspecialchars($m['date_from']) ?> ถึง <?= htmlspecialchars($m['date_to']) ?>)</p>
      </div>
    </div>
    <div class="pad">
      <table class="plain narrow">
        <thead><tr>
          <th>กองทุน</th><th class="n">บรรทัดในไฟล์</th><th class="n">คนที่มี visit ในเดือนนี้</th>
          <th class="n">นับเป็นส่งเบิก</th><th class="n">ยอดเงิน</th>
        </tr></thead>
        <tbody>
        <?php foreach ($preview as $fcode => $s):
          $merged = isset($dbSource[$fcode]); ?>
          <tr>
            <td><?= htmlspecialchars($fundName[$fcode] ?? $fcode) ?>
              <?php if ($merged): ?><span class="muted">&mdash; รวมกับที่ดึงจากฐาน</span><?php endif; ?></td>
            <td class="n"><?= number_format((int)$s['import_rows']) ?></td>
            <td class="n"><?= number_format((int)$s['matched_keys']) ?></td>
            <td class="n"><b><?= number_format((int)$s['cases_sent']) ?></b></td>
            <td class="n"><?= number_format((float)$s['amount_sent'], 2) ?></td>
          </tr>
        <?php endforeach; ?>
        </tbody>
      </table>
      <p class="muted">ตัวเลขนี้จะไปอยู่ในช่อง "ส่งเบิก" และ "ส่งแล้วรอตรวจสอบ" ของกองทุนนั้น
        เพราะไฟล์ที่ export ออกไปไม่มีผลตอบกลับจาก สปสช. ติดมาด้วย ยังบอกไม่ได้ว่าผ่านหรือไม่ผ่าน</p>
      <?php
      $ov = array_keys(array_intersect_key($preview, $dbSource));
      if ($ov): ?>
        <p class="muted">กองที่ขึ้นว่า <b>"รวมกับที่ดึงจากฐาน"</b> จะเอา 2 ทางมานับรวมกัน
          &mdash; รอบที่ส่งผ่านแอป (บันทึกไว้ที่ <code>ovst_eclaim_sent_ma</code> รู้ถึงรายวิสิต
          และมีผลตอบกลับ) กับรอบที่ส่งด้วยโปรแกรมอื่นซึ่งไม่ได้บันทึกลงฐาน (มาจากไฟล์นี้)
          เคสที่อยู่ทั้ง 2 ทางนับครั้งเดียว ไม่ซ้ำ</p>
      <?php endif; ?>
    </div>
  </section>
<?php endif; ?>
</main>

<script>
// เลือกชนิดแฟ้ม -> เติมเลขคอลัมน์ที่ HOSxP ใช้จริงให้เลย จะได้ไม่ต้องนับเอง
//   OPD.txt : HN|VN|... -> vn ช่องที่ 2
//   IPD.txt : HN|AN|... -> an ช่องที่ 2
document.getElementById('fkind').addEventListener('change', function () {
  var vn   = document.querySelector('input[name=col_vn]');
  var an   = document.querySelector('input[name=col_an]');
  var sec  = document.querySelector('select[name=section]');
  if (this.value === 'VN') { vn.value = '2'; an.value = '0'; sec.value = 'OPD'; vn.focus(); }
  if (this.value === 'AN') { an.value = '2'; vn.value = '0'; sec.value = 'IPD'; an.focus(); }
  if (this.value === 'PAT') { vn.value = '0'; an.value = '0'; }
});
</script>
</body>
</html>
