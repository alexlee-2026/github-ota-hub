/*
  模块总览：大屏交互脚本——时钟、雷达节点、趋势图、版本数据加载、下发文件清单与日志。

  为什么这样设计：
    1. 版本数据一律从 versions/*.json 读取，而不是写死在页面里。
       这样"GitHub 网页的更新"只需改 JSON 提交，页面刷新即生效，与服务端的升级检查同源。
    2. fetch 使用相对路径并附加时间戳查询参数、cache:'no-store'，绕开 GitHub Pages 的 CDN 缓存，
       保证改完 JSON 后能看到最新值（CDN 通常有数分钟缓存）。
    3. 所有 DOM 文本为中文；日志时间戳用于演示"实时升级"氛围。
    4. 页面内的设备数、成功率、升级日志均为演示模拟数据，界面以"演示"角标明确标注，
       与真实的下发文件清单区分，避免把模拟统计误读为真实上报。
    5. 所有来自云端 JSON 的文本一律用 document.createElement + textContent 写入，
       禁止 innerHTML 拼接，防止清单内容里夹带脚本造成 DOM 注入（M4 整改）。

  副作用：页面加载后启动时钟、日志、清单刷新三个定时器，并发出只读网络请求。
*/

/** 适用目标英文标识 -> 中文名（未知值原样返回，便于运营发现新类型） */
function targetToChinese(target) {
  const map = {
    'windows-exe': '上位机程序',
    'windows-file': '上位机文件',
    'firmware-mcu': '终端固件'
  };
  return Object.prototype.hasOwnProperty.call(map, target) ? map[target] : (target || '--');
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
  const tick = () => { el.textContent = formatNow(); };
  tick();
  setInterval(tick, 1000);
}

/**
 * 在雷达内生成随机分布的终端节点（演示可视化，非真实在线设备）。
 * 用极坐标换算到圆内坐标：半径取 sqrt(random) 使点在圆面均匀分布，而非聚集在中心。
 */
function buildRadarNodes() {
  const wrap = document.getElementById('radarNodes');
  const frag = document.createDocumentFragment();
  for (let i = 0; i < 18; i++) {
    const angle = Math.random() * Math.PI * 2;
    const radius = Math.sqrt(Math.random()) * 46; // 百分比半径，留边距避免贴边
    const node = document.createElement('div');
    node.className = 'node';
    node.style.left = `${50 + Math.cos(angle) * radius}%`;
    node.style.top = `${50 + Math.sin(angle) * radius}%`;
    node.style.animationDelay = `${(Math.random() * 2).toFixed(2)}s`;
    frag.appendChild(node);
  }
  wrap.appendChild(frag);
}

/**
 * 用 Canvas 2D 绘制升级成功率趋势折线图（数据为演示模拟序列）。
 * 坐标轴与网格线让图表更专业，仅用于演示氛围。
 */
function drawTrend() {
  const canvas = document.getElementById('trendChart');
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const data = [96.2, 97.0, 96.8, 97.5, 98.1, 97.9, 98.6, 98.3, 99.0, 98.6];
  ctx.clearRect(0, 0, w, h);

  ctx.strokeStyle = 'rgba(64,158,255,0.18)';
  ctx.lineWidth = 1;
  ctx.fillStyle = 'rgba(138,168,200,0.9)';
  ctx.font = '10px sans-serif';
  for (let i = 0; i <= 4; i++) {
    const y = 20 + i * (h - 40) / 4;
    ctx.beginPath(); ctx.moveTo(34, y); ctx.lineTo(w - 8, y); ctx.stroke();
    ctx.fillText((100 - i).toFixed(0) + '%', 4, y + 3);
  }

  const px = (i) => 34 + i * (w - 42) / (data.length - 1);
  const py = (v) => 20 + (100 - v) / 5 * (h - 40);

  const grad = ctx.createLinearGradient(0, 20, 0, h - 20);
  grad.addColorStop(0, 'rgba(34,211,238,0.35)');
  grad.addColorStop(1, 'rgba(34,211,238,0.01)');
  ctx.beginPath();
  ctx.moveTo(px(0), py(data[0]));
  data.forEach((v, i) => ctx.lineTo(px(i), py(v)));
  ctx.lineTo(px(data.length - 1), h - 20);
  ctx.lineTo(px(0), h - 20);
  ctx.closePath();
  ctx.fillStyle = grad; ctx.fill();

  ctx.beginPath();
  data.forEach((v, i) => i === 0 ? ctx.moveTo(px(i), py(v)) : ctx.lineTo(px(i), py(v)));
  ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 2; ctx.stroke();
  data.forEach((v, i) => {
    ctx.beginPath(); ctx.arc(px(i), py(v), 2.5, 0, Math.PI * 2);
    ctx.fillStyle = '#e6f1ff'; ctx.fill();
  });
}

