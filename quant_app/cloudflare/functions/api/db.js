const DB_OBJECT_KEY = 'quant.sqlite';

function buildHeaders(obj) {
  const headers = new Headers();
  headers.set('Content-Type', 'application/vnd.sqlite3');
  headers.set('Cache-Control', 'private, no-cache');
  if (obj.httpEtag) {
    headers.set('ETag', obj.httpEtag);
  }
  if (obj.size != null) {
    headers.set('X-Quant-Size', String(obj.size));
  }
  if (obj.uploaded) {
    headers.set('Last-Modified', obj.uploaded.toUTCString());
  }
  return headers;
}

export async function onRequestHead({ env }) {
  if (!env.QUANT_R2) {
    return Response.json(
      { error: 'QUANT_R2 binding not configured.' },
      { status: 503 }
    );
  }
  const meta = await env.QUANT_R2.head(DB_OBJECT_KEY);
  if (!meta) {
    return Response.json({ error: 'quant.sqlite not found in R2.' }, { status: 404 });
  }
  return new Response(null, { status: 200, headers: buildHeaders(meta) });
}

export async function onRequestGet({ request, env }) {
  if (!env.QUANT_R2) {
    return Response.json(
      { error: 'QUANT_R2 binding not configured. Check wrangler.toml [[r2_buckets]].' },
      { status: 503 }
    );
  }

  const obj = await env.QUANT_R2.get(DB_OBJECT_KEY, { onlyIf: request.headers });
  if (!obj) {
    return Response.json(
      { error: 'quant.sqlite not found in R2. Upload it with sync_r2.ps1 -Upload.' },
      { status: 404 }
    );
  }

  const headers = buildHeaders(obj);
  const ifNoneMatch = request.headers.get('If-None-Match');
  const etagMatched = ifNoneMatch && obj.httpEtag && ifNoneMatch.trim() === obj.httpEtag.trim();
  if (!('body' in obj) || obj.body === null || etagMatched) {
    return new Response(null, { status: 304, headers });
  }

  return new Response(obj.body, { status: 200, headers });
}
