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
const shareTrailDetails = document.getElementById('share-trail-details');
const syncStatus = document.getElementById('collection-sync-status');
const milestoneNextCopy = document.getElementById('milestone-next-copy');
const milestoneProgressFill = document.getElementById('milestone-progress-fill');

try {
  const savedEmail = localStorage.getItem('gesso_buyer_email') || localStorage.getItem('gesso_receipt_email') || '';
  if (savedEmail && saveForm) saveForm.querySelector('input').value = savedEmail;
} catch (_) {}

let allWorks = [];
let currentFilter = 'all';
let searchTerm = '';
let cloudCollectionReady = false;
let cloudSyncTimer = null;
let cloudSyncInFlight = false;
let cloudSyncQueued = false;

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
  return Array.isArray(value) ? [...new Set(value.map(String))] : [];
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

function makeElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setSyncStatus(message, state = '') {
  if (!syncStatus) return;
  syncStatus.textContent = message;
  syncStatus.dataset.state = state;
}

function queueCloudSync() {
  writeStorage('gesso_collector_preferences_dirty', true);
  if (!cloudCollectionReady) {
    setSyncStatus('Saved on this device. Email yourself a private link to keep it across devices.');
    return;
  }
  if (cloudSyncTimer) window.clearTimeout(cloudSyncTimer);
  setSyncStatus('Changes saved on this device…', 'pending');
  cloudSyncTimer = window.setTimeout(syncCloudPreferences, 450);
}

async function syncCloudPreferences() {
  if (!cloudCollectionReady) return;
  if (cloudSyncInFlight) {
    cloudSyncQueued = true;
    return;
  }

  cloudSyncInFlight = true;
  cloudSyncQueued = false;
  try {
    const response = await fetch('/api/collector/preferences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        unlockedIds: getUnlockedIds(),
        favouriteIds: getFavourites(),
        notes: getNotes(),
        trailMemories: getTrailMemories()
      })
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) {
      cloudCollectionReady = false;
      setSyncStatus('Your cloud session has expired. Email yourself a fresh collection link.', 'warning');
      return;
    }
    if (!response.ok) throw new Error(data.error || 'Cloud sync could not be completed.');
    writeStorage('gesso_collector_preferences_dirty', false);
    setSyncStatus('Synced across your devices.', 'success');
  } catch (error) {
    console.warn('Collector preferences were not synced:', error);
    setSyncStatus('Saved on this device. Cloud sync will retry when you make another change.', 'warning');
  } finally {
    cloudSyncInFlight = false;
    if (cloudSyncQueued) syncCloudPreferences();
  }
}

function getUniquePlaces(works = worksFromLocal()) {
  const memories = getTrailMemories();
  const seen = new Set();
  const unique = [];
  works.forEach(work => {
    const place = String(memories[String(work.id)]?.place || '').trim();
    const key = place.toLocaleLowerCase();
    if (place && !seen.has(key)) {
      seen.add(key);
      unique.push(place);
    }
  });
  return unique;
}

function persistTrailMemory(workId, place, memory) {
  const memories = getTrailMemories();
  const normalizedPlace = String(place || '').trim().slice(0, 120);
  const normalizedMemory = String(memory || '').trim().slice(0, 280);
  if (normalizedPlace || normalizedMemory) {
    memories[String(workId)] = { place: normalizedPlace, memory: normalizedMemory };
  } else {
    delete memories[String(workId)];
  }
  writeStorage('gesso_trail_memories', memories);
  queueCloudSync();
}

function persistNote(workId, text) {
  const notes = getNotes();
  const normalized = String(text || '').trim().slice(0, 500);
  if (normalized) notes[String(workId)] = normalized;
  else delete notes[String(workId)];
  writeStorage('gesso_collector_notes', notes);
  queueCloudSync();
}

function formatCollectedDate(workId) {
  const dateValue = getCollectedDates()[String(workId)];
  if (!dateValue) return 'In your collection';
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) return 'In your collection';
  return `Added ${new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(date)}`;
}

function sortCollectedWorks(works) {
  const dates = getCollectedDates();
  return [...works].sort((a, b) => {
    const dateA = dates[String(a.id)] ? new Date(dates[String(a.id)]).getTime() : 0;
    const dateB = dates[String(b.id)] ? new Date(dates[String(b.id)]).getTime() : 0;
    if (dateA && dateB && dateA !== dateB) return dateB - dateA;
    return 0;
  });
}

