// 注意：preload 的 contextBridge 会把 window.api 暴露为不可配置的全局属性。
// 顶层 `const api` 会与之冲突并抛出 SyntaxError，导致整个脚本不执行（界面完全无法点击）。
const ipcBridge = window.api || {};
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// 接口可能由不同版本的 preload 提供；缺失时降级为空结果而不是中断整页渲染。
const unavailableApis = new Set();
async function safeCall(name, args = [], fallback = null) {
  if (typeof ipcBridge[name] !== 'function') {
    if (!unavailableApis.has(name)) {
      console.warn(`api.${name} is not available`);
      unavailableApis.add(name);
    }
    return fallback;
  }
  try {
    return await ipcBridge[name](...args);
  } catch (err) {
    console.error(`api.${name} failed`, err);
    return fallback;
  }
}
const asArray = (v) => (Array.isArray(v) ? v : []);

let notesCache = [];
let managerCache = [];
let notificationsCache = [];
let confirmAction = null;
let remarkTargetId = null;
let updateInfo = null;

const TAB_REFRESH = {
  dashboard: refreshStatsSummary,
  notes: refreshNotes,
  'note-manager': refreshNoteManager,
  'stats-page': refreshStatsPage,
  'window-notes': refreshWindowNotes,
  accounts: refreshAccounts,
  notifications: refreshNotifications,
  settings: refreshSettings,
  logs: refreshLogs
};

document.querySelectorAll('nav button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('nav button').forEach((b) => {
      b.classList.remove('active');
      b.removeAttribute('aria-current');
    });
    document.querySelectorAll('main section').forEach((s) => s.classList.remove('active'));
    btn.classList.add('active');
    btn.setAttribute('aria-current', 'page');
    $(btn.dataset.tab).classList.add('active');
    const refresh = TAB_REFRESH[btn.dataset.tab];
    if (refresh) refresh();
  });
});

// ---------- 仪表盘 ----------

function renderStats(d) {
  const items = [
    ['账号总数', d.totalAccounts], ['正常账号', d.activeAccounts], ['异常账号', d.errorAccounts],
    ['监控笔记', d.monitoringNotes], ['今日新增达标', d.todayReached], ['累计达标', d.totalReached],
    ['今日通知', d.todayNotifications], ['最近采集', d.lastCollectAt || '—']
  ];
  $('stats').innerHTML = items.map(([label, value]) => `<div class="stat"><span>${label}</span><b>${esc(value)}</b></div>`).join('');
}

async function refreshStatsSummary() {
  renderStats((await safeCall('dashboard', [], {})) || {});
}

// ---------- 通用表格 / 筛选 ----------

const TABLE_LABELS = {
  id: 'ID', nickname: '账号', account_nickname: '账号', account: '账号', account_id: '账号 ID',
  title: '标题', platform_note_id: '笔记 ID', reached_count: '达标笔记数', count: '数量',
  notes: '笔记数', total: '总数', latest_views: '浏览量', views: '浏览量', latest_likes: '点赞数',
  likes: '点赞数', day: '日期', date: '日期', new_reached: '新增达标', reached: '已达标',
  total_notes: '笔记总数', first_reached_at: '首次达标', type: '类型', status: '状态'
};

