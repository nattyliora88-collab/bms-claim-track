/**
 * present/fns.ts - ฟังก์ชันวาดกล่องของ present.php (ย้ายจาก present.php บรรทัด 69-73 และ 303-939)
 * ชื่อและลำดับพารามิเตอร์เดิมทุกตัว
 */
import { ct_million } from '../../lib/db.js';
import { ct_grid_cols, ct_grid_round, ct_grid_totals } from '../../lib/grid.js';
import { h, number_format, php_float_str, round, toFloat } from '../../lib/php.js';
import { ct_ib } from './defs.js';

export type Row = Record<string, any>;
/** [key, ชื่อ, สี, เงิน, เคส|null] */
export type State = [string, string, string, number, number | null];

/* PORT: ค่า float ที่ PHP เอาไปต่อสตริงตรง ๆ ("..." . round(...)) พิมพ์แบบ (string)$float */
const fs = (n: number): string => php_float_str(n);

/** ยกตัวหารให้ไม่น้อยกว่ายอดส่งเบิกที่ดึงสดมา - ดูเหตุผลที่ ct_compute (ตาข่ายกันพลาด) */
export function ct_live_floor(row: Row): void {
  row['cases_total']  = Math.max(toFloat(row['cases_total']),  toFloat(row['cases_sent']));
  row['amount_hosxp'] = Math.max(toFloat(row['amount_hosxp']), toFloat(row['amount_sent']));
}

/**
 * ส่วนต่างจากเดือนก่อนแบบสั้นที่สุด เช่น "+408 จาก ก.ย. 69"
 * $upGood บอกว่า "เพิ่มขึ้น" แปลว่าดีไหม (ติด C เพิ่ม = แย่ ต้องแดง ไม่ใช่เขียว)
 * $colour=false -> เทาล้วน ใช้กับเดือนที่ยังไม่ปิด ซึ่งเทียบปริมาณกันตรง ๆ ไม่ได้
 */
export function trend(d: number | null, upGood: boolean, colour: boolean, prevLabel: string, dec = 0): string {
  if (d === null) return '';
  const zero = dec > 0 ? Math.abs(d) < 0.05 : Math.abs(d) < 0.5;
  if (zero) return '<span class="t flat">เท่าเดิม</span>';
  const cls = !colour ? 'flat' : (((d > 0) === upGood) ? 'up' : 'down');
  return '<span class="t ' + cls + '">' + (d > 0 ? '+' : '-') + number_format(Math.abs(d), dec)
       + '</span> <span class="t muted">จาก ' + h(prevLabel) + '</span>';
}

/**
 * ***กองที่มี "ใบแจ้งยอด" ให้อ่านเงินที่ได้รับจริง*** ต้องตรงกับ hx_stm_received()
 * UC และ อปท. ไม่มีใบแจ้งยอดเลย -> ต้องขึ้นว่า "ไม่มีใบแจ้งยอด" ไม่ใช่ "ได้รับ 0 บาท"
 * สองอย่างนี้คนละความหมาย ถ้าโชว์ 0 ผู้บริหารจะอ่านว่าเบิกไปแล้วไม่ได้เงินสักบาท
 */
export const CT_RECV_FUNDS = ['ocs_opd', 'ocs_ipd', 'sss_opd', 'sss_ipd'];

/**
 * เส้นทางเงินของแถวหนึ่ง: ส่งเบิก -> ผ่าน -> ได้รับเงิน -> รอเงิน -> ติด C
 *
 * ***"รอเงิน" เชื่อถือได้เฉพาะตอนที่ ได้รับ <= ส่งเบิก*** ฐานตัวเลขสองฝั่งไม่เท่ากัน:
 * "ส่งเบิก" ของเราคิดจากราคาใน HOSxP ส่วน "ได้รับ" คือยอดที่กองทุนจ่ายตามเกณฑ์ของเขา
 * 1 พ.ย. 2569 วัดได้ว่า ข้าราชการ OPD ก.ย. ได้รับ 23.0 ล้าน แต่เราบันทึกว่าส่ง 13.3 ล้าน
 * (ovst_sks_sent_ma บอกว่าส่งจริง 25.6 ล้าน -> ของเราต่ำไปเอง) ลบกันแล้วติดลบ
 * กรณีแบบนี้ไม่เดาเป็น 0 แต่ขึ้นธงให้ไปกระทบยอด
 *
 * @return array [sent, pass, recv|null, wait|null, cc, flag]
 */
export function moneyflow(r: Row): [number, number, number | null, number | null, number, string] {
  const code = r['fund']['code'];
  const sent = toFloat(r['amount_sent']);
  const pass = toFloat(r['amount_pass']);
  const cc   = toFloat(r['amount_c']);
  const recv = CT_RECV_FUNDS.includes(code) ? toFloat(r['amount_recv'] ?? 0) : null;

  let wait: number | null = null; let flag = '';
  if (recv === null)            flag = 'nostm';                 // ไม่มีใบแจ้งยอดให้ดูเลย
  else if (recv > sent + 1000)  flag = 'over';                  // ได้รับมากกว่าที่เราบันทึกว่าส่ง
  else                          wait = Math.max(0, sent - recv - cc);
  return [sent, pass, recv, wait, cc, flag];
}
/**
 * สัดส่วนสถานะเคลม - 5 สถานะที่ "ไม่ซ้อนกันและรวมกันได้ยอดเต็มพอดี"
 *
 * แบบนี้ผู้บริหารอ่านแล้วไม่ตกหล่น เพราะทุกบาทอยู่ในกล่องใดกล่องหนึ่งเสมอ
 * (mazza 1 พ.ย. 2569 ส่งแบบจาก Auto Check In FDH Claim มาให้ทำตาม)
 *
 * ***ติด C ต้องใช้ "ยังค้าง" ไม่ใช่ "สะสม"*** ใบที่เคยติดแล้วแก้จนผ่านถูกนับเป็น "ผ่าน"
 * ไปแล้ว ถ้าเอายอดสะสมมาใส่ด้วยจะนับซ้ำ - 1 พ.ย. 2569 วัดได้ว่าเกินไป 7.91 ล้าน
 *
 * ***"รอตอบ REP" ใช้เงินจริงของเคสที่รอ ไม่ใช่เศษที่เหลือจากการลบ*** (mazza 2 พ.ย. 2569
 * "UC IPD 493 รายแต่ตั้ง 74 ล้าน" + "ทำไมไม่ทำให้ถูกหละครับ")
 *
 * ของเดิมเอา ส่งเบิก - ได้รับ - ผ่าน - ติด C แล้วโยนเศษทั้งหมดลงช่องนี้ เงินจึงบวกครบ 100%
 * แต่เลขที่ได้ไม่ใช่เงินของเคสที่รออยู่จริง เพราะแต่ละช่องคนละฐาน:
 *   ได้รับ = เงินที่โอนมาจริง · ผ่าน = ยอดอนุมัติ · ส่งเบิก = ยอดที่ รพ. เรียกเก็บ
 * ผู้ป่วยในจ่ายตาม DRG ไม่ได้จ่ายตามที่เรียกเก็บ ส่วนต่างจึงใหญ่มากและไปกองรวมอยู่ช่องนี้
 * (ส.ค. 69 UC IPD เคสที่รู้ผลแล้ว เรียกเก็บ 73.2 ล้าน ได้จริง 21.9 ล้าน ต่าง 48.9 ล้าน
 *  ทำให้ 493 รายที่รออยู่จริง 26.0 ล้าน กลายเป็น 74.9 ล้านบนจอ = รายละ 1.5 แสน)
 *
 * ของใหม่: ช่อง "รอตอบ REP" อ่าน amount_check (เคสที่ stage='sent' จริง ๆ)
 * ส่วนต่างที่เหลือแยกออกมาเป็นช่อง ***"ส่วนต่างตามเกณฑ์กองทุน"*** เงินยังบวกครบเท่าเดิม
 * แต่ไม่มีก้อนไหนถูกติดป้ายผิดอีก
 *
 * @return array รายการ [key, ชื่อ, สี, เงิน, เคส|null]
 */
