const featuredGrid = document.getElementById('featured-grid');

// One known test upload (a mural used during development) is intentionally
// excluded from homepage discovery. Delete this ID from the list once the
// test artwork has been removed from the database, or add other test IDs here.
const HOME_DISCOVERY_EXCLUDED_IDS = new Set(['1796559092758']);

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatUsd(value) {
  const amount = Number(value);
  return Number.isFinite(amount)
    ? `$${amount.toFixed(amount % 1 ? 2 : 0)}`
    : 'Unlock the private layer';
}

function createFreshCard(work, index) {
  const card = element('article', `gh-fresh-card gh-fresh-card-${(index % 3) + 1}`);
  const imageLink = element('a', 'gh-fresh-image');
  imageLink.href = `index.html?id=${encodeURIComponent(work.id)}`;
  imageLink.setAttribute('aria-label', `Step inside ${work.title || 'this artwork'}`);

  if (work.coverImageUrl) {
    const image = element('img');
    image.src = work.coverImageUrl;
    image.alt = `${work.title || 'Artwork'}${work.artist || work.artist_name ? ` by ${work.artist || work.artist_name}` : ''}`;
    image.loading = 'lazy';
    image.decoding = 'async';
    image.addEventListener('error', () => {
      image.remove();
      imageLink.classList.add('gh-artwork-image-unavailable');
      imageLink.append(element('span', 'gh-artwork-image-message', 'Artwork preview unavailable'));
    }, { once: true });
    imageLink.append(image);
  } else {
    imageLink.classList.add('gh-artwork-image-unavailable');
    imageLink.append(element('span', 'gh-artwork-image-message', 'Artwork preview unavailable'));
  }

  const content = element('div', 'gh-fresh-content');
  const meta = element('div', 'gh-fresh-meta');
  meta.append(
    element('span', '', work.medium || 'Original artwork'),
    element('strong', '', formatUsd(work.price))
  );
  const title = element('h3', '', work.title || 'Untitled artwork');
  const artist = element('p', 'gh-fresh-artist', `by ${work.artist || work.artist_name || 'an independent artist'}`);
  const link = element('a', 'gh-fresh-link', 'Step inside');
  link.href = `index.html?id=${encodeURIComponent(work.id)}`;
  link.append(element('span', '', '↗'));
  content.append(meta, title, artist, link);
  card.append(imageLink, content);
  return card;
}

function renderEmptyState() {
  const empty = element('div', 'gh-fresh-empty');
  const heading = element('h3', '', 'The next discovery is still being made.');
  const copy = element('p', '', 'New artwork from Gesso artists will appear here. In the meantime, explore how a little curiosity can go a long way.');
  const cta = element('a', 'gh-button gh-button-dark', 'How Gesso works');
  cta.href = '#how';
  empty.append(heading, copy, cta);
  featuredGrid.replaceChildren(empty);
}

async function loadFreshWorks() {
  if (!featuredGrid) return;
  try {
    const response = await fetch('/api/works', {
      headers: { Accept: 'application/json' },
      cache: 'no-store'
    });
    if (!response.ok) throw new Error(`Could not load artwork (${response.status})`);
    const records = await response.json();
    const freshWorks = (Array.isArray(records) ? records : [])
      .filter(work => !HOME_DISCOVERY_EXCLUDED_IDS.has(String(work.id)))
      .filter(work => work.coverImageUrl)
      .sort((a, b) => Number(b.id) - Number(a.id));

    if (!freshWorks.length) {
      renderEmptyState();
      return;
    }

    featuredGrid.replaceChildren(...freshWorks.slice(0, 8).map(createFreshCard));
  } catch (error) {
    console.error('Gesso homepage artwork could not be loaded:', error);
    const message = element('p', 'gh-fresh-error', 'The latest artwork could not load just now. Please try again in a moment.');
    featuredGrid.replaceChildren(message);
  }
}

function setupMobileMenu() {
  const button = document.querySelector('.gh-menu-toggle');
  const menu = document.getElementById('gh-mobile-menu');
  if (!button || !menu) return;
  button.addEventListener('click', () => {
    const isOpen = button.getAttribute('aria-expanded') === 'true';
    button.setAttribute('aria-expanded', String(!isOpen));
    button.setAttribute('aria-label', isOpen ? 'Open menu' : 'Close menu');
    menu.hidden = isOpen;
  });
  menu.querySelectorAll('a').forEach(link => link.addEventListener('click', () => {
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-label', 'Open menu');
  }));
}

function showPaymentReturnNotice() {
  const status = new URLSearchParams(window.location.search).get('payment');
  const messages = {
    'missing-reference': {
      title: 'Your payment may have gone through. Please don’t pay again.',
      body: 'Gesso could not reconnect the payment to the artwork. Keep your Paystack receipt reference and contact us so we can restore your access.'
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
      body: 'The artwork has not been unlocked. You can try again when you’re ready.'
    }
  };
  const message = messages[status];
  if (!message) return;
  const notice = element('section', 'gh-payment-notice');
  notice.setAttribute('role', 'alert');
  notice.append(element('strong', '', message.title), element('p', '', message.body));
  document.querySelector('main')?.prepend(notice);
}

setupMobileMenu();
showPaymentReturnNotice();
loadFreshWorks();
