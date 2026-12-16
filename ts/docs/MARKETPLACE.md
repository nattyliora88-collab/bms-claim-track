# claim_track บน HOSxP Marketplace — สถานะงาน

อัปเดต 16 ธ.ค. 2569 · branch `marketplace` (ต่อจาก `ts-port`)

## เป้าหมาย

ให้โรงพยาบาลอื่นเปิดใช้ claim_track จาก HOSxP Marketplace ได้ โดยไม่ต้องติดตั้ง server เอง

- Marketplace รับเฉพาะไฟล์ static (ต้องมี `index.html`) ถ้ามี backend เป็น Node หรือ PHP จะถูกบังคับเป็นแบบ Dedicated
- จึงใช้แบบเดียวกับ BMS Claim Fusion (Gitea `bms-99999-5570xxxxx9961/star_claim` · ดู `docs/MIGRATION.md`, `docs/BMS-REST-WRITE.md` ใน repo นั้น):
  - โค้ด server (Hono) รันใน Web Worker ของเบราว์เซอร์
  - SQLite ใช้ sqlite-wasm เก็บใน OPFS
  - อ่าน HOSxP ผ่าน `{bms_url}/api/sql`
  - เขียนลงตาราง `makt_ct_*` ในฐาน HOSxP ผ่าน `/api/rest` ด้วย `hxp_` token ที่ HOSxP ส่งมาใน URL ตอนเปิดแอป
- ตัดสินใจแล้ว: ข้อมูลของแอปเก็บใน**ฐาน HOSxP ของแต่ละ รพ.** (ไม่ใช่ฐานกลางบน cloud) เพื่อให้ข้อมูลผู้ป่วยไม่ออกนอก รพ.

## แผน

| เฟส | งาน | สถานะ |
|---|---|---|
| A | ต่อ HOSxP ผ่าน `/api/sql` (`src/lib/bms.ts`) | เสร็จ · ทดสอบกับหาดใหญ่แล้ว |
| A2 | ทำให้เร็วขึ้น (กรองชุดคีย์ตามช่วงวัน) | แก้แล้ว **รอเทียบผล** |
| B | เข้าระบบด้วย `?bms-session-id=` (SSO) แทนรหัสผ่าน | ยังไม่ทำ |
| C | ตาราง `makt_ct_*` + สคริปต์ DDL (PostgreSQL / MySQL) + ขอสิทธิ์จาก BMS | ยังไม่ทำ |
| D | รันใน Web Worker + build เป็น static `dist/` | ยังไม่ทำ |
| E | deploy ขึ้น Marketplace + ลงทะเบียนตารางกับ BMS | ยังไม่ทำ |

## สิ่งที่รู้จากการทดสอบกับฐานหาดใหญ่ (10682 · PostgreSQL 15 · `hdy_hosxe`)

- `/api/sql` รันได้แค่ SELECT / WITH · `SET statement_timeout` ใช้ไม่ได้
- ตาราง `opdconfig` ถูกบล็อก → ใช้ `hospital_code` จาก session แทน
- ไม่รองรับ placeholder `?` · `:ชื่อ` ต้องยืนเดี่ยว (`:a::text` ถูกปฏิเสธ) → `bms_inline()` ใส่ค่าเป็น literal แบบ PDO::quote
- ตัวเลขคืนเป็น number · timestamp คืนเป็น `YYYY-MM-DDTHH:MM:SS` → แปลง T เป็นช่องว่าง
- คำตอบใหญ่เกิน (~5 หมื่น ถึง 1 แสนแถว) → tunnel ตอบ 404 หน้า HTML → `bms_query_paged()` แบ่งตามช่วงค่าคอลัมน์แรก **โดยคงลำดับแถวเดิม** (ห้าม ORDER BY ทุกคอลัมน์ + OFFSET เพราะลำดับสิทธิใน `hx_collect` จะพัง)
- ระบบป้องกันข้อมูลของ BMS (SENSITIVE_BLOCKED) บล็อกการเรียง / กรองด้วยคอลัมน์ส่วนบุคคล เช่น `ipt_pttype.pttypeno` (เลขบัตร)
  **ห้ามแก้ SQL เพื่อเลี่ยงการป้องกัน** · กรณี `pttypeno` แก้เป็น `pttype_number` (ลำดับสิทธิ) เพราะของเดิมเป็นบั๊กอยู่แล้ว (แก้ทั้ง PHP และ TS)
- ชื่อ / เลขบัตร / เบอร์โทร ถูกปิดบางส่วนมาจาก server เป็นเรื่องปกติ
- ในฐานหาดใหญ่มีตาราง `makt_cc_*` ของ Claim Fusion อยู่แล้ว → การสร้างตารางของ add-on ในฐาน HOSxP ใช้ได้จริง

## ความเร็ว (ct_compute ผ่าน BMS API)

- ก่อนแก้: 1 วัน (15 ธ.ค.) ~220–300 วิ · 119 คำสั่ง · เดือน พ.ย. ไม่จบใน 50 นาที
- ต้นเหตุ: ชุดคีย์ "ทั้งตาราง" ที่ลากมาทุกรอบ (`fdh_claim_status` 332,807 vn · `ovst_fund_batch_item_ma` ~3.2 แสน · `ovst_fee_schedule` ~1 แสน · `uc_claim_op_ma` 73,600 ฯลฯ)
- แก้ (`17acb03`): `hx_scope_sql()` กรองให้เหลือเฉพาะคีย์ของช่วงวัน (vn ของ ovst · an และ vn ของ ipt ทั้ง regdate / dchdate)

## ทำต่อจากตรงนี้

1. **เทียบผลก่อน / หลังแก้ A2** ต้องเท่ากันทุกค่า:
   - ผลอ้างอิงใช้โค้ด `d302868` + `bms.ts` รุ่นใหม่ (แบ่งช่วงแบบคงลำดับ)
   - เทียบวันที่ 15 ธ.ค. 69 และเดือน พ.ย. 69
   - วิธีรัน: `tools/bms-check.mts` แล้วเทียบด้วย `tools/bms-cmp.py`
   - ต้องใช้ bms-session-id ใหม่ (session อายุ 10 ชม.)
2. ถ้าผลตรงกัน → ทำเฟส B (SSO) หรือ C (ตาราง `makt_ct_*`) ตามที่ผู้ใช้เลือก
3. ยังไม่ได้เทียบตัวเลขกับหน้าจอ PHP ที่หาดใหญ่ใช้จริง: ผลวันที่ 15 ธ.ค. จาก BMS API เช่น `uc_ipd` 151 ราย 5,191,321.64 บาท · `lgo_opd` 23 ราย 51,544.50 บาท

## ความปลอดภัย

- bms-session-id และไฟล์ `sess.json` ใช้แทนการล็อกอิน HOSxP ได้ **ห้าม commit / แปะในที่สาธารณะ**
- repo บน GitHub เป็น public