export function claimstates(r: Row): State[] {
  /* ป้ายช่อง "รอ" ขึ้นกับว่ากองนี้ส่งไปที่ใคร - แถวยอดรวมไม่มีคีย์ fund จึงต้อง ?? '' */
  const code  = String(r['fund']?.['code'] ?? '');
  const tot   = toFloat(r['amount_hosxp']);
  const sent  = toFloat(r['amount_sent']);
  const pass  = toFloat(r['amount_pass']);
  const cOpen = toFloat(r['amount_c_open'] ?? 0);

  /**
   * ***ห้าม clamp "ได้รับเงิน" ไม่ให้เกิน "ผ่าน"***
   * UC ไม่มีตารางผลตรวจรายเคส ช่อง "ผ่าน" จึงเป็น 0 ทั้งที่ สปสช. จ่ายมาแล้วจริง
   * 1 พ.ย. 2569 วัดได้ว่า UC IPD ส.ค.+ก.ย. ผ่าน 0.00 แต่ได้รับเงิน 20.85 ล้าน
   * clamp ที่ยอดรวมทำให้เงินจริงหายไป 11 ล้าน และ "ผ่านแล้วรอเงิน" กลายเป็น 0 ทั้งแถบ
   * clamp รายกองยิ่งหนัก หายไป 29 ล้าน
   *
   * เงินที่ได้รับเป็นข้อเท็จจริงจากใบแจ้งยอด เอาเป็นก้อนแรกที่หักออกจาก "ส่งเบิก"
   * ส่วน "ผ่านแล้วรอรับเงิน" คือส่วนที่รู้ว่าผ่านแล้วแต่เงินยังไม่มา = ผ่าน - ได้รับ
   * แล้วให้ "ส่งแล้วรอตรวจ" เป็นตัวปิดยอดเหมือนเดิม ทุกบาทจึงยังอยู่ในกล่องใดกล่องหนึ่ง
   */
  const recv  = Math.min(toFloat(r['amount_recv'] ?? 0), sent);
  const passw = Math.max(0, pass - recv);
  /* เศษที่เหลือหลังหักก้อนที่รู้ผลแล้ว = ที่รอจริง + ส่วนต่างตามเกณฑ์กองทุน */
  const rest  = Math.max(0, sent - recv - passw - cOpen);
  /* ***ที่รอจริง ต้องมาจากแหล่งเดียวกับจำนวนรายในช่องเดียวกัน*** (amount_check / cases_check)
     clamp ไม่ให้เกินเศษที่เหลือ กันกรณีแหล่งคนละฐานแล้วดันเกินยอดส่งเบิก */
  const wait  = Math.min(rest, Math.max(0, toFloat(r['amount_check'] ?? 0)));
  /**
   * ***กล่อง "UC เหมาจ่ายรายหัว" อยู่นอกกล่องส่งเบิก*** (mazza 3 พ.ย. 2569 "นับทั้งหมดครับ")
   *
   * ใบพวกนี้ไม่ได้เบิกรายครั้ง เงินมาเป็นงบเหมาจ่ายรายหัวล่วงหน้าแล้ว จึงไม่ได้
   * ไปหักจากยอดส่งเบิก แต่เป็นก้อนแยกที่บวกอยู่ใน "ยอดใน HOSxP" ของกองนั้น
   *   ยอดใน HOSxP = ยอดส่งเบิก + กล่องนี้ + ไม่ประสงค์เบิก
   *
   * ของเดิมเอาเศษที่เหลือในกล่อง 2 มาเป็นเพดานของช่องนี้ ซึ่งทำให้ตัวเลขที่ขึ้นจอ
   * ไม่ใช่ขนาดจริงของก้อน (ส.ค. 69 ขึ้น 1,529 ใบ ทั้งที่ของจริง 32,599 ใบ)
   */
  const norep  = Math.max(0, toFloat(r['amount_norep'] ?? 0));
  const gap    = Math.max(0, rest - wait);
  const notyet = Math.max(0, tot - sent - norep);

  const cRecv = toFloat(r['cases_recv'] ?? 0);

  /**
   * ***ชื่อที่โชว์ ใช้ภาษา REP / STM ตามที่ทีมเคลมเรียกกันจริง*** (mazza 2 พ.ย. 2569)
   * REP = ไฟล์ตอบกลับผลตรวจรายเคส · STM = ใบแจ้งยอดโอนเงิน
   * ***คีย์ (ช่องแรก) ห้ามเปลี่ยน*** โค้ดที่อื่นอ้างด้วยคีย์ ไม่ได้อ้างด้วยชื่อ
   * ***ลำดับใน array นี้คือลำดับการหักยอด ไม่ใช่ลำดับที่โชว์*** ลำดับโชว์อยู่ที่ ct_state_order()
   */
  return [
    ['recv',   'ตอบกลับ STM',          '#0d9488', recv,  cRecv],
    ['passw',  'ตอบกลับ REP ผ่าน',     '#72bfb6', passw, Math.max(0, toFloat(r['cases_pass']) - cRecv)],
    ['check',  ct_check_label(code),  '#0a3c39', wait,  toFloat(r['cases_check'] ?? 0)],
    ['cc',     'ตอบกลับ REP ไม่ผ่าน',  '#e34948', cOpen, toFloat(r['cases_c_open'] ?? 0)],
    /* UC ที่เราเป็นแม่ข่ายของคนไข้เองและไม่เข้าเกณฑ์ FS = อยู่ในงบเหมาจ่ายรายหัว
       ไม่ใช่งานค้าง ไม่ต้องไปตาม แต่ต้องเห็นว่ามีอยู่เท่าไหร่ */
    ['norep',  'UC เหมาจ่ายรายหัว',     '#6b7f9e', norep, toFloat(r['cases_norep'] ?? 0)],
    /* ไม่มีจำนวนราย (null) - เป็นส่วนต่างที่กระจายอยู่ในเคสที่รู้ผลไปแล้ว ไม่ใช่กองเคสใหม่ */
    ['gap',    'ส่วนต่างตามเกณฑ์กองทุน', '#8c9a96', gap, null],
    /* ตัดก้อนเหมาจ่ายรายหัวออกด้วย ไม่งั้นจำนวนรายของช่องนี้จะกินก้อนนั้นไปทั้งหมด */
    ['notyet', 'ไม่ประสงค์เบิก',       '#eda100', notyet,
               Math.max(0, toFloat(r['cases_total']) - toFloat(r['cases_sent'])
                      - toFloat(r['cases_norep'] ?? 0))],
  ];
}

