<?php
/**
 * lib/compute.php - คำนวณตัวเลขทุกช่องของช่วงวันที่หนึ่ง ๆ จาก HOSxP
 *
 * ใช้ร่วมกัน 2 ที่:
 *   sync.php  - พรีวิว + บันทึกลงเดือน
 *   index.php - โหมดดูสด (เลือกช่วงวันที่เอง ไม่บันทึก)
 * เขียนแยกไว้เพื่อให้ทั้งสองหน้าได้ตัวเลขจากตรรกะเดียวกันเสมอ
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/hosxp.php';

/** คอลัมน์สถานะที่ดึงอัตโนมัติได้ (นอกจาก cases_total / amount_hosxp) */
function ct_status_cols(): array {
    return ['cases_sent', 'amount_sent', 'cases_wait', 'amount_wait',
            'cases_notyet', 'amount_notyet',
            'cases_pass', 'amount_pass', 'cases_c', 'amount_c',
            'cases_check', 'amount_check', 'cases_norep', 'amount_norep',
            'cases_norep_self', 'amount_norep_self',
            'cases_self_rc', 'amount_self_rc', 'cases_self_norc', 'amount_self_norc',
            'amount_recv', 'cases_recv', 'cases_c_open', 'amount_c_open',
            'cases_nopay', 'amount_nopay', 'cases_nowish', 'amount_nowish'];
}

/**
 * สถานะการส่งเบิกจาก "ไฟล์ที่นำเข้า" (หน้า import.php)
 *
 * ใช้กับกองทุนที่โปรแกรมส่งเบิกไม่เขียน log กลับเข้า HOSxP เลย - ตรวจแล้วว่า
 * อปท. ส่งด้วยโปรแกรม e-Claim ของ HOSxP ซึ่ง export เป็นไฟล์อย่างเดียว
 * ไม่มีตารางไหนในฐานเก็บว่าส่งอะไรไปบ้าง จึงต้องเอาไฟล์ที่ส่งแล้วมาจับคู่ย้อนกลับ
 *
 * นับได้แค่ "ส่งเบิก" -> ลงช่อง "ส่งแล้วรอตรวจสอบ" ทั้งหมด
 * เพราะไฟล์ที่ export ไม่มีผลตอบกลับจาก สปสช. ติดมาด้วย
 * ถ้าวันไหนมีไฟล์ตอบกลับ ค่อยเพิ่มเป็นอีก file_kind แล้วแยกผ่าน/ไม่ผ่านได้
 *
 * แหล่งที่ดึงจากฐานได้เอง (hx_status_sources) มาก่อนเสมอ - อันนี้เป็นตัวเสริม
 * ให้เฉพาะกองทุนที่ยังไม่มีแหล่งจริง
 */
/**
 * รายการ vn / hn ที่นำเข้ามาจากไฟล์ แยกตามกองทุน
 * ส่งเข้าไปให้ฝั่ง HOSxP รวมกับที่ดึงจากฐานได้ ในคำสั่งเดียว
 * -> ไฟล์กับฐานเป็น "คนละรอบส่ง" ของกองเดียวกันได้ ต้องนับรวมกัน ไม่ใช่เลือกอันใดอันหนึ่ง
 * คืน [fund_code => ['vn'=>[...], 'hn'=>[...]]]
 */
