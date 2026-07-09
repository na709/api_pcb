import os
from flask import Flask, request, jsonify
from ultralytics import YOLO
import torch
import logging

app = Flask(__name__)

logging.basicConfig(
    level=logging.INFO,
    format='[%(asctime)s] [%(levelname)s] [%(name)s] %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S'
)

device = "cuda" if torch.cuda.is_available() else "cpu"
if device == "cuda":
    torch.backends.cudnn.enabled = True
    torch.backends.cudnn.benchmark = False
    torch.backends.cudnn.deterministic = True
logging.info(f"Cấu hình thiết bị: {device.upper()}")

# Nạp mô hình lên thiết bị
model = YOLO("best.pt") 
logging.info(f"Đã nạp mô hình lên thiết bị: {device.upper()}")


@app.route('/predict', methods=['POST'])
def predict():
    data = request.get_json()
    if not data or 'image_path' not in data:
        return jsonify({"success": False, "message": "Thiếu đường dẫn image_path"}), 400

    image_path = data['image_path']
    
    if not os.path.exists(image_path):
        logging.warning(f"Yêu cầu xử lý file không tồn tại: {image_path}")
        return jsonify({"success": False, "message": f"Không tìm thấy file: {image_path}"}), 404

    try:
        results = model.predict(image_path, conf=0.25, device=device)
        
        filename = os.path.basename(image_path)
        upload_dir = os.path.dirname(image_path) 
        
        # Luôn định nghĩa tên ảnh kết quả
        processed_image_name = f"processed_{filename}"
        save_path = os.path.join(upload_dir, processed_image_name)

        faults_detected = []
        boxes = results[0].boxes
        
        if boxes is not None and len(boxes) > 0:
            for box in boxes:
                cls_id = int(box.cls[0].item())
                faults_detected.append({
                    "class": model.names[cls_id],
                    "confidence": round(float(box.conf[0].item()), 2),
                    "bbox": [float(coord) for coord in box.xyxy[0].tolist()]
                })
            # Lưu ảnh có box lỗi
            results[0].save(filename=save_path)
        else:
            import shutil
            shutil.copyfile(image_path, save_path)
            processed_image_name = processed_image_name

        num_faults = len(faults_detected)
        is_passed = (num_faults == 0)

        return jsonify({
            "success": True,
            "processed_image_name": processed_image_name,
            "faults": faults_detected,
            "fault_count": num_faults,
            "is_passed": is_passed
        })

    except Exception as e:
        logging.error(f"Lỗi nghiêm trọng khi xử lý file '{image_path}'", exc_info=True)
        return jsonify({"success": False, "message": f"Lỗi xử lý AI: {str(e)}"}), 500

if __name__ == '__main__':
    logging.info("Khởi động Flask server cho AI service...")
    app.run(host='0.0.0.0', port=5000, debug=False)