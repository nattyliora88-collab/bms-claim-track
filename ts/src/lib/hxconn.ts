/**
 * hxconn.ts - คอนเนคชันไปฐาน HOSxP (แทน hx() / PDO ใน lib/hosxp.php)
 *
 * ***อ่านอย่างเดียว*** ทุกคอนเนคชันตั้ง default_transaction_read_only = on
 * + statement_timeout + lock_timeout 3s + application_name เหมือนฝั่ง PHP
 *
 * ต่างจาก PDO ตรงที่ Node ต้อง await ทุกคิวรี - ฟังก์ชัน hx_* ที่แตะฐานจึงเป็น async หมด
 *
 * ค่าที่คืนเลียนแบบ PDO ให้โค้ดที่ย้ายมาใช้ (float)/(int) ได้เหมือนเดิม:
 *   - date / timestamp คืนเป็น "สตริง" (PDO ไม่แปลงเป็นวัตถุวันที่)
 *   - numeric / bigint (COUNT, SUM) คืนเป็นสตริง ต้องแปลงเองด้วย toFloat()/toInt()
 *
 * placeholder ใช้ได้ทั้ง ? และ :ชื่อ แบบ PDO - แปลงเป็น $1, $2 ให้เองตอนเป็น PostgreSQL
 */
import pg from 'pg';
import mysql from 'mysql2/promise';
import { hx_config, type HxConfig } from './secureconf.js';
import { bms_inline, bms_query, bms_query_paged, bms_session, BmsTooBig, type BmsSession } from './bms.js';

export type Row = Record<string, any>;
export type Params = unknown[] | Record<string, unknown>;

export interface HxConn {
  driver: 'pgsql' | 'mysql';
  /** ต่อผ่าน BMS Session API = รหัส รพ. จาก session (opdconfig อ่านไม่ได้) · ต่อฐานตรง = undefined */
  hospcode?: string;
  /** fetchAll(PDO::FETCH_ASSOC) */
  query<T extends Row = Row>(sql: string, params?: Params): Promise<T[]>;
  /** fetch() แถวแรก หรือ null */
  one<T extends Row = Row>(sql: string, params?: Params): Promise<T | null>;
  /** fetchColumn() คอลัมน์แรกของแถวแรก - ไม่มีแถว = null (PDO คืน false) */
  value(sql: string, params?: Params): Promise<any>;
  /** fetchAll(PDO::FETCH_COLUMN) */
  column(sql: string, params?: Params): Promise<any[]>;
  /** fetchAll(PDO::FETCH_KEY_PAIR) */
  pairs(sql: string, params?: Params): Promise<Record<string, any>>;
  /**
   * แทน `SET statement_timeout = ms` ของ PHP ที่ตั้งให้คอนเนคชันของคำขอนั้น
   * pool ใช้ร่วมกันทั้งโปรเซส ห้าม SET ลอย ๆ (ค่าจะติดคอนเนคชันไปโดนคำขออื่น)
   * ตัวนี้ยืมคอนเนคชันเดียว ตั้งค่า รัน fn แล้ว RESET คืนก่อนปล่อยกลับ pool
   */
  withTimeout<T>(ms: number, fn: (c: HxConn) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/* PostgreSQL: วันที่/เวลา คืนเป็นสตริงตรง ๆ แบบ PDO */
for (const oid of [1082, 1083, 1114, 1184, 1266]) pg.types.setTypeParser(oid, (v: string) => v);

/**
 * แปลง placeholder แบบ PDO (? หรือ :name) เป็น $n ของ pg
 * ข้ามของที่อยู่ในเครื่องหมายคำพูด / คอมเมนต์ / ::cast
 */
export function toPgSql(sql: string, params?: Params): { text: string; values: unknown[] } {
  const values: unknown[] = [];
  const named = params && !Array.isArray(params) ? params : null;
  const pos = Array.isArray(params) ? params : [];
  let pi = 0;
  const nameIdx = new Map<string, number>();
  let out = '';
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i];
    const n = sql[i + 1];
    if (c === "'" || c === '"') {
      const q = c; let j = i + 1;
      while (j < sql.length) { if (sql[j] === q) { if (sql[j + 1] === q) { j += 2; continue; } break; } j++; }
      out += sql.slice(i, j + 1); i = j; continue;
    }
    if (c === '-' && n === '-') { const j = sql.indexOf('\n', i); const e = j < 0 ? sql.length : j; out += sql.slice(i, e); i = e - 1; continue; }
    if (c === '/' && n === '*') { const j = sql.indexOf('*/', i + 2); const e = j < 0 ? sql.length : j + 2; out += sql.slice(i, e); i = e - 1; continue; }
    if (c === ':' && n === ':') { out += '::'; i++; continue; }
    if (c === '?' && !named) { values.push(pos[pi++]); out += '$' + values.length; continue; }
    if (c === ':' && named && /[A-Za-z_]/.test(n ?? '')) {
      let j = i + 1; while (j < sql.length && /\w/.test(sql[j])) j++;
      const name = sql.slice(i + 1, j);
      const key = name in named ? name : (':' + name) in named ? ':' + name : null;
      if (key !== null) {
        let idx = nameIdx.get(name);
        if (idx === undefined) { values.push(named[key]); idx = values.length; nameIdx.set(name, idx); }
        out += '$' + idx; i = j - 1; continue;
      }
    }
    out += c;
  }
  return { text: out, values };
}

