(() => {
  'use strict';

  const META_STORAGE_KEY = 'aip_c01_sync_meta_v1';
  const AUTH_TOKENS_KEY = 'aip_c01_auth_tokens_v1';
  const PKCE_SESSION_KEY = 'aip_c01_pkce_v1';
  const POST_LOGOUT_KEY = 'aip_c01_post_logout_v1';
  const LIVE_EXAM_URL = 'https://calcomsci.github.io/AWS-GenAI-Practice-Exam/';
  const TOTAL_QUESTIONS = 300;
  const PACKED_BYTES = Math.ceil((TOTAL_QUESTIONS * 2) / 8); // 75 bytes for 300 questions

  const PROVIDER_LABELS = {
    Google: 'Google',
    SignInWithApple: 'Apple',
    Facebook: 'Facebook / Meta',
    LoginWithAmazon: 'Amazon',
    Microsoft: 'Microsoft'
  };

  let hooks = {
    getLocalSnapshot: null,
    applyMergedSnapshot: null,
    getActiveSession: null,
    applySyncedSession: null,
    clearLocalSession: null,
    resumeSyncedSession: null,
    getHistory: null,
    applyMergedHistory: null,
    getQuestionMetaById: null
  };

  let syncState = {
    currentSyncUrl: '',
    activeTab: 'cloud',
    isSyncing: false,
    autoSyncTimer: null
  };

  const $ = (id) => document.getElementById(id);

  // ---------- Config & Storage Helpers ----------
  function getConfig() {
    const raw = window.AIP_SYNC_CONFIG || {};
    const cognitoDomain = String(raw.cognitoDomain || '').replace(/\/+$/, '');
    const clientId = String(raw.clientId || '').trim();
    const apiBaseUrl = String(raw.apiBaseUrl || '').replace(/\/+$/, '');
    const defaultRedirect = `${window.location.origin}${window.location.pathname}`;
    const redirectUri = String(raw.redirectUri || '').trim() || defaultRedirect;
    const providers = Object.assign({
      Google: true,
      SignInWithApple: true,
      Facebook: true,
      LoginWithAmazon: true,
      Microsoft: true
    }, raw.providers || {});
    const enabled = Boolean(raw.enabled && cognitoDomain && clientId && apiBaseUrl);
    return { enabled, cognitoDomain, clientId, apiBaseUrl, redirectUri, providers };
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

  function loadAuthTokens() {
    try {
      const raw = localStorage.getItem(AUTH_TOKENS_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return (parsed && parsed.idToken) ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function saveAuthTokens(tokens) {
    try {
      if (!tokens) localStorage.removeItem(AUTH_TOKENS_KEY);
      else localStorage.setItem(AUTH_TOKENS_KEY, JSON.stringify(tokens));
    } catch (_) {}
  }

  function base64UrlEncode(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function base64UrlDecode(str) {
    const b64 = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function decodeJwtPayload(jwt) {
    try {
      const parts = String(jwt || '').split('.');
      if (parts.length < 2) return null;
      const bytes = base64UrlDecode(parts[1]);
      const json = new TextDecoder().decode(bytes);
      return JSON.parse(json);
    } catch (_) {
      return null;
    }
  }

  function getUserProfileFromTokens(tokens) {
    if (!tokens || !tokens.idToken) return null;
    const claims = decodeJwtPayload(tokens.idToken) || {};
    let providerName = tokens.provider || '';
    if (!providerName && Array.isArray(claims.identities) && claims.identities[0] && claims.identities[0].providerName) {
      providerName = claims.identities[0].providerName;
    }
    const email = claims.email || '';
    const fullName = claims.name || claims.given_name || (email ? email.split('@')[0] : '') || claims['cognito:username'] || 'Signed-In User';
    const shortName = String(fullName).trim().split(/\s+/)[0].slice(0, 18) || 'Synced';
    return {
      sub: claims.sub || '',
      name: fullName,
      shortName,
      email,
      provider: providerName,
      providerLabel: PROVIDER_LABELS[providerName] || providerName || 'Cloud Account'
    };
  }

  function parseQIndex(qId) {
    const m = /^Q0*(\d+)$/i.exec(String(qId || '').trim());
    if (!m) return -1;
    const n = parseInt(m[1], 10);
    return (n >= 1 && n <= TOTAL_QUESTIONS) ? (n - 1) : -1;
  }

  function formatQId(indexZeroBased) {
    const n = indexZeroBased + 1;
    return n < 10 ? `Q0${n}` : `Q${n}`;
  }

  // ---------- OAuth 2.0 Authorization Code + PKCE (S256) ----------
  function randomUrlSafeString(byteLen) {
    const arr = new Uint8Array(byteLen);
    crypto.getRandomValues(arr);
    return base64UrlEncode(arr);
  }

  async function sha256Base64Url(input) {
    const data = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return base64UrlEncode(new Uint8Array(digest));
  }

  async function startOAuthLogin(identityProvider) {
    const cfg = getConfig();
    const label = PROVIDER_LABELS[identityProvider] || identityProvider;

    if (!cfg.enabled) {
      showModalMessage(
        `Cloud Sign-In (${label}) is ready to activate! Deploy cloud-sync/template.yaml to your AWS account (see cloud-sync/SETUP.md) and paste the 3 public outputs into sync-config.js. Until then, use the "QR Code (No Login)" tab for instant zero-setup sync.`,
        'warn'
      );
      return;
    }

    if (cfg.providers[identityProvider] === false) {
      showModalMessage(`${label} Sign-In is disabled in sync-config.js.`, 'warn');
      return;
    }

    if (!window.crypto || !window.crypto.subtle) {
      showModalMessage('PKCE Sign-In requires a secure context (HTTPS or localhost / 127.0.0.1).', 'error');
      return;
    }

    try {
      const verifier = randomUrlSafeString(48);
      const state = randomUrlSafeString(24);
      const challenge = await sha256Base64Url(verifier);

      sessionStorage.setItem(PKCE_SESSION_KEY, JSON.stringify({
        verifier,
        state,
        provider: identityProvider,
        createdAt: Date.now()
      }));

      const params = new URLSearchParams({
        client_id: cfg.clientId,
        response_type: 'code',
        scope: 'openid email profile',
        redirect_uri: cfg.redirectUri,
        identity_provider: identityProvider,
        code_challenge_method: 'S256',
        code_challenge: challenge,
        state
      });

      window.location.assign(`${cfg.cognitoDomain}/oauth2/authorize?${params.toString()}`);
    } catch (err) {
      showModalMessage(`Could not start ${label} Sign-In: ${err.message}`, 'error');
    }
  }

  async function exchangeCodeForTokens(code, verifier, provider) {
    const cfg = getConfig();
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: cfg.clientId,
      code,
      redirect_uri: cfg.redirectUri,
      code_verifier: verifier
    });

    const res = await fetch(`${cfg.cognitoDomain}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Token exchange failed (HTTP ${res.status})${errText ? ': ' + errText.slice(0, 120) : ''}`);
    }
    const data = await res.json();
    const expiresInSec = Number(data.expires_in) || 3600;
    const tokens = {
      idToken: data.id_token,
      accessToken: data.access_token,
      refreshToken: data.refresh_token || '',
      expiresAt: Date.now() + expiresInSec * 1000,
      provider: provider || ''
    };
    saveAuthTokens(tokens);
    return tokens;
  }

  async function ensureFreshTokens() {
    const cfg = getConfig();
    const tokens = loadAuthTokens();
    if (!cfg.enabled || !tokens) return null;

    // Refresh if within 90 seconds of expiration
    if (tokens.expiresAt && (tokens.expiresAt - Date.now()) > 90000) {
      return tokens;
    }
    if (!tokens.refreshToken) {
      saveAuthTokens(null);
      renderSyncUI();
      return null;
    }

    try {
      const body = new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: cfg.clientId,
        refresh_token: tokens.refreshToken
      });
      const res = await fetch(`${cfg.cognitoDomain}/oauth2/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const next = {
        idToken: data.id_token || tokens.idToken,
        accessToken: data.access_token || tokens.accessToken,
        refreshToken: data.refresh_token || tokens.refreshToken,
        expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
        provider: tokens.provider || ''
      };
      saveAuthTokens(next);
      return next;
    } catch (_) {
      saveAuthTokens(null);
      renderSyncUI();
      return null;
    }
  }

  function signOutCloud() {
    const cfg = getConfig();
    saveAuthTokens(null);
    if (syncState.autoSyncTimer) {
      clearTimeout(syncState.autoSyncTimer);
      syncState.autoSyncTimer = null;
    }
    renderSyncUI();
    showModalMessage('Signed out of Cloud Sync. Your local progress in this browser remains intact.', 'success');

    if (cfg.enabled) {
      try {
        sessionStorage.setItem(POST_LOGOUT_KEY, '1');
      } catch (_) {}
      const params = new URLSearchParams({
        client_id: cfg.clientId,
        logout_uri: cfg.redirectUri
      });
      // Redirect through Cognito /logout so the provider session cookie is cleanly cleared,
      // then reopen the Sign In / Sync modal automatically when Cognito redirects back.
      window.location.assign(`${cfg.cognitoDomain}/logout?${params.toString()}`);
    }
  }

  // ---------- Cloud Sync Merge & API Calls (Respects resetAt & sessionClearedAt) ----------
  function getSessionTimestamp(sess) {
    if (!sess || typeof sess !== 'object') return 0;
    if (typeof sess.updatedAt === 'number' && sess.updatedAt > 0) return sess.updatedAt;
    if (typeof sess.savedAt === 'number' && sess.savedAt > 0) return sess.savedAt;
    return (Number(sess.startedAt) || 0) + (Number(sess.elapsedSec) || 0) * 1000;
  }

  function mergeCloudSnapshots(localSnap, remoteSnap) {
    const loc = localSnap || {};
    const rem = remoteSnap || {};
    const effectiveResetAt = Math.max(Number(loc.resetAt) || 0, Number(rem.resetAt) || 0);
    const effectiveSessionClearedAt = Math.max(Number(loc.sessionClearedAt) || 0, Number(rem.sessionClearedAt) || 0);

    // 1. Merge 300-question mastery (respecting explicit Reset Mastery timestamp)
    const mergedMastery = {};
    const allIds = new Set([
      ...Object.keys(loc.mastery || {}),
      ...Object.keys(rem.mastery || {})
    ]);
    allIds.forEach((qId) => {
      const a = loc.mastery && loc.mastery[qId];
      const b = rem.mastery && rem.mastery[qId];
      const aValid = Boolean(a && a.attempts && (a.lastSeenAt || 0) > effectiveResetAt);
      const bValid = Boolean(b && b.attempts && (b.lastSeenAt || 0) > effectiveResetAt);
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

    // 2. Merge activity timeline (respecting Reset Mastery)
    const logMap = new Map();
    [...(loc.masteryLog || []), ...(rem.masteryLog || [])].forEach((ev) => {
      if (!ev || !ev.qId || (ev.ts || 0) <= effectiveResetAt) return;
      const key = `${ev.ts}_${ev.qId}`;
      if (!logMap.has(key)) logMap.set(key, ev);
    });
    const mergedLog = Array.from(logMap.values())
      .sort((a, b) => (b.ts || 0) - (a.ts || 0))
      .slice(0, 40);

    // 3. Merge completed attempt history across devices
    const histMap = new Map();
    [...(loc.history || []), ...(rem.history || [])].forEach((h) => {
      if (!h || !h.finishedAt) return;
      const key = `${h.finishedAt}_${h.mode || ''}_${h.total || 0}`;
      if (!histMap.has(key)) histMap.set(key, h);
    });
    const mergedHistory = Array.from(histMap.values())
      .sort((a, b) => (b.finishedAt || 0) - (a.finishedAt || 0))
      .slice(0, 15);

    // 4. Merge active session in progress (respecting Discard / Finish Session timestamp)
    const locSess = (loc.activeSession && Array.isArray(loc.activeSession.questionIds) && loc.activeSession.questionIds.length)
      ? loc.activeSession
      : null;
    const remSess = (rem.activeSession && Array.isArray(rem.activeSession.questionIds) && rem.activeSession.questionIds.length)
      ? rem.activeSession
      : null;

    const locSessTs = locSess ? getSessionTimestamp(locSess) : 0;
    const remSessTs = remSess ? getSessionTimestamp(remSess) : 0;
    const locSessValid = Boolean(locSess && locSessTs > effectiveSessionClearedAt);
    const remSessValid = Boolean(remSess && remSessTs > effectiveSessionClearedAt);

    let mergedSession = null;
    let sessionCameFromRemote = false;
    if (locSessValid && remSessValid) {
      if (remSessTs > locSessTs) {
        mergedSession = Object.assign({}, remSess, { paused: true });
        sessionCameFromRemote = true;
      } else {
        mergedSession = locSess;
      }
    } else if (locSessValid) {
      mergedSession = locSess;
    } else if (remSessValid) {
      mergedSession = Object.assign({}, remSess, { paused: true });
      sessionCameFromRemote = true;
    }

    return {
      updatedAt: Math.max(Date.now(), loc.updatedAt || 0, rem.updatedAt || 0),
      resetAt: effectiveResetAt,
      sessionClearedAt: effectiveSessionClearedAt,
      mastery: mergedMastery,
      masteryLog: mergedLog,
      history: mergedHistory,
      activeSession: mergedSession,
      sessionCameFromRemote
    };
  }

  function buildLocalCloudPayload() {
    const meta = loadSyncMeta();
    const base = hooks.getLocalSnapshot ? hooks.getLocalSnapshot() : { mastery: {}, masteryLog: [] };
    const activeSession = hooks.getActiveSession ? hooks.getActiveSession() : null;
    const history = hooks.getHistory ? hooks.getHistory() : [];
    return {
      updatedAt: Date.now(),
      resetAt: Number(meta.resetAt) || 0,
      sessionClearedAt: Number(meta.sessionClearedAt) || 0,
      mastery: base.mastery || {},
      masteryLog: Array.isArray(base.masteryLog) ? base.masteryLog : [],
      history: Array.isArray(history) ? history : [],
      activeSession
    };
  }

  async function syncWithCloud(opts = {}) {
    const { interactive = false, forceOverwriteCloud = false } = opts;
    const cfg = getConfig();
    if (!cfg.enabled || syncState.isSyncing) return false;

    const tokens = await ensureFreshTokens();
    if (!tokens) {
      if (interactive) {
        showModalMessage('Your sign-in session expired. Please sign in again to sync.', 'warn');
      }
      return false;
    }

    syncState.isSyncing = true;
    setCloudLiveStatus('Syncing with AWS Cloud…');
    const syncBtn = $('btn-cloud-sync-now');
    if (syncBtn) { syncBtn.disabled = true; syncBtn.textContent = 'Syncing…'; }

    try {
      const localSnap = buildLocalCloudPayload();
      let merged;

      if (forceOverwriteCloud) {
        // Explicit manual QR / Sync Link / .json import: push local restored state directly
        // so an earlier cloud resetAt / sessionClearedAt never wipes freshly imported progress.
        merged = Object.assign({}, localSnap, { sessionCameFromRemote: false });
      } else {
        // 1. Pull remote state from DynamoDB
        const getRes = await fetch(`${cfg.apiBaseUrl}/progress`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${tokens.idToken}` },
          cache: 'no-store'
        });
        if (getRes.status === 401) {
          saveAuthTokens(null);
          renderSyncUI();
          if (interactive) showModalMessage('Session expired — please sign in again.', 'warn');
          return false;
        }
        if (!getRes.ok) throw new Error(`Cloud pull failed (HTTP ${getRes.status})`);
        const remoteSnap = await getRes.json();

        // 2. Conflict-free merge
        merged = mergeCloudSnapshots(localSnap, remoteSnap);

        // 3. Apply merged state locally
        saveSyncMeta({
          resetAt: merged.resetAt,
          sessionClearedAt: merged.sessionClearedAt,
          lastSyncedAt: Date.now()
        });
        if (hooks.applyMergedSnapshot) {
          hooks.applyMergedSnapshot({
            updatedAt: merged.updatedAt,
            resetAt: merged.resetAt,
            mastery: merged.mastery,
            masteryLog: merged.masteryLog
          });
        }
        if (hooks.applyMergedHistory && Array.isArray(merged.history)) {
          hooks.applyMergedHistory(merged.history);
        }
        if (merged.activeSession) {
          if (merged.sessionCameFromRemote && hooks.applySyncedSession) {
            hooks.applySyncedSession(merged.activeSession);
          }
        } else if (hooks.clearLocalSession && localSnap.activeSession) {
          hooks.clearLocalSession();
        }
      }

      // 4. Push merged canonical state back to DynamoDB
      const putPayload = {
        updatedAt: merged.updatedAt,
        resetAt: merged.resetAt,
        sessionClearedAt: merged.sessionClearedAt,
        mastery: merged.mastery,
        masteryLog: merged.masteryLog,
        history: merged.history,
        activeSession: merged.activeSession
      };
      const putRes = await fetch(`${cfg.apiBaseUrl}/progress`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${tokens.idToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(putPayload)
      });
      if (!putRes.ok) throw new Error(`Cloud save failed (HTTP ${putRes.status})`);

      saveSyncMeta({ lastSyncedAt: Date.now() });
      renderSyncUI();

      if (interactive) {
        const stats = countMasteryStats(merged.mastery);
        const sessNote = merged.activeSession
          ? ` Active ${merged.activeSession.mode === 'exam' ? 'Timed Exam' : 'Study Mode'} synced at Q${(merged.activeSession.currentIndex || 0) + 1}/${merged.activeSession.questionIds.length}.`
          : '';
        showModalMessage(
          `Cloud Sync complete! ${stats.totalTracked} tracked questions (${stats.mastered} mastered, ${stats.review} review).${sessNote}`,
          'success'
        );
      }
      return true;
    } catch (err) {
      setCloudLiveStatus(`Sync error: ${err.message}`);
      if (interactive) {
        showModalMessage(`Cloud Sync failed: ${err.message}`, 'error');
      }
      return false;
    } finally {
      syncState.isSyncing = false;
      if (syncBtn) { syncBtn.disabled = false; syncBtn.textContent = 'Sync Now'; }
    }
  }

  function scheduleAutoCloudSync(immediate = false, extraOpts = {}) {
    const cfg = getConfig();
    if (!cfg.enabled || !loadAuthTokens()) return;
    if (syncState.autoSyncTimer) {
      clearTimeout(syncState.autoSyncTimer);
      syncState.autoSyncTimer = null;
    }
    if (immediate) {
      syncWithCloud(Object.assign({ interactive: false }, extraOpts));
      return;
    }
    syncState.autoSyncTimer = setTimeout(() => {
      syncState.autoSyncTimer = null;
      syncWithCloud(Object.assign({ interactive: false }, extraOpts));
    }, 1200);
  }

  async function handleOAuthCallbackIfPresent() {
    const url = new URL(window.location.href);
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const oauthErr = url.searchParams.get('error');
    const oauthErrDesc = url.searchParams.get('error_description');

    if (!code && !oauthErr) return false;

    // Clean URL immediately so refreshing never replays an already-used code
    url.searchParams.delete('code');
    url.searchParams.delete('state');
    url.searchParams.delete('error');
    url.searchParams.delete('error_description');
    window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);

    if (oauthErr) {
      openSyncModal(true, 'cloud');
      showModalMessage(`Sign-in cancelled or failed (${oauthErr}): ${oauthErrDesc || 'Please try again.'}`, 'error');
      return true;
    }

    let pkce = null;
    try {
      pkce = JSON.parse(sessionStorage.getItem(PKCE_SESSION_KEY) || 'null');
      sessionStorage.removeItem(PKCE_SESSION_KEY);
    } catch (_) {}

    if (!pkce || !pkce.verifier || pkce.state !== state) {
      openSyncModal(true, 'cloud');
      showModalMessage('Sign-in state check failed (expired or mismatched tab). Please click your provider again.', 'error');
      return true;
    }

    openSyncModal(true, 'cloud');
    showModalMessage(`Completing ${PROVIDER_LABELS[pkce.provider] || 'Cloud'} sign-in and syncing progress…`, 'info');
    try {
      await exchangeCodeForTokens(code, pkce.verifier, pkce.provider);
      renderSyncUI();
      await syncWithCloud({ interactive: true });
    } catch (err) {
      showModalMessage(`Could not finish sign-in: ${err.message}`, 'error');
    }
    return true;
  }

  // ---------- 75-Byte Bit-Packed Mastery (v1) + Optional Active Session (v2) Codec ----------
  // Mastery: 2 bits per question -> 0=Unseen, 1=Needs Review (0-streak), 2=1-Streak, 3=Mastered (2+ streak)
  const OPT_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

  function packOptionMask(arr) {
    let mask = 0;
    (Array.isArray(arr) ? arr : []).forEach((id) => {
      const idx = OPT_LETTERS.indexOf(String(id || '').toUpperCase());
      if (idx >= 0) mask |= (1 << idx);
    });
    return mask;
  }

  function unpackOptionMask(mask) {
    const out = [];
    for (let i = 0; i < OPT_LETTERS.length; i++) {
      if ((mask >>> i) & 1) out.push(OPT_LETTERS[i]);
    }
    return out;
  }

  function isOrderingAnswer(qId, ansArr) {
    if (!Array.isArray(ansArr) || !ansArr.length) return false;
    if (hooks.getQuestionMetaById) {
      const q = hooks.getQuestionMetaById(qId);
      if (q && q.type === 'ordering') return true;
    }
    return false;
  }

  function packMasteryBytes(snap) {
    const mastery = (snap && snap.mastery) || {};
    const resetAt = Number(snap && snap.resetAt) || 0;
    let latestMs = 0;

    const packed = new Uint8Array(PACKED_BYTES);
    Object.keys(mastery).forEach((qId) => {
      const idx = parseQIndex(qId);
      if (idx < 0) return;
      const rec = mastery[qId];
      if (!rec || !rec.attempts) return;
      if ((rec.lastSeenAt || 0) <= resetAt) return;
      if (rec.lastSeenAt > latestMs) latestMs = rec.lastSeenAt;

      let stateCode = 1;
      if (rec.lastCorrect && (rec.streak || 0) >= 2) stateCode = 3;
      else if (rec.lastCorrect && (rec.streak || 0) === 1) stateCode = 2;

      const byteIdx = idx >>> 2;
      const bitShift = (idx & 3) * 2;
      packed[byteIdx] |= (stateCode << bitShift);
    });

    let trimmedLen = PACKED_BYTES;
    while (trimmedLen > 0 && packed[trimmedLen - 1] === 0) trimmedLen--;
    return { packed: packed.subarray(0, trimmedLen), latestMs, resetAt };
  }

  function encodeQrMasteryToken(snap, activeSession = null) {
    const { packed, latestMs, resetAt } = packMasteryBytes(snap);
    const hasSession = Boolean(activeSession && Array.isArray(activeSession.questionIds) && activeSession.questionIds.length);

    if (!hasSession) {
      const buf = new Uint8Array(9 + packed.length);
      const view = new DataView(buf.buffer);
      buf[0] = 1; // v1: Mastery only
      view.setUint32(1, Math.floor(latestMs / 60000) >>> 0, false);
      view.setUint32(5, Math.floor(resetAt / 60000) >>> 0, false);
      if (packed.length > 0) buf.set(packed, 9);
      return '1.' + base64UrlEncode(buf);
    }

    // v2: Mastery + Active Study/Exam Session
    const qIds = activeSession.questionIds.slice(0, 255);
    const sessionBytes = [];
    const flags =
      (activeSession.mode === 'exam' ? 1 : 0) |
      (activeSession.showHints ? 2 : 0) |
      (activeSession.optionOrders && Object.keys(activeSession.optionOrders).length ? 4 : 0);

    const curIdx = Math.min(255, Math.max(0, Number(activeSession.currentIndex) || 0));
    const elapsed = Math.min(65535, Math.max(0, Math.floor(Number(activeSession.elapsedSec) || 0)));
    const remRaw = activeSession.mode === 'exam'
      ? Math.min(65534, Math.max(0, Math.floor(Number(activeSession.remainingSec) || 0)))
      : 65535;
    const qElapsed = Math.min(255, Math.max(0, Math.floor(Number(activeSession.questionElapsedSec) || 0)));

    sessionBytes.push(
      flags,
      curIdx,
      (elapsed >>> 8) & 0xff, elapsed & 0xff,
      (remRaw >>> 8) & 0xff, remRaw & 0xff,
      qElapsed,
      qIds.length
    );

    qIds.forEach((qId) => {
      const qIdx = Math.max(0, parseQIndex(qId));
      const ans = (activeSession.answers && activeSession.answers[qId]) || [];
      const struck = (activeSession.struck && activeSession.struck[qId]) || [];
      const hLvl = Math.min(3, Math.max(0, Number(activeSession.hintLevel && activeSession.hintLevel[qId]) || 0));
      const hasAns = Array.isArray(ans) && ans.length > 0;
      const isOrd = hasAns && isOrderingAnswer(qId, ans);
      const hasStruck = Array.isArray(struck) && struck.length > 0;

      const word =
        (qIdx & 0x1ff) |
        (activeSession.checked && activeSession.checked[qId] ? (1 << 9) : 0) |
        (activeSession.flagged && activeSession.flagged[qId] ? (1 << 10) : 0) |
        (activeSession.revealed && activeSession.revealed[qId] ? (1 << 11) : 0) |
        (hasAns ? (1 << 12) : 0) |
        (hasStruck ? (1 << 13) : 0) |
        (isOrd ? (1 << 14) : 0) |
        (hLvl > 0 ? (1 << 15) : 0);

      sessionBytes.push((word >>> 8) & 0xff, word & 0xff);

      if (hasAns) {
        if (isOrd) {
          const steps = ans.slice(0, 6);
          sessionBytes.push(steps.length);
          for (let i = 0; i < steps.length; i += 2) {
            const hi = Math.max(0, OPT_LETTERS.indexOf(String(steps[i]).toUpperCase())) & 0x0f;
            const lo = (i + 1 < steps.length)
              ? (Math.max(0, OPT_LETTERS.indexOf(String(steps[i + 1]).toUpperCase())) & 0x0f)
              : 0;
            sessionBytes.push((hi << 4) | lo);
          }
        } else {
          sessionBytes.push(packOptionMask(ans));
        }
      }
      if (hasStruck) sessionBytes.push(packOptionMask(struck));
      if (hLvl > 0) sessionBytes.push(hLvl);
    });

    const buf = new Uint8Array(10 + packed.length + sessionBytes.length);
    const view = new DataView(buf.buffer);
    buf[0] = 2; // v2: Mastery + Active Session
    view.setUint32(1, Math.floor(latestMs / 60000) >>> 0, false);
    view.setUint32(5, Math.floor(resetAt / 60000) >>> 0, false);
    buf[9] = packed.length;
    if (packed.length > 0) buf.set(packed, 10);
    buf.set(sessionBytes, 10 + packed.length);

    return '2.' + base64UrlEncode(buf);
  }

  function decodeQrMasteryToken(rawInput) {
    let token = String(rawInput || '').trim();
    if (!token) throw new Error('Empty sync link or code.');

    const hashMatch = token.match(/#qr=([A-Za-z0-9._-]+)/);
    if (hashMatch) token = hashMatch[1];
    else {
      const queryMatch = token.match(/[?&]qr=([A-Za-z0-9._-]+)/);
      if (queryMatch) token = queryMatch[1];
    }

    if (token.startsWith('1.') || token.startsWith('2.')) token = token.slice(2);
    const buf = base64UrlDecode(token);
    if (buf.length < 9 || (buf[0] !== 1 && buf[0] !== 2)) {
      throw new Error('Unrecognized QR sync link format.');
    }

    const fmtVer = buf[0];
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const latestMs = view.getUint32(1, false) * 60000 || Date.now();
    const resetMs = view.getUint32(5, false) * 60000;
    const mastery = {};

    const masteryOffset = fmtVer === 1 ? 9 : 10;
    const dataLen = fmtVer === 1
      ? Math.min(PACKED_BYTES, buf.length - 9)
      : Math.min(PACKED_BYTES, buf[9], Math.max(0, buf.length - 10));

    for (let byteIdx = 0; byteIdx < dataLen; byteIdx++) {
      const b = buf[masteryOffset + byteIdx];
      if (b === 0) continue;
      for (let slot = 0; slot < 4; slot++) {
        const stateCode = (b >>> (slot * 2)) & 3;
        if (stateCode === 0) continue;
        const qIdx = byteIdx * 4 + slot;
        if (qIdx >= TOTAL_QUESTIONS) break;
        const qId = formatQId(qIdx);
        if (stateCode === 3) {
          mastery[qId] = { attempts: 2, correct: 2, streak: 2, lastCorrect: true, lastSeenAt: latestMs };
        } else if (stateCode === 2) {
          mastery[qId] = { attempts: 1, correct: 1, streak: 1, lastCorrect: true, lastSeenAt: latestMs };
        } else {
          mastery[qId] = { attempts: 1, correct: 0, streak: 0, lastCorrect: false, lastSeenAt: latestMs };
        }
      }
    }

    let session = null;
    if (fmtVer === 2) {
      let pos = masteryOffset + dataLen;
      if (pos + 8 <= buf.length) {
        const flags = buf[pos++];
        const currentIndex = buf[pos++];
        const elapsedSec = (buf[pos++] << 8) | buf[pos++];
        const remRaw = (buf[pos++] << 8) | buf[pos++];
        const questionElapsedSec = buf[pos++];
        const count = buf[pos++];

        const mode = (flags & 1) ? 'exam' : 'study';
        const showHints = Boolean(flags & 2);
        const questionIds = [];
        const answers = {};
        const struck = {};
        const flagged = {};
        const checked = {};
        const revealed = {};
        const hintLevel = {};
        const seen = {};

        for (let i = 0; i < count && pos + 2 <= buf.length; i++) {
          const word = (buf[pos++] << 8) | buf[pos++];
          const qIdx = word & 0x1ff;
          const qId = formatQId(qIdx);
          questionIds.push(qId);

          const isChecked = Boolean(word & (1 << 9));
          const isFlagged = Boolean(word & (1 << 10));
          const isRevealed = Boolean(word & (1 << 11));
          const hasAns = Boolean(word & (1 << 12));
          const hasStruck = Boolean(word & (1 << 13));
          const isOrd = Boolean(word & (1 << 14));
          const hasHint = Boolean(word & (1 << 15));

          if (isChecked) checked[qId] = true;
          if (isFlagged) flagged[qId] = true;
          if (isRevealed) revealed[qId] = true;

          if (hasAns && pos < buf.length) {
            if (isOrd) {
              const stepCount = Math.min(6, buf[pos++]);
              const seq = [];
              for (let s = 0; s < stepCount && pos < buf.length; s += 2) {
                const pair = buf[pos++];
                const hi = (pair >>> 4) & 0x0f;
                const lo = pair & 0x0f;
                if (OPT_LETTERS[hi]) seq.push(OPT_LETTERS[hi]);
                if (s + 1 < stepCount && OPT_LETTERS[lo]) seq.push(OPT_LETTERS[lo]);
              }
              if (seq.length) answers[qId] = seq;
            } else {
              answers[qId] = unpackOptionMask(buf[pos++]);
            }
          }
          if (hasStruck && pos < buf.length) {
            struck[qId] = unpackOptionMask(buf[pos++]);
          }
          if (hasHint && pos < buf.length) {
            hintLevel[qId] = buf[pos++];
          }
          if (i <= currentIndex || hasAns || isChecked || isFlagged) {
            seen[qId] = true;
          }
        }

        if (questionIds.length) {
          session = {
            mode,
            questionIds,
            optionOrders: {},
            currentIndex: Math.min(currentIndex, questionIds.length - 1),
            answers,
            struck,
            flagged,
            checked,
            revealed,
            hintLevel,
            seen,
            highlights: {},
            textStrikes: {},
            scratchpad: '',
            timerHidden: false,
            showHints: mode === 'study' ? showHints : false,
            remainingSec: mode === 'exam' ? (remRaw === 65535 ? 180 * 60 : remRaw) : 0,
            elapsedSec,
            questionElapsedSec,
            questionTimerStopped: Boolean(checked[questionIds[Math.min(currentIndex, questionIds.length - 1)]]),
            startedAt: Date.now() - elapsedSec * 1000,
            updatedAt: Date.now(),
            paused: true
          };
        }
      }
    }

    return {
      updatedAt: latestMs,
      resetAt: resetMs,
      mastery,
      masteryLog: [],
      session
    };
  }

  function buildQrSyncUrl(snap, activeSession = null) {
    const token = encodeQrMasteryToken(snap, activeSession);
    const isLocal = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
    const base = isLocal ? LIVE_EXAM_URL : `${window.location.origin}${window.location.pathname}`;
    return `${base}#qr=${token}`;
  }

  // ---------- Manual QR / Link / JSON Mastery Merge (Immune to local resetAt) ----------
  function mergeSnapshots(localSnap, remoteSnap, isCompactQr = false, replaceLocal = false) {
    const loc = localSnap || {};
    const rem = remoteSnap || {};

    if (replaceLocal) {
      const incomingMastery = {};
      Object.keys(rem.mastery || {}).forEach((qId) => {
        const rec = rem.mastery[qId];
        if (rec && rec.attempts) incomingMastery[qId] = rec;
      });
      return {
        updatedAt: Math.max(Date.now(), rem.updatedAt || 0),
        resetAt: 0,
        mastery: incomingMastery,
        masteryLog: Array.isArray(rem.masteryLog) ? rem.masteryLog.slice(0, 40) : []
      };
    }

    const mergedMastery = {};
    const allIds = new Set([
      ...Object.keys(loc.mastery || {}),
      ...Object.keys(rem.mastery || {})
    ]);
    allIds.forEach((qId) => {
      const a = loc.mastery && loc.mastery[qId];
      const b = rem.mastery && rem.mastery[qId];
      const aValid = Boolean(a && a.attempts);
      const bValid = Boolean(b && b.attempts);
      if (!aValid && !bValid) return;
      if (aValid && !bValid) {
        mergedMastery[qId] = a;
      } else if (!aValid && bValid) {
        mergedMastery[qId] = b;
      } else if (isCompactQr) {
        const aRank = (a.lastCorrect && (a.streak || 0) >= 2) ? 3 : (a.lastCorrect && (a.streak || 0) === 1 ? 2 : 1);
        const bRank = (b.lastCorrect && (b.streak || 0) >= 2) ? 3 : (b.lastCorrect && (b.streak || 0) === 1 ? 2 : 1);
        if (bRank > aRank) {
          mergedMastery[qId] = {
            attempts: Math.max(a.attempts || 0, b.attempts || 0),
            correct: Math.max(a.correct || 0, b.correct || 0),
            streak: Math.max(a.streak || 0, b.streak || 0),
            lastCorrect: true,
            lastSeenAt: Math.max(a.lastSeenAt || 0, b.lastSeenAt || 0)
          };
        } else {
          mergedMastery[qId] = a;
        }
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
      if (!ev || !ev.qId) return;
      const key = `${ev.ts}_${ev.qId}`;
      if (!logMap.has(key)) logMap.set(key, ev);
    });
    const mergedLog = Array.from(logMap.values())
      .sort((a, b) => (b.ts || 0) - (a.ts || 0))
      .slice(0, 40);

    return {
      updatedAt: Math.max(Date.now(), loc.updatedAt || 0, rem.updatedAt || 0),
      resetAt: 0,
      mastery: mergedMastery,
      masteryLog: mergedLog
    };
  }

  function countMasteryStats(mastery) {
    let mastered = 0;
    let review = 0;
    Object.keys(mastery || {}).forEach((qId) => {
      const rec = mastery[qId];
      if (!rec || !rec.attempts) return;
      if (rec.lastCorrect && (rec.streak || 0) >= 2) mastered++;
      else review++;
    });
    return { mastered, review, totalTracked: mastered + review };
  }

  function showModalMessage(text, tone) {
    const el = $('auth-modal-feedback');
    if (!el) return;
    el.textContent = text;
    el.className = `auth-feedback-banner ${tone || 'info'}`;
    el.classList.remove('hidden');
  }

  function setCloudLiveStatus(text) {
    const el = $('auth-sync-live-status');
    if (el) el.textContent = text;
  }

  // ---------- Render Instant QR Code (Zero Setup, Offline Capable) ----------
  function getIncludedSessionForQr() {
    const activeSess = hooks.getActiveSession ? hooks.getActiveSession() : null;
    const toggleWrap = $('sync-include-session-wrap');
    const toggleCb = $('sync-include-session-cb');
    const toggleLbl = $('sync-include-session-label');

    if (!activeSess || !Array.isArray(activeSess.questionIds) || !activeSess.questionIds.length) {
      if (toggleWrap) toggleWrap.classList.add('hidden');
      return null;
    }

    if (toggleWrap) toggleWrap.classList.remove('hidden');
    if (toggleLbl) {
      const modeName = activeSess.mode === 'exam' ? 'Timed Exam' : 'Study Mode';
      const qNum = (activeSess.currentIndex || 0) + 1;
      const answeredCount = Object.keys(activeSess.answers || {}).filter((k) => (activeSess.answers[k] || []).length > 0).length;
      toggleLbl.textContent = `Include active session (${modeName} — Q${qNum} of ${activeSess.questionIds.length}, ${answeredCount} answered)`;
    }
    return (!toggleCb || toggleCb.checked) ? activeSess : null;
  }

  function refreshQrDisplay() {
    if (!hooks.getLocalSnapshot) return;
    const snap = hooks.getLocalSnapshot();
    const sessionForQr = getIncludedSessionForQr();
    const url = buildQrSyncUrl(snap, sessionForQr);
    syncState.currentSyncUrl = url;

    const canvas = $('sync-qr-canvas');
    const metaEl = $('sync-qr-meta');
    const stats = countMasteryStats(snap.mastery);

    if (canvas && window.AipQrCode) {
      try {
        const qr = window.AipQrCode.drawToCanvas(canvas, url, 240);
        if (metaEl) {
          const sessTag = sessionForQr
            ? ` + ${sessionForQr.mode === 'exam' ? 'Timed Exam' : 'Study'} Q${(sessionForQr.currentIndex || 0) + 1}/${sessionForQr.questionIds.length}`
            : '';
          metaEl.textContent = (stats.totalTracked > 0 || sessionForQr)
            ? `Encodes ${stats.totalTracked} mastery items${sessTag} • QR V${qr.version}`
            : `Ready to sync • Answer questions to populate your QR code (QR V${qr.version})`;
        }
      } catch (err) {
        if (metaEl) metaEl.textContent = `QR render error: ${err.message}`;
      }
    }

    const shareBtn = $('btn-share-qr-link');
    if (shareBtn) {
      shareBtn.classList.toggle('hidden', typeof navigator.share !== 'function');
    }

    const emailLinkEl = $('btn-email-qr-link');
    if (emailLinkEl) {
      const subject = encodeURIComponent('AWS AIP-C01 Practice Exam — 1-Tap Progress Sync Link');
      const body = encodeURIComponent(
        `Open this link on your other device to sync your AWS AIP-C01 progress automatically:\n\n${url}`
      );
      emailLinkEl.href = `mailto:?subject=${subject}&body=${body}`;
    }

    const textLinkEl = $('btn-text-qr-link');
    if (textLinkEl) {
      const body = encodeURIComponent(`AWS AIP-C01 Progress Sync Link (tap to sync):\n${url}`);
      const isApple = /iPhone|iPad|iPod|Macintosh/i.test(navigator.userAgent || '');
      textLinkEl.href = isApple ? `sms:&body=${body}` : `sms:?body=${body}`;
    }
  }

  function isReplaceModeSelected() {
    const radio = document.querySelector('input[name="sync-apply-mode"]:checked');
    return !radio || radio.value === 'replace';
  }

  function applyQrSyncFromString(rawInput, sourceLabel, forceReplace) {
    if (!hooks.getLocalSnapshot || !hooks.applyMergedSnapshot) return;
    const remoteSnap = decodeQrMasteryToken(rawInput);
    const now = Date.now();
    // Stamp imported records with current timestamp so no device's older local resetAt can discard them
    Object.keys(remoteSnap.mastery || {}).forEach((qId) => {
      const rec = remoteSnap.mastery[qId];
      if (rec) rec.lastSeenAt = Math.max(rec.lastSeenAt || 0, now);
    });
    const replaceLocal = typeof forceReplace === 'boolean' ? forceReplace : isReplaceModeSelected();
    const merged = mergeSnapshots(hooks.getLocalSnapshot(), remoteSnap, true, replaceLocal);
    const metaPatch = { resetAt: 0 };
    if (remoteSnap.session) {
      remoteSnap.session.updatedAt = now;
      metaPatch.sessionClearedAt = 0;
    }
    saveSyncMeta(metaPatch);
    hooks.applyMergedSnapshot(merged);

    let sessionMsg = '';
    const resumeBtn = $('btn-resume-synced-session');
    if (remoteSnap.session && hooks.applySyncedSession) {
      hooks.applySyncedSession(remoteSnap.session);
      const s = remoteSnap.session;
      const modeName = s.mode === 'exam' ? 'Timed Exam' : 'Study Mode';
      sessionMsg = ` Active ${modeName} restored at Question ${(s.currentIndex || 0) + 1} of ${s.questionIds.length} (paused).`;
      if (resumeBtn) resumeBtn.classList.remove('hidden');
    } else if (resumeBtn) {
      resumeBtn.classList.add('hidden');
    }

    refreshQrDisplay();
    scheduleAutoCloudSync(true, { forceOverwriteCloud: true });

    const stats = countMasteryStats(merged.mastery);
    const modeNote = replaceLocal ? 'exact mirror applied' : 'combined with this device';
    showModalMessage(
      `Synced via ${sourceLabel || 'QR Sync Link'} (${modeNote})! Mastery: ${stats.totalTracked} tracked (${stats.mastered} mastered, ${stats.review} review).${sessionMsg}`,
      'success'
    );
  }

  function flashButtonCue(btn, doneText, ms = 2400) {
    if (!btn) return;
    if (!btn.dataset.origLabel) btn.dataset.origLabel = btn.textContent;
    if (btn._cueTimer) clearTimeout(btn._cueTimer);
    btn.textContent = doneText;
    btn.classList.add('btn-copy-confirmed');
    btn._cueTimer = setTimeout(() => {
      btn.textContent = btn.dataset.origLabel;
      btn.classList.remove('btn-copy-confirmed');
      btn._cueTimer = null;
    }, ms);
  }

  async function copyTextReliable(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) {}
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return !!ok;
    } catch (_) {
      return false;
    }
  }

  function textQrSyncLink() {
    refreshQrDisplay();
    const url = syncState.currentSyncUrl;
    if (!url) return;
    copyTextReliable(url).then((copied) => {
      flashButtonCue($('btn-text-qr-link'), copied ? 'Copied Link ✓' : 'Opening SMS…');
      showModalMessage(
        copied
          ? 'Sync link copied to clipboard! Launching Messages/SMS (if your desktop browser blocks sms: links, paste with Cmd+V / Ctrl+V).'
          : 'Launching Messages/SMS with your 1-Tap Sync Link.',
        'success'
      );
    });
  }

  function emailQrSyncLink() {
    refreshQrDisplay();
    const url = syncState.currentSyncUrl;
    if (!url) return;
    copyTextReliable(url).then((copied) => {
      flashButtonCue($('btn-email-qr-link'), copied ? 'Copied Link ✓' : 'Opening Email…');
      showModalMessage(
        copied
          ? 'Sync link copied to clipboard! Launching your Email app (if your desktop browser has no default Mail app, paste with Cmd+V / Ctrl+V).'
          : 'Launching your default Email app with your 1-Tap Sync Link.',
        'success'
      );
    });
  }

  async function copyQrSyncLink() {
    refreshQrDisplay();
    const url = syncState.currentSyncUrl;
    if (!url) return;
    const btn = $('btn-copy-qr-link');
    const copied = await copyTextReliable(url);
    if (copied) {
      flashButtonCue(btn, 'Copied Link to Clipboard ✓');
      showModalMessage('Copied link to clipboard! Open or paste it on your other device to sync mastery.', 'success');
    } else {
      const box = $('qr-paste-input');
      if (box) {
        box.value = url;
        box.focus();
        box.select();
      }
      flashButtonCue(btn, 'Link Ready Below');
      showModalMessage('Sync Link placed in the box below — press Cmd+C / Ctrl+C to copy it.', 'warn');
    }
  }

  function downloadQrPng() {
    refreshQrDisplay();
    const canvas = $('sync-qr-canvas');
    if (!canvas) return;
    const a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = `aws-aip-c01-mastery-qr-${new Date().toISOString().slice(0, 10)}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    flashButtonCue($('btn-download-qr-png'), 'QR Image Saved ✓');
    showModalMessage('QR Code PNG downloaded — scan it anytime from another device.', 'success');
  }

  async function shareQrLinkNative() {
    refreshQrDisplay();
    if (!syncState.currentSyncUrl || typeof navigator.share !== 'function') return;
    try {
      await navigator.share({
        title: 'AWS AIP-C01 Mastery Sync Link',
        text: 'Tap to sync your 300-question AWS AIP-C01 Mastery Bank:',
        url: syncState.currentSyncUrl
      });
    } catch (_) {}
  }

  // ---------- Offline File Backup (.json — Full Timestamped Archive) ----------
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
    showModalMessage('Full Mastery backup (.json) downloaded.', 'success');
  }

  function importBackupJsonText(rawText) {
    if (!hooks.getLocalSnapshot || !hooks.applyMergedSnapshot) return;
    const incoming = JSON.parse(String(rawText || '').trim());
    if (!incoming || typeof incoming !== 'object' || !incoming.mastery) {
      throw new Error('Selected file is not a valid mastery backup (.json).');
    }
    const now = Date.now();
    Object.keys(incoming.mastery || {}).forEach((qId) => {
      const rec = incoming.mastery[qId];
      if (rec) rec.lastSeenAt = Math.max(rec.lastSeenAt || 0, now);
    });
    const merged = mergeSnapshots(hooks.getLocalSnapshot(), incoming, false, isReplaceModeSelected());
    saveSyncMeta({ resetAt: 0 });
    hooks.applyMergedSnapshot(merged);
    refreshQrDisplay();
    scheduleAutoCloudSync(true, { forceOverwriteCloud: true });
    const stats = countMasteryStats(merged.mastery);
    showModalMessage(`Mastery backup imported (${stats.totalTracked} tracked questions synced).`, 'success');
  }

  // ---------- Modal Tabs & Cloud / Header UI Rendering ----------
  function switchAuthTab(tabName) {
    const target = tabName === 'qr' ? 'qr' : 'cloud';
    syncState.activeTab = target;

    const cloudTab = $('auth-tab-cloud');
    const qrTab = $('auth-tab-qr');
    const cloudPanel = $('auth-panel-cloud');
    const qrPanel = $('auth-panel-qr');

    if (cloudTab) {
      cloudTab.classList.toggle('active', target === 'cloud');
      cloudTab.setAttribute('aria-selected', target === 'cloud' ? 'true' : 'false');
    }
    if (qrTab) {
      qrTab.classList.toggle('active', target === 'qr');
      qrTab.setAttribute('aria-selected', target === 'qr' ? 'true' : 'false');
    }
    if (cloudPanel) cloudPanel.classList.toggle('hidden', target !== 'cloud');
    if (qrPanel) qrPanel.classList.toggle('hidden', target !== 'qr');

    if (target === 'qr') refreshQrDisplay();
  }

  function formatLastSynced(ts) {
    if (!ts) return 'Connected — ready to sync';
    const d = new Date(ts);
    const timeStr = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return `Auto-synced • Last synced at ${timeStr}`;
  }

  function renderSyncUI() {
    const cfg = getConfig();
    const tokens = loadAuthTokens();
    const profile = tokens ? getUserProfileFromTokens(tokens) : null;
    const isSignedIn = Boolean(cfg.enabled && profile);

    // 1. Top-right single header button
    const headerBtn = $('btn-header-auth');
    const headerLbl = $('header-auth-label');
    if (headerBtn && headerLbl) {
      headerBtn.classList.toggle('is-signed-in', isSignedIn);
      if (isSignedIn) {
        headerLbl.textContent = `${profile.shortName} • Synced`;
        headerBtn.title = `Signed in via ${profile.providerLabel} (${profile.email || profile.name}) — click to manage Cloud Sync or QR Code`;
      } else {
        headerLbl.textContent = 'Sign In / Sync';
        headerBtn.title = 'Sign in with Google, Apple, Facebook/Meta, Amazon, or Microsoft to auto-sync across devices — or use Zero-Login QR Code';
      }
    }

    // 2. Cloud Sign-In tab inside modal
    const setupNotice = $('auth-setup-notice');
    if (setupNotice) {
      setupNotice.classList.toggle('hidden', cfg.enabled);
    }

    const signedOutWrap = $('auth-signed-out-view');
    const signedInCard = $('auth-signed-in-card');
    if (signedOutWrap) signedOutWrap.classList.toggle('hidden', isSignedIn);
    if (signedInCard) signedInCard.classList.toggle('hidden', !isSignedIn);

    if (isSignedIn && profile) {
      const nameEl = $('auth-user-name');
      const emailEl = $('auth-user-email');
      const provEl = $('auth-user-provider');
      if (nameEl) nameEl.textContent = profile.name;
      if (emailEl) emailEl.textContent = profile.email || 'Email hidden by provider';
      if (provEl) provEl.textContent = `Signed in with ${profile.providerLabel}`;
      const meta = loadSyncMeta();
      setCloudLiveStatus(formatLastSynced(meta.lastSyncedAt));
    }

    // Toggle individual provider buttons if disabled in sync-config.js
    const providerBtnMap = {
      Google: 'btn-oauth-google',
      SignInWithApple: 'btn-oauth-apple',
      Facebook: 'btn-oauth-facebook',
      LoginWithAmazon: 'btn-oauth-amazon',
      Microsoft: 'btn-oauth-microsoft'
    };
    Object.keys(providerBtnMap).forEach((provKey) => {
      const btn = $(providerBtnMap[provKey]);
      if (btn) btn.classList.toggle('hidden', cfg.providers[provKey] === false);
    });

    // 3. Keep QR display up-to-date
    refreshQrDisplay();
  }

  function openSyncModal(keepFeedback = false, preferredTab = null) {
    const modal = $('modal-auth');
    if (!modal) return;
    const fb = $('auth-modal-feedback');
    if (fb && !keepFeedback) fb.classList.add('hidden');
    const resumeBtn = $('btn-resume-synced-session');
    if (resumeBtn && !keepFeedback) resumeBtn.classList.add('hidden');
    renderSyncUI();
    switchAuthTab(preferredTab || syncState.activeTab || 'cloud');
    modal.classList.remove('hidden');
  }

  function closeSyncModal() {
    const modal = $('modal-auth');
    if (modal) modal.classList.add('hidden');
  }

  function handleIncomingSyncUrl() {
    const hash = window.location.hash || '';
    const qrMatch = hash.match(/#qr=([A-Za-z0-9._-]+)/);
    if (qrMatch) {
      const token = qrMatch[1];
      window.history.replaceState({}, document.title, window.location.pathname + window.location.search);
      openSyncModal(true, 'qr');
      try {
        applyQrSyncFromString(token, 'QR Code');
      } catch (err) {
        showModalMessage(`Could not read QR Sync Link: ${err.message}`, 'error');
      }
      return true;
    }
    return false;
  }

  function bindSyncUI() {
    const headerSyncBtn = $('btn-header-auth');
    if (headerSyncBtn) headerSyncBtn.addEventListener('click', () => openSyncModal(false, 'cloud'));

    const cloudTab = $('auth-tab-cloud');
    const qrTab = $('auth-tab-qr');
    if (cloudTab) cloudTab.addEventListener('click', () => switchAuthTab('cloud'));
    if (qrTab) qrTab.addEventListener('click', () => switchAuthTab('qr'));

    // 5 Universal OAuth Sign-In buttons
    const oauthBindings = [
      ['btn-oauth-google', 'Google'],
      ['btn-oauth-apple', 'SignInWithApple'],
      ['btn-oauth-facebook', 'Facebook'],
      ['btn-oauth-amazon', 'LoginWithAmazon'],
      ['btn-oauth-microsoft', 'Microsoft']
    ];
    oauthBindings.forEach(([id, provider]) => {
      const btn = $(id);
      if (btn) btn.addEventListener('click', () => startOAuthLogin(provider));
    });

    const syncNowBtn = $('btn-cloud-sync-now');
    if (syncNowBtn) syncNowBtn.addEventListener('click', () => syncWithCloud({ interactive: true }));

    const signOutBtn = $('btn-cloud-sign-out');
    if (signOutBtn) signOutBtn.addEventListener('click', signOutCloud);

    const incSessCb = $('sync-include-session-cb');
    if (incSessCb) {
      incSessCb.addEventListener('change', () => refreshQrDisplay());
    }

    const resumeSyncedBtn = $('btn-resume-synced-session');
    if (resumeSyncedBtn) {
      resumeSyncedBtn.addEventListener('click', () => {
        closeSyncModal();
        if (hooks.resumeSyncedSession) hooks.resumeSyncedSession();
      });
    }

    const closeBtn = $('btn-close-auth');
    if (closeBtn) closeBtn.addEventListener('click', closeSyncModal);

    const modal = $('modal-auth');
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeSyncModal();
      });
    }

    // Instant QR & 1-Tap Link actions
    const copyQrBtn = $('btn-copy-qr-link');
    if (copyQrBtn) copyQrBtn.addEventListener('click', copyQrSyncLink);

    const textQrBtn = $('btn-text-qr-link');
    if (textQrBtn) textQrBtn.addEventListener('click', textQrSyncLink);

    const emailQrBtn = $('btn-email-qr-link');
    if (emailQrBtn) emailQrBtn.addEventListener('click', emailQrSyncLink);

    const dlQrBtn = $('btn-download-qr-png');
    if (dlQrBtn) dlQrBtn.addEventListener('click', downloadQrPng);

    const shareQrBtn = $('btn-share-qr-link');
    if (shareQrBtn) shareQrBtn.addEventListener('click', shareQrLinkNative);

    // Paste a Sync Link directly (handy for Mac <-> PC or local preview)
    const pasteInput = $('qr-paste-input');
    const applyPasteBtn = $('btn-apply-qr-paste');
    if (applyPasteBtn) {
      applyPasteBtn.addEventListener('click', () => {
        try {
          applyQrSyncFromString(pasteInput ? pasteInput.value : '', 'Sync Link');
          if (pasteInput) pasteInput.value = '';
        } catch (err) {
          showModalMessage(`Could not import Sync Link: ${err.message}`, 'error');
        }
      });
    }
    if (pasteInput) {
      pasteInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (applyPasteBtn) applyPasteBtn.click();
        }
      });
    }

    // Offline JSON backup listeners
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

    window.addEventListener('hashchange', handleIncomingSyncUrl);
    window.addEventListener('online', () => scheduleAutoCloudSync(true));
  }

  function notifyLocalChange(metaOpts = {}) {
    if (metaOpts.wasReset) {
      saveSyncMeta({ resetAt: Date.now() });
    }
    if (metaOpts.sessionCleared) {
      saveSyncMeta({ sessionClearedAt: Date.now() });
    }
    const immediate = Boolean(metaOpts.wasReset || metaOpts.sessionCleared || metaOpts.immediate);
    scheduleAutoCloudSync(immediate);
  }

  async function init(userHooks) {
    hooks = Object.assign(hooks, userHooks || {});
    bindSyncUI();
    renderSyncUI();

    const handledOAuth = await handleOAuthCallbackIfPresent();
    if (!handledOAuth) {
      let returnedFromLogout = false;
      try {
        if (sessionStorage.getItem(POST_LOGOUT_KEY) === '1') {
          sessionStorage.removeItem(POST_LOGOUT_KEY);
          returnedFromLogout = true;
        }
      } catch (_) {}

      if (returnedFromLogout) {
        openSyncModal(true, 'cloud');
        showModalMessage(
          'Signed out cleanly! Pick a sign-in provider below to switch accounts, or use QR Code (No Login). Your local browser progress is still intact.',
          'success'
        );
        return;
      }

      const handledQr = handleIncomingSyncUrl();
      if (!handledQr && getConfig().enabled && loadAuthTokens()) {
        // Silent background cloud sync on page open when already signed in
        syncWithCloud({ interactive: false });
      }
    }
  }

  window.AipCloudSync = {
    init,
    openModal: (tab) => openSyncModal(false, tab || 'cloud'),
    notifyLocalChange,
    syncNow: () => syncWithCloud({ interactive: true }),
    encodeQrMasteryToken,
    decodeQrMasteryToken,
    mergeSnapshots,
    mergeCloudSnapshots,
    getResetAt: () => Number(loadSyncMeta().resetAt) || 0,
    getSessionClearedAt: () => Number(loadSyncMeta().sessionClearedAt) || 0
  };
})();
