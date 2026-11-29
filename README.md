# WiFiRemote — Home Data Compression Proxy & Lite Browser (PWA)

Ứng dụng giúp bạn **lướt web qua máy chủ đặt tại nhà (Wi-Fi nhà)** để nén ảnh, chặn quảng cáo và tối ưu trang web trước khi gửi về điện thoại — giúp **tiết kiệm 30–85% dung lượng 4G/5G**.

## Tính năng chính
- **3 chế độ nén linh hoạt:**
  - **Cân bằng:** Giữ giao diện web, nén toàn bộ ảnh sang WebP (720px, 45%), chặn quảng cáo & tracker.
  - **Siêu tiết kiệm:** Tắt script/video/font nặng, nén ảnh mạnh (480px, 28%), tùy chọn ảnh đen trắng.
  - **Chỉ đọc chữ:** Chỉ trích xuất nội dung văn bản (tiết kiệm 85–95% dung lượng).
- **Thống kê trực tiếp:** Theo dõi dung lượng gốc, dung lượng thực tế qua 4G và số quảng cáo đã chặn.
- **PWA cho điện thoại:** Mở trên Chrome (Android) hoặc Safari (iOS) rồi chọn **Thêm vào màn hình chính** để dùng như app riêng.
- **Bảo mật:** Hỗ trợ mã PIN (`ACCESS_PIN`) và chặn truy cập IP nội bộ (SSRF protection).

## 1. Chạy thử trên máy tính ở nhà
```powershell
npm.cmd install
node server.js
```
Mở trình duyệt tại: `http://localhost:3456`

### Chạy kèm mã PIN bảo mật (khuyên dùng khi mở ra Internet)
```powershell
$env:ACCESS_PIN="123456"; node server.js
```

## 2. Cách dùng khi đang ở ngoài đường (4G/5G)

### Cách 1: Dùng Tailscale (Riêng tư nhất, miễn phí, không cần mở port router)
1. Cài **Tailscale** trên máy tính ở nhà và trên điện thoại (đăng nhập cùng 1 tài khoản).
2. Khi ra ngoài dùng 4G, bật Tailscale trên điện thoại.
3. Mở địa chỉ `http://<IP-Tailscale-máy-nhà>:3456` trên trình duyệt điện thoại và thêm ra màn hình chính.

### Cách 2: Dùng Cloudflare Tunnel (Không cần cài app VPN trên điện thoại)
1. Cài `cloudflared` trên máy tính ở nhà.
2. Chạy lệnh:
   ```powershell
   cloudflared tunnel --url http://localhost:3456
   ```
3. Mở link `https://xxxx.trycloudflare.com` trên điện thoại (nhớ đặt `ACCESS_PIN` để chỉ mình bạn dùng).
