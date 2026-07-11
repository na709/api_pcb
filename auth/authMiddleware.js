const jwt = require('jsonwebtoken');

exports.verifyAdmin = (req, res, next) => {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) return res.status(403).json({ message: "Chưa cung cấp token" });

    jwt.verify(token, process.env.ACCESS_SECRET, (err, user) => {
        if (err) return res.status(401).json({ message: "Token không hợp lệ hoặc hết hạn" });
        req.admin = user;
        next();
    });
};