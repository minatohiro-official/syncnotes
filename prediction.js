/* Personal completion: no network calls, no replacement without an explicit choice. */
(function (root) {
  'use strict';
  const LIMIT = 6000;
  const MAX_TEXT = 200000;
  const fold = (value) => value.toLocaleLowerCase('ja');
  const segmenter = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('ja', { granularity: 'word' }) : null;

  function phrases(text) {
    const result = new Map();
    const add = (raw) => {
      const value = raw.trim();
      if (value.length < 2 || value.length > 80 || !/\p{L}/u.test(value)) return;
      if (/https?:\/\/|@|\d{5}/.test(value)) return;
      result.set(value, (result.get(value) || 0) + 1);
    };
    for (const raw of text.split(/[\n。！？!?；;]+/u)) {
      const clause = raw.trim();
      if (!clause) continue;
      add(clause);
      if (!segmenter) {
        for (const word of clause.split(/[\s、，,：:]+/u)) if (word !== clause) add(word);
        continue;
      }
      const parts = Array.from(segmenter.segment(clause));
      // Each occurrence counts once per phrase, even when the whole clause is a word.
      const occurrences = new Set();
      for (let i = 0; i < parts.length; i++) {
        if (!parts[i].isWordLike) continue;
        let value = '';
        for (let j = i; j < Math.min(i + 6, parts.length); j++) {
          if (!parts[j].isWordLike && !/^\s+$/.test(parts[j].segment)) break;
          value += parts[j].segment;
          if (value.length > 48) break;
          if (!parts[j].isWordLike || value.trim() === clause) continue;
          const key = i + ':' + value.trim();
          if (!occurrences.has(key)) { add(value); occurrences.add(key); }
        }
      }
    }
    return result;
  }

  function buildDictionary(notes) {
    const counts = new Map();
    let remaining = MAX_TEXT;
    for (const note of notes) {
      if (remaining <= 0) break;
      const text = ((note.title || '') + '\n' + (note.content || '')).slice(0, remaining);
      remaining -= text.length;
      for (const [value, count] of phrases(text)) {
        // Bound the working set as well as the retained dictionary.
        if (counts.has(value) || counts.size < LIMIT * 3) counts.set(value, (counts.get(value) || 0) + count);
      }
    }
    return Array.from(counts, ([text, count]) => ({ text, count }))
      .filter((item) => item.count >= 2)
      .sort((a, b) => b.count - a.count || b.text.length - a.text.length)
      .slice(0, LIMIT);
  }

  function suggest(dictionary, history, value, start, end) {
    if (start !== end || start < 2) return [];
    const before = value.slice(0, start);
    const tail = before.split(/[\n。！？!?\t]+/u).pop().slice(-48);
    const candidates = new Map(dictionary.map((item) => [item.text, item]));
    Object.entries(history || {}).forEach(([text, used]) => {
      if (text.length >= 2 && text.length <= 80 && Number.isFinite(used) && used > 0) {
        candidates.set(text, { text, count: candidates.get(text)?.count || 0, used });
      }
    });
    const matches = [];
    for (const item of candidates.values()) {
      const normalized = fold(item.text);
      for (let length = Math.min(tail.length, item.text.length - 1); length >= 2; length--) {
        const prefix = tail.slice(-length);
        if (!normalized.startsWith(fold(prefix))) continue;
        // Do not complete a partial English word from the middle of another word.
        const preceding = before[start - length - 1] || '';
        if (/[a-z0-9_]/i.test(preceding) && /^[a-z0-9_]/i.test(prefix)) continue;
        const used = history && Object.hasOwn(history, item.text) && Number.isFinite(history[item.text]) ? history[item.text] : 0;
        matches.push({ text: item.text, start: start - length, end,
          score: length * 100 + Math.log2(1 + item.count) * 8 + Math.log2(1 + used) * 20 + Math.min(item.text.length, 60) / 30 });
        break;
      }
    }
    const ranked = matches.sort((a, b) => b.score - a.score || a.text.localeCompare(b.text, 'ja'));
    const distinct = [];
    for (const match of ranked) {
      if (distinct.some((item) => item.text.startsWith(match.text) || match.text.startsWith(item.text))) continue;
      distinct.push(match);
      if (distinct.length === 3) break;
    }
    return distinct;
  }

  function attach({ inputs }) {
    let uid = null, dictionary = [], history = {}, enabled = true, composing = false;
    let active = null, matches = [], timer = null, corpus = [];
    const bars = inputs.map((input) => {
      const bar = document.createElement('div');
      bar.className = 'prediction-bar';
      bar.hidden = true;
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', 'よく使う言葉の候補');
      input.insertAdjacentElement(input.tagName === 'TEXTAREA' ? 'beforebegin' : 'afterend', bar);
      return bar;
    });
    const control = document.createElement('div');
    control.className = 'prediction-settings';
    const label = document.createElement('label');
    const toggle = document.createElement('input');
    toggle.type = 'checkbox'; toggle.checked = true;
    label.append(toggle, document.createTextNode(' よく使う言葉を候補に表示'));
    const help = document.createElement('p');
    help.textContent = 'メモ内で2回以上使った言葉を、先頭の2文字から補完。タップした候補ほど優先します。変換中は表示しません。利用履歴はこの端末・アカウントごとに保存します。';
    const reset = document.createElement('button');
    reset.type = 'button'; reset.textContent = '候補の利用履歴を消去';
    control.append(label, help, reset);
    const options = document.createElement('details');
    options.className = 'prediction-options'; options.hidden = true;
    const summary = document.createElement('summary');
    summary.textContent = '入力補助：オン';
    options.append(summary, control);
    inputs[0].insertAdjacentElement('beforebegin', options);
    const key = () => 'syncnotes-prediction-v1:' + uid;
    function save() {
      if (!uid) return;
      try { localStorage.setItem(key(), JSON.stringify({ enabled, history })); } catch (_) { /* Memory-only fallback. */ }
    }
    function hide() { bars.forEach((bar) => { bar.hidden = true; bar.replaceChildren(); }); matches = []; }
    function refresh() {
      hide();
      if (!uid || !enabled || composing || !active || document.activeElement !== active || active.style.display === 'none') return;
      matches = suggest(dictionary, history, active.value, active.selectionStart, active.selectionEnd);
      const bar = bars[inputs.indexOf(active)];
      if (!matches.length) return;
      const caption = document.createElement('span'); caption.textContent = 'よく使う言葉';
      caption.className = 'prediction-caption'; bar.append(caption);
      matches.forEach((match) => {
        const button = document.createElement('button'); button.type = 'button';
        button.textContent = match.text; button.title = match.text;
        button.setAttribute('aria-label', match.text + ' を入力');
        // Keep the textarea focused so its existing blur-to-preview handler does not run.
        button.addEventListener('pointerdown', (event) => event.preventDefault());
        button.addEventListener('click', () => {
          const input = active;
          if (!input || composing || input.value.slice(match.start, match.end).toLocaleLowerCase('ja') !== match.text.slice(0, match.end - match.start).toLocaleLowerCase('ja')) return;
          input.focus();
          input.setRangeText(match.text, match.start, match.end, 'end');
          const previous = Object.hasOwn(history, match.text) && Number.isFinite(history[match.text]) ? history[match.text] : 0;
          history[match.text] = Math.min(10000, previous + 1);
          history = Object.fromEntries(Object.entries(history).sort((a, b) => b[1] - a[1]).slice(0, 500));
          save(); hide();
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        bar.append(button);
      });
      bar.hidden = false;
    }
    bars.forEach((bar, index) => {
      bar.addEventListener('focusout', () => {
        setTimeout(() => {
          if (!bar.contains(document.activeElement) && document.activeElement !== inputs[index]) {
            hide(); inputs[index].dispatchEvent(new Event('blur'));
          }
        }, 0);
      });
    });
    inputs.forEach((input) => {
      input.addEventListener('focus', () => { active = input; refresh(); });
      input.addEventListener('input', (event) => { if (!event.isComposing) refresh(); });
      input.addEventListener('compositionstart', () => { composing = true; hide(); });
      input.addEventListener('compositionend', () => { composing = false; refresh(); });
      input.addEventListener('click', refresh);
      input.addEventListener('keyup', (event) => { if (event.key !== 'Escape' && !event.isComposing) refresh(); });
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') hide();
        // Enter/Tab remain native: never steal IME confirmation, newline or focus navigation.
      });
      input.addEventListener('blur', (event) => {
        const bar = bars[inputs.indexOf(input)];
        if (!bar.contains(event.relatedTarget)) hide();
      });
    });
    toggle.addEventListener('change', () => { enabled = toggle.checked; summary.textContent = '入力補助：' + (enabled ? 'オン' : 'オフ'); save(); refresh(); });
    reset.addEventListener('click', () => {
      if (!confirm('候補を選んだ履歴を消去しますか？ メモから見つかる言葉は引き続き候補になります。')) return;
      history = {}; save(); hide();
    });
    return {
      hide,
      setEditing(editing) { options.hidden = !editing; options.open = false; hide(); },
      setUser(nextUid) {
        clearTimeout(timer); uid = nextUid; corpus = []; dictionary = []; history = {}; enabled = true; composing = false; active = null; hide();
        if (uid) {
          try {
            const stored = JSON.parse(localStorage.getItem(key()) || '{}');
            enabled = stored.enabled !== false;
            history = Object.fromEntries(Object.entries(stored.history || {}).filter(([text, count]) => text.length <= 80 && Number.isFinite(count) && count > 0).slice(0, 500));
          } catch (_) { /* Corrupt or unavailable storage does not block editing. */ }
        }
        toggle.checked = enabled;
        summary.textContent = '入力補助：' + (enabled ? 'オン' : 'オフ');
      },
      observe(notes) {
        corpus = notes;
        clearTimeout(timer);
        timer = setTimeout(() => { dictionary = buildDictionary(corpus); refresh(); }, 600);
      },
    };
  }
  const api = { phrases, buildDictionary, suggest, attach };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SyncNotesPrediction = api;
})(typeof window === 'undefined' ? globalThis : window);
