const db = require('../config/db');
const logger = require('../config/logger');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");

const s3Client = new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION,
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY },
    forcePathStyle: true
});

async function uploadToS3(localFilePath, fileName, subFolder) {
    const fileStream = fs.createReadStream(localFilePath);
    const uploadParams = {
        Bucket: process.env.S3_BUCKET_NAME,
        Key: `images/${subFolder}/${fileName}`,
        Body: fileStream,
        ContentType: "image/jpeg",
        ACL: "public-read"
    };
    await s3Client.send(new PutObjectCommand(uploadParams));
    return `${process.env.S3_ENDPOINT}/${process.env.S3_BUCKET_NAME}/images/${subFolder}/${fileName}`;
}

exports.analyzePCB = async (req, res) => {
    if (!req.file) {
        logger.warn("Nhận yêu cầu nhưng không tìm thấy tệp ảnh gửi lên.");
        return res.status(400).json({ success: false, message: 'Không nhận được ảnh' });
    }

    const originalFileName = req.file.filename;
    const originalLocalPath = path.join(__dirname, '..', req.file.path);
    const deviceId = req.headers['x-device-id'] || req.body.device_id;
    const sessionId = req.body.session_id || 1;

    if (!deviceId) {
        logger.error("Thiếu device_id trong request ảnh");
        return res.status(400).json({ success: false, message: 'Thiếu device_id' });
    }

    logger.info(`[YÊU CẦU MỚI] Device: ${deviceId} | File: ${originalFileName} -> Đang gửi sang Python AI...`);
    const startTime = Date.now();

    try {
        const aiResponse = await axios.post(process.env.PYTHON_AI_URL, { image_path: originalLocalPath });
        const pythonResult = aiResponse.data;
        const isPassed = pythonResult.is_passed;
        const faultsDetected = pythonResult.faults || [];
        const statusText = isPassed ? "Đạt (Passed)" : "Không Đạt (Failed)";
        const processedFileName = pythonResult.processed_image_name;
        const processedLocalPath = path.join(__dirname, '..', 'uploads', processedFileName);
        const processTime = (Date.now() - startTime) + "ms";
        const localImageUrl = `http://${req.headers.host}/static_images/${processedFileName}`;

        res.json({
            success: pythonResult.success,
            pcb_info: `Kết quả phân tích: ${statusText}`,
            processing_time: processTime,
            status: statusText,
            is_passed: isPassed,
            result_image_url: localImageUrl,
            faults: faultsDetected
        });

        logger.info(`[THÀNH CÔNG] Đã phản hồi Client trong ${processTime}. Bắt đầu xử lý ngầm (S3 + DB)...`);
        const io = req.app.get('socketio');

        (async () => {
            try {
                let originalS3Url = "", resultS3Url = "";
                if (originalFileName === processedFileName) {
                    originalS3Url = await uploadToS3(originalLocalPath, originalFileName, 'original');
                    resultS3Url = originalS3Url;
                } else {
                    const [url1, url2] = await Promise.all([
                        uploadToS3(originalLocalPath, originalFileName, 'original'),
                        uploadToS3(processedLocalPath, processedFileName, 'processed')
                    ]);
                    originalS3Url = url1; resultS3Url = url2;
                }
                const [insertHistory] = await db.query(`INSERT INTO scan_history (session_id, device_id, original_image, result_image, is_passed, processing_time) VALUES (?, ?, ?, ?, ?, ?)`,
                    [sessionId, deviceId, originalS3Url, resultS3Url, isPassed, processTime]);
                await db.query(`UPDATE scan_sessions SET last_activity = CURRENT_TIMESTAMP WHERE id = ?`, [sessionId]);
                if (!isPassed && faultsDetected.length > 0) {
                    for (const fault of faultsDetected) {
                        const faultClass = fault.class_name || fault.class || fault.name || 'Unknown';
                        await db.query(`INSERT INTO scan_faults (history_id, fault_class, confidence, bbox_x_min, bbox_y_min, bbox_x_max, bbox_y_max) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                            [insertHistory.insertId, faultClass, fault.confidence, ...fault.bbox]);
                    }
                }
                setTimeout(() => {
                    if (fs.existsSync(originalLocalPath)) fs.unlinkSync(originalLocalPath);
                    if (fs.existsSync(processedLocalPath) && originalLocalPath !== processedLocalPath) fs.unlinkSync(processedLocalPath);
                }, 5000);
            } catch (bgError) { logger.error(`[LỖI BACKGROUND] ${bgError.message}`); }
        })();
    } catch (error) {
        if (fs.existsSync(originalLocalPath)) fs.unlinkSync(originalLocalPath);
        logger.error(`[LỖI XỬ LÝ] ${error.message}`);
        if (!res.headersSent) res.status(500).json({ success: false, message: 'Lỗi AI phân tích.' });
    }
};