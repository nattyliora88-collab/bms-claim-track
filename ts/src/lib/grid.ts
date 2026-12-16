/**
 * ===== ตารางสรุปรายสิทธิ ตามแบบที่พี่ปรางค์ให้มา =====
 * ***โครงเป็น OPD กับ IPD อยู่ข้าง ๆ กัน*** แถวเดียวเห็นทั้งสองฝั่ง (ไม่ใช่สองบล็อกบนล่าง)
 *   สิทธิการรักษา | OPD (6 ช่อง x จำนวนเงิน/จำนวนเคส) | IPD (6 ช่อง x จำนวนเงิน/จำนวนเคส)
 *
 * ใช้สองหน้า คนละชุดคอลัมน์ (mazza 3 พ.ย. 2569)
 *   present.php  mode = 'prang'  ชุดที่พี่ปรางค์แนะนำ + แยก UC เหมาจ่าย/เบิกรายเคส
 *   index.php    mode = 'native' ชุดคอลัมน์ตั้งต้นของเราเอง ไม่แยก UC
 *                (ไม่แยกเพราะข้างล่างเป็นตารางละเอียดรายกอง ถ้าแยกจะอ่านไม่ตรงกัน)
 *
 * ***ข้อมูลมาจาก $rows ชุดเดียวกับตารางหลัก*** ไม่ได้ยิงฐานใหม่ จึงไม่มีผลกับความเร็ว
 *
 * (ย้ายจาก lib/grid.php - sync ทั้งไฟล์)
 */
import { ct_setting, ct_hosp_code_label } from './db.js';
import { round, number_format, toFloat, h as hsc } from './php.js';

/** [ชื่อหัว, คีย์เงิน, คีย์เคส, คลาสสี] */
export type GridCol = [string, string, string, string];
/** [เงิน, เคส|null] */
export type GridCell = [number, number | null];
export type GridVals = Record<string, GridCell>;
/** แถวจาก ct_month_rows() / ct_rows_from_compute() */
export type GridRow = Record<string, any>;
/** ยอดแยกกลุ่มของช่อง "ที่ยังไม่ส่งเบิก" [fund_code => [out|own|rest => [n, a]]] */
export type GridSplit = Record<string, Record<string, { n?: unknown; a?: unknown }>>;
/** PORT: แทน `?array &$sumOut` ของ PHP (by-reference) - ส่ง { value } เข้ามา ฟังก์ชันจะเขียนผลลง .value */
export type GridSumRef = { value: Record<string, GridVals> | null };

/** PHP trim() ค่าตั้งต้น (" \t\n\r\0\x0B") - String.trim ของ JS ตัดช่องว่าง unicode ด้วย */
function php_trim(s: string): string {
  return s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');
}

/** ชุดคอลัมน์ของแต่ละโหมด: key => [ชื่อหัว, คีย์เงิน, คีย์เคส, คลาสสี] */
export function ct_grid_cols(mode: string): Record<string, GridCol> {
  if (mode === 'native') {
    return {
      'tot':   ['จำนวน (ผลรวม)',      'amount_hosxp',  'cases_total',  'pt'],
      'sent':  ['ยอดส่งเบิก',         'amount_sent',   'cases_sent',   ''],
      'wait':  ['รอส่งเบิก',           'amount_wait',   'cases_wait',   'pw'],
      'pass':  ['ผ่าน',               'amount_pass',   'cases_pass',   'pg'],
      'recv':  ['ได้รับเงิน',          'amount_recv',   'cases_recv',   'pg'],
      'copen': ['ไม่ผ่าน ยังค้าง',     'amount_c_open', 'cases_c_open', ''],
      'check': ['ส่งแล้วรอตรวจสอบ',   'amount_check',  'cases_check',  ''],
    };
  }
  /* ***ข้อความตามที่พี่ปรางค์เขียนมาในไฟล์*** ห้ามเปลี่ยนเอง */
  return {
    'tot':    ['จำนวน (ผลรวม)',              '', '', 'pt'],
    'recv':   ['ผลรวมรับเงิน (ตาม STM)',     '', '', 'pg'],
    /* ***ช่องนี้มีสามอย่างปนกัน*** (mazza 4 พ.ย. 2569 ให้เปลี่ยนชื่อให้สื่อครบ)
       ส่งแล้วรอ REP ตอบ (ยังมีสิทธิได้เงิน) · ตอบแล้วแต่ได้ไม่ครบตาม Fee Schedule ·
       เหมาจ่ายที่ไม่มี REP แน่นอน  ชื่อเดิม "ส่งไปแล้วรอ (ตอบ STM)" สื่อแค่อย่างแรก */
    'wait':   ['ยังไม่ได้รับเงิน (ได้รับ REP / ไม่มี REP)', '', '', ''],
    'nosend': ['ที่ยังไม่ส่งเบิก',           '', '', 'pw'],
    'copen':  ['รอแก้ C',                   '', '', ''],
    /* ช่องเดียวที่เพิ่มจากของพี่ปรางค์ - กันไม่ให้ "0 เคสแต่มีเงิน" ไปโผล่ช่องรอเงิน */
    'cut':    ['ส่วนต่าง (ไม่ได้ตาม DRG)', '', '', ''],
  };
}

/**
 * แปลงหนึ่งแถวกองทุนเป็นค่าของแต่ละช่อง
 * @return array [key => [เงิน, เคส|null]]  เคส = null แปลว่าช่องนั้นไม่มีจำนวนเคส
 */
/**
 * ***ฝั่งผู้ป่วยนอกไม่มีช่อง "ส่วนต่าง"*** (mazza 3 พ.ย. 2569 "ยังไงก็จ่ายตามยอดเต็ม")
 * ฝั่งผู้ป่วยในจ่ายตาม DRG x อัตราต่อ RW ไม่ได้จ่ายตามยอดเรียกเก็บ สองยอดจึงต่างกันเป็นปกติ
 * ***ไม่ใช่เงินที่ถูกหัก*** (3 พ.ย. 2569 ไล่ ข้าราชการ IPD ส.ค. ยอดลูกหนี้ 13.59 ใบแจ้งยอด 11.98
 * 284 ใบเท่ากันทั้งสองฝั่ง ต่างกัน 1.61 ล้าน และ STM มี drg/adjrw ติดมาด้วย รวม adjRW 670.13)
 * เงินที่ยังไม่เข้าของฝั่งนอกจึงเป็น "ติดเงิน" ล้วน ๆ ไม่ต้องแยกช่อง
 */
/** ช่องที่ไม่มีจำนวนเคส -> กินที่แค่ช่องย่อยเดียว */
export function ct_grid_nocase(mode: string, k: string): boolean {
  return mode === 'prang' && k === 'cut';
}

export function ct_grid_cols_sec(mode: string, sec: string): Record<string, GridCol> {
  const c = ct_grid_cols(mode);
  /* ***ไม่มีช่องส่วนต่างแล้วทั้งสองฝั่ง*** (mazza 4 พ.ย. 2569)
     เงินที่ได้ไม่ครบไปรวมในช่อง "ยังไม่ได้รับเงิน" ซึ่งชื่อช่องครอบไว้อยู่แล้ว
     (ฝั่งนอกเอาออกไปแล้วเมื่อคืน รอบนี้เอาฝั่งในออกด้วย) */
  if (mode === 'prang') delete c['cut'];
  return c;
}

/**
 * @param bool $splitCap แยกเหมาจ่ายไปเป็นอีกบรรทัดแล้ว -> อย่าบวกกลับเข้าผลรวมของบรรทัดนี้
 */
/**
 * ***ปัดยอดให้เท่ากับที่โชว์บนจอ*** (mazza 4 พ.ย. 2569 "ทำไมยอดรวมหายไป 0.01")
 * จอโชว์เป็นล้านบาท 2 ตำแหน่ง (ต่ำกว่าหมื่นโชว์ 3) ถ้าเก็บยอดเต็มไว้บวกแล้วค่อยปัดตอนโชว์
 * ผลรวมจะไม่เท่ากับที่คนอ่านเอาเลขบนจอมาบวกเอง ต่างกันหลักสตางค์
 * ปัดตั้งแต่ต้นทางทุกช่อง แล้วคิดช่องที่เหลือกับผลรวมจากค่าที่ปัดแล้ว
 * ***ต้องใช้ฟังก์ชันนี้ทุกที่ที่ป้อนยอดเข้าตาราง*** ไม่งั้นจะมีช่องที่หลุดไปใช้ค่าเต็ม
 */
