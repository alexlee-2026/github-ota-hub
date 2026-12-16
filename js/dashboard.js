/*
  模块总览：大屏数据加载与渲染——时钟、6 指标、四象限、两张不同的文件表、校验徽标与真实日志。

  为什么这样设计：
    1. 三路真实数据：versions/windows.json（上位机云端）、versions/firmware.json（固件云端）、
       state/ota_client_state.json（客户端实际上报）。固件客户端无通道，一律写“待上报”；
    2. 网络优先 + 内嵌快照兜底：fetch 统一带 cache:'no-store' 与 ?t= 时间戳，超时用 AbortController
       回退到 application/json 快照节点；状态快照为固定 offline 占位，真实状态始终由网络覆盖；
    3. 上位机客户端版本只取状态文件 clientVersion，绝不回退到云端 version——
       status='skipped' 时仍显示真实 clientVersion，并在旁边渲染“已跳过 x.y.z”徽标；
    4. 所有来自 JSON 的文本都用 createElement + textContent 写入，禁止 innerHTML 拼接，防注入；
    5. 日志只反映真实读取到的字段，签名未变化时不重复追加，避免每 60 秒刷屏；
    6. 数据源徽标明确区分实时 / 清单快照 / 状态 offline 快照，底栏显示快照生成时间。

  副作用：页面加载后启动时钟并发出三次只读 GET，此后每分钟重拉一次。
*/
'use strict';

/** 日志保留上限：只保留最近 60 条，防止无限增长 */
const LOG_LIMIT = 60;

/** 网络请求超时（毫秒）：超时后按不可读处理并回退内嵌快照 */
const FETCH_TIMEOUT_MS = 2500;

/** 客户端状态端点（本地服务器已实现该只读路由） */
const CLIENT_STATE_URL = 'state/ota_client_state.json';

/** 客户端状态内嵌快照节点 id（offline 占位，由构建脚本生成） */
const CLIENT_STATE_SNAPSHOT_ID = 'embedded-client-state-manifest';

/** 兜底中的兜底：连内嵌节点都损坏时使用的最小 offline 结构 */
const DEFAULT_CLIENT_STATE = {
  schemaVersion: 1, status: 'offline', deviceId: '', clientVersion: '', cloudVersion: '',
  skippedVersion: '', skipTime: '', snoozeUntil: '', lastCheckAt: '', upgradeAttempts: 0,
  upgradeSuccesses: 0, updatedAt: ''
};

/** 状态枚举 -> 中文；未知值原样返回，便于运营发现新增状态 */
const STATUS_CN = {
  idle: '空闲',
  skipped: '已跳过',
  snoozed: '稍后提醒',
  upgrading: '升级中',
  success: '升级成功',
  'up-to-date': '已是最新',
  offline: '离线'
};

/** 上一轮清单/状态签名；仅当签名变化时追加真实日志 */
let lastManifestSignature = '';

/** 上一轮兜底提示键；避免每 60 秒重复写同一条快照启用日志 */
let lastFallbackNotice = '';

/** 上一轮漂移提示键；避免实时清单未变时重复写漂移日志 */
let lastDriftNotice = '';

/** 适用目标英文标识 -> 中文名（未知值原样返回，便于运营发现新类型） */
function targetToChinese(target) {
  const map = {
    'windows-exe': '上位机程序',
    'windows-file': '上位机文件',
    'firmware-mcu': '终端固件'
  };
  return Object.prototype.hasOwnProperty.call(map, target) ? map[target] : (target || '--');
}

/** 状态标识 -> 中文（保留原始值用于日志排障） */
function statusToChinese(status) {
  const key = String(status || '');
  return Object.prototype.hasOwnProperty.call(STATUS_CN, key) ? STATUS_CN[key] : (key || '--');
}

/** 从 "YYYY-MM-DD HH:MM:SS" 提取 HH:MM；非法输入原样返回便于排障 */
function formatSnoozeClock(value) {
  const text = String(value || '');
  const m = text.match(/(\d{2}:\d{2})(?::\d{2})?$/);
  return m ? m[1] : text;
}

/**
 * 生成“升级状态”单元格的值：snoozed 且有到期时间时用轻量徽标显示“稍后提醒至 HH:MM”，
 * 其余状态沿用原中文文案。返回字符串或 DOM 节点，统一交给 appendRow 以 textContent 写入。
 */
