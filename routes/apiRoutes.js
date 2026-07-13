const express = require('express');
const router = express.Router();
const upload = require('../middleware/upload');
const pcbController = require('../controllers/pcbController');
const faultController = require('../controllers/faultController');
const db = require('../config/db');
const logger = require('../config/logger');

//admin routes
const adminRoutes = require('./adminRoutes');
router.use('/admin', adminRoutes);

//fault detail route
router.get('/fault-detail/:history_id', faultController.getFaultDetail);

// Session Routes
router.post('/sessions/start', async (req, res) => { 
    console.log("DEBUG HEADERS:", JSON.stringify(req.headers, null, 2));
    console.log("DEBUG BODY:", JSON.stringify(req.body, null, 2));
    // 1. Lấy deviceId ưu tiên từ header, sau đó đến body
    const deviceId = req.headers['x-device-id'];

    // 2. Log dữ liệu để debug (giúp bạn nhìn thấy rõ client gửi gì)
    logger.info("Received request for start session", { 
        headers: req.headers, 
        body: req.body 
    });

    // 3. Kiểm tra tính hợp lệ của thiết bị
    if (!deviceId) {
        logger.warn("Request bị từ chối: Thiếu device_id");
        return res.status(400).json({ success: false, message: 'Thiếu định danh thiết bị' });
    }

    try {
        // 4. Thực hiện lưu vào Database
        const [result] = await db.query(
            "INSERT INTO scan_sessions (device_id, session_name) VALUES (?, ?)",
            [deviceId, "Phiên làm việc mới"]
        );
        
        res.json({ 
            success: true, 
            session_id: result.insertId 
        });
    } catch (error) {
        logger.error("LỖI INSERT DB:", error);
        res.status(500).json({ success: false, message: 'Lỗi server khi tạo session' });
    }
 });
router.post('/sessions/end', async (req, res) => {  
    logger.info("Nhận lệnh kết thúc phiên từ Client:", req.body);
    
    const sessionId = req.body.session_id;
    if (!sessionId) return res.status(400).json({ success: false });

    try {
        await db.query(`UPDATE scan_sessions SET end_time = CURRENT_TIMESTAMP WHERE id = ?`, [sessionId]);
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false });
    }
 });

// Analyze Route
router.post('/analyze-pcb', upload.single('image'), pcbController.analyzePCB);

// Search & Filter
router.get('/search/suggestions', async (req, res) => { 
    const query = req.query.q || "";
  try {
    const sql = `SELECT DISTINCT fault_class FROM scan_faults WHERE fault_class LIKE ? LIMIT 5`;
    const [rows] = await db.execute(sql, [`%${query}%`]);
    res.json(rows.map(r => r.fault_class));
  } catch (err) {
    res.status(500).json([]);
  }
 });
router.get('/fault-classes', async (req, res) => { 
    try {
    const sql = `SELECT DISTINCT fault_class FROM scan_faults WHERE fault_class IS NOT NULL`;
    const [rows] = await db.execute(sql);
    res.json(rows.map(r => r.fault_class));
  } catch (err) {
    res.status(500).json([]);
  }
 });
router.get('/search', async (req, res) => { 
    const query = req.query.q;
  const deviceId = req.header('x-device-id');
  if (!deviceId || deviceId === 'unknown_device' || deviceId.trim() === "") {
    return res.status(400).json({ error: "Thiếu định danh thiết bị" });
  }
  const searchTerm = query ? `%${query.trim()}%` : null;

  let sql = `
    SELECT 
        h.*, 
        COUNT(f.id) as fault_Count,
        SUM(CASE WHEN f.fault_class LIKE ? THEN 1 ELSE 0 END) as matched_Count
    FROM scan_history h
    LEFT JOIN scan_faults f ON h.id = f.history_id
    WHERE h.device_id = ? 
  `;

  const params = [searchTerm, deviceId];
  if (searchTerm) {
    sql += ` GROUP BY h.id HAVING matched_Count > 0`;
  } else {
    sql += ` GROUP BY h.id`;
  }

  sql += ` ORDER BY h.created_at DESC`;

  try {
    const [results] = await db.execute(sql, params);
    res.json(results);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
 });
router.post('/filter', async (req, res) => { 
    console.log("Header x-device-id nhận được:", req.header('x-device-id'));
  const deviceId = req.header('x-device-id');
  const { faults, is_passed, startDate, endDate } = req.body;
  console.log("Dữ liệu nhận được:", { faults, is_passed, startDate, endDate });

  if (!deviceId || deviceId === 'unknown_device') {
    return res.status(400).json({ error: "Invalid device" });
  }

  // Sử dụng Subquery để nhóm dữ liệu lỗi trước khi JOIN
  let sql = `
    SELECT h.*, f_summary.fault_count as fault_Count, f_summary.fault_types
    FROM scan_history h
    LEFT JOIN (
        SELECT history_id, 
               COUNT(id) AS fault_count, 
               GROUP_CONCAT(DISTINCT fault_class) AS fault_types
        FROM scan_faults
        GROUP BY history_id
    ) f_summary ON h.id = f_summary.history_id
    WHERE h.device_id = ?
  `;
  
  let params = [deviceId];

  if (is_passed !== undefined && is_passed !== null) {
    sql += ` AND h.is_passed = ?`;
    params.push(Number(is_passed));
  }

  if (startDate && endDate) {
    sql += ` AND h.created_at BETWEEN ? AND ?`;
    params.push(startDate, endDate);
  }

  // Lọc theo lỗi nếu có
  if (faults && faults.trim() !== "") {
    const faultRegex = faults.split(',').join('|');
    sql += ` AND (f_summary.fault_types REGEXP ?)`;
    params.push(faultRegex);
  }

  sql += ` ORDER BY h.created_at DESC LIMIT 200`;

  try {
    const [results] = await db.execute(sql, params);
    res.json(results);
  } catch (err) {
    console.error("SQL Error:", err);
    res.status(500).json({ error: "Lỗi truy vấn database" });
  }
 });

module.exports = router;