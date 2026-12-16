claim_track (TypeScript / Node) - วิธีติดตั้งบนเซิร์ฟเวอร์ Windows
=================================================================

ตัวนี้ใช้แทน XAMPP/Apache + PHP ได้ทั้งชุด ใช้ไฟล์ข้อมูลชุดเดิมทั้งหมด:
  data\claim_track.sqlite   ฐานเดิม ไม่ต้องย้าย/แปลง
  ..\secure\config.enc       ค่าเชื่อมต่อ HOSxP ที่เข้ารหัสไว้ อ่านได้ทั้ง PHP และ Node
  assets\                    CSS / ฟอนต์ / JS ชุดเดิม
ระหว่างเปลี่ยนผ่าน เปิด PHP กับ Node คู่กันได้ (คนละพอร์ต) ตัวเลขออกมาเท่ากัน

โครงโฟลเดอร์ (ตัวอย่าง XAMPP เดิม)
  C:\xampp\htdocs\secure\              <- ของลับ (อยู่นอกแอป)
  C:\xampp\htdocs\claim_track\         <- แอป (data\, assets\, ไฟล์ .php เดิม)
  C:\xampp\htdocs\claim_track\ts\      <- โค้ด Node ตัวนี้


1. ติดตั้ง Node.js 22 LTS (64-bit)
   https://nodejs.org  -> ไฟล์ .msi  ติดตั้งค่าตั้งต้น
   เช็ค:  node -v   ต้องได้ v22.x

2. วางโค้ดและติดตั้งไลบรารี (ทำบนเครื่องเซิร์ฟเวอร์ ใน PowerShell)
     cd C:\xampp\htdocs\claim_track\ts
     npm ci
     npm run build
   ได้โฟลเดอร์ dist\  (ถ้าเครื่องเซิร์ฟเวอร์ออกเน็ตไม่ได้: ทำสองคำสั่งนี้บนเครื่อง Windows 64-bit
   เครื่องอื่นที่ใช้ Node 22 เหมือนกัน แล้วคัดลอกทั้งโฟลเดอร์ ts\ รวม node_modules\ ไปวาง)

3. ลองเปิดด้วยมือก่อน
     node dist\web\server.js
   ขึ้น "claim_track ฟังที่ http://0.0.0.0:8090/" แล้วเปิด http://<ip เครื่อง>:8090/
   ล็อกอินด้วยบัญชีเดิมได้เลย (บัญชี HOSxP หรือบัญชีของแอป)
   เปลี่ยนพอร์ต:  $env:PORT=8080; node dist\web\server.js

4. ตั้งเป็น Windows service (เปิดเครื่องแล้วทำงานเอง) ด้วย NSSM
   ดาวน์โหลด https://nssm.cc  แตก nssm.exe (win64) ไว้ที่ C:\nssm\
   PowerShell แบบ Run as Administrator:
     C:\nssm\nssm.exe install claim_track "C:\Program Files\nodejs\node.exe" "C:\xampp\htdocs\claim_track\ts\dist\web\server.js"
     C:\nssm\nssm.exe set claim_track AppDirectory "C:\xampp\htdocs\claim_track\ts"
     C:\nssm\nssm.exe set claim_track AppEnvironmentExtra PORT=8090
     C:\nssm\nssm.exe set claim_track AppStdout "C:\xampp\htdocs\claim_track\ts\server.log"
     C:\nssm\nssm.exe set claim_track AppStderr "C:\xampp\htdocs\claim_track\ts\server.log"
     C:\nssm\nssm.exe start claim_track
   *** บัญชีที่รัน service ต้องเขียนโฟลเดอร์ data\ และ ..\secure\ ได้ ***

5. ดึงข้อมูลอัตโนมัติ (Task Scheduler) - แทน cron_sync.php ตัวเดิม
   ลบ task เดิมที่เรียก php.exe ก่อน (ไม่งั้นดึงซ้ำสองตัว - มีล็อกกันชนอยู่แต่เปลืองฐาน HOSxP)
     schtasks /Delete /TN "claim_track sync" /F
     schtasks /Create /TN "claim_track sync" /SC MINUTE /MO 30 ^
       /TR "\"C:\Program Files\nodejs\node.exe\" C:\xampp\htdocs\claim_track\ts\dist\cron_sync.js" ^
       /RU SYSTEM /F
   อาร์กิวเมนต์เหมือนตัว PHP ทุกตัว (stale / all / 2569-09 ...)

6. ปิด Apache เมื่อมั่นใจแล้ว (XAMPP Control Panel -> Stop Apache, เอาติ๊ก Service ออก)
   ถ้าจะให้ Node ใช้พอร์ต 80 แทน Apache: nssm set claim_track AppEnvironmentExtra PORT=80


เรื่องที่ต่างจากตัว PHP (ตั้งใจ)
--------------------------------
- เวลา: ใช้เขตเวลาของ Windows (ตั้ง Asia/Bangkok ที่เครื่อง) ไม่อ่าน date.timezone ใน php.ini
  ตรงกับนาฬิกาที่ SQLite ใช้บันทึก (localtime) จึงไม่มีปัญหาเวลาเหลื่อมแบบที่ cron_sync.php เตือนไว้
- session เก็บในหน่วยความจำ: รีสตาร์ท service = ทุกคนต้องล็อกอินใหม่
- rep.php เปิดได้แล้ว (router.php เดิมลืมใส่ไว้ในรายการ ทำให้ปุ่ม "ผลตอบกลับ REP" ขึ้น 404 ตอนรัน php -S)
- ข้อความ error ตอนต่อ HOSxP ไม่ได้ เขียนต่างจาก PHP (เช่น "connect ECONNREFUSED ...")
  ยังไม่ได้ตั้งค่า HOSxP จะขึ้น "ยังไม่ได้ตั้งค่าการเชื่อมต่อ HOSxP (host ว่าง)"

ถ้ามีปัญหา
----------
- ดู ts\server.log
- เปิด PHP ตัวเดิมกลับมาได้ทันที (ไฟล์ .php ยังอยู่ ฐานข้อมูลก้อนเดียวกัน)
