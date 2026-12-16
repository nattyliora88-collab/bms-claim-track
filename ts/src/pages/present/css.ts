/**
 * present/css.ts - บล็อก <style> ของ present.php (บรรทัด 1518-1839) คัดลอกตรงจากต้นฉบับด้วยสคริปต์
 * ห้ามแก้ด้วยมือ - แก้ที่ present.php แล้วสร้างใหม่ (ต้องตรงกับ PHP ทุกไบต์)
 */
export const PRESENT_CSS = `<style>
/* ===== สไลด์นำเสนอ - วาดด้วย CSS ล้วน โรงพยาบาลไม่มีเน็ต ห้ามเรียก CDN =====
   กติกาของหน้านี้: หนึ่งสไลด์ = เลขใหญ่ 1 + เลขประกอบ 3 + แท่ง 1 ชุด เท่านั้น */
/* เต็มความกว้างจอ - เอาขึ้นโปรเจกเตอร์/จอใหญ่ให้อ่านจากไกลได้ (mazza 1 พ.ย. 2569) */
.pz { max-width: none; margin: 0 auto; padding: 0 28px 44px; }

/* ---------- แถบคุมสไลด์ ---------- */
.ctrl { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 16px 0 12px; }
.ctrl button.nb { border: 1px solid var(--line); background: #fff; color: var(--ink-2); cursor: pointer;
    border-radius: 10px; width: 38px; height: 38px; font-size: 17px; line-height: 1; }
.ctrl button.nb:hover:not(:disabled) { background: var(--teal-soft); border-color: var(--teal-250); }
.ctrl button.nb:disabled { opacity: .35; cursor: default; }
.ctrl .pos { font-size: 13.5px; color: var(--ink-3); font-variant-numeric: tabular-nums; min-width: 86px; }
.ctrl .sp { flex: 1; }
.ctrl .lb { font-size: 13px; color: var(--ink-3); }
.ctrl a.mo { text-decoration: none; border: 1px solid var(--line); background: #fff; color: var(--ink-2);
    border-radius: 999px; padding: 6px 14px; font-size: 13px; font-weight: 600; }
.ctrl a.mo.on { background: var(--teal-900); border-color: var(--teal-900); color: #fff; }
.dots { display: flex; gap: 5px; flex-wrap: wrap; margin: 0 0 16px; }
.dots button { border: 1px solid var(--line); background: #fff; color: var(--ink-3); cursor: pointer;
    border-radius: 8px; padding: 5px 11px; font-size: 12.5px; font-weight: 600; }
.dots button.on { background: var(--teal-900); border-color: var(--teal-900); color: #fff; }

.slide { display: none; }
.slide.on { display: block; }

/* ---------- แถบหัว: ชื่อ + เลขใหญ่ตัวเดียวที่ต้องจำ ---------- */
/* ***ไล่สีต้องเข้มพอทั้งแถบ*** ตัวหนังสือบนนี้เป็นสีขาวหมด
   1 พ.ย. 2569 รอบแรกไล่ไปจบที่มิ้นต์อ่อน #4fc9ba เลขใหญ่ชิดขวาพอดี
   ขาวบนมิ้นต์ได้คอนทราสต์ 1.9:1 มองจากหลังห้องแทบไม่เห็น
   ช่วงนี้ขาวบนสีเข้มสุด-อ่อนสุด = 10.8:1 ถึง 4.9:1 ผ่านหมด */
.hero { position: relative; overflow: hidden; border-radius: 22px; margin: 0 0 20px;
    background: linear-gradient(104deg, #0a3c39 0%, #0d5f56 52%, #11776b 100%);
    color: #fff; padding: 34px 38px 36px; box-shadow: 0 18px 44px -24px rgba(10,60,57,.65); }
.hero::before { content: ""; position: absolute; inset: 0;
    background: radial-gradient(620px 230px at 88% 16%, rgba(255,255,255,.2), transparent 62%),
                radial-gradient(420px 320px at 72% 114%, rgba(255,255,255,.13), transparent 60%); }
.hero > * { position: relative; }
.hero-top { display: flex; align-items: center; justify-content: space-between; gap: 28px; flex-wrap: wrap; }
.hero .eyebrow { font-size: 14px; font-weight: 600; color: rgba(255,255,255,.82); margin: 0 0 7px;
    letter-spacing: .3px; }
.hero h2 { margin: 0; font-size: 40px; letter-spacing: -1.1px; font-weight: 800; line-height: 1.15; }
/* เลขใหญ่: ตัวเดียวต่อสไลด์ ใหญ่พอให้อ่านจากหลังห้อง */
.pv-head { text-align: right; flex: none; }
.pv-head .n { font-size: 76px; font-weight: 800; letter-spacing: -3.4px; line-height: .95;
    font-variant-numeric: tabular-nums; display: block; }
.pv-head .n small { font-size: 29px; font-weight: 700; letter-spacing: -1px; margin-left: 5px; }
.pv-head .n.na { font-size: 38px; letter-spacing: -1px; color: rgba(255,255,255,.88); }
.pv-head .cap { font-size: 14px; color: rgba(255,255,255,.9); margin-top: 9px; line-height: 1.55; }

/* ---------- เลขประกอบ 3 ตัว ---------- */
.facts { display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin: 0 0 20px; }
/* แถบเส้นทางเงิน 5 ขั้น - เล็กกว่าการ์ดหลัก ตั้งใจให้กวาดตาผ่านทีเดียวจบ */
/* ชิป KPI แถวบน - เล็ก กวาดตาผ่านทีเดียว */
.chips { display: grid; grid-template-columns: repeat(7, 1fr); gap: 8px; margin: 0 0 18px; }
/* ***flex column + margin-top:auto ที่บรรทัดล่าง*** จอแคบกว่า 1600 ชื่อกล่องยาว
   ("ตอบกลับ REP ไม่ผ่าน" / "ส่วนต่างตามเกณฑ์กองทุน") จะตกลงมา 2 บรรทัด
   ถ้าไม่ดันบรรทัดภาษาคนลงไปชิดล่าง มันจะลอยสูงต่ำไม่เท่ากันทั้งแถว อ่านแล้วรก */
.chip2 { background: #fff; border: 1px solid var(--line); border-radius: 12px; padding: 12px 14px 11px;
         box-shadow: var(--sh); border-top: 3px solid var(--cc);
         display: flex; flex-direction: column; }
.chip2 .t { font-size: 12.5px; color: var(--ink-2); }
.chip2 .v { font-size: 23px; font-weight: 800; letter-spacing: -1px; margin-top: 3px;
            font-variant-numeric: tabular-nums; color: var(--cc); }
.chip2 .v small { font-size: 11.5px; font-weight: 600; color: var(--ink-3); margin-left: 4px; letter-spacing: 0; }
.npnote { font-size: 12.5px; color: var(--ink-3); margin: -8px 0 16px; }
/* แถบเตือนข้อมูลชุดเก่า - สีส้มอ่อน ไม่ใช่สีแดง เพราะไม่ใช่ error แค่ยังไม่ได้ดึง */
.stalebar { background: #fff6e5; border: 1px solid #f0c987; border-radius: 10px;
            padding: 10px 14px; margin: 0 0 14px; font-size: 13px; color: #7a4d00; }
.stalebar b { color: #5c3a00; }
.npnote b { color: var(--ink-2); font-variant-numeric: tabular-nums; }
.chip2 .c { font-size: 11.5px; color: var(--ink-3); margin-top: 2px; font-variant-numeric: tabular-nums; }
/* บรรทัดแยกย่อยในกล่อง - เล็กกว่าตัวเลขหลัก แต่เข้มกว่าบรรทัดภาษาคน
   เพราะเป็นตัวเลขที่เขาจะอ่านจริง ไม่ใช่คำอธิบาย */
.chip2 .x { font-size: 10.5px; line-height: 1.5; color: var(--ink-3); margin-top: 4px; }
.chip2 .x b { color: var(--ink-2); font-weight: 700; font-variant-numeric: tabular-nums; }
/* บรรทัดภาษาคน - ***ต้องอ่านออกแต่ต้องไม่แย่งสายตาจากตัวเลข*** จึงเล็กและจาง
   เส้นคั่นบาง ๆ ด้านบนบอกว่าเป็นคนละชั้นกับตัวเลข ไม่ใช่หน่วยของตัวเลข */
.chip2 .s { font-size: 11px; line-height: 1.35; color: var(--ink-3); margin-top: auto;
            padding-top: 6px; border-top: 1px dashed var(--line); }
/* วงโดนัท + ตารางคำอธิบาย */
/* ซ้าย = โดนัท + ตาราง / ขวา = กราฟแท่ง ให้เห็นจบในหน้าจอเดียว (mazza 1 พ.ย. 2569)
   จอแคบค่อยตกลงมาเรียงบนล่าง */
.dnwrap { display: grid; grid-template-columns: minmax(430px, 0.9fr) minmax(430px, 1.1fr);
          gap: 30px; align-items: start; }
.dnleft { display: flex; gap: 24px; align-items: center; flex-wrap: wrap; }
.dnright .chartt, .dnright h3 { margin-top: 0; }
.dnright h3 { padding: 0 0 10px; font-size: 13.5px; font-weight: 700; color: var(--ink-2);
              border-bottom: 1px solid var(--line-soft); display: flex;
              justify-content: space-between; gap: 10px; flex-wrap: wrap; margin: 0 0 8px; }
.dnright h3 em { font-style: normal; font-size: 12px; color: var(--ink-3); font-weight: 500; }
.donut { width: 170px; height: 170px; border-radius: 50%; flex: none; display: grid; place-items: center; }
.dhole { width: 104px; height: 104px; border-radius: 50%; background: #fff; display: grid;
         place-items: center; align-content: center; text-align: center; }
.dhole b { font-size: 25px; font-weight: 800; letter-spacing: -1px; color: var(--teal-900); }
.dhole span { font-size: 11.5px; color: var(--ink-3); }
table.legend { flex: 1; min-width: 320px; max-width: 1040px; border-collapse: collapse; font-size: 14px; }
table.legend td { padding: 9px 6px; border-bottom: 1px solid var(--line-soft); }
table.legend tr:last-child td { border-bottom: none; }
table.legend .sw { color: var(--ink); }
table.legend .sw i { display: inline-block; width: 11px; height: 11px; border-radius: 3px; margin-right: 9px; }
table.legend .am { text-align: right; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; }
table.legend .am small { font-weight: 500; font-size: 11.5px; color: var(--ink-3); }
table.legend .pc { text-align: right; font-weight: 700; width: 64px; font-variant-numeric: tabular-nums; }
table.legend .cn { text-align: right; color: var(--ink-3); font-size: 12.5px; width: 92px;
                   font-variant-numeric: tabular-nums; white-space: nowrap; }
/* แถวติด C - กล่องใหญ่ 3 ใบ เห็นชัดว่าติดเท่าไหร่ แก้ไปแล้วเท่าไหร่ ยังค้างเท่าไหร่ */
.cbox { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; margin: 0 0 18px; }
.cb { background: #fff; border: 1px solid var(--line); border-left: 5px solid var(--cc);
      border-radius: 14px; padding: 16px 18px 15px; box-shadow: var(--sh); }
.cb .v { font-size: 32px; font-weight: 800; letter-spacing: -1.3px; line-height: 1.08;
         font-variant-numeric: tabular-nums; color: var(--cc); }
.cb .v small { font-size: 14px; font-weight: 600; color: var(--ink-3); margin-left: 5px; letter-spacing: 0; }
.cb .k { font-size: 14.5px; font-weight: 600; color: var(--ink); margin-top: 4px; }
.cb .s { font-size: 12.5px; color: var(--ink-3); margin-top: 3px; }
.flowhd { margin: 0 0 8px; font-size: 14px; font-weight: 700; color: var(--ink-2); }
.flowhd em { font-style: normal; font-weight: 500; font-size: 12.5px; color: var(--ink-3); margin-left: 6px; }
.flow { display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; margin: 0 0 18px; }
.fl { background: #fff; border: 1px solid var(--line); border-radius: 13px; padding: 14px 14px 12px;
      box-shadow: var(--sh); border-top: 3px solid var(--fc, var(--teal-450)); }
.fl .v { font-size: 26px; font-weight: 800; letter-spacing: -1.1px; line-height: 1.1;
         font-variant-numeric: tabular-nums; color: var(--ink); }
.fl .v small { font-size: 12.5px; font-weight: 600; color: var(--ink-3); margin-left: 4px; letter-spacing: 0; }
.fl .v .na { font-size: 15px; font-weight: 600; color: var(--ink-3); letter-spacing: 0; }
.fl .k { font-size: 13px; color: var(--ink-2); margin-top: 4px; }
.fl.cc .v { color: #c13534; }

.fact { background: #fff; border: 1px solid var(--line); border-radius: 16px;
    padding: 20px 22px 18px; box-shadow: var(--sh); }
.fact .n { font-size: 38px; font-weight: 800; letter-spacing: -1.6px; line-height: 1.05;
    font-variant-numeric: tabular-nums; color: var(--ink); }
.fact .n small { font-size: 16px; font-weight: 600; color: var(--ink-3); margin-left: 5px; letter-spacing: 0; }
.fact .n .muted { font-size: 24px; letter-spacing: -.6px; }
.fact .lb { font-size: 14.5px; color: var(--ink-2); margin-top: 5px; }
.fact .tr { margin-top: 10px; font-size: 13px; }
.fact.alert .n { color: #c13534; }
.t.up   { color: #0d9488; font-weight: 700; }
.t.down { color: #e34948; font-weight: 700; }
.t.flat, .t.muted { color: var(--ink-3); font-weight: 600; }

/* ---------- กล่องเนื้อหาทั่วไป (ใช้กับวงโดนัท) ----------
   หน้าตาเดียวกับ .trend ให้การ์ดทั้งหน้าเสมอกัน
   ***เคยหายไปตอนรื้อหน้าใหม่รอบ v44*** markup ยังเรียก .pbox อยู่แต่ CSS ถูกลบ
   ผลคือหัวข้อกับวงโดนัทลอยบนพื้นเทา ไม่มีการ์ดขาวเหมือนกล่องอื่น */
.pbox { background: #fff; border: 1px solid var(--line); border-radius: 16px;
        box-shadow: var(--sh); margin: 0 0 18px; overflow: hidden; }
.pbox > h3 { margin: 0; padding: 15px 22px 13px; font-size: 14.5px; font-weight: 700;
             color: var(--ink-2); border-bottom: 1px solid var(--line-soft); display: flex;
             align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
.pbox > h3 em { font-style: normal; font-size: 12.5px; color: var(--ink-3); font-weight: 500; }
.pbox .bd { padding: 20px 22px 22px; }
/* ---------- ยอดชำระเงิน ----------
   ใช้ .dnleft / .donut / table.legend ชุดเดียวกับ "สัดส่วนสถานะเคลม" ข้างบน
   มีแค่ 3 คอลัมน์ (ไม่มีช่องนับ visit) จึงปล่อยให้ชื่อรายการยืดเต็มที่
   ***ยอดนี้เป็นบาทเต็ม ไม่แปลงเป็นล้าน*** เป็นยอดการเงินที่เอาไปกระทบยอดได้
   ไม่ใช่ยอดไว้ดูแนวโน้มเหมือนกล่องอื่นบนสไลด์ */
.cashbox table.legend .am { font-size: 15px; }
/* บรรทัดรวมท้ายตาราง - เส้นคาดหนาเหมือนแถวรวมของการ์ดที่ index.php
   ***ยอดรวมโชว์ที่เดียว*** ย้ายออกจากหัวการ์ดมาอยู่บรรทัดนี้แทน ไม่ให้เลขเดียวกันโผล่สองที่ */
.cashbox table.legend tr.tt td { border-top: 2px solid #c3cfcb; border-bottom: 0;
                                 padding-top: 11px; font-weight: 700; color: var(--teal-900); }
.cashbox table.legend tr.tt .am { font-size: 17px; }
/* กล่องที่ 1 - ตาราง 5 บรรทัด ตัวเลขชิดขวาทั้งสองคอลัมน์ จะได้ไล่สายตาลงล่างได้ */
/* ***ไม่ให้ตารางยืดเต็มจอ*** ป้ายอยู่ซ้ายสุด ตัวเลขอยู่ขวาสุด ห่างกันครึ่งจอแล้วกวาดตาไม่เจอ */
.sum5 { width: 100%; max-width: 680px; border-collapse: collapse; font-size: 14px; }
/* สามช่องเรียงกันในหน้าภาพรวม - ทั้งหมด / OPD / IPD
   ***ช่องซ้ายเน้นกว่าสองช่องขวา*** เพราะเป็นยอดที่ผู้บริหารถามถึงก่อน
   พอแคบกว่า 1200px ตกลงมาเรียงบนล่าง ไม่งั้นตัวเลข 14 หลักจะเบียดกันจนอ่านไม่ออก */
/* กรอบนอกโปร่ง - ความเป็นกล่องย้ายไปอยู่ที่การ์ดข้างในแทน ไม่ให้เป็นกล่องซ้อนกล่อง */
.pbox.s3box { background: transparent; border: 0; box-shadow: none; }
.pbox.s3box > h3 { padding: 0 2px 10px; border-bottom: 0; }
.pbox.s3box .bd { padding: 0; }
.s3wrap { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; align-items: start; }
.s3wrap .sum5 { max-width: none; font-size: 12.5px; }
.s3wrap .sum5 td { padding: 7px 2px; }
.s3wrap .sum5 .q { width: 78px; }
.s3wrap .sum5 .a { width: 118px; }
.s3wrap .sum5 small { display: none; }       /* หน่วยไปอยู่ที่หัวคอลัมน์แทน (PHP ใส่ให้) */
.s3wrap .sum5 i { font-size: 10px; padding: 0 5px; }
/* การ์ดแต่ละใบ - เงาเดียวกับชิปด้านล่าง หน้าตาจะได้เป็นชุดเดียวกันทั้งหน้า */
.s3col { background: #fff; border: 1px solid var(--line); border-radius: 14px;
         border-top: 3px solid var(--cc); box-shadow: var(--sh); padding: 13px 16px 15px; }
/* ช่อง "ทั้งหมด" เป็นตัวตั้ง เน้นให้เห็นก่อนอีกสองใบ */
.s3col.lead { background: #f7fbfa; }
.s3col h4 { margin: 0 0 9px; font-size: 13.5px; font-weight: 800; color: var(--cc);
            display: flex; align-items: baseline; gap: 6px; }
.s3col h4 span { font-weight: 500; color: var(--ink-3); font-size: 11.5px; }
@media (max-width: 1200px) { .s3wrap { grid-template-columns: 1fr; } }
.sum5 td { padding: 9px 2px; border-bottom: 1px solid var(--line); }
.sum5 tr:last-child td { border-bottom: 0; }
.sum5 .q, .sum5 .a { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.sum5 .q { width: 170px; color: var(--ink-2); }
.sum5 .a { width: 190px; font-weight: 700; color: var(--ink); }
.sum5 small { font-weight: 500; color: var(--ink-3); font-size: 11px; }
.sum5 i { font-style: normal; font-size: 11px; color: var(--ink-3); border: 1px solid var(--line);
          border-radius: 20px; padding: 1px 7px; margin-left: 6px; }
.sum5 .hd td { font-size: 11.5px; color: var(--ink-3); padding: 0 2px 5px; font-weight: 500; }
.sum5 .tot td { font-weight: 700; }
/* ***เงินส่วนต่างเป็นคนละก้อนกับสี่บรรทัดบน*** เว้นช่องให้เห็นชัดว่าไม่ได้บวกต่อกัน */
.sum5 .gap td { padding-top: 18px; border-top: 2px solid var(--line); }
.sum5 .sub td { font-size: 13px; color: var(--ink-2); padding-top: 6px; padding-bottom: 6px; }
.sum5 .sub td:first-child { padding-left: 20px; }
.sum5 .sub .a { font-weight: 600; }

/* ---------- แท่ง ชุดเดียว สีเดียว ---------- */
.trend { background: #fff; border: 1px solid var(--line); border-radius: 16px;
    box-shadow: var(--sh); padding: 18px 22px 20px; margin: 0 0 18px; }
.trend h3 { margin: 0 0 14px; font-size: 14.5px; font-weight: 700; color: var(--ink-2);
    display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.trend h3 em { font-style: normal; font-size: 12.5px; color: var(--ink-3); font-weight: 500; }
.pv-mrow { display: grid; grid-template-columns: 76px 1fr 128px; gap: 14px; align-items: center;
    padding: 7px 0; font-size: 15px; }
.pv-mrow.wide { grid-template-columns: 152px 1fr 112px; }
.pv-mrow .mo { color: var(--ink-2); text-align: right; font-weight: 600; }
/* ต้อง display:block ทั้งคู่ - span เป็น inline ซึ่งไม่รับ width/height
   (9 ต.ค. 2569 ลืมใส่ที่ compare.php แท่งเลยไม่ขึ้นสักอัน เห็นแต่รางเทา) */
.mtrack { display: block; height: 28px; border-radius: 7px; background: #eef3f2; overflow: hidden; }
.mfill  { display: block; height: 100%; border-radius: 7px; background: var(--teal-450); }
.pv-mrow.now .mfill { background: var(--teal-900); }
/* แถวที่กดได้ - ***ขยับ padding เข้ามาแล้วถอย margin ออก*** พื้นหลังตอน hover
   จะได้คลุมเลยขอบตัวหนังสือนิดหน่อย ไม่งั้นดูเหมือนไฮไลต์ไม่ตรงแถว */
.pv-mrow.go { cursor: pointer; border-radius: 10px; padding: 7px 10px; margin: 0 -10px;
    transition: background .12s; }
.pv-mrow.go:hover { background: #eef6f4; }
.pv-mrow.go:hover .mo { color: var(--teal-900); }
.pv-mrow.go:hover .mfill { filter: brightness(.93); }
.pv-mrow.go:focus-visible { outline: 2px solid var(--teal-900); outline-offset: 1px; background: #eef6f4; }
.mval { text-align: right; font-variant-numeric: tabular-nums; font-weight: 700; font-size: 16px; }
.mval small { color: var(--ink-3); font-weight: 500; font-size: 12px; }

/* ---------- ประโยคสรุป ---------- */
.takeaway { display: flex; gap: 14px; align-items: flex-start; background: #fbfdfc;
    border: 1px dashed var(--line); border-radius: 14px; padding: 16px 20px; font-size: 15px;
    line-height: 1.85; color: var(--ink-2); }
.takeaway .k { flex: none; background: var(--teal-900); color: #fff; border-radius: 8px;
    padding: 3px 12px; font-size: 13px; font-weight: 700; margin-top: 3px; }

.foot { font-size: 12.5px; color: var(--ink-3); margin: 16px 0 0; line-height: 1.7; }
.muted { color: var(--ink-3); }

/* ---------- ปุ่ม i "ตัวเลขนี้มาจากไหน" ----------
   ***ต้องจาง ๆ จนแทบมองไม่เห็นตอนนำเสนอ*** หน้านี้มีกติกาว่าหนึ่งสไลด์เห็นเลขน้อยที่สุด
   ปุ่มช่วยเหลือจะต้องไม่แย่งสายตาไปจากตัวเลข ชัดขึ้นเมื่อเอาเมาส์ไปวางเท่านั้น
   color: inherit -> วางบนแถบเขียว (ตัวหนังสือขาว) ก็ยังอ่านออก ไม่ต้องเขียน CSS แยก */
.ib { appearance: none; -webkit-appearance: none; box-sizing: content-box;
    width: 15px; height: 15px; padding: 0; margin-left: 7px; vertical-align: middle;
    border: 1.3px solid currentColor; border-radius: 50%; background: transparent;
    color: inherit; opacity: .34; cursor: pointer; flex: none;
    font: 700 10.5px/1 ui-sans-serif, system-ui, sans-serif; font-style: italic;
    display: inline-flex; align-items: center; justify-content: center;
    transition: opacity .13s ease, transform .13s ease; }
.ib:hover, .ib:focus-visible, .ib.on { opacity: 1; transform: scale(1.14); }
.ib:focus-visible { outline: 2px solid var(--teal-450); outline-offset: 2px; }
.hero .ib { border-width: 1.1px; opacity: .5; }

/* สลับ รายเดือน / สะสม - วาดไว้ทั้งสองชุด ซ่อนด้วย CSS จะได้สลับทันทีไม่ต้องโหลดใหม่
   ต้องมีทั้ง .sc และ .sc-m/.sc-c เพื่อให้ชนะ .dnleft ด้วยความจำเพาะ ไม่ต้องใช้ !important */
html[data-cum="0"] .sc.sc-c { display: none; }
html[data-cum="1"] .sc.sc-m { display: none; }
.ctrl .ck { display: inline-flex; align-items: center; gap: 7px; cursor: pointer;
    padding: 5px 12px; border: 1px solid #cfdedb; border-radius: 999px; background: #fff;
    font-size: 13px; color: #27403c; user-select: none; white-space: nowrap; }
.ctrl .ck:hover { border-color: #0d9488; }
.ctrl .ck input { accent-color: #0d9488; width: 15px; height: 15px; margin: 0; cursor: pointer; }
.ctrl .ck.on { background: #0d9488; border-color: #0d9488; color: #fff; }
.ctrl .ck.on input { accent-color: #fff; }

/* การ์ดคำอธิบาย - ลอยตามปุ่มที่กด ปิดด้วย Esc หรือคลิกที่ว่าง */
#srcpop { position: fixed; z-index: 90; width: min(460px, calc(100vw - 24px));
    background: #fff; border: 1px solid var(--line); border-radius: 16px;
    box-shadow: 0 26px 64px -20px rgba(10,60,57,.5), 0 2px 8px rgba(10,60,57,.08);
    padding: 17px 19px 15px; font-size: 13.5px; line-height: 1.68; color: var(--ink-2);
    max-height: calc(100vh - 28px); overflow: auto; }
#srcpop[hidden] { display: none; }
#srcpop h4 { margin: 0 0 11px; font-size: 15px; font-weight: 800; color: var(--teal-900);
    letter-spacing: -.2px; padding-right: 26px; }
#srcpop dl { margin: 0; display: grid; grid-template-columns: auto 1fr; gap: 8px 14px; align-items: start; }
#srcpop dt { color: var(--ink-3); font-size: 12.5px; font-weight: 700; padding-top: 1px;
    white-space: nowrap; text-align: right; }
#srcpop dd { margin: 0; }
#srcpop code { background: #eef4f3; color: var(--teal-900); border-radius: 5px; padding: 1px 5px;
    font-family: ui-monospace, Consolas, "Courier New", monospace; font-size: 12.3px; }
#srcpop b { color: var(--ink); }
#srcpop .sb { display: inline-block; border-radius: 999px; padding: 1.5px 10px;
    font-size: 12px; font-weight: 700; }
#srcpop .sb.live  { background: #e2f4f1; color: #0b7d5e; }
#srcpop .sb.cache { background: #fdf2e0; color: #8a5c00; }
#srcpop .warn { margin: 12px 0 0; padding-top: 11px; border-top: 1px dashed var(--line);
    font-size: 12.8px; color: #8a5c00; }
#srcpop .warn b { color: #7a4b00; }
#srcpop .cl { position: absolute; top: 11px; right: 12px; width: 24px; height: 24px; padding: 0;
    border: none; border-radius: 7px; background: transparent; color: var(--ink-3);
    font-size: 17px; line-height: 1; cursor: pointer; }
#srcpop .cl:hover { background: var(--teal-soft); color: var(--teal-900); }
@media (max-width: 820px) { #srcpop dl { grid-template-columns: 1fr; gap: 3px; }
    #srcpop dt { text-align: left; margin-top: 7px; } }

/* ---------- พิมพ์: โชว์ทุกสไลด์ หน้าละกองทุน ---------- */
@media print {
  .topbar, .ctrl, .dots, .noprint { display: none !important; }
  .pv-mrow.go { cursor: auto; padding: 7px 0; margin: 0; }
  .slide { display: block !important; break-after: page; page-break-after: always; }
  .slide:last-child { break-after: auto; page-break-after: auto; }
  .hero, .fact, .trend { -webkit-print-color-adjust: exact; print-color-adjust: exact; box-shadow: none; }
  .fact, .trend, .takeaway { break-inside: avoid; }
  body { background: #fff; }
  .pz { padding: 0; max-width: none; }
}
@media (max-width: 820px) {
  .hero { padding: 24px 22px 26px; }
  .hero h2 { font-size: 27px; }
  .pv-head { text-align: left; }
  .pv-head .n { font-size: 56px; }
  .facts { grid-template-columns: 1fr; gap: 12px; }
  .flow { grid-template-columns: repeat(2, 1fr); }
  .cbox { grid-template-columns: 1fr; }
  .chips { grid-template-columns: repeat(2, 1fr); }
  .dnwrap { grid-template-columns: 1fr; gap: 16px; }
  .fact .n { font-size: 32px; }
  .pv-mrow, .pv-mrow.wide { grid-template-columns: 64px 1fr 104px; }
}
</style>
`;
