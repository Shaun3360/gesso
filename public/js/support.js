(() => {
  const form = document.getElementById('support-form');
  const feedback = document.getElementById('support-feedback');
  const submit = document.getElementById('support-submit');
  const params = new URLSearchParams(window.location.search);
  if (params.get('topic')) document.getElementById('support-topic').value = params.get('topic');
  if (params.get('reference')) document.getElementById('support-reference').value = params.get('reference');
  form.addEventListener('submit', async event => {
    event.preventDefault(); submit.disabled = true; submit.textContent = 'Sending…'; feedback.textContent = '';
    try {
      const response = await fetch('/api/support', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          email: document.getElementById('support-email').value.trim(),
          topic: document.getElementById('support-topic').value,
          reference: document.getElementById('support-reference').value.trim(),
          message: document.getElementById('support-message').value.trim()
        })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Your message could not be sent.');
      form.replaceChildren();
      const heading = document.createElement('h2'); heading.textContent = 'Message received.';
      const copy = document.createElement('p'); copy.textContent = `Thank you. Your reference is ${data.ticket}. The Gesso team has your message.`;
      form.append(heading, copy);
    } catch (error) { feedback.textContent = error.message; submit.disabled = false; submit.textContent = 'Send to Gesso'; }
  });
})();
