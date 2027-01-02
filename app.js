(() => {
  'use strict';

  const STORAGE_KEYS = {
    THEME: 'aip_c01_theme',
    SESSION: 'aip_c01_active_session_v1', // legacy single-slot key (migrated automatically)
    SESSION_SLOTS: {
      exam: 'aip_c01_session_exam_v1',
      study: 'aip_c01_session_study_v1',
      review: 'aip_c01_session_review_v1'
    },
    HISTORY: 'aip_c01_attempt_history_v1',
    MASTERY: 'aip_c01_mastery_v1',
    MASTERY_LOG: 'aip_c01_mastery_log_v1',
    CANDIDATE_NAME: 'aip_c01_candidate_name_v1',
    PACK_CACHE: 'aip_c01_pack_cache_v5'
  };

  const SESSION_SLOT_META = {
    exam: { label: 'Timed Exam', cls: 'resume-banner-exam', btnCls: 'btn-primary' },
    study: { label: 'Study Mode', cls: 'resume-banner-study', btnCls: 'btn-accent' },
    review: { label: 'Review Drill', cls: 'resume-banner-review', btnCls: 'btn-outline' }
  };

  const STUDY_GUIDE_URL = 'https://calcomsci.github.io/AWS-GenAI-Study-Guide-WIP/';
  const EXAM_SITE_URL = 'https://calcomsci.github.io/AWS-GenAI-Practice-Exam/';
  const PACK_REPO_PAGES = 'https://calcomsci.github.io/AWS-GenAI-Question-Packs/';
  const PACK_REPO_RAW = 'https://raw.githubusercontent.com/calcomsci/AWS-GenAI-Question-Packs/main/';
  const PACK_LOCAL_ORIGIN = 'http://127.0.0.1:8767/';

  const PACK_CATALOG = [
    { id: 'set1', label: 'Exam Set 1 (Q01–Q75 • Core)', shortLabel: 'Set 1', builtIn: true, file: './data/questions.json' },
    { id: 'set2', label: 'Exam Set 2 (Q76–Q150)', shortLabel: 'Set 2', builtIn: false, file: 'sets/set2.json' },
    { id: 'set3', label: 'Exam Set 3 (Q151–Q225)', shortLabel: 'Set 3', builtIn: false, file: 'sets/set3.json' },
    { id: 'set4', label: 'Exam Set 4 (Q226–Q300)', shortLabel: 'Set 4', builtIn: false, file: 'sets/set4.json' }
  ];

  const BLUEPRINT_PER_EXAM = { 1: 23, 2: 20, 3: 15, 4: 9, 5: 8 };
  const SLOW_THRESHOLD_SEC = 120; // 2:00 max pace target (75 Qs in 150 min + 30 min review buffer)

  const DOMAIN_META = {
    1: { name: 'Domain 1: FM Integration, Data Management & Compliance', weight: 31 },
    2: { name: 'Domain 2: Implementation & Integration', weight: 26 },
    3: { name: 'Domain 3: AI Safety, Security & Governance', weight: 20 },
    4: { name: 'Domain 4: Operational Efficiency & Optimization', weight: 12 },
    5: { name: 'Domain 5: Testing, Validation & Troubleshooting', weight: 11 }
  };

  const state = {
    bank: [],
    bankById: {},
    packsById: {},
    packsLoadedCount: 0,
    mastery: {},
    masteryLog: [],
    pendingSession: null,
    shareState: null, // { blob, previewUrl, filename, caption }
    session: null,
    navFilter: 'all',
    queueFilter: 'all',
    reviewFilter: 'all',
    reviewDomain: 'all',
    activeTool: null, // null | 'highlight' | 'strike'
    lastResults: null,
    timerId: null,
    stampTimerId: null
  };

  const $ = (id) => document.getElementById(id);

  // ---------- Utility ----------
  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function formatTime(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds));
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function formatHmsTime(totalSeconds) {
    const s = Math.max(0, Math.floor(totalSeconds));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatInlineCode(str) {
    return escapeHtml(str).replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  function renderHighlightedStem(stem, keywords) {
    if (!Array.isArray(keywords) || !keywords.length) return formatInlineCode(stem);
    const lowerStem = stem.toLowerCase();
    const sorted = keywords.slice().sort((a, b) => b.length - a.length);
    const ranges = [];

    sorted.forEach((kw) => {
      if (!kw) return;
      const needle = kw.toLowerCase();
      let startIdx = 0;
      while (startIdx < lowerStem.length) {
        const found = lowerStem.indexOf(needle, startIdx);
        if (found === -1) break;
        const end = found + needle.length;
        const overlaps = ranges.some((r) => !(end <= r.start || found >= r.end));
        if (!overlaps) {
          ranges.push({ start: found, end });
          break;
        }
        startIdx = found + 1;
      }
    });

    if (!ranges.length) return formatInlineCode(stem);
    ranges.sort((a, b) => a.start - b.start);

    let out = '';
    let cursor = 0;
    ranges.forEach((r) => {
      if (r.start > cursor) out += formatInlineCode(stem.slice(cursor, r.start));
      out += `<span class="kw-hint">${formatInlineCode(stem.slice(r.start, r.end))}</span>`;
      cursor = r.end;
    });
    if (cursor < stem.length) out += formatInlineCode(stem.slice(cursor));
    return out;
  }

  function isAnswered(q, userAns) {
    if (!userAns || !Array.isArray(userAns)) return false;
    if (q.type === 'ordering') {
      return userAns.length === q.selectCount && userAns.every((v) => v && v !== '');
    }
    if (q.type === 'multi') {
      return userAns.length === q.selectCount;
    }
    return userAns.length === 1;
  }

  function isCorrectAnswer(q, userAns) {
    if (!isAnswered(q, userAns)) return false;
    if (q.type === 'ordering') {
      return q.answer.length === userAns.length && q.answer.every((val, idx) => val === userAns[idx]);
    }
    const expected = q.answer.slice().sort();
    const actual = userAns.slice().sort();
    return expected.length === actual.length && expected.every((val, idx) => val === actual[idx]);
  }

  const DISPLAY_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

  function getOrderedOptions(q, optionOrders) {
    if (!q || !Array.isArray(q.options)) return [];
    if (q.type === 'ordering' || !optionOrders || !Array.isArray(optionOrders[q.id])) {
      return q.options.map((opt) => ({ opt, displayLetter: opt.id }));
    }
    const orderIds = optionOrders[q.id];
    const byId = {};
    q.options.forEach((o) => { byId[o.id] = o; });
    const ordered = [];
    orderIds.forEach((id) => { if (byId[id]) ordered.push(byId[id]); });
    q.options.forEach((o) => { if (!ordered.includes(o)) ordered.push(o); });
    return ordered.map((opt, idx) => ({ opt, displayLetter: DISPLAY_LETTERS[idx] || opt.id }));
  }

  function formatAnswerDisplay(q, ansArr, optionOrders) {
    if (!ansArr || !ansArr.length || ansArr.every((v) => !v)) return 'Unanswered';
    if (q.type === 'ordering') {
      return ansArr.map((id, i) => `${i + 1}:${id || '—'}`).join(' → ');
    }
    const ordered = getOrderedOptions(q, optionOrders);
    const idToLetter = {};
    ordered.forEach((entry) => { idToLetter[entry.opt.id] = entry.displayLetter; });
    return ansArr
      .map((id) => idToLetter[id] || id)
      .sort()
      .map((letter) => `Option ${letter}`)
      .join(', ');
  }

  function computeScaledScore(correctCount, totalCount) {
    if (!totalCount) return 100;
    // AWS Professional scaled range is 100–1000 with 750 passing (~72.2% scaled linearly,
    // calibrated so 75% raw = 775 and ~72.2% raw = 750; 100 + 900 * ratio gives 750 at 72.2%)
    return Math.round(100 + (correctCount / totalCount) * 900);
  }

  // ---------- Theme (Pearson VUE Color Schemes: light / cream / dark) ----------
  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.THEME) || 'light';
    applyTheme(saved);
    $('theme-toggle').addEventListener('click', () => {
      const current = document.body.getAttribute('data-theme') || 'light';
      const order = ['light', 'cream', 'dark'];
      const next = order[(order.indexOf(current) + 1) % order.length];
      applyTheme(next);
      localStorage.setItem(STORAGE_KEYS.THEME, next);
    });
    const pvScheme = $('pv-color-scheme');
    if (pvScheme) {
      pvScheme.addEventListener('change', (e) => {
        const next = e.target.value;
        applyTheme(next);
        localStorage.setItem(STORAGE_KEYS.THEME, next);
      });
    }
  }

  function applyTheme(theme) {
    const normalized = (theme === 'dark' || theme === 'cream') ? theme : 'light';
    if (normalized === 'dark') {
      document.body.setAttribute('data-theme', 'dark');
      $('theme-logo').src = 'aws-logo-white-text.png';
      $('theme-label').textContent = 'Dark';
    } else if (normalized === 'cream') {
      document.body.setAttribute('data-theme', 'cream');
      $('theme-logo').src = 'aws-logo-black-text.png';
      $('theme-label').textContent = 'Cream';
    } else {
      document.body.removeAttribute('data-theme');
      $('theme-logo').src = 'aws-logo-black-text.png';
      $('theme-label').textContent = 'Light';
    }
    const pvScheme = $('pv-color-scheme');
    if (pvScheme) pvScheme.value = normalized;
  }

  // ---------- Views ----------
  function showView(viewId) {
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    $(viewId).classList.add('active');
    const isExamShell = viewId === 'view-exam' || viewId === 'view-item-review';
    document.body.classList.toggle('in-exam-session', isExamShell);
    if (!isExamShell) {
      setActiveTool(null);
      const sp = $('pv-scratchpad-panel');
      if (sp) sp.classList.add('hidden');
      const spBtn = $('btn-pv-scratchpad');
      if (spBtn) spBtn.setAttribute('aria-pressed', 'false');
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // ---------- Storage (3 Independent Session Slots: exam, study, review) ----------
  function getSessionSlot(sess) {
    if (!sess || typeof sess !== 'object') return 'study';
    if (sess.sessionSlot && STORAGE_KEYS.SESSION_SLOTS[sess.sessionSlot]) return sess.sessionSlot;
    return sess.mode === 'exam' ? 'exam' : 'study';
  }

  function migrateLegacySessionIfNeeded() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.SESSION);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.questionIds) && parsed.questionIds.length) {
        const slot = getSessionSlot(parsed);
        const slotKey = STORAGE_KEYS.SESSION_SLOTS[slot];
        if (!localStorage.getItem(slotKey)) {
          parsed.sessionSlot = slot;
          localStorage.setItem(slotKey, JSON.stringify(parsed));
        }
      }
      localStorage.removeItem(STORAGE_KEYS.SESSION);
    } catch (_) {}
  }

  function saveSession(opts) {
    if (!state.session) return;
    const slot = getSessionSlot(state.session);
    state.session.sessionSlot = slot;
    state.session.updatedAt = Date.now();
    try {
      localStorage.setItem(STORAGE_KEYS.SESSION_SLOTS[slot], JSON.stringify(state.session));
    } catch (_) {}
    if ((!opts || !opts.skipCloud) && window.AipCloudSync) {
      window.AipCloudSync.notifyLocalChange();
    }
  }

  function clearSavedSession(slot) {
    if (slot === 'all') {
      Object.values(STORAGE_KEYS.SESSION_SLOTS).forEach((k) => localStorage.removeItem(k));
      localStorage.removeItem(STORAGE_KEYS.SESSION);
      return;
    }
    const targetSlot = (slot && STORAGE_KEYS.SESSION_SLOTS[slot])
      ? slot
      : (state.session ? getSessionSlot(state.session) : null);
    if (targetSlot) {
      localStorage.removeItem(STORAGE_KEYS.SESSION_SLOTS[targetSlot]);
    }
    localStorage.removeItem(STORAGE_KEYS.SESSION);
  }

  function loadSessionSlot(slot) {
    const key = STORAGE_KEYS.SESSION_SLOTS[slot];
    if (!key) return null;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.questionIds) || !parsed.questionIds.length) return null;
      if (!parsed.questionIds.every((id) => state.bankById[id])) return null;
      parsed.sessionSlot = slot;
      return parsed;
    } catch (_) {
      return null;
    }
  }

  function loadAllSavedSessions() {
    migrateLegacySessionIfNeeded();
    return {
      exam: loadSessionSlot('exam'),
      study: loadSessionSlot('study'),
      review: loadSessionSlot('review')
    };
  }

  function loadSavedSession(slot) {
    migrateLegacySessionIfNeeded();
    if (slot && STORAGE_KEYS.SESSION_SLOTS[slot]) {
      return loadSessionSlot(slot);
    }
    const all = [loadSessionSlot('exam'), loadSessionSlot('study'), loadSessionSlot('review')].filter(Boolean);
    if (!all.length) return null;
    all.sort((a, b) => (b.updatedAt || b.startedAt || 0) - (a.updatedAt || a.startedAt || 0));
    return all[0];
  }

  function loadHistory() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.HISTORY);
      return raw ? JSON.parse(raw) : [];
    } catch (_) {
      return [];
    }
  }

  function pushHistory(entry) {
    const list = loadHistory();
    list.unshift(entry);
    try {
      localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(list.slice(0, 15)));
    } catch (_) {}
    if (window.AipCloudSync) {
      window.AipCloudSync.notifyLocalChange({ immediate: true });
    }
  }

  function loadMastery() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.MASTERY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function saveMastery() {
    try {
      localStorage.setItem(STORAGE_KEYS.MASTERY, JSON.stringify(state.mastery));
    } catch (_) {}
  }

  function loadMasteryLog() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.MASTERY_LOG);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveMasteryLog() {
    try {
      localStorage.setItem(STORAGE_KEYS.MASTERY_LOG, JSON.stringify(state.masteryLog.slice(0, 40)));
    } catch (_) {}
  }

  function formatRelativeTime(ts) {
    if (!ts) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'just now';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDays = Math.floor(diffHr / 24);
    if (diffDays === 1) return '1 day ago';
    return `${diffDays} days ago`;
  }

  function formatActivityTimestamp(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    const datePart = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const timePart = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    return `${datePart}, ${timePart}`;
  }

  function recordQuestionMastery(qId, isCorrect, modeLabel, durationSec = 0) {
    if (!qId) return;
    const now = Date.now();
    const prev = state.mastery[qId] || { attempts: 0, correct: 0, streak: 0, lastCorrect: false, lastSeenAt: 0 };
    const dur = Math.max(0, Math.floor(Number(durationSec) || 0));
    const wasSlow = !!prev.slow;
    const isNowSlow = dur >= SLOW_THRESHOLD_SEC
      ? true
      : (isCorrect && dur > 0 && dur < SLOW_THRESHOLD_SEC ? false : wasSlow);

    const next = {
      attempts: (prev.attempts || 0) + 1,
      correct: (prev.correct || 0) + (isCorrect ? 1 : 0),
      streak: isCorrect ? (prev.streak || 0) + 1 : 0,
      lastCorrect: !!isCorrect,
      lastSeenAt: now,
      flagged: !!prev.flagged,
      flaggedAt: prev.flaggedAt || 0,
      lastIncorrectAt: !isCorrect ? now : (prev.lastIncorrectAt || 0),
      slow: isNowSlow,
      slowAt: dur >= SLOW_THRESHOLD_SEC ? now : (isNowSlow ? (prev.slowAt || 0) : 0),
      lastDurationSec: dur > 0 ? dur : (prev.lastDurationSec || 0),
      maxDurationSec: Math.max(prev.maxDurationSec || 0, dur)
    };
    state.mastery[qId] = next;
    saveMastery();

    const q = state.bankById[qId];
    state.masteryLog.unshift({
      ts: now,
      qId,
      domain: q ? q.domain : 0,
      topic: q ? q.topic : qId,
      correct: !!isCorrect,
      durationSec: dur,
      mode: modeLabel || (state.session ? state.session.mode : 'study')
    });
    state.masteryLog = state.masteryLog.slice(0, 40);
    saveMasteryLog();
    if (window.AipCloudSync) window.AipCloudSync.notifyLocalChange();
  }

  function setPersistentFlag(qId, isFlagged) {
    if (!qId) return;
    const now = Date.now();
    const prev = state.mastery[qId] || { attempts: 0, correct: 0, streak: 0, lastCorrect: false, lastSeenAt: 0 };
    state.mastery[qId] = Object.assign({}, prev, {
      flagged: !!isFlagged,
      flaggedAt: isFlagged ? now : 0,
      lastSeenAt: Math.max(prev.lastSeenAt || 0, now)
    });
    saveMastery();
    if (window.AipCloudSync) window.AipCloudSync.notifyLocalChange();
  }

  function clearPersistentSlow(qId) {
    if (!qId || !state.mastery[qId]) return;
    state.mastery[qId].slow = false;
    state.mastery[qId].slowAt = 0;
    state.mastery[qId].lastSeenAt = Math.max(state.mastery[qId].lastSeenAt || 0, Date.now());
    saveMastery();
    if (window.AipCloudSync) window.AipCloudSync.notifyLocalChange();
  }

  function syncSavedSessionFlagsIntoMastery() {
    const all = loadAllSavedSessions();
    const candidates = [state.session, all.exam, all.study, all.review].filter(Boolean);
    let changed = false;
    const now = Date.now();
    candidates.forEach((saved) => {
      if (!saved || !saved.flagged) return;
      Object.keys(saved.flagged).forEach((qId) => {
        if (!saved.flagged[qId]) return;
        const prev = state.mastery[qId];
        if (!prev || !prev.flagged) {
          state.mastery[qId] = Object.assign(
            { attempts: 0, correct: 0, streak: 0, lastCorrect: false, lastSeenAt: 0 },
            prev || {},
            { flagged: true, flaggedAt: now, lastSeenAt: Math.max((prev && prev.lastSeenAt) || 0, now) }
          );
          changed = true;
        }
      });
    });
    if (changed) saveMastery();
  }

  function getQuestionMasteryStatus(qId) {
    const rec = state.mastery[qId];
    if (!rec || !rec.attempts) return 'unseen';
    if (rec.lastCorrect && (rec.streak || 0) >= 2) return 'mastered';
    return 'review';
  }

  function renderMasterySummary() {
    const total = state.bank.length;
    let mastered = 0;
    let review = 0;
    let unseen = 0;
    let totalAttempts = 0;
    let totalCorrect = 0;
    let latestAnsweredAt = 0;

    const perDomain = {};
    Object.keys(DOMAIN_META).forEach((d) => {
      perDomain[d] = { total: 0, mastered: 0, review: 0, unseen: 0, attempts: 0, correct: 0, lastSeenAt: 0 };
    });

    state.bank.forEach((q) => {
      const dBucket = perDomain[q.domain];
      const rec = state.mastery[q.id];
      const st = getQuestionMasteryStatus(q.id);
      if (dBucket) dBucket.total += 1;

      if (st === 'mastered') {
        mastered += 1;
        if (dBucket) dBucket.mastered += 1;
      } else if (st === 'review') {
        review += 1;
        if (dBucket) dBucket.review += 1;
      } else {
        unseen += 1;
        if (dBucket) dBucket.unseen += 1;
      }

      if (rec && rec.attempts) {
        totalAttempts += rec.attempts;
        totalCorrect += rec.correct || 0;
        if (rec.lastSeenAt && rec.lastSeenAt > latestAnsweredAt) latestAnsweredAt = rec.lastSeenAt;
        if (dBucket) {
          dBucket.attempts += rec.attempts;
          dBucket.correct += rec.correct || 0;
          if (rec.lastSeenAt && rec.lastSeenAt > dBucket.lastSeenAt) dBucket.lastSeenAt = rec.lastSeenAt;
        }
      }
    });

    const mEl = $('mastery-mastered-count');
    const rEl = $('mastery-review-count');
    const uEl = $('mastery-unseen-count');
    if (mEl) mEl.textContent = mastered;
    if (rEl) rEl.textContent = review;
    if (uEl) uEl.textContent = unseen;

    const accTag = $('mastery-accuracy-tag');
    const accVal = $('mastery-accuracy-val');
    if (accTag && accVal) {
      if (totalAttempts > 0) {
        const pct = Math.round((totalCorrect / totalAttempts) * 100);
        accVal.textContent = `${pct}% (${totalCorrect}/${totalAttempts})`;
        accTag.classList.remove('hidden');
      } else {
        accTag.classList.add('hidden');
      }
    }

    const lastEl = $('mastery-last-answered');
    if (lastEl) {
      lastEl.textContent = latestAnsweredAt
        ? `Last answered: ${formatActivityTimestamp(latestAnsweredAt)} (${formatRelativeTime(latestAnsweredAt)})`
        : 'Last answered: No questions answered yet';
    }

    const mFill = $('mastery-fill-mastered');
    const rFill = $('mastery-fill-review');
    const mPctTotal = total ? `${(mastered / total) * 100}%` : '0%';
    const rPctTotal = total ? `${(review / total) * 100}%` : '0%';
    if (mFill) mFill.style.width = mPctTotal;
    if (rFill) rFill.style.width = rPctTotal;

    // Update Tab 1 compact Mastery Teaser Bar & Tab 2 pill counter
    const teaserTxt = $('mastery-teaser-text');
    if (teaserTxt) {
      teaserTxt.textContent = `${mastered} mastered · ${review} needs review · ${unseen} unseen`;
    }
    const tmFill = $('mastery-teaser-fill-mastered');
    const trFill = $('mastery-teaser-fill-review');
    if (tmFill) tmFill.style.width = mPctTotal;
    if (trFill) trFill.style.width = rPctTotal;

    const tabPillMastery = $('tab-pill-mastery');
    if (tabPillMastery) tabPillMastery.textContent = `${mastered} / ${total}`;

    // Render Pearson VUE Tabular Domain Breakdown (Tab 2)
    const domTbody = $('mastery-domains-tbody');
    if (domTbody) {
      domTbody.innerHTML = Object.keys(DOMAIN_META).map((d) => {
        const meta = DOMAIN_META[d];
        const b = perDomain[d];
        const mPct = b.total ? (b.mastered / b.total) * 100 : 0;
        const rPct = b.total ? (b.review / b.total) * 100 : 0;
        const accCell = b.attempts > 0
          ? `<span class="md-acc">${Math.round((b.correct / b.attempts) * 100)}%</span>`
          : '<span class="muted-note">—</span>';
        const lastCell = b.lastSeenAt
          ? escapeHtml(formatRelativeTime(b.lastSeenAt))
          : '<span class="muted-note">Not started</span>';
        return `
          <tr>
            <td><strong>${escapeHtml(meta.name)}</strong></td>
            <td class="num">${meta.weight}%</td>
            <td class="num md-done">${b.mastered}</td>
            <td class="num md-review">${b.review}</td>
            <td class="num">${b.unseen} <span class="muted-note">/ ${b.total}</span></td>
            <td class="num">${accCell}</td>
            <td class="pv-mastery-last-col">${lastCell}</td>
            <td class="col-prog">
              <div class="mastery-domain-track" aria-label="${escapeHtml(meta.name)} mastery progress">
                <div class="mastery-fill-mastered" style="width:${mPct}%"></div>
                <div class="mastery-fill-review" style="width:${rPct}%"></div>
              </div>
            </td>
          </tr>
        `;
      }).join('') + `
        <tr class="pv-mastery-total-row">
          <td><strong>Total Bank</strong> <span class="muted-note">(Passing: 750 / 1000 • ~75% scored)</span></td>
          <td class="num"><strong>100%</strong></td>
          <td class="num md-done"><strong>${mastered}</strong></td>
          <td class="num md-review"><strong>${review}</strong></td>
          <td class="num"><strong>${unseen}</strong> <span class="muted-note">/ ${total}</span></td>
          <td class="num">${totalAttempts > 0 ? `<strong class="md-acc">${Math.round((totalCorrect / totalAttempts) * 100)}%</strong>` : '<span class="muted-note">—</span>'}</td>
          <td class="pv-mastery-last-col">${latestAnsweredAt ? escapeHtml(formatRelativeTime(latestAnsweredAt)) : '<span class="muted-note">—</span>'}</td>
          <td class="col-prog">
            <div class="mastery-domain-track" aria-label="Total bank mastery progress">
              <div class="mastery-fill-mastered" style="width:${mPctTotal}"></div>
              <div class="mastery-fill-review" style="width:${rPctTotal}"></div>
            </div>
          </td>
        </tr>
      `;
    }

    // Build recent activity timeline (merge explicit log + backfill any existing mastery timestamps)
    const tlList = $('mastery-timeline-list');
    const tlSub = $('mastery-timeline-sub');
    if (tlList) {
      let entries = state.masteryLog.slice();
      if (!entries.length) {
        entries = Object.keys(state.mastery)
          .map((qId) => {
            const rec = state.mastery[qId];
            const q = state.bankById[qId];
            if (!rec || !rec.lastSeenAt) return null;
            return {
              ts: rec.lastSeenAt,
              qId,
              domain: q ? q.domain : 0,
              topic: q ? q.topic : qId,
              correct: !!rec.lastCorrect,
              mode: 'study'
            };
          })
          .filter(Boolean)
          .sort((a, b) => b.ts - a.ts);
      }
      if (tlSub) {
        tlSub.textContent = entries.length
          ? `Showing ${Math.min(entries.length, 25)} most recent answered questions`
          : 'No answered questions recorded yet';
      }
      if (!entries.length) {
        tlList.innerHTML = '<li class="mastery-timeline-empty">Answer questions in Study Mode or Timed Exam Mode to build your study timeline.</li>';
      } else {
        tlList.innerHTML = entries.slice(0, 25).map((ev) => {
          const domBadge = ev.domain ? `<span class="mastery-timeline-dom">Domain ${ev.domain}</span>` : '';
          const modeTxt = ev.mode === 'exam' ? 'Timed Exam' : 'Study Mode';
          const statusBadge = ev.correct
            ? '<span class="mastery-timeline-badge pass">Correct</span>'
            : '<span class="mastery-timeline-badge fail">Needs Review</span>';
          return `
            <li class="mastery-timeline-item">
              <span class="mastery-timeline-time">${escapeHtml(formatActivityTimestamp(ev.ts))} (${escapeHtml(formatRelativeTime(ev.ts))})</span>
              <span class="mastery-timeline-qid">${escapeHtml(ev.qId)}</span>
              ${domBadge}
              <span>${escapeHtml(ev.topic || ev.qId)} — ${escapeHtml(modeTxt)}</span>
              ${statusBadge}
            </li>
          `;
        }).join('');
      }
    }
  }

  function updatePackControlsUI() {
    const loadedPackIds = Object.keys(state.packsById);
    const total = state.bank.length;
    const badge = $('pack-status-badge');
    if (badge) {
      badge.textContent = loadedPackIds.length > 1
        ? `${loadedPackIds.length} Exam Sets Loaded • ${total} Questions Ready`
        : `${loadedPackIds.length} Exam Set Loaded • ${total} Questions Ready`;
    }
    $('stat-total').textContent = total;

    const examPackSel = $('exam-pack');
    if (examPackSel) {
      Array.from(examPackSel.options).forEach((opt) => {
        if (opt.value === 'mixed') {
          opt.disabled = total < 75;
          opt.textContent = `Random 75 from All ${total} Loaded (Blueprint-Weighted)`;
        } else {
          const qs = state.packsById[opt.value];
          const meta = PACK_CATALOG.find((p) => p.id === opt.value);
          opt.disabled = !qs || !qs.length;
          if (meta) {
            opt.textContent = qs && qs.length ? meta.label : `${meta.label} (Loading…)`;
          }
        }
      });
    }

    const studyPackSel = $('study-pack');
    if (studyPackSel) {
      Array.from(studyPackSel.options).forEach((opt) => {
        if (opt.value === 'all') {
          opt.textContent = `All Loaded Sets (${total} Questions)`;
        } else {
          const qs = state.packsById[opt.value];
          const meta = PACK_CATALOG.find((p) => p.id === opt.value);
          opt.disabled = !qs || !qs.length;
          if (meta) opt.textContent = qs && qs.length ? meta.label : `${meta.label} (Unavailable)`;
        }
      });
    }

    const activePack = studyPackSel ? studyPackSel.value : 'all';
    const domainCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    let activeTotal = 0;
    state.bank.forEach((q) => {
      if (activePack !== 'all' && q.packId !== activePack) return;
      domainCounts[q.domain] = (domainCounts[q.domain] || 0) + 1;
      activeTotal += 1;
    });
    const studyDomSel = $('study-domain');
    if (studyDomSel) {
      Array.from(studyDomSel.options).forEach((opt) => {
        if (opt.value === 'all') {
          opt.textContent = `All 5 Domains (${activeTotal} Questions)`;
        } else {
          const meta = DOMAIN_META[opt.value];
          if (meta) opt.textContent = `${meta.name} (${domainCounts[opt.value] || 0})`;
        }
      });
    }
  }

  // ---------- Home Setup ----------
  function renderHome() {
    stopTimer();
    dismissFatalMistakeStamp();
    syncSavedSessionFlagsIntoMastery();
    updatePackControlsUI();
    renderMasterySummary();

    // Independent Resume Banners (Timed Exam, Study Mode, Review Drill)
    const stackEl = $('resume-banners-stack');
    if (stackEl) {
      const slots = loadAllSavedSessions();
      const activeSlots = ['study', 'exam', 'review'].filter((slot) => !!slots[slot]);
      if (activeSlots.length) {
        stackEl.innerHTML = activeSlots.map((slot) => {
          const saved = slots[slot];
          const meta = SESSION_SLOT_META[slot];
          const answeredCount = saved.questionIds.filter((id) => isAnswered(state.bankById[id], saved.answers[id])).length;
          return `
            <div class="resume-banner ${meta.cls}" data-slot="${slot}">
              <div class="resume-info">
                <strong>${escapeHtml(meta.label)} in progress:</strong>
                <span>${answeredCount} / ${saved.questionIds.length} answered (Q${(saved.currentIndex || 0) + 1})</span>
              </div>
              <div class="resume-actions">
                <button type="button" class="btn ${meta.btnCls} btn-sm" data-resume-slot="${slot}">Resume ${escapeHtml(meta.label)}</button>
                <button type="button" class="btn btn-ghost btn-sm" data-discard-slot="${slot}">Discard</button>
              </div>
            </div>
          `;
        }).join('');
        stackEl.classList.remove('hidden');
      } else {
        stackEl.innerHTML = '';
        stackEl.classList.add('hidden');
      }
    }

    updateStudyMatchCount();
    renderHistory();
    renderReviewQueue();
    showView('view-home');
  }

  function getFilteredStudyQuestions() {
    const pack = $('study-pack') ? $('study-pack').value : 'all';
    const dom = $('study-domain').value;
    const type = $('study-type').value;
    const priority = $('study-priority') ? $('study-priority').value : 'smart';
    return state.bank.filter((q) => {
      if (pack !== 'all' && q.packId !== pack) return false;
      if (dom !== 'all' && String(q.domain) !== dom) return false;
      if (type !== 'all' && q.type !== type) return false;
      if (priority === 'unseen' && getQuestionMasteryStatus(q.id) !== 'unseen') return false;
      if (priority === 'review' && getQuestionMasteryStatus(q.id) !== 'review') return false;
      return true;
    });
  }

  function buildSmartStudyPool(matching, shuffle, priority) {
    if (priority !== 'smart') {
      return shuffle ? shuffleArray(matching) : matching.slice();
    }
    const unseen = [];
    const review = [];
    const mastered = [];
    matching.forEach((q) => {
      const st = getQuestionMasteryStatus(q.id);
      if (st === 'unseen') unseen.push(q);
      else if (st === 'review') review.push(q);
      else mastered.push(q);
    });
    const sortBucket = (arr) => (shuffle ? shuffleArray(arr) : arr);
    return [...sortBucket(unseen), ...sortBucket(review), ...sortBucket(mastered)];
  }

  function buildBlueprintWeightedMixedExam() {
    const picked = [];
    Object.keys(BLUEPRINT_PER_EXAM).forEach((domStr) => {
      const need = BLUEPRINT_PER_EXAM[domStr];
      const pool = state.bank.filter((q) => String(q.domain) === domStr);
      const prioritized = buildSmartStudyPool(pool, true, 'smart');
      picked.push(...prioritized.slice(0, need));
    });
    return picked;
  }

  function updateStudyMatchCount() {
    const matching = getFilteredStudyQuestions();
    const countSel = $('study-count').value;
    const finalCount = countSel === 'all' ? matching.length : Math.min(Number(countSel), matching.length);
    $('study-match-count').textContent = finalCount;
    $('btn-start-study').disabled = finalCount === 0;
  }

  function setActiveHomeTab(tabName) {
    const valid = ['launch', 'mastery', 'history', 'review'].includes(tabName) ? tabName : 'launch';
    document.querySelectorAll('.pv-home-tab').forEach((btn) => {
      const isMatch = btn.dataset.homeTab === valid;
      btn.classList.toggle('active', isMatch);
      btn.setAttribute('aria-selected', String(isMatch));
    });
    ['launch', 'mastery', 'history', 'review'].forEach((name) => {
      const panel = $(`home-tab-${name}`);
      if (panel) {
        panel.classList.toggle('active', name === valid);
        panel.classList.toggle('hidden', name !== valid);
      }
    });
  }

  function getReviewQueueEntries() {
    const items = [];
    state.bank.forEach((q) => {
      const rec = state.mastery[q.id];
      if (!rec) return;
      const isFlagged = !!rec.flagged;
      const isIncorrect = (rec.attempts || 0) > 0 && !rec.lastCorrect;
      const isSlow = !!rec.slow;
      if (!isFlagged && !isIncorrect && !isSlow) return;

      const sortTs = Math.max(
        rec.flaggedAt || 0,
        rec.lastIncorrectAt || 0,
        rec.slowAt || 0,
        rec.lastSeenAt || 0
      );
      items.push({
        q,
        rec,
        isFlagged,
        isIncorrect,
        isSlow,
        slowSec: rec.lastDurationSec >= SLOW_THRESHOLD_SEC
          ? rec.lastDurationSec
          : (rec.maxDurationSec || 0),
        sortTs
      });
    });
    items.sort((a, b) => b.sortTs - a.sortTs);
    return items;
  }

  function renderReviewQueue() {
    const allItems = getReviewQueueEntries();
    const flaggedCount = allItems.filter((it) => it.isFlagged).length;
    const incorrectCount = allItems.filter((it) => it.isIncorrect).length;
    const slowCount = allItems.filter((it) => it.isSlow).length;

    const tabPill = $('tab-pill-review');
    if (tabPill) tabPill.textContent = String(allItems.length);
    const sumEl = $('review-queue-summary');
    if (sumEl) {
      sumEl.textContent = allItems.length
        ? `${allItems.length} item${allItems.length === 1 ? '' : 's'} (${flaggedCount} flagged • ${incorrectCount} incorrect • ${slowCount} >2:00)`
        : 'All clear — 0 items to review';
    }

    const cAll = $('rq-count-all');
    const cFlg = $('rq-count-flagged');
    const cInc = $('rq-count-incorrect');
    const cSlw = $('rq-count-slow');
    if (cAll) cAll.textContent = String(allItems.length);
    if (cFlg) cFlg.textContent = String(flaggedCount);
    if (cInc) cInc.textContent = String(incorrectCount);
    if (cSlw) cSlw.textContent = String(slowCount);

    document.querySelectorAll('.rq-filter-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.rqFilter === state.queueFilter);
    });

    const filtered = allItems.filter((it) => {
      if (state.queueFilter === 'flagged') return it.isFlagged;
      if (state.queueFilter === 'incorrect') return it.isIncorrect;
      if (state.queueFilter === 'slow') return it.isSlow;
      return true;
    });

    const drillBtn = $('btn-drill-review-queue');
    if (drillBtn) {
      drillBtn.disabled = filtered.length === 0;
      drillBtn.textContent = `Drill Filtered (${filtered.length}) →`;
    }

    const listEl = $('review-queue-list');
    if (!listEl) return;

    if (!filtered.length) {
      const emptyMsg = allItems.length
        ? 'No questions match this filter.'
        : 'No flagged, incorrect, or slow (>2:00) questions yet. Questions you flag, miss, or spend over 2 minutes on appear here automatically.';
      listEl.innerHTML = `<p class="muted-note" style="margin:0;">${emptyMsg}</p>`;
      return;
    }

    listEl.innerHTML = filtered.map((it) => {
      const tags = [];
      if (it.isFlagged) tags.push('<span class="rq-tag rq-tag-flagged">⚑ Flagged</span>');
      if (it.isIncorrect) tags.push('<span class="rq-tag rq-tag-incorrect">✕ Incorrect</span>');
      if (it.isSlow) {
        const durLabel = it.slowSec >= SLOW_THRESHOLD_SEC ? formatTime(it.slowSec) : '>2:00';
        tags.push(`<span class="rq-tag rq-tag-slow">⏱ ${escapeHtml(durLabel)}</span>`);
      }

      const rowCls = [
        'rq-row',
        it.isIncorrect ? 'has-incorrect' : '',
        it.isFlagged ? 'has-flagged' : '',
        it.isSlow ? 'has-slow' : ''
      ].filter(Boolean).join(' ');

      const stemSnippet = String(it.q.stem || '').replace(/\s+/g, ' ').trim();
      const unflagBtn = it.isFlagged
        ? `<button type="button" class="btn btn-ghost btn-xs" data-rq-unflag="${escapeHtml(it.q.id)}">Unflag</button>`
        : '';
      const clearSlowBtn = it.isSlow
        ? `<button type="button" class="btn btn-ghost btn-xs" data-rq-clear-slow="${escapeHtml(it.q.id)}" title="Dismiss Over 2:00 pace warning">Clear &gt;2:00</button>`
        : '';

      return `
        <div class="${rowCls}">
          <div class="rq-main">
            <div class="rq-head">
              <span class="rq-qid">${escapeHtml(it.q.id)}</span>
              <span class="rq-domain">Domain ${it.q.domain}</span>
              ${tags.join('')}
            </div>
            <div class="rq-topic">${escapeHtml(it.q.topic || it.q.id)}</div>
            <div class="rq-stem-preview">${escapeHtml(stemSnippet)}</div>
          </div>
          <div class="rq-actions">
            <button type="button" class="btn btn-accent btn-xs" data-rq-practice="${escapeHtml(it.q.id)}">Practice →</button>
            ${unflagBtn}
            ${clearSlowBtn}
          </div>
        </div>
      `;
    }).join('');
  }

  function renderHistory() {
    const history = loadHistory();
    const pill = $('tab-pill-history');
    if (pill) pill.textContent = String(history.length);
    const listEl = $('history-list');
    if (!listEl) return;
    if (!history.length) {
      listEl.innerHTML = '<p class="muted-note" style="margin:0;">No completed runs yet. Finish a Study Session or Timed Exam to log your score history here.</p>';
      return;
    }
    listEl.innerHTML = history.map((h) => {
      const dateStr = new Date(h.finishedAt).toLocaleString(undefined, {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
      });
      const pill = h.passed
        ? '<span class="pill-pass">PASS</span>'
        : '<span class="pill-fail">NEEDS REVIEW</span>';
      return `
        <div class="history-row">
          <div>
            <strong>${escapeHtml(h.mode === 'exam' ? 'Timed Exam' : 'Study Session')}</strong>
            <span class="muted-note"> • ${escapeHtml(dateStr)}</span>
          </div>
          <div>
            ${pill}
            <strong> ${h.scaledScore} / 1000</strong>
            <span class="muted-note"> (${h.correct}/${h.total}, ${h.percent}% • ${formatTime(h.timeUsedSec)})</span>
          </div>
        </div>
      `;
    }).join('');
  }

  // ---------- Welcome / Readiness Briefing ----------
  function showWelcome(config) {
    stopTimer();
    state.pendingSession = config;
    const isExam = config.mode === 'exam';
    const count = config.questions.length;

    const badge = $('welcome-badge');
    badge.textContent = isExam
      ? 'Exam Instructions & Candidate Briefing — Timed Exam'
      : 'Exam Instructions & Candidate Briefing — Study & Drill Mode';
    badge.className = 'pv-window-title';

    $('welcome-title').textContent = isExam
      ? '75-Question Timed Exam'
      : `${count}-Question Study Session`;

    $('welcome-subtitle').textContent = isExam
      ? 'Mirrors the proctored Pearson VUE AIP-C01 exam environment.'
      : 'Self-paced drills with pause, hints, dissections, and quick copy/screenshot.';

    const pills = isExam
      ? [
          `<strong>${count}</strong> Questions`,
          '<strong>180</strong> Min (3 Hours)',
          '<strong>&lt; 2 min / question</strong> pace',
          '<strong>750 / 1000</strong> Pass'
        ]
      : [
          `<strong>${count}</strong> Questions`,
          `<strong>${escapeHtml(config.domainLabel || 'All 5 Domains')}</strong>`,
          '<strong>2-min</strong> pace alert',
          `Hints: <strong>${config.showHints ? 'ON' : 'OFF'}</strong>`
        ];
    $('welcome-pills').innerHTML = pills.map((p) => `<div class="stat-pill">${p}</div>`).join('');

    const timerSamplesHtml = `
      <div class="timer-samples-grid" aria-label="1-minute yellow warning and 2-minute red overtime alerts">
        <div class="timer-sample-card">
          <div class="timer-sample-label">1:00 — Yellow Warning</div>
          <div class="timer-box q-timer-box pace-warn" aria-hidden="true">
            <span class="timer-tag">Question</span>
            <span>01:00</span>
          </div>
          <div class="timer-sample-caption">Halfway through your 2-min budget—eliminate distractors.</div>
        </div>
        <div class="timer-sample-card">
          <div class="timer-sample-label">2:00+ — Red Overtime</div>
          <div class="timer-box q-timer-box pace-danger" aria-hidden="true">
            <span class="timer-tag">Question</span>
            <span>02:07</span>
          </div>
          <div class="timer-sample-caption">Past 2 min—pick your best answer or flag and move on.</div>
        </div>
      </div>
    `;

    const tips = isExam
      ? [
          {
            icon: '💧',
            html: '<strong>Clear water bottle:</strong> Allowed during the real proctored exam (label removed).'
          },
          {
            icon: '🍽️',
            html: '<strong>Rested &amp; fueled:</strong> 180-minute marathon (150 min at 2 min/Q + 30 min review buffer).'
          },
          {
            icon: '⏱️',
            html: `<strong>2-min pace alert:</strong> The <code>Question</code> timer flashes yellow at 1:00 and red at 2:00.${timerSamplesHtml}`
          },
          {
            icon: '⚑',
            html: '<strong>Eliminate &amp; flag:</strong> Cross out distractors with <strong>✕</strong> and flag tough items for review.'
          }
        ]
      : [
          {
            icon: '💧',
            html: '<strong>Clear water bottle:</strong> Practice with the same setup allowed on exam day.'
          },
          {
            icon: '⏸️',
            html: '<strong>Pause anytime:</strong> Click <strong>Pause</strong> next to the clock to freeze timers.'
          },
          {
            icon: '📋',
            html: '<strong>Copy &amp; Screenshot:</strong> Save hard questions and dissections straight to your notes.'
          },
          {
            icon: '🎯',
            html: `<strong>2-min pace alert:</strong> Aim under 2 min/Q to protect a 30-min review buffer.${timerSamplesHtml}`
          }
        ];

    $('welcome-tips').innerHTML = tips
      .map((t) => `<li class="welcome-tip-item"><span class="welcome-tip-bullet" aria-hidden="true">•</span><span class="welcome-tip-icon" aria-hidden="true">${t.icon}</span><div class="welcome-tip-body">${t.html}</div></li>`)
      .join('');

    const beginBtn = $('btn-welcome-begin');
    beginBtn.textContent = isExam
      ? 'Begin Exam & Start Timer →'
      : 'Begin Study Session →';
    beginBtn.className = 'btn pv-bar-btn pv-bar-btn-primary';

    showView('view-welcome');
  }

  // ---------- Study Mode Copy & Screenshot Utilities ----------
  function buildCopyText(q, userAns, isChecked, optionOrders) {
    let typeLabel = 'Single Select';
    if (q.type === 'multi') typeLabel = `Select ${q.selectCount}`;
    else if (q.type === 'ordering') typeLabel = `Ordering (1 -> ${q.selectCount})`;

    const lines = [
      `[AWS AIP-C01] ${q.id} — ${q.domainName}`,
      `Topic: ${q.topic}`,
      `Format: ${typeLabel}`,
      '',
      'QUESTION:',
      q.stem,
      '',
      q.type === 'ordering' ? 'STEPS (SCRAMBLED):' : 'OPTIONS:'
    ];

    const orderedOpts = getOrderedOptions(q, optionOrders);
    orderedOpts.forEach(({ opt, displayLetter }) => {
      lines.push(`${displayLetter}. ${opt.text}`);
    });

    if (isChecked) {
      const correct = isCorrectAnswer(q, userAns);
      lines.push('');
      lines.push(`OFFICIAL VERIFIED ANSWER: ${formatAnswerDisplay(q, q.answer, optionOrders)}`);
      lines.push(`YOUR ANSWER: ${formatAnswerDisplay(q, userAns, optionOrders)} (${correct ? 'Correct' : 'Incorrect'})`);
      lines.push('');
      lines.push('OPTION-BY-OPTION DISSECTION:');
      if (q.type === 'ordering') {
        q.answer.forEach((stepId, idx) => {
          const opt = q.options.find((o) => o.id === stepId);
          lines.push(`- Step ${idx + 1} (${stepId}): ${opt ? opt.text : ''} — ${opt ? opt.explanation : ''}`);
        });
      } else {
        orderedOpts.forEach(({ opt, displayLetter }) => {
          const isRight = q.answer.includes(opt.id);
          lines.push(`- ${isRight ? '✅' : '❌'} Option ${displayLetter} (${isRight ? 'CORRECT' : 'ELIMINATE'}): ${opt.explanation}`);
        });
      }
      lines.push('');
      lines.push(`STUDY GUIDE REFERENCE: ${q.guideRef}`);
      lines.push(`Study Guide: ${STUDY_GUIDE_URL}`);
    } else {
      lines.push('');
      lines.push('(Tip: Click "Check Answer & Reveal Dissection" first to also include the verified answer & full breakdown when copying.)');
    }

    return lines.join('\n');
  }

  async function copyCurrentQuestion() {
    if (!state.session) return;
    const s = state.session;
    const q = state.bankById[s.questionIds[s.currentIndex]];
    const userAns = s.answers[q.id] || [];
    const isChecked = s.mode === 'study' && !!s.checked[q.id];
    const text = buildCopyText(q, userAns, isChecked, s.optionOrders);

    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      const btn = $('btn-copy-question');
      const lbl = $('copy-btn-label');
      btn.classList.add('done');
      lbl.textContent = 'Copied ✓';
      setTimeout(() => {
        btn.classList.remove('done');
        lbl.textContent = 'Copy';
      }, 2000);
    } catch (_) {
      const lbl = $('copy-btn-label');
      lbl.textContent = 'Copy Failed';
      setTimeout(() => { lbl.textContent = 'Copy'; }, 2000);
    }
  }

  function wrapCanvasLines(ctx, text, maxWidth) {
    const paragraphs = String(text || '').split('\n');
    const out = [];
    paragraphs.forEach((para, pIdx) => {
      const trimmed = para.trim();
      if (!trimmed) {
        if (pIdx > 0) out.push('');
        return;
      }
      const words = trimmed.split(/\s+/);
      let line = '';
      words.forEach((word) => {
        const test = line ? `${line} ${word}` : word;
        if (ctx.measureText(test).width <= maxWidth) {
          line = test;
        } else {
          if (line) out.push(line);
          if (ctx.measureText(word).width <= maxWidth) {
            line = word;
          } else {
            // Hard-wrap long unbroken identifier
            let chunk = '';
            for (const ch of word) {
              if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
                out.push(chunk);
                chunk = ch;
              } else {
                chunk += ch;
              }
            }
            line = chunk;
          }
        }
      });
      if (line) out.push(line);
    });
    return out;
  }

  function getThemeCanvasColors() {
    const isDark = document.body.getAttribute('data-theme') === 'dark';
    return isDark
      ? {
          bg: '#05070b',
          card: '#0d121a',
          subcard: '#131b26',
          border: '#263548',
          divider: '#1e293b',
          text: '#f3f4f6',
          heading: '#ffffff',
          muted: '#9ca3af',
          accent: '#38bdf8',
          amber: '#febd69',
          green: '#22c55e',
          greenBg: 'rgba(34, 197, 94, 0.16)',
          red: '#f87171',
          redBg: 'rgba(239, 68, 68, 0.16)',
          factBg: 'rgba(56, 189, 248, 0.12)'
        }
      : {
          bg: '#eaeded',
          card: '#ffffff',
          subcard: '#f8fafc',
          border: '#d5d9d9',
          divider: '#e5e7eb',
          text: '#0f1111',
          heading: '#0f1111',
          muted: '#4b5563',
          accent: '#007185',
          amber: '#c45500',
          green: '#067d62',
          greenBg: 'rgba(6, 125, 98, 0.10)',
          red: '#cc0c39',
          redBg: 'rgba(204, 12, 57, 0.09)',
          factBg: '#f0f9ff'
        };
  }

  function buildQuestionCanvas(q, userAns, isChecked, optionOrders) {
    const colors = getThemeCanvasColors();

    const width = 1040;
    const padX = 44;
    const innerW = width - padX * 2;
    const scale = 2;

    const measureCanvas = document.createElement('canvas');
    const mctx = measureCanvas.getContext('2d');
    const fontBase = '"Helvetica Neue", Helvetica, Arial, sans-serif';

    // Build layout blocks first so height is exact
    const blocks = [];
    let y = 38;

    // Header meta
    let typeLabel = 'Single Select';
    if (q.type === 'multi') typeLabel = `Select ${q.selectCount}`;
    else if (q.type === 'ordering') typeLabel = `Ordering (1 -> ${q.selectCount})`;
    const headerMeta = `AWS AIP-C01 Study Note  •  ${q.id}  •  ${q.domainName}  •  ${typeLabel}`;
    mctx.font = `700 15px ${fontBase}`;
    const metaLines = wrapCanvasLines(mctx, headerMeta, innerW);
    blocks.push({ kind: 'text', lines: metaLines, x: padX, y, lineH: 22, font: `700 15px ${fontBase}`, color: colors.accent });
    y += metaLines.length * 22 + 12;

    // Topic
    mctx.font = `700 22px ${fontBase}`;
    const topicLines = wrapCanvasLines(mctx, q.topic, innerW);
    blocks.push({ kind: 'text', lines: topicLines, x: padX, y, lineH: 30, font: `700 22px ${fontBase}`, color: colors.heading });
    y += topicLines.length * 30 + 14;

    // Stem
    mctx.font = `400 18px ${fontBase}`;
    const stemLines = wrapCanvasLines(mctx, q.stem, innerW);
    blocks.push({ kind: 'text', lines: stemLines, x: padX, y, lineH: 27, font: `400 18px ${fontBase}`, color: colors.text });
    y += stemLines.length * 27 + 22;

    // Options
    const orderedOpts = getOrderedOptions(q, optionOrders);
    orderedOpts.forEach(({ opt, displayLetter }) => {
      const isRight = q.answer.includes(opt.id);
      const isSelected = userAns.includes(opt.id);
      let prefix = `${displayLetter}. `;
      let bg = colors.subcard;
      let stripe = colors.border;
      if (isChecked && q.type !== 'ordering') {
        if (isRight) {
          prefix = `✓ ${displayLetter}. `;
          bg = colors.greenBg;
          stripe = colors.green;
        } else if (isSelected) {
          prefix = `✗ ${displayLetter}. `;
          bg = colors.redBg;
          stripe = colors.red;
        }
      } else if (isSelected) {
        bg = colors.factBg;
        stripe = colors.accent;
      }

      mctx.font = `500 16px ${fontBase}`;
      const optLines = wrapCanvasLines(mctx, `${prefix}${opt.text}`, innerW - 36);
      const boxH = optLines.length * 24 + 22;
      blocks.push({ kind: 'box', x: padX, y, w: innerW, h: boxH, bg, border: colors.border, stripe });
      blocks.push({ kind: 'text', lines: optLines, x: padX + 20, y: y + 12, lineH: 24, font: `500 16px ${fontBase}`, color: colors.text });
      y += boxH + 10;
    });

    // If checked, include Answer + Full Dissection + Study Guide Reference
    if (isChecked) {
      y += 12;
      const correct = isCorrectAnswer(q, userAns);
      const verdictText = `${correct ? '✓ CORRECT' : '✗ INCORRECT'}  |  Official Verified Answer: ${formatAnswerDisplay(q, q.answer, optionOrders)}  |  Your Answer: ${formatAnswerDisplay(q, userAns, optionOrders)}`;
      mctx.font = `700 16px ${fontBase}`;
      const vLines = wrapCanvasLines(mctx, verdictText, innerW - 32);
      const vBoxH = vLines.length * 24 + 22;
      blocks.push({
        kind: 'box',
        x: padX,
        y,
        w: innerW,
        h: vBoxH,
        bg: correct ? colors.greenBg : colors.redBg,
        border: correct ? colors.green : colors.red,
        stripe: correct ? colors.green : colors.red
      });
      blocks.push({ kind: 'text', lines: vLines, x: padX + 18, y: y + 12, lineH: 24, font: `700 16px ${fontBase}`, color: correct ? colors.green : colors.red });
      y += vBoxH + 16;

      // Dissection heading
      blocks.push({ kind: 'text', lines: ['Option-by-Option Dissection'], x: padX, y, lineH: 24, font: `700 17px ${fontBase}`, color: colors.heading });
      y += 30;

      const items = q.type === 'ordering'
        ? q.answer.map((stepId, idx) => {
            const opt = q.options.find((o) => o.id === stepId);
            return { isRight: true, text: `Step ${idx + 1} (${stepId}): ${opt ? opt.text : ''} — ${opt ? opt.explanation : ''}` };
          })
        : orderedOpts.map(({ opt, displayLetter }) => {
            const isRight = q.answer.includes(opt.id);
            return { isRight, text: `${isRight ? '✓' : '✗'} Option ${displayLetter} (${isRight ? 'CORRECT' : 'ELIMINATE'}): ${opt.explanation}` };
          });

      items.forEach((it) => {
        mctx.font = `400 15px ${fontBase}`;
        const dLines = wrapCanvasLines(mctx, it.text, innerW - 32);
        const dBoxH = dLines.length * 22 + 18;
        blocks.push({
          kind: 'box',
          x: padX,
          y,
          w: innerW,
          h: dBoxH,
          bg: it.isRight ? colors.greenBg : colors.subcard,
          border: colors.border,
          stripe: it.isRight ? colors.green : colors.red
        });
        blocks.push({ kind: 'text', lines: dLines, x: padX + 18, y: y + 10, lineH: 22, font: `400 15px ${fontBase}`, color: colors.text });
        y += dBoxH + 8;
      });

      y += 8;
      mctx.font = `600 15px ${fontBase}`;
      const refLines = wrapCanvasLines(mctx, `How the Study Guide Proves This: ${q.guideRef}`, innerW - 32);
      const refH = refLines.length * 22 + 20;
      blocks.push({ kind: 'box', x: padX, y, w: innerW, h: refH, bg: colors.factBg, border: colors.accent, stripe: colors.accent });
      blocks.push({ kind: 'text', lines: refLines, x: padX + 18, y: y + 11, lineH: 22, font: `600 15px ${fontBase}`, color: colors.text });
      y += refH + 16;
    } else {
      y += 8;
      mctx.font = `400 14px ${fontBase}`;
      const tipLines = wrapCanvasLines(mctx, 'Tip: Click "Check Answer & Reveal Dissection" before taking a screenshot to include the verified answer & full breakdown.', innerW);
      blocks.push({ kind: 'text', lines: tipLines, x: padX, y, lineH: 20, font: `400 14px ${fontBase}`, color: colors.muted });
      y += tipLines.length * 20 + 14;
    }

    // Footer
    const dateStamp = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    blocks.push({
      kind: 'text',
      lines: [`Saved ${dateStamp}  •  calcomsci.github.io/AWS-GenAI-Practice-Exam`],
      x: padX,
      y,
      lineH: 20,
      font: `600 13px ${fontBase}`,
      color: colors.muted
    });
    y += 38;

    // Render onto high-DPI canvas
    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = y * scale;
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);

    // Outer background & card container
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, width, y);

    ctx.fillStyle = colors.card;
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 1.5;
    ctx.fillRect(16, 16, width - 32, y - 32);
    ctx.strokeRect(16, 16, width - 32, y - 32);

    ctx.textBaseline = 'top';
    blocks.forEach((b) => {
      if (b.kind === 'box') {
        ctx.fillStyle = b.bg;
        ctx.fillRect(b.x, b.y, b.w, b.h);
        ctx.strokeStyle = b.border;
        ctx.lineWidth = 1;
        ctx.strokeRect(b.x, b.y, b.w, b.h);
        if (b.stripe) {
          ctx.fillStyle = b.stripe;
          ctx.fillRect(b.x, b.y, 5, b.h);
        }
      } else if (b.kind === 'text') {
        ctx.font = b.font;
        ctx.fillStyle = b.color;
        b.lines.forEach((line, idx) => {
          ctx.fillText(line, b.x, b.y + idx * b.lineH);
        });
      }
    });

    return canvas;
  }

  function drawCandidateNameBadge(ctx, candidateName, rightEdgeX, topY, colors, fontBase) {
    const clean = String(candidateName || '').trim().slice(0, 42);
    if (!clean) return;
    ctx.save();
    ctx.textAlign = 'right';
    ctx.font = `700 11px ${fontBase}`;
    ctx.fillStyle = colors.muted;
    ctx.fillText('NAME', rightEdgeX, topY);
    ctx.font = `800 19px ${fontBase}`;
    ctx.fillStyle = colors.heading;
    ctx.fillText(clean, rightEdgeX, topY + 15);
    ctx.restore();
  }

  function loadCandidateName() {
    try {
      return String(localStorage.getItem(STORAGE_KEYS.CANDIDATE_NAME) || '').trim().slice(0, 42);
    } catch (_) {
      return '';
    }
  }

  function saveCandidateName(name) {
    try {
      const clean = String(name || '').trim().slice(0, 42);
      if (clean) localStorage.setItem(STORAGE_KEYS.CANDIDATE_NAME, clean);
      else localStorage.removeItem(STORAGE_KEYS.CANDIDATE_NAME);
    } catch (_) {}
  }

  function buildResultsCanvas(r, candidateName) {
    const colors = getThemeCanvasColors();
    const width = 1040;
    const padX = 44;
    const innerW = width - padX * 2;
    const scale = 2;
    const fontBase = '"Helvetica Neue", Helvetica, Arial, sans-serif';

    const domainStats = {};
    r.items.forEach((item) => {
      const d = item.q.domain;
      if (!domainStats[d]) domainStats[d] = { correct: 0, total: 0 };
      domainStats[d].total += 1;
      if (item.correct) domainStats[d].correct += 1;
    });
    const activeDomains = Object.keys(DOMAIN_META).filter((d) => domainStats[d]);

    const totalH = 38 + 30 + 42 + 120 + 28 + 32 + activeDomains.length * 56 + 56;
    const canvas = document.createElement('canvas');
    canvas.width = width * scale;
    canvas.height = totalH * scale;
    const ctx = canvas.getContext('2d');
    ctx.scale(scale, scale);

    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, width, totalH);
    ctx.fillStyle = colors.card;
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 1.5;
    ctx.fillRect(16, 16, width - 32, totalH - 32);
    ctx.strokeRect(16, 16, width - 32, totalH - 32);
    ctx.textBaseline = 'top';

    let y = 38;
    // Header line
    ctx.font = `700 15px ${fontBase}`;
    ctx.fillStyle = colors.accent;
    ctx.fillText(`AWS Certified Generative AI Developer — Professional (AIP-C01)  •  ${r.mode === 'exam' ? 'Timed Exam Mode' : 'Study & Drill Mode'}`, padX, y);
    y += 30;

    // Verdict badge + headline
    const verdictLabel = r.passed ? 'PASS  (≥ 750)' : 'NEEDS MORE STUDY  (< 750)';
    drawCandidateNameBadge(ctx, candidateName, padX + innerW, y - 4, colors, fontBase);
    ctx.font = `800 16px ${fontBase}`;
    const vW = ctx.measureText(verdictLabel).width + 32;
    ctx.fillStyle = r.passed ? colors.greenBg : colors.redBg;
    ctx.strokeStyle = r.passed ? colors.green : colors.red;
    ctx.lineWidth = 2;
    ctx.fillRect(padX, y, vW, 34);
    ctx.strokeRect(padX, y, vW, 34);
    ctx.fillStyle = r.passed ? colors.green : colors.red;
    ctx.fillText(verdictLabel, padX + 16, y + 8);
    y += 48;

    // 3 Score Stat Boxes
    const gap = 16;
    const cardW = (innerW - gap * 2) / 3;
    const stats = [
      { label: 'AWS SCALED SCORE', val: `${r.scaledScore}`, sub: 'Passing threshold: 750 / 1000', accent: r.passed ? colors.green : colors.red },
      { label: 'RAW ACCURACY', val: `${r.correctCount} / ${r.total}`, sub: `${r.percent}% correct`, accent: colors.heading },
      { label: 'TIME USED', val: formatTime(r.timeUsedSec), sub: `${r.flaggedCount} flagged`, accent: colors.heading }
    ];
    stats.forEach((st, i) => {
      const bx = padX + i * (cardW + gap);
      ctx.fillStyle = colors.subcard;
      ctx.strokeStyle = colors.border;
      ctx.lineWidth = 1;
      ctx.fillRect(bx, y, cardW, 102);
      ctx.strokeRect(bx, y, cardW, 102);

      ctx.font = `700 13px ${fontBase}`;
      ctx.fillStyle = colors.muted;
      ctx.fillText(st.label, bx + 18, y + 14);

      ctx.font = `800 34px ${fontBase}`;
      ctx.fillStyle = st.accent;
      ctx.fillText(st.val, bx + 18, y + 36);

      ctx.font = `500 13px ${fontBase}`;
      ctx.fillStyle = colors.muted;
      ctx.fillText(st.sub, bx + 18, y + 78);
    });
    y += 126;

    // Domain Performance Bars
    ctx.font = `700 18px ${fontBase}`;
    ctx.fillStyle = colors.heading;
    ctx.fillText('Performance by AIP-C01 Domain', padX, y);
    y += 32;

    activeDomains.forEach((d) => {
      const st = domainStats[d];
      const pct = Math.round((st.correct / st.total) * 100);
      const barColor = pct >= 75 ? colors.green : pct >= 60 ? '#ff9900' : colors.red;

      ctx.font = `700 15px ${fontBase}`;
      ctx.fillStyle = colors.text;
      ctx.fillText(DOMAIN_META[d].name, padX, y);

      const scoreStr = `${st.correct} / ${st.total} (${pct}%)`;
      const sW = ctx.measureText(scoreStr).width;
      ctx.fillText(scoreStr, padX + innerW - sW, y);

      const barY = y + 24;
      ctx.fillStyle = colors.divider;
      ctx.fillRect(padX, barY, innerW, 14);
      ctx.fillStyle = barColor;
      ctx.fillRect(padX, barY, Math.max(4, (innerW * pct) / 100), 14);

      y += 56;
    });

    // Footer
    const dateStamp = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    ctx.font = `600 13px ${fontBase}`;
    ctx.fillStyle = colors.muted;
    ctx.fillText(`Completed ${dateStamp}  •  Practice free at calcomsci.github.io/AWS-GenAI-Practice-Exam`, padX, y + 10);

    return canvas;
  }

  function canvasToBlobAsync(canvas) {
    return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
  }

  async function copyImageBlobToClipboard(blob) {
    if (!blob || !navigator.clipboard || !navigator.clipboard.write || typeof ClipboardItem === 'undefined') {
      return false;
    }
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      return true;
    } catch (_) {
      return false;
    }
  }

  function downloadBlobFile(blob, filename) {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function captureCurrentQuestionScreenshot() {
    if (!state.session) return;
    const s = state.session;
    const q = state.bankById[s.questionIds[s.currentIndex]];
    const userAns = s.answers[q.id] || [];
    const isChecked = s.mode === 'study' && !!s.checked[q.id];
    const canvas = buildQuestionCanvas(q, userAns, isChecked, s.optionOrders);
    const blob = await canvasToBlobAsync(canvas);
    if (!blob) return;

    const filename = `AIP-C01-${q.id}${isChecked ? '-with-answer' : ''}.png`;
    downloadBlobFile(blob, filename);

    const btn = $('btn-screenshot-question');
    const lbl = $('screenshot-btn-label');
    btn.classList.add('done');
    lbl.textContent = 'Saved ✓';
    setTimeout(() => {
      btn.classList.remove('done');
      lbl.textContent = 'Screenshot';
    }, 2200);
  }

  function closeShareModal() {
    $('modal-share').classList.add('hidden');
  }

  async function openShareModal({ title, filename, blob, caption, shareKind = 'mastery', rebuildCanvas = null }) {
    if (!blob) return;
    if (state.shareState && state.shareState.previewUrl) {
      URL.revokeObjectURL(state.shareState.previewUrl);
    }
    const previewUrl = URL.createObjectURL(blob);
    state.shareState = { blob, previewUrl, filename, caption, shareKind, rebuildCanvas };

    const nameRow = $('share-candidate-name-row');
    const nameInput = $('share-candidate-name');
    const supportsName = shareKind === 'mastery' || shareKind === 'results';
    if (nameRow) nameRow.classList.toggle('hidden', !supportsName);
    if (nameInput && supportsName) nameInput.value = loadCandidateName();

    $('modal-share-title').textContent = title;
    $('share-preview-img').src = previewUrl;

    const statusEl = $('share-clipboard-status');
    const copied = await copyImageBlobToClipboard(blob);
    if (copied) {
      statusEl.className = 'share-status-banner';
      statusEl.textContent = '✓ Snapshot copied to your clipboard — paste it into your notes, messages, or click Download PNG.';
    } else {
      statusEl.className = 'share-status-banner fallback';
      statusEl.textContent = 'Snapshot ready below! Click "Copy Image" or "Download PNG" to save it for your records.';
    }

    // Native share button (iOS / Android / supported browsers)
    const nativeBtn = $('btn-share-native');
    let canNativeFileShare = false;
    try {
      const testFile = new File([blob], filename, { type: 'image/png' });
      canNativeFileShare = !!(navigator.share && (!navigator.canShare || navigator.canShare({ files: [testFile] })));
    } catch (_) {}
    if (nativeBtn) nativeBtn.classList.toggle('hidden', !canNativeFileShare);

    $('modal-share').classList.remove('hidden');
  }

  async function shareFinalResults() {
    if (!state.lastResults) return;
    const r = state.lastResults;
    const name = loadCandidateName();
    const canvas = buildResultsCanvas(r, name);
    const blob = await canvasToBlobAsync(canvas);
    if (!blob) return;

    const modeName = r.mode === 'exam' ? '75-Question Timed Exam' : `${r.total}-Question Study Drill`;
    const verdict = r.passed ? 'PASSED' : 'Completed';
    const caption = `${verdict} an AWS AIP-C01 ${modeName} with a scaled score of ${r.scaledScore}/1000 (${r.correctCount}/${r.total} • ${r.percent}%).`;

    await openShareModal({
      title: 'Exam Score Report (Read-Only Snapshot)',
      filename: `AIP-C01-Results-${r.scaledScore}.png`,
      blob,
      caption,
      shareKind: 'results',
      rebuildCanvas: (nextName) => buildResultsCanvas(r, nextName)
    });
  }

  function buildMasteryProgressCanvas(candidateName) {
    const isDark = document.body.getAttribute('data-theme') === 'dark';
    const isCream = document.body.getAttribute('data-theme') === 'cream';
    const colors = isDark
      ? {
          bg: '#0d1117', card: '#161b22', subcard: '#1f2631', border: '#30363d',
          text: '#e6edf3', heading: '#ffffff', muted: '#8b949e', accent: '#58a6ff',
          green: '#3fb950', amber: '#ff9900', divider: '#262c36'
        }
      : {
          bg: isCream ? '#f7f1db' : '#f4f6f9', card: isCream ? '#fdf9e7' : '#ffffff',
          subcard: isCream ? '#f5eed4' : '#f7f9fc', border: isCream ? '#d6cba2' : '#d5dde6',
          text: '#16191f', heading: '#0f1419', muted: '#545b64', accent: '#006699',
          green: '#1d8102', amber: '#d97706', divider: isCream ? '#e6ddb8' : '#e5eaf0'
        };

    const total = state.bank.length || 300;
    let mastered = 0;
    let review = 0;
    let unseen = 0;
    let totalAttempts = 0;
    let totalCorrect = 0;
    let latestAnsweredAt = 0;

    const perDomain = {};
    Object.keys(DOMAIN_META).forEach((d) => {
      perDomain[d] = { total: 0, mastered: 0, review: 0, unseen: 0, attempts: 0, correct: 0 };
    });

    state.bank.forEach((q) => {
      const b = perDomain[q.domain];
      const rec = state.mastery[q.id];
      const st = getQuestionMasteryStatus(q.id);
      if (b) b.total += 1;
      if (st === 'mastered') { mastered += 1; if (b) b.mastered += 1; }
      else if (st === 'review') { review += 1; if (b) b.review += 1; }
      else { unseen += 1; if (b) b.unseen += 1; }
      if (rec && rec.attempts) {
        totalAttempts += rec.attempts;
        totalCorrect += rec.correct || 0;
        if (rec.lastSeenAt && rec.lastSeenAt > latestAnsweredAt) latestAnsweredAt = rec.lastSeenAt;
        if (b) { b.attempts += rec.attempts; b.correct += rec.correct || 0; }
      }
    });

    const accPct = totalAttempts > 0 ? Math.round((totalCorrect / totalAttempts) * 100) : 0;

    const W = 1040;
    const padX = 48;
    const innerW = W - padX * 2;
    const H = 640;
    const dpr = 2;

    const canvas = document.createElement('canvas');
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.textBaseline = 'top';
    const fontBase = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = colors.card;
    ctx.fillRect(16, 16, W - 32, H - 32);
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(16, 16, W - 32, H - 32);

    // Top Pearson VUE blue + AWS orange bar
    ctx.fillStyle = '#006699';
    ctx.fillRect(16, 16, W - 32, 6);
    ctx.fillStyle = '#ff9900';
    ctx.fillRect(16, 22, W - 32, 3);

    let y = 42;
    ctx.font = `700 15px ${fontBase}`;
    ctx.fillStyle = colors.accent;
    ctx.fillText('AWS Certified Generative AI Developer — Professional (AIP-C01)  •  Mastery Progress Report', padX, y);
    drawCandidateNameBadge(ctx, candidateName, padX + innerW, y + 18, colors, fontBase);
    y += 28;

    ctx.font = `800 24px ${fontBase}`;
    ctx.fillStyle = colors.heading;
    ctx.fillText(`${total}-Question Bank Blueprint Mastery Snapshot`, padX, y);
    y += 42;

    // 4 Stat Cards
    const gap = 14;
    const cardW = (innerW - gap * 3) / 4;
    const cards = [
      { label: 'MASTERED (2+ STREAK)', val: `${mastered}`, sub: `of ${total} questions`, accent: colors.green },
      { label: 'NEEDS REVIEW', val: `${review}`, sub: '1-streak or missed', accent: colors.amber },
      { label: 'UNSEEN', val: `${unseen}`, sub: 'remaining in bank', accent: colors.heading },
      { label: 'OVERALL ACCURACY', val: totalAttempts > 0 ? `${accPct}%` : '—', sub: totalAttempts > 0 ? `${totalCorrect} / ${totalAttempts} attempts` : 'No attempts yet', accent: colors.accent }
    ];
    cards.forEach((st, i) => {
      const bx = padX + i * (cardW + gap);
      ctx.fillStyle = colors.subcard;
      ctx.strokeStyle = colors.border;
      ctx.lineWidth = 1;
      ctx.fillRect(bx, y, cardW, 96);
      ctx.strokeRect(bx, y, cardW, 96);

      ctx.font = `700 11.5px ${fontBase}`;
      ctx.fillStyle = colors.muted;
      ctx.fillText(st.label, bx + 14, y + 12);

      ctx.font = `800 30px ${fontBase}`;
      ctx.fillStyle = st.accent;
      ctx.fillText(st.val, bx + 14, y + 34);

      ctx.font = `500 12px ${fontBase}`;
      ctx.fillStyle = colors.muted;
      ctx.fillText(st.sub, bx + 14, y + 72);
    });
    y += 120;

    // Per-Domain Mastery Breakdown Bars
    ctx.font = `700 17px ${fontBase}`;
    ctx.fillStyle = colors.heading;
    ctx.fillText('Mastery by Official AWS AIP-C01 Domain', padX, y);
    y += 30;

    Object.keys(DOMAIN_META).forEach((d) => {
      const meta = DOMAIN_META[d];
      const b = perDomain[d];
      const mW = b.total ? (innerW * b.mastered) / b.total : 0;
      const rW = b.total ? (innerW * b.review) / b.total : 0;
      const dAcc = b.attempts > 0 ? `  •  ${Math.round((b.correct / b.attempts) * 100)}% acc` : '';

      ctx.font = `700 14.5px ${fontBase}`;
      ctx.fillStyle = colors.text;
      ctx.fillText(`${meta.name} (${meta.weight}%)`, padX, y);

      const statStr = `${b.mastered} mastered · ${b.review} review · ${b.unseen}/${b.total} unseen${dAcc}`;
      ctx.font = `600 13.5px ${fontBase}`;
      ctx.fillStyle = colors.muted;
      const sW = ctx.measureText(statStr).width;
      ctx.fillText(statStr, padX + innerW - sW, y + 1);

      const barY = y + 23;
      ctx.fillStyle = colors.divider;
      ctx.fillRect(padX, barY, innerW, 13);
      if (mW > 0) {
        ctx.fillStyle = colors.green;
        ctx.fillRect(padX, barY, Math.max(4, mW), 13);
      }
      if (rW > 0) {
        ctx.fillStyle = colors.amber;
        ctx.fillRect(padX + mW, barY, Math.max(4, rW), 13);
      }
      y += 56;
    });

    // Footer (Read-only snapshot — base site URL only, NEVER includes #qr= sync token)
    const lastTxt = latestAnsweredAt ? `Last practiced ${formatActivityTimestamp(latestAnsweredAt)}` : `Snapshot ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
    ctx.font = `600 13px ${fontBase}`;
    ctx.fillStyle = colors.muted;
    ctx.fillText(`${lastTxt}  •  Read-only progress snapshot  •  calcomsci.github.io/AWS-GenAI-Practice-Exam`, padX, y + 16);

    return { canvas, mastered, review, total, totalAttempts, accPct };
  }

  async function shareMasteryProgress() {
    const name = loadCandidateName();
    const info = buildMasteryProgressCanvas(name);
    const blob = await canvasToBlobAsync(info.canvas);
    if (!blob) return;

    const accBit = info.totalAttempts > 0 ? ` (${info.accPct}% accuracy)` : '';
    const caption = `Tracking my AWS Certified Generative AI Developer - Professional (AIP-C01) prep: ${info.mastered}/${info.total} mastered, ${info.review} in review${accBit}! #AWS #GenAI #AIPC01`;

    await openShareModal({
      title: 'Mastery Progress Report (Read-Only Snapshot)',
      filename: `AIP-C01-Mastery-${info.mastered}-of-${info.total}.png`,
      blob,
      caption,
      shareKind: 'mastery',
      rebuildCanvas: (nextName) => buildMasteryProgressCanvas(nextName).canvas
    });
  }

  // ---------- Start Session ----------
  function startSession({ mode, sessionSlot, questions, shuffle, shuffleOptions = true, showHints }) {
    const resolvedSlot = (sessionSlot && STORAGE_KEYS.SESSION_SLOTS[sessionSlot])
      ? sessionSlot
      : (mode === 'exam' ? 'exam' : 'study');
    const ordered = shuffle ? shuffleArray(questions) : questions.slice();
    const optionOrders = {};
    if (shuffleOptions) {
      ordered.forEach((q) => {
        if (q.type !== 'ordering' && Array.isArray(q.options)) {
          optionOrders[q.id] = shuffleArray(q.options.map((o) => o.id));
        }
      });
    }
    state.session = {
      mode,
      sessionSlot: resolvedSlot,
      questionIds: ordered.map((q) => q.id),
      optionOrders,
      currentIndex: 0,
      answers: {},
      struck: {},
      flagged: {},
      checked: {},
      revealed: {},
      hintLevel: {},
      seen: {},
      highlights: {},
      textStrikes: {},
      scratchpad: '',
      timerHidden: false,
      showHints: mode === 'study' ? (showHints !== false) : false,
      remainingSec: mode === 'exam' ? 180 * 60 : 0,
      elapsedSec: 0,
      questionElapsedSec: 0,
      questionTimeSpent: {},
      questionTimerStopped: false,
      startedAt: Date.now(),
      paused: false
    };
    state.navFilter = 'all';
    document.querySelectorAll('.nav-filter-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.filter === 'all');
    });
    saveSession();
    openActiveSession();
  }

  function openActiveSession() {
    const s = state.session;
    if (typeof s.questionElapsedSec !== 'number') s.questionElapsedSec = 0;
    if (typeof s.showHints !== 'boolean') s.showHints = s.mode === 'study';
    if (!s.optionOrders || typeof s.optionOrders !== 'object') s.optionOrders = {};
    if (!s.hintLevel || typeof s.hintLevel !== 'object') s.hintLevel = {};
    if (!s.revealed || typeof s.revealed !== 'object') s.revealed = {};
    if (!s.seen || typeof s.seen !== 'object') s.seen = {};
    if (!s.highlights || typeof s.highlights !== 'object') s.highlights = {};
    if (!s.textStrikes || typeof s.textStrikes !== 'object') s.textStrikes = {};
    if (typeof s.scratchpad !== 'string') s.scratchpad = '';
    if (typeof s.timerHidden !== 'boolean') s.timerHidden = false;
    const spText = $('pv-scratchpad-text');
    if (spText) spText.value = s.scratchpad;
    if (typeof s.questionTimerStopped !== 'boolean') {
      const curId = s.questionIds[s.currentIndex];
      s.questionTimerStopped = s.mode === 'study' && !!s.checked[curId];
    }
    const slot = getSessionSlot(s);
    const badge = $('active-mode-badge');
    badge.textContent = slot === 'review' ? 'Review Drill' : (s.mode === 'exam' ? 'Timed Exam' : 'Study Mode');
    badge.classList.toggle('study', s.mode === 'study' && slot !== 'review');
    badge.classList.toggle('review', slot === 'review');
    $('btn-finish-exam').textContent = s.mode === 'exam' ? 'End Exam' : 'Finish & Score';
    const tLabel = $('timer-label-tag');
    if (tLabel) tLabel.textContent = s.mode === 'exam' ? 'Time Remaining' : 'Total Time';
    showView('view-exam');
    updatePauseUI();
    renderCurrentQuestion();
    renderNavigator();
    startTimer();
  }

  function updatePauseUI() {
    const isPaused = Boolean(state.session && state.session.paused);
    const pauseBtn = $('btn-pause-timer');
    if (pauseBtn) {
      pauseBtn.textContent = isPaused ? 'Resume' : 'Pause';
      pauseBtn.classList.toggle('is-paused', isPaused);
      pauseBtn.setAttribute('aria-pressed', String(isPaused));
      pauseBtn.title = isPaused ? 'Resume timer' : 'Pause timer (question stays visible)';
    }
    const timerBox = $('timer-box');
    const qTimerBox = $('q-timer-box');
    if (timerBox) timerBox.classList.toggle('is-paused', isPaused);
    if (qTimerBox) qTimerBox.classList.toggle('is-paused', isPaused);
    const banner = $('pv-pause-banner');
    if (banner) banner.classList.toggle('hidden', !isPaused);
  }

  // ---------- Timer ----------
  function resetQuestionTimer(stop = false) {
    if (!state.session) return;
    state.session.questionElapsedSec = 0;
    state.session.questionTimerStopped = stop;
    updateTimerDisplay();
  }

  function navigateToQuestion(nextIndex) {
    dismissFatalMistakeStamp();
    const s = state.session;
    s.currentIndex = nextIndex;
    const nextId = s.questionIds[nextIndex];
    const alreadyChecked = s.mode === 'study' && !!s.checked[nextId];
    s.questionTimeSpent = s.questionTimeSpent || {};
    s.questionElapsedSec = s.questionTimeSpent[nextId] || 0;
    s.questionTimerStopped = alreadyChecked;
    updateTimerDisplay();
    saveSession();
    renderCurrentQuestion();
    renderNavigator();
  }

  function startTimer() {
    stopTimer();
    updateTimerDisplay();
    state.timerId = setInterval(() => {
      if (!state.session || state.session.paused) return;
      state.session.elapsedSec += 1;
      if (!state.session.questionTimerStopped) {
        const curId = state.session.questionIds[state.session.currentIndex];
        state.session.questionTimeSpent = state.session.questionTimeSpent || {};
        const nextQSec = (state.session.questionTimeSpent[curId] || state.session.questionElapsedSec || 0) + 1;
        state.session.questionTimeSpent[curId] = nextQSec;
        state.session.questionElapsedSec = nextQSec;
      }
      if (state.session.mode === 'exam') {
        state.session.remainingSec -= 1;
        if (state.session.remainingSec <= 0) {
          state.session.remainingSec = 0;
          updateTimerDisplay();
          finishSession();
          return;
        }
      }
      updateTimerDisplay();
      if (state.session.elapsedSec % 10 === 0) saveSession({ skipCloud: true });
    }, 1000);
  }

  function stopTimer() {
    if (state.timerId) {
      clearInterval(state.timerId);
      state.timerId = null;
    }
  }

  function updateTimerDisplay() {
    if (!state.session) return;
    const s = state.session;
    const box = $('timer-box');
    const mainStr = s.mode === 'exam' ? formatHmsTime(s.remainingSec) : formatHmsTime(s.elapsedSec);
    const visBtn = $('btn-toggle-timer-vis');
    if (s.timerHidden) {
      $('timer-display').textContent = 'Hidden';
      if (visBtn) visBtn.setAttribute('aria-pressed', 'true');
    } else {
      $('timer-display').textContent = mainStr;
      if (visBtn) visBtn.setAttribute('aria-pressed', 'false');
    }
    if (s.mode === 'exam') {
      box.classList.toggle('warning', !s.timerHidden && s.remainingSec <= 15 * 60);
    } else {
      box.classList.remove('warning');
    }

    const revTimer = $('review-timer-display');
    if (revTimer) revTimer.textContent = s.timerHidden ? 'Hidden' : mainStr;

    const qSec = s.questionElapsedSec || 0;
    const qBox = $('q-timer-box');
    const qDisp = $('q-timer-display');
    if (qDisp) qDisp.textContent = formatTime(qSec);
    if (qBox) {
      qBox.classList.toggle('pace-warn', qSec >= 60 && qSec < 120);
      qBox.classList.toggle('pace-danger', qSec >= 120);
    }
    updateEmergencyRevealVisibility();
  }

  function updateEmergencyRevealVisibility() {
    const wrap = $('emergency-reveal-wrap');
    if (!wrap) return;
    const s = state.session;
    if (!s || s.mode !== 'study') {
      wrap.classList.add('hidden');
      return;
    }
    const qId = s.questionIds[s.currentIndex];
    const isChecked = !!s.checked[qId];
    const exhaustedHints = ((s.hintLevel && s.hintLevel[qId]) || 0) >= 3;
    const pastTwoMinutes = (s.questionElapsedSec || 0) >= 120;
    const shouldShow = !isChecked && exhaustedHints && pastTwoMinutes;
    wrap.classList.toggle('hidden', !shouldShow);

    const prog = $('study-hint-progress');
    if (prog && !isChecked && exhaustedHints) {
      prog.textContent = pastTwoMinutes
        ? '3 of 3 hints shown — Emergency Reveal unlocked'
        : '3 of 3 hints shown — Emergency Reveal unlocks at 2:00 if still stuck';
    }
  }

  // ---------- Pearson VUE Text Highlight & Inline Strikethrough ----------
  function setActiveTool(mode) {
    state.activeTool = (mode === 'highlight' || mode === 'strike') ? mode : null;
    const hlBtn = $('btn-pv-highlight');
    const stBtn = $('btn-pv-strike');
    if (hlBtn) {
      const on = state.activeTool === 'highlight';
      hlBtn.classList.toggle('pv-tool-on-hl', on);
      hlBtn.setAttribute('aria-pressed', String(on));
    }
    if (stBtn) {
      const on = state.activeTool === 'strike';
      stBtn.classList.toggle('pv-tool-on-st', on);
      stBtn.setAttribute('aria-pressed', String(on));
    }
    document.body.classList.toggle('pv-mode-highlight', state.activeTool === 'highlight');
    document.body.classList.toggle('pv-mode-strike', state.activeTool === 'strike');

    const statusBar = $('pv-tool-status-bar');
    if (statusBar) {
      if (state.activeTool === 'highlight') {
        statusBar.className = 'pv-tool-status-bar mode-hl';
        statusBar.innerHTML = '<span><strong>Highlight Pen Active:</strong> Click and drag across any words in the question or options to highlight them in yellow. Click a highlight to remove it.</span><span>Click <strong>Highlight</strong> again or press <kbd>Esc</kbd> to stop</span>';
      } else if (state.activeTool === 'strike') {
        statusBar.className = 'pv-tool-status-bar mode-st';
        statusBar.innerHTML = '<span><strong>Strikethrough Active:</strong> Click any answer option to cross it out, or drag across specific words to strike them through.</span><span>Click <strong>Strikethrough</strong> again or press <kbd>Esc</kbd> to stop</span>';
      } else {
        statusBar.className = 'pv-tool-status-bar hidden';
        statusBar.innerHTML = '';
      }
    }
  }

  function applyTextMarksToElement(rootEl, qId) {
    if (!rootEl || !state.session) return;
    const highlights = (state.session.highlights && state.session.highlights[qId]) || [];
    const strikes = (state.session.textStrikes && state.session.textStrikes[qId]) || [];
    if (!highlights.length && !strikes.length) return;

    const applyList = (phrases, tagName, clsName, kind) => {
      phrases.forEach((phrase) => {
        if (!phrase || phrase.length < 2) return;
        const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
        const segments = [];
        let fullText = '';
        let n;
        while ((n = walker.nextNode())) {
          if (n.parentElement && (n.parentElement.classList.contains('pv-highlight') || n.parentElement.classList.contains('pv-text-strike'))) {
            continue;
          }
          const txt = n.nodeValue || '';
          if (!txt) continue;
          const start = fullText.length;
          fullText += txt;
          segments.push({ node: n, start, end: fullText.length });
        }

        // Match phrase even across inline tags like <span class="kw-hint"> or <code>
        const normNeedle = phrase.replace(/\s+/g, ' ').trim().toLowerCase();
        if (normNeedle.length < 2) return;
        const matchStart = fullText.toLowerCase().indexOf(normNeedle);
        if (matchStart === -1) return;
        const matchEnd = matchStart + normNeedle.length;

        // Collect overlapping segments and replace from last to first to preserve DOM stability
        const overlapping = segments.filter((seg) => seg.end > matchStart && seg.start < matchEnd);
        for (let i = overlapping.length - 1; i >= 0; i--) {
          const seg = overlapping[i];
          const val = seg.node.nodeValue || '';
          const localStart = Math.max(0, matchStart - seg.start);
          const localEnd = Math.min(val.length, matchEnd - seg.start);
          if (localEnd <= localStart) continue;

          const before = val.slice(0, localStart);
          const match = val.slice(localStart, localEnd);
          const after = val.slice(localEnd);
          const frag = document.createDocumentFragment();
          if (before) frag.appendChild(document.createTextNode(before));
          const el = document.createElement(tagName);
          el.className = clsName;
          el.dataset.markKind = kind;
          el.dataset.markPhrase = phrase;
          el.title = 'Click to remove mark';
          el.textContent = match;
          el.addEventListener('click', (ev) => {
            ev.stopPropagation();
            removeUserMark(qId, kind, phrase);
          });
          frag.appendChild(el);
          if (after) frag.appendChild(document.createTextNode(after));
          seg.node.parentNode.replaceChild(frag, seg.node);
        }
      });
    };

    applyList(highlights, 'mark', 'pv-highlight', 'highlight');
    applyList(strikes, 'span', 'pv-text-strike', 'strike');
  }

  function applySelectionMark(kind, fromToolbarButton = false) {
    const s = state.session;
    if (!s) return false;
    const sel = window.getSelection();
    let raw = '';
    let insideMarkZone = false;
    if (sel && !sel.isCollapsed) {
      raw = sel.toString().replace(/\s+/g, ' ').trim();
      const anchor = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
      const focus = sel.focusNode && (sel.focusNode.nodeType === 1 ? sel.focusNode : sel.focusNode.parentElement);
      insideMarkZone = !!(anchor && anchor.closest('.pv-mark-zone') && focus && focus.closest('.pv-mark-zone'));
    }

    // If clicked from toolbar with no active selection inside question/options, toggle tool mode ON/OFF
    if (raw.length < 2 || !insideMarkZone) {
      if (fromToolbarButton) {
        setActiveTool(state.activeTool === kind ? null : kind);
      }
      return false;
    }

    const qId = s.questionIds[s.currentIndex];
    const storeKey = kind === 'highlight' ? 'highlights' : 'textStrikes';
    if (!s[storeKey]) s[storeKey] = {};
    const list = (s[storeKey][qId] || []).slice();
    const existingIdx = list.findIndex((p) => p.toLowerCase() === raw.toLowerCase());
    if (existingIdx >= 0) {
      list.splice(existingIdx, 1);
    } else {
      list.push(raw);
    }
    s[storeKey][qId] = list;
    if (sel) sel.removeAllRanges();
    saveSession();
    renderCurrentQuestion();
    return true;
  }

  function removeUserMark(qId, kind, phrase) {
    const s = state.session;
    if (!s) return;
    const storeKey = kind === 'highlight' ? 'highlights' : 'textStrikes';
    if (!s[storeKey] || !s[storeKey][qId]) return;
    s[storeKey][qId] = s[storeKey][qId].filter((p) => p !== phrase);
    saveSession();
    renderCurrentQuestion();
  }

  function clearCurrentQuestionMarks() {
    const s = state.session;
    if (!s) return;
    const qId = s.questionIds[s.currentIndex];
    const hadAny = !!((s.highlights && s.highlights[qId] && s.highlights[qId].length)
      || (s.textStrikes && s.textStrikes[qId] && s.textStrikes[qId].length)
      || (s.struck && s.struck[qId] && s.struck[qId].length));
    if (s.highlights) delete s.highlights[qId];
    if (s.textStrikes) delete s.textStrikes[qId];
    if (s.struck) delete s.struck[qId];
    setActiveTool(null);
    saveSession();
    renderCurrentQuestion();

    const btn = $('btn-pv-clear-marks');
    if (btn) {
      btn.classList.add('done');
      btn.textContent = hadAny ? 'Cleared ✓' : 'No marks yet';
      setTimeout(() => {
        btn.classList.remove('done');
        btn.textContent = 'Clear Marks';
      }, 1500);
    }
  }

  function toggleScratchpad(forceState) {
    const panel = $('pv-scratchpad-panel');
    const btn = $('btn-pv-scratchpad');
    if (!panel) return;
    const willOpen = typeof forceState === 'boolean' ? forceState : panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !willOpen);
    if (btn) btn.setAttribute('aria-pressed', String(willOpen));
    if (willOpen) {
      const ta = $('pv-scratchpad-text');
      if (ta) ta.focus();
    }
  }

  // ---------- Pearson VUE Item Review Screen ----------
  function openItemReview() {
    const s = state.session;
    if (!s) return;
    if (!s.seen) s.seen = {};
    const curId = s.questionIds[s.currentIndex];
    if (curId) s.seen[curId] = true;

    const total = s.questionIds.length;
    let completeCount = 0;
    let incompleteCount = 0;
    let unseenCount = 0;
    let flaggedCount = 0;

    const rowsHtml = s.questionIds.map((id, idx) => {
      const q = state.bankById[id];
      const answered = isAnswered(q, s.answers[id]);
      const seen = !!s.seen[id];
      const flagged = !!s.flagged[id];
      if (flagged) flaggedCount += 1;

      let statusText = 'Unseen';
      let statusClass = 'pv-status-unseen';
      if (answered) {
        statusText = 'Complete';
        statusClass = 'pv-status-complete';
        completeCount += 1;
      } else if (seen) {
        statusText = 'Incomplete';
        statusClass = 'pv-status-incomplete';
        incompleteCount += 1;
      } else {
        unseenCount += 1;
      }

      return `
        <tr class="pv-review-row" data-qindex="${idx}">
          <td><strong>Question ${idx + 1}</strong>${s.mode === 'study' ? ` <span class="muted-note">(${escapeHtml(q.id)} • ${escapeHtml(q.topic)})</span>` : ''}</td>
          <td class="${statusClass}">${statusText}</td>
          <td>${flagged ? '<span class="pv-flag-tag">⚑ Flagged</span>' : '<span class="muted-note">—</span>'}</td>
        </tr>
      `;
    }).join('');

    $('review-screen-mode').textContent = s.mode === 'exam' ? 'Timed Exam' : 'Study Mode';
    $('review-timer-label').textContent = s.mode === 'exam' ? 'Time Remaining' : 'Total Time';
    $('item-review-summary').textContent = `Complete: ${completeCount} / ${total} • Incomplete: ${incompleteCount} • Unseen: ${unseenCount} • Flagged: ${flaggedCount}`;

    const tbody = $('item-review-tbody');
    tbody.innerHTML = rowsHtml;
    tbody.querySelectorAll('.pv-review-row').forEach((row) => {
      row.addEventListener('click', () => {
        const targetIdx = Number(row.dataset.qindex);
        showView('view-exam');
        navigateToQuestion(targetIdx);
      });
    });

    $('btn-review-incomplete').disabled = (incompleteCount + unseenCount) === 0;
    $('btn-review-flagged').disabled = flaggedCount === 0;

    updateTimerDisplay();
    showView('view-item-review');
  }

  // ---------- Render Current Question ----------
  function renderCurrentQuestion() {
    const s = state.session;
    const qId = s.questionIds[s.currentIndex];
    const q = state.bankById[qId];
    const total = s.questionIds.length;
    if (!s.seen) s.seen = {};
    s.seen[qId] = true;

    $('question-counter').textContent = `Question ${s.currentIndex + 1} of ${total}`;
    const answeredCount = s.questionIds.filter((id) => isAnswered(state.bankById[id], s.answers[id])).length;
    $('answered-counter').textContent = `${answeredCount} / ${total} complete`;
    $('progress-fill').style.width = `${(answeredCount / total) * 100}%`;

    // Authentic Pearson VUE: hide Q-ID, Domain, Topic, and Study tools during Timed Exam Mode
    const studyMetaEl = $('question-study-meta');
    const topicEl = $('q-topic');
    if (studyMetaEl) studyMetaEl.classList.toggle('hidden', s.mode !== 'study');
    if (topicEl) topicEl.classList.toggle('hidden', s.mode !== 'study');
    $('q-id-pill').textContent = q.id;
    $('q-domain-pill').textContent = q.domainName;
    topicEl.textContent = q.topic;

    const hintBtn = $('btn-toggle-hints');
    const copyBtn = $('btn-copy-question');
    const shotBtn = $('btn-screenshot-question');
    const showHintsNow = s.mode === 'study' && !!s.showHints;
    if (s.mode === 'study') {
      hintBtn.classList.remove('hidden');
      hintBtn.classList.toggle('active', showHintsNow);
      hintBtn.setAttribute('aria-pressed', String(showHintsNow));
      $('hint-toggle-label').textContent = showHintsNow ? 'Keyword Hints: ON' : 'Keyword Hints: OFF';
      copyBtn.classList.remove('hidden');
      shotBtn.classList.remove('hidden');
    } else {
      hintBtn.classList.add('hidden');
      copyBtn.classList.add('hidden');
      shotBtn.classList.add('hidden');
    }

    if (showHintsNow && Array.isArray(q.keywords) && q.keywords.length) {
      $('q-stem').innerHTML = renderHighlightedStem(q.stem, q.keywords);
    } else {
      $('q-stem').innerHTML = formatInlineCode(q.stem);
    }
    applyTextMarksToElement($('q-stem'), q.id);

    let typeText = 'Single Select';
    let instrText = 'Select ONE answer.';
    if (q.type === 'multi') {
      const numWord = q.selectCount === 2 ? 'TWO' : q.selectCount === 3 ? 'THREE' : String(q.selectCount);
      typeText = `Select ${numWord}`;
      const chosen = (s.answers[q.id] || []).length;
      instrText = `Select ${numWord} answers (${chosen} of ${q.selectCount} selected).`;
    } else if (q.type === 'ordering') {
      typeText = `Ordering (1 → ${q.selectCount})`;
      instrText = `Assign each step from 1 to ${q.selectCount}. Use each step once.`;
    }
    $('q-type-pill').textContent = typeText;
    $('q-instruction').textContent = instrText;

    // Flag state (Pearson VUE upper-right Flag for Review)
    const isFlagged = !!s.flagged[q.id];
    const flagBtn = $('btn-flag');
    flagBtn.classList.toggle('flagged', isFlagged);
    flagBtn.setAttribute('aria-pressed', String(isFlagged));
    $('flag-label').textContent = isFlagged ? 'Flagged for Review' : 'Flag for Review';

    // Options
    const container = $('options-container');
    const userAns = s.answers[q.id] || [];
    const struckSet = new Set(s.struck[q.id] || []);
    const isChecked = s.mode === 'study' && !!s.checked[q.id];

    if (q.type === 'ordering') {
      renderOrderingOptions(container, q, userAns, isChecked);
    } else {
      renderChoiceOptions(container, q, userAns, struckSet, isChecked);
    }
    applyTextMarksToElement(container, q.id);

    // Study mode progressive hint ladder, check bar & inline dissection
    renderStudyHints(q, isChecked);
    const studyBar = $('study-action-bar');
    const dissectionEl = $('inline-dissection');
    if (s.mode === 'study') {
      studyBar.classList.remove('hidden');
      const checkBtn = $('btn-check-answer');
      checkBtn.disabled = isChecked || !isAnswered(q, userAns);
      checkBtn.textContent = isChecked
        ? (s.revealed && s.revealed[q.id] ? 'Answer Revealed' : 'Checked ✓')
        : 'Check Answer';
      $('study-check-hint').textContent = !isChecked && !isAnswered(q, userAns)
        ? (q.type === 'multi' ? `Select ${q.selectCount} options to check.` : q.type === 'ordering' ? `Order all ${q.selectCount} steps to check.` : 'Select an option to check.')
        : '';

      if (isChecked) {
        dissectionEl.innerHTML = buildDissectionHtml(q, userAns, !!(s.revealed && s.revealed[q.id]), s.optionOrders);
        dissectionEl.classList.remove('hidden');
      } else {
        dissectionEl.classList.add('hidden');
        dissectionEl.innerHTML = '';
      }
    } else {
      studyBar.classList.add('hidden');
      dissectionEl.classList.add('hidden');
      dissectionEl.innerHTML = '';
    }

    // Bottom Pearson VUE navigation buttons
    $('btn-prev').disabled = s.currentIndex === 0;
    const isLast = s.currentIndex === total - 1;
    $('btn-next').textContent = isLast ? 'Item Review →' : 'Next →';
  }

  function formatHintBody(text) {
    const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
    const out = [];
    const bullets = [];
    const flushBullets = () => {
      if (!bullets.length) return;
      out.push(`<ul class="study-hint-bullets">${bullets.map((b) => `<li>${b}</li>`).join('')}</ul>`);
      bullets.length = 0;
    };
    for (const line of lines) {
      if (line.startsWith('- ')) {
        const body = line.slice(2).trim();
        const colonIdx = body.indexOf(': ');
        if (colonIdx > 0 && colonIdx <= 34 && !body.slice(0, colonIdx).includes('?')) {
          const head = body.slice(0, colonIdx + 1);
          const tail = body.slice(colonIdx + 2);
          bullets.push(`<strong>${formatInlineCode(head)}</strong> ${formatInlineCode(tail)}`);
        } else {
          bullets.push(formatInlineCode(body));
        }
      } else {
        flushBullets();
        out.push(`<p class="study-hint-lead">${formatInlineCode(line)}</p>`);
      }
    }
    flushBullets();
    return out.join('');
  }

  function renderHintMatrixHtml(q, isChecked) {
    const hm = q && q.hintMatrix;
    if (!hm || !Array.isArray(hm.columns) || !hm.columns.length || !hm.rows) return '';

    const s = state.session;
    const orderedOpts = getOrderedOptions(q, s && s.optionOrders);
    const firstColLabel = q.type === 'ordering' ? 'Step' : 'Option';

    const theadCells = [
      `<th>${firstColLabel}</th>`,
      ...hm.columns.map((col) => `<th>${formatInlineCode(col)}</th>`)
    ].join('');

    const tbodyRows = orderedOpts.map(({ opt, displayLetter }) => {
      const cells = Array.isArray(hm.rows[opt.id]) ? hm.rows[opt.id] : [];
      const tones = (hm.tones && Array.isArray(hm.tones[opt.id])) ? hm.tones[opt.id] : [];
      const isWinner = isChecked && q.type !== 'ordering' && Array.isArray(q.answer) && q.answer.includes(opt.id);
      const stepPos = (isChecked && q.type === 'ordering' && Array.isArray(q.answer))
        ? q.answer.indexOf(opt.id) + 1
        : 0;

      let leadCell = `<strong>${escapeHtml(displayLetter)}</strong>`;
      if (isWinner) {
        leadCell = `<strong>${escapeHtml(displayLetter)} ✅</strong>`;
      } else if (stepPos > 0) {
        leadCell = `<strong>${escapeHtml(displayLetter)}</strong> <span class="hint-step-pos">Step ${stepPos}</span>`;
      }

      const dataCells = hm.columns.map((_, idx) => {
        const val = cells[idx] !== undefined ? cells[idx] : '—';
        let cls = '';
        if (isChecked) {
          if (tones[idx] === 'p') cls = ' class="hint-cell-pass"';
          else if (tones[idx] === 'f') cls = ' class="hint-cell-fail"';
        }
        return `<td${cls}>${formatInlineCode(val)}</td>`;
      }).join('');

      const rowCls = isWinner ? ' class="hint-row-winner"' : '';
      return `<tr${rowCls}><td class="hint-col-opt">${leadCell}</td>${dataCells}</tr>`;
    }).join('');

    const subNote = isChecked
      ? 'Verified side-by-side alignment against the criteria in Hint 1 and Hint 2:'
      : 'Side-by-side comparison of each option against Hint 1 &amp; Hint 2 (option letters match your current display order):';

    return `
      <div class="hint-matrix-section">
        <p class="hint-matrix-caption">${subNote}</p>
        <div class="hint-matrix-wrap">
          <table class="hint-matrix-table">
            <thead><tr>${theadCells}</tr></thead>
            <tbody>${tbodyRows}</tbody>
          </table>
        </div>
      </div>
    `;
  }

  function renderStudyHints(q, isChecked) {
    const s = state.session;
    const panel = $('study-hint-panel');
    const listEl = $('study-hint-list');
    const btn = $('btn-next-hint');
    const prog = $('study-hint-progress');

    if (s.mode !== 'study') {
      panel.classList.add('hidden');
      listEl.classList.add('hidden');
      listEl.innerHTML = '';
      updateEmergencyRevealVisibility();
      return;
    }

    panel.classList.remove('hidden');
    const level = (s.hintLevel && s.hintLevel[q.id]) || 0;

    if (level === 0) {
      btn.disabled = false;
      btn.textContent = 'Hint (1/3)';
      prog.textContent = '3-step hints';
      listEl.classList.add('hidden');
      listEl.innerHTML = '';
      updateEmergencyRevealVisibility();
      return;
    }

    const cards = [];
    // Hint 1: Constraint & Framing (Socratic)
    const hint1Text = q.hint1 || q.hint || 'Identify the binding constraints in the stem (operational overhead, cost, latency, or compliance) before comparing the choices.';
    cards.push(`
      <div class="study-hint-card">
        <span class="study-hint-label">Hint 1 • Constraint &amp; Framing</span>
        <div class="study-hint-body">${formatHintBody(hint1Text)}</div>
      </div>
    `);

    // Hint 2: Architectural Lens (Thought-provoking trade-off — never auto-eliminates an option)
    if (level >= 2) {
      const hint2Text = q.hint2 || 'Compare the options by architectural layer and operational overhead: which choices force custom code, servers, or wrong-layer workarounds versus a managed AWS capability?';
      cards.push(`
        <div class="study-hint-card hint-lens">
          <span class="study-hint-label">Hint 2 • Architectural Lens</span>
          <div class="study-hint-body">${formatHintBody(hint2Text)}</div>
        </div>
      `);
    }

    // Hint 3: Side-by-Side Alignment Matrix With Hint 1 & Hint 2 + Study Guide Concept Lookup
    if (level >= 3) {
      const searchTerm = (q.studySearchTerm && q.studySearchTerm.trim()) ? q.studySearchTerm.trim() : q.topic;
      const guideUrl = `${STUDY_GUIDE_URL}?q=${encodeURIComponent(searchTerm)}`;
      const matrixHtml = renderHintMatrixHtml(q, isChecked);
      cards.push(`
        <div class="study-hint-card hint-guide">
          <span class="study-hint-label">Hint 3 • Side-by-Side Alignment With Hint 1 &amp; Hint 2</span>
          <div class="study-hint-body">
            ${matrixHtml}
            <p class="study-hint-lead hint-guide-lookup">Study Guide Reference: search for <code>${escapeHtml(searchTerm)}</code> to review the full architectural decision rules — <a href="${guideUrl}" target="_blank" rel="noopener noreferrer">Open "${escapeHtml(searchTerm)}" in Study Guide ↗</a></p>
          </div>
        </div>
      `);
    }

    listEl.innerHTML = cards.join('');
    listEl.classList.remove('hidden');

    if (level === 1) {
      btn.disabled = false;
      btn.textContent = 'Next Hint (2/3: Architectural Lens)';
      prog.textContent = '1 of 3 hints shown';
    } else if (level === 2) {
      btn.disabled = false;
      btn.textContent = 'Final Hint (3/3: Hint Alignment Matrix & Guide)';
      prog.textContent = '2 of 3 hints shown';
    } else {
      btn.disabled = true;
      btn.textContent = 'All 3 Hints Revealed';
      if (isChecked) {
        prog.textContent = '3 of 3 hints shown';
      } else {
        prog.textContent = (s.questionElapsedSec || 0) >= 120
          ? '3 of 3 hints shown — Emergency Reveal unlocked'
          : '3 of 3 hints shown — Emergency Reveal unlocks at 2:00 if still stuck';
      }
    }
    updateEmergencyRevealVisibility();
  }

  function dismissFatalMistakeStamp() {
    const overlay = $('fatal-stamp-overlay');
    const card = $('question-card');
    if (overlay) {
      overlay.classList.add('hidden');
      overlay.classList.remove('is-stamping');
    }
    if (card) card.classList.remove('stamp-impact');
  }

  function triggerFatalMistakeStamp() {
    const overlay = $('fatal-stamp-overlay');
    const card = $('question-card');
    if (!overlay) return;

    overlay.classList.remove('hidden', 'is-stamping');
    if (card) card.classList.remove('stamp-impact');
    void overlay.offsetWidth; // force reflow so repeated wrong answers slam cleanly

    overlay.classList.add('is-stamping');
    if (card) card.classList.add('stamp-impact');
  }

  function triggerEmergencyReveal() {
    const s = state.session;
    if (!s || s.mode !== 'study') return;
    const q = state.bankById[s.questionIds[s.currentIndex]];
    if (!q || s.checked[q.id]) return;
    if (((s.hintLevel && s.hintLevel[q.id]) || 0) < 3) return;
    if ((s.questionElapsedSec || 0) < 120) return;

    s.checked[q.id] = true;
    s.revealed[q.id] = true;
    const qDur = (s.questionTimeSpent && s.questionTimeSpent[q.id]) || s.questionElapsedSec || 0;
    recordQuestionMastery(q.id, false, s.mode, qDur);
    resetQuestionTimer(true);
    saveSession();
    renderCurrentQuestion();
    renderNavigator();
    triggerFatalMistakeStamp();
  }

  function revealNextHint() {
    const s = state.session;
    if (!s || s.mode !== 'study') return;
    const q = state.bankById[s.questionIds[s.currentIndex]];
    if (!q) return;

    const currentLevel = (s.hintLevel[q.id] || 0);
    if (currentLevel >= 3) return;
    s.hintLevel[q.id] = currentLevel + 1;

    saveSession();
    renderCurrentQuestion();
  }

  function renderChoiceOptions(container, q, userAns, struckSet, isChecked) {
    container.innerHTML = '';
    const orderedOpts = getOrderedOptions(q, state.session && state.session.optionOrders);
    orderedOpts.forEach(({ opt, displayLetter }) => {
      const row = document.createElement('div');
      row.className = 'option-row';

      const selected = userAns.includes(opt.id);
      const isRight = q.answer.includes(opt.id);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `option-btn ${q.type === 'multi' ? 'multi' : ''}`;
      if (selected && !isChecked) btn.classList.add('selected');
      if (struckSet.has(opt.id) && !isChecked) btn.classList.add('struck');
      if (isChecked) {
        btn.disabled = true;
        if (isRight) btn.classList.add('correct');
        else if (selected && !isRight) btn.classList.add('incorrect');
      }

      btn.innerHTML = `
        <span class="pv-control-indicator ${q.type === 'multi' ? 'checkbox' : 'radio'}" aria-hidden="true"></span>
        <span class="option-letter">${escapeHtml(displayLetter)}.</span>
        <span class="option-text">${formatInlineCode(opt.text)}</span>
      `;
      btn.addEventListener('click', () => {
        const sel = window.getSelection();
        if (sel && sel.toString().trim().length > 0) return;
        if (state.activeTool === 'strike' && !isChecked) {
          toggleStrike(q.id, opt.id);
          return;
        }
        if (state.activeTool === 'highlight') return;
        handleChoiceSelect(q, opt.id);
      });
      if (!isChecked) {
        btn.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          toggleStrike(q.id, opt.id);
        });
      }

      row.appendChild(btn);

      if (!isChecked) {
        const strikeBtn = document.createElement('button');
        strikeBtn.type = 'button';
        strikeBtn.className = `strike-btn ${struckSet.has(opt.id) ? 'active' : ''}`;
        strikeBtn.title = struckSet.has(opt.id) ? 'Restore option' : 'Cross out distractor';
        strikeBtn.setAttribute('aria-label', `Cross out Option ${opt.id}`);
        strikeBtn.textContent = '✕';
        strikeBtn.addEventListener('click', () => toggleStrike(q.id, opt.id));
        row.appendChild(strikeBtn);
      }

      container.appendChild(row);
    });
  }

  function renderOrderingOptions(container, q, userAns, isChecked) {
    const current = Array.from({ length: q.selectCount }, (_, i) => userAns[i] || '');
    const poolHtml = `
      <div class="ordering-pool">
        <div class="ordering-pool-title">Available Workflow Steps (scrambled)</div>
        <ul>
          ${q.options.map((o) => `<li><strong>${escapeHtml(o.id)}.</strong> ${escapeHtml(o.text)}</li>`).join('')}
        </ul>
      </div>
    `;

    const slotsWrap = document.createElement('div');
    slotsWrap.className = 'ordering-slots';

    current.forEach((chosenId, slotIdx) => {
      const row = document.createElement('div');
      row.className = 'ordering-slot-row';

      const lbl = document.createElement('div');
      lbl.className = 'ordering-step-label';
      lbl.textContent = `Step ${slotIdx + 1}`;

      const sel = document.createElement('select');
      sel.className = 'ordering-select';
      sel.disabled = isChecked;
      if (isChecked) {
        sel.classList.add(chosenId === q.answer[slotIdx] ? 'correct' : 'incorrect');
      }

      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = `— Choose Step ${slotIdx + 1} —`;
      sel.appendChild(placeholder);

      q.options.forEach((o) => {
        const optEl = document.createElement('option');
        optEl.value = o.id;
        const usedElsewhere = current.some((v, idx) => idx !== slotIdx && v === o.id);
        optEl.textContent = `${o.id}. ${o.text}${usedElsewhere ? ' (already selected)' : ''}`;
        if (o.id === chosenId) optEl.selected = true;
        sel.appendChild(optEl);
      });

      sel.addEventListener('change', () => {
        const val = sel.value;
        const nextArr = current.slice();
        // If user picks a step already placed in another slot, clear the old slot automatically
        if (val) {
          for (let i = 0; i < nextArr.length; i++) {
            if (i !== slotIdx && nextArr[i] === val) nextArr[i] = '';
          }
        }
        nextArr[slotIdx] = val;
        state.session.answers[q.id] = nextArr;
        saveSession();
        renderCurrentQuestion();
        renderNavigator();
      });

      row.appendChild(lbl);
      row.appendChild(sel);
      slotsWrap.appendChild(row);
    });

    container.innerHTML = poolHtml;
    container.appendChild(slotsWrap);
  }

  function handleChoiceSelect(q, optId) {
    const s = state.session;
    if (s.mode === 'study' && s.checked[q.id]) return;

    const current = (s.answers[q.id] || []).slice();
    if (q.type === 'single') {
      s.answers[q.id] = [optId];
    } else {
      const idx = current.indexOf(optId);
      if (idx >= 0) {
        current.splice(idx, 1);
      } else if (current.length < q.selectCount) {
        current.push(optId);
      } else {
        // Replace oldest choice or gently prompt
        $('q-instruction').textContent = `You already selected ${q.selectCount} options—uncheck one first to change.`;
        return;
      }
      s.answers[q.id] = current;
    }

    // Un-strike if selected
    if (s.struck[q.id]) {
      s.struck[q.id] = s.struck[q.id].filter((id) => id !== optId);
    }

    saveSession();
    renderCurrentQuestion();
    renderNavigator();
  }

  function toggleStrike(qId, optId) {
    const s = state.session;
    const list = (s.struck[qId] || []).slice();
    const idx = list.indexOf(optId);
    if (idx >= 0) list.splice(idx, 1);
    else list.push(optId);
    s.struck[qId] = list;
    saveSession();
    renderCurrentQuestion();
  }

  function buildDissectionHtml(q, userAns, wasEmergencyReveal = false, optionOrders = null) {
    const correct = !wasEmergencyReveal && isCorrectAnswer(q, userAns);
    let verdictHtml;
    if (wasEmergencyReveal) {
      verdictHtml = `<span class="verdict-badge-sm incorrect">Emergency Answer Revealed — Official Answer: ${escapeHtml(formatAnswerDisplay(q, q.answer, optionOrders))}</span>`;
    } else if (correct) {
      verdictHtml = `<span class="verdict-badge-sm correct">✅ Correct!</span>`;
    } else {
      verdictHtml = `<span class="verdict-badge-sm incorrect">❌ Incorrect — Official Answer: ${escapeHtml(formatAnswerDisplay(q, q.answer, optionOrders))}</span>`;
    }

    let itemsHtml = '';
    if (q.type === 'ordering') {
      itemsHtml = q.answer.map((stepId, idx) => {
        const opt = q.options.find((o) => o.id === stepId);
        return `
          <li class="dissection-item correct">
            <strong>✅ Step ${idx + 1} (${escapeHtml(stepId)}): ${formatInlineCode(opt ? opt.text : '')}</strong><br />
            ${formatInlineCode(opt ? opt.explanation : '')}
          </li>
        `;
      }).join('');
    } else {
      const orderedOpts = getOrderedOptions(q, optionOrders);
      itemsHtml = orderedOpts.map(({ opt, displayLetter }) => {
        const isRight = q.answer.includes(opt.id);
        const tag = isRight ? `✅ Option ${displayLetter} (CORRECT)` : `❌ Option ${displayLetter} (ELIMINATE)`;
        return `
          <li class="dissection-item ${isRight ? 'correct' : 'eliminate'}">
            <strong>${escapeHtml(tag)}:</strong> ${formatInlineCode(opt.explanation)}
          </li>
        `;
      }).join('');
    }

    return `
      <div class="dissection-verdict">
        ${verdictHtml}
        <span class="muted-note">Your answer: <strong>${escapeHtml(formatAnswerDisplay(q, userAns, optionOrders))}</strong></span>
      </div>
      <ul class="dissection-list">${itemsHtml}</ul>
      <div class="guide-ref-box">
        <strong>How the Study Guide Proves This:</strong> ${escapeHtml(q.guideRef)} —
        <a href="${STUDY_GUIDE_URL}" target="_blank" rel="noopener noreferrer">Open Master Study Guide ↗</a>
      </div>
    `;
  }

  // ---------- Navigator ----------
  function renderNavigator() {
    const s = state.session;
    const grid = $('nav-grid');
    grid.innerHTML = '';

    s.questionIds.forEach((id, idx) => {
      const q = state.bankById[id];
      const answered = isAnswered(q, s.answers[id]);
      const flagged = !!s.flagged[id];

      if (state.navFilter === 'unanswered' && answered) return;
      if (state.navFilter === 'flagged' && !flagged) return;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'nav-cell';
      btn.textContent = idx + 1;

      if (s.mode === 'study' && s.checked[id]) {
        const solved = !(s.revealed && s.revealed[id]) && isCorrectAnswer(q, s.answers[id]);
        btn.classList.add(solved ? 'correct' : 'incorrect');
      } else if (answered) {
        btn.classList.add('answered');
      }
      if (flagged) btn.classList.add('flagged');
      if (idx === s.currentIndex) btn.classList.add('current');

      btn.addEventListener('click', () => {
        navigateToQuestion(idx);
      });

      grid.appendChild(btn);
    });

    if (!grid.children.length) {
      grid.innerHTML = `<div class="muted-note" style="grid-column:1/-1;text-align:center;padding:0.75rem 0;">No ${state.navFilter} questions.</div>`;
    } else {
      const activeCell = grid.querySelector('.nav-cell.current');
      if (activeCell) {
        const cellTop = activeCell.offsetTop;
        const cellBottom = cellTop + activeCell.offsetHeight;
        if (cellTop < grid.scrollTop) {
          grid.scrollTop = Math.max(0, cellTop - 4);
        } else if (cellBottom > grid.scrollTop + grid.clientHeight) {
          grid.scrollTop = cellBottom - grid.clientHeight + 4;
        }
      }
    }
  }

  // ---------- Submit & Results ----------
  function openSubmitModal() {
    const s = state.session;
    const total = s.questionIds.length;
    const answered = s.questionIds.filter((id) => isAnswered(state.bankById[id], s.answers[id])).length;
    const unanswered = total - answered;
    const flagged = s.questionIds.filter((id) => !!s.flagged[id]).length;

    $('modal-submit-summary').innerHTML = `
      <p><strong>Answered:</strong> ${answered} / ${total}</p>
      <p><strong>Unanswered:</strong> ${unanswered}${unanswered > 0 ? ' (counted as incorrect)' : ''}</p>
      <p><strong>Flagged for review:</strong> ${flagged}</p>
    `;
    $('modal-submit').classList.remove('hidden');
  }

  function finishSession() {
    stopTimer();
    dismissFatalMistakeStamp();
    $('modal-submit').classList.add('hidden');
    const pauseBanner = $('pv-pause-banner');
    if (pauseBanner) pauseBanner.classList.add('hidden');

    const s = state.session;
    const items = s.questionIds.map((id, idx) => {
      const q = state.bankById[id];
      const userAns = s.answers[id] || [];
      const correct = !(s.revealed && s.revealed[id]) && isCorrectAnswer(q, userAns);
      if (!(s.mode === 'study' && s.checked[id]) && userAns.length > 0) {
        const qDur = (s.questionTimeSpent && s.questionTimeSpent[id]) || 0;
        recordQuestionMastery(id, correct, s.mode, qDur);
      }
      return { index: idx + 1, q, userAns, correct, flagged: !!s.flagged[id] };
    });

    const total = items.length;
    const correctCount = items.filter((i) => i.correct).length;
    const scaledScore = computeScaledScore(correctCount, total);
    const passed = scaledScore >= 750;
    const percent = total ? ((correctCount / total) * 100).toFixed(1) : '0.0';
    const timeUsedSec = s.elapsedSec;

    state.lastResults = {
      mode: s.mode,
      items,
      optionOrders: s.optionOrders || {},
      total,
      correctCount,
      scaledScore,
      passed,
      percent,
      timeUsedSec,
      flaggedCount: items.filter((i) => i.flagged).length
    };

    pushHistory({
      finishedAt: Date.now(),
      mode: s.mode,
      total,
      correct: correctCount,
      percent,
      scaledScore,
      passed,
      timeUsedSec
    });

    clearSavedSession(getSessionSlot(s));
    state.session = null;
    if (window.AipCloudSync) {
      const remaining = loadSavedSession();
      window.AipCloudSync.notifyLocalChange({ sessionCleared: !remaining, immediate: true });
    }
    renderResults();
  }

  function renderResults() {
    const r = state.lastResults;
    const verdict = $('res-verdict-pill');
    verdict.textContent = r.passed ? 'PASS (≥ 750)' : 'NEEDS MORE STUDY (< 750)';
    verdict.className = `verdict-pill ${r.passed ? 'pass' : 'fail'}`;

    $('res-mode-label').textContent = r.mode === 'exam' ? 'Timed Exam Mode' : 'Study Mode';
    $('res-scaled').textContent = `${r.scaledScore}`;
    $('res-raw').textContent = `${r.correctCount} / ${r.total}`;
    $('res-percent').textContent = `${r.percent}% correct`;
    $('res-time').textContent = formatTime(r.timeUsedSec);
    $('res-flagged-count').textContent = `${r.flaggedCount} flagged`;

    const missedCount = r.total - r.correctCount;
    $('btn-retry-missed').disabled = missedCount === 0;
    $('btn-retry-missed').textContent = `Retry Missed (${missedCount})`;
    $('btn-retry-flagged').disabled = r.flaggedCount === 0;
    $('btn-retry-flagged').textContent = `Retry Flagged (${r.flaggedCount})`;

    // Domain bars
    const domainStats = {};
    r.items.forEach((item) => {
      const d = item.q.domain;
      if (!domainStats[d]) domainStats[d] = { correct: 0, total: 0 };
      domainStats[d].total += 1;
      if (item.correct) domainStats[d].correct += 1;
    });

    $('domain-bars').innerHTML = Object.keys(DOMAIN_META)
      .filter((d) => domainStats[d])
      .map((d) => {
        const st = domainStats[d];
        const pct = Math.round((st.correct / st.total) * 100);
        const cls = pct >= 75 ? 'high' : pct >= 60 ? 'mid' : 'low';
        return `
          <div class="domain-bar-row">
            <div class="domain-bar-head">
              <span>${escapeHtml(DOMAIN_META[d].name)}</span>
              <span>${st.correct} / ${st.total} (${pct}%)</span>
            </div>
            <div class="domain-bar-track">
              <div class="domain-bar-fill ${cls}" style="width: ${pct}%"></div>
            </div>
          </div>
        `;
      }).join('');

    state.reviewFilter = 'all';
    state.reviewDomain = 'all';
    $('review-domain-filter').value = 'all';
    document.querySelectorAll('#review-tabs .tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.rfilter === 'all');
    });
    renderReviewList();
    showView('view-results');
  }

  function renderReviewList() {
    const r = state.lastResults;
    const filtered = r.items.filter((item) => {
      if (state.reviewFilter === 'incorrect' && item.correct) return false;
      if (state.reviewFilter === 'correct' && !item.correct) return false;
      if (state.reviewFilter === 'flagged' && !item.flagged) return false;
      if (state.reviewDomain !== 'all' && String(item.q.domain) !== state.reviewDomain) return false;
      return true;
    });

    const list = $('review-list');
    if (!filtered.length) {
      list.innerHTML = '<p class="muted-note">No questions match this filter.</p>';
      return;
    }

    list.innerHTML = filtered.map((item) => `
      <article class="review-card ${item.correct ? 'is-correct' : 'is-incorrect'}">
        <div class="review-card-top">
          <div class="meta-tags">
            <span class="q-id-pill">#${item.index} (${escapeHtml(item.q.id)})</span>
            <span class="domain-pill">${escapeHtml(item.q.domainName)}</span>
            ${item.flagged ? '<span class="type-pill">⚑ Flagged</span>' : ''}
          </div>
          <span class="${item.correct ? 'pill-pass' : 'pill-fail'}">${item.correct ? 'CORRECT' : 'INCORRECT'}</span>
        </div>
        <div class="q-topic">${escapeHtml(item.q.topic)}</div>
        <div class="review-stem">${escapeHtml(item.q.stem)}</div>
        ${buildDissectionHtml(item.q, item.userAns, false, r.optionOrders)}
      </article>
    `).join('');
  }

  // ---------- Event Wiring ----------
  function bindEvents() {
    $('btn-home-logo').addEventListener('click', () => {
      if (state.session) {
        saveSession();
      }
      renderHome();
    });

    $('study-pack').addEventListener('change', () => {
      updatePackControlsUI();
      updateStudyMatchCount();
    });
    $('study-priority').addEventListener('change', updateStudyMatchCount);
    $('study-domain').addEventListener('change', updateStudyMatchCount);
    $('study-type').addEventListener('change', updateStudyMatchCount);
    $('study-count').addEventListener('change', updateStudyMatchCount);

    // Home Pearson VUE portal tabs & collapsible filter drawers
    document.querySelectorAll('.pv-home-tab').forEach((btn) => {
      btn.addEventListener('click', () => setActiveHomeTab(btn.dataset.homeTab));
    });

    const openMasteryTabBtn = $('btn-open-mastery-tab');
    if (openMasteryTabBtn) {
      openMasteryTabBtn.addEventListener('click', () => setActiveHomeTab('mastery'));
    }

    // Review Queue filter pills, Drill Filtered, and per-row actions
    document.querySelectorAll('.rq-filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.queueFilter = btn.dataset.rqFilter || 'all';
        renderReviewQueue();
      });
    });

    const drillQueueBtn = $('btn-drill-review-queue');
    if (drillQueueBtn) {
      drillQueueBtn.addEventListener('click', () => {
        const allItems = getReviewQueueEntries();
        const filtered = allItems.filter((it) => {
          if (state.queueFilter === 'flagged') return it.isFlagged;
          if (state.queueFilter === 'incorrect') return it.isIncorrect;
          if (state.queueFilter === 'slow') return it.isSlow;
          return true;
        });
        if (!filtered.length) return;
        startSession({
          mode: 'study',
          sessionSlot: 'review',
          questions: filtered.map((it) => it.q),
          shuffle: false,
          shuffleOptions: true,
          showHints: $('study-hints') ? $('study-hints').checked : true
        });
      });
    }

    const rqListEl = $('review-queue-list');
    if (rqListEl) {
      rqListEl.addEventListener('click', (e) => {
        const practiceBtn = e.target.closest('[data-rq-practice]');
        if (practiceBtn) {
          const qId = practiceBtn.dataset.rqPractice;
          const q = state.bankById[qId];
          if (!q) return;
          startSession({
            mode: 'study',
            sessionSlot: 'review',
            questions: [q],
            shuffle: false,
            shuffleOptions: true,
            showHints: $('study-hints') ? $('study-hints').checked : true
          });
          return;
        }
        const unflagBtn = e.target.closest('[data-rq-unflag]');
        if (unflagBtn) {
          const qId = unflagBtn.dataset.rqUnflag;
          setPersistentFlag(qId, false);
          // Also unflag inside any saved session slot so it doesn't re-flag on next renderHome
          const allSlots = loadAllSavedSessions();
          Object.keys(allSlots).forEach((slotName) => {
            const saved = allSlots[slotName];
            if (saved && saved.flagged && saved.flagged[qId]) {
              saved.flagged[qId] = false;
              try { localStorage.setItem(STORAGE_KEYS.SESSION_SLOTS[slotName], JSON.stringify(saved)); } catch (_) {}
            }
          });
          renderReviewQueue();
          return;
        }
        const clearSlowBtn = e.target.closest('[data-rq-clear-slow]');
        if (clearSlowBtn) {
          clearPersistentSlow(clearSlowBtn.dataset.rqClearSlow);
          renderReviewQueue();
        }
      });
    }

    const toggleExamOptsBtn = $('btn-toggle-exam-opts');
    if (toggleExamOptsBtn) {
      toggleExamOptsBtn.addEventListener('click', () => {
        const body = $('exam-more-opts');
        if (!body) return;
        const willShow = body.classList.contains('hidden');
        body.classList.toggle('hidden', !willShow);
        toggleExamOptsBtn.setAttribute('aria-expanded', String(willShow));
        toggleExamOptsBtn.textContent = willShow ? 'More Options ▴' : 'More Options ▾';
      });
    }

    const toggleStudyFiltersBtn = $('btn-toggle-study-filters');
    if (toggleStudyFiltersBtn) {
      toggleStudyFiltersBtn.addEventListener('click', () => {
        const body = $('study-more-filters');
        if (!body) return;
        const willShow = body.classList.contains('hidden');
        body.classList.toggle('hidden', !willShow);
        toggleStudyFiltersBtn.setAttribute('aria-expanded', String(willShow));
        toggleStudyFiltersBtn.textContent = willShow ? 'More Filters & Options ▴' : 'More Filters & Options ▾';
      });
    }

    const shareMasteryBtn = $('btn-share-mastery');
    if (shareMasteryBtn) {
      shareMasteryBtn.addEventListener('click', shareMasteryProgress);
    }

    $('btn-reset-mastery').addEventListener('click', () => {
      const hasData = Object.keys(state.mastery).length > 0 || state.masteryLog.length > 0;
      if (hasData && !window.confirm('Reset all mastery statistics and your activity timeline across all 300 questions? This cannot be undone.')) {
        return;
      }
      state.mastery = {};
      state.masteryLog = [];
      saveMastery();
      saveMasteryLog();
      if (window.AipCloudSync) window.AipCloudSync.notifyLocalChange({ wasReset: true });
      renderMasterySummary();
      renderReviewQueue();
      updateStudyMatchCount();
    });

    $('btn-start-exam').addEventListener('click', () => {
      const packChoice = $('exam-pack') ? $('exam-pack').value : 'set1';
      let pool = packChoice === 'mixed'
        ? buildBlueprintWeightedMixedExam()
        : (state.packsById[packChoice] || state.packsById.set1 || state.bank.slice(0, 75));
      showWelcome({
        mode: 'exam',
        questions: pool,
        shuffle: $('exam-shuffle').checked,
        shuffleOptions: $('exam-shuffle-options') ? $('exam-shuffle-options').checked : true,
        showHints: false
      });
    });

    $('btn-start-study').addEventListener('click', () => {
      const matching = getFilteredStudyQuestions();
      const shuffle = $('study-shuffle').checked;
      const priority = $('study-priority') ? $('study-priority').value : 'smart';
      let pool = buildSmartStudyPool(matching, shuffle, priority);
      const cnt = $('study-count').value;
      if (cnt !== 'all') pool = pool.slice(0, Number(cnt));
      const domSel = $('study-domain');
      const domText = domSel.options[domSel.selectedIndex]?.textContent || 'All 5 Domains';
      showWelcome({
        mode: 'study',
        questions: pool,
        shuffle: false,
        shuffleOptions: $('study-shuffle-options') ? $('study-shuffle-options').checked : true,
        showHints: $('study-hints').checked,
        domainLabel: domText.replace(/\s*\(\d+.*?\)\s*$/, '')
      });
    });

    $('btn-welcome-back').addEventListener('click', () => {
      state.pendingSession = null;
      renderHome();
    });

    $('btn-welcome-begin').addEventListener('click', () => {
      if (!state.pendingSession) return;
      const cfg = state.pendingSession;
      state.pendingSession = null;
      startSession(cfg);
    });

    const resumeStack = $('resume-banners-stack');
    if (resumeStack) {
      resumeStack.addEventListener('click', (e) => {
        const resumeBtn = e.target.closest('[data-resume-slot]');
        if (resumeBtn) {
          const slot = resumeBtn.dataset.resumeSlot;
          const saved = loadSavedSession(slot);
          if (!saved) return;
          saved.paused = false;
          state.session = saved;
          openActiveSession();
          return;
        }
        const discardBtn = e.target.closest('[data-discard-slot]');
        if (discardBtn) {
          const slot = discardBtn.dataset.discardSlot;
          clearSavedSession(slot);
          if (state.session && getSessionSlot(state.session) === slot) {
            state.session = null;
          }
          if (window.AipCloudSync) {
            const remaining = loadSavedSession();
            window.AipCloudSync.notifyLocalChange({ sessionCleared: !remaining, immediate: true });
          }
          renderHome();
        }
      });
    }

    $('btn-clear-history').addEventListener('click', () => {
      localStorage.removeItem(STORAGE_KEYS.HISTORY);
      renderHistory();
    });

    $('btn-copy-question').addEventListener('click', copyCurrentQuestion);
    $('btn-screenshot-question').addEventListener('click', captureCurrentQuestionScreenshot);
    $('btn-next-hint').addEventListener('click', revealNextHint);
    $('btn-emergency-reveal').addEventListener('click', triggerEmergencyReveal);

    // Share modal controls
    let shareNameTimer = null;
    const shareNameInput = $('share-candidate-name');
    if (shareNameInput) {
      shareNameInput.addEventListener('input', () => {
        const nextName = shareNameInput.value.trim().slice(0, 42);
        saveCandidateName(nextName);
        if (shareNameTimer) clearTimeout(shareNameTimer);
        shareNameTimer = setTimeout(async () => {
          if (!state.shareState || typeof state.shareState.rebuildCanvas !== 'function') return;
          const canvas = state.shareState.rebuildCanvas(nextName);
          const blob = await canvasToBlobAsync(canvas);
          if (!blob) return;
          if (state.shareState.previewUrl) URL.revokeObjectURL(state.shareState.previewUrl);
          const previewUrl = URL.createObjectURL(blob);
          state.shareState.blob = blob;
          state.shareState.previewUrl = previewUrl;
          $('share-preview-img').src = previewUrl;
          const statusEl = $('share-clipboard-status');
          if (statusEl) {
            statusEl.className = 'share-status-banner';
            statusEl.textContent = nextName
              ? `✓ Preview updated with "${nextName}" — click "Copy Image" or "Download PNG" to share.`
              : '✓ Name removed from preview — click "Copy Image" or "Download PNG" to share.';
          }
        }, 160);
      });
    }

    $('btn-close-share').addEventListener('click', closeShareModal);
    $('modal-share').addEventListener('click', (e) => {
      if (e.target.id === 'modal-share') closeShareModal();
    });
    $('btn-share-recopy-img').addEventListener('click', async () => {
      if (!state.shareState) return;
      const ok = await copyImageBlobToClipboard(state.shareState.blob);
      const btn = $('btn-share-recopy-img');
      btn.textContent = ok ? 'Image Copied ✓' : 'Use Download PNG';
      setTimeout(() => { btn.textContent = 'Copy Image'; }, 2000);
    });
    $('btn-share-download').addEventListener('click', () => {
      if (!state.shareState) return;
      downloadBlobFile(state.shareState.blob, state.shareState.filename);
      const btn = $('btn-share-download');
      btn.textContent = 'Downloaded ✓';
      setTimeout(() => { btn.textContent = 'Download PNG'; }, 2000);
    });
    $('btn-share-native').addEventListener('click', async () => {
      if (!state.shareState || !navigator.share) return;
      try {
        const file = new File([state.shareState.blob], state.shareState.filename, { type: 'image/png' });
        await navigator.share({
          title: 'AWS AIP-C01 Practice Exam',
          text: state.shareState.caption,
          url: EXAM_SITE_URL,
          files: [file]
        });
      } catch (_) {}
    });

    $('btn-toggle-hints').addEventListener('click', () => {
      if (!state.session || state.session.mode !== 'study') return;
      state.session.showHints = !state.session.showHints;
      saveSession();
      renderCurrentQuestion();
    });

    $('btn-flag').addEventListener('click', () => {
      const qId = state.session.questionIds[state.session.currentIndex];
      const nextFlagged = !state.session.flagged[qId];
      state.session.flagged[qId] = nextFlagged;
      setPersistentFlag(qId, nextFlagged);
      saveSession();
      renderCurrentQuestion();
      renderNavigator();
    });

    $('btn-check-answer').addEventListener('click', () => {
      const qId = state.session.questionIds[state.session.currentIndex];
      const q = state.bankById[qId];
      const s = state.session;
      s.checked[qId] = true;
      const correct = isCorrectAnswer(q, s.answers[qId]);
      const qDur = (s.questionTimeSpent && s.questionTimeSpent[qId]) || s.questionElapsedSec || 0;
      recordQuestionMastery(qId, correct, s.mode, qDur);
      resetQuestionTimer(true);
      saveSession();
      renderCurrentQuestion();
      renderNavigator();
      if (!correct) triggerFatalMistakeStamp();
    });

    $('btn-prev').addEventListener('click', () => {
      if (state.session.currentIndex > 0) {
        navigateToQuestion(state.session.currentIndex - 1);
      }
    });

    $('btn-next').addEventListener('click', () => {
      if (state.session.currentIndex < state.session.questionIds.length - 1) {
        navigateToQuestion(state.session.currentIndex + 1);
      } else {
        openItemReview();
      }
    });

    $('btn-finish-exam').addEventListener('click', openItemReview);
    $('btn-open-item-review').addEventListener('click', openItemReview);
    $('btn-open-review-from-modal').addEventListener('click', () => {
      $('modal-submit').classList.add('hidden');
      openItemReview();
    });
    $('btn-review-return').addEventListener('click', () => {
      showView('view-exam');
      renderCurrentQuestion();
      renderNavigator();
    });
    $('btn-review-all').addEventListener('click', () => {
      state.navFilter = 'all';
      document.querySelectorAll('.nav-filter-btn').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'all'));
      showView('view-exam');
      navigateToQuestion(0);
    });
    $('btn-review-incomplete').addEventListener('click', () => {
      const s = state.session;
      if (!s) return;
      const idx = s.questionIds.findIndex((id) => !isAnswered(state.bankById[id], s.answers[id]));
      if (idx >= 0) {
        state.navFilter = 'unanswered';
        document.querySelectorAll('.nav-filter-btn').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'unanswered'));
        showView('view-exam');
        navigateToQuestion(idx);
      }
    });
    $('btn-review-flagged').addEventListener('click', () => {
      const s = state.session;
      if (!s) return;
      const idx = s.questionIds.findIndex((id) => !!s.flagged[id]);
      if (idx >= 0) {
        state.navFilter = 'flagged';
        document.querySelectorAll('.nav-filter-btn').forEach((b) => b.classList.toggle('active', b.dataset.filter === 'flagged'));
        showView('view-exam');
        navigateToQuestion(idx);
      }
    });
    $('btn-end-review').addEventListener('click', openSubmitModal);
    $('btn-cancel-submit').addEventListener('click', () => $('modal-submit').classList.add('hidden'));
    $('btn-confirm-submit').addEventListener('click', finishSession);

    // Pearson VUE Candidate Toolbar Actions
    $('btn-toggle-timer-vis').addEventListener('click', () => {
      if (!state.session) return;
      state.session.timerHidden = !state.session.timerHidden;
      saveSession();
      updateTimerDisplay();
    });
    // Keep browser text selection intact when clicking Highlight or Strikethrough
    $('btn-pv-highlight').addEventListener('mousedown', (e) => e.preventDefault());
    $('btn-pv-strike').addEventListener('mousedown', (e) => e.preventDefault());
    $('btn-pv-highlight').addEventListener('click', () => applySelectionMark('highlight', true));
    $('btn-pv-strike').addEventListener('click', () => applySelectionMark('strike', true));
    $('btn-pv-clear-marks').addEventListener('click', clearCurrentQuestionMarks);

    // Auto-apply Highlight or Strikethrough when user drags across text while tool mode is ON
    document.addEventListener('mouseup', (e) => {
      if (!state.activeTool || !$('view-exam').classList.contains('active')) return;
      if (e.target && e.target.closest && e.target.closest('.pv-mark-zone')) {
        setTimeout(() => applySelectionMark(state.activeTool, false), 0);
      }
    });
    $('btn-pv-scratchpad').addEventListener('click', () => toggleScratchpad());
    $('btn-scratchpad-close').addEventListener('click', () => toggleScratchpad(false));
    $('btn-scratchpad-clear').addEventListener('click', () => {
      const ta = $('pv-scratchpad-text');
      if (ta) ta.value = '';
      if (state.session) {
        state.session.scratchpad = '';
        saveSession();
      }
    });
    $('pv-scratchpad-text').addEventListener('input', (e) => {
      if (!state.session) return;
      state.session.scratchpad = e.target.value;
      saveSession();
    });

    $('btn-exit-home').addEventListener('click', () => {
      saveSession();
      renderHome();
    });

    const dismissStampBtn = $('btn-dismiss-fatal-stamp');
    if (dismissStampBtn) {
      dismissStampBtn.addEventListener('click', dismissFatalMistakeStamp);
    }

    $('btn-pause-timer').addEventListener('click', () => {
      if (!state.session) return;
      state.session.paused = !state.session.paused;
      saveSession();
      updatePauseUI();
    });

    $('btn-resume-timer').addEventListener('click', () => {
      if (!state.session) return;
      state.session.paused = false;
      saveSession();
      updatePauseUI();
    });

    document.querySelectorAll('.nav-filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.navFilter = btn.dataset.filter;
        document.querySelectorAll('.nav-filter-btn').forEach((b) => b.classList.toggle('active', b === btn));
        renderNavigator();
      });
    });

    // Results actions
    $('btn-share-results').addEventListener('click', shareFinalResults);
    $('btn-back-home').addEventListener('click', renderHome);
    $('btn-retry-missed').addEventListener('click', () => {
      const missed = state.lastResults.items.filter((i) => !i.correct).map((i) => i.q);
      if (missed.length) startSession({ mode: 'study', sessionSlot: 'review', questions: missed, shuffle: true });
    });
    $('btn-retry-flagged').addEventListener('click', () => {
      const flagged = state.lastResults.items.filter((i) => i.flagged).map((i) => i.q);
      if (flagged.length) startSession({ mode: 'study', sessionSlot: 'review', questions: flagged, shuffle: false });
    });

    document.querySelectorAll('#review-tabs .tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.reviewFilter = btn.dataset.rfilter;
        document.querySelectorAll('#review-tabs .tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
        renderReviewList();
      });
    });

    $('review-domain-filter').addEventListener('change', (e) => {
      state.reviewDomain = e.target.value;
      renderReviewList();
    });

    // Official Pearson VUE Keyboard Shortcuts while in active exam
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const stampOverlay = $('fatal-stamp-overlay');
        if (stampOverlay && !stampOverlay.classList.contains('hidden')) {
          dismissFatalMistakeStamp();
          return;
        }
        if (!$('modal-share').classList.contains('hidden')) { closeShareModal(); return; }
        if (!$('modal-submit').classList.contains('hidden')) { $('modal-submit').classList.add('hidden'); return; }
        if (!$('pv-scratchpad-panel').classList.contains('hidden')) { toggleScratchpad(false); return; }
        if (state.activeTool) { setActiveTool(null); return; }
      }
      if (!$('view-exam').classList.contains('active')) return;
      if (!$('modal-submit').classList.contains('hidden') || !$('modal-share').classList.contains('hidden')) return;

      const key = e.key.toLowerCase();
      // Alt+W toggles Scratchpad even while focused in Scratchpad
      if (e.altKey && key === 'w') {
        e.preventDefault();
        toggleScratchpad();
        return;
      }

      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;

      if (e.altKey && key === 'h') {
        e.preventDefault();
        applySelectionMark('highlight');
      } else if (e.altKey && key === 's') {
        e.preventDefault();
        applySelectionMark('strike');
      } else if ((e.altKey && key === 'n') || (!e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowRight' || key === 'n'))) {
        e.preventDefault();
        $('btn-next').click();
      } else if ((e.altKey && key === 'p') || (!e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || key === 'p'))) {
        e.preventDefault();
        $('btn-prev').click();
      } else if ((e.altKey && key === 'f') || (!e.altKey && !e.ctrlKey && !e.metaKey && key === 'f')) {
        e.preventDefault();
        $('btn-flag').click();
      }
    });
  }

  // ---------- Update History (Synced with GitHub) ----------
  function initUpdateHistory() {
    const btn = $('updateHistoryBtn');
    const dropdown = $('updateHistoryDropdown');
    const wrap = $('updateHistoryWrap');
    const dateEl = $('lastUpdatedDate');
    const summaryEl = $('lastUpdatedSummary');
    const historyListEl = $('updateHistoryList');

    if (btn && dropdown) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = dropdown.classList.toggle('open');
        btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      });
      document.addEventListener('click', (e) => {
        if (dropdown.classList.contains('open') && wrap && !wrap.contains(e.target)) {
          dropdown.classList.remove('open');
          btn.setAttribute('aria-expanded', 'false');
        }
      });
    }

    if (!dateEl) return;

    const formatDateTime = (d) => {
      const datePart = d.toLocaleDateString('en-US', {
        month: 'long',
        day: 'numeric',
        year: 'numeric'
      });
      const timePart = d.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit'
      });
      return `${datePart} (${timePart})`;
    };

    const formatCommitMessage = (rawMessage) => {
      const lines = (rawMessage || '').split('\n').map((l) => l.trim()).filter(Boolean);
      if (!lines.length) return 'Updated practice exam';
      if (lines.length > 1) return `${lines[0]} — ${lines.slice(1).join(' ')}`;
      return lines[0];
    };

    fetch('https://api.github.com/repos/calcomsci/AWS-GenAI-Practice-Exam/commits?per_page=10', {
      headers: { Accept: 'application/vnd.github.v3+json' }
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((commits) => {
        if (!Array.isArray(commits) || !commits.length) return;
        const latest = commits[0];
        const latestDateStr = latest.commit?.committer?.date || latest.commit?.author?.date;
        if (latestDateStr) {
          const parsed = new Date(latestDateStr);
          if (!isNaN(parsed.getTime())) {
            dateEl.textContent = formatDateTime(parsed);
          }
        }
        if (summaryEl) {
          summaryEl.textContent = formatCommitMessage(latest.commit?.message);
        }

        if (historyListEl) {
          historyListEl.innerHTML = '';
          commits.slice(0, 10).forEach((c) => {
            const cDateStr = c.commit?.committer?.date || c.commit?.author?.date;
            const cDate = cDateStr ? new Date(cDateStr) : null;
            const dateLabel = cDate && !isNaN(cDate.getTime()) ? formatDateTime(cDate) : 'Recent Commit';
            const shortSha = (c.sha || '').slice(0, 7);
            const url = c.html_url || `https://github.com/calcomsci/AWS-GenAI-Practice-Exam/commit/${shortSha}`;

            const li = document.createElement('li');
            li.className = 'update-history-item';

            const meta = document.createElement('div');
            meta.className = 'update-history-meta';

            const dSpan = document.createElement('span');
            dSpan.className = 'update-history-date';
            dSpan.textContent = dateLabel;
            meta.appendChild(dSpan);

            const a = document.createElement('a');
            a.className = 'update-history-sha';
            a.href = url;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            a.textContent = shortSha;
            meta.appendChild(a);

            const msgDiv = document.createElement('div');
            msgDiv.className = 'update-history-msg';
            msgDiv.textContent = formatCommitMessage(c.commit?.message);

            li.appendChild(meta);
            li.appendChild(msgDiv);
            historyListEl.appendChild(li);
          });
        }
      })
      .catch(() => {});
  }

  // ---------- External Question Pack Loader (Sets 2–4 Hosted Outside This Repo) ----------
  function registerPackQuestions(packId, questions) {
    if (!Array.isArray(questions) || !questions.length) return false;
    const tagged = questions.map((q) => ({ ...q, packId }));
    state.packsById[packId] = tagged;

    const merged = [];
    const seenIds = new Set();
    PACK_CATALOG.forEach((p) => {
      const list = state.packsById[p.id] || [];
      list.forEach((q) => {
        if (!seenIds.has(q.id)) {
          seenIds.add(q.id);
          merged.push(q);
        }
      });
    });
    state.bank = merged;
    state.bankById = {};
    merged.forEach((q) => { state.bankById[q.id] = q; });
    state.packsLoadedCount = Object.keys(state.packsById).length;
    return true;
  }

  function loadCachedExternalPacks() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.PACK_CACHE);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function saveCachedExternalPack(packId, questions) {
    try {
      const cache = loadCachedExternalPacks();
      cache[packId] = questions;
      localStorage.setItem(STORAGE_KEYS.PACK_CACHE, JSON.stringify(cache));
    } catch (_) {}
  }

  async function fetchExternalPack(pack) {
    const isLocalHost = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
    const urls = isLocalHost
      ? [`${PACK_LOCAL_ORIGIN}${pack.file}`, `${PACK_REPO_PAGES}${pack.file}`, `${PACK_REPO_RAW}${pack.file}`]
      : [`${PACK_REPO_PAGES}${pack.file}`, `${PACK_REPO_RAW}${pack.file}`];

    for (const url of urls) {
      try {
        const res = await fetch(url, { cache: 'no-cache' });
        if (!res.ok) continue;
        const data = await res.json();
        if (Array.isArray(data) && data.length >= 20) {
          saveCachedExternalPack(pack.id, data);
          return data;
        }
      } catch (_) {}
    }

    const cached = loadCachedExternalPacks();
    return Array.isArray(cached[pack.id]) ? cached[pack.id] : null;
  }

  async function loadExternalPacksInBackground() {
    const externals = PACK_CATALOG.filter((p) => !p.builtIn);
    const results = await Promise.allSettled(externals.map((p) => fetchExternalPack(p)));
    let added = false;
    results.forEach((res, idx) => {
      if (res.status === 'fulfilled' && res.value) {
        if (registerPackQuestions(externals[idx].id, res.value)) added = true;
      }
    });
    if (added) {
      updatePackControlsUI();
      renderMasterySummary();
      renderReviewQueue();
      if ($('view-home').classList.contains('active')) {
        renderHome();
      }
    } else {
      updatePackControlsUI();
    }
  }

  // ---------- Boot ----------
  async function init() {
    initTheme();
    initUpdateHistory();
    state.mastery = loadMastery();
    state.masteryLog = loadMasteryLog();
    bindEvents();

    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    try {
      const res = await fetch('./data/questions.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const questions = await res.json();
      if (!Array.isArray(questions) || !questions.length) {
        throw new Error('Question bank is empty.');
      }
      registerPackQuestions('set1', questions);

      const cached = loadCachedExternalPacks();
      PACK_CATALOG.filter((p) => !p.builtIn).forEach((p) => {
        if (Array.isArray(cached[p.id]) && cached[p.id].length) {
          registerPackQuestions(p.id, cached[p.id]);
        }
      });

      renderHome();
      if (window.AipCloudSync) {
        window.AipCloudSync.init({
          getLocalSnapshot: () => ({
            updatedAt: Date.now(),
            resetAt: window.AipCloudSync.getResetAt(),
            mastery: state.mastery || {},
            masteryLog: state.masteryLog || []
          }),
          getActiveSession: () => {
            if (state.session && Array.isArray(state.session.questionIds) && state.session.questionIds.length) {
              return state.session;
            }
            return loadSavedSession();
          },
          getQuestionMetaById: (qId) => state.bankById[qId] || null,
          getHistory: () => loadHistory(),
          applyMergedHistory: (list) => {
            if (!Array.isArray(list)) return;
            try {
              localStorage.setItem(STORAGE_KEYS.HISTORY, JSON.stringify(list.slice(0, 15)));
            } catch (_) {}
            renderHistory();
          },
          clearLocalSession: () => {
            clearSavedSession('all');
            if ($('view-home').classList.contains('active')) {
              renderHome();
            }
          },
          applyMergedSnapshot: (merged) => {
            if (!merged || typeof merged !== 'object') return;
            state.mastery = merged.mastery && typeof merged.mastery === 'object' ? merged.mastery : {};
            state.masteryLog = Array.isArray(merged.masteryLog) ? merged.masteryLog.slice(0, 40) : [];
            saveMastery();
            saveMasteryLog();
            renderMasterySummary();
            renderReviewQueue();
            updateStudyMatchCount();
            if ($('view-home').classList.contains('active')) {
              renderHome();
            }
          },
          applySyncedSession: (syncedSession) => {
            if (!syncedSession || !Array.isArray(syncedSession.questionIds) || !syncedSession.questionIds.length) return;
            const slot = getSessionSlot(syncedSession);
            syncedSession.sessionSlot = slot;
            try {
              localStorage.setItem(STORAGE_KEYS.SESSION_SLOTS[slot], JSON.stringify(syncedSession));
            } catch (_) {}
            if ($('view-home').classList.contains('active')) {
              renderHome();
            }
          },
          resumeSyncedSession: () => {
            const saved = loadSavedSession();
            if (!saved) return;
            saved.paused = false;
            state.session = saved;
            openActiveSession();
          }
        });
      }
      loadExternalPacksInBackground();
    } catch (err) {
      $('error-message').textContent = `Failed to load data/questions.json (${err.message}). If opening locally, serve the folder over HTTP (e.g., python3 -m http.server) or view it on GitHub Pages.`;
      showView('view-error');
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