function buildUpgradeStatusValue(s) {
  if (s.status !== 'snoozed' || !s.snoozeUntil) return statusToChinese(s.status);
  const badge = document.createElement('span');
  badge.className = 'badge on';
  badge.textContent = '稍后提醒至 ' + formatSnoozeClock(s.snoozeUntil);
  return badge;
}

/** 格式化当前时间为 YYYY/MM/DD HH:MM:SS */
function formatNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 启动每秒刷新的时钟 */
function startClock() {
  const el = document.getElementById('clock');
  if (!el) return;
  const tick = () => { el.textContent = formatNow(); };
  tick();
  if (typeof setInterval === 'function') setInterval(tick, 1000);
}

/** 安全写入元素文本；元素不存在时静默跳过，避免单块缺失导致整页脚本中断 */
function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = String(value);
}

/**
 * KPI 状态配色类：
 * is-ok=服务端/客户端有真实数据；is-pending=待上报或不可用；is-warn=稍后提醒或存在失败。
 * 类名显式列出，便于静态契约检查；只改 className 与 textContent，不依赖父子节点关系。
 */
const KPI_STATE_CLASS = {
  ok: 'kpi-value is-ok',
  pending: 'kpi-value is-pending',
  warn: 'kpi-value is-warn'
};
function setKpiValue(id, value, state) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = String(value);
  el.className = KPI_STATE_CLASS[state] || KPI_STATE_CLASS.pending;
}

/**
 * 写入一条真实日志，统一带 [HH:MM:SS] 前缀。
 * 时间戳与正文分别用 textContent 构造，绝不当 HTML 解析。
 */
function addLog(text, cls) {
  const box = document.getElementById('logBox');
  if (!box) return;
  const line = document.createElement('div');
  const time = document.createElement('span');
  time.className = 't';
  time.textContent = '[' + formatNow().split(' ')[1] + '] ';
  const body = document.createElement('span');
  if (cls) body.className = cls;
  body.textContent = String(text);
  line.appendChild(time);
  line.appendChild(body);
  box.insertBefore(line, box.firstChild);
  while (box.childNodes.length > LOG_LIMIT) box.removeChild(box.lastChild);
}

/** 表格占位行：数据不可用时给出明确说明，不空白、不写模拟数据 */
function appendPlaceholder(tbody, colSpan, text) {
  if (!tbody) return;
  tbody.textContent = '';
  const tr = document.createElement('tr');
  const td = document.createElement('td');
  td.colSpan = colSpan;
  td.className = 'table-empty';
  td.textContent = String(text);
  tr.appendChild(td);
  tbody.appendChild(tr);
}

/** 读取页面内嵌的真实清单快照；节点缺失或 JSON 损坏时返回 null */
function readEmbedded(id) {
  try {
    const el = document.getElementById(id);
    if (!el) return null;
    return JSON.parse(el.textContent);
  } catch (e) {
    return null;
  }
}

/**
 * 读取 JSON：网络优先 + 内嵌兜底。
 * 参数：url、成功回调(data, source)、失败回调、可选快照节点 id。
 * source 取值为 'network' 或 'embedded'；超时用 AbortController，不支持时降级无超时请求。
 */
function fetchVersion(url, onOk, onFail, fallbackIdOverride) {
  const controller = (typeof AbortController === 'function') ? new AbortController() : null;
  let timer = null;
  if (controller && typeof setTimeout === 'function') {
    timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  }
  const clearTimer = () => {
    if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer);
    timer = null;
  };
  const fallbackId = fallbackIdOverride ||
    (String(url).indexOf('firmware') >= 0 ? 'embedded-firmware-manifest' : 'embedded-windows-manifest');
  const useFallback = (reason) => {
    const snap = readEmbedded(fallbackId);
    if (snap && typeof snap === 'object' && typeof onOk === 'function') {
      onOk(snap, 'embedded');
    } else if (typeof onFail === 'function') {
      onFail(reason);
    }
  };
  const options = { cache: 'no-store' };
  if (controller) options.signal = controller.signal;
  fetch(url + '?t=' + Date.now(), options)
    .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then((data) => { clearTimer(); if (typeof onOk === 'function') onOk(data, 'network'); })
    .catch((e) => { clearTimer(); useFallback(e); });
}

