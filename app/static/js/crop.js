const cropForm = document.getElementById('crop-form');
const formErrorEl = document.getElementById('crop-form-error');
const detectLocBtn = document.getElementById('detect-location-btn');
const refreshSoilBtn = document.getElementById('refresh-soil-btn');
const searchLocBtn = document.getElementById('search-location-btn');
const manualLocInput = document.getElementById('manual-location-input');
const locStatusEl = document.getElementById('location-status');
const soilHealthStatusEl = document.getElementById('soil-health-status');
const locSummaryEl = document.getElementById('location-summary');
const soilLoadingEl = document.getElementById('soil-loading');
const autoPredictStatusEl = document.getElementById('auto-predict-status');
let lastLocation = null;
const ESTIMATE_TOOLTIP = 'This is a regional estimate, not a laboratory soil measurement.';

// Soil camera & upload elements
const soilCameraBtn = document.getElementById('soil-camera-btn');
const soilFileInput = document.getElementById('soil-file-input');
const soilCameraPanel = document.getElementById('soil-camera-panel');
const soilVideo = document.getElementById('soil-video');
const soilCanvas = document.getElementById('soil-canvas');
const soilCamError = document.getElementById('soil-camera-error');
const soilCaptureBtn = document.getElementById('soil-capture-btn');
const soilSwitchBtn = document.getElementById('soil-switch-btn');
const soilRetakeBtn = document.getElementById('soil-retake-btn');
const soilUseBtn = document.getElementById('soil-use-btn');
const soilCloseBtn = document.getElementById('soil-close-btn');
const soilPreview = document.getElementById('soil-preview');
const soilVisionLoading = document.getElementById('soil-vision-loading');
const soilVisionResult = document.getElementById('soil-vision-result');

// Soil report elements
const soilReportInput = document.getElementById('soil-report-input');
const reportStatusEl = document.getElementById('report-status');

let soilStream = null;
let soilFacingMode = 'environment';

function t(key, fallback) {
  return (window.appI18n && window.appI18n.get(key)) || fallback;
}

function setBadge(field, status, label, tooltip = '') {
  const badge = document.querySelector(`[data-badge="${field}"]`);
  if (!badge) return;
  badge.className = `source-badge ${status}`;
  badge.textContent = label;
  badge.title = tooltip;
}

function setFieldValue(field, value, status, label, tooltip = '') {
  const input = cropForm.querySelector(`[name="${field}"]`);
  if (!input || value === null || value === undefined || Number.isNaN(Number(value))) return;
  input.value = value;
  setBadge(field, status, label, tooltip);
}

// Track manual edits
cropForm.querySelectorAll('input[type="number"]').forEach(inp => {
  inp.addEventListener('input', () => {
    if (inp.value.trim() === '') {
      inp.dataset.source = '';
      setBadge(inp.name, 'missing', 'Missing');
    } else {
      setBadge(inp.name, 'measured', 'Manual', 'Value entered by you.');
    }
  });
});

async function loadRanges() {
  try {
    const r = await fetch(`/api/crop/ranges?lang=${document.documentElement.lang || 'en'}`);
    const j = await r.json();
    if (j.status === 'success') window.cropRanges = j.data;
  } catch (_) {}
}
loadRanges();

// ---------------- FEATURE 1: LOCATION & WEATHER ----------------
function showLocStatus(msg, type) {
  locStatusEl.textContent = msg;
  locStatusEl.className = `alert ${type}`;
}

