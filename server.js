require('dotenv').config();
const express = require('express');
const http = require('http');
const app = express();
const server = http.createServer(app);
const io = require('socket.io')(server);
const logger = require('./config/logger');


app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/static_images', express.static('uploads'));
app.set('socketio', io);

io.on('connection', (socket) => {
    const deviceId = socket.handshake.query.deviceId;
    socket.join(deviceId);
    logger.info(`Socket: Device ${deviceId} đã kết nối.`);
});

app.use('/api', require('./routes/apiRoutes'));

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => logger.info(`Server chạy tại cổng ${PORT}`));