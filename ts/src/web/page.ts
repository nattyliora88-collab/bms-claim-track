/**
 * page.ts - สัญญาระหว่างตัวเว็บเซิร์ฟเวอร์กับ "หน้า" ที่ย้ายมาจากไฟล์ .php
 *
 * หน้า PHP เขียนแบบ echo ไล่ลงไป + header() + exit กลางทาง
 * ตัวนี้ให้หน้า TS เขียนโครงเดียวกันได้: out.echo(...), out.header(...), throw out.exit()
 * จะได้เทียบกับต้นฉบับบรรทัดต่อบรรทัด
 */
import type { SessionStore, AuthUser } from '../lib/auth.js';
import type { PhpArr } from './phpreq.js';

export interface UploadedFile {
  name: string;
  type: string;
  size: number;
  /** เนื้อไฟล์ (แทน file_get_contents($_FILES[..]['tmp_name'])) */
  data: Buffer;
}

export interface PageReq {
  method: string;
  /** path ที่ร้องขอ เช่น 'index.php' หรือ 'api/save.php' */
  path: string;
  /** $_SERVER['REQUEST_URI'] เช่น '/index.php?m=2569-09' */
  requestUri: string;
  /** $_GET */
  get: PhpArr;
  /** $_POST (form-urlencoded / multipart) */
  post: PhpArr;
  /** $_REQUEST = $_GET + $_POST (POST ทับ) ตาม request_order = "GP" ค่าตั้งต้นของ PHP */
  request: PhpArr;
  /** $_FILES (เฉพาะชั้นเดียว name="upload") */
  files: Record<string, UploadedFile>;
  /** php://input */
  rawBody: Buffer;
  session: SessionStore;
  /** ผู้ใช้ตอนเริ่มคำขอ - หลัง login/logout ให้อ่าน auth_user(session) */
  user: AuthUser | null;
}

/** ใช้ throw เพื่อจบหน้ากลางทาง แทน exit; */
export class PageExit {
  readonly __pageExit = true;
}

export class PageOut {
  status = 200;
  headers: Record<string, string> = { 'Content-Type': 'text/html; charset=UTF-8' };
  private chunks: (string | Buffer)[] = [];

  echo(...s: (string | number | Buffer)[]): void {
    for (const x of s) this.chunks.push(typeof x === 'number' ? String(x) : x);
  }
  /** header('Name: value') - Location: ตั้ง status 302 ให้เองเหมือน PHP (ถ้ายังเป็น 200) */
  header(name: string, value: string): void {
    this.headers[name] = value;
    if (name.toLowerCase() === 'location' && this.status === 200) this.status = 302;
  }
  /** http_response_code() */
  code(n: number): void { this.status = n; }
  /** header('Location: x'); exit; */
  redirect(loc: string): PageExit { this.header('Location', loc); return new PageExit(); }
  /** exit; - ใช้ throw out.exit() */
  exit(): PageExit { return new PageExit(); }
  /** echo json_encode($a, JSON_UNESCAPED_UNICODE); exit; */
  json(v: unknown): PageExit {
    this.echo(phpJson(v));
    return new PageExit();
  }
  body(): Buffer {
    return Buffer.concat(this.chunks.map((c) => (typeof c === 'string' ? Buffer.from(c, 'utf8') : c)));
  }
}

/**
 * json_encode($v, JSON_UNESCAPED_UNICODE) - ต่างจาก JSON.stringify ตรง "/" -> "\/"
 * (ตัวเลขทศนิยมใช้ serialize_precision = -1 ของ PHP 7.1+ ซึ่งเท่ากับของ JS แล้ว)
 */
export function phpJson(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (x instanceof Map ? Object.fromEntries(x) : x instanceof Set ? [...x] : x))
    .replace(/\//g, '\\/');
}

export type Page = (req: PageReq, out: PageOut) => Promise<void> | void;
