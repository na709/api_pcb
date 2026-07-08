import os
from flask import Flask, request, jsonify
from ultralytics import YOLO
import torch

app = Flask(__name__)

device = "cuda" if torch.cuda.is_available() else "cpu"


if device == "cuda":
    torch.backends.cudnn.enabled = True
    torch.backends.cudnn.benchmark = False
    torch.backends.cudnn.deterministic = True
    print("[SYSTEM] Cấu hình GPU đã được thiết lập.")
else:
    print("[SYSTEM] Không tìm thấy GPU, chuyển sang sử dụng CPU (RAM).")

# Nạp mô hình lên thiết bị
model = YOLO("best.pt") 

print(f"[AI READY] Đã nạp mô hình lên thiết bị: {device.upper()}")

@app.route('/predict', methods=['POST'])
def predict():
    data = request.get_json()
    if not data or 'image_path' not in data:
        return jsonify({"success": False, "message": "Thiếu đường dẫn image_path"}), 400

    image_path = data['image_path']
    
    if not os.path.exists(image_path):
        return jsonify({"success": False, "message": f"Không tìm thấy file: {image_path}"}), 404

    try:
        results = model.predict(image_path, conf=0.25, device=device)
        
        filename = os.path.basename(image_path)
        processed_image_name = f"processed_{filename}"
        upload_dir = os.path.dirname(image_path) 
        save_path = os.path.join(upload_dir, processed_image_name)

        faults_detected = []
        boxes = results[0].boxes
        
        if boxes is not None and len(boxes) > 0:
            results[0].save(filename=save_path)
            
            for box in boxes:
                cls_id = int(box.cls[0].item())
                class_name = model.names[cls_id]
                confidence = float(box.conf[0].item())
                bbox = [float(coord) for coord in box.xyxy[0].tolist()]

                faults_detected.append({
                    "class": class_name,
                    "confidence": round(confidence, 2),
                    "bbox": bbox
                })
            write_status = f"Tìm thấy {len(faults_detected)} lỗi."
        else:
            processed_image_name = filename
            write_status = "Mạch hoàn hảo (Passed)."

        print(f"[AI RUN] {filename} -> {write_status} (Mode: {device.upper()})")

        return jsonify({
            "success": True,
            "processed_image_name": processed_image_name,
            "faults": faults_detected
        })

    except Exception as e:
        print(f"[AI CRASH] Lỗi xử lý: {str(e)}")
        return jsonify({"success": False, "message": f"Lỗi xử lý AI: {str(e)}"}), 500

if __name__ == '__main__':
    app.run(host='127.0.0.1', port=5000, debug=False)