function namedToPositional(sql: string, params?: Params): { sql: string; values: unknown[] } {
  if (!params || Array.isArray(params)) return { sql, values: params ?? [] };
  const { text, values } = toPgSql(sql, params);
  // mysql ใช้ ? : แปลง $n กลับเป็น ? ตามลำดับที่ปรากฏ
  const vals: unknown[] = [];
  const s = text.replace(/\$(\d+)/g, (_m, d) => { vals.push(values[Number(d) - 1]); return '?'; });
  return { sql: s, values: vals };
}

type Runner = (sql: string, params?: Params) => Promise<{ rows: Row[]; fields: { name: string }[] }>;

/** query/one/value/column/pairs จากตัวรันคิวรีตัวเดียว (ใช้ทั้ง pool และคอนเนคชันที่ยืมมา) */
function wrap(driver: 'pgsql' | 'mysql', run: Runner): Omit<HxConn, 'withTimeout' | 'close'> {
  return {
    driver,
    async query(sql, params) { return (await run(sql, params)).rows as any; },
    async one(sql, params) { return ((await run(sql, params)).rows[0] ?? null) as any; },
    async value(sql, params) {
      const r = await run(sql, params);
      return r.rows.length ? r.rows[0][r.fields[0].name] : null;
    },
    async column(sql, params) {
      const r = await run(sql, params);
      const f = r.fields[0]?.name;
      return f === undefined ? [] : r.rows.map((x) => x[f]);
    },
    async pairs(sql, params) {
      const r = await run(sql, params);
      const [a, b] = [r.fields[0]?.name, r.fields[1]?.name];
      const o: Record<string, any> = {};
      if (a !== undefined && b !== undefined) for (const x of r.rows) o[String(x[a])] = x[b];
      return o;
    },
  };
}

async function makePg(c: HxConfig): Promise<HxConn> {
  const pool = new pg.Pool({
    host: c.host, port: c.port, database: c.name, user: c.user, password: c.pass,
    max: 4,
    connectionTimeoutMillis: 15000,
    application_name: 'claim_track (BMS)',
    // ฐาน HOSxP เป็น WIN874 - ให้ PostgreSQL แปลงเป็น UTF8 ตั้งแต่ต้นทาง
    options: `-c client_encoding=UTF8 -c statement_timeout=${Math.trunc(c.timeout_ms)}`
           + ' -c default_transaction_read_only=on -c lock_timeout=3s',
  });
  pool.on('error', () => { /* คอนเนคชันว่างหลุด - pool สร้างใหม่ให้เอง */ });
  const run = async (sql: string, params?: Params) => {
    const { text, values } = toPgSql(sql, params);
    return pool.query({ text, values });
  };
  await pool.query('SELECT 1'); // PDO ต่อทันทีตอน new - ให้ error โผล่ที่ hx() เหมือนกัน
  const base = wrap('pgsql', run);
  const self: HxConn = {
    ...base,
    async withTimeout(ms, fn) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query(`SET statement_timeout = ${Math.trunc(ms)}`);
        const sub: HxConn = {
          ...wrap('pgsql', async (sql, params) => {
            const { text, values } = toPgSql(sql, params);
            return client.query({ text, values });
          }),
          withTimeout: (_ms, f) => f(sub),
          async close() { /* คอนเนคชันยืม - ไม่ปิด */ },
        };
        return await fn(sub);
      } finally {
        try { await client.query('RESET statement_timeout'); } catch (e) { broken = e as Error; }
        client.release(broken); // RESET ไม่ผ่าน = ทิ้งคอนเนคชันนี้ ไม่ให้ค่าค้างกลับเข้า pool
      }
    },
    async close() { await pool.end(); },
  };
  return self;
}

