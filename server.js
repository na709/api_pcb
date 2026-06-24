const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const axios = require('axios'); // <-- Thêm axios

const app = express();
const PORT = 3000;

app.use(express.json()); // Đảm bảo Node đọc được JSON nếu cần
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

// 🎯 ĐƯỜNG DẪN ĐẾN SERVER PYTHON AI
const PYTHON_AI_URL = 'http://127.0.0.1:5000/predict';

app.post('/api/analyze-pcb', upload.single('image'), async (req, res) => {
    if (!req.file) {
        writeLog("[CẢNH BÁO] Nhận yêu cầu nhưng không tìm thấy tệp ảnh gửi lên.");
        return res.status(400).json({ success: false, message: 'Không nhận được ảnh' });
    }

    const imagePath = path.join(__dirname, req.file.path);
    writeLog(`[YÊU CẦU MỚI] ${req.file.filename} -> Đang gửi sang Python qua HTTP API...`);

    const startTime = Date.now();

    try {
        // 🚀 BẮN REQUEST SANG PYTHON SERVER ĐANG MỞ SẴN TRÊN RAM
        const aiResponse = await axios.post(PYTHON_AI_URL, { image_path: imagePath });
        const pythonResult = aiResponse.data;

        const processTime = (Date.now() - startTime) + "ms";
        const isPassed = pythonResult.faults.length === 0;
        const statusText = isPassed ? "Đạt (Passed)" : "Không Đạt (Failed)";
        const imageUrl = `http://${req.headers.host}/static_images/${pythonResult.processed_image_name}`;

        writeLog(`[THÀNH CÔNG] Phân tích xong trong ${processTime}. Trạng Thái : [${statusText}]. Tìm thấy ${pythonResult.faults.length} lỗi.`);
        
        return res.json({
            success: pythonResult.success,
            pcb_info: `YOLOv10_ANALYZED_WARM`,
            processing_time: processTime,
            status: statusText,
            is_passed: isPassed,
            result_image_url: imageUrl,
            faults: pythonResult.faults
        });

    } catch (error) {
        const processTime = (Date.now() - startTime) + "ms";
        writeLog(`[LỖI KẾT NỐI AI] Server Python kẹt hoặc chưa bật. Chi tiết: ${error.message}`);
        return res.status(500).json({ success: false, message: 'Không thể kết nối đến mô hình AI.' });
    }
});

app.listen(PORT, '0.0.0.0', () => {
    writeLog(`================================================================`);
    writeLog(`[KHỞI ĐỘNG] Server Node.js đang chạy tại cổng http://0.0.0.0:${PORT}`);
    writeLog(`================================================================`);
});