import sys
import json
import os
from ultralytics import YOLO

def analyze_pcb(image_path, model_path, output_dir):
    try:
        model = YOLO(model_path)
        
        # Bật save=True để YOLO tự vẽ bounding box và lưu kết quả
        # project và name cấu hình để lưu thẳng vào thư mục mong muốn
        results = model.predict(
            source=image_path, 
            imgsz=640, 
            conf=0.10, 
            save=True, 
            project=output_dir, 
            name="predict_temp", 
            exist_ok=True,
            verbose=False
        )
        
        # Lấy tên file gốc (ví dụ: 17192255.jpg)
        base_filename = os.path.basename(image_path)
        # Đường dẫn file ảnh đã được YOLO vẽ lỗi nằm trong thư mục tạm
        yolo_saved_path = os.path.join(output_dir, "predict_temp", base_filename)
        
        # Di chuyển hoặc đổi tên file đã vẽ ra thư mục gốc để Node.js dễ truy cập công khai
        result_filename = "result_" + base_filename
        final_processed_path = os.path.join(output_dir, result_filename)
        
        if os.path.exists(yolo_saved_path):
            os.rename(yolo_saved_path, final_processed_path)
        
        faults_list = []
        counter = 1
        for result in results:
            for box in result.boxes:
                cls_name = model.names[int(box.cls[0])]
                xyxy = box.xyxy[0].tolist()
                faults_list.append(f"{counter}. {cls_name} found at [X: {int(xyxy[0])}, Y: {int(xyxy[1])}]")
                counter += 1
                
        output = {
            "success": True,
            "processed_image_name": result_filename, # Trả về tên file ảnh mới đã vẽ lỗi
            "faults": faults_list
        }
        print(json.dumps(output))

    except Exception as e:
        print(json.dumps({"success": False, "message": str(e), "faults": []}))

if __name__ == "__main__":
    if len(sys.argv) > 2:
        analyze_pcb(sys.argv[1], sys.argv[2], os.path.dirname(sys.argv[1]))