<?php
/**
 * lib/secureconf.php - เก็บค่าเชื่อมต่อ HOSxP แบบเข้ารหัส ไม่ให้เปิดอ่านด้วย Notepad ได้
 *
 * เก็บที่ไหน
 *   <ชุดติดตั้ง>\secure\config.enc   ข้อมูลที่เข้ารหัสแล้ว (AES-256-GCM)
 *   <ชุดติดตั้ง>\secure\app.key      กุญแจ 32 ไบต์ สุ่มตอนติดตั้งครั้งแรก
 *
 * *** พูดกันตรง ๆ ว่ากันอะไรได้แค่ไหน ***
 *   กันได้    : คนเปิดไฟล์ด้วย Notepad แล้วเห็นรหัสผ่าน · รหัสหลุดไปกับ zip/สำเนา
 *               ที่ลืมลบ · คนที่เห็นแค่ไฟล์ config.enc ไฟล์เดียว
 *   กันไม่ได้ : คนที่เข้าถึงเครื่องได้ทั้งเครื่อง เพราะแอปต้องถอดรหัสเองเพื่อต่อฐาน
 *               ถ้าได้ทั้ง app.key และ config.enc ไปก็ถอดได้
 *   ที่ช่วยจริงกว่าคือ เก็บ secure\ ไว้นอก www (เว็บเข้าไม่ถึงเลย) และตั้งสิทธิ์
 *   โฟลเดอร์ให้เฉพาะบัญชีที่รันเซิร์ฟเวอร์อ่านได้
 *
 * ถ้าไม่มีไฟล์ secure\ (เช่นรันบน XAMPP แบบเดิม) จะถอยไปอ่าน config.php ตามเดิม
 */

/**
 * โฟลเดอร์เก็บของลับ - วางไว้ "ข้างนอก" โฟลเดอร์แอปเสมอ
 *
 *   ชุดพกพา : <ชุด>\www\lib  ->  <ชุด>\secure      (อยู่นอก www เว็บเข้าไม่ถึงเลย)
 *   XAMPP   : htdocs\claim_track\lib -> htdocs\secure (ยังอยู่ใน document root
 *             ของ Apache จึงหย่อน .htaccess ปิดไว้ด้วย - ดู ct_secure_guard())
 *
 * ห้ามอ้าง CT_ROOT ตรงนี้ เพราะ config.php ถูกโหลดก่อน lib/db.php
 * (lib/hosxp.php require config.php มาก่อน) ตอนนั้น CT_ROOT ยังไม่ถูกนิยาม
 */
function ct_secure_dir(): string
{
    if (defined('CT_SECURE_DIR')) return (string)CT_SECURE_DIR;
    $app = dirname(__DIR__);                       // โฟลเดอร์แอป (www หรือ claim_track)
    return dirname($app) . DIRECTORY_SEPARATOR . 'secure';
}

/** สร้างโฟลเดอร์ของลับพร้อมปิดทางเว็บ (เผื่อกรณีที่มันไปอยู่ใต้ document root) */
function ct_secure_guard(): string
{
    $dir = ct_secure_dir();
    if (!is_dir($dir)) @mkdir($dir, 0700, true);
    $ht = $dir . DIRECTORY_SEPARATOR . '.htaccess';
    if (!is_file($ht)) {
        // Apache 2.4 ใช้ Require / 2.2 ใช้ Deny - ใส่ทั้งคู่ให้ครอบทุกเวอร์ชัน
        @file_put_contents($ht, "Require all denied\n<IfModule !mod_authz_core.c>\nDeny from all\n</IfModule>\n");
    }
    $idx = $dir . DIRECTORY_SEPARATOR . 'index.html';
    if (!is_file($idx)) @file_put_contents($idx, '');
    return $dir;
}

function ct_secure_key_file(): string  { return ct_secure_dir() . DIRECTORY_SEPARATOR . 'app.key'; }
function ct_secure_conf_file(): string { return ct_secure_dir() . DIRECTORY_SEPARATOR . 'config.enc'; }

/**
 * กุญแจเสีย = มีไฟล์ app.key อยู่ แต่อ่านเป็นกุญแจ 32 ไบต์ไม่ได้
 * แยกออกมาให้หน้า setup.php เอาไปขึ้นคำเตือนได้
 */
function ct_secure_key_damaged(): bool
{
    return !empty($GLOBALS['ct_secure_key_bad']);
}

