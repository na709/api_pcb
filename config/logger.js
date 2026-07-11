const winston = require('winston');
const fileLogFormat = winston.format.printf(({ level, message, timestamp, stack }) => {
  return `${timestamp} [${level.toUpperCase()}]: ${message}` + (stack ? `\n${stack}` : '');
});
const logger = winston.createLogger({
  level: 'info',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.errors({ stack: true }),
    fileLogFormat
  ),
  transports: [new winston.transports.File({ filename: 'app.txt' })],
});
if (process.env.NODE_ENV !== 'production') {
  logger.add(new winston.transports.Console({ format: winston.format.combine(winston.format.colorize(), fileLogFormat) }));
}
module.exports = logger;