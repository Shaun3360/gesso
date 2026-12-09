(() => {
  const params = new URLSearchParams(window.location.search);
  const type = params.get('type') === 'collection' ? 'collection' : 'artist';
  const token = params.get('token') || '';
  const button = document.getElementById('confirm-link-btn');
  const feedback = document.getElementById('confirm-feedback');
  const title = document.getElementById('confirm-title');
  const copy = document.getElementById('confirm-copy');
  const kicker = document.getElementById('confirm-kicker');

  // Remove the one-time token from the visible URL and browser history immediately.
  window.history.replaceState({}, document.title, '/confirm-link.html');

  if (!/^[a-f0-9]{64}$/i.test(token)) {
    title.textContent = 'This link doesn’t look right.';
    copy.textContent = 'Please request a fresh private link from Gesso.';
    button.hidden = true;
    feedback.textContent = 'The link is incomplete or invalid.';
    return;
  }

  if (type === 'collection') {
    kicker.textContent = 'YOUR ART TRAIL';
    title.textContent = 'Your discoveries are waiting.';
    copy.textContent = 'Confirm to open your private Gesso collection on this device.';
    button.textContent = 'Open my collection';
  } else {
    kicker.textContent = 'YOUR STUDIO';
    title.textContent = 'Your studio is waiting.';
    copy.textContent = 'Confirm to sign in to your Gesso artist studio.';
    button.textContent = 'Open my studio';
  }
  button.disabled = false;

  button.addEventListener('click', async () => {
    button.disabled = true;
    button.textContent = 'Opening your Gesso…';
    feedback.textContent = '';
    const endpoint = type === 'collection' ? '/api/recover-collection' : '/api/auth/verify';
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ token })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'This link could not be confirmed.');
      feedback.textContent = 'All set. Taking you there…';
      window.location.assign(data.redirect || (type === 'collection' ? '/collection.html' : '/dashboard.html'));
    } catch (error) {
      feedback.textContent = error.message;
      button.disabled = false;
      button.textContent = type === 'collection' ? 'Open my collection' : 'Open my studio';
    }
  });
})();