function renderGenericTable(el, rows, preferredKeys = []) {
  const list = asArray(rows).filter((r) => r && typeof r === 'object');
  if (!list.length) {
    el.innerHTML = '<p class="muted">暂无数据</p>';
    return;
  }
  const keys = [];
  for (const key of preferredKeys) {
    if (list.some((r) => r[key] !== undefined)) keys.push(key);
  }
  for (const row of list) {
    for (const key of Object.keys(row)) if (!keys.includes(key)) keys.push(key);
  }
  const head = keys.map((k) => `<th>${esc(TABLE_LABELS[k] || k)}</th>`).join('');
  const body = list.map((r) => `<tr>${keys.map((k) => {
    const value = Array.isArray(r[k]) ? r[k].join(', ') : r[k];
    return `<td>${esc(value ?? '—')}</td>`;
  }).join('')}</tr>`).join('');
  el.innerHTML = `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

async function fillAccountSelect(select, rows, fields) {
  const accounts = asArray(await safeCall('listAccounts', [], []));
  const names = new Set();
  accounts.forEach((a) => { if (a && a.nickname) names.add(String(a.nickname)); });
  rows.forEach((r) => {
    for (const field of fields) {
      const value = r && r[field];
      if (value !== undefined && value !== null && value !== '') {
        names.add(String(value));
        break;
      }
    }
  });
  const current = select.value;
  select.innerHTML = '<option value="">全部账号</option>' +
    [...names].sort((a, b) => a.localeCompare(b, 'zh-CN')).map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  if (current && [...select.options].some((o) => o.value === current)) select.value = current;
}

// ---------- 达标笔记（筛选 / 排序 / 搜索） ----------

const NOTE_SORTS = {
  first_desc: (a, b) => String(b.first_reached_at || '').localeCompare(String(a.first_reached_at || '')),
  first_asc: (a, b) => String(a.first_reached_at || '').localeCompare(String(b.first_reached_at || '')),
  views_desc: (a, b) => (Number(b.latest_views) || 0) - (Number(a.latest_views) || 0),
  views_asc: (a, b) => (Number(a.latest_views) || 0) - (Number(b.latest_views) || 0),
  likes_desc: (a, b) => (Number(b.latest_likes) || 0) - (Number(a.latest_likes) || 0),
  likes_asc: (a, b) => (Number(a.latest_likes) || 0) - (Number(b.latest_likes) || 0)
};

async function refreshNotes() {
  notesCache = asArray(await safeCall('reachedNotes', [], []));
  await fillAccountSelect($('notes-account-filter'), notesCache, ['account_nickname', 'nickname']);
  renderNotesTable();
}

function renderNotesTable() {
  const account = $('notes-account-filter').value;
  const from = $('notes-date-from').value;
  const to = $('notes-date-to').value;
  const query = $('notes-search').value.trim().toLowerCase();
  let rows = notesCache.filter((n) => {
    const owner = String(n.account_nickname ?? n.nickname ?? '');
    if (account && owner !== account) return false;
    const day = String(n.first_reached_at || '').slice(0, 10);
    if (from && (!day || day < from)) return false;
    if (to && (!day || day > to)) return false;
    if (query && !String(n.title || '').toLowerCase().includes(query)) return false;
    return true;
  });
  const compare = NOTE_SORTS[$('notes-sort').value];
  if (compare) rows = rows.slice().sort(compare);
  $('notes-count').textContent = `共 ${rows.length} 篇`;
  $('notes-table').querySelector('tbody').innerHTML = rows.map((n) => `
    <tr>
      <td>${n.cover_url ? `<img src="${esc(n.cover_url)}" width="48" alt="">` : ''}</td>
      <td><a href="#" data-action="detail" data-pk="${esc(n.id)}">${esc(n.title ?? '（无标题）')}</a></td>
      <td>${esc(n.account_nickname ?? n.nickname)}</td><td>${esc(n.published_at)}</td>
      <td>${esc(n.latest_views)}</td><td>${esc(n.latest_likes)}</td>
      <td>${esc(n.reach_reason)}</td><td>${esc(n.first_reached_at)}</td>
      <td>${esc(n.current_status || 'reached')}</td>
      <td>${n.note_url ? `<a href="#" data-action="open-note" data-url="${esc(n.note_url)}">打开原文</a>` : '—'}</td>
    </tr>`).join('') || '<tr><td colspan="10" class="muted">没有符合条件的达标笔记</td></tr>';
}

// ---------- 按天数查看笔记 ----------

async function refreshWindowNotes() {
  const days = Math.max(1, Number($('window-days').value) || 10);
  const rows = asArray(await safeCall('notesInWindow', [days], []));
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
  const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  $('window-range').textContent = `${fmt(start)} 至 ${fmt(now)}，共 ${rows.length} 篇`;
  $('window-notes-table').querySelector('tbody').innerHTML = rows.map((n) => `
    <tr>
      <td>${esc(n.published_at)}</td>
      <td><a href="#" data-action="detail" data-pk="${esc(n.id)}">${esc(n.title ?? '（无标题）')}</a></td>
      <td>${esc(n.nickname ?? n.account_nickname)}</td><td>${esc(n.latest_views)}</td><td>${esc(n.latest_likes)}</td>
      <td>${esc(n.current_status)}</td>
      <td>${n.note_url ? `<a href="#" data-action="open-note" data-url="${esc(n.note_url)}">打开原文</a>` : '—'}</td>
    </tr>`).join('') || '<tr><td colspan="7" class="muted">该时间范围内没有笔记</td></tr>';
}

// ---------- 笔记管理（全部笔记 + 状态筛选） ----------

function normalizeManagerNote(r) {
  return {
    id: r.id,
    title: r.title,
    account: r.account ?? r.account_nickname ?? r.nickname ?? '',
    published_at: r.published_at,
    latest_views: r.latest_views,
    latest_likes: r.latest_likes,
    status: r.current_status ?? r.status ?? (r.first_reached_at ? 'reached' : 'monitoring'),
    first_reached_at: r.first_reached_at,
    reach_reason: r.reach_reason,
    note_url: r.note_url
  };
}

async function refreshNoteManager() {
  const [windowRows, reachedRows] = await Promise.all([
    safeCall('notesInWindow', [3650], []),
    safeCall('reachedNotes', [], [])
  ]);
  const merged = new Map();
  asArray(windowRows).forEach((r) => { if (r && r.id != null) merged.set(r.id, normalizeManagerNote(r)); });
  asArray(reachedRows).forEach((r) => {
    if (!r || r.id == null) return;
    const previous = merged.get(r.id) || {};
    merged.set(r.id, normalizeManagerNote({ ...previous, ...r }));
  });
  managerCache = [...merged.values()];
  await fillAccountSelect($('manager-account'), managerCache, ['account']);
  renderManagerTable();
}

function renderManagerTable() {
  const status = $('manager-status').value;
  const account = $('manager-account').value;
  const wanted = status === 'not_reached' ? 'monitoring' : status;
  const rows = managerCache.filter((n) =>
    (status === 'all' || n.status === wanted) && (!account || n.account === account)
  );
  $('manager-count').textContent = `共 ${rows.length} 篇`;
  $('manager-table').querySelector('tbody').innerHTML = rows.map((n) => `
    <tr>
      <td><a href="#" data-action="detail" data-pk="${esc(n.id)}">${esc(n.title ?? '（无标题）')}</a></td>
      <td>${esc(n.account)}</td><td>${esc(n.published_at)}</td>
      <td>${esc(n.latest_views)}</td><td>${esc(n.latest_likes)}</td><td>${esc(n.status)}</td>
      <td>${esc(n.first_reached_at)}</td><td>${esc(n.reach_reason)}</td>
      <td>${n.note_url ? `<a href="#" data-action="open-note" data-url="${esc(n.note_url)}">打开原文</a>` : '—'}</td>
    </tr>`).join('') || '<tr><td colspan="9" class="muted">没有符合条件的笔记</td></tr>';
}

// ---------- 数据统计 ----------

async function refreshStatsPage() {
  const panels = [
    ['stats-account-reached', 'statsAccountReached', ['nickname', 'account_nickname', 'reached_count', 'count']],
    ['stats-views-ranking', 'statsViewsRanking', ['title', 'nickname', 'account_nickname', 'latest_views', 'views']],
    ['stats-likes-ranking', 'statsLikesRanking', ['title', 'nickname', 'account_nickname', 'latest_likes', 'likes']],
    ['stats-daily-new', 'statsDailyNew', ['day', 'date', 'new_reached', 'count']],
    ['stats-account-trend', 'statsAccountTrend', ['nickname', 'account_nickname', 'day', 'date', 'views', 'likes', 'total_notes']]
  ];
  await Promise.all(panels.map(async ([id, apiName, keys]) => {
    renderGenericTable($(id), asArray(await safeCall(apiName, [], [])), keys);
  }));
}

// ---------- 笔记详情（内联 SVG 曲线） ----------

function svgCurve(rows, field, color, label) {
  const data = rows.map((r) => ({ t: r && r.collected_at, v: Number(r && r[field]) }))
    .filter((d) => Number.isFinite(d.v));
  if (!data.length) return `<p class="muted">暂无${esc(label)}历史数据</p>`;
  const w = 620;
  const h = 150;
  const pad = 32;
  const min = Math.min(...data.map((d) => d.v));
  const max = Math.max(...data.map((d) => d.v));
  const span = max - min || 1;
  const xAt = (i) => pad + (i * (w - 2 * pad)) / Math.max(1, data.length - 1);
  const yAt = (v) => h - pad - ((v - min) / span) * (h - 2 * pad);
  const points = data.map((d, i) => `${xAt(i).toFixed(1)},${yAt(d.v).toFixed(1)}`).join(' ');
  const dots = data.map((d, i) =>
    `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(d.v).toFixed(1)}" r="2.5" fill="${color}"><title>${esc(d.t)}: ${esc(d.v)}</title></circle>`
  ).join('');
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="160" role="img" aria-label="${esc(label)}历史曲线">
    <line x1="${pad}" y1="${h - pad}" x2="${w - pad}" y2="${h - pad}" stroke="#e5e7eb"></line>
    <line x1="${pad}" y1="${pad}" x2="${pad}" y2="${h - pad}" stroke="#e5e7eb"></line>
    <polyline points="${points}" fill="none" stroke="${color}" stroke-width="2"></polyline>
    ${dots}
    <text x="2" y="${pad}" font-size="11" fill="#6b7280">${esc(max)}</text>
    <text x="2" y="${h - pad}" font-size="11" fill="#6b7280">${esc(min)}</text>
    <text x="${pad}" y="${h - 4}" font-size="11" fill="#6b7280">${esc(data[0].t || '')}</text>
    <text x="${w - pad}" y="${h - 4}" font-size="11" fill="#6b7280" text-anchor="end">${esc(data[data.length - 1].t || '')}</text>
  </svg>`;
}

function renderDetail(data, pk) {
  const note = data.note && typeof data.note === 'object' ? data.note : {};
  const snapshots = asArray(data.snapshots);
  const events = asArray(data.thresholdEvents);
  const notices = asArray(data.notifications);
  const event = events[0] || {};
  const base = [
    ['笔记 ID', note.platform_note_id ?? note.id ?? pk],
    ['标题', note.title],
    ['所属账号', note.account_nickname ?? note.nickname ?? note.account],
    ['发布时间', note.published_at],
    ['当前状态', note.current_status ?? note.status],
    ['最新浏览量', note.latest_views],
    ['最新点赞数', note.latest_likes],
    ['首次达标时间', event.first_reached_at ?? note.first_reached_at],
    ['达标原因', event.reach_reason ?? note.reach_reason],
    ['达标时浏览量', event.views_at_reach],
    ['达标时点赞数', event.likes_at_reach],
    ['首次采集时间', note.first_seen_at],
    ['最近采集时间', note.last_collected_at]
  ];
  const infoRows = base.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v ?? '—')}</td></tr>`).join('');
  const snapRows = snapshots.map((s) => `<tr>
    <td>${esc(s.collected_at)}</td><td>${esc(s.views)}</td><td>${esc(s.likes)}</td>
    <td>${esc(s.collect_status ?? s.source)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">暂无采集记录</td></tr>';
  const eventRows = events.map((e) => `<tr>
    <td>${esc(e.first_reached_at)}</td><td>${esc(e.reach_reason)}</td>
    <td>${esc(e.views_at_reach)}</td><td>${esc(e.likes_at_reach)}</td>
    <td>${esc(e.threshold_views)}</td><td>${esc(e.threshold_likes)}</td></tr>`).join('') ||
    '<tr><td colspan="6" class="muted">尚未达标</td></tr>';
  const noticeRows = notices.map((n) => `<tr>
    <td>${esc(n.id)}</td><td>${esc(n.type)}</td><td>${esc(n.status)}</td>
    <td>${esc(n.sent_at ?? n.created_at)}</td><td>${esc(n.attempt_count)}</td>
    <td>${esc(n.last_error)}</td>
    <td>${n.status === 'failed' ? `<button class="link" data-action="retry-notification" data-id="${esc(n.id)}">重试</button>` : '—'}</td>
  </tr>`).join('') || '<tr><td colspan="7" class="muted">暂无通知记录</td></tr>';

  return `
    <div class="table-wrap"><table><tbody>${infoRows}</tbody></table></div>
    <div class="row">${note.note_url
      ? `<a href="#" data-action="open-note" data-url="${esc(note.note_url)}">打开原始笔记</a>`
      : '<span class="muted">无原始链接</span>'}</div>
    <div class="chart-box"><h4>浏览量历史曲线</h4>${svgCurve(snapshots, 'views', '#ff2442', '浏览量')}</div>
    <div class="chart-box"><h4>点赞数历史曲线</h4>${svgCurve(snapshots, 'likes', '#2563eb', '点赞数')}</div>
    <h3>每次采集时间</h3>
    <div class="table-wrap"><table><thead><tr><th>采集时间</th><th>浏览量</th><th>点赞数</th><th>来源/状态</th></tr></thead><tbody>${snapRows}</tbody></table></div>
    <h3>达标记录</h3>
    <div class="table-wrap"><table><thead><tr><th>首次达标</th><th>原因</th><th>浏览量</th><th>点赞数</th><th>阈值(浏览)</th><th>阈值(点赞)</th></tr></thead><tbody>${eventRows}</tbody></table></div>
    <h3>通知记录</h3>
    <div class="table-wrap"><table><thead><tr><th>ID</th><th>类型</th><th>状态</th><th>发送/创建时间</th><th>尝试次数</th><th>最近错误</th><th>操作</th></tr></thead><tbody>${noticeRows}</tbody></table></div>
  `;
}

async function openDetail(pk) {
  if (pk === undefined || pk === null || pk === '') return;
  const data = await safeCall('notesDetail', [Number(pk)], null);
  $('detail-content').innerHTML = data && typeof data === 'object'
    ? renderDetail(data, pk)
    : '<p class="muted">当前版本暂不支持笔记详情（接口不可用）。</p>';
  $('detail-modal').hidden = false;
  $('detail-modal').querySelector('[data-action="close-detail"]').focus();
}

// ---------- 账号管理 ----------

const LOGIN_STATUS_LABELS = {
  unknown: '未知（未检测）',
  logged_in: '已登录',
  expired: '已失效',
  error: '检测失败'
};

function loginStatusLabel(value) {
  return LOGIN_STATUS_LABELS[value] || esc(value || '未知');
}

async function refreshAccounts() {
  const rows = asArray(await safeCall('listAccounts', [], []));
  $('accounts-table').querySelector('tbody').innerHTML = rows.map((a) => `
    <tr>
      <td>${esc(a.id)}</td><td>${esc(a.nickname)}</td><td>${esc(a.remark)}</td>
      <td>${loginStatusLabel(a.login_status)}</td><td>${esc(a.monitor_status)}</td>
      <td>${esc(a.last_success_at || '—')}</td><td>${esc(a.last_error_at || '—')}</td>
      <td>${esc(a.monitored_note_count ?? '—')}</td>
      <td>
        <button class="link" data-action="open-browser" data-id="${esc(a.id)}">打开浏览器</button>
        <button class="link" data-action="check-login" data-id="${esc(a.id)}">检查登录</button>
        <button class="link" data-action="manual-check" data-id="${esc(a.id)}">检查</button>
        <button class="link" data-action="edit-remark" data-id="${esc(a.id)}" data-remark="${esc(a.remark || '')}">备注</button>
        <button class="link" data-action="view-logs" data-id="${esc(a.id)}">日志</button>
        ${a.monitor_status === 'paused' || a.monitor_status === 'paused_error'
          ? `<button class="link" data-action="resume" data-id="${esc(a.id)}">恢复</button>`
          : `<button class="link" data-action="pause" data-id="${esc(a.id)}">暂停</button>`}
        <button class="link danger" data-action="delete-account" data-id="${esc(a.id)}" data-name="${esc(a.nickname)}">删除</button>
      </td>
    </tr>`).join('') || '<tr><td colspan="9" class="muted">暂无账号</td></tr>';
}

// ---------- 通知管理 ----------

async function refreshNotifications() {
  const status = $('notification-status').value;
  notificationsCache = asArray(await safeCall('listNotifications', status ? [status] : [], []));
  renderNotificationsTable();
}

function renderNotificationsTable() {
  $('notification-count').textContent = `共 ${notificationsCache.length} 条`;
  $('notifications-table').querySelector('tbody').innerHTML = notificationsCache.map((n) => {
    const noteIds = Array.isArray(n.note_ids_json) ? n.note_ids_json.join(', ') : n.note_ids_json;
    return `<tr>
      <td>${esc(n.id)}</td><td>${esc(n.type)}</td><td>${esc(n.status)}</td>
      <td>${esc(n.scheduled_at ?? n.created_at)}</td><td>${esc(n.attempt_count)}</td>
      <td>${esc(n.last_error)}</td><td>${esc(noteIds)}</td>
      <td>${n.status === 'failed'
        ? `<button class="link" data-action="retry-notification" data-id="${esc(n.id)}">重试</button>` : '—'}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="8" class="muted">暂无通知记录</td></tr>';
}

