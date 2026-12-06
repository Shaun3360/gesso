const collectionGrid = document.getElementById('collection-grid');
const emptyState = document.getElementById('empty-state');
const noResults = document.getElementById('no-results');
const saveForm = document.getElementById('save-email-form');
const saveFeedback = document.getElementById('save-feedback');
const searchInput = document.getElementById('collection-search');
const countEl = document.getElementById('collection-count');
const artistCountEl = document.getElementById('artist-count');
const filterButtons = document.querySelectorAll('[data-filter]');
const trailArtworkGrid = document.getElementById('art-trail-artwork-grid');
const trailDiscoveryCount = document.getElementById('trail-discovery-count');
const trailPlaceCount = document.getElementById('trail-place-count');
const shareTrailButton = document.getElementById('share-trail-btn');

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

function getTrailMemories() {
  const value = readStorage('gesso_trail_memories', {});
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function persistTrailMemory(workId, place) {
  const memories = getTrailMemories();
  const normalized = String(place || '').trim().slice(0, 120);
  const current = memories[String(workId)] && typeof memories[String(workId)] === 'object' ? memories[String(workId)] : {};
  if (normalized) memories[String(workId)] = { ...current, place: normalized };
  else {
    const next = { ...current };
    delete next.place;
    if (next.memory) memories[String(workId)] = next;
    else delete memories[String(workId)];
  }
  writeStorage('gesso_trail_memories', memories);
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
  countEl.textContent = String(works.length);
  artistCountEl.textContent = String(new Set(works.map(work => work.artistId || work.artist || 'unknown')).size);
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
    const fallbackMark = makeElement('span', 'collection-art-reveal-mark');
    fallbackMark.innerHTML = '<img src="logo.svg" alt="">';
    artLink.appendChild(fallbackMark);
  }

  artLink.appendChild(makeElement('span', 'collection-card-ribbon', 'A STORY YOU UNLOCKED'));

  const body = makeElement('div', 'collection-card-body');
  const top = makeElement('div', 'collection-card-top');
  top.append(
    makeElement('span', 'collection-card-medium', work.medium || 'Original artwork'),
    makeElement('span', 'collection-card-mark', 'GESSO')
  );
  const title = makeElement('h3', '', work.title || 'Untitled artwork');
  const artist = makeElement('p', 'collection-card-artist', `by ${work.artist || 'an independent artist'}`);
  const date = makeElement('p', 'collection-card-date', formatCollectedDate(workId));
  const actions = makeElement('div', 'collection-card-actions');
  const openLink = makeElement('a', 'collection-open-link', 'Revisit the story ↗');
  openLink.href = `art.html?id=${encodeURIComponent(workId)}&owned=true`;

  const isFavourite = getFavourites().includes(workId);
  const favouriteButton = makeElement('button', `favourite-button${isFavourite ? ' is-favourite' : ''}`);
  favouriteButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 8.7c0 5.2-8.8 10.4-8.8 10.4S3.2 13.9 3.2 8.7a4.1 4.1 0 0 1 7.8-1.7 4.1 4.1 0 0 1 7.8 1.7Z"/></svg>'; 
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

  const memoryArea = makeElement('div', 'collection-memory-area');
  const existingMemory = getTrailMemories()[workId] || {};
  const placeToggle = makeElement('button', 'collection-memory-toggle', existingMemory.place ? 'Edit where you found it' : 'Add a place');
  placeToggle.type = 'button';
  const placeEditor = makeElement('div', 'collection-memory-editor');
  placeEditor.hidden = true;
  const placeInput = makeElement('input', 'collection-memory-input');
  placeInput.type = 'text';
  placeInput.maxLength = 120;
  placeInput.placeholder = 'Gallery, exhibition or city';
  placeInput.value = existingMemory.place || '';
  const placeSave = makeElement('button', 'collection-memory-save', 'Save place');
  placeSave.type = 'button';
  const placeHint = makeElement('span', 'collection-memory-hint', 'Optional. Only included when you share your Art Trail.');
  placeSave.addEventListener('click', () => {
    persistTrailMemory(workId, placeInput.value);
    const place = placeInput.value.trim();
    placeToggle.textContent = place ? 'Edit where you found it' : 'Add a place';
    placeEditor.hidden = true;
    let placeLine = body.querySelector('.collection-card-place');
    if (place) {
      if (!placeLine) { placeLine = makeElement('p', 'collection-card-place'); date.after(placeLine); }
      placeLine.textContent = `Found at ${place}`;
    } else if (placeLine) placeLine.remove();
    updateArtTrail(worksFromLocal());
  });
  placeToggle.addEventListener('click', () => {
    placeEditor.hidden = !placeEditor.hidden;
    if (!placeEditor.hidden) placeInput.focus();
  });
  placeEditor.append(placeInput, placeSave, placeHint);
  memoryArea.append(placeToggle, placeEditor);

  const savedPlace = String(existingMemory.place || '').trim();
  const savedPlaceLine = savedPlace ? makeElement('p', 'collection-card-place', `Found at ${savedPlace}`) : null;

  const noteArea = makeElement('div', 'collection-note-area');
  const noteToggle = makeElement('button', 'collection-note-toggle', getNotes()[workId] ? 'Edit your note' : 'Add a note');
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
    noteToggle.textContent = getNotes()[workId] ? 'Edit your note' : 'Add a note';
    noteEditor.hidden = true;
  });
  noteToggle.addEventListener('click', () => {
    noteEditor.hidden = !noteEditor.hidden;
    if (!noteEditor.hidden) noteInput.focus();
  });
  noteEditor.append(noteInput, noteSave, noteHint);
  noteArea.append(noteToggle, noteEditor);

  body.append(top, title, artist, date);
  if (savedPlaceLine) body.appendChild(savedPlaceLine);
  body.append(actions, memoryArea, noteArea);
  card.append(artLink, body);
  return card;
}