function ct_import_keys(PDO $pdo): array
{
    try {
        $rows = $pdo->query("SELECT b.fund_key, b.section, r.hn, r.vn, r.an
                             FROM eclaim_row r JOIN eclaim_batch b ON b.id = r.batch_id")->fetchAll();
    } catch (Throwable $e) { return []; }

    $out = [];
    foreach ($rows as $r) {
        $code = $r['fund_key'] . '_' . strtolower($r['section']);
        if (!isset($out[$code])) $out[$code] = ['vn' => [], 'hn' => [], 'an' => []];
        if (trim((string)$r['vn']) !== '') $out[$code]['vn'][] = trim($r['vn']);
        if (trim((string)$r['hn']) !== '') $out[$code]['hn'][] = trim($r['hn']);
        if (trim((string)($r['an'] ?? '')) !== '') $out[$code]['an'][] = trim($r['an']);
    }
    foreach ($out as &$v) {
        $v['vn'] = array_values(array_unique($v['vn']));
        $v['hn'] = array_values(array_unique($v['hn']));
        $v['an'] = array_values(array_unique($v['an']));
    }
    return $out;
}

function ct_import_status(PDO $pdo, string $d1, string $d2): array
{
    try {
        $batches = $pdo->query("SELECT * FROM eclaim_batch ORDER BY id")->fetchAll();
    } catch (Throwable $e) { return []; }
    if (!$batches) return [];

    // รวมรายการของกองทุน+section เดียวกันจากทุกไฟล์เข้าด้วยกัน (ส่งหลายรอบได้)
    $bag = [];
    $stKey = $pdo->prepare("SELECT hn, vn, an FROM eclaim_row WHERE batch_id = ?");
    foreach ($batches as $b) {
        $fcode = $b['fund_key'] . '_' . strtolower($b['section']);
        if (!isset($bag[$fcode])) $bag[$fcode] = ['hn' => [], 'vn' => [], 'an' => [], 'files' => [], 'rows' => 0];
        $stKey->execute([(int)$b['id']]);
        foreach ($stKey->fetchAll() as $r) {
            if (trim((string)$r['vn']) !== '') $bag[$fcode]['vn'][] = trim($r['vn']);
            if (trim((string)$r['hn']) !== '') $bag[$fcode]['hn'][] = trim($r['hn']);
            if (trim((string)($r['an'] ?? '')) !== '') $bag[$fcode]['an'][] = trim($r['an']);
        }
        $bag[$fcode]['files'][] = $b['file_name'] . ' (' . $b['file_kind'] . ', ' . $b['imported_at'] . ')';
        $bag[$fcode]['rows']   += (int)$b['row_count'];
    }

    $out = [];
    foreach ($bag as $fcode => $v) {
        [$fundKey, $sec] = explode('_', $fcode) + [1 => 'opd'];
        $m = hx_match_sent(['vn' => $v['vn'], 'hn' => $v['hn'], 'an' => $v['an']],
                           $fundKey, strtoupper($sec), $d1, $d2);
        $how = !empty($v['an']) ? ' [จับคู่ด้วย an ราย admission]'
             : (!empty($v['vn']) ? ' [จับคู่ด้วย vn รายวิสิต]' : ' [จับคู่ด้วย hn รายคน]');
        $out[$fcode] = [
            'label'        => 'นำเข้าจากไฟล์ e-Claim - ' . implode(' · ', $v['files']) . $how,
            'from_import'  => true,
            'import_rows'  => $v['rows'],
            'matched_keys' => $m['matched_keys'],
            'cases_sent'   => $m['cases'],  'amount_sent'  => $m['amount'],
            'cases_check'  => $m['cases'],  'amount_check' => $m['amount'],
            'cases_pass'   => 0, 'amount_pass' => 0,
            'cases_c'      => 0, 'amount_c'    => 0,
            'cases_wait'   => 0, 'amount_wait' => 0,
            'cases_all'    => $m['cases'],
        ];
    }
    return $out;
}

/**
 * คำนวณทั้งชุดสำหรับช่วง $d1..$d2
 * คืน [
 *   'funds'    => [fund_code => ['cases','amount','cases_all', ...คอลัมน์สถานะ]],
 *   'stat'     => [fund_code => ตัวเลขดิบจากระบบส่งออก],
 *   'pay'      => ยอดชำระเงิน,
 *   'leftover' => สิทธิที่ยังไม่ถูกนับ,
 *   'fmap'     => ตาราง pttype -> กองทุน,
 *   'took'     => วินาทีที่ใช้,
 * ]
 */
function ct_compute(PDO $pdo, string $d1, string $d2): array
{
    $t0    = microtime(true);
    $funds = $pdo->query("SELECT * FROM funds ORDER BY CASE section WHEN 'OPD' THEN 1 ELSE 2 END, sort_no")->fetchAll();

    $fmap   = hx_pttype_fund_map();
    $ptInfo = hx_pttype_info();
    /* ใบที่ส่งผ่านไฟล์ที่นำเข้าเอง (อปท. / UC บางรอบ) ต้องนับเป็นร่องรอยการส่งด้วย
       ไม่งั้นจะถูกตัดออกจากตัวหารทั้งที่ส่งไปแล้ว */
    $impKeys = ct_import_keys($pdo);
    $fileSent = ['vn' => [], 'an' => [], 'hn' => []];
    foreach ($impKeys as $k) {
        foreach (['vn', 'an', 'hn'] as $kk) {
            foreach ((array)($k[$kk] ?? []) as $v) if ($v !== '') $fileSent[$kk][] = $v;
        }
    }
    $src    = hx_collect($d1, $d2, $fileSent);
    $pay    = hx_payment($d1, $d2);
    // ส่งรายการจากไฟล์ที่นำเข้าเข้าไปรวมในคำสั่งเดียวกับที่ดึงจากฐาน
    // (ไฟล์กับฐานเป็นคนละรอบส่งของกองเดียวกันได้ ต้องนับรวม ไม่ใช่เลือกอันใดอันหนึ่ง)
    $stat = hx_status_sources($d1, $d2, $impKeys);
    /**
     * ยอดเงินที่ได้รับจริงตามใบแจ้งยอด (สกส. / ประกันสังคม)
     * ***กองที่ไม่มีใบแจ้งยอดจะไม่มีคีย์*** ปล่อยให้เป็น 0 ไป แต่หน้าจอต้องแยกให้ออก
     * ระหว่าง "ไม่มีข้อมูลใบแจ้งยอด" กับ "ได้รับ 0 บาท" - คนละความหมายกัน
     */
    $recv = hx_stm_received($d1, $d2);
    foreach ($recv as $fcode => $v) {
        /* ***กองที่อ่านตารางผล REP/STM รายเคสแล้ว ห้ามทับ*** ตัวนั้นนับเฉพาะสิทธิของกองนั้น
           ส่วน ct_fdh_received นับทุกใบในไฟล์ STM ไม่แยกสิทธิ ทับแล้วจะเกินกองไป */
        if (!empty($stat[$fcode]['uct'])) continue;
        // กองที่ยังไม่มีแหล่งสถานะเลย ต้องตั้งช่องให้ครบก่อน ไม่งั้นลูปข้างล่างอ่านคีย์ที่ไม่มี
        if (!isset($stat[$fcode])) $stat[$fcode] = array_fill_keys(ct_status_cols(), 0);
        $stat[$fcode]['amount_recv'] = $v['amount'];
        $stat[$fcode]['cases_recv']  = $v['cases'];
    }
    /**
     * ติด C ที่ยังค้างต้องแก้จริง (ยอดสะสมอยู่ใน cases_c/amount_c ซึ่งไม่ลดลงเมื่อแก้แล้ว)
     * แก้ไปแล้ว = สะสม - ค้าง ให้หน้าจอคิดเอง จะได้ไม่ต้องเก็บซ้ำซ้อน
     */
    /**
     * ***ข้าราชการ OPD / ประกันสังคม OPD ใช้ตัวเลขของแอปส่งออกเป็นหลัก***
     * ทับทีหลังสุด เพราะเป็นระบบเจ้าของเรื่อง และตรวจแล้วสอดคล้องกับใบแจ้งยอด
     * ของเดิมอ่าน ovst_sks_sent_ma ได้ยอดต่ำกว่าเงินที่รับคืนจริง (ดู hx_app_basis)
     */
    foreach (hx_c_open($d1, $d2) as $fcode => $v) {
        if (!isset($stat[$fcode])) $stat[$fcode] = array_fill_keys(ct_status_cols(), 0);
        $stat[$fcode]['cases_c_open']  = $v['cases'];
        $stat[$fcode]['amount_c_open'] = $v['amount'];
    }
    // กองที่ไม่มีแหล่งในฐานเลย -> ใช้ไฟล์ล้วน
    foreach (ct_import_status($pdo, $d1, $d2) as $fcode => $s) {
        if (!isset($stat[$fcode])) $stat[$fcode] = $s;
    }

    $calc = [];
    foreach ($funds as $f) $calc[$f['code']] = ['cases' => 0, 'amount' => 0.0, 'cases_all' => 0];
    $leftover = ['OPD' => [], 'IPD' => []];


    foreach ($src as $section => $byPt) {
        foreach ($byPt as $pt => $v) {
            $fk = $fmap[$section][$pt] ?? '';
            if ($fk === '') {
                if ($v['cases_all'] > 0) {
                    $info = $ptInfo[$pt] ?? ['name' => '', 'sent_opd' => '', 'sent_ipd' => ''];
                    $leftover[$section][] = [
                        'pttype' => $pt,
                        'name'   => $info['name'],
                        'sent'   => $section === 'OPD' ? $info['sent_opd'] : $info['sent_ipd'],
                        'cases'  => $v['cases_all'],
                        'amount' => $v['amount_all'],
                    ];
                }
                continue;
            }
            $fcode = $fk . '_' . strtolower($section);
            if (!isset($calc[$fcode])) continue;
            $pick = hx_pick($v, $fk, $fcode);
            $calc[$fcode]['cases']     += $pick['cases'];
            $calc[$fcode]['amount']    += $pick['amount'];
            $calc[$fcode]['cases_all'] += $v['cases_all'];
            $calc[$fcode]['nopay_cases']  = ($calc[$fcode]['nopay_cases'] ?? 0) + ($pick['nopay_cases'] ?? 0);
            $calc[$fcode]['nopay_amount'] = ($calc[$fcode]['nopay_amount'] ?? 0) + ($pick['nopay_amount'] ?? 0);
        }
    }

    /**
     * ***กองที่มีแอปส่งออกของตัวเอง ตัวหาร = คิวของแอป*** ไม่ใช่จำนวน visit ที่เรานับเอง
     * (mazza 1 พ.ย. 2569 "ตัดออกครับ ที่อยากให้เห็นคือเน้นที่ต้องส่ง ส่งแล้ว")
     *
     * ETL ของแอปคัดตามเกณฑ์ สกส./ประกันสังคม อยู่แล้ว เคสที่ไม่เข้าคิวคือแอปตัดสินว่าเบิกไม่ได้
     * เอามานับเป็นตัวหารจะกลายเป็น "ค้าง" ตลอดกาลทั้งที่ทำอะไรไม่ได้
     * พอใช้คิวเป็นตัวหาร "ยังไม่ส่ง" จะเหลือเฉพาะ "เตรียมแล้วยังไม่ยิง" ซึ่งสั่งงานได้ทันที
     * ส่วนต่างที่ตัดออกเก็บไว้ที่ cases_nopay เหมือนเดิม ไม่หายไปเฉย ๆ
     *
     * ***ต้องอยู่หลัง $calc ถูกเติมครบแล้วเท่านั้น*** 1 พ.ย. 2569 วางไว้ก่อน $calc = []
     * -> isset($calc[$fcode]) เป็น false ทุกกอง -> continue -> บล็อกนี้ไม่เคยทำงานเลย
     * ไม่มี warning ให้เห็น เพราะมี isset() กันไว้ เจอตอน ประกันสังคม ก.ย. ยังไม่ส่ง
     * โชว์ 2,093 ใบ ทั้งที่คิวค้างจริง 313 ใบ (ตัวหารยังเป็นจำนวน visit ที่เรานับเอง)
     */
    foreach (hx_app_basis($d1, $d2) as $fcode => $v) {
        if (!isset($stat[$fcode])) $stat[$fcode] = array_fill_keys(ct_status_cols(), 0);
        foreach ($v as $k => $val) {
            if ($k === 'cases_queue' || $k === 'amount_queue') continue;
            $stat[$fcode][$k] = $val;
        }
        if (!isset($calc[$fcode])) continue;
        /**
         * ***CA ของ ปกส. ต้องหายไปทั้งก้อน ไม่ใช่ย้ายไปกองใน "ไม่ต้องเบิก"***
         * CA เบิกจริงแต่คนละช่องทาง (แอป SSOP แยกหน้า "เตรียมข้อมูล CA")
         * ฝั่งคิวตัด CA ออกแล้วที่ hx_sss_ca_exclude() ถ้าตัวหารไม่ตัดด้วย
         * ส่วนต่างจะไหลไป cases_nopay แล้วติดป้ายผิดว่า "ไม่ต้องเบิก"
         * (mazza 1 พ.ย. 2569 "เราไม่เอามานับ")
         */
        if ($fcode === 'sss_opd') {
            $ca = hx_sss_ca_visits($d1, $d2);
            $calc[$fcode]['cases']  = max(0, (float)$calc[$fcode]['cases']  - $ca['cases']);
            $calc[$fcode]['amount'] = max(0, (float)$calc[$fcode]['amount'] - $ca['amount']);
        }
        $cutC = max(0, (float)$calc[$fcode]['cases']  - (float)$v['cases_queue']);
        $cutA = max(0, (float)$calc[$fcode]['amount'] - (float)$v['amount_queue']);
        $calc[$fcode]['cases']        = (float)$v['cases_queue'];
        $calc[$fcode]['amount']       = (float)$v['amount_queue'];
        $calc[$fcode]['nopay_cases']  = ($calc[$fcode]['nopay_cases']  ?? 0) + $cutC;
        $calc[$fcode]['nopay_amount'] = ($calc[$fcode]['nopay_amount'] ?? 0) + $cutA;
        $stat[$fcode]['cases_nopay']  = $calc[$fcode]['nopay_cases'];
        $stat[$fcode]['amount_nopay'] = $calc[$fcode]['nopay_amount'];
    }


    /**
     * สถานะที่ใช้จริงมี 6 อย่าง (mazza ยืนยัน 24 ส.ค.):
     *   เคสทั้งหมด / ส่งเบิก / ผ่าน / ไม่ผ่าน / ส่งแล้วรอตรวจสอบ / รอส่ง
     *
     * "รอส่ง" = ทุกอย่างที่ยังไม่ได้ส่ง = เคสทั้งหมด - ส่งเบิก
     *   -> รวมทั้งที่ ETL ดึงเข้าระบบส่งออกแล้วรอกดส่ง และที่ยังไม่ได้ดึงเข้าไปเลย
     *   -> แถวจึงบวกลงตัวเสมอ (ส่งเบิก + รอส่ง = เคสทั้งหมด)
     *
     * ตัวเลขที่แอปส่งออก (SSOP/CSOP) โชว์คือเฉพาะก้อนแรก จึงน้อยกว่าของที่นี่
     * เก็บส่วนต่างไว้ใน wait_in_system / wait_not_in_system ให้หน้า sync แสดงตอนกระทบยอด
     */
    /**
     * ยอด UC 2 ที่หักออกจากตัวหาร เก็บไว้เขียนกำกับใต้หน้าจอ ไม่ให้หายไปเฉย ๆ
     * ***ต้องอยู่หลัง $calc ถูกเติมครบแล้วเท่านั้น*** (1 พ.ย. 2569 เคยวางไว้ก่อนหน้า
     * ตอน $calc ยังไม่มี -> Undefined variable + foreach null ตอนรันบนเครื่อง 103)
     */
    foreach ($calc as $fcode => $c) {
        if (empty($c['nopay_cases']) && empty($c['nopay_amount'])) continue;
        if (!isset($stat[$fcode])) $stat[$fcode] = array_fill_keys(ct_status_cols(), 0);
        $stat[$fcode]['cases_nopay']  = $c['nopay_cases'];
        $stat[$fcode]['amount_nopay'] = $c['nopay_amount'];
    }

    /**
     * ===== กล่องที่ 2 "ยอดส่งเบิก" ของ UC / อปท. (mazza 3 พ.ย. 2569) =====
     *
     * นิยาม: visit/admission ที่สิทธิเข้ากองนั้น + มีค่าใช้จ่ายเป็นลูกหนี้
     *        + ยืนยันได้จากตารางการส่งออกจริง (ดู hx_box2 ใน lib/hosxp.php)
     * นับเป็น visit และใช้ยอดลูกหนี้เป็นเงิน ทั้งสองอย่างเป็นฐานเดียวกับ "ยอดใน HOSxP"
     *
     * ***ใช้กับ UC และ อปท. เท่านั้น*** ข้าราชการกับประกันสังคมยังยึด "คิวของแอปส่งออก"
     * เหมือนเดิม (mazza 3 พ.ย. 2569 เลือกไว้ตอนตรวจตัวเลข) ถ้าเปลี่ยนมานับ visit
     * "ยังไม่ส่ง" ของ ปกส. OPD จะพุ่งจาก 185 เป็น 2,310 ใบ ซึ่งเป็นคนละคำถามกับที่เขาถาม
     *
     * ตัวหาร (กล่อง 1) = กล่อง 2 + กล่อง 7 (UC เหมาจ่ายรายหัว) + ที่ยังไม่ส่ง
     * ส่วนที่ตัดออกไม่ให้ตาม (ไม่มีลูกหนี้ / ไม่ต้องเบิก) ไปอยู่ cases_nopay เหมือนเดิม
     *
     * ***ต้องอยู่ก่อนบล็อกคิด cases_wait ข้างล่าง*** ไม่งั้น "ยังไม่ส่ง" ยังเป็นเลขเก่า
     */
    $notsent = [];                 /* [fund_code => [[key_no, pttype, amount], ...]] */
    /**
     * ***กล่อง 2 / กล่อง 7 ต้องคิดเสมอ ห้ามผูกกับการมีตารางผล REP*** (mazza 15 ธ.ค. 2569
     * "แก้ให้ถูกสิครับ รพ.อื่นจะได้ใช้ได้")
     *
     * ***อาการเดิม*** ทั้งบล็อกนี้ถูกครอบด้วย if (hx_uct_ready()) ซึ่งเป็นจริงก็ต่อเมื่อ
     * มีตาราง uc_claim_op_ma + uc_claim_ip_ma (เกิดจากการนำเข้าไฟล์ REP/STM ของ สปสช.)
     * ***รพ. ที่ยังไม่เคยนำเข้า REP จึงไม่ได้เรียก hx_box2() เลยทั้งก้อน*** ผลคือ
     *   - บรรทัด "UC เหมาจ่าย" (cases_norep) ว่างตลอด
     *   - บรรทัด "ไม่ประสงค์เบิก" (cases_nowish) ว่างตลอด
     *   - หน้าตามรอย ($notsent) ไม่มีข้อมูล
     *   - ***รหัส รพ. ไม่เคยถูกอ่าน*** เพราะ hx_hospcode() ถูกเรียกจาก hx_rep_gate()
     *     ซึ่งถูกเรียกจาก hx_box2() ที่เดียว -> คำอธิบายบนจอขึ้น "รหัส รพ. ของเราเอง"
     * พุทธบาท 15 ธ.ค. 2569 เจอครบทั้งสี่อาการ ไล่จนเจอว่าเป็นเงื่อนไขเดียวนี้
     *
     * ตารางผล REP จำเป็นแค่กับ ***ช่องสถานะ*** (ได้รับเงิน / ผ่าน / ติด C / รอตอบ)
     * ไม่ได้จำเป็นกับการนับใบเข้าบรรทัด จึงย้ายด่านไปไว้เฉพาะตรงนั้น ($uctOk ข้างล่าง)
     *
     * ***หาดใหญ่ไม่ขยับสักหลัก*** ที่นั่น hx_uct_ready() เป็น true อยู่แล้ว
     * เส้นทางการทำงานหลังแก้จึงเหมือนเดิมทุกบรรทัด
     */
    $uctOk = hx_uct_ready();
    $box2  = hx_box2($d1, $d2, $fileSent);
    {   /* คงวงเล็บก้อนนี้ไว้เฉย ๆ เพื่อไม่ต้องย่อหน้าใหม่ทั้งร้อยบรรทัด - ตรวจ diff ได้ง่าย
           ของเดิมคือ if (hx_uct_ready()) { ... } ดูเหตุผลที่ย้ายด่านในคอมเมนต์ข้างบน */
        /* ***เก็บทุกกอง ไม่ใช่เฉพาะ UC/อปท.*** หน้าตามรอยต้องใช้ครบทุกกอง */
        foreach ($box2 as $fcode => $b)
            if (!empty($b['ns'])) $notsent[$fcode] = $b['ns'];
        foreach (array_keys(hx_uct_funds()) as $fcode) {
            if (!isset($calc[$fcode]) || !isset($box2[$fcode])) continue;
            $b = $box2[$fcode];
            if (!isset($stat[$fcode])) $stat[$fcode] = array_fill_keys(ct_status_cols(), 0);
            $stat[$fcode]['cases_sent']   = $b['cases_sent'];
            $stat[$fcode]['amount_sent']  = $b['amount_sent'];
            $stat[$fcode]['cases_nopay']  = $b['cases_nopay'];
            $stat[$fcode]['amount_nopay'] = $b['amount_nopay'];
            /**
             * ***กล่อง 7 "UC เหมาจ่ายรายหัว" อยู่นอกกล่องส่งเบิก*** (mazza 3 พ.ย. 2569
             * "นับทั้งหมดครับ ผมจะเอายอดที่เป็นชำระเงินเองออกมาในกล่องนี้ด้วยครับ")
             *
             * ใบพวกนี้ไม่ได้เบิกรายครั้ง เงินมาเป็นงบเหมาจ่ายรายหัวล่วงหน้าแล้ว
             * จึงไม่นับเป็น "ส่งเบิก" แต่ต้องอยู่ในตัวหาร เพราะเป็นคนไข้ที่มารับบริการจริง
             *   ยอดผู้รับบริการรวม = ยอดส่งเบิก + กล่องนี้ + ที่ยังไม่ส่ง
             *
             * เงินในกล่องแยกสองบรรทัด ลูกหนี้ (paidst 02) กับชำระเงินเอง (paidst 01/03)
             * ***ใบเดียวอยู่ได้ทั้งสองบรรทัด*** จึงเก็บจำนวนใบของชำระเงินเองแยกไว้ด้วย
             * ส่วนยอดใน HOSxP ใช้ยอดลูกหนี้เหมือนทุกกล่อง จะได้ไม่ปนฐาน
             */
            /**
             * ***ไม่ประสงค์เบิกอยู่นอกตัวหาร*** (mazza 3 พ.ย. 2569
             *  "กลุ่มนี้ไม่เอามาสิครับ เพราะเราไม่เบิกอยู่แล้วครับ")
             * มีลูกหนี้จริงแต่คีย์ไว้ว่าไม่เบิก (request_funds = 'N') ไม่ใช่งานที่ต้องตาม
             * เอาเข้าตัวหารแล้วจะดูเหมือนเราค้างส่งเบิก ทั้งที่ตัดสินใจไม่เบิกไปแล้ว
             * ยังเก็บเลขไว้เขียนเป็นหมายเหตุใต้กล่อง จะได้เห็นถ้าวันหนึ่งโตผิดปกติ
             */
            $stat[$fcode]['cases_nowish']  = (int)($b['cases_nowish'] ?? 0);
            $stat[$fcode]['amount_nowish'] = (float)($b['amount_nowish'] ?? 0);
            $cap = (int)($b['cases_cap'] ?? 0);
            $stat[$fcode]['cases_norep']       = $cap;
            $stat[$fcode]['amount_norep']      = (float)($b['amount_cap_debt'] ?? 0);
            $stat[$fcode]['cases_norep_self']  = (int)($b['cases_cap_own'] ?? 0);
            $stat[$fcode]['amount_norep_self'] = (float)($b['amount_cap_own'] ?? 0);
            $calc[$fcode]['cases']        = $b['cases_sent']  + $b['cases_notsent'] + $cap;
            $calc[$fcode]['amount']       = $b['amount_sent'] + $b['amount_notsent']
                                          + (float)($b['amount_cap_debt'] ?? 0);
            $calc[$fcode]['nopay_cases']  = $b['cases_nopay'];
            $calc[$fcode]['nopay_amount'] = $b['amount_nopay'];

            /**
             * ***ด่านตารางผล REP อยู่ตรงนี้ที่เดียว*** (mazza 15 ธ.ค. 2569)
             * ยังไม่เคยนำเข้า REP/STM ก็ข้ามไป ***ปล่อยให้ช่องสถานะเป็นค่าจากแหล่งเดิม***
             * (hx_status_sources ที่คิดไว้ก่อนหน้า) ห้ามปล่อยให้โค้ดข้างล่างทับเป็น 0
             * เพราะ hx_uct_case_map() คืน [] ตอนไม่พร้อม ซึ่งจะกลายเป็น "รอตอบ" ทั้งกอง
             */
            if (!$uctOk) continue;

            /**
             * ***กล่อง 3-6 ต้องอยู่ในกล่อง 2 เท่านั้น*** ใบที่ไม่ได้ส่งจะมีผลตอบกลับไม่ได้
             * จึงไล่สถานะ "ทีละใบในชุดของกล่อง 2" แทนการนับจากตารางผล REP ทั้งก้อน
             * (3 พ.ย. 2569 ถ้านับทั้งก้อน ส.ค. เกินกล่อง 2 อยู่ UC OPD 715 · UC IPD 170 ราย
             *  เพราะตารางผล REP มีใบที่ไม่มีลูกหนี้ หรือสิทธิถูกจัดไปกองอื่นปนอยู่)
             *
             * ใบที่อยู่ในกล่อง 2 แต่ยังไม่มีแถวในตารางผล REP = ส่งแล้วปลายทางยังไม่ตอบ
             * ตกไปช่อง "รอตอบ REP" ซึ่งถูกต้องตามความหมาย
             *
             * เงินของแต่ละช่องยังใช้ฐานตามความหมายเดิม (ได้รับ = ที่โอนมาจริง ·
             * ผ่าน = ยอดอนุมัติ · ติด C = ยอดเรียกเก็บ) ***ยกเว้น "รอตอบ REP"***
             * ที่ใช้ยอดลูกหนี้ให้ตรงกับฐานของกล่อง 2 เพราะยังไม่มีตัวเลขจากปลายทาง
             */
            /**
             * ***ด่าน hospmain/FS ไม่อยู่ในลูปนี้แล้ว*** (3 พ.ย. 2569)
             * ก้อนเหมาจ่ายรายหัวถูกคัดออกไปเป็นกล่องของตัวเองที่ hx_box2 ก่อนถึงกล่อง 2
             * ชุด keys ที่ไล่ตรงนี้จึงเหลือแต่ใบที่ "มีสิทธิ์ได้ REP" อยู่แล้วทุกใบ
             * ที่ไม่มีผลตอบกลับ = รออยู่ที่ สปสช. จริง ๆ ไม่ต้องแยกออกอีก
             */
            $cm = hx_uct_case_map($fcode);
            $z  = ['recv' => 0, 'pass' => 0, 'cc' => 0, 'check' => 0];
            $a  = $z;
            foreach ($b['keys'] as $key => $debt) {
                $r = $cm[$key] ?? null;
                $st2 = $r === null ? '' : $r['st'];
                if ($st2 === 'paid')                            { $g = 'recv';  $amt = $r['paid']; }
                elseif ($st2 === 'pass' || $st2 === 'part')      { $g = 'pass';  $amt = $r['appr']; }
                elseif ($st2 === 'cc')                          { $g = 'cc';    $amt = $r['charge']; }
                else                                            { $g = 'check'; $amt = (float)$debt; }
                $z[$g]++;
                $a[$g] += $amt;
            }
            $stat[$fcode]['cases_recv']    = $z['recv'];
            $stat[$fcode]['amount_recv']   = $a['recv'];
            /* ช่อง "ผ่าน" ของแอปเป็นยอดสะสม หน้าจอหัก "ได้รับเงิน" ออกเอง */
            $stat[$fcode]['cases_pass']    = $z['recv'] + $z['pass'];
            $stat[$fcode]['amount_pass']   = $a['recv'] + $a['pass'];
            $stat[$fcode]['cases_c']       = $z['cc'];
            $stat[$fcode]['amount_c']      = $a['cc'];
            $stat[$fcode]['cases_c_open']  = $z['cc'];
            $stat[$fcode]['amount_c_open'] = $a['cc'];
            $stat[$fcode]['cases_check']   = $z['check'];
            $stat[$fcode]['amount_check']  = $a['check'];
        }

        /**
         * ***เงินส่วนที่คนไข้จ่ายเอง - ทุกกอง ไม่ใช่เฉพาะ UC***
         * (mazza 3 พ.ย. 2569 กล่องที่ 1 บรรทัด "รับชำระเงินจากส่วนต่างมาแล้ว")
         *
         * ยอด paidst 01 (ชำระเองเบิกได้) + 03 (ชำระเองเบิกไม่ได้) ของใบที่อยู่ในตัวหาร
         * แยกว่า visit/admission นั้นมีใบเสร็จ rcpt_print สถานะ OK แล้วหรือยัง
         * ***ไม่ใช่ส่วนหนึ่งของยอดลูกหนี้*** เป็นเงินคนละก้อน บวกเข้ายอดใน HOSxP ไม่ได้
         */
        foreach ($box2 as $fcode => $b) {
            if (!isset($stat[$fcode])) continue;
            $stat[$fcode]['cases_self_rc']    = (int)($b['cases_self_rc'] ?? 0);
            $stat[$fcode]['amount_self_rc']   = (float)($b['amount_self_rc'] ?? 0);
            $stat[$fcode]['cases_self_norc']  = (int)($b['cases_self_norc'] ?? 0);
            $stat[$fcode]['amount_self_norc'] = (float)($b['amount_self_norc'] ?? 0);
        }
    }

    foreach ($stat as $fcode => &$s) {
        if (!isset($calc[$fcode])) continue;
        $s['wait_in_system']     = $s['cases_wait'];
        $s['wait_in_system_amt'] = $s['amount_wait'];
        $s['cases_wait']   = max(0, $calc[$fcode]['cases']  - $s['cases_sent']);
        $s['amount_wait']  = max(0, $calc[$fcode]['amount'] - $s['amount_sent']);
        $s['cases_notyet']  = max(0, $s['cases_wait']  - $s['wait_in_system']);
        $s['amount_notyet'] = max(0, $s['amount_wait'] - $s['wait_in_system_amt']);
        foreach (ct_status_cols() as $c) $calc[$fcode][$c] = $s[$c] ?? 0;
    }
    unset($s);

    /**
     * ตาข่ายกันพลาด - ส่งเบิกต้องไม่เกินเคสทั้งหมดเด็ดขาด ไม่งั้น %% เกิน 100 บนหน้าจอ
     * เกิดได้เมื่อแหล่งที่บอกว่า "ส่งแล้ว" กับแหล่งที่นับ "เคสทั้งหมด" ผูกกันคนละคีย์
     * (1 พ.ย. 2569 อปท. OPD พ.ย. ส่งเบิก 6 แต่เคสทั้งหมด 0 เพราะไฟล์นำเข้าจับด้วย HN)
     * ถ้าเจอ ให้ยกตัวหารขึ้นเท่าตัวตั้ง แล้วลดยอดที่ตัดออกลงตามกัน
     */
    foreach ($calc as $fcode => &$cc) {
        $sent = (float)($stat[$fcode]['cases_sent'] ?? 0);
        if ($sent > (float)$cc['cases']) {
            $diff = $sent - (float)$cc['cases'];
            $cc['cases'] = $sent;
            $cc['nopay_cases'] = max(0, ($cc['nopay_cases'] ?? 0) - $diff);
            if (isset($stat[$fcode])) $stat[$fcode]['cases_nopay'] = $cc['nopay_cases'];
        }
        $sa = (float)($stat[$fcode]['amount_sent'] ?? 0);
        if ($sa > (float)$cc['amount']) {
            $da = $sa - (float)$cc['amount'];
            $cc['amount'] = $sa;
            $cc['nopay_amount'] = max(0, ($cc['nopay_amount'] ?? 0) - $da);
            if (isset($stat[$fcode])) $stat[$fcode]['amount_nopay'] = $cc['nopay_amount'];
        }
    }
    unset($cc);

    foreach ($leftover as &$L) {
        usort($L, function ($a, $b) { return $b['amount'] <=> $a['amount']; });
    }
    unset($L);

    return ['funds' => $calc, 'stat' => $stat, 'pay' => $pay, 'notsent' => $notsent,
            'leftover' => $leftover, 'fmap' => $fmap, 'took' => microtime(true) - $t0];
}

/**
 * บันทึกผลลง claim_data + month_summary ของเดือนนั้น
 * เขียนทับเฉพาะช่องที่ดึงอัตโนมัติได้ ช่องที่คีย์มือไม่แตะ
 * ใช้ร่วมกันระหว่างปุ่ม "ยืนยัน" ในหน้า sync.php กับตัวดึงอัตโนมัติ cron_sync.php
 * คืนจำนวนกองทุนที่เขียน
 */
function ct_apply(PDO $pdo, array $month, array $res, string $qFrom, string $qTo, string $note = ''): int
{
    $funds = $pdo->query("SELECT * FROM funds ORDER BY CASE section WHEN 'OPD' THEN 1 ELSE 2 END, sort_no")->fetchAll();

    /* ***ประทับเวอร์ชันโค้ดลงไปด้วย*** ดู ct_month_calc_version() ใน lib/db.php
       เดือนไหนยังเป็นเวอร์ชันเก่า = นิยามคนละชุดกับที่จอกำลังวาด ต้องดึงใหม่ */
    $upBase = $pdo->prepare("
        INSERT INTO claim_data (month_id, fund_id, cases_total, amount_hosxp, calc_version, updated_at)
        VALUES (?, ?, ?, ?, ?, datetime('now','localtime'))
        ON CONFLICT(month_id, fund_id) DO UPDATE SET
            cases_total  = excluded.cases_total,
            amount_hosxp = excluded.amount_hosxp,
            calc_version = excluded.calc_version,
            updated_at   = excluded.updated_at");

    $cols = ct_status_cols();
    $set  = [];
    foreach ($cols as $c) $set[] = "$c = ?";
    $upStat = $pdo->prepare("UPDATE claim_data SET " . implode(', ', $set)
                          . ", updated_at = datetime('now','localtime') WHERE month_id = ? AND fund_id = ?");

    $pdo->beginTransaction();

    /**
     * ***รายการใบที่ยังไม่ส่งเบิกของเดือนนี้*** ลบเฉพาะเดือนที่กำลังดึงแล้วใส่ใหม่
     * (ล้างเฉพาะของเดือนนี้ ไม่แตะเดือนอื่น) ถ้ารอบนี้ไม่มีรายการมาก็ไม่ลบของเดิมทิ้ง
     */
    if (!empty($res['notsent'])) {
        $pdo->prepare("DELETE FROM notsent_case WHERE month_id = ?")->execute([(int)$month['id']]);
        $insNs = $pdo->prepare("INSERT INTO notsent_case (month_id, fund_code, pttype, key_no, amount, grp)
                                 VALUES (?, ?, ?, ?, ?, ?)");
        foreach ($res['notsent'] as $fcode => $rows)
            foreach ($rows as $x)
                $insNs->execute([(int)$month['id'], $fcode, (string)($x[1] ?? ''),
                                 (string)($x[0] ?? ''), (float)($x[2] ?? 0), (string)($x[3] ?? '')]);
    }

    $n = 0;
    foreach ($funds as $f) {
        $v = $res['funds'][$f['code']] ?? null;
        if ($v === null) continue;
        $upBase->execute([(int)$month['id'], (int)$f['id'], $v['cases'], $v['amount'], CT_CALC_VERSION]);
        $n++;
        if (isset($res['stat'][$f['code']])) {
            $p = [];
            foreach ($cols as $c) $p[] = $res['stat'][$f['code']][$c] ?? 0;
            $p[] = (int)$month['id'];
            $p[] = (int)$f['id'];
            $upStat->execute($p);
        }
    }

    if (!empty($res['pay'])) {
        $st = $pdo->prepare("SELECT total_revenue FROM month_summary WHERE month_id = ?");
        $st->execute([(int)$month['id']]);
        $rev = (float)($st->fetchColumn() ?: 0);
        $pdo->prepare("INSERT INTO month_summary
                         (month_id, cash_received, cash_pending, cash_pending_opd, cash_pending_ipd, total_revenue, updated_at)
                       VALUES (?,?,?,?,?,?, datetime('now','localtime'))
                       ON CONFLICT(month_id) DO UPDATE SET
                         cash_received    = excluded.cash_received,
                         cash_pending     = excluded.cash_pending,
                         cash_pending_opd = excluded.cash_pending_opd,
                         cash_pending_ipd = excluded.cash_pending_ipd,
                         updated_at       = excluded.updated_at")
            ->execute([(int)$month['id'], $res['pay']['received'], $res['pay']['pending'],
                       $res['pay']['pending_opd'], $res['pay']['pending_ipd'], $rev]);
    }

    $pdo->prepare("INSERT INTO sync_log (month_code, ran_at, detail) VALUES (?, datetime('now','localtime'), ?)")
        ->execute([$month['code'], trim("อัปเดต $n กองทุน + ยอดชำระเงิน - ช่วง $qFrom ถึง $qTo $note")]);
    $pdo->commit();

    // เก็บภาพนิ่งไว้เทียบ "ที่อายุเท่ากัน" ภายหลัง - ต้องอยู่นอก transaction
    // เพราะ ct_snapshot อ่าน claim_data ที่เพิ่งเขียนไป
    ct_snapshot($pdo, $month);
    return $n;
}

/** หาเดือนที่ครอบวันที่ที่ระบุ ถ้าไม่เจอ เอาเดือนล่าสุดที่เริ่มแล้ว */
function ct_month_for(PDO $pdo, string $date): ?array
{
    $st = $pdo->prepare("SELECT * FROM months WHERE date_from <= ? AND date_to >= ? ORDER BY sort_key DESC LIMIT 1");
    $st->execute([$date, $date]);
    $m = $st->fetch();
    if ($m) return $m;
    $st = $pdo->prepare("SELECT * FROM months WHERE date_from <> '' AND date_from <= ? ORDER BY sort_key DESC LIMIT 1");
    $st->execute([$date]);
    return $st->fetch() ?: null;
}

/**
 * แปลงผลจาก ct_compute ให้อยู่ในรูปเดียวกับ ct_month_rows()
 * เพื่อให้หน้า index.php วาดตารางเดิมได้โดยไม่ต้องแก้อะไร
 */
function ct_rows_from_compute(PDO $pdo, array $res): array
{
    $funds = $pdo->query("SELECT * FROM funds ORDER BY CASE section WHEN 'OPD' THEN 1 ELSE 2 END, sort_no")->fetchAll();
    $keys  = array_column(ct_columns(), 0);
    $out   = [];
    foreach ($funds as $f) {
        $v   = $res['funds'][$f['code']] ?? [];
        $row = ['fund' => $f];
        foreach ($keys as $k) $row[$k] = 0.0;
        $row['cases_total']  = (float)($v['cases'] ?? 0);
        $row['amount_hosxp'] = (float)($v['amount'] ?? 0);
        foreach (ct_status_cols() as $c) if (isset($v[$c])) $row[$c] = (float)$v[$c];
        ct_derive_wait($row);   // ให้ ส่งเบิก + รอส่ง = เคสทั้งหมด เหมือนกับโหมดอ่านจากฐาน
        $out[] = $row;
    }
    return $out;
}