export function ct_grid_round(v: number): number {
  const m = v / 1000000;
  const x = round(m, Math.abs(m) < 0.01 ? 3 : 2) * 1000000;
  /* ***ห้ามปัดยอดที่มีจริงให้เป็นศูนย์*** ช่องที่มี 1 เคสแต่เงินไม่ถึงพัน
     จะกลายเป็นขีดเหมือนไม่มีเงินเลย (ต.ค. 69 อปท. รอแก้ C 1 เคส) */
  return (x === 0 && v !== 0) ? v : x;
}

export function ct_grid_calc(r: GridRow, mode: string, sec = '', splitCap = false): GridVals {
  if (mode === 'native') {
    const out: GridVals = {};
    for (const [k, c] of Object.entries(ct_grid_cols('native')))
      out[k] = [toFloat(r[c[1]] ?? 0), toFloat(r[c[2]] ?? 0)];
    return out;
  }
  const tot = toFloat(r['cases_total']);  const totA = toFloat(r['amount_hosxp']);
  const snt = toFloat(r['cases_sent']);   const sntA = toFloat(r['amount_sent']);
  const cap = toFloat(r['cases_norep']);  let capA = toFloat(r['amount_norep']);
  const rcv = toFloat(r['cases_recv']);   let rcvA = toFloat(r['amount_recv']);
  const cop = toFloat(r['cases_c_open']); let copA = toFloat(r['amount_c_open']);
  const noC = Math.max(0, tot - snt - cap); let noA = Math.max(0, totA - sntA - capA);
  const wtC = Math.max(0, snt - rcv - cop);
  /**
   * ***ห้ามครอบ max(0)*** ของเดิมครอบไว้ พอได้เงินมากกว่าที่ยื่น ส่วนต่างติดลบ
   * ถูกตัดเป็น 0 แล้วเงินก้อนนั้นหายออกจากสมการ แถวเลยบวกกลับไม่ได้
   * (4 พ.ย. 2569 ขรก. OPD ส.ค. แถวเกินผลรวมไป 43,667.50 เพราะเหตุนี้)
   */
  const gap = sntA - rcvA - copA;        /* ติดลบได้ = ได้เงินมากกว่าที่ยื่น */
  /**
   * ***"ส่วนต่าง" แยกจาก "รอตอบ STM" เฉพาะตอนรู้ผลครบแล้ว***
   * ถ้าเคสที่ส่งไปมีผลตอบกลับครบ (เคสรอ = 0) เงินที่ขาดคือส่วนต่างที่ปลายทางหัก
   * ส.ค. 69 ข้าราชการ IPD ยื่น 13.59 ได้ 11.98 ขาด 1.61 ล้าน (11.9%)
   * ถ้ายังมีเคสรอผลอยู่ แยกไม่ได้ ต้องรวมไว้ช่องติดเงินก่อน
   */
  /* ยังมีเคสรอผล และส่วนต่างเป็นบวก -> เป็นเงินที่ยังไม่ได้รับ ลงช่อง "รอ"
     นอกนั้นลงช่อง "ส่วนต่าง" ทั้งหมด (บวก = ได้ไม่ครบ · ลบ = ได้เกินที่ยื่น)
     ***สองช่องรวมกัน = gap เสมอ*** แถวจึงบวกกลับได้ทุกกรณี */
  const opd = sec.toUpperCase() === 'OPD';
  /**
   * ***ช่อง "ยังไม่ได้รับเงิน" รับเศษทั้งหมด*** (mazza 4 พ.ย. 2569 ไม่เอาช่องส่วนต่างแล้ว)
   * ฝั่งนอก  = ยอดที่ยื่น ลบ ที่ได้รับ ลบ ที่ติด C
   * ฝั่งใน   = ยอดลูกหนี้ ลบ ที่ได้รับ ลบ ที่ยังไม่ส่ง ลบ ที่ติด C
   *            (ส่วนที่ DRG จ่ายไม่ถึงยอดเรียกเก็บรวมอยู่ในนี้ ส.ค. ขรก. 1.61 ล้าน)
   * จำนวนเคสยังเป็นเคสที่รอผลจริง ๆ เท่านั้น เงินมีแต่เคสเป็นศูนย์ = ตอบครบแล้วได้ไม่เต็ม
   */
  /* ปัดทุกช่องที่มีค่าของตัวเองก่อน แล้วให้ช่อง "ยังไม่ได้รับเงิน" รับเศษที่เหลือ
     ตัวเลขบนจอจึงบวกได้พอดีทั้งแนวนอน (ในแถว) และแนวตั้ง (ข้ามแถว) */
  rcvA = ct_grid_round(rcvA);
  noA  = ct_grid_round(noA);
  copA = ct_grid_round(copA);
  capA = ct_grid_round(capA);
  const waitA = opd ? ct_grid_round(Math.max(0, gap))
                    : ct_grid_round(totA) - rcvA - noA - copA;
  /**
   * ***ผลรวมคือผลบวกของช่องย่อย ไม่ใช่ยอดลูกหนี้ตั้งต้น*** (mazza 4 พ.ย. 2569)
   * ฝั่งนอก: ใบแจ้งยอดบางใบไม่ได้ผ่านคิวส่งของเรา (ฟอกเลือด / คีย์ตรง) แต่ได้เงินจริง
   *          นับเป็นของที่ส่งไปแล้ว ผลรวมจึงมากกว่ายอดลูกหนี้ที่ตั้งไว้ได้
   * ฝั่งใน : ผลรวมยังเป็นยอดลูกหนี้ตั้งต้น ส่วนที่ขาดไปอยู่ช่องส่วนต่าง (จ่ายตาม DRG)
   * จำนวนเคสบวกกลับได้พอดีทั้งสองฝั่ง เพราะช่องส่วนต่างไม่มีเคส
   */
  /* ***บวกเหมาจ่ายกลับเข้าผลรวม*** ไม่ได้แยกเป็นอีกแถวแล้ว
     ยอดก้อนนี้ไม่มีช่องย่อย (ได้งบล่วงหน้า ไม่ได้เบิกรายเคส) แถว UC และแถวรวมทุกสิทธิ
     จึงเกินผลบวกช่องย่อยอยู่เท่ากับยอดเหมาจ่าย - เขียนบอกไว้ใต้ตารางแล้ว */
  const dTot  = rcv + wtC + noC + cop + (splitCap ? 0 : cap);
  const dTotA = rcvA + waitA + noA + copA + (opd && !splitCap ? capA : 0);
  return {
    'tot':    [dTotA, dTot],
    'recv':   [rcvA, rcv],
    'wait':   [waitA, wtC],
    'nosend': [noA, noC],
    'copen':  [copA, cop],
    /* ไม่ได้แสดงแล้ว เก็บคีย์ไว้ให้โค้ดเดิมที่อ้างถึงไม่พัง */
    'cut':    [0, null],
  };
}

/**
 * @param array  $rows  ผลจาก ct_month_rows() / ct_rows_from_compute()
 * @param string $label ป้ายเดือน
 * @param string $mode  'prang' หรือ 'native'
 */
/**
 * @param array|null $sumOut  ส่งยอดรวมทุกสิทธิกลับออกมา [sec => [ช่อง => [เงิน, เคส]]]
 * @param bool       $sumOnly เอาแต่ยอดรวม ไม่ต้องวาดตาราง (ใช้โดย ct_grid_totals)
 */
/**
 * ***บอกตารางว่ากำลังวาดเดือนไหน*** แผงตามรอยต้องใช้ month_id ไปเรียก api
 * ต้องเรียกก่อน ct_fund_grid ถ้าไม่เรียก ช่อง "ยังไม่ส่งเบิก" จะไม่กดได้ (ไม่พัง)
 */
let gridMonth = 0;
export function ct_grid_month(id: number | null = null): number {
  if (id !== null) gridMonth = id;
  return gridMonth;
}

/**
 * ***ยอดแยกกลุ่มของช่อง "ที่ยังไม่ส่งเบิก"*** ต้องเซ็ตก่อนวาดตาราง
 * ไม่เซ็ตก็ได้ ตารางจะไม่กระจายลงบรรทัดย่อย (ปลอดภัยไว้ก่อน)
 */
let gridSplit: GridSplit = {};
export function ct_grid_split(x: GridSplit | null = null): GridSplit {
  if (x !== null) gridSplit = x;
  return gridSplit;
}

let gridCssDone = false;
let gridJsDone = false;

/* PORT: static ใน ct_grid_month / ct_grid_split / ct_fund_grid ($cssDone) / ct_grid_js ($done)
   ของ PHP อยู่แค่หนึ่งคำขอ แต่ใน Node อยู่ทั้งโปรเซส ต้องเรียกฟังก์ชันนี้ตอนเริ่มทุกคำขอ */
