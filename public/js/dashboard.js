// --- THREE.JS GUMMY LOADER ---
// Load Three.js lazily so the dashboard remains usable if the animation CDN is unavailable.
const canvas = document.getElementById('loader-canvas');
const loadingOverlay = document.getElementById('loading-overlay');
let renderer = null;
let geometry = null;
let blob = null;
let positionAttribute = null;
let originalPositions = null;
let clock = null;
let animationFrameId = null;
let loaderReady = false;

async function initGummyLoader() {
  try {
    const THREE = await import('three');
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(300, 300);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.z = 5;
    geometry = new THREE.IcosahedronGeometry(1.5, 6);
    const material = new THREE.MeshPhysicalMaterial({
      color: 0xe9a18c,
      roughness: 0.2,
      metalness: 0.02,
      clearcoat: 1,
      clearcoatRoughness: 0.12,
      transparent: true,
      opacity: 0.98
    });
    blob = new THREE.Mesh(geometry, material);
    scene.add(new THREE.AmbientLight(0xffffff, 1.25));
    const keyLight = new THREE.DirectionalLight(0xfff5e8, 2.2);
    keyLight.position.set(3, 4, 5);
    scene.add(keyLight);
    const fillLight = new THREE.PointLight(0xc7bddf, 1.1, 12);
    fillLight.position.set(-3, -1, 3);
    scene.add(fillLight);
    scene.add(blob);

    positionAttribute = geometry.attributes.position;
    originalPositions = positionAttribute.array.slice();
    clock = new THREE.Clock();
    renderer.render(scene, camera);
    loaderReady = true;
    canvas.dataset.ready = 'true';
    initGummyLoader.scene = scene;
    initGummyLoader.camera = camera;
  } catch (error) {
    console.warn('The animated loader is unavailable; continuing with the simple loading state.', error);
    if (canvas) canvas.hidden = true;
  }
}

function animateLoader() {
  if (!renderer || !blob || !positionAttribute || !clock) return;
  const t = clock.getElapsedTime();
  blob.scale.x = 1 + Math.sin(t * 3) * 0.08;
  blob.scale.y = 1 + Math.cos(t * 3.5) * 0.08;
  blob.scale.z = 1 + Math.sin(t * 2.5) * 0.08;

  for (let i = 0; i < positionAttribute.count; i += 1) {
    const ix = i * 3;
    const iy = ix + 1;
    const iz = ix + 2;
    const x = originalPositions[ix];
    const y = originalPositions[iy];
    const z = originalPositions[iz];
    const noise = Math.sin(x * 3 + t * 4) * Math.cos(y * 3 + t * 4) * Math.sin(z * 3 + t * 4) * 0.15;
    positionAttribute.setXYZ(i, x + x * noise, y + y * noise, z + z * noise);
  }
  positionAttribute.needsUpdate = true;
  blob.rotation.y = t * 0.6;
  blob.rotation.x = t * 0.4;
  renderer.render(initGummyLoader.scene, initGummyLoader.camera);
  animationFrameId = requestAnimationFrame(animateLoader);
}

function startLoader() {
  loadingOverlay.classList.add('open');
  if (loaderReady && clock) {
    clock.start();
    animateLoader();
  }
}

function stopLoader() {
  loadingOverlay.classList.remove('open');
  if (animationFrameId) cancelAnimationFrame(animationFrameId);
  animationFrameId = null;
}

initGummyLoader();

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

// Sketch Slot State
const sketchSlots = document.querySelectorAll('.upload-slot');
const sketchInput = document.getElementById('sketch-input');
let activeSlotIndex = -1;
let uploadedSketches = [null, null, null];
let existingSketches = [null, null, null];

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

function resetForm() {
  form.reset();
  document.getElementById('edit-id').value = '';
  document.getElementById('modal-title').textContent = 'Add New Work';
  document.getElementById('submit-btn').textContent = 'Publish';
  
  fileMappings.forEach(map => {
    const box = document.getElementById(map.box);
    if (box) { box.textContent = box.getAttribute('data-original'); box.style.color = 'var(--muted)'; }
  });

  uploadedSketches = [null, null, null];
  existingSketches = [null, null, null];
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
    document.getElementById('total-tags').textContent = works.length.toLocaleString();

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
  card.className = 'work-card';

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
    imageWrap.textContent = '✳';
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
  const qrButton = document.createElement('button');
  qrButton.type = 'button';
  qrButton.className = 'btn-secondary qr-btn';
  qrButton.textContent = 'QR tag';
  const editButton = document.createElement('button');
  editButton.type = 'button';
  editButton.className = 'btn-secondary edit-btn';
  editButton.textContent = 'Edit';
  const deleteButton = document.createElement('button');
  deleteButton.type = 'button';
  deleteButton.className = 'btn-secondary delete-btn';
  deleteButton.textContent = 'Delete';
  actions.append(preview, qrButton, editButton, deleteButton);
  info.append(title, medium, stats, actions);
  card.append(imageWrap, info);
  worksGrid.appendChild(card);

  qrButton.addEventListener('click', () => openQrModal(work.id));

  editButton.addEventListener('click', () => {
    resetForm();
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
    (work.sketchUrls || []).slice(0, 3).forEach((url, index) => {
      existingSketches[index] = url;
      const image = document.createElement('img');
      image.src = url;
      image.alt = 'Existing process image — click to replace';
      sketchSlots[index].replaceChildren(image);
    });
    modal.classList.add('open');
  });

  deleteButton.addEventListener('click', async () => {
    if (!confirm('Delete this artwork? This cannot be undone.')) return;
    try {
      const response = await fetch(`/api/works/${encodeURIComponent(work.id)}`, { method: 'DELETE' });
      if (!response.ok) throw new Error('Artwork could not be deleted.');
      await loadWorks();
    } catch (error) {
      alert(error.message);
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
  
  modal.classList.remove('open');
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

  const endpoint = isEditing ? `/api/works/${editId}/edit` : '/api/works';

  try {
    const response = await fetch(endpoint, { method: 'POST', body: formData });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Artwork could not be saved.');

    await loadWorks();
    resetForm();
    stopLoader();
    if (!isEditing && data.id) openQrModal(data.id);

  } catch (error) {
    console.error('Failed to save artwork:', error);
    alert(error.message || 'Upload failed. Please try again.');
    stopLoader();
    modal.classList.add('open');
  }
});

loadProfile();
loadWorks();