/**
 * ***ป้ายของช่อง "รอผลตอบกลับ" ต้องบอกว่าใบไปค้างอยู่ที่ใคร*** (mazza 3 พ.ย. 2569)
 * UC / อปท. ส่งไป สปสช. · ข้าราชการไป สกส. · ประกันสังคมไปประกันสังคม
 * ใช้คำว่า "อยู่หน้าเว็บ สปสช." กับทุกกองไม่ได้ จะผิดสองกอง
 */
export function ct_check_label(fundCode: string): string {
  const fk = fundCode.split('_')[0];
  if (fk === 'ocs') return 'อยู่หน้าเว็บ สกส.';
  if (fk === 'sss') return 'อยู่หน้าเว็บ ประกันสังคม';
  return 'อยู่หน้าเว็บ สปสช.';
}

/**
 * ***ลำดับที่โชว์บนจอ*** (mazza 3 พ.ย. 2569 สั่งสลับใหม่ตอนไล่นิยามทีละกล่อง)
 *   1 ยอดผู้รับบริการรวม  2 ยอดส่งเบิก  3 ตอบกลับ STM
 *   4 ตอบกลับ REP ผ่าน  5 ตอบกลับ REP ไม่ผ่าน
 *   6 รอตอบ REP  7 ส่วนต่างตามเกณฑ์กองทุน  8 ไม่ประสงค์เบิก
 *
 * เล่าเป็นเรื่องตามลำดับที่ "รู้ผลแล้ว" ไปหา "ยังไม่รู้ผล":
 * คนมาเท่าไหร่ -> ส่งไปเท่าไหร่ -> เงินเข้าแล้วเท่าไหร่ -> ผ่าน/ไม่ผ่านเท่าไหร่
 * แล้วค่อยถึงก้อนที่ยังไม่รู้ผล (รอตอบ) กับก้อนที่ไม่ได้ตามเกณฑ์
 * (ของเดิมวาง "รอตอบ REP" ไว้ที่ 4 แทรกกลางกลุ่มที่รู้ผลแล้ว อ่านแล้วสะดุด)
 *
 * ***ต่างจากลำดับใน claimstates()*** ซึ่งเรียงตามลำดับการหักยอด (ได้รับ -> ผ่าน -> รอ -> C -> ที่เหลือ)
 * จึงต้องหยิบด้วยคีย์เสมอ ห้ามอ้าง $st[0] $st[1] อีกแล้ว
 */
/* ***ตัด gap กับ notyet ออกจากจอแล้ว*** (mazza 3 พ.ย. 2569 "ตัดสองกล่องสุดท้ายออก มันเกิน")
   claimstates() ยังคิดสองช่องนี้อยู่ เพราะกล่องที่ 1 เอา "ไม่ประสงค์เบิก" ไปใช้
   แค่ไม่เอามาวาดเป็นชิป/วงโดนัทแล้ว - อยากได้คืนเติมคีย์กลับใน array นี้ที่เดียว */
export function ct_state_order(): string[] { return ['recv', 'passw', 'cc', 'check', 'norep']; }

/**
 * ***บรรทัดแยกย่อยในกล่อง*** ตอนนี้ขอมากล่องเดียว คือ "UC เหมาจ่ายรายหัว"
 * (mazza 3 พ.ย. 2569 "แยกในกล่องให้มี ลูกหนี้ xxxx ชำระเงินเอง(ออกใบเสร็จ) xxxx")
 *
 * ***แยกเงิน ไม่ใช่แยกใบ*** visit เดียวมีได้ทั้งรายการที่สิทธิจ่าย (paidst 02)
 * และรายการที่คนไข้ควักจ่ายเอง (paidst 01 ชำระเองเบิกได้ / 03 ชำระเองเบิกไม่ได้)
 * จำนวนใบของสองบรรทัดนี้จึงบวกกันไม่ได้ จะใส่ไว้ในปุ่ม i แทน
 *
 * ตัวเลขใหญ่ของกล่องใช้ยอดลูกหนี้ ให้ฐานเดียวกับทุกกล่องบนจอ
 */
export function ct_chip_split(key: string, row: Row): string {
  if (key !== 'norep') return '';
  const d = toFloat(row['amount_norep'] ?? 0);
  const o = toFloat(row['amount_norep_self'] ?? 0);
  if (d <= 0 && o <= 0) return '';
  return '<div class="x">ลูกหนี้ <b>' + ct_million(d) + '</b> ล้าน<br>'
       + 'ชำระเงินเอง (ออกใบเสร็จ) <b>' + ct_million(o) + '</b> ล้าน</div>';
}

/**
 * ***หน่วยนับของแต่ละจอ*** (mazza 3 พ.ย. 2569 "ผู้ป่วยในมันนับเป็น an ครับไม่ใช่ visit")
 *
 * ผู้ป่วยนอกนับครั้งที่มารับบริการ = visit · ผู้ป่วยในนับการนอนหนึ่งครั้ง = AN
 * จอที่รวมสองฝั่งเข้าด้วยกัน (หน้าภาพรวม) เขียน visit เฉย ๆ ไม่ได้ เพราะไม่จริงครึ่งหนึ่ง
 * จึงบอกตรง ๆ ว่าเป็นสองหน่วยรวมกัน
 *
 * $fund ว่าง = จอรวมทุกกอง · ลงท้าย _ipd = ผู้ป่วยใน · นอกนั้นผู้ป่วยนอก
 */