// ---------- 设置 / 日志 ----------

const SETTING_TEXT_KEYS = [
  'threshold_views', 'threshold_likes', 'monitor_days', 'monitor_start_time', 'monitor_end_time',
  'webhook_url', 'webhook_timeout_ms', 'webhook_max_attempts'
];

async function refreshSettings() {
  const s = (await safeCall('getSettings', [], {})) || {};
  for (const key of SETTING_TEXT_KEYS) {
    if ($(key)) $(key).value = s[key] ?? '';
  }
  $('webhook_format').value = s.webhook_format || 'generic_json';
  $('webhook_enabled').checked = s.webhook_enabled === '1';
  $('autostart').checked = s.autostart === '1';
  $('log_level').value = s.log_level || 'info';
}

async function refreshLogs() {
  const rows = asArray(await safeCall('recentLogs', [], []));
  $('log-view').textContent = rows.map((l) => `${l.ts} [${l.level}] ${l.module} ${l.event}: ${l.message}`).join('\n') || '暂无日志';
}

async function refreshAll() {
  await Promise.allSettled([
    refreshStatsSummary(), refreshNotes(), refreshWindowNotes(), refreshAccounts(),
    refreshNoteManager(), refreshStatsPage(), refreshNotifications(), refreshSettings(), refreshLogs(),
    refreshVersion()
  ]);
}