export function ct_grid_reset(): void {
  gridMonth = 0;
  gridSplit = {};
  gridCssDone = false;
  gridJsDone = false;
}

/**
 * $pre = คำนำหน้าป้ายมุมขวาบนของตาราง (mazza 7 พ.ย. 2569 "ยอดสะสมทั้งหน้า")
 * ตารางชุดสะสมส่งป้ายมาเต็ม ๆ อยู่แล้ว ("สะสม 8 ส.ค. 69 ถึงสิ้น ก.ย. 69")
 * ถ้ายังเติม "เดือน " ให้อัตโนมัติจะอ่านเป็น "เดือน สะสม ..." ผิดความหมาย
 */
export function ct_fund_grid(rows: GridRow[], label: string, mode = 'prang',
                             sumOut: GridSumRef | null = null, sumOnly = false,
                             pre = 'เดือน '): string {
  const h = (x: unknown) => hsc(String(x));
  /* ***UC แยก 3 บรรทัดใต้ชื่อเดียว*** (mazza 4 พ.ย. 2569 ส่งภาพร่างมา) */
  const split = (mode === 'prang');
  const secs: Record<string, string> = { 'OPD': 'OPD', 'IPD': 'IPD' };

  /**
   * ***ชื่อแถว UC*** (mazza 3 พ.ย. 2569)
   * ฝั่งผู้ป่วยนอกเบิกตาม Fee Schedule จริง แต่ฝั่งผู้ป่วยในเบิกตาม DRG
   * แถวเดียวครอบทั้งสองฝั่ง จึงเขียนให้ครอบคลุมทั้งคู่ ไม่ใช่ "เบิกตาม Fee Schedule" เฉย ๆ
   */
  const nm: Record<string, [string, string]> = {
    'uc':        [split ? 'เหมาจ่ายมี FS' : 'UC',
                  split ? 'เฉพาะผู้ป่วยนอก - คนไข้ที่มารับบริการเข้าเงื่อนไข Fee Schedule '
                        + 'มียอดลูกหนี้ ส่งเบิกและได้รับตอบกลับ STM เป็นรายเคส '
                        + '(รวมคนไข้ที่เราไม่ได้เป็นหน่วยบริการหลัก)' : ''],
    'uc#cap':    ['เหมาจ่าย',
                  'คนไข้ UC ที่เราเป็นหน่วยบริการหลัก (visit_pttype.hospmain = '
                + ct_hosp_code_label() + ') '
                + 'และไม่เข้าเกณฑ์ Fee Schedule ได้งบรายหัวล่วงหน้า ไม่ได้เบิกรายครั้ง '
                + 'จึงไม่มีตอบกลับ STM มีแต่ยอดลูกหนี้'],
    'uc#nowish': ['ไม่ประสงค์เบิก',
                  'เฉพาะผู้ป่วยนอก - มียอดลูกหนี้จริง แต่คีย์ไว้ว่าไม่ขอเบิก '
                + '(visit_pttype.request_funds = N) ไม่ใช่งานที่ต้องตาม'],
    'uc#drg':    ['เบิกตาม DRG(เฉพาะ IPD)',
                  'เฉพาะผู้ป่วยใน - UC ผู้ป่วยในเบิกตาม DRG x อัตราต่อ RW ได้ทุกใบ '
                + 'ไม่มีเหมาจ่ายรายหัวและไม่มีกลุ่มไม่ประสงค์เบิก จึงเป็นกองเดียว'],
    'lgo':    ['อปท.', ''],
    'ocs':    ['ข้าราชการ', ''],
    'sss':    ['ประกันสังคม', ''],
  };
  /* ***ลำดับตามภาพที่ mazza วาดมา*** FS ก่อน แล้วเหมาจ่าย แล้วไม่ประสงค์เบิก */
  const ucRows = ['uc', 'uc#cap', 'uc#nowish', 'uc#drg'];
  const order  = [...ucRows, 'lgo', 'ocs', 'sss'];

  const g: Record<string, Record<string, GridVals>> = {};
  const sum: Record<string, GridVals> = {};
  for (const r of rows) {
    if (r['fund'] === undefined || r['fund'] === null) continue;
    const code = String(r['fund']['code']);
    const sec  = String(r['fund']['section']);
    const pos  = code.lastIndexOf('_');
    const fk   = pos === -1 ? code : code.substring(0, pos);
    const ucSplit = split && fk === 'uc';
    const v = ct_grid_calc(r, mode, sec, ucSplit);
    /**
     * ***ผู้ป่วยในของ UC เป็นกองเดียว*** (mazza 4 พ.ย. 2569 "UC IPD มันมีแค่กองเดียว")
     * บรรทัดเหมาจ่าย/FS/ไม่ประสงค์เบิก เป็นเรื่องของผู้ป่วยนอกล้วน
     * ผู้ป่วยในเบิกตาม DRG ได้ทุกใบ จึงแยกไปอีกบรรทัดต่างหาก ไม่ปนกัน
     */
    if (ucSplit && sec.toUpperCase() !== 'OPD') {
      (g['uc#drg'] ??= {})[sec] = v;
      continue;
    }
    if (ucSplit) {
      /**
       * บรรทัดย่อย: ช่องอื่นว่างหมด ยอดลงช่องผลรวม และลงอีกช่องหนึ่งตามที่สั่ง
       * ***เหมาจ่ายลงช่อง "ส่งไปแล้วรอ" ด้วย*** (mazza 4 พ.ย. 2569
       * "มันต้องไปอยู่ในที่ส่งไปแล้วรอตอบ STM ด้วย แต่ยอดนี้ยังไงก็ไม่ได้ตอบกลับมาแล้ว")
       * ก้อนนี้ได้งบรายหัวล่วงหน้าไปแล้ว ไม่มีตอบกลับรายเคส แต่ต้องมีที่ลง
       * ไม่งั้นบรรทัดนี้และแถวรวมทุกสิทธิจะบวกกลับไม่ได้
       */
      const only = (amt: number, cs: number, put = ''): GridVals => {
        const o: GridVals = {};
        /* PORT: PHP เขียน ($v[$k][1] ?? 0) === null ? null : 0 ซึ่งได้ 0 เสมอ (?? 0 กัน null ไว้แล้ว) */
        for (const k of Object.keys(ct_grid_cols_sec(mode, sec)))
          o[k] = [0, 0];
        o['tot'] = [amt, cs];
        /* PORT: array ของ PHP คัดลอกตามค่า - ต้องสร้าง array ใหม่ ไม่ใช้ตัวเดียวกับ tot */
        if (put !== '' && o[put] !== undefined) o[put] = [amt, cs];
        return o;
      };
      (g['uc#cap'] ??= {})[sec]    = only(ct_grid_round(toFloat(r['amount_norep'])),
                                          toFloat(r['cases_norep']), 'wait');
      (g['uc#nowish'] ??= {})[sec] = only(ct_grid_round(toFloat(r['amount_nowish'] ?? 0)),
                                          toFloat(r['cases_nowish'] ?? 0));

      /**
       * ***กระจายช่อง "ที่ยังไม่ส่งเบิก" ลง 3 บรรทัด*** (mazza 4 พ.ย. 2569)
       *   นอกเขต -> บรรทัด FS · ของเรา -> บรรทัดเหมาจ่าย · ที่เหลือ -> บรรทัดไม่ประสงค์เบิก
       * ***กระจายเฉพาะตอนผลรวม 3 กลุ่มตรงกับยอดในช่องเป๊ะ*** ไม่งั้นไม่แตะเลย
       * (ข้อมูลที่ sync ก่อนมีคอลัมน์ grp จะไม่มีกลุ่ม ต้องไม่ทำให้ตารางเพี้ยน)
       */
      const sp = ct_grid_split()[String(r['fund']['code'])] ?? {};
      const pick = (k: string): { n: number; a: number } => {
        return { n: toFloat(sp[k]?.n ?? 0), a: ct_grid_round(toFloat(sp[k]?.a ?? 0)) };
      };
      const o1 = pick('out'); const o2 = pick('own'); const o3 = pick('rest');
      if (Math.abs((o1.n + o2.n + o3.n) - toFloat(v['nosend']?.[1] ?? 0)) < 0.5
          && (o1.n + o2.n + o3.n) > 0) {
        /**
         * ***บรรทัดไม่ประสงค์เบิกลงเฉพาะช่องแรก*** (mazza 25 พ.ย. 2569
         * "ไม่ประสงค์เบิก ไม่ต้องเอามาไว้ในช่องที่ยังไม่ส่ง - เอาไว้แค่ช่องแรก")
         * ก้อน rest ยังอยู่ในช่อง "จำนวน (ผลรวม)" เพราะเป็นคนไข้ที่มารับบริการจริง
         * แต่ไม่ลงช่อง "ที่ยังไม่ส่งเบิก" อีกแล้ว = ไม่นับเป็นงานค้างที่ต้องไปตาม
         * ***ผลที่ตั้งใจ*** ช่องยังไม่ส่งเบิกของแถวรวมทุกสิทธิ (และกล่อง KPI/โดนัท
         * ที่อ่านจาก ct_grid_totals ตัวเดียวกัน) ลดลงเท่าก้อนนี้ และบรรทัดนี้
         * เป็นบรรทัดเดียวในตารางที่บวกกลับ 4 ช่องไม่เท่าช่องแรก
         */
        g['uc#cap'][sec]['nosend'] = [o2.a, o2.n];
        for (const [row, x] of [['uc#cap', o2], ['uc#nowish', o3]] as [string, { n: number; a: number }][]) {
          g[row][sec]['tot'][0] += x.a;
          g[row][sec]['tot'][1] = (g[row][sec]['tot'][1] as number) + x.n;
        }
        v['nosend'] = [o1.a, o1.n];
        v['tot'][0] -= o2.a + o3.a;
        v['tot'][1] = (v['tot'][1] as number) - (o2.n + o3.n);
      }
    }
    (g[fk] ??= {})[sec] = v;
  }
  for (const bySec of Object.values(g)) for (const [sec, v] of Object.entries(bySec)) for (const [k, x] of Object.entries(v)) {
    const s = ((sum[sec] ??= {})[k] ??= [0, 0]);
    s[0] = (s[0] ?? 0) + x[0];
    s[1] = x[1] === null ? null : ((s[1] ?? 0) + x[1]);
  }
  if (sumOut) sumOut.value = sum;
  /* ***ต้องออกตรงนี้*** ก่อนไปแตะ $cssDone ไม่งั้นตารางจริงที่เรียกทีหลังจะไม่มี CSS */
  if (sumOnly) return '';
  if (Object.keys(g).length === 0) return '';

  /**
   * ***เงินแสดงเป็นล้านบาท*** (mazza 3 พ.ย. 2569 "ตัวเล็กมาก และต้องเลื่อนสกอลบาร์")
   * 24 ช่องตัวเลข ถ้าโชว์บาทเต็ม ๆ (113,501,402) ตารางกว้างเกินจอแน่นอน
   * ย่อเป็นล้านแล้วตารางพอดีจอ ตัวหนังสือใหญ่ขึ้นได้ และยังอ่านเทียบกันรู้เรื่อง
   * ***ยอดต่ำกว่าหมื่นโชว์ 3 ตำแหน่ง*** ไม่งั้นเงินหลักพันจะกลายเป็น 0.00 เหมือนไม่มี
   */
  const num = (v: number): string => {
    if (v === 0) return '<span class="pzero">-</span>';
    const m = v / 1000000;
    const t = number_format(m, Math.abs(m) < 0.01 ? 3 : 2);
    /* ติดลบ = ได้เงินมากกว่าที่ยื่น ย้อมสีให้ต่างจากค่าบวก */
    return v < 0 ? '<span class="pneg">' + t + '</span>' : t;
  };
  const cnt = (v: number | null): string => v === null ? '' : (v > 0 ? number_format(v) : '<span class="pzero">-</span>');
  /* หนึ่งแถว = OPD ครบทุกช่อง แล้วต่อด้วย IPD ครบทุกช่อง */
  /* รหัสกองจริงของแต่ละแถว - ใช้ติดไว้กับช่อง "ยังไม่ส่งเบิก" ให้กดแล้วรู้ว่าจะตามรอยกองไหน */
  const codeOf = (fk: string, sec: string): string => {
    const sfx = sec.toUpperCase() === 'IPD' ? '_ipd' : '_opd';
    if (fk === '_all') {
      const o: string[] = [];
      for (const x of ['uc', 'lgo', 'ocs', 'sss']) o.push(x + sfx);
      return o.join(',');
    }
    const base = fk.indexOf('#') === -1 ? fk : fk.substring(0, fk.indexOf('#'));
    return base + sfx;
  };
  const cells = (bySec: Record<string, GridVals>, fk = ''): string => {
    let o = '';
    /**
     * ***กลุ่มแรก "รวม OPD+IPD"*** (mazza 6 พ.ย. 2569)
     * บวกช่อง "จำนวน (ผลรวม)" ของสองฝั่งเข้าด้วยกัน ไม่ได้คิดใหม่
     * ค่าที่บวกเป็นค่าที่ปัดแล้ว (ดู ct_grid_round) ผลรวมจึงตรงกับที่ตาเห็นบนจอ
     * บรรทัดที่มีฝั่งเดียว (UC เหมาจ่าย / เบิกตาม DRG) อีกฝั่งเป็น 0 บวกได้ตามปกติ
     */
    if (mode === 'prang') {
      const tc = toFloat(bySec['OPD']?.['tot']?.[1] ?? 0) + toFloat(bySec['IPD']?.['tot']?.[1] ?? 0);
      const ta = toFloat(bySec['OPD']?.['tot']?.[0] ?? 0) + toFloat(bySec['IPD']?.['tot']?.[0] ?? 0);
      o += '<td class="pk g-tot pedge">' + cnt(tc || null) + '</td>'
        + '<td class="pn pmid g-tot">' + num(ta) + '</td>';
    }
    for (const sec of Object.keys(secs)) {
      const v: GridVals = bySec[sec] ?? {};
      let first = true;
      for (const [k, c] of Object.entries(ct_grid_cols_sec(mode, sec))) {
        /* g-xxx = สีประจำคอลัมน์ · pgl = เส้นคั่นหัวกลุ่ม · pedge = เส้นคั่น OPD/IPD */
        const cl = (c[3] === '' ? '' : ' ' + c[3]) + ' g-' + k + (first ? ' pedge' : ' pgl');
        first = false;
        /* ***จำนวนเคสมาก่อน แล้วค่อยจำนวนเงิน*** (mazza 3 พ.ย. 2569) */
        const one = ct_grid_nocase(mode, k);
        /* ***ช่อง "ที่ยังไม่ส่งเบิก" กดเพื่อตามรอยได้*** (mazza 4 พ.ย. 2569)
           ติดรหัสกองกับฝั่งไว้กับเซลล์ ให้สคริปต์หยิบไปเรียก api/notsent.php */
        let go = '';
        if (mode === 'prang' && k === 'nosend' && fk !== ''
            && toFloat(v[k]?.[1] ?? 0) > 0 && ct_grid_month() > 0) {
          go = ' ns-go" data-nsf="' + hsc(codeOf(fk, sec))
             + '" data-nss="' + hsc(sec)
             + '" title="กดเพื่อดูว่าเป็นคนไข้กลุ่มไหน';
        }
        if (!one) o += '<td class="pk' + cl + go + '">' + cnt(v[k]?.[1] ?? null) + '</td>';
        o += '<td class="pn' + (one ? cl : ' pmid') + (c[3] === '' ? '' : ' ' + c[3])
          + ' g-' + k + go + '">' + num(v[k]?.[0] ?? 0) + '</td>';
      }
    }
    return o;
  };

  /* ***ชื่อกองคร่อมบรรทัดย่อย*** ตามภาพที่ mazza วาดมา - UC เซลล์เดียวคร่อม 3 บรรทัด */
  let nUc = 0;
  for (const k of ucRows) if (g[k] !== undefined) nUc++;
  let body = '<tr class="psum"><th colspan="2">รวมทุกสิทธิ</th>' + cells(sum, '_all') + '</tr>';
  let ucDone = false;
  for (const fk of order) {
    if (g[fk] === undefined) continue;
    /* ***คำอธิบายยาวไปอยู่ในปุ่ม i*** ไม่งั้นคอลัมน์ชื่อสิทธิกว้างจนเบียดตัวเลข */
    const t = h(nm[fk][0])
            + (nm[fk][1] !== '' ? ' <span class="pib" title="' + h(nm[fk][1]) + '">i</span>' : '');
    if (nUc > 1 && ucRows.includes(fk)) {
      const lead = ucDone ? '' : '<th rowspan="' + nUc + '" class="pfund">UC</th>';
      ucDone = true;
      body  += '<tr>' + lead + '<th class="psub">' + t + '</th>'
             + cells(g[fk], fk) + '</tr>';
      continue;
    }
    body += '<tr><th colspan="2">' + t + '</th>' + cells(g[fk], fk) + '</tr>';
  }

  let h1 = '<th rowspan="3" colspan="2">สิทธิการรักษา</th>';
  let h2 = '', h3 = '';
  if (mode === 'prang') {
    h1 += '<th colspan="2" class="psec pedge">รวม OPD+IPD</th>';
    h2 += '<th colspan="2" class="pg b-tot pedge">จำนวน<em>(ผลรวม)</em></th>';
    h3 += '<th class="ps pedge">จำนวนรวม<em>(เคส)</em></th>'
        + '<th class="ps pmid">จำนวนเงิน<em>(ล้านบาท)</em></th>';
  }
  for (const [sec, secLab] of Object.entries(secs)) {
    const sc = ct_grid_cols_sec(mode, sec);
    h1 += '<th colspan="' + (Object.keys(sc).length * 2) + '" class="psec pedge">' + h(secLab) + '</th>';
    let first = true;
    for (const [k, c] of Object.entries(sc)) {
      /* ***บังคับจุดตัดบรรทัดเอง*** ปล่อยให้เบราว์เซอร์ตัด มันตัดกลางวงเล็บ
         เช่น "ส่วนต่าง (ไม่ได้ / ตาม DRG)" ซึ่งอ่านไม่รู้เรื่อง */
      const br  = c[0].indexOf(' (');
      const lab = br === -1 ? h(c[0])
                : h(c[0].substring(0, br)) + '<em>' + h(c[0].substring(br + 1)) + '</em>';
      const one = ct_grid_nocase(mode, k);
      h2 += '<th colspan="' + (one ? 1 : 2) + '" class="pg b-' + k
          + (first ? ' pedge' : ' pgl') + '">' + lab + '</th>';
      h3 += one
          ? '<th class="ps' + (first ? ' pedge' : ' pgl') + '">จำนวนเงิน<em>(ล้านบาท)</em></th>'
          : '<th class="ps' + (first ? ' pedge' : ' pgl') + '">จำนวนรวม<em>(เคส)</em></th>'
          + '<th class="ps pmid">จำนวนเงิน<em>(ล้านบาท)</em></th>';
      first = false;
    }
  }
  const note = mode === 'prang'
    ? '<b>จำนวน (ผลรวม)</b> = ผลรวมรับเงิน + ยังไม่ได้รับเงิน + ที่ยังไม่ส่งเบิก + รอแก้ C '
    + '&mdash; <b>บวกกลับได้พอดีทุกแถว ทั้งเคสและเงิน</b> '
    + '(ยกเว้นบรรทัด <b>ไม่ประสงค์เบิก</b> ที่ลงเฉพาะช่องแรก ไม่นับเป็นงานค้างส่งเบิก) &middot; '
    + '<b>UC เหมาจ่าย</b> ได้งบรายหัวล่วงหน้าไปแล้ว ไม่มีตอบกลับ STM เป็นรายเคส '
    + 'ยอดจึงลงช่อง <b>ยังไม่ได้รับเงิน</b> ทั้งก้อน เพื่อให้บรรทัดบวกกลับได้ &middot; '
    + '<b>ผู้ป่วยนอก</b> ใบแจ้งยอดบางใบไม่ได้ผ่านคิวส่งของเรา (ฟอกเลือด / รายการที่คีย์ตรง) '
    + 'เคสและเงินพวกนี้นับรวมเป็นของที่ส่งไปแล้ว ผลรวมจึงมากกว่ายอดลูกหนี้ที่ตั้งไว้ได้ &middot; '
    + 'ช่อง <b>ยังไม่ได้รับเงิน</b> ถ้ามีเงินแต่ไม่มีเคส = เคสได้คำตอบครบแล้ว '
    + 'แต่ได้เงินไม่เต็มยอดที่ยื่น (UC Fee Schedule จ่ายตามอัตรา &middot; ผู้ป่วยในจ่ายตาม DRG) &middot; '
    + '<b>ผู้ป่วยใน</b> จ่ายตาม DRG x อัตราต่อ RW ไม่ได้จ่ายตามยอดเรียกเก็บ '
    + 'ส่วนที่จ่ายไม่ถึงยอดลูกหนี้รวมอยู่ในช่อง <b>ยังไม่ได้รับเงิน</b> เช่นกัน &middot; '
    + '<b>UC เหมาจ่ายรายหัว</b> มีเฉพาะผู้ป่วยนอก ฝั่งผู้ป่วยในเบิกตาม DRG ได้ทุกใบ'
    /**
     * ***อ่านรหัส รพ. ไม่ได้ ต้องฟ้อง ห้ามเงียบ*** (mazza 15 ธ.ค. 2569)
     * บรรทัด UC เหมาจ่าย ใช้ opdconfig.hospitalcode เทียบกับ visit_pttype.hospmain
     * ถ้าอ่านไม่ได้ ชุด "คนไข้ของเรา" จะว่างทั้งก้อน แล้วบรรทัดนี้เป็น 0 โดยไม่มีอะไรบอก
     * พุทธบาทไล่กันทั้งวันกว่าจะรู้ว่าเป็นเพราะเหตุนี้
     */
    + (php_trim(String(ct_setting('hosp_code') ?? '')) === ''
       ? ' &middot; <b style="color:#b00">ยังอ่านรหัส รพ. ของเราเองไม่ได้</b> '
       + '(<code>opdconfig.hospitalcode</code>) บรรทัด <b>UC เหมาจ่าย</b> จะเป็น 0 '
       + 'จนกว่าจะดึงข้อมูลสำเร็จอย่างน้อยหนึ่งครั้ง &mdash; ถ้าดึงแล้วยังขึ้นข้อความนี้ '
       + 'ให้ดูหน้าตั้งค่าว่าตาราง <code>opdconfig</code> อ่านได้หรือไม่'
       : '')
    : 'สรุปจากคอลัมน์ชุดเดิมของตารางข้างล่าง รวมให้เป็นรายสิทธิและมีแถวรวมทุกสิทธิ '
    + '&middot; <b>ช่องเหล่านี้ซ้อนกันได้</b> (ผ่าน / ไม่ผ่าน / รอตรวจสอบ มาจากคนละฐาน) '
    + 'เอาไปบวกกันเป็นยอดรวมไม่ได้';

  const css = gridCssDone ? '' : ct_grid_css();
  gridCssDone = true;
  /**
   * ***กำหนดความกว้างคอลัมน์ตรง ๆ*** (mazza 3 พ.ย. 2569 "ขยายคอลัมน์เลย")
   * ปล่อยให้เบราว์เซอร์คิดเองแล้วมันโปะที่ว่างให้กลุ่มแรกกลุ่มเดียวจนกว้างผิดปกติ
   * 88px พอดีกับคำว่า "จำนวนรวม" บรรทัดเดียว + ระยะขอบ หัวย่อยจึงเป็น 2 บรรทัดเป๊ะ
   */
  const P_FUND = 4.5;      /* ช่องชื่อกอง (คร่อมบรรทัดย่อย) */
  const P_SUB  = 9.5;      /* ช่องชื่อบรรทัดย่อย */
  const P_NAME = P_FUND + P_SUB;
  const P_CUT  = 6.5;      /* ช่องส่วนต่าง - มีค่าเดียว เลยแคบกว่าช่องอื่น (พอดีคำว่า "ไม่ได้ตาม DRG") */
  let narrow = 0, wide = 0;
  /* กลุ่ม "รวม OPD+IPD" กินที่เท่าคอลัมน์คู่ปกติ นับรวมเข้าไปด้วยจะได้หาร 100% ลงตัว */
  if (mode === 'prang') wide += 2;
  for (const sec of Object.keys(secs)) for (const k of Object.keys(ct_grid_cols_sec(mode, sec)))
    if (ct_grid_nocase(mode, k)) narrow++; else wide += 2;
  const P_REST = wide > 0 ? (100 - P_NAME - P_CUT * narrow) / wide : 0;
  let colg = '<colgroup><col style="width:' + P_FUND + '%">'
           + '<col style="width:' + P_SUB + '%">';
  if (mode === 'prang') colg += '<col span="2" style="width:' + round(P_REST, 4) + '%">';
  for (const sec of Object.keys(secs)) for (const k of Object.keys(ct_grid_cols_sec(mode, sec)))
    colg += ct_grid_nocase(mode, k)
          ? '<col style="width:' + P_CUT + '%">'
          : '<col span="2" style="width:' + round(P_REST, 4) + '%">';
  colg += '</colgroup>';
  /* ***แผงตามรอยย้ายไปท้ายหน้าแล้ว*** (mazza 4 พ.ย. 2569 "เอาไปไว้ล่างสุด")
     หน้าไหนจะใช้ ให้เรียก ct_grid_panel() ก่อนปิด body เอง */
  const panel = '';
  return css + '<section class="pbox pgrid"><h3>ภาพรวมรายได้ลูกหนี้สิทธิทั้งหมดของโรงพยาบาล '
       + '<em>' + h(pre + label) + '</em></h3><div class="pwrap"><table class="ptab">' + colg
       + '<thead><tr>' + h1 + '</tr><tr>' + h2 + '</tr><tr>' + h3 + '</tr></thead>'
       + '<tbody>' + body + '</tbody></table></div>' + panel
       + '<p class="pnote">' + note + '</p></section>';
}

