/* =====================================================================
 * script_models.js —— 模式预报查询页
 * 数据源：Open-Meteo /v1/forecast 单请求，一次拉取三模式全部要素
 *   models = gfs_seamless, ecmwf_ifs, ecmwf_aifs025_single
 * 页面逻辑：三选一展示单个模式；切换模式/要素纯前端重绘，不重新请求
 * 缓存：服务端 Function 10 分钟边缘缓存（functions/api/models-proxy.js）
 * 时间：API 返回 UTC，前端统一转为北京时间（UTC+8）显示
 * 要素可用性：模式不提供的要素，开关自动禁用并标注，不再静默跳过
 * 更新：WMO 图标改用 /data/wmoicons/<code>.svg；时间轴每日 08 时锚定加粗；
 *       新增每日降水条（08→08 求和）；新增图片导出（图表 canvas + 附属条重绘合成）
 * ===================================================================== */
$(function () {
  'use strict';

  // ---------- 配置 ----------
  const PROXY = '/api/models-proxy?url=';
  const PROXY_TTL_MS = 10 * 60 * 1000;
  const MOBILE_BP = '(max-width: 1000px)';
  const MOBILE_CHART_W = 900;
  // ---------- 位置 ----------
  const DEFAULT_LOC = { name: '深圳市高级中学中心校区', lat: 22.552188, lon: 114.025106 };

  // ---------- 位置搜索：乡镇/街道级 → 坐标（Photon / OSM 数据源） ----------
  // Photon 返回 GeoJSON：features[].geometry.coordinates = [lon, lat]（经度在前！）
  const GEO_URL = q =>
    `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}` +
    `&lat=${DEFAULT_LOC.lat}&lon=${DEFAULT_LOC.lon}&lang=default&limit=20`;
  const REGION_OK = new Set(['CN', 'HK', 'MO', 'TW']);
  // 放行的行政区划颗粒度（osm_value）
  const LOC_OSM_VALUE_OK = new Set([
    'city', 'county', 'district', 'municipality',
    'town', 'township', 'suburb', 'borough', 'quarter',
  ]);
  // 明确排除：行政村及以下、楼盘小区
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
    ifs:  { suffix: '_ecmwf_ifs04',          label: 'IFS' },
    aifs: { suffix: '_ecmwf_aifs025_single', label: 'AIFS' },
  };

  // 1️⃣ WMO 天气代码 → 中文描述；图标为 /data/wmoicons/<code>.svg
  const WMO = {
    0: '晴', 1: '少云', 2: '多云', 3: '阴',
    45: '雾', 48: '雾凇',
    51: '毛毛雨', 53: '毛毛雨', 55: '毛毛雨',
    56: '冻毛毛雨', 57: '冻毛毛雨',
    61: '小雨', 63: '中雨', 65: '大雨',
    66: '冻雨', 67: '冻雨',
	68: '雨夹雪', 69: '雨夹雪',
    71: '小雪', 73: '中雪', 75: '大雪', 77: '冰粒',
    80: '阵雨', 81: '阵雨', 82: '阵雨',
    85: '阵雪', 86: '阵雪',
    95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷雨伴冰雹',
  };
  const wmoIcon = code => `/data/wmoicons/${code}.svg`;

  // 要素注册表：axisKey = 同单位共轴分组（要素色已按微调版合并）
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
  // 附属条几何常量（与 models.css 保持一致，导出图片时复用）
  const STRIP_RAIN_H = 24, STRIP_CLOUD_H = 26, STRIP_GAP = 4;

  // ---------- 状态 ----------
  const state = {
    activeModel: 'aifs',
    activeVars: new Set(['temperature', 'humidity', 'precipitation']),
    activeStrips: new Set(['cloud']),
    days: 7,
    windUnit: 'kmh',
    loc: null,
    showBands: false,
    data: null,
    timeAxis: [],
    fullTime: [],
    timeMeta: [],        // 2️⃣ 与 timeAxis 平行：{ md:'X月X日', hour:8 }
    hourStep: 1,         // 2️⃣ 非 08 时标签的显示步长（小时）
    firstEightIdx: -1,   // 2️⃣ 首个 08 时的索引（步长锚点）
    initTimes: { gfs: null, ifs: null, aifs: null },
    fetchedAt: 0,
  };
  let precipActual = [];

  const mq = window.matchMedia(MOBILE_BP);
  const isMobile = () => mq.matches;

  // Metadata API：各模式起报时间查询地址
  const MODEL_META_URLS = {
    gfs:  'https://api.open-meteo.com/data/ncep_gfs025/static/meta.json',
    ifs:  'https://api.open-meteo.com/data/ecmwf_ifs/static/meta.json',
    aifs: 'https://api.open-meteo.com/data/ecmwf_aifs025_single/static/meta.json',
  };
  const RUN_DELAY_H = { gfs: 6, ifs: 6, aifs: 6 };

  const chart = echarts.init(document.getElementById('mainChart'));

  // 缩放/平移时实时重排降水柱宽、云量条、每日降水条，并更新时间轴步长（rAF 节流）
  let dzRaf = null;
  chart.on('dataZoom', () => {
    if (dzRaf) return;
    dzRaf = requestAnimationFrame(() => {
      dzRaf = null;
      layoutBars();
      renderSubStrips();
      renderDailyRain();
      updateTimeLabelStep();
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
      renderDailyRain();
      updateTimeLabelStep();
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
  // 4️⃣ 导出图片页脚用的"当前北京时间"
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

  // ---------- 位置搜索 ----------
  function locLabel(r) {
    const parts = [r.county || r.city || r.district, r.state]
      .filter((v, i, a) => v && a.indexOf(v) === i);
    return parts.length ? `${r.name}（${parts.join('·')}）` : r.name;
  }
  function isAcceptable(r) {
    const cc = (r.countrycode || '').toUpperCase();
    if (!REGION_OK.has(cc)) return false;
    if (r.osm_key !== 'place') return false;
    if (LOC_OSM_VALUE_BLOCK.has(r.osm_value)) return false;
    return LOC_OSM_VALUE_OK.has(r.osm_value);
  }
  async function searchLocation() {
    const q = $('#locInput').val().trim();
    if (!q) return;
    const $box = $('#locResults').empty().show();
    try {
      const res = await fetch(GEO_URL(q));
      const j = await res.json();
      const hits = (j.features || [])
        .map(f => ({
          ...f.properties,
          latitude: f.geometry.coordinates[1],
          longitude: f.geometry.coordinates[0],
        }))
        .filter(isAcceptable);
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
        $('<div class="loc-item">').text(locLabel(r))
          .attr('title', `${r.latitude.toFixed(4)},${r.longitude.toFixed(4)}`)
          .on('click', () => applyLocation(r))
          .appendTo($box);
      });
    } catch {
      $box.html('<div class="loc-empty">查询失败，请稍后重试</div>');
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
      // 2️⃣3️⃣ 构建时间元数据 + 08 时锚点索引
      state.timeMeta = json.hourly.time.map(t => {
        const r = toBJT(t);
        const [mo, da] = r.date.split('/');
        return { md: `${mo}月${da}日`, hour: +r.time.split(':')[0] };
      });
      state.firstEightIdx = state.timeMeta.findIndex(m => m.hour === 8);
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

  function visibleIndexRange() {
    const N = state.timeAxis.length;
    if (isMobile()) return [0, N - 1];
    try {
      const dz = chart.getOption()?.dataZoom?.[0];
      if (!dz) return [0, N - 1];
      const s = dz.startValue != null ? dz.startValue
              : Math.round((dz.start ?? 0) / 100 * (N - 1));
      const e = dz.endValue != null ? dz.endValue
              : Math.round((dz.end ?? 100) / 100 * (N - 1));
      return [Math.max(0, s), Math.min(N - 1, e)];
    } catch { return [0, N - 1]; }
  }

  // 附属条几何：像素坐标 + 可见索引范围（DOM 附属条与导出合成共用）
  function chartGeom() {
    const N = state.timeAxis.length;
    if (N < 2 || !state.data) return null;
    let x0, step;
    try {
      x0 = chart.convertToPixel({ xAxisIndex: 0 }, 0);
      step = chart.convertToPixel({ xAxisIndex: 0 }, 1) - x0;
    } catch { return null; }
    if (!Number.isFinite(x0) || !Number.isFinite(step) || !(step > 0)) return null;
    const [s, e] = visibleIndexRange();
    return { x0, step, visStart: s, visEnd: e };
  }

  // 2️⃣ x 轴标签规则：08 时恒显示；其余按 hourStep 步长、锚定首个 08 时
  function labelInterval(index) {
    const m = state.timeMeta[index];
    if (!m) return false;
    if (m.hour === 8) return true;
    if (state.hourStep === 1) return true;
    return state.firstEightIdx >= 0 &&
           (index - state.firstEightIdx) % state.hourStep === 0;
  }
  // 2️⃣ 依据缩放后的小时像素宽度，自适应非 08 时标签间隔
  function updateTimeLabelStep() {
    if (!state.data) return;
    let step;
    try {
      step = chart.convertToPixel({ xAxisIndex: 0 }, 1)
           - chart.convertToPixel({ xAxisIndex: 0 }, 0);
    } catch { return; }
    if (!Number.isFinite(step) || step <= 0) return;
    const need = 40 / step;
    const h = [1, 2, 3, 6, 12, 24].find(s => s >= need) || 24;
    if (h !== state.hourStep) {
      state.hourStep = h;
      chart.setOption({ xAxis: { axisLabel: { interval: labelInterval } } });
    }
  }

  // ---------- 渲染总入口 ----------
  function renderAll() {
    const hasWindVar = state.activeVars.has('wind_speed') || state.activeVars.has('wind_gusts');
    $('#beaufortGroup').toggle(hasWindVar);
    $('#unitGroup').toggle(hasWindVar);
    $('#beaufortRef').toggle(hasWindVar);
    $('#stripRainDay').toggle(state.activeVars.has('precipitation') && !!state.data);  // 3️⃣
    $('#stripCloud').toggle(state.activeStrips.has('cloud') && !!state.data);
    renderUnifiedChart();
    renderSubStrips();
    renderDailyRain();                                                                  // 3️⃣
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

    const legendConf = {
      selectedMode: false,
      type: mobile ? 'scroll' : 'plain',
      top: 0, left: mobile ? 'center' : 'auto',
      itemWidth: mobile ? 16 : 25,
      itemGap: mobile ? 10 : 16,
      textStyle: { fontSize: mobile ? 11 : 12 },
    };
    const titleConf = {
      text: `${keyLabel} 模式预报 · ${state.loc.name}`,
      left: 'center',
      top: mobile ? 26 : 2,
      textStyle: { fontSize: 14, fontWeight: 500 },
    };

    chart.setOption({
      animation: false,
      title: titleConf,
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
      legend: legendConf,
      grid: { left: gridLeft, right: gridRight, top: mobile ? 64 : 56, bottom: mobile ? 28 : 60 },
      // 2️⃣ 时间轴：每日 08 时锚定加粗，其余时次按 hourStep 自适应
      xAxis: {
        type: 'category', data: state.timeAxis,
        axisLabel: {
          interval: labelInterval,
          hideOverlap: true,
          fontSize: mobile ? 10 : 12,
          formatter: (value, index) => {
            const m = state.timeMeta[index];
            if (m && m.hour === 8) return `{day|${m.md} 08时}`;
            return value.replace(/^.*\s/, '');
          },
          rich: { day: { fontWeight: 'bold', fontSize: mobile ? 11 : 13, color: '#1a1a1a' } },
        },
      },
      yAxis,
      dataZoom: mobile ? [] : [
        { type: 'inside', filterMode: 'none' },
        { type: 'slider', height: 18, bottom: 8 },
      ],
      series,
    }, { notMerge: true });

    layoutBars();
    updateTimeLabelStep();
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
    // 1️⃣ SVG 天气图标（缺文件时 onerror 自动隐藏，仅剩文字）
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

  // ---------- 3️⃣ 每日降水：08 时 → 次日 08 时求和（首日自起点累加） ----------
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
        <span>${wd.md}</span><b>${wd.sum.toFixed(1)}mm</b></div>`);
    });
  }

  // ---------- 4️⃣ 图片导出（方案A：图表 canvas + 手工重绘附属条合成） ----------
  function drawRainStrip(ctx, yTop, scale, geo) {
    const h = STRIP_RAIN_H * scale;
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.fillRect(8 * scale, yTop + (h - 14 * scale) / 2, 64 * scale, 14 * scale);
    ctx.fillStyle = 'rgba(0,0,0,.5)';
    ctx.font = `${11 * scale}px sans-serif`;
    ctx.fillText('🌧 日降水', 13 * scale, yTop + h / 2 + 4 * scale);
    dailyRainWindows().forEach(wd => {
      if (wd.e < geo.visStart || wd.s > geo.visEnd) return;
      const x = (geo.x0 + wd.s * geo.step) * scale;
      const wpx = ((wd.e - wd.s + 1) * geo.step - 1) * scale;
      ctx.fillStyle = wd.sum > 0 ? 'rgba(0,120,215,.18)' : 'rgba(160,196,235,.12)';
      ctx.fillRect(x, yTop, wpx, h);
      ctx.strokeStyle = 'rgba(0,0,0,.15)';
      ctx.strokeRect(x + .5, yTop + .5, wpx - 1, h - 1);
      ctx.fillStyle = wd.sum > 0 ? '#1565a8' : '#6b8ba4';
      ctx.font = `${10 * scale}px sans-serif`;
      const val = `${wd.sum.toFixed(1)}mm`;
      if (wpx > 90 * scale) {
        ctx.fillText(wd.md, x + 5 * scale, yTop + h / 2 + 4 * scale);
        ctx.fillText(val, x + wpx - 5 * scale - ctx.measureText(val).width, yTop + h / 2 + 4 * scale);
      } else if (wpx > 30 * scale) {
        ctx.fillText(val, x + 3 * scale, yTop + h / 2 + 4 * scale);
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

  function exportChart() {
    if (!state.data) { setStatus('⏳ 数据尚未加载，无法导出', true); return; }
    setStatus('⏳ 正在生成图片…');
    try {
      const url = chart.getDataURL({ pixelRatio: 2, type: 'png', backgroundColor: '#fff' });
      const img = new Image();
      img.onload = () => {
        try {
          const scale = img.width / chart.getWidth();
          const geo = chartGeom();
          const showRain = state.activeVars.has('precipitation');
          const showCloud = state.activeStrips.has('cloud');
          const stripsH = (showRain ? STRIP_RAIN_H + STRIP_GAP : 0)
                        + (showCloud ? STRIP_CLOUD_H + STRIP_GAP : 0);
          const footerH = 26;
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height + Math.round(stripsH * scale) + Math.round(footerH * scale);
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0);
          let y = img.height;
          if (geo) {
            if (showRain)  y += drawRainStrip(ctx, y, scale, geo);
            if (showCloud) y += drawCloudStrip(ctx, y, scale, geo);
          }
          // 页脚：生成时间 · 模式起报 · 数据来源（图片流出后仍可溯源）
          const init = state.initTimes[state.activeModel];
          const foot = `${MODELS[state.activeModel].label} 模式预报 · ${state.loc.name}` +
            ` · 起报 ${init ? (init.estimated ? '≈' : '') + init.bjt : '—'}` +
            ` · 生成于 ${nowBJT()}（北京时） · 数据：Open-Meteo · 气象深高`;
          ctx.fillStyle = 'rgba(0,0,0,.45)';
          ctx.font = `${11 * scale}px sans-serif`;
          ctx.fillText(foot, 8 * scale, y + 16 * scale);
          // 触发下载
          const a = document.createElement('a');
          a.download = `models_${MODELS[state.activeModel].label}_${state.loc.name}_${Date.now()}.png`;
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
      setStatus('❌ 导出失败：' + e.message, true);
    }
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

  // 初始化：恢复上次选择，否则用默认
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
  $('#exportBtn').on('click', exportChart);   // 4️⃣

  fetchData();

  window.__models = { state, renderAll };
});
