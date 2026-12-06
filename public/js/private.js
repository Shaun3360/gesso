const waveform = document.getElementById('waveform');
const playBtn = document.getElementById('play');
const audioElement = document.getElementById('audio-element');
const sketchGallery = document.getElementById('sketch-gallery');
const noSketchMsg = document.getElementById('no-sketch-msg');
const voiceCard = document.getElementById('voice-card');
const videoCard = document.getElementById('video-card');
const videoElement = document.getElementById('process-video');
const moodAudio = document.getElementById('mood-audio');
const moodToggle = document.getElementById('mood-toggle');
const moodRow = document.getElementById('mood-row');
const saveModal = document.getElementById('save-modal');
const saveForm = document.getElementById('save-cloud-form');
const saveTrigger = document.getElementById('save-trigger');
const skipSaveButtons = [document.getElementById('skip-save-btn'), document.getElementById('skip-save-btn-bottom')];
const cloudEmailInput = document.getElementById('cloud-email');
if (cloudEmailInput) {
  try {
    cloudEmailInput.value = localStorage.getItem('gesso_buyer_email') || localStorage.getItem('gesso_receipt_email') || '';
  } catch (_) {}
}
const params = new URLSearchParams(window.location.search);
const currentWorkId = params.get('id');
let isMoodPlaying = false;
let isVoicePlaying = false;

function readCollection() {
  try {
    const value = JSON.parse(localStorage.getItem('gesso_collection'));
    return Array.isArray(value) ? value.map(String) : [];
  } catch { return []; }
}

function addToCollection(id) {
  const collection = readCollection();
  const workId = String(id);
  if (!collection.includes(workId)) {
    collection.push(workId);
    localStorage.setItem('gesso_collection', JSON.stringify(collection));
  }
  try {
    const dates = JSON.parse(localStorage.getItem('gesso_collected_dates') || '{}');
    if (!dates[workId]) {
      dates[workId] = new Date().toISOString();
      localStorage.setItem('gesso_collected_dates', JSON.stringify(dates));
    }
  } catch (error) {
    console.warn('Could not save collection date:', error);
  }
}

function setByline(workData) {
  const byline = document.getElementById('dynamic-byline');
  byline.replaceChildren();
  if (workData.artistId) {
    const link = document.createElement('a');
    link.href = `artist.html?id=${encodeURIComponent(workData.artistId)}`;
    link.textContent = workData.artist || 'Independent artist';
    byline.appendChild(link);
  } else byline.textContent = workData.artist || 'Independent artist';
  if (workData.medium) byline.appendChild(document.createTextNode(` · ${workData.medium}`));
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return 'Artist voice';
  const minutes = Math.floor(seconds / 60);
  const remaining = Math.floor(seconds % 60).toString().padStart(2, '0');
  return `${minutes}:${remaining}`;
}

function showSaveModal() {
  saveModal.classList.add('open');
  window.setTimeout(() => document.getElementById('cloud-email').focus(), 100);
}

saveTrigger.addEventListener('click', showSaveModal);
skipSaveButtons.forEach(button => button.addEventListener('click', () => saveModal.classList.remove('open')));
saveModal.addEventListener('click', event => { if (event.target === saveModal) saveModal.classList.remove('open'); });

