# คู่มือการใช้งาน Quant Rotation Desk (`quant_app` — Rust + Material Design 3)

คู่มือฉบับสมบูรณ์สำหรับโปรแกรม **Quant Rotation Desk** ที่รวมระบบคำนวณโมเมนตัมและ Backtest ทั้ง 3 ตลาดไว้ในไฟล์ไบนารี Rust ตัวเดียว รันได้ทั้ง **Windows** และ **Linux** (ใช้ `rustls` ไม่ต้องติดตั้ง Python หรือ OpenSSL เพื่อรัน)

---

## 1. ภาพรวมระบบและผลลัพธ์ล่าสุด

ตัวโปรแกรมคำนวณตรงกับชุดสคริปต์ Python ทุกตัวเลข พร้อมเก็บฐานข้อมูลราคาลงโฟลเดอร์ `quant_app/data/` แบบ **Monthly Hive CSV**:

| แท็บในแอป | สินทรัพย์ที่รองรับ | ค่าเริ่มต้น | ผล Backtest ล่าสุดที่ตรวจสอบแล้ว | สัญญาณล่าสุด (`2026-12-04`) |
|---|---|---|---|---|
| **Crypto 6 เหรียญ (4H)** | `BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `BNBUSDT`, `XRPUSDT`, `PAXGUSDT` | `$1,000`, `Top-2`, ปรับทุก `7` วัน, `Spot 1.0x` | `$8,484.34` (`ROI +748.4%`, สลับ `330` รอบ) | ถือเงินสด `USDT 100%` (`BTC <= EMA200`) |
| **WealthX กองทุนไทย** | `TLUS500-UH-X`, `TLUSNDQ-UH-X`, `TLWORLD-X`, `ONE-GOLD-X-UH`, `TLDEFENSE` (`SHLD`), `SCBSEMI(A)` (`SMH`) | `35,000 THB`, `Top-1`, พักเงิน `TLUSGOV` | `88,003.74 บ.` (`ROI +151.4%`, `CAGR +20.6%/ปี`) | **`TLDEFENSE 100%`** (`SHLD +1.7%`) |
| **US ETF** | `VTI`, `QQQ`, `GLD`, `TLT`, `SHLD`, `XLE`, `SGOV` | `$1,000`, `Top-2` | `$2,736.31` (`ROI +173.6%`, `CAGR +22.7%/ปี`) | **`XLE 50% + SHLD 50%`** |

---

## 2. การใช้งาน Material Design 3 UI และระบบสกุลเงิน USD / THB

### ส่วนประกอบบนแถบด้านบน (M3 Top App Bar)
1. **FX Assist Chip (`1 USD = XX.XX THB`):** แสดงเรต `USD/THB` จริงจากข้อมูล `THB=X` ล่าสุด (ดึงผ่าน `/api/health` และ `/api/fx`)
2. **ปุ่มสลับสกุลเงิน (`USD ($)` | `THB (฿)` — M3 Segmented Button):**
   - **ค่าเริ่มต้น (Default):** **`USD`** (กรณีเข้าใช้งานครั้งแรกหรือยังไม่มีคุกกี้)
   - **การจำค่าผ่าน Cookie:** บันทึกในเบราว์เซอร์ชื่อคุกกี้ **`quant_currency`** โดยกำหนดอายุ **`30 วัน`** (`max-age=2592000`, `SameSite=Lax`) และรีเฟรชอายุเป็น 30 วันทุกครั้งที่กดสลับสกุลเงิน
   - **การแปลงค่าแบบทันที (Zero-Drift):** เมื่อสลับ `USD ↔ THB` ระบบจะแปลงค่าแสดงผลทันทีทั่วทั้งหน้าจอ ได้แก่ ช่องกรอก `ทุนพอร์ต` และ `เป้ากำไร/วัน`, แบนเนอร์คำแนะนำรอบนี้, การ์ด KPI, กราฟ Equity Curve, คอลัมน์ราคาในตาราง Momentum, ตารางผลตอบแทนรายปี, ตาราง Benchmark และเครื่องคิดเลขเงินต้น
   - **ความแม่นยำของตัวเลข:** ภายในโค้ดยังคงเก็บค่าพารามิเตอร์ตั้งต้นในสกุลฐานของแต่ละ Engine (`Crypto`/`US ETF` = `USD`, `WealthX` = `THB`) และจะเขียนทับค่าฐานเฉพาะเมื่อผู้ใช้พิมพ์แก้ไขตัวเลขในช่องกรอกด้วยตัวเอง ทำให้การกดสลับ `USD ↔ THB` ไปมาหลายรอบไม่เกิดความคลาดเคลื่อนจากการปัดเศษ
3. **ปุ่ม `อัปเดตราคาล่าสุด` (M3 Tonal Sync Button):** ดึงข้อมูลราคาใหม่ล่าสุดจาก Binance (`4h`) และ Yahoo Finance (`1d` รวมถึง `THB=X` ถ้าอยู่แท็บ Crypto/ETF) มาบันทึกลงแคช Hive CSV แล้วคำนวณใหม่ทันที

### แถบแท็บกลยุทธ์ (M3 Primary Tabs)
- เลือกสลับระหว่าง **Crypto 6 เหรียญ (4H)**, **WealthX กองทุนไทย**, และ **US ETF** ได้จากแท็บด้านบน (มีเส้นขีดสีน้ำเงิน Material ด้านล่างแท็บที่เลือกอยู่)

---

## 3. วิธีติดตั้ง Build และรันใช้งาน

### บน Windows
วิธีที่ง่ายที่สุดคือรันผ่านสคริปต์ PowerShell ในโฟลเดอร์ `quant_app`:
```powershell
cd quant_app
.\run_windows.ps1
```
*(สคริปต์จะเพิ่ม `%USERPROFILE%\.cargo\bin` เข้า `PATH`, สั่ง `cargo build --release` ให้อัตโนมัติถ้ายังไม่มี `quant_app.exe`, แล้วเปิดหน้าเว็บ `http://127.0.0.1:8787`)*

