(() => {
  const reportsList = document.getElementById('admin-reports-list');
  const supportList = document.getElementById('admin-support-list');
  const feedback = document.getElementById('admin-support-feedback');
  const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

  async function update(endpoint, status, button) {
    button.disabled = true;
    try {
      const response = await fetch(endpoint, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ status }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'The status could not be updated.');
      feedback.textContent = 'Updated.';
      await load();
    } catch (error) { feedback.textContent = error.message; button.disabled = false; }
  }

  function addStatusControls(card, endpoint, statuses, current) {
    const row = make('div', 'gesso-admin-inbox-actions');
    const select = document.createElement('select');
    statuses.forEach(status => { const option = document.createElement('option'); option.value = status; option.textContent = status.replace('_', ' '); option.selected = status === current; select.append(option); });
    const button = make('button', 'button button-dark', 'Save status'); button.type = 'button';
    button.addEventListener('click', () => update(endpoint, select.value, button));
    row.append(select, button); card.append(row);
  }

  function renderReport(item) {
    const card = make('article', 'gesso-admin-inbox-card');
    card.append(make('span', 'section-kicker', `REPORT #${item.id} · ${new Date(item.created_at).toLocaleString('en-ZA')}`));
    card.append(make('h3', '', item.work_title || `Artwork ${item.work_id}`));
    card.append(make('p', '', `Reason: ${item.reason}`));
    if (item.details) card.append(make('p', '', item.details));
    if (item.reporter_email) card.append(make('p', '', `Reporter: ${item.reporter_email}`));
    card.append(make('p', 'gesso-admin-muted', `Artwork ID: ${item.work_id}`));
    addStatusControls(card, `/api/admin/reports/${item.id}`, ['open', 'reviewing', 'resolved', 'dismissed'], item.status);
    return card;
  }

  function renderSupport(item) {
    const card = make('article', 'gesso-admin-inbox-card');
    card.append(make('span', 'section-kicker', `SUPPORT ${item.id} · ${new Date(item.created_at).toLocaleString('en-ZA')}`));
    card.append(make('h3', '', item.topic));
    card.append(make('p', '', item.message));
    card.append(make('p', 'gesso-admin-muted', `From: ${item.email}${item.reference ? ` · Reference: ${item.reference}` : ''}`));
    addStatusControls(card, `/api/admin/support/${item.id}`, ['open', 'in_progress', 'resolved'], item.status);
    return card;
  }

  async function load() {
    try {
      const [reportsResponse, supportResponse] = await Promise.all([
        fetch('/api/admin/reports', { credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' }),
        fetch('/api/admin/support', { credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' })
      ]);
      const [reports, messages] = await Promise.all([reportsResponse.json(), supportResponse.json()]);
      if (!reportsResponse.ok) throw new Error(reports.error || 'Reports could not be loaded.');
      if (!supportResponse.ok) throw new Error(messages.error || 'Support messages could not be loaded.');
      reportsList.replaceChildren(); supportList.replaceChildren();
      if (!reports.length) reportsList.append(make('div', 'gesso-empty-card', 'No artwork reports.'));
      else reports.forEach(item => reportsList.append(renderReport(item)));
      if (!messages.length) supportList.append(make('div', 'gesso-empty-card', 'No support messages.'));
      else messages.forEach(item => supportList.append(renderSupport(item)));
    } catch (error) { feedback.textContent = error.message; }
  }
  document.getElementById('admin-logout-btn').addEventListener('click', async () => {
    try { await fetch('/api/admin-logout', { method: 'POST', credentials: 'same-origin' }); } finally { window.location.href = '/admin-login.html'; }
  });
  load();
})();