if (saveForm) {
  saveForm.addEventListener('submit', async event => {
    event.preventDefault();
    const email = document.getElementById('cloud-email').value.trim();
    const button = saveForm.querySelector('button[type="submit"]');
    const feedback = document.getElementById('cloud-feedback');
    if (feedback) feedback.textContent = 'Sending your private collection link…';
    button.disabled = true;
    button.textContent = 'Sending your link…';
    try {
      const response = await fetch('/api/save-collection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          email,
          unlockedIds: readCollection(),
          favouriteIds: (() => { try { return JSON.parse(localStorage.getItem('gesso_favourites') || '[]'); } catch { return []; } })(),
          notes: (() => { try { return JSON.parse(localStorage.getItem('gesso_collector_notes') || '{}'); } catch { return {}; } })()
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not save the collection');
      localStorage.setItem('gesso_buyer_email', email);
      saveModal.querySelector('.gesso-save-modal').innerHTML = `
        <div class="save-modal-spark">✳</div>
        <span class="section-kicker">ON ITS WAY</span>
        <h2>Keep the good things close.</h2>
        <p>We've sent a private link to <strong></strong>. Your collection will be waiting there.</p>
        <button class="button button-dark save-success-button" type="button">Back to the artwork</button>`;
      saveModal.querySelector('.gesso-save-modal strong').textContent = email;
      saveModal.querySelector('.save-success-button').addEventListener('click', () => saveModal.classList.remove('open'));
    } catch (error) {
      console.error('Could not save collection:', error);
      if (feedback) feedback.textContent = error.message || 'The link could not be sent. Please try again.';
      button.disabled = false;
      button.textContent = 'Try again ↗';
    }
  });
}

function updateMoodButton() {
  const icon = isMoodPlaying
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 5 11 7-11 7z"/></svg>';
  moodToggle.innerHTML = `${icon}<span>${isMoodPlaying ? 'Sound on' : 'Play sound'}</span>`;
  moodToggle.setAttribute('aria-pressed', String(isMoodPlaying));
  moodToggle.classList.toggle('active', isMoodPlaying);
}

moodToggle.addEventListener('click', async () => {
  try {
    if (isMoodPlaying) {
      moodAudio.pause();
      isMoodPlaying = false;
    } else {
      await moodAudio.play();
      isMoodPlaying = true;
    }
    updateMoodButton();
  } catch (error) {
    console.warn('Sound could not start:', error);
    moodToggle.textContent = 'Sound unavailable';
  }
});

function createWaveform() {
  waveform.replaceChildren();
  for (let i = 0; i < 36; i += 1) {
    const bar = document.createElement('span');
    bar.className = 'voice-wave-bar';
    bar.style.setProperty('--bar-height', `${22 + ((i * 17) % 65)}%`);
    bar.style.setProperty('--bar-delay', `${i * 0.035}s`);
    waveform.appendChild(bar);
  }
}

async function loadPrivateLayer() {
  if (!currentWorkId) {
    document.getElementById('dynamic-title').textContent = "We couldn't find this artwork.";
    document.getElementById('dynamic-byline').textContent = 'Return to Gesso and choose another piece.';
    return;
  }

  try {
    const response = await fetch(`/api/works/${encodeURIComponent(currentWorkId)}`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' }
    });
    if (response.status === 401) {
      window.location.replace(`/index.html?id=${encodeURIComponent(currentWorkId)}&locked=1`);
      return;
    }
    if (!response.ok) throw new Error(`The private layer could not be opened (${response.status})`);
    const workData = await response.json();
    if (!workData) throw new Error('Artwork data is missing');

    document.getElementById('dynamic-title').textContent = workData.title || 'Untitled artwork';
    document.title = `Gesso — ${workData.title || 'The private layer'}`;
    setByline(workData);
    addToCollection(currentWorkId);

    if (workData.coverImageUrl) {
      const cover = document.getElementById('private-cover-image');
      cover.src = workData.coverImageUrl;
      cover.alt = workData.title || 'Artwork';
      document.getElementById('private-cover-wrap').hidden = false;
    }

    if (workData.audioUrl) {
      voiceCard.hidden = false;
      audioElement.src = workData.audioUrl;
      createWaveform();
      audioElement.addEventListener('loadedmetadata', () => {
        document.getElementById('voice-duration').textContent = formatDuration(audioElement.duration);
      }, { once: true });
    }

    if (Array.isArray(workData.sketchUrls) && workData.sketchUrls.length > 0) {
      noSketchMsg.hidden = true;
      sketchGallery.classList.toggle('single', workData.sketchUrls.length === 1);
      workData.sketchUrls.slice(0, 3).forEach((url, index) => {
        const figure = document.createElement('figure');
        figure.className = 'sketch-item';
        const image = document.createElement('img');
        image.src = url;
        image.alt = `Process image ${index + 1} from the artist`;
        image.loading = 'lazy';
        image.decoding = 'async';
        image.addEventListener('click', () => {
          document.getElementById('lightbox-img').src = url;
          document.getElementById('lightbox-caption').textContent = workData.sketchCaptions?.[index] || '';
          document.getElementById('lightbox').classList.add('open');
        });
        image.addEventListener('load', () => image.classList.add('loaded'), { once: true });
        figure.appendChild(image);
        const captionText = workData.sketchCaptions?.[index]?.trim();
        if (captionText) {
          const caption = document.createElement('figcaption');
          caption.className = 'sketch-caption';
          caption.textContent = captionText;
          figure.appendChild(caption);
        }
        sketchGallery.appendChild(figure);
      });
    }

    if (workData.videoUrl) {
      videoElement.src = workData.videoUrl;
      videoCard.hidden = false;
      videoElement.addEventListener('loadedmetadata', () => {
        const width = videoElement.videoWidth;
        const height = videoElement.videoHeight;
        if (!width || !height) return;
        const ratio = width / height;
        videoElement.style.aspectRatio = `${width} / ${height}`;
        videoElement.classList.toggle('video-portrait', ratio < 0.9);
        videoElement.classList.toggle('video-square', ratio >= 0.9 && ratio <= 1.1);
        videoElement.classList.toggle('video-landscape', ratio > 1.1);
      }, { once: true });
    }

    if (workData.moodAudioUrl) {
      moodAudio.src = workData.moodAudioUrl;
      moodRow.hidden = false;
      updateMoodButton();
    }
  } catch (error) {
    console.error('Failed to load the private layer:', error);
    document.getElementById('dynamic-title').textContent = 'This story is taking a moment.';
    document.getElementById('dynamic-byline').textContent = 'Please return to the artwork page and try again.';
    document.querySelector('.private-content-grid').hidden = true;
    document.getElementById('private-cover-wrap').hidden = true;
  }
}

playBtn.addEventListener('click', async () => {
  if (!audioElement.src) return;
  try {
    if (isVoicePlaying) {
      audioElement.pause();
      isVoicePlaying = false;
    } else {
      await audioElement.play();
      isVoicePlaying = true;
    }
    playBtn.classList.toggle('playing', isVoicePlaying);
    playBtn.querySelector('.icon').innerHTML = isVoicePlaying
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 5 11 7-11 7z"/></svg>';
    playBtn.setAttribute('aria-label', isVoicePlaying ? 'Pause artist voice note' : 'Play artist voice note');
    waveform.classList.toggle('is-playing', isVoicePlaying);
  } catch (error) { console.warn('Voice note could not play:', error); }
});

audioElement.addEventListener('ended', () => {
  isVoicePlaying = false;
  playBtn.classList.remove('playing');
  playBtn.querySelector('.icon').innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 5 11 7-11 7z"/></svg>';
  playBtn.setAttribute('aria-label', 'Play artist voice note');
  waveform.classList.remove('is-playing');
});

loadPrivateLayer();
