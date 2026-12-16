/**
 * paths.ts - ตำแหน่งโฟลเดอร์หลักของแอป (แทน CT_ROOT / CT_DB ใน lib/db.php)
 *
 * ช่วงย้ายจาก PHP โค้ด TypeScript อยู่ใต้ <แอป>/ts/ แต่ใช้ data/ และ assets/
 * ชุดเดียวกับฝั่ง PHP (ไฟล์ SQLite ก้อนเดียวกัน ตัวเลขต้องตรงกัน)
 * ตั้ง CT_ROOT ใน environment เพื่อชี้ไปที่อื่นได้
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)); // <แอป>/ts/{src|dist}/lib
export const CT_ROOT: string = process.env.CT_ROOT
  ? path.resolve(process.env.CT_ROOT)
  : path.resolve(here, '..', '..', '..');
export const CT_DB: string = process.env.CT_DB
  ? path.resolve(process.env.CT_DB)
  : path.join(CT_ROOT, 'data', 'claim_track.sqlite');