หรือรันไบนารีโดยตรง:
```powershell
.\target\release\quant_app.exe
```

### บน Linux (Desktop และ VPS)
โปรเจกต์คอมไพล์ด้วย Pure Rust (`rustls-tls`) จึงไม่ต้องลง `openssl-dev` หรือ `pkg-config`:
```bash
cd quant_app
./run_linux.sh
```
สำหรับเครื่อง **Linux VPS / Headless Server** (ไม่เปิดเบราว์เซอร์ และรับการเชื่อมต่อจากภายนอก/Reverse Proxy):
```bash
./target/release/quant_app --host 0.0.0.0 --port 8787 --no-browser --data-dir /opt/quant_app/data
```

#### ตัวอย่างการทำ `systemd` Service บน Linux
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

### พารามิเตอร์บรรทัดคำสั่ง (CLI Flags)
| Flag | ค่าเริ่มต้น | ความหมาย |
|---|---|---|
| `--host` | `127.0.0.1` | IP ที่ Bind เซิร์ฟเวอร์ (ใช้ `0.0.0.0` บน VPS) |
| `--port` | `8787` | พอร์ต HTTP Web Server |
| `--no-browser` | `false` | ปิดการเปิดเบราว์เซอร์อัตโนมัติเมื่อเริ่มโปรแกรม |
| `--data-dir` | `data` | โฟลเดอร์เก็บไฟล์ราคา Monthly Hive CSV |

---

## 4. API Endpoints และโครงสร้างแคช Monthly Hive CSV

### HTTP API ของ `quant_app`
- `GET /` — ส่งหน้า HTML Material Design 3 (ฝังรวมในไฟล์ไบนารีผ่าน `include_str!`)
- `GET /api/health` — คืน JSON สถานะ `os`, `arch`, จำนวนไฟล์พาร์ทิชันแต่ละตลาด และเรตล่าสุด `usd_thb` / `usd_thb_date`
- `GET /api/fx?fresh=false` — คืน `{ "usd_thb": ..., "date": "..." }` จาก `THB=X` (ถ้าใส่ `fresh=true` จะดึงล่าสุดจาก Yahoo Finance)
- `GET /api/crypto?capital=1000&top_k=2&rebal_days=7&leverage=1.0&fresh=false` — รันกลยุทธ์ Crypto 4H
- `GET /api/wealthx?capital=35000&top_k=1&cash_fund=TLUSGOV&rmf=false&fresh=false` — รันกลยุทธ์ WealthX กองทุนไทย
- `GET /api/etf?capital=1000&top_k=2&fresh=false` — รันกลยุทธ์ US ETF

