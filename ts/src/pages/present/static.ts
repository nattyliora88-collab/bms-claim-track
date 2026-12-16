/**
 * present/static.ts - ก้อน HTML/JS นิ่งของ present.php คัดลอกตรงจากต้นฉบับด้วยสคริปต์ (ห้ามแก้ด้วยมือ)
 * ต้องตรงกับ PHP ทุกไบต์ - ไม่มี backtick / ${ / backslash ในต้นฉบับช่วงนี้
 */

/** present.php บรรทัด 1894-1920: แถบเครื่องมือส่วนท้าย + สคริปต์สวิตช์ยอดสะสม + ปุ่มภาพรวม */
export const PRESENT_CTRL_TAIL = `    <span class="sp"></span>
    <label class="ck" id="lbcum" title="ค่าตั้งต้นคือเฉพาะเดือนที่เลือก ติ๊กเพื่อดูยอดสะสมตั้งแต่เริ่มใช้ระบบ">
      <input type="checkbox" id="ckcum"> แสดงยอดสะสม
    </label>
  </div>
  <script>
  /* ต้องอยู่ติดกับ checkbox เลย ไม่ใช่ท้ายหน้า - ถ้าปล่อยไปท้ายหน้า
     คนที่เคยติ๊กสะสมไว้จะเห็นเลขรายเดือนแวบหนึ่งก่อนแล้วค่อยสลับ */
  (function () {
    var box = document.getElementById('ckcum');
    if (!box) return;
    var root = document.documentElement, lab = document.getElementById('lbcum');
    function apply(on) {
      root.setAttribute('data-cum', on ? '1' : '0');
      lab.classList.toggle('on', on);
      box.checked = on;
      try { localStorage.setItem('ct_pv_cum', on ? '1' : '0'); } catch (e) {}
    }
    var saved = '0';
    try { saved = localStorage.getItem('ct_pv_cum') || '0'; } catch (e) {}
    apply(saved === '1');
    box.addEventListener('change', function () { apply(box.checked); });
  })();
  </script>

  <div class="dots noprint" id="dots">
    <button type="button" class="on" data-i="0" data-fund="_all">ภาพรวม</button>
`;