// 筛选控件变化即时生效（按钮也可显式刷新）。
['notes-account-filter', 'notes-date-from', 'notes-date-to', 'notes-sort'].forEach((id) => {
  $(id).addEventListener('change', renderNotesTable);
});
$('notes-search').addEventListener('input', renderNotesTable);
['manager-status', 'manager-account'].forEach((id) => {
  $(id).addEventListener('change', renderManagerTable);
});
$('notification-status').addEventListener('change', refreshNotifications);

// ---------- 弹窗 ----------

function askConfirm(title, message, onOk) {
  confirmAction = onOk;
  $('confirm-title').textContent = title;
  $('confirm-message').textContent = message;
  $('confirm-modal').hidden = false;
  $('confirm-modal').querySelector('[data-action="confirm-ok"]').focus();
}

function closeConfirm() {
  $('confirm-modal').hidden = true;
  confirmAction = null;
}

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  for (const id of ['detail-modal', 'logs-modal', 'remark-modal', 'confirm-modal']) {
    const modal = $(id);
    if (modal && !modal.hidden) {
      modal.hidden = true;
      if (id === 'confirm-modal') confirmAction = null;
      break;
    }
  }
});

// ---------- 自动更新 ----------

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function showUpdateBanner(info) {
  updateInfo = info;
  $('update-banner-text').textContent = `发现新版本 v${info.version}（当前 v${info.currentVersion}），安装包 ${formatBytes(info.size)}。`;
  $('update-banner').hidden = false;
  const button = $('update-banner').querySelector('[data-action="update-install"]');
  button.disabled = false;
  button.textContent = '立即更新';
}

