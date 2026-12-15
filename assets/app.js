// claim_track - tooltip ของกราฟ
(function () {
  // tooltip เดียวใช้ร่วมกันทุกแท่ง (hover และ focus ด้วยคีย์บอร์ด)
  var tip = null;
  function show(el) {
    var msg = el.getAttribute('data-tip');
    if (!msg) return;
    if (!tip) { tip = document.createElement('div'); tip.id = 'tip'; document.body.appendChild(tip); }
    tip.innerHTML = msg;
    tip.classList.add('show');
    var r = el.getBoundingClientRect();
    var t = tip.getBoundingClientRect();
    var x = r.left + r.width / 2 - t.width / 2;
    tip.style.left = Math.max(8, Math.min(x, window.innerWidth - t.width - 8)) + 'px';
    tip.style.top  = (r.top - t.height - 8 < 8 ? r.bottom + 8 : r.top - t.height - 8) + 'px';
  }
  function hide() { if (tip) tip.classList.remove('show'); }

  ['mouseover', 'focusin'].forEach(function (ev) {
    document.addEventListener(ev, function (e) {
      var el = e.target.closest('[data-tip]');
      if (el) show(el);
    });
  });
  ['mouseout', 'focusout', 'scroll'].forEach(function (ev) {
    document.addEventListener(ev, hide, true);
  });
})();

// claim_track - โหมดแก้ไขตัวเลขในตาราง + บันทึกกลับ SQLite
(function () {
  var grid    = document.getElementById('grid');
  var btnEdit = document.getElementById('btnEdit');
  var btnSave = document.getElementById('btnSave');
  var btnCncl = document.getElementById('btnCancel');
  var hint    = document.getElementById('editHint');
  if (!grid) return;

  var editing = false;

  function fmt(v, type) {
    v = parseFloat(v) || 0;
    if (Math.abs(v) < 0.005) return '-';
    return v.toLocaleString('en-US', {
      minimumFractionDigits: type === 'money' ? 2 : 0,
      maximumFractionDigits: type === 'money' ? 2 : 0
    });
  }

  function editableCells() {
    return grid.querySelectorAll('tr.data-row td[data-key]');
  }
  function summaryCells() {
    return document.querySelectorAll('[data-sum]');
  }

  function toEdit() {
    editing = true;
    document.body.classList.add('editing');
    [].forEach.call(editableCells(), function (td) {
      var inp = document.createElement('input');
      inp.type = 'text';
      inp.inputMode = 'decimal';
      inp.value = td.dataset.v;
      td.textContent = '';
      td.appendChild(inp);
    });
    [].forEach.call(summaryCells(), function (el) {
      var inp = document.createElement('input');
      inp.type = 'text';
      inp.inputMode = 'decimal';
      inp.value = el.dataset.v;
      inp.style.cssText = 'width:170px;text-align:right;font:inherit;padding:4px 8px;border:1px solid #2563eb;border-radius:6px;';
      el.textContent = '';
      el.appendChild(inp);
    });
    btnEdit.classList.add('hide');
    btnSave.classList.remove('hide');
    btnCncl.classList.remove('hide');
    if (hint) hint.textContent = 'กำลังแก้ไข - กด Enter เพื่อไปช่องถัดไป แล้วกด "บันทึก"';
  }

  // Enter = ลงช่องถัดไปในคอลัมน์เดียวกัน
  grid.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || !editing) return;
    e.preventDefault();
    var td = e.target.closest('td');
    if (!td) return;
    var rows = [].slice.call(grid.querySelectorAll('tr.data-row'));
    var i = rows.indexOf(td.parentNode);
    var next = rows[i + 1];
    if (next) {
      var cell = next.querySelector('td[data-key="' + td.dataset.key + '"] input');
      if (cell) { cell.focus(); cell.select(); }
    }
  });

  grid.addEventListener('focusin', function (e) {
    if (e.target.tagName === 'INPUT') e.target.select();
  });

  function collect() {
    var byFund = {};
    [].forEach.call(grid.querySelectorAll('tr.data-row'), function (tr) {
      var fid = tr.dataset.fund;
      if (!fid) return;
      var obj = {};
      [].forEach.call(tr.querySelectorAll('td[data-key]'), function (td) {
        var inp = td.querySelector('input');
        var raw = inp ? inp.value : td.dataset.v;
        obj[td.dataset.key] = parseFloat(String(raw).replace(/,/g, '')) || 0;
      });
      byFund[fid] = obj;
    });
    var summary = {};
    [].forEach.call(summaryCells(), function (el) {
      var inp = el.querySelector('input');
      var raw = inp ? inp.value : el.dataset.v;
      summary[el.dataset.sum] = parseFloat(String(raw).replace(/,/g, '')) || 0;
    });
    return { month: grid.dataset.month, rows: byFund, summary: summary };
  }

  function toast(msg, err) {
    var t = document.getElementById('toast');
    if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); }
    t.textContent = msg;
    t.className = 'show' + (err ? ' err' : '');
    setTimeout(function () { t.className = ''; }, 2600);
  }

  // โหมดรวมหลายเดือนไม่มีปุ่มแก้ไข (ถ้าแก้ได้จะเอายอดรวมไปทับเดือนใดเดือนหนึ่ง)
  // ต้องเช็ค null ตรงนี้ ไม่งั้น JS ทั้งไฟล์ตายตั้งแต่บรรทัดนี้ กราฟกับปุ่มพิมพ์พังตามไปด้วย
  if (!btnEdit || !btnSave || !btnCncl) return;

  btnEdit.addEventListener('click', toEdit);
  btnCncl.addEventListener('click', function () { location.reload(); });

  btnSave.addEventListener('click', function () {
    btnSave.disabled = true;
    btnSave.textContent = 'กำลังบันทึก...';
    fetch('api/save.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(collect())
    })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j.ok) throw new Error(j.error || 'บันทึกไม่สำเร็จ');
        toast('บันทึกเรียบร้อย');
        setTimeout(function () { location.reload(); }, 600);
      })
      .catch(function (e) {
        toast(e.message, true);
        btnSave.disabled = false;
        btnSave.textContent = 'บันทึก';
      });
  });

  // ป้องกันปิดหน้าทิ้งระหว่างแก้ไข
  window.addEventListener('beforeunload', function (e) {
    if (editing && !btnSave.disabled) { e.preventDefault(); e.returnValue = ''; }
  });
})();

