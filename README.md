# My AI Wealth Quant Suite

ชุดเครื่องมือ **Dual Momentum Rotation** แบบข้ามสินทรัพย์ พร้อม **Rust Desktop/Web App (`quant_app`)**, **WebAssembly (`quant_wasm.wasm`) + SQLite WASM** สำหรับขึ้น **Cloudflare Pages + R2**, และ **Python DuckDB CLI** (เก็บข้อมูลแบบ Monthly Hive CSV — ไม่ต้องติดตั้ง `pandas` หรือ `pyarrow`)

---

## โครงสร้างโปรเจกต์

| โฟลเดอร์ / ไฟล์ | รายละเอียด | คู่มือภาษาไทย |
|---|---|---|
| `quant_app/` | แอป Rust (Windows & Linux) Material Design 3 + สลับสกุล `USD`/`THB` (Cookie 30 วัน) + ชุด WebAssembly & Cloudflare R2 (`quant.sqlite`) | [quant_app/MANUAL.md](quant_app/MANUAL.md) |
| `crypto_quant/` | กลยุทธ์ Crypto Spot Momentum Rotation 6 เหรียญ (`BTC`, `ETH`, `SOL`, `BNB`, `XRP`, `PAXG`) แท่ง 4H Binance + Cross Margin `1.5x` | [crypto_quant/MANUAL.md](crypto_quant/MANUAL.md) |
| `wealthx_quant/` | กลยุทธ์กองทุนรวมไทย WealthX (`TLUS500-UH-X`, `TLUSNDQ-UH-X`, `TLWORLD-X`, `ONE-GOLD-X-UH`, `TLDEFENSE`, `SCBSEMI(A)`, พักเงิน `TLUSGOV`/`TLMMF-A`) คำนวณเป็นเงินบาทจริงรวมค่าธรรมเนียมและอัตราแลกเปลี่ยน `THB=X` | [wealthx_quant/MANUAL.md](wealthx_quant/MANUAL.md) |
| `etf_quant/` | กลยุทธ์ US ETF Dual Momentum (`VTI`, `QQQ`, `GLD`, `TLT`, `SHLD`, `XLE`, `SGOV`) ด้วย Total Return (`adj_close`) | [etf_quant/MANUAL.md](etf_quant/MANUAL.md) |
| `.agents/skills/` | Agent Skills สำหรับทั้ง 4 โมดูล | — |
| `GEMINI.md` | กฎการใช้คำศัพท์ทางการเงินภาษาไทย | — |

---

## วิธีเริ่มต้นใช้งาน (Quickstart)

### 1. รันแอป Rust Desktop/Web (`quant_app`)
```powershell
# Windows
cd quant_app
.\run_windows.ps1
```
```bash
# Linux Desktop / VPS
cd quant_app
./run_linux.sh
```

### 2. Deploy แบบ Private บน Cloudflare Pages + R2 (`quant.sqlite` + SQLite WASM + Rust WASM)
```powershell
cd quant_app

# 1) Build Rust WebAssembly (quant_wasm.wasm)
.\build_wasm.ps1

# 2) สร้าง R2 bucket (ทำครั้งแรกครั้งเดียว) แล้วซิงก์ + อัปโหลด quant.sqlite
npx wrangler r2 bucket create quant-rotation-data
.\sync_r2.ps1 -Seed -Upload -Bucket quant-rotation-data

# 3) Deploy ขึ้น Cloudflare Pages
cd cloudflare
npx wrangler pages deploy public
```
*(เปิดโหมด Private ด้วย **Cloudflare Zero Trust Access** หรือตั้งรหัสผ่านใน Secret `QUANT_PASSWORD` ได้ใน `quant_app/cloudflare/functions/_middleware.js`)*

### 3. รันผ่าน Python CLI (ต้องมี `duckdb`: `python -m pip install duckdb`)
```powershell
python crypto_quant/rotation_signal.py --fresh --capital 1000
python wealthx_quant/wealthx_signal.py --fresh --capital 35000 --cash-fund TLUSGOV
python etf_quant/etf_rotation.py --fresh --capital 1000 --top-k 2
```

---

## License
Licensed under the **Apache License 2.0** — see [LICENSE](LICENSE).