export function ct_unit(fund = ''): string {
  if (fund === '') return 'visit/AN';
  return fund.slice(-4) === '_ipd' ? 'AN' : 'visit';
}

/** หยิบสถานะตามคีย์ - ไม่เจอคืนศูนย์ จะได้ไม่ fatal กลางที่ประชุม */
export function ct_stx(st: State[], key: string): State {
  for (const x of st) if ((x[0] ?? '') === key) return x;
  return [key, '', '#86918e', 0.0, 0.0];
}

/** สีของชิปแต่ละช่อง - แยกจากสีในวงโดนัทเฉพาะ recv ไม่งั้นชนกับสีชิป "ยอดส่งเบิก" */
export function ct_chip_color(key: string): string {
  return ({ 'recv': '#0b7d5e', 'check': '#0a3c39', 'passw': '#72bfb6',
            'cc': '#e34948', 'norep': '#6b7f9e', 'gap': '#8c9a96',
            'notyet': '#eda100' } as Record<string, string>)[key] ?? '#0e6157';
}

/**
 * ***บรรทัดภาษาคนใต้ทุกกล่อง*** (mazza 3 พ.ย. 2569 "เมื่อเช้ามีคำถามมา 2 คำถาม
 * ที่รอ REP คืออะไร ตอนนี้มาที่ส่วนต่างคืออะไร พรุ่งนี้ก็จะเจออีก")
 *
 * คำอธิบายเต็มอยู่ในปุ่ม i ครบทุกกล่องอยู่แล้ว ***แต่กลางที่ประชุมไม่มีใครกด***
 * เขาถามปากเปล่าแทน ต้นเหตุคือชื่อกล่องเป็นศัพท์ของทีมเคลม (REP / STM / DRG)
 * ส่วนคนดูเป็นผู้บริหาร - ต้องย้ายประโยคสำคัญออกมาอยู่บนจอ ตอบก่อนถูกถาม
 *
 * ***กติกาการเขียน*** ไม่เกิน 1 บรรทัด ไม่มีศัพท์เทคนิค ไม่มีตัวเลข
 * บอก "สถานะตอนนี้" ไม่ใช่ "วิธีคำนวณ" (วิธีคำนวณอยู่ในปุ่ม i)
 */
export function ct_chip_sub(key: string, plab = ''): string {
  if (key === 'notyet') {
    return plab === 'ในคิว ยังไม่ส่ง' ? 'เตรียมไว้แล้ว ยังไม่กดส่ง' : 'ไม่ได้ส่ง เพราะไม่ขอเบิก';
  }
  return ({
    'total':  'คนไข้ที่ต้องตามเรื่องเบิก',
    'sent':   'ส่งออกไปที่กองทุนแล้ว',
    'recv':   'เงินเข้าบัญชีแล้ว',
    'check':  'อยู่ที่กองทุน ยังไม่ตอบกลับ',
    'norep':  'ส่งเบิกแต่ไม่มี REP',
    'passw':  'ผ่านแล้ว เงินยังไม่เข้า',
    'cc':     'ถูกตีกลับ ต้องแก้แล้วส่งใหม่',
    'gap':    'เบิกไป แต่ไม่ได้ตามเกณฑ์',
  } as Record<string, string>)[key] ?? '';
}

/** คีย์คำอธิบาย (ปุ่ม i) ของแต่ละสถานะ */
export function ct_chip_ib(key: string): string {
  return ({ 'recv': 'chip_recv', 'check': 'chip_check', 'passw': 'chip_passw',
            'cc': 'chip_c', 'norep': 'chip_norep', 'gap': 'chip_gap',
            'notyet': 'chip_notyet' } as Record<string, string>)[key] ?? 'chip_total';
}

/**
 * สถานะรวมของหลายกอง - ***ต้องคิดรายกองแล้วค่อยบวก***
 * ถ้าเอายอดรวมมาคิดทีเดียว กองที่ "ผ่าน" เป็น 0 แต่มีเงินเข้า (UC) จะไปกลบกองอื่น
 * ทำให้ "ผ่านแล้วรอรับเงิน" ของทั้งโรงพยาบาลกลายเป็น 0 ทั้งที่ของจริงมี 18 ล้าน
 */
/**
 * ***ป้ายของช่อง "ยังไม่ส่ง" ต้องบอกฐานที่นับให้ตรง***
 *
 * กองที่มีแอปส่งออกของตัวเอง (ข้าราชการ=CSOP, ประกันสังคม=SSOP) ตัวหารคือ "คิวของแอป"
 * ยังไม่ส่ง = ใบที่อยู่ในคิวแล้ว process_ok ว่าง -> อ่านจาก *_billtran_list_ma ตรง ๆ
 * เป็นเลขจากฐานจริง ตารางเดียวกับ ส่งเบิก/ผ่าน/ติด C ที่โชว์บนสไลด์เดียวกัน
 *
 * ***แต่ห้ามเรียกมันว่า "ยังไม่ส่ง" เฉย ๆ*** เพราะการ์ด "รอส่ง" บนจอ SSOP เป็นคนละฐาน
 * ของ SSOP นับจาก visit ต้นทาง (ovst) แล้วกรองเกณฑ์เบิกได้จริงอีกชั้น
 * (ต้องมี income 03/05/17 ที่มีราคา + มีลูกหนี้ + ovstist export_code <> 5)
 * 1 พ.ย. 2569 จอ SSOP ขึ้น ส.ค. 185 / ก.ย. 41 ส่วนคิวของเรา 1,373 / 313 - คนละคำถาม
 * ตั้งชื่อให้ตรงฐาน คนอ่านจะไม่เอาไปเทียบกับเลขที่ตอบคำถามอื่น
 *
 * (mazza 1 พ.ย. 2569 "ไม่ได้เอาตัวเลขจากในฐานหรอ ทำไมต้องซ่อน" - ถูกต้อง ไม่ซ่อน)
 */
export function ct_pending_label(fundCode: string): string {
  /* ***หน้านี้ไม่โหลด lib/hosxp.php*** (อ่าน SQLite ล้วน ไม่ยิง HOSxP กลางที่ประชุม)
     จึงเรียก hx_app_basis_funds() ไม่ได้ ต้องเขียนลิสต์ซ้ำไว้ที่นี่
     ***แก้ที่ lib/hosxp.php แล้วต้องมาแก้ตรงนี้ด้วย*** (1 พ.ย. 2569 เคยพลาด -> Fatal error) */
  /* ***กองที่มีแอปส่งออกห้ามเรียก "ไม่ประสงค์เบิก"*** ใบพวกนี้แอปเตรียมไว้แล้ว
     แปลว่าตั้งใจเบิกแน่นอน แค่ยังไม่กดยิง ติดป้ายว่าไม่ประสงค์เบิกจะไม่มีใครไปตาม */
  return ['ocs_opd', 'sss_opd'].includes(fundCode)
    ? 'ในคิว ยังไม่ส่ง'
    : 'ไม่ประสงค์เบิก';
}