/** 加载 Windows 清单（真实读取入口） */
function loadWindowsVersion(onOk, onFail) {
  fetchVersion('versions/windows.json', onOk, onFail);
}

/** 加载固件清单（真实读取入口） */
function loadFirmwareVersion(onOk, onFail) {
  fetchVersion('versions/firmware.json', onOk, onFail);
}

/** 加载客户端状态（真实读取入口，失败回退 offline 快照） */
function loadClientState(onOk, onFail) {
  fetchVersion(CLIENT_STATE_URL, onOk, onFail, CLIENT_STATE_SNAPSHOT_ID);
}

/** 把状态文件归一化为固定结构，避免缺失字段导致 undefined 文本 */
function normalizeClientState(obj) {
  const s = (obj && typeof obj === 'object') ? obj : {};
  const attempts = Number(s.upgradeAttempts);
  const successes = Number(s.upgradeSuccesses);
  return {
    schemaVersion: (s.schemaVersion !== undefined && s.schemaVersion !== null) ? s.schemaVersion : 1,
    status: String(s.status || 'offline'),
    deviceId: String(s.deviceId || ''),
    clientVersion: String(s.clientVersion || ''),
    cloudVersion: String(s.cloudVersion || ''),
    skippedVersion: String(s.skippedVersion || ''),
    skipTime: String(s.skipTime || ''),
    snoozeUntil: String(s.snoozeUntil || ''),
    lastCheckAt: String(s.lastCheckAt || ''),
    upgradeAttempts: Number.isFinite(attempts) && attempts >= 0 ? attempts : 0,
    upgradeSuccesses: Number.isFinite(successes) && successes >= 0 ? successes : 0,
    updatedAt: String(s.updatedAt || '')
  };
}

/** 渲染“云端清单概览”：字段逐项取真实 JSON 根字段 */
function renderCloudOverview(windows, firmware) {
  const w = windows || {};
  const f = firmware || {};
  setText('cloudWinVersion', w.version || '--');
  setText('cloudWinVersionCode', (w.versionCode !== undefined && w.versionCode !== null) ? w.versionCode : '--');
  setText('cloudWinReleaseDate', w.releaseDate || '--');
  setText('cloudWinSchemaVersion', (w.schemaVersion !== undefined && w.schemaVersion !== null) ? w.schemaVersion : '--');
  setText('cloudFwVersion', f.version || '--');
  setText('cloudFwReleaseDate', f.releaseDate || '--');
  setText('cloudFwSchemaVersion', (f.schemaVersion !== undefined && f.schemaVersion !== null) ? f.schemaVersion : '--');
}

/** 向表格追加一行（全部 cell 由 textContent 写入） */
function appendRow(frag, cells, cls) {
  const tr = document.createElement('tr');
  cells.forEach((cell) => {
    const td = document.createElement('td');
    if (cell && typeof cell === 'object' && typeof cell.nodeType === 'number') {
      // 徽标节点由调用方 createElement + textContent 构造后传入，这里只挂载不再拼字符串。
      td.appendChild(cell);
    } else {
      td.textContent = String(cell === undefined || cell === null || cell === '' ? '--' : cell);
    }
    if (cls) td.className = cls;
    tr.appendChild(td);
  });
  frag.appendChild(tr);
}

/**
 * 渲染“云端文件及版本号”表：
 * windows.json 与 firmware.json 各自一行/多行的 version，以及各自 files[] 的 name + version。
 */
function renderCloudManifestTable(windows, firmware) {
  const tbody = document.getElementById('cloudManifestBody');
  if (!tbody) return;
  const frag = document.createDocumentFragment();
  const sources = [
    ['versions/windows.json', windows],
    ['versions/firmware.json', firmware]
  ];
  sources.forEach(([label, obj]) => {
    if (!obj) {
      appendRow(frag, [label, '云端数据不可用', '--', '--']);
      return;
    }
    const files = Array.isArray(obj.files) ? obj.files : [];
    if (files.length === 0) {
      appendRow(frag, [label, obj.version || '--', '（无文件项）', '--']);
      return;
    }
    files.forEach((item) => {
      const row = item && typeof item === 'object' ? item : {};
      appendRow(frag, [label, obj.version || '--', row.name || '--', row.version || '--']);
    });
  });
  tbody.textContent = '';
  tbody.appendChild(frag);
}

