/**
 * lib/auth.ts - เข้าสู่ระบบด้วยบัญชี HOSxP (แนวเดียวกับ ipd_dashboard / IC / ssop_export)
 *
 * HOSxP เก็บรหัสผ่านเป็น md5 ตรง ๆ
 *   officer : officer_login_name + officer_login_password_md5
 *   opduser : loginname + password (md5) และต้องไม่ถูกปิดบัญชี
 * ลอง officer ก่อน ไม่เจอค่อย opduser · เทียบด้วย LOWER() ทั้งสองฝั่ง
 * (บาง รพ. เก็บ md5 เป็นตัวพิมพ์ใหญ่)
 *
 * มีบัญชีของแอปเอง (app_user) ไว้เป็นตัวสำรอง เผื่อ HOSxP ล่มแล้วเข้าไม่ได้เลย
 * บัญชีตั้งต้น admin / claim@1234 -> เปลี่ยนรหัสทันทีที่หน้าตั้งค่า
 *
 * (ย้ายจาก lib/auth.php)
 * PORT: ไม่แตะ $_SESSION / header() เอง - ทางเว็บ (Hono) ส่ง SessionStore เข้ามา
 *   auth_login_hosxp / auth_login คืนข้อมูลผู้ใช้ (หรือ null) แทนการเขียน session
 *   ผู้เรียกเอาไป auth_establish(u, store) เอง
 *   auth_require คืน 'ok' | 'login' | 'timeout' ให้ผู้เรียก redirect เอง
 *     'login'   -> login.php?back=<REQUEST_URI>
 *     'timeout' -> login.php?timeout=1
 */
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type Database from 'better-sqlite3';
import { ct_db } from './db.js';
import { hx } from './hosxp.js';
import { empty, time, toInt } from './php.js';

/** ไม่ได้ใช้งานนานเท่านี้ (วินาที) แล้วเด้งออก - 8 ชม. พอดีกับกะทำงาน */
export const CT_IDLE_TIMEOUT = 28800;

export interface AuthUser {
  username: string;
  fullname: string;
  role: string;
  src?: 'app' | 'hosxp';
  [k: string]: unknown;
}

export interface SessionData {
  ct_user?: AuthUser;
  ct_last?: number;
  [k: string]: unknown;
}

/** ที่เก็บ session ของคำขอปัจจุบัน - ทางเว็บเป็นคนเขียนตัวจริง (แทน $_SESSION) */
export interface SessionStore {
  /** ข้อมูลใน session ทั้งก้อน (null = ยังไม่มี session) */
  get(): SessionData | null;
  /** เขียนทับข้อมูลใน session ทั้งก้อน */
  set(v: SessionData): void;
  /** session_destroy() */
  destroy(): void;
  /** session_regenerate_id(true) - ข้อมูลเดิมคงอยู่ เปลี่ยน id ใหม่ ทิ้ง id เก่า */
  regenerate(): void;
}

/** PHP trim() ตัดเฉพาะ " \t\n\r\0\x0B" */
function ptrim(s: string): string {
  return s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
}

/**
 * password_hash(PASSWORD_DEFAULT) ของ PHP = bcrypt cost 10 ขึ้นต้น $2y$
 * bcryptjs ออก $2a$ - อัลกอริทึมเดียวกัน เปลี่ยนหัวให้ตรงกับที่ PHP เขียน
 * ฐานก้อนเดียวกันใช้สลับกันได้ทั้งสองฝั่ง (password_verify รับ $2a$, bcryptjs รับ $2y$)
 */
function password_hash(p: string): string {
  return bcrypt.hashSync(p, 10).replace(/^\$2a\$/, '$2y$');
}

/** password_verify() - รับเฉพาะ bcrypt (ค่าตั้งต้นของ PHP) แบบอื่น = ไม่ตรง */
/* PORT: แบบ async - compareSync บล็อก event loop ~80ms ต่อครั้ง ยิงล็อกอินรัว ๆ แล้วทุกหน้าค้าง
   (PHP แยก worker ต่อคำขอ ไม่มีปัญหานี้) */
async function password_verify(p: string, hash: string): Promise<boolean> {
  try { return await bcrypt.compare(p, hash); } catch { return false; }
}

/** สร้างตาราง app_user + บัญชี admin ตั้งต้น (ครั้งแรกครั้งเดียว) */
export function auth_init(): Database.Database {
  const db = ct_db();
  db.exec(`CREATE TABLE IF NOT EXISTS app_user (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username   TEXT NOT NULL UNIQUE,
        pass_hash  TEXT NOT NULL,
        fullname   TEXT NOT NULL DEFAULT '',
        role       TEXT NOT NULL DEFAULT 'user',   -- admin | user
        active     INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT ''
    )`);
  if (toInt(db.prepare('SELECT COUNT(*) FROM app_user').pluck().get()) === 0) {
    db.prepare(`INSERT INTO app_user (username, pass_hash, fullname, role, active, created_at)
                      VALUES ('admin', ?, 'ผู้ดูแลระบบ', 'admin', 1, datetime('now','localtime'))`)
      .run(password_hash('claim@1234'));
  }
  return db;
}