function worksFromLocal() {
  const unlockedSet = new Set(getUnlockedIds());
  return allWorks.filter(work => unlockedSet.has(String(work.id)));
}

function updateArtTrail(works) {
  if (!trailArtworkGrid || !trailDiscoveryCount || !trailPlaceCount) return;
  const memories = getTrailMemories();
  const places = Object.values(memories).filter(item => item && typeof item.place === 'string' && item.place.trim());
  trailDiscoveryCount.textContent = String(works.length);
  trailPlaceCount.textContent = String(places.length);
  if (shareTrailButton) shareTrailButton.disabled = works.length === 0;
  trailArtworkGrid.replaceChildren();
  const previews = works.slice(0, 4);
  if (!previews.length) {
    const empty = makeElement('div', 'art-trail-empty-tile');
    const mark = makeElement('img');
    mark.src = 'logo.svg';
    mark.alt = '';
    empty.append(mark, makeElement('span', '', 'Your discoveries will find a place here.'));
    trailArtworkGrid.appendChild(empty);
    return;
  }
  previews.forEach((work, index) => {
    const tile = makeElement('a', `art-trail-preview-tile art-trail-preview-${index + 1}`);
    tile.href = `art.html?id=${encodeURIComponent(work.id)}&owned=true`;
    tile.setAttribute('aria-label', `Revisit ${work.title || 'this artwork'}`);
    if (work.coverImageUrl) {
      const image = makeElement('img');
      image.src = work.coverImageUrl;
      image.alt = work.title || 'Collected artwork';
      image.loading = 'lazy';
      tile.appendChild(image);
    }
    tile.appendChild(makeElement('span', '', work.title || 'Collected artwork'));
    trailArtworkGrid.appendChild(tile);
  });
}