export function claimstates_sum(rows: Row[]): State[] {
  let acc: State[] | null = null;
  for (const r of rows) {
    const st = claimstates(r);
    if (acc === null) { acc = st; continue; }
    for (const [k, x] of st.entries()) {
      acc[k][3] += x[3];
      /* ช่องที่ไม่มีจำนวนราย (null) ต้องคง null ไว้ ไม่งั้น null+null = 0 แล้วจอขึ้น "0 ราย"
         ซึ่งอ่านว่า "ไม่มีเคสเลย" คนละความหมายกับ "ช่องนี้ไม่นับเป็นเคส" */
      acc[k][4] = (x[4] === null || acc[k][4] === null) ? null : (acc[k][4] as number) + x[4];
    }
  }
  /* หน้าภาพรวมรวมหลายกองที่ส่งไปคนละปลายทาง ป้ายต้องเป็นกลาง
     (claimstates_sum หยิบป้ายจากกองแรกมาใช้ ซึ่งจะกลายเป็น "สปสช." ทั้งแถว) */
  if (acc !== null) {
    for (const [i, x] of acc.entries()) if ((x[0] ?? '') === 'check') acc[i][1] = 'อยู่หน้าเว็บกองทุน';
  }
  return acc ?? [];
}

/* ===================================================================
   สลับ "รายเดือน" / "ยอดสะสม"
   ===================================================================

   ***ปัญหาที่แก้*** (mazza 2 พ.ย. 2569 "มันสับสน เอาหน้าจอเป็นรายเดือนอย่างเดียวก่อน")
   สไลด์เดิมผสมสองฐานในหน้าเดียว แถบเขียวกับกราฟแท่งเป็นเดือนที่เลือก
   แต่แถวชิป วงโดนัท และกล่องติด C เป็นยอดสะสมตั้งแต่เริ่มใช้ระบบ
   คนดูบวกลบเลขข้ามกันแล้วไม่ตรง ต้องคอยอธิบายทุกครั้งว่าอันไหนฐานไหน

   ***ค่าตั้งต้น = รายเดือนล้วน*** ทั้งหน้าเป็นเดือนเดียวกันหมด เลขบวกลบกันได้ตรง
   ยอดสะสมยังดูได้แต่ต้องติ๊กเอง (เหตุผลเชิงบัญชีที่ยังต้องมีสะสม อยู่ในคำอธิบายปุ่ม i)

   ***วาดทั้งสองชุดลง DOM แล้วให้ CSS เลือกโชว์ ไม่ใช่โหลดหน้าใหม่***
   ติ๊กแล้วต้องสลับทันทีกลางที่ประชุม ถ้ารีโหลดจะต้องไปดึงสดจาก HOSxP ใหม่ทุกครั้ง
   (0.6-1.4 วินาที) และสไลด์จะเด้งกลับหน้าแรกด้วย
   =================================================================== */

/**
 * ===== กล่องที่ 1 "ยอดผู้รับบริการ" 5 บรรทัด =====
 * นิยามใหม่จาก mazza 3 พ.ย. 2569 (เขียนกล่อง 1 ใหม่ทั้งกล่อง)
 *
 *   ยอดบริการรวม          = คนไข้ที่สิทธิเข้าเงื่อนไขของกองนั้นทั้งหมด (ตัวหาร)
 *   ยอดส่งเบิกเหมาจ่าย    = hospmain เป็นรหัสเราเอง และไม่มีทะเบียน FS
 *   ยอดส่งเบิกตาม FS      = ที่ส่งเบิกรายเคสไปแล้ว (รอ REP ตอบกลับ)
 *   ไม่ประสงค์เบิก         = ส่วนที่เหลือ (รวม - เหมาจ่าย - ส่งเบิก) ตามที่ mazza เลือกไว้
 *   รับชำระเงินจากส่วนต่าง = เงินที่คนไข้ควักจ่ายเอง แยกออกใบเสร็จ / ยังไม่ออกใบเสร็จ
 *
 * ***สามบรรทัดกลางบวกกลับเท่าบรรทัดแรกเสมอ*** ทั้งจำนวน visit และยอดเงิน
 * ***บรรทัดสุดท้ายเป็นเงินคนละก้อน*** ยอดลูกหนี้สี่บรรทัดบนไม่ได้รวมเงินก้อนนี้
 * เอาไปบวกกันไม่ได้ จึงเว้นบรรทัดคั่นและไม่ใส่จำนวน visit ให้สับสน
 */
export function ct_sum5_table(r: Row, fund = '', unit = ''): string {
  if (unit === '') unit = ct_unit(fund);

  const tot  = toFloat(r['cases_total'] ?? 0);   const totA = toFloat(r['amount_hosxp'] ?? 0);
  const cap  = toFloat(r['cases_norep'] ?? 0);   const capA = toFloat(r['amount_norep'] ?? 0);
  const snt  = toFloat(r['cases_sent'] ?? 0);    const sntA = toFloat(r['amount_sent'] ?? 0);
  const noC  = Math.max(0, tot - cap - snt);     const noA  = Math.max(0, totA - capA - sntA);
  const rcC  = toFloat(r['cases_self_rc'] ?? 0); const rcA  = toFloat(r['amount_self_rc'] ?? 0);
  const nrC  = toFloat(r['cases_self_norc'] ?? 0); const nrA = toFloat(r['amount_self_norc'] ?? 0);

  /* ป้ายบรรทัดที่ 3 - คำว่า FS ใช้ได้กับ UC ผู้ป่วยนอกกองเดียว กองอื่นเบิกรายเคสคนละเกณฑ์ */
  const fsLab = fund === 'uc_opd' ? 'ยอดส่งเบิกตาม FS' : 'ยอดส่งเบิกรายเคส';

  const row = (nm: string, v: number | null, a: number, cls = '', tag = ''): string => {
    return '<tr' + (cls === '' ? '' : ' class="' + cls + '"') + '>'
         + '<td>' + h(nm) + (tag === '' ? '' : ' <i>' + h(tag) + '</i>') + '</td>'
         + '<td class="q">' + (v === null ? '' : number_format(v) + ' <small>' + h(unit) + '</small>') + '</td>'
         + '<td class="a">' + number_format(toFloat(a), 2) + '</td></tr>';
  };

  const t = '<table class="sum5">'
     + '<tr class="hd"><td></td><td class="q">จำนวน (' + h(unit) + ')</td>'
     + '<td class="a">มูลค่า (บาท)</td></tr>'
     + row('ยอดบริการรวม', tot, totA, 'tot')
     + row('ยอดส่งเบิกเหมาจ่าย', cap, capA, '', 'ลูกหนี้')
     + row(fsLab, snt, sntA)
     + row('ยังไม่ได้ส่งเบิก', noC, noA)
     + row('รับชำระเงินจากส่วนต่างมาแล้ว', null, rcA + nrA, 'gap tot')
     + row('ออกใบเสร็จแล้ว', rcC, rcA, 'sub')
     + row('ยังไม่ออกใบเสร็จ', nrC, nrA, 'sub')
     + '</table>';
  return t;
}