export function auth_user(store: SessionStore): AuthUser | null {
  return store.get()?.ct_user ?? null;
}

export function auth_establish(u: AuthUser, store: SessionStore): void {
  store.regenerate();
  store.set({ ...(store.get() ?? {}), ct_user: u, ct_last: time() });
}

/**
 * ตรวจบัญชี HOSxP - คืน array ผู้ใช้ถ้าตรง, null ถ้าไม่ตรงหรือต่อฐานไม่ได้
 * ต่อฐานไม่ได้ก็เงียบ ๆ ให้บัญชีของแอปทำงานต่อได้ ไม่ทำให้ล็อกอินพังทั้งระบบ
 */
export async function auth_login_hosxp(u: string, p: string): Promise<AuthUser | null> {
  u = ptrim(u);
  if (u === '' || p === '') return null;
  try {
    const pdo = await hx();
    const md5 = crypto.createHash('md5').update(p, 'utf8').digest('hex');

    try {
      const r = await pdo.one(
        `SELECT officer_login_name AS uname,
                        TRIM(COALESCE(officer_pname,'') || COALESCE(officer_fname,'') || ' ' || COALESCE(officer_lname,'')) AS fullname
                 FROM officer
                 WHERE LOWER(officer_login_name) = LOWER(?)
                   AND LOWER(officer_login_password_md5) = LOWER(?)
                 LIMIT 1`, [u, md5]);
      if (r) {
        const fn = ptrim(String(r.fullname ?? ''));
        return { username: r.uname, fullname: empty(fn) ? r.uname : fn, role: 'user' };
      }
    } catch { /* ไม่มีตาราง officer ก็ข้ามไป opduser */ }

    const r = await pdo.one(
      `SELECT loginname AS uname, COALESCE(name,'') AS fullname
             FROM opduser
             WHERE LOWER(loginname) = LOWER(?)
               AND LOWER(password) = LOWER(?)
               AND (account_disable IS NULL OR account_disable <> 'Y')
             LIMIT 1`, [u, md5]);
    if (r) {
      const fn = ptrim(String(r.fullname ?? ''));
      return { username: r.uname, fullname: empty(fn) ? r.uname : fn, role: 'user' };
    }
  } catch {
    return null;
  }
  return null;
}

/** PORT: PHP คืน bool แล้วเขียน session เอง - ตัวนี้คืนผู้ใช้ (หรือ null) ให้ผู้เรียก auth_establish() */
export async function auth_login(u: string, p: string): Promise<AuthUser | null> {
  u = ptrim(u);
  if (u === '' || p === '') return null;

  // 1) บัญชีของแอป (ตัวสำรอง / ผู้ดูแล)
  const row = auth_init().prepare('SELECT * FROM app_user WHERE LOWER(username) = LOWER(?) AND active = 1')
    .get(u) as Record<string, any> | undefined;
  if (row && await password_verify(p, String(row.pass_hash))) {
    return { username: row.username, fullname: row.fullname,
             role: row.role, src: 'app' };
  }

  // 2) บัญชี HOSxP - ใช้ user/รหัสเดิมที่ใช้เข้า HOSxP ได้เลย
  const h = await auth_login_hosxp(u, p);
  if (h) {
    h.src = 'hosxp';
    return h;
  }
  return null;
}

export function auth_logout(store: SessionStore): void {
  store.destroy();
}

/**
 * เรียกที่ต้นทุกหน้า - ยังไม่ล็อกอินให้เด้งไปหน้า login
 * PORT: คืนผลให้ผู้เรียก redirect เอง ('login' -> login.php?back=..., 'timeout' -> login.php?timeout=1)
 * PORT: ตัด `if (PHP_SAPI === 'cli') return;` ออก - ตัวนี้ถูกเรียกจากคำขอเว็บที่มี SessionStore เท่านั้น
 *   (ถ้าใช้ isCli() แล้วทางเว็บลืม runWithCtx() จะปล่อยผ่านทุกคนโดยไม่ต้องล็อกอิน)
 */
export function auth_require(store: SessionStore): 'ok' | 'login' | 'timeout' {
  auth_init();
  if (!auth_user(store)) {
    return 'login';
  }
  const s = store.get() ?? {};
  if (s.ct_last !== undefined && s.ct_last !== null && (time() - toInt(s.ct_last)) > CT_IDLE_TIMEOUT) {
    auth_logout(store);
    return 'timeout';
  }
  store.set({ ...s, ct_last: time() });
  return 'ok';
}

/** ชื่อที่เอาไปโชว์บนหัวจอ */
export function auth_display_name(u: AuthUser | null): string {
  if (!u) return '';
  const fn = ptrim(String(u.fullname ?? ''));
  return empty(fn) ? String(u.username ?? '') : fn;
}
