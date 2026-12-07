// Rebalance Quant v2 - lazy locale loader and [[@@key|k=v]] token decoder.

let dict = {};
let currentLang = 'en';

export async function loadLocales() {
  try {
    const resp = await fetch('i18n/locales.json', { cache: 'no-store' });
    if (resp.ok) return await resp.json();
  } catch (_) {
    // Fall through to built-in defaults.
  }
  return { locales: ['en', 'th'], default_locale: 'en' };
}

export async function loadLocale(lang) {
  currentLang = lang;
  const resp = await fetch(`i18n/${lang}.json`, { cache: 'no-store' });
  if (!resp.ok) throw new Error(`Locale ${lang} failed to load (${resp.status})`);
  dict = await resp.json();
  document.documentElement.lang = lang;
  return dict;
}

export function getLang() {
  return currentLang;
}

export function localeTag() {
  return currentLang === 'th' ? 'th-TH' : 'en-US';
}

export function t(key, params) {
  let text = dict[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

// Decode engine tokens of the form [[@@key|k=v,k2=v2]] using the active locale.
export function decodeTokens(text, overrides = {}) {
  if (typeof text !== 'string' || !text.includes('[[@@')) return text ?? '';
  return text.replace(/\[\[@@([^\]|]+)(?:\|([^\]]*))?\]\]/g, (_m, key, rawParams) => {
    const params = {};
    if (rawParams) {
      for (const pair of rawParams.split(/[|,]/)) {
        const eq = pair.indexOf('=');
        if (eq > 0) params[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim();
      }
    }
    return t(key.trim(), { ...params, ...(overrides[key.trim()] || {}) });
  });
}

export function applyI18n(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  root.querySelectorAll('[data-i18n-aria]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nAria));
  });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
  });
}
