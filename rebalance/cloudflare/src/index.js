// Wealth Rebalance (wealth-rebalance-dashboard) - dependency-free JavaScript Cloudflare Worker.
// Routes: GET|HEAD /api/db (R2 quant.sqlite), GET /api/live?market=<id>
// (config-driven Binance/Yahoo quotes; official-NAV funds (`nav_source`): Talis,
// ONEAM, SCBAM, KTAM are skipped because they have no Yahoo ticker),
// GET /api/signal (read-only
// signals/latest.json snapshot computed by the manual sync pipeline),
// static assets via the ASSETS binding, optional HMAC cookie auth
// (QUANT_PASS / AUTH_SECRET). No cron / scheduled handler by design.

import marketsConfig from "../../config/markets.json";

const COOKIE_NAME = "quant_auth";
const MAX_AGE_SEC = 30 * 24 * 60 * 60; // 30 days
const DB_OBJECT_KEY = "quant.sqlite";
const SIGNALS_OBJECT_KEY = "signals/latest.json";

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders }
  });
}

function escapeHtml(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function signToken(secret, payload) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return `${payload}.${bytesToHex(new Uint8Array(sig))}`;
}

function constantTimeEqual(a, b) {
  const enc = new TextEncoder();
  const da = enc.encode(a);
  const db = enc.encode(b);
  if (da.length !== db.length) return false;
  let diff = 0;
  for (let i = 0; i < da.length; i++) diff |= da[i] ^ db[i];
  return diff === 0;
}

async function verifyToken(secret, token) {
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const expTs = Number.parseInt(payload, 10);
  if (!Number.isFinite(expTs) || Date.now() > expTs) return false;
  const expected = await signToken(secret, payload);
  return constantTimeEqual(token, expected);
}

function getCookie(request, name) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch (_) {
        return part.slice(eq + 1).trim();
      }
    }
  }
  return "";
}

function loginHtml(errMsg) {
  const errBlock = errMsg
    ? `<div class="text-error text-sm font-semibold">${escapeHtml(errMsg)}</div>`
    : "";
  return `<!DOCTYPE html>
<html lang="en" data-theme="light">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Wealth Rebalance - Private Login</title>
  <link href="https://cdn.jsdelivr.net/npm/daisyui@5" rel="stylesheet" type="text/css" />
  <link href="https://cdn.jsdelivr.net/npm/daisyui@5/themes.css" rel="stylesheet" type="text/css" />
  <script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4"><\/script>
</head>
<body class="min-h-screen bg-base-200 flex items-center justify-center p-4">
  <form class="card bg-base-100 border border-base-300 shadow-xl w-[min(390px,92vw)]" method="POST" action="/_auth/login">
    <div class="card-body">
      <h1 class="text-xl font-bold">Wealth Rebalance</h1>
      <p class="text-sm text-base-content/70">Private Mode - enter the password to continue.</p>
      ${errBlock}
      <input type="password" name="password" placeholder="Password" required autofocus class="input w-full" />
      <button type="submit" class="btn btn-primary w-full">Sign in</button>
    </div>
  </form>
</body>
</html>`;
}

