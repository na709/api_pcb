// sockets/pcb_socket.js
const db = require('../config/db');
const logger = require('../config/logger');
const axios = require('axios');
const fsPromises = require('fs').promises;
const path = require('path');
const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");

// Khởi tạo S3 Client đồng bộ như API cũ
const s3Client = new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION,
    credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY },
    forcePathStyle: true
});

/**
 * Hẹn giờ xoá một file cục bộ sau một khoảng thời gian (Non-blocking)
 */
function queueFileDeletion(filePath, delayMs = 5 * 60 * 1000) {
    if (!filePath) return;

    setTimeout(async () => {
        try {
            await fsPromises.access(filePath);
            await fsPromises.unlink(filePath);
            logger.info(`[HỆ THỐNG SOCKET] Đã xoá file tạm thành công sau ${delayMs === 0 ? 'ngay lập tức' : '5 phút'}: ${filePath}`);
        } catch (error) {
            if (error.code !== 'ENOENT') {
                logger.error(`[LỖI SOCKET] Không thể xoá file hẹn giờ ${filePath}: ${error.message}`);
            }
        }
    }, delayMs);
}

/**
 * Hàm upload file lên S3
 */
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
        logger.error(`[LỖI SOCKET UPLOAD S3 CỤ THỂ]: Không thể upload file ${fileName}. Chi tiết: ${error.message}`);
        throw error;
    }
}

module.exports = (io) => {
    io.on('connection', async (socket) => {
        //lấy id thiết bị gửi lên từ client
        const deviceId = socket.handshake.headers['x-device-id'];
        
        logger.info(`[Socket] Thiết bị kết nối thành công: ${socket.id} | DeviceID từ Header: ${deviceId}`);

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


        // Lắng nghe sự kiện truyền ảnh realtime từ chế độ TỰ ĐỘNG
        socket.on('stream-frame', async (payload) => {
            // Kiểm tra cấu trúc dữ liệu gửi lên
            if (!payload || !payload.imageBuffer) {
                logger.warn("[SOCKET] Nhận yêu cầu từ stream-frame nhưng không tìm thấy tệp ảnh gửi lên.");
                return socket.emit('realtime-result', { success: false, message: 'Không nhận được ảnh' });
            }

            // Sử dụng deviceId lấy từ Header ở trên, nếu null thì lấy fallback trong payload
            const finalDeviceId = deviceId || payload.device_id || payload.deviceId;
            const sessionId = payload.session_id || payload.sessionId || 1;

            // Tạo tên file ngẫu nhiên để ghi tạm ra ổ cứng cho Python AI đọc
            const originalFileName = `socket_${Date.now()}_${Math.random().toString(36).substring(7)}.jpg`;
            const originalLocalPath = path.join(__dirname, '..', 'uploads', originalFileName);

            // Kiểm tra lại nếu cả Header và Payload đều không có
            if (!finalDeviceId) {
                logger.error("[SOCKET] Thiếu device_id trong request ảnh từ Socket.");
                return socket.emit('realtime-result', { success: false, message: 'Thiếu device_id' });
            }

            logger.info(`[SOCKET MỚI] Device: ${finalDeviceId} | SocketID: ${socket.id} -> Đang xử lý...`);
            const startTime = Date.now();

            try {
                // 1. Ghi dữ liệu Buffer nhận được từ mạng xuống file tạm local
                const rawBuffer = Buffer.from(payload.imageBuffer);
                await fsPromises.writeFile(originalLocalPath, rawBuffer);

                // 2. Gửi request HTTP sang Python AI xử lý theo cấu trúc cũ
                const aiResponse = await axios.post(process.env.PYTHON_AI_URL, { image_path: originalLocalPath });
                const pythonResult = aiResponse.data;
                const isPassed = pythonResult.is_passed;
                const faultsDetected = pythonResult.faults || [];
                const statusText = isPassed ? "Đạt (Passed)" : "Không Đạt (Failed)";
                const processedFileName = pythonResult.processed_image_name;
                const processedLocalPath = path.join(__dirname, '..', 'uploads', processedFileName);
                const processTime = (Date.now() - startTime) + "ms";

                const hostUrl = process.env.SERVER_HOST || 'localhost:3000'; 
                const localImageUrl = `http://${hostUrl}/static_images/${processedFileName}`;

                // 3. Phản hồi cho Client qua Socket NGAY LẬP TỨC
                socket.emit('realtime-result', {
                    success: pythonResult.success,
                    pcb_info: `Kết quả phân tích: ${statusText}`,
                    processing_time: processTime,
                    status: statusText,
                    is_passed: isPassed,
                    result_image_url: localImageUrl,
                    faults: faultsDetected
                });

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
                        
                        // Sử dụng finalDeviceId để ghi nhận vào Database
                        const [insertHistory] = await db.query(
                            `INSERT INTO scan_history (session_id, device_id, original_image, result_image, is_passed, processing_time) VALUES (?, ?, ?, ?, ?, ?)`,
                            [sessionId, finalDeviceId, originalS3Url, resultS3Url, isPassed, processTime]
                        );
                        //update số lượng quét theo mã thiết bị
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

                        queueFileDeletion(originalLocalPath);
                        if (originalLocalPath !== processedLocalPath) {
                            queueFileDeletion(processedLocalPath);
                        }

                    } catch (bgError) { 
                        logger.error(`[SOCKET LỖI BACKGROUND] ${bgError.message}`); 
                    }
                })();

            } catch (error) {
                queueFileDeletion(originalLocalPath, 0);
                logger.error(`[SOCKET LỖI XỬ LÝ] ${error.message}`);
                socket.emit('realtime-result', { success: false, message: 'Lỗi AI phân tích luồng realtime.' });
            }
        });

        // Lắng nghe lệnh dừng từ Client ----
        socket.on('stop-stream', (payload) => {
            const deviceId = payload?.device_id || payload?.deviceId || 'Unknown';
            logger.info(`[SOCKET] Client ${socket.id} (Device: ${deviceId}) chủ động tắt chế độ TỰ ĐỘNG. Dừng lắng nghe luồng ảnh.`);
            
        });

        socket.on('disconnect', () => {
            logger.info(`[Socket] Thiết bị đã ngắt kết nối vật lý: ${socket.id}`);
        });
    });
};