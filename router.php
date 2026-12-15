<?php
/**
 * router.php - ตัวกรองคำขอของเว็บเซิร์ฟเวอร์ในตัว PHP (php -S ... router.php)
 *
 * ทำไมต้องมี: php -S เสิร์ฟ "ทุกไฟล์" ที่อยู่ใต้ -t
 * เปิด http://host:8090/data/claim_track.sqlite แล้วโหลดฐานทั้งก้อนได้เลย
 * (ตัวเลขการเงินทั้งหมด + hash รหัสผ่านผู้ใช้) โดยไม่ต้องล็อกอิน
 *
 * ตัวนี้เลยเปลี่ยนเป็น "อนุญาตเฉพาะที่ระบุ" - นอกรายการตอบ 404 ทั้งหมด
 * เพิ่มหน้าใหม่ต้องมาใส่ใน $PAGES ด้วย ไม่งั้นเปิดไม่ได้
 *
 * ใช้กับ Apache/IIS ไม่ได้และไม่จำเป็น (พวกนั้นกันด้วย .htaccess / config ของตัวเอง)
 */

$PAGES = [
    'index.php', 'login.php', 'setup.php', 'sync.php',
    'import.php', 'pending.php', 'stm.php', 'compare.php', 'present.php', 'cdetail.php', 'api/save.php',
    /* แผงตามรอย "ที่ยังไม่ส่งเบิก" - ไม่ใส่ตรงนี้จะโดน 404 เงียบ */
    'api/notsent.php',
];
// นามสกุลไฟล์นิ่งที่ยอมให้โหลด และต้องอยู่ใต้ assets/ เท่านั้น (ลึกได้ 1 ชั้น เช่น assets/fonts/)
$ASSET_EXT = ['css', 'js', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'ico', 'woff', 'woff2', 'ttf'];

$path = (string)parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
$path = urldecode($path);
$path = ltrim(str_replace('\\', '/', $path), '/');
if ($path === '') $path = 'index.php';

// กัน ../ ทุกรูปแบบ
if (strpos($path, '..') !== false || strpos($path, "\0") !== false) {
    http_response_code(400);
    exit('bad request');
}

$deny = static function (string $why) {
    http_response_code(404);
    header('Content-Type: text/html; charset=utf-8');
    echo '<!doctype html><meta charset="utf-8"><title>ไม่พบหน้านี้</title>'
       . '<div style="font:16px system-ui;padding:40px;color:#334">'
       . '<h2 style="margin:0 0 8px">ไม่พบหน้าที่เรียก</h2>'
       . '<p style="color:#667">' . htmlspecialchars($why) . '</p>'
       . '<p><a href="/">กลับหน้าหลัก</a></p></div>';
    exit;
};

// ---------- ไฟล์นิ่ง: เฉพาะใต้ assets/ และนามสกุลที่อนุญาต ----------
/* ***ยอมให้ลึกได้ 1 ชั้น*** ของเดิม ^assets/[ชื่อไฟล์]$ ไม่มี / ตรงกลาง
   assets/fonts/sarabun-thai-400.woff2 จึงโดน 404 แล้วหน้าเว็บตกไปใช้ฟอนต์สำรองเงียบ ๆ
   (3 พ.ย. 2569 mazza ทักว่าฟอนต์ยังไม่เปลี่ยน) */
if (preg_match('~^assets/(?:[A-Za-z0-9._-]+/)?[A-Za-z0-9._-]+$~', $path)) {
    $ext = strtolower(pathinfo($path, PATHINFO_EXTENSION));
    if (in_array($ext, $ASSET_EXT, true) && is_file(__DIR__ . '/' . $path)) {
        /* เซิร์ฟเวอร์ในตัวของ PHP ไม่รู้จัก MIME ของฟอนต์ ส่งเองให้ชัวร์ */
        $mime = ['woff2' => 'font/woff2', 'woff' => 'font/woff', 'ttf' => 'font/ttf'][$ext] ?? '';
        if ($mime !== '') {
            header('Content-Type: ' . $mime);
            header('Cache-Control: public, max-age=31536000');
            readfile(__DIR__ . '/' . $path);
            return true;
        }
        return false;                      // ให้เซิร์ฟเวอร์ในตัวส่งไฟล์เอง
    }
    $deny('ไฟล์ประกอบนี้ไม่ได้เปิดให้เข้าถึง');
}

// ---------- หน้าเว็บ: เฉพาะที่อยู่ในรายการ ----------
if (in_array($path, $PAGES, true)) {
    $file = __DIR__ . '/' . $path;
    if (!is_file($file)) $deny('ไม่มีไฟล์นี้ในระบบ');
    chdir(dirname($file));
    require $file;
    return true;
}

// ---------- นอกนั้นปิดหมด ----------
// data/ (ฐานข้อมูล) · lib/ (โค้ด) · config.php · README · cron_sync.php (CLI เท่านั้น)
$deny('ที่อยู่นี้ไม่เปิดให้เข้าถึงจากเว็บ');