function worksFromLocal() {
  const unlockedSet = new Set(getUnlockedIds());
  return sortCollectedWorks(allWorks.filter(work => unlockedSet.has(String(work.id))));
}

function updateCollectionStats(works) {
  if (countEl) countEl.textContent = String(works.length);
  if (artistCountEl) {
    const artists = new Set(works.map(work => String(work.artistId || work.artist || '').trim()).filter(Boolean));
    artistCountEl.textContent = String(artists.size);
  }
}

function updateMilestones(works) {
  const count = works.length;
  const thresholds = [1, 3, 5];
  document.querySelectorAll('[data-milestone]').forEach(step => {
    const threshold = Number(step.dataset.milestone);
    step.classList.toggle('is-earned', count >= threshold);
    step.setAttribute('aria-label', `${step.querySelector('strong')?.textContent || 'Milestone'}${count >= threshold ? ', achieved' : ', not yet achieved'}`);
  });

  if (milestoneProgressFill) milestoneProgressFill.style.width = `${Math.min(100, (count / 5) * 100)}%`;
  if (milestoneNextCopy) {
    if (count < 1) milestoneNextCopy.textContent = 'Your first discovery is waiting.';
    else if (count < 3) milestoneNextCopy.textContent = `${3 - count} more ${3 - count === 1 ? 'discovery' : 'discoveries'} to your Curious Eye.`;
    else if (count < 5) milestoneNextCopy.textContent = `${5 - count} more ${5 - count === 1 ? 'discovery' : 'discoveries'} to your Collector's Eye.`;
    else milestoneNextCopy.textContent = 'Your Collector’s Eye is in. Keep following your curiosity.';
  }
}