function readSecret(env) {
  for (const key of ["QUANT_PASS", "AUTH_SECRET", "QUANT_PASSWORD"]) {
    const v = env[key];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return null;
}

function stripEtagQuotes(raw) {
  if (!raw) return "";
  let s = String(raw).trim();
  if (s.startsWith("W/")) s = s.slice(2).trim();
  return s.replace(/^"|"$/g, "");
}

function r2Headers(obj) {
  const headers = new Headers();
  headers.set("Content-Type", "application/vnd.sqlite3");
  headers.set("Cache-Control", "private, no-cache");
  if (obj.httpEtag) headers.set("ETag", obj.httpEtag);
  if (obj.size != null) headers.set("X-Quant-Size", String(obj.size));
  if (obj.uploaded) headers.set("Last-Modified", new Date(obj.uploaded).toUTCString());
  return headers;
}

async function handleDb(request, env) {
  const bucket = env.QUANT_R2;
  if (!bucket) {
    return jsonResponse(
      { error: "QUANT_R2 binding not configured. Check wrangler.toml [[r2_buckets]]." },
      503
    );
  }

  if (request.method === "HEAD") {
    const meta = await bucket.head(DB_OBJECT_KEY);
    if (!meta) return jsonResponse({ error: "quant.sqlite not found in R2." }, 404);
    return new Response(null, { status: 200, headers: r2Headers(meta) });
  }

  const ifNoneMatch = request.headers.get("If-None-Match");
  let cleanInm = ifNoneMatch ? stripEtagQuotes(ifNoneMatch) : "";
  if (cleanInm === "*") cleanInm = "";

  let obj = cleanInm
    ? await bucket.get(DB_OBJECT_KEY, { onlyIf: { etagDoesNotMatch: cleanInm } })
    : await bucket.get(DB_OBJECT_KEY);

  if (!obj) {
    const head = await bucket.head(DB_OBJECT_KEY);
    if (!head) {
      return jsonResponse(
        { error: "quant.sqlite not found in R2. Upload it with sync-r2.ps1 -Upload." },
        404
      );
    }
    if (cleanInm && stripEtagQuotes(head.httpEtag) === cleanInm) {
      return new Response(null, { status: 304, headers: r2Headers(head) });
    }
    obj = await bucket.get(DB_OBJECT_KEY);
    if (!obj) return jsonResponse({ error: "quant.sqlite not found in R2." }, 404);
  }

  const headers = r2Headers(obj);
  if (cleanInm && stripEtagQuotes(obj.httpEtag) === cleanInm) {
    return new Response(null, { status: 304, headers });
  }
  if (!obj.body) return new Response(null, { status: 304, headers });
  return new Response(obj.body, { status: 200, headers });
}

// Phase 96B: read-only signal snapshot route. The worker NEVER computes
// signals — snapshots are produced by the manual sync pipeline
// (prep-data/scripts/compute-signals.py) and uploaded via the gated -Upload
// switch. Auth is enforced by the shared /api/* gate in fetch() below.
async function handleSignal(env) {
  const bucket = env.QUANT_R2;
  if (!bucket) {
    return jsonResponse(
      { error: "QUANT_R2 binding not configured. Check wrangler.toml [[r2_buckets]]." },
      503
    );
  }
  const obj = await bucket.get(SIGNALS_OBJECT_KEY);
  if (!obj) {
    return jsonResponse(
      { error: "signals/latest.json not found in R2. Run sync-r2 to compute snapshots." },
      404
    );
  }
  const headers = new Headers();
  headers.set("Content-Type", "application/json");
  headers.set("Cache-Control", "no-store");
  if (obj.httpEtag) headers.set("ETag", obj.httpEtag);
  return new Response(obj.body, { status: 200, headers });
}

function findMarket(id) {
  const wanted = String(id || "").trim().toLowerCase();
  if (!wanted) return null;
  const crypto = (marketsConfig.crypto_markets || []).find(
    (m) => String(m.id || "").toLowerCase() === wanted
  );
  if (crypto) return { kind: "crypto", market: crypto };
  const daily = (marketsConfig.daily_markets || []).find(
    (m) => String(m.id || "").toLowerCase() === wanted
  );
  if (daily) return { kind: "daily", market: daily };
  return null;
}

function pushSymbol(out, candidate) {
  const sym = typeof candidate === "string" ? candidate.trim() : "";
  if (sym && !out.includes(sym)) out.push(sym);
}

function cryptoSymbols(market) {
  const out = [];
  for (const asset of market.assets || []) pushSymbol(out, asset.data_symbol || asset.id);
  pushSymbol(out, market.regime?.symbol);
  return out;
}

// Phase 97C / Phase 98B: funds backed by an official Thai NAV feed (`nav_source`)
// have no intraday Yahoo ticker, so querying them only produced per-symbol
// "Upstream HTTP 404" noise. Their latest published NAV in quant.sqlite stays
// authoritative, and the daily engine's as-of scoring keeps them rankable on the
// live bar, so skip them here (no NAV scrape in the worker by design).
function dailySymbols(market) {
  const out = [];
  // Phase 97: the daily engine aligns its timeline on every core-alignment
  // symbol, so keep them in the live fetch even when no asset proxies them.
  for (const symbol of market.core_alignment_symbols || []) pushSymbol(out, symbol);
  for (const asset of market.assets || []) {
    if (!asset.nav_source) pushSymbol(out, asset.data_symbol);
  }
  pushSymbol(out, market.regime?.symbol);
  pushSymbol(out, market.hurdle_symbol);
  pushSymbol(out, market.fx_symbol);
  for (const cash of market.cash_options || []) {
    if (!cash.nav_source) pushSymbol(out, cash.data_symbol);
  }
  return out;
}

async function fetchJsonUpstream(url, sendUa) {
  const resp = await fetch(url, {
    method: "GET",
    headers: sendUa ? { "User-Agent": "Mozilla/5.0", Accept: "application/json" } : undefined
  });
  if (resp.status >= 400) throw new Error(`Upstream HTTP ${resp.status}`);
  return resp.json();
}

async function handleLive(request) {
  const url = new URL(request.url);
  const marketParam = url.searchParams.get("market") || "";
  const found = findMarket(marketParam);
  if (!found) {
    return jsonResponse(
      { error: "Unknown market id. Pass ?market=<id> from config/markets.json.", market: marketParam },
      404
    );
  }

  const tsMs = Date.now();
  const iso = new Date(tsMs).toISOString();
  const dateUtc = iso.slice(0, 10);
  const fetchedAtUtc = `${iso.slice(0, 19).replace("T", " ")} UTC`;
  const quotes = [];
  let lastErr = "";

  if (found.kind === "daily") {
    const symbols = dailySymbols(found.market);
    const results = await Promise.all(
      symbols.map(async (sym) => {
        const encSym = sym.replace("=", "%3D");
        const yurl = `https://query1.finance.yahoo.com/v8/finance/chart/${encSym}?range=5d&interval=1d`;
        try {
          const val = await fetchJsonUpstream(yurl, true);
          const r0 = val?.chart?.result?.[0];
          let px = r0?.meta?.regularMarketPrice;
          if (typeof px !== "number") {
            const closes = r0?.indicators?.quote?.[0]?.close || [];
            for (let i = closes.length - 1; i >= 0; i--) {
              if (typeof closes[i] === "number") {
                px = closes[i];
                break;
              }
            }
          }
          return typeof px === "number" && Number.isFinite(px) && px > 0
            ? { symbol: sym, price: px }
            : null;
        } catch (err) {
          lastErr = `${sym}: ${err.message || err}`;
          return null;
        }
      })
    );
    for (const q of results) if (q) quotes.push(q);
  } else {
    const symbols = cryptoSymbols(found.market);
    const burl = `https://data-api.binance.vision/api/v3/ticker/price?symbols=${encodeURIComponent(JSON.stringify(symbols))}`;
    try {
      const val = await fetchJsonUpstream(burl, false);
      if (Array.isArray(val)) {
        for (const item of val) {
          const sym = item?.symbol;
          const px = Number.parseFloat(item?.price);
          if (typeof sym === "string" && Number.isFinite(px) && px > 0) {
            quotes.push({ symbol: sym, price: px });
          }
        }
      }
    } catch (err) {
      lastErr = err.message || String(err);
    }
  }

  if (quotes.length === 0) {
    return jsonResponse(
      { error: lastErr || "No live quotes available", market: marketParam },
      502
    );
  }

  return jsonResponse(
    { market: marketParam, fetched_at_utc: fetchedAtUtc, ts_ms: tsMs, date_utc: dateUtc, quotes },
    200,
    { "Cache-Control": "no-store" }
  );
}

async function readLoginPassword(request) {
  const ct = request.headers.get("Content-Type") || "";
  if (ct.includes("application/json")) {
    try {
      const body = await request.json();
      return typeof body?.password === "string" ? body.password : "";
    } catch (_) {
      return "";
    }
  }
  try {
    const form = await request.formData();
    const v = form.get("password");
    if (typeof v === "string") return v;
  } catch (_) {
    // Fall through to raw body parsing.
  }
  const raw = await request.text().catch(() => "");
  for (const pair of raw.split("&")) {
    const eq = pair.indexOf("=");
    if (eq > 0 && decodeURIComponent(pair.slice(0, eq).replaceAll("+", " ")) === "password") {
      return decodeURIComponent(pair.slice(eq + 1).replaceAll("+", " "));
    }
  }
  return "";
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const secureAttr = url.protocol === "https:" ? "; Secure" : "";

    const secret = readSecret(env);
    if (secret) {
      if (path === "/_auth/login" && method === "POST") {
        const pass = await readLoginPassword(request);
        if (!constantTimeEqual(pass, secret)) {
          return new Response(loginHtml("Invalid password"), {
            status: 401,
            headers: { "Content-Type": "text/html; charset=UTF-8" }
          });
        }
        const exp = Date.now() + MAX_AGE_SEC * 1000;
        const token = await signToken(secret, String(exp));
        const cookie = `${COOKIE_NAME}=${encodeURIComponent(token)}; Max-Age=${MAX_AGE_SEC}; Path=/; HttpOnly${secureAttr}; SameSite=Lax`;
        return new Response(null, {
          status: 302,
          headers: { Location: "/", "Set-Cookie": cookie }
        });
      }

      if (path === "/_auth/logout" && method === "POST") {
        const cookie = `${COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly${secureAttr}; SameSite=Lax`;
        return new Response(null, {
          status: 302,
          headers: { Location: "/", "Set-Cookie": cookie }
        });
      }

      const token = getCookie(request, COOKIE_NAME);
      if (!(await verifyToken(secret, token))) {
        if (path.startsWith("/api/")) {
          return jsonResponse({ error: "Unauthorized" }, 401);
        }
        return new Response(loginHtml(null), {
          status: 401,
          headers: { "Content-Type": "text/html; charset=UTF-8" }
        });
      }
    }

    if (path === "/api/db" && (method === "GET" || method === "HEAD")) {
      return handleDb(request, env);
    }
    if (path === "/api/live" && method === "GET") {
      return handleLive(request);
    }
    if (path === "/api/signal" && method === "GET") {
      return handleSignal(env);
    }

    return env.ASSETS.fetch(request);
  }
};