/** 生成“下发状态”单元格：已下发绿色徽标、未下发灰色徽标（真实 delivered 字段） */
function buildDeliveredCell(delivered) {
  const td = document.createElement('td');
  const badge = document.createElement('span');
  if (delivered === true) {
    badge.className = 'badge on';
    badge.textContent = '已下发';
  } else {
    badge.className = 'badge off';
    badge.textContent = '未下发';
  }
  td.appendChild(badge);
  return td;
}

/** 截取长摘要显示，title 保留全文（textContent 写入，避免注入） */
function buildShaCell(sha) {
  const td = document.createElement('td');
  const text = String(sha || '');
  if (text.length > 24) {
    td.textContent = text.slice(0, 12) + '…' + text.slice(-8);
  } else {
    td.textContent = text || '未配置';
  }
  td.title = text;
  td.className = 'sha-cell';
  return td;
}

/**
 * 渲染“云端文件清单”（象限一）：
 * files[] 每项 name/version/target/delivered/size/sha256，沿用真实 delivered 与 SHA 截断显示。
 */
function renderClientFileTable(files, tbodyId) {
  const tbody = document.getElementById(tbodyId || 'fileListBody');
  if (!tbody) return;
  if (!Array.isArray(files) || files.length === 0) {
    appendPlaceholder(tbody, 6, '云端数据不可用');
    return;
  }
  const frag = document.createDocumentFragment();
  files.forEach((f) => {
    const item = (f && typeof f === 'object') ? f : {};
    const tr = document.createElement('tr');

    const tdName = document.createElement('td');
    tdName.textContent = item.name || '--';
    tdName.title = item.name || '';
    tr.appendChild(tdName);

    const tdVer = document.createElement('td');
    tdVer.textContent = item.version || '--';
    tr.appendChild(tdVer);

    const tdTarget = document.createElement('td');
    tdTarget.textContent = targetToChinese(item.target);
    tr.appendChild(tdTarget);

    tr.appendChild(buildDeliveredCell(item.delivered === true));

    const tdSize = document.createElement('td');
    const size = Number(item.size);
    tdSize.textContent = (size > 0) ? (size + ' B') : '未配置/待发布';
    tr.appendChild(tdSize);

    tr.appendChild(buildShaCell(item.sha256));
    frag.appendChild(tr);
  });
  tbody.textContent = '';
  tbody.appendChild(frag);
}

/**
 * 渲染“客户端文件清单”（象限二）：与云端表内容真正不同。
 * 上位机行取状态文件 clientVersion（跳过时也显示真实值），cloudVersion 与 skippedVersion 作为辅助列；
 * 固件行明确写“待上报（安卓中转未接入）”，不伪造任何版本或统计。
 */
function renderClientStateTable(rawState, windows, firmware, tbodyId) {
  const tbody = document.getElementById(tbodyId || 'clientFileListBody');
  if (!tbody) return;
  const s = normalizeClientState(rawState);
  const w = windows || {};
  const f = firmware || {};
  const wFiles = Array.isArray(w.files) ? w.files : [];
  const fFiles = Array.isArray(f.files) ? f.files : [];
  const winItem = wFiles.find((x) => x && x.target === 'windows-exe') || wFiles[0] || {};
  const fwItem = fFiles.find((x) => x && x.target === 'firmware-mcu') || fFiles[0] || {};
  const frag = document.createDocumentFragment();

  appendRow(frag, [
    winItem.name || 'OTAUpdater.exe',
    s.clientVersion || '待上报',
    s.cloudVersion || w.version || winItem.version || '--',
    buildUpgradeStatusValue(s),
    s.skippedVersion || '--',
    s.lastCheckAt || '--'
  ]);
  appendRow(frag, [
    fwItem.name || 'N32G457 固件',
    '待上报（安卓中转未接入）',
    f.version || '--',
    '待上报',
    '--',
    '--'
  ]);
  tbody.textContent = '';
  tbody.appendChild(frag);
}

/**
 * 跳过徽标：仅当 status === 'skipped' 且 skippedVersion 非空时显示“已跳过 x.y.z”。
 * 徽标出现在顶部客户端版本卡与象限二的客户端版本旁；版本文本始终取 clientVersion。
 */
