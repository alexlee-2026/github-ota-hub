/*
  模块总览：大屏交互脚本——时钟、雷达节点、趋势图、版本数据加载与日志。

  为什么这样设计：
    1. 版本数据一律从 versions/*.json 读取，而不是写死在页面里。
       这样"GitHub 网页的更新"只需改 JSON 提交，页面刷新即生效，与服务端的升级检查同源。
    2. fetch 使用相对路径并附加时间戳查询参数，绕开 GitHub Pages 的 CDN 缓存，
       保证改完 JSON 后能看到最新值（CDN 通常有数分钟缓存）。
    3. 所有 DOM 文本为中文；日志时间戳用于演示"实时升级"氛围。

  副作用：页面加载后启动两个定时器（时钟、日志），并发出两次只读网络请求。
*/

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
 * 在雷达内生成随机分布的终端节点。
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
 * 用 Canvas 2D 绘制升级成功率趋势折线图。
 * 数据为模拟序列，仅用于演示；坐标轴与网格线让图表更专业。
 */
function drawTrend() {
  const canvas = document.getElementById('trendChart');
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const data = [96.2, 97.0, 96.8, 97.5, 98.1, 97.9, 98.6, 98.3, 99.0, 98.6];
  ctx.clearRect(0, 0, w, h);

  // 画横向网格线与刻度（用低透明度青色，不喧宾夺主）
  ctx.strokeStyle = 'rgba(64,158,255,0.18)';
  ctx.lineWidth = 1;
  ctx.fillStyle = 'rgba(138,168,200,0.9)';
  ctx.font = '10px sans-serif';
  for (let i = 0; i <= 4; i++) {
    const y = 20 + i * (h - 40) / 4;
    ctx.beginPath(); ctx.moveTo(34, y); ctx.lineTo(w - 8, y); ctx.stroke();
    ctx.fillText((100 - i).toFixed(0) + '%', 4, y + 3);
  }

  // 数据点映射到画布坐标：数值域 95~100 映射到画布底部~顶部
  const px = (i) => 34 + i * (w - 42) / (data.length - 1);
  const py = (v) => 20 + (100 - v) / 5 * (h - 40);

  // 填充折线下方区域，营造面积图效果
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

  // 绘制折线与节点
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
 * 说明：附加 ?t= 时间戳绕过缓存；失败时保留"读取中"文案并在日志提示。
 */
function fetchVersion(url, onOk) {
  fetch(url + '?t=' + Date.now())
    .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(onOk)
    .catch((e) => addLog('读取版本数据失败：' + e.message, 'info'));
}

/** 加载 Windows 上位机版本信息 */
function loadWindowsVersion() {
  fetchVersion('versions/windows.json', (data) => {
    document.getElementById('winVersion').textContent = 'v' + data.version;
    document.getElementById('winDate').textContent = '发布日期 ' + data.releaseDate;
    document.getElementById('midWinVer').textContent = data.version;
    fillChangelog(data.changelog || []);
  });
}

/** 加载固件版本信息 */
function loadFirmwareVersion() {
  fetchVersion('versions/firmware.json', (data) => {
    document.getElementById('fwVersion').textContent = 'v' + data.version;
    document.getElementById('fwDate').textContent = '发布日期 ' + data.releaseDate;
    document.getElementById('midFwVer').textContent = 'v' + data.version;
  });
}

/** 填充更新说明列表（合并两处数据，避免列表容器空着） */
function fillChangelog(items) {
  const ul = document.getElementById('changelog');
  if (!items.length) return;
  ul.innerHTML = '';
  items.slice(0, 6).forEach((text) => {
    const li = document.createElement('li');
    li.textContent = text;
    ul.appendChild(li);
  });
}

/** 写入一条日志，保留最近 60 条防止无限增长 */
function addLog(text, cls) {
  const box = document.getElementById('logBox');
  const line = document.createElement('div');
  const time = formatNow().split(' ')[1];
  line.innerHTML = `<span class="t">[${time}]</span> <span class="${cls || ''}">${text}</span>`;
  box.insertBefore(line, box.firstChild);
  while (box.childNodes.length > 60) box.removeChild(box.lastChild);
}

/** 启动演示日志：模拟设备巡检与升级事件 */
function startDemoLogs() {
  const events = [
    ['设备 N32G457-0231 心跳正常', 'ok'],
    ['Windows 客户端检查更新：已是最新版本', ''],
    ['固件分发节点同步完成', 'ok'],
    ['设备 N32G457-0188 固件升级成功', 'ok'],
    ['巡检任务已下发至 116 台在线设备', 'info'],
    ['版本清单校验通过', 'ok'],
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
  startDemoLogs();
});