function applyKarnatakaSoil(kSoil, soilEstimate, soilGrids) {
  const hasAll = s => s && s.available && ['N', 'P', 'K', 'ph'].every(k => s[k] !== null && s[k] !== undefined);
  const chosen = hasAll(kSoil) ? kSoil : (hasAll(soilEstimate) ? soilEstimate : null);
  if (chosen) {
    const isEstimated = chosen.status === 'ai_estimated';
    const badgeStatus = isEstimated ? 'estimated' : 'verified';
    const badgeText = isEstimated ? 'AI Estimated' : 'Dataset Verified';
    const tooltip = isEstimated ? ESTIMATE_TOOLTIP : `Median of ${chosen.record_count} Karnataka Soil Health dataset record(s).`;
    for (const key of ['N', 'P', 'K', 'ph']) {
      const inp = cropForm.querySelector(`[name="${key}"]`);
      if (chosen[key] !== null && chosen[key] !== undefined && inp && inp.dataset.source !== 'lab_measured') {
        inp.dataset.source = chosen.status;
        setFieldValue(key, chosen[key], badgeStatus, badgeText, tooltip);
      }
    }
    if (isEstimated) {
      const zoneTxt = chosen.zone ? `${chosen.zone.replace('_', ' ')} zone, ${chosen.soil_type || 'regional soil'}` : 'regional soil';
      soilHealthStatusEl.textContent = `AI Estimated (${zoneTxt}) for ${chosen.village || chosen.district || lastLocation?.district || 'this location'}. This is a regional estimate, not a laboratory soil measurement.`;
      soilHealthStatusEl.className = 'alert success';
    } else {
      const distTxt = (chosen.distance_km !== null && chosen.distance_km !== undefined) ? ` · ${chosen.distance_km} km away` : '';
      soilHealthStatusEl.textContent = `Dataset Verified: ${chosen.source} · Survey ${chosen.survey_year}${distTxt} (${chosen.village || chosen.district || 'Karnataka'})`;
      soilHealthStatusEl.className = 'alert success';
    }
  } else {
    soilHealthStatusEl.textContent = (kSoil && kSoil.note) || 'Soil information could not be retrieved for this location. Please edit the soil values manually or upload a lab report.';
    soilHealthStatusEl.className = 'alert error';
    const phInput = cropForm.querySelector('[name="ph"]');
    if (soilGrids && soilGrids.available && soilGrids.ph_estimate !== null && soilGrids.ph_estimate !== undefined && (!phInput.value || phInput.dataset.source === 'estimated')) {
      phInput.dataset.source = 'estimated';
      setFieldValue('ph', soilGrids.ph_estimate, 'estimated', 'AI Estimated', ESTIMATE_TOOLTIP);
    }
  }
}

function setLoading(show) {
  if (!soilLoadingEl) return;
  soilLoadingEl.classList.toggle('hidden', !show);
}

async function fetchRegionData(payload) {
  showLocStatus(t('loading', 'Fetching region, weather, and soil data…'), 'success');
  setLoading(true);
  try {
    const r = await fetch('/api/location/detect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, lang: document.documentElement.lang || 'en' }),
    });
    const j = await r.json();
    if (j.status !== 'success') {
      setLoading(false);
      showLocStatus(j.message || 'Unable to fetch location data.', 'error');
      return;
    }

    const { location, weather, soil, karnataka_soil: kSoil, soil_estimate: soilEstimate } = j.data;
    lastLocation = {
      lat: location.latitude,
      lon: location.longitude,
      district: location.district || '',
      village: location.village || '',
      block: location.taluk || location.block || '',
    };
    const placeText = [location.village, location.district, location.state, location.country].filter(Boolean).join(', ') || `${location.latitude}, ${location.longitude}`;
    showLocStatus(`Location resolved: ${placeText}`, 'success');

    if (weather && weather.available) {
      setFieldValue('temperature', weather.temperature, 'measured', 'Measured (Open-Meteo)', 'Current weather from Open-Meteo.');
      setFieldValue('humidity', weather.humidity, 'measured', 'Measured (Open-Meteo)', 'Current weather from Open-Meteo.');
      if (weather.rainfall !== null && weather.rainfall !== undefined) {
        setFieldValue('rainfall', weather.rainfall, 'measured', 'Measured (30d Open-Meteo)', '30-day rainfall from Open-Meteo.');
      }
    } else {
      showLocStatus(`Location resolved: ${placeText}. Weather data could not be retrieved, so recommendations need weather values.`, 'error');
    }

    applyKarnatakaSoil(kSoil, soilEstimate, soil);
    setLoading(false);
    const activeSoil = (kSoil && kSoil.available) ? kSoil : soilEstimate;

    locSummaryEl.innerHTML = `
      <div class="info-item"><strong>Coordinates</strong><span>${location.latitude}, ${location.longitude}</span></div>
      <div class="info-item"><strong>Village / Taluk / District / State</strong><span>${location.village || '—'} / ${location.taluk || location.block || '—'} / ${location.district || 'Unavailable'} / ${location.state || 'Unavailable'}</span></div>
      <div class="info-item"><strong>Weather (${weather.source})</strong><span>${weather.available ? `${weather.temperature}°C, ${weather.humidity}% RH, ${weather.rainfall} mm (30d)` : 'Unavailable'}</span></div>
      <div class="info-item"><strong>Soil Data Source</strong><span>${activeSoil && activeSoil.available ? (activeSoil.status === 'ai_estimated' ? `AI Estimated · ${(activeSoil.zone || '').replace('_', ' ')} zone${activeSoil.soil_type ? ` · ${activeSoil.soil_type}` : ''}` : `Dataset Verified · ${activeSoil.survey_year || ''}${activeSoil.distance_km !== null && activeSoil.distance_km !== undefined ? ` · ${activeSoil.distance_km} km` : ''}`) : (soil.available ? `${soil.texture_class}, pH ~${soil.ph_estimate ?? 'N/A'} <em class="tag-est">AI Estimated</em>` : 'Data unavailable')}</span></div>
    `;
    locSummaryEl.classList.remove('hidden');
    autoPredictIfReady();
  } catch (err) {
    setLoading(false);
    showLocStatus('Network error while fetching location or weather data.', 'error');
  }
}