function renderSkipBadge(rawState) {
  const s = normalizeClientState(rawState);
  const visible = s.status === 'skipped' && !!s.skippedVersion;
  ['skipBadge', 'clientSkipBadge'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = '';
    if (visible) {
      el.textContent = '已跳过 ' + s.skippedVersion;
      el.hidden = false;
    } else {
      el.hidden = true;
    }
  });
}

/** 渲染象限二的客户端状态摘要（全部为状态文件真实字段） */
function renderClientOverview(rawState) {
  const s = normalizeClientState(rawState);
  setText('clientVersion', s.clientVersion || '待上报');
  setText('clientStatus', statusToChinese(s.status));
  setText('clientSkipped', s.skippedVersion || '--');
  setText('clientLastCheck', s.lastCheckAt || '--');
  setText('clientAttempts', s.upgradeAttempts + ' / ' + s.upgradeSuccesses);
  setText('clientUpdatedAt', s.updatedAt || '--');
  return s;
}

/**
 * 巡检雷达（patrol radar）：status/clientVersion 等字段取自真实 state/ota_client_state.json，
 * 同心圆与扫描扇形只是 CSS 装饰；唯一节点代表本机（1 台），绝不生成随机终端节点。
 * snoozed 附真实到期时刻；offline 显示“待上报”并把节点置暗。
 */
function renderPatrolRadar(rawState) {
  const s = normalizeClientState(rawState);
  const caption = document.getElementById('radarCaption');
  const detail = document.getElementById('radarDetail');
  const node = document.getElementById('radarNode');

  if (s.status === 'offline') {
    if (caption) caption.textContent = '装饰视图 · 待上报';
    if (detail) detail.textContent = '本机客户端未连接';
    if (node) node.className = 'radar-node offline';
    return;
  }

  // 本机 1 台：数量不推测，仅由真实状态驱动
  if (caption) caption.textContent = statusToChinese(s.status) + ' · 本机 1 台（装饰视图）';
  const parts = [];
  parts.push('客户端版本 ' + (s.clientVersion || '待上报'));
  parts.push('最近检查 ' + (s.lastCheckAt || '--'));
  if (s.status === 'snoozed' && s.snoozeUntil) {
    parts.push('稍后提醒至 ' + formatSnoozeClock(s.snoozeUntil));
  }
  if (detail) detail.textContent = parts.join(' ｜ ');
  if (node) node.className = 'radar-node';
}

/** 渲染顶部 6 指标：数值按真实状态着色；固件侧无上报通道，固定“待上报” */
function renderKpis(windows, firmware, s) {
  const winVer = (windows && windows.version) ? String(windows.version) : '';
  const fwVer = (firmware && firmware.version) ? String(firmware.version) : '';
  const clientVer = String(s.clientVersion || '');
  const status = String(s.status || 'offline');

  // 服务端版本有值=正常；缺失/不可用=待上报；固件客户端永远待上报。
  setKpiValue('kpiWinCloud', winVer || '待上报', winVer ? 'ok' : 'pending');
  setKpiValue('kpiFwCloud', fwVer || '待上报', fwVer ? 'ok' : 'pending');
  setKpiValue('kpiFwClient', '待上报', 'pending');

  // 客户端版本与在线数同源于真实状态：offline→灰、snoozed→暖色、其余→绿。
  const clientState = !clientVer || status === 'offline' ? 'pending' :
    (status === 'snoozed' ? 'warn' : 'ok');
  setKpiValue('kpiWinClient', clientVer || '待上报', clientState);
  // snoozed 仍算在线（1 台），只改变配色不改变真实数值。
  setKpiValue('kpiOnline', status === 'offline' ? '待上报' : '1（本机）', clientState);

  const rateState = s.upgradeAttempts > 0
    ? (s.upgradeSuccesses === s.upgradeAttempts ? 'ok' : 'warn')
    : 'pending';
  const rateText = s.upgradeAttempts > 0
    ? (Math.round((s.upgradeSuccesses / s.upgradeAttempts) * 100) + '%（' +
       s.upgradeSuccesses + '/' + s.upgradeAttempts + '）')
    : '待上报';
  setKpiValue('kpiSuccessRate', rateText, rateState);
  renderSkipBadge(s);
}

