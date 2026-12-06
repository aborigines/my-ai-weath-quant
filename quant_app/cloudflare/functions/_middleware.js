const COOKIE_NAME = 'quant_auth';
const MAX_AGE_SEC = 30 * 24 * 60 * 60; // 30 days

const enc = new TextEncoder();

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

async function sha256Bytes(text) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return new Uint8Array(digest);
}

async function constantTimeSecretEqual(a, b) {
  const [da, db] = await Promise.all([sha256Bytes(String(a)), sha256Bytes(String(b))]);
  let diff = da.length ^ db.length;
  for (let i = 0; i < da.length; i++) {
    diff |= da[i] ^ db[i];
  }
  return diff === 0;
}

async function signToken(secret, payload) {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${payload}.${hex}`;
}

async function verifyToken(secret, token) {
  if (!token || !token.includes('.')) return false;
  const idx = token.lastIndexOf('.');
  const payload = token.slice(0, idx);
  const expTs = Number(payload);
  if (!Number.isFinite(expTs) || Date.now() > expTs) return false;
  const expected = await signToken(secret, payload);
  return constantTimeSecretEqual(token, expected);
}

function getCookie(request, name) {
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return '';
}

function loginHtml(errMsg = '') {
  return `<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Quant Rotation Desk — Private Login</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #F3F6FC;
      font-family: "Roboto", "Noto Sans Thai", "Segoe UI", sans-serif;
      color: #1F1F1F;
    }
    .card {
      width: min(390px, 92vw);
      background: #FFFFFF;
      border: 1px solid #DDE3EA;
      border-radius: 20px;
      padding: 28px 26px;
      box-shadow: 0 2px 6px 2px rgba(0,0,0,0.06), 0 1px 2px rgba(0,0,0,0.10);
    }
    h1 { margin: 0 0 6px; font-size: 1.25rem; }
    p { margin: 0 0 18px; font-size: 0.86rem; color: #5F6368; }
    input {
      width: 100%;
      box-sizing: border-box;
      height: 44px;
      padding: 0 12px;
      border: 1px solid #C4C7C5;
      border-radius: 10px;
      font-size: 0.95rem;
      margin-bottom: 14px;
    }
    input:focus { outline: none; border-color: #0B57D0; box-shadow: 0 0 0 1px #0B57D0; }
    button {
      width: 100%;
      height: 42px;
      border: none;
      border-radius: 20px;
      background: #0B57D0;
      color: #fff;
      font-weight: 600;
      font-size: 0.92rem;
      cursor: pointer;
    }
    .err { color: #C5221F; font-size: 0.84rem; margin-bottom: 12px; font-weight: 600; }
  </style>
</head>
<body>
  <form class="card" method="POST" action="/_auth/login">
    <h1>Quant Rotation Desk</h1>
    <p>Private Mode — กรุณากรอกรหัสผ่านเพื่อเข้าใช้งานและโหลดฐานข้อมูล</p>
    ${errMsg ? `<div class="err">${escapeHtml(errMsg)}</div>` : ''}
    <input type="password" name="password" placeholder="รหัสผ่าน (QUANT_PASSWORD)" required autofocus />
    <button type="submit">เข้าสู่ระบบ</button>
  </form>
</body>
</html>`;
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const secret = env.QUANT_PASSWORD;
  if (!secret) {
    return next();
  }

  const url = new URL(request.url);
  const secureAttr = url.protocol === 'https:' ? '; Secure' : '';

  if (url.pathname === '/_auth/login' && request.method === 'POST') {
    const ct = request.headers.get('Content-Type') || '';
    let pass = '';
    if (ct.includes('application/json')) {
      const body = await request.json().catch(() => ({}));
      pass = String(body.password || '');
    } else {
      const form = await request.formData().catch(() => null);
      pass = form ? String(form.get('password') || '') : '';
    }
    if (!(await constantTimeSecretEqual(pass, secret))) {
      return new Response(loginHtml('รหัสผ่านไม่ถูกต้อง'), {
        status: 401,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    const exp = Date.now() + MAX_AGE_SEC * 1000;
    const token = await signToken(secret, String(exp));
    return new Response(null, {
      status: 302,
      headers: {
        Location: '/',
        'Set-Cookie': `${COOKIE_NAME}=${encodeURIComponent(token)}; Max-Age=${MAX_AGE_SEC}; Path=/; HttpOnly${secureAttr}; SameSite=Lax`,
      },
    });
  }

  if (url.pathname === '/_auth/logout' && request.method === 'POST') {
    return new Response(null, {
      status: 302,
      headers: {
        Location: '/',
        'Set-Cookie': `${COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly${secureAttr}; SameSite=Lax`,
      },
    });
  }

  const token = getCookie(request, COOKIE_NAME);
  if (await verifyToken(secret, token)) {
    return next();
  }

  if (url.pathname.startsWith('/api/')) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return new Response(loginHtml(), {
    status: 401,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}