refreshSoilBtn.addEventListener('click', async () => {
  if (!lastLocation) {
    showLocStatus('Detect or search a location first before refreshing soil data.', 'error');
    return;
  }
  soilHealthStatusEl.textContent = 'Refreshing soil data…';
  soilHealthStatusEl.className = 'alert success';
  setLoading(true);
  try {
    const r = await fetch('/api/soil/refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...lastLocation, lang: document.documentElement.lang || 'en' }),
    });
    const j = await r.json();
    setLoading(false);
    if (j.status !== 'success') {
      soilHealthStatusEl.textContent = j.message || 'Unable to refresh soil data.';
      soilHealthStatusEl.className = 'alert error';
      return;
    }
    applyKarnatakaSoil(j.data.karnataka_soil, j.data.soil_estimate, j.data.soil);
    autoPredictIfReady();
  } catch (_) {
    setLoading(false);
    soilHealthStatusEl.textContent = 'Network error while refreshing soil data.';
    soilHealthStatusEl.className = 'alert error';
  }
});

detectLocBtn.addEventListener('click', () => {
  if (!navigator.geolocation) {
    showLocStatus('Browser GPS is not supported. Please search your district/state manually.', 'error');
    return;
  }
  showLocStatus('Requesting GPS permission…', 'success');
  navigator.geolocation.getCurrentPosition(
    pos => fetchRegionData({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
    err => {
      if (err.code === 1) {
        showLocStatus('Location permission denied. Use manual district/state search below.', 'error');
      } else {
        showLocStatus('Unable to detect GPS location. Use manual district/state search below.', 'error');
      }
    },
    { enableHighAccuracy: false, timeout: 10000 }
  );
});

searchLocBtn.addEventListener('click', () => {
  const q = manualLocInput.value.trim();
  if (!q) {
    showLocStatus('Please enter a district, city, or state name.', 'error');
    return;
  }
  fetchRegionData({ query: q });
});

// ---------------- FEATURE 2: SOIL IMAGE ANALYSIS ----------------
function stopSoilCamera() {
  if (soilStream) {
    soilStream.getTracks().forEach(tr => tr.stop());
    soilStream = null;
  }
  soilVideo.srcObject = null;
}

function showSoilCamError(msg) {
  soilCamError.textContent = msg;
  soilCamError.classList.remove('hidden');
}

async function startSoilCamera() {
  soilCamError.classList.add('hidden');
  soilCameraPanel.classList.remove('hidden');
  soilCanvas.classList.add('hidden');
  soilVideo.classList.remove('hidden');
  soilCaptureBtn.classList.remove('hidden');
  soilSwitchBtn.classList.remove('hidden');
  soilRetakeBtn.classList.add('hidden');
  soilUseBtn.classList.add('hidden');

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showSoilCamError(t('camera_unsupported', 'Camera requires HTTPS or localhost. Please upload a soil image.'));
    soilCaptureBtn.classList.add('hidden');
    soilSwitchBtn.classList.add('hidden');
    return;
  }

  stopSoilCamera();
  try {
    soilStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: soilFacingMode }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
  } catch (err) {
    try {
      soilStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    } catch (e2) {
      showSoilCamError(t('camera_denied', 'Camera permission denied or unavailable. Please upload a soil image.'));
      soilCaptureBtn.classList.add('hidden');
      soilSwitchBtn.classList.add('hidden');
      return;
    }
  }
  soilVideo.srcObject = soilStream;
  try { await soilVideo.play(); } catch (_) {}
}

soilCameraBtn.addEventListener('click', startSoilCamera);
soilSwitchBtn.addEventListener('click', () => {
  soilFacingMode = soilFacingMode === 'environment' ? 'user' : 'environment';
  startSoilCamera();
});