/** 按 package.sha256/size 显示真实校验状态：有值显示“已启用（N B）”，否则“未配置/待发布” */
function renderIntegrityBadge(pkg) {
  const el = document.getElementById('integrityBadge');
  if (!el) return;
  const sha = String((pkg && pkg.sha256) || '');
  const size = Number((pkg && pkg.size) || 0);
  if (sha && size > 0) {
    el.className = 'integrity-badge on';
    el.textContent = '完整性校验：已启用（' + size + ' B）';
  } else {
    el.className = 'integrity-badge off';
    el.textContent = '完整性校验：未配置/待发布';
  }
}

/** 填充更新说明列表（用 textContent，避免云端文本注入） */
function fillChangelog(items) {
  const ul = document.getElementById('changelog');
  if (!ul) return;
  if (!Array.isArray(items) || !items.length) return;
  ul.textContent = '';
  items.slice(0, 6).forEach((text) => {
    const li = document.createElement('li');
    li.textContent = String(text);
    ul.appendChild(li);
  });
}

/**
 * 依据真实 JSON 字段生成日志，绝不使用任何模拟事件或写死统计。
 * state 形状：{windows, firmware, clientState, clientStateSource, windowsSource, firmwareSource}
 */
function generateRealLogs(state) {
  const w = state.windows;
  const f = state.firmware;

  if (w) {
    addLog('已读取 versions/windows.json：version=' + String(w.version || '--') +
      '，versionCode=' + String(w.versionCode === undefined ? '--' : w.versionCode) +
      '，schemaVersion=' + String(w.schemaVersion === undefined ? '--' : w.schemaVersion), 'ok');
  } else {
    addLog('读取 versions/windows.json 失败：网络不可用，显示占位数据', 'info');
  }

  if (f) {
    addLog('已读取 versions/firmware.json：version=' + String(f.version || '--') +
      '，chip=' + String(f.chip || '--'), 'ok');
  } else {
    addLog('读取 versions/firmware.json 失败：网络不可用，显示占位数据', 'info');
  }

  const s = normalizeClientState(state.clientState);
  const srcText = state.clientStateSource === 'embedded' ? '内嵌 offline 占位' :
    (state.clientStateSource === 'offline' ? '本地兜底 offline' : '实时上报');
  addLog('已读取 state/ota_client_state.json（' + srcText + '）：status=' + s.status +
    '，clientVersion=' + (s.clientVersion || '--') +
    '，cloudVersion=' + (s.cloudVersion || '--') +
    '，deviceId=' + (s.deviceId || '--'), s.status === 'offline' ? 'info' : 'ok');

  if (s.status === 'skipped' && s.skippedVersion) {
    addLog('客户端已跳过版本 ' + s.skippedVersion + '（跳过时间 ' + (s.skipTime || '--') +
      '），当前客户端版本仍为 ' + (s.clientVersion || '待上报') +
      '，云端版本 ' + (s.cloudVersion || '--'), 'info');
  }
  if (s.status === 'snoozed' && s.snoozeUntil) {
    addLog('客户端已稍后提醒，到期时间 ' + s.snoozeUntil +
      '，当前客户端版本仍为 ' + (s.clientVersion || '待上报') +
      '，云端版本 ' + (s.cloudVersion || '--'), 'info');
  }
  addLog('本机联调口径：升级尝试 ' + s.upgradeAttempts + ' 次、成功 ' + s.upgradeSuccesses +
    ' 次（跳过不计失败）', 'info');

  if (w && f) {
    addLog('版本比对：Windows 升级助手云端 ' + String(w.version || '--') +
      '；N32G457 固件云端 ' + String(f.version || '--'), '');

    const files = Array.isArray(w.files) ? w.files : [];
    const fwItem = files.find((x) => x && x.target === 'firmware-mcu') || {};
    const pkg = w.package || {};
    const shaOk = !!(pkg.sha256) && Number(pkg.size) > 0;
    addLog('完整性校验：windows-exe ' + (shaOk
      ? ('已配置 SHA-256 与大小（' + Number(pkg.size) + ' B）')
      : '未配置') + '；固件项 size=' + Number(fwItem.size || 0) + '（待发布）', shaOk ? 'ok' : 'info');

    files.forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const delivered = item.delivered === true ? '是' : '否（需安卓中转）';
      const sizeText = Number(item.size) > 0 ? (' size=' + Number(item.size) + 'B') : '';
      addLog('下发项 ' + String(item.name || '--') + ' v' + String(item.version || '--') +
        ' ' + String(item.target || '--') + ' delivered=' + delivered + sizeText,
        item.delivered === true ? 'ok' : 'info');
    });
  }
}

