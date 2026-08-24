// Bridge for receiving notes from app-lab7/web-apps
(() => {
  const ALLOWED_ORIGINS = new Set([
    'https://app-lab7.github.io',
    'https://harmonious-nasturtium-2838aa.netlify.app'
  ]);

  let pendingPayload = null;
  let saving = false;

  async function saveIncoming(payload) {
    if (!payload || saving) return false;
    if (!window._notesRef) {
      pendingPayload = payload;
      return false;
    }

    const title = String(payload.title || '文書エディター').trim().slice(0, 200) || '文書エディター';
    const content = String(payload.content || '').trim();
    if (!content) return false;

    saving = true;
    try {
      const now = firebase.firestore.FieldValue.serverTimestamp();
      const docRef = await window._notesRef.add({
        title,
        content,
        tags: ['文書エディター'],
        createdAt: now,
        updatedAt: now,
      });

      // app.js のグローバル変数・関数を利用して、保存したメモをそのまま開く
      try {
        currentNoteId = docRef.id;
        if (typeof renderEditor === 'function') renderEditor();
        if (window.innerWidth <= 720 && typeof appContainer !== 'undefined') {
          appContainer.classList.add('show-editor');
        }
      } catch (_) {}

      if (typeof syncStatusEl !== 'undefined' && syncStatusEl) {
        syncStatusEl.textContent = '文書を受信しました';
      }
      window.parent?.postMessage({ type: 'syncnotes-import-result', ok: true, id: docRef.id }, '*');
      return true;
    } catch (err) {
      console.error('SyncNotes bridge save failed', err);
      window.parent?.postMessage({ type: 'syncnotes-import-result', ok: false, error: err.message || String(err) }, '*');
      return false;
    } finally {
      saving = false;
    }
  }

  window.addEventListener('message', (event) => {
    if (!ALLOWED_ORIGINS.has(event.origin)) return;
    const data = event.data;
    if (!data || data.type !== 'syncnotes-import') return;
    pendingPayload = data.payload || null;
    saveIncoming(pendingPayload);
  });

  // 認証後に notesRef が準備されるまで待つ
  const timer = setInterval(() => {
    if (window._notesRef && pendingPayload && !saving) {
      const p = pendingPayload;
      pendingPayload = null;
      saveIncoming(p);
    }
  }, 800);

  window.addEventListener('beforeunload', () => clearInterval(timer));
})();