/**
 * ===== กล่องที่ 1 ของหน้าภาพรวม - แยก 3 ช่อง =====
 * (mazza 3 พ.ย. 2569 "พี่รางค์แนะนำ ... ผมจะแยก OPD/IPD เป็น 1 และ 2
 *  เพื่อให้เห็นว่ายอดทั้งหมดเป็นของอันไหนบ้าง")
 *
 * ช่องซ้าย = ทั้งหมด · กลาง = ผู้ป่วยนอก · ขวา = ผู้ป่วยใน
 * ***ซ้าย = กลาง + ขวา ทุกบรรทัด*** เพราะมาจาก ct_sum_rows() ชุดเดียวกัน
 * แค่กรองด้วย fund.section ต่างกัน ไม่ได้คิดใหม่คนละสูตร
 *
 * ***ใช้เฉพาะสไลด์ภาพรวม*** สไลด์กองย่อยแยก OPD/IPD เป็นคนละหน้าอยู่แล้ว
 * (UC OPD / UC IPD) ใส่ไปจะซ้ำของที่มีอยู่
 *
 * บรรทัด "ยอดส่งเบิกเหมาจ่าย" ของช่อง IPD เป็น 0 เสมอ (ผู้ป่วยในเบิกตาม DRG ได้ทุกใบ)
 * ***คงบรรทัดไว้ ไม่ซ่อน*** ทั้งสามช่องจะได้มีบรรทัดเท่ากัน กวาดตาข้ามช่องในแนวนอนได้
 */
export function ct_sum3_block(scope: string, all: Row, opd: Row, ipd: Row, label: string): string {
  /**
   * ***แต่ละช่องเป็นการ์ดของตัวเอง*** (mazza 3 พ.ย. 2569 "ทำ 3 มิติแล้วแยกกล่องชัดเจน")
   * ของเดิมเป็นสามคอลัมน์ในกล่องเดียวคั่นด้วยเส้นบาง ๆ มองเผิน ๆ เหมือนตารางเดียวยาว ๆ
   * ยกเป็นการ์ดมีขอบ+เงา+แถบสีหัว แล้วถอดกรอบนอกออก จะได้ไม่เป็นกล่องซ้อนกล่อง
   *
   * สีไล่จากเข้มไปอ่อน: ทั้งหมด (เข้มสุด เป็นตัวตั้ง) -> ผู้ป่วยนอก -> ผู้ป่วยใน
   * อยู่ในโทนเดียวกับทั้งหน้า ไม่ได้เพิ่มสีใหม่เข้ามาให้ลายตา
   */
  const col = (head: string, sub: string, r: Row, cc: string, unit: string, lead = false): string => {
    return '<div class="s3col' + (lead ? ' lead' : '') + '" style="--cc:' + cc + '">'
         + '<h4>' + h(head) + '<span>' + h(sub) + '</span></h4>'
         + ct_sum5_table(r, '', unit) + '</div>';
  };
  return '<section class="pbox s3box sc sc-' + scope + '">'
       + '<h3>ยอดผู้รับบริการ <em>' + h(label) + '</em>' + ct_ib('box1') + '</h3>'
       + '<div class="bd s3wrap">'
       + col('ทั้งหมด',      'ผู้ป่วยนอก + ผู้ป่วยใน', all, '#0e6157', 'visit/AN', true)
       + col('1 ผู้ป่วยนอก', 'OPD',                  opd, '#0d9488', 'visit')
       + col('2 ผู้ป่วยใน',  'IPD',                  ipd, '#6b7f9e', 'AN')
       + '</div></section>';
}

/** กล่องที่ 1 แบบช่องเดียว - ใช้ในสไลด์กองย่อย */
export function ct_sum5_block(scope: string, r: Row, label: string, fund = ''): string {
  return '<section class="pbox sc sc-' + scope + '">'
       + '<h3>ยอดผู้รับบริการ <em>' + h(label) + '</em>' + ct_ib('box1', fund) + '</h3>'
       + '<div class="bd">' + ct_sum5_table(r, fund) + '</div></section>';
}

/** แถวชิป 7 ใบ + ป้ายหัว + บรรทัด "ไม่รวมเคสที่ไม่ต้องเบิก" ของชุดตัวเลขหนึ่งชุด */
/**
 * ***กล่อง 5 ใบที่ตรงกับคอลัมน์ในตารางข้างบน*** (mazza 4 พ.ย. 2569)
 * ใช้ชื่อหัวคอลัมน์เดิมทุกคำ และเอายอด OPD + IPD มาบวกกัน
 * ตัวเลขดึงจาก ct_grid_totals() = ตัวเดียวกับแถว "รวมทุกสิทธิ" ของตาราง
 * ***ห้ามคำนวณเองซ้ำตรงนี้*** เหตุที่กล่องเก่าไม่ตรงกับตารางคือไปนับจากคนละแหล่ง
 */
export function ct_grid_chip_block(scope: string, rows: Row[], head: string, label: string): string {
  const t = ct_grid_totals(rows, 'prang');
  const c = ct_grid_cols('prang');
  /* สีประจำช่อง ใช้ชุดเดียวกับเส้นใต้หัวคอลัมน์ในตาราง */
  const cc: Record<string, string> = { 'tot': '#4fb3a3', 'recv': '#3fbf74', 'wait': '#6f9bd8',
                                       'nosend': '#e08b2d', 'copen': '#e05a5a' };
  let o = '<div class="sc sc-' + scope + '">'
        + '<p class="flowhd">' + h(head) + ' <em>' + h(label) + '</em>'
        + ct_ib(scope === 'c' ? 'cum' : 'mon') + '</p><div class="chips">';
  for (const [k, col] of Object.entries(cc)) {
    if (t[k] === undefined || t[k] === null) continue;
    o += '<div class="chip2" style="--cc:' + col + '">'
       + '<div class="t">' + h(c[k][0]) + '</div>'
       + '<div class="v">' + ct_million(t[k]['a']) + '<small>ล้านบาท</small></div>'
       + '<div class="c">' + number_format(t[k]['c']) + ' visit/AN</div>'
       + '</div>';
  }
  return o + '</div></div>';
}

