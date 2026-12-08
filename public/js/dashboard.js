// --- GESSO LOADING MOMENT ---
const loadingOverlay = document.getElementById('loading-overlay');
function startLoader() {
  if (loadingOverlay) loadingOverlay.classList.add('open');
}
function stopLoader() {
  if (loadingOverlay) loadingOverlay.classList.remove('open');
}

// --- DASHBOARD LOGIC ---
const modal = document.getElementById('modal');
const profileModal = document.getElementById('profile-modal');
const qrModal = document.getElementById('qr-modal');
const addBtn = document.getElementById('add-work-btn');
const cancelBtn = document.getElementById('cancel-btn');
const closeQrBtn = document.getElementById('close-qr-btn');
const form = document.getElementById('work-form');
const worksGrid = document.getElementById('works-grid');

const editProfileBtn = document.getElementById('edit-profile-btn');
const cancelProfileBtn = document.getElementById('cancel-profile-btn');
const profileForm = document.getElementById('profile-form');
const previewOverlay = document.getElementById('artist-preview-overlay');
const previewWorkBtn = document.getElementById('preview-work-btn');
let editingWork = null;
let previewObjectUrls = [];
let previewSketchItems = [];
let previewLightboxIndex = 0;

// Sketch Slot State
const sketchSlots = document.querySelectorAll('.upload-slot');
const sketchInput = document.getElementById('sketch-input');
let activeSlotIndex = -1;
let uploadedSketches = [null, null, null];
let existingSketches = [null, null, null];
let existingSketchCaptions = ['', '', ''];
const sketchCaptionInputs = [...document.querySelectorAll('.sketch-caption-input')];
const sketchCaptionWraps = [...document.querySelectorAll('.sketch-caption-wrap')];

// Logout
document.getElementById('logout-btn').addEventListener('click', async () => {
  try { await fetch('/api/logout', { method: 'POST' }); }
  finally { window.location.href = '/login.html'; }
});

// Profile
async function loadProfile() {
  try {
    const res = await fetch('/api/profile', { headers: { Accept: 'application/json' } });
    const profile = await res.json();
    if (!res.ok) throw new Error(profile.error || 'Your artist profile could not be loaded.');
    document.getElementById('header-artist-name').textContent = profile.name || 'Your studio';
    document.getElementById('profile-name').value = profile.name || '';
    document.getElementById('profile-bio').value = profile.bio || '';
  } catch (err) { console.error('Could not load artist profile:', err); }
}
editProfileBtn.addEventListener('click', () => profileModal.classList.add('open'));
cancelProfileBtn.addEventListener('click', () => profileModal.classList.remove('open'));

profileForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = profileForm.querySelector('button[type="submit"]');
  btn.textContent = 'Saving...';
  const formData = new FormData(profileForm);
  try {
    const res = await fetch('/api/profile', { method: 'POST', body: formData });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Profile could not be saved.');
    document.getElementById('header-artist-name').textContent = data.name || 'Your studio';
    profileModal.classList.remove('open');
    loadWorks(); 
  } catch (err) { alert(err.message || 'Profile could not be saved.'); } finally { btn.textContent = 'Save Profile'; }
});

// Standard File Uploads
const fileMappings = [
  { box: 'cover-box', input: 'coverImage' }, { box: 'audio-box', input: 'audio' },
  { box: 'mood-box', input: 'moodAudio' }, { box: 'video-box', input: 'video' },
  { box: 'profile-box', input: 'profileImage' }
];

const MAX_FILE_SIZE_MB = 50;
const MAX_VIDEO_SEC = 600;
const MAX_AUDIO_SEC = 300;

