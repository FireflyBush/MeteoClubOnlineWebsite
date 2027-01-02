// functions/api/models-proxy.js —— 模式对比页 / 简明版 / 历史天气页共用代理
//
// ── Open-Meteo 分支：确定性时间桶缓存 ──
// bucket = floor(now / ttl) —— 按固定周期自增的整数
// · 同一窗口内：所有用户的相同 URL → 相同 _ts → 相同 cacheKey → 共享同一条全局缓存
// · 窗口切换后：bucket+1 → cacheKey 变化 → 天然 MISS → 带 _ts 回源拉新数据
// · 旧条目由 Cache-Control: max-age=<ttl> 交给 CF 自动驱逐，全程无需 cache.delete
// · ttl 按域名选择（★）：
//     api.open-meteo.com          → 10 分钟（预报数据持续更新）
//     archive-api.open-meteo.com  → 24 小时（历史数据不可变，10 分钟桶没有意义）
// 上游 URL 附加 _ts=<bucket>：对 open-meteo 是无害参数（返回数据不变），
// 仅用于区分窗口，规避上游/中间层超出 ttl 的隐性缓存。
//
// ── 地理编码（Nominatim）分支：24h 结果缓存 + 全局 1 req/s 互斥排队 ──
// · Nominatim 政策鼓励代理缓存、要求重复查询必须缓存 → 结果缓存 24h
//   （地名→坐标基本不变，安全）；空结果也缓存（负缓存）
// · 回源前抢锁（cache API 充当跨实例近似锁），拿不到则排队等待而非直接 429
// · 排队 4s 仍未拿到锁 → 429，由前端"稍后重试"提示兜底
// · 要求可识别应用的 User-Agent（含站点与联系方式）→ 独立请求头
const ALLOWED_DOMAINS = new Set([
  'api.open-meteo.com',
  'geocoding-api.open-meteo.com',   // 位置搜索（Geocoding API）备用源
  'nominatim.openstreetmap.org',    // 位置搜索（Nominatim / OSM），前端当前主源
  'archive-api.open-meteo.com',     // ★ 历史天气（ERA5 再分析），/v1/archive
]);

const GEO_HOSTS = new Set([
  'nominatim.openstreetmap.org',
]);
// ★ 历史归档域名：数据不可变，用 24h 时间桶
const ARCHIVE_HOSTS = new Set([
  'archive-api.open-meteo.com',
]);

const ALLOWED_ORIGIN = 'https://smc-club.pages.dev';
const TTL_MS = 10 * 60 * 1000;
const ARCHIVE_TTL_MS = 24 * 60 * 60 * 1000;   // ★
const GEO_TTL_S = 86400;            // 地理编码结果缓存 24h

