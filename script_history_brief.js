/* =====================================================================
 * script_history_brief.js —— 历史天气（ERA5 再分析）
 * 数据源：Open-Meteo Historical Weather API /v1/archive
 *   · 不传 models → 默认 ERA5-Seamless，返回字段无后缀（field() 直接取 h[base]）
 *   · start_date/end_date 为 UTC 日期；不传 timezone → 逐时值自 00:00 UTC 起，
 *     与模式预报页一致（北京时 08 时起），08→08 日窗口、toBJT 零改动
 * 渲染复用 models_brief 逻辑：日网格、最高/最低温曲线带、风箭头/风级、逐小时条
 * 与预报页的差异：无模式切换、无起报时间；日期导航替代"今天/明天"；无"现在"逻辑
 * ===================================================================== */
$(function () {
  'use strict';

  // ---------- 配置 ----------
  const PROXY = '/api/models-proxy?url=';
  const ARCHIVE_URL = 'https://archive-api.open-meteo.com/v1/archive';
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

  // ERA5 可用要素：无 showers；阵风在 ERA5 不可用，本页不用
  const HOURLY_VARS = [
    'temperature_2m', 'relative_humidity_2m', 'dew_point_2m',
    'precipitation', 'rain', 'snowfall', 'pressure_msl',
    'wind_speed_10m', 'wind_direction_10m', 'cloud_cover', 'weather_code',
  ].join(',');

  const DATASET = { label: 'ERA5', since: '1940-01-01', delayDays: 5 };
  const PAGE_DAYS = 14, RANGE = 7;
  const DAY_MS = 86400000;
  const DAY_CHART_H = 190, DAY_PAD = 30;
  const HOUR_CHART_H = 110, HOUR_PAD = 26;

  // WMO 天气代码 → 中文描述；图标为 /data/wmoicons/{code}.svg
  // 注：ERA5 的 weather_code 由云量+降水派生，实际不会出现雾(45/48)与雷暴(95/96/99)
  const WMO = {
    0: '晴', 1: '少云', 2: '多云', 3: '阴', 45: '雾', 48: '雾凇',
    51: '毛毛雨', 53: '毛毛雨', 55: '毛毛雨', 56: '冻毛毛雨', 57: '冻毛毛雨',
    61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '冻雨',
    68: '雨夹雪', 69: '雨夹雪', 71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
    80: '阵雨', 81: '阵雨', 82: '阵雨', 85: '阵雪', 86: '阵雪',
    95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷雨伴冰雹',
  };
  const WMO_SEV = {
    0: 0, 1: 1, 2: 2, 3: 3, 45: 4, 48: 4,
    51: 5, 53: 5, 55: 6, 56: 6, 57: 6,
    61: 7, 63: 8, 65: 9, 66: 9, 67: 9, 68: 8, 69: 8,
    71: 7, 73: 8, 75: 9, 77: 7, 80: 7, 81: 8, 82: 10, 85: 7, 86: 8,
    95: 10, 96: 11, 99: 11,
  };
  const wmoIcon = code => `${window.CDN_BASE || ''}/data/wmoicons/${code}.svg`;

  const state = {
    loc: null,
    data: null,
    timeMeta: [],   // { md:'X月X日', iso:'YYYY-MM-DD', hour:8 }
    timeMs: [],
    startDate: null,   // 实际请求的起始 UTC 日期（= 北京时当日 08 时起）
    endDate: null,
    start: 0,          // 当前页签起始日索引
    selDay: 0,         // 逐小时条所示日
  };
  let days = [];

  // ---------- 日期工具 ----------
  const isoDate = d => d.toISOString().slice(0, 10);
  const shortDate = iso => iso.slice(2).replace(/-/g, '/');
  const latestEnd = () => isoDate(new Date(Date.now() - DATASET.delayDays * DAY_MS));
  function addDays(iso, n) {
    const d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return isoDate(d);
  }
  function clampStart(iso) {           // 可查区间 [1940-01-01, latestEnd]
    const maxS = latestEnd();
    if (!iso || iso < DATASET.since) return DATASET.since;
    if (iso > maxS) return maxS;
    return iso;
  }
  const endOf = s => {                 // 起点后 13 天，但不越过最新可查日
    const e = addDays(s, PAGE_DAYS - 1), maxE = latestEnd();
    return e > maxE ? maxE : e;
  };

  // ---------- 时间工具：UTC → 北京时间（与模式预报页一致） ----------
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

  // ---------- 位置搜索（与模式预报页完全一致，含 1.1s 客户端节流） ----------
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

  // ---------- 字段访问：ERA5-Seamless 字段无后缀 ----------
  function field(base) {
    const arr = state.data?.hourly?.[base];
    if (!arr || !arr.some(v => v !== null)) return null;
    return arr;
  }
  const precipHourly = () => field('precipitation');   // 总降水 mm 水当量，含固态

  // ---------- 数据获取 ----------
  async function fetchData() {
    setStatus('⏳ 正在获取历史数据…');
    const requested = state.startDate;
    state.startDate = clampStart(state.startDate || addDays(latestEnd(), -(PAGE_DAYS - 1)));
    state.endDate = endOf(state.startDate);
    state.start = 0; state.selDay = 0;
    const $date = $('#startDate');
    $date.attr('min', DATASET.since).attr('max', latestEnd()).val(state.startDate);
    if (requested && requested !== state.startDate) {
      setStatus(`ℹ️ 起始日期已调整到可查范围：${DATASET.since} ~ ${latestEnd()}（ERA5 更新延迟约 ${DATASET.delayDays} 天）`);
    }

    const params = new URLSearchParams({
      latitude: state.loc.lat,
      longitude: state.loc.lon,
      hourly: HOURLY_VARS,
      start_date: state.startDate,
      end_date: state.endDate,
    });
    try {
      const res = await fetch(PROXY + encodeURIComponent(ARCHIVE_URL + '?' + params.toString()));
      const json = await res.json();
      if (json.error) throw new Error(json.reason || 'API 返回错误');
      if (!json.hourly?.time?.length) throw new Error('该时段无数据');
      state.data = json;
      state.timeMeta = json.hourly.time.map(t => {
        const r = toBJT(t);
        const [mo, da] = r.date.split('/');
        return { md: `${mo}月${da}日`, iso: t.slice(0, 10), hour: +r.time.split(':')[0] };
      });
      state.timeMs = json.hourly.time.map(t => Date.parse(t + (t.length === 16 ? ':00' : '') + 'Z'));
      if (requested === state.startDate) setStatus('');
            $('#briefMeta').text(`${shortDate(state.startDate)} ~ ${shortDate(state.endDate)}`);
    } catch (e) {
      setStatus('❌ 数据获取失败：' + e.message, true);
      state.data = null;
    }
    computeDays();
    renderAll();
  }

  // ---------- 风的描述 ----------
  const DIR8 = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  const dirText = d => d == null ? '风向—' : DIR8[Math.round(d / 45) % 8] + '风';
  const lvlText = l => l < 3 ? '<3级' : `${l}级`;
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
    const rot = w.dir == null ? 0 : (w.dir + 180) % 360;
    const cls = w.lvl >= 6 ? 'strong' : w.lvl >= 3 ? 'mid' : 'weak';
    return `<svg class="wind-arrow ${cls}" viewBox="0 0 24 24" style="transform:rotate(${rot}deg)" aria-hidden="true"><path d="M12 3 L17.5 14 L12 11.5 L6.5 14 Z"/></svg>`;
  }
  function windLine(a, b) {
    if (!a && !b) return '—';
    if (a && b) return a.lvl === b.lvl ? lvlText(a.lvl) : `${lvlText(a.lvl)}转${lvlText(b.lvl)}`;
    return lvlText((a || b).lvl);
  }

  // ---------- 逐日统计：北京时 08 时 → 次日 08 时（与模式预报页口径一致） ----------
  const worst = arr => arr.reduce((b, c) =>
    c != null && (b == null || (WMO_SEV[c] ?? 0) >= (WMO_SEV[b] ?? 0)) ? c : b, null);

  function computeDays() {
    days = [];
    if (!state.data) return;
    const T = field('temperature_2m'), WS = field('wind_speed_10m'),
          WD = field('wind_direction_10m'), C = field('weather_code'), P = precipHourly();
    const N = state.timeMeta.length;
    for (let d = 0; d * 24 < N; d++) {
      const s = d * 24, e = Math.min(s + 23, N - 1);
      if (!T) break;
      let tmax = -Infinity, tmin = Infinity, iMax = -1, iMin = -1, rain = 0;
      const dayCodes = [], nightCodes = [];
      for (let i = s; i <= e; i++) {
        const t = T[i];
        if (t != null) {
          if (t > tmax) { tmax = t; iMax = i; }
          if (t < tmin) { tmin = t; iMin = i; }
        }
        rain += Math.max(0, P?.[i] || 0);          // ★ 钳位：避免出现 "-0.0"
        const c = C?.[i];
        if (c != null) ((state.timeMeta[i].hour >= 8 && state.timeMeta[i].hour < 20) ? dayCodes : nightCodes).push(c);
      }
      const b = new Date(state.timeMs[s] + 8 * 3600000);
      days.push({
        d, s, e, md: state.timeMeta[s].md, iso: state.timeMeta[s].iso,
        date: `${b.getUTCMonth() + 1}月${b.getUTCDate()}日`,
        wd: '周' + '日一二三四五六'[b.getUTCDay()],
        tmax, tmin, iMax, iMin, rain: Math.max(0, +rain.toFixed(1)),
        dayCode: worst(dayCodes), nightCode: worst(nightCodes),
        dayWind: windOf(WS, WD, s, Math.min(s + 11, e)),
        nightWind: windOf(WS, WD, Math.min(s + 12, e), e),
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
    const list = days.slice(state.start, state.start + RANGE);
    $('#rangeTabs .range-tab').removeClass('active')
      .filter((_, el) => +el.dataset.start === state.start).addClass('active');
    // 不满 14 天时隐藏第二页签
    $('#rangeTabs .range-tab').filter((_, el) => +el.dataset.start > 0).toggle(days.length > RANGE);
    renderDayGrid(list);
    renderHourly();
  }

  function dayTip(day) {
    const windTxt = w => w ? `${dirText(w.dir)} ${lvlText(w.lvl)}（最大 ${w.kmh.toFixed(0)} km/h）` : '—';
    const at = i => i >= 0 ? pad(state.timeMeta[i].hour) + '时' : '—';
    return `${day.iso}（${day.wd}）08时 → 次日08时（北京时 · ERA5）\n` +
      `${WMO[day.dayCode] || ''}转${WMO[day.nightCode] || ''}\n` +
      `最低 ${day.tmin.toFixed(1)}°C（${at(day.iMin)}）~ 最高 ${day.tmax.toFixed(1)}°C（${at(day.iMax)}）\n` +
      `降水 ${day.rain.toFixed(1)} mm\n白天 ${windTxt(day.dayWind)}\n夜间 ${windTxt(day.nightWind)}`;
  }

  function renderDayGrid(list) {
    const $g = $('#dayGrid').empty();
    if (!list.length) return;
    $g.css('grid-template-columns', `repeat(${list.length}, 1fr)`);
    const html = list.map(day => {
      const sel = day.d === state.selDay;
      const dayTxt = WMO[day.dayCode] || '', nightTxt = WMO[day.nightCode] || '';
      const text = nightTxt && nightTxt !== dayTxt ? `${dayTxt}转${nightTxt}` : (dayTxt || nightTxt);
      return `<div class="day-col${sel ? ' sel' : ''}" data-d="${day.d}" title="${esc(dayTip(day))}">
        <div class="day-head"><div class="day-date">${day.date}</div><div class="day-wd">${day.wd}</div></div>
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
    requestAnimationFrame(() => layoutDayChart(list));
  }

  function layoutDayChart(list = days.slice(state.start, state.start + RANGE)) {
    const grid = document.getElementById('dayGrid');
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
    return `${m.iso} ${pad(m.hour)}时（北京时 · ERA5）\n${WMO[C?.[i]] || ''}\n` +
      `气温 ${T?.[i] != null ? T[i].toFixed(1) : '—'} °C · 湿度 ${RH?.[i] != null ? Math.round(RH[i]) : '—'}% · 云量 ${CC?.[i] != null ? Math.round(CC[i]) : '—'}%\n` +
      `${w ? dirText(w.dir) + ' ' + lvlText(w.lvl) + '（' + w.kmh.toFixed(0) + ' km/h）' : '—'} · 降水 ${P?.[i] != null ? Math.max(0, P[i]).toFixed(1) : '—'} mm`;
  }

  function renderHourly() {
    const day = days[state.selDay];
    if (!day) { $('#hourlyGrid').empty(); $('#hourlyDate').text(''); return; }
    $('#hourlyDate').text(`${day.iso}（${day.wd}）08时 → 次日 08时`);
    const C = field('weather_code'), WS = field('wind_speed_10m'), WD = field('wind_direction_10m');
    let html = '';
    for (let i = day.s; i <= day.e; i++) {
      const w = windOf(WS, WD, i, i);
      html += `<div class="hour-col" data-i="${i}" title="${esc(hourTip(i))}">
        <div class="hour-head">${pad(state.timeMeta[i].hour)}时</div>
        <img class="hour-icon" src="${wmoIcon(C?.[i] ?? 3)}" alt="${WMO[C?.[i]] || ''}">
        <div class="hour-chart"></div>
        <div class="hour-wind">${dirText(w?.dir)}</div>
        <div class="hour-lvl">${w ? lvlText(w.lvl) : '—'}</div>
      </div>`;
    }
    $('#hourlyGrid').html(html + '<div class="hour-svg-box"></div>');
    requestAnimationFrame(layoutHourChart);
  }

  function layoutHourChart() {
    const day = days[state.selDay];
    const grid = document.getElementById('hourlyGrid');
    const T = field('temperature_2m');
    if (!day || !grid || !T) return;
    const grect = grid.getBoundingClientRect();
    if (!grect.width) return;
    const cols = [...grid.querySelectorAll('.hour-col')];
    if (cols.length < 2) return;
    const rects = cols.map(c => c.querySelector('.hour-chart').getBoundingClientRect());
    const top = rects[0].top - grect.top, W = grect.width;
    const xs = cols.map((c, k) => rects[k].left - grect.left + rects[k].width / 2);
    const vs = cols.map(c => T[+c.dataset.i]);
    const fin = vs.filter(Number.isFinite);
    if (fin.length < 2) return;
    const hi = Math.max(...fin) + 0.5, lo = Math.min(...fin) - 0.5;
    const y = v => HOUR_PAD + (hi - v) / (hi - lo) * (HOUR_CHART_H - 2 * HOUR_PAD);
    const pts = vs.map((v, k) => [xs[k], y(v)]);
    grid.style.gridTemplateColumns = `repeat(${cols.length}, 70px)`;
    grid.style.width = cols.length * 70 + 'px';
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
  function gotoDate(iso) {
    state.startDate = clampStart(iso);
    fetchData();
  }
  $('#startDate').on('change', function () { gotoDate($(this).val()); });
  $('#prevBtn').on('click', () => gotoDate(addDays(state.startDate, -RANGE)));
  $('#nextBtn').on('click', () => gotoDate(addDays(state.startDate, RANGE)));
  $('#latestBtn').on('click', () => gotoDate(addDays(latestEnd(), -(PAGE_DAYS - 1))));
  $('#rangeTabs .range-tab').on('click', function () {
    state.start = +$(this).data('start');
    state.selDay = state.start;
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

  // ---------- 初始化（与预报页共用 wx_loc，两页位置互通） ----------
  try { state.loc = JSON.parse(localStorage.getItem('wx_loc')) || null; } catch {}
  if (!state.loc) state.loc = { ...DEFAULT_LOC };
  $('#locCur').text('📍 ' + state.loc.name + (state.loc.name === DEFAULT_LOC.name ? '（默认）' : ''));
  state.startDate = addDays(latestEnd(), -(PAGE_DAYS - 1));   // 默认：最近可查的 14 天

  fetchData();
  window.__history = { state, renderAll };
});
