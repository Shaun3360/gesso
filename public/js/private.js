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
const sketchCard = document.getElementById('sketch-card');
const sketchGalleryHint = document.getElementById('sketch-gallery-hint');
const sketchGalleryCount = document.getElementById('sketch-gallery-count');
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
let resumeMoodAfterVoice = false;
let resumeMoodAfterVideo = false;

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
        <div class="save-modal-spark"><img src="logo.svg" alt="" width="38" height="38"></div>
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
  if (!moodToggle) return;
  const icon = isMoodPlaying
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6l-5 4H4Zm12-1a5 5 0 0 1 0 6m2-9a9 9 0 0 1 0 12"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6l-5 4H4Zm13-1 4 6m0-6-4 6"/></svg>';
  moodToggle.innerHTML = `${icon}<span class="sound-control-label">${isMoodPlaying ? 'Sound on' : 'Turn sound on'}</span>`;
  moodToggle.setAttribute('aria-label', isMoodPlaying ? 'Pause artist soundtrack' : 'Play artist soundtrack');
  moodToggle.setAttribute('aria-pressed', String(isMoodPlaying));
  moodToggle.title = isMoodPlaying ? 'Pause artist soundtrack' : 'Play artist soundtrack';
  moodToggle.classList.toggle('is-playing', isMoodPlaying);
  moodToggle.classList.toggle('needs-gesture', !isMoodPlaying);
}

async function startMoodSound() {
  if (!moodAudio || !moodAudio.src) return false;
  try {
    moodAudio.volume = 0.24;
    await moodAudio.play();
    isMoodPlaying = true;
    updateMoodButton();
    return true;
  } catch (error) {
    isMoodPlaying = false;
    updateMoodButton();
    console.info('The browser requires a visitor gesture before soundtrack playback.', error);
    return false;
  }
}

if (moodToggle) {
  moodToggle.addEventListener('click', async () => {
    if (!moodAudio || !moodAudio.src) return;
    if (isMoodPlaying) {
      moodAudio.pause();
      isMoodPlaying = false;
      updateMoodButton();
    } else {
      await startMoodSound();
    }
  });
}

function pauseMoodForForegroundMedia() {
  if (isMoodPlaying) {
    moodAudio.pause();
    isMoodPlaying = false;
    updateMoodButton();
    return true;
  }
  return false;
}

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
      sketchCard.hidden = false;
      noSketchMsg.hidden = true;
      const sketches = workData.sketchUrls.slice(0, 3);
      sketches.forEach((url, index) => {
        const figure = document.createElement('figure');
        figure.className = 'sketch-item';
        const openButton = document.createElement('button');
        openButton.type = 'button';
        openButton.className = 'sketch-open';
        openButton.setAttribute('aria-label', `Expand process image ${index + 1}`);
        const image = document.createElement('img');
        image.src = url;
        image.alt = `Process image ${index + 1} from the artist`;
        image.loading = 'lazy';
        image.decoding = 'async';
        image.addEventListener('load', () => image.classList.add('loaded'), { once: true });
        const captionText = Array.isArray(workData.sketchCaptions)
          ? String(workData.sketchCaptions[index] || '').trim()
          : '';
        openButton.appendChild(image);
        openButton.addEventListener('click', () => {
          document.getElementById('lightbox-img').src = url;
          document.getElementById('lightbox-caption').textContent = captionText;
          document.getElementById('lightbox').classList.add('open');
        });
        figure.appendChild(openButton);
        if (captionText) {
          const caption = document.createElement('figcaption');
          caption.className = 'sketch-caption';
          caption.textContent = captionText;
          figure.appendChild(caption);
        }
        sketchGallery.appendChild(figure);
      });
      if (sketchGalleryHint && sketches.length > 1) {
        sketchGalleryHint.hidden = false;
        const updateGalleryCount = () => {
          const first = sketchGallery.querySelector('.sketch-item');
          if (!first || !sketchGalleryCount) return;
          const step = first.getBoundingClientRect().width + 13;
          const active = Math.min(sketches.length, Math.max(1, Math.round(sketchGallery.scrollLeft / step) + 1));
          sketchGalleryCount.textContent = `${String(active).padStart(2, '0')} / ${String(sketches.length).padStart(2, '0')}`;
        };
        sketchGallery.addEventListener('scroll', updateGalleryCount, { passive: true });
        updateGalleryCount();
      }
    } else {
      sketchCard.hidden = true;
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
        document.getElementById('video-container').dataset.orientation = ratio < 0.9 ? 'portrait' : ratio <= 1.1 ? 'square' : 'landscape';
      }, { once: true });
      videoElement.addEventListener('play', () => { resumeMoodAfterVideo = pauseMoodForForegroundMedia(); });
      videoElement.addEventListener('pause', async () => {
        if (resumeMoodAfterVideo && !videoElement.ended) await startMoodSound();
      });
      videoElement.addEventListener('ended', async () => {
        if (resumeMoodAfterVideo) await startMoodSound();
      });
    }

    if (workData.moodAudioUrl) {
      moodAudio.src = workData.moodAudioUrl;
      moodToggle.hidden = false;
      updateMoodButton();
      // Start the artist's chosen atmosphere as the private layer opens.
      // Browsers may block audible autoplay; the discreet header control remains available.
      window.setTimeout(() => startMoodSound(), 180);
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
      resumeMoodAfterVoice = pauseMoodForForegroundMedia();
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
  if (resumeMoodAfterVoice) startMoodSound();
});
audioElement.addEventListener('pause', () => {
  if (resumeMoodAfterVoice && !audioElement.ended && !isVoicePlaying) startMoodSound();
});

loadPrivateLayer();
