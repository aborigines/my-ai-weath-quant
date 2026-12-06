# Quant Rotation Desk (`quant_app` — Rust Windows & Linux)

แอปเว็บ/เดสก์ท็อป **Material Design 3** ที่คอมไพล์เป็น **ไฟล์ไบนารี Rust ตัวเดียว** (`rustls` ไม่ต้องลง OpenSSL หรือ Python เพิ่มตอนรันจริง) รวมครบทั้ง 3 กลยุทธ์หลัก พร้อมปุ่มสลับสกุลเงิน **`USD ($)` / `THB (฿)`** (ค่าเริ่มต้น `USD`, บันทึกคุกกี้ `quant_currency` อายุ **30 วัน**) และเก็บแคชราคาแบบ **Monthly Hive CSV** อัตโนมัติ

- **Crypto 6 เหรียญ (4H):** `BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `BNBUSDT`, `XRPUSDT`, `PAXGUSDT`
- **WealthX กองทุนไทย:** `TLUS500-UH-X`, `TLUSNDQ-UH-X`, `TLWORLD-X`, `ONE-GOLD-X-UH`, `TLDEFENSE` (`SHLD`), `SCBSEMI(A)` (`SMH`), พร้อมกองพักเงิน `TLUSGOV` / `TLMMF-A`
- **US ETF:** `VTI`, `QQQ`, `GLD`, `TLT`, `SHLD`, `XLE`, `SGOV` (ค่าเริ่มต้น `Top-2`)

> คู่มือการใช้งานภาษาไทยฉบับเต็ม: [MANUAL.md](MANUAL.md)

---

## ความสามารถหลัก
- **Material Design 3 Dashboard (`http://127.0.0.1:8787`):** กดรันครั้งเดียวเปิดเบราว์เซอร์อัตโนมัติ มีแถบสถานะ `1 USD = XX.XX THB` สดจาก Yahoo Finance (`THB=X`)
- **สลับสกุลเงิน `USD` / `THB` + Cookie 30 วัน:** ค่าเริ่มต้นเป็น `USD` เปลี่ยนหน่วยแสดงผลและช่องกรอกเงินต้น/เป้ากำไรได้ทันทีทั้งหน้าจอ โดยยังคงคำนวณ Backtest ในสกุลฐานเดิมไม่เพี้ยนจากเศษทศนิยม
- **Sync ข้อมูลล่าสุดในคลิกเดียว:** กด **"อัปเดตราคาล่าสุด"** เพื่อดึงแท่งเทียน Binance 4H และ Yahoo Finance Daily + `THB=X` มาเก็บใน `data/` แบบรายเดือน (`klines_YYYY-MM.csv` / `prices_YYYY-MM.csv`)
- **Backtest & สัญญาณรอบปัจจุบัน:** คำนวณผลตอบแทน 4–5 ปี, เส้น Equity Curve, ตารางรายปี, Benchmark, คำนวณเงินต้นเป้าหมาย และสัญญาณซื้อ/ขาย/Switch ในเสี้ยววินาที

---

## วิธี Build และรันบน Windows
1. ติดตั้ง Rust (`rustup`) แล้วเปิด PowerShell ในโฟลเดอร์ `quant_app`:
```powershell
cargo build --release
.\target\release\quant_app.exe
```
หรือรันผ่านสคริปต์ (เช็ก Cargo และสร้าง binary ให้อัตโนมัติถ้ายังไม่มี):
```powershell
.\run_windows.ps1
```

---

## วิธี Build และรันบน Linux (Desktop หรือ VPS)
ใช้ Pure Rust (`rustls-tls`) — ไม่ต้องลง `openssl-dev` หรือ `pkg-config`:
```bash
# 1. Build (ติดตั้ง rustup จาก https://rustup.rs ถ้ายังไม่มี)
cargo build --release

# 2. รันบนเครื่อง Desktop (เปิดเบราว์เซอร์ให้อัตโนมัติ)
./target/release/quant_app

# 3. รันบน Linux VPS / Server แบบไม่เปิดเบราว์เซอร์ (เปิดให้เครื่องอื่นเข้าผ่าน IP/Tunnel)
./target/release/quant_app --host 0.0.0.0 --port 8787 --no-browser --data-dir /opt/quant_app/data
```
หรือรันด้วย `./run_linux.sh`

### ตัวอย่าง `systemd` Service (รันค้างบน Linux Server ตลอด 24 ชม.)
```ini
[Unit]
Description=Quant Rotation Desk (Rust)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/quant_app
ExecStart=/opt/quant_app/quant_app --host 0.0.0.0 --port 8787 --no-browser --data-dir /opt/quant_app/data
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

---

## API Endpoints
- `GET /` — หน้า Dashboard Material Design 3 HTML (ฝังใน binary)
- `GET /api/health` — สถานะ OS/Arch, จำนวนไฟล์ Hive CSV และเรตล่าสุด `usd_thb` / `usd_thb_date`
- `GET /api/fx?fresh=false` — เรต `USD/THB` ล่าสุด (`THB=X`) จาก Yahoo Finance / Hive CSV
- `GET /api/crypto?capital=1000&top_k=2&rebal_days=7&leverage=1.0&fresh=false` — Backtest & สัญญาณ Crypto 6 เหรียญ (4H)
- `GET /api/wealthx?capital=35000&top_k=1&cash_fund=TLUSGOV&rmf=false&fresh=false` — Backtest & สัญญาณ WealthX กองทุนไทย
- `GET /api/etf?capital=1000&top_k=2&fresh=false` — Backtest & สัญญาณ US ETF

---

## โหมด WebAssembly + Cloudflare Pages + Read-Only `quant.sqlite` บน R2 (แยก Code กับ Data)
สำหรับ Deploy บน Cloud ฟรีแบบ Private (อ่านจาก Cloudflare R2 `quant.sqlite` ด้วย `ETag`/`304`, ค้นหาด้วย SQLite WASM + คำนวณ Backtest ด้วย Rust WASM `quant_wasm.wasm`):

```powershell
# 1. Build Rust WASM (525.89 KB) ลง cloudflare/public/quant_wasm.wasm
.\build_wasm.ps1

# 2. สร้างและอัปเดต quant.sqlite (~2.11 MB gzipped) แล้วอัปโหลดขึ้น Cloudflare R2
npx wrangler r2 bucket create quant-rotation-data
.\sync_r2.ps1 -Seed -Upload -Bucket quant-rotation-data

# 3. Deploy เว็บ + Functions ขึ้น Cloudflare Pages
cd cloudflare
npx wrangler pages deploy public
```

- ล็อกเข้าใช้คนเดียวได้ 2 แบบ: เปิด **Cloudflare Zero Trust Access (OTP อีเมล)** หรือตั้ง Secret `QUANT_PASSWORD` (`cloudflare/functions/_middleware.js`)