/**
 * 读取版本 JSON 并刷新页面对应区域。
 * 参数：url - JSON 路径；onOk - 成功回调，接收解析后的对象。
 * 说明：附加 ?t= 时间戳 + cache:'no-store' 绕过 CDN 缓存；失败时只在日志提示。
 */
function fetchVersion(url, onOk) {
  fetch(url + '?t=' + Date.now(), { cache: 'no-store' })
    .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(onOk)
    .catch((e) => addLog('读取版本数据失败：' + e.message, 'info'));
}

/** 加载 Windows 上位机版本信息 */
function loadWindowsVersion() {
  fetchVersion('versions/windows.json', (data) => {
    document.getElementById('winVersion').textContent = data.version;
    document.getElementById('winDate').textContent = '发布日期 ' + data.releaseDate;
    document.getElementById('midWinVer').textContent = data.version;
    fillChangelog(data.changelog || []);
  });
}

/** 加载固件版本信息 */
function loadFirmwareVersion() {
  fetchVersion('versions/firmware.json', (data) => {
    document.getElementById('fwVersion').textContent = data.version;
    document.getElementById('fwDate').textContent = '发布日期 ' + data.releaseDate;
    document.getElementById('midFwVer').textContent = data.version;
  });
}

/** 填充更新说明列表（用 textContent，避免云端文本注入） */
function fillChangelog(items) {
  const ul = document.getElementById('changelog');
  if (!Array.isArray(items) || !items.length) return;
  ul.textContent = '';
  items.slice(0, 6).forEach((text) => {
    const li = document.createElement('li');
    li.textContent = String(text);
    ul.appendChild(li);
  });
}

/**
 * 生成"下发状态"单元格：已下发绿色徽标、未下发灰色徽标（仅运营预览）。
 * 用 DOM 节点构造，不拼 innerHTML。
 */
function buildDeliveredCell(delivered) {
  const td = document.createElement('td');
  const badge = document.createElement('span');
  if (delivered === true) {
    badge.className = 'badge on';
    badge.textContent = '已下发';
  } else {
    badge.className = 'badge off';
    badge.textContent = '未下发·预览';
  }
  td.appendChild(badge);
  return td;
}

/**
 * 加载并渲染下发文件清单。
 * 兜底规则：
 *   - files 缺失或非数组 -> 显示"云端暂无下发文件"；
 *   - 单项字段缺失 -> 用 "--" 占位；
 *   - 网络失败 -> 保留上次表格内容，仅写日志提示，不清空；
 *   - 大小字段：0 或空显示"未配置(演示)"，明确跳过校验的演示现状。
 * 所有文本经 textContent 写入，防止注入。
 */
function loadFileList() {
  fetchVersion('versions/windows.json', (data) => {
    const files = data && data.files;
    const tbody = document.getElementById('fileListBody');
    if (!Array.isArray(files) || files.length === 0) {
      tbody.textContent = '';
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 6;
      td.className = 'filelist-empty';
      td.textContent = '云端暂无下发文件';
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    // 先构造新的行集合，全部成功后一次性替换，避免渲染中途出现半截表格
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
      tdSize.textContent = (size > 0) ? (size + ' B') : '未配置(演示)';
      tr.appendChild(tdSize);

      const tdDate = document.createElement('td');
      tdDate.textContent = item.releaseDate || '--';
      tr.appendChild(tdDate);

      frag.appendChild(tr);
    });
    tbody.textContent = '';
    tbody.appendChild(frag);
  });
}

/**
 * 写入一条日志（演示模拟），保留最近 60 条防止无限增长。
 * 用 textContent 分段构造时间戳与正文，避免把日志文本当 HTML 解析（M4 整改）。
 */
function addLog(text, cls) {
  const box = document.getElementById('logBox');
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
  while (box.childNodes.length > 60) box.removeChild(box.lastChild);
}

/** 启动演示日志：模拟设备巡检与升级事件（均为演示数据，非真实上报） */
function startDemoLogs() {
  const events = [
    ['演示：设备 N32G457-0231 心跳正常', 'ok'],
    ['演示：Windows 客户端检查更新：已是最新版本', ''],
    ['演示：固件分发节点同步完成', 'ok'],
    ['演示：设备 N32G457-0188 固件升级成功', 'ok'],
    ['演示：巡检任务下发至 116 台在线设备（模拟）', 'info'],
    ['演示：版本清单读取完成', 'ok'],
  ];
  let i = 0;
  const push = () => {
    const [text, cls] = events[i % events.length];
    addLog(text, cls);
    i++;
  };
  for (let k = 0; k < 5; k++) push();
  setInterval(push, 3500);
}

// 页面加载完成后统一初始化各模块
window.addEventListener('DOMContentLoaded', () => {
  startClock();
  buildRadarNodes();
  drawTrend();
  loadWindowsVersion();
  loadFirmwareVersion();
  loadFileList();          // 首次加载下发文件清单
  startDemoLogs();
  // 每 60 秒重拉清单；失败时 loadFileList 内部保留上次结果，不清空表格
  setInterval(loadFileList, 60000);
});