function hideUpdateBanner() {
  $('update-banner').hidden = true;
}

function handleUpdateStatus(result) {
  if (!result || typeof result !== 'object') return;
  if (result.status === 'available' && result.info) {
    showUpdateBanner(result.info);
  } else if (result.status === 'error') {
    const el = $('update-result');
    if (el) el.textContent = `检查更新失败：${result.message || '未知错误'}`;
  } else if (result.status === 'up-to-date') {
    const el = $('update-result');
    if (el) el.textContent = '已是最新版本';
  }
}

if (typeof ipcBridge.onUpdateStatus === 'function') {
  ipcBridge.onUpdateStatus(handleUpdateStatus);
}
if (typeof ipcBridge.onUpdateProgress === 'function') {
  ipcBridge.onUpdateProgress((progress) => {
    if (!progress || !updateInfo) return;
    const text = progress.total > 0
      ? `正在下载 v${updateInfo.version}：${progress.percent}%（${formatBytes(progress.downloaded)} / ${formatBytes(progress.total)}）`
      : `正在下载 v${updateInfo.version}：${formatBytes(progress.downloaded)}`;
    $('update-banner-text').textContent = text;
  });
}

async function refreshVersion() {
  const version = await safeCall('getAppVersion', [], '');
  if (version) $('current-version').textContent = `当前版本：v${version}`;
}

