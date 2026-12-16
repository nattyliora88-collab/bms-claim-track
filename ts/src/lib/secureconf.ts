/**
 * secureconf.ts - ค่าเชื่อมต่อ HOSxP แบบเข้ารหัส (ย้ายจาก lib/secureconf.php)
 *
 * ***อ่าน/เขียนไฟล์ชุดเดียวกับฝั่ง PHP ได้*** - รูปแบบไฟล์ห้ามเปลี่ยน
 *   <ชุดติดตั้ง>/secure/app.key     base64 ของกุญแจ 32 ไบต์
 *   <ชุดติดตั้ง>/secure/config.enc  "CT1\n" + base64(iv 12 ไบต์ + tag 16 ไบต์ + ciphertext) AES-256-GCM
 *
 * กันได้/กันไม่ได้แค่ไหน อ่านคำอธิบายเต็มใน lib/secureconf.php
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CT_ROOT } from './paths.js';
import { bms_session } from './bms.js';

export interface HxConfig {
  driver: string;
  host: string;
  port: number;
  name: string;
  user: string;
  pass: string;
  tis620: boolean;
  timeout_ms: number;
}

let keyBad = false;

/** โฟลเดอร์ของลับ - อยู่ "ข้างนอก" โฟลเดอร์แอปเสมอ (ข้าง ๆ CT_ROOT) */
export function ct_secure_dir(): string {
  if (process.env.CT_SECURE_DIR) return process.env.CT_SECURE_DIR;
  return path.join(path.dirname(CT_ROOT), 'secure');
}

/** สร้างโฟลเดอร์ของลับ + .htaccess/index.html กันไว้เหมือนฝั่ง PHP (เผื่อเปิด Apache คู่กัน) */
export function ct_secure_guard(): string {
  const dir = ct_secure_dir();
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { /* เงียบเหมือน @mkdir */ }
  const ht = path.join(dir, '.htaccess');
  if (!fs.existsSync(ht)) {
    try { fs.writeFileSync(ht, 'Require all denied\n<IfModule !mod_authz_core.c>\nDeny from all\n</IfModule>\n'); } catch { /* */ }
  }
  const idx = path.join(dir, 'index.html');
  if (!fs.existsSync(idx)) { try { fs.writeFileSync(idx, ''); } catch { /* */ } }
  return dir;
}

export const ct_secure_key_file = (): string => path.join(ct_secure_dir(), 'app.key');
export const ct_secure_conf_file = (): string => path.join(ct_secure_dir(), 'config.enc');

/** มีไฟล์ app.key แต่อ่านเป็นกุญแจ 32 ไบต์ไม่ได้ */
export function ct_secure_key_damaged(): boolean {
  return keyBad;
}

/** base64_decode(..., strict=true) ของ PHP: ตัวอักษรนอก base64 = ล้มเหลว */
function b64strict(s: string): Buffer | null {
  const t = s.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(t)) return null;
  return Buffer.from(t, 'base64');
}

/**
 * อ่านกุญแจ ถ้า "ยังไม่มีไฟล์" ให้สร้างใหม่
 * ***ไฟล์มีอยู่แต่อ่านไม่ออก - ห้ามเขียนทับเด็ดขาด*** (ดูเหตุผลใน lib/secureconf.php)
 */
export function ct_secure_key(): Buffer {
  const f = ct_secure_key_file();
  keyBad = false; // PORT: PHP เริ่มคำขอใหม่ด้วย $GLOBALS ว่าง - ซ่อม app.key แล้วคำเตือนต้องหาย
  if (fs.existsSync(f)) {
    const k = b64strict(fs.readFileSync(f, 'utf8').trim());
    if (k && k.length === 32) return k;
    keyBad = true;
    return Buffer.alloc(32);
  }
  ct_secure_guard();
  const k = crypto.randomBytes(32);
  fs.writeFileSync(f, k.toString('base64'));
  try { fs.chmodSync(f, 0o600); } catch { /* Windows */ }
  return k;
}

