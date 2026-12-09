(() => {
  const list = document.getElementById('admin-tag-orders-list');
  const feedback = document.getElementById('admin-orders-feedback');
  const statusLabels = { pending: 'Payment pending', failed: 'Payment failed', paid: 'Paid', preparing: 'Preparing', dispatched: 'Dispatched', delivered: 'Delivered', cancelled: 'Cancelled', refunded: 'Refunded' };
  const money = value => new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' }).format(Number(value) || 0);
  const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

  function render(order) {
    const card = make('article', 'gesso-admin-order-card');
    const head = make('div', 'gesso-admin-order-head');
    const details = make('div');
    details.append(make('span', 'section-kicker', `${order.id} · ${new Date(order.createdAt).toLocaleString('en-ZA')}`));
    details.append(make('h2', '', order.workTitle));
    details.append(make('p', '', `${order.quantity} label${order.quantity === 1 ? '' : 's'} · ${money(order.totalZar)} · ${statusLabels[order.status] || order.status}`));
    head.append(details, make('span', `gesso-order-status is-${order.status}`, statusLabels[order.status] || order.status));
    card.append(head);
    const body = make('div', 'gesso-admin-order-details');
    body.append(make('p', '', `${order.artistName || 'Artist'} · ${order.artistEmail || ''}`));
    body.append(make('p', '', `${order.recipientName} · ${order.phone}`));
    body.append(make('p', '', [order.addressLine1, order.addressLine2, order.suburb, order.city, order.province, order.postalCode].filter(Boolean).join(', ')));
    if (order.deliveryNotes) body.append(make('p', '', `Delivery note: ${order.deliveryNotes}`));
    body.append(make('p', '', `Payment reference: ${order.paymentReference}`));
    card.append(body);

    const transitions = { paid: 'preparing', preparing: 'dispatched', dispatched: 'delivered' };
    const next = transitions[order.status];
    if (next) {
      const form = make('form', 'gesso-admin-fulfilment-form');
      const inputs = make('div', 'gesso-admin-fulfilment-inputs');
      const tracking = document.createElement('input'); tracking.placeholder = 'Tracking number (optional)'; tracking.maxLength = 120; tracking.value = order.trackingNumber || '';
      const note = document.createElement('input'); note.placeholder = 'Courier / delivery note (optional)'; note.maxLength = 160; note.value = order.courierNote || '';
      inputs.append(tracking, note);
      const button = make('button', 'button button-dark', `Mark ${next}`); button.type = 'submit';
      form.append(inputs, button);
      form.addEventListener('submit', async event => {
        event.preventDefault(); button.disabled = true;
        try {
          const response = await fetch(`/api/admin/tag-orders/${encodeURIComponent(order.id)}`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, credentials: 'same-origin',
            body: JSON.stringify({ status: next, trackingNumber: tracking.value.trim(), courierNote: note.value.trim() })
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(data.error || 'The order could not be updated.');
          feedback.textContent = `Order ${order.id} updated to ${statusLabels[next]}.`;
          await load();
        } catch (error) { feedback.textContent = error.message; button.disabled = false; }
      });
      card.append(form);
    }
    if (order.trackingNumber) card.append(make('p', 'gesso-admin-tracking', `Tracking: ${order.trackingNumber}`));
    return card;
  }

  async function load() {
    try {
      const response = await fetch('/api/admin/tag-orders', { headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' });
      const data = await response.json().catch(() => []);
      if (!response.ok) throw new Error(data.error || 'Orders could not be loaded.');
      list.replaceChildren();
      if (!data.length) { list.append(make('div', 'gesso-empty-card', 'No printed label orders yet.')); return; }
      data.forEach(order => list.append(render(order)));
    } catch (error) { feedback.textContent = error.message; list.replaceChildren(make('div', 'gesso-empty-card', 'Could not load label orders.')); }
  }
  document.getElementById('admin-logout-btn').addEventListener('click', async () => {
    try { await fetch('/api/admin-logout', { method: 'POST', credentials: 'same-origin' }); } finally { window.location.href = '/admin-login.html'; }
  });
  load();
})();
