const db = require('../config/db');

exports.getFaultDetail = async (req, res) => {
    try {
        const { history_id } = req.params;
        const deviceId = req.headers['x-device-id'];

        if (!deviceId) {
            return res.status(400).json({ message: "Thiếu thông tin x-device-id" });
        }

        const [historyRows] = await db.execute(
            "SELECT original_image, result_image, device_id FROM scan_history WHERE id = ?", 
            [history_id]
        );

        if (historyRows.length === 0) {
            return res.status(404).json({ message: "Không tìm thấy lịch sử quét" });
        }

        const history = historyRows[0];

        if (history.device_id !== deviceId) {
            return res.status(403).json({ message: "Truy cập bị từ chối: Thiết bị không khớp" });
        }

        const [faults] = await db.execute(
            `SELECT fault_class, confidence, bbox_x_min, bbox_y_min, bbox_x_max, bbox_y_max 
             FROM scan_faults WHERE history_id = ?`,
            [history_id]
        );

        res.status(200).json({
            history_id: parseInt(history_id),
            original_image: history.original_image,
            result_image: history.result_image,
            faults: faults.map(f => ({
                fault_class: f.fault_class,
                confidence: f.confidence,
                bbox: [f.bbox_x_min, f.bbox_y_min, f.bbox_x_max, f.bbox_y_max]
            }))
        });

    } catch (error) {
        console.error("Lỗi server:", error);
        res.status(500).json({ message: "Lỗi hệ thống", error: error.message });
    }
};