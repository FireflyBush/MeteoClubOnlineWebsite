/* =====================================================================
 * script_models_brief.js —— 模式预报（简明版）
 * 数据源 / 地点搜索 / 时间处理与 script_models.js 完全一致：
 *   同一代理（/api/models-proxy）、同一请求参数与三模式单请求，
 *   仅追加 wind_direction_10m 用于绘制风向箭头；切换模式纯前端重绘。
 * 呈现：
 *   · "一周天气"网格：7 天一行，白天/夜间图标、天气现象、最高/最低气温曲线带、
 *     日降水量、昼夜风向箭头与风级
 *   · 逐小时条：所选日 08 时 → 次日 08 时（与 models 页日窗口口径一致）
 * 时间：API 返回 UTC，前端统一转换为北京时间（UTC+8）显示
 * ===================================================================== */
$(function () {
  'use strict';

  // ---------- 配置（与 models 页一致） ----------
  const PROXY = '/api/models-proxy?url=';
  const DEFAULT_LOC = { name: '深高中心校区', lat: 22.552188, lon: 114.025106 };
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

  // 与 models 页相同的要素表，仅追加风向（画箭头用）
  const HOURLY_VARS = [
    'temperature_2m', 'relative_humidity_2m', 'dew_point_2m',
    'precipitation', 'rain', 'showers', 'snowfall',
    'pressure_msl', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m',
    'cloud_cover', 'weather_code',
  ].join(',');

  const MODELS = {
    gfs:  { suffix: '_gfs_seamless', label: 'GFS' },
    ifs:  { suffix: '_ecmwf_ifs', label: 'IFS' },
    aifs: { suffix: '_ecmwf_aifs025_single', label: 'AIFS' },
  };
  const MODEL_META_URLS = {
    gfs:  'https://api.open-meteo.com/data/ncep_gfs025/static/meta.json',
    ifs:  'https://api.open-meteo.com/data/ecmwf_ifs/static/meta.json',
    aifs: 'https://api.open-meteo.com/data/ecmwf_aifs025_single/static/meta.json',
  };
  const RUN_DELAY_H = { gfs: 6, ifs: 6, aifs: 6 };

  // WMO 天气代码 → 中文描述（与 models 页一致）；图标为 /data/wmoicons/{code}.svg（无夜间版）
  const WMO = {
    0: '晴', 1: '少云', 2: '多云', 3: '阴', 45: '雾', 48: '雾凇',
    51: '毛毛雨', 53: '毛毛雨', 55: '毛毛雨', 56: '冻毛毛雨', 57: '冻毛毛雨',
    61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨',
    68: '雨夹雪', 69: '雨夹雪', 71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
    80: '阵雨', 81: '阵雨', 82: '阵雨', 85: '阵雪', 86: '阵雪',
    95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷雨伴冰雹',
  };
  // 严重程度排序：用于挑选白天/夜间"最主要"的天气现象
  const WMO_SEV = {
    0: 0, 1: 1, 2: 2, 3: 3, 45: 4, 48: 4,
    51: 5, 53: 5, 55: 6, 56: 6, 57: 6,
    61: 7, 63: 8, 65: 9, 66: 9, 67: 9, 68: 8, 69: 8,
    71: 7, 73: 8, 75: 9, 77: 7, 80: 7, 81: 8, 82: 10, 85: 7, 86: 8,
    95: 10, 96: 11, 99: 11,
  };
  const wmoIcon = code => `${window.CDN_BASE || ''}/data/wmoicons/${code}.svg`;

  // ---------- 本页常量 ----------
  const DAYS = 14;            // 固定请求 14 天，两个页签共用一份数据
  const RANGE = 7;            // 每页 7 天
  const DAY_CHART_H = 190, DAY_PAD = 30;
  const HOUR_CHART_H = 110, HOUR_PAD = 26;

  const state = {
    activeModel: 'aifs',
    loc: null,
    data: null,
    timeMeta: [],   // { md:'X月X日', dd:'MM/DD', hour:8 }
    timeMs: [],     // 各时次 UTC 毫秒，用于判断"已过去"与日期归属
    initTimes: { gfs: null, ifs: null, aifs: null },
    start: 0,       // 当前页签起始日
    selDay: 0,      // 逐小时条所示日
  };
  let days = [];   // 解析后的逐日统计（随模式重算）

  // ---------- 时间工具：UTC → 北京时间（与 models 页一致） ----------
  function toBJT(iso) {
    const ms = Date.parse(iso + (iso.length === 16 ? ':00' : '') + 'Z');
    const b = new Date(ms + 8 * 3600 * 1000);
    const p = n => String(n).padStart(2, '0');
    return {
      date: `${b.getUTCMonth() + 1}/${b.getUTCDate()}`,
      time: `${p(b.getUTCHours())}:${p(b.getUTCMinutes())}`,
    };
  }
  const pad = n => String(n).padStart(2, '0');
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

  function setStatus(msg, isError) {
    const $b = $('#statusBanner');
    if (!msg) { $b.hide(); return; }
    $b.text(msg).toggleClass('error', !!isError).show();
  }

  // ---------- 位置搜索（与 models 页完全一致，含 1.1s 客户端节流） ----------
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
  let geoBusy = false, geoLastAt = 0;

  async function searchLocation() {
    if (geoBusy) return;
    const q = $('#locInput').val().trim();
    if (!q) return;
    const $btn = $('#locSearchBtn').prop('disabled', true);
    const $box = $('#locResults').empty().show();
    geoBusy = true;
    const wait = Math.max(0, 1100 - (Date.now() - geoLastAt));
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
        $('<div>').text(locLabel(r))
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

  // ---------- 字段访问（与 models 页一致） ----------
  function field(base) {
    const h = state.data?.hourly;
    if (!h) return null;
    const arr = h[base + MODELS[state.activeModel].suffix];
    if (!arr || !arr.some(v => v !== null)) return null;
    return arr;
  }
  // 降水口径与 models 页一致：总量 = precipitation（mm 水当量，含固态）
  function precipHourly() { return field('precipitation'); }

  // ---------- 数据获取（与 models 页一致，仅 forecast_days 固定 14） ----------
  async function fetchData() {
    setStatus('⏳ 正在获取模式数据…');
    fetchInitTimes();
    const params = new URLSearchParams({
      latitude: state.loc.lat,
      longitude: state.loc.lon,
      hourly: HOURLY_VARS,
      models: 'gfs_seamless,ecmwf_ifs,ecmwf_aifs025_single',
      forecast_days: DAYS,
    });
    try {
      const res = await fetch(PROXY + encodeURIComponent(
        'https://api.open-meteo.com/v1/forecast' + '?' + params.toString()));
      const json = await res.json();
      if (json.error) throw new Error(json.reason || 'API 返回错误');
      state.data = json;
      state.timeMeta = json.hourly.time.map(t => {
        const r = toBJT(t);
        const [mo, da] = r.date.split('/');
        return { md: `${mo}月${da}日`, dd: `${pad(mo)}/${pad(da)}`, hour: +r.time.split(':')[0] };
      });
      state.timeMs = json.hourly.time.map(t => Date.parse(t + (t.length === 16 ? ':00' : '') + 'Z'));
      setStatus('');
    } catch (e) {
      setStatus('❌ 数据获取失败：' + e.message, true);
    }
    updateInitTable();
    computeDays();
    renderAll();
  }

  // ---------- 起报时间（与 models 页一致） ----------
  function fmtInit(d, estimated) {
    const b = new Date(d.getTime() + 8 * 3600000);
    return {
      utc: `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}, ${pad(d.getUTCHours())}Z`,
      bjt: `${d.getUTCMonth() + 1}/${b.getUTCDate()} ${pad(b.getUTCHours())}:${pad(b.getUTCMinutes())}`,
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
  function updateInitTable() {
    for (const [k, sel] of [['gfs', '#initGfs'], ['ifs', '#initIfs'], ['aifs', '#initAifs']]) {
      const t = state.initTimes[k];
      if (!t) { $(sel).text('—').removeAttr('title'); continue; }
      $(sel).text((t.estimated ? '≈' : '') + t.bjt)
        .attr('title', `起报 ${t.utc}（UTC）${t.estimated ? '，按发布计划估算' : ''}`);
    }
    const t = state.initTimes[state.activeModel];
    $('#briefMeta').text(`${MODELS[state.activeModel].label} · 起报 ${t ? (t.estimated ? '≈' : '') + t.bjt : '—'}（北京时）`);
  }

  // ---------- 风的描述 ----------
  const DIR8 = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  const dirText = d => d == null ? '风向—' : DIR8[Math.round(d / 45) % 8] + '风';
  const lvlText = l => l < 3 ? '<3级' : `${l}级`;
  // 某时段：取风速最大时次的风向，风级按该风速判定（beaufort.js，GB/T 28591-2012）
  function windOf(ws, wd, s, e) {
    let mi = -1, mx = -1;
    if (ws) for (let i = s; i <= e; i++) {
      const v = ws[i];
      if (v != null && v > mx) { mx = v; mi = i; }
    }
    if (mi < 0) return null;
    return { lvl: beaufortFromKmh(mx).level, dir: wd?.[mi] ?? null, kmh: mx };
  }
  function windArrow(w) {
    if (!w) return '<span class="wind-arrow none"></span>';
    const rot = w.dir == null ? 0 : (w.dir + 180) % 360;   // 风向为"来向"，箭头指向"去向"
    const cls = w.lvl >= 6 ? 'strong' : w.lvl >= 3 ? 'mid' : 'weak';
    return `<svg class="wind-arrow ${cls}" viewBox="0 0 24 24" style="transform:rotate(${rot}deg)" aria-hidden="true"><path d="M12 3 L17.5 14 L12 11.5 L6.5 14 Z"/></svg>`;
  }
  function windLine(a, b) {
    if (!a && !b) return '—';
    if (a && b) return a.lvl === b.lvl ? lvlText(a.lvl) : `${lvlText(a.lvl)}转${lvlText(b.lvl)}`;
    return lvlText((a || b).lvl);
  }

  // ---------- 逐日统计：08 时 → 次日 08 时（与 models 页日窗口口径一致） ----------
  const worst = arr => arr.reduce((b, c) =>
    c != null && (b == null || (WMO_SEV[c] ?? 0) >= (WMO_SEV[b] ?? 0)) ? c : b, null);

  function computeDays() {
    days = [];
    if (!state.data) return;
    const T = field('temperature_2m'), WS = field('wind_speed_10m'),
          WD = field('wind_direction_10m'), C = field('weather_code'), P = precipHourly();
    const N = state.timeMeta.length;
    const nowDayNo = Math.floor((Date.now() + 8 * 3600000) / 86400000);
    for (let d = 0; d < DAYS; d++) {
      const s = d * 24, e = Math.min(s + 23, N - 1);
      if (s >= N || !T) break;
      let tmax = -Infinity, tmin = Infinity, rain = 0;
      const dayCodes = [], nightCodes = [];
      for (let i = s; i <= e; i++) {
        const t = T[i];
        if (t != null) { if (t > tmax) tmax = t; if (t < tmin) tmin = t; }
        rain += P?.[i] || 0;
        const c = C?.[i];
        if (c != null) ((state.timeMeta[i].hour >= 8 && state.timeMeta[i].hour < 20) ? dayCodes : nightCodes).push(c);
      }
      const ms = state.timeMs[s];
      const b = new Date(ms + 8 * 3600000);
      const diff = Math.floor((ms + 8 * 3600000) / 86400000) - nowDayNo;
      days.push({
        d, s, e, md: state.timeMeta[s].md, date: b.getUTCDate(),
        wd: diff === 0 ? '今天' : diff === 1 ? '明天' : diff === 2 ? '后天' : '周' + '日一二三四五六'[b.getUTCDay()],
        tmax, tmin, rain: +rain.toFixed(1),
        dayCode: worst(dayCodes), nightCode: worst(nightCodes),
        dayWind: windOf(WS, WD, s, Math.min(s + 11, e)),        // 白天 08–19
        nightWind: windOf(WS, WD, Math.min(s + 12, e), e),      // 夜间 20–07
      });
    }
    if (state.selDay >= days.length) state.selDay = 0;
    if (state.start >= days.length) state.start = 0;
  }

  // ---------- 平滑曲线（Catmull-Rom → 三次贝塞尔） ----------
  const pt = p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`;
  function smooth(pts, move) {
    if (pts.length < 2) return '';
    let d = move ? `M${pt(pts[0])}` : '';
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      d += `C${pt([p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6])} ` +
           `${pt([p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6])} ${pt(p2)}`;
    }
    return d;
  }

  // ---------- 渲染总入口 ----------
  function renderAll() {
    $('#rangeTabs .range-tab').removeClass('active')
      .filter((_, el) => +el.dataset.start === state.start).addClass('active');
    updateInitTable();
    renderDayGrid();
    renderHourly();
  }

  function dayTip(day) {
    const dw = day.dayWind, nw = day.nightWind;
    const windTxt = w => w ? `${dirText(w.dir)} ${lvlText(w.lvl)}（最大 ${w.kmh.toFixed(0)} km/h）` : '—';
    return `${day.md} 08时 → 次日08时（北京时 · ${MODELS[state.activeModel].label}）\n` +
      `${WMO[day.dayCode] || ''}转${WMO[day.nightCode] || ''}\n` +
      `气温 ${day.tmin.toFixed(0)} ~ ${day.tmax.toFixed(0)} °C · 降水 ${day.rain.toFixed(1)} mm\n` +
      `白天 ${windTxt(dw)}\n夜间 ${windTxt(nw)}`;
  }

  function renderDayGrid() {
    const $g = $('#dayGrid').empty();
    if (!days.length) return;
    const list = days.slice(state.start, state.start + RANGE);
    const html = list.map(day => {
      const sel = day.d === state.selDay;
      const dayTxt = WMO[day.dayCode] || '', nightTxt = WMO[day.nightCode] || '';
      const text = nightTxt && nightTxt !== dayTxt ? `${dayTxt}转${nightTxt}` : (dayTxt || nightTxt);
      return `<div class="day-col${sel ? ' sel' : ''}" data-d="${day.d}" title="${esc(dayTip(day))}">
        <div class="day-head"><div class="day-date">${day.date}日</div><div class="day-wd">${day.wd}</div></div>
        <div class="day-icons">
          <img class="ic-day" src="${wmoIcon(day.dayCode ?? 3)}" alt="${dayTxt}">
          <img class="ic-night" src="${wmoIcon(day.nightCode ?? day.dayCode ?? 3)}" alt="${nightTxt}">
        </div>
        <div class="day-text">${text}</div>
        <div class="day-rain${day.rain > 0 ? ' has' : ''}">🌧 ${day.rain.toFixed(1)} mm</div>
        <div class="day-chart"></div>
        <div class="day-wind">
          <div class="arrows">${windArrow(day.dayWind)}${windArrow(day.nightWind)}</div>
          <div class="lvl">${windLine(day.dayWind, day.nightWind)}</div>
        </div>
      </div>`;
    }).join('');
    $g.html(html + '<div class="day-svg-box"></div><div class="day-pointer"></div>');
    requestAnimationFrame(layoutDayChart);
  }

  // 气温曲线带：最高/最低气温平滑曲线 + 中间填充，点与标注对齐各列中心
  function layoutDayChart() {
    const grid = document.getElementById('dayGrid');
    const list = days.slice(state.start, state.start + RANGE);
    if (!grid || list.length < 2) return;
    const grect = grid.getBoundingClientRect();
    if (!grect.width) return;
    const cols = grid.querySelectorAll('.day-col');
    const rects = [...cols].map(c => c.querySelector('.day-chart').getBoundingClientRect());
    const top = rects[0].top - grect.top, W = grect.width;
    const xs = rects.map(r => r.left - grect.left + r.width / 2);
    const maxes = list.map(d => d.tmax), mins = list.map(d => d.tmin);
    const hi = Math.max(...maxes) + 1, lo = Math.min(...mins) - 1;
    const y = v => DAY_PAD + (hi - v) / (hi - lo) * (DAY_CHART_H - 2 * DAY_PAD);
    const mx = xs.map((x, i) => [x, y(maxes[i])]);
    const mn = xs.map((x, i) => [x, y(mins[i])]);
    const mnRev = [...mn].reverse();
    let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W.toFixed(0)}" height="${DAY_CHART_H}" style="position:absolute;top:${top.toFixed(1)}px;left:0">`;
    s += `<path d="${smooth(mx, true)}L${pt(mnRev[0])}${smooth(mnRev, false)}Z" fill="rgba(211,86,24,.10)"/>`;
    s += `<path d="${smooth(mn, true)}" fill="none" stroke="rgba(110,110,110,.5)" stroke-width="1.5"/>`;
    s += `<path d="${smooth(mx, true)}" fill="none" stroke="rgba(211,86,24,.9)" stroke-width="2"/>`;
    mx.forEach((p, i) => {
      s += `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3" fill="#d35618" stroke="#fff" stroke-width="1"/>`;
      s += `<text x="${p[0].toFixed(1)}" y="${(p[1] - 8).toFixed(1)}" text-anchor="middle" font-size="13.5" font-weight="700" fill="#d35618">${maxes[i].toFixed(0)}°C</text>`;
    });
    mn.forEach((p, i) => {
      s += `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="2.5" fill="#9a9a9a" stroke="#fff" stroke-width="1"/>`;
      s += `<text x="${p[0].toFixed(1)}" y="${(p[1] + 18).toFixed(1)}" text-anchor="middle" font-size="13" fill="rgba(0,0,0,.5)">${mins[i].toFixed(0)}°C</text>`;
    });
    s += '</svg>';
    grid.querySelector('.day-svg-box').innerHTML = s;
    const selX = xs[state.selDay - state.start];
    if (selX != null) grid.querySelector('.day-pointer').style.left = selX + 'px';
  }

  function hourTip(i) {
    const T = field('temperature_2m'), RH = field('relative_humidity_2m'),
          CC = field('cloud_cover'), C = field('weather_code'), P = precipHourly();
    const w = windOf(field('wind_speed_10m'), field('wind_direction_10m'), i, i);
    const m = state.timeMeta[i];
    return `${m.md} ${pad(m.hour)}时（北京时 · ${MODELS[state.activeModel].label}）\n` +
      `${WMO[C?.[i]] || ''}\n` +
      `气温 ${T?.[i] != null ? T[i].toFixed(1) : '—'} °C · 湿度 ${RH?.[i] != null ? Math.round(RH[i]) : '—'}% · 云量 ${CC?.[i] != null ? Math.round(CC[i]) : '—'}%\n` +
      `${w ? dirText(w.dir) + ' ' + lvlText(w.lvl) + '（' + w.kmh.toFixed(0) + ' km/h）' : '—'} · 降水 ${P?.[i] != null ? P[i].toFixed(1) : '—'} mm`;
  }

  function renderHourly() {
    const day = days[state.selDay];
    if (!day) { $('#hourlyGrid').empty(); return; }
    $('#hourlyDate').text(`${day.md}（${day.wd}）08时 → 次日 08时`);
    const T = field('temperature_2m'), C = field('weather_code'),
          WS = field('wind_speed_10m'), WD = field('wind_direction_10m');
    const nowMs = Date.now();
    let nowIdx = -1, html = '';
    for (let i = day.s; i <= day.e; i++) {
      const past = state.timeMs[i] + 3600000 <= nowMs;
      const isNow = !past && state.timeMs[i] <= nowMs;
      if (isNow) nowIdx = i;
      const w = windOf(WS, WD, i, i);
      html += `<div class="hour-col${past ? ' past' : ''}${isNow ? ' now' : ''}" data-i="${i}" title="${esc(hourTip(i))}">
        <div class="hour-head">${pad(state.timeMeta[i].hour)}时</div>
        <img class="hour-icon" src="${wmoIcon(C?.[i] ?? 3)}" alt="${WMO[C?.[i]] || ''}">
        <div class="hour-chart"></div>
        <div class="hour-wind">${dirText(w?.dir)}</div>
        <div class="hour-lvl">${w ? lvlText(w.lvl) : '—'}</div>
      </div>`;
    }
    $('#hourlyGrid').html(html + '<div class="hour-svg-box"></div>');
    requestAnimationFrame(() => {
      layoutHourChart();
      // 当天视图：自动滚到当前小时附近
      if (nowIdx >= 0) {
        const col = document.querySelector(`.hour-col[data-i="${nowIdx}"]`);
        if (col) $('#hourlyScroll').scrollLeft(col.offsetLeft - 10);
      }
    });
  }

  // 逐小时气温曲线：标注上下交错，避免相邻重叠
  function layoutHourChart() {
    const day = days[state.selDay];
    const grid = document.getElementById('hourlyGrid');
    const T = field('temperature_2m');
    if (!day || !grid || !T) return;
    const grect = grid.getBoundingClientRect();
    if (!grect.width) return;
    const cols = [...grid.querySelectorAll('.hour-col')];
    const rects = cols.map(c => c.querySelector('.hour-chart').getBoundingClientRect());
    const top = rects[0].top - grect.top, W = grect.width;
    const xs = cols.map((c, k) => rects[k].left - grect.left + rects[k].width / 2);
    const vs = cols.map(c => T[+c.dataset.i]);
    const fin = vs.filter(Number.isFinite);
    if (fin.length < 2) return;
    const hi = Math.max(...fin) + 0.5, lo = Math.min(...fin) - 0.5;
    const y = v => HOUR_PAD + (hi - v) / (hi - lo) * (HOUR_CHART_H - 2 * HOUR_PAD);
    const pts = vs.map((v, k) => [xs[k], y(v)]);
    let s = `<svg xmlns="http://www.w3.org/2000/svg" width="${W.toFixed(0)}" height="${HOUR_CHART_H}" style="position:absolute;top:${top.toFixed(1)}px;left:0">`;
    s += `<path d="${smooth(pts, true)}" fill="none" stroke="rgba(230,120,40,.9)" stroke-width="2"/>`;
    pts.forEach((p, k) => {
      s += `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="2.5" fill="rgba(230,120,40,1)" stroke="#fff" stroke-width="1"/>`;
      const up = k % 2 === 1;
      s += `<text x="${p[0].toFixed(1)}" y="${(p[1] + (up ? -9 : 19)).toFixed(1)}" text-anchor="middle" font-size="13" fill="${up ? '#545454' : 'rgba(0,0,0,.6)'}">${vs[k].toFixed(0)}°C</text>`;
    });
    s += '</svg>';
    grid.querySelector('.hour-svg-box').innerHTML = s;
  }

  // ---------- 事件 ----------
  $('#modeSelect .mode-btn').on('click', function () {
    $('#modeSelect .mode-btn').removeClass('active');
    $(this).addClass('active');
    state.activeModel = $(this).data('model');
    computeDays();
    renderAll();
  });
  $('#rangeTabs .range-tab').on('click', function () {
    state.start = +$(this).data('start');
    state.selDay = state.start;      // 切换页签后逐小时条定位到该页首日
    renderAll();
  });
  $('#dayGrid').on('click', '.day-col', function () {
    state.selDay = +$(this).data('d');
    renderAll();
  });
  $('#locSearchBtn').on('click', searchLocation);
  $('#locResetBtn').on('click', resetLocation);
  $('#locInput').on('keydown', e => { if (e.key === 'Enter') searchLocation(); });
  $(document).on('click', e => {
    if (!$(e.target).closest('#locBar').length) $('#locResults').hide();
  });
  $('#refreshBtn').on('click', () => fetchData());

  // 视口变化：只重算曲线几何（不重建 DOM，保留滚动位置）
  let rafId = 0;
  $(window).on('resize', () => {
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => { layoutDayChart(); layoutHourChart(); });
  });

  // ---------- 初始化（与 models 页共用 wx_loc，两页位置互通） ----------
  try { state.loc = JSON.parse(localStorage.getItem('wx_loc')) || null; } catch {}
  if (!state.loc) state.loc = { ...DEFAULT_LOC };
  $('#locCur').text('📍 ' + state.loc.name + (state.loc.name === DEFAULT_LOC.name ? '（默认）' : ''));

  fetchData();
  window.__brief = { state, renderAll };
});
