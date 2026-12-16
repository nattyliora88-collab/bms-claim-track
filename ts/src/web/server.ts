/**
 * server.ts - เว็บเซิร์ฟเวอร์ของ claim_track (แทน Apache/XAMPP + router.php)
 *
 *   node dist/server.js            ฟังที่ 0.0.0.0:8090
 *   PORT=8080 HOST=127.0.0.1 ...    เปลี่ยนพอร์ต/ที่อยู่
 *
 * กติกาเดียวกับ router.php: ไฟล์นิ่งเฉพาะใต้ assets/ (ลึก 1 ชั้น) และนามสกุลที่อนุญาต
 * หน้าเว็บเฉพาะที่อยู่ใน PAGES - data/ (ฐานข้อมูล + hash รหัสผ่าน) โหลดจากเว็บไม่ได้เด็ดขาด
 */
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { CT_ROOT } from '../lib/paths.js';
import { runWithCtx } from '../lib/context.js';
import { auth_require, auth_user } from '../lib/auth.js';
import { reset_request_state } from '../lib/request_state.js';
import { h, urlencode } from '../lib/php.js';
import { PAGES } from './routes.js';
import { PageExit, PageOut, type Page, type PageReq, type UploadedFile } from './page.js';
import { parsePhpQuery, phpAssign, phpObj, MAX_INPUT_VARS, type PhpArr } from './phpreq.js';
import { bodyLimit } from 'hono/body-limit';
import { RequestSession, SESSION_COOKIE } from './session.js';

const ASSET_EXT: Record<string, string> = {
  css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', png: 'image/png', jpg: 'image/jpeg',
  jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', json: '',
};
delete ASSET_EXT.json; // router.php ไม่เปิด .json (assets/claim_checkcode.json อ่านจากฝั่งเซิร์ฟเวอร์เท่านั้น)