async function validateFile(file, inputType) {
  if (file.size > MAX_FILE_SIZE_MB * 1024 * 1024) { alert(`File too large. Max ${MAX_FILE_SIZE_MB}MB.`); return false; }
  if (inputType === 'video' && file.type.startsWith('video/')) {
    const duration = await getMediaDuration(file, 'video');
    if (duration > MAX_VIDEO_SEC) { alert(`Video must be 10 mins or shorter.`); return false; }
  }
  if ((inputType === 'audio' || inputType === 'moodAudio') && file.type.startsWith('audio/')) {
    const duration = await getMediaDuration(file, 'audio');
    if (duration > MAX_AUDIO_SEC) { alert(`Audio must be 5 mins or shorter.`); return false; }
  }
  return true;
}

function getMediaDuration(file, type) {
  return new Promise((resolve, reject) => {
    const media = document.createElement(type);
    media.preload = 'metadata';
    media.onloadedmetadata = () => { window.URL.revokeObjectURL(media.src); resolve(media.duration); };
    media.onerror = () => { reject('Error loading media metadata'); };
    media.src = URL.createObjectURL(file);
  });
}

fileMappings.forEach(map => {
  const box = document.getElementById(map.box);
  const input = document.querySelector(`input[name="${map.input}"]`);
  if (box && input) {
    if(!box.getAttribute('data-original')) box.setAttribute('data-original', box.textContent);
    box.addEventListener('click', () => input.click());
    input.addEventListener('change', async (e) => {
      if (e.target.files.length > 0) {
        const file = e.target.files[0];
        try {
          const isValid = await validateFile(file, map.input);
          if (!isValid) { input.value = ''; return; }
          box.textContent = file.name;
          box.style.color = 'var(--ink)';
        } catch (error) {
          console.warn('Could not validate uploaded media:', error);
          alert('This file could not be checked. Please try another file.');
          input.value = '';
        }
      }
    });
  }
});

// --- INTERACTIVE SKETCH SLOTS ---
sketchSlots.forEach((slot, index) => {
  slot.addEventListener('click', () => {
    activeSlotIndex = index;
    sketchInput.click();
  });
});

sketchInput.addEventListener('change', (e) => {
  if (e.target.files.length > 0 && activeSlotIndex !== -1) {
    const file = e.target.files[0];
    if (file.size > MAX_FILE_SIZE_MB * 1024 * 1024) {
      alert(`Image too large. Max ${MAX_FILE_SIZE_MB}MB.`); return;
    }
    
    const currentIndex = activeSlotIndex;
    uploadedSketches[currentIndex] = file;
    existingSketches[currentIndex] = null;
    if (sketchCaptionWraps[currentIndex]) sketchCaptionWraps[currentIndex].hidden = false;

    const preview = document.createElement('img');
    preview.alt = 'New process image preview';
    const slot = sketchSlots[currentIndex];
    slot.replaceChildren(preview);
    const reader = new FileReader();
    reader.onload = event => { preview.src = event.target.result; };
    reader.readAsDataURL(file);

    activeSlotIndex = -1;
    sketchInput.value = '';
  }
});


// --- VISITOR-STYLE ARTWORK PREVIEW ---
const previewById = id => document.getElementById(id);
const previewVoiceAudio = previewById('artist-preview-voice-audio');
const previewVoicePlay = previewById('artist-preview-voice-play');
const previewSoundtrack = previewById('artist-preview-soundtrack');
const previewSoundToggle = previewById('preview-sound-toggle');
const previewVideo = previewById('artist-preview-video');
const previewVideoContainer = previewById('artist-preview-video-container');
const previewLightbox = previewById('artist-preview-lightbox');

function previewFileUrl(file) {
  if (!file) return '';
  const url = URL.createObjectURL(file);
  previewObjectUrls.push(url);
  return url;
}

