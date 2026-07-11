const express = require('express');
const router = express.Router();
const adminController = require('../controllers/adminController');
const { verifyAdmin } = require('../auth/authMiddleware');

// Route login , logout
router.post('/login', adminController.login);
router.post('/logout', adminController.logout);
router.post('/logout-all', verifyAdmin, async (req, res) => {
    await db.execute('DELETE FROM refresh_tokens WHERE admin_id = ?', [req.admin.id]);
    res.json({ message: "Đã đăng xuất khỏi tất cả thiết bị" });
});
router.post('/refresh-token', adminController.refreshToken);

router.get('/dashboard-stats', verifyAdmin, adminController.getDashboardStats);
module.exports = router