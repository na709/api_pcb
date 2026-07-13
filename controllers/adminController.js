const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const db = require('../config/db');



exports.login = async (req, res) => {
    const { username, password } = req.body;

    try {
        // 1. Tìm admin
        const [admins] = await db.execute('SELECT * FROM admin_accounts WHERE username = ?', [username]);
        if (admins.length === 0) return res.status(401).json({ message: "Sai tài khoản hoặc mật khẩu" });

        const admin = admins[0];

        // 2. Kiểm tra mật khẩu (Sử dụng bcrypt)
        const isMatch = await bcrypt.compare(password, admin.password_hash);
        if (!isMatch) return res.status(401).json({ message: "Sai tài khoản hoặc mật khẩu" });

        await db.execute(
            'UPDATE admin_accounts SET last_login = NOW() WHERE id = ?',
            [admin.id]
        );

        // 3. Tạo cặp Token
        const accessToken = jwt.sign({ id: admin.id, role: 'admin' }, process.env.ACCESS_SECRET, { expiresIn: '15m' });
        const refreshToken = jwt.sign({ id: admin.id }, process.env.REFRESH_SECRET, { expiresIn: '7d' });

        // 4. Lưu Refresh Token vào database
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 ngày
        await db.execute(
            'INSERT INTO refresh_tokens (admin_id, token, expires_at) VALUES (?, ?, ?)',
            [admin.id, refreshToken, expiresAt]
        );

        res.json({ accessToken, refreshToken });
    } catch (err) {
        res.status(500).json({ message: "Lỗi server", error: err.message });
    }
};

exports.logout = async (req, res) => {

    const { refreshToken } = req.body;

    if (!refreshToken) {
        return res.status(400).json({ message: "Thiếu token đăng xuất" });
    }

    try {
        // Xóa refresh token khỏi database
        const [result] = await db.execute(
            'DELETE FROM refresh_tokens WHERE token = ?',
            [refreshToken]
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ message: "Token không tồn tại hoặc đã bị xóa" });
        }

        res.json({ message: "Đăng xuất thành công" });
    } catch (err) {
        res.status(500).json({ message: "Lỗi hệ thống khi đăng xuất", error: err.message });
    }
};

exports.refreshToken = async (req, res) => {
    const { refreshToken } = req.body;

    if (!refreshToken) return res.status(401).json({ message: "Thiếu token" });

    try {

        const [rows] = await db.execute('SELECT * FROM refresh_tokens WHERE token = ?', [refreshToken]);
        if (rows.length === 0) return res.status(403).json({ message: "Token không hợp lệ" });

        const tokenData = rows[0];


        jwt.verify(refreshToken, process.env.REFRESH_SECRET, (err, decoded) => {
            if (err) return res.status(403).json({ message: "Token đã hết hạn" });

            // 3. Tạo Access Token mới
            const newAccessToken = jwt.sign(
                { id: decoded.id, role: 'admin' }, 
                process.env.ACCESS_SECRET, 
                { expiresIn: '15m' }
            );

            res.json({ accessToken: newAccessToken });
        });
    } catch (err) {
        res.status(500).json({ message: "Lỗi server", error: err.message });
    }
};

exports.getDashboardStats = async (req, res) => {
    try {

        const [adminInfo] = await db.execute(
            "SELECT full_name, role FROM admin_accounts WHERE id = ?", 
            [req.admin.id] 
        );

        // 1. lấy total batch đã quét trong ngày
        const [totalBatch] = await db.execute(
            "SELECT COUNT(*) as count FROM scan_history WHERE DATE(created_at) = CURDATE()"
        );

        // 2. phân loại batch Đạt và Lỗi
        const [statusStats] = await db.execute(`
            SELECT is_passed, COUNT(*) as count 
            FROM scan_history 
            WHERE DATE(created_at) = CURDATE() 
            GROUP BY is_passed
        `);

        // 3. lấy số lượng lỗi cụ thể theo từng loại
        const [faultStats] = await db.execute(`
            SELECT fault_class, COUNT(*) as count 
            FROM scan_faults f
            JOIN scan_history h ON f.history_id = h.id
            WHERE DATE(h.created_at) = CURDATE()
            GROUP BY fault_class
        `);

        res.json({
            admin: adminInfo[0] || { full_name: "Admin", role: "admin" },
            total: totalBatch[0].count,
            passed: statusStats.find(s => s.is_passed === 1)?.count || 0,
            failed: statusStats.find(s => s.is_passed === 0)?.count || 0,
            faultBreakdown: faultStats
        });
    } catch (err) {
        res.status(500).json({ message: "Lỗi lấy dữ liệu dashboard", error: err.message });
    }
};