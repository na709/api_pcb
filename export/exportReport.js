const PDFDocument = require('pdfkit');
const { ChartJSNodeCanvas } = require('chartjs-node-canvas');
const { S3Client, PutObjectCommand, GetObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const db = require('../config/db');
const ChartDataLabels = require('chartjs-plugin-datalabels');


const s3Client = new S3Client({
  endpoint: process.env.S3_ENDPOINT,
  region: process.env.S3_REGION,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
  },
  forcePathStyle: true, 
});


async function getStatsData(startDate = null, endDate = null) {
    let params = [];
    let dateFilterScan = "WHERE DATE(created_at) = CURDATE()"; // Mặc định hôm nay
    let dateFilterFault = "WHERE DATE(h.created_at) = CURDATE()"; // Mặc định hôm nay

    if (startDate && endDate) {
        params = [`${startDate} 00:00:00`, `${endDate} 23:59:59`];
        dateFilterScan = "WHERE created_at BETWEEN ? AND ?";
        dateFilterFault = "WHERE h.created_at BETWEEN ? AND ?";
    }

    const [totalBatch] = await db.execute(`SELECT COUNT(*) as count FROM scan_history ${dateFilterScan}`, params);
    
    const [statusStats] = await db.execute(`
        SELECT is_passed, COUNT(*) as count 
        FROM scan_history 
        ${dateFilterScan} 
        GROUP BY is_passed
    `, params);
    
    const [faultStats] = await db.execute(`
        SELECT f.fault_class, COUNT(*) as count 
        FROM scan_faults f
        JOIN scan_history h ON f.history_id = h.id
        ${dateFilterFault} 
        GROUP BY f.fault_class
    `, params);

    return {
        total: totalBatch[0]?.count || 0,
        passed: statusStats.find(s => s.is_passed === 1)?.count || 0,
        failed: statusStats.find(s => s.is_passed === 0)?.count || 0,
        faultBreakdown: faultStats
    };
}


async function generateAndUploadReport(data) {
  const doc = new PDFDocument();
  const chunks = [];

  // Thu thập dữ liệu PDF vào bộ nhớ (Buffer)
  doc.on('data', (chunk) => chunks.push(chunk));
  
  // Vẽ thông số báo cáo
  doc.fontSize(20).text('Báo cáo thống kê PCB', { align: 'center' });
  doc.fontSize(12).text(`Tổng: ${data.total} | Đạt: ${data.passed} | Lỗi: ${data.failed}`);
  // ... bạn có thể vẽ biểu đồ bằng cách dùng doc.image(...) nếu đã export chart thành ảnh
  doc.end();

  return new Promise((resolve, reject) => {
    doc.on('end', async () => {
      const pdfBuffer = Buffer.concat(chunks);
      const fileName = `reports/report-${Date.now()}.pdf`;

      // Upload lên S3
      await s3.upload({
        Bucket: process.env.AWS_BUCKET_NAME,
        Key: fileName,
        Body: pdfBuffer,
        ContentType: 'application/pdf'
      }).promise();

      // Tạo Pre-signed URL có thời hạn 15 phút (900 giây)
      const url = s3.getSignedUrl('getObject', {
        Bucket: process.env.AWS_BUCKET_NAME,
        Key: fileName,
        Expires: 900
      });

      resolve(url);
    });
  });
}


async function exportReportToS3(stats,startDate = null, endDate = null) {
    const imageWidth = 400;
    
    const doc = new PDFDocument({ margin: 50, size: 'A4' });
    const fontPath = './fonts/Roboto-Black.ttf';
    doc.registerFont('MyFont', fontPath);
    doc.font('MyFont');
    
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    
    doc.fontSize(20).text('BÁO CÁO THỐNG KÊ PCB', { align: 'center' });
    doc.fontSize(12);
    if (startDate && endDate) {
        doc.text(`Từ ngày: ${startDate} đến ngày: ${endDate}`, { align: 'center' });
    } else {
        doc.text(`Báo cáo ngày: ${new Date().toISOString().split('T')[0]}`, { align: 'center' });
    }
    doc.moveDown();
    doc.fontSize(14).text(`Tổng bo mạch: ${stats.total}`);
    doc.text(`Số lượng đạt: ${stats.passed}`);
    doc.text(`Số lượng lỗi: ${stats.failed}`);
    doc.moveDown();
    doc.text('Chi tiết các loại lỗi:');
    
    if (stats.faultBreakdown && stats.faultBreakdown.length > 0) {
        stats.faultBreakdown.forEach(f => {
            doc.text(`- ${f.fault_class || 'Lỗi không xác định'}: ${f.count}`);
        });
    } else {
        doc.text('- Không có lỗi nào được ghi nhận.');
    }

    const chartBuffer = await createChartImage(stats);
    doc.fontSize(16).text('Biểu đồ thống kê lỗi', { align: 'center' });
    doc.image(chartBuffer, { fit: [imageWidth, 300], align: 'center',valign: 'center' });

    doc.end();

    await new Promise((resolve) => doc.on('end', resolve));
    
    const pdfBuffer = Buffer.concat(chunks);
    const fileName = `reports/report-${Date.now()}.pdf`;

    // 3. Upload lên S3 (await trực tiếp)
    await s3Client.send(new PutObjectCommand({
        Bucket: process.env.S3_BUCKET_NAME,
        Key: fileName,
        Body: pdfBuffer,
        ContentType: 'application/pdf'
    }));

    // 4. Tạo URL
    const command = new GetObjectCommand({
        Bucket: process.env.S3_BUCKET_NAME,
        Key: fileName
    });
    
    return await getSignedUrl(s3Client, command, { expiresIn: 900 });
}

async function createChartImage(stats) {
    const width = 600;
    const height = 400;
    const chartJSNodeCanvas = new ChartJSNodeCanvas({ 
        width, height,
        plugins: {
            requireChartJS: [ChartDataLabels] // Đăng ký plugin
        }
    });

    const configuration = {
        type: 'bar',
        data: {
            labels: stats.faultBreakdown.map(f => f.fault_class),
            datasets: [{
                label: 'Số lượng lỗi',
                data: stats.faultBreakdown.map(f => f.count),
                backgroundColor: 'rgba(75, 192, 192, 0.6)'
            }]
        },
        options: {
            plugins: {
                datalabels: {
                    anchor: 'end',
                    align: 'top', 
                    color: '#000', 
                    font: { weight: 'bold' }
                }
            },
            scales: {
                y: { beginAtZero: true }
            }
        },
        plugins: [ChartDataLabels]
    };

    return await chartJSNodeCanvas.renderToBuffer(configuration);
}

// Export đúng tên hàm
module.exports = { getStatsData, exportReportToS3, createChartImage };