/** 计算清单+状态签名：仅当真实字段变化时追加日志，避免每 60 秒刷屏 */
function manifestSignature(w, f, s) {
  return JSON.stringify({
    windows: w ? {
      version: w.version, versionCode: w.versionCode, schemaVersion: w.schemaVersion,
      releaseDate: w.releaseDate, package: w.package, files: w.files, changelog: w.changelog
    } : null,
    firmware: f ? {
      version: f.version, versionCode: f.versionCode, schemaVersion: f.schemaVersion,
      releaseDate: f.releaseDate, chip: f.chip, package: f.package, files: f.files
    } : null,
    clientState: normalizeClientState(s)
  });
}

/**
 * 刷新读取通道提示：顶栏徽标、底栏快照说明。
 * 明确区分实时 / 清单快照 / 状态 offline 快照，日志只提示一次以避免刷屏。
 */
function setDataSourceInfo(state) {
  const meta = readEmbedded('embedded-manifest-meta');
  const snapshotTime = (meta && meta.generatedAt) ? String(meta.generatedAt) : '--';
  const channels = [];
  if (state.windowsSource === 'embedded') channels.push('清单快照');
  if (state.firmwareSource === 'embedded') channels.push('固件快照');
  if (state.clientStateSource === 'embedded') channels.push('状态offline快照');
  if (state.clientStateSource === 'offline') channels.push('状态offline');
  const fallback = channels.length > 0;

  const badge = document.getElementById('dataSourceBadge');
  if (badge) {
    badge.textContent = fallback ? channels.join(' · ') : '全链路实时 · 云端+本机';
    badge.className = 'status-badge ' + (fallback ? 'fallback' : 'online');
  }
  const note = document.getElementById('snapshotNote');
  if (note) {
    note.textContent = '数据源 versions/*.json + state/ota_client_state.json · 快照生成于 ' + snapshotTime +
      (state.clientStateSource === 'embedded' ? '（状态为 offline 占位，实时请求覆盖）' : '');
  }

  if (fallback) {
    const key = snapshotTime + '|' + channels.join(',') + '|' +
      manifestSignature(state.windows, state.firmware, state.clientState);
    if (key !== lastFallbackNotice) {
      lastFallbackNotice = key;
      addLog('快照通道启用：' + channels.join('、') + '（快照生成于 ' + snapshotTime +
        '；状态文件为 offline 占位，网络恢复后自动覆盖）', 'info');
    }
  } else {
    lastFallbackNotice = '';
  }
}

/**
 * 一次完整重拉：三路数据都返回后统一渲染，避免先渲染一半造成版本错配。
 * 网络与内嵌快照签名不同时保留实时数据，并写一条说明日志。
 */
