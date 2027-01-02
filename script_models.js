/* =====================================================================
 * script_models.js —— 模式预报查询页
 * 数据源：Open-Meteo /v1/forecast 单请求，一次拉取三模式全部要素
 * 页面逻辑：三选一展示单个模式；切换模式/要素纯前端重绘，不重新请求
 * 时间：API 返回 UTC，前端统一转换为北京时间（UTC+8）显示
 * 本版更新：
 * · 气温标注：每日最高/最低温必标；其余时次按像素密度自适应
 *   （3天→每3h，7天→每6h，10/14天→08/20）；加粗 + 白描边；
 *   峰上方 / 谷下方 / 其余按斜率置于线路上方一侧
 * · 降水轴动态：上限 = nice(最高3h降水×3)，使最高柱约占 1/3 高；仍封顶 40 mm
 * · 风向条（#stripWx）：在气温打点时次画箭头，指向风的去向，按蒲福风级着色
 *   天气现象行废弃
 * · 导出：标题左 / 图例右；页脚只保留 模式·起报·来源
 * ===================================================================== */
$(function () {
  'use strict';

  // ---------- 配置 ----------
  const PROXY = '/api/models-proxy?url=';
  const PROXY_TTL_MS = 10 * 60 * 1000;
  const MOBILE_BP = '(max-width: 1000px)';

  // ---------- 位置 ----------
  const DEFAULT_LOC = { name: '深高中心校区', lat: 22.552188, lon: 114.025106 };

  // ---------- 位置搜索：乡镇/街道级 → 坐标（Nominatim / OSM 数据源，走代理） ----------
  const GEO_URL = q =>
    PROXY + encodeURIComponent(
      'https://nominatim.openstreetmap.org/search?format=jsonv2' +
      `&q=${encodeURIComponent(q)}` +
      '&countrycodes=cn,hk,mo,tw' +
      '&limit=20&accept-language=zh-CN&addressdetails=1');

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
    'precipitation', 'rain', 'showers', 'snowfall',
    'pressure_msl', 'wind_speed_10m', 'wind_gusts_10m', 'wind_direction_10m',
    'cloud_cover', 'weather_code',
  ].join(',');

  const MODELS = {
    gfs:  { suffix: '_gfs_seamless', label: 'GFS' },
    ifs:  { suffix: '_ecmwf_ifs', label: 'IFS' },
    aifs: { suffix: '_ecmwf_aifs025_single', label: 'AIFS' },
  };

  // WMO 天气代码 → 中文描述（tooltip 用）
  const WMO = {
    0: '晴', 1: '少云', 2: '多云', 3: '阴', 45: '雾', 48: '雾凇',
    51: '毛毛雨', 53: '毛毛雨', 55: '毛毛雨', 56: '冻毛毛雨', 57: '冻毛毛雨',
    61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨',
    68: '雨夹雪', 69: '雨夹雪', 71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
    80: '阵雨', 81: '阵雨', 82: '阵雨', 85: '阵雪', 86: '阵雪',
    95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷雨伴冰雹',
  };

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
    temp: { name: '°C', side: 'left' },
    pres: { name: 'hPa', side: 'left' },
    pct:  { name: '%', side: 'right' },
    rain: { name: 'mm', side: 'right' },
    wind: { name: 'km/h', side: 'right' },
  };
  const AXIS_SLOT_W = 50;
  const RAIN_CAP = 40;                                   // 降水轴封顶
  const RAIN_TICKS = [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, RAIN_CAP];
  const WIND_DEFAULT_MAX = 75;
  const STRIP_RAIN_H = 24, STRIP_CLOUD_H = 26, STRIP_WIND_H = 24, STRIP_GAP = 4;

  // 风向条：按蒲福风级着色（浅→深：静风灰、微风蓝、清风黄、强风橙、大风红）
  const WIND_COLORS = ['#aab4be', '#aab4be', '#6aa6e8', '#3f8fe0', '#f0b84a',
                       '#e09a2d', '#e8743a', '#e2572b', '#c93a2f', '#a02c2c', '#7a1f1f'];
  const COMPASS16 = ['北', '北东北', '东北', '东东北', '东', '东东南', '东南', '南东南',
                    '南', '南西南', '西南', '西西南', '西', '西西北', '西北', '北西北'];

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
    timeMeta: [],  // { md:'X月X日', dd:'MM/DD', hour:8 }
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

  let lastMobile = isMobile();
  function onViewportChange() {
    const nowMobile = isMobile();
    if (nowMobile !== lastMobile) {
      lastMobile = nowMobile;
      renderAll();
    } else {
      chart.resize();
      layoutBars();
      renderWindStrip();
      renderSubStrips();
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

  // ---------- Steadman 体感温度 ----------
  function apparentTemperature(T, RH, v) {
    if (v > 4.8) return 13.12 + 0.6215 * T - 11.37 * Math.sqrt(v) + 0.3965 * T * Math.sqrt(v);
    return T + 0.33 * RH / 100 * 6.105 * Math.exp(17.27 * T / (237.7 + T)) - 4;
  }

  // ---------- 位置搜索 ----------
  function locLabel(r) {
    const parts = [r.county || r.city || r.district, r.state]
      .filter((v, i, a) => v && a.indexOf(v) === i);
    return parts.length ? `${r.name}（${parts.join('·')}）` : r.name;
  }

  function isAcceptable(r) {
    const cc = (r.countrycode || '').toUpperCase();
    if (cc && !REGION_OK.has(cc)) return false;
    if (r.osm_key === 'boundary') return r.osm_value === 'administrative';
    if (r.osm_key !== 'place') return false;
    if (LOC_OSM_VALUE_BLOCK.has(r.osm_value)) return false;
    return LOC_OSM_VALUE_OK.has(r.osm_value);
  }

  // 客户端节流：进行中锁 + 上次请求时间
  let geoBusy = false, geoLastAt = 0;

  async function searchLocation() {
    if (geoBusy) return;
    const q = $('#locInput').val().trim();
    if (!q) return;
    const $btn = $('#locSearchBtn').prop('disabled', true);
    const $box = $('#locResults').empty().show();
    geoBusy = true;
    const wait = Math.max(0, 1100 - (Date.now() - geoLastAt));   // 1.1s 最小间隔
    if (wait) await new Promise(r => setTimeout(r, wait));
    geoLastAt = Date.now();
    try {
      const res = await fetch(GEO_URL(q));
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      const hits = (Array.isArray(j) ? j : []).map(r => ({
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
      })).filter(isAcceptable);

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
      uniq.slice(0, 12).forEach(r => {
        $('<div>').addClass('loc-item').text(locLabel(r))
          .attr('title', `${r.latitude.toFixed(4)},${r.longitude.toFixed(4)}`)
          .on('click', () => applyLocation(r))
          .appendTo($box);
      });
    } catch {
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
    temperature: 'temperature_2m',
    dew_point: 'dew_point_2m',
    humidity: 'relative_humidity_2m',
    wind_speed: 'wind_speed_10m',
    wind_gusts: 'wind_gusts_10m',
    pressure: 'pressure_msl',
    precipitation: 'precipitation',
    apparent: 'temperature_2m',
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
      const res = await fetch(PROXY + encodeURIComponent('https://api.open-meteo.com/v1/forecast?' + params.toString()));
      const text = await res.text();
      let json;
      try { json = JSON.parse(text); } catch {
        throw new Error(res.status === 403 ? '代理拒绝了该数据源（白名单未包含）' : `代理/上游返回非 JSON（HTTP ${res.status}）`);
      }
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
        return {
          md: `${mo}月${da}日`,
          dd: `${p2(mo)}/${p2(da)}`,
          hour: +r.time.split(':')[0],
        };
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
      const T = field('temperature_2m');
      const RH = field('relative_humidity_2m');
      const W = field('wind_speed_10m');
      if (!T || !RH) return null;
      return T.map((t, i) => apparentTemperature(t, RH[i] ?? 50, (W?.[i] ?? 0) / 3.6));
    }
    if (varName === 'precipitation') {
      // 总量唯一来源 = precipitation（mm 水当量）；液态 = rain + showers；固态 = 总量 − 液态
      const total = field('precipitation');
      if (!total) return null;
      const rain = field('rain');
      const showers = field('showers');
      const snowOf = (v, i) => {
        const liquid = (rain?.[i] || 0) + (showers?.[i] || 0);
        return Math.max(0, v - Math.min(liquid, v));
      };
      return {
        rain: total.map((v, i) => v == null ? null : +(v - snowOf(v, i)).toFixed(2)),
        snow: total.map((v, i) => v == null ? 0    : +snowOf(v, i).toFixed(2)),
      };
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
    if (pct <= 50) {
      const t = pct / 50;
      rgb = sky.map((c, i) => lerp(c, white[i], t));
    } else {
      const t = (pct - 50) / 50;
      rgb = white.map((c, i) => lerp(c, dark[i], t));
    }
    return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
  }

  // 时间轴不再缩放，可见范围恒为全时段
  function visibleIndexRange() {
    const N = state.timeAxis.length;
    return [0, N - 1];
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
    const [s, e] = range || visibleIndexRange();
    return { x0, step, visStart: s, visEnd: e };
  }

  // ---------- 时间轴标签（分层架构） ----------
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
      step = inst.convertToPixel({ xAxisIndex: 0 }, 1) - inst.convertToPixel({ xAxisIndex: 0 }, 0);
    } catch { return; }
    if (!Number.isFinite(step) || step <= 0) return;
    const [s, e] = range || visibleIndexRange();

    const levels = state.days >= 14
      ? [
          { h: new Set([8, 20]), gap: 12 },
          { h: new Set([2, 8, 14, 20]), gap: 6 },
          { h: MEDIUM_HOURS, gap: 3 },
          { h: null, gap: 1 },
        ]
      : [
          { h: new Set([2, 8, 14, 20]), gap: 6 },
          { h: MEDIUM_HOURS, gap: 3 },
          { h: null, gap: 1 },
        ];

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
    firstShown.forEach((fi, md) => { dateIdx.add(dateOf08.get(md) ?? fi); });

    axisPlan = {
      interval: i => shown[i],
      formatter: (v, i) => {
        const m = state.timeMeta[i];
        const t = String(m.hour).padStart(2, '0');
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
    renderWindStrip();
    renderSubStrips();
    renderDailyRain();
  }

  // ---------- 打点时次 ----------
  // 规则：每日最高/最低温必标；其余按时次，取"像素允许的最密一层"（间距×step ≥ 30px）
  //   3 天 → 02/05/08/11/14/17/20/23（每 3h）
  //   7 天 → 02/08/14/20（每 6h）
  //   10/14 天 → 08/20（每 12h）
  // 与极值点相距 < 26px 的常规点让位给极值点
  const LABEL_LEVELS = [
    { h: new Set([8, 20]), gap: 12 },
    { h: new Set([2, 8, 14, 20]), gap: 6 },
    { h: MEDIUM_HOURS, gap: 3 },
  ];
  const LABEL_MIN_PX = 30, LABEL_NEAR_PX = 26;

  function labelPoints(geo) {
    const T = field('temperature_2m');
    if (!T) return [];
    const N = T.length;
    const step = geo ? geo.step : (chart.getWidth() || 1000) / Math.max(1, N);
    let hours = LABEL_LEVELS[0].h;
    for (const lv of LABEL_LEVELS) if (lv.gap * step >= LABEL_MIN_PX) hours = lv.h;

    // 每日极值
    const ext = new Map();   // i → 'max' | 'min'
    const byDay = new Map();
    for (let i = 0; i < N; i++) {
      if (T[i] == null || !Number.isFinite(T[i])) continue;
      const md = state.timeMeta[i].md;
      if (!byDay.has(md)) byDay.set(md, []);
      byDay.get(md).push(i);
    }
    byDay.forEach(idx => {
      let hi = idx[0], lo = idx[0];
      idx.forEach(i => { if (T[i] > T[hi]) hi = i; if (T[i] < T[lo]) lo = i; });
      ext.set(hi, 'max');
      ext.set(lo, 'min');
    });

    const picked = new Set(ext.keys());
    for (let i = 0; i < N; i++) {
      if (T[i] == null || !hours.has(state.timeMeta[i].hour)) continue;
      let tooNear = false;
      for (const e of ext.keys()) {
        if (Math.abs(i - e) * step < LABEL_NEAR_PX) { tooNear = true; break; }
      }
      if (!tooNear) picked.add(i);
    }
    return [...picked].sort((a, b) => a - b).map(i => ({ i, v: T[i], kind: ext.get(i) || null }));
  }

  // 气温系列数据：打点处改为对象项，带加粗白描边标签
  // 峰 → 上方；谷 → 下方；其余 → 按线段斜率推向线路的上侧
  function tempLabelData(T, pts, tempRange) {
    const at = new Map(pts.map(p => [p.i, p]));
    const span = (tempRange && (tempRange.max - tempRange.min)) || 20;
    return T.map((v, i) => {
      if (v == null || !at.has(i)) return v;
      const prev = T[i - 1], next = T[i + 1];
      const kind = at.get(i).kind;
      let pos;
      if (kind === 'max') pos = [0, -13];
      else if (kind === 'min') pos = [0, 14];
      else {
        // 像素斜率（y 向下）：上升为负；标签横向顺斜率偏移，使之落在线路上方
        const slopePx = ((prev ?? v) - (next ?? v)) / 2 / span * 400;
        pos = [Math.max(-14, Math.min(14, slopePx * 1.5)), -11];
      }
      return { value: v, symbol: 'circle', symbolSize: 4,
               label: { show: true, position: pos, formatter: v.toFixed(1) + '°' } };
    });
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
    }

    const statsOf = arrays => {
      const all = arrays.filter(Boolean).flatMap(a => Array.isArray(a) ? a.filter(Number.isFinite) : []);
      return all.length ? { min: Math.min(...all), max: Math.max(...all) } : null;
    };
    const tempStats = statsOf(['temperature', 'dew_point', 'apparent'].map(v => dataByVar[v]));
    const windStats = statsOf(['wind_speed', 'wind_gusts'].map(v => dataByVar[v]));
    const presStats = statsOf([dataByVar.pressure]);

    // 降水轴：最高柱 ≈ 1/3 高；封顶 RAIN_CAP
    const rainMaxActual = precipActual.length ? Math.max(...precipActual) : 0;
    const rainAxisMax = rainMaxActual > 0
      ? RAIN_TICKS.find(t => t >= rainMaxActual * 3) ?? RAIN_CAP
      : 10;
    const rainCapped = rainMaxActual > RAIN_CAP;

    const axisRange = {
      temp: tempStats ? { min: Math.floor(tempStats.min - 5), max: Math.ceil(tempStats.max + 5) } : undefined,
      wind: windStats
        ? (windStats.max > WIND_DEFAULT_MAX
            ? { min: 0, max: Math.ceil(windStats.max + 20) }
            : { min: 0, max: WIND_DEFAULT_MAX })
        : { min: 0, max: WIND_DEFAULT_MAX },
      pres: presStats ? { min: Math.floor(presStats.min - 40), max: Math.ceil(presStats.max + 10) } : undefined,
      pct:  { min: 0, max: 100 },
      rain: { min: 0, max: rainAxisMax },
    };

    const axesNeeded = [];
    for (const v of state.activeVars) {
      const k = UNIFIED_DEFS[v].axisKey;
      if (!axesNeeded.includes(k)) axesNeeded.push(k);
    }
    const leftAxes = axesNeeded.filter(k => AXIS_META[k].side === 'left');
    const rightAxes = axesNeeded.filter(k => AXIS_META[k].side === 'right');

    const axisIndex = {};
    const yAxis = axesNeeded.map(k => {
      const m = AXIS_META[k];
      const slot = (m.side === 'left' ? leftAxes : rightAxes).indexOf(k);
      axisIndex[k] = axesNeeded.indexOf(k);
      return {
        type: 'value',
        ...axisRange[k],
        name: mobile ? '' : m.name,
        position: m.side,
        offset: slot * AXIS_SLOT_W,
        axisLabel: { show: !mobile },
        axisLine: { show: !mobile },
        axisTick: { show: false },
        splitLine: { show: axisIndex[k] === 0, lineStyle: { opacity: mobile ? 0.6 : 1 } },
        nameTextStyle: mobile ? {} : { align: m.side === 'left' ? 'right' : 'left' },
      };
    });

    const gridRight = mobile ? 8 : 50 + Math.max(0, rightAxes.length - 1) * AXIS_SLOT_W;
    const gridLeft = mobile ? 8 : 50 + Math.max(0, leftAxes.length - 1) * AXIS_SLOT_W;

    const N = state.timeAxis.length;
    const stepPx = (chart.getWidth() || 1000) / Math.max(1, N);
    const labelDenseEnough = stepPx * 3 >= 24;   // 3h 柱宽是否容得下数字

    const series = [];
    const seriesAxis = {};
    for (const v of state.activeVars) {
      const def = UNIFIED_DEFS[v];
      seriesAxis[def.label] = def.axisKey;
      if (v === 'precipitation') {
        series.push({
          id: 'rainbar', name: def.label, type: 'bar', stack: 'rain',
          yAxisIndex: axisIndex.rain, barWidth: 20,
          data: dataByVar._rain3h,
          itemStyle: { color: def.color },
          label: {
            show: true, fontSize: 10, position: 'top',
            color: '#1565a8', textBorderColor: '#fff', textBorderWidth: 2,
            formatter: p => {
              const i = p.dataIndex;
              const v = precipActual[i];
              if (v == null || v <= 0) return '';
              // 小量且柱距密集时不逐柱标数（避免 0.0/0.1 挤成一团）；≥1 mm 始终标
              return (v >= 1 || labelDenseEnough) ? (rainCapped && v > RAIN_CAP ? '>' : '') + v.toFixed(1) : '';
            },
          },
        });
        series.push({
          id: 'snowbar', name: '降雪', type: 'bar', stack: 'rain',
          yAxisIndex: axisIndex.rain, barWidth: 20,
          data: dataByVar._snow3h,
          itemStyle: { color: '#aed6f1' },
        });
      } else {
        const vals = dataByVar[v];
        if (!vals) continue;
        const isTemp = v === 'temperature';
        series.push({
          name: def.label, type: def.type,
          yAxisIndex: axisIndex[def.axisKey],
          smooth: true, symbol: 'none',
          lineStyle: { width: 2, ...(def.dashed ? { type: 'dashed' } : {}) },
          data: isTemp ? tempLabelData(vals, labelPoints(), axisRange.temp) : vals,
          itemStyle: { color: def.color },
          label: {
            show: false, fontSize: 11, fontWeight: 'bold', color: '#d35618',
            textBorderColor: '#fff', textBorderWidth: 3, textBorderType: 'solid',
          },
        });
      }
    }
    dataByVar._rain3h = dataByVar._rain3h || [];   // 占位，供上方引用
    if (dataByVar.precipitation) {
      // 3h 柱数据：封顶到 RAIN_CAP（堆叠总和不超过封顶）
      const rawRain = aggregate3h(dataByVar.precipitation.rain);
      const snow3h = aggregate3h(dataByVar.precipitation.snow);
      dataByVar._rain3h = rawRain.map(v => v == null ? null : Math.min(v, RAIN_CAP));
      dataByVar._snow3h = snow3h.map(v => v == null ? null : Math.min(v, RAIN_CAP));
    }

    if ((state.activeVars.has('wind_speed') || state.activeVars.has('wind_gusts')) && state.showBands) {
      const windSeries = series.filter(s => seriesAxis[s.name] === 'wind');
      if (windSeries.length) {
        const maxKmh = Math.max(...windSeries.flatMap(s => (s.data || []).filter(x => Number.isFinite(x))));
        if (Number.isFinite(maxKmh)) {
          windSeries[0].markArea = { silent: true, data: beaufortBandsUpTo(maxKmh) };
          const wAxis = yAxis[axisIndex.wind];
          if (maxKmh > wAxis.max) wAxis.max = Math.ceil(maxKmh + 20);
        }
      }
    }

    // 图例宽度估算（item + 间距 + 文字宽 + itemGap）
    const legendEstimate = () => {
      const fs = mobile ? 11 : 12, iw = mobile ? 16 : 25, gap = mobile ? 10 : 16;
      let w = 0;
      state.activeVars.forEach(k => { w += iw + 6 + UNIFIED_DEFS[k].label.length * fs + gap; });
      return w;
    };

    chart.setOption({
      animation: false,
      title: {
        text: `${keyLabel} 模式预报 · ${state.loc.name}`,
        left: 8, top: mobile ? 26 : 2,
        textStyle: { fontSize: 14, fontWeight: 500 },
        width: Math.max(160, chart.getWidth() - legendEstimate() - 40),
        overflow: 'truncate', ellipsis: '…',
      },
      tooltip: {
        trigger: 'axis', confine: true, enterable: false,
        formatter: p => {
          try { return multiTooltip(p, seriesAxis); }
          catch (e) { return p[0]?.axisValueLabel || ''; }
        },
        axisPointer: { type: 'cross' },
      },
      legend: {
        selectedMode: false,
        type: mobile ? 'scroll' : 'plain',
        top: mobile ? 0 : 4,
        left: mobile ? 0 : 'auto', right: mobile ? 0 : 8,
        itemWidth: mobile ? 16 : 25, itemGap: mobile ? 10 : 16,
        textStyle: { fontSize: mobile ? 11 : 12 },
      },
      grid: { left: gridLeft, right: gridRight, top: mobile ? 64 : 56, bottom: mobile ? 46 : 64 },
      xAxis: { type: 'category', data: state.timeAxis, axisLabel: axisLabelConf() },
      yAxis,
      series,
    }, { notMerge: true });

    layoutBars();
    refreshAxisLabels();
  }

  function layoutBars(inst = chart) {
    if (!state.data || !state.activeVars.has('precipitation')) return;
    const geo = chartGeom(inst);
    if (!geo || !(geo.step > 0)) return;
    const w = +(geo.step * 3).toFixed(2);   // 一个 3h 桶 = 3 个时次宽
    if (w < 1) return;
    inst.setOption({ series: [{ id: 'rainbar', barWidth: w }, { id: 'snowbar', barWidth: w }] });
  }

  function multiTooltip(params, seriesAxis) {
    const i = params[0].dataIndex;
    const code = field('weather_code')?.[i];
    const w = (code != null) ? WMO[code] : null;
    let html = `${state.fullTime[i]}（北京时间 · ${MODELS[state.activeModel].label}）`;
    if (w) html += ` · ${w}`;
    html += '<br>';
    // 风向（独立于要素开关，始终给出）
    const wd = field('wind_direction_10m')?.[i];
    const ws = field('wind_speed_10m')?.[i];
    if (wd != null) {
      const c = COMPASS16[Math.round(wd / 22.5) % 16];
      const b = beaufortFromKmh(ws ?? 0);
      html += `🌬 风来向 ${c}（${Math.round(wd)}°）· ${windDisplay(ws ?? 0)}（${b.level}级 ${b.name}）<br>`;
    }
    params.forEach(p => {
      if (p.value == null || p.seriesName === '降雪') return;
      const axis = seriesAxis[p.seriesName];
      let extra = '';
      if (axis === 'wind') {
        const b = beaufortFromKmh(p.value);
        extra = `（${b.level}级 ${b.name}）`;
      }
      if (axis === 'rain') {
        const actual = precipActual[i];
        html += `${p.marker}未来 3 小时降水：${actual != null ? actual.toFixed(1) : '—'} mm<br>`;
        return;
      }
      const unit = AXIS_META[axis].name;
      const shown = axis === 'wind' ? windDisplay(p.value) : defFormat(p.value, axis) + ' ' + unit;
      html += `${p.marker}${p.seriesName}：${shown} ${extra}<br>`;
    });
    return html;
  }

  // ---------- 风向条（#stripWx / #wxCells，位于主图上方） ----------
  // 在气温打点时次画箭头；与上一个箭头间距 < 22px 的自动抽稀
  const WIND_MIN_PX = 22;

  function windPoints(geo) {
    const dir = field('wind_direction_10m');
    if (!geo || !dir) return [];
    const spd = field('wind_speed_10m') || [];
    let lastX = -Infinity;
    const out = [];
    for (const p of labelPoints(geo)) {
      const d = dir[p.i];
      if (d == null) continue;
      const x = geo.x0 + p.i * geo.step;
      if (x - lastX < WIND_MIN_PX) continue;
      lastX = x;
      const b = beaufortFromKmh(spd[p.i] ?? 0);
      out.push({ x, i: p.i, dir: d, kmh: spd[p.i] ?? 0, b, color: WIND_COLORS[Math.min(b.level, WIND_COLORS.length - 1)] });
    }
    return out;
  }

  const windTip = p => {
    const c = COMPASS16[Math.round(p.dir / 22.5) % 16];
    return `${state.fullTime[p.i]} · 风来向 ${c}（${Math.round(p.dir)}°）\n${p.b.level}级 ${p.b.name} · ${windDisplay(p.kmh)}`;
  };
  const windArrowSvg = deg =>
    `<svg viewBox="0 0 24 24" width="18" height="18" style="display:block;transform:rotate(${deg}deg)">` +
    `<path d="M12 2 L19 20 L12 16 L5 20 Z" fill="currentColor" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/></svg>`;

  function renderWindStrip() {
    const $strip = $('#stripWx');
    const $cells = $('#wxCells').empty();
    if (!state.data) { $strip.hide(); return; }
    const pts = windPoints(chartGeom());
    if (!pts.length) { $strip.hide(); return; }
    $strip.show();
    pts.forEach(p => {
      // 箭头默认朝上（北）；风来向 d → 吹向 d+180
      $('<span>').addClass('wx-icon').css({ left: p.x + 'px', color: p.color })
        .attr('title', windTip(p))
        .html(windArrowSvg(p.dir + 180))
        .appendTo($cells);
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
      $('<div>').addClass('cloud-block')
        .css({ left: left + 'px', width: w + 'px', background: cloudColor(pct) })
        .attr('title', `${state.fullTime[i]} 云量 ${Math.round(pct)}%`)
        .appendTo($cells);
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
        if (i > start) {
          windows.push([start, i - 1]);
          start = i;
        } else start = i;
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
      const left = geo.x0 + wd.s * geo.step;
      const width = Math.max(0, (wd.e - wd.s + 1) * geo.step - 1);
      const tip = `${wd.md}${wd.partial ? '（自当前时刻）' : ' 08时'} 至次日 08时 降水量：${wd.sum.toFixed(1)} mm`;
      const $b = $('<div>').addClass('rainday-block').toggleClass('wet', wd.sum > 0)
        .css({ left: left + 'px', width: width + 'px' })
        .attr('title', tip)
        .appendTo($cells);
      if (wd.sum > 0) $('<b>').text(`${wd.sum.toFixed(1)}mm`).appendTo($b);
      else $b.text(`${wd.sum.toFixed(1)}mm`);
    });
  }

  // ---------- logo 预载 ----------
  function loadLogo() {
    return new Promise(resolve => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = (window.CDN_BASE || 'https://cdn.jsdelivr.net/gh/FireflyBush/MeteoClubOnlineWebsite@2026.1220') + '/data/icons/logo.png';
    });
  }
  let logoPromise = null;

  // ---------- 附属条 canvas 重绘（导出合成用） ----------
  function stripTag(ctx, yTop, h, scale, text) {
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.fillRect(8 * scale, yTop + (h - 14 * scale) / 2, 64 * scale, 14 * scale);
    ctx.fillStyle = 'rgba(0,0,0,.5)';
    ctx.font = `${11 * scale}px sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(text, 13 * scale, yTop + h / 2 + 4 * scale);
  }

  function drawWindStrip(ctx, yTop, scale, geo) {
    const h = STRIP_WIND_H * scale;
    stripTag(ctx, yTop, h, scale, '🌬 风向');
    windPoints(geo).forEach(p => {
      ctx.save();
      ctx.translate(p.x * scale, yTop + h / 2);
      ctx.rotate((p.dir + 180) * Math.PI / 180);
      const s = scale;
      ctx.beginPath();
      ctx.moveTo(0, -8 * s); ctx.lineTo(6 * s, 7 * s); ctx.lineTo(0, 4 * s); ctx.lineTo(-6 * s, 7 * s);
      ctx.closePath();
      ctx.fillStyle = p.color;
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.2 * s;
      ctx.stroke();
      ctx.restore();
    });
    return h + STRIP_GAP * scale;
  }

  function drawRainStrip(ctx, yTop, scale, geo) {
    const h = STRIP_RAIN_H * scale;
    stripTag(ctx, yTop, h, scale, '🌧 雨量');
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
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(`${wd.sum.toFixed(1)}mm`, x + 4 * scale, yTop + h / 2 + 4 * scale);
      }
    });
    return h + STRIP_GAP * scale;
  }

  function drawCloudStrip(ctx, yTop, scale, geo) {
    const h = STRIP_CLOUD_H * scale;
    stripTag(ctx, yTop, h, scale, '☁ 云量');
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
    if (!state.data) {
      setStatus('⏳ 数据尚未加载，无法导出', true);
      return;
    }
    setStatus('⏳ 正在生成图片…');
    logoPromise = logoPromise || loadLogo();
    logoPromise.then(logo => {
      try {
        const host = document.createElement('div');
        host.id = 'exportHost';
        host.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;pointer-events:none;z-index:-1;';
        host.style.width = chart.getWidth() + 'px';
        host.style.height = chart.getHeight() + 'px';
        document.body.appendChild(host);
        const expChart = echarts.init(host, null, { renderer: 'canvas' });

        const cleanup = () => {
          try { expChart.dispose(); } catch {}
          if (host.parentNode) host.parentNode.removeChild(host);
        };

        // 复制主图表 option（含气温标注、标题左/图例右）
        const opt = chart.getOption();
        opt.animation = false;
        expChart.setOption(opt);

        requestAnimationFrame(() => requestAnimationFrame(() => {
          try {
            const N = state.timeAxis.length;
            refreshAxisLabels(expChart, [0, N - 1]);
            const geo = chartGeom(expChart, [0, N - 1]);
            layoutBars(expChart);

            const scale = 2;
            const url = expChart.getDataURL({ pixelRatio: scale, type: 'png', backgroundColor: '#fff' });
            cleanup();

            const PAD = 15;
            const padPx = PAD * scale;
            const showWind = !!field('wind_direction_10m');
            const showRain = state.activeVars.has('precipitation');
            const showCloud = state.activeStrips.has('cloud');
            const stripsH = (showWind ? STRIP_WIND_H + STRIP_GAP : 0)
              + (showRain ? STRIP_RAIN_H + STRIP_GAP : 0)
              + (showCloud ? STRIP_CLOUD_H + STRIP_GAP : 0);
            const footerH = 36;

            const img = new Image();
            img.onload = () => {
              try {
                const canvas = document.createElement('canvas');
                canvas.width = img.width + 2 * padPx;
                canvas.height = img.height + 2 * padPx + Math.round(stripsH * scale) + footerH * scale;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#fff';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(img, padPx, padPx);

                ctx.save();
                ctx.translate(padPx, padPx);
                let yy = img.height;
                if (geo) {
                  if (showWind) yy += drawWindStrip(ctx, yy, scale, geo);
                  if (showRain) yy += drawRainStrip(ctx, yy, scale, geo);
                  if (showCloud) yy += drawCloudStrip(ctx, yy, scale, geo);
                }
                ctx.restore();
                const y = padPx + yy;

                // 页脚：只保留 模式 · 起报 · 来源（地点已在标题中；生成时间不随图传递）
                const init = state.initTimes[state.activeModel];
                const foot = `${MODELS[state.activeModel].label} 模式 · 起报 ${init ? (init.estimated ? '≈' : '') + init.bjt : '—'}` +
                  ` · 数据 Open-Meteo · smc-club.pages.dev`;
                ctx.fillStyle = 'rgba(0,0,0,.45)';
                ctx.font = `${11 * scale}px sans-serif`;
                ctx.textAlign = 'left';
                ctx.textBaseline = 'alphabetic';
                ctx.fillText(foot, padPx, y + 20 * scale);

                if (logo) {
                  const lh = 26 * scale;
                  const lw = logo.width / logo.height * lh;
                  ctx.drawImage(logo, canvas.width - lw - padPx, y + (footerH * scale - lh) / 2, lw, lh);
                }

                const a = document.createElement('a');
                a.style.display = 'none';
                a.download = `models_${MODELS[state.activeModel].label}_${Date.now()}.png`;
                a.href = canvas.toDataURL('image/png');
                document.body.appendChild(a);
                a.click();
                a.remove();
                setStatus('');
              } catch (e) {
                setStatus('❌ 图片合成失败：' + e.message, true);
              }
            };
            img.onerror = () => setStatus('❌ 图表图像读取失败', true);
            img.src = url;
          } catch (e) {
            cleanup();
            setStatus('❌ 导出失败：' + e.message, true);
          }
        }));
      } catch (e) {
        setStatus('❌ 导出失败：' + e.message, true);
      }
    });
  }

  (function buildBeaufortRef() {
    BEAUFORT_SCALE.forEach(b => {
      $('#beaufortGrid').append(
        `<div class="beaufort-item"><span>${b.level}级 ${b.name}</span>` +
        `<small>${b.max === Infinity ? '≥203' : b.min + '–' + b.max} km/h</small>` +
        `<small>${b.desc}</small></div>`);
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
    if (!state.activeVars.size) {
      $(this).prop('checked', true);
      state.activeVars.add(v);
      return;
    }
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
  $(document).on('click', e => {
    if (!$(e.target).closest('#locBar').length) $('#locResults').hide();
  });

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