async function makeMysql(c: HxConfig): Promise<HxConn> {
  const pool = mysql.createPool({
    host: c.host, port: c.port, database: c.name, user: c.user, password: c.pass,
    connectionLimit: 4, connectTimeout: 15000, charset: 'utf8_general_ci',
    dateStrings: true, supportBigNumbers: true, bigNumberStrings: true, decimalNumbers: false,
  });
  pool.on('connection', (conn) => {
    conn.query(`SET SESSION MAX_EXECUTION_TIME=${Math.trunc(c.timeout_ms)}`);
  });
  const run = async (sql: string, params?: Params) => {
    const p = namedToPositional(sql, params);
    const [rows, fields] = await pool.query(p.sql, p.values);
    return { rows: rows as Row[], fields: (fields ?? []) as { name: string }[] };
  };
  await pool.query('SELECT 1');
  const self: HxConn = {
    ...wrap('mysql', run),
    // MySQL ตั้ง MAX_EXECUTION_TIME ไว้ทั้ง pool แล้ว - PHP ฝั่ง MySQL ก็ไม่ได้ปรับรายหน้า
    withTimeout: (_ms, fn) => fn(self),
    async close() { await pool.end(); },
  };
  return self;
}

/**
 * Node รวม error ตอนต่อหลายที่อยู่ (IPv4+IPv6) เป็น AggregateError ที่ message ว่าง
 * cron_sync / หน้าตั้งค่าโชว์ e.message ตรง ๆ -> "ล้มเหลว: " แล้วไม่มีอะไรต่อ
 * รวมข้อความย่อยขึ้นมาให้เห็นสาเหตุเหมือนฝั่ง PDO
 */
function connError(e: unknown): Error {
  if (e instanceof Error && e.message) return e;
  const subs = (e as { errors?: unknown[] })?.errors;
  const msg = Array.isArray(subs) && subs.length
    ? subs.map((x) => (x instanceof Error ? x.message : String(x))).join(' / ')
    : String((e as { code?: string })?.code ?? e ?? 'ต่อฐาน HOSxP ไม่ได้');
  return new Error(msg || 'ต่อฐาน HOSxP ไม่ได้');
}

/** ต่อผ่าน BMS Session API (/api/sql) - ไม่มี pool / timeout ต่อคอนเนคชัน (SET ใช้ไม่ได้) */
function makeBms(s: BmsSession): HxConn {
  const run = async (sql: string, params?: Params) => {
    const text = bms_inline(sql, params, s.driver);
    try {
      return await bms_query(s, text);
    } catch (e) {
      if (e instanceof BmsTooBig) return bms_query_paged(s, text);   // ได้แถวเยอะเกิน -> ทีละหน้า
      throw e;
    }
  };
  const self: HxConn = {
    ...wrap(s.driver, run),
    hospcode: s.hospcode,
    withTimeout: (_ms, fn) => fn(self),
    async close() { /* ไม่มีคอนเนคชันค้าง */ },
  };
  return self;
}

let conn: Promise<HxConn> | null = null;
let connKey = '';

/**
 * pool เดียวต่อโปรเซส (PHP: static $pdo ต่อคำขอ)
 * PHP อ่าน config.enc ใหม่ทุกคำขอ - reset_request_state() ล้างค่าที่จำไว้ แล้วตรงนี้เทียบ
 * ถ้าค่าเชื่อมต่อเปลี่ยน (แก้จากหน้าตั้งค่า หรือมีคนวางไฟล์ใหม่) ปิด pool เก่าแล้วต่อใหม่
 */
export function hx(): Promise<HxConn> {
  const bs = bms_session();
  if (bs) {
    const key = 'bms|' + bs.url + '|' + bs.token;
    if (key !== connKey || !conn) { connKey = key; conn = Promise.resolve(makeBms(bs)); }
    return conn;
  }
  const key = JSON.stringify(hx_config());
  if (conn && key !== connKey) {
    const old = conn; conn = null;
    old.then((x) => x.close()).catch(() => { /* */ });
  }
  connKey = key;
  if (!conn) {
    const c = hx_config();
    /* host ว่าง = ยังไม่ได้ตั้งค่า - pg จะไปต่อ localhost เอง (PDO ไปทาง unix socket แล้วล้ม)
       เครื่อง รพ. อาจมี PostgreSQL อื่นอยู่ในเครื่อง ห้ามเผลอไปต่อตัวนั้น ให้ล้มทันที */
    if (c.host.trim() === '') {
      return Promise.reject(new Error('ยังไม่ได้ตั้งค่าการเชื่อมต่อ HOSxP (host ว่าง)'));
    }
    conn = (c.driver === 'mysql' ? makeMysql(c) : makePg(c)).catch((e) => { throw connError(e); });
    conn.catch(() => { conn = null; }); // ต่อไม่ติด - ครั้งหน้าลองใหม่
  }
  return conn;
}

/** ปิดคอนเนคชัน (ตอนเปลี่ยนค่าเชื่อมต่อ / cron จบงาน) */
export async function hx_close(): Promise<void> {
  const c = conn; conn = null;
  if (c) { try { await (await c).close(); } catch { /* */ } }
}