// ---------- 统一事件委托 ----------

document.addEventListener('click', async (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const el = target && target.closest('[data-action]');
  if (!el) return;
  if (el.tagName === 'A') event.preventDefault();
  const action = el.dataset.action;
  const id = Number(el.dataset.id || el.dataset.pk);
  try {
    switch (action) {
      case 'detail':
        await openDetail(el.dataset.pk);
        break;
      case 'open-note':
        await safeCall('openNote', [el.dataset.url]);
        break;
      case 'refresh-notes':
        await refreshNotes();
        break;
      case 'refresh-window-notes':
        await refreshWindowNotes();
        break;
      case 'refresh-note-manager':
        await refreshNoteManager();
        break;
      case 'refresh-stats':
        await refreshStatsPage();
        break;
      case 'refresh-notifications':
        await refreshNotifications();
        break;
      case 'refresh-accounts':
        await refreshAccounts();
        break;
      case 'refresh-logs':
        await refreshLogs();
        break;
      case 'apply-notes-filter':
        renderNotesTable();
        break;
      case 'reset-notes-filter':
        $('notes-account-filter').value = '';
        $('notes-date-from').value = '';
        $('notes-date-to').value = '';
        $('notes-search').value = '';
        $('notes-sort').value = 'first_desc';
        renderNotesTable();
        break;
      case 'add-account': {
        const name = $('new-nickname').value.trim() || '未命名账号';
        await safeCall('addAccount', [name]);
        $('new-nickname').value = '';
        await refreshAccounts();
        break;
      }
      case 'check-all':
        await safeCall('manualCheckAll', []);
        break;
      case 'manual-check': {
        if (typeof ipcBridge.manualCheckAccount !== 'function') {
          $('account-action-result').textContent = '当前版本暂不支持检查指定账号（缺少 manualCheckAccount 接口）。';
          break;
        }
        await safeCall('manualCheckAccount', [id]);
        $('account-action-result').textContent = `已触发账号 ${id} 的手动检查。`;
        break;
      }
      case 'check-login': {
        if (typeof ipcBridge.checkLogin !== 'function') {
          $('account-action-result').textContent = '当前版本暂不支持登录状态检测（缺少 checkLogin 接口）。';
          break;
        }
        $('account-action-result').textContent = `正在检测账号 ${id} 的登录状态…`;
        const status = await safeCall('checkLogin', [id], null);
        await refreshAccounts();
        $('account-action-result').textContent = status
          ? `账号 ${id} 登录状态：${loginStatusLabel(status)}。`
          : `账号 ${id} 登录状态检测失败。`;
        break;
      }
      case 'pause':
      case 'resume':
        await safeCall('setAccountStatus', [id, action === 'pause' ? 'paused' : 'active']);
        await refreshAccounts();
        break;
      case 'open-browser':
        await safeCall('openBrowser', [id]);
        break;
      case 'edit-remark':
        remarkTargetId = id;
        $('remark-input').value = el.dataset.remark || '';
        $('remark-modal').hidden = false;
        $('remark-input').focus();
        break;
      case 'close-remark':
        $('remark-modal').hidden = true;
        remarkTargetId = null;
        break;
      case 'save-remark':
        await safeCall('updateAccountRemark', [remarkTargetId, $('remark-input').value]);
        $('remark-modal').hidden = true;
        remarkTargetId = null;
        await refreshAccounts();
        break;
      case 'view-logs': {
        const rows = asArray(await safeCall('accountLogs', [id], []));
        $('account-log-view').textContent = rows.map((l) =>
          `${l.ts} [${l.level}] ${l.module} ${l.event}: ${l.message}`).join('\n') || '暂无日志';
        $('logs-modal').hidden = false;
        $('logs-modal').querySelector('[data-action="close-logs"]').focus();
        break;
      }
      case 'close-logs':
        $('logs-modal').hidden = true;
        break;
      case 'delete-account':
        askConfirm('删除账号',
          `确定删除账号「${el.dataset.name}」吗？历史笔记与监控记录默认保留，此操作不可撤销。`,
          async () => {
            await safeCall('deleteAccount', [id]);
            await refreshAccounts();
          });
        break;
      case 'close-confirm':
        closeConfirm();
        break;
      case 'confirm-ok': {
        const callback = confirmAction;
        closeConfirm();
        if (callback) await callback();
        break;
      }
      case 'close-detail':
        $('detail-modal').hidden = true;
        break;
      case 'retry-notification':
        await safeCall('retryNotification', [id]);
        await refreshNotifications();
        break;
      case 'save-basic':
        for (const key of ['threshold_views', 'threshold_likes', 'monitor_days', 'monitor_start_time', 'monitor_end_time']) {
          await safeCall('setSetting', [key, String($(key).value)]);
        }
        await refreshSettings();
        break;
      case 'save-webhook':
        for (const key of ['webhook_url', 'webhook_format', 'webhook_timeout_ms', 'webhook_max_attempts']) {
          await safeCall('setSetting', [key, String($(key).value)]);
        }
        await safeCall('setSetting', ['webhook_enabled', $('webhook_enabled').checked ? '1' : '0']);
        await refreshSettings();
        break;
      case 'save-log':
        await safeCall('setSetting', ['log_level', $('log_level').value]);
        $('log-result').textContent = `已保存日志级别：${$('log_level').value}`;
        break;
      case 'save-autostart':
        await safeCall('setSetting', ['autostart', $('autostart').checked ? '1' : '0']);
        break;
      case 'check-update': {
        const result = await safeCall('checkUpdate', [], null);
        handleUpdateStatus(result);
        break;
      }
      case 'update-install': {
        const button = $('update-banner').querySelector('[data-action="update-install"]');
        button.disabled = true;
        button.textContent = '下载中…';
        const ok = await safeCall('installUpdate', [], false);
        if (!ok) {
          button.disabled = false;
          button.textContent = '立即更新';
          $('update-result').textContent = '安装更新失败，请稍后重试或手动下载。';
        }
        break;
      }
      case 'update-dismiss':
        hideUpdateBanner();
        break;
      case 'update-details':
        if (updateInfo) await safeCall('openNote', [updateInfo.releaseUrl]);
        break;
      case 'test-webhook': {
        const results = asArray(await safeCall('testWebhook', [], []));
        $('webhook-result').textContent = results.length ? JSON.stringify(results[0]) : '通知未启用或未配置 URL';
        break;
      }
      case 'backup-db': {
        const result = await safeCall('backupDb', [], null);
        $('db-result').textContent = result && result.ok
          ? `备份成功：${result.path || ''}`
          : `备份失败：${(result && result.error) || '未知错误'}`;
        break;
      }
      case 'restore-db': {
        const filePath = $('restore-path').value.trim();
        if (!filePath) {
          $('db-result').textContent = '请先填写备份文件路径。';
          break;
        }
        askConfirm('恢复数据库', '恢复会覆盖当前数据库，且不可撤销。确定继续吗？', async () => {
          const result = await safeCall('restoreDb', [filePath], null);
          $('db-result').textContent = result && result.ok
            ? '数据库恢复成功，建议重启应用。'
            : `恢复失败：${(result && result.error) || '未知错误'}`;
          if (result && result.ok) await refreshAll();
        });
        break;
      }
      default:
        break;
    }
  } catch (err) {
    console.error(`action ${action} failed`, err);
  }
});

refreshAll();
