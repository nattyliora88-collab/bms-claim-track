/**
 * login.php - เข้าสู่ระบบด้วยบัญชี HOSxP (user/รหัสเดียวกับที่ใช้เข้า HOSxP)
 * มีบัญชีของแอปเองเป็นตัวสำรอง เผื่อ HOSxP ล่ม (ดูที่ lib/auth.ts)
 */
import type { Page } from '../web/page.js';
import { str } from '../web/phpreq.js';
import { auth_establish, auth_login, auth_logout, auth_user } from '../lib/auth.js';
import { ct_asset, ct_setting } from '../lib/db.js';
import { h } from '../lib/php.js';

const page: Page = async (req, out) => {
  if (req.get['logout'] !== undefined) { auth_logout(req.session); throw out.redirect('login.php'); }

  let back = str(req.request['back'], 'index.php');
  // กันพาไปเว็บนอก - รับเฉพาะ path ในแอปนี้
  if (back === '' || back[0] !== '/' && !/^[A-Za-z0-9_.\-]+\.php/.test(back)) back = 'index.php';
  if (/^\/\//.test(back)) back = 'index.php';

  if (auth_user(req.session)) throw out.redirect(back);

  let err = '';
  if (req.method === 'POST') {
    const u = await auth_login(str(req.post['username']), str(req.post['password']));
    if (u) {
      auth_establish(u, req.session);
      throw out.redirect(back);
    }
    err = 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง';
  }
  const notice = req.get['timeout'] !== undefined ? 'ไม่ได้ใช้งานนาน ระบบออกให้อัตโนมัติ เข้าใหม่อีกครั้งครับ' : '';
  const hosp = String(ct_setting('hospital_name'));

  out.echo(`<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>เข้าสู่ระบบ &middot; ติดตามการส่งเบิกตามกองทุน</title>
<link rel="stylesheet" href="${ct_asset('assets/style.css')}">
</head>
<body class="loginbody">
<main class="loginwrap">
  <form class="logincard" method="post">
    <input type="hidden" name="back" value="${h(back)}">
    <div class="logintop">
      <div class="brand-mark">CT</div>
      <h1>ติดตามการส่งเบิกตามกองทุน</h1>
      <p>${h(hosp !== '' ? hosp : 'เข้าสู่ระบบ')}</p>
    </div>
    <div class="loginbody-in">
      ${notice ? `<p class="flash">${h(notice)}</p>` : ''}      ${err ? `<p class="err-box">${h(err)}</p>` : ''}
      <label class="loginfield">ชื่อผู้ใช้
        <input type="text" name="username" autocomplete="username" autofocus required>
        <small>ใช้บัญชีเดียวกับที่เข้า HOSxP ได้เลย</small>
      </label>

      <label class="loginfield">รหัสผ่าน
        <input type="password" name="password" autocomplete="current-password" required>
      </label>

      <button class="btn dark loginbtn" type="submit">เข้าสู่ระบบ</button>
      <p class="loginnote">ระบบนี้มีตัวเลขการเงินของโรงพยาบาล เข้าเฉพาะเจ้าหน้าที่ที่ได้รับอนุญาต</p>
    </div>
  </form>
</main>
</body>
</html>
`);
};
export default page;
