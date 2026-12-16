/**
 * bms.ts - ต่อ HOSxP ผ่าน BMS Session API (แทนการต่อ PostgreSQL / MySQL ตรง)
 *
 * ใช้ตอนแอปเปิดจาก HOSxP Marketplace: HOSxP ส่ง ?bms-session-id=<GUID> มาใน URL
 *   1) GET https://hosxp.net/phapi/PasteJSON?Action=GET&code=<id> -> bms_url + token + ชนิดฐาน + รหัส รพ.
 *   2) POST {bms_url}/api/sql  (Authorization: Bearer <token>) body { sql, app }
 *
 * ข้อจำกัดของ /api/sql ที่ทดสอบกับฐานหาดใหญ่จริง (16 ธ.ค. 2569):
 *   - รันได้แค่ SELECT / WITH / SHOW / DESCRIBE / EXPLAIN - SET statement_timeout ไม่ได้
 *   - ตาราง opdconfig ถูกบล็อก (400) -> รหัส รพ. ใช้ hospital_code จาก session แทน
 *   - placeholder ? ไม่รองรับ · :ชื่อ ต้องยืนเดี่ยว (:a::text ถูกปฏิเสธ SENSITIVE_BLOCKED)
 *     -> แปลงค่าเป็น literal ในข้อความ SQL เอง แบบเดียวกับ PDO::quote() ที่โค้ดเดิมใช้อยู่แล้ว
 *   - ตัวเลขคืนเป็น number · timestamp คืนเป็น "YYYY-MM-DDTHH:MM:SS" (ไม่ใช่ช่องว่างแบบ PDO)
 *   - ชื่อ / เลขบัตร / เบอร์โทร ถูกปิดบางส่วนมาจาก server (เช่น 'ส***') เป็นเรื่องปกติ
 *   - คำตอบใหญ่ถูกตัดเงียบ ๆ -> เช็ค record_count เทียบจำนวนแถวทุกครั้ง
 */
import { toPgSql, type Params, type Row } from './hxconn.js';

export interface BmsSession {
  /** {bms_url} ไม่มี / ท้าย */
  url: string;
  /** Bearer token (bms_session_code หรือ key_value) */
  token: string;
  driver: 'pgsql' | 'mysql';
  dbName: string;
  /** hospital_code ของ session (แทน opdconfig.hospitalcode) */
  hospcode: string;
  hospname: string;
  user: { name: string; doctor_code: string };
  /** unix วินาทีที่ session หมดอายุ */
  exp: number;
}

let current: BmsSession | null = null;

/** session ที่ใช้อยู่ - null = ไม่ได้ใช้ BMS API (ต่อฐานตรงจาก config.enc แบบเดิม) */
export function bms_session(): BmsSession | null {
  return current;
}

export function bms_set_session(s: BmsSession | null): void {
  current = s;
}

const SID_RE = /^[A-Za-z0-9_-]{8,128}$/;

/** แปลงคำตอบของ PasteJSON เป็น BmsSession (โยน Error ถ้าใช้ไม่ได้) */
export function bms_parse_session(j: any, now = Date.now() / 1000): BmsSession {
  if (Number(j?.MessageCode) !== 200 || typeof j?.result?.user_info !== 'object' || j.result.user_info === null) {
    throw new Error('session จาก HOSxP หมดอายุหรือไม่ถูกต้อง กรุณาเปิดจาก HOSxP ใหม่');
  }
  const r = j.result;
  const ui = r.user_info;
  const url = String(ui.bms_url ?? '').trim().replace(/\/+$/, '');
  const token = String(ui.bms_session_code || r.key_value || '').trim();
  if (!/^https:\/\//i.test(url) || token === '') {
    throw new Error('session จาก HOSxP ไม่มีช่องทาง BMS API (bms_url / token)');
  }
  const t = String(ui.bms_database_type ?? '').toLowerCase();
  return {
    url, token,
    driver: t.includes('postgres') ? 'pgsql' : 'mysql',
    dbName: String(ui.bms_database_name ?? ''),
    hospcode: String(ui.hospital_code ?? '').trim(),
    hospname: String(ui.location ?? '').trim(),
    user: { name: String(ui.name ?? '').trim(), doctor_code: String(ui.doctor_code ?? '').trim() },
    exp: now + (Number(r.expired_second) || 36000),
  };
}

