import os
from flask import Flask, request, jsonify
from ultralytics import YOLO
import torch

# 🔥 ÉP TẮT BỘ CHỌN ENGINE CUDNN ĐỂ TRÁNH LỖI PHÉP TOÁN TÊN TESLA V100
torch.backends.cudnn.enabled = True
torch.backends.cudnn.benchmark = False
torch.backends.cudnn.deterministic = True

app = Flask(__name__)

# Tự động nạp mô hình lên RAM/VRAM GPU CUDA
device = "cuda" if torch.cuda.is_available() else "cpu"
model = YOLO("best.pt").to(device)
print(f"[AI READY] Đã nạp thành công mô hình YOLOv10 lên GPU: {device.upper()}")

@app.route('/predict', methods=['POST'])
def predict():
    data = request.get_json()
    if not data or 'image_path' not in data:
        return jsonify({"success": False, "message": "Thiếu đường dẫn image_path"}), 400

    image_path = data['image_path']
    
    if not os.path.exists(image_path):
        return jsonify({"success": False, "message": f"Không tìm thấy file ảnh tại: {image_path}"}), 404

    try:
        # 🚀 CHẠY INFERENCE TRÊN GPU TESLA V100 (Ngưỡng tự tin 25%)
        results = model(image_path, conf=0.25)
        
        filename = os.path.basename(image_path)
        processed_image_name = f"processed_{filename}"
        
        upload_dir = os.path.dirname(image_path) 
        save_path = os.path.join(upload_dir, processed_image_name)

        faults_detected = []
        boxes = results[0].boxes
        
        # Kiểm tra nếu phát hiện thấy vết lỗi bo mạch
        if boxes is not None and len(boxes) > 0:
            # Lưu ảnh đã vẽ sẵn ô bọc lỗi (Bounding Box) vào thư mục uploads
            results[0].save(filename=save_path)
            
            for box in boxes:
                cls_id = int(box.cls[0].item())
                class_name = model.names[cls_id]
                confidence = float(box.conf[0].item())
                bbox = [float(coord) for coord in box.xyxy[0].tolist()]

                # Nạp thông tin lỗi vào mảng cấu trúc chuẩn
                faults_detected.append({
                    "class": class_name,
                    "confidence": round(confidence, 2),
                    "bbox": bbox
                })
            write_status = f"Tìm thấy {len(faults_detected)} lỗi. Đã xuất file vẽ: {processed_image_name}"
        else:
            # Nếu mạch sạch không lỗi, giữ nguyên ảnh gốc để Node.js đỡ tốn dung lượng sinh file mới
            processed_image_name = filename
            write_status = "Mạch hoàn hảo (Passed)."

        print(f"[AI RUN] {filename} -> {write_status}")

        # 🎯 TRẢ VỀ JSON KHỚP KHÍT 100% VỚI ĐẦU ĐỌC CỦA SERVER.JS
        return jsonify({
            "success": True,
            "processed_image_name": processed_image_name,
            "faults": faults_detected
        })

    except Exception as e:
        print(f"[AI CRASH] Lỗi xử lý: {str(e)}")
        return jsonify({"success": False, "message": f"Lỗi xử lý AI: {str(e)}"}), 500

if __name__ == '__main__':
    # Chạy trên localhost nội bộ cổng 5000
    app.run(host='127.0.0.1', port=5000, debug=False)