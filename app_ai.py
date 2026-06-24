import sys
import json
import os
from flask import Flask, request, jsonify
from ultralytics import YOLO
import cv2

app = Flask(__name__)

# 🎯 NẠP MODEL SẴN VÀO GPU (CUDA) MỘT LẦN DUY NHẤT KHI KHỞI ĐỘNG
MODEL_PATH = "best.pt"
try:
    # .to("cuda") đảm bảo PyTorch ép mô hình chạy trên RTX 5070 của bạn
    model = YOLO(MODEL_PATH).to("cuda")
    print(f"[AI READY] Đã nạp thành công mô hình YOLOv10 lên GPU CUDA!")
except Exception as e:
    print(f"[CẢNH BÁO] Không nạp được GPU, chuyển sang CPU: {str(e)}")
    model = YOLO(MODEL_PATH)

@app.route('/predict', methods=['POST'])
def predict():
    if 'image_path' not in request.json:
        return jsonify({"success": False, "message": "Thiếu đường dẫn ảnh"}), 400
        
    image_path = request.json['image_path']
    
    # Thực hiện nhận diện siêu tốc bằng GPU
    results = model(image_path)
    result = results[0]
    
    faults = []
    # Đoạn này xử lý logic trích xuất tọa độ lỗi của bạn 
    # (Hãy điều chỉnh cho khớp với logic trong file detect.py cũ của bạn)
    for box in result.boxes:
        cls_id = int(box.cls[0].item())
        label = result.names[cls_id]
        confidence = float(box.conf[0].item())
        xyxy = box.xyxy[0].tolist()
        
        faults.append({
            "label": label,
            "confidence": confidence,
            "box": xyxy
        })
        
    # Tạo ảnh đã vẽ bounding box (nếu hệ thống của bạn có lưu ảnh kết quả)
    processed_image_name = "processed_" + os.path.basename(image_path)
    processed_image_path = os.path.join("uploads", processed_image_name)
    result.save(filename=processed_image_path)
    
    return jsonify({
        "success": True,
        "processed_image_name": processed_image_name,
        "faults": faults
    })

if __name__ == '__main__':
    # Chạy cục bộ tại cổng 5000
    app.run(host='127.0.0.1', port=5000, debug=False)