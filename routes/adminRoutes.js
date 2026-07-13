const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const getStatsData = require('../export/exportReport').getStatsData;
const exportReportToS3 = require('../export/exportReport').exportReportToS3;
const db = require('../config/db');
const { verifyAdmin } = require('../auth/authMiddleware');

// Route login , logout
router.post('/login', adminController.login);
router.post('/logout', adminController.logout);
router.post('/logout-all', verifyAdmin, async (req, res) => {
    await db.execute('DELETE FROM refresh_tokens WHERE admin_id = ?', [req.admin.id]);
    res.json({ message: "Đã đăng xuất khỏi tất cả thiết bị" });
});
router.post('/refresh-token', adminController.refreshToken);
router.get('/export-pdf',verifyAdmin, async (req, res) => {
    try {
        const { startDate, endDate } = req.query;

        const stats = await getStatsData(startDate, endDate);

        const downloadLink = await exportReportToS3(stats, startDate, endDate);

        res.json({ downloadLink });
    } catch (error) {
        console.error("Error generating report:", error);
        res.status(500).json({ error: error.message });
    }
});

router.get('/dashboard-stats', verifyAdmin, adminController.getDashboardStats);
module.exports = router