(() => {
  const qrContainer = document.getElementById('print-qrcode');
  const title = document.getElementById('print-artwork-title');
  const artist = document.getElementById('print-artist-name');
  const button = document.getElementById('print-label-btn');
  const feedback = document.getElementById('print-label-feedback');
  const id = new URLSearchParams(window.location.search).get('id');
  if (!id) { feedback.textContent = 'Choose an artwork from your studio to prepare its label.'; return; }

  fetch(`/api/works/${encodeURIComponent(id)}/label-data`, { headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' })
    .then(async response => {
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'The artwork label could not be prepared.');
      if (data.archived) throw new Error('Restore this artwork before preparing a new label.');
      title.textContent = data.title;
      artist.textContent = data.artist;
      new QRCode(qrContainer, { text: data.url, width: 420, height: 420, colorDark: '#000000', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.H });
      button.disabled = false;
      button.addEventListener('click', () => window.print());
    })
    .catch(error => {
      feedback.textContent = error.message;
      title.textContent = 'QR label unavailable';
    });
})();