function createCollectionCard(work) {
  const workId = String(work.id);
  const card = makeElement('article', 'collection-card');
  const artStage = makeElement('div', 'collection-card-art-stage');
  const artLink = makeElement('a', 'collection-card-art');
  artLink.href = `art.html?id=${encodeURIComponent(workId)}&owned=true`;
  artLink.setAttribute('aria-label', `Revisit ${work.title || 'artwork'}`);

  if (work.coverImageUrl) {
    const image = makeElement('img');
    image.src = work.coverImageUrl;
    image.alt = `${work.title || 'Artwork'}${work.artist ? ` by ${work.artist}` : ''}`;
    image.loading = 'lazy';
    image.decoding = 'async';
    artLink.appendChild(image);
  } else {
    artLink.classList.add('collection-art-fallback');
    const fallbackMark = makeElement('span', 'collection-art-reveal-mark');
    const fallbackImage = makeElement('img');
    fallbackImage.src = 'logo.svg';
    fallbackImage.alt = '';
    fallbackMark.appendChild(fallbackImage);
    artLink.appendChild(fallbackMark);
  }

  artLink.appendChild(makeElement('span', 'collection-card-ribbon', 'UNLOCKED ON GESSO'));

  const isFavourite = getFavourites().includes(workId);
  const favouriteButton = makeElement('button', `favourite-button${isFavourite ? ' is-favourite' : ''}`);
  favouriteButton.type = 'button';
  favouriteButton.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.8 8.7c0 5.2-8.8 10.4-8.8 10.4S3.2 13.9 3.2 8.7a4.1 4.1 0 0 1 7.8-1.7 4.1 4.1 0 0 1 7.8 1.7Z"/></svg>';
  favouriteButton.setAttribute('aria-label', isFavourite ? 'Remove from favourites' : 'Add to favourites');
  favouriteButton.setAttribute('aria-pressed', String(isFavourite));
  favouriteButton.addEventListener('click', () => {
    const favourites = getFavourites();
    const next = favourites.includes(workId) ? favourites.filter(item => item !== workId) : [...favourites, workId];
    writeStorage('gesso_favourites', next);
    queueCloudSync();
    renderCollection();
  });

  artStage.append(artLink, favouriteButton);

  const body = makeElement('div', 'collection-card-body');
  const top = makeElement('div', 'collection-card-top');
  top.append(
    makeElement('span', 'collection-card-medium', work.medium || 'Original artwork'),
    makeElement('span', 'collection-card-mark', 'GESSO')
  );
  const title = makeElement('h3', '', work.title || 'Untitled artwork');
  const artist = makeElement('p', 'collection-card-artist', `by ${work.artist || 'an independent artist'}`);
  const date = makeElement('p', 'collection-card-date', formatCollectedDate(workId));

  const existingMemory = getTrailMemories()[workId] && typeof getTrailMemories()[workId] === 'object' ? getTrailMemories()[workId] : {};
  const placeLine = makeElement('p', 'collection-card-place');
  const memoryLine = makeElement('p', 'collection-card-trail-memory');
  if (existingMemory.place) placeLine.textContent = `Found at ${existingMemory.place}`;
  if (existingMemory.memory) memoryLine.textContent = `“${existingMemory.memory}”`;
  placeLine.hidden = !existingMemory.place;
  memoryLine.hidden = !existingMemory.memory;

  const actions = makeElement('div', 'collection-card-actions');
  const openLink = makeElement('a', 'collection-open-link', 'Revisit the story');
  openLink.href = `art.html?id=${encodeURIComponent(workId)}&owned=true`;
  const openArrow = makeElement('span', 'collection-open-arrow', '↗');
  openLink.appendChild(openArrow);
  actions.appendChild(openLink);

  const memoryArea = makeElement('div', 'collection-memory-area');
  const memoryToggle = makeElement('button', 'collection-memory-toggle', (existingMemory.place || existingMemory.memory) ? 'Edit visit memory' : 'Add a visit memory');
  memoryToggle.type = 'button';
  const memoryEditor = makeElement('div', 'collection-memory-editor');
  memoryEditor.hidden = true;
  const placeLabel = makeElement('label', 'collection-editor-label', 'Where did you find it?');
  const placeInput = makeElement('input', 'collection-memory-input');
  placeInput.type = 'text';
  placeInput.maxLength = 120;
  placeInput.placeholder = 'Gallery, exhibition or city';
  placeInput.value = existingMemory.place || '';
  placeLabel.appendChild(placeInput);
  const visitMemoryLabel = makeElement('label', 'collection-editor-label', 'A little moment to remember');
  const visitMemoryInput = makeElement('textarea', 'collection-memory-textarea');
  visitMemoryInput.maxLength = 280;
  visitMemoryInput.rows = 2;
  visitMemoryInput.placeholder = 'Who were you with? What stayed with you?';
  visitMemoryInput.value = existingMemory.memory || '';
  visitMemoryLabel.appendChild(visitMemoryInput);
  const memorySave = makeElement('button', 'collection-memory-save', 'Save memory');
  memorySave.type = 'button';
  const memoryHint = makeElement('span', 'collection-memory-hint', 'Optional. Private until you choose to include it in your Art Trail.');
  memorySave.addEventListener('click', () => {
    persistTrailMemory(workId, placeInput.value, visitMemoryInput.value);
    const saved = getTrailMemories()[workId] || {};
    placeLine.textContent = saved.place ? `Found at ${saved.place}` : '';
    placeLine.hidden = !saved.place;
    memoryLine.textContent = saved.memory ? `“${saved.memory}”` : '';
    memoryLine.hidden = !saved.memory;
    memoryToggle.textContent = (saved.place || saved.memory) ? 'Edit visit memory' : 'Add a visit memory';
    memoryEditor.hidden = true;
    updateArtTrail(worksFromLocal());
  });
  memoryToggle.addEventListener('click', () => {
    memoryEditor.hidden = !memoryEditor.hidden;
    if (!memoryEditor.hidden) placeInput.focus();
  });
  memoryEditor.append(placeLabel, visitMemoryLabel, memorySave, memoryHint);
  memoryArea.append(memoryToggle, memoryEditor);

  const noteArea = makeElement('div', 'collection-note-area');
  const existingNote = getNotes()[workId] || '';
  const noteToggle = makeElement('button', 'collection-note-toggle', existingNote ? 'Edit private note' : 'Add a private note');
  noteToggle.type = 'button';
  const noteEditor = makeElement('div', 'collection-note-editor');
  noteEditor.hidden = true;
  const noteInput = makeElement('textarea', 'collection-note-input');
  noteInput.maxLength = 500;
  noteInput.rows = 3;
  noteInput.placeholder = 'A thought just for you…';
  noteInput.value = existingNote;
  const noteSave = makeElement('button', 'collection-note-save', 'Save private note');
  noteSave.type = 'button';
  const noteHint = makeElement('span', 'collection-note-hint', 'Private to your collection. Never included in a share card.');
  noteSave.addEventListener('click', () => {
    persistNote(workId, noteInput.value);
    noteToggle.textContent = getNotes()[workId] ? 'Edit private note' : 'Add a private note';
    noteEditor.hidden = true;
  });
  noteToggle.addEventListener('click', () => {
    noteEditor.hidden = !noteEditor.hidden;
    if (!noteEditor.hidden) noteInput.focus();
  });
  noteEditor.append(noteInput, noteSave, noteHint);
  noteArea.append(noteToggle, noteEditor);

  body.append(top, title, artist, date, placeLine, memoryLine, actions, memoryArea, noteArea);
  card.append(artStage, body);
  return card;
}