export async function onRequest(context) {
  const { request, waitUntil } = context;

  if (request.method === 'OPTIONS') return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    },
  });

  if (request.method !== 'GET') return new Response('method not allowed', { status: 405 });

  const url = new URL(request.url);
  const targetUrl = url.searchParams.get('url');
  if (!targetUrl) return new Response('missing url', { status: 400 });

  let t;
  try { t = new URL(targetUrl); } catch { return new Response('bad url', { status: 400 }); }
  if (!ALLOWED_DOMAINS.has(t.hostname)) return new Response('forbidden', { status: 403 });

  const isGeo = GEO_HOSTS.has(t.hostname);
  const cors = {
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Content-Type': 'application/json',
  };

  // ================= 地理编码分支：24h 缓存 + 1 req/s 互斥排队 =================
  if (isGeo) {
    const cache = caches.default;

    // —— 查询词归一化（"深圳  市" 与 "深圳 市" 共享缓存）——
    const q = (t.searchParams.get('q') || '').trim().replace(/\s+/g, ' ');
    if (!q) return new Response('missing q', { status: 400, headers: cors });
    t.searchParams.set('q', q);

    const cacheKey = new Request('https://internal.cache/geo' + t.pathname + t.search);

    const cached = await cache.match(cacheKey);
    if (cached) {
      const h = new Headers(cors);
      h.set('X-Cache', 'HIT');
      h.set('Cache-Control', 'no-store');
      return new Response(cached.body, { status: 200, headers: h });
    }

    // —— 全局互斥：同一时刻至多一个回源请求 ——
    // cache API 按数据中心（colo）局部生效，是近似锁；配合 24h 缓存与
    // 前端 1.1s 节流，上游实际速率已远低于 1 req/s。
    // 排队上限 4s，超时返回 429。
    const lockKey = new Request('https://internal.cache/geo-lock');
    const deadline = Date.now() + 4000;
    let acquired = false;

    while (Date.now() < deadline) {
      if (!(await cache.match(lockKey))) {
        await cache.put(lockKey, new Response('1', {
          headers: { 'Cache-Control': 'max-age=1' },
        }));
        acquired = true;
        break;
      }
      await new Promise(r => setTimeout(r, 200 + Math.random() * 100));
    }
    if (!acquired) {
      const h = new Headers(cors);
      h.set('Retry-After', '1');
      return new Response('{"error":"rate limited"}', { status: 429, headers: h });
    }

    const resp = await fetch(t.toString(), {
      headers: {
        // Nominatim 使用政策：必须提供可识别应用的 UA（含站点与联系方式）
        'User-Agent': 'MeteoSZSHS (https://smc-club.pages.dev contact: zhangheyu2019@qq.com)',
        'Accept-Language': 'zh-CN',
      },
    });
    const body = await resp.text();

    if (resp.ok) {
      // 空结果也缓存（负缓存），避免同一查不到的地名被反复回源
      const ch = new Headers({
        'Content-Type': 'application/json',
        'Cache-Control': `public, max-age=${GEO_TTL_S}`,
      });
      waitUntil(cache.put(cacheKey, new Response(body, { status: 200, headers: ch })));
    }

    const h = new Headers(cors);
    h.set('X-Cache', 'MISS');
    h.set('Cache-Control', 'no-store');
    return new Response(body, { status: resp.status, headers: h });
  }

  // ================= Open-Meteo 分支：按域名选择时间桶缓存 =================
  // ★ 预报域名 10 分钟；归档域名 24 小时
  const ttlMs = ARCHIVE_HOSTS.has(t.hostname) ? ARCHIVE_TTL_MS : TTL_MS;
  const bucket = Math.floor(Date.now() / ttlMs);

  const upstream = new URL(t.toString());
  upstream.searchParams.set('_ts', String(bucket));

  const cache = caches.default;
  // cacheKey 必须包含 pathname：否则三个 meta.json（query 均为空）会撞同一个 key
  // （/v1/forecast 与 /v1/archive 路径不同，缓存条目天然隔离）
  const cacheKey = new Request('https://internal.cache/models' + upstream.pathname + upstream.search);

  const cached = await cache.match(cacheKey);
  if (cached) {
    const h = new Headers(cors);
    h.set('X-Cache', 'HIT');
    h.set('Cache-Control', 'no-store');
    return new Response(cached.body, { status: 200, headers: h });
  }

  const resp = await fetch(upstream.toString(), {
    headers: { 'User-Agent': 'SMC-Club-WeatherStack/1.0' },
  });
  const body = await resp.text();

  if (resp.ok) {
    const ch = new Headers({
      'Content-Type': 'application/json',
      'Cache-Control': `public, max-age=${ttlMs / 1000}`,   // ★ 与时间桶一致
    });
    waitUntil(cache.put(cacheKey, new Response(body, { status: 200, headers: ch })));
  }

  const h = new Headers(cors);
  h.set('X-Cache', 'MISS');
  h.set('Cache-Control', 'no-store');
  return new Response(body, { status: resp.status, headers: h });
}