/**
 * ***ยอดรวมทุกสิทธิ OPD + IPD ต่อช่อง*** = ตัวเลขชุดเดียวกับแถวล่างสุดของตาราง
 * (mazza 4 พ.ย. 2569 "กล่องข้างล่างทำให้มันสัมพันธ์กับตัวเลขข้างบน")
 * เรียกผ่าน ct_fund_grid เพื่อให้ใช้ตรรกะและการปัดเศษชุดเดียวกัน ไม่มีทางหลุดกันได้
 * @return array [คีย์ช่อง => ['a' => เงิน, 'c' => จำนวนเคส]]
 */
export function ct_grid_totals(rows: GridRow[], mode = 'prang'): Record<string, { a: number; c: number }> {
  const sum: GridSumRef = { value: null };
  ct_fund_grid(rows, '', mode, sum, true);
  const out: Record<string, { a: number; c: number }> = {};
  for (const v of Object.values(sum.value ?? {})) for (const [k, x] of Object.entries(v)) {
    const o = (out[k] ??= { a: 0, c: 0 });
    o.a = o.a + toFloat(x[0]);
    o.c = o.c + toFloat(x[1] ?? 0);
  }
  return out;
}

/**
 * ***ยอด "จำนวน (ผลรวม)" รายกอง-ฝั่ง*** = ช่องแรกของแถวนั้นในตาราง
 * ใช้กับกราฟแท่งรายกองทุน จะได้ตรงกับตารางข้างบน ไม่ใช่ยอดส่งเบิกคนละชุด
 * ***splitCap = false*** เพื่อให้ UC OPD รวมเหมาจ่ายไว้ในก้อนเดียว (บนตารางแยก 2 บรรทัด
 * แต่กราฟแท่งมีแท่งเดียวต่อกอง ต้องเอามารวมกันก่อน)
 * @return array [fund_code => ['a' => เงิน, 'c' => จำนวนเคส]]
 */
