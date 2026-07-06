require('dotenv').config();

const mysql = require('mysql2/promise');
const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const axios = require('axios');
const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");

const app = express();
const PORT = process.env.PORT || 3000; 

// VỊ TRÍ ĐIỀU CHỈNH: Đưa lên trên cùng ngay sau khi khởi tạo app
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ========================================================
// 🗄️ CẤU HÌNH KẾT NỐI MYSQL TỪ .ENV
// ========================================================
const db = mysql.createPool({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0
});

//start session
app.post('/api/sessions/start', async (req, res) => {

    const body = req.body || {}; 
    console.log("Header nhận được:", req.headers['content-type']);
    console.log("Body nhận được:", req.body);

    if (!req.body || typeof req.body !== 'object') {
        return res.status(400).json({ success: false, message: 'Server không nhận được dữ liệu JSON' });
    }

    const deviceId = req.body.device_id;
    if (!deviceId) {
        console.error("Lỗi: Không nhận được device_id trong body:", req.body);
        return res.status(400).json({ success: false, message: 'Thiếu device_id' });
    }

    try {
        const [result] = await db.query(
            "INSERT INTO scan_sessions (device_id, session_name) VALUES (?, ?)",
            [deviceId, "Phiên làm việc mới"]
        );
        res.json({ success: true, session_id: result.insertId });
    } catch (error) {
        console.error("LỖI INSERT DB:", error);
        res.status(500).json({ success: false, message: 'Lỗi server' });
    }
});
//end session
app.post('/api/sessions/end', async (req, res) => {
    console.log("Nhận lệnh kết thúc phiên từ Client:", req.body);
    
    const sessionId = req.body.session_id;
    if (!sessionId) return res.status(400).json({ success: false });

    try {
        await db.query(`UPDATE scan_sessions SET end_time = CURRENT_TIMESTAMP WHERE id = ?`, [sessionId]);
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false });
    }
});


app.use('/static_images', express.static(path.join(__dirname, 'uploads')));

const storage = multer.diskStorage({
    destination: (req, file, cb) => { cb(null, 'uploads/'); },
    filename: (req, file, cb) => { cb(null, Date.now() + path.extname(file.originalname)); }
});
const upload = multer({ storage: storage });

if (!fs.existsSync('uploads')){ fs.mkdirSync('uploads'); }
const LOG_FILE_PATH = path.join(__dirname, 'log.txt');