function stopArtistPreviewMedia() {
  if (previewVideoContainer) {
    previewVideoContainer.removeAttribute('data-orientation');
    previewVideo.style.removeProperty('aspect-ratio');
  }
  [previewVoiceAudio, previewSoundtrack, previewVideo].forEach(media => {
    if (!media) return;
    media.pause();
    media.removeAttribute('src');
    media.load();
  });
  if (previewSoundToggle) {
    previewSoundToggle.classList.remove('is-playing', 'needs-gesture');
    previewSoundToggle.setAttribute('aria-pressed', 'false');
    previewSoundToggle.setAttribute('aria-label', 'Play soundtrack');
  }
  if (previewVoicePlay) {
    previewVoicePlay.classList.remove('playing');
    previewVoicePlay.setAttribute('aria-label', 'Play artist voice note');
  }
}

function releasePreviewUrls() {
  previewObjectUrls.forEach(url => URL.revokeObjectURL(url));
  previewObjectUrls = [];
}

function closeArtistPreview() {
  if (!previewOverlay) return;
  previewOverlay.classList.remove('open');
  previewOverlay.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('artist-preview-open');
  if (previewLightbox) previewLightbox.classList.remove('open');
  stopArtistPreviewMedia();
  releasePreviewUrls();
  if (previewWorkBtn) previewWorkBtn.focus();
}

function previewDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`;
}

function updatePreviewVoiceProgress() {
  const waveform = previewById('artist-preview-waveform');
  if (!waveform || !previewVoiceAudio) return;
  const duration = Number.isFinite(previewVoiceAudio.duration) ? previewVoiceAudio.duration : 0;
  const progress = duration > 0 ? previewVoiceAudio.currentTime / duration : 0;
  [...waveform.children].forEach((bar, index) => bar.classList.toggle('is-played', (index + 1) / waveform.children.length <= progress));
  previewById('artist-preview-voice-current').textContent = previewDuration(previewVoiceAudio.currentTime || 0);
  previewById('artist-preview-voice-duration').textContent = previewDuration(duration);
}

function setPreviewVoiceButton(playing) {
  if (!previewVoicePlay) return;
  previewVoicePlay.classList.toggle('playing', playing);
  previewVoicePlay.setAttribute('aria-label', playing ? 'Pause artist voice note' : 'Play artist voice note');
  const icon = previewVoicePlay.querySelector('.icon');
  if (icon) icon.innerHTML = playing
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg>'
    : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 5 11 7-11 7z"/></svg>';
}

function updatePreviewSoundButton(playing) {
  if (!previewSoundToggle) return;
  previewSoundToggle.classList.toggle('is-playing', playing);
  previewSoundToggle.setAttribute('aria-pressed', String(playing));
  previewSoundToggle.setAttribute('aria-label', playing ? 'Pause soundtrack' : 'Play soundtrack');
}

function openPreviewLightbox(index) {
  if (!previewSketchItems.length || !previewLightbox) return;
  previewLightboxIndex = (index + previewSketchItems.length) % previewSketchItems.length;
  const item = previewSketchItems[previewLightboxIndex];
  previewById('artist-preview-lightbox-img').src = item.url;
  previewById('artist-preview-lightbox-caption').textContent = item.caption;
  previewById('artist-preview-lightbox-caption').hidden = !item.caption;
  previewById('artist-preview-lightbox-count').textContent = `${String(previewLightboxIndex + 1).padStart(2, '0')} / ${String(previewSketchItems.length).padStart(2, '0')}`;
  previewById('artist-preview-lightbox-prev').hidden = previewSketchItems.length < 2;
  previewById('artist-preview-lightbox-next').hidden = previewSketchItems.length < 2;
  previewLightbox.classList.add('open');
}

function movePreviewLightbox(direction) {
  if (!previewSketchItems.length) return;
  openPreviewLightbox(previewLightboxIndex + direction);
}

function renderPreviewSketches(items) {
  const card = previewById('artist-preview-sketch-card');
  const gallery = previewById('artist-preview-sketch-gallery');
  const hint = previewById('artist-preview-sketch-hint');
  const count = previewById('artist-preview-sketch-count');
  gallery.replaceChildren();
  previewSketchItems = items;
  card.hidden = !items.length;
  if (!items.length) return;

  gallery.classList.remove('is-single', 'is-double', 'is-triple');
  gallery.classList.add(items.length === 1 ? 'is-single' : items.length === 2 ? 'is-double' : 'is-triple');
  items.forEach((item, index) => {
    const figure = document.createElement('figure');
    figure.className = 'sketch-item';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'sketch-open';
    button.setAttribute('aria-label', `Expand process image ${index + 1}`);
    const image = document.createElement('img');
    image.src = item.url;
    image.alt = item.caption || `Process image ${index + 1}`;
    image.classList.add('loaded');
    button.appendChild(image);
    button.addEventListener('click', () => openPreviewLightbox(index));
    figure.appendChild(button);
    if (item.caption) {
      const caption = document.createElement('figcaption');
      caption.className = 'sketch-caption';
      caption.textContent = item.caption;
      figure.appendChild(caption);
    }
    gallery.appendChild(figure);
  });
  hint.hidden = items.length < 2;
  if (items.length > 1) count.textContent = `01 / ${String(items.length).padStart(2, '0')}`;
}

function renderArtistPreview() {
  closeArtistPreview();
  const formValue = id => (previewById(id)?.value || '').trim();
  const fileFor = name => form.querySelector(`input[name="${name}"]`)?.files?.[0] || null;
  const title = formValue('form-title') || 'Your artwork title';
  const medium = formValue('form-medium');
  const artistName = (previewById('header-artist-name')?.textContent || '').trim();
  previewById('preview-publish-btn').textContent = editingWork ? 'Save changes' : 'Publish artwork';
  previewById('artist-preview-title').textContent = title;
  previewById('artist-preview-byline').textContent = [artistName && artistName !== 'Loading...' ? artistName : 'Your name', medium].filter(Boolean).join(' · ');

  const coverFile = fileFor('coverImage');
  const coverUrl = previewFileUrl(coverFile) || editingWork?.coverImageUrl || '';
  const coverWrap = previewById('artist-preview-cover-wrap');
  const coverImage = previewById('artist-preview-cover');
  coverWrap.hidden = !coverUrl;
  if (coverUrl) coverImage.src = coverUrl;
  else coverImage.removeAttribute('src');

  const voiceUrl = previewFileUrl(fileFor('audio')) || editingWork?.audioUrl || '';
  const voiceCard = previewById('artist-preview-voice-card');
  voiceCard.hidden = !voiceUrl;
  if (voiceUrl) {
    previewVoiceAudio.src = voiceUrl;
    const waveform = previewById('artist-preview-waveform');
    waveform.replaceChildren();
    for (let index = 0; index < 42; index += 1) {
      const bar = document.createElement('span');
      bar.className = 'voice-wave-bar';
      bar.style.setProperty('--bar-height', `${22 + ((index * 17) % 65)}%`);
      bar.style.setProperty('--bar-delay', `${index * 0.028}s`);
      waveform.appendChild(bar);
    }
    previewVoiceAudio.onloadedmetadata = updatePreviewVoiceProgress;
    previewVoiceAudio.ontimeupdate = updatePreviewVoiceProgress;
  }

  const sketches = [];
  for (let index = 0; index < 3; index += 1) {
    const file = uploadedSketches[index];
    const url = previewFileUrl(file) || existingSketches[index] || '';
    if (url) sketches.push({ url, caption: (sketchCaptionInputs[index] ? sketchCaptionInputs[index].value : existingSketchCaptions[index]).trim() });
  }
  renderPreviewSketches(sketches);

  const videoUrl = previewFileUrl(fileFor('video')) || editingWork?.videoUrl || '';
  const videoCard = previewById('artist-preview-video-card');
  videoCard.hidden = !videoUrl;
  if (videoUrl) {
    previewVideo.src = videoUrl;
    previewVideo.onloadedmetadata = () => {
      const width = previewVideo.videoWidth;
      const height = previewVideo.videoHeight;
      if (!width || !height) return;
      const ratio = width / height;
      const orientation = ratio < .9 ? 'portrait' : ratio <= 1.1 ? 'square' : 'landscape';
      previewVideoContainer.dataset.orientation = orientation;
      previewVideo.style.aspectRatio = `${width} / ${height}`;
    };
  }

  const moodUrl = previewFileUrl(fileFor('moodAudio')) || editingWork?.moodAudioUrl || '';
  previewSoundToggle.hidden = !moodUrl;
  if (moodUrl) {
    previewSoundtrack.src = moodUrl;
    previewSoundtrack.loop = true;
  }

  const contentGrid = previewById('artist-preview-content-grid');
  contentGrid.classList.toggle('has-voice', Boolean(voiceUrl));
  contentGrid.classList.toggle('has-video', Boolean(videoUrl));
  previewOverlay.classList.add('open');
  previewOverlay.setAttribute('aria-hidden', 'false');
  document.body.classList.add('artist-preview-open');
  previewById('preview-back-btn').focus();
}

if (previewWorkBtn) previewWorkBtn.addEventListener('click', renderArtistPreview);
previewById('preview-back-btn').addEventListener('click', closeArtistPreview);
previewById('artist-preview-overlay').addEventListener('click', event => {
  if (event.target === previewOverlay) closeArtistPreview();
});
previewById('preview-publish-btn').addEventListener('click', () => {
  closeArtistPreview();
  window.setTimeout(() => form.requestSubmit(previewById('submit-btn')), 40);
});
previewById('artist-preview-lightbox-close').addEventListener('click', () => previewLightbox.classList.remove('open'));
previewById('artist-preview-lightbox-prev').addEventListener('click', () => movePreviewLightbox(-1));
previewById('artist-preview-lightbox-next').addEventListener('click', () => movePreviewLightbox(1));
previewLightbox.addEventListener('click', event => { if (event.target === previewLightbox) previewLightbox.classList.remove('open'); });
previewById('artist-preview-lightbox-img').addEventListener('click', () => movePreviewLightbox(1));

previewVoicePlay.addEventListener('click', async () => {
  if (!previewVoiceAudio?.src) return;
  if (previewVoiceAudio.paused) {
    previewSoundtrack.pause();
    updatePreviewSoundButton(false);
    try { await previewVoiceAudio.play(); setPreviewVoiceButton(true); }
    catch (_) { setPreviewVoiceButton(false); }
  } else {
    previewVoiceAudio.pause();
    setPreviewVoiceButton(false);
  }
});
previewVoiceAudio.addEventListener('pause', () => setPreviewVoiceButton(false));
previewVoiceAudio.addEventListener('ended', () => { setPreviewVoiceButton(false); updatePreviewVoiceProgress(); });
previewSoundToggle.addEventListener('click', async () => {
  if (!previewSoundtrack.src) return;
  if (previewSoundtrack.paused) {
    previewVoiceAudio.pause();
    previewVideo.pause();
    setPreviewVoiceButton(false);
    try { await previewSoundtrack.play(); updatePreviewSoundButton(true); }
    catch (_) { previewSoundToggle.classList.add('needs-gesture'); updatePreviewSoundButton(false); }
  } else {
    previewSoundtrack.pause();
    updatePreviewSoundButton(false);
  }
});
previewSoundtrack.addEventListener('pause', () => updatePreviewSoundButton(false));
previewSoundtrack.addEventListener('play', () => updatePreviewSoundButton(true));
previewVideo.addEventListener('play', () => { previewSoundtrack.pause(); updatePreviewSoundButton(false); previewVoiceAudio.pause(); setPreviewVoiceButton(false); });

document.addEventListener('keydown', event => {
  if (!previewOverlay.classList.contains('open')) return;
  if (event.key === 'Escape') {
    if (previewLightbox.classList.contains('open')) previewLightbox.classList.remove('open');
    else closeArtistPreview();
  }
  if (previewLightbox.classList.contains('open') && event.key === 'ArrowLeft') movePreviewLightbox(-1);
  if (previewLightbox.classList.contains('open') && event.key === 'ArrowRight') movePreviewLightbox(1);
});

function resetForm() {
  closeArtistPreview();
  editingWork = null;
  form.reset();
  document.getElementById('edit-id').value = '';
  document.getElementById('modal-title').textContent = 'Add an artwork';
  document.getElementById('submit-btn').textContent = 'Publish artwork';
  
  fileMappings.forEach(map => {
    const box = document.getElementById(map.box);
    if (box) { box.textContent = box.getAttribute('data-original'); box.style.color = 'var(--muted)'; }
  });

  uploadedSketches = [null, null, null];
  existingSketches = [null, null, null];
  existingSketchCaptions = ['', '', ''];
  sketchCaptionInputs.forEach(input => { input.value = ''; });
  sketchCaptionWraps.forEach(wrap => { wrap.hidden = true; });
  sketchSlots.forEach(slot => {
    const plus = document.createElement('span');
    plus.textContent = '+';
    const hint = document.createElement('p');
    hint.textContent = 'Add Image';
    slot.replaceChildren(plus, hint);
  });
}

function formatRand(value) {
  return new Intl.NumberFormat('en-ZA', { style: 'currency', currency: 'ZAR', maximumFractionDigits: 2 }).format(Number(value) || 0);
}

async function loadWorks() {
  try {
    const response = await fetch('/api/my-works', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error((await response.json()).error || 'Could not load your artworks.');
    const works = await response.json();
    worksGrid.replaceChildren();

    const totalArtistShare = works.reduce((sum, work) => sum + (Number(work.artistShareZar) || 0), 0);
    const totalGross = works.reduce((sum, work) => sum + (Number(work.grossZar) || 0), 0);
    const totalFees = works.reduce((sum, work) => sum + (Number(work.processorFeesZar) || 0), 0);
    const totalGessoShare = works.reduce((sum, work) => sum + (Number(work.platformShareZar) || 0), 0);
    const totalUnlocks = works.reduce((sum, work) => sum + (Number(work.paidUnlocks) || 0), 0);
    document.getElementById('total-earnings').textContent = formatRand(totalArtistShare);
    document.getElementById('earnings-gross').textContent = formatRand(totalGross);
    document.getElementById('earnings-fees').textContent = formatRand(totalFees);
    document.getElementById('earnings-gesso').textContent = formatRand(totalGessoShare);
    document.getElementById('earnings-artist').textContent = formatRand(totalArtistShare);
    document.getElementById('total-unlocks').textContent = totalUnlocks.toLocaleString();
    document.getElementById('total-tags').textContent = works.filter(work => !work.archivedAt).length.toLocaleString();

    if (!works.length) {
      const empty = document.createElement('div');
      empty.className = 'dashboard-empty';
      const title = document.createElement('h2');
      title.textContent = 'Your first artwork starts here.';
      const copy = document.createElement('p');
      copy.textContent = 'Add a piece, share a little of its story, and give visitors a way to step inside.';
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'btn-primary';
      action.textContent = '＋ Add your first artwork';
      action.addEventListener('click', () => { resetForm(); modal.classList.add('open'); });
      empty.append(title, copy, action);
      worksGrid.appendChild(empty);
      return;
    }

    works.forEach(renderWorkCard);
  } catch (error) {
    console.error('Failed to load works:', error);
    worksGrid.replaceChildren();
    const message = document.createElement('p');
    message.className = 'dashboard-load-error';
    message.textContent = error.message || 'Your artworks could not be loaded. Please refresh and try again.';
    worksGrid.appendChild(message);
  }
}

function renderWorkCard(work) {
  const card = document.createElement('article');
  card.className = `work-card${work.archivedAt ? ' is-archived' : ''}`;

  const imageWrap = document.createElement('div');
  imageWrap.className = 'work-img';
  if (work.coverImageUrl) {
    const image = document.createElement('img');
    image.src = work.coverImageUrl;
    image.alt = work.title ? `${work.title} artwork` : 'Artwork';
    image.loading = 'lazy';
    imageWrap.appendChild(image);
  } else {
    imageWrap.classList.add('work-img-fallback');
    const mark = document.createElement('img');
    mark.src = 'logo.svg';
    mark.alt = 'Gesso mark';
    imageWrap.appendChild(mark);
  }

  if (work.archivedAt) {
    const archiveBadge = document.createElement('span');
    archiveBadge.className = 'work-archive-badge';
    archiveBadge.textContent = 'ARCHIVED';
    imageWrap.appendChild(archiveBadge);
  }

  const info = document.createElement('div');
  info.className = 'work-info';
  const title = document.createElement('h3');
  title.className = 'work-name';
  title.textContent = work.title || 'Untitled artwork';
  const medium = document.createElement('p');
  medium.className = 'work-meta';
  medium.textContent = work.medium || 'Original artwork';
  const stats = document.createElement('div');
  stats.className = 'work-stats-row';
  const unlocks = document.createElement('span');
  unlocks.textContent = `${Number(work.paidUnlocks || 0).toLocaleString()} paid unlocks`;
  const separator = document.createElement('span');
  separator.className = 'dot-sep';
  separator.textContent = '·';
  const share = document.createElement('span');
  share.textContent = `${formatRand(work.artistShareZar)} artist share`;
  stats.append(unlocks, separator, share);

  const actions = document.createElement('div');
  actions.className = 'work-actions';
  const preview = document.createElement('a');
  preview.href = `index.html?id=${encodeURIComponent(work.id)}`;
  preview.target = '_blank';
  preview.rel = 'noopener';
  preview.className = 'btn-secondary';
  preview.textContent = 'Preview';
  preview.hidden = Boolean(work.archivedAt);
  const qrButton = document.createElement('button');
  qrButton.type = 'button';
  qrButton.className = 'btn-secondary qr-btn';
  qrButton.textContent = 'QR tag';
  qrButton.hidden = Boolean(work.archivedAt);
  const editButton = document.createElement('button');
  editButton.type = 'button';
  editButton.className = 'btn-secondary edit-btn';
  editButton.textContent = 'Edit';
  const archiveButton = document.createElement('button');
  archiveButton.type = 'button';
  archiveButton.className = 'btn-secondary archive-btn';
  archiveButton.textContent = work.archivedAt ? 'Restore' : 'Archive';
  actions.append(preview, qrButton, editButton, archiveButton);
  info.append(title, medium, stats, actions);
  card.append(imageWrap, info);
  worksGrid.appendChild(card);

  qrButton.addEventListener('click', () => openQrModal(work.id));

  editButton.addEventListener('click', () => {
    resetForm();
    editingWork = work;
    document.getElementById('edit-id').value = work.id;
    document.getElementById('form-title').value = work.title || '';
    document.getElementById('form-medium').value = work.medium || '';
    document.getElementById('form-price').value = work.price || 3;
    document.getElementById('modal-title').textContent = 'Edit your artwork';
    document.getElementById('submit-btn').textContent = 'Save changes';

    if (work.coverImageUrl) document.getElementById('cover-box').textContent = 'Image added · click to replace';
    if (work.audioUrl) document.getElementById('audio-box').textContent = 'Voice note added · click to replace';
    if (work.moodAudioUrl) document.getElementById('mood-box').textContent = 'Soundtrack added · click to replace';
    if (work.videoUrl) document.getElementById('video-box').textContent = 'Process video added · click to replace';

    existingSketches = [null, null, null];
    existingSketchCaptions = ['', '', ''];
    (work.sketchUrls || []).slice(0, 3).forEach((url, index) => {
      existingSketches[index] = url;
      existingSketchCaptions[index] = work.sketchCaptions?.[index] || '';
      if (sketchCaptionInputs[index]) sketchCaptionInputs[index].value = existingSketchCaptions[index];
      if (sketchCaptionWraps[index]) sketchCaptionWraps[index].hidden = false;
      const image = document.createElement('img');
      image.src = url;
      image.alt = 'Existing process image — click to replace';
      sketchSlots[index].replaceChildren(image);
    });
    modal.classList.add('open');
  });

  archiveButton.addEventListener('click', async () => {
    const shouldArchive = !work.archivedAt;
    const message = shouldArchive
      ? 'Archive this artwork? It will leave public discovery and new unlocks, but existing collectors will keep access and its payment history will be preserved.'
      : 'Restore this artwork? It will become visible in public discovery and available for new unlocks again.';
    if (!confirm(message)) return;
    archiveButton.disabled = true;
    try {
      const response = await fetch(`/api/works/${encodeURIComponent(work.id)}/archive`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ archived: shouldArchive })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Artwork status could not be updated.');
      await loadWorks();
    } catch (error) {
      alert(error.message);
    } finally {
      archiveButton.disabled = false;
    }
  });
}

function openQrModal(id) {
  const url = `${window.location.origin}/index.html?id=${encodeURIComponent(id)}`;
  const qrContainer = document.getElementById('qrcode');
  qrContainer.innerHTML = '';
  new QRCode(qrContainer, { text: url, width: 200, height: 200, colorDark : "#000000", colorLight : "#ffffff", correctLevel : QRCode.CorrectLevel.H });
  document.getElementById('qr-link').textContent = url;
  qrModal.classList.add('open');
}

addBtn.addEventListener('click', () => { resetForm(); modal.classList.add('open'); });
cancelBtn.addEventListener('click', () => { resetForm(); modal.classList.remove('open'); });
closeQrBtn.addEventListener('click', () => qrModal.classList.remove('open'));

document.querySelectorAll('.modal').forEach(m => {
  m.addEventListener('click', (e) => { if (e.target === m) { resetForm(); m.classList.remove('open'); } });
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  
  const submitBtn = document.getElementById('submit-btn');
  const editId = document.getElementById('edit-id').value;
  const isEditing = editId !== '';
  const newCover = form.querySelector('input[name="coverImage"]')?.files?.[0];
  if (!newCover && !editingWork?.coverImageUrl) {
    alert('Add a photo of the artwork before publishing.');
    return;
  }

  modal.classList.remove('open');
  submitBtn.disabled = true;
  submitBtn.textContent = isEditing ? 'Saving…' : 'Publishing…';
  startLoader();

  const formData = new FormData(form);
  
  // Keep the three existing image positions stable when only one is replaced.
  const sketchPlan = uploadedSketches.map((file, index) => {
    if (file) {
      formData.append('sketches', file);
      return 'new';
    }
    return existingSketches[index] || null;
  });
  formData.append('sketchPlan', JSON.stringify(sketchPlan));
  formData.append('sketchCaptions', JSON.stringify(sketchCaptionInputs.map(input => input.value.trim().slice(0, 280))));

  const endpoint = isEditing ? `/api/works/${editId}/edit` : '/api/works';

  try {
    const response = await fetch(endpoint, { method: 'POST', body: formData });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Artwork could not be saved.');

    await loadWorks();
    resetForm();
    stopLoader();
    submitBtn.disabled = false;
    if (!isEditing && data.id) openQrModal(data.id);

  } catch (error) {
    console.error('Failed to save artwork:', error);
    alert(error.message || 'Upload failed. Please try again.');
    stopLoader();
    submitBtn.disabled = false;
    submitBtn.textContent = isEditing ? 'Save changes' : 'Publish artwork';
    modal.classList.add('open');
  }
});

loadProfile();
loadWorks();