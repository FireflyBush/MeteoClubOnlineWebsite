// netlify/edge-functions/models-proxy.js —— 模式预报 / 历史天气页共用代理（Netlify Edge）
// 缓存：确定性时间桶 + Netlify-CDN-Cache-Control（CDN 按 URL 缓存）
//   api.open-meteo.com          → 10 分钟（预报数据持续更新）
//   archive-api.open-meteo.com  → 24 小时（历史数据不可变）
//   nominatim.openstreetmap.org → 24 小时（Nominatim 政策要求重复查询必须缓存）
const ALLOWED_DOMAINS = new Set([
  'api.open-meteo.com',
  'geocoding-api.open-meteo.com',
  'archive-api.open-meteo.com',     // ★ 历史天气（ERA5 再分析）
  'nominatim.openstreetmap.org',    // ★ 位置搜索（Nominatim / OSM）
]);

const ALLOWED_ORIGINS = new Set([
  'https://meteoszshs.netlify.app',   // 【必改】实际 Netlify 域名
  // 'https://smc-club.pages.dev',   // 多平台并存期可保留
]);

const TTL_MS = 10 * 60 * 1000;
const LONG_TTL_MS = 24 * 60 * 60 * 1000;   // ★ 不可变数据 24h
const LONG_TTL_HOSTS = new Set(['archive-api.open-meteo.com', 'nominatim.openstreetmap.org']);

export default async (request) => {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  if (request.method !== 'GET') {
    return new Response('method not allowed', { status: 405 });
  }

  const url = new URL(request.url);
  const targetUrl = url.searchParams.get('url');
  if (!targetUrl) return new Response('missing url', { status: 400 });

  let t;
  try { t = new URL(targetUrl); } catch { return new Response('bad url', { status: 400 }); }
  if (!ALLOWED_DOMAINS.has(t.hostname)) return new Response('forbidden', { status: 403 });

  // ★ 按域名选择时间桶
  const ttlMs = LONG_TTL_HOSTS.has(t.hostname) ? LONG_TTL_MS : TTL_MS;
  const bucket = Math.floor(Date.now() / ttlMs);
  const upstream = new URL(t.toString());
  upstream.searchParams.set('_ts', String(bucket));

  const resp = await fetch(upstream.toString(), {
    headers: { 'User-Agent': 'MeteoSZSHS (https://meteoszshs.netlify.app contact: zhangheyu2019@qq.com)' },
  });
  const body = await resp.text();

  const h = corsHeaders(request);
  h.set('Content-Type', 'application/json');
  h.set('Cache-Control', 'no-store');   // 浏览器不缓存，与 CF 版一致
  if (resp.ok) {
    // Netlify CDN 侧按 URL 缓存；桶号变化 → URL 变化 → 自动回源
    h.set('Netlify-CDN-Cache-Control', `public, s-maxage=${ttlMs / 1000}, stale-while-revalidate=60`);
  }
  return new Response(body, { status: resp.status, headers: h });
};

function corsHeaders(request) {
  const origin = request.headers.get('origin') || '';
  const h = new Headers();
  if (ALLOWED_ORIGINS.has(origin)) {
    h.set('Access-Control-Allow-Origin', origin);
    h.set('Access-Control-Allow-Methods', 'GET, OPTIONS');
    h.set('Access-Control-Allow-Headers', 'Content-Type');
    h.set('Vary', 'Origin');
  }
  return h;
}
