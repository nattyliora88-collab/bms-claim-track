/**
 * context.ts - ข้อมูลของคำขอปัจจุบัน (แทน $_SESSION และ PHP_SAPI)
 *
 * ฝั่ง PHP อ่าน $_SESSION['ct_user'] ได้จากทุกที่ ตัวนี้ใช้ AsyncLocalStorage
 * ให้โค้ดใน lib/ ถามได้ว่า "ใครล็อกอินอยู่" โดยไม่ต้องส่งพารามิเตอร์ไล่ทุกชั้น
 * ไม่มีคำขอ (เรียกจาก cron / command line) = เหมือน PHP_SAPI === 'cli'
 */
import { AsyncLocalStorage } from 'node:async_hooks';

export interface CtUser {
  username: string;
  fullname?: string;
  role?: string;
  source?: string;
  [k: string]: unknown;
}

export interface RequestCtx {
  user: CtUser | null;
}

const als = new AsyncLocalStorage<RequestCtx>();

export function runWithCtx<T>(ctx: RequestCtx, fn: () => T): T {
  return als.run(ctx, fn);
}

/** null = ไม่ได้อยู่ในคำขอเว็บ (cli / cron) */
export function currentCtx(): RequestCtx | null {
  return als.getStore() ?? null;
}

export function isCli(): boolean {
  return als.getStore() === undefined;
}

export function currentUser(): CtUser | null {
  return als.getStore()?.user ?? null;
}
