const params = new URLSearchParams(window.location.search);
const workId = params.get('id');
const titleEl = document.getElementById('dynamic-title');
const bylineEl = document.getElementById('dynamic-byline');
const imageEl = document.getElementById('work-image');
const placeholderEl = document.getElementById('gate-art-placeholder');
const priceEl = document.getElementById('gate-price');
const paymentNote = document.getElementById('payment-note');
const door = document.getElementById('door');
const shareBtn = document.getElementById('share-btn');
const checkoutForm = document.getElementById('checkout-email-panel');
const checkoutEmail = document.getElementById('checkout-email');
const checkoutCancel = document.getElementById('checkout-cancel-button');
const checkoutConfirm = document.getElementById('checkout-confirm-button');

let currentWork = null;

function formatUsd(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? `$${amount.toFixed(amount % 1 ? 2 : 0)}` : '$3';
}

function setByline(work) {
  bylineEl.replaceChildren();
  if (work.artistId) {
    const artistLink = document.createElement('a');
    artistLink.href = `artist.html?id=${encodeURIComponent(work.artistId)}`;
    artistLink.textContent = work.artist || 'Independent artist';
    bylineEl.appendChild(artistLink);
  } else {
    bylineEl.textContent = work.artist || 'Independent artist';
  }
  if (work.medium) {
    const separator = document.createTextNode(` · ${work.medium}`);
    bylineEl.appendChild(separator);
  }
}

function setContentAvailability(work) {
  const includes = [
    ['include-audio', Boolean(work.hasAudio ?? work.audioUrl)],
    ['include-sketches', Number(work.sketchCount ?? (work.sketchUrls || []).length) > 0],
    ['include-video', Boolean(work.hasVideo ?? work.videoUrl)],
    ['include-music', Boolean(work.hasMoodAudio ?? work.moodAudioUrl)]
  ];

  includes.forEach(([id, available]) => {
    const row = document.getElementById(id);
    if (!row) return;
    row.classList.toggle('not-included', !available);
    const status = row.querySelector('.include-status');
    if (status) status.textContent = available ? 'Inside' : 'Not added';
    const small = row.querySelector('small');
    if (!available && small) small.textContent = 'Not shared for this artwork';
  });
}

async function loadPriceQuote(id) {
  try {
    const response = await fetch(`/api/quote/${encodeURIComponent(id)}`, { headers: { Accept: 'application/json' } });
    if (!response.ok) return;
    const quote = await response.json();
    if (quote.amountZar && paymentNote) {
      paymentNote.textContent = `Estimated South African checkout: R${Number(quote.amountZar).toFixed(2)}. USD is converted using the ${quote.rateDate || 'latest'} reference rate. Paystack charges in ZAR for now; your card provider may convert it to your currency.`;
    }
  } catch (error) {
    console.warn('Could not load local payment estimate:', error);
  }
}

async function loadWork() {
  if (!workId) {
    window.location.replace('/#featured');
    return;
  }

  try {
    // A Paystack webhook can confirm a charge even when the visitor's browser
    // never completes the callback redirect. The browser-bound token is set
    // when checkout starts, but the server only honours it after payment is
    // independently verified. Check it before public discovery so archived
    // works already unlocked by this visitor remain reachable too.
    try {
      const accessResponse = await fetch(`/api/works/${encodeURIComponent(workId)}`, {
        headers: { Accept: 'application/json' },
        credentials: 'same-origin'
      });
      if (accessResponse.ok) {
        window.location.replace(`/art.html?id=${encodeURIComponent(workId)}&owned=true`);
        return;
      }
    } catch (accessError) {
      console.warn('Could not check an existing artwork unlock:', accessError);
    }

    const response = await fetch('/api/works', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Could not load artwork (${response.status})`);
    const works = await response.json();
    currentWork = Array.isArray(works) ? works.find(work => String(work.id) === String(workId)) : null;

    if (!currentWork) {
      titleEl.textContent = "We couldn't find this artwork.";
      bylineEl.textContent = 'It may have moved, or the link may be out of date.';
      door.disabled = true;
      door.textContent = 'Artwork unavailable';
      return;
    }

    titleEl.textContent = currentWork.title || 'Untitled artwork';
    setByline(currentWork);
    priceEl.textContent = formatUsd(currentWork.price);
    document.title = `Gesso — ${currentWork.title || 'Artwork'}`;
    setContentAvailability(currentWork);

    if (currentWork.coverImageUrl) {
      imageEl.src = currentWork.coverImageUrl;
      imageEl.alt = `${currentWork.title || 'Artwork'} by ${currentWork.artist || 'the artist'}`;
      imageEl.hidden = false;
      placeholderEl.hidden = true;
    }

    loadPriceQuote(currentWork.id);
  } catch (error) {
    console.error('Error loading artwork:', error);
    titleEl.textContent = 'Something went a little quiet.';
    bylineEl.textContent = "We couldn't load this artwork. Please try the link again.";
    door.disabled = true;
  }
}

loadWork();

if (shareBtn) {
  shareBtn.addEventListener('click', async () => {
    const shareData = {
      title: currentWork ? `Gesso — ${currentWork.title}` : 'Gesso — There is more to the art',
      text: currentWork ? `Discover the other side of "${currentWork.title}" on Gesso.` : 'Discover the stories behind the art on Gesso.',
      url: window.location.href
    };
    try {
      if (navigator.share) await navigator.share(shareData);
      else {
        await navigator.clipboard.writeText(window.location.href);
        shareBtn.textContent = 'Link copied ✓';
        window.setTimeout(() => { shareBtn.textContent = 'Share ↗'; }, 1800);
      }
    } catch (error) {
      if (error.name !== 'AbortError') console.warn('Share was not completed:', error);
    }
  });
}

if (door && checkoutForm) {
  door.addEventListener('click', () => {
    if (!currentWork || door.disabled) return;
    door.hidden = true;
    checkoutForm.hidden = false;
    checkoutEmail.focus();
  });

  if (checkoutCancel) {
    checkoutCancel.addEventListener('click', () => {
      checkoutForm.hidden = true;
      door.hidden = false;
    });
  }

  checkoutForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!currentWork || door.disabled) return;
    if (!checkoutEmail.reportValidity()) return;

    checkoutConfirm.disabled = true;
    checkoutConfirm.classList.add('is-loading');
    checkoutConfirm.textContent = 'Opening secure checkout…';
    paymentNote.textContent = 'Taking you to Paystack. Your Gesso artwork will be waiting when you return.';

    try {
      const response = await fetch(`/api/checkout/${encodeURIComponent(currentWork.id)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ email: checkoutEmail.value.trim() })
      });
      const data = await response.json();
      if (!response.ok || !data.url) throw new Error(data.error || 'Checkout could not be started.');
      try { localStorage.setItem('gesso_receipt_email', checkoutEmail.value.trim()); } catch (_) {}
      window.location.href = data.url;
    } catch (error) {
      console.error('Checkout error:', error);
      paymentNote.textContent = error.message || 'We couldn’t open checkout just now. Your artwork is still here — please try again.';
      checkoutConfirm.disabled = false;
      checkoutConfirm.classList.remove('is-loading');
      checkoutConfirm.innerHTML = 'Continue to secure payment <span aria-hidden="true">↗</span>';
    }
  });
}

const paymentStatus = params.get('payment');
if (paymentStatus === 'failed') {
  paymentNote.textContent = 'Your payment was not confirmed. No artwork was unlocked. You can try again whenever you are ready.';
}