async function createTrailShareImage(works) {
  const width = 1080;
  const height = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Image sharing is not available in this browser.');

  ctx.fillStyle = '#F3F1E9';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#292EFF';
  ctx.fillRect(0, 0, 18, height);
  ctx.fillStyle = '#19191C';
  ctx.font = '700 46px "DM Sans", Arial, sans-serif';
  ctx.fillText('gesso.', 76, 106);
  ctx.font = '700 18px "Space Grotesk", Arial, sans-serif';
  ctx.fillStyle = '#292EFF';
  ctx.fillText('MY ART TRAIL', 76, 160);
  ctx.fillStyle = '#19191C';
  ctx.font = '64px "DM Serif Display", Georgia, serif';
  ctx.fillText('Collected moments.', 76, 248);
  ctx.fillStyle = '#292EFF';
  ctx.font = 'italic 64px "DM Serif Display", Georgia, serif';
  ctx.fillText('Not just things.', 76, 318);
  ctx.fillStyle = '#686970';
  ctx.font = '24px "DM Sans", Arial, sans-serif';
  ctx.fillText(`${works.length} ${works.length === 1 ? 'discovery' : 'discoveries'} · kept on Gesso`, 76, 370);

  const slots = [
    { x: 76, y: 430, w: 445, h: 365 },
    { x: 555, y: 430, w: 445, h: 365 },
    { x: 76, y: 825, w: 445, h: 300 },
    { x: 555, y: 825, w: 445, h: 300 }
  ];
  const drawCover = async (work, slot) => {
    ctx.save();
    ctx.fillStyle = '#E2E1D8';
    ctx.fillRect(slot.x, slot.y, slot.w, slot.h);
    if (work.coverImageUrl) {
      try {
        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.src = work.coverImageUrl;
        await image.decode();
        const scale = Math.max(slot.w / image.naturalWidth, slot.h / image.naturalHeight);
        const sw = slot.w / scale;
        const sh = slot.h / scale;
        const sx = (image.naturalWidth - sw) / 2;
        const sy = (image.naturalHeight - sh) / 2;
        ctx.drawImage(image, sx, sy, sw, sh, slot.x, slot.y, slot.w, slot.h);
      } catch (error) {
        ctx.fillStyle = '#292EFF';
        ctx.fillRect(slot.x, slot.y, slot.w, slot.h);
        ctx.fillStyle = '#D9F04A';
        ctx.font = '700 30px "Space Grotesk", Arial, sans-serif';
        ctx.fillText('ARTWORK', slot.x + 28, slot.y + 54);
      }
    }
    ctx.fillStyle = 'rgba(25,25,28,.78)';
    ctx.fillRect(slot.x, slot.y + slot.h - 76, slot.w, 76);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '600 23px "DM Sans", Arial, sans-serif';
    ctx.fillText(String(work.title || 'Collected artwork').slice(0, 30), slot.x + 22, slot.y + slot.h - 43);
    ctx.font = '17px "DM Sans", Arial, sans-serif';
    ctx.fillStyle = '#E7E7E7';
    ctx.fillText(String(work.artist || 'Independent artist').slice(0, 34), slot.x + 22, slot.y + slot.h - 17);
    ctx.restore();
  };
  await Promise.all(works.slice(0, 4).map((work, index) => drawCover(work, slots[index])));

  const places = [...new Set(Object.values(getTrailMemories()).map(item => item && item.place).filter(Boolean))].slice(0, 3);
  ctx.fillStyle = '#19191C';
  ctx.font = '600 21px "Space Grotesk", Arial, sans-serif';
  ctx.fillText(places.length ? places.join('  ·  ').slice(0, 70) : 'A collection of art I found along the way.', 76, 1200);
  ctx.fillStyle = '#292EFF';
  ctx.fillRect(76, 1240, 928, 4);
  ctx.fillStyle = '#19191C';
  ctx.font = '600 18px "Space Grotesk", Arial, sans-serif';
  ctx.fillText('DISCOVER. UNLOCK. COLLECT.', 76, 1295);

  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(new File([blob], 'my-gesso-art-trail.png', { type: 'image/png' })) : reject(new Error('Could not create the share image.')), 'image/png');
  });
}

if (shareTrailButton) {
  shareTrailButton.addEventListener('click', async () => {
    const works = worksFromLocal();
    if (!works.length) return;
    const original = shareTrailButton.textContent;
    shareTrailButton.disabled = true;
    shareTrailButton.textContent = 'Making your Art Trail…';
    try {
      const file = await createTrailShareImage(works);
      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'My Gesso Art Trail', text: 'A few things I found along the way.' });
      } else {
        const url = URL.createObjectURL(file);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'my-gesso-art-trail.png';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        saveFeedback.textContent = 'Your Art Trail image is ready to share.';
      }
    } catch (error) {
      if (error.name !== 'AbortError') {
        console.error('Could not share Art Trail:', error);
        saveFeedback.textContent = error.message || 'Your Art Trail could not be shared just now.';
      }
    } finally {
      shareTrailButton.disabled = false;
      shareTrailButton.textContent = original;
    }
  });
}

function renderCollection() {
  const unlockedIds = getUnlockedIds();
  const unlockedSet = new Set(unlockedIds);
  const works = allWorks.filter(work => unlockedSet.has(String(work.id)));
  updateCollectionStats(works);
  updateArtTrail(works);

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
    writeStorage('gesso_trail_memories', { ...getTrailMemories(), ...(data.trailMemories || {}) });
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
        notes: getNotes(),
        trailMemories: getTrailMemories()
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