function writeLog(message) {
    const timestamp = new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
    const logMessage = `[${timestamp}] ${message}\n`;
    console.log(message);
    fs.appendFile(LOG_FILE_PATH, logMessage, (err) => {
        if (err) console.error(`[Lỗi ghi file log.txt]: ${err.message}`);
    });
}
//api lấy danh sách lỗi 
app.get('/api/search/suggestions', async (req, res) => {
  const query = req.query.q || '';
  try {
    const [rows] = await db.query(
      "SELECT DISTINCT fault_class FROM scan_faults WHERE fault_class LIKE ? LIMIT 5",
      [`%${query}%`]
    );
    res.json(rows.map(r => r.fault_class));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

//api search history
app.get('/api/search', async (req, res) => {
  const deviceId = req.headers['x-device-id'];
  const keyword = req.query.q || '';

  if (!deviceId) return res.status(403).json({ error: "Thiếu định danh thiết bị" });

  try {
    const [rows] = await db.query(
      `SELECT h.id, h.original_image, h.created_at, h.is_passed, 
              COUNT(f.id) as fault_count
       FROM scan_history h
       LEFT JOIN scan_faults f ON h.id = f.history_id
       WHERE h.device_id = ? 
         AND (
           h.id LIKE ? 
           OR h.original_image LIKE ? 
           OR f.fault_class LIKE ?
         )
       GROUP BY h.id
       ORDER BY h.created_at DESC`,
      [deviceId, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`]
    );
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Lỗi truy vấn cơ sở dữ liệu" });
  }
});

//history list 
app.get('/api/history', async (req, res) => {
  const deviceId = req.headers['x-device-id'];
  const keyword = req.query.q || '';
  const faultType = req.query.type;

  if (!deviceId) return res.status(403).json({ error: "Thiếu định danh thiết bị" });

  try {
    let sql = `
      SELECT h.id, h.original_image, h.created_at, h.is_passed, 
             COUNT(f.id) as fault_count
      FROM scan_history h
      LEFT JOIN scan_faults f ON h.id = f.history_id
      WHERE h.device_id = ? 
        AND (
          h.id LIKE ? 
          OR h.original_image LIKE ? 
          OR f.fault_class LIKE ?
        )
    `;

    const params = [deviceId, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`];

    if (faultType && faultType !== 'Tất cả') {
      sql += ' AND f.fault_class = ?';
      params.push(faultType);
    }

    sql += ' GROUP BY h.id ORDER BY h.created_at DESC';

    const [rows] = await db.query(sql, params);
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Lỗi truy vấn cơ sở dữ liệu" });
  }
});

// check db
db.getConnection()
  .then(conn => {
      writeLog("[DATABASE] Kết nối MySQL thành công!");
      conn.release();
  })
  .catch(err => writeLog(`[DATABASE LỖI] Không thể kết nối MySQL: ${err.message}`));

// ========================================================
// ☁️ CẤU HÌNH KẾT NỐI S3 TỪ BIẾN MÔI TRƯỜNG (.env)
// ========================================================
const s3Client = new S3Client({
    endpoint: process.env.S3_ENDPOINT, 
    region: process.env.S3_REGION, 
    credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY
    },
    forcePathStyle: true
});

const BUCKET_NAME = process.env.S3_BUCKET_NAME;

// 🚀 HÀM UPLOAD TỪNG FILE LÊN S3
async function uploadToS3(localFilePath, fileName, subFolder) {
    const fileStream = fs.createReadStream(localFilePath);
    
    const uploadParams = {
        Bucket: BUCKET_NAME,
        Key: `images/${subFolder}/${fileName}`, 
        Body: fileStream,
        ContentType: "image/jpeg",
        ACL: "public-read" 
    };

    try {
        await s3Client.send(new PutObjectCommand(uploadParams));
        return `${process.env.S3_ENDPOINT}/${BUCKET_NAME}/images/${subFolder}/${fileName}`;
    } catch (err) {
        console.error(`[S3 ERROR] Lỗi up file ${fileName}:`, err);
        throw err;
    }
}

// 🎯 ĐƯỜNG DẪN TRUYỀN ĐẾN SERVER AI FLASK
const PYTHON_AI_URL = process.env.PYTHON_AI_URL;

// ========================================================
// ⚙️ API NHẬN ẢNH VÀ XỬ LÝ CHÍNH
// ========================================================
app.post('/api/analyze-pcb', upload.single('image'), async (req, res) => {
    if (!req.file) {
        writeLog("[CẢNH BÁO] Nhận yêu cầu nhưng không tìm thấy tệp ảnh gửi lên.");
        return res.status(400).json({ success: false, message: 'Không nhận được ảnh' });
    }

    const originalFileName = req.file.filename; 
    const originalLocalPath = path.join(__dirname, req.file.path);
    
    const deviceId = req.body.device_id;
    if (!deviceId) {
    writeLog("[LỖI] Thiếu device_id trong request ảnh");
    return res.status(400).json({ success: false, message: 'Thiếu device_id' });
}
    const sessionId = req.body.session_id || 1;

    writeLog(`[YÊU CẦU MỚI] Device: ${deviceId} | File: ${originalFileName} -> Đang gửi sang Python AI...`);
    const startTime = Date.now();

    try {
        const aiResponse = await axios.post(PYTHON_AI_URL, { image_path: originalLocalPath });
        const pythonResult = aiResponse.data;

        const faultsDetected = pythonResult.faults || [];
        const isPassed = faultsDetected.length === 0;
        const statusText = isPassed ? "Đạt (Passed)" : "Không Đạt (Failed)";
        
        const processedFileName = pythonResult.processed_image_name;
        const processedLocalPath = path.join(__dirname, 'uploads', processedFileName);

        const processTime = (Date.now() - startTime) + "ms";
        
        const localImageUrl = `http://${req.headers.host}/static_images/${processedFileName}`;

        res.json({
            success: pythonResult.success,
            pcb_info: `YOLOv10_ANALYZED_WARM`,
            processing_time: processTime,
            status: statusText,
            is_passed: isPassed,
            result_image_url: localImageUrl, 
            faults: faultsDetected 
        });

        writeLog(`[THÀNH CÔNG] Đã phản hồi Client trong ${processTime}. Bắt đầu xử lý ngầm (S3 + DB)...`);

        (async () => {
            try {
                let originalS3Url = "";
                let resultS3Url = "";

                if (originalFileName === processedFileName) {
                    originalS3Url = await uploadToS3(originalLocalPath, originalFileName, 'original');
                    resultS3Url = originalS3Url; 
                } else {
                    const [url1, url2] = await Promise.all([
                        uploadToS3(originalLocalPath, originalFileName, 'original'),
                        uploadToS3(processedLocalPath, processedFileName, 'processed')
                    ]);
                    originalS3Url = url1;
                    resultS3Url = url2;
                }

                const [insertHistory] = await db.query(
                    `INSERT INTO scan_history (session_id, device_id, original_image, result_image, is_passed, processing_time) 
                     VALUES (?, ?, ?, ?, ?, ?)`,
                    [sessionId, deviceId, originalS3Url, resultS3Url, isPassed, processTime]
                );
                const historyId = insertHistory.insertId; 
                
                await db.query(
                    `UPDATE scan_sessions SET last_activity = CURRENT_TIMESTAMP WHERE id = ?`,
                    [sessionId]
                );

                if (!isPassed && faultsDetected.length > 0) {
                    for (const fault of faultsDetected) {
                        const faultClass = fault.class_name || fault.class || fault.name || 'Unknown';
                        const bbox = fault.bbox; 

                        await db.query(
                            `INSERT INTO scan_faults (history_id, fault_class, confidence, bbox_x_min, bbox_y_min, bbox_x_max, bbox_y_max) 
                             VALUES (?, ?, ?, ?, ?, ?, ?)`,
                            [historyId, faultClass, fault.confidence, bbox[0], bbox[1], bbox[2], bbox[3]]
                        );
                    }
                }

                setTimeout(() => {
                    if (fs.existsSync(originalLocalPath)) fs.unlinkSync(originalLocalPath);
                    if (fs.existsSync(processedLocalPath) && originalLocalPath !== processedLocalPath) {
                        fs.unlinkSync(processedLocalPath);
                    }
                    writeLog(`[BACKGROUND] Đã hoàn tất đồng bộ S3 & Database cho file ${originalFileName}`);
                }, 5000);

            } catch (bgError) {
                writeLog(`[LỖI BACKGROUND] Xử lý ngầm thất bại file ${originalFileName}: ${bgError.message}`);
            }
        })();

    } catch (error) {
        const processTime = (Date.now() - startTime) + "ms";
        if (fs.existsSync(originalLocalPath)) fs.unlinkSync(originalLocalPath);
        writeLog(`[LỖI XỬ LÝ] Chi tiết: ${error.message}`);
        
        if (!res.headersSent) {
            return res.status(500).json({ success: false, message: 'Lỗi trong quá trình AI phân tích.' });
        }
    }
});

// Tự động quét và đóng phiên quá hạn
setInterval(async () => {
    try {
        const thirtyMinutesAgo = new Date(Date.now() - 30 * 1000);
        await db.query(
            `UPDATE scan_sessions 
             SET end_time = CURRENT_TIMESTAMP 
             WHERE end_time IS NULL AND last_activity < ?`,
            [thirtyMinutesAgo]
        );
        console.log("[CLEANUP] Đã tự động đóng các phiên quá hạn.");
    } catch (e) {
        console.error("Lỗi dọn dẹp phiên:", e);
    }
}, 30 * 1000);

app.listen(PORT, '0.0.0.0', () => {
    writeLog(`================================================================`);
    writeLog(`[KHỞI ĐỘNG] Server Node.js đang chạy tại cổng http://0.0.0.0:${PORT}`);
    writeLog(`================================================================`);
});