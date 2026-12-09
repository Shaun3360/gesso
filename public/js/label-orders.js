(() => {
  const list = document.getElementById('label-orders-list');
  const feedback = document.getElementById('label-orders-feedback');
  const statusNames = {
    pending: 'Waiting for payment', failed: 'Payment not completed', paid: 'Paid',
    preparing: 'Being prepared', dispatched: 'Dispatched', delivered: 'Delivered',
    cancelled: 'Cancelled', refunded: 'Refunded'
  };
  const money = value => new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR' }).format(Number(value) || 0);
  const formatDate = value => value ? new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium' }).format(new Date(value)) : '—';

  function make(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function renderOrder(order) {
    const card = make('article', 'gesso-order-card');
    const top = make('div', 'gesso-order-card-top');
    const identity = make('div', 'gesso-order-identity');
    identity.append(make('span', 'section-kicker', `ORDER ${order.id}`), make('h2', '', order.workTitle || 'Artwork label order'), make('p', '', `${order.quantity} label${order.quantity === 1 ? '' : 's'} · Placed ${formatDate(order.createdAt)}`));
    const badge = make('span', `gesso-order-status is-${order.status}`, statusNames[order.status] || order.status);
    top.append(identity, badge);
    card.append(top);

    const amount = make('div', 'gesso-order-amount-row');
    amount.append(make('span', '', 'Order total'), make('strong', '', money(order.totalZar)));
    card.append(amount);

    const details = make('div', 'gesso-order-details');
    details.append(make('div', '', `Deliver to: ${order.recipientName}`));
    details.append(make('div', '', [order.addressLine1, order.addressLine2, order.suburb, order.city, order.province, order.postalCode].filter(Boolean).join(', ')));
    details.append(make('div', '', `Phone: ${order.phone}`));
    if (order.deliveryNotes) details.append(make('div', '', `Delivery note: ${order.deliveryNotes}`));
    if (order.trackingNumber) details.append(make('div', 'gesso-order-tracking', `Tracking: ${order.trackingNumber}`));
    if (order.courierNote) details.append(make('div', '', order.courierNote));
    card.append(details);

    const progress = make('div', 'gesso-order-progress');
    const steps = ['paid', 'preparing', 'dispatched', 'delivered'];
    const current = steps.indexOf(order.status);
    steps.forEach((step, index) => {
      const node = make('div', `gesso-order-step${current >= index ? ' is-complete' : ''}`);
      node.append(make('span', 'gesso-order-step-dot'), make('small', '', statusNames[step]));
      progress.append(node);
    });
    if (['paid', 'preparing', 'dispatched', 'delivered'].includes(order.status)) card.append(progress);
    return card;
  }

  async function loadOrders() {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('payment') === 'success') feedback.textContent = 'Payment confirmed. Your order is in the Gesso queue.';
      if (params.get('payment') === 'processing') feedback.textContent = 'Your payment is still being confirmed. Refresh this page in a moment; please don’t pay again yet.';
      if (params.get('payment') === 'failed') feedback.textContent = 'That payment was not completed. Your order remains in your history.';
      const response = await fetch('/api/tag-orders', { headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' });
      const data = await response.json().catch(() => []);
      if (!response.ok) throw new Error(data.error || 'Your label orders could not be loaded.');
      list.replaceChildren();
      if (!Array.isArray(data) || !data.length) {
        const empty = make('div', 'gesso-empty-card');
        empty.append(make('h2', '', 'No label orders yet.'), make('p', '', 'When you publish an artwork, you can order its printed Gesso label right there in your studio.'), make('a', 'button button-dark', 'Go to your studio'));
        empty.querySelector('a').href = '/dashboard.html';
        list.append(empty);
        return;
      }
      data.forEach(order => list.append(renderOrder(order)));
      if (params.has('payment')) window.history.replaceState({}, document.title, '/label-orders.html');
    } catch (error) {
      feedback.textContent = error.message;
      list.replaceChildren(make('div', 'gesso-empty-card', 'We couldn’t load your orders just now. Please refresh and try again.'));
    }
  }
  loadOrders();
})();