/** present.php บรรทัด 2336-2488: ปิด <template> + การ์ด #srcpop + สคริปต์ปุ่ม i และเลื่อนสไลด์ */
export const PRESENT_TAIL = `</template>

<div id="srcpop" class="noprint" hidden role="dialog" aria-label="ตัวเลขนี้มาจากไหน">
  <button type="button" class="cl" aria-label="ปิด">&times;</button>
  <div class="pb"></div>
</div>

</main>

<script>
/* ===== ปุ่ม i "ตัวเลขนี้มาจากไหน" =====
   วางการ์ดด้วย position:fixed เทียบกับปุ่ม ไม่ใช่ position:absolute ในสไลด์
   เพราะสไลด์มี overflow:hidden หลายชั้น การ์ดจะโดนตัดขอบ
   ปิดเมื่อ: กดปุ่มเดิมซ้ำ / คลิกที่ว่าง / Esc / เลื่อนจอ / ย่อขยายหน้าต่าง */
(function () {
  var tpl = document.getElementById('srcdefs');
  var pop = document.getElementById('srcpop');
  if (!tpl || !tpl.content || !pop) return;
  var defs = tpl.content;
  var body = pop.querySelector('.pb');
  var cur  = null;

  function close() {
    if (cur) cur.classList.remove('on');
    pop.hidden = true;
    cur = null;
  }
  function open(btn) {
    var k = btn.getAttribute('data-k');
    var d = defs.querySelector('[data-k="' + k + '"]');
    /* ไม่มีข้อความเฉพาะกอง -> ใช้ข้อความกลาง (คีย์ก่อนเครื่องหมาย @) */
    if (!d && k.indexOf('@') > 0) d = defs.querySelector('[data-k="' + k.split('@')[0] + '"]');
    if (!d) return;
    close();
    body.innerHTML = d.innerHTML;
    pop.hidden = false;
    btn.classList.add('on');
    cur = btn;
    /* ต้องโผล่ก่อนถึงจะวัดขนาดได้ แล้วค่อยหนีบไม่ให้ล้นขอบจอ */
    var r = btn.getBoundingClientRect();
    var w = pop.offsetWidth, hh = pop.offsetHeight;
    var left = r.left + r.width / 2 - w / 2;
    left = Math.max(12, Math.min(left, window.innerWidth - w - 12));
    var top = r.bottom + 10;
    if (top + hh > window.innerHeight - 12) top = Math.max(12, r.top - hh - 10);
    pop.style.left = Math.round(left) + 'px';
    pop.style.top  = Math.round(top) + 'px';
  }

  document.addEventListener('click', function (e) {
    var btn = e.target.closest ? e.target.closest('.ib') : null;
    if (btn) { e.preventDefault(); e.stopPropagation(); if (cur === btn) close(); else open(btn); return; }
    if (!e.target.closest || !e.target.closest('#srcpop') || e.target.closest('#srcpop .cl')) close();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
  window.addEventListener('resize', close);
  window.addEventListener('scroll', close, true);
})();
</script>

<script>
/* เลื่อนสไลด์ - ทุกสไลด์อยู่ใน DOM ตลอด ซ่อนด้วยคลาสเท่านั้น
   สั่งพิมพ์จึงได้ครบทุกหน้าโดยไม่ต้องกดไล่ทีละหน้า */
(function () {
  var slides = Array.prototype.slice.call(document.querySelectorAll('.slide'));
  var dots   = Array.prototype.slice.call(document.querySelectorAll('#dots button'));
  var months = Array.prototype.slice.call(document.querySelectorAll('.ctrl a.mo'));
  var pos    = document.getElementById('pos');
  var bPrev  = document.getElementById('bPrev');
  var bNext  = document.getElementById('bNext');
  var i = 0;
  /* ***หนึ่งกล่องมีได้หลายสไลด์*** (ผู้ป่วยนอก + ผู้ป่วยใน ของกองเดียวกัน)
     เลิกนับจากลำดับใน DOM มาเทียบ data-i แทน ไม่งั้นกดไปได้แค่ฝั่งเดียว */
  var nPages = dots.length;
  function iOf(el) { return parseInt(el.getAttribute('data-i'), 10) || 0; }
  function keyOf(c) { var p = c.lastIndexOf('_'); return p < 0 ? c : c.slice(0, p); }

  /**
   * ***จำด้วย "รหัสกองทุน" ไม่ใช่เลขหน้า*** (mazza 2 พ.ย. 2569
   * "กดอยู่กองทุนใด เมื่อไปกดเดือนอื่น ให้คงกล่องกองทุนนั้นไว้")
   *
   * เลขหน้าใช้แทนกันข้ามเดือนไม่ได้ - $slideFunds กรองกองที่ยังไม่มีข้อมูลออก
   * เดือนที่เพิ่งเริ่มจึงมีสไลด์น้อยกว่า หน้า 4 ของ ส.ค. กับของ พ.ย. คนละกองกัน
   * ถ้าเดือนใหม่ไม่มีกองนั้น ให้ตกกลับไปหน้าภาพรวม ไม่ใช่เด้งไปกองมั่ว
   */
  function fundOf(k) {
    for (var j = 0; j < slides.length; j++)
      if (iOf(slides[j]) === k) return slides[j].getAttribute('data-fund') || '_all';
    return '_all';
  }

  function show(n) {
    i = Math.max(0, Math.min(nPages - 1, n));
    slides.forEach(function (s) { s.classList.toggle('on', iOf(s) === i); });
    dots.forEach(function (d) { d.classList.toggle('on', iOf(d) === i); });
    pos.textContent = 'หน้า ' + (i + 1) + ' / ' + nPages;
    bPrev.disabled = i === 0;
    bNext.disabled = i === nPages - 1;
    /* เก็บกองทุนไว้ใน hash - กด F5 แล้วยังอยู่หน้าเดิม และส่งลิงก์ตรงเข้ากองทุนได้ */
    var fd = fundOf(i);
    if (history.replaceState) history.replaceState(null, '', '#f=' + fd);
    /* ปุ่มเดือนต้องพากองทุนปัจจุบันไปด้วย ไม่งั้นสลับเดือนแล้วเด้งกลับภาพรวม */
    months.forEach(function (a) { a.href = a.href.split('#')[0] + '#f=' + fd; });
    window.scrollTo(0, 0);
  }
  bPrev.addEventListener('click', function () { show(i - 1); });
  bNext.addEventListener('click', function () { show(i + 1); });

  /**
   * กราฟแท่ง "ยอดเงินที่ส่งเบิกรายกองทุน" ในหน้าภาพรวม - กดแล้วไปสไลด์ของกองนั้น
   * (mazza 2 พ.ย. 2569 "กดตรงกองไหน ให้ข้างบนแสดงตามกองทุนนั้นเลย")
   * หาเป้าด้วย ***รหัสกอง*** ไม่ใช่ลำดับในกราฟ เพราะกราฟเรียงตามยอดเงิน
   * ส่วนสไลด์เรียงตาม OPD ก่อน IPD - คนละลำดับกันคนละชุด
   */
  function gotoFund(code) {
    var want = keyOf(code);
    for (var k = 0; k < nPages; k++) {
      if (fundOf(k) === want) { show(k); return true; }
    }
    return false;
  }
  Array.prototype.slice.call(document.querySelectorAll('[data-goto-fund]')).forEach(function (el) {
    var code = el.getAttribute('data-goto-fund');
    el.addEventListener('click', function () { gotoFund(code); });
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') { gotoFund(code); e.preventDefault(); }
    });
  });
  dots.forEach(function (d) {
    d.addEventListener('click', function () { show(parseInt(d.getAttribute('data-i'), 10)); });
  });
  /* ลูกศรซ้าย/ขวา + PageUp/PageDown ให้รีโมตนำเสนอใช้ได้ด้วย */
  document.addEventListener('keydown', function (e) {
    var t = e.target.tagName;
    if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT') return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') { show(i + 1); e.preventDefault(); }
    if (e.key === 'ArrowLeft'  || e.key === 'PageUp')   { show(i - 1); e.preventDefault(); }
  });
  /* รองรับทั้งแบบใหม่ (#f=uc_opd) และลิงก์เก่าที่เป็นเลขหน้า (#3) */
  (function () {
    var hv = (location.hash || '').replace(/^#/, '');
    if (hv.indexOf('f=') === 0) {
      var want = keyOf(decodeURIComponent(hv.slice(2)));
      for (var k = 0; k < nPages; k++) {
        if (fundOf(k) === want) { show(k); return; }
      }
      show(0);                       /* เดือนนี้ไม่มีกองนั้น - กลับไปภาพรวม */
      return;
    }
    show(parseInt(hv, 10) || 0);
  })();
})();
</script>
`;