function updateArtTrail(works) {
  if (!trailArtworkGrid || !trailDiscoveryCount || !trailPlaceCount) return;
  const places = getUniquePlaces(works);
  trailDiscoveryCount.textContent = String(works.length);
  trailPlaceCount.textContent = String(places.length);
  if (shareTrailButton) shareTrailButton.disabled = works.length === 0;
  if (shareTrailDetails) shareTrailDetails.disabled = works.length === 0 || (!places.length && !works.some(work => getTrailMemories()[String(work.id)]?.memory));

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

function drawRoundedImage(ctx, image, slot, radius = 12) {
  const scale = Math.max(slot.w / image.naturalWidth, slot.h / image.naturalHeight);
  const sourceWidth = slot.w / scale;
  const sourceHeight = slot.h / scale;
  const sx = (image.naturalWidth - sourceWidth) / 2;
  const sy = (image.naturalHeight - sourceHeight) / 2;
  ctx.save();
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') ctx.roundRect(slot.x, slot.y, slot.w, slot.h, radius);
  else ctx.rect(slot.x, slot.y, slot.w, slot.h);
  ctx.clip();
  ctx.drawImage(image, sx, sy, sourceWidth, sourceHeight, slot.x, slot.y, slot.w, slot.h);
  ctx.restore();
}

function drawShareCardLabel(ctx, work, slot) {
  const labelHeight = 70;
  ctx.fillStyle = 'rgba(25,25,28,.82)';
  ctx.fillRect(slot.x, slot.y + slot.h - labelHeight, slot.w, labelHeight);
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '600 21px "DM Sans", Arial, sans-serif';
  ctx.fillText(String(work.title || 'Collected artwork').slice(0, 29), slot.x + 18, slot.y + slot.h - 40, slot.w - 36);
  ctx.font = '16px "DM Sans", Arial, sans-serif';
  ctx.fillStyle = '#E7E7E7';
  ctx.fillText(String(work.artist || 'Independent artist').slice(0, 32), slot.x + 18, slot.y + slot.h - 17, slot.w - 36);
}

async function createTrailShareImage(works, includeDetails) {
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
  ctx.font = '700 48px "DM Sans", Arial, sans-serif';
  ctx.fillText('gesso.', 76, 102);
  ctx.fillStyle = '#292EFF';
  ctx.font = '700 18px "Space Grotesk", Arial, sans-serif';
  ctx.fillText('MY ART TRAIL', 76, 158);
  ctx.fillStyle = '#19191C';
  ctx.font = '64px "DM Serif Display", Georgia, serif';
  ctx.fillText('Collected moments.', 76, 244);
  ctx.fillStyle = '#292EFF';
  ctx.font = 'italic 64px "DM Serif Display", Georgia, serif';
  ctx.fillText('Not just things.', 76, 314);
  ctx.fillStyle = '#686970';
  ctx.font = '24px "DM Sans", Arial, sans-serif';
  ctx.fillText(`${works.length} ${works.length === 1 ? 'discovery' : 'discoveries'} · kept on Gesso`, 76, 366);

  const slots = [
    { x: 76, y: 414, w: 430, h: 330, angle: -2.8 },
    { x: 560, y: 414, w: 430, h: 330, angle: 2.5 },
    { x: 76, y: 778, w: 430, h: 300, angle: 2.2 },
    { x: 560, y: 778, w: 430, h: 300, angle: -2.5 }
  ];

  const drawCover = async (work, slot, index) => {
    ctx.save();
    const centerX = slot.x + slot.w / 2;
    const centerY = slot.y + slot.h / 2;
    ctx.translate(centerX, centerY);
    ctx.rotate(slot.angle * Math.PI / 180);
    ctx.shadowColor = 'rgba(25,25,28,.16)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 9;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(-slot.w / 2 - 10, -slot.h / 2 - 10, slot.w + 20, slot.h + 20);
    ctx.shadowColor = 'transparent';
    ctx.fillStyle = '#E1E2E4';
    ctx.fillRect(-slot.w / 2, -slot.h / 2, slot.w, slot.h);
    ctx.restore();

    if (work.coverImageUrl) {
      try {
        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.src = work.coverImageUrl;
        await image.decode();
        ctx.save();
        ctx.translate(centerX, centerY);
        ctx.rotate(slot.angle * Math.PI / 180);
        drawRoundedImage(ctx, image, { x: -slot.w / 2, y: -slot.h / 2, w: slot.w, h: slot.h }, 2);
        drawShareCardLabel(ctx, work, { x: -slot.w / 2, y: -slot.h / 2, w: slot.w, h: slot.h });
        ctx.restore();
      } catch (error) {
        ctx.save();
        ctx.translate(centerX, centerY);
        ctx.rotate(slot.angle * Math.PI / 180);
        ctx.fillStyle = '#292EFF';
        ctx.fillRect(-slot.w / 2, -slot.h / 2, slot.w, slot.h);
        ctx.fillStyle = '#D9F04A';
        ctx.font = '700 25px "Space Grotesk", Arial, sans-serif';
        ctx.fillText('GESSO DISCOVERY', -slot.w / 2 + 24, -slot.h / 2 + 44);
        drawShareCardLabel(ctx, work, { x: -slot.w / 2, y: -slot.h / 2, w: slot.w, h: slot.h });
        ctx.restore();
      }
    } else {
      ctx.save();
      ctx.translate(centerX, centerY);
      ctx.rotate(slot.angle * Math.PI / 180);
      drawShareCardLabel(ctx, work, { x: -slot.w / 2, y: -slot.h / 2, w: slot.w, h: slot.h });
      ctx.restore();
    }
  };

  await Promise.all(works.slice(0, 4).map((work, index) => drawCover(work, slots[index], index)));

  if (works.length > 4) {
    ctx.fillStyle = '#D9F04A';
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') ctx.roundRect(810, 1018, 180, 66, 33);
    else ctx.rect(810, 1018, 180, 66);
    ctx.fill();
    ctx.fillStyle = '#19191C';
    ctx.font = '700 23px "Space Grotesk", Arial, sans-serif';
    ctx.fillText(`+${works.length - 4} MORE`, 834, 1059);
  }

  ctx.fillStyle = '#19191C';
  ctx.font = '600 22px "Space Grotesk", Arial, sans-serif';
  if (includeDetails) {
    const places = getUniquePlaces(works).slice(0, 3);
    const memory = works.map(work => getTrailMemories()[String(work.id)]?.memory).find(Boolean);
    const details = places.length ? places.join('  ·  ') : 'A few things I found along the way.';
    ctx.fillText(details.slice(0, 70), 76, 1170, 928);
    if (memory) {
      ctx.fillStyle = '#686970';
      ctx.font = 'italic 21px "DM Serif Display", Georgia, serif';
      ctx.fillText(`“${memory.slice(0, 76)}”`, 76, 1208, 928);
    }
  } else {
    ctx.fillStyle = '#686970';
    ctx.font = '22px "DM Sans", Arial, sans-serif';
    ctx.fillText('A few things I found along the way.', 76, 1190);
  }
  ctx.fillStyle = '#292EFF';
  ctx.fillRect(76, 1240, 928, 5);
  ctx.fillStyle = '#19191C';
  ctx.font = '700 18px "Space Grotesk", Arial, sans-serif';
  ctx.fillText('DISCOVER. UNLOCK. COLLECT.', 76, 1295);

  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(blob => blob ? resolve(new File([blob], 'my-gesso-art-trail.png', { type: 'image/png' })) : reject(new Error('Could not create the share image.')), 'image/png');
    } catch (error) {
      reject(new Error('One of the artwork images could not be added to the share card. Try again or use a different artwork.'));
    }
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
      const file = await createTrailShareImage(works, Boolean(shareTrailDetails?.checked));
      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'My Gesso Art Trail', text: 'A few things I found along the way.' });
      } else {
        const url = URL.createObjectURL(file);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'my-gesso-art-trail.png';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        if (saveFeedback) saveFeedback.textContent = 'Your Art Trail image is ready to share.';
      }
    } catch (error) {
      if (error.name !== 'AbortError') {
        console.error('Could not share Art Trail:', error);
        if (saveFeedback) saveFeedback.textContent = error.message || 'Your Art Trail could not be shared just now.';
      }
    } finally {
      shareTrailButton.disabled = false;
      shareTrailButton.textContent = original;
    }
  });
}

