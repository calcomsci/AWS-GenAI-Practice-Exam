(() => {
  'use strict';

  const STORAGE_KEYS = {
    THEME: 'aip_c01_theme',
    SESSION: 'aip_c01_active_session_v1',
    HISTORY: 'aip_c01_attempt_history_v1'
  };

  const STUDY_GUIDE_URL = 'https://calcomsci.github.io/AWS-GenAI-Study-Guide-WIP/';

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
    session: null, // { mode, questionIds, currentIndex, answers, struck, flagged, checked, remainingSec, elapsedSec, startedAt, paused }
    navFilter: 'all',
    reviewFilter: 'all',
    reviewDomain: 'all',
    lastResults: null,
    timerId: null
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

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderHighlightedStem(stem, keywords) {
    if (!Array.isArray(keywords) || !keywords.length) return escapeHtml(stem);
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

    if (!ranges.length) return escapeHtml(stem);
    ranges.sort((a, b) => a.start - b.start);

    let out = '';
    let cursor = 0;
    ranges.forEach((r) => {
      if (r.start > cursor) out += escapeHtml(stem.slice(cursor, r.start));
      out += `<span class="kw-hint">${escapeHtml(stem.slice(r.start, r.end))}</span>`;
      cursor = r.end;
    });
    if (cursor < stem.length) out += escapeHtml(stem.slice(cursor));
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

  function formatAnswerDisplay(q, ansArr) {
    if (!ansArr || !ansArr.length || ansArr.every((v) => !v)) return 'Unanswered';
    if (q.type === 'ordering') {
      return ansArr.map((id, i) => `${i + 1}:${id || '—'}`).join(' → ');
    }
    return ansArr.slice().sort().map((id) => `Option ${id}`).join(', ');
  }

  function computeScaledScore(correctCount, totalCount) {
    if (!totalCount) return 100;
    // AWS Professional scaled range is 100–1000 with 750 passing (~72.2% scaled linearly,
    // calibrated so 75% raw = 775 and ~72.2% raw = 750; 100 + 900 * ratio gives 750 at 72.2%)
    return Math.round(100 + (correctCount / totalCount) * 900);
  }

  // ---------- Theme ----------
  function initTheme() {
    const saved = localStorage.getItem(STORAGE_KEYS.THEME) || 'light';
    applyTheme(saved);
    $('theme-toggle').addEventListener('click', () => {
      const current = document.body.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      const next = current === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      localStorage.setItem(STORAGE_KEYS.THEME, next);
    });
  }

  function applyTheme(theme) {
    if (theme === 'dark') {
      document.body.setAttribute('data-theme', 'dark');
      $('theme-logo').src = 'aws-logo-white-text.png';
      $('theme-label').textContent = 'Dark';
    } else {
      document.body.removeAttribute('data-theme');
      $('theme-logo').src = 'aws-logo-black-text.png';
      $('theme-label').textContent = 'Light';
    }
  }

  // ---------- Views ----------
  function showView(viewId) {
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    $(viewId).classList.add('active');
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // ---------- Storage ----------
  function saveSession() {
    if (!state.session) return;
    try {
      localStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(state.session));
    } catch (_) {}
  }

  function clearSavedSession() {
    localStorage.removeItem(STORAGE_KEYS.SESSION);
  }

  function loadSavedSession() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.SESSION);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.questionIds) || !parsed.questionIds.length) return null;
      // Ensure every saved ID still exists in bank
      if (!parsed.questionIds.every((id) => state.bankById[id])) return null;
      return parsed;
    } catch (_) {
      return null;
    }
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
  }

  // ---------- Home Setup ----------
  function renderHome() {
    stopTimer();
    const total = state.bank.length;
    $('stat-total').textContent = total;

    // Blueprint table
    const counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    state.bank.forEach((q) => { counts[q.domain] = (counts[q.domain] || 0) + 1; });

    const tbody = $('blueprint-tbody');
    tbody.innerHTML = Object.keys(DOMAIN_META).map((d) => {
      const meta = DOMAIN_META[d];
      const cnt = counts[d] || 0;
      const pct = total ? ((cnt / total) * 100).toFixed(1) : '0.0';
      return `
        <tr>
          <td><strong>${escapeHtml(meta.name)}</strong></td>
          <td class="num">${meta.weight}%</td>
          <td class="num">${cnt}</td>
          <td class="num">${pct}%</td>
        </tr>
      `;
    }).join('') + `
      <tfoot>
        <tr>
          <td>Total Bank</td>
          <td class="num">100%</td>
          <td class="num">${total}</td>
          <td class="num">100.0%</td>
        </tr>
      </tfoot>
    `;

    // Resume banner
    const saved = loadSavedSession();
    if (saved) {
      const modeLabel = saved.mode === 'exam' ? 'Timed Exam' : 'Study Mode';
      const answeredCount = saved.questionIds.filter((id) => isAnswered(state.bankById[id], saved.answers[id])).length;
      $('resume-summary').textContent = `${modeLabel} — ${answeredCount} / ${saved.questionIds.length} answered (Question ${saved.currentIndex + 1})`;
      $('resume-banner').classList.remove('hidden');
    } else {
      $('resume-banner').classList.add('hidden');
    }

    updateStudyMatchCount();
    renderHistory();
    showView('view-home');
  }

  function getFilteredStudyQuestions() {
    const dom = $('study-domain').value;
    const type = $('study-type').value;
    return state.bank.filter((q) => {
      if (dom !== 'all' && String(q.domain) !== dom) return false;
      if (type !== 'all' && q.type !== type) return false;
      return true;
    });
  }

  function updateStudyMatchCount() {
    const matching = getFilteredStudyQuestions();
    const countSel = $('study-count').value;
    const finalCount = countSel === 'all' ? matching.length : Math.min(Number(countSel), matching.length);
    $('study-match-count').textContent = finalCount;
    $('btn-start-study').disabled = finalCount === 0;
  }

  function renderHistory() {
    const history = loadHistory();
    const panel = $('history-panel');
    if (!history.length) {
      panel.classList.add('hidden');
      return;
    }
    panel.classList.remove('hidden');
    $('history-list').innerHTML = history.map((h) => {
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

  // ---------- Start Session ----------
  function startSession({ mode, questions, shuffle, showHints }) {
    const ordered = shuffle ? shuffleArray(questions) : questions.slice();
    state.session = {
      mode,
      questionIds: ordered.map((q) => q.id),
      currentIndex: 0,
      answers: {},
      struck: {},
      flagged: {},
      checked: {},
      showHints: mode === 'study' ? (showHints !== false) : false,
      remainingSec: mode === 'exam' ? 180 * 60 : 0,
      elapsedSec: 0,
      questionElapsedSec: 0,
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
    if (typeof s.questionTimerStopped !== 'boolean') {
      const curId = s.questionIds[s.currentIndex];
      s.questionTimerStopped = s.mode === 'study' && !!s.checked[curId];
    }
    const badge = $('active-mode-badge');
    badge.textContent = s.mode === 'exam' ? 'Timed Exam' : 'Study Mode';
    badge.classList.toggle('study', s.mode === 'study');
    $('btn-finish-exam').textContent = s.mode === 'exam' ? 'Submit Exam' : 'Finish & Score';
    showView('view-exam');
    renderCurrentQuestion();
    renderNavigator();
    startTimer();
  }

  // ---------- Timer ----------
  function resetQuestionTimer(stop = false) {
    if (!state.session) return;
    state.session.questionElapsedSec = 0;
    state.session.questionTimerStopped = stop;
    updateTimerDisplay();
  }

  function navigateToQuestion(nextIndex) {
    const s = state.session;
    s.currentIndex = nextIndex;
    const nextId = s.questionIds[nextIndex];
    const alreadyChecked = s.mode === 'study' && !!s.checked[nextId];
    resetQuestionTimer(alreadyChecked);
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
        state.session.questionElapsedSec = (state.session.questionElapsedSec || 0) + 1;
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
      if (state.session.elapsedSec % 10 === 0) saveSession();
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
    const box = $('timer-box');
    if (state.session.mode === 'exam') {
      $('timer-display').textContent = formatTime(state.session.remainingSec);
      box.classList.toggle('warning', state.session.remainingSec <= 15 * 60);
    } else {
      $('timer-display').textContent = formatTime(state.session.elapsedSec);
      box.classList.remove('warning');
    }

    const qSec = state.session.questionElapsedSec || 0;
    const qBox = $('q-timer-box');
    const qDisp = $('q-timer-display');
    if (qDisp) qDisp.textContent = formatTime(qSec);
    if (qBox) {
      qBox.classList.toggle('pace-warn', qSec >= 60 && qSec < 120);
      qBox.classList.toggle('pace-danger', qSec >= 120);
    }
  }

  // ---------- Render Current Question ----------
  function renderCurrentQuestion() {
    const s = state.session;
    const qId = s.questionIds[s.currentIndex];
    const q = state.bankById[qId];
    const total = s.questionIds.length;

    $('question-counter').textContent = `Question ${s.currentIndex + 1} of ${total}`;
    const answeredCount = s.questionIds.filter((id) => isAnswered(state.bankById[id], s.answers[id])).length;
    $('answered-counter').textContent = `${answeredCount} / ${total} answered`;
    $('progress-fill').style.width = `${(answeredCount / total) * 100}%`;

    $('q-id-pill').textContent = q.id;
    $('q-domain-pill').textContent = q.domainName;
    $('q-topic').textContent = q.topic;

    const hintBtn = $('btn-toggle-hints');
    const showHintsNow = s.mode === 'study' && !!s.showHints;
    if (s.mode === 'study') {
      hintBtn.classList.remove('hidden');
      hintBtn.classList.toggle('active', showHintsNow);
      hintBtn.setAttribute('aria-pressed', String(showHintsNow));
      $('hint-toggle-label').textContent = showHintsNow ? 'Keyword Hints: ON' : 'Keyword Hints: OFF';
    } else {
      hintBtn.classList.add('hidden');
    }

    if (showHintsNow && Array.isArray(q.keywords) && q.keywords.length) {
      $('q-stem').innerHTML = renderHighlightedStem(q.stem, q.keywords);
    } else {
      $('q-stem').textContent = q.stem;
    }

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

    // Flag state
    const isFlagged = !!s.flagged[q.id];
    const flagBtn = $('btn-flag');
    flagBtn.classList.toggle('flagged', isFlagged);
    flagBtn.setAttribute('aria-pressed', String(isFlagged));
    $('flag-label').textContent = isFlagged ? 'Flagged' : 'Flag';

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

    // Study mode check bar & inline dissection
    const studyBar = $('study-action-bar');
    const dissectionEl = $('inline-dissection');
    if (s.mode === 'study') {
      studyBar.classList.remove('hidden');
      const checkBtn = $('btn-check-answer');
      checkBtn.disabled = isChecked || !isAnswered(q, userAns);
      checkBtn.textContent = isChecked ? 'Answer Checked ✓' : 'Check Answer & Reveal Dissection';
      $('study-check-hint').textContent = !isChecked && !isAnswered(q, userAns)
        ? (q.type === 'multi' ? `Select ${q.selectCount} options to check.` : q.type === 'ordering' ? `Order all ${q.selectCount} steps to check.` : 'Select an option to check.')
        : '';

      if (isChecked) {
        dissectionEl.innerHTML = buildDissectionHtml(q, userAns);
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

    // Footer buttons
    $('btn-prev').disabled = s.currentIndex === 0;
    const isLast = s.currentIndex === total - 1;
    $('btn-next').textContent = isLast ? (s.mode === 'exam' ? 'Review & Submit →' : 'Finish & Score →') : 'Next →';
  }

  function renderChoiceOptions(container, q, userAns, struckSet, isChecked) {
    container.innerHTML = '';
    q.options.forEach((opt) => {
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
        <span class="option-letter">${escapeHtml(opt.id)}</span>
        <span class="option-text">${escapeHtml(opt.text)}</span>
      `;
      btn.addEventListener('click', () => handleChoiceSelect(q, opt.id));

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
        const wasAnswered = isAnswered(q, state.session.answers[q.id]);
        state.session.answers[q.id] = nextArr;
        if (!wasAnswered && isAnswered(q, nextArr)) {
          resetQuestionTimer(false);
        }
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

    const wasAnswered = isAnswered(q, s.answers[q.id]);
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

    if (!wasAnswered && isAnswered(q, s.answers[q.id])) {
      resetQuestionTimer(false);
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

  function buildDissectionHtml(q, userAns) {
    const correct = isCorrectAnswer(q, userAns);
    const verdictHtml = correct
      ? `<span class="verdict-badge-sm correct">✅ Correct!</span>`
      : `<span class="verdict-badge-sm incorrect">❌ Incorrect — Official Answer: ${escapeHtml(formatAnswerDisplay(q, q.answer))}</span>`;

    let itemsHtml = '';
    if (q.type === 'ordering') {
      itemsHtml = q.answer.map((stepId, idx) => {
        const opt = q.options.find((o) => o.id === stepId);
        return `
          <li class="dissection-item correct">
            <strong>✅ Step ${idx + 1} (${escapeHtml(stepId)}): ${escapeHtml(opt ? opt.text : '')}</strong><br />
            ${escapeHtml(opt ? opt.explanation : '')}
          </li>
        `;
      }).join('');
    } else {
      itemsHtml = q.options.map((opt) => {
        const isRight = q.answer.includes(opt.id);
        const tag = isRight ? `✅ Option ${opt.id} (CORRECT)` : `❌ Option ${opt.id} (ELIMINATE)`;
        return `
          <li class="dissection-item ${isRight ? 'correct' : 'eliminate'}">
            <strong>${escapeHtml(tag)}:</strong> ${escapeHtml(opt.explanation)}
          </li>
        `;
      }).join('');
    }

    return `
      <div class="dissection-verdict">
        ${verdictHtml}
        <span class="muted-note">Your answer: <strong>${escapeHtml(formatAnswerDisplay(q, userAns))}</strong></span>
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
        btn.classList.add(isCorrectAnswer(q, s.answers[id]) ? 'correct' : 'incorrect');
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
    $('modal-submit').classList.add('hidden');
    $('modal-pause').classList.add('hidden');

    const s = state.session;
    const items = s.questionIds.map((id, idx) => {
      const q = state.bankById[id];
      const userAns = s.answers[id] || [];
      const correct = isCorrectAnswer(q, userAns);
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

    clearSavedSession();
    state.session = null;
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
        ${buildDissectionHtml(item.q, item.userAns)}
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

    $('study-domain').addEventListener('change', updateStudyMatchCount);
    $('study-type').addEventListener('change', updateStudyMatchCount);
    $('study-count').addEventListener('change', updateStudyMatchCount);

    $('btn-start-exam').addEventListener('click', () => {
      startSession({
        mode: 'exam',
        questions: state.bank,
        shuffle: $('exam-shuffle').checked
      });
    });

    $('btn-start-study').addEventListener('click', () => {
      let pool = getFilteredStudyQuestions();
      const shuffle = $('study-shuffle').checked;
      if (shuffle) pool = shuffleArray(pool);
      const cnt = $('study-count').value;
      if (cnt !== 'all') pool = pool.slice(0, Number(cnt));
      startSession({
        mode: 'study',
        questions: pool,
        shuffle: false,
        showHints: $('study-hints').checked
      });
    });

    $('btn-resume').addEventListener('click', () => {
      const saved = loadSavedSession();
      if (!saved) return;
      saved.paused = false;
      state.session = saved;
      openActiveSession();
    });

    $('btn-discard-saved').addEventListener('click', () => {
      clearSavedSession();
      renderHome();
    });

    $('btn-clear-history').addEventListener('click', () => {
      localStorage.removeItem(STORAGE_KEYS.HISTORY);
      renderHistory();
    });

    $('btn-toggle-hints').addEventListener('click', () => {
      if (!state.session || state.session.mode !== 'study') return;
      state.session.showHints = !state.session.showHints;
      saveSession();
      renderCurrentQuestion();
    });

    $('btn-flag').addEventListener('click', () => {
      const qId = state.session.questionIds[state.session.currentIndex];
      state.session.flagged[qId] = !state.session.flagged[qId];
      saveSession();
      renderCurrentQuestion();
      renderNavigator();
    });

    $('btn-check-answer').addEventListener('click', () => {
      const qId = state.session.questionIds[state.session.currentIndex];
      state.session.checked[qId] = true;
      resetQuestionTimer(true);
      saveSession();
      renderCurrentQuestion();
      renderNavigator();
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
        openSubmitModal();
      }
    });

    $('btn-finish-exam').addEventListener('click', openSubmitModal);
    $('btn-cancel-submit').addEventListener('click', () => $('modal-submit').classList.add('hidden'));
    $('btn-confirm-submit').addEventListener('click', finishSession);

    $('btn-exit-home').addEventListener('click', () => {
      saveSession();
      renderHome();
    });

    $('btn-pause-timer').addEventListener('click', () => {
      if (!state.session) return;
      state.session.paused = true;
      saveSession();
      $('modal-pause').classList.remove('hidden');
    });

    $('btn-resume-timer').addEventListener('click', () => {
      if (!state.session) return;
      state.session.paused = false;
      $('modal-pause').classList.add('hidden');
    });

    document.querySelectorAll('.nav-filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.navFilter = btn.dataset.filter;
        document.querySelectorAll('.nav-filter-btn').forEach((b) => b.classList.toggle('active', b === btn));
        renderNavigator();
      });
    });

    // Results actions
    $('btn-back-home').addEventListener('click', renderHome);
    $('btn-retry-missed').addEventListener('click', () => {
      const missed = state.lastResults.items.filter((i) => !i.correct).map((i) => i.q);
      if (missed.length) startSession({ mode: 'study', questions: missed, shuffle: true });
    });
    $('btn-retry-flagged').addEventListener('click', () => {
      const flagged = state.lastResults.items.filter((i) => i.flagged).map((i) => i.q);
      if (flagged.length) startSession({ mode: 'study', questions: flagged, shuffle: false });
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

    // Keyboard shortcuts while in active exam
    document.addEventListener('keydown', (e) => {
      if (!$('view-exam').classList.contains('active')) return;
      if (!$('modal-submit').classList.contains('hidden') || !$('modal-pause').classList.contains('hidden')) return;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;

      if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'n') {
        $('btn-next').click();
      } else if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'p') {
        $('btn-prev').click();
      } else if (e.key.toLowerCase() === 'f') {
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

  // ---------- Boot ----------
  async function init() {
    initTheme();
    initUpdateHistory();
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
      state.bank = questions;
      state.bankById = {};
      questions.forEach((q) => { state.bankById[q.id] = q; });
      renderHome();
    } catch (err) {
      $('error-message').textContent = `Failed to load data/questions.json (${err.message}). If opening locally, serve the folder over HTTP (e.g., python3 -m http.server) or view it on GitHub Pages.`;
      showView('view-error');
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
