/**
 * request_state.ts - ล้างแคชระดับโมดูลตอนเริ่มทุกคำขอเว็บ
 *
 * PHP ล้างตัวแปร static ทุกตัวเองเมื่อจบคำขอ แต่ Node รันโปรเซสเดียวยาว ๆ
 * ถ้าไม่ล้าง คำขอถัดไปจะได้ค่าค้างจากคำขอก่อน (การตั้งค่าที่เพิ่งแก้, CSS/JS ของตารางไม่ถูกส่ง ฯลฯ)
 * middleware ของเว็บต้องเรียก reset_request_state() ก่อนทำงานทุกครั้ง
 * ***cron_sync ห้ามเรียกระหว่างเดือน*** - PHP CLI เก็บ static ข้ามเดือนในรอบเดียวกัน
 */
import { ct_setting_reset, ct_fdh_pull_reset, ct_db_request_reset } from './db.js';
import { hx_config_reset } from './secureconf.js';
import { ct_grid_reset } from './grid.js';
import { hosxp_a_reset } from './hosxp_a.js';
import { hosxp_b_reset } from './hosxp_b.js';

export function reset_request_state(): void {
  ct_db_request_reset();
  ct_setting_reset();
  hx_config_reset(); // อ่าน config.enc ใหม่ - hx() ต่อใหม่เองถ้าค่าเปลี่ยน
  ct_fdh_pull_reset();
  ct_grid_reset();
  hosxp_a_reset();
  hosxp_b_reset();
}