/** ถาม hosxp.net ว่า bms-session-id นี้ใช้ได้ไหม */
export async function bms_fetch_session(sid: string): Promise<BmsSession> {
  if (!SID_RE.test(sid)) throw new Error('bms-session-id ไม่ถูกรูปแบบ');
  let res: Response;
  try {
    res = await fetch('https://hosxp.net/phapi/PasteJSON?Action=GET&code=' + encodeURIComponent(sid), {
      redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': 'Mozilla/5.0 (claim_track)' },   // ไม่ส่ง User-Agent = 403
    });
  } catch {
    throw new Error('ติดต่อ HOSxP (hosxp.net) ไม่ได้');
  }
  return bms_parse_session(await res.json().catch(() => null));
}

/* ------------------------------------------------------------------
   ใส่ค่าลง SQL เป็น literal (แทน bind parameter ที่ /api/sql ใช้ไม่ได้)
   ------------------------------------------------------------------ */

/** PDO::quote() - pgsql (standard_conforming_strings) เบิ้ล ' · mysql แบบ mysql_real_escape_string */
export function bms_quote(driver: 'pgsql' | 'mysql', v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('ค่าตัวเลขไม่ถูกต้อง: ' + String(v));
    return String(v);
  }
  if (typeof v === 'bigint') return v.toString();
  /* PDO bind ค่า bool เป็น 1 / '' - ใช้ 1 / 0 ให้เทียบกับคอลัมน์ตัวเลขได้ */
  if (typeof v === 'boolean') return v ? '1' : '0';
  const s = String(v);
  if (s.includes('\0')) throw new Error('ข้อความมีอักขระ NUL');
  if (driver === 'mysql') {
    return "'" + s.replace(/[\n\r\\'"\x1a]/g, (c) =>
      ({ '\n': '\\n', '\r': '\\r', '\\': '\\\\', "'": "\\'", '"': '\\"', '\x1a': '\\Z' })[c] as string) + "'";
  }
  return "'" + s.replace(/'/g, "''") + "'";
}

/** แทน ? / :ชื่อ ด้วยค่า literal (ใช้ตัวแยกคำของ toPgSql - ข้ามเครื่องหมายคำพูด คอมเมนต์ ::cast) */
export function bms_inline(sql: string, params: Params | undefined, driver: 'pgsql' | 'mysql'): string {
  if (!params || (Array.isArray(params) && params.length === 0)) return sql;
  const { text, values } = toPgSql(sql, params);
  /* $n ที่ toPgSql ใส่ - ข้อความในเครื่องหมายคำพูด / คอมเมนต์ที่มี $1 อยู่แล้วต้องไม่โดนแทน
     จึงสแกนซ้ำแบบเดียวกัน แทนเฉพาะ $n ที่อยู่นอกเครื่องหมายคำพูด */
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (c === "'" || c === '"') {
      const q = c; let j = i + 1;
      while (j < text.length) { if (text[j] === q) { if (text[j + 1] === q) { j += 2; continue; } break; } j++; }
      out += text.slice(i, j + 1); i = j; continue;
    }
    if (c === '-' && n === '-') { const j = text.indexOf('\n', i); const e = j < 0 ? text.length : j; out += text.slice(i, e); i = e - 1; continue; }
    if (c === '/' && n === '*') { const j = text.indexOf('*/', i + 2); const e = j < 0 ? text.length : j + 2; out += text.slice(i, e); i = e - 1; continue; }
    if (c === '$' && /[0-9]/.test(n ?? '') && !/[\w$]/.test(text[i - 1] ?? '')) {
      let j = i + 1; while (j < text.length && /[0-9]/.test(text[j])) j++;
      const idx = Number(text.slice(i + 1, j)) - 1;
      if (idx >= 0 && idx < values.length) { out += bms_quote(driver, values[idx]); i = j - 1; continue; }
    }
    out += c;
  }
  return out;
}

/* ------------------------------------------------------------------
   ส่งคำสั่ง: จำกัดจำนวนพร้อมกัน + ลองใหม่เมื่อ tunnel สะดุด
   ------------------------------------------------------------------ */

const MAX_PARALLEL = 4;
let running = 0;
const waiting: (() => void)[] = [];

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= MAX_PARALLEL) await new Promise<void>((r) => waiting.push(r));
  running++;
  try { return await fn(); } finally {
    running--;
    waiting.shift()?.();
  }
}

const TS_RE = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d(?:\.\d+)?)$/;

/** ทำให้ค่าในแถวหน้าตาเหมือนที่ PDO / pg คืน (timestamp ใช้ช่องว่างคั่น) */
function normRow(r: Row): Row {
  for (const k of Object.keys(r)) {
    const v = r[k];
    if (typeof v === 'string' && v.length >= 19 && v[10] === 'T') {
      const m = TS_RE.exec(v);
      if (m) r[k] = m[1] + ' ' + m[2];
    }
  }
  return r;
}

