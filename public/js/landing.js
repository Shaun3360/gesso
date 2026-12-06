const featuredGrid = document.getElementById('featured-grid');
const heroArtImage = document.getElementById('hero-art-image');
const heroArtFallback = document.getElementById('hero-art-fallback');
const heroArtFrame = document.getElementById('hero-art-frame');

function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function showPaymentReturnNotice() {
  const status = new URLSearchParams(window.location.search).get('payment');
  const messages = {
    'missing-reference': {
      title: 'Your payment may have gone through. Please don’t pay again.',
      body: 'Gesso couldn’t reconnect the payment to the artwork. Keep your Paystack receipt reference and contact us so we can restore your access.'
    },
    'verification-error': {
      title: 'We’re having trouble confirming your payment.',
      body: 'Please don’t pay again yet. Keep your Paystack receipt and contact us so we can check the transaction.'
    },
    'not-found': {
      title: 'We couldn’t find that checkout.',
      body: 'Keep your Paystack receipt reference and contact us before trying another payment.'
    },
    'failed': {
      title: 'That payment wasn’t confirmed.',
      body: 'The artwork hasn’t been unlocked. You can try again when you’re ready.'
    }
  };
  const message = messages[status];
  if (!message) return;

  const notice = makeElement('section', `payment-return-notice payment-return-${status}`);
  notice.setAttribute('role', 'alert');
  notice.append(
    makeElement('strong', '', message.title),
    makeElement('p', '', message.body)
  );
  const main = document.querySelector('main');
  if (main) main.prepend(notice);
}

showPaymentReturnNotice();

function formatUsd(value) {
  const amount = Number(value);
  return Number.isFinite(amount) ? `$${amount.toFixed(amount % 1 ? 2 : 0)}` : 'A small unlock';
}

function createFeaturedCard(work, index) {
  const card = makeElement('article', `featured-card featured-card-${(index % 3) + 1}`);
  const imageWrap = makeElement('a', 'featured-card-image');
  imageWrap.href = `index.html?id=${encodeURIComponent(work.id)}`;
  imageWrap.setAttribute('aria-label', `Discover ${work.title}`);

  if (work.coverImageUrl) {
    const image = makeElement('img', '');
    image.src = work.coverImageUrl;
    image.alt = `${work.title} by ${work.artist || 'the artist'}`;
    image.loading = 'lazy';
    imageWrap.appendChild(image);
  } else {
    imageWrap.classList.add('featured-art-fallback');
    const mark = makeElement('span', 'featured-fallback-mark', '✳');
    imageWrap.appendChild(mark);
  }

  const cardBody = makeElement('div', 'featured-card-body');
  const cardTop = makeElement('div', 'featured-card-top');
  const meta = makeElement('span', 'featured-card-meta', work.medium || 'Original artwork');
  const price = makeElement('span', 'featured-card-price', formatUsd(work.price));
  cardTop.append(meta, price);

  const title = makeElement('h3', '', work.title || 'Untitled artwork');
  const artist = makeElement('p', 'featured-card-artist', `by ${work.artist || 'an independent artist'}`);
  const link = makeElement('a', 'featured-card-link', 'Step inside');
  link.href = `index.html?id=${encodeURIComponent(work.id)}`;
  link.innerHTML = 'Step inside <span aria-hidden="true">↗</span>';
  cardBody.append(cardTop, title, artist, link);
  card.append(imageWrap, cardBody);
  return card;
}

function setHeroArtwork(work) {
  if (!work || !work.coverImageUrl) return;
  heroArtImage.src = work.coverImageUrl;
  heroArtImage.alt = `${work.title || 'Featured artwork'}${work.artist ? ` by ${work.artist}` : ''}`;
  heroArtImage.hidden = false;
  heroArtFallback.hidden = true;
  heroArtFrame.dataset.workId = work.id;
}

async function loadFeaturedWorks() {
  try {
    const response = await fetch('/api/works', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Could not load works (${response.status})`);
    const works = await response.json();
    const latest = Array.isArray(works)
      ? works.slice().sort((a, b) => Number(b.id) - Number(a.id)).slice(0, 3)
      : [];

    if (latest.length) setHeroArtwork(latest.find(work => work.coverImageUrl) || latest[0]);
    featuredGrid.replaceChildren();

    if (!latest.length) {
      const empty = makeElement('div', 'featured-empty');
      empty.append(
        makeElement('span', 'featured-empty-icon', '✳'),
        makeElement('h3', '', 'The wall is getting ready.'),
        makeElement('p', '', 'New artwork will find its way here soon. In the meantime, discover what Gesso is all about.')
      );
      featuredGrid.appendChild(empty);
      return;
    }

    latest.forEach((work, index) => featuredGrid.appendChild(createFeaturedCard(work, index)));
  } catch (error) {
    console.error('Failed to load featured works:', error);
    featuredGrid.replaceChildren(makeElement('p', 'featured-error', "The artworks couldn't be loaded just now. Please try again in a moment."));
  }
}

loadFeaturedWorks();
