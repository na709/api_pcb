# Sử dụng Image nền chính thức hỗ trợ CUDA 12.4.1 trên Ubuntu 22.04 từ NVIDIA
FROM nvidia/cuda:12.4.1-runtime-ubuntu22.04

# Tránh các bảng hỏi tương tác gây treo quá trình build
ENV DEBIAN_FRONTEND=noninteractive

# Cài đặt các công cụ hệ thống, Python3, pip và thư viện đồ họa cho OpenCV
RUN apt-get update && apt-get install -y \
    curl \
    python3 \
    python3-pip \
    libgl1-mesa-glx \
    libglib2.0-0 \
    && curl -fsSL https://deb.nodesource.com/setup_18.x | bash - \
    && apt-get install -y nodejs \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Thiết lập thư mục làm việc trong Container
WORKDIR /app

# Copy và cài đặt thư viện Node.js trước để tối ưu cache
COPY package*.json ./
RUN npm install --production

# Copy và cài đặt thư viện Python (Bản PyTorch tương thích CUDA 12)
COPY requirements.txt ./
RUN pip3 install --no-cache-dir -r requirements.txt

# Copy toàn bộ mã nguồn còn lại (gồm server.js, detect.py, file .pt...) vào Container
COPY . .

# Mở cổng 3000 để App Flutter kết nối
EXPOSE 3000

# Lệnh khởi chạy server khi container bắt đầu chạy
CMD ["node", "server.js"]