/** เขียนค่าเชื่อมต่อลงไฟล์เข้ารหัส */
export function ct_secure_save(cfg: Partial<HxConfig>): boolean {
  const key = ct_secure_key();
  if (ct_secure_key_damaged()) return false;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  /* JSON_UNESCAPED_UNICODE ของ PHP = ไม่แปลงภาษาไทยเป็น \uXXXX ซึ่ง JSON.stringify ก็ไม่แปลงอยู่แล้ว
     (PHP escape "/" เป็น "\/" แต่ตอนถอดได้ค่าเดิม ไม่มีผล) */
  const ct = Buffer.concat([c.update(JSON.stringify(cfg), 'utf8'), c.final()]);
  const tag = c.getAuthTag();
  const blob = 'CT1\n' + Buffer.concat([iv, tag, ct]).toString('base64') + '\n';
  ct_secure_guard();
  const f = ct_secure_conf_file();
  try {
    fs.writeFileSync(f, blob);
    try { fs.chmodSync(f, 0o600); } catch { /* */ }
    return true;
  } catch {
    return false;
  }
}

/** อ่านค่าเชื่อมต่อที่เข้ารหัสไว้ - คืน {} ถ้ายังไม่มี/ถอดไม่ได้ */
export function ct_secure_load(): Partial<HxConfig> {
  const f = ct_secure_conf_file();
  if (!fs.existsSync(f)) return {};
  const raw = fs.readFileSync(f, 'utf8').trim();
  if (!raw.startsWith('CT1\n')) return {};
  const bin = b64strict(raw.slice(4));
  if (!bin || bin.length < 12 + 16) return {};
  const key = ct_secure_key();
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, bin.subarray(0, 12));
    d.setAuthTag(bin.subarray(12, 28));
    const js = Buffer.concat([d.update(bin.subarray(28)), d.final()]).toString('utf8');
    const a = JSON.parse(js);
    return a && typeof a === 'object' && !Array.isArray(a) ? a : {};
  } catch {
    return {}; // กุญแจไม่ตรง/ไฟล์ถูกแก้
  }
}

const DEFAULTS: HxConfig = {
  driver: 'pgsql', host: '', port: 5432, name: '', user: '', pass: '', tis620: false, timeout_ms: 180000,
};

let defined: HxConfig | null = null;

/**
 * แทน ct_secure_define() + ค่าคงที่ HX_* ของ PHP
 * PHP define() ครั้งแรกแล้วล็อกตลอดคำขอ ตัวนี้จำค่าไว้จนกว่าจะเรียก hx_config_reset()
 * (เช่นหลังบันทึกค่าใหม่จากหน้าตั้งค่า)
 */
export function hx_config(override?: Partial<HxConfig>): HxConfig {
  /* เปิดจาก HOSxP Marketplace = ต่อผ่าน BMS API - ไม่มี host / รหัสผ่านของฐาน
     host = เครื่อง tunnel ของ BMS (ใช้เช็คว่าติดต่อได้ไหม) · ข้อความไทยมาเป็น UTF-8 แล้ว (tis620 = false) */
  const bs = bms_session();
  if (bs && !override) {
    return { driver: bs.driver, host: new URL(bs.url).hostname, port: Number(new URL(bs.url).port) || 443,
             name: bs.dbName, user: bs.user.doctor_code, pass: '', tis620: false, timeout_ms: 180000 };
  }
  if (override) defined = normalize({ ...DEFAULTS, ...override });
  if (!defined) defined = normalize({ ...DEFAULTS, ...ct_secure_load() });
  return defined;
}

export function hx_config_reset(): void {
  defined = null;
}

function normalize(c: HxConfig): HxConfig {
  return {
    driver: String(c.driver), host: String(c.host), port: Math.trunc(Number(c.port) || 0),
    name: String(c.name), user: String(c.user), pass: String(c.pass),
    tis620: Boolean(c.tis620), timeout_ms: Math.trunc(Number(c.timeout_ms) || 0),
  };
}

/** ตั้งค่าไว้หรือยัง (มีไฟล์เข้ารหัสและถอดได้) */
export function ct_secure_ready(): boolean {
  const c = ct_secure_load();
  return Object.keys(c).length > 0 && String(c.host ?? '').trim() !== '';
}