soilCaptureBtn.addEventListener('click', () => {
  if (!soilVideo.videoWidth) return;
  soilCanvas.width = soilVideo.videoWidth;
  soilCanvas.height = soilVideo.videoHeight;
  soilCanvas.getContext('2d').drawImage(soilVideo, 0, 0, soilCanvas.width, soilCanvas.height);
  soilVideo.classList.add('hidden');
  soilCanvas.classList.remove('hidden');
  soilCaptureBtn.classList.add('hidden');
  soilSwitchBtn.classList.add('hidden');
  soilRetakeBtn.classList.remove('hidden');
  soilUseBtn.classList.remove('hidden');
});

soilRetakeBtn.addEventListener('click', () => {
  soilCanvas.classList.add('hidden');
  soilVideo.classList.remove('hidden');
  soilCaptureBtn.classList.remove('hidden');
  soilSwitchBtn.classList.remove('hidden');
  soilRetakeBtn.classList.add('hidden');
  soilUseBtn.classList.add('hidden');
});

soilUseBtn.addEventListener('click', () => {
  soilCanvas.toBlob(blob => {
    if (!blob) return;
    const file = new File([blob], `soil-capture-${Date.now()}.jpg`, { type: 'image/jpeg' });
    stopSoilCamera();
    soilCameraPanel.classList.add('hidden');
    analyzeSoilFile(file);
  }, 'image/jpeg', 0.92);
});

soilCloseBtn.addEventListener('click', () => {
  stopSoilCamera();
  soilCameraPanel.classList.add('hidden');
});

soilFileInput.addEventListener('change', () => {
  if (soilFileInput.files[0]) analyzeSoilFile(soilFileInput.files[0]);
});

async function analyzeSoilFile(file) {
  if (!['image/jpeg', 'image/png'].includes(file.type)) {
    alert(t('invalid_file', 'Only JPG, JPEG and PNG files are allowed'));
    return;
  }
  soilPreview.src = URL.createObjectURL(file);
  soilPreview.classList.remove('hidden');
  soilVisionLoading.classList.remove('hidden');
  soilVisionResult.innerHTML = '';

  const form = new FormData();
  form.append('image', file);
  form.append('lang', document.documentElement.lang || 'en');

  try {
    const r = await fetch('/api/soil/analyze-image', { method: 'POST', body: form });
    const j = await r.json();
    soilVisionLoading.classList.add('hidden');
    if (j.status !== 'success') {
      soilVisionResult.innerHTML = `<div class="alert error">${j.message}</div>`;
      return;
    }
    const d = j.data;
    soilVisionResult.innerHTML = `
      <div class="soil-analysis-box">
        <p><strong>Visible Colour:</strong> ${d.soil_color}</p>
        <p><strong>Surface Texture:</strong> ${d.texture_appearance}</p>
        <p><strong>Visual Moisture Cue:</strong> ${d.visual_moisture_cue}</p>
        <ul>${d.characteristics.map(c => `<li>${c}</li>`).join('')}</ul>
        <div class="alert error">${d.limitations}</div>
      </div>
    `;
  } catch (_) {
    soilVisionLoading.classList.add('hidden');
    soilVisionResult.innerHTML = `<div class="alert error">Failed to analyze soil image.</div>`;
  }
}

// ---------------- FEATURE 3: SOIL TEST REPORT ----------------
soilReportInput.addEventListener('change', async () => {
  const file = soilReportInput.files[0];
  if (!file) return;
  const form = new FormData();
  form.append('report', file);

  reportStatusEl.textContent = 'Parsing soil test report…';
  reportStatusEl.className = 'alert success';

  try {
    const r = await fetch('/api/soil/parse-report', { method: 'POST', body: form });
    const j = await r.json();
    if (j.status !== 'success') {
      reportStatusEl.textContent = j.message;
      reportStatusEl.className = 'alert error';
      return;
    }
    const { extracted, missing } = j.data;
    const keys = Object.keys(extracted);
    if (keys.length === 0) {
      reportStatusEl.textContent = 'No NPK/pH values could be extracted from this file. Please enter them manually below.';
      reportStatusEl.className = 'alert error';
      return;
    }
    for (const [k, val] of Object.entries(extracted)) {
      const inp = cropForm.querySelector(`[name="${k}"]`);
      if (inp) inp.dataset.source = 'lab_measured';
      setFieldValue(k, val, 'measured', 'From your report', 'Value extracted from your uploaded soil report.');
    }
    reportStatusEl.textContent = `Extracted: ${keys.join(', ')}.${missing.length ? ` Still missing: ${missing.join(', ')}.` : ''}`;
    reportStatusEl.className = 'alert success';
    autoPredictIfReady();
  } catch (_) {
    reportStatusEl.textContent = 'Error reading soil report.';
    reportStatusEl.className = 'alert error';
  }
});

