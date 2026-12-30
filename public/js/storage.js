const DEFAULT_HEADERS = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'XMLHttpRequest'
};

async function parseJsonResponse(res) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (HTTP ${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function fetchCurrentUser() {
  const res = await fetch('/api/auth/me', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { 'X-Requested-With': 'XMLHttpRequest' }
  });
  if (res.status === 401) return { authenticated: false, user: null, data: null };
  return parseJsonResponse(res);
}

export async function loginUser(username, password) {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: DEFAULT_HEADERS,
    body: JSON.stringify({ username, password })
  });
  return parseJsonResponse(res);
}

export async function registerUser(username, password) {
  const res = await fetch('/api/auth/register', {
    method: 'POST',
    credentials: 'same-origin',
    headers: DEFAULT_HEADERS,
    body: JSON.stringify({ username, password })
  });
  return parseJsonResponse(res);
}

export async function logoutUser() {
  const res = await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'same-origin',
    headers: DEFAULT_HEADERS
  });
  return parseJsonResponse(res);
}

// Sequential queue so rapid edits always arrive at MongoDB in order
let syncChain = Promise.resolve();

export function syncUserDataToDb(payload) {
  const snapshot = JSON.parse(JSON.stringify(payload));
  syncChain = syncChain
    .catch(() => {})
    .then(async () => {
      const res = await fetch('/api/user/data', {
        method: 'PUT',
        credentials: 'same-origin',
        headers: DEFAULT_HEADERS,
        body: JSON.stringify(snapshot)
      });
      return parseJsonResponse(res);
    });
  return syncChain;
}

export async function updateDisplayBadgeInDb(badgeId, updates) {
  const res = await fetch(`/api/display-badges/${encodeURIComponent(badgeId)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: DEFAULT_HEADERS,
    body: JSON.stringify(updates)
  });
  return parseJsonResponse(res);
}