export class BmsError extends Error {
  constructor(msg: string, readonly code: number) { super(msg); }
}

/** tunnel ของ BMS ตัดคำตอบที่ใหญ่เกิน (~ 5 หมื่น - 1 แสนแถวแบบคอลัมน์เดียว) แล้วตอบ 404 หน้า HTML */
export class BmsTooBig extends BmsError {}

/** รัน SQL หนึ่งคำสั่ง คืนแถว + ชื่อคอลัมน์ */
export async function bms_query(s: BmsSession, sql: string, timeoutMs = 180_000): Promise<{ rows: Row[]; fields: { name: string }[] }> {
  if (Date.now() / 1000 > s.exp) throw new BmsError('session ของ HOSxP หมดอายุ กรุณาเปิดจาก HOSxP ใหม่', 401);
  const t0 = Date.now();
  const out = await slot(() => bms_query_once(s, sql, timeoutMs));
  if (trace) trace(Date.now() - t0, out.rows.length, sql);
  return out;
}

/** ตัวจับเวลาคำสั่ง (ใช้ตอนวัดผล) - null = ไม่จับ */
let trace: ((ms: number, rows: number, sql: string) => void) | null = null;
export function bms_trace(fn: typeof trace): void { trace = fn; }

async function bms_query_once(s: BmsSession, sql: string, timeoutMs: number): Promise<{ rows: Row[]; fields: { name: string }[] }> {
  {
    for (let attempt = 0; ; attempt++) {
      let http = 0;
      let j: any = null;
      try {
        const res = await fetch(s.url + '/api/sql', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + s.token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ sql, app: 'claim_track' }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        http = res.status;
        j = await res.json().catch(() => null);
      } catch (e) {
        if (attempt < 2 && !(e instanceof DOMException && e.name === 'TimeoutError')) {
          await new Promise((r) => setTimeout(r, 700 * (attempt + 1)));
          continue;
        }
        throw new BmsError('ติดต่อ BMS API ไม่ได้: ' + (e instanceof Error ? e.message : String(e)), 0);
      }
      const code = Number(j?.MessageCode ?? 0) || 0;
      /* 404 หน้า HTML = คำตอบใหญ่เกิน (ทดสอบหาดใหญ่: 50,000 แถวผ่าน 100,000 แถวได้ 404)
         ไม่ลองซ้ำ - คำสั่งใหญ่ลองซ้ำก็ได้ 404 อีก เสียเวลารอเปล่า ๆ ให้คนเรียกแบ่งช่วงดึงแทน */
      if (http === 404 && j === null) throw new BmsTooBig('BMS API ตัดคำตอบที่ใหญ่เกิน (HTTP 404)', 404);
      /* tunnel ตอบ 429 / 502-504 / 404 ไม่มี JSON เป็นพัก ๆ -> ลองใหม่ */
      if (attempt < 2 && (http === 429 || [502, 503, 504].includes(http) || (http === 404 && j === null))) {
        await new Promise((r) => setTimeout(r, (http === 429 ? 1500 : 700) * (attempt + 1)));
        continue;
      }
      if (http === 401 || http === 501) throw new BmsError('session ของ HOSxP หมดอายุ กรุณาเปิดจาก HOSxP ใหม่', 401);
      if (j === null) throw new BmsError(`BMS API ตอบว่าง (HTTP ${http})`, http);
      if (code !== 200) {
        throw new BmsError(`BMS API ปฏิเสธคำสั่ง (${code || http}): ` + String(j.Message ?? ''), code || http);
      }
      const fieldNames: string[] = Array.isArray(j.field_name) ? j.field_name : [];
      let list: unknown[] = Array.isArray(j.data) ? j.data : j.data && typeof j.data === 'object' ? Object.values(j.data) : [];
      const rows: Row[] = list.map((r) => {
        if (Array.isArray(r)) return normRow(Object.fromEntries(fieldNames.map((f, i) => [f, r[i]])));
        if (!r || typeof r !== 'object') throw new BmsError('BMS API ตอบรูปแบบไม่รู้จัก', 0);
        return normRow(r as Row);
      });
      list = [];
      if (j.record_count !== undefined && j.record_count !== null && Number(j.record_count) !== rows.length) {
        throw new BmsError(`BMS API ส่งข้อมูลไม่ครบ (ได้ ${rows.length} จาก ${Number(j.record_count)} แถว)`, 0);
      }
      const names = fieldNames.length ? fieldNames : rows.length ? Object.keys(rows[0]) : [];
      return { rows, fields: names.map((name) => ({ name })) };
    }
  }
}

