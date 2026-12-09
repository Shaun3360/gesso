(() => {
  'use strict';

  const byId = (id) => document.getElementById(id);
  const waveform = byId('waveform');
  const playBtn = byId('play');
  const audioElement = byId('audio-element');
  const sketchGallery = byId('sketch-gallery');
  const voiceCard = byId('voice-card');
  const videoCard = byId('video-card');
  const videoElement = byId('process-video');
  const videoContainer = byId('video-container');
  const moodAudio = byId('mood-audio');
  const moodToggle = byId('mood-toggle');
  const sketchCard = byId('sketch-card');
  const sketchGalleryHint = byId('sketch-gallery-hint');
  const sketchGalleryInstruction = byId('sketch-gallery-instruction');
  const sketchGalleryCount = byId('sketch-gallery-count');
  const saveModal = byId('save-modal');
  const saveForm = byId('save-cloud-form');
  const saveTrigger = byId('save-trigger');
  const skipSaveButtons = [byId('skip-save-btn'), byId('skip-save-btn-bottom')].filter(Boolean);
  const cloudEmailInput = byId('cloud-email');
  const contentGrid = document.querySelector('.private-content-grid');
  const lightbox = byId('lightbox');
  const lightboxImage = byId('lightbox-img');
  const lightboxCaption = byId('lightbox-caption');
  const lightboxCounter = byId('lightbox-counter');
  const lightboxClose = byId('lightbox-close');
  const lightboxPrevious = byId('lightbox-prev');
  const lightboxNext = byId('lightbox-next');

  const params = new URLSearchParams(window.location.search);
  const currentWorkId = params.get('id');
  const state = {
    moodPlaying: false,
    voicePlaying: false,
    resumeMoodAfterVoice: false,
    resumeMoodAfterVideo: false,
    sketches: [],
    lightboxIndex: 0,
    lightboxOpener: null
  };

  function storageRead(key, fallback = null) {
    try {
      const value = localStorage.getItem(key);
      return value === null ? fallback : value;
    } catch (_) {
      return fallback;
    }
  }

  function storageWrite(key, value) {
    try { localStorage.setItem(key, value); } catch (_) { /* Private browsing may block storage. */ }
  }

  function storageReadJson(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      return value === null ? fallback : value;
    } catch (_) {
      return fallback;
    }
  }

  function readCollection() {
    const value = storageReadJson('gesso_collection', []);
    return Array.isArray(value) ? value.map(String) : [];
  }

  function addToCollection(id) {
    const workId = String(id);
    const collection = readCollection();
    if (!collection.includes(workId)) {
      collection.push(workId);
      storageWrite('gesso_collection', JSON.stringify(collection));
    }

    const dates = storageReadJson('gesso_collected_dates', {});
    if (dates && typeof dates === 'object' && !dates[workId]) {
      dates[workId] = new Date().toISOString();
      storageWrite('gesso_collected_dates', JSON.stringify(dates));
    }
  }

  function setByline(workData) {
    const byline = byId('dynamic-byline');
    if (!byline) return;
    byline.replaceChildren();
    if (workData.artistId) {
      const link = document.createElement('a');
      link.href = `artist.html?id=${encodeURIComponent(workData.artistId)}`;
      link.textContent = workData.artist || 'Independent artist';
      byline.appendChild(link);
    } else {
      byline.textContent = workData.artist || 'Independent artist';
    }
    if (workData.medium) byline.appendChild(document.createTextNode(` · ${workData.medium}`));
  }

  function formatDuration(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const minutes = Math.floor(seconds / 60);
    const remaining = Math.floor(seconds % 60).toString().padStart(2, '0');
    return `${minutes}:${remaining}`;
  }

  function addWaveform() {
    if (!waveform) return;
    waveform.replaceChildren();
    const fragment = document.createDocumentFragment();
    for (let index = 0; index < 42; index += 1) {
      const bar = document.createElement('span');
      bar.className = 'voice-wave-bar';
      bar.style.setProperty('--bar-height', `${22 + ((index * 17) % 65)}%`);
      bar.style.setProperty('--bar-delay', `${index * 0.028}s`);
      fragment.appendChild(bar);
    }
    waveform.appendChild(fragment);
  }

  function updateVoiceProgress() {
    if (!audioElement || !waveform) return;
    const duration = Number.isFinite(audioElement.duration) ? audioElement.duration : 0;
    const progress = duration > 0 ? audioElement.currentTime / duration : 0;
    const bars = [...waveform.children];
    bars.forEach((bar, index) => bar.classList.toggle('is-played', (index + 1) / bars.length <= progress));
    const currentTime = byId('voice-current-time');
    const durationLabel = byId('voice-duration');
    if (currentTime) currentTime.textContent = formatDuration(audioElement.currentTime || 0);
    if (durationLabel) durationLabel.textContent = formatDuration(duration);
  }

  function updateVoiceButton() {
    if (!playBtn) return;
    playBtn.classList.toggle('playing', state.voicePlaying);
    playBtn.setAttribute('aria-label', state.voicePlaying ? 'Pause artist voice note' : 'Play artist voice note');
    const icon = playBtn.querySelector('.icon');
    if (icon) {
      icon.innerHTML = state.voicePlaying
        ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 5 11 7-11 7z"/></svg>';
    }
    if (waveform) waveform.classList.toggle('is-playing', state.voicePlaying);
  }

  async function fadeAudioTo(audio, target, duration = 600) {
    if (!audio) return;
    const start = Number.isFinite(audio.volume) ? audio.volume : 0;
    const began = performance.now();
    return new Promise((resolve) => {
      const step = (now) => {
        const progress = Math.min(1, (now - began) / duration);
        audio.volume = Math.max(0, Math.min(1, start + (target - start) * progress));
        if (progress < 1) window.requestAnimationFrame(step);
        else resolve();
      };
      window.requestAnimationFrame(step);
    });
  }

  function updateMoodButton() {
    if (!moodToggle) return;
    const icon = state.moodPlaying
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6l-5 4H4Zm12-1a5 5 0 0 0 0 6m2-9a9 9 0 0 0 0 12"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6l-5 4H4Zm13-1 4 6m0-6-4 6"/></svg>';
    const label = state.moodPlaying ? 'Sound on' : 'Turn sound on';
    moodToggle.innerHTML = `${icon}<span class="sound-control-label">${label}</span>`;
    moodToggle.setAttribute('aria-label', state.moodPlaying ? 'Pause artist soundtrack' : 'Play artist soundtrack');
    moodToggle.setAttribute('aria-pressed', String(state.moodPlaying));
    moodToggle.title = state.moodPlaying ? 'Pause artist soundtrack' : 'Play artist soundtrack';
    moodToggle.classList.toggle('is-playing', state.moodPlaying);
    moodToggle.classList.toggle('needs-gesture', !state.moodPlaying);
  }

  async function startMoodSound({ userInitiated = false } = {}) {
    if (!moodAudio || !moodAudio.src) return false;
    if (!userInitiated && storageRead('gesso_sound_preference') === 'off') return false;
    if (state.moodPlaying && !moodAudio.paused) return true;

    try {
      moodAudio.volume = 0;
      await moodAudio.play();
      state.moodPlaying = true;
      updateMoodButton();
      await fadeAudioTo(moodAudio, 0.24, 850);
      return true;
    } catch (error) {
      state.moodPlaying = false;
      updateMoodButton();
      console.info('The browser requires a visitor gesture before soundtrack playback.', error);
      return false;
    }
  }

  async function stopMoodSound({ remember = false } = {}) {
    if (!moodAudio) return;
    if (remember) storageWrite('gesso_sound_preference', 'off');
    if (!moodAudio.paused) await fadeAudioTo(moodAudio, 0, 220);
    moodAudio.pause();
    moodAudio.volume = 0.24;
    state.moodPlaying = false;
    updateMoodButton();
  }

  function pauseMoodForForegroundMedia() {
    const wasPlaying = Boolean(moodAudio && !moodAudio.paused && state.moodPlaying);
    if (wasPlaying) {
      moodAudio.pause();
      state.moodPlaying = false;
      updateMoodButton();
    }
    return wasPlaying;
  }

  if (moodToggle) {
    moodToggle.addEventListener('click', async () => {
      if (state.moodPlaying) {
        await stopMoodSound({ remember: true });
      } else {
        storageWrite('gesso_sound_preference', 'on');
        await startMoodSound({ userInitiated: true });
      }
    });
  }

  function renderGalleryCount() {
    if (!sketchGallery || !sketchGalleryHint || !sketchGalleryCount) return;
    const items = [...sketchGallery.querySelectorAll('.sketch-item')];
    if (items.length < 2) {
      sketchGalleryHint.hidden = true;
      return;
    }

    const scrollable = sketchGallery.scrollWidth > sketchGallery.clientWidth + 6;
    sketchGalleryHint.hidden = !scrollable;
    if (sketchGalleryInstruction) {
      sketchGalleryInstruction.textContent = scrollable ? 'Swipe to explore the process' : `${items.length} moments from the making`;
    }

    const galleryCenter = sketchGallery.getBoundingClientRect().left + (sketchGallery.clientWidth / 2);
    let activeIndex = 0;
    let smallestDistance = Infinity;
    items.forEach((item, index) => {
      const rect = item.getBoundingClientRect();
      const center = rect.left + rect.width / 2;
      const distance = Math.abs(center - galleryCenter);
      if (distance < smallestDistance) {
        smallestDistance = distance;
        activeIndex = index;
      }
    });
    sketchGalleryCount.textContent = `${String(activeIndex + 1).padStart(2, '0')} / ${String(items.length).padStart(2, '0')}`;
  }

  function setLightboxImage(index) {
    if (!state.sketches.length || !lightboxImage) return;
    state.lightboxIndex = (index + state.sketches.length) % state.sketches.length;
    const item = state.sketches[state.lightboxIndex];
    lightboxImage.src = item.url;
    lightboxImage.alt = item.caption ? `Process image: ${item.caption}` : `Process image ${state.lightboxIndex + 1} from the artist`;
    if (lightboxCaption) {
      lightboxCaption.textContent = item.caption;
      lightboxCaption.hidden = !item.caption;
    }
    if (lightboxCounter) lightboxCounter.textContent = `${String(state.lightboxIndex + 1).padStart(2, '0')} / ${String(state.sketches.length).padStart(2, '0')}`;
    if (lightboxPrevious) lightboxPrevious.hidden = state.sketches.length < 2;
    if (lightboxNext) lightboxNext.hidden = state.sketches.length < 2;

    const next = state.sketches[(state.lightboxIndex + 1) % state.sketches.length];
    const previous = state.sketches[(state.lightboxIndex - 1 + state.sketches.length) % state.sketches.length];
    [next, previous].forEach((candidate) => {
      if (!candidate) return;
      const preload = new Image();
      preload.src = candidate.url;
    });
  }

  function openLightbox(index, opener) {
    if (!lightbox) return;
    state.lightboxOpener = opener || null;
    setLightboxImage(index);
    lightbox.classList.add('open');
    document.body.classList.add('gesso-lightbox-open');
    if (lightboxClose) lightboxClose.focus();
  }

  function closeLightbox() {
    if (!lightbox || !lightbox.classList.contains('open')) return;
    lightbox.classList.remove('open');
    document.body.classList.remove('gesso-lightbox-open');
    if (lightboxImage) lightboxImage.removeAttribute('src');
    if (state.lightboxOpener && typeof state.lightboxOpener.focus === 'function') state.lightboxOpener.focus();
    state.lightboxOpener = null;
  }

  function stepLightbox(direction) {
    if (!lightbox || !lightbox.classList.contains('open') || state.sketches.length < 2) return;
    setLightboxImage(state.lightboxIndex + direction);
  }

  function renderSketchGallery(workData) {
    const urls = Array.isArray(workData.sketchUrls) ? workData.sketchUrls.slice(0, 3) : [];
    state.sketches = urls.map((url, index) => ({
      url,
      caption: Array.isArray(workData.sketchCaptions) ? String(workData.sketchCaptions[index] || '').trim() : '',
      index
    })).filter((item) => Boolean(item.url));

    if (!sketchCard || !sketchGallery || !state.sketches.length) {
      if (sketchCard) sketchCard.hidden = true;
      return;
    }

    sketchCard.hidden = false;
    sketchGallery.replaceChildren();
    sketchGallery.dataset.count = String(state.sketches.length);
    sketchGallery.classList.remove('is-single', 'is-double', 'is-triple');
    sketchGallery.classList.add(`is-${['single', 'double', 'triple'][state.sketches.length - 1]}`);

    const fragment = document.createDocumentFragment();
    state.sketches.forEach((item, index) => {
      const figure = document.createElement('figure');
      figure.className = 'sketch-item';
      figure.dataset.index = String(index);

      const openButton = document.createElement('button');
      openButton.type = 'button';
      openButton.className = 'sketch-open';
      openButton.setAttribute('aria-label', item.caption ? `View process image: ${item.caption}` : `Expand process image ${index + 1}`);

      const image = document.createElement('img');
      image.src = item.url;
      image.alt = item.caption ? `Artist process image: ${item.caption}` : `Process image ${index + 1} from the artist`;
      image.loading = index === 0 ? 'eager' : 'lazy';
      image.decoding = 'async';
      image.addEventListener('load', () => {
        image.classList.add('loaded');
        renderGalleryCount();
      }, { once: true });
      image.addEventListener('error', () => {
        figure.classList.add('is-unavailable');
        openButton.disabled = true;
        openButton.setAttribute('aria-label', `Process image ${index + 1} is unavailable`);
      }, { once: true });

      openButton.appendChild(image);
      openButton.addEventListener('click', () => openLightbox(index, openButton));
      figure.appendChild(openButton);
      if (item.caption) {
        const caption = document.createElement('figcaption');
        caption.className = 'sketch-caption';
        caption.textContent = item.caption;
        figure.appendChild(caption);
      }
      fragment.appendChild(figure);
    });

    sketchGallery.appendChild(fragment);
    if (sketchGalleryHint) sketchGalleryHint.hidden = state.sketches.length < 2;
    window.requestAnimationFrame(renderGalleryCount);
  }

  function configureVideo(workData) {
    if (!workData.videoUrl || !videoElement || !videoCard || !videoContainer) {
      if (videoCard) videoCard.hidden = true;
      return;
    }

    videoCard.hidden = false;
    videoElement.src = workData.videoUrl;
    videoElement.addEventListener('loadedmetadata', () => {
      const width = videoElement.videoWidth;
      const height = videoElement.videoHeight;
      if (!width || !height) return;
      const ratio = width / height;
      const orientation = ratio < 0.9 ? 'portrait' : ratio <= 1.1 ? 'square' : 'landscape';
      videoContainer.dataset.orientation = orientation;
      videoElement.classList.remove('video-portrait', 'video-square', 'video-landscape');
      videoElement.classList.add(`video-${orientation}`);
      videoElement.style.aspectRatio = `${width} / ${height}`;
    }, { once: true });

    videoElement.addEventListener('play', () => {
      state.resumeMoodAfterVideo = pauseMoodForForegroundMedia();
    });
    const resumeAfterVideo = async () => {
      if (!state.resumeMoodAfterVideo) return;
      state.resumeMoodAfterVideo = false;
      if (!state.voicePlaying) await startMoodSound();
    };
    videoElement.addEventListener('pause', () => {
      if (!videoElement.ended) resumeAfterVideo();
    });
    videoElement.addEventListener('ended', resumeAfterVideo);
  }

  function configureVoice(workData) {
    if (!workData.audioUrl || !voiceCard || !audioElement) {
      if (voiceCard) voiceCard.hidden = true;
      return;
    }
    voiceCard.hidden = false;
    audioElement.src = workData.audioUrl;
    addWaveform();
    audioElement.addEventListener('loadedmetadata', updateVoiceProgress, { once: true });
    audioElement.addEventListener('timeupdate', updateVoiceProgress);
    audioElement.addEventListener('ended', async () => {
      state.voicePlaying = false;
      updateVoiceButton();
      if (state.resumeMoodAfterVoice) {
        state.resumeMoodAfterVoice = false;
        await startMoodSound();
      }
      updateVoiceProgress();
    });
  }

  function configureSoundtrack(workData) {
    if (!workData.moodAudioUrl || !moodAudio || !moodToggle) {
      if (moodToggle) moodToggle.hidden = true;
      return;
    }
    moodAudio.src = workData.moodAudioUrl;
    moodAudio.loop = true;
    moodToggle.hidden = false;
    updateMoodButton();

    // Try to establish the artist's atmosphere as the private layer opens.
    // Browsers that block audible autoplay leave a one-tap sound control in the header.
    if (storageRead('gesso_sound_preference') !== 'off') {
      window.setTimeout(() => startMoodSound(), 180);
    }
  }

  async function loadPrivateLayer() {
    if (!currentWorkId) {
      byId('dynamic-title').textContent = "We couldn't find this artwork.";
      byId('dynamic-byline').textContent = 'Return to Gesso and choose another piece.';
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

      byId('dynamic-title').textContent = workData.title || 'Untitled artwork';
      document.title = `Gesso — ${workData.title || 'The private layer'}`;
      setByline(workData);
      addToCollection(currentWorkId);

      const hasVoice = Boolean(workData.audioUrl);
      const hasVideo = Boolean(workData.videoUrl);
      const hasSketches = Array.isArray(workData.sketchUrls) && workData.sketchUrls.length > 0;
      if (contentGrid) {
        contentGrid.classList.toggle('has-voice', hasVoice);
        contentGrid.classList.toggle('has-video', hasVideo);
        contentGrid.classList.toggle('has-sketches', hasSketches);
      }

      if (workData.coverImageUrl) {
        const cover = byId('private-cover-image');
        cover.src = workData.coverImageUrl;
        cover.alt = workData.title || 'Artwork';
        cover.addEventListener('error', () => { byId('private-cover-wrap').hidden = true; }, { once: true });
        byId('private-cover-wrap').hidden = false;
      } else {
        byId('private-cover-wrap').hidden = true;
      }

      configureVoice(workData);
      renderSketchGallery(workData);
      configureVideo(workData);
      configureSoundtrack(workData);
    } catch (error) {
      console.error('Failed to load the private layer:', error);
      byId('dynamic-title').textContent = 'This story is taking a moment.';
      byId('dynamic-byline').textContent = 'Please return to the artwork page and try again.';
      if (contentGrid) contentGrid.hidden = true;
      byId('private-cover-wrap').hidden = true;
    }
  }

  if (playBtn && audioElement) {
    playBtn.addEventListener('click', async () => {
      if (!audioElement.src) return;
      if (state.voicePlaying) {
        audioElement.pause();
        state.voicePlaying = false;
        updateVoiceButton();
        if (state.resumeMoodAfterVoice) {
          state.resumeMoodAfterVoice = false;
          await startMoodSound();
        }
        return;
      }

      state.resumeMoodAfterVoice = pauseMoodForForegroundMedia();
      try {
        await audioElement.play();
        state.voicePlaying = true;
        updateVoiceButton();
      } catch (error) {
        console.warn('Voice note could not play:', error);
        if (state.resumeMoodAfterVoice) {
          state.resumeMoodAfterVoice = false;
          await startMoodSound();
        }
      }
    });
  }

  if (sketchGallery) sketchGallery.addEventListener('scroll', renderGalleryCount, { passive: true });
  window.addEventListener('resize', renderGalleryCount, { passive: true });

  if (lightboxClose) lightboxClose.addEventListener('click', closeLightbox);
  if (lightboxPrevious) lightboxPrevious.addEventListener('click', () => stepLightbox(-1));
  if (lightboxNext) lightboxNext.addEventListener('click', () => stepLightbox(1));
  if (lightbox) {
    lightbox.addEventListener('click', (event) => {
      if (event.target === lightbox) closeLightbox();
    });
  }
  document.addEventListener('keydown', (event) => {
    if (!lightbox || !lightbox.classList.contains('open')) return;
    if (event.key === 'Escape') closeLightbox();
    if (event.key === 'ArrowLeft') stepLightbox(-1);
    if (event.key === 'ArrowRight') stepLightbox(1);
  });

  if (cloudEmailInput) {
    cloudEmailInput.value = storageRead('gesso_buyer_email') || storageRead('gesso_receipt_email') || '';
  }

  function showSaveModal() {
    if (!saveModal) return;
    saveModal.classList.add('open');
    window.setTimeout(() => cloudEmailInput?.focus(), 100);
  }

  if (saveTrigger) saveTrigger.addEventListener('click', showSaveModal);
  skipSaveButtons.forEach((button) => button.addEventListener('click', () => saveModal?.classList.remove('open')));
  if (saveModal) saveModal.addEventListener('click', (event) => {
    if (event.target === saveModal) saveModal.classList.remove('open');
  });

  if (saveForm) {
    saveForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const email = cloudEmailInput.value.trim();
      const button = saveForm.querySelector('button[type="submit"]');
      const feedback = byId('cloud-feedback');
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
            favouriteIds: storageReadJson('gesso_favourites', []),
            notes: storageReadJson('gesso_collector_notes', {}),
            trailMemories: storageReadJson('gesso_trail_memories', {})
          })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not save the collection');
        storageWrite('gesso_buyer_email', email);
        const modalContent = saveModal.querySelector('.gesso-save-modal');
        modalContent.innerHTML = `
          <div class="save-modal-spark"><img src="logo.svg" alt="" width="38" height="38"></div>
          <span class="section-kicker">ON ITS WAY</span>
          <h2>Keep the good things close.</h2>
          <p>We've sent a private link to <strong></strong>. Your collection will be waiting there.</p>
          <button class="button button-dark save-success-button" type="button">Back to the artwork</button>`;
        modalContent.querySelector('strong').textContent = email;
        modalContent.querySelector('.save-success-button').addEventListener('click', () => saveModal.classList.remove('open'));
      } catch (error) {
        console.error('Could not save collection:', error);
        if (feedback) feedback.textContent = error.message || 'The link could not be sent. Please try again.';
        button.disabled = false;
        button.textContent = 'Try again ↗';
      }
    });
  }

  loadPrivateLayer();
})();
