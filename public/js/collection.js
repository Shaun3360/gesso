const collectionGrid = document.getElementById('collection-grid');
const emptyState = document.getElementById('empty-state');
const noResults = document.getElementById('no-results');
const saveForm = document.getElementById('save-email-form');
const saveFeedback = document.getElementById('save-feedback');
const searchInput = document.getElementById('collection-search');
const countEl = document.getElementById('collection-count');
const artistCountEl = document.getElementById('artist-count');
const filterButtons = document.querySelectorAll('[data-filter]');

try {
  const savedEmail = localStorage.getItem('gesso_buyer_email') || localStorage.getItem('gesso_receipt_email') || '';
  if (savedEmail && saveForm) saveForm.querySelector('input').value = savedEmail;
} catch (_) {}

let allWorks = [];
let currentFilter = 'all';
let searchTerm = '';

function readStorage(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key));
    return value ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch (error) { console.warn(`Could not update ${key}:`, error); }
}

function getUnlockedIds() {
  const value = readStorage('gesso_collection', []);
  return Array.isArray(value) ? [...new Set(value.map(String))] : [];
}

function getFavourites() {
  const value = readStorage('gesso_favourites', []);
  return Array.isArray(value) ? value.map(String) : [];
}

function getNotes() {
  const value = readStorage('gesso_collector_notes', {});
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function getCollectedDates() {
  const value = readStorage('gesso_collected_dates', {});
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function makeElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatCollectedDate(workId) {
  const dateValue = getCollectedDates()[String(workId)];
  if (!dateValue) return 'In your collection';
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) return 'In your collection';
  return `Added ${new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(date)}`;
}

function updateCollectionStats(works) {
  const count = works.length;
  countEl.textContent = String(count);
  artistCountEl.textContent = String(new Set(works.map(work => work.artistId || work.artist || 'unknown')).size);

  const title = document.getElementById('milestone-title');
  const copy = document.getElementById('milestone-copy');
  const progress = document.getElementById('milestone-progress');
  const next = document.getElementById('milestone-next');
  if (!title || !copy || !progress || !next) return;

  const milestones = [
    { count: 1, name: 'FIRST LOOK', description: 'Your first story is part of your collection now.' },
    { count: 3, name: 'CURIOUS EYE', description: 'You have a knack for finding the stories behind the art.' },
    { count: 5, name: "COLLECTOR'S EYE", description: 'Your little gallery is starting to feel like your own.' },
    { count: 10, name: 'ART EXPLORER', description: 'A growing collection of art, voices and moments.' }
  ];
  const current = [...milestones].reverse().find(item => count >= item.count);
  const upcoming = milestones.find(item => count < item.count);

  if (!current) {
    title.textContent = 'YOUR FIRST LOOK IS WAITING';
    copy.textContent = 'Your collection grows one curious moment at a time.';
    progress.style.width = '0%';
    next.textContent = 'Unlock your first story to begin';
    return;
  }

  title.textContent = current.name;
  copy.textContent = current.description;
  if (!upcoming) {
    progress.style.width = '100%';
    next.textContent = 'Keep following your curiosity';
    return;
  }
  const previousCount = current.count;
  const span = upcoming.count - previousCount;
  const progressPercent = Math.max(0, Math.min(100, ((count - previousCount) / span) * 100));
  progress.style.width = `${progressPercent}%`;
  const remaining = upcoming.count - count;
  next.textContent = `${remaining} more ${remaining === 1 ? 'story' : 'stories'} until ${upcoming.name.toLowerCase()}`;
}

function persistNote(workId, text) {
  const notes = getNotes();
  const normalized = text.trim().slice(0, 500);
  if (normalized) notes[String(workId)] = normalized;
  else delete notes[String(workId)];
  writeStorage('gesso_collector_notes', notes);
}

function createCollectionCard(work) {
  const workId = String(work.id);
  const card = makeElement('article', 'collection-card');
  const artLink = makeElement('a', 'collection-card-art');
  artLink.href = `art.html?id=${encodeURIComponent(workId)}&owned=true`;
  artLink.setAttribute('aria-label', `Open ${work.title || 'artwork'}`);

  if (work.coverImageUrl) {
    const image = makeElement('img');
    image.src = work.coverImageUrl;
    image.alt = `${work.title || 'Artwork'}${work.artist ? ` by ${work.artist}` : ''}`;
    image.loading = 'lazy';
    artLink.appendChild(image);
  } else {
    artLink.classList.add('collection-art-fallback');
    artLink.appendChild(makeElement('span', '', '✳'));
  }

  artLink.appendChild(makeElement('span', 'collection-card-ribbon', 'A STORY YOU UNLOCKED'));

  const body = makeElement('div', 'collection-card-body');
  const top = makeElement('div', 'collection-card-top');
  top.append(
    makeElement('span', 'collection-card-medium', work.medium || 'Original artwork'),
    makeElement('span', 'collection-card-mark', '✳')
  );
  const title = makeElement('h3', '', work.title || 'Untitled artwork');
  const artist = makeElement('p', 'collection-card-artist', `by ${work.artist || 'an independent artist'}`);
  const date = makeElement('p', 'collection-card-date', formatCollectedDate(workId));
  const actions = makeElement('div', 'collection-card-actions');
  const openLink = makeElement('a', 'collection-open-link', 'Revisit the story ↗');
  openLink.href = `art.html?id=${encodeURIComponent(workId)}&owned=true`;

  const isFavourite = getFavourites().includes(workId);
  const favouriteButton = makeElement('button', `favourite-button${isFavourite ? ' is-favourite' : ''}`, isFavourite ? '♥' : '♡');
  favouriteButton.type = 'button';
  favouriteButton.setAttribute('aria-label', isFavourite ? 'Remove from favourites' : 'Add to favourites');
  favouriteButton.setAttribute('aria-pressed', String(isFavourite));
  favouriteButton.addEventListener('click', () => {
    const favourites = getFavourites();
    const next = favourites.includes(workId) ? favourites.filter(item => item !== workId) : [...favourites, workId];
    writeStorage('gesso_favourites', next);
    renderCollection();
  });

  actions.append(openLink, favouriteButton);

  const noteArea = makeElement('div', 'collection-note-area');
  const noteToggle = makeElement('button', 'collection-note-toggle', getNotes()[workId] ? 'Edit your note' : '＋ Add a note');
  noteToggle.type = 'button';
  const noteEditor = makeElement('div', 'collection-note-editor');
  noteEditor.hidden = true;
  const noteInput = makeElement('textarea', 'collection-note-input');
  noteInput.maxLength = 500;
  noteInput.rows = 3;
  noteInput.placeholder = 'What did this piece make you feel?';
  noteInput.value = getNotes()[workId] || '';
  const noteSave = makeElement('button', 'collection-note-save', 'Save note');
  noteSave.type = 'button';
  const noteHint = makeElement('span', 'collection-note-hint', 'Only visible in your collection');
  noteSave.addEventListener('click', () => {
    persistNote(workId, noteInput.value);
    noteToggle.textContent = getNotes()[workId] ? 'Edit your note' : '＋ Add a note';
    noteEditor.hidden = true;
  });
  noteToggle.addEventListener('click', () => {
    noteEditor.hidden = !noteEditor.hidden;
    if (!noteEditor.hidden) noteInput.focus();
  });
  noteEditor.append(noteInput, noteSave, noteHint);
  noteArea.append(noteToggle, noteEditor);

  body.append(top, title, artist, date, actions, noteArea);
  card.append(artLink, body);
  return card;
}

function renderCollection() {
  const unlockedIds = getUnlockedIds();
  const unlockedSet = new Set(unlockedIds);
  const works = allWorks.filter(work => unlockedSet.has(String(work.id)));
  updateCollectionStats(works);

  if (!works.length) {
    collectionGrid.replaceChildren();
    collectionGrid.hidden = true;
    noResults.hidden = true;
    emptyState.hidden = false;
    return;
  }

  emptyState.hidden = true;
  collectionGrid.hidden = false;
  let visible = works.slice();

  if (currentFilter === 'favourites') {
    const favourites = new Set(getFavourites());
    visible = visible.filter(work => favourites.has(String(work.id)));
  }
  if (searchTerm) {
    const needle = searchTerm.toLowerCase();
    visible = visible.filter(work => `${work.title || ''} ${work.artist || ''} ${work.medium || ''}`.toLowerCase().includes(needle));
  }

  collectionGrid.replaceChildren();
  visible.forEach(work => collectionGrid.appendChild(createCollectionCard(work)));
  noResults.hidden = visible.length > 0;
}

async function recoverCloudCollection() {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('token');
  if (!token) return;

  try {
    const response = await fetch(`/api/recover-collection?token=${encodeURIComponent(token)}`, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin'
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not restore this collection.');

    const mergedIds = [...new Set([...getUnlockedIds(), ...(data.unlockedIds || []).map(String)])];
    const mergedFavourites = [...new Set([...getFavourites(), ...(data.favouriteIds || []).map(String)])];
    writeStorage('gesso_collection', mergedIds);
    writeStorage('gesso_favourites', mergedFavourites);
    writeStorage('gesso_collector_notes', { ...getNotes(), ...(data.notes || {}) });
    try { localStorage.setItem('gesso_buyer_email', data.email || ''); } catch (_) {}
    window.history.replaceState({}, document.title, 'collection.html');
    saveFeedback.textContent = 'Your collection is back. Your discoveries are waiting.';
    saveForm.querySelector('input').value = data.email || '';
  } catch (error) {
    console.warn('Collection recovery was not completed:', error);
    saveFeedback.textContent = error.message;
    window.history.replaceState({}, document.title, 'collection.html');
  }
}

async function loadCollection() {
  try {
    await recoverCloudCollection();
    const response = await fetch('/api/works', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Could not load artwork (${response.status})`);
    allWorks = await response.json();
    renderCollection();
  } catch (error) {
    console.error('Failed to load collection:', error);
    emptyState.hidden = false;
    const message = emptyState.querySelector('p');
    if (message) message.textContent = 'Your collection could not be loaded just now. Please refresh and try again.';
  }
}

filterButtons.forEach(button => {
  button.addEventListener('click', () => {
    currentFilter = button.dataset.filter;
    filterButtons.forEach(item => {
      const active = item === button;
      item.classList.toggle('active', active);
      item.setAttribute('aria-pressed', String(active));
    });
    renderCollection();
  });
});

searchInput.addEventListener('input', () => {
  searchTerm = searchInput.value.trim();
  renderCollection();
});

saveForm.addEventListener('submit', async event => {
  event.preventDefault();
  const emailInput = document.getElementById('save-email');
  const email = emailInput.value.trim();
  const unlockedIds = getUnlockedIds();
  const button = saveForm.querySelector('button[type="submit"]');

  if (!unlockedIds.length) {
    saveFeedback.textContent = 'Unlock an artwork first and it will appear here.';
    return;
  }

  button.disabled = true;
  button.textContent = 'Sending your private link…';
  saveFeedback.textContent = '';

  try {
    const response = await fetch('/api/save-collection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        email,
        unlockedIds,
        favouriteIds: getFavourites(),
        notes: getNotes()
      })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not save your collection.');
    localStorage.setItem('gesso_buyer_email', email);
    saveFeedback.textContent = data.message || `A private collection link is on its way to ${email}.`;
  } catch (error) {
    console.error(error);
    saveFeedback.textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = 'Save my collection ↗';
  }
});

loadCollection();