/** อ่านกุญแจ ถ้า "ยังไม่มีไฟล์" ให้สร้างใหม่ (32 ไบต์สุ่ม) */
function ct_secure_key(): string
{
    $f = ct_secure_key_file();
    if (is_file($f)) {
        $k = base64_decode(trim((string)file_get_contents($f)), true);
        if ($k !== false && strlen($k) === 32) return $k;

        /**
         * *** ไฟล์มีอยู่แต่อ่านไม่ออก - ห้ามเขียนทับเด็ดขาด ***
         * เดิมโค้ดตรงนี้สร้างกุญแจใหม่ทับเลย ผลคือ config.enc ที่เข้ารหัสด้วย
         * กุญแจเดิมถอดไม่ได้ตลอดกาล แล้วแอปทำเหมือนไม่เคยตั้งค่าเชื่อมต่อมาก่อน
         * โดยไม่บอกสักคำว่าเกิดอะไรขึ้น หลักฐานที่จะกู้กลับก็หายไปด้วย
         * (23 ก.ย. 2569 เจอตอนทดสอบ UPDATE.bat ที่จงใจทำ app.key เพี้ยน
         *  แล้วพบว่าไฟล์โดนเขียนทับเงียบ ๆ)
         *
         * ตอนนี้เก็บไฟล์เดิมไว้เฉย ๆ แล้วคืนกุญแจเปล่า - ถอดไม่ได้ก็จริง
         * แต่ ct_secure_load() คืน [] อยู่แล้ว แอปยังเปิดได้ ไปตั้งค่าใหม่ที่ setup.php ได้
         * ถ้าจะเริ่มใหม่จริงต้องลบ app.key เอง = เป็นการตัดสินใจของคน ไม่ใช่ของโปรแกรม
         */
        $GLOBALS['ct_secure_key_bad'] = true;
        return str_repeat("\0", 32);
    }
    ct_secure_guard();
    $k = random_bytes(32);
    file_put_contents($f, base64_encode($k));
    @chmod($f, 0600);
    return $k;
}

/**
 * เขียนค่าเชื่อมต่อลงไฟล์เข้ารหัส
 * @param array $cfg ['driver','host','port','name','user','pass','tis620','timeout_ms']
 */
function ct_secure_save(array $cfg): bool
{
    $key = ct_secure_key();
    // กุญแจเสียอยู่ เขียนไปก็อ่านกลับไม่ได้ - ให้คนไปจัดการ app.key ก่อน
    if (ct_secure_key_damaged()) return false;
    $iv  = random_bytes(12);                       // GCM ใช้ 12 ไบต์
    $tag = '';
    $ct  = openssl_encrypt(json_encode($cfg, JSON_UNESCAPED_UNICODE),
                           'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag);
    if ($ct === false) return false;
    // v1 + iv + tag + ciphertext  (เก็บเป็น base64 บรรทัดเดียว เปิดดูแล้วอ่านไม่ออก)
    $blob = "CT1\n" . base64_encode($iv . $tag . $ct) . "\n";
    ct_secure_guard();
    $f = ct_secure_conf_file();
    $ok = file_put_contents($f, $blob) !== false;
    @chmod($f, 0600);
    return $ok;
}

/** อ่านค่าเชื่อมต่อที่เข้ารหัสไว้ - คืน [] ถ้ายังไม่มี/ถอดไม่ได้ */
function ct_secure_load(): array
{
    $f = ct_secure_conf_file();
    if (!is_file($f)) return [];
    $raw = trim((string)file_get_contents($f));
    if (strncmp($raw, "CT1\n", 4) !== 0) return [];
    $bin = base64_decode(substr($raw, 4), true);
    if ($bin === false || strlen($bin) < 12 + 16) return [];

    $key = ct_secure_key();
    $iv  = substr($bin, 0, 12);
    $tag = substr($bin, 12, 16);
    $ct  = substr($bin, 28);
    $js  = openssl_decrypt($ct, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag);
    if ($js === false) return [];                  // กุญแจไม่ตรง/ไฟล์ถูกแก้
    $a = json_decode($js, true);
    return is_array($a) ? $a : [];
}

/** ตั้งค่าคงที่ HX_* จากค่าที่ถอดรหัสได้ (หรือค่าที่ส่งมา) */
function ct_secure_define(array $c): void
{
    $def = ['driver' => 'pgsql', 'host' => '', 'port' => 5432, 'name' => '',
            'user' => '', 'pass' => '', 'tis620' => false, 'timeout_ms' => 180000];
    $c = array_merge($def, $c);
    if (!defined('HX_DRIVER'))     define('HX_DRIVER', (string)$c['driver']);
    if (!defined('HX_HOST'))       define('HX_HOST', (string)$c['host']);
    if (!defined('HX_PORT'))       define('HX_PORT', (int)$c['port']);
    if (!defined('HX_NAME'))       define('HX_NAME', (string)$c['name']);
    if (!defined('HX_USER'))       define('HX_USER', (string)$c['user']);
    if (!defined('HX_PASS'))       define('HX_PASS', (string)$c['pass']);
    if (!defined('HX_TIS620'))     define('HX_TIS620', (bool)$c['tis620']);
    if (!defined('HX_TIMEOUT_MS')) define('HX_TIMEOUT_MS', (int)$c['timeout_ms']);
}

/** ตั้งค่าไว้หรือยัง (มีไฟล์เข้ารหัสและถอดได้) */
function ct_secure_ready(): bool
{
    $c = ct_secure_load();
    return $c !== [] && trim((string)($c['host'] ?? '')) !== '';
}
