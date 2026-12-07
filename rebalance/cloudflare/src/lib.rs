use hmac::{Hmac, Mac};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::sync::OnceLock;
use worker::*;

type HmacSha256 = Hmac<Sha256>;

const COOKIE_NAME: &str = "quant_auth";
const MAX_AGE_SEC: u64 = 30 * 24 * 60 * 60; // 30 days
const DB_OBJECT_KEY: &str = "quant.sqlite";
const MARKETS_JSON: &str = include_str!("../../config/markets.json");

#[derive(Deserialize)]
struct LoginBody {
    #[serde(default)]
    password: String,
}

fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn sha256_bytes(text: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hasher.finalize().into()
}

fn constant_time_secret_equal(a: &str, b: &str) -> bool {
    let da = sha256_bytes(a);
    let db = sha256_bytes(b);
    let mut diff = 0u8;
    for i in 0..32 {
        diff |= da[i] ^ db[i];
    }
    diff == 0
}

fn sign_token(secret: &str, payload: &str) -> Result<String> {
    let mut mac = HmacSha256::new_from_slice(secret.as_bytes())
        .map_err(|e| Error::RustError(format!("HMAC key error: {e}")))?;
    mac.update(payload.as_bytes());
    let sig = mac.finalize().into_bytes();
    Ok(format!("{payload}.{}", hex::encode(sig)))
}

fn verify_token(secret: &str, token: &str) -> bool {
    let Some((payload, _)) = token.rsplit_once('.') else {
        return false;
    };
    let Ok(exp_ts) = payload.parse::<u64>() else {
        return false;
    };
    let now_ms = Date::now().as_millis();
    if now_ms > exp_ts {
        return false;
    }
    match sign_token(secret, payload) {
        Ok(expected) => constant_time_secret_equal(token, &expected),
        Err(_) => false,
    }
}

