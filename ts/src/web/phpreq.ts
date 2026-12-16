/**
 * phpreq.ts - แปลง query string / form แบบเดียวกับ PHP ($_GET / $_POST)
 *
 * PHP แปลง a[]=1&a[]=2 เป็น array, a[x][y]=1 เป็น array ซ้อน, จุดและช่องว่างในชื่อเป็น _
 * หน้าเว็บที่ย้ายมาอ่าน $_POST['rows'][3]['code'] ได้แบบเดิม
 */

export type PhpVal = string | PhpArr;
export interface PhpArr { [k: string]: PhpVal }

/** เพิ่มค่า 1 คู่ลงใน target ตามกติกาของ php_register_variable */
export function phpAssign(target: PhpArr, rawName: string, value: string): void {
  let name = rawName;
  // ตัดช่องว่างนำหน้า, แทน ' ' และ '.' ในชื่อชั้นแรกด้วย '_' (เหมือน PHP)
  name = name.replace(/^ +/, '');
  const br = name.indexOf('[');
  let base = br < 0 ? name : name.slice(0, br);
  let rest = br < 0 ? '' : name.slice(br);
  if (br >= 0 && !/\]/.test(rest)) { base = name; rest = ''; } // '[' ที่ไม่ปิด = ชื่อธรรมดา
  base = base.replace(/[ .]/g, '_');
  if (br >= 0 && rest === '') base = base.replace(/\[/g, '_');
  if (base === '') return;
  const keys: (string | null)[] = [];
  let m: RegExpExecArray | null;
  const re = /^\[([^\]]*)\]/;
  while (rest && (m = re.exec(rest))) { keys.push(m[1] === '' ? null : m[1]); rest = rest.slice(m[0].length); }
  if (!keys.length) { target[base] = value; return; }
  let cur: PhpArr = target;
  let k: string = base;
  for (const nk of keys) {
    let next = cur[k];
    if (typeof next !== 'object' || next === null) { next = {}; cur[k] = next; }
    cur = next;
    k = nk === null ? String(nextIndex(cur)) : nk;
  }
  cur[k] = value;
}

function nextIndex(a: PhpArr): number {
  let max = -1;
  for (const k of Object.keys(a)) if (/^(0|-?[1-9]\d*)$/.test(k)) max = Math.max(max, Number(k));
  return max + 1;
}

/** แปลง query string แบบ PHP (+ เป็นช่องว่าง) */
export function parsePhpQuery(qs: string): PhpArr {
  const out: PhpArr = {};
  for (const part of qs.replace(/^\?/, '').split('&')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    const dec = (s: string) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };
    const name = dec(eq < 0 ? part : part.slice(0, eq));
    const val = eq < 0 ? '' : dec(part.slice(eq + 1));
    phpAssign(out, name, val);
  }
  return out;
}

/** อ่านค่าแบบ (string)($_GET['x'] ?? '') */
export function str(v: PhpVal | undefined | null, d = ''): string {
  return typeof v === 'string' ? v : v === undefined || v === null ? d : 'Array';
}
