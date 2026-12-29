(() => {
  'use strict';

  const AUTH_STORAGE_KEY = 'aip_c01_cloud_auth_v1';
  const PKCE_STORAGE_KEY = 'aip_c01_pkce_state_v1';
  const META_STORAGE_KEY = 'aip_c01_sync_meta_v1';
  const VALID_PAIR_CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;

  const PROVIDER_LABELS = {
    Google: 'Google',
    Facebook: 'Facebook / Meta',
    LoginWithAmazon: 'Amazon'
  };

  let hooks = {
    getLocalSnapshot: null,
    applyMergedSnapshot: null
  };

  let syncState = {
    auth: null,
    status: 'local',
    statusText: 'Saved locally on this device',
    lastSyncedAt: 0,
    pushTimer: null,
    pairCode: '',
    pairExpiresAt: 0,
    pairTimer: null
  };

  const $ = (id) => document.getElementById(id);

  function getConfig() {
    const raw = window.AIP_SYNC_CONFIG || {};
    const cognitoDomain = String(raw.cognitoDomain || '').replace(/\/+$/, '');
    const apiBaseUrl = String(raw.apiBaseUrl || '').replace(/\/+$/, '');
    const clientId = String(raw.clientId || '').trim();
    const enabled = Boolean(raw.enabled && cognitoDomain && clientId && apiBaseUrl);
    const pairEnabled = Boolean(raw.enabled && apiBaseUrl);
    const defaultRedirect = `${window.location.origin}${window.location.pathname}`;
    const redirectUri = String(raw.redirectUri || '').trim() || defaultRedirect;
    const providers = Object.assign(
      { Google: true, Facebook: true, LoginWithAmazon: true },
      raw.providers || {}
    );
    return { enabled, pairEnabled, cognitoDomain, clientId, apiBaseUrl, redirectUri, providers };
  }

  function loadStoredAuth() {
    try {
      const raw = localStorage.getItem(AUTH_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && parsed.idToken && parsed.user ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function saveStoredAuth(authObj) {
    try {
      if (!authObj) localStorage.removeItem(AUTH_STORAGE_KEY);
      else localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(authObj));
    } catch (_) {}
  }

  function loadSyncMeta() {
    try {
      const raw = localStorage.getItem(META_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function saveSyncMeta(patch) {
    try {
      const next = Object.assign(loadSyncMeta(), patch);
      localStorage.setItem(META_STORAGE_KEY, JSON.stringify(next));
      return next;
    } catch (_) {
      return {};
    }
  }

  function base64UrlEncode(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function randomUrlSafeString(byteLen) {
    const arr = new Uint8Array(byteLen);
    crypto.getRandomValues(arr);
    return base64UrlEncode(arr);
  }

  async function sha256Base64Url(str) {
    const data = new TextEncoder().encode(str);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return base64UrlEncode(new Uint8Array(digest));
  }

  function decodeJwtPayload(jwt) {
    try {
      const part = String(jwt || '').split('.')[1];
      if (!part) return null;
      const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const jsonStr = decodeURIComponent(
        atob(padded)
          .split('')
          .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
          .join('')
      );
      return JSON.parse(jsonStr);
    } catch (_) {
      return null;
    }
  }

  function parseUserFromIdToken(idToken, fallbackProvider) {
    const claims = decodeJwtPayload(idToken) || {};
    let provider = fallbackProvider || 'Cloud Account';
    if (Array.isArray(claims.identities) && claims.identities[0] && claims.identities[0].providerName) {
      provider = PROVIDER_LABELS[claims.identities[0].providerName] || claims.identities[0].providerName;
    }
    return {
      sub: claims.sub || '',
      email: claims.email || '',
      name: claims.name || claims.given_name || (claims.email ? claims.email.split('@')[0] : 'AWS Candidate'),
      provider
    };
  }

  function formatShortTime(ts) {
    if (!ts) return 'Never';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return 'Never';
    return d.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit'
    });
  }

  // ---------- Conflict-Free 300-Question Mastery Bank Merge ----------
  function mergeSnapshots(localSnap, remoteSnap) {
    const loc = localSnap || {};
    const rem = remoteSnap || {};
    const resetAt = Math.max(Number(loc.resetAt) || 0, Number(rem.resetAt) || 0);

    const mergedMastery = {};
    const allIds = new Set([
      ...Object.keys(loc.mastery || {}),
      ...Object.keys(rem.mastery || {})
    ]);
    allIds.forEach((qId) => {
      const a = loc.mastery && loc.mastery[qId];
      const b = rem.mastery && rem.mastery[qId];
      const aValid = a && (a.lastSeenAt || 0) > resetAt;
      const bValid = b && (b.lastSeenAt || 0) > resetAt;
      if (!aValid && !bValid) return;
      if (aValid && !bValid) {
        mergedMastery[qId] = a;
      } else if (!aValid && bValid) {
        mergedMastery[qId] = b;
      } else {
        const aTs = a.lastSeenAt || 0;
        const bTs = b.lastSeenAt || 0;
        if (aTs > bTs) mergedMastery[qId] = a;
        else if (bTs > aTs) mergedMastery[qId] = b;
        else mergedMastery[qId] = (a.attempts || 0) >= (b.attempts || 0) ? a : b;
      }
    });

    const logMap = new Map();
    [...(loc.masteryLog || []), ...(rem.masteryLog || [])].forEach((ev) => {
      if (!ev || !ev.qId || (ev.ts || 0) <= resetAt) return;
      const key = `${ev.ts}_${ev.qId}`;
      if (!logMap.has(key)) logMap.set(key, ev);
    });
    const mergedLog = Array.from(logMap.values())
      .sort((a, b) => (b.ts || 0) - (a.ts || 0))
      .slice(0, 40);

    return {
      updatedAt: Math.max(Date.now(), loc.updatedAt || 0, rem.updatedAt || 0),
      resetAt,
      mastery: mergedMastery,
      masteryLog: mergedLog
    };
  }

  // ---------- OAuth 2.0 + PKCE Flow (Amazon Cognito) ----------
  async function startSignIn(providerName) {
    const cfg = getConfig();
    if (!cfg.enabled) {
      showModalMessage(
        'Cloud Sign-In requires your free-tier AWS Cognito backend to be deployed first. Follow cloud-sync/SETUP.md (takes ~10 min), or use Export/Import Mastery (.json) below right now.',
        'warn'
      );
      return;
    }
    if (!cfg.providers[providerName]) {
      showModalMessage(`${PROVIDER_LABELS[providerName] || providerName} is disabled in sync-config.js.`, 'warn');
      return;
    }

    const codeVerifier = randomUrlSafeString(48);
    const codeChallenge = await sha256Base64Url(codeVerifier);
    const stateToken = randomUrlSafeString(24);

    sessionStorage.setItem(
      PKCE_STORAGE_KEY,
      JSON.stringify({
        codeVerifier,
        state: stateToken,
        provider: PROVIDER_LABELS[providerName] || providerName,
        createdAt: Date.now()
      })
    );

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: cfg.clientId,
      redirect_uri: cfg.redirectUri,
      scope: 'openid email profile',
      identity_provider: providerName,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state: stateToken
    });

    window.location.assign(`${cfg.cognitoDomain}/oauth2/authorize?${params.toString()}`);
  }

  async function handleOAuthCallbackIfPresent() {
    const url = new URL(window.location.href);
    const code = url.searchParams.get('code');
    const returnedState = url.searchParams.get('state');
    const errParam = url.searchParams.get('error');
    const errDesc = url.searchParams.get('error_description');

    if (!code && !errParam) return false;

    url.searchParams.delete('code');
    url.searchParams.delete('state');
    url.searchParams.delete('error');
    url.searchParams.delete('error_description');
    window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);

    if (errParam) {
      setSyncStatus('error', `Sign-in canceled or failed (${errDesc || errParam})`);
      return false;
    }

    const cfg = getConfig();
    if (!cfg.enabled) return false;

    let pkce = null;
    try {
      pkce = JSON.parse(sessionStorage.getItem(PKCE_STORAGE_KEY) || 'null');
      sessionStorage.removeItem(PKCE_STORAGE_KEY);
    } catch (_) {}

    if (!pkce || !pkce.codeVerifier || pkce.state !== returnedState) {
      setSyncStatus('error', 'Sign-in verification failed (state mismatch). Please try again.');
      return false;
    }

    setSyncStatus('syncing', 'Completing sign-in…');
    try {
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: cfg.clientId,
        code,
        redirect_uri: cfg.redirectUri,
        code_verifier: pkce.codeVerifier
      });

      const res = await fetch(`${cfg.cognitoDomain}/oauth2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      });

      if (!res.ok) throw new Error(`Token exchange failed (HTTP ${res.status})`);

      const tokens = await res.json();
      const user = parseUserFromIdToken(tokens.id_token, pkce.provider);
      syncState.auth = {
        idToken: tokens.id_token,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token || '',
        expiresAt: Date.now() + (Number(tokens.expires_in) || 3600) * 1000,
        user
      };
      saveStoredAuth(syncState.auth);
      renderAuthUI();
      await syncNow({ pullFirst: true });
      return true;
    } catch (err) {
      setSyncStatus('error', `Sign-in failed: ${err.message}`);
      return false;
    }
  }

  async function ensureFreshToken() {
    const cfg = getConfig();
    if (!cfg.enabled || !syncState.auth) return null;

    if (syncState.auth.expiresAt && syncState.auth.expiresAt - Date.now() > 120000) {
      return syncState.auth.idToken;
    }

    if (!syncState.auth.refreshToken) {
      signOutLocal('Session expired — please sign in again');
      return null;
    }

    try {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: cfg.clientId,
        refresh_token: syncState.auth.refreshToken
      });
      const res = await fetch(`${cfg.cognitoDomain}/oauth2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const tokens = await res.json();
      syncState.auth = {
        ...syncState.auth,
        idToken: tokens.id_token || syncState.auth.idToken,
        accessToken: tokens.access_token || syncState.auth.accessToken,
        expiresAt: Date.now() + (Number(tokens.expires_in) || 3600) * 1000,
        user: tokens.id_token
          ? parseUserFromIdToken(tokens.id_token, syncState.auth.user && syncState.auth.user.provider)
          : syncState.auth.user
      };
      saveStoredAuth(syncState.auth);
      return syncState.auth.idToken;
    } catch (_) {
      signOutLocal('Session expired — please sign in again');
      return null;
    }
  }

  function signOutLocal(reasonText) {
    syncState.auth = null;
    saveStoredAuth(null);
    setSyncStatus('local', reasonText || 'Signed out • Saved locally on this device');
    renderAuthUI();
  }

  function signOut() {
    const cfg = getConfig();
    signOutLocal('Signed out • Saved locally on this device');
    if (cfg.enabled) {
      const params = new URLSearchParams({
        client_id: cfg.clientId,
        logout_uri: cfg.redirectUri
      });
      window.location.assign(`${cfg.cognitoDomain}/logout?${params.toString()}`);
    }
  }

  // ---------- Authenticated Cloud Sync (300-Question Mastery Bank Only) ----------
  async function syncNow(opts = {}) {
    const cfg = getConfig();
    if (!cfg.enabled || !syncState.auth || !hooks.getLocalSnapshot) return false;

    const token = await ensureFreshToken();
    if (!token) return false;

    setSyncStatus('syncing', 'Syncing mastery with AWS Cloud…');
    try {
      const localSnap = hooks.getLocalSnapshot();
      const meta = loadSyncMeta();
      localSnap.resetAt = Math.max(Number(localSnap.resetAt) || 0, Number(meta.resetAt) || 0);

      let snapshotToPush = localSnap;

      if (opts.pullFirst !== false) {
        const getRes = await fetch(`${cfg.apiBaseUrl}/progress`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` }
        });
        if (!getRes.ok) throw new Error(`Cloud load failed (HTTP ${getRes.status})`);
        const remoteSnap = await getRes.json();
        snapshotToPush = mergeSnapshots(localSnap, remoteSnap);
        saveSyncMeta({ resetAt: snapshotToPush.resetAt || 0 });
        if (hooks.applyMergedSnapshot) {
          hooks.applyMergedSnapshot(snapshotToPush);
        }
      }

      const putRes = await fetch(`${cfg.apiBaseUrl}/progress`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(snapshotToPush)
      });
      if (!putRes.ok) throw new Error(`Cloud save failed (HTTP ${putRes.status})`);
      const saved = await putRes.json();
      syncState.lastSyncedAt = saved.updatedAt || Date.now();
      saveSyncMeta({ lastSyncedAt: syncState.lastSyncedAt });
      setSyncStatus('synced', `Mastery synced • ${formatShortTime(syncState.lastSyncedAt)}`);
      return true;
    } catch (err) {
      setSyncStatus('error', `Offline or sync error (${err.message}) — saved locally`);
      return false;
    }
  }

  function notifyLocalChange(metaOpts = {}) {
    if (metaOpts.wasReset) {
      saveSyncMeta({ resetAt: Date.now() });
    }
    const cfg = getConfig();
    if (!cfg.enabled || !syncState.auth) return;

    if (syncState.pushTimer) clearTimeout(syncState.pushTimer);
    syncState.pushTimer = setTimeout(() => {
      syncNow({ pullFirst: !metaOpts.wasReset });
    }, 1200);
  }

  // ---------- 8-Character Human-Friendly Device Sync Code (XXXX-XXXX, 15-Min DynamoDB TTL) ----------
  function formatPairInputValue(raw) {
    const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    if (cleaned.length > 4) return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
    return cleaned;
  }

  function updatePairCountdownUI() {
    const box = $('pair-code-display-wrap');
    const codeEl = $('pair-code-value');
    const expEl = $('pair-code-expiry');
    if (!box || !codeEl || !expEl) return;

    if (!syncState.pairCode || !syncState.pairExpiresAt) {
      box.classList.add('hidden');
      return;
    }

    const remainingSec = Math.max(0, Math.floor((syncState.pairExpiresAt - Date.now()) / 1000));
    if (remainingSec <= 0) {
      syncState.pairCode = '';
      syncState.pairExpiresAt = 0;
      if (syncState.pairTimer) {
        clearInterval(syncState.pairTimer);
        syncState.pairTimer = null;
      }
      box.classList.add('hidden');
      showModalMessage('Your 8-character Sync Code expired. Click "Generate 8-Char Code" for a fresh one.', 'warn');
      return;
    }

    const mins = Math.floor(remainingSec / 60);
    const secs = remainingSec % 60;
    codeEl.textContent = syncState.pairCode;
    expEl.textContent = `Expires in ${mins}:${String(secs).padStart(2, '0')}`;
    box.classList.remove('hidden');
  }

  async function generateShortPairCode() {
    const cfg = getConfig();
    if (!cfg.pairEnabled) {
      showModalMessage(
        '8-character Sync Codes use your free-tier AWS DynamoDB backend. Deploy cloud-sync/template.yaml and paste apiBaseUrl into sync-config.js (or use Export/Import .json Backup below right now).',
        'warn'
      );
      return;
    }
    if (!hooks.getLocalSnapshot) return;

    const btn = $('btn-generate-pair-code');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Generating…';
    }
    try {
      const snap = hooks.getLocalSnapshot();
      const res = await fetch(`${cfg.apiBaseUrl}/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(snap)
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${res.status}`);
      }
      const data = await res.json();
      syncState.pairCode = data.code;
      syncState.pairExpiresAt = data.expiresAt || (Date.now() + 15 * 60 * 1000);
      if (syncState.pairTimer) clearInterval(syncState.pairTimer);
      syncState.pairTimer = setInterval(updatePairCountdownUI, 1000);
      updatePairCountdownUI();
      showModalMessage(`Sync Code ${data.code} ready! Type it on your other device within 15 minutes to sync your 300-question mastery.`, 'success');
    } catch (err) {
      showModalMessage(`Could not generate Sync Code: ${err.message}`, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Generate 8-Char Code';
      }
    }
  }

  async function redeemShortPairCode(rawInput) {
    const cfg = getConfig();
    const cleaned = String(rawInput || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!VALID_PAIR_CODE_RE.test(cleaned)) {
      showModalMessage('Enter a valid 8-character Sync Code (for example: A7CF-9B2Z). Letters O, I, L and digits 0, 1 are never used.', 'warn');
      return;
    }
    if (!cfg.pairEnabled) {
      showModalMessage(
        'Deploy cloud-sync/template.yaml and set apiBaseUrl in sync-config.js to redeem 8-character Sync Codes (or use Import .json Backup below).',
        'warn'
      );
      return;
    }
    if (!hooks.getLocalSnapshot || !hooks.applyMergedSnapshot) return;

    const btn = $('btn-redeem-pair-code');
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Syncing…';
    }
    try {
      const res = await fetch(`${cfg.apiBaseUrl}/pair/${encodeURIComponent(cleaned)}`, {
        method: 'GET',
        cache: 'no-store'
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `HTTP ${res.status}`);
      }
      const remoteSnap = await res.json();
      const merged = mergeSnapshots(hooks.getLocalSnapshot(), remoteSnap);
      saveSyncMeta({ resetAt: merged.resetAt || 0 });
      hooks.applyMergedSnapshot(merged);
      notifyLocalChange();
      const inputEl = $('pair-code-input');
      if (inputEl) inputEl.value = '';
      const count = Object.keys(merged.mastery || {}).length;
      showModalMessage(`Mastery synced! ${count} tracked questions merged onto this device.`, 'success');
    } catch (err) {
      showModalMessage(`Could not sync code: ${err.message}`, 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Sync Mastery';
      }
    }
  }

  // ---------- Offline File Backup (.json — Mastery Bank Only) ----------
  function exportBackupJsonFile() {
    if (!hooks.getLocalSnapshot) return;
    const snap = hooks.getLocalSnapshot();
    const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `aws-aip-c01-mastery-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showModalMessage('Mastery backup (.json) downloaded. Import it on another device to merge.', 'success');
  }

  function importBackupJsonText(rawText) {
    if (!hooks.getLocalSnapshot || !hooks.applyMergedSnapshot) return;
    const incoming = JSON.parse(String(rawText || '').trim());
    if (!incoming || typeof incoming !== 'object' || !incoming.mastery) {
      throw new Error('Selected file is not a valid mastery backup (.json).');
    }
    const merged = mergeSnapshots(hooks.getLocalSnapshot(), incoming);
    saveSyncMeta({ resetAt: merged.resetAt || 0 });
    hooks.applyMergedSnapshot(merged);
    notifyLocalChange();
    const count = Object.keys(merged.mastery || {}).length;
    showModalMessage(`Mastery backup imported (${count} tracked questions merged).`, 'success');
  }

  // ---------- UI Rendering ----------
  function setSyncStatus(status, text) {
    syncState.status = status;
    syncState.statusText = text;
    renderAuthUI();
  }

  function showModalMessage(text, tone) {
    const el = $('auth-modal-feedback');
    if (!el) return;
    el.textContent = text;
    el.className = `auth-feedback-banner ${tone || 'info'}`;
    el.classList.remove('hidden');
  }

  function renderAuthUI() {
    const cfg = getConfig();
    const user = syncState.auth && syncState.auth.user;

    const headerBtn = $('btn-header-auth');
    const headerLabel = $('header-auth-label');
    if (headerBtn && headerLabel) {
      if (user) {
        headerBtn.classList.add('is-signed-in');
        headerLabel.textContent = `${user.name} • Sync`;
      } else {
        headerBtn.classList.remove('is-signed-in');
        headerLabel.textContent = 'Sign In / Sync';
      }
    }

    const masterySyncBtn = $('btn-mastery-sync');
    if (masterySyncBtn) {
      if (user) {
        masterySyncBtn.textContent = syncState.status === 'syncing' ? 'Syncing…' : 'Cloud Synced ✓';
        masterySyncBtn.classList.add('is-synced');
      } else {
        masterySyncBtn.textContent = 'Sign In / Sync';
        masterySyncBtn.classList.remove('is-synced');
      }
    }

    const signedOutPanel = $('auth-signed-out-panel');
    const signedInPanel = $('auth-signed-in-panel');
    const setupNotice = $('auth-setup-notice');

    if (signedOutPanel && signedInPanel) {
      signedOutPanel.classList.toggle('hidden', !!user);
      signedInPanel.classList.toggle('hidden', !user);
    }

    if (setupNotice) {
      setupNotice.classList.toggle('hidden', cfg.enabled || !!user);
    }

    const btnGoogle = $('btn-oauth-google');
    const btnFacebook = $('btn-oauth-facebook');
    const btnAmazon = $('btn-oauth-amazon');
    if (btnGoogle) btnGoogle.classList.toggle('hidden', !cfg.providers.Google);
    if (btnFacebook) btnFacebook.classList.toggle('hidden', !cfg.providers.Facebook);
    if (btnAmazon) btnAmazon.classList.toggle('hidden', !cfg.providers.LoginWithAmazon);

    if (user) {
      const nameEl = $('auth-user-name');
      const emailEl = $('auth-user-email');
      const provEl = $('auth-user-provider');
      const statusEl = $('auth-sync-status-text');
      if (nameEl) nameEl.textContent = user.name || 'Signed-In User';
      if (emailEl) emailEl.textContent = user.email || user.sub;
      if (provEl) provEl.textContent = `Signed in with ${user.provider || 'AWS Cognito'}`;
      if (statusEl) statusEl.textContent = syncState.statusText;
    }

    updatePairCountdownUI();
  }

  function openAuthModal() {
    const modal = $('modal-auth');
    if (!modal) return;
    const fb = $('auth-modal-feedback');
    if (fb) fb.classList.add('hidden');
    renderAuthUI();
    modal.classList.remove('hidden');
  }

  function closeAuthModal() {
    const modal = $('modal-auth');
    if (modal) modal.classList.add('hidden');
  }

  function bindAuthUI() {
    [$('btn-header-auth'), $('btn-mastery-sync')].forEach((btn) => {
      if (btn) btn.addEventListener('click', openAuthModal);
    });

    const closeBtn = $('btn-close-auth');
    if (closeBtn) closeBtn.addEventListener('click', closeAuthModal);

    const modal = $('modal-auth');
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeAuthModal();
      });
    }

    const btnGoogle = $('btn-oauth-google');
    const btnFacebook = $('btn-oauth-facebook');
    const btnAmazon = $('btn-oauth-amazon');
    if (btnGoogle) btnGoogle.addEventListener('click', () => startSignIn('Google'));
    if (btnFacebook) btnFacebook.addEventListener('click', () => startSignIn('Facebook'));
    if (btnAmazon) btnAmazon.addEventListener('click', () => startSignIn('LoginWithAmazon'));

    const syncNowBtn = $('btn-cloud-sync-now');
    if (syncNowBtn) syncNowBtn.addEventListener('click', () => syncNow({ pullFirst: true }));

    const signOutBtn = $('btn-cloud-sign-out');
    if (signOutBtn) signOutBtn.addEventListener('click', signOut);

    // 8-Character Sync Code controls
    const genCodeBtn = $('btn-generate-pair-code');
    if (genCodeBtn) genCodeBtn.addEventListener('click', generateShortPairCode);

    const copyShortCodeBtn = $('btn-copy-pair-code');
    if (copyShortCodeBtn) {
      copyShortCodeBtn.addEventListener('click', async () => {
        if (!syncState.pairCode) return;
        try {
          await navigator.clipboard.writeText(syncState.pairCode);
          showModalMessage(`Copied ${syncState.pairCode} to clipboard.`, 'success');
        } catch (_) {
          showModalMessage(`Type ${syncState.pairCode} on your other device.`, 'success');
        }
      });
    }

    const pairInput = $('pair-code-input');
    if (pairInput) {
      pairInput.addEventListener('input', () => {
        pairInput.value = formatPairInputValue(pairInput.value);
      });
      pairInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          redeemShortPairCode(pairInput.value);
        }
      });
    }

    const redeemBtn = $('btn-redeem-pair-code');
    if (redeemBtn) {
      redeemBtn.addEventListener('click', () => {
        redeemShortPairCode(pairInput ? pairInput.value : '');
      });
    }

    // Offline .json backup controls
    const exportFileBtn = $('btn-export-progress-file');
    if (exportFileBtn) exportFileBtn.addEventListener('click', exportBackupJsonFile);

    const importFileBtn = $('btn-import-progress-file');
    const importFileInput = $('input-import-progress-file');
    if (importFileBtn && importFileInput) {
      importFileBtn.addEventListener('click', () => importFileInput.click());
      importFileInput.addEventListener('change', () => {
        const file = importFileInput.files && importFileInput.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          try {
            importBackupJsonText(String(reader.result || ''));
          } catch (err) {
            showModalMessage(`Could not import file: ${err.message}`, 'error');
          } finally {
            importFileInput.value = '';
          }
        };
        reader.readAsText(file);
      });
    }
  }

  async function init(userHooks) {
    hooks = Object.assign(hooks, userHooks || {});
    syncState.auth = loadStoredAuth();
    const meta = loadSyncMeta();
    syncState.lastSyncedAt = meta.lastSyncedAt || 0;
    if (syncState.auth) {
      syncState.status = 'synced';
      syncState.statusText = syncState.lastSyncedAt
        ? `Mastery synced • ${formatShortTime(syncState.lastSyncedAt)}`
        : 'Signed in • Ready to sync';
    }
    bindAuthUI();
    renderAuthUI();

    const handledCallback = await handleOAuthCallbackIfPresent();
    if (!handledCallback && syncState.auth && getConfig().enabled) {
      syncNow({ pullFirst: true });
    }
  }

  window.AipCloudSync = {
    init,
    openModal: openAuthModal,
    notifyLocalChange,
    syncNow,
    getResetAt: () => Number(loadSyncMeta().resetAt) || 0
  };
})();
