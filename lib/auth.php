<?php
/**
 * lib/auth.php - เข้าสู่ระบบด้วยบัญชี HOSxP (แนวเดียวกับ ipd_dashboard / IC / ssop_export)
 *
 * HOSxP เก็บรหัสผ่านเป็น md5 ตรง ๆ
 *   officer : officer_login_name + officer_login_password_md5
 *   opduser : loginname + password (md5) และต้องไม่ถูกปิดบัญชี
 * ลอง officer ก่อน ไม่เจอค่อย opduser · เทียบด้วย LOWER() ทั้งสองฝั่ง
 * (บาง รพ. เก็บ md5 เป็นตัวพิมพ์ใหญ่)
 *
 * มีบัญชีของแอปเอง (app_user) ไว้เป็นตัวสำรอง เผื่อ HOSxP ล่มแล้วเข้าไม่ได้เลย
 * บัญชีตั้งต้น admin / claim@1234 -> เปลี่ยนรหัสทันทีที่หน้าตั้งค่า
 */
require_once __DIR__ . '/db.php';

/** ไม่ได้ใช้งานนานเท่านี้ (วินาที) แล้วเด้งออก - 8 ชม. พอดีกับกะทำงาน */
if (!defined('CT_IDLE_TIMEOUT')) define('CT_IDLE_TIMEOUT', 28800);

if (PHP_SAPI !== 'cli' && session_status() !== PHP_SESSION_ACTIVE) {
    session_set_cookie_params(['lifetime' => 0, 'path' => '/', 'httponly' => true, 'samesite' => 'Lax']);
    session_name('claimtrack');
    session_start();
}

/** สร้างตาราง app_user + บัญชี admin ตั้งต้น (ครั้งแรกครั้งเดียว) */
function auth_init(): PDO
{
    $db = ct_db();
    $db->exec("CREATE TABLE IF NOT EXISTS app_user (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username   TEXT NOT NULL UNIQUE,
        pass_hash  TEXT NOT NULL,
        fullname   TEXT NOT NULL DEFAULT '',
        role       TEXT NOT NULL DEFAULT 'user',   -- admin | user
        active     INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT ''
    )");
    if ((int)$db->query("SELECT COUNT(*) FROM app_user")->fetchColumn() === 0) {
        $db->prepare("INSERT INTO app_user (username, pass_hash, fullname, role, active, created_at)
                      VALUES ('admin', ?, 'ผู้ดูแลระบบ', 'admin', 1, datetime('now','localtime'))")
           ->execute([password_hash('claim@1234', PASSWORD_DEFAULT)]);
    }
    return $db;
}

function auth_user(): ?array { return $_SESSION['ct_user'] ?? null; }

function auth_establish(array $u): void
{
    session_regenerate_id(true);
    $_SESSION['ct_user'] = $u;
    $_SESSION['ct_last'] = time();
}

/**
 * ตรวจบัญชี HOSxP - คืน array ผู้ใช้ถ้าตรง, null ถ้าไม่ตรงหรือต่อฐานไม่ได้
 * ต่อฐานไม่ได้ก็เงียบ ๆ ให้บัญชีของแอปทำงานต่อได้ ไม่ทำให้ล็อกอินพังทั้งระบบ
 */
function auth_login_hosxp(string $u, string $p): ?array
{
    $u = trim($u);
    if ($u === '' || $p === '') return null;
    try {
        require_once __DIR__ . '/hosxp.php';
        $pdo = hx();
        $md5 = md5($p);

        try {
            $st = $pdo->prepare(
                "SELECT officer_login_name AS uname,
                        TRIM(COALESCE(officer_pname,'') || COALESCE(officer_fname,'') || ' ' || COALESCE(officer_lname,'')) AS fullname
                 FROM officer
                 WHERE LOWER(officer_login_name) = LOWER(?)
                   AND LOWER(officer_login_password_md5) = LOWER(?)
                 LIMIT 1");
            $st->execute([$u, $md5]);
            $r = $st->fetch(PDO::FETCH_ASSOC);
            if ($r) return ['username' => $r['uname'],
                            'fullname' => trim((string)$r['fullname']) ?: $r['uname'], 'role' => 'user'];
        } catch (Throwable $e) { /* ไม่มีตาราง officer ก็ข้ามไป opduser */ }

        $st = $pdo->prepare(
            "SELECT loginname AS uname, COALESCE(name,'') AS fullname
             FROM opduser
             WHERE LOWER(loginname) = LOWER(?)
               AND LOWER(password) = LOWER(?)
               AND (account_disable IS NULL OR account_disable <> 'Y')
             LIMIT 1");
        $st->execute([$u, $md5]);
        $r = $st->fetch(PDO::FETCH_ASSOC);
        if ($r) return ['username' => $r['uname'],
                        'fullname' => trim((string)$r['fullname']) ?: $r['uname'], 'role' => 'user'];
    } catch (Throwable $e) {
        return null;
    }
    return null;
}

function auth_login(string $u, string $p): bool
{
    $u = trim($u);
    if ($u === '' || $p === '') return false;

    // 1) บัญชีของแอป (ตัวสำรอง / ผู้ดูแล)
    $st = auth_init()->prepare("SELECT * FROM app_user WHERE LOWER(username) = LOWER(?) AND active = 1");
    $st->execute([$u]);
    $row = $st->fetch(PDO::FETCH_ASSOC);
    if ($row && password_verify($p, $row['pass_hash'])) {
        auth_establish(['username' => $row['username'], 'fullname' => $row['fullname'],
                        'role' => $row['role'], 'src' => 'app']);
        return true;
    }

    // 2) บัญชี HOSxP - ใช้ user/รหัสเดิมที่ใช้เข้า HOSxP ได้เลย
    $h = auth_login_hosxp($u, $p);
    if ($h) {
        $h['src'] = 'hosxp';
        auth_establish($h);
        return true;
    }
    return false;
}

function auth_logout(): void
{
    $_SESSION = [];
    if (session_status() === PHP_SESSION_ACTIVE) session_destroy();
}

/** เรียกที่ต้นทุกหน้า - ยังไม่ล็อกอินให้เด้งไปหน้า login */
function auth_require(): void
{
    if (PHP_SAPI === 'cli') return;
    auth_init();
    if (!auth_user()) {
        $back = $_SERVER['REQUEST_URI'] ?? 'index.php';
        header('Location: login.php?back=' . urlencode($back));
        exit;
    }
    if (isset($_SESSION['ct_last']) && (time() - (int)$_SESSION['ct_last']) > CT_IDLE_TIMEOUT) {
        auth_logout();
        header('Location: login.php?timeout=1');
        exit;
    }
    $_SESSION['ct_last'] = time();
}

/** ชื่อที่เอาไปโชว์บนหัวจอ */
function auth_display_name(): string
{
    $u = auth_user();
    if (!$u) return '';
    return trim((string)($u['fullname'] ?? '')) ?: (string)($u['username'] ?? '');
}
