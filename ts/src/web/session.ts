/**
 * session.ts - session แบบเก็บในหน่วยความจำ (แทน session ไฟล์ของ PHP)
 *
 * คุกกี้ชื่อ claimtrack, httpOnly, SameSite=Lax, path=/ เหมือน auth.php
 * รีสตาร์ทเซอร์วิส = ทุกคนต้องล็อกอินใหม่ (ยอมได้ เครื่องเดียว คนใช้ไม่กี่คน)
 * session ที่ไม่ได้ใช้เกิน CT_IDLE_TIMEOUT ถูกกวาดทิ้งเอง ไม่ให้หน่วยความจำโตไม่หยุด
 */
import crypto from 'node:crypto';
import { CT_IDLE_TIMEOUT, type SessionData, type SessionStore } from '../lib/auth.js';
import { currentCtx } from '../lib/context.js';

export const SESSION_COOKIE = 'claimtrack';

interface Entry { data: SessionData; touched: number }
const store = new Map<string, Entry>();

setInterval(() => {
  const cut = Date.now() - (CT_IDLE_TIMEOUT + 3600) * 1000;
  for (const [k, v] of store) if (v.touched < cut) store.delete(k);
}, 10 * 60 * 1000).unref();

const newId = () => crypto.randomBytes(24).toString('hex');

/** session ของคำขอหนึ่ง - จำว่าต้องส่งคุกกี้อะไรกลับ */
export class RequestSession implements SessionStore {
  id: string | null;
  /** ค่าคุกกี้ที่ต้องตั้ง (undefined = ไม่ต้องแก้, '' = ลบ) */
  cookie: string | undefined;

  constructor(cookieId: string | undefined) {
    this.id = cookieId && store.has(cookieId) ? cookieId : null;
    if (this.id) store.get(this.id)!.touched = Date.now();
  }

  get(): SessionData | null {
    return this.id ? store.get(this.id)?.data ?? null : null;
  }

  set(v: SessionData): void {
    if (!this.id) { this.id = newId(); this.cookie = this.id; }
    store.set(this.id, { data: v, touched: Date.now() });
    syncCtx(v);
  }

  destroy(): void {
    if (this.id) store.delete(this.id);
    this.id = null;
    this.cookie = '';
    syncCtx(null);
  }

  regenerate(): void {
    const old = this.id ? store.get(this.id) : undefined;
    if (this.id) store.delete(this.id);
    this.id = newId();
    this.cookie = this.id;
    store.set(this.id, old ?? { data: {}, touched: Date.now() });
  }
}

/** ct_is_admin() อ่านผู้ใช้จาก context - อัปเดตทันทีที่ล็อกอิน/ออก ในคำขอเดียวกัน */
function syncCtx(v: SessionData | null): void {
  const c = currentCtx();
  if (c) c.user = (v?.ct_user as typeof c.user) ?? null;
}
