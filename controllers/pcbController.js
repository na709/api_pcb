const db = require('../config/db');
const logger = require('../config/logger');
const axios = require('axios');
const fs = require('fs');
const fsPromises = require('fs').promises;
const path = require('path');
const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");

const s3Client = new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION,
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY },
    forcePathStyle: true
});

/**
 * Hàm độc lập: Hẹn giờ xoá một file cục bộ sau một khoảng thời gian (Non-blocking)
 * @param {string} filePath
 * @param {number} delayMs
 */
function queueFileDeletion(filePath, delayMs = 5 * 60 * 1000) {
    if (!filePath) return;

    setTimeout(async () => {
        try {
            await fsPromises.access(filePath);
            await fsPromises.unlink(filePath);
            logger.info(`[HỆ THỐNG] Đã xoá file tạm thành công sau 5 phút: ${filePath}`);
        } catch (error) {
            if (error.code !== 'ENOENT') {
                logger.error(`[LỖI] Không thể xoá file hẹn giờ ${filePath}: ${error.message}`);
            }
        }
    }, delayMs);
}

async function uploadToS3(localFilePath, fileName, subFolder) {
    try {
        const fileBuffer = await fsPromises.readFile(localFilePath);
        
        const uploadParams = {
            Bucket: process.env.S3_BUCKET_NAME,
            Key: `images/${subFolder}/${fileName}`,
            Body: fileBuffer,
            ContentType: "image/jpeg",
            ACL: "public-read"
        };
        
        await s3Client.send(new PutObjectCommand(uploadParams));
        return `${process.env.S3_ENDPOINT}/${process.env.S3_BUCKET_NAME}/images/${subFolder}/${fileName}`;
    } catch (error) {
        logger.error(`[LỖI UPLOAD S3 CỤ THỂ]: Không thể upload file ${fileName}. Chi tiết: ${error.message}`);
        throw error;
    }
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
    if (deviceId) {
            try {
                // đóng các phiên đã hết thời hạn
                const [closeResult] = await db.query(
                    `UPDATE scan_sessions 
                     SET end_time = last_activity 
                     WHERE device_id = ? 
                       AND end_time IS NULL 
                       AND last_activity < DATE_SUB(NOW(), INTERVAL 60 MINUTE)`,
                    [deviceId]
                );
                if (closeResult.affectedRows > 0) {
                    logger.info(`[HỆ THỐNG SESSION] Đã tự động dọn dẹp và đóng ${closeResult.affectedRows} phiên quét quá hạn trước đó của thiết bị ${deviceId}`);
                }
            } catch (sessionError) {
                logger.error(`[HỆ THỐNG SESSION] Lỗi khi tự động đóng các phiên quét quá hạn: ${sessionError.message}`);
            }
        }

    if (!deviceId) {
        logger.error("Thiếu device_id trong request ảnh");
        // Nếu lỗi đầu vào, xoá ngay file vừa nhận để tránh rác server
        queueFileDeletion(originalLocalPath, 0);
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

        // 1. Phản hồi cho Client ngay lập tức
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

        // 2. Chạy tác vụ ngầm lưu S3, ghi DB và kích hoạt đồng hồ 5 phút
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
                    originalS3Url = url1; 
                    resultS3Url = url2;
                }
                
                const [insertHistory] = await db.query(
                    `INSERT INTO scan_history (session_id, device_id, original_image, result_image, is_passed, processing_time) VALUES (?, ?, ?, ?, ?, ?)`,
                    [sessionId, deviceId, originalS3Url, resultS3Url, isPassed, processTime]
                );
                
                await db.query(
                            `UPDATE scan_sessions 
                             SET last_activity = CURRENT_TIMESTAMP, 
                                 total_scans = total_scans + 1 
                             WHERE id = ?`, 
                            [sessionId]
                        );
                
                if (!isPassed && faultsDetected.length > 0) {
                    for (const fault of faultsDetected) {
                        const faultClass = fault.class_name || fault.class || fault.name || 'Unknown';
                        await db.query(
                            `INSERT INTO scan_faults (history_id, fault_class, confidence, bbox_x_min, bbox_y_min, bbox_x_max, bbox_y_max) VALUES (?, ?, ?, ?, ?, ?, ?)`,
                            [insertHistory.insertId, faultClass, fault.confidence, ...fault.bbox]
                        );
                    }
                }

                // set time cho file sau khi lưu lên server có thời hạn là 5 phút, sau đó sẽ tự động xoá
                queueFileDeletion(originalLocalPath);
                if (originalLocalPath !== processedLocalPath) {
                    queueFileDeletion(processedLocalPath);
                }

            } catch (bgError) { 
                logger.error(`[LỖI BACKGROUND] ${bgError.message}`); 
            }
        })();

    } catch (error) {
        // Nếu lỗi xảy ra trong quá trình gọi AI, xoá ngay file gốc để tránh tồn đọng
        queueFileDeletion(originalLocalPath, 0);
        logger.error(`[LỖI XỬ LÝ] ${error.message}`);
        if (!res.headersSent) res.status(500).json({ success: false, message: 'Lỗi AI phân tích.' });
    }
};