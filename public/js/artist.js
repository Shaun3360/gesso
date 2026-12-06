const worksGrid = document.getElementById('artist-works');
const params = new URLSearchParams(window.location.search);
const artistId = params.get('id');

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderWork(work) {
  const card = element('article', 'artist-work-card');
  const art = element('a', 'artist-work-image');
  art.href = `index.html?id=${encodeURIComponent(work.id)}`;
  if (work.coverImageUrl) {
    const image = element('img');
    image.src = work.coverImageUrl;
    image.alt = `${work.title || 'Artwork'} by the artist`;
    image.loading = 'lazy';
    art.appendChild(image);
  } else {
    art.classList.add('artist-work-fallback');
    const mark = element('img');
    mark.src = 'logo.svg';
    mark.alt = 'Gesso mark';
    art.appendChild(mark);
  }
  const details = element('div', 'artist-work-details');
  details.append(
    element('span', 'artist-work-medium', work.medium || 'Original artwork'),
    element('h3', '', work.title || 'Untitled artwork'),
  );
  const link = element('a', 'artist-work-link', 'Discover the private layer ↗');
  link.href = `index.html?id=${encodeURIComponent(work.id)}`;
  details.appendChild(link);
  card.append(art, details);
  return card;
}

async function loadArtistProfile() {
  if (!artistId) {
    document.getElementById('artist-name').textContent = 'Find an artist';
    document.getElementById('artist-bio').textContent = 'Choose an artist from the Gesso home page to explore their work.';
    worksGrid.replaceChildren();
    return;
  }

  try {
    const response = await fetch(`/api/artists/${encodeURIComponent(artistId)}`, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error('Artist not found');
    const data = await response.json();
    const artist = data.artist || {};
    const works = Array.isArray(data.works) ? data.works : [];

    document.getElementById('artist-name').textContent = artist.name || 'Independent artist';
    document.getElementById('artist-bio').textContent = artist.bio || 'This artist is letting their work do the talking.';
    document.title = `Gesso — ${artist.name || 'Artist'}`;
    document.getElementById('artist-work-count').textContent = `${works.length} ${works.length === 1 ? 'work' : 'works'}`;

    if (artist.profileImageUrl) {
      const placeholder = document.getElementById('artist-avatar-placeholder');
      const image = element('img');
      image.src = artist.profileImageUrl;
      image.alt = `${artist.name || 'Artist'} portrait`;
      image.className = 'artist-avatar-image';
      placeholder.replaceWith(image);
    }

    worksGrid.replaceChildren();
    if (!works.length) {
      worksGrid.appendChild(element('p', 'artist-empty', 'No artworks have been shared here just yet.'));
      return;
    }
    works.forEach(work => worksGrid.appendChild(renderWork(work)));
  } catch (error) {
    console.error(error);
    document.getElementById('artist-name').textContent = 'Artist not found';
    document.getElementById('artist-bio').textContent = 'This profile may have moved. Head back to Gesso to discover another artist.';
    worksGrid.replaceChildren();
  }
}

loadArtistProfile();