### โครงสร้างโฟลเดอร์แคช `quant_app/data/`
- `quant_app/data/crypto/interval=4h/year=YYYY/month=MM/klines_YYYY-MM.csv`
- `quant_app/data/wealthx/interval=1d/year=YYYY/month=MM/prices_YYYY-MM.csv`
- `quant_app/data/etf/interval=1d/year=YYYY/month=MM/prices_YYYY-MM.csv`

---

## 5. โหมด WebAssembly + Cloudflare R2 (`quant.sqlite` Read-Only + SQLite Search)

โหมดนี้ **แยกไฟล์แอป (`cloudflare/public/`) ออกจากไฟล์ข้อมูล (`quant.sqlite`)** ตามหลัก Single Writer / Many Readers:
- **ฝั่งแอปบน Cloudflare Pages:** ใช้ `quant_wasm.wasm` (`525.89 KB`) + `sql.js` (SQLite WASM) โหลด `quant.sqlite` (`7.79 MB` raw / `2.11 MB` gzipped) แบบ Read-Only ผ่าน `GET /api/db` (รองรับ `ETag` / `304 Not Modified` และแคชใน IndexedDB)
- **แท็บที่ 4 `ค้นหาข้อมูล (SQLite Search)`:** กรองตามตลาด, สัญลักษณ์, ช่วงวันที่, เรียงตามแกว่งแรงสุด และมี Advanced Read-Only `SELECT` Console พร้อม Preset 3 ปุ่ม
- **Privacy:** ตัว R2 ไม่มี Public URL และสามารถล็อกทั้งหน้าเว็บ + `/api/db` ด้วย **Cloudflare Access** หรือตั้งรหัสผ่านใน Secret `QUANT_PASSWORD` ([_middleware.js](cloudflare/functions/_middleware.js))

### ขั้นตอนสร้าง `quant.sqlite`, Sync และ Deploy ขึ้น Cloudflare
1. Build ไฟล์ WASM:
   ```powershell
   .\build_wasm.ps1
   ```
2. แปลง Hive CSV เข้า `quant.sqlite` + ดึงแท่งใหม่ + อัปโหลดขึ้น Cloudflare R2:
   ```powershell
   .\sync_r2.ps1 -Seed -Upload -Bucket quant-rotation-data
   ```
3. Deploy เว็บ (`cloudflare/public/` + `cloudflare/functions/`) ขึ้น Cloudflare Pages:
   ```powershell
   cd cloudflare
   npx wrangler pages deploy public
   ```

---

## 6. การแก้ปัญหาเบื้องต้น (Troubleshooting)

1. **คอมไพล์ `cargo build --release` บน Windows แล้วติดล็อกไฟล์ `quant_app.exe`:**
   - ปิดหน้าต่าง/โปรเซส `quant_app.exe` ที่เปิดค้างอยู่ก่อน (`Stop-Process -Name quant_app -Force`) แล้วค่อย Build ใหม่
2. **เรต `USD/THB` หรือกราฟราคายังไม่อัปเดตเป็นวันล่าสุด:**
   - สำหรับโหมด Native: กดปุ่ม **`อัปเดตราคาล่าสุด`** ที่มุมขวาบน เพื่อดึงทั้งราคาตลาดและ `THB=X` ใหม่พร้อมกัน
   - สำหรับโหมด Cloudflare R2: รัน `.\sync_r2.ps1 -Upload` (หรือรอ Cron) แล้วกดปุ่ม **`ซิงก์ฐานข้อมูล (R2)`** บนหน้าเว็บ
3. **ต้องการรีเซ็ตสกุลเงินกลับเป็นค่าเริ่มต้น (`USD`):**
   - กดเลือกปุ่ม **`USD ($)`** บนแถบด้านบน (คุกกี้จะอัปเดตเป็น `USD` และต่ออายุ 30 วันทันที) หรือลบคุกกี้ชื่อ `quant_currency` ในเบราว์เซอร์แล้วรีเฟรชหน้า
