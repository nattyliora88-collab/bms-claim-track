/**
 * routes.ts - รายการหน้าที่เปิดให้เข้าถึง (แทน $PAGES ใน router.php)
 *
 * ***อนุญาตเฉพาะที่ระบุ*** นอกรายการตอบ 404 ทั้งหมด - เพิ่มหน้าใหม่ต้องมาใส่ที่นี่
 * ไฟล์ของหน้า 'x.php' อยู่ที่ src/pages/x.ts · 'api/x.php' -> src/pages/api/x.ts
 * auth: true = เรียก auth_require() ก่อนเข้าหน้า (ทุกหน้าใน PHP ทำบรรทัดแรก)
 *       false = หน้าจัดการเอง (login.php / api/save.php ตอบ 401 เป็น JSON)
 */
import type { Page } from './page.js';

export interface Route { load: () => Promise<{ default: Page }>; auth: boolean }

const AUTH: Record<string, boolean> = {
  'index.php': true, 'login.php': false, 'setup.php': true, 'sync.php': true,
  'import.php': true, 'pending.php': true, 'stm.php': true, 'compare.php': true,
  'present.php': true, 'cdetail.php': true, 'rep.php': true, 'api/save.php': false,
  /* แผงตามรอย "ที่ยังไม่ส่งเบิก" - ไม่ใส่ตรงนี้จะโดน 404 เงียบ */
  'api/notsent.php': true,
};

export const PAGES: Record<string, Route> = Object.fromEntries(
  Object.entries(AUTH).map(([p, auth]) => [p, {
    auth,
    load: () => import('../pages/' + p.replace(/\.php$/, '.js')) as Promise<{ default: Page }>,
  }]),
);