/**
 * คำสั่งที่ได้แถวเยอะเกินที่ tunnel ส่งได้ในคำตอบเดียว -> แบ่งตามช่วงค่าของคอลัมน์แรกแล้วดึงทีละช่วง
 *
 *   1) หาจุดตัด: ค่าคอลัมน์แรกทุก ๆ step แถว (row_number() OVER (ORDER BY คอลัมน์แรก))
 *   2) ดึงทีละช่วง: SELECT * FROM (<sql>) _ct_p WHERE c1 > lo AND c1 <= hi  (+ ช่วง c1 IS NULL)
 *
 * ***ลำดับแถวเท่าเดิม*** เมื่อคำสั่งเดิมไม่มี ORDER BY หรือ ORDER BY ขึ้นต้นด้วยคอลัมน์แรก
 * (ภายในช่วงฐานคง ORDER BY ของ subquery ไว้ · ช่วงเรียงจากน้อยไปมาก)
 * เช่น hx_collect เรียง vn แล้วตามลำดับสิทธิ hx_roll หยิบแถวแรกของแต่ละ vn - ห้ามสลับลำดับ
 * แบบเดิมที่ ORDER BY ทุกคอลัมน์ + OFFSET ทำลำดับสิทธินี้พัง จึงเลิกใช้
 * ช่วงที่ยังใหญ่เกิน = หาจุดตัดใหม่ในช่วงนั้นด้วย step ครึ่งหนึ่ง
 */
export async function bms_query_paged(s: BmsSession, sql: string, step = 25_000): Promise<{ rows: Row[]; fields: { name: string }[] }> {
  const inner = sql.trim().replace(/;+\s*$/, '');
  const head = await bms_query(s, `SELECT * FROM (${inner}) _ct_p LIMIT 0`);
  if (head.fields.length === 0) throw new BmsError('แบ่งช่วงดึงไม่ได้: ไม่รู้ชื่อคอลัมน์', 0);
  const name = head.fields[0].name;
  const c1 = s.driver === 'mysql' ? '`' + name.replace(/`/g, '``') + '`' : '"' + name.replace(/"/g, '""') + '"';
  const q = (v: unknown) => bms_quote(s.driver, v);
  const rows: Row[] = [];

  /** ดึงช่วง (lo, hi] - lo / hi = undefined คือไม่มีขอบ */
  const range = async (lo: unknown, hi: unknown, st: number): Promise<void> => {
    const cond = [lo !== undefined ? `${c1} > ${q(lo)}` : '', hi !== undefined ? `${c1} <= ${q(hi)}` : '']
      .filter(Boolean).join(' AND ') || `${c1} IS NOT NULL`;
    const cuts = (await bms_query(s, `SELECT c FROM (SELECT ${c1} AS c, ROW_NUMBER() OVER (ORDER BY ${c1}) AS rn
                                        FROM (${inner}) _ct_p WHERE ${cond}) _ct_c
                                      WHERE MOD(rn, ${st}) = 0 ORDER BY rn`)).rows.map((r) => r['c']);
    const bounds = [lo, ...cuts.filter((c, i) => i === 0 || c !== cuts[i - 1]), hi];
    for (let i = 0; i + 1 < bounds.length; i++) {
      const a = bounds[i], b = bounds[i + 1];
      if (a !== undefined && b !== undefined && a === b) continue;
      const w = [a !== undefined ? `${c1} > ${q(a)}` : '', b !== undefined ? `${c1} <= ${q(b)}` : '']
        .filter(Boolean).join(' AND ') || `${c1} IS NOT NULL`;
      try {
        for (const r of (await bms_query(s, `SELECT * FROM (${inner}) _ct_p WHERE ${w}`)).rows) rows.push(r);
      } catch (e) {
        if (e instanceof BmsTooBig && st > 1_000) { await range(a, b, Math.floor(st / 2)); continue; }
        throw e;
      }
    }
  };
  /* แถวที่คอลัมน์แรกเป็น NULL อยู่ท้ายสุด (PostgreSQL เรียง NULL ไว้ท้ายเมื่อเรียงจากน้อยไปมาก) */
  await range(undefined, undefined, step);
  for (const r of (await bms_query(s, `SELECT * FROM (${inner}) _ct_p WHERE ${c1} IS NULL`)).rows) rows.push(r);
  return { rows, fields: head.fields };
}