function loadAllManifests() {
  const state = {
    windows: null, firmware: null, clientState: null, done: 0,
    windowsSource: '', firmwareSource: '', clientStateSource: '',
    networkWindows: null, networkFirmware: null,
    embeddedWindows: null, embeddedFirmware: null
  };
  const finish = () => {
    if (state.done < 3) return;

    const clientRaw = state.clientState || readEmbedded(CLIENT_STATE_SNAPSHOT_ID) || DEFAULT_CLIENT_STATE;
    const clientView = normalizeClientState(clientRaw);

    // 顶部 6 指标与象限二状态摘要：客户端版本永远取 clientVersion，不取云端 version。
    renderKpis(state.windows, state.firmware, clientView);
    const s = renderClientOverview(clientRaw);
    renderClientStateTable(clientRaw, state.windows, state.firmware, 'clientFileListBody');
    setText('winClientSource', state.clientStateSource === 'embedded' ? '状态快照 · offline' :
      (state.clientStateSource === 'offline' ? 'offline' : '实时上报'));

    if (state.windows) {
      renderCloudOverview(state.windows, state.firmware);
      renderCloudManifestTable(state.windows, state.firmware);
      renderClientFileTable(state.windows.files, 'fileListBody');
      renderIntegrityBadge(state.windows.package);
      fillChangelog(state.windows.changelog || []);
      setText('winCloudSource', state.windowsSource === 'embedded' ? '清单快照' : '实时读取');
    } else {
      // 保留上次内容，只把表格改为不可用提示（不清空日志）。
      appendPlaceholder(document.getElementById('cloudManifestBody'), 4, '云端数据不可用');
      appendPlaceholder(document.getElementById('fileListBody'), 6, '云端数据不可用');
      setText('cloudWinVersion', '云端数据不可用');
      setText('cloudWinVersionCode', '云端数据不可用');
      setText('cloudWinReleaseDate', '云端数据不可用');
      setText('cloudWinSchemaVersion', '云端数据不可用');
      setText('winCloudSource', '不可用');
    }

    if (state.firmware) {
      setText('fwVersion', state.firmware.version || '--');
      // 标签由 HTML 的“卡片日期”承担，这里只写真实日期，避免与 cloudFwReleaseDate 重复“发布日期”。
      setText('fwDate', state.firmware.releaseDate || '--');
      setText('fwChip', state.firmware.chip || '--');
      setText('fwCloudSource', state.firmwareSource === 'embedded' ? '清单快照' : '实时读取');
    } else {
      setText('fwVersion', '云端数据不可用');
      setText('fwDate', '--');
      setText('fwChip', '--');
      setText('fwCloudSource', '不可用');
      if (!state.windows) {
        setText('cloudFwVersion', '云端数据不可用');
        setText('cloudFwReleaseDate', '云端数据不可用');
        setText('cloudFwSchemaVersion', '云端数据不可用');
      }
    }

    const signature = manifestSignature(state.windows, state.firmware, state.clientState);
    if (signature !== lastManifestSignature) {
      lastManifestSignature = signature;
      generateRealLogs(state);
    }

    // 实时清单与内嵌快照逐份比对；不一致时仍以实时为准并写一条说明日志。
    const snapWin = readEmbedded('embedded-windows-manifest');
    const snapFw = readEmbedded('embedded-firmware-manifest');
    let drift = false;
    if (state.networkWindows && snapWin &&
        manifestSignature(state.networkWindows, null, null) !== manifestSignature(snapWin, null, null)) drift = true;
    if (state.networkFirmware && snapFw &&
        manifestSignature(null, state.networkFirmware, null) !== manifestSignature(null, snapFw, null)) drift = true;
    if (drift) {
      const driftKey = manifestSignature(state.networkWindows, state.networkFirmware, null);
      if (driftKey !== lastDriftNotice) {
        lastDriftNotice = driftKey;
        addLog('内嵌快照与实时清单不一致，已以实时清单为准', 'info');
      }
    } else {
      lastDriftNotice = '';
    }

    // 巡检雷达与日志同源：三路加载完成后用真实状态渲染，
    // network / file:// 内嵌快照 / offline 兜底三条路径都会走到这里。
    renderPatrolRadar(state.clientState);

    setDataSourceInfo(state);
  };

  loadWindowsVersion((data, src) => {
    state.windows = data;
    state.windowsSource = src || 'network';
    if (src === 'embedded') state.embeddedWindows = data; else state.networkWindows = data;
    state.done += 1;
    finish();
  }, () => { state.done += 1; finish(); });

  loadFirmwareVersion((data, src) => {
    state.firmware = data;
    state.firmwareSource = src || 'network';
    if (src === 'embedded') state.embeddedFirmware = data; else state.networkFirmware = data;
    state.done += 1;
    finish();
  }, () => { state.done += 1; finish(); });

  loadClientState((data, src) => {
    state.clientState = normalizeClientState(data);
    state.clientStateSource = src || 'network';
    state.done += 1;
    finish();
  }, () => {
    state.clientState = normalizeClientState(readEmbedded(CLIENT_STATE_SNAPSHOT_ID) || DEFAULT_CLIENT_STATE);
    state.clientStateSource = 'offline';
    state.done += 1;
    finish();
  });
}

// 页面加载完成后统一初始化各模块
window.addEventListener('DOMContentLoaded', () => {
  startClock();
  loadAllManifests();
  // 每 60 秒随清单与状态重拉；内容未变化时不追加日志，避免刷屏
  setInterval(loadAllManifests, 60000);
});
