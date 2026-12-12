/* =====================================================================
 * script_models.js —— 模式预报查询页
 * 数据源：Open-Meteo /v1/forecast 单请求，一次拉取三模式全部要素
 * 页面逻辑：三选一展示单个模式；切换模式/要素纯前端重绘，不重新请求
 * 时间：API 返回 UTC，前端统一转为北京时间（UTC+8）显示
 * 本版更新：
 *   · IFS 后缀修正为 _ecmwf_ifs
 *   · 时间轴三层架构：基础层 02/08/14/20 恒显；加密层按像素补 05/11/17/23
 *     乃至逐时；日期 MM/DD 挂该日 08 时下，08 时不可见则挂视野内
 *     该日首个显示时次下；缩放时动态重排
 *   · 每日降水条（08→08 求和，仅左对齐数值）
 *   · 图片导出：离屏临时图表（用毕即从 DOM 移除，页面零残留）；永远全时段；
 *     标题右上；15px 页边距；右下角社团 logo；气温定时次标注
 *     （3/7 天时效每 3h，10/14 天时效每 6h）
 * ===================================================================== */
$(function () {
  'use strict';

  // ---------- 配置 ----------
  const PROXY = '/api/models-proxy?url=';
  const PROXY_TTL_MS = 10 * 60 * 1000;
  const MOBILE_BP = '(max-width: 1000px)';
  // ---------- 位置 ----------
  const DEFAULT_LOC = { name: '深圳市高级中学中心校区', lat: 22.552188, lon: 114.025106 };
	
  // ---------- 位置搜索：乡镇/街道级 → 坐标（Nominatim / OSM 数据源，走代理） ----------
  const GEO_URL = q =>
    PROXY + encodeURIComponent(
      `https://nominatim.openstreetmap.org/search?format=jsonv2` +
      `&q=${encodeURIComponent(q)}` +
      `&countrycodes=cn,hk,mo,tw` +
      `&limit=20&accept-language=zh-CN&addressdetails=1`);


  const REGION_OK = new Set(['CN', 'HK', 'MO', 'TW']);
  const LOC_OSM_VALUE_OK = new Set([
    'city', 'county', 'district', 'municipality',
    'town', 'township', 'suburb', 'borough', 'quarter',
  ]);
  const LOC_OSM_VALUE_BLOCK = new Set([
    'village', 'hamlet', 'neighbourhood', 'isolated_dwelling', 'farm', 'locality',
  ]);

  const HOURLY_VARS = [
    'temperature_2m', 'relative_humidity_2m', 'dew_point_2m',
    'precipitation', 'rain', 'snowfall',
    'pressure_msl', 'wind_speed_10m', 'wind_gusts_10m',
    'cloud_cover', 'weather_code',
  ].join(',');

  const MODELS = {
    gfs:  { suffix: '_gfs_seamless',         label: 'GFS' },
    ifs:  { suffix: '_ecmwf_ifs',            label: 'IFS' },   // ← 修正
    aifs: { suffix: '_ecmwf_aifs025_single', label: 'AIFS' },
  };

  // WMO 天气代码 → 中文描述；图标为 /data/wmoicons/<code>.svg
  const WMO = {
    0: '晴', 1: '少云', 2: '多云', 3: '阴',
    45: '雾', 48: '雾凇',
    51: '毛毛雨', 53: '毛毛雨', 55: '毛毛雨',
    56: '冻毛毛雨', 57: '冻毛毛雨',
    61: '小雨', 63: '中雨', 65: '大雨',
    66: '冻雨', 67: '冻雨',
	68: '雨夹雪', 69: '雨夹雪',
    71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
    80: '阵雨', 81: '阵雨', 82: '阵雨',
    85: '阵雪', 86: '阵雪',
    95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷雨伴冰雹',
  };
  const wmoIcon = code => `/data/wmoicons/${code}.svg`;

  // 要素注册表
  const UNIFIED_DEFS = {
    temperature:   { label: '气温', axisKey: 'temp', type: 'line', color: 'rgba(211, 86, 24, 1)' },
    dew_point:     { label: '露点', axisKey: 'temp', type: 'line', color: 'rgba(255, 153, 41, 1)' },
    apparent:      { label: '体感', axisKey: 'temp', type: 'line', color: 'rgba(243, 199, 93, 1)', computed: true },
    humidity:      { label: '湿度', axisKey: 'pct',  type: 'line', color: 'rgba(131, 165, 253, 1)' },
    wind_speed:    { label: '风速', axisKey: 'wind', type: 'line', color: 'rgba(91, 192, 200, 1)', beaufort: true },
    wind_gusts:    { label: '阵风', axisKey: 'wind', type: 'line', color: 'rgba(255, 134, 169, 1)', beaufort: true },
    pressure:      { label: '气压', axisKey: 'pres', type: 'line', color: 'rgba(72, 116, 203, 0.35)' },
    precipitation: { label: '降水', axisKey: 'rain', type: 'bar',  color: 'rgba(0, 178, 72, 1)' },
  };
  const AXIS_META = {
    temp: { name: '°C',   side: 'left' },
    pres: { name: 'hPa',  side: 'left' },
    pct:  { name: '%',    side: 'right' },
    rain: { name: 'mm',   side: 'right' },
    wind: { name: 'km/h', side: 'right' },
  };
  const AXIS_SLOT_W = 50;
  const RAIN_CAP = 40;
  const WIND_DEFAULT_MAX = 75;
  const STRIP_RAIN_H = 24, STRIP_CLOUD_H = 26, STRIP_GAP = 4;

  // ---------- 状态 ----------
  const state = {
    activeModel: 'aifs',
    activeVars: new Set(['temperature', 'humidity', 'precipitation', 'pressure', 'dew_point']),
    activeStrips: new Set(['cloud']),
    days: 7,
    windUnit: 'kmh',
    loc: null,
    showBands: false,
    data: null,
    timeAxis: [],
    fullTime: [],
    timeMeta: [],   // { md:'X月X日', dd:'MM/DD', hour:8 }
    initTimes: { gfs: null, ifs: null, aifs: null },
    fetchedAt: 0,
  };
  let precipActual = [];

  const mq = window.matchMedia(MOBILE_BP);
  const isMobile = () => mq.matches;

  const MODEL_META_URLS = {
    gfs:  'https://api.open-meteo.com/data/ncep_gfs025/static/meta.json',
    ifs:  'https://api.open-meteo.com/data/ecmwf_ifs/static/meta.json',
    aifs: 'https://api.open-meteo.com/data/ecmwf_aifs025_single/static/meta.json',
  };
  const RUN_DELAY_H = { gfs: 6, ifs: 6, aifs: 6 };

  const chart = echarts.init(document.getElementById('mainChart'));

  // 缩放/平移：重排降水柱宽、附属条、时间轴标签（rAF 节流）
  let dzRaf = null;
  chart.on('dataZoom', () => {
    if (dzRaf) return;
    dzRaf = requestAnimationFrame(() => {
      dzRaf = null;
      layoutBars();
      renderSubStrips();
      renderDailyRain();
	  renderWxStrip(); 
      refreshAxisLabels();
    });
  });

  let lastMobile = isMobile();
  function onViewportChange() {
    const nowMobile = isMobile();
    if (nowMobile !== lastMobile) {
      lastMobile = nowMobile;
      renderAll();
    } else {
      chart.resize();
      layoutBars();
      renderSubStrips();
	  renderWxStrip(); 
      renderDailyRain();
      refreshAxisLabels();
    }
  }
  $(window).on('resize', onViewportChange);
  if (mq.addEventListener) mq.addEventListener('change', onViewportChange);

  function setStatus(msg, isError) {
    const $b = $('#statusBanner');
    if (!msg) { $b.hide(); return; }
    $b.text(msg).toggleClass('error', !!isError).show();
  }

  // ---------- 时间工具：UTC → 北京时间 ----------
  function toBJT(iso) {
    const ms = Date.parse(iso + (iso.length === 16 ? ':00' : '') + 'Z');
    const b = new Date(ms + 8 * 3600 * 1000);
    const p = n => String(n).padStart(2, '0');
    return {
      date: `${b.getUTCMonth() + 1}/${b.getUTCDate()}`,
      time: `${p(b.getUTCHours())}:${p(b.getUTCMinutes())}`,
    };
  }
  function nowBJT() {
    const b = new Date(Date.now() + 8 * 3600000);
    const p = n => String(n).padStart(2, '0');
    return `${b.getUTCMonth() + 1}/${b.getUTCDate()} ${p(b.getUTCHours())}:${p(b.getUTCMinutes())}`;
  }

  // ---------- Steadman 体感温度 ----------
  function apparentTemperature(T, RH, v) {
    if (v > 4.8) return 13.12 + 0.6215 * T - 11.37 * Math.sqrt(v) + 0.3965 * T * Math.sqrt(v);
    return T + 0.33 * RH / 100 * 6.105 * Math.exp(17.27 * T / (237.7 + T)) - 4;
  }

  // ---------- 位置搜索：Nominatim 主源 + Open-Meteo Geocoding 降级 ----------
  const GEO_URL = q =>
    PROXY + encodeURIComponent(
      `https://nominatim.openstreetmap.org/search?format=jsonv2` +
      `&q=${encodeURIComponent(q)}` +
      `&countrycodes=cn,hk,mo,tw` +
      `&limit=20&accept-language=zh-CN&addressdetails=1`);
  const GEO_FALLBACK_URL = q =>
    PROXY + encodeURIComponent(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}` +
      `&count=10&language=zh&format=json`);

  const REGION_OK = new Set(['CN', 'HK', 'MO', 'TW']);
  const LOC_OSM_VALUE_OK = new Set([
    'city', 'county', 'district', 'municipality',
    'town', 'township', 'suburb', 'borough', 'quarter',
  ]);
  const LOC_OSM_VALUE_BLOCK = new Set([
    'village', 'hamlet', 'neighbourhood', 'isolated_dwelling', 'farm', 'locality',
  ]);

  function locLabel(r) {
    const parts = [r.county || r.city || r.district, r.state]
      .filter((v, i, a) => v && a.indexOf(v) === i);
    return parts.length ? `${r.name}（${parts.join('·')}）` : r.name;
  }

  // Nominatim 适配：区县及以上行政区多归类为 boundary/administrative，需放行
  function isAcceptable(r) {
    const cc = (r.countrycode || '').toUpperCase();
    if (cc && !REGION_OK.has(cc)) return false;
    if (r.osm_key === 'boundary') return r.osm_value === 'administrative';
    if (r.osm_key !== 'place') return false;
    if (LOC_OSM_VALUE_BLOCK.has(r.osm_value)) return false;
    return LOC_OSM_VALUE_OK.has(r.osm_value);
  }

  let geoBusy = false, geoLastAt = 0;

  function parseNominatim(j) {
    return (Array.isArray(j) ? j : []).map(r => ({
      name: r.name || (r.display_name || '').split(',')[0],
      latitude: parseFloat(r.lat),
      longitude: parseFloat(r.lon),
      osm_key: r.category,
      osm_value: r.type,
      state: r.address?.state || '',
      county: r.address?.county || '',
      city: r.address?.city || r.address?.municipality || '',
      district: r.address?.district || r.address?.city_district || '',
      countrycode: (r.address?.country_code || '').toUpperCase(),
    }));
  }
  function parseOpenMeteo(j) {
    // 降级源：GeoNames 数据，仅覆盖城市级（无乡镇/街道），聊胜于无
    return (j?.results || []).map(r => ({
      name: r.name, latitude: r.latitude, longitude: r.longitude,
      osm_key: 'place', osm_value: 'city',
      state: r.admin1 || '', county: '', city: r.name || '',
      countrycode: (r.country_code || '').toUpperCase(),
    }));
  }

  async function searchLocation() {
    if (geoBusy) return;                       // 进行中：忽略重复触发
    const q = $('#locInput').val().trim();
    if (!q) return;
    const $btn = $('#locSearchBtn').prop('disabled', true);
    const $box = $('#locResults').empty()
      .html('<div class="loc-empty">🔍 正在查询…</div>').show();
    geoBusy = true;
    const wait = Math.max(0, 1100 - (Date.now() - geoLastAt));
    if (wait) await new Promise(r => setTimeout(r, wait));   // 客户端最小间隔
    geoLastAt = Date.now();
    try {
      let hits = [];
      let res = await fetch(GEO_URL(q));
      if (res.ok) hits = parseNominatim(await res.json()).filter(isAcceptable);
      if (!res.ok || !hits.length) {           // 主源失败/无结果 → 降级
        res = await fetch(GEO_FALLBACK_URL(q));
        if (res.ok) hits = parseOpenMeteo(await res.json()).filter(isAcceptable);
      }
      const seen = new Set();
      const uniq = hits.filter(r => {
        const k = locLabel(r);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      if (!uniq.length) {
        $box.html('<div class="loc-empty">未找到匹配的结果，试试增减行政区划名（如“鼓楼”↔️“鼓楼区”）</div>');
        return;
      }
      $box.empty();
      uniq.slice(0, 12).forEach(r => {
        $('<div class="loc-item">').text(locLabel(r))
          .attr('title', `${r.latitude.toFixed(4)},${r.longitude.toFixed(4)}`)
          .on('click', () => applyLocation(r))
          .appendTo($box);
      });
    } catch (e) {
      console.error('位置搜索失败：', e);      // ← 调试用：出问题时控制台可见真实原因
      $box.html('<div class="loc-empty">查询失败，请稍后重试</div>');
    } finally {
      geoBusy = false;
      $btn.prop('disabled', false);
    }
  }

  function applyLocation(r) {
    $('#locResults').hide();
    state.loc = { name: locLabel(r), lat: r.latitude, lon: r.longitude };
    try { localStorage.setItem('wx_loc', JSON.stringify(state.loc)); } catch {}
    $('#locCur').text('📍 ' + state.loc.name);
    fetchData();
  }
  function resetLocation() {
    state.loc = { ...DEFAULT_LOC };
    try { localStorage.removeItem('wx_loc'); } catch {}
    $('#locCur').text('📍 ' + DEFAULT_LOC.name + '（默认）');
    fetchData();
  }


  // ---------- 字段访问 ----------
  function field(base) {
    const h = state.data?.hourly;
    if (!h) return null;
    const arr = h[base + MODELS[state.activeModel].suffix];
    if (!arr || !arr.some(v => v !== null)) return null;
    return arr;
  }
  function modelHas(base) { return field(base) !== null; }

  const VAR_BASE = {
    temperature: 'temperature_2m', dew_point: 'dew_point_2m',
    humidity: 'relative_humidity_2m', wind_speed: 'wind_speed_10m',
    wind_gusts: 'wind_gusts_10m', pressure: 'pressure_msl',
    precipitation: 'rain', apparent: 'temperature_2m',
  };

  // ---------- 数据获取 ----------
  async function fetchData() {
    setStatus('⏳ 正在获取模式数据…');
    fetchInitTimes();
    const params = new URLSearchParams({
      latitude: state.loc.lat,
      longitude: state.loc.lon,
      hourly: HOURLY_VARS,
      models: 'gfs_seamless,ecmwf_ifs,ecmwf_aifs025_single',
      forecast_days: state.days,
    });
    try {
      const res = await fetch(PROXY + encodeURIComponent(
        'https://api.open-meteo.com/v1/forecast?' + params.toString()));
      const json = await res.json();
      if (json.error) throw new Error(json.reason || 'API 返回错误');
      state.data = json;
      state.timeAxis = json.hourly.time.map(t => {
        const r = toBJT(t);
        return `${r.date} ${r.time.split(':')[0]}时`;
      });
      state.fullTime = json.hourly.time.map(t => {
        const r = toBJT(t);
        return `${r.date} ${r.time}`;
      });
      const p2 = n => String(n).padStart(2, '0');
      state.timeMeta = json.hourly.time.map(t => {
        const r = toBJT(t);
        const [mo, da] = r.date.split('/');
        return { md: `${mo}月${da}日`, dd: `${p2(mo)}/${p2(da)}`, hour: +r.time.split(':')[0] };
      });
      state.fetchedAt = Date.now();
      setStatus('');
    } catch (e) {
      setStatus('❌ 数据获取失败：' + e.message, true);
    }
    updateInitTable();
    updateVarAvailability();
    renderAll();
  }

  // ---------- 要素可用性 ----------
  function updateVarAvailability() {
    if (!state.data) return;
    const label = MODELS[state.activeModel].label;
    $('#varToggles input').each(function () {
      const v = $(this).data('var');
      const available = modelHas(VAR_BASE[v]);
      $(this).prop('disabled', !available);
      const $lbl = $(this).closest('label');
      $lbl.attr('title', available ? '' : `${label} 模式不提供此要素，请切换 GFS / IFS 查看`);
      $lbl.toggleClass('var-disabled', !available);
      if (!available && state.activeVars.has(v)) {
        $(this).prop('checked', false);
        state.activeVars.delete(v);
      }
    });
  }

  function fmtInit(d, estimated) {
    const p = n => String(n).padStart(2, '0');
    const b = new Date(d.getTime() + 8 * 3600000);
    return {
      utc: `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}, ${p(d.getUTCHours())}Z`,
      bjt: `${d.getUTCMonth() + 1}/${b.getUTCDate()} ${p(b.getUTCHours())}:${p(b.getUTCMinutes())}`,
      estimated,
    };
  }

  async function fetchInitTimes() {
    await Promise.allSettled(Object.entries(MODEL_META_URLS).map(async ([k, url]) => {
      try {
        const res = await fetch(PROXY + encodeURIComponent(url));
        const j = await res.json();
        const ts = j.last_run_initialisation_time;
        if (!ts) throw new Error('missing field');
        state.initTimes[k] = fmtInit(new Date(ts * 1000), false);
      } catch {
        const est = Math.floor((Date.now() / 3600000 - RUN_DELAY_H[k]) / 6) * 6;
        state.initTimes[k] = fmtInit(new Date(est * 3600000), true);
      }
    }));
    updateInitTable();
  }

  // ---------- 序列提取 ----------
  function getSeries(varName) {
    const def = UNIFIED_DEFS[varName];
    if (def.computed) {
      const T  = field('temperature_2m');
      const RH = field('relative_humidity_2m');
      const W  = field('wind_speed_10m');
      if (!T || !RH) return null;
      return T.map((t, i) => apparentTemperature(t, RH[i] ?? 50, (W?.[i] ?? 0) / 3.6));
    }
    if (varName === 'precipitation') {
      const rain = field('rain'), snow = field('snowfall');
      if (!rain && !snow) return null;
      const n = state.timeAxis.length;
      return { rain: rain || new Array(n).fill(0), snow: snow || new Array(n).fill(0) };
    }
    return field(VAR_BASE[varName]);
  }

  function aggregate3h(arr) {
    const out = new Array(arr.length).fill(null);
    for (let i = 0; i < arr.length; i += 3) {
      const seg = arr.slice(i, i + 3).filter(v => v != null);
      if (seg.length) out[i] = +seg.reduce((a, b) => a + b, 0).toFixed(1);
    }
    return out;
  }

  function defFormat(v, axisKey) {
    if (v == null || isNaN(v)) return '';
    if (axisKey === 'temp' || axisKey === 'rain' || axisKey === 'wind') return (+v).toFixed(1);
    return Math.round(v);
  }
  function windDisplay(kmh) {
    if (state.windUnit === 'ms') return (kmh / 3.6).toFixed(1) + ' m/s';
    if (state.windUnit === 'kn') return (kmh / 1.852).toFixed(1) + ' kn';
    return kmh.toFixed(1) + ' km/h';
  }
  function cloudColor(pct) {
    pct = Math.max(0, Math.min(100, pct ?? 0));
    const lerp = (a, b, t) => Math.round(a + (b - a) * t);
    const sky = [135, 206, 235], white = [255, 255, 255], dark = [52, 52, 52];
    let rgb;
    if (pct <= 50) { const t = pct / 50; rgb = sky.map((c, i) => lerp(c, white[i], t)); }
    else { const t = (pct - 50) / 50; rgb = white.map((c, i) => lerp(c, dark[i], t)); }
    return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
  }

  function visibleIndexRange(inst = chart) {
    const N = state.timeAxis.length;
    if (inst === chart && isMobile()) return [0, N - 1];
    try {
      const dz = inst.getOption()?.dataZoom?.[0];
      if (!dz) return [0, N - 1];
      const s = dz.startValue != null ? dz.startValue
              : Math.round((dz.start ?? 0) / 100 * (N - 1));
      const e = dz.endValue != null ? dz.endValue
              : Math.round((dz.end ?? 100) / 100 * (N - 1));
      return [Math.max(0, s), Math.min(N - 1, e)];
    } catch { return [0, N - 1]; }
  }

  // 像素几何（DOM 附属条与导出合成共用）
  function chartGeom(inst = chart, range) {
    const N = state.timeAxis.length;
    if (N < 2 || !state.data) return null;
    let x0, step;
    try {
      x0 = inst.convertToPixel({ xAxisIndex: 0 }, 0);
      step = inst.convertToPixel({ xAxisIndex: 0 }, 1) - x0;
    } catch { return null; }
    if (!Number.isFinite(x0) || !Number.isFinite(step) || !(step > 0)) return null;
    const [s, e] = range || visibleIndexRange(inst);
    return { x0, step, visStart: s, visEnd: e };
  }
  // ---------- 时间轴标签（分层架构） ----------
  // 层级由稀到密；取"像素允许的最密一层"（间距×step ≥ 42px）。
  // ≤10 天：02/08/14/20 → 补 05/11/17/23 → 全显
  // ≥14 天：08/20 → 02/08/14/20 → 补 05/11/17/23 → 全显
  const AXIS_RICH = {
    t: { fontSize: 11, color: '#333', lineHeight: 14 },
    d: { fontSize: 10, color: '#888', lineHeight: 13 },
  };
  const MEDIUM_HOURS = new Set([2, 5, 8, 11, 14, 17, 20, 23]);

  function buildAxisPlan(inst = chart, range) {
    const N = state.timeAxis.length;
    if (!N) return;
    let step;
    try {
      step = inst.convertToPixel({ xAxisIndex: 0 }, 1)
           - inst.convertToPixel({ xAxisIndex: 0 }, 0);
    } catch { return; }
    if (!Number.isFinite(step) || step <= 0) return;
    const [s, e] = range || visibleIndexRange(inst);

    // 层级表（稀 → 密），gap = 该层最小相邻时次间隔
    const levels = state.days >= 14
      ? [ { h: new Set([8, 20]), gap: 12 },
          { h: new Set([2, 8, 14, 20]), gap: 6 },
          { h: MEDIUM_HOURS, gap: 3 },
          { h: null, gap: 1 } ]            // null = 全部显示
      : [ { h: new Set([2, 8, 14, 20]), gap: 6 },
          { h: MEDIUM_HOURS, gap: 3 },
          { h: null, gap: 1 } ];
    let hoursShown = levels[0].h;
    for (const lv of levels) if (lv.gap * step >= 42) hoursShown = lv.h;

    const dateOf08 = new Map();
    const firstShown = new Map();
    const shown = new Array(N).fill(false);
    for (let i = s; i <= e; i++) {
      const m = state.timeMeta[i];
      const vis = !hoursShown || hoursShown.has(m.hour);
      shown[i] = vis;
      if (!vis) continue;
      if (!firstShown.has(m.md)) firstShown.set(m.md, i);
      if (m.hour === 8) dateOf08.set(m.md, i);
    }

    const dateIdx = new Set();
    firstShown.forEach((fi, md) => {
      dateIdx.add(dateOf08.get(md) ?? fi);
    });

    axisPlan = {
      interval: i => shown[i],
      formatter: (v, i) => {
        const m = state.timeMeta[i];
        const t = String(m.hour).padStart(2, '0');          // 1️⃣ 纯数字，无"时"字
        return dateIdx.has(i) ? `{t|${t}}\n{d|${m.dd}}` : `{t|${t}}`;
      },
    };
  }
  let axisPlan = { interval: () => true, formatter: v => v };
  function axisLabelConf() {
    return { interval: axisPlan.interval, formatter: axisPlan.formatter, rich: AXIS_RICH };
  }
  function refreshAxisLabels(inst = chart, range) {
    if (!state.data) return;
    buildAxisPlan(inst, range);
    inst.setOption({ xAxis: { axisLabel: axisLabelConf() } });
  }

  // ---------- 渲染总入口 ----------
  function renderAll() {
    const hasWindVar = state.activeVars.has('wind_speed') || state.activeVars.has('wind_gusts');
    $('#beaufortGroup').toggle(hasWindVar);
    $('#unitGroup').toggle(hasWindVar);
    $('#beaufortRef').toggle(hasWindVar);
    $('#stripRainDay').toggle(state.activeVars.has('precipitation') && !!state.data);
    $('#stripCloud').toggle(state.activeStrips.has('cloud') && !!state.data);
    renderUnifiedChart();
    renderSubStrips();
	renderWxStrip(); 
    renderDailyRain();
  }

  // ---------- 统合图表 ----------
  function renderUnifiedChart() {
    if (!state.data) return;
    const keyLabel = MODELS[state.activeModel].label;
    const mobile = isMobile();

    const dataByVar = {};
    for (const v of state.activeVars) {
      const vals = getSeries(v);
      if (vals) dataByVar[v] = vals;
    }
    if (!Object.keys(dataByVar).length) { chart.clear(); return; }

    precipActual = [];
    if (dataByVar.precipitation) {
      const rawRain = aggregate3h(dataByVar.precipitation.rain);
      const snow3h = aggregate3h(dataByVar.precipitation.snow);
      precipActual = rawRain.map((v, i) => +(((v || 0) + (snow3h[i] || 0)).toFixed(1)));
      dataByVar._rain3h = rawRain.map(v => v == null ? null : Math.min(v, RAIN_CAP));
      dataByVar._snow3h = snow3h.map(v => v == null ? null : Math.min(v, RAIN_CAP));
    }

    const statsOf = arrays => {
      const all = arrays.filter(Boolean).flatMap(a => a.filter(Number.isFinite));
      return all.length ? { min: Math.min(...all), max: Math.max(...all) } : null;
    };
    const tempStats = statsOf(['temperature', 'dew_point', 'apparent'].map(v => dataByVar[v]));
    const windStats = statsOf(['wind_speed', 'wind_gusts'].map(v => dataByVar[v]));
    const presStats = statsOf([dataByVar.pressure]);

    const axisRange = {
      temp: tempStats ? { min: Math.floor(tempStats.min - 5), max: Math.ceil(tempStats.max + 5) } : undefined,
      wind: windStats
        ? (windStats.max > WIND_DEFAULT_MAX
            ? { min: 0, max: Math.ceil(windStats.max + 20) }
            : { min: 0, max: WIND_DEFAULT_MAX })
        : { min: 0, max: WIND_DEFAULT_MAX },
      pres: presStats ? { min: Math.floor(presStats.min - 40), max: Math.ceil(presStats.max + 10) } : undefined,
      pct:  { min: 0, max: 100 },
      rain: { min: 0, max: RAIN_CAP },
    };

    const axesNeeded = [];
    for (const v of state.activeVars) {
      const k = UNIFIED_DEFS[v].axisKey;
      if (!axesNeeded.includes(k)) axesNeeded.push(k);
    }
    const leftAxes  = axesNeeded.filter(k => AXIS_META[k].side === 'left');
    const rightAxes = axesNeeded.filter(k => AXIS_META[k].side === 'right');

    const axisIndex = {};
    const yAxis = axesNeeded.map(k => {
      const m = AXIS_META[k];
      const slot = (m.side === 'left' ? leftAxes : rightAxes).indexOf(k);
      axisIndex[k] = axesNeeded.indexOf(k);
      return {
        type: 'value', ...axisRange[k],
        name: mobile ? '' : m.name, position: m.side, offset: slot * AXIS_SLOT_W,
        axisLabel: { show: !mobile },
        axisLine: { show: !mobile },
        axisTick: { show: false },
        splitLine: { show: axisIndex[k] === 0, lineStyle: { opacity: mobile ? 0.6 : 1 } },
        nameTextStyle: mobile ? {} : { align: m.side === 'left' ? 'right' : 'left' },
      };
    });
    const gridRight = mobile ? 8 : 50 + Math.max(0, rightAxes.length - 1) * AXIS_SLOT_W;
    const gridLeft  = mobile ? 8 : 50 + Math.max(0, leftAxes.length - 1) * AXIS_SLOT_W;

    const series = [];
    const seriesAxis = {};
    for (const v of state.activeVars) {
      const def = UNIFIED_DEFS[v];
      seriesAxis[def.label] = def.axisKey;
      if (v === 'precipitation') {
        series.push({
          id: 'rainbar', name: def.label, type: 'bar', stack: 'rain',
          yAxisIndex: axisIndex.rain, barWidth: 20,
          data: dataByVar._rain3h, itemStyle: { color: def.color },
          label: {
            show: true, fontSize: 10, position: 'top',
            formatter: p => {
              const i = p.dataIndex;
              return (precipActual[i] != null && precipActual[i] > 0) ? precipActual[i].toFixed(1) : '';
            },
          },
        });
        series.push({
          id: 'snowbar', name: '降雪', type: 'bar', stack: 'rain',
          yAxisIndex: axisIndex.rain, barWidth: 20,
          data: dataByVar._snow3h, itemStyle: { color: '#aed6f1' },
        });
      } else {
        const vals = dataByVar[v];
        if (!vals) continue;
        series.push({
          name: def.label, type: def.type, yAxisIndex: axisIndex[def.axisKey],
          smooth: true, symbol: 'none',
          lineStyle: { width: 2, ...(def.dashed ? { type: 'dashed' } : {}) },
          data: vals, itemStyle: { color: def.color },
        });
      }
    }

    if ((state.activeVars.has('wind_speed') || state.activeVars.has('wind_gusts')) && state.showBands) {
      const windSeries = series.filter(s => seriesAxis[s.name] === 'wind');
      if (windSeries.length) {
        const maxKmh = Math.max(...windSeries.flatMap(s => s.data.filter(Number.isFinite)));
        if (Number.isFinite(maxKmh)) {
          windSeries[0].markArea = { silent: true, data: beaufortBandsUpTo(maxKmh) };
          const wAxis = yAxis[axisIndex.wind];
          if (maxKmh > wAxis.max) wAxis.max = Math.ceil(maxKmh + 20);
        }
      }
    }

    chart.setOption({
      animation: false,
      title: {
        text: `${keyLabel} 模式预报 · ${state.loc.name}`,
        left: 'center', top: mobile ? 26 : 2,
        textStyle: { fontSize: 14, fontWeight: 500 },
      },
      tooltip: {
        trigger: 'axis',
        confine: true,
        enterable: false,
        formatter: p => {
          try { return multiTooltip(p, seriesAxis); }
          catch (e) { return p[0]?.axisValueLabel || ''; }
        },
        axisPointer: { type: 'cross' },
      },
      legend: {
        selectedMode: false,
        type: mobile ? 'scroll' : 'plain',
        top: 0, left: mobile ? 'center' : 'auto',
        itemWidth: mobile ? 16 : 25,
        itemGap: mobile ? 10 : 16,
        textStyle: { fontSize: mobile ? 11 : 12 },
      },
      grid: { left: gridLeft, right: gridRight, top: mobile ? 64 : 56, bottom: mobile ? 46 : 64 },
      xAxis: {
        type: 'category', data: state.timeAxis,
        axisLabel: axisLabelConf(),
      },
      yAxis,
      dataZoom: mobile ? [] : [
        { type: 'inside', filterMode: 'none' },
        { type: 'slider', height: 18, bottom: 8 },
      ],
      series,
    }, { notMerge: true });

    layoutBars();
    refreshAxisLabels();
  }

  function layoutBars() {
    if (!state.data || !state.activeVars.has('precipitation')) return;
    const N = state.timeAxis.length;
    if (N < 4) return;
    let xa, xb;
    try {
      xa = chart.convertToPixel({ xAxisIndex: 0 }, 0);
      xb = chart.convertToPixel({ xAxisIndex: 0 }, 3);
    } catch { return; }
    if (!Number.isFinite(xa) || !Number.isFinite(xb) || xb === xa) return;
    const w = Math.abs(xb - xa);
    if (w < 2 || w > 200) return;
    chart.setOption({
      series: [
        { id: 'rainbar', barWidth: w },
        { id: 'snowbar', barWidth: w },
      ],
    });
  }

  function multiTooltip(params, seriesAxis) {
    const i = params[0].dataIndex;
    const code = field('weather_code')?.[i];
    const w = (code != null) ? WMO[code] : null;
    let html = `<b>${state.fullTime[i]}</b>（北京时间 · ${MODELS[state.activeModel].label}）`;
    if (w) html += `<br/><img class="wmo-icon" src="${wmoIcon(code)}" width="18" height="18" alt="${w}" onerror="this.style.display='none'"> ${w}`;
    html += '<br/>';
    params.forEach(p => {
      if (p.value == null || p.seriesName === '降雪') return;
      const axis = seriesAxis[p.seriesName];
      let extra = '';
      if (axis === 'wind') {
        const b = beaufortFromKmh(p.value);
        extra = `<b style="color:${b.color}">（${b.level}级 ${b.name}）</b>`;
      }
      if (axis === 'rain') {
        const actual = precipActual[i];
        html += `${p.marker}未来 3 小时降水：${actual != null ? actual.toFixed(1) : '—'} mm<br/>`;
        return;
      }
      const unit = AXIS_META[axis].name.match(/\((.+)\)/)?.[1] || '';
      const shown = axis === 'wind' ? windDisplay(p.value) : defFormat(p.value, axis) + ' ' + unit;
      html += `${p.marker}${p.seriesName}：${shown} ${extra}<br/>`;
    });
    return html;
  }

  // ---------- 天气现象条：WMO 图标行 ----------
  // 规则：连续相同时次段只在首时次显示图标；
  //       可见范围内任两图标间距 < 图标宽度（即会重叠）→ 整行隐藏。
  const WX_ICON_W = 18;
  function renderWxStrip() {
    const $strip = $('#stripWx');
    const $cells = $('#wxCells').empty();
    if (!state.data) { $strip.css('visibility', 'hidden'); return; }
    const geo = chartGeom();
    const code = field('weather_code');
    if (!geo || !code) { $strip.css('visibility', 'hidden'); return; }

    // 可见范围内各"同代码连续段"的首时次
    const starts = [];
    let prev = null;
    for (let i = 0; i < code.length; i++) {
      const c = code[i];
      if (c == null) { prev = null; continue; }
      if (c !== prev) {
        if (i >= geo.visStart && i <= geo.visEnd) starts.push({ i, c });
        prev = c;
      }
    }

    // 重叠判定：任相邻图标间距不足 → 隐藏整行
    for (let k = 1; k < starts.length; k++) {
      if ((starts[k].i - starts[k - 1].i) * geo.step < WX_ICON_W + 2) {
        $strip.css('visibility', 'hidden');
        return;
      }
    }

    $strip.css('visibility', 'visible');
    starts.forEach(s => {
      const x = geo.x0 + s.i * geo.step;
      const desc = WMO[s.c] || '';
      $cells.append(
        `<img class="wx-icon" src="${wmoIcon(s.c)}" style="left:${x}px"` +
        ` title="${state.fullTime[s.i]} ${desc}" alt="${desc}"` +
        ` onerror="this.style.display='none'">`);
    });
  }


  // ---------- 云量条 ----------
  function renderSubStrips() {
    const $cells = $('#cloudCells').empty();
    if (!state.activeStrips.has('cloud') || !state.data) return;
    const geo = chartGeom();
    if (!geo) return;
    const cc = field('cloud_cover');
    const w = Math.max(2, geo.step - 1);
    for (let i = geo.visStart; i <= geo.visEnd; i++) {
      const pct = cc?.[i] ?? 0;
      const left = geo.x0 + i * geo.step - w / 2;
      $cells.append(`<div class="cloud-block" style="left:${left}px;width:${w}px;
        background:${cloudColor(pct)}" title="${state.fullTime[i]} 云量 ${Math.round(pct)}%"></div>`);
    }
  }

  // ---------- 每日降水：08 时 → 次日 08 时求和 ----------
  function dailyRainWindows() {
    const ser = getSeries('precipitation');
    if (!ser) return [];
    const N = state.timeAxis.length;
    const hourly = ser.rain.map((v, i) => (v || 0) + (ser.snow?.[i] || 0));
    const windows = [];
    let start = 0;
    for (let i = 0; i < N; i++) {
      if (state.timeMeta[i].hour === 8) {
        if (i > start) { windows.push([start, i - 1]); start = i; }
        else start = i;
      }
    }
    windows.push([start, N - 1]);
    return windows.map(([s, e]) => {
      let sum = 0;
      for (let i = s; i <= e; i++) sum += hourly[i] || 0;
      const m = state.timeMeta[s];
      return { s, e, sum: +sum.toFixed(1), md: m.md, partial: m.hour !== 8 };
    });
  }

  function renderDailyRain() {
    const $cells = $('#rainDayCells').empty();
    if (!state.activeVars.has('precipitation') || !state.data) return;
    const geo = chartGeom();
    if (!geo) return;
    dailyRainWindows().forEach(wd => {
      if (wd.e < geo.visStart || wd.s > geo.visEnd) return;
      const tip = `${wd.md}${wd.partial ? '（自当前时刻）' : ' 08时'} 至次日 08时 降水量：${wd.sum.toFixed(1)} mm`;
      $cells.append(`<div class="rainday-block${wd.sum > 0 ? ' wet' : ''}"
        style="left:${geo.x0 + wd.s * geo.step}px;width:${(wd.e - wd.s + 1) * geo.step - 1}px" title="${tip}">
        <b>${wd.sum.toFixed(1)}mm</b></div>`);
    });
  }

  // ---------- 导出图气温标注点：定时次（3/7天→每4h；10/14天→每6h） ----------
  function tempLabelPoints() {
    const T = field('temperature_2m');
    if (!T) return [];
    const every = state.days <= 7 ? 4 : 6;
    const out = [];
    for (let i = 0; i < T.length; i++) {
      const v = T[i];
      if (v == null || !Number.isFinite(v)) continue;
      if (state.timeMeta[i].hour % every === 0) out.push({ i, v });
    }
    return out;
  }


  // ---------- logo 预载（走 CDN，jsdelivr 带 CORS 头，可安全绘入 canvas） ----------
  function loadLogo() {
    return new Promise(resolve => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = 'https://cdn.jsdelivr.net/gh/FireflyBush/MeteoClubOnlineWebsite@2026.1115a/data/icons/logo.png';
    });
  }
  let logoPromise = null;

  // ---------- 附属条 canvas 重绘（导出合成用） ----------
  function drawRainStrip(ctx, yTop, scale, geo) {
    const h = STRIP_RAIN_H * scale;
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.fillRect(8 * scale, yTop + (h - 14 * scale) / 2, 64 * scale, 14 * scale);
    ctx.fillStyle = 'rgba(0,0,0,.5)';
    ctx.font = `${11 * scale}px sans-serif`;
    ctx.fillText('🌧 雨量', 13 * scale, yTop + h / 2 + 4 * scale);
    dailyRainWindows().forEach(wd => {
      if (wd.e < geo.visStart || wd.s > geo.visEnd) return;
      const x = (geo.x0 + wd.s * geo.step) * scale;
      const wpx = ((wd.e - wd.s + 1) * geo.step - 1) * scale;
      ctx.fillStyle = wd.sum > 0 ? 'rgba(0,120,215,.18)' : 'rgba(160,196,235,.12)';
      ctx.fillRect(x, yTop, wpx, h);
      ctx.strokeStyle = 'rgba(0,0,0,.15)';
      ctx.strokeRect(x + .5, yTop + .5, wpx - 1, h - 1);
      if (wpx > 22 * scale) {
        ctx.fillStyle = wd.sum > 0 ? '#1565a8' : '#6b8ba4';
        ctx.font = `${10 * scale}px sans-serif`;
        ctx.fillText(`${wd.sum.toFixed(1)}mm`, x + 4 * scale, yTop + h / 2 + 4 * scale);
      }
    });
    return h + STRIP_GAP * scale;
  }

  function drawCloudStrip(ctx, yTop, scale, geo) {
    const h = STRIP_CLOUD_H * scale;
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.fillRect(8 * scale, yTop + (h - 14 * scale) / 2, 58 * scale, 14 * scale);
    ctx.fillStyle = 'rgba(0,0,0,.5)';
    ctx.font = `${11 * scale}px sans-serif`;
    ctx.fillText('☁ 云量', 13 * scale, yTop + h / 2 + 4 * scale);
    const cc = field('cloud_cover');
    const w = Math.max(2, geo.step - 1) * scale;
    const bh = 18 * scale;
    for (let i = geo.visStart; i <= geo.visEnd; i++) {
      const x = (geo.x0 + i * geo.step) * scale - w / 2;
      ctx.fillStyle = cloudColor(cc?.[i] ?? 0);
      ctx.fillRect(x, yTop + (h - bh) / 2, w, bh);
    }
    return h + STRIP_GAP * scale;
  }

  // ---------- 图片导出：离屏临时图表（用毕即从 DOM 移除，零残留） ----------
  function exportChart() {
    if (!state.data) { setStatus('⏳ 数据尚未加载，无法导出', true); return; }
    setStatus('⏳ 正在生成图片…');
    logoPromise = logoPromise || loadLogo();
    logoPromise.then(logo => { try {
      // —— 每次新建离屏容器（fixed 定位 + 不可见，且导出后彻底移除） ——
      const host = document.createElement('div');
      host.id = 'exportHost';
      host.style.cssText =
        'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;z-index:-1;';
      host.style.width  = chart.getWidth() + 'px';
      host.style.height = chart.getHeight() + 'px';
      document.body.appendChild(host);
      const expChart = echarts.init(host, null, { renderer: 'canvas' });

      // 出图后统一清理：dispose + 移除容器（无论成功失败）
      const cleanup = () => {
        try { expChart.dispose(); } catch {}
        if (host.parentNode) host.parentNode.removeChild(host);
      };

      // —— 复制主图表 option，叠加导出专用配置 ——
      const opt = chart.getOption();
      opt.animation = false;
      opt.dataZoom = [];                                                     // 永远全时段
      opt.title = (opt.title || []).map(t => ({ ...t, left: 'right', right: 8, top: 2 })); // 标题右上
      expChart.setOption(opt);

      requestAnimationFrame(() => requestAnimationFrame(() => { try {
        const N = state.timeAxis.length;
        refreshAxisLabels(expChart, [0, N - 1]);
        const geo = chartGeom(expChart, [0, N - 1]);

        // —— 气温定时次标注点：dispose 前取好像素坐标 ——
        let labelPts = [];
        if (state.activeVars.has('temperature')) {
          const pts = tempLabelPoints();
          const si = (opt.series || []).findIndex(s => s.name === '气温');
          if (pts.length && si >= 0) {
            labelPts = pts.map(e => {
              try {
                const p = expChart.convertToPixel({ seriesIndex: si }, [e.i, e.v]);
                return { x: p[0], y: p[1], v: e.v };
              } catch { return null; }
            }).filter(Boolean);
          }
        }

        const scale = 2;
        const url = expChart.getDataURL({ pixelRatio: scale, type: 'png', backgroundColor: '#fff' });
        cleanup();                       // ← 立即清理，不留任何 DOM 残留

        const PAD = 15;                  // 页边距
        const padPx = PAD * scale;
        const showRain  = state.activeVars.has('precipitation');
        const showCloud = state.activeStrips.has('cloud');
        const stripsH = (showRain ? STRIP_RAIN_H + STRIP_GAP : 0)
                      + (showCloud ? STRIP_CLOUD_H + STRIP_GAP : 0);
        const footerH = 40;

        const img = new Image();
        img.onload = () => { try {
          const canvas = document.createElement('canvas');
          canvas.width  = img.width + 2 * padPx;
          canvas.height = img.height + 2 * padPx + Math.round(stripsH * scale) + footerH * scale;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, padPx, padPx);

          // 附属条（平移进边距坐标系）
          ctx.save();
          ctx.translate(padPx, padPx);
          let yy = img.height;
          if (geo) {
            if (showRain)  yy += drawRainStrip(ctx, yy, scale, geo);
            if (showCloud) yy += drawCloudStrip(ctx, yy, scale, geo);
          }
          ctx.restore();
          const y = padPx + yy;

          // —— 气温定时次标注：小圆点 + 数字，统一置于点上方 ——
          labelPts.forEach(pt => {
            const cx = padPx + pt.x * scale;
            const cy = padPx + pt.y * scale;
            ctx.beginPath();
            ctx.arc(cx, cy, 3 * scale, 0, Math.PI * 2);
            ctx.fillStyle = '#d35618';
            ctx.fill();
            ctx.strokeStyle = '#fff';
            ctx.lineWidth = 1.2 * scale;
            ctx.stroke();
            ctx.font = `${10 * scale}px sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'bottom';
            ctx.fillStyle = '#d35618';
            ctx.fillText(pt.v.toFixed(1) + '°', cx, cy - 4 * scale);
          });

          // 页脚（左下）
          const init = state.initTimes[state.activeModel];
          const foot = `${MODELS[state.activeModel].label} · ${state.loc.name}` +
            ` · 起报 ${init ? (init.estimated ? '≈' : '') + init.bjt : '—'}` +
            ` · 生成于 ${nowBJT()}（UTC+8, 北京时） · smc-club.pages.dev / meteoszshs.netlify.app`;
          ctx.fillStyle = 'rgba(0,0,0,.45)';
          ctx.font = `${11 * scale}px sans-serif`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'alphabetic';
          ctx.fillText(foot, padPx, y + 20 * scale);
          // logo（右下角）
          if (logo) {
            const lh = 28 * scale;
            const lw = logo.width / logo.height * lh;
            ctx.drawImage(logo, canvas.width - lw - padPx,
                          y + (footerH * scale - lh) / 2, lw, lh);
          }
          // 触发下载（隐藏锚点，点击后立即移除）
          const a = document.createElement('a');
          a.style.display = 'none';
          a.download = `models_${MODELS[state.activeModel].label}_${state.loc.name}_${Date.now()}.png`;
          a.href = canvas.toDataURL('image/png');
          document.body.appendChild(a);
          a.click();
          a.remove();
          setStatus('');
        } catch (e) { setStatus('❌ 图片合成失败：' + e.message, true); } };
        img.onerror = () => setStatus('❌ 图表图像读取失败', true);
        img.src = url;
      } catch (e) { cleanup(); setStatus('❌ 导出失败：' + e.message, true); } }));
    } catch (e) { setStatus('❌ 导出失败：' + e.message, true); } });
  }

  (function buildBeaufortRef() {
    BEAUFORT_SCALE.forEach(b => {
      $('#beaufortGrid').append(`
        <div class="beaufort-item" style="border-left:3px solid ${b.color}">
          <strong>${b.level}级 ${b.name}</strong>
          <span>${b.max === Infinity ? '≥203' : b.min + '–' + b.max} km/h</span>
          <small>${b.desc}</small>
        </div>`);
    });
  })();

  function updateInitTable() {
    for (const [k, sel] of [['gfs', '#initGfs'], ['ifs', '#initIfs'], ['aifs', '#initAifs']]) {
      const t = state.initTimes[k];
      if (!t) { $(sel).text('—').removeAttr('title'); continue; }
      $(sel).text((t.estimated ? '≈' : '') + t.bjt)
            .attr('title', `起报 ${t.utc}（UTC）${t.estimated ? '，按发布计划估算' : ''}`);
    }
  }

  function tickCountdown() {
    if (!state.fetchedAt) return;
    const left = PROXY_TTL_MS - (Date.now() - state.fetchedAt);
    $('#cacheCountdown').text(left <= 0 ? '已可刷新' : Math.ceil(left / 60000) + ' 分钟后');
  }
  setInterval(tickCountdown, 1000);

  // ---------- 事件绑定 ----------
  $('#modeSelect .mode-btn').on('click', function () {
    $('#modeSelect .mode-btn').removeClass('active');
    $(this).addClass('active');
    state.activeModel = $(this).data('model');
    updateVarAvailability();
    renderAll();
  });

  $('#varToggles input').on('change', function () {
    const v = $(this).data('var');
    $(this).is(':checked') ? state.activeVars.add(v) : state.activeVars.delete(v);
    if (!state.activeVars.size) { $(this).prop('checked', true); state.activeVars.add(v); return; }
    renderAll();
  });

  $('#stripToggles input').on('change', function () {
    const s = $(this).data('strip');
    $(this).is(':checked') ? state.activeStrips.add(s) : state.activeStrips.delete(s);
    renderAll();
  });

  $('#daysSel').on('change', function () {
    state.days = +$(this).val();
    fetchData();
  });

  $('#locSearchBtn').on('click', searchLocation);
  $('#locResetBtn').on('click', resetLocation);
  $('#locInput').on('keydown', e => { if (e.key === 'Enter') searchLocation(); });
  $(document).on('click', e => { if (!$(e.target).closest('#locBar').length) $('#locResults').hide(); });

  try { state.loc = JSON.parse(localStorage.getItem('wx_loc')) || null; } catch {}
  if (!state.loc) state.loc = { ...DEFAULT_LOC };
  $('#locCur').text('📍 ' + state.loc.name + (state.loc.name === DEFAULT_LOC.name ? '（默认）' : ''));

  $('#unitSel').on('change', function () {
    state.windUnit = $(this).val();
    renderAll();
  });

  $('#chkBands').on('change', function () {
    state.showBands = $(this).is(':checked');
    renderAll();
  });

  $('#refreshBtn').on('click', () => fetchData());
  $('#exportBtn').on('click', exportChart);

  fetchData();

  window.__models = { state, renderAll };
});
