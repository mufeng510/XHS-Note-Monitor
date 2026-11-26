const api = window.api;
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

document.querySelectorAll('nav button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('nav button').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('main section').forEach((s) => s.classList.remove('active'));
    btn.classList.add('active');
    $(btn.dataset.tab).classList.add('active');
    refreshAll();
  });
});

function renderStats(d) {
  const items = [
    ['账号总数', d.totalAccounts], ['正常账号', d.activeAccounts], ['异常账号', d.errorAccounts],
    ['监控笔记', d.monitoringNotes], ['今日新增达标', d.todayReached], ['累计达标', d.totalReached],
    ['今日通知', d.todayNotifications], ['最近采集', d.lastCollectAt || '—']
  ];
  $('stats').innerHTML = items.map(([label, value]) => `<div class="stat"><span>${label}</span><b>${esc(value)}</b></div>`).join('');
}

async function refreshNotes() {
  const rows = await api.reachedNotes();
  $('notes-table').querySelector('tbody').innerHTML = rows.map((n) => `
    <tr>
      <td>${n.cover_url ? `<img src="${esc(n.cover_url)}" width="48">` : ''}</td>
      <td>${n.note_url ? `<a href="#" data-url="${esc(n.note_url)}">${esc(n.title)}</a>` : esc(n.title)}</td>
      <td>${esc(n.account_nickname)}</td><td>${esc(n.published_at)}</td>
      <td>${esc(n.latest_views)}</td><td>${esc(n.latest_likes)}</td>
      <td>${esc(n.reach_reason)}</td><td>${esc(n.first_reached_at)}</td>
    </tr>`).join('');
  $('notes-table').querySelectorAll('a[data-url]').forEach((a) => {
    a.addEventListener('click', (e) => { e.preventDefault(); api.openNote(a.dataset.url); });
  });
}

async function refreshWindowNotes() {
  const days = Math.max(1, Number($('window-days').value) || 10);
  const rows = await api.notesInWindow(days);
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (days - 1));
  const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  $('window-range').textContent = `${fmt(start)} 至 ${fmt(now)}，共 ${rows.length} 篇`;
  $('window-notes-table').querySelector('tbody').innerHTML = rows.map((n) => `
    <tr>
      <td>${esc(n.published_at)}</td>
      <td>${n.note_url ? `<a href="#" data-url="${esc(n.note_url)}">${esc(n.title)}</a>` : esc(n.title)}</td>
      <td>${esc(n.nickname)}</td><td>${esc(n.latest_views)}</td><td>${esc(n.latest_likes)}</td>
      <td>${esc(n.current_status)}</td>
    </tr>`).join('') || '<tr><td colspan="6" class="muted">该时间范围内没有笔记</td></tr>';
  $('window-notes-table').querySelectorAll('a[data-url]').forEach((a) => {
    a.addEventListener('click', (e) => { e.preventDefault(); api.openNote(a.dataset.url); });
  });
}

async function refreshAccounts() {
  const rows = await api.listAccounts();
  $('accounts-table').querySelector('tbody').innerHTML = rows.map((a) => `
    <tr><td>${a.id}</td><td>${esc(a.nickname)}</td><td>${esc(a.login_status)}</td><td>${esc(a.monitor_status)}</td>
    <td><button class="secondary" data-open="${a.id}">打开浏览器</button>
        <button class="secondary" data-pause="${a.id}">暂停</button>
        <button class="secondary" data-resume="${a.id}">恢复</button></td></tr>`).join('');
  $('accounts-table').querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => api.openBrowser(Number(b.dataset.open))));
  $('accounts-table').querySelectorAll('[data-pause]').forEach((b) => b.addEventListener('click', async () => {
    await api.setAccountStatus(Number(b.dataset.pause), 'paused'); refreshAccounts();
  }));
  $('accounts-table').querySelectorAll('[data-resume]').forEach((b) => b.addEventListener('click', async () => {
    await api.setAccountStatus(Number(b.dataset.resume), 'active'); refreshAccounts();
  }));
}

async function refreshSettings() {
  const s = await api.getSettings();
  for (const key of ['threshold_views', 'threshold_likes', 'monitor_days', 'monitor_start_time', 'monitor_end_time', 'webhook_url']) {
    if ($(key)) $(key).value = s[key] ?? '';
  }
  $('webhook_format').value = s.webhook_format || 'generic_json';
  $('webhook_enabled').checked = s.webhook_enabled === '1';
  $('autostart').checked = s.autostart === '1';
}

async function refreshLogs() {
  const rows = await api.recentLogs();
  $('log-view').textContent = rows.map((l) => `${l.ts} [${l.level}] ${l.module} ${l.event}: ${l.message}`).join('\n') || '暂无日志';
}

async function refreshAll() {
  try {
    renderStats(await api.dashboard());
    await refreshNotes();
    await refreshWindowNotes();
    await refreshAccounts();
    await refreshSettings();
    await refreshLogs();
  } catch (e) {
    console.error(e);
  }
}

$('add-account').addEventListener('click', async () => {
  const name = $('new-nickname').value.trim() || '未命名账号';
  await api.addAccount(name);
  $('new-nickname').value = '';
  refreshAccounts();
});
$('check-all').addEventListener('click', () => api.manualCheckAll());
$('refresh-notes').addEventListener('click', refreshNotes);
$('refresh-window-notes').addEventListener('click', refreshWindowNotes);
$('refresh-logs').addEventListener('click', refreshLogs);
$('save-basic').addEventListener('click', async () => {
  for (const key of ['threshold_views', 'threshold_likes', 'monitor_days', 'monitor_start_time', 'monitor_end_time']) {
    await api.setSetting(key, $(key).value);
  }
  refreshAll();
});
$('save-webhook').addEventListener('click', async () => {
  for (const key of ['webhook_url', 'webhook_format']) await api.setSetting(key, $(key).value);
  await api.setSetting('webhook_enabled', $('webhook_enabled').checked ? '1' : '0');
  refreshAll();
});
$('save-autostart').addEventListener('click', async () => {
  await api.setSetting('autostart', $('autostart').checked ? '1' : '0');
});
$('test-webhook').addEventListener('click', async () => {
  const results = await api.testWebhook();
  $('webhook-result').textContent = results.length ? JSON.stringify(results[0]) : '通知未启用或未配置 URL';
});

refreshAll();