export function ct_grid_fund_totals(rows: GridRow[], mode = 'prang'): Record<string, { a: number; c: number }> {
  const out: Record<string, { a: number; c: number }> = {};
  for (const r of rows) {
    if (r['fund'] === undefined || r['fund'] === null) continue;
    const sec = String(r['fund']['section']);
    const v   = ct_grid_calc(r, mode, sec, false);
    let a   = toFloat(v['tot'][0]);
    let c   = toFloat(v['tot'][1]);
    /* บรรทัดไม่ประสงค์เบิกอยู่นอกช่องผลรวมของ calc ต้องบวกกลับให้เท่าตาราง (ฝั่งนอกเท่านั้น) */
    if (sec.toUpperCase() === 'OPD') {
      a += ct_grid_round(toFloat(r['amount_nowish'] ?? 0));
      c += toFloat(r['cases_nowish'] ?? 0);
    }
    out[String(r['fund']['code'])] = { a, c };
  }
  return out;
}

/** ***ชื่อคลาสขึ้นต้น p ทุกตัว*** หน้า present.php ใช้ .pz เป็นคลาสของ main อยู่แล้ว ห้ามชนกัน */
export function ct_grid_css(): string {
  return `<style>
  .pgrid { margin: 0 0 18px; }
  .pgrid h3 { margin: 0 0 12px; font-size: 15px; font-weight: 700; }
  .pgrid h3 em { font-style: normal; font-weight: 500; color: #7d938f; font-size: 13px; }
  /* ***ปล่อยให้กว้างตามเนื้อหา แล้วเลื่อนแนวนอนเอา*** (mazza 3 พ.ย. 2569 "ขยายคอลัมน์เลย")
     ของเดิมบีบพอดีจอ (table-layout: fixed) คอลัมน์เลยแคบจน "จำนวนรวม" แตกเป็น 2 บรรทัด
     กลายเป็นหัวย่อย 3 บรรทัด ซึ่งไม่ใช่ที่ต้องการ */
  .pwrap { overflow: auto; border: 2px solid #0a443d; border-radius: 12px; background: #fff; }
  /* ***table-layout: fixed*** บังคับให้ทั้งตารางพอดีจอ ไม่มีสกอลบาร์แนวนอน
     ช่องตัวเลขหารความกว้างเท่า ๆ กัน หัวกลุ่มตัดบรรทัดเองได้ */
  /* ***width: max-content*** ให้ทุกคอลัมน์กว้างเท่าที่เนื้อหาต้องการพอดี
     ถ้าใช้ width:100% เบราว์เซอร์จะเอาที่ว่างที่เหลือไปโปะกลุ่มแรกกลุ่มเดียวจนเบี้ยว
     min-width:100% กันกรณีตารางแคบกว่าจอ จะได้ไม่ลอยไปกองซ้าย */
  .ptab { border-collapse: collapse; width: 100%; table-layout: fixed; font-size: 15.5px; }
  .ptab th, .ptab td { border-bottom: 1px solid #a9c4be; padding: 4px 6px; line-height: 1.25;
                       white-space: nowrap; overflow: hidden; }
  .ptab thead th { background: #0e6157; color: #fff; font-weight: 600; font-size: 14.5px;
                   text-align: center; vertical-align: middle; white-space: normal;
                   line-height: 1.35; padding: 8px 9px; }
  /* ***เว้นที่ใต้หัวกลุ่มให้พ้นแถบสี 3px*** ไม่งั้นบรรทัดที่สองของชื่อจะทับเส้น */
  /* หัวกลุ่มตัดบรรทัดได้ ไม่งั้นมันไปดันความกว้างของกลุ่มจนเบี้ยวกัน
     (หัวย่อยต่างหากที่ต้อง nowrap เพื่อให้ "จำนวนรวม" อยู่บรรทัดเดียว) */
  .ptab thead th.pg { padding: 7px 9px 10px; white-space: nowrap; }
  /* หัวช่องส่วนต่างยาวกว่าเพื่อน ลดขนาดลงหน่อยจะได้ไม่โดนตัด */
  .ptab thead th.pg.b-cut { font-size: 13px; padding-left: 4px; padding-right: 4px; }
  /* วงเล็บลงบรรทัดใหม่เสมอ ไม่ปล่อยให้เบราว์เซอร์ตัดเอง */
  .ptab thead th.pg em { display: block; font-style: normal; font-weight: 600; }
  /* หัวย่อย 2 บรรทัด - ชื่อช่องบรรทัดบน หน่วยบรรทัดล่าง */
  .ptab thead th.ps em { display: block; font-style: normal; font-weight: 400;
                         font-size: 10px; color: #4b6d66; }
  .ptab thead th.psec { background: #0a443d; font-size: 17px; letter-spacing: .6px; padding: 7px 6px; }
  /* ***ห้าม nowrap ที่หัวย่อย*** ช่องกว้างราว 60px ถ้าไม่ให้ตัดบรรทัด ตัวหนังสือจะล้นไปทับเส้น
     (mazza 3 พ.ย. 2569 ชี้ว่า จำนวนรวม/จำนวนเงิน ทับเส้นประ) */
  /* ***แถบหัวย่อยใช้พื้นอ่อน*** (mazza 3 พ.ย. 2569 "ขอให้สีอ่อนลง")
     ของเดิมเขียวเข้มเท่าหัวกลุ่ม เลยดูหนักและแยกชั้นไม่ออก */
  /* ***ย่อหัวย่อยให้ "จำนวนรวม" พอดีช่อง*** ช่องกว้างราว 70px ถ้าตัวใหญ่กว่านี้จะแตกเป็น 3 บรรทัด
     (mazza 3 พ.ย. 2569 "ให้ตัดเป็น 2 บรรทัด ตามที่ใส่ครั้งแรก") */
  .ptab thead th.ps { background: #dceae6; color: #0a443d; font-weight: 600; font-size: 10.5px;
                      padding: 4px 2px; line-height: 1.3; white-space: nowrap; }
  .ptab thead th.pt { background: #0b4f47; }
  .ptab .pedge { border-left: 4px solid #0a443d; }
  .ptab .pgl { border-left: 2px solid #6f9a92; }
  .ptab thead .pedge { border-left: 3px solid #fff; }
  .ptab thead .pgl { border-left: 2px solid rgba(255,255,255,.6); }
  .ptab thead th.ps.pgl { border-left: 2px solid #6f9a92; }
  .ptab thead th.ps.pmid { border-left: 1px dashed #9ebab3; }
  .ptab thead th.ps.pedge { border-left: 4px solid #0a443d; }
  /* เส้นคั่นระหว่าง "จำนวนเคส" กับ "จำนวนเงิน" ในกลุ่มเดียวกัน - ใช้เส้นประให้เบากว่าเส้นคั่นกลุ่ม */
  .ptab .pmid { border-left: 1px dashed #9ebab3; }
  .ptab thead .pmid { border-left: 1px dashed rgba(255,255,255,.45); }
  /* ---------- ไล่สีตามคอลัมน์ ----------
     ***สีอ่อนมาก*** ตัวเลขต้องอ่านง่ายกว่าสี แถบสีเข้มอยู่ใต้หัวกลุ่มเท่านั้น */
  .ptab td.g-tot    { background: #e7f1ee; }
  .ptab td.g-recv   { background: #e9f6ec; }
  .ptab td.g-sent   { background: #eef2fa; }
  .ptab td.g-pass   { background: #e9f6ec; }
  .ptab td.g-wait   { background: #eef2fa; }
  .ptab td.g-nosend { background: #fdf1e3; }
  .ptab td.g-copen  { background: #fdecec; }
  .ptab td.g-check  { background: #f5f3ec; }
  .ptab td.g-cut    { background: #f3f0fa; }
  .ptab thead th.b-tot    { box-shadow: inset 0 -3px 0 #4fb3a3; }
  .ptab thead th.b-recv   { box-shadow: inset 0 -3px 0 #3fbf74; }
  .ptab thead th.b-sent   { box-shadow: inset 0 -3px 0 #6f9bd8; }
  .ptab thead th.b-pass   { box-shadow: inset 0 -3px 0 #3fbf74; }
  .ptab thead th.b-wait   { box-shadow: inset 0 -3px 0 #6f9bd8; }
  .ptab thead th.b-nosend { box-shadow: inset 0 -3px 0 #e08b2d; }
  .ptab thead th.b-copen  { box-shadow: inset 0 -3px 0 #e05a5a; }
  .ptab thead th.b-check  { box-shadow: inset 0 -3px 0 #c9b96a; }
  .ptab thead th.b-cut    { box-shadow: inset 0 -3px 0 #9b87d4; }
  .ptab tbody tr:hover td { filter: brightness(.965); }
  /* ***table-layout: fixed อ่านความกว้างจากแถวแรกเท่านั้น*** ต้องกำหนดที่ th ของ thead
     ถ้าไปใส่ที่ tbody th จะไม่มีผล แล้วชื่อสิทธิจะถูกบีบจนแตก 4 บรรทัด */
  /* ***กว้างพอให้ "UC เบิกตาม Fee Schedule" กับปุ่ม i อยู่บรรทัดเดียว*** */
  .ptab thead th:first-child { min-width: 238px; }
  .ptab tbody th { text-align: left; font-weight: 600; background: #fff; white-space: nowrap;
                   line-height: 1.25; border-right: 4px solid #0a443d; }
  .pib { display: inline-block; width: 15px; height: 15px; line-height: 15px; text-align: center;
         border: 1px solid #c3d2ce; border-radius: 50%; color: #7d938f; font-size: 10.5px;
         font-weight: 500; font-style: normal; cursor: help; vertical-align: 1px; }
  .pib:hover { border-color: #0e6157; color: #0e6157; background: #eef6f4; }
  /* ***width: 1% กับช่องตัวเลข*** บอกเบราว์เซอร์ว่าช่องพวกนี้เอาแค่พอดีเนื้อหา
     ไม่งั้น auto layout จะโปะที่ว่างที่เหลือให้กลุ่มแรกกลุ่มเดียวจนกว้างผิดปกติ */
  .ptab td.pn, .ptab td.pk { text-align: right; font-variant-numeric: tabular-nums; }
  .ptab td.pk { color: #44615c; font-size: 14.5px; }

  .ptab td.pt { font-weight: 700; background: #eef6f4; }
  .ptab td.pg { color: #0f766e; }
  .ptab td.pw { color: #b45309; font-weight: 600; }
  .pzero { color: #c3d2ce; }
  .pneg { color: #0f766e; }
  /* ***แถวรวมไม่ทับสีคอลัมน์*** เน้นด้วยตัวหนาและป้ายเข้มที่ช่องชื่อแทน
     ถ้าใส่พื้นหลังทั้งแถว สีไล่ตามคอลัมน์จะหายไปทั้งแถว */
  .ptab th.pfund { vertical-align: middle; text-align: center; background: #eef6f4;
                   font-weight: 700; border-right: 2px solid #a9c4be; }
  .ptab th.psub  { font-weight: 500; padding-left: 10px; }
  .ptab tr.psum th { background: #0b4f47; color: #fff; }
  .ptab tr.psum td { font-weight: 700; }
  .ptab tr.psum td.pk { color: #44615c; }
  .pnote { margin: 10px 2px 0; color: #7d938f; font-size: 12px; line-height: 1.85; }
  .pnote b { color: #44615c; }
</style>`;
}

