/* Shared client-side helpers for Pharmentia Events Portal */

const ADMIN_TOKEN_KEY = 'pharmentia_admin_token';

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeImageUrl(url) {
  const trimmed = String(url || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/')) {
    return trimmed;
  }
  return '';
}

function formatEventDate(dateStr) {
  if (!dateStr) return 'TBA';
  const parsed = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
}

function formatDateRange(startDate, endDate) {
  const start = formatEventDate(startDate);
  if (!endDate || endDate === startDate) return start;
  return `${start} – ${formatEventDate(endDate)}`;
}

function formatDateTimeDisplay(dtStr) {
  if (!dtStr) return '';
  const parsed = new Date(dtStr);
  if (Number.isNaN(parsed.getTime())) return dtStr;
  return parsed.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function formatTime12h(hhmm) {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return '';
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12).padStart(2, '0')}:${mStr} ${period}`;
}

function renderPosterMarkup(event) {
  const safePoster = sanitizeImageUrl(event.posterUrl);
  if (safePoster) {
    return `<img src="${escapeHtml(safePoster)}" alt="${escapeHtml(event.title)}" class="event-poster">`;
  }
  return `<div class="event-poster-fallback">${escapeHtml(event.category || 'EVENT')} // PHARMENTIA</div>`;
}

function renderSeatText(event) {
  const count = Number(event.registeredCount || 0);
  if (!event.maxSeats || event.maxSeats <= 0) {
    return `${count} enrolled`;
  }
  const left = Math.max(0, Number(event.maxSeats) - count);
  return `${left} / ${event.maxSeats} seats left`;
}

function getRegistrationBadge(ev) {
  const state = ev.registrationState || (ev.isOpen ? 'open' : 'closed');
  if (state === 'open') return { text: 'Open', cls: 'badge-open', canEnroll: true };
  if (state === 'upcoming') return { text: 'Opens Soon', cls: '', canEnroll: false };
  if (state === 'deadline_passed') return { text: 'Deadline Passed', cls: 'badge-closed', canEnroll: false };
  if (state === 'full') return { text: 'Seats Full', cls: 'badge-closed', canEnroll: false };
  return { text: 'Closed', cls: 'badge-closed', canEnroll: false };
}

const PRODUCTION_API_BASE = 'https://pharmentia-web-2.onrender.com';

function resolveApiUrl(url) {
  if (!url.startsWith('/')) return url;
  const { protocol, hostname, port } = window.location;
  const isLocalHost = hostname === 'localhost' || hostname === '127.0.0.1';
  if (protocol === 'file:' || (isLocalHost && port && port !== '5000' && port !== '5050')) {
    return `http://localhost:5000${url}`;
  }
  // When hosted on custom domain / Static Site (httpspharmentia.co.in), route API calls to Render Web Service
  if (!isLocalHost && !hostname.includes('pharmentia-web-2.onrender.com')) {
    return `${PRODUCTION_API_BASE}${url}`;
  }
  return url;
}

async function apiRequest(url, options = {}) {
  const targetUrl = resolveApiUrl(url);
  let response;
  try {
    response = await fetch(targetUrl, options);
  } catch {
    throw new Error('Cannot connect to the Pharmentia server. If running on Render free tier, wait 20-30s for server wake-up and try again.');
  }
  // Retry once automatically if Render free instance returns 502/503 while waking from sleep
  if ((response.status === 502 || response.status === 503) && (!options.method || options.method === 'GET')) {
    await new Promise((r) => setTimeout(r, 2500));
    response = await fetch(targetUrl, options).catch(() => response);
  }
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error(`Server returned an unexpected response (${response.status}). Please wait a moment and try again.`);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}

function getAdminToken() {
  return sessionStorage.getItem(ADMIN_TOKEN_KEY) || '';
}

function adminAuthHeaders() {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${getAdminToken()}`
  };
}

/**
 * Shared Private Portal login & session gate for admin.html and add-event.html
 */
function initAdminPortalAuth({ onUnlock }) {
  const loginSection = document.getElementById('loginSection');
  const dashboardSection = document.getElementById('dashboardSection');
  const logoutBtn = document.getElementById('logoutBtn');
  const loginForm = document.getElementById('adminLoginForm');
  const loginError = document.getElementById('loginError');
  const loginBtn = document.getElementById('loginBtn');

  function showLocked() {
    sessionStorage.removeItem(ADMIN_TOKEN_KEY);
    loginSection.classList.remove('hidden');
    dashboardSection.classList.add('hidden');
    logoutBtn.classList.add('hidden');
  }

  function showUnlocked() {
    loginSection.classList.add('hidden');
    dashboardSection.classList.remove('hidden');
    logoutBtn.classList.remove('hidden');
    if (typeof onUnlock === 'function') onUnlock();
  }

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    loginError.classList.add('hidden');
    loginBtn.disabled = true;

    try {
      const data = await apiRequest('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: document.getElementById('adminEmail').value.trim(),
          password: document.getElementById('adminPassword').value
        })
      });
      sessionStorage.setItem(ADMIN_TOKEN_KEY, data.token);
      showUnlocked();
    } catch (err) {
      loginError.textContent = err.message;
      loginError.classList.remove('hidden');
    } finally {
      loginBtn.disabled = false;
    }
  });

  logoutBtn.addEventListener('click', showLocked);

  (async () => {
    if (!getAdminToken()) {
      showLocked();
      return;
    }
    try {
      await apiRequest('/api/admin/me', { headers: adminAuthHeaders() });
      showUnlocked();
    } catch {
      showLocked();
    }
  })();

  return { showLocked, showUnlocked };
}