/**
 * โหลดหน้าใหม่เองทุก 5 นาที - เปิดทิ้งไว้บนจอแล้วตัวเลขขยับเอง
 *
 * แยกออกมาเป็น IIFE ของตัวเอง เพราะก้อนบนมี `return` ตอนไม่เจอปุ่มแก้ไข
 * (โหมดรวมหลายเดือนไม่มีปุ่มนั้น) ถ้าเขียนรวมกันตัวนับจะไม่ทำงานในโหมดนั้น
 *
 * หยุดนับเมื่อ: กำลังแก้ไขตัวเลขอยู่ (โหลดใหม่แล้วที่พิมพ์ไว้หาย)
 *              หรือสลับแท็บไปทำอย่างอื่น (จะได้ไม่โหลดทิ้งไว้เปล่า ๆ)
 * ช่องติ๊กจำค่าไว้ใน localStorage ของเครื่องนั้น เปิดครั้งหน้าไม่ต้องติ๊กใหม่
 */
(function () {
  var box = document.getElementById('autoRef');
  if (!box) return;                       // โหมดดึงสด - ไม่มีช่องนี้โดยตั้งใจ
  var left = document.getElementById('autoLeft');
  var EVERY = 300;                        // วินาที
  var n = EVERY, timer = null;

  try { box.checked = localStorage.getItem('ct_auto') === '1'; } catch (e) {}

  function editingNow() {
    var b = document.getElementById('btnSave');
    return b && !b.classList.contains('hide');
  }
  function show() {
    if (!left) return;
    left.textContent = box.checked
      ? '(อีก ' + Math.floor(n / 60) + ':' + ('0' + (n % 60)).slice(-2) + ')'
      : '';
  }
  function tick() {
    if (!box.checked) return;
    if (editingNow() || document.hidden) { n = EVERY; show(); return; }
    n--;
    if (n <= 0) { location.reload(); return; }
    show();
  }
  function start() {
    if (timer) clearInterval(timer);
    n = EVERY; show();
    if (box.checked) timer = setInterval(tick, 1000);
  }
  box.addEventListener('change', function () {
    try { localStorage.setItem('ct_auto', box.checked ? '1' : '0'); } catch (e) {}
    start();
  });
  start();
})();
