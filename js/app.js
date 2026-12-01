/* スキー積雪マップ — 本体
 * データ: data/snow.json (気象庁 月最深積雪), data/resorts.json (各スキー場の公式サイト)
 * ライブラリ: Leaflet (地図), Chart.js (折れ線グラフ)
 */
(function () {
  'use strict';

  var MONTHS = [12, 1, 2, 3, 4];
  var RESORT_RADIUS_KM = 30;           // スキー場と観測点を結びつける最大距離
  var BIN_EDGES = [1, 20, 50, 100, 200];
  var BIN_COLORS = ['#898781', '#86b6ef', '#5598e7', '#2a78d6', '#1c5cab', '#0d366b'];
  var PREFS = {
    31: ['青森県', 'Aomori'], 32: ['秋田県', 'Akita'], 33: ['岩手県', 'Iwate'], 34: ['宮城県', 'Miyagi'],
    35: ['山形県', 'Yamagata'], 36: ['福島県', 'Fukushima'], 40: ['茨城県', 'Ibaraki'], 41: ['栃木県', 'Tochigi'],
    42: ['群馬県', 'Gunma'], 43: ['埼玉県', 'Saitama'], 44: ['東京都', 'Tokyo'], 45: ['千葉県', 'Chiba'],
    46: ['神奈川県', 'Kanagawa'], 48: ['長野県', 'Nagano'], 49: ['山梨県', 'Yamanashi'], 50: ['静岡県', 'Shizuoka'],
    51: ['愛知県', 'Aichi'], 52: ['岐阜県', 'Gifu'], 53: ['三重県', 'Mie'], 54: ['新潟県', 'Niigata'],
    55: ['富山県', 'Toyama'], 56: ['石川県', 'Ishikawa'], 57: ['福井県', 'Fukui'], 60: ['滋賀県', 'Shiga'],
    61: ['京都府', 'Kyoto'], 62: ['大阪府', 'Osaka'], 63: ['兵庫県', 'Hyogo'], 64: ['奈良県', 'Nara'],
    65: ['和歌山県', 'Wakayama'], 66: ['岡山県', 'Okayama'], 67: ['広島県', 'Hiroshima'], 68: ['島根県', 'Shimane'],
    69: ['鳥取県', 'Tottori'], 71: ['徳島県', 'Tokushima'], 72: ['香川県', 'Kagawa'], 73: ['愛媛県', 'Ehime'],
    74: ['高知県', 'Kochi'], 81: ['山口県', 'Yamaguchi'], 82: ['福岡県', 'Fukuoka'], 83: ['大分県', 'Oita'],
    84: ['長崎県', 'Nagasaki'], 85: ['佐賀県', 'Saga'], 86: ['熊本県', 'Kumamoto'], 87: ['宮崎県', 'Miyazaki'],
    88: ['鹿児島県', 'Kagoshima'], 91: ['沖縄県', 'Okinawa']
  };
  for (var c = 11; c <= 24; c++) PREFS[c] = ['北海道', 'Hokkaido'];

  var state = { lang: 'ja', mi: 2, season: 'avg', showStations: true, showResorts: true, view: { type: 'list' } };
  var SNOW = null;
  var RESORTS = [];
  var RESORT_META = {};
  var stationById = {};
  var resortById = {};
  var hiddenCount = 0;
  var map, stationLayer, highlightLayer, resortLayer, chart = null;
  var panel = document.getElementById('panel');

  /* ---------- helpers ---------- */
  function t(key, vars) {
    var s = I18N[state.lang][key];
    if (s == null) s = I18N.ja[key];
    if (s == null) return key;
    if (typeof s === 'string' && vars) {
      s = s.replace(/\{(\w+)\}/g, function (_, k) { return vars[k] == null ? '' : vars[k]; });
    }
    return s;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function safeUrl(u) { return typeof u === 'string' && /^https?:\/\//i.test(u) ? u : null; }
  function seasonLabel(s) { return s + '/' + String((s + 1) % 100).padStart(2, '0'); }
  function nSeasons() { return SNOW.meta.last_season - SNOW.meta.first_season + 1; }
  function monthKey() { return String(MONTHS[state.mi]); }
  function monthName(i) { return t('months')[i == null ? state.mi : i]; }
  function modeText() {
    return state.season === 'avg' ? t('modeAvg', { n: nSeasons() }) : t('modeSeason', { label: seasonLabel(state.season) });
  }
  function valueOf(st, mk) {
    if (!st) return null;
    mk = mk || monthKey();
    if (state.season === 'avg') return st.mean[mk];
    var arr = st.v[mk];
    var v = arr ? arr[state.season - SNOW.meta.first_season] : null;
    return v == null ? null : v;
  }
  function stationName(st) { return state.lang === 'en' ? (st.en || st.name) : st.name; }
  function prefName(code) { var p = PREFS[code]; return p ? (state.lang === 'en' ? p[1] : p[0]) : ''; }
  function resortName(r) { return state.lang === 'en' ? (r.name_en || r.name_ja) : r.name_ja; }
  function resortPlace(r) {
    if (state.lang === 'en') {
      var pref = '';
      for (var k in PREFS) { if (r.prefecture_ja && PREFS[k][0] === r.prefecture_ja) { pref = PREFS[k][1]; break; } }
      return [r.area_en, pref].filter(Boolean).join(', ');
    }
    return [r.prefecture_ja, r.area_ja].filter(Boolean).join('・');
  }
  function fmtNum(n) { return Number(n).toLocaleString(state.lang === 'en' ? 'en-US' : 'ja-JP'); }
  function fmtKm(km) { return km < 10 ? km.toFixed(1) : String(Math.round(km)); }
  function binOf(v) {
    if (v == null) return -1;
    if (v <= 0) return 0;
    var b = 0;
    for (var i = 0; i < BIN_EDGES.length; i++) if (v >= BIN_EDGES[i]) b = i + 1;
    return b;
  }
  // 円の大きさは地図の縮尺に合わせて変える (全国表示では小さく、拡大すると大きく)
  function zoomFactor() {
    var z = map ? map.getZoom() : 5;
    if (z <= 4) return 0.34;
    if (z <= 4.5) return 0.42;
    if (z <= 5) return 0.55;
    if (z <= 6) return 0.8;
    if (z <= 7) return 1;
    return 1.2;
  }
  function radiusOf(v) {
    if (v == null) return 0;
    if (v <= 0) return 2;
    return Math.max(2, (2 + 1.0 * Math.sqrt(v)) * zoomFactor());
  }
  function haversine(lat1, lon1, lat2, lon2) {
    var R = 6371, rad = Math.PI / 180;
    var dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.sqrt(a));
  }
  function parseDate(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
    return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
  }
  function fmtMD(d) {
    if (state.lang === 'en') return d.toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    return (d.getUTCMonth() + 1) + '月' + d.getUTCDate() + '日';
  }
  function fmtYMD(s) {
    var d = parseDate(s);
    if (!d) return s || '';
    if (state.lang === 'en') return d.toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
    return d.getUTCFullYear() + '年' + (d.getUTCMonth() + 1) + '月' + d.getUTCDate() + '日';
  }
  function isSmallScreen() { return window.matchMedia('(max-width: 900px)').matches; }

  /* ---------- operating season (2026/27) ---------- */
  function monthWindow(mi) {
    var m = MONTHS[mi], y = m === 12 ? 2026 : 2027;
    return [new Date(Date.UTC(y, m - 1, 1)), new Date(Date.UTC(y, m, 0))];
  }
  function openStatus(r, mi) {
    var s = r.season || {};
    if (s.season !== '2026/27') return { state: 'unknown' };
    var o = parseDate(s.open), c = parseDate(s.close);
    if (!o || !c) return { state: 'unknown' };
    var w = monthWindow(mi);
    if (c < w[0] || o > w[1]) return { state: 'closed' };
    return {
      state: 'open',
      opensIn: o >= w[0] && o <= w[1] ? o : null,
      closesIn: c >= w[0] && c <= w[1] ? c : null
    };
  }

  /* ---------- map ---------- */
  function buildMap() {
    map = L.map('map', { preferCanvas: true, minZoom: 3, maxZoom: 14, zoomSnap: 0.5 });
    map.fitBounds([[31.0, 129.5], [45.5, 145.8]], { padding: [4, 4] });
    L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {
      attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a>',
      minNativeZoom: 3, maxNativeZoom: 18, maxZoom: 18
    }).addTo(map);
    stationLayer = L.layerGroup().addTo(map);
    highlightLayer = L.layerGroup().addTo(map);
    resortLayer = L.layerGroup().addTo(map);
    function markZoom() { map.getContainer().classList.toggle('is-zoomed-out', map.getZoom() < 5.5); }
    markZoom();
    map.on('zoomend', function () { markZoom(); renderStations(); updateHighlight(); });
  }

  function stationTip(st) {
    var mk = monthKey(), v = valueOf(st, mk);
    var sub = state.season === 'avg' ? t('tipAvg', { n: st.n[mk] }) : t('tipSeason', { label: seasonLabel(state.season) });
    return '<b>' + esc(stationName(st)) + '</b> <span class="muted">' + esc(prefName(st.pref)) + '</span><br>' +
      '<span class="muted">' + esc(t('elev', { v: st.elev })) + '</span><br>' +
      esc(t('tipValue', { month: monthName() })) + ': <b class="big">' + (v == null ? esc(t('noValue')) : esc(t('cm', { v: v }))) + '</b><br>' +
      '<span class="muted">' + esc(sub) + '</span>';
  }

  function renderStations() {
    if (!SNOW) return;
    stationLayer.clearLayers();
    var mk = monthKey();
    var items = [];
    SNOW.stations.forEach(function (st) {
      var v = valueOf(st, mk);
      if (v != null) items.push({ st: st, v: v });
    });
    hiddenCount = SNOW.stations.length - items.length;
    if (state.showStations) {
      items.sort(function (a, b) { return b.v - a.v; });   // 大きい円を先に描き、小さい円を上に重ねる
      items.forEach(function (d) {
        var zero = d.v <= 0;
        var m = L.circleMarker([d.st.lat, d.st.lon], {
          radius: radiusOf(d.v),
          color: zero ? '#898781' : '#ffffff',
          weight: zero ? 1.2 : 1.2,
          opacity: 1,
          fillColor: BIN_COLORS[binOf(d.v)],
          fillOpacity: zero ? 0 : 0.82,
          bubblingMouseEvents: false
        });
        m.bindTooltip(function () { return stationTip(d.st); }, { className: 'snow-tip', direction: 'top', offset: [0, -4] });
        m.on('click', function () { selectStation(d.st.id); });
        stationLayer.addLayer(m);
      });
    }
    updateLegend();
  }

  function resortTip(r) {
    var near = r._near, v = near ? valueOf(near.st) : null;
    var html = '<b>' + esc(resortName(r)) + '</b><br><span class="muted">' + esc(resortPlace(r)) + '</span>';
    if (near) {
      html += '<br>' + esc(t('tipValue', { month: monthName() })) + ': <b class="big">' + (v == null ? esc(t('noValue')) : esc(t('cm', { v: v }))) + '</b>' +
        '<br><span class="muted">' + esc(t('tipResortNear', { name: stationName(near.st), km: fmtKm(near.km) })) + '</span>';
    }
    var os = openStatus(r, state.mi);
    if (os.state === 'closed') html += '<br><span class="muted">' + esc(t('legendResortClosed')) + '</span>';
    return html;
  }

  function renderResortsLayer() {
    resortLayer.clearLayers();
    if (!state.showResorts) return;
    RESORTS.forEach(function (r) {
      if (r.lat == null || r.lon == null) return;
      var os = openStatus(r, state.mi);
      var sel = state.view.type === 'resort' && state.view.id === r.id;
      var icon = L.divIcon({
        className: 'resort-icon' + (os.state === 'closed' ? ' is-closed' : '') + (sel ? ' is-selected' : ''),
        html: '<svg viewBox="0 0 22 22" aria-hidden="true"><path d="M11 3 L20 19 H2 Z"/></svg>',
        iconSize: [22, 22], iconAnchor: [11, 19]
      });
      var m = L.marker([r.lat, r.lon], { icon: icon, keyboard: true, zIndexOffset: sel ? 1000 : 0, riseOnHover: true });
      m.bindTooltip(function () { return resortTip(r); }, { className: 'snow-tip', direction: 'top', offset: [0, -16] });
      m.on('click', function () { selectResort(r.id); });
      m.on('add', function () {
        var el = m.getElement();
        if (el) { el.setAttribute('aria-label', resortName(r)); el.setAttribute('role', 'button'); }
      });
      resortLayer.addLayer(m);
    });
  }

  function updateHighlight() {
    highlightLayer.clearLayers();
    if (state.view.type !== 'station') return;
    var st = stationById[state.view.id];
    if (!st) return;
    var v = valueOf(st);
    L.circleMarker([st.lat, st.lon], {
      radius: Math.max(radiusOf(v), 5) + 4, color: '#0b0b0b', weight: 2.5, fill: false, interactive: false
    }).addTo(highlightLayer);
  }

  function updateLegend() {
    var el = document.getElementById('legend');
    el.setAttribute('aria-label', t('legendLabel'));
    var sizes = [8, 11, 14, 17, 20];
    var rows = ['<li><span class="sw"><i class="none" style="width:8px;height:8px"></i></span>' + esc(t('legendNone')) + '</li>'];
    t('bins').forEach(function (lab, i) {
      rows.push('<li><span class="sw"><i style="width:' + sizes[i] + 'px;height:' + sizes[i] + 'px;background:' + BIN_COLORS[i + 1] + '"></i></span>' + esc(lab) + '</li>');
    });
    var tri = '<svg viewBox="0 0 22 22" aria-hidden="true"><path d="M11 3 L20 19 H2 Z"/></svg>';
    var html = '<h3>' + esc(t('legendTitle', { month: monthName() })) + ' <span class="legend-mode">' + esc(modeText()) + '</span></h3>' +
      '<ul>' + rows.join('') + '</ul>' +
      '<p class="note">' + esc(t('legendSize')) + '</p>' +
      '<div class="legend-extra">' +
      '<span><span class="resort-icon">' + tri + '</span>' + esc(t('legendResort')) + '</span>' +
      '<span><span class="resort-icon is-closed">' + tri + '</span>' + esc(t('legendResortClosed')) + '</span>' +
      '</div>' +
      (hiddenCount > 0 ? '<p class="note">' + esc(t('legendHidden', { n: hiddenCount })) + '</p>' : '');
    el.innerHTML = html;
  }

  /* ---------- panel: list ---------- */
  function rankItem(d, rank, max) {
    var r = d.r, os = d.os, v = d.v;
    var pct = v == null ? 0 : Math.max(2, Math.round(v / max * 100));
    var badges = [];
    if (os.state === 'unknown') badges.push(t('unknownSeason'));
    if (os.opensIn) badges.push(t('opensFrom', { date: fmtMD(os.opensIn) }));
    if (os.closesIn) badges.push(t('closesBy', { date: fmtMD(os.closesIn) }));
    return '<li><button type="button" class="rank-item" data-resort="' + esc(r.id) + '">' +
      '<span class="rank">' + rank + '</span>' +
      '<span class="name">' + esc(resortName(r)) + badges.map(function (b) { return '<span class="badge">' + esc(b) + '</span>'; }).join('') + '</span>' +
      '<span class="val">' + (v == null ? esc(t('noValue')) : esc(t('cm', { v: v }))) + '</span>' +
      '<span class="bar" aria-hidden="true"><i style="width:' + pct + '%"></i></span>' +
      '<span class="meta">' + esc(resortPlace(r)) + ' ・ ' + esc(t('nearStation', { name: stationName(r._near.st), km: fmtKm(r._near.km) })) + '</span>' +
      '</button></li>';
  }

  function renderList() {
    var mname = monthName();
    var html = '<h2>' + esc(t('listTitle', { month: mname })) + '</h2>' +
      '<p class="lead">' + esc(t('listLead', { month: mname })) + '<br>' + esc(t('listMode', { mode: modeText() })) + '</p>';
    if (!RESORTS.length) {
      html += '<p class="small">' + esc(t('resortsLoading')) + '</p>';
    } else {
      var open = [], closed = [], noStation = [];
      RESORTS.forEach(function (r) {
        var os = openStatus(r, state.mi);
        if (os.state === 'closed') { closed.push(r); return; }
        if (!r._near) { noStation.push(r); return; }
        open.push({ r: r, os: os, v: valueOf(r._near.st) });
      });
      open.sort(function (a, b) { return (b.v == null ? -1 : b.v) - (a.v == null ? -1 : a.v); });
      var max = 1;
      open.forEach(function (d) { if (d.v != null && d.v > max) max = d.v; });
      html += '<ol class="rank-list">' + open.map(function (d, i) { return rankItem(d, i + 1, max); }).join('') + '</ol>';
      if (closed.length) {
        html += '<h3>' + esc(t('closedTitle', { month: mname })) + '</h3><ul class="mini-list">' +
          closed.map(function (r) {
            return '<li><button type="button" data-resort="' + esc(r.id) + '"><span>' + esc(resortName(r)) + ' <span class="sub">' + esc(resortPlace(r)) + '</span></span></button></li>';
          }).join('') + '</ul>';
      }
      if (noStation.length) {
        html += '<h3>' + esc(t('noStationTitle')) + '</h3><ul class="mini-list">' +
          noStation.map(function (r) {
            return '<li><button type="button" data-resort="' + esc(r.id) + '"><span>' + esc(resortName(r)) + ' <span class="sub">' + esc(resortPlace(r)) + '</span></span></button></li>';
          }).join('') + '</ul>';
      }
    }
    var top = SNOW.stations.map(function (st) { return { st: st, v: valueOf(st) }; })
      .filter(function (d) { return d.v != null; })
      .sort(function (a, b) { return b.v - a.v; }).slice(0, 10);
    html += '<h3>' + esc(t('topStationsTitle', { month: mname })) + '</h3><p class="small">' + esc(t('topStationsLead')) + '</p><ol class="mini-list">' +
      top.map(function (d) {
        return '<li><button type="button" data-station="' + esc(d.st.id) + '"><span>' + esc(stationName(d.st)) +
          ' <span class="sub">' + esc(prefName(d.st.pref)) + '・' + esc(t('elev', { v: d.st.elev })) + '</span></span>' +
          '<span class="v">' + esc(t('cm', { v: d.v })) + '</span></button></li>';
      }).join('') + '</ol>';
    return html;
  }

  /* ---------- panel: chart ---------- */
  var hchgPlugin = {
    id: 'hchg',
    afterDatasetsDraw: function (c, args, opts) {
      var idx = (opts && opts.indices) || [];
      if (!idx.length) return;
      var ctx = c.ctx, a = c.chartArea, x = c.scales.x;
      ctx.save();
      ctx.strokeStyle = opts.color; ctx.lineWidth = 1.5; ctx.setLineDash([2, 3]);
      idx.forEach(function (i) {
        var px = (x.getPixelForValue(i) + x.getPixelForValue(i - 1)) / 2;
        ctx.beginPath(); ctx.moveTo(px, a.top); ctx.lineTo(px, a.bottom); ctx.stroke();
      });
      ctx.restore();
    }
  };

  function chartBlock(st) {
    var mk = monthKey(), mean = st.mean[mk], first = SNOW.meta.first_season;
    var arr = st.v[mk] || [];
    var hasAny = arr.some(function (v) { return v != null; });
    var html = '<h3>' + esc(t('chartTitle', { month: monthName() })) + '</h3>';
    if (!hasAny) return html + '<p class="small">' + esc(t('chartNoData')) + '</p>';
    html += '<div class="chart-box"><canvas id="snow-chart" role="img" aria-label="' + esc(t('chartTitle', { month: monthName() }) + ' — ' + stationName(st)) + '"></canvas></div>' +
      '<div class="chart-legend"><span><i></i>' + esc(t('chartSeries')) + '</span>' +
      (mean != null ? '<span><i class="mean"></i>' + esc(t('chartMean', { n: st.n[mk], v: mean })) + '</span>' : '') +
      (st.hchg.length ? '<span><i class="hchg"></i>' + esc(t('chartHchg')) + '</span>' : '') + '</div>' +
      '<p class="small">' + esc(t('chartGapNote')) + '</p>' +
      '<details class="table-toggle"><summary>' + esc(t('tableToggle')) + '</summary><table><thead><tr><th>' + esc(t('tableSeason')) + '</th><th>' + esc(monthName()) + '</th></tr></thead><tbody>' +
      arr.map(function (v, i) { return '<tr><td>' + seasonLabel(first + i) + '</td><td>' + (v == null ? '—' : esc(t('cm', { v: v }))) + '</td></tr>'; }).join('') +
      '</tbody></table></details>';
    return html;
  }

  function drawChart(st) {
    if (chart) { chart.destroy(); chart = null; }
    var canvas = document.getElementById('snow-chart');
    if (!canvas || !st || typeof Chart === 'undefined') return;
    var css = getComputedStyle(document.documentElement);
    function col(n) { return css.getPropertyValue(n).trim(); }
    var mk = monthKey(), first = SNOW.meta.first_season;
    var data = st.v[mk];
    var labels = data.map(function (_, i) { return seasonLabel(first + i); });
    var mean = st.mean[mk];
    var sel = state.season === 'avg' ? -1 : state.season - first;
    var datasets = [{
      label: t('chartSeries'), data: data,
      borderColor: col('--series'), backgroundColor: col('--series'),
      borderWidth: 2, tension: 0, spanGaps: false,
      pointRadius: data.map(function (_, i) { return i === sel ? 6 : 2.5; }),
      pointHoverRadius: 6, pointBorderColor: col('--surface'), pointBorderWidth: data.map(function (_, i) { return i === sel ? 2 : 0; })
    }];
    if (mean != null) {
      datasets.push({
        label: 'mean', data: data.map(function () { return mean; }),
        borderColor: col('--series-mean'), borderDash: [6, 4], borderWidth: 1.5, pointRadius: 0, pointHoverRadius: 0, fill: false
      });
    }
    chart = new Chart(canvas, {
      type: 'line',
      data: { labels: labels, datasets: datasets },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          hchg: { indices: st.hchg, color: col('--muted') },
          tooltip: {
            filter: function (item) { return item.datasetIndex === 0; },
            callbacks: {
              title: function (items) { return items.length ? t('tipSeason', { label: items[0].label }) : ''; },
              label: function (item) { return ' ' + monthName() + ': ' + (item.raw == null ? t('noValue') : t('cm', { v: item.raw })); },
              footer: function () { return mean != null ? t('chartMean', { n: st.n[mk], v: mean }) : ''; }
            }
          }
        },
        scales: {
          x: {
            grid: { display: false }, border: { color: col('--axis') },
            ticks: { color: col('--muted'), maxRotation: 0, autoSkip: true, autoSkipPadding: 14, callback: function (v, i) { return labels[i].slice(2); } }
          },
          y: {
            beginAtZero: true, grid: { color: col('--grid') }, border: { display: false },
            ticks: { color: col('--muted'), maxTicksLimit: 6, callback: function (v) { return v + ' cm'; } }
          }
        }
      },
      plugins: [hchgPlugin]
    });
  }

  /* ---------- panel: station ---------- */
  function renderStation(st) {
    var mk = monthKey(), v = valueOf(st);
    var html = '<button type="button" class="back" data-back="1">' + esc(t('back')) + '</button>' +
      '<h2>' + esc(stationName(st)) + ' <span class="small">' + esc(prefName(st.pref)) + '</span></h2>' +
      '<p class="small">' + esc(t('elev', { v: st.elev })) + ' ・ ' + esc(t('stationKind')[st.id.charAt(0)] || '') +
      (state.lang === 'en' ? '' : (st.en ? ' ・ ' + esc(st.en) : '')) + '</p>' +
      '<p class="headline">' + esc(t('stationHeadline', { month: monthName() })) + ': <strong>' +
      (v == null ? esc(t('noValue')) : esc(t('cm', { v: v }))) + '</strong><br><span class="small">' +
      esc(state.season === 'avg' ? t('tipAvg', { n: st.n[mk] }) : modeText()) + '</span></p>';
    if (state.season === 'avg' && st.mean[mk] == null) {
      html += '<p class="small">' + esc(t('meanTooFew', { n: st.n[mk] })) + '</p>';
    }
    html += chartBlock(st);
    var near = RESORTS.filter(function (r) { return r.lat != null && haversine(st.lat, st.lon, r.lat, r.lon) <= RESORT_RADIUS_KM; });
    html += '<h3>' + esc(t('nearbyResorts')) + '</h3>';
    if (near.length) {
      html += '<ul class="mini-list">' + near.map(function (r) {
        var km = haversine(st.lat, st.lon, r.lat, r.lon);
        return '<li><button type="button" data-resort="' + esc(r.id) + '"><span>' + esc(resortName(r)) + ' <span class="sub">' + esc(resortPlace(r)) + '</span></span><span class="sub">' + fmtKm(km) + ' km</span></button></li>';
      }).join('') + '</ul>';
    } else {
      html += '<p class="small">' + esc(t('noNearbyResorts')) + '</p>';
    }
    return html;
  }

  /* ---------- panel: resort ---------- */
  function renderResort(r) {
    var html = '<button type="button" class="back" data-back="1">' + esc(t('back')) + '</button>';
    html += '<h2>' + esc(resortName(r)) + '</h2>';
    if (r.former_name_ja) {
      html += '<p class="small">' + esc(state.lang === 'en' ? t('renamed', { now: r.name_ja, old: r.former_name_ja }) : t('renamed', { old: r.former_name_ja })) + '</p>';
    }
    html += '<p class="small">' + esc(resortPlace(r));
    var off = safeUrl(r.official_url);
    if (off) html += ' ・ <a href="' + esc(off) + '" target="_blank" rel="noopener">' + esc(t('officialSite')) + '</a>';
    html += '</p>';

    var s = r.season || {};
    var seasonTxt = (s.open || s.close) ? (s.open ? fmtYMD(s.open) : t('tbd')) + ' – ' + (s.close ? fmtYMD(s.close) : t('tbd')) : t('tbd');
    html += '<p class="headline">' + esc(t('seasonRow', { season: s.season || '2026/27' })) + ':<br><strong style="font-size:1.05rem">' + esc(seasonTxt) + '</strong></p>';

    // facts
    var tk = r.lift_ticket_1day_adult || {};
    var ticketTxt = t('tbd');
    if (tk.price_jpy != null) {
      ticketTxt = '¥' + fmtNum(tk.price_jpy) + (tk.price_max_jpy != null && tk.price_max_jpy !== tk.price_jpy ? ' – ¥' + fmtNum(tk.price_max_jpy) : '');
    }
    var ticketSub = '';
    if (tk.price_jpy != null) ticketSub = tk.price_max_jpy != null && tk.price_max_jpy !== tk.price_jpy ? t('ticketVariable') : t('ticketSingle');
    if (tk.season && tk.season !== '2026/27') ticketSub += ' ' + t('seasonFallback', { season: tk.season });
    var hr = r.hours || {}, nt = r.night || {}, cs = r.courses || {}, sb = r.snowboard_allowed || {};
    var nightTxt = nt.available === true ? t('nightYes') + (nt.hours ? ' ' + nt.hours : '') : nt.available === false ? t('nightNo') : t('tbd');
    var boardTxt = sb.value === true ? t('snowboardYes') : sb.value === false ? t('snowboardNo') : t('tbd');
    // スキーヤーとボーダーの比率: 公式サイトで公表している場合だけ表示する
    var rt = r.skier_boarder_ratio || {}, ratioTxt = '';
    if (rt.value != null && rt.value !== '') {
      var rm = /スキー[^0-9]*(\d+)\s*%.*?スノーボード[^0-9]*(\d+)\s*%/.exec(String(rt.value));
      ratioTxt = rm ? t('ratioFmt', { ski: rm[1], board: rm[2] }) : String(rt.value);
    }
    var avo = r.avg_open_courses || {};
    html += '<dl class="facts">' +
      '<div><dt>' + esc(t('courses')) + '</dt><dd>' + (cs.count != null ? esc(t('coursesUnit', { v: cs.count })) : esc(t('tbd'))) + '</dd></div>' +
      '<div><dt>' + esc(t('ticket')) + '</dt><dd>' + esc(ticketTxt) + (ticketSub.trim() ? '<small class="sub">' + esc(ticketSub.trim()) + '</small>' : '') + '</dd></div>' +
      '<div><dt>' + esc(t('hours')) + '</dt><dd>' + esc(hr.day || t('tbd')) + (hr.season && hr.season !== '2026/27' ? '<small class="sub">' + esc(t('seasonFallback', { season: hr.season })) + '</small>' : '') + '</dd></div>' +
      '<div><dt>' + esc(t('night')) + '</dt><dd>' + esc(nightTxt) + '</dd></div>' +
      '<div class="wide"><dt>' + esc(t('snowboard')) + '</dt><dd>' + esc(boardTxt) + '</dd></div>' +
      (ratioTxt ? '<div class="wide"><dt>' + esc(t('ratioTitle')) + '</dt><dd>' + esc(ratioTxt) + '</dd></div>' : '') +
      '</dl>';

    // difficulty
    var df = r.difficulty || {};
    html += '<h3>' + esc(t('levelsTitle')) + '</h3>';
    if (df.beginner_pct != null && df.intermediate_pct != null && df.advanced_pct != null) {
      var parts = [['beg', t('levelBeg'), df.beginner_pct], ['int', t('levelInt'), df.intermediate_pct], ['adv', t('levelAdv'), df.advanced_pct]];
      var total = parts.reduce(function (a, p) { return a + p[2]; }, 0) || 1;
      html += '<div class="levels" role="img" aria-label="' + esc(parts.map(function (p) { return p[1] + ' ' + p[2] + '%'; }).join(', ')) + '">' +
        parts.filter(function (p) { return p[2] > 0; }).map(function (p) {
          var w = p[2] / total * 100;
          return '<span class="' + p[0] + '" style="flex:' + w.toFixed(2) + ' 1 0">' + (w >= 14 ? esc(p[2] + '%') : '') + '</span>';
        }).join('') + '</div>' +
        '<div class="levels-legend">' + parts.map(function (p) {
          return '<span><i style="background:var(--level-' + p[0] + ')"></i>' + esc(p[1]) + ' ' + esc(p[2]) + '%</span>';
        }).join('') + '</div>';
    } else {
      html += '<p class="small">' + esc(t('levelsNone')) + '</p>';
    }

    // access
    var ac = r.access_from_tokyo || {};
    var train = state.lang === 'en' ? (ac.train_en || ac.train_ja) : ac.train_ja;
    var car = state.lang === 'en' ? (ac.car_en || ac.car_ja) : ac.car_ja;
    html += '<h3>' + esc(t('accessTitle')) + '</h3><dl class="access">' +
      '<div><dt>' + esc(t('accessTrain')) + '</dt><dd>' + esc(train || t('tbd')) + '</dd></div>' +
      '<div><dt>' + esc(t('accessCar')) + '</dt><dd>' + esc(car || t('tbd')) + '</dd></div></dl>';

    // nearest station
    html += '<h3>' + esc(t('nearTitle')) + '</h3>';
    var el = r.elevation || {};
    if (r._near) {
      var st = r._near.st;
      html += '<p class="small">' + esc(t('nearInfo', {
        name: stationName(st), km: fmtKm(r._near.km), elev: st.elev,
        base: el.base_m != null ? t('nearBase', { v: el.base_m }) : ''
      })) + ' <button type="button" class="back" style="margin:0;padding:0" data-station="' + esc(st.id) + '">' + esc(stationName(st)) + ' →</button></p>';
      html += chartBlock(st);
    } else {
      html += '<p class="small">' + esc(t('nearNone')) + '</p>';
    }

    var missing = [];
    if (!ratioTxt) missing.push(t('missingRatio'));
    if (avo.value == null) missing.push(t('missingAvg'));
    if (missing.length) {
      html += '<div class="callout"><strong>' + esc(t('missingTitle')) + '</strong><br>' + esc(t('missingBody', { items: missing.join(t('listSep')) })) + '</div>';
    }

    // 公式サイトの記載についての注記 (長いので折りたたむ)
    var notes = [
      ['srcSeason', s.note_ja], ['srcCourses', cs.note_ja],
      ['srcTicket', [tk.range_basis_ja ? t('rangeBasis') + tk.range_basis_ja : '', tk.note_ja].filter(Boolean).join(' / ')], ['srcHours', hr.note_ja],
      ['srcNight', nt.note_ja], ['srcBoard', sb.note_ja], ['srcLevels', [df.original_ja, df.note_ja].filter(Boolean).join(' / ')],
      ['operating', r.operating_note_ja]
    ].filter(function (n) { return n[1]; });
    if (notes.length) {
      html += '<details class="sources"><summary>' + esc(t('notesTitle')) + '</summary><dl class="notes" lang="ja">' +
        notes.map(function (n) { return '<dt>' + esc(t(n[0])) + '</dt><dd>' + esc(n[1]) + '</dd>'; }).join('') + '</dl></details>';
    }

    // sources
    var fields = [['srcSeason', s], ['srcHours', hr], ['srcNight', nt], ['srcCourses', cs], ['srcLevels', df], ['srcBoard', sb], ['srcTicket', tk], ['srcAccess', ac], ['srcElev', el], ['ratioTitle', ratioTxt ? rt : null]];
    var byUrl = {};
    var order = [];
    fields.forEach(function (f) {
      var u = safeUrl(f[1] && f[1].source);
      if (!u) return;
      if (!byUrl[u]) { byUrl[u] = []; order.push(u); }
      byUrl[u].push(t(f[0]));
    });
    (r.sources || []).forEach(function (u) { u = safeUrl(u); if (u && !byUrl[u]) { byUrl[u] = []; order.push(u); } });
    html += '<details class="sources"><summary>' + esc(t('sourcesTitle', { date: r.retrieved || '' })) + '</summary><ul>' +
      order.map(function (u) {
        return '<li>' + (byUrl[u].length ? esc(byUrl[u].join('・')) + ': ' : '') + '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(u) + '</a></li>';
      }).join('') + '</ul></details>';
    return html;
  }

  /* ---------- panel dispatcher ---------- */
  function renderPanel() {
    if (!SNOW) return;
    if (chart) { chart.destroy(); chart = null; }
    var v = state.view, html, chartStation = null;
    if (v.type === 'station' && stationById[v.id]) {
      html = renderStation(stationById[v.id]); chartStation = stationById[v.id];
    } else if (v.type === 'resort' && resortById[v.id]) {
      var r = resortById[v.id];
      html = renderResort(r); chartStation = r._near ? r._near.st : null;
    } else {
      state.view = { type: 'list' };
      html = renderList();
    }
    panel.innerHTML = html;
    if (chartStation) drawChart(chartStation);
  }

  function afterSelect() {
    renderPanel();
    renderResortsLayer();
    updateHighlight();
    writeHash();
    panel.scrollTop = 0;
    if (isSmallScreen()) {
      panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      panel.focus({ preventScroll: true });
    }
  }
  function selectStation(id) { state.view = { type: 'station', id: id }; afterSelect(); }
  function selectResort(id) { state.view = { type: 'resort', id: id }; afterSelect(); }

  panel.addEventListener('click', function (e) {
    var b = e.target.closest('[data-resort],[data-station],[data-back]');
    if (!b) return;
    if (b.hasAttribute('data-resort')) {
      var r = resortById[b.getAttribute('data-resort')];
      selectResort(r.id);
      if (r.lat != null && !isSmallScreen()) map.panTo([r.lat, r.lon]);
    } else if (b.hasAttribute('data-station')) {
      var st = stationById[b.getAttribute('data-station')];
      selectStation(st.id);
      if (!isSmallScreen()) map.panTo([st.lat, st.lon]);
    } else {
      state.view = { type: 'list' };
      afterSelect();
    }
  });

  /* ---------- controls ---------- */
  var monthInput = document.getElementById('month');
  var monthOut = document.getElementById('month-value');
  var ticks = document.getElementById('month-ticks');
  var seasonSelect = document.getElementById('season');

  function updateMonthUI() {
    monthInput.value = String(state.mi);
    monthOut.textContent = monthName();
    monthInput.setAttribute('aria-valuetext', monthName());
    ticks.innerHTML = t('months').map(function (m, i) {
      return '<button type="button" tabindex="-1" data-mi="' + i + '" aria-pressed="' + (i === state.mi) + '">' + esc(m) + '</button>';
    }).join('');
  }
  function buildSeasonOptions() {
    var first = SNOW.meta.first_season, last = SNOW.meta.last_season;
    var opts = ['<option value="avg">' + esc(t('avgOption', { n: nSeasons(), from: seasonLabel(first), to: seasonLabel(last) })) + '</option>'];
    for (var s = last; s >= first; s--) opts.push('<option value="' + s + '">' + esc(t('seasonOption', { label: seasonLabel(s) })) + '</option>');
    seasonSelect.innerHTML = opts.join('');
    seasonSelect.value = String(state.season);
  }
  function onDataChange() {
    updateMonthUI();
    renderStations();
    renderResortsLayer();
    updateHighlight();
    renderPanel();
    writeHash();
  }
  monthInput.addEventListener('input', function () { state.mi = +monthInput.value; onDataChange(); });
  ticks.addEventListener('click', function (e) {
    var b = e.target.closest('[data-mi]');
    if (!b) return;
    state.mi = +b.getAttribute('data-mi'); onDataChange();
  });
  seasonSelect.addEventListener('change', function () {
    state.season = seasonSelect.value === 'avg' ? 'avg' : +seasonSelect.value; onDataChange();
  });
  document.getElementById('show-stations').addEventListener('change', function (e) { state.showStations = e.target.checked; renderStations(); updateHighlight(); });
  document.getElementById('show-resorts').addEventListener('change', function (e) { state.showResorts = e.target.checked; renderResortsLayer(); });

  /* ---------- language ---------- */
  function applyStaticText() {
    document.documentElement.lang = state.lang;
    document.title = t('htmlTitle');
    document.querySelectorAll('[data-i18n]').forEach(function (el) { el.textContent = t(el.getAttribute('data-i18n')); });
    var btn = document.getElementById('lang-toggle');
    btn.textContent = t('langButton');
    btn.setAttribute('lang', t('langButtonLang'));
    document.getElementById('map').setAttribute('aria-label', t('mapLabel'));
  }
  document.getElementById('lang-toggle').addEventListener('click', function () {
    state.lang = state.lang === 'ja' ? 'en' : 'ja';
    try { localStorage.setItem('snowmap-lang', state.lang); } catch (e) { /* 保存できなくても動く */ }
    applyStaticText();
    if (SNOW) { buildSeasonOptions(); renderFooter(); onDataChange(); }
  });

  /* ---------- footer ---------- */
  function renderFooter() {
    var m = SNOW.meta;
    var items = [
      t('footerSnow', { date: m.downloaded_jst, from: seasonLabel(m.first_season), to: seasonLabel(m.last_season), n: nSeasons() }),
      t('footerQuality', { min: m.min_seasons_for_mean }),
      t('footerStation'),
      t('footerResort', { date: RESORT_META.retrieved || '' }),
      t('footerTicket'),
      t('footerMissing'),
      t('footerMap'),
      t('footerTools')
    ];
    document.getElementById('footer').innerHTML = '<h2>' + esc(t('footerTitle')) + '</h2><ul>' +
      items.map(function (s, i) {
        if (i === 0) return '<li>' + esc(s) + ' <a href="' + esc(m.source_url) + '" target="_blank" rel="noopener">' + esc(m.source_url) + '</a></li>';
        return '<li>' + esc(s) + '</li>';
      }).join('') + '</ul>' +
      '<p class="how-link"><a href="how-claude-built-this.html" lang="en">' + esc(t('footerHow')) + '</a></p>';
  }

  /* ---------- URL (#m=2&s=avg&r=...) ---------- */
  function writeHash() {
    var p = new URLSearchParams();
    p.set('m', String(MONTHS[state.mi]));
    if (state.season !== 'avg') p.set('s', String(state.season));
    if (state.view.type === 'resort') p.set('r', state.view.id);
    if (state.view.type === 'station') p.set('st', state.view.id);
    if (state.lang !== 'ja') p.set('lang', state.lang);
    try { history.replaceState(null, '', '#' + p.toString()); } catch (e) { /* ignore */ }
  }
  function readHash() {
    var p = new URLSearchParams(location.hash.slice(1));
    var i = MONTHS.indexOf(+p.get('m'));
    if (i >= 0) state.mi = i;
    if (p.get('s') && /^\d{4}$/.test(p.get('s'))) state.season = +p.get('s');
    if (p.get('r')) state.view = { type: 'resort', id: p.get('r') };
    else if (p.get('st')) state.view = { type: 'station', id: p.get('st') };
    return p.get('lang');
  }

  /* ---------- start ---------- */
  function prepareResorts() {
    var cands = SNOW.stations.filter(function (st) { return st.mean['1'] != null || st.mean['2'] != null; });
    RESORTS.forEach(function (r) {
      resortById[r.id] = r;
      r._near = null;
      if (r.lat == null || r.lon == null) return;
      var best = null, bestD = Infinity;
      cands.forEach(function (st) {
        var d = haversine(r.lat, r.lon, st.lat, st.lon);
        if (d < bestD) { bestD = d; best = st; }
      });
      if (best && bestD <= RESORT_RADIUS_KM) r._near = { st: best, km: bestD };
    });
  }

  function init() {
    var hashLang = readHash();
    var saved = null;
    try { saved = localStorage.getItem('snowmap-lang'); } catch (e) { saved = null; }
    state.lang = (hashLang === 'en' || hashLang === 'ja') ? hashLang : (saved === 'en' || saved === 'ja') ? saved : 'ja';
    applyStaticText();
    updateMonthUI();
    buildMap();

    var snowReq = fetch('data/snow.json').then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); });
    var resortReq = fetch('data/resorts.json').then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
    Promise.all([snowReq, resortReq]).then(function (res) {
      SNOW = res[0];
      SNOW.stations.forEach(function (st) { stationById[st.id] = st; });
      if (res[1]) { RESORTS = res[1].resorts || []; RESORT_META = res[1].meta || {}; }
      if (state.season !== 'avg' && (state.season < SNOW.meta.first_season || state.season > SNOW.meta.last_season)) state.season = 'avg';
      prepareResorts();
      buildSeasonOptions();
      renderFooter();
      onDataChange();
    }).catch(function (err) {
      panel.innerHTML = '<p>データを読み込めませんでした / Could not load data (' + esc(err.message) + ')</p>';
    });

    var mq = window.matchMedia('(prefers-color-scheme: dark)');
    if (mq.addEventListener) mq.addEventListener('change', function () { if (SNOW) renderPanel(); });
  }

  init();
})();