function renderCollection() {
  const works = worksFromLocal();
  updateCollectionStats(works);
  updateMilestones(works);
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
    const needle = searchTerm.toLocaleLowerCase();
    visible = visible.filter(work => `${work.title || ''} ${work.artist || ''} ${work.medium || ''}`.toLocaleLowerCase().includes(needle));
  }

  collectionGrid.replaceChildren();
  visible.forEach(work => collectionGrid.appendChild(createCollectionCard(work)));
  noResults.hidden = visible.length > 0;
}

async function recoverCloudCollection() {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('token');
  const endpoint = token
    ? `/api/recover-collection?token=${encodeURIComponent(token)}`
    : '/api/collector/session';

  try {
    const response = await fetch(endpoint, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin'
    });
    if (!token && response.status === 401) return;
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not restore this collection.');

    // Keep local edits that have not reached the cloud yet; otherwise restore
    // the server snapshot as the source of truth for this collector session.
    const localDirty = readStorage('gesso_collector_preferences_dirty', false) === true;
    const localUnlockedIds = getUnlockedIds();
    const cloudUnlockedSet = new Set((data.unlockedIds || []).map(String));
    const hasNewLocalDiscoveries = localUnlockedIds.some(id => !cloudUnlockedSet.has(id));
    const mergedIds = [...new Set([...localUnlockedIds, ...(data.unlockedIds || []).map(String)])];
    writeStorage('gesso_collection', mergedIds);
    if (!localDirty) {
      writeStorage('gesso_favourites', (data.favouriteIds || []).map(String));
      writeStorage('gesso_collector_notes', data.notes && typeof data.notes === 'object' ? data.notes : {});
      writeStorage('gesso_trail_memories', data.trailMemories && typeof data.trailMemories === 'object' ? data.trailMemories : {});
    }
    try { localStorage.setItem('gesso_buyer_email', data.email || ''); } catch (_) {}
    cloudCollectionReady = true;
    if (token) window.history.replaceState({}, document.title, 'collection.html');
    if (saveFeedback && token) saveFeedback.textContent = 'Your collection is back. Your discoveries are waiting.';
    if (saveForm) saveForm.querySelector('input').value = data.email || '';
    if (localDirty || hasNewLocalDiscoveries) {
      writeStorage('gesso_collector_preferences_dirty', true);
      syncCloudPreferences();
    } else {
      setSyncStatus('Your collection is synced. New notes and memories will follow you across devices.', 'success');
    }
  } catch (error) {
    console.warn('Collection recovery was not completed:', error);
    if (token && saveFeedback) saveFeedback.textContent = error.message;
    if (token) window.history.replaceState({}, document.title, 'collection.html');
  }
}
async function loadCollection() {
  try {
    await recoverCloudCollection();
    const response = await fetch('/api/works', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Could not load artwork (${response.status})`);
    allWorks = await response.json();
    try {
      const archivedResponse = await fetch('/api/collector/works', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ ids: getUnlockedIds() })
      });
      if (archivedResponse.ok) {
        const archivedWorks = await archivedResponse.json();
        const byId = new Map(allWorks.map(work => [String(work.id), work]));
        archivedWorks.forEach(work => byId.set(String(work.id), work));
        allWorks = [...byId.values()];
      }
    } catch (archiveError) {
      console.warn('Archived discoveries could not be loaded:', archiveError);
    }
    renderCollection();
    if (!cloudCollectionReady) setSyncStatus('Saved on this device. Email yourself a private link to keep it across devices.');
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

if (searchInput) {
  searchInput.addEventListener('input', () => {
    searchTerm = searchInput.value.trim();
    renderCollection();
  });
}

if (saveForm) {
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
      writeStorage('gesso_collector_preferences_dirty', false);
      saveFeedback.textContent = 'Check your email and open your private link. Your collection will then sync across devices.';
    } catch (error) {
      console.error(error);
      saveFeedback.textContent = error.message;
    } finally {
      button.disabled = false;
      button.textContent = 'Save my collection ↗';
    }
  });
}

loadCollection();