export function ct_chip_block(scope: string, sum: Row, st: State[], head: string, label: string, plab: string, fund = ''): string {
  type Chip = [string, string, string, string, number | null, string, string, string?];
  const chips: Chip[] = [
    ['ยอดผู้รับบริการรวม', number_format(sum['cases_total']), ct_unit(fund), '#0e6157', null,          'chip_total',
     ct_chip_sub('total')],
    ['ยอดส่งเบิก',         ct_million(sum['amount_sent']),    'ล้านบาท', '#0d9488', sum['cases_sent'], 'chip_sent',
     ct_chip_sub('sent')],
  ];
  for (const k of ct_state_order()) {
    const x  = ct_stx(st, k);
    const nm = (k === 'notyet' && plab !== '') ? plab : x[1];
    chips.push([nm, ct_million(x[3]), 'ล้านบาท', ct_chip_color(k), x[4], ct_chip_ib(k),
                ct_chip_sub(k, nm), ct_chip_split(k, sum)]);
  }
  let o = '<div class="sc sc-' + scope + '">'
        + '<p class="flowhd">' + h(head) + ' <em>' + h(label) + '</em>'
        + ct_ib(scope === 'c' ? 'cum' : 'mon') + '</p><div class="chips">';
  for (const c of chips) {
    o += '<div class="chip2" style="--cc:' + c[3] + '">'
       + '<div class="t">' + h(c[0]) + ct_ib(c[5], fund) + '</div>'
       + '<div class="v">' + h(c[1]) + '<small>' + h(c[2]) + '</small></div>'
       + '<div class="c">' + (c[4] === null ? '&nbsp;' : number_format(c[4]) + ' ' + h(ct_unit(fund))) + '</div>'
       + (c[7] ?? '')
       + ((c[6] ?? '') === '' ? '' : '<div class="s">' + h(c[6]) + '</div>')
       + '</div>';
  }
  o += '</div>';
  const npC = toFloat(sum['cases_nopay'] ?? 0);
  if (npC > 0) {
    o += '<p class="npnote">ไม่รวมเคสที่ไม่ต้องเบิก <b>' + number_format(npC) + '</b> ' + h(ct_unit(fund)) + ' ('
       + ct_million(toFloat(sum['amount_nopay'] ?? 0)) + ' ล้านบาท) &mdash; ไม่มีค่าใช้จ่าย / '
       + 'คนไข้จ่ายเอง / ปิดเคสแล้ว'
       + ct_ib('nopay') + '</p>';
  }
  return o + '</div>';
}

/**
 * วงโดนัท + ตารางสี - วาดด้วย conic-gradient ล้วน ไม่พึ่ง library (โรงพยาบาลไม่มีเน็ต)
 * ***คืนสองก้อนแยกกัน*** หัวข้อ h3 กับตัววงกลมอยู่คนละชั้นใน layout (h3 อยู่นอก .bd)
 * @return array [หัวข้อ, ตัววงกลม]
 */
/**
 * ***โดนัทที่ตรงกับตารางข้างบน*** (mazza 4 พ.ย. 2569 "ปรับทั้งสองให้ตรงกับตาราง")
 * 4 ส่วน = 4 ช่องหลังของตาราง รวมกันได้ "จำนวน (ผลรวม)" พอดี
 * ของเดิม (ct_donut_block) ใช้ 5 สถานะคนละชุด รวมได้ 138.06 ขณะที่ตารางรวม 193.53
 * ยังเก็บของเดิมไว้ เพราะสไลด์กองย่อยใช้อยู่
 */
export function ct_grid_donut_block(scope: string, rows: Row[], who: string, label: string): [string, string] {
  const t: Record<string, { a: number; c: number }> = ct_grid_totals(rows, 'prang');
  const c: Record<string, string[]> = ct_grid_cols('prang');

  /**
   * ***แยกก้อน "ยังไม่ได้รับเงิน" เป็นมี REP กับไม่มี REP*** (mazza 4 พ.ย. 2569)
   * ไม่มี REP = ยอดเหมาจ่ายรายหัว ได้งบล่วงหน้าไปแล้ว ไม่มีเอกสารตอบกลับรายเคส
   *             จึง "ไม่ได้แน่นอน" ไม่ใช่เงินที่รออยู่
   * คิดจาก amount_norep ของแถวฝั่งผู้ป่วยนอก = ก้อนเดียวกับบรรทัด "เหมาจ่าย" ในตาราง
   */
  let capA = 0.0; let capC = 0.0;
  for (const r of rows) {
    if (r['fund'] === undefined || r['fund'] === null
        || String(r['fund']['section']).replace(/[a-z]/g, (x) => x.toUpperCase()) !== 'OPD') continue;
    capA += ct_grid_round(toFloat(r['amount_norep'] ?? 0));
    capC += toFloat(r['cases_norep'] ?? 0);
  }
  t['wait_rep']   = { 'a': toFloat(t['wait']?.['a'] ?? 0) - capA,
                      'c': toFloat(t['wait']?.['c'] ?? 0) - capC };
  t['wait_norep'] = { 'a': capA, 'c': capC };
  c['wait_rep']   = ['ยังไม่ได้รับเงิน (ได้รับ REP)'];
  c['wait_norep'] = ['ยังไม่ได้รับเงิน (ไม่มี REP)'];

  const cc: Record<string, string> = { 'recv': '#3fbf74', 'wait_rep': '#6f9bd8', 'wait_norep': '#9b87d4',
                                       'nosend': '#e08b2d', 'copen': '#e05a5a' };

  let tot = 0.0;
  for (const k of Object.keys(cc)) tot += toFloat(t[k]?.['a'] ?? 0);
  const recvPct = tot > 0 ? round(toFloat(t['recv']?.['a'] ?? 0) * 100 / tot, 1) : 0;

  const seg: string[] = []; let acc = 0.0;
  for (const [k, col] of Object.entries(cc)) {
    const pc = tot > 0 ? toFloat(t[k]?.['a'] ?? 0) * 100 / tot : 0;
    seg.push(col + ' ' + fs(round(acc, 3)) + '% ' + fs(round(acc + pc, 3)) + '%');
    acc += pc;
  }

  const head = '<h3 class="sc sc-' + scope + '">สัดส่วนสถานะเคลม <em>ตามยอดเงิน &middot; '
             + h(who) + ' &middot; ' + h(label) + ' &middot; รวม ' + ct_million(tot)
             + ' ล้านบาท</em>' + ct_ib('donut') + '</h3>';

  let body = '<div class="dnleft sc sc-' + scope + '">'
           + '<div class="donut" style="background:conic-gradient(' + seg.join(',') + ')">'
           + '<div class="dhole"><b>' + fs(recvPct) + '%</b><span>ได้รับเงิน</span></div></div>'
           + '<table class="legend">';
  for (const [k, col] of Object.entries(cc)) {
    const amt = toFloat(t[k]?.['a'] ?? 0);
    const pc  = tot > 0 ? round(amt * 100 / tot, 1) : 0;
    body += '<tr><td class="sw"><i style="background:' + col + '"></i>' + h(c[k][0]) + '</td>'
          + '<td class="am" style="color:' + col + '">' + ct_million(amt) + ' <small>ล้าน</small></td>'
          + '<td class="pc">' + fs(pc) + '%</td>'
          + '<td class="cn">' + number_format(toFloat(t[k]?.['c'] ?? 0)) + ' visit/AN</td></tr>';
  }
  return [head, body + '</table></div>'];
}

