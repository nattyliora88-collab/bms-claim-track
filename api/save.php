<?php
/**
 * api/save.php - บันทึกตัวเลขที่คีย์มือจากหน้าหลัก
 *
 * *** ต้องล็อกอินก่อน *** ตัวนี้เขียนทับตัวเลขในฐานได้
 * เดิมไม่ได้เช็ค ใครก็ตามในวง LAN ยิง POST มาแก้ตัวเลขได้ (เจอ 23 ก.ย. 2569)
 */
require_once dirname(__DIR__) . '/lib/auth.php';
require_once dirname(__DIR__) . '/lib/db.php';
header('Content-Type: application/json; charset=utf-8');

function out($arr) { echo json_encode($arr, JSON_UNESCAPED_UNICODE); exit; }

if (!auth_user()) {
    http_response_code(401);
    out(['ok' => false, 'error' => 'ยังไม่ได้เข้าสู่ระบบ - เปิดหน้าใหม่แล้วล็อกอินก่อน']);
}

try {
    $in = json_decode(file_get_contents('php://input'), true);
    if (!is_array($in) || empty($in['month'])) out(['ok' => false, 'error' => 'ข้อมูลไม่ครบ']);

    $pdo = ct_db();
    $st  = $pdo->prepare("SELECT id FROM months WHERE code = ?");
    $st->execute([$in['month']]);
    $monthId = $st->fetchColumn();
    if (!$monthId) out(['ok' => false, 'error' => 'ไม่พบเดือนที่ระบุ']);

    $keys = array_column(ct_columns(), 0);
    $set  = [];
    foreach ($keys as $k) $set[] = "$k = excluded.$k";

    $sql = "INSERT INTO claim_data (month_id, fund_id, " . implode(',', $keys) . ", updated_at)
            VALUES (?, ?, " . implode(',', array_fill(0, count($keys), '?')) . ", datetime('now','localtime'))
            ON CONFLICT(month_id, fund_id) DO UPDATE SET " . implode(', ', $set) . ", updated_at = excluded.updated_at";
    $up = $pdo->prepare($sql);

    $pdo->beginTransaction();

    $rows = isset($in['rows']) && is_array($in['rows']) ? $in['rows'] : [];
    foreach ($rows as $fundId => $vals) {
        $params = [(int)$monthId, (int)$fundId];
        foreach ($keys as $k) $params[] = isset($vals[$k]) ? (float)$vals[$k] : 0;
        $up->execute($params);
    }

    $s = isset($in['summary']) && is_array($in['summary']) ? $in['summary'] : [];

    // ค้างชำระแยก OPD/IPD แล้ว หน้าจอจึงไม่มีช่องยอดรวมให้แก้
    // -> ถ้าส่งตัวแยกมา ให้บวกเป็นยอดรวมเอง ไม่งั้นยอดรวมจะกลายเป็น 0
    $pOpd = isset($s['cash_pending_opd']) ? (float)$s['cash_pending_opd'] : null;
    $pIpd = isset($s['cash_pending_ipd']) ? (float)$s['cash_pending_ipd'] : null;
    $pAll = ($pOpd !== null || $pIpd !== null)
          ? (float)$pOpd + (float)$pIpd
          : (isset($s['cash_pending']) ? (float)$s['cash_pending'] : 0);

    $pdo->prepare("INSERT INTO month_summary
                     (month_id, cash_received, cash_pending, cash_pending_opd, cash_pending_ipd, total_revenue, updated_at)
                   VALUES (?,?,?,?,?,?, datetime('now','localtime'))
                   ON CONFLICT(month_id) DO UPDATE SET
                     cash_received    = excluded.cash_received,
                     cash_pending     = excluded.cash_pending,
                     cash_pending_opd = excluded.cash_pending_opd,
                     cash_pending_ipd = excluded.cash_pending_ipd,
                     total_revenue    = excluded.total_revenue,
                     updated_at       = excluded.updated_at")
        ->execute([
            (int)$monthId,
            isset($s['cash_received']) ? (float)$s['cash_received'] : 0,
            $pAll,
            (float)$pOpd,
            (float)$pIpd,
            isset($s['total_revenue']) ? (float)$s['total_revenue'] : 0,
        ]);

    $pdo->commit();
    out(['ok' => true, 'saved' => count($rows)]);

} catch (Throwable $e) {
    if (isset($pdo) && $pdo->inTransaction()) $pdo->rollBack();
    out(['ok' => false, 'error' => $e->getMessage()]);
}
