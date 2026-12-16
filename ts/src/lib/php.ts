/**
 * php.ts - ตัวช่วยที่ทำงาน "เหมือน PHP เป๊ะ" สำหรับโค้ดที่ย้ายมา
 *
 * ***ตัวเลขเงินต้องตรงกับฝั่ง PHP ทุกสตางค์*** จุดที่ JS ต่างจาก PHP เงียบ ๆ:
 *   - Math.round(-2.5) = -2 แต่ PHP round(-2.5) = -3 (ปัดออกจากศูนย์)
 *   - (0.285).toFixed(2) = '0.28' แต่ PHP round(0.285, 2) = 0.29 (PHP แก้ทศนิยมลอยก่อน)
 *   - number_format ปัดแบบ round() ของ PHP
 * ใช้ฟังก์ชันในไฟล์นี้แทนการเขียนเองทุกครั้ง
 */

/** PHP round() - ปัดครึ่งออกจากศูนย์ พร้อมแก้ปัญหาทศนิยมลอยแบบ PHP (pre-rounding) */
export function round(value: number, precision = 0): number {
  if (!Number.isFinite(value)) return value;
  const f = Math.pow(10, precision);
  let tmp = value * f;
  // PHP ใช้ php_round_helper กับค่าที่ pre-round ไว้ 15 หลักนัยสำคัญ
  tmp = Number(tmp.toPrecision(15));
  const r = tmp >= 0 ? Math.floor(tmp + 0.5) : Math.ceil(tmp - 0.5);
  const out = r / f;
  return Number.isFinite(out) ? (Number(out.toPrecision(15)) || out) : value; // || out: คง -0 ไว้ (PHP round(-0.03, 1) = -0)
}

/** PHP number_format() */
export function number_format(num: number | string | null | undefined, decimals = 0,
                              decPoint = '.', thousandsSep = ','): string {
  let n = typeof num === 'number' ? num : Number(num ?? 0);
  if (!Number.isFinite(n)) n = 0;
  const r = round(n, decimals);
  const neg = r < 0;
  const abs = Math.abs(r).toFixed(decimals);
  let [ip, fp] = abs.split('.');
  ip = ip.replace(/\B(?=(\d{3})+(?!\d))/g, thousandsSep);
  let s = fp !== undefined && decimals > 0 ? ip + decPoint + fp : ip;
  // PHP ไม่ใส่ - หน้า 0 (number_format(-0.001, 2) = '-0.00' ใน PHP 8.0+ คือ '-0' ถูกตัด) 
  if (neg && /[1-9]/.test(s)) s = '-' + s;
  return s;
}

/** htmlspecialchars() ค่าตั้งต้นของ PHP 8.1+ (ENT_QUOTES | ENT_SUBSTITUTE) */
export function h(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[c] as string);
}

/** PHP (float) cast: '12abc' -> 12, null/'' -> 0 */
export function toFloat(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === null || v === undefined) return 0;
  const m = String(v).trim().match(/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/);
  return m ? Number(m[0]) : 0;
}

/** PHP (int) cast: ตัดทศนิยมทิ้งเข้าหาศูนย์ */
export function toInt(v: unknown): number {
  const f = toFloat(v);
  return f < 0 ? Math.ceil(f) : Math.floor(f);
}

