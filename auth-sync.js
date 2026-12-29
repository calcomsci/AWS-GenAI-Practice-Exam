(() => {
  'use strict';

  const META_STORAGE_KEY = 'aip_c01_sync_meta_v1';
  const VALID_PAIR_CODE_RE = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;
  const LIVE_EXAM_URL = 'https://calcomsci.github.io/AWS-GenAI-Practice-Exam/';

  let hooks = {
    getLocalSnapshot: null,
    applyMergedSnapshot: null
  };

  let syncState = {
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

  function formatPairInputValue(raw) {
    const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
    if (cleaned.length > 4) return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
    return cleaned;
  }

  function buildOneTapSyncUrl(code) {
    const isLocal = window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost';
    const base = isLocal ? LIVE_EXAM_URL : `${window.location.origin}${window.location.pathname}`;
    return `${base}?sync=${encodeURIComponent(code)}`;
  }

  function buildShareMessage(code) {
    const link = buildOneTapSyncUrl(code);
    return `AWS AIP-C01 Practice Exam Mastery Sync Code: ${code} (valid for 15 minutes).\n\nTap to sync automatically on your other device:\n${link}`;
  }

  function showModalMessage(text, tone) {
    const el = $('auth-modal-feedback');
    if (!el) return;
    el.textContent = text;
    el.className = `auth-feedback-banner ${tone || 'info'}`;
    el.classList.remove('hidden');
  }

  function setPairActionButtonsEnabled(isEnabled) {
    ['btn-email-pair-code', 'btn-text-pair-code', 'btn-copy-pair-code', 'btn-copy-pair-link', 'btn-share-pair-code'].forEach((id) => {
      const btn = $(id);
      if (btn) btn.disabled = !isEnabled;
    });
  }

  function updatePairCountdownUI() {
    const codeEl = $('pair-code-value');
    const expEl = $('pair-code-expiry');
    if (!codeEl || !expEl) return;

    const shareBtn = $('btn-share-pair-code');
    if (shareBtn) {
      shareBtn.classList.toggle('hidden', typeof navigator.share !== 'function');
    }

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
      showModalMessage('Your 8-character Sync Code expired. Click "Generate 8-Char Code" for a fresh one.', 'warn');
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
    if (!cfg.enabled) {
      showModalMessage(
        '8-character Sync Codes use your 2-minute AWS free-tier backend. Deploy cloud-sync/template.yaml and paste apiBaseUrl into sync-config.js (or use Export/Import Mastery .json below right now).',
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
      showModalMessage(`Sync Code ${data.code} ready! Simply remember it and type it on your other device within 15 minutes — or optionally email or text it to yourself.`, 'success');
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
    if (!cfg.enabled) {
      showModalMessage(
        'Deploy cloud-sync/template.yaml and paste apiBaseUrl into sync-config.js to redeem 8-character Sync Codes (or use Import Mastery .json below).',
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

  function emailPairCode() {
    if (!syncState.pairCode) return;
    const subject = encodeURIComponent(`AWS AIP-C01 Sync Code: ${syncState.pairCode}`);
    const body = encodeURIComponent(buildShareMessage(syncState.pairCode));
    window.location.href = `mailto:?subject=${subject}&body=${body}`;
    showModalMessage(`Opened your email app with Sync Code ${syncState.pairCode} and a 1-tap sync link.`, 'success');
  }

  function textPairCode() {
    if (!syncState.pairCode) return;
    const body = encodeURIComponent(buildShareMessage(syncState.pairCode));
    const isApple = /iPhone|iPad|iPod|Macintosh/i.test(navigator.userAgent || '');
    const smsHref = isApple ? `sms:?&body=${body}` : `sms:?body=${body}`;
    window.location.href = smsHref;
    showModalMessage(`Opened your Messages / SMS app with Sync Code ${syncState.pairCode} and a 1-tap sync link.`, 'success');
  }

  async function copyOneTapLink() {
    if (!syncState.pairCode) return;
    const link = buildOneTapSyncUrl(syncState.pairCode);
    try {
      await navigator.clipboard.writeText(link);
      showModalMessage('1-Tap Sync Link copied! Open it on your other device to merge automatically.', 'success');
    } catch (_) {
      showModalMessage(`Copy this link: ${link}`, 'success');
    }
  }

  async function sharePairCodeNative() {
    if (!syncState.pairCode || typeof navigator.share !== 'function') return;
    try {
      await navigator.share({
        title: `AWS AIP-C01 Sync Code: ${syncState.pairCode}`,
        text: `AWS AIP-C01 Mastery Sync Code: ${syncState.pairCode} (valid for 15 minutes)`,
        url: buildOneTapSyncUrl(syncState.pairCode)
      });
    } catch (_) {}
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
    const count = Object.keys(merged.mastery || {}).length;
    showModalMessage(`Mastery backup imported (${count} tracked questions merged).`, 'success');
  }

  function renderSyncUI() {
    const cfg = getConfig();
    const setupNotice = $('auth-setup-notice');
    if (setupNotice) {
      setupNotice.classList.toggle('hidden', cfg.enabled);
    }
    updatePairCountdownUI();
  }

  function openSyncModal() {
    const modal = $('modal-auth');
    if (!modal) return;
    const fb = $('auth-modal-feedback');
    if (fb) fb.classList.add('hidden');
    renderSyncUI();
    modal.classList.remove('hidden');
  }

  function closeSyncModal() {
    const modal = $('modal-auth');
    if (modal) modal.classList.add('hidden');
  }

  function handleSyncQueryParamIfPresent() {
    const url = new URL(window.location.href);
    const syncParam = url.searchParams.get('sync');
    if (!syncParam) return;

    url.searchParams.delete('sync');
    window.history.replaceState({}, document.title, url.pathname + url.search + url.hash);

    const formatted = formatPairInputValue(syncParam);
    openSyncModal();
    const inputEl = $('pair-code-input');
    if (inputEl) inputEl.value = formatted;
    redeemShortPairCode(formatted);
  }

  function bindSyncUI() {
    [$('btn-header-auth'), $('btn-mastery-sync')].forEach((btn) => {
      if (btn) btn.addEventListener('click', openSyncModal);
    });

    const closeBtn = $('btn-close-auth');
    if (closeBtn) closeBtn.addEventListener('click', closeSyncModal);

    const modal = $('modal-auth');
    if (modal) {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeSyncModal();
      });
    }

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

    const emailBtn = $('btn-email-pair-code');
    if (emailBtn) emailBtn.addEventListener('click', emailPairCode);

    const textBtn = $('btn-text-pair-code');
    if (textBtn) textBtn.addEventListener('click', textPairCode);

    const linkBtn = $('btn-copy-pair-link');
    if (linkBtn) linkBtn.addEventListener('click', copyOneTapLink);

    const shareBtn = $('btn-share-pair-code');
    if (shareBtn) shareBtn.addEventListener('click', sharePairCodeNative);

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

  function notifyLocalChange(metaOpts = {}) {
    if (metaOpts.wasReset) {
      saveSyncMeta({ resetAt: Date.now() });
    }
  }

  function init(userHooks) {
    hooks = Object.assign(hooks, userHooks || {});
    bindSyncUI();
    renderSyncUI();
    handleSyncQueryParamIfPresent();
  }

  window.AipCloudSync = {
    init,
    openModal: openSyncModal,
    notifyLocalChange,
    getResetAt: () => Number(loadSyncMeta().resetAt) || 0
  };
})();