export function ct_donut_block(scope: string, st: State[], who: string, label: string, plab = '', fund = ''): [string, string] {
  /* เรียงตามลำดับเดียวกับแถวชิป ไม่งั้นคนอ่านต้องไล่หาว่าสีไหนคือช่องไหน */
  const show: State[] = [];
  for (const k of ct_state_order()) {
    const x: State = [...ct_stx(st, k)];   /* PORT: PHP คัดลอก array ก่อนแก้ป้าย */
    if (k === 'notyet' && plab !== '') x[1] = plab;   /* ตารางสีต้องใช้ป้ายเดียวกับชิป */
    show.push(x);
  }
  st = show;

  /* ***ฐานต้องนับเฉพาะช่องที่วาดจริง*** ถ้าเอายอดรวมทุกช่องมาหาร วงกลมจะไม่ปิด
     และเปอร์เซ็นต์รวมกันไม่ถึง 100 (ตั้งแต่ตัด gap / notyet ออกจากจอ) */
  let tot = 0.0;
  for (const x of st) tot += x[3];
  const recvPct = tot > 0 ? round(ct_stx(st, 'recv')[3] * 100 / tot, 1) : 0;

  const seg: string[] = []; let acc = 0.0;
  for (const x of st) {
    const pc = tot > 0 ? x[3] * 100 / tot : 0;
    seg.push(x[2] + ' ' + fs(round(acc, 3)) + '% ' + fs(round(acc + pc, 3)) + '%');
    acc += pc;
  }

  const head = '<h3 class="sc sc-' + scope + '">สัดส่วนสถานะเคลม <em>ตามยอดเงิน &middot; '
             + h(who) + ' &middot; ' + h(label) + ' &middot; รวม ' + ct_million(tot)
             + ' ล้านบาท</em>' + ct_ib('donut') + '</h3>';

  let body = '<div class="dnleft sc sc-' + scope + '">'
           + '<div class="donut" style="background:conic-gradient(' + seg.join(',') + ')">'
           + '<div class="dhole"><b>' + fs(recvPct) + '%</b><span>ได้รับเงิน</span></div></div>'
           + '<table class="legend">';
  for (const x of st) {
    const pc = tot > 0 ? round(x[3] * 100 / tot, 1) : 0;
    body += '<tr><td class="sw"><i style="background:' + x[2] + '"></i>' + h(x[1]) + '</td>'
          + '<td class="am" style="color:' + x[2] + '">' + ct_million(x[3]) + ' <small>ล้าน</small></td>'
          + '<td class="pc">' + fs(pc) + '%</td>'
          + '<td class="cn">' + (x[4] === null ? '' : number_format(x[4]) + ' ' + h(ct_unit(fund))) + '</td></tr>';
  }
  return [head, body + '</table></div>'];
}

/** กล่อง "ติด C และการแก้ไข" ของชุดตัวเลขหนึ่งชุด */
export function ct_c_block(scope: string, row: Row, label: string, fund = ''): string {
  const u = ct_unit(fund);
  const all  = toFloat(row['cases_c']);
  const open = toFloat(row['cases_c_open'] ?? 0);
  const fix  = Math.max(0, all - open);
  const pct  = all > 0 ? round(fix * 100 / all) : null;

  /* ***คำบอกช่วงต้องตามสวิตช์*** ชุดสะสมใช้ "สะสม" ไม่ใช่ "ของเดือน" */
  const per = scope === 'c' ? 'สะสม' : 'ในเดือน';
  const pe2 = scope === 'c' ? 'สะสม' : 'ของเดือน';
  /* เงินของกล่องกลาง = ติด C ทั้งหมด ลบ ที่ยังค้าง ทั้งสามกล่องจึงบวกกลับได้ */
  /* ***ปัดก่อนลบ*** ไม่งั้นกล่องกลางจะเพี้ยน 0.01 จากกล่องซ้าย-ขวาที่ปัดแล้ว */
  const fixA = Math.max(0, ct_grid_round(toFloat(row['amount_c']))
                         - ct_grid_round(toFloat(row['amount_c_open'] ?? 0)));

  return '<div class="sc sc-' + scope + '">'
       + '<p class="flowhd">ติด C และการแก้ไข <em>' + h(label) + '</em>' + ct_ib('cblock') + '</p>'
       + '<div class="cbox">'
       + '<div class="cb" style="--cc:#8a5c00"><div class="v">' + number_format(all)
       + '<small>' + h(u) + '</small></div><div class="k">ปริมาณการติด C ' + h(per) + '</div><div class="s">'
       + ct_million(toFloat(row['amount_c'])) + ' ล้านบาท</div></div>'
       + '<div class="cb" style="--cc:#0d9488"><div class="v">' + number_format(fix)
       + '<small>' + h(u) + '</small></div><div class="k">ปริมาณการแก้ผ่านแล้ว' + h(pe2) + '</div><div class="s">'
       + ct_million(fixA) + ' ล้านบาท'
       + (pct === null ? '' : ' &middot; ' + fs(pct) + '% ของที่ติด C') + '</div></div>'
       + '<div class="cb" style="--cc:' + (open > 0 ? '#e34948' : '#86918e') + '"><div class="v">'
       + number_format(open) + '<small>' + h(u) + '</small></div>'
       + '<div class="k">ปริมาณการติด C กำลังแก้หรือรอแก้' + h(pe2) + '</div><div class="s">'
       + (open > 0 ? ct_million(toFloat(row['amount_c_open'] ?? 0)) + ' ล้านบาท' : 'เคลียร์หมดแล้ว')
       + '</div></div></div></div>';
}
