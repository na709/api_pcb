require('dotenv').config();
const express = require('express');
const http = require('http');
const app = express();
const server = http.createServer(app);
const logger = require('./config/logger');
const { Server } = require('socket.io');


app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use('/static_images', express.static('uploads'));

const io = new Server(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    }
});

require('./sockets/pcb_socket')(io);

app.use('/api', require('./routes/apiRoutes'));

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
    logger.info(`Server chạy tại cổng ${PORT}`);
    logger.info(`Luồng Realtime Socket.IO đã được kích hoạt thành công.`);
});