fn get_cookie(req: &Request, name: &str) -> String {
    let raw = req.headers().get("Cookie").ok().flatten().unwrap_or_default();
    for part in raw.split(';') {
        if let Some((k, v)) = part.split_once('=') {
            if k.trim() == name {
                return percent_decode(v.trim());
            }
        }
    }
    String::new()
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex_str) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex_str, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn login_html(err_msg: Option<&str>) -> String {
    let err_block = match err_msg {
        Some(msg) if !msg.is_empty() => {
            format!(r#"<div class="err">{}</div>"#, escape_html(msg))
        }
        _ => String::new(),
    };
    format!(
        r#"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Rebalance Quant - Private Login</title>
  <style>
    body {{
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #F3F6FC;
      font-family: system-ui, "Segoe UI", sans-serif;
      color: #1F1F1F;
    }}
    .card {{
      width: min(390px, 92vw);
      background: #FFFFFF;
      border: 1px solid #DDE3EA;
      border-radius: 20px;
      padding: 28px 26px;
      box-shadow: 0 2px 6px 2px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.10);
    }}
    h1 {{ margin: 0 0 6px; font-size: 1.25rem; }}
    p {{ margin: 0 0 18px; font-size: 0.86rem; color: #5F6368; }}
    input {{
      width: 100%;
      box-sizing: border-box;
      height: 44px;
      padding: 0 12px;
      border: 1px solid #C4C7C5;
      border-radius: 10px;
      font-size: 0.95rem;
      margin-bottom: 14px;
    }}
    input:focus {{ outline: none; border-color: #0B57D0; box-shadow: 0 0 0 1px #0B57D0; }}
    button {{
      width: 100%;
      height: 42px;
      border: none;
      border-radius: 20px;
      background: #0B57D0;
      color: #fff;
      font-weight: 600;
      font-size: 0.92rem;
      cursor: pointer;
    }}
    .err {{ color: #C5221F; font-size: 0.84rem; margin-bottom: 12px; font-weight: 600; }}
  </style>
</head>
<body>
  <form class="card" method="POST" action="/_auth/login">
    <h1>Rebalance Quant</h1>
    <p>Private Mode - enter the password to continue.</p>
    {err_block}
    <input type="password" name="password" placeholder="Password" required autofocus />
    <button type="submit">Sign in</button>
  </form>
</body>
</html>"#
    )
}

fn read_secret(env: &Env) -> Option<String> {
    for key in ["QUANT_PASS", "AUTH_SECRET", "QUANT_PASSWORD"] {
        if let Ok(s) = env.secret(key) {
            let v = s.to_string();
            if !v.is_empty() {
                return Some(v);
            }
        }
        if let Ok(s) = env.var(key) {
            let v = s.to_string();
            if !v.is_empty() {
                return Some(v);
            }
        }
    }
    None
}

fn redirect_with_cookie(location: &str, cookie_val: &str) -> Result<Response> {
    let headers = Headers::new();
    headers.set("Location", location)?;
    headers.set("Set-Cookie", cookie_val)?;
    Ok(Response::empty()?.with_status(302).with_headers(headers))
}

fn build_r2_headers(obj: &Object) -> Result<Headers> {
    let headers = Headers::new();
    headers.set("Content-Type", "application/vnd.sqlite3")?;
    headers.set("Cache-Control", "private, no-cache")?;
    let etag = obj.http_etag();
    if !etag.is_empty() {
        headers.set("ETag", &etag)?;
    }
    headers.set("X-Quant-Size", &obj.size().to_string())?;
    headers.set("Last-Modified", &obj.uploaded().to_string())?;
    Ok(headers)
}

fn strip_etag_quotes(raw: &str) -> &str {
    let s = raw.trim();
    let s = s.strip_prefix("W/").unwrap_or(s).trim();
    s.trim_matches('"')
}

async fn handle_db(req: &Request, env: &Env) -> Result<Response> {
    let bucket = match env.bucket("QUANT_R2") {
        Ok(b) => b,
        Err(_) => {
            return Response::from_json(&serde_json::json!({
                "error": "QUANT_R2 binding not configured. Check wrangler.toml [[r2_buckets]]."
            }))
            .map(|r| r.with_status(503));
        }
    };

    if req.method() == Method::Head {
        let Some(meta) = bucket.head(DB_OBJECT_KEY).await? else {
            return Response::from_json(&serde_json::json!({
                "error": "quant.sqlite not found in R2."
            }))
            .map(|r| r.with_status(404));
        };
        let headers = build_r2_headers(&meta)?;
        return Ok(Response::empty()?.with_status(200).with_headers(headers));
    }

    let if_none_match = req.headers().get("If-None-Match").ok().flatten();
    let clean_inm = if_none_match
        .as_deref()
        .map(strip_etag_quotes)
        .filter(|s| !s.is_empty() && *s != "*");
    let mut get_builder = bucket.get(DB_OBJECT_KEY);
    if let Some(etag) = clean_inm {
        get_builder = get_builder.only_if(Conditional {
            etag_does_not_match: Some(etag.to_string()),
            ..Default::default()
        });
    }

    let Some(obj) = get_builder.execute().await? else {
        return Response::from_json(&serde_json::json!({
            "error": "quant.sqlite not found in R2. Upload it with sync-r2.ps1 -Upload."
        }))
        .map(|r| r.with_status(404));
    };

    let headers = build_r2_headers(&obj)?;
    let etag_matched = clean_inm
        .map(|v| v == strip_etag_quotes(&obj.http_etag()))
        .unwrap_or(false);

    if etag_matched {
        return Ok(Response::empty()?.with_status(304).with_headers(headers));
    }

    let Some(body) = obj.body() else {
        return Ok(Response::empty()?.with_status(304).with_headers(headers));
    };

    Ok(Response::from_stream(body.stream()?)?
        .with_status(200)
        .with_headers(headers))
}

#[derive(serde::Serialize)]
struct LiveQuote {
    symbol: String,
    price: f64,
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m as u32, d as u32)
}

fn format_utc_ms(ms: u64) -> (String, String) {
    let total_secs = (ms / 1000) as i64;
    let days = total_secs.div_euclid(86_400);
    let rem = total_secs.rem_euclid(86_400);
    let hh = rem / 3600;
    let mm = (rem % 3600) / 60;
    let ss = rem % 60;
    let (y, m, d) = civil_from_days(days);
    let date_utc = format!("{y:04}-{m:02}-{d:02}");
    let fetched_at_utc = format!("{date_utc} {hh:02}:{mm:02}:{ss:02} UTC");
    (date_utc, fetched_at_utc)
}

fn markets_config() -> &'static serde_json::Value {
    static CONFIG: OnceLock<serde_json::Value> = OnceLock::new();
    CONFIG.get_or_init(|| {
        serde_json::from_str(MARKETS_JSON).unwrap_or(serde_json::Value::Null)
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum MarketKind {
    Crypto,
    Daily,
}

fn find_market(id: &str) -> Option<(MarketKind, &'static serde_json::Value)> {
    let cfg = markets_config();
    let wanted = id.trim().to_lowercase();
    if wanted.is_empty() {
        return None;
    }
    let matches = |entry: &serde_json::Value| {
        entry["id"].as_str().map(|v| v.to_lowercase()) == Some(wanted.clone())
    };
    if let Some(entry) = cfg["crypto_markets"].as_array().and_then(|a| a.iter().find(|e| matches(e))) {
        return Some((MarketKind::Crypto, entry));
    }
    if let Some(entry) = cfg["daily_markets"].as_array().and_then(|a| a.iter().find(|e| matches(e))) {
        return Some((MarketKind::Daily, entry));
    }
    None
}

fn push_symbol(out: &mut Vec<String>, candidate: Option<&str>) {
    if let Some(sym) = candidate.map(str::trim).filter(|s| !s.is_empty()) {
        if !out.iter().any(|s| s == sym) {
            out.push(sym.to_string());
        }
    }
}

fn crypto_symbols(market: &serde_json::Value) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(assets) = market["assets"].as_array() {
        for asset in assets {
            push_symbol(
                &mut out,
                asset["data_symbol"].as_str().or_else(|| asset["id"].as_str()),
            );
        }
    }
    push_symbol(&mut out, market["regime"]["symbol"].as_str());
    out
}

fn daily_symbols(market: &serde_json::Value) -> Vec<String> {
    let mut out = Vec::new();
    if let Some(assets) = market["assets"].as_array() {
        for asset in assets {
            push_symbol(&mut out, asset["data_symbol"].as_str());
        }
    }
    push_symbol(&mut out, market["regime"]["symbol"].as_str());
    push_symbol(&mut out, market["hurdle_symbol"].as_str());
    push_symbol(&mut out, market["fx_symbol"].as_str());
    if let Some(cash_options) = market["cash_options"].as_array() {
        for cash in cash_options {
            push_symbol(&mut out, cash["data_symbol"].as_str());
        }
    }
    out
}

async fn fetch_json_upstream(url: &str, send_ua: bool) -> Result<serde_json::Value> {
    let mut init = RequestInit::new();
    init.with_method(Method::Get);
    if send_ua {
        let headers = Headers::new();
        headers.set("User-Agent", "Mozilla/5.0")?;
        headers.set("Accept", "application/json")?;
        init.with_headers(headers);
    }
    let sub_req = Request::new_with_init(url, &init)?;
    let mut resp = Fetch::Request(sub_req).send().await?;
    if resp.status_code() >= 400 {
        return Err(Error::RustError(format!("Upstream HTTP {}", resp.status_code())));
    }
    let text = resp.text().await?;
    serde_json::from_str::<serde_json::Value>(&text)
        .map_err(|e| Error::RustError(format!("JSON parse error: {e}")))
}

async fn handle_live(req: &Request) -> Result<Response> {
    let url = req.url()?;
    let market_param = url
        .query_pairs()
        .find(|(k, _)| k == "market")
        .map(|(_, v)| v.to_string())
        .unwrap_or_default();

    let Some((kind, market_cfg)) = find_market(&market_param) else {
        return Response::from_json(&serde_json::json!({
            "error": "Unknown market id. Pass ?market=<id> from config/markets.json.",
            "market": market_param
        }))
        .map(|r| r.with_status(404));
    };

    let ts_ms = Date::now().as_millis();
    let (date_utc, fetched_at_utc) = format_utc_ms(ts_ms);
    let mut quotes: Vec<LiveQuote> = Vec::new();
    let mut last_err = String::new();

    match kind {
        MarketKind::Daily => {
            for sym in daily_symbols(market_cfg) {
                let enc_sym = sym.replace('=', "%3D");
                let yurl = format!(
                    "https://query1.finance.yahoo.com/v8/finance/chart/{enc_sym}?range=5d&interval=1d"
                );
                match fetch_json_upstream(&yurl, true).await {
                    Ok(val) => {
                        let r0 = &val["chart"]["result"][0];
                        let px = r0["meta"]["regularMarketPrice"].as_f64().or_else(|| {
                            r0["indicators"]["quote"][0]["close"]
                                .as_array()
                                .and_then(|arr| arr.iter().rev().find_map(|v| v.as_f64()))
                        });
                        if let Some(price) = px.filter(|p| p.is_finite() && *p > 0.0) {
                            quotes.push(LiveQuote {
                                symbol: sym.clone(),
                                price,
                            });
                        }
                    }
                    Err(e) => {
                        last_err = format!("{sym}: {e}");
                    }
                }
            }
        }
        MarketKind::Crypto => {
            let symbols = crypto_symbols(market_cfg);
            let symbols_json = serde_json::to_string(&symbols).unwrap_or_else(|_| "[]".to_string());
            let enc_symbols = symbols_json
                .replace('[', "%5B")
                .replace(']', "%5D")
                .replace('"', "%22");
            let burl = format!(
                "https://data-api.binance.vision/api/v3/ticker/price?symbols={enc_symbols}"
            );
            match fetch_json_upstream(&burl, false).await {
                Ok(val) => {
                    if let Some(arr) = val.as_array() {
                        for item in arr {
                            let Some(sym) = item["symbol"].as_str() else {
                                continue;
                            };
                            let px = item["price"]
                                .as_str()
                                .and_then(|s| s.parse::<f64>().ok())
                                .or_else(|| item["price"].as_f64());
                            if let Some(price) = px.filter(|p| p.is_finite() && *p > 0.0) {
                                quotes.push(LiveQuote {
                                    symbol: sym.to_string(),
                                    price,
                                });
                            }
                        }
                    }
                }
                Err(e) => {
                    last_err = e.to_string();
                }
            }
        }
    }

    if quotes.is_empty() {
        return Response::from_json(&serde_json::json!({
            "error": if last_err.is_empty() { "No live quotes available".to_string() } else { last_err },
            "market": market_param
        }))
        .map(|r| r.with_status(502));
    }

    let mut resp = Response::from_json(&serde_json::json!({
        "market": market_param,
        "fetched_at_utc": fetched_at_utc,
        "ts_ms": ts_ms,
        "date_utc": date_utc,
        "quotes": quotes
    }))?;
    resp.headers_mut().set("Cache-Control", "no-store")?;
    Ok(resp)
}

#[event(fetch)]
pub async fn main(mut req: Request, env: Env, _ctx: Context) -> Result<Response> {
    let url = req.url()?;
    let path = url.path().to_string();
    let method = req.method();
    let secure_attr = if url.scheme() == "https" {
        "; Secure"
    } else {
        ""
    };

    if let Some(secret) = read_secret(&env) {
        if path == "/_auth/login" && method == Method::Post {
            let ct = req
                .headers()
                .get("Content-Type")
                .ok()
                .flatten()
                .unwrap_or_default();
            let pass = if ct.contains("application/json") {
                req.json::<LoginBody>()
                    .await
                    .map(|b| b.password)
                    .unwrap_or_default()
            } else if let Ok(form) = req.form_data().await {
                match form.get("password") {
                    Some(FormEntry::Field(v)) => v,
                    _ => String::new(),
                }
            } else {
                let raw = req.text().await.unwrap_or_default();
                raw.split('&')
                    .find_map(|pair| {
                        let (k, v) = pair.split_once('=')?;
                        (percent_decode(k) == "password").then(|| percent_decode(v))
                    })
                    .unwrap_or_default()
            };

            if !constant_time_secret_equal(&pass, &secret) {
                return Response::from_html(login_html(Some("Invalid password")))
                    .map(|r| r.with_status(401));
            }

            let exp = Date::now().as_millis() + MAX_AGE_SEC * 1000;
            let token = sign_token(&secret, &exp.to_string())?;
            let cookie = format!(
                "{COOKIE_NAME}={}; Max-Age={MAX_AGE_SEC}; Path=/; HttpOnly{secure_attr}; SameSite=Lax",
                percent_encode(&token)
            );
            return redirect_with_cookie("/", &cookie);
        }

        if path == "/_auth/logout" && method == Method::Post {
            let cookie = format!(
                "{COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly{secure_attr}; SameSite=Lax"
            );
            return redirect_with_cookie("/", &cookie);
        }

        let token = get_cookie(&req, COOKIE_NAME);
        if !verify_token(&secret, &token) {
            if path.starts_with("/api/") {
                return Response::from_json(&serde_json::json!({ "error": "Unauthorized" }))
                    .map(|r| r.with_status(401));
            }
            return Response::from_html(login_html(None)).map(|r| r.with_status(401));
        }
    }

    if path == "/api/db" && (method == Method::Get || method == Method::Head) {
        return handle_db(&req, &env).await;
    }

    if path == "/api/live" && method == Method::Get {
        return handle_live(&req).await;
    }

    env.assets("ASSETS")?.fetch_request(req).await
}
