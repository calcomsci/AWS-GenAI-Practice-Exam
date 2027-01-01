(() => {
  'use strict';

  const META_STORAGE_KEY = 'aip_c01_sync_meta_v1';
  const VALID_PAIR_CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;
  const LIVE_EXAM_URL = 'https://calcomsci.github.io/AWS-GenAI-Practice-Exam/';
  const TOTAL_QUESTIONS = 300;
  const PACKED_BYTES = Math.ceil((TOTAL_QUESTIONS * 2) / 8); // 75 bytes for 300 questions

  let hooks = {
    getLocalSnapshot: null,
    applyMergedSnapshot: null
  };

  let syncState = {
    currentSyncUrl: '',
    pairCode: '',
    pairExpiresAt: 0,
    pairTimer: null
  };

  const $ = (id) => document.getElementById(id);

  function getConfig() {
    const raw = window.AIP_SYNC_CONFIG || {};
    const apiBaseUrl = String(raw.apiBaseUrl || '').replace(/\/+$/, '');
    const enabled = Boolean(raw.enabled && apiBaseUrl);
    return { enabled, apiBaseUrl };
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

  function base64UrlDecode(str) {
    const b64 = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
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

  // ---------- 75-Byte Bit-Packed 300-Question Mastery Codec ----------
  // 2 bits per question:
  //   0 (00) = Unseen
  //   1 (01) = Needs Review (0 streak / missed)
  //   2 (10) = Needs Review (1 streak / got right once)
  //   3 (11) = Mastered (2+ streak)
  function encodeQrMasteryToken(snap) {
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

      let stateCode = 1; // missed / 0 streak
      if (rec.lastCorrect && (rec.streak || 0) >= 2) stateCode = 3; // mastered
      else if (rec.lastCorrect && (rec.streak || 0) === 1) stateCode = 2; // 1-streak

      const byteIdx = idx >>> 2;
      const bitShift = (idx & 3) * 2;
      packed[byteIdx] |= (stateCode << bitShift);
    });

    // Trim trailing zero bytes so early progress yields an extra-crisp QR code
    let trimmedLen = PACKED_BYTES;
    while (trimmedLen > 0 && packed[trimmedLen - 1] === 0) trimmedLen--;

    const buf = new Uint8Array(9 + trimmedLen);
    const view = new DataView(buf.buffer);
    buf[0] = 1; // Format version 1
    view.setUint32(1, Math.floor(latestMs / 60000) >>> 0, false);
    view.setUint32(5, Math.floor(resetAt / 60000) >>> 0, false);
    if (trimmedLen > 0) buf.set(packed.subarray(0, trimmedLen), 9);

    return '1.' + base64UrlEncode(buf);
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

    if (token.startsWith('1.')) token = token.slice(2);
    const buf = base64UrlDecode(token);
    if (buf.length < 9 || buf[0] !== 1) {
      throw new Error('Unrecognized QR sync link format.');
    }

    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const latestMs = view.getUint32(1, false) * 60000 || Date.now();
    const resetMs = view.getUint32(5, false) * 60000;
    const mastery = {};

    const dataLen = Math.min(PACKED_BYTES, buf.length - 9);
    for (let byteIdx = 0; byteIdx < dataLen; byteIdx++) {
      const b = buf[9 + byteIdx];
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

    return {
      updatedAt: latestMs,
      resetAt: resetMs,
      mastery,
      masteryLog: []
    };
  }

  function buildQrSyncUrl(snap) {
    const token = encodeQrMasteryToken(snap);
    // Always target the live GitHub Pages URL when running on 127.0.0.1 so scanning from laptop -> phone works immediately
    const isLocal = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
    const base = isLocal ? LIVE_EXAM_URL : `${window.location.origin}${window.location.pathname}`;
    return `${base}#qr=${token}`;
  }

  // ---------- Conflict-Free 300-Question Mastery Bank Merge / Mirror ----------
  function mergeSnapshots(localSnap, remoteSnap, isCompactQr = false, replaceLocal = false) {
    const loc = localSnap || {};
    const rem = remoteSnap || {};

    // Explicit manual sync (QR / Sync Link / Import): never let an earlier local Reset Mastery discard incoming data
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

  // ---------- Render Instant QR Code (Zero Setup, Offline Capable) ----------
  function refreshQrDisplay() {
    if (!hooks.getLocalSnapshot) return;
    const snap = hooks.getLocalSnapshot();
    const url = buildQrSyncUrl(snap);
    syncState.currentSyncUrl = url;

    const canvas = $('sync-qr-canvas');
    const metaEl = $('sync-qr-meta');
    const stats = countMasteryStats(snap.mastery);

    if (canvas && window.AipQrCode) {
      try {
        const qr = window.AipQrCode.drawToCanvas(canvas, url, 240);
        if (metaEl) {
          metaEl.textContent = stats.totalTracked > 0
            ? `Encodes ${stats.totalTracked} tracked questions (${stats.mastered} mastered, ${stats.review} review) • QR V${qr.version}`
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

    // Keep real mailto: / sms: hrefs live-synced so OS protocol handoff runs synchronously inside the user click
    const emailLinkEl = $('btn-email-qr-link');
    if (emailLinkEl) {
      const subject = encodeURIComponent('AWS AIP-C01 Practice Exam — 1-Tap Mastery Sync Link');
      const body = encodeURIComponent(
        `Open this link on your other device to sync your 300-question AWS AIP-C01 Mastery Bank automatically:\n\n${url}`
      );
      emailLinkEl.href = `mailto:?subject=${subject}&body=${body}`;
    }

    const textLinkEl = $('btn-text-qr-link');
    if (textLinkEl) {
      const body = encodeURIComponent(`AWS AIP-C01 Mastery Sync Link (tap to sync):\n${url}`);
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
    const replaceLocal = typeof forceReplace === 'boolean' ? forceReplace : isReplaceModeSelected();
    const merged = mergeSnapshots(hooks.getLocalSnapshot(), remoteSnap, true, replaceLocal);
    saveSyncMeta({ resetAt: 0 });
    hooks.applyMergedSnapshot(merged);
    refreshQrDisplay();
    const stats = countMasteryStats(merged.mastery);
    const modeNote = replaceLocal ? 'exact mirror applied' : 'combined with this device';
    showModalMessage(
      `Mastery synced via ${sourceLabel || 'QR Sync Link'} (${modeNote})! Now tracking ${stats.totalTracked} questions (${stats.mastered} mastered, ${stats.review} needs review).`,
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

  // ---------- Optional AWS 8-Character Sync Code (Hidden Until sync-config.js enabled: true) ----------
  function formatPairInputValue(raw) {
    const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    if (cleaned.length > 4) return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
    return cleaned;
  }

  function setPairActionButtonsEnabled(isEnabled) {
    ['btn-email-pair-code', 'btn-text-pair-code', 'btn-copy-pair-code'].forEach((id) => {
      const btn = $(id);
      if (btn) btn.disabled = !isEnabled;
    });
  }

  function updatePairCountdownUI() {
    const codeEl = $('pair-code-value');
    const expEl = $('pair-code-expiry');
    if (!codeEl || !expEl) return;

    if (!syncState.pairCode || !syncState.pairExpiresAt) {
      codeEl.textContent = '---- ----';
      codeEl.classList.add('is-placeholder');
      expEl.textContent = 'Generate a code above';
      setPairActionButtonsEnabled(false);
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
      codeEl.textContent = '---- ----';
      codeEl.classList.add('is-placeholder');
      expEl.textContent = 'Code expired';
      setPairActionButtonsEnabled(false);
      return;
    }

    const mins = Math.floor(remainingSec / 60);
    const secs = remainingSec % 60;
    codeEl.textContent = syncState.pairCode;
    codeEl.classList.remove('is-placeholder');
    expEl.textContent = `Expires in ${mins}:${String(secs).padStart(2, '0')}`;
    setPairActionButtonsEnabled(true);
  }

  async function generateShortPairCode() {
    const cfg = getConfig();
    if (!cfg.enabled || !hooks.getLocalSnapshot) return;
    const btn = $('btn-generate-pair-code');
    if (btn) { btn.disabled = true; btn.textContent = 'Generating…'; }
    try {
      const res = await fetch(`${cfg.apiBaseUrl}/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(hooks.getLocalSnapshot())
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      syncState.pairCode = data.code;
      syncState.pairExpiresAt = data.expiresAt || (Date.now() + 15 * 60 * 1000);
      if (syncState.pairTimer) clearInterval(syncState.pairTimer);
      syncState.pairTimer = setInterval(updatePairCountdownUI, 1000);
      updatePairCountdownUI();
      showModalMessage(`Sync Code ${data.code} ready! Remember it, email it, or text it within 15 minutes.`, 'success');
    } catch (err) {
      showModalMessage(`Could not generate Sync Code: ${err.message}`, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Generate 8-Char Code'; }
    }
  }

  async function redeemShortPairCode(rawInput) {
    const cfg = getConfig();
    if (!cfg.enabled || !hooks.getLocalSnapshot || !hooks.applyMergedSnapshot) return;
    const cleaned = String(rawInput || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!VALID_PAIR_CODE_RE.test(cleaned)) {
      showModalMessage('Enter a valid 8-character Sync Code (for example: A7CF-9B2Z).', 'warn');
      return;
    }
    const btn = $('btn-redeem-pair-code');
    if (btn) { btn.disabled = true; btn.textContent = 'Syncing…'; }
    try {
      const res = await fetch(`${cfg.apiBaseUrl}/pair/${encodeURIComponent(cleaned)}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const remoteSnap = await res.json();
      const merged = mergeSnapshots(hooks.getLocalSnapshot(), remoteSnap, false);
      saveSyncMeta({ resetAt: merged.resetAt || 0 });
      hooks.applyMergedSnapshot(merged);
      refreshQrDisplay();
      const inputEl = $('pair-code-input');
      if (inputEl) inputEl.value = '';
      showModalMessage('Mastery synced from 8-character code!', 'success');
    } catch (err) {
      showModalMessage(`Could not sync code: ${err.message}`, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Sync Code'; }
    }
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
    const merged = mergeSnapshots(hooks.getLocalSnapshot(), incoming, false, isReplaceModeSelected());
    saveSyncMeta({ resetAt: 0 });
    hooks.applyMergedSnapshot(merged);
    refreshQrDisplay();
    const stats = countMasteryStats(merged.mastery);
    showModalMessage(`Mastery backup imported (${stats.totalTracked} tracked questions synced).`, 'success');
  }

  // ---------- Modal Lifecycle & URL Fragment Handler ----------
  function renderSyncUI() {
    const cfg = getConfig();
    const awsSection = $('sync-aws-pair-section');
    if (awsSection) {
      awsSection.classList.toggle('hidden', !cfg.enabled);
    }
    refreshQrDisplay();
    if (cfg.enabled) updatePairCountdownUI();
  }

  function openSyncModal(keepFeedback = false) {
    const modal = $('modal-auth');
    if (!modal) return;
    const fb = $('auth-modal-feedback');
    if (fb && !keepFeedback) fb.classList.add('hidden');
    renderSyncUI();
    modal.classList.remove('hidden');
  }

  function closeSyncModal() {
    const modal = $('modal-auth');
    if (modal) modal.classList.add('hidden');
  }

  function handleIncomingSyncUrl() {
    // 1. Check #qr=1.<token> (Zero-Setup QR Code / 1-Tap Sync Link)
    const hash = window.location.hash || '';
    const qrMatch = hash.match(/#qr=([A-Za-z0-9._-]+)/);
    if (qrMatch) {
      const token = qrMatch[1];
      window.history.replaceState({}, document.title, window.location.pathname + window.location.search);
      openSyncModal(true);
      try {
        applyQrSyncFromString(token, 'QR Code');
      } catch (err) {
        showModalMessage(`Could not read QR Sync Link: ${err.message}`, 'error');
      }
      return;
    }

    // 2. Check optional ?sync=XXXX-XXXX (if AWS backend is enabled)
    const url = new URL(window.location.href);
    const syncParam = url.searchParams.get('sync');
    if (syncParam && getConfig().enabled) {
      url.searchParams.delete('sync');
      window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);
      const formatted = formatPairInputValue(syncParam);
      openSyncModal(true);
      const inputEl = $('pair-code-input');
      if (inputEl) inputEl.value = formatted;
      redeemShortPairCode(formatted);
    }
  }

  function bindSyncUI() {
    [$('btn-header-auth'), $('btn-mastery-sync')].forEach((btn) => {
      if (btn) btn.addEventListener('click', () => openSyncModal(false));
    });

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

    // Paste a Sync Link directly to merge (handy for Mac <-> PC or local preview)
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

    // Optional AWS 8-char code listeners
    const genCodeBtn = $('btn-generate-pair-code');
    if (genCodeBtn) genCodeBtn.addEventListener('click', generateShortPairCode);

    const emailCodeBtn = $('btn-email-pair-code');
    if (emailCodeBtn) {
      emailCodeBtn.addEventListener('click', () => {
        if (!syncState.pairCode) return;
        const subject = encodeURIComponent(`AWS AIP-C01 Sync Code: ${syncState.pairCode}`);
        const body = encodeURIComponent(`AWS AIP-C01 Sync Code: ${syncState.pairCode}\n\n${LIVE_EXAM_URL}?sync=${encodeURIComponent(syncState.pairCode)}`);
        window.location.href = `mailto:?subject=${subject}&body=${body}`;
      });
    }

    const textCodeBtn = $('btn-text-pair-code');
    if (textCodeBtn) {
      textCodeBtn.addEventListener('click', () => {
        if (!syncState.pairCode) return;
        const body = encodeURIComponent(`AWS AIP-C01 Sync Code: ${syncState.pairCode} — ${LIVE_EXAM_URL}?sync=${encodeURIComponent(syncState.pairCode)}`);
        const isApple = /iPhone|iPad|iPod|Macintosh/i.test(navigator.userAgent || '');
        window.location.href = isApple ? `sms:?&body=${body}` : `sms:?body=${body}`;
      });
    }

    const copyCodeBtn = $('btn-copy-pair-code');
    if (copyCodeBtn) {
      copyCodeBtn.addEventListener('click', async () => {
        if (!syncState.pairCode) return;
        try { await navigator.clipboard.writeText(syncState.pairCode); } catch (_) {}
        showModalMessage(`Copied ${syncState.pairCode} to clipboard.`, 'success');
      });
    }

    const pairInput = $('pair-code-input');
    if (pairInput) {
      pairInput.addEventListener('input', () => { pairInput.value = formatPairInputValue(pairInput.value); });
    }
    const redeemBtn = $('btn-redeem-pair-code');
    if (redeemBtn) {
      redeemBtn.addEventListener('click', () => redeemShortPairCode(pairInput ? pairInput.value : ''));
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
  }

  function notifyLocalChange(metaOpts = {}) {
    if (metaOpts.wasReset) {
      saveSyncMeta({ resetAt: Date.now() });
    }
  }

  function init(userHooks) {
    hooks = Object.assign(hooks, userHooks || {});
    bindSyncUI();
    renderSyncUI();
    handleIncomingSyncUrl();
  }

  window.AipCloudSync = {
    init,
    openModal: () => openSyncModal(false),
    notifyLocalChange,
    encodeQrMasteryToken,
    decodeQrMasteryToken,
    getResetAt: () => Number(loadSyncMeta().resetAt) || 0
  };
})();