/** PHP empty() */
export function empty(v: unknown): boolean {
  if (v instanceof Map || v instanceof Set) return v.size === 0; // แทน array ของ PHP
  return v === null || v === undefined || v === false || v === 0 || v === '' || v === '0'
    || (Array.isArray(v) && v.length === 0)
    || (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 0);
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** PHP date() รองรับเฉพาะตัวอักษรที่โค้ดนี้ใช้: Y y m n d j t H i s G N w */
export function date(fmt: string, d: Date = new Date()): string {
  let out = '';
  for (let i = 0; i < fmt.length; i++) {
    const c = fmt[i];
    switch (c) {
      case 'Y': out += d.getFullYear(); break;
      case 'y': out += pad(d.getFullYear() % 100); break;
      case 'm': out += pad(d.getMonth() + 1); break;
      case 'n': out += d.getMonth() + 1; break;
      case 'd': out += pad(d.getDate()); break;
      case 'j': out += d.getDate(); break;
      case 't': out += new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); break;
      case 'H': out += pad(d.getHours()); break;
      case 'G': out += d.getHours(); break;
      case 'i': out += pad(d.getMinutes()); break;
      case 's': out += pad(d.getSeconds()); break;
      case 'N': out += d.getDay() === 0 ? 7 : d.getDay(); break;
      case 'w': out += d.getDay(); break;
      case '\\': i++; out += fmt[i] ?? ''; break;
      default: out += c;
    }
  }
  return out;
}

/** แปลง 'YYYY-MM-DD' หรือ 'YYYY-MM-DD HH:MM:SS' เป็น Date เวลาท้องถิ่น (แทน strtotime แบบง่าย) */
export function parseYmd(s: string): Date | null {
  const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
}

/** strtotime() ของสตริงวันที่ -> วินาที (null ถ้าแปลงไม่ได้) */
export function strtotime(s: string): number | null {
  const d = parseYmd(s);
  return d ? Math.floor(d.getTime() / 1000) : null;
}

/** time() */
export function time(): number {
  return Math.floor(Date.now() / 1000);
}

/* PORT: (string)$float ของ PHP 8 = sprintf('%.14G') ตาม ini precision=14
   เช่น 0.1+0.2 -> '0.3', 1e15 -> '1.0E+15' (JS String() ให้ 17 หลัก)
   ข้อต่างที่รู้: ค่าที่อยู่กึ่งกลางพอดีที่หลักที่ 15 PHP ปัดเข้าคู่ JS ปัดขึ้น */
export function php_float_str(n: number): string {
  if (Number.isNaN(n)) return 'NAN';
  if (!Number.isFinite(n)) return n > 0 ? 'INF' : '-INF';
  if (n === 0) return Object.is(n, -0) ? '-0' : '0';
  const [mant, ex] = Math.abs(n).toExponential(13).split('e');
  const e = Number(ex);
  const sign = n < 0 ? '-' : '';
  if (e < -4 || e >= 14) {
    let m = mant.replace(/0+$/, '');
    m = m.endsWith('.') ? m + '0' : m;
    return sign + m + 'E' + (e < 0 ? '-' : '+') + Math.abs(e);
  }
  return sign + String(Number(Math.abs(n).toPrecision(14)));
}
/* PORT: PDO ของ PHP bind ทุกค่าเป็นสตริง ตัวเลขทศนิยมจึงถูกเขียนลงฐานแบบ 14 หลัก
   (-1140.1499999999999 ลงฐานเป็น -1140.15) ค่า float ที่ bind ต้องผ่านตัวนี้ ไม่งั้นฐานไม่ตรง PHP */
export function pdo_float(n: number): number {
  return Number.isFinite(n) ? Number(php_float_str(n)) : n;
}

/** urlencode() ของ PHP - เข้ารหัสทุกตัวยกเว้น A-Z a-z 0-9 - _ . และช่องว่างเป็น + */
export function urlencode(s: unknown): string {
  return Array.from(Buffer.from(String(s ?? ''), 'utf8'))
    .map((b) => {
      const c = String.fromCharCode(b);
      if (/[A-Za-z0-9_.-]/.test(c)) return c;
      if (b === 0x20) return '+';
      return '%' + b.toString(16).toUpperCase().padStart(2, '0');
    }).join('');
}

/** rawurlencode() ของ PHP - เหมือน urlencode แต่ช่องว่างเป็น %20 และไม่เข้ารหัส ~ */
export function rawurlencode(s: unknown): string {
  return urlencode(s).replace(/\+/g, '%20').replace(/%7E/g, '~');
}