// ---------------- FEATURE 4: CROP RECOMMENDATION ----------------
const CROP_REQUIRED = ['N', 'P', 'K', 'ph', 'temperature', 'humidity', 'rainfall'];

async function runCropPrediction(auto = false) {
  if (auto) {
    autoPredictStatusEl.textContent = 'Auto-running crop recommendation from location data…';
    autoPredictStatusEl.classList.remove('hidden');
  }
  formErrorEl.classList.add('hidden');

  const raw = Object.fromEntries(new FormData(cropForm).entries());
  const missing = CROP_REQUIRED.filter(k => raw[k] === undefined || raw[k].trim() === '');
  if (missing.length > 0) {
    if (auto) {
      autoPredictStatusEl.classList.add('hidden');
      return;
    }
    formErrorEl.textContent = `Please provide missing values: ${missing.join(', ')}`;
    formErrorEl.classList.remove('hidden');
    return;
  }

  const data = {};
  for (const k of CROP_REQUIRED) data[k] = Number(raw[k]);
  data.lang = document.documentElement.lang || 'en';

  const ranges = window.cropRanges || {};
  for (const k of CROP_REQUIRED) {
    if (ranges[k] && (data[k] < ranges[k].min || data[k] > ranges[k].max)) {
      formErrorEl.textContent = `${k} must be between ${ranges[k].min.toFixed(1)} and ${ranges[k].max.toFixed(1)} (entered: ${data[k]}).`;
      formErrorEl.classList.remove('hidden');
      return;
    }
  }

  const btn = cropForm.querySelector('button[type="submit"]');
  if (btn) btn.disabled = true;
  try {
    const r = await fetch('/api/crop/predict', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    const j = await r.json();
    if (btn) btn.disabled = false;
    if (j.status !== 'success') {
      if (auto) autoPredictStatusEl.classList.add('hidden');
      formErrorEl.textContent = j.message;
      formErrorEl.classList.remove('hidden');
      return;
    }

    document.getElementById('crop-list').innerHTML = j.data.top3.map((x, i) => `
      <div class="card crop-rec-card">
        <div class="pred-row">
          <strong>${i + 1}. ${x.crop_display || x.crop}</strong>
          <span class="severity">${x.confidence}%</span>
        </div>
        <div class="conf-bar"><div class="conf-fill" style="width:${Math.min(100, x.confidence)}%"></div></div>
        ${x.suitability ? `<p class="rec-meta"><strong>Crop suitability:</strong> ${x.suitability} · <strong>Confidence score:</strong> ${x.confidence}%</p>` : ''}
        ${x.reasons ? `<ul class="reason-list">${x.reasons.map(rs => `<li>${rs}</li>`).join('')}</ul>` : ''}
        ${x.fertilizer ? `<div class="guidance-box"><p><strong>Fertilizer suggestion:</strong> ${x.fertilizer}</p></div>` : ''}
        ${x.guidance ? `
          <div class="guidance-box">
            <p><strong>Season:</strong> ${x.guidance.season}</p>
            <p><strong>Soil:</strong> ${x.guidance.soil}</p>
            <p><strong>Water:</strong> ${x.guidance.water}</p>
          </div>
        ` : ''}
      </div>
    `).join('');
    if (auto) {
      autoPredictStatusEl.textContent = 'Top 3 recommendations updated automatically from your location.';
      autoPredictStatusEl.classList.remove('hidden');
    }
  } catch (_) {
    if (btn) btn.disabled = false;
    if (auto) autoPredictStatusEl.classList.add('hidden');
    formErrorEl.textContent = t('server_error', 'The server encountered an unexpected error');
    formErrorEl.classList.remove('hidden');
  }
}

function autoPredictIfReady() {
  const raw = Object.fromEntries(new FormData(cropForm).entries());
  const ready = CROP_REQUIRED.every(k => raw[k] !== undefined && raw[k].trim() !== '');
  if (ready) runCropPrediction(true);
}

cropForm.addEventListener('submit', e => {
  e.preventDefault();
  runCropPrediction(false);
});

window.addEventListener('beforeunload', stopSoilCamera);
