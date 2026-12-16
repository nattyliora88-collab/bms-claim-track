import fs from 'node:fs';
/**
 * bms-check.mts - รัน ct_compute ผ่าน BMS Session API (อ่านอย่างเดียว) เพื่อวัดเวลา / เทียบผล
 *
 *   1) เอา bms-session-id จาก HOSxP แล้วเก็บคำตอบของ PasteJSON ไว้นอก repo (ห้าม commit - ใช้แทนการล็อกอินได้):
 *      curl -s -A 'Mozilla/5.0' "https://hosxp.net/phapi/PasteJSON?Action=GET&code=<id>" > /ที่ปลอดภัย/sess.json
 *   2) SESS=/ที่ปลอดภัย/sess.json CT_DB=/tmp/x.sqlite OUT=/tmp/r.json npx tsx tools/bms-check.mts 2026-12-15 2026-12-15
 *      stderr = คำสั่งที่ช้าที่สุด 25 อันดับ · เทียบผลสองไฟล์: python3 tools/bms-cmp.py a.json b.json
 */
const L = new URL('../src/lib/', import.meta.url).href;
const bms = await import(L + 'bms.ts');
const sess = bms.bms_parse_session(JSON.parse(fs.readFileSync(process.env.SESS!, 'utf8')));
bms.bms_set_session(sess);
const tr: any[] = []; bms.bms_trace((ms: number, rows: number, sql: string) => tr.push([ms, rows, sql.replace(/\s+/g,' ').slice(0,160)]));
process.on('exit', () => { tr.sort((a,b)=>b[0]-a[0]); const tot=tr.reduce((a,b)=>a+b[0],0); console.error('QUERIES', tr.length, 'sum', (tot/1000).toFixed(1)+'s'); for (const x of tr.slice(0,25)) console.error((x[0]/1000).toFixed(1)+'s', x[1]+'r', x[2]); });
// นับคำสั่ง + เวลา
let n = 0, ms = 0; const slow: [number, string][] = [];
const hxc = await import(L + 'hxconn.ts');
const orig = bms.bms_query;
const { hx_probe, hx_hospcode } = await import(L + 'hosxp.ts');
const { ct_db } = await import(L + 'db.ts');
const { ct_compute } = await import(L + 'compute.ts');
console.log('probe', JSON.stringify(await hx_probe()));
console.log('hospcode', await hx_hospcode());
const d1 = process.argv[2] ?? '2026-12-15', d2 = process.argv[3] ?? d1;
const t = performance.now();
const r = await ct_compute(ct_db(), d1, d2);
console.log('compute', d1, d2, ((performance.now() - t) / 1000).toFixed(1) + 's');
if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(r, null, 1)); else console.log(JSON.stringify(r, null, 1).slice(0, 4000));
void orig; void hxc; void n; void ms; void slow;
