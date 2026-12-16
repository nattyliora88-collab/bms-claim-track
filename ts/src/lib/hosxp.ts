/**
 * hosxp.ts - อ่านข้อมูลจาก HOSxP (ย้ายจาก lib/hosxp.php) แบ่งเป็นสองไฟล์ตามขนาด
 *   hosxp_a.ts = บรรทัด 1-1700 ของต้นฉบับ · hosxp_b.ts = บรรทัด 1701 ถึงท้ายไฟล์
 */
export * from './hosxp_a.js';
export * from './hosxp_b.js';
export { hx, hx_close } from './hxconn.js';