/**
 * ***แผงตามรอย "ที่ยังไม่ส่งเบิก"*** (mazza 4 พ.ย. 2569)
 * กดตัวเลขในช่องนั้น -> เปิดแผงใต้ตาราง ชั้นแรกบอกว่าเป็นคนไข้สิทธิอะไร
 * กดบรรทัดสิทธิ -> ลงไปดูรายชื่อของสิทธินั้น พร้อมปุ่มโหลด CSV
 * ***วาดครั้งเดียวต่อหน้า*** หน้าไหนมีหลายตาราง (สไลด์) ก็ใช้แผงร่วมกัน
 */
/**
 * ***แผงตามรอยวางท้ายหน้า*** เรียกก่อน </body> ของหน้าที่มีตาราง
 * ต้องเรียก ct_grid_month() ก่อนวาดตาราง ไม่งั้นช่องจะกดไม่ได้
 */
export function ct_grid_panel(): string {
  if (ct_grid_month() <= 0) return '';
  return '<div class="nspanel" id="nspanel" data-month="' + ct_grid_month() + '" hidden></div>'
       + ct_grid_js();
}

export function ct_grid_js(): string {
  if (gridJsDone) return '';
  gridJsDone = true;
  return `<style>
  .ptab td.ns-go { cursor: pointer; text-decoration: underline dotted #e08b2d 2px; text-underline-offset: 3px; }
  .ptab td.ns-go:hover { background: #fde8cc; }
  .nspanel { margin: 12px 2px 0; border: 2px solid #e08b2d; border-radius: 12px; background: #fffdf9; }
  .nshd { display: flex; align-items: center; gap: 10px; padding: 10px 14px;
          border-bottom: 1px solid #f0dcc2; font-weight: 700; color: #8a5c00; }
  .nshd .sp { margin-left: auto; font-weight: 400; color: #7d938f; font-size: 12.5px; }
  .nshd button { border: 1px solid #d8c3a3; background: #fff; border-radius: 8px;
                 padding: 3px 10px; cursor: pointer; font: inherit; font-size: 12.5px; }
  .nsbd { padding: 10px 14px 14px; overflow: auto; }
  .nstab { border-collapse: collapse; width: 100%; font-size: 14px; }
  .nstab th, .nstab td { border-bottom: 1px solid #ecdcc6; padding: 5px 8px; white-space: nowrap; }
  .nstab thead th { background: #f6ecdc; color: #6b4a00; font-weight: 600; text-align: left; }
  .nstab td.n { text-align: right; font-variant-numeric: tabular-nums; }
  .nstab tr.go { cursor: pointer; }
  .nstab tr.go:hover td { background: #fdf0dd; }
  .nstab tr.sum td { font-weight: 700; background: #f6ecdc; }
  .nsmsg { color: #7d938f; padding: 6px 2px; }
</style>
<script>
(function () {
  var P = document.getElementById('nspanel');
  if (!P) return;
  var month = P.getAttribute('data-month');
  var cur = {}, cases = [];

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g,
      function (c) { return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c]; }); }
  function baht(v) { return (Number(v) || 0).toLocaleString('th-TH', {minimumFractionDigits: 2, maximumFractionDigits: 2}); }

  function head(title, right) {
    return '<div class="nshd"><span>' + esc(title) + '</span>'
         + '<span class="sp">' + esc(right || '') + '</span>'
         + '<button type="button" data-ns="close">ปิด</button></div>';
  }
  function show(html) { P.innerHTML = html; P.hidden = false; P.scrollIntoView({block: 'nearest', behavior: 'smooth'}); }
  function busy(t) { show(head(t, '') + '<div class="nsbd"><p class="nsmsg">กำลังดึงข้อมูล…</p></div>'); }

  function rights() {
    busy('ที่ยังไม่ส่งเบิก · ' + cur.label);
    fetch('api/notsent.php?mode=rights&month=' + month + '&fund=' + encodeURIComponent(cur.fund))
      .then(function (r) {
        if (!r.ok) throw new Error('เซิร์ฟเวอร์ตอบ ' + r.status);
        return r.text().then(function (t) {
          try { return JSON.parse(t); }
          catch (x) { throw new Error('คำตอบไม่ใช่ JSON: ' + t.slice(0, 120)); }
        });
      })
      .then(function (d) {
        if (d.error) { show(head('ที่ยังไม่ส่งเบิก', '') + '<div class="nsbd"><p class="nsmsg">' + esc(d.error) + '</p></div>'); return; }
        var h = '<div class="nsbd"><table class="nstab"><thead><tr>'
              + '<th>สิทธิ</th><th>ชื่อสิทธิ</th><th style="text-align:right">จำนวน (' + (d.ipd ? 'AN' : 'visit') + ')</th>'
              + '<th style="text-align:right">ยอดลูกหนี้ (บาท)</th><th></th></tr></thead><tbody>';
        if (!d.rows.length) h += '<tr><td colspan="5" class="nsmsg">ยังไม่มีรายการของเดือนนี้ในตารางพัก '
             + '&mdash; ต้องกด sync เดือนนี้ใหม่หนึ่งรอบก่อน รายการถึงจะถูกเก็บ</td></tr>';
        d.rows.forEach(function (r) {
          h += '<tr class="go" data-pt="' + esc(r.pttype) + '"><td><b>' + esc(r.pttype) + '</b></td>'
             + '<td>' + esc(r.name) + '</td><td class="n">' + Number(r.n).toLocaleString() + '</td>'
             + '<td class="n">' + baht(r.a) + '</td><td>ดูรายชื่อ ›</td></tr>';
        });
        h += '<tr class="sum"><td colspan="2">รวม</td><td class="n">' + Number(d.total.n).toLocaleString()
           + '</td><td class="n">' + baht(d.total.a) + '</td><td></td></tr>';
        h += '</tbody></table></div>';
        var note = 'ตามรอยได้ ' + Number(d.total.n).toLocaleString() + ' ราย';
        if (cur.boxN && Number(cur.boxN) !== Number(d.total.n))
          note += ' · ช่องบนตารางบอก ' + Number(cur.boxN).toLocaleString() + ' ราย (คนละฐาน)';
        show(head('ที่ยังไม่ส่งเบิก · ' + cur.label, note) + h);
      })
      .catch(function (err) { show(head('ที่ยังไม่ส่งเบิก', '')
        + '<div class="nsbd"><p class="nsmsg">ดึงข้อมูลไม่สำเร็จ &mdash; ' + esc(err.message) + '</p></div>'); });
  }

  function list(pt) {
    busy('ที่ยังไม่ส่งเบิก · ' + cur.label + ' · สิทธิ ' + pt);
    fetch('api/notsent.php?mode=cases&month=' + month + '&fund=' + encodeURIComponent(cur.fund)
          + '&pttype=' + encodeURIComponent(pt))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        cases = d.rows || [];
        var h = '<div class="nsbd"><p style="margin:0 0 8px">'
              + '<button type="button" data-ns="back">‹ กลับไปดูตามสิทธิ</button> '
              + '<button type="button" data-ns="csv">โหลด CSV</button> '
              + '<button type="button" data-ns="copy">คัดลอกเลข ' + (d.ipd ? 'AN' : 'VN') + '</button></p>'
              + '<table class="nstab"><thead><tr><th>' + (d.ipd ? 'AN' : 'VN') + '</th><th>HN</th>'
              + '<th>ชื่อ</th><th>' + (d.ipd ? 'วันจำหน่าย' : 'วันที่บริการ') + '</th>'
              + '<th>' + (d.ipd ? 'วอร์ด' : 'แผนก') + '</th>'
              + (d.ipd ? '' : '<th>สถานพยาบาลหลัก</th><th>เงื่อนไข Fee Schedule</th>')
              + '<th style="text-align:right">ยอดลูกหนี้ (บาท)</th></tr></thead><tbody>';
        if (!cases.length) h += '<tr><td colspan="' + (d.ipd ? 6 : 8) + '" class="nsmsg">ไม่มีรายการ</td></tr>';
        var sum = 0;
        cases.forEach(function (r) {
          sum += Number(r.amt) || 0;
          h += '<tr><td>' + esc(r.key) + '</td><td>' + esc(r.hn) + '</td><td>' + esc(r.name) + '</td>'
             + '<td>' + esc(r.date) + '</td><td>' + esc(r.place) + '</td>'
             + (d.ipd ? '' : '<td>' + esc(r.hmain) + '</td><td>' + esc(r.fs) + '</td>')
             + '<td class="n">' + baht(r.amt) + '</td></tr>';
        });
        h += '<tr class="sum"><td colspan="' + (d.ipd ? 5 : 7) + '">รวม ' + cases.length.toLocaleString() + ' ราย</td>'
           + '<td class="n">' + baht(sum) + '</td></tr></tbody></table></div>';
        show(head('ที่ยังไม่ส่งเบิก · ' + cur.label + ' · สิทธิ ' + pt, 'แสดงได้สูงสุด 3,000 แถว') + h);
      })
      .catch(function () { show(head('ที่ยังไม่ส่งเบิก', '') + '<div class="nsbd"><p class="nsmsg">ดึงข้อมูลไม่สำเร็จ</p></div>'); });
  }

  function csv() {
    var q = function (x) { return '"' + String(x == null ? '' : x).replace(/"/g, '""') + '"'; };
    var L = ['key,hn,name,date,place,hospmain,fee_schedule,amount'];
    cases.forEach(function (r) {
      L.push([r.key, r.hn, q(r.name), r.date, q(r.place), q(r.hmain), q(r.fs), r.amt].join(','));
    });
    /* BOM ให้ Excel อ่านไทยออก */
    var b = new Blob(["\\ufeff" + L.join("\\r\\n")], {type: 'text/csv;charset=utf-8'});
    var a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = 'notsent_' + cur.fund.replace(/,/g, '-') + '_' + month + '.csv';
    a.click();
  }

  document.addEventListener('click', function (e) {
    var td = e.target.closest ? e.target.closest('td.ns-go') : null;
    if (td) {
      var tr = td.closest('tr');
      var th = tr ? tr.querySelector('th:last-of-type') : null;
      /* ตัดปุ่ม i ออกจากชื่อแถว ไม่งั้นหัวแผงจะมีตัว i ติดมาด้วย */
      var lab = '';
      if (th) { var c = th.cloneNode(true); var ib = c.querySelector('.pib'); if (ib) ib.remove(); lab = c.textContent.trim(); }
      cur = {fund: td.getAttribute('data-nsf'), sec: td.getAttribute('data-nss'),
             label: lab + ' · ' + td.getAttribute('data-nss'),
             boxN: (tr && tr.querySelector('td.ns-go.pk')) ? tr.querySelector('td.ns-go.pk').textContent.replace(/[^\\d]/g, '') : 0};
      rights();
      return;
    }
    var b = e.target.closest ? e.target.closest('[data-ns]') : null;
    if (b) {
      var k = b.getAttribute('data-ns');
      if (k === 'close') { P.hidden = true; P.innerHTML = ''; }
      if (k === 'back')  rights();
      if (k === 'csv')   csv();
      if (k === 'copy')  navigator.clipboard.writeText(cases.map(function (r) { return r.key; }).join("\\n"));
      return;
    }
    var row = e.target.closest ? e.target.closest('.nstab tr.go') : null;
    if (row) list(row.getAttribute('data-pt'));
  });
})();
</script>`;
}