function deny(why: string, status = 404): Response {
  return new Response('<!doctype html><meta charset="utf-8"><title>ไม่พบหน้านี้</title>'
    + '<div style="font:16px system-ui;padding:40px;color:#334">'
    + '<h2 style="margin:0 0 8px">ไม่พบหน้าที่เรียก</h2>'
    + '<p style="color:#667">' + h(why) + '</p>'
    + '<p><a href="/">กลับหน้าหลัก</a></p></div>',
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

async function readBody(req: Request): Promise<{ raw: Buffer; post: PhpArr; files: Record<string, UploadedFile> }> {
  const post = phpObj();
  const files: Record<string, UploadedFile> = Object.create(null);
  if (req.method !== 'POST') return { raw: Buffer.alloc(0), post, files };
  const ct = (req.headers.get('content-type') ?? '').toLowerCase();
  if (ct.startsWith('multipart/form-data')) {
    const fd = await req.formData();
    let count = 0;
    for (const [k, v] of fd.entries()) {
      if (typeof v === 'string') { if (++count <= MAX_INPUT_VARS) phpAssign(post, k, v); }
      else if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      else files[k] = { name: v.name, type: v.type, size: v.size, data: Buffer.from(await v.arrayBuffer()) };
    }
    return { raw: Buffer.alloc(0), post, files }; // PHP: php://input ว่างเมื่อเป็น multipart
  }
  const raw = Buffer.from(await req.arrayBuffer());
  if (ct.startsWith('application/x-www-form-urlencoded')) Object.assign(post, parsePhpQuery(raw.toString('utf8')));
  return { raw, post, files };
}

export const app = new Hono();

/**
 * ***จำกัดขนาดคำขอ*** แทน post_max_size / upload_max_filesize ของ PHP
 * ไม่จำกัด = ยิง POST ก้อนโตไม่สิ้นสุดใส่หน้า login (ไม่ต้องล็อกอิน) จนหน่วยความจำหมด เซอร์วิสล้ม
 * import.php รับไฟล์ตอบกลับของกองทุน ให้ใหญ่กว่าหน้าอื่น
 */
const LIMIT_DEFAULT = 8 * 1024 * 1024;
const LIMIT_IMPORT = 64 * 1024 * 1024;
const tooLarge = () => new Response('payload too large', { status: 413 });
app.use('/import.php', bodyLimit({ maxSize: LIMIT_IMPORT, onError: tooLarge }));
app.use('*', async (c, next) => {
  if (new URL(c.req.url).pathname === '/import.php') return next();
  return bodyLimit({ maxSize: LIMIT_DEFAULT, onError: tooLarge })(c, next);
});

app.all('*', async (c) => {
  const url = new URL(c.req.url);
  let p: string;
  try { p = decodeURIComponent(url.pathname); } catch { return new Response('bad request', { status: 400 }); }
  p = p.replace(/\\/g, '/').replace(/^\/+/, '');
  if (p === '') p = 'index.php';
  if (p.includes('..') || p.includes('\0')) return new Response('bad request', { status: 400 });

  // ---------- ไฟล์นิ่ง: เฉพาะใต้ assets/ และนามสกุลที่อนุญาต (ลึกได้ 1 ชั้น) ----------
  if (/^assets\/(?:[A-Za-z0-9._-]+\/)?[A-Za-z0-9._-]+$/.test(p)) {
    const ext = path.extname(p).slice(1).toLowerCase();
    const file = path.join(CT_ROOT, p);
    if (Object.hasOwn(ASSET_EXT, ext) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      const font = ['woff', 'woff2', 'ttf'].includes(ext);
      return new Response(fs.readFileSync(file), { headers: {
        'Content-Type': ASSET_EXT[ext],
        ...(font ? { 'Cache-Control': 'public, max-age=31536000' } : {}),
      } });
    }
    return deny('ไฟล์ประกอบนี้ไม่ได้เปิดให้เข้าถึง');
  }

  // ---------- หน้าเว็บ: เฉพาะที่อยู่ในรายการ ----------
  const route = Object.hasOwn(PAGES, p) ? PAGES[p] : undefined; // กัน /constructor, /toString
  if (!route) return deny('ที่อยู่นี้ไม่เปิดให้เข้าถึงจากเว็บ');
  let page: Page;
  try { page = (await route.load()).default; } catch (e) {
    if ((e as { code?: string })?.code === 'ERR_MODULE_NOT_FOUND') return deny('ไม่มีไฟล์นี้ในระบบ');
    throw e;
  }

  const session = new RequestSession(getCookie(c, SESSION_COOKIE));
  const ctx = { user: auth_user(session) };
  const res = await runWithCtx(ctx, async () => {
    reset_request_state(); // PHP ล้าง static ทุกตัวเมื่อจบคำขอ
    const out = new PageOut();
    const requestUri = url.pathname + url.search;
    if (route.auth) {
      const r = auth_require(session);
      if (r === 'login') { out.redirect('login.php?back=' + urlencode(requestUri)); return out; }
      if (r === 'timeout') { out.redirect('login.php?timeout=1'); return out; }
    }
    const body = await readBody(c.req.raw);
    const get = parsePhpQuery(url.search);
    const req: PageReq = {
      method: c.req.method, path: p, requestUri, get, post: body.post,
      request: { ...get, ...body.post }, files: body.files, rawBody: body.raw,
      session, user: auth_user(session),
    };
    try {
      await page(req, out);
    } catch (e) {
      if (!(e instanceof PageExit)) throw e;
    }
    return out;
  });

  if (session.cookie === '') deleteCookie(c, SESSION_COOKIE, { path: '/' });
  else if (session.cookie) setCookie(c, SESSION_COOKIE, session.cookie, { path: '/', httpOnly: true, sameSite: 'Lax' });
  for (const [k, v] of Object.entries(res.headers)) c.header(k, v);
  c.status(res.status as 200);
  return c.body(new Uint8Array(res.body()));
});

app.onError((e) => {
  console.error(new Date().toISOString(), e); // รายละเอียดลง log เท่านั้น ไม่ส่งให้เบราว์เซอร์
  return new Response('<!doctype html><meta charset="utf-8"><pre style="padding:24px">เกิดข้อผิดพลาดในระบบ - ดูรายละเอียดใน server.log</pre>',
    { status: 500, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
});

const isMain = process.argv[1] && path.resolve(process.argv[1]).replace(/\.ts$/, '.js')
  === path.resolve(new URL(import.meta.url).pathname).replace(/\.ts$/, '.js');
if (isMain) {
  const port = Number(process.env.PORT ?? 8090);
  const hostname = process.env.HOST ?? '0.0.0.0';
  serve({ fetch: app.fetch, port, hostname }, () => console.log(`claim_track ฟังที่ http://${hostname}:${port}/`));
}
