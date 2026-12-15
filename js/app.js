import { store, todayKey } from './store.js';
import { buildFeedQueue, getMasteryLevel, Rating, formatInterval, State } from './fsrs.js';
import { explainCardWithAI, generateCardsWithAI, generateHintWithAI } from './ai.js';
import { icon } from './icons.js';
import { SketchPad } from './sketch.js';
import {
  parseAnkiBridgeMarkdown,
  parseTsvOrCsv,
  exportCardsToAnkiTsv,
  downloadTextFile,
} from './importer.js';

// ==================== UI STATE ====================
let currentView = 'feed';
let feedFilter = { areaId: 'all', deckId: 'all', tag: 'all', onlyDue: false, onlyFavorites: false };
let selectedLibraryAreaId = null;
let selectedLibraryDeckId = null;
let currentStudioTab = 'ai-gen';
let activeAiCardId = null;
let activeFeedCardId = null;
const aiBusyCardIds = new Set();
let activeSketchCardId = null;
let sketchPad = null;
let heatmapMonthOffset = 0;
let cardViewStartMs = Date.now();
const revealedCardIds = new Set();
const hintMap = new Map(); // cardId -> hint text
const answeredQuizMap = new Map(); // cardId -> selectedOptionIndex

function haptic(ms = 12) {
  if (navigator.vibrate) {
    try {
      navigator.vibrate(ms);
    } catch {}
  }
}

// ==================== HELPERS ====================
function escapeHtml(str = '') {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderMathAndFormatting(rawText = '') {
  let html = escapeHtml(rawText);
  // Headings (### / ##) and horizontal rules (---)
  html = html.replace(/^#{2,3}\s+(.+)$/gm, '<h4>$1</h4>');
  html = html.replace(/^---$/gm, '<hr>');
  // Inline code `...`
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Bold **...**
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Italic *...*
  html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');

  // Render \[ ... \] display math and \( ... \) inline math with KaTeX if loaded
  if (window.katex) {
    html = html.replace(/\\\[([\s\S]+?)\\\]/g, (_, tex) => {
      try {
        const unescaped = tex
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&amp;/g, '&');
        return window.katex.renderToString(unescaped, { throwOnError: false, displayMode: true });
      } catch {
        return `\\[${tex}\\]`;
      }
    });
    html = html.replace(/\\\((.+?)\\\)/g, (_, tex) => {
      try {
        const unescaped = tex
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&amp;/g, '&');
        return window.katex.renderToString(unescaped, { throwOnError: false });
      } catch {
        return `\\(${tex}\\)`;
      }
    });
  }
  return html;
}

function renderClozeFront(rawText = '', isRevealed = false) {
  let html = escapeHtml(rawText);
  html = html.replace(/\{\{c\d+::(.+?)(?:::([^}]+))?\}\}/g, (_, answer, hint) => {
    if (isRevealed) {
      return `<span class="cloze-revealed">${renderMathAndFormatting(answer)}</span>`;
    }
    return `<span class="cloze-blank">${hint ? escapeHtml(hint) : '...'}</span>`;
  });
  // Also render math outside cloze
  if (window.katex) {
    html = html.replace(/\\\((.+?)\\\)/g, (_, tex) => {
      try {
        const unescaped = tex.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
        return window.katex.renderToString(unescaped, { throwOnError: false });
      } catch {
        return `\\(${tex}\\)`;
      }
    });
  }
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  return html;
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.add('hidden'), 2600);
}

function speakText(text) {
  if (!('speechSynthesis' in window)) {
    showToast('Tu navegador no soporta lectura en voz.');
    return;
  }
  window.speechSynthesis.cancel();
  const clean = text.replace(/\\\(.*?\\\)/g, 'fórmula').replace(/\{\{c\d+::(.*?)\}\}/g, '$1').replace(/[*_`]/g, '');
  const utter = new SpeechSynthesisUtterance(clean);
  utter.lang = 'es-ES';
  utter.rate = 1.02;
  window.speechSynthesis.speak(utter);
}

// ==================== NAVIGATION ====================
function switchView(viewName) {
  currentView = viewName;
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('view-active'));
  document.getElementById(`view-${viewName}`).classList.add('view-active');

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });

  if (viewName === 'feed') renderFeed();
  if (viewName === 'library') renderLibrary();
  if (viewName === 'progress') renderProgress();
  if (viewName === 'studio') renderStudio();
}

// ==================== FEED ANTI-SCROLL ====================
function getUpcomingExamDeckIds() {
  const now = Date.now();
  const sevenDays = 7 * 86400000;
  const ids = new Set();
  for (const d of store.state.decks) {
    if (!d.examDate) continue;
    const t = new Date(d.examDate).getTime();
    if (t >= now - 86400000 && t <= now + sevenDays) {
      ids.add(d.id);
    }
  }
  return ids;
}

function renderFeedHud(dueCount) {
  const streakInfo = store.getStreakInfo();
  const goal = store.state.settings.dailyGoal || 25;
  const pct = Math.min(100, Math.round((streakInfo.todayReviews / goal) * 100));

  document.getElementById('hud-due-count').textContent = dueCount;
  document.getElementById('hud-today-count').textContent = streakInfo.todayReviews;
  document.getElementById('hud-goal-count').textContent = goal;
  document.getElementById('hud-streak-days').textContent = streakInfo.streak;
  document.getElementById('hud-progress-fill').style.width = `${pct}%`;

  const undoBtn = document.getElementById('hud-undo-btn');
  if (undoBtn) undoBtn.classList.toggle('hidden', !store.canUndo());

  const filterBtn = document.getElementById('hud-filter-btn');
  if (filterBtn) {
    const hasFilter =
      feedFilter.onlyDue || feedFilter.onlyFavorites || feedFilter.tag !== 'all' || feedFilter.deckId !== 'all';
    filterBtn.classList.toggle('active', hasFilter);
  }

  const statsEl = document.getElementById('hud-deck-stats');
  if (statsEl) {
    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    const endMs = endOfToday.getTime();
    const scopedCards = store.state.cards.filter((c) => {
      if (feedFilter.deckId !== 'all' && c.deckId !== feedFilter.deckId) return false;
      if (feedFilter.areaId !== 'all' && c.areaId !== feedFilter.areaId) return false;
      if (feedFilter.tag !== 'all' && !(c.tags || []).includes(feedFilter.tag)) return false;
      if (feedFilter.onlyFavorites && !c.favorite) return false;
      return true;
    });
    let nuevas = 0;
    let hoy = 0;
    let proceso = 0;
    let dominadas = 0;
    for (const c of scopedCards) {
      const m = getMasteryLevel(c);
      if (m === 'new') {
        nuevas += 1;
      } else if (m === 'mastered') {
        dominadas += 1;
      } else if (c.fsrs && (c.fsrs.state === State.Learning || c.fsrs.state === State.Relearning || c.fsrs.due <= endMs)) {
        hoy += 1;
      } else {
        proceso += 1;
      }
    }
    statsEl.innerHTML = `
      <span class="deck-stat-pill" title="Tarjetas nuevas sin estudiar"><span class="deck-stat-dot" style="background:#38bdf8;"></span>${nuevas} nuevas</span>
      <span class="deck-stat-pill" title="Para repasar hoy mismo"><span class="deck-stat-dot" style="background:#fb923c;"></span>${hoy} hoy</span>
      <span class="deck-stat-pill" title="En proceso de consolidación"><span class="deck-stat-dot" style="background:#a3e635;"></span>${proceso} en proceso</span>
      <span class="deck-stat-pill" title="Tarjetas dominadas (estabilidad ≥ 21d)"><span class="deck-stat-dot" style="background:#34d399;"></span>${dominadas} dominadas</span>
    `;
  }

  const pillsEl = document.getElementById('feed-area-pills');
  const areas = store.state.areas;
  const pillsHtml = [
    `<button class="filter-pill ${feedFilter.areaId === 'all' && feedFilter.deckId === 'all' ? 'active' : ''}" data-area="all">${icon('flame', { size: 14 })} Para ti</button>`,
    ...areas.map((a) => {
      const shortName = a.id === 'negocio' ? 'ON RAD4R' : a.name.split(/[\s,]+/)[0];
      return `<button class="filter-pill ${feedFilter.areaId === a.id && feedFilter.deckId === 'all' ? 'active' : ''}" data-area="${a.id}">${icon(a.icon, { size: 14 })} ${escapeHtml(shortName)}</button>`;
    }),
  ].join('');
  pillsEl.innerHTML = pillsHtml;

  pillsEl.querySelectorAll('.filter-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      feedFilter = { ...feedFilter, areaId: btn.dataset.area, deckId: 'all' };
      renderFeed();
    });
  });
}

function renderFeed() {
  const { queue, dueCount, newCount } = buildFeedQueue(store.state.cards, {
    ...feedFilter,
    examDeckIds: getUpcomingExamDeckIds(),
    fsrs: store.fsrs,
  });

  renderFeedHud(dueCount + newCount);
  const scroller = document.getElementById('feed-scroller');

  if (queue.length === 0) {
    scroller.innerHTML = `
      <div class="feed-slide">
        <div class="empty-state">
          <div style="margin-bottom:12px;color:var(--accent);">${icon('check', { size: 42 })}</div>
          <h2>¡No hay tarjetas en este filtro!</h2>
          <p>Puedes cambiar de área arriba o generar tarjetas nuevas en segundos en <strong>Crear / IA</strong>.</p>
          <button class="btn-primary" style="max-width:240px;margin:16px auto 0;display:inline-flex;align-items:center;justify-content:center;gap:8px;" id="empty-go-studio">${icon('sparkles', { size: 16 })} Crear tarjetas ahora</button>
          <button class="btn-secondary" style="max-width:240px;margin:10px auto 0;display:inline-flex;align-items:center;justify-content:center;gap:8px;" id="empty-clear-ai-chats">${icon('trash', { size: 15 })} Limpiar chats IA del mazo</button>
        </div>
      </div>`;
    document.getElementById('empty-go-studio')?.addEventListener('click', () => switchView('studio'));
    document.getElementById('empty-clear-ai-chats')?.addEventListener('click', () => {
      const n = store.clearAiHistoryForFilter({ areaId: feedFilter.areaId, deckId: feedFilter.deckId });
      showToast(n > 0 ? `Se limpiaron chats IA de ${n} tarjetas` : 'No había chats IA guardados aquí');
    });
    return;
  }

  let activeIdx = activeFeedCardId ? queue.findIndex((c) => c.id === activeFeedCardId) : 0;
  if (activeIdx < 0 || activeIdx >= queue.length) activeIdx = 0;
  const activeCard = queue[activeIdx];
  activeFeedCardId = activeCard.id;

  scroller.innerHTML = renderFeedSlide(activeCard, activeIdx, queue.length);
  cardViewStartMs = Date.now();
  bindFeedEvents(scroller, queue);
}

function renderFeedSlide(card, idx, totalCount = 1) {
  const area = store.getArea(card.areaId) || { name: 'General', icon: 'folder', color: '#84cc16' };
  const deck = store.getDeck(card.deckId) || { name: 'General', icon: 'book' };
  const mastery = getMasteryLevel(card);
  const masteryLabels = {
    new: 'Nueva',
    learning: 'Aprendiendo',
    young: 'Joven',
    mastered: 'Dominada',
  };

  const isRevealed = revealedCardIds.has(card.id);
  const intervals = store.fsrs.previewAll(card);

  const frontHtml =
    card.type === 'cloze'
      ? renderClozeFront(card.front, isRevealed)
      : renderMathAndFormatting(card.front);

  const quizHtml = '';

  const tagsHtml = (card.tags || []).map((t) => `<span class="tag-chip">#${escapeHtml(t)}</span>`).join('');
  const imgBackHtml = card.imageDataUrl
    ? `<div class="card-answer-img-wrap"><img class="card-answer-img" src="${escapeHtml(card.imageDataUrl)}" alt="Imagen de apoyo" data-zoom-img /></div>`
    : '';
  const sketchBackHtml = card.sketchDataUrl
    ? `<div class="card-sketch-preview"><img src="${card.sketchDataUrl}" alt="Recuerdo visual guardado" /></div>`
    : '';

  const isScheduledAhead = card.fsrs && card.fsrs.state !== State.New && card.fsrs.due > Date.now();
  const aheadLabel = isScheduledAhead ? ` · ${formatInterval((card.fsrs.due - Date.now()) / 60000)}` : '';

  return `
    <article class="feed-slide" data-card-id="${card.id}" data-slide-idx="${idx}">
      <div class="slide-meta-row">
        <div class="deck-breadcrumb" style="border-color: ${area.color}44">
          <span style="color:${area.color};display:inline-flex;">${icon(area.icon, { size: 14 })}</span>
          <span>${escapeHtml(deck.name)}</span>
        </div>
        <div style="display:flex;align-items:center;gap:6px;">
          <div class="card-nav-stepper">
            <button class="card-nav-btn" data-nav-prev ${idx <= 0 ? 'disabled' : ''} title="Tarjeta anterior">‹</button>
            <span>${idx + 1}/${totalCount}</span>
            <button class="card-nav-btn" data-nav-next ${idx >= totalCount - 1 ? 'disabled' : ''} title="Siguiente tarjeta">›</button>
          </div>
          <button class="mastery-badge mastery-${mastery}" data-fsrs-inspect="${card.id}" title="Ver estado de repetición espaciada">
            ${masteryLabels[mastery]}${aheadLabel}
          </button>
        </div>
      </div>

      <div class="slide-stage">
        <div class="flashcard-surface" data-reveal-card="${card.id}">
          <div>
            ${tagsHtml ? `<div class="card-tags-row">${tagsHtml}</div>` : ''}
          </div>

          <div class="card-front-wrap">
            <div class="card-front-text">${frontHtml}</div>
            ${quizHtml}
            ${
              !isRevealed && hintMap.has(card.id)
                ? `<div class="card-hint-box"><strong>Pista:</strong> ${renderMathAndFormatting(hintMap.get(card.id))}</div>`
                : ''
            }
          </div>

          ${
            isRevealed
              ? `<div class="card-back-wrap">
                   <div class="card-divider"></div>
                   <div class="card-back-label">Respuesta / Nota</div>
                   <div class="card-back-text">${renderMathAndFormatting(card.back || 'Completado')}</div>
                   ${imgBackHtml}
                   ${sketchBackHtml}
                 </div>`
              : `<div class="tap-hint">Toca la tarjeta para revelar</div>`
          }
        </div>

        <aside class="action-rail">
          <button class="rail-btn ${card.favorite ? 'fav-active' : ''}" data-fav="${card.id}" title="Favorita">
            <span class="rail-icon">${icon('star', { size: 18, filled: card.favorite })}</span>
            <span class="rail-label">Fav</span>
          </button>
          <button class="rail-btn ${card.sketchDataUrl ? 'fav-active' : ''}" data-sketch-open="${card.id}" title="Apunte / Dibujo">
            <span class="rail-icon">${icon('pen', { size: 18 })}</span>
            <span class="rail-label">Dibujo</span>
          </button>
          <button class="rail-btn" data-ai-open="${card.id}" title="Explicar con IA">
            <span class="rail-icon">${icon('sparkles', { size: 18 })}</span>
            <span class="rail-label">IA</span>
          </button>
          <button class="rail-btn" data-edit-card="${card.id}" title="Editar tarjeta">
            <span class="rail-icon">${icon('edit', { size: 18 })}</span>
            <span class="rail-label">Editar</span>
          </button>
          <button class="rail-btn" data-speak="${card.id}" title="Leer en voz alta">
            <span class="rail-icon">${icon('volume', { size: 18 })}</span>
            <span class="rail-label">Audio</span>
          </button>
        </aside>
      </div>

      <div class="slide-dock">
        ${
          !isRevealed
            ? `<div class="reveal-actions-row">
                 <button class="btn-hint" data-hint-btn="${card.id}">${icon('lightbulb', { size: 17 })} Pista</button>
                 <button class="btn-reveal" data-reveal-btn="${card.id}">${icon('eye', { size: 18 })} Mostrar respuesta</button>
               </div>`
            : `<div class="rating-grid">
                 <button class="rate-btn rate-again" data-rate-card="${card.id}" data-rating="${Rating.Again}">
                   <span class="rate-time">${intervals[Rating.Again].label}</span>
                   <span class="rate-label">Otra vez</span>
                 </button>
                 <button class="rate-btn rate-hard" data-rate-card="${card.id}" data-rating="${Rating.Hard}">
                   <span class="rate-time">${intervals[Rating.Hard].label}</span>
                   <span class="rate-label">Difícil</span>
                 </button>
                 <button class="rate-btn rate-good" data-rate-card="${card.id}" data-rating="${Rating.Good}">
                   <span class="rate-time">${intervals[Rating.Good].label}</span>
                   <span class="rate-label">OK</span>
                 </button>
                 <button class="rate-btn rate-easy" data-rate-card="${card.id}" data-rating="${Rating.Easy}">
                   <span class="rate-time">${intervals[Rating.Easy].label}</span>
                   <span class="rate-label">Fácil</span>
                 </button>
               </div>
               <button class="ai-bar-btn" data-ai-open="${card.id}">${icon('sparkles', { size: 15 })} Ayuda de la IA (explicación, ejemplo o quiz)</button>`
        }
      </div>
    </article>`;
}

function bindFeedEvents(scroller, queue) {
  const revealCard = (cardId) => {
    if (revealedCardIds.has(cardId)) return;
    haptic(10);
    revealedCardIds.add(cardId);
    const slide = scroller.querySelector(`[data-card-id="${cardId}"]`);
    const card = queue.find((c) => c.id === cardId);
    if (slide && card) {
      const idx = Number(slide.dataset.slideIdx);
      slide.outerHTML = renderFeedSlide(card, idx, queue.length);
      bindSlideListeners(scroller.querySelector(`[data-card-id="${cardId}"]`), queue);
    }
  };

  const bindSlideListeners = (slideEl) => {
    if (!slideEl) return;

    slideEl.querySelector('[data-reveal-card]')?.addEventListener('click', (e) => {
      if (e.target.closest('.quiz-opt-btn')) return;
      revealCard(slideEl.dataset.cardId);
    });

    slideEl.querySelector('[data-nav-prev]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = Number(slideEl.dataset.slideIdx);
      if (idx > 0 && queue[idx - 1]) {
        haptic(8);
        activeFeedCardId = queue[idx - 1].id;
        renderFeed();
      }
    });

    slideEl.querySelector('[data-nav-next]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = Number(slideEl.dataset.slideIdx);
      if (idx < queue.length - 1 && queue[idx + 1]) {
        haptic(8);
        activeFeedCardId = queue[idx + 1].id;
        renderFeed();
      }
    });

    slideEl.querySelector('[data-zoom-img]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const src = e.currentTarget.getAttribute('src');
      if (src) {
        openModal('Imagen de apoyo', `<div style="text-align:center;"><img src="${escapeHtml(src)}" style="max-width:100%;max-height:72vh;border-radius:12px;" /></div>`);
      }
    });

    slideEl.querySelector('[data-reveal-btn]')?.addEventListener('click', () => {
      revealCard(slideEl.dataset.cardId);
    });

    slideEl.querySelector('[data-hint-btn]')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      haptic(8);
      const cid = slideEl.dataset.cardId;
      const card = queue.find((c) => c.id === cid);
      if (!card) return;

      const rerender = () => {
        const cur = scroller.querySelector(`[data-card-id="${cid}"]`);
        if (!cur) return;
        cur.outerHTML = renderFeedSlide(card, Number(cur.dataset.slideIdx), queue.length);
        bindSlideListeners(scroller.querySelector(`[data-card-id="${cid}"]`));
      };
      if (hintMap.has(cid)) {
        hintMap.delete(cid); // alternar: ocultar
        rerender();
        return;
      }
      if (card.hint) {
        hintMap.set(cid, card.hint);
        rerender();
        return;
      }
      let newHint = null;
      const btn = slideEl.querySelector('[data-hint-btn]');
      if (store.state.settings.geminiApiKey) {
        btn.disabled = true;
        btn.textContent = 'Pensando...';
        try {
          const raw = await Promise.race([
            generateHintWithAI({ apiKey: store.state.settings.geminiApiKey, model: store.state.settings.geminiModel, card }),
            new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 12000)),
          ]);
          newHint = String(raw || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
        } catch {
          newHint = null;
        }
      }
      if (!newHint) newHint = buildLocalHint(card);
      hintMap.set(cid, newHint);
      rerender();
      try { card.hint = newHint; store.updateCard(cid, { hint: newHint }); } catch {}
    });

    slideEl.querySelectorAll('[data-quiz-card]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        haptic(12);
        const cid = btn.dataset.quizCard;
        answeredQuizMap.set(cid, Number(btn.dataset.opt));
        revealedCardIds.add(cid);
        const card = queue.find((c) => c.id === cid);
        const idx = Number(slideEl.dataset.slideIdx);
        slideEl.outerHTML = renderFeedSlide(card, idx, queue.length);
        bindSlideListeners(scroller.querySelector(`[data-card-id="${cid}"]`));
      });
    });

    slideEl.querySelector('[data-fav]')?.addEventListener('click', () => {
      haptic(8);
      const cid = slideEl.dataset.cardId;
      store.toggleFavorite(cid);
      const card = store.state.cards.find((c) => c.id === cid);
      const btn = slideEl.querySelector('[data-fav]');
      btn.classList.toggle('fav-active', card.favorite);
      btn.querySelector('.rail-icon').innerHTML = icon('star', { size: 18, filled: card.favorite });
    });

    slideEl.querySelector('[data-fsrs-inspect]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openFsrsInspectorModal(slideEl.dataset.cardId);
    });

    slideEl.querySelector('[data-sketch-open]')?.addEventListener('click', () => {
      openSketchSheet(slideEl.dataset.cardId);
    });

    slideEl.querySelector('[data-edit-card]')?.addEventListener('click', () => {
      openEditCardModal(slideEl.dataset.cardId);
    });

    slideEl.querySelectorAll('[data-ai-open]').forEach((btn) => {
      btn.addEventListener('click', () => openAiSheet(btn.dataset.aiOpen));
    });

    slideEl.querySelector('[data-speak]')?.addEventListener('click', () => {
      const card = queue.find((c) => c.id === slideEl.dataset.cardId);
      if (card) speakText(`${card.front}. ${revealedCardIds.has(card.id) ? card.back : ''}`);
    });

    slideEl.querySelectorAll('[data-rate-card]').forEach((btn) => {
      btn.addEventListener('click', () => {
        haptic(16);
        const cid = btn.dataset.rateCard;
        const rating = Number(btn.dataset.rating);
        const elapsed = Math.round((Date.now() - cardViewStartMs) / 1000);
        const res = store.reviewCard(cid, rating, elapsed);
        revealedCardIds.delete(cid);
        answeredQuizMap.delete(cid);
        cardViewStartMs = Date.now();

        if (res) {
          showToast(`Programada ${res.label} · +${rating >= 3 ? 15 : 8} XP`);
        }

        const idx = Number(slideEl.dataset.slideIdx);
        const nextCard = queue[idx + 1] || queue[0];
        const updatedCard = store.state.cards.find((c) => c.id === cid);
        if (updatedCard && store.state.settings.autoScrollOnRate && nextCard && nextCard.id !== cid) {
          slideEl.outerHTML = renderFeedSlide(updatedCard, idx, queue.length);
          activeFeedCardId = nextCard.id;
          setTimeout(() => {
            if (currentView === 'feed') renderFeed();
          }, 260);
        } else {
          activeFeedCardId = nextCard?.id || null;
          renderFeed();
        }
      });
    });
  };

  scroller.querySelectorAll('.feed-slide').forEach(bindSlideListeners);
}

// ==================== LIBRARY VIEW ====================
function renderLibrary(searchQuery = '') {
  const container = document.getElementById('library-content');

  // Level 3: Inside a specific Deck -> show card list + search + exam planner
  if (selectedLibraryAreaId && selectedLibraryDeckId) {
    const area = store.getArea(selectedLibraryAreaId);
    const deck = store.getDeck(selectedLibraryDeckId);
    if (!area || !deck) {
      selectedLibraryDeckId = null;
      renderLibrary();
      return;
    }
    const q = searchQuery.trim().toLowerCase();
    const deckCards = store.state.cards.filter((c) => {
      if (c.deckId !== deck.id) return false;
      if (!q) return true;
      return (
        (c.front || '').toLowerCase().includes(q) ||
        (c.back || '').toLowerCase().includes(q) ||
        (c.tags || []).some((t) => t.toLowerCase().includes(q))
      );
    });

    container.innerHTML = `
      <button class="back-link-btn" id="deck-back-btn">${icon('arrowLeft', { size: 15 })} ${escapeHtml(area.name)}</button>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px;">
        <div>
          <h2 style="margin:0;font-size:19px;display:flex;align-items:center;gap:8px;"><span style="color:${area.color};display:inline-flex;">${icon(deck.icon, { size: 20 })}</span> ${escapeHtml(deck.name)}</h2>
          ${deck.examDate ? `<span class="exam-badge">${icon('calendar', { size: 12 })} Examen: ${deck.examDate}</span>` : ''}
        </div>
        <button class="icon-btn" id="btn-set-exam" title="Planificar examen">${icon('calendar', { size: 14 })} Examen</button>
      </div>
      <div style="display:flex;gap:8px;margin-bottom:14px;">
        <button class="btn-primary" style="flex:1;display:flex;align-items:center;justify-content:center;gap:8px;" id="btn-study-this-deck">${icon('zap', { size: 16 })} Estudiar mazo</button>
        <button class="btn-secondary" style="width:auto;padding:0 14px;display:flex;align-items:center;gap:6px;font-size:13px;" id="btn-quiz-deck" title="Modo Quiz extra para probar el mazo">${icon('sparkles', { size: 14 })} Quiz</button>
        <button class="btn-secondary" style="width:auto;padding:0 12px;display:flex;align-items:center;gap:6px;font-size:12px;" id="btn-clear-deck-ai" title="Limpiar chats IA al completar el mazo">${icon('trash', { size: 14 })} Chats</button>
      </div>
      <div class="form-group" style="position:relative;">
        <input type="text" class="form-input" id="deck-card-search" value="${escapeHtml(searchQuery)}" placeholder="Buscar tarjeta o etiqueta..." style="padding-left:36px;" />
        <span style="position:absolute;left:12px;top:50%;transform:translateY(-50%);color:var(--text-dim);pointer-events:none;">${icon('search', { size: 15 })}</span>
      </div>
      <div id="deck-cards-list">
        ${
          deckCards.length === 0
            ? `<p class="empty-state">No hay tarjetas${q ? ' que coincidan' : ' en este mazo todavía'}.</p>`
            : deckCards
                .map(
                  (c) => `
                  <div class="deck-card-item">
                    <div class="deck-card-text">
                      <div class="deck-card-front">${escapeHtml(c.front)}</div>
                      <div class="deck-card-back">${escapeHtml(c.back || 'Cloze')}</div>
                    </div>
                    <button class="icon-circle-btn" data-lib-edit="${c.id}" title="Editar">${icon('edit', { size: 14 })}</button>
                  </div>`
                )
                .join('')
        }
      </div>`;

    document.getElementById('deck-back-btn').addEventListener('click', () => {
      selectedLibraryDeckId = null;
      renderLibrary();
    });
    document.getElementById('btn-quiz-deck')?.addEventListener('click', () => openDeckQuizModal(deck.id));
    document.getElementById('btn-clear-deck-ai')?.addEventListener('click', () => {
      const n = store.clearAiHistoryForFilter({ deckId: deck.id });
      showToast(n > 0 ? `Chats IA limpiados (${n} tarjetas)` : 'Este mazo no tiene chats IA');
    });
    document.getElementById('btn-study-this-deck').addEventListener('click', () => {
      feedFilter = { ...feedFilter, areaId: area.id, deckId: deck.id };
      switchView('feed');
    });
    document.getElementById('btn-set-exam').addEventListener('click', () => openExamDateModal(deck.id));
    document.getElementById('deck-card-search').addEventListener('input', (e) => {
      renderLibrary(e.target.value);
      const inp = document.getElementById('deck-card-search');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    });
    container.querySelectorAll('[data-lib-edit]').forEach((btn) => {
      btn.addEventListener('click', () => openEditCardModal(btn.dataset.libEdit));
    });
    return;
  }

  // Level 2: Inside an Area -> show Decks
  if (selectedLibraryAreaId) {
    const area = store.getArea(selectedLibraryAreaId);
    if (!area) {
      selectedLibraryAreaId = null;
      renderLibrary();
      return;
    }
    const decks = store.state.decks.filter((d) => d.areaId === area.id);
    container.innerHTML = `
      <button class="back-link-btn" id="lib-back-btn">${icon('arrowLeft', { size: 15 })} Todas las áreas</button>
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;">
        <div>
          <h2 style="margin:0;font-size:19px;display:flex;align-items:center;gap:8px;"><span style="color:${area.color};display:inline-flex;">${icon(area.icon, { size: 20 })}</span> ${escapeHtml(area.name)}</h2>
          <p style="margin:2px 0 0;font-size:12.5px;color:var(--text-muted);">${escapeHtml(area.description || '')}</p>
        </div>
        <button class="icon-btn" id="btn-new-deck">${icon('plus', { size: 14 })} Mazo</button>
      </div>
      <button class="btn-primary" style="margin-bottom:16px;display:flex;align-items:center;justify-content:center;gap:8px;" id="btn-study-area">${icon('zap', { size: 16 })} Estudiar área en Feed</button>
      ${
        decks.length === 0
          ? `<p class="empty-state">Aún no hay mazos en esta área.</p>`
          : decks
              .map((d) => {
                const st = store.getDeckStats(d.id);
                return `
                  <div class="deck-row-card" data-open-deck="${d.id}" style="cursor:pointer;">
                    <div class="deck-row-info">
                      <h3 style="display:flex;align-items:center;gap:7px;"><span style="color:${area.color};display:inline-flex;">${icon(d.icon, { size: 16 })}</span> ${escapeHtml(d.name)}</h3>
                      <p>${st.pending} pendientes · ${st.total} totales · ${st.mastered} dominadas</p>
                      ${d.examDate ? `<span class="exam-badge">${icon('calendar', { size: 11 })} Examen: ${d.examDate}</span>` : ''}
                    </div>
                    <button class="btn-primary-sm" data-study-deck="${d.id}">Estudiar</button>
                  </div>`;
              })
              .join('')
      }
    `;

    document.getElementById('lib-back-btn').addEventListener('click', () => {
      selectedLibraryAreaId = null;
      renderLibrary();
    });
    document.getElementById('btn-study-area').addEventListener('click', () => {
      feedFilter = { ...feedFilter, areaId: area.id, deckId: 'all' };
      switchView('feed');
    });
    document.getElementById('btn-new-deck').addEventListener('click', () => openNewDeckModal(area.id));
    container.querySelectorAll('[data-open-deck]').forEach((row) => {
      row.addEventListener('click', (e) => {
        if (e.target.closest('[data-study-deck]')) return;
        selectedLibraryDeckId = row.dataset.openDeck;
        renderLibrary();
      });
    });
    container.querySelectorAll('[data-study-deck]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        feedFilter = { ...feedFilter, areaId: area.id, deckId: btn.dataset.studyDeck };
        switchView('feed');
      });
    });
    return;
  }

  container.innerHTML = `
    <div class="areas-grid">
      ${store.state.areas
        .map((area) => {
          const st = store.getAreaStats(area.id);
          return `
            <div class="area-folder-card" data-open-area="${area.id}">
              <div class="folder-top-accent" style="background:${area.color}"></div>
              <div class="folder-header">
                <span class="folder-icon" style="color:${area.color}">${icon(area.icon, { size: 20 })}</span>
                <span class="folder-pending-pill">Pend: ${st.pending}</span>
              </div>
              <h3 class="folder-name">${escapeHtml(area.name)}</h3>
              <div class="folder-meta">${st.total} ${st.total === 1 ? 'tarjeta' : 'tarjetas'} · ${st.masteryPct}% dom.</div>
              <div class="mini-bar-track">
                <div class="mini-bar-fill" style="width:${st.masteryPct}%;background:${area.color}"></div>
              </div>
            </div>`;
        })
        .join('')}
    </div>`;

  container.querySelectorAll('[data-open-area]').forEach((card) => {
    card.addEventListener('click', () => {
      selectedLibraryAreaId = card.dataset.openArea;
      renderLibrary();
    });
  });
}

// ==================== PROGRESS VIEW ====================
function renderProgress() {
  const info = store.getStreakInfo();
  document.getElementById('progress-level-badge').textContent = `Nv. ${info.level} · ${info.xpInLevel}/150 XP`;

  // Build Monthly Calendar Heatmap
  const targetMonth = new Date();
  targetMonth.setDate(1);
  targetMonth.setMonth(targetMonth.getMonth() + heatmapMonthOffset);
  const year = targetMonth.getFullYear();
  const month = targetMonth.getMonth();
  const monthLabel = targetMonth.toLocaleDateString('es-CO', { month: 'long', year: 'numeric' });
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  // Monday=0 .. Sunday=6
  const startOffset = (new Date(year, month, 1).getDay() + 6) % 7;
  const todayStr = todayKey(new Date());

  const heatCells = [];
  for (let i = 0; i < startOffset; i++) {
    heatCells.push('<div class="heat-cell heat-empty"></div>');
  }
  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(year, month, day);
    const k = todayKey(d);
    const rev = store.state.dailyStats[k]?.reviews || 0;
    let lvl = '';
    if (rev >= 25) lvl = 'heat-4';
    else if (rev >= 12) lvl = 'heat-3';
    else if (rev >= 5) lvl = 'heat-2';
    else if (rev >= 1) lvl = 'heat-1';
    const isToday = k === todayStr ? 'heat-today' : '';
    heatCells.push(`<div class="heat-cell ${lvl} ${isToday}" title="${k}: ${rev} tarjetas">${day}</div>`);
  }

  const areaBars = store.state.areas
    .map((a) => {
      const st = store.getAreaStats(a.id);
      return `
        <div style="margin-bottom:12px;">
          <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:5px;">
            <span style="display:inline-flex;align-items:center;gap:6px;"><span style="color:${a.color};display:inline-flex;">${icon(a.icon, { size: 15 })}</span> ${escapeHtml(a.name)}</span>
            <span style="color:var(--text-muted)">${st.mastered}/${st.total} dominadas</span>
          </div>
          <div class="mini-bar-track" style="height:7px;">
            <div class="mini-bar-fill" style="width:${st.masteryPct}%;background:${a.color}"></div>
          </div>
        </div>`;
    })
    .join('');

  // Compute FSRS upcoming schedule & mastery distribution
  const nowMs = Date.now();
  const buckets = {
    today: 0,
    tomorrow: 0,
    days2_3: 0,
    days4_7: 0,
    later: 0,
  };
  const masteryCounts = { new: 0, learning: 0, young: 0, mastered: 0 };

  for (const c of store.state.cards) {
    masteryCounts[getMasteryLevel(c)] += 1;
    const st = c.fsrs?.state ?? State.New;
    const due = c.fsrs?.due ?? nowMs;
    if (st === State.New || due <= nowMs) {
      buckets.today += 1;
    } else {
      const diffDays = (due - nowMs) / 86400000;
      if (diffDays <= 1.5) buckets.tomorrow += 1;
      else if (diffDays <= 3.5) buckets.days2_3 += 1;
      else if (diffDays <= 7.5) buckets.days4_7 += 1;
      else buckets.later += 1;
    }
  }

  const maxBucket = Math.max(1, ...Object.values(buckets));
  const scheduleRows = [
    { label: 'Listas hoy', count: buckets.today, color: '#84cc16' },
    { label: 'Mañana', count: buckets.tomorrow, color: '#38bdf8' },
    { label: '2–3 días', count: buckets.days2_3, color: '#38bdf8' },
    { label: '4–7 días', count: buckets.days4_7, color: '#10b981' },
    { label: '+7 días', count: buckets.later, color: '#10b981' },
  ]
    .map(
      (r) => `
      <div class="schedule-row">
        <span class="schedule-label">${r.label}</span>
        <div class="schedule-bar-wrap">
          <div class="schedule-bar-fill" style="width:${Math.round((r.count / maxBucket) * 100)}%;background:${r.color}"></div>
        </div>
        <span class="schedule-count">${r.count}</span>
      </div>`
    )
    .join('');

  document.getElementById('progress-content').innerHTML = `
    <div class="stat-card">
      <div class="stat-card-title"><span>${icon('zap', { size: 15 })} Racha activa</span><span>Meta: ${store.state.settings.dailyGoal}/día</span></div>
      <div class="streak-big"><strong>${info.streak}</strong><span>${info.streak === 1 ? 'día seguido' : 'días seguidos'}</span></div>
      <div class="week-bolts">
        ${info.last7
          .map(
            (d) => `
              <div class="bolt-day">
                <div class="bolt-box ${d.active ? 'active' : ''} ${d.isToday ? 'today' : ''}">${icon('zap', { size: 16 })}</div>
                <span class="bolt-label">${d.label}</span>
              </div>`
          )
          .join('')}
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-box">
        <span class="kpi-val">${info.todayMinutesSaved}m</span>
        <span class="kpi-lbl">Rescatado hoy</span>
      </div>
      <div class="kpi-box">
        <span class="kpi-val">${info.totalMinutesSaved}m</span>
        <span class="kpi-lbl">Total anti-scroll</span>
      </div>
      <div class="kpi-box">
        <span class="kpi-val">${info.retentionRate}%</span>
        <span class="kpi-lbl">Retención</span>
      </div>
    </div>

    <div class="stat-card">
      <div class="stat-card-title"><span>${icon('calendar', { size: 15 })} Calendario de repasos (FSRS)</span><span>${store.state.cards.length} total</span></div>
      ${scheduleRows}
      <div class="fsrs-stepper" style="margin-top:12px;margin-bottom:0;">
        <div class="fsrs-step ${masteryCounts.new > 0 ? 'active' : ''}">Nuevas<br>${masteryCounts.new}</div>
        <div class="fsrs-step ${masteryCounts.learning > 0 ? 'active' : ''}">Aprendiendo<br>${masteryCounts.learning}</div>
        <div class="fsrs-step ${masteryCounts.young > 0 ? 'active' : ''}">Jóvenes<br>${masteryCounts.young}</div>
        <div class="fsrs-step ${masteryCounts.mastered > 0 ? 'active' : ''}">Dominadas<br>${masteryCounts.mastered}</div>
      </div>
    </div>

    <div class="stat-card">
      <div class="stat-card-title">
        <span>${icon('flame', { size: 15 })} Mapa de calor</span>
        <div class="heatmap-nav">
          <button class="heatmap-month-btn" id="heat-prev" aria-label="Mes anterior">‹</button>
          <span style="text-transform:capitalize;font-size:12px;color:var(--text);">${escapeHtml(monthLabel)}</span>
          <button class="heatmap-month-btn" id="heat-next" aria-label="Mes siguiente" ${heatmapMonthOffset >= 0 ? 'disabled style="opacity:0.35;"' : ''}>›</button>
        </div>
      </div>
      <div class="heatmap-weekdays"><span>L</span><span>M</span><span>X</span><span>J</span><span>V</span><span>S</span><span>D</span></div>
      <div class="heatmap-grid">${heatCells.join('')}</div>
    </div>

    <div class="stat-card">
      <div class="stat-card-title"><span>${icon('brain', { size: 15 })} Dominio por área de vida</span></div>
      ${areaBars}
    </div>`;

  document.getElementById('heat-prev')?.addEventListener('click', () => {
    heatmapMonthOffset -= 1;
    renderProgress();
  });
  document.getElementById('heat-next')?.addEventListener('click', () => {
    if (heatmapMonthOffset < 0) {
      heatmapMonthOffset += 1;
      renderProgress();
    }
  });
}

// ==================== STUDIO VIEW (AI GEN, MANUAL, IMPORT, CONFIG) ====================
function areaAndDeckSelects(prefix) {
  const areas = store.state.areas;
  const firstArea = areas[0]?.id || 'personal';
  const decks = store.state.decks.filter((d) => d.areaId === firstArea);

  return `
    <div class="form-group">
      <label class="form-label">Área de vida</label>
      <select class="form-select" id="${prefix}-area">
        ${areas.map((a) => `<option value="${a.id}">${escapeHtml(a.name)}</option>`).join('')}
      </select>
    </div>
    <div class="form-group">
      <label class="form-label">Mazo</label>
      <select class="form-select" id="${prefix}-deck">
        ${decks.map((d) => `<option value="${d.id}">${escapeHtml(d.name)}</option>`).join('')}
      </select>
    </div>`;
}

function bindAreaDeckCascade(prefix) {
  const areaSel = document.getElementById(`${prefix}-area`);
  const deckSel = document.getElementById(`${prefix}-deck`);
  if (!areaSel || !deckSel) return;
  areaSel.addEventListener('change', () => {
    const decks = store.state.decks.filter((d) => d.areaId === areaSel.value);
    deckSel.innerHTML = decks.map((d) => `<option value="${d.id}">${escapeHtml(d.name)}</option>`).join('');
  });
}

function renderStudio() {
  document.querySelectorAll('.studio-tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.tab === currentStudioTab);
  });

  const body = document.getElementById('studio-body');

  if (currentStudioTab === 'ai-gen') {
    body.innerHTML = `
      ${areaAndDeckSelects('ai-gen')}
      <div class="form-group">
        <label class="form-label">Pega tus apuntes, texto, artículo o escribe un tema</label>
        <textarea class="form-textarea" id="ai-gen-text" placeholder="Ej: Resumen de la clase de Cálculo, lista de phrasal verbs, o puntos clave de ventas..."></textarea>
      </div>
      <div class="form-group">
        <label class="form-label">Cantidad aproximada de tarjetas</label>
        <select class="form-select" id="ai-gen-count">
          <option value="5">5 tarjetas rápidas</option>
          <option value="8" selected>8 tarjetas</option>
          <option value="12">12 tarjetas</option>
        </select>
      </div>
      <button class="btn-primary" id="btn-run-ai-gen" style="display:flex;align-items:center;justify-content:center;gap:8px;">${icon('sparkles', { size: 16 })} Generar y agregar al Feed</button>
      <p style="font-size:12px;color:var(--text-muted);margin-top:10px;">
        Requiere tu Gemini API Key configurada en <strong>Config</strong> (capa gratuita disponible en Google AI Studio).
      </p>`;
    bindAreaDeckCascade('ai-gen');

    document.getElementById('btn-run-ai-gen').addEventListener('click', async () => {
      const apiKey = store.state.settings.geminiApiKey;
      if (!apiKey) {
        showToast('Configura primero tu Gemini API Key en Config');
        currentStudioTab = 'settings';
        renderStudio();
        return;
      }
      const sourceText = document.getElementById('ai-gen-text').value.trim();
      if (!sourceText) return showToast('Escribe o pega algún contenido primero.');
      const areaId = document.getElementById('ai-gen-area').value;
      const deckId = document.getElementById('ai-gen-deck').value;
      const count = Number(document.getElementById('ai-gen-count').value);
      const areaName = store.getArea(areaId)?.name || 'General';
      const deckName = store.getDeck(deckId)?.name || 'General';

      const btn = document.getElementById('btn-run-ai-gen');
      btn.disabled = true;
      btn.textContent = 'Generando tarjetas con IA...';

      try {
        const cards = await generateCardsWithAI({
          apiKey,
          model: store.state.settings.geminiModel,
          sourceText,
          areaName,
          deckName,
          count,
        });
        const added = store.addCards(cards.map((c) => ({ ...c, areaId, deckId })));
        showToast(`${added} tarjetas creadas en ${deckName}`);
        feedFilter = { areaId, deckId, tag: 'all' };
        switchView('feed');
      } catch (err) {
        showToast(`Error IA: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.innerHTML = `${icon('sparkles', { size: 16 })} Generar y agregar al Feed`;
      }
    });
  } else if (currentStudioTab === 'manual') {
    body.innerHTML = `
      ${areaAndDeckSelects('man')}
      <div class="form-group">
        <label class="form-label">Tipo</label>
        <select class="form-select" id="man-type">
          <option value="basic">Pregunta / Respuesta (Q&A)</option>
          <option value="cloze">Cloze (usa {{c1::dato}})</option>
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">Frente / Pregunta (soporta LaTeX \\( ... \\))</label>
        <textarea class="form-textarea" id="man-front" placeholder="Ej: ¿Qué representa \\(\\Delta x\\)?"></textarea>
      </div>
      <div class="form-group">
        <label class="form-label">Reverso / Explicación</label>
        <textarea class="form-textarea" id="man-back" placeholder="El cambio real de la variable independiente."></textarea>
      </div>
      <div class="form-group">
        <label class="form-label">Etiquetas (separadas por coma)</label>
        <input class="form-input" id="man-tags" placeholder="formula, examen" />
      </div>
      <button class="btn-primary" id="btn-save-manual">Guardar tarjeta</button>`;
    bindAreaDeckCascade('man');

    document.getElementById('btn-save-manual').addEventListener('click', () => {
      const front = document.getElementById('man-front').value.trim();
      const back = document.getElementById('man-back').value.trim();
      if (!front) return showToast('El frente no puede estar vacío.');
      const areaId = document.getElementById('man-area').value;
      const deckId = document.getElementById('man-deck').value;
      const type = document.getElementById('man-type').value;
      const tags = document
        .getElementById('man-tags')
        .value.split(',')
        .map((t) => t.trim().replace(/^#/, ''))
        .filter(Boolean);

      store.addCards([{ areaId, deckId, type, front, back, tags }]);
      document.getElementById('man-front').value = '';
      document.getElementById('man-back').value = '';
      showToast('Tarjeta guardada en tu mazo');
    });
  } else if (currentStudioTab === 'import') {
    body.innerHTML = `
      ${areaAndDeckSelects('imp')}
      <div class="form-group">
        <label class="form-label">Pega Markdown (formato Q? / c? de anki_bridge) o TSV/CSV de Anki</label>
        <textarea class="form-textarea" id="imp-text" placeholder="Q? Pregunta aquí\nRespuesta aquí\n\nc? La capital de Colombia es {{c1::Bogotá}}."></textarea>
      </div>
      <button class="btn-primary" id="btn-run-import" style="margin-bottom:10px;display:flex;align-items:center;justify-content:center;gap:8px;">${icon('download', { size: 16 })} Importar texto</button>
      <div class="form-group" style="margin-top:16px;">
        <label class="form-label">O sube archivo (.md, .txt, .tsv, .csv, .json de respaldo)</label>
        <input type="file" id="imp-file" accept=".md,.txt,.tsv,.csv,.json" class="form-input" />
      </div>
      <hr style="border-color:var(--border);margin:18px 0;" />
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
        <button class="btn-secondary" id="btn-export-anki" style="display:flex;align-items:center;justify-content:center;gap:6px;">${icon('upload', { size: 15 })} Exportar Anki (.tsv)</button>
        <button class="btn-secondary" id="btn-export-json" style="display:flex;align-items:center;justify-content:center;gap:6px;">${icon('database', { size: 15 })} Respaldo (.json)</button>
      </div>`;
    bindAreaDeckCascade('imp');

    document.getElementById('btn-run-import').addEventListener('click', () => {
      const text = document.getElementById('imp-text').value.trim();
      if (!text) return showToast('Pega contenido para importar.');
      const areaId = document.getElementById('imp-area').value;
      const deckId = document.getElementById('imp-deck').value;
      const isTsv = text.includes('\t') && !text.includes('Q?');
      const parsed = isTsv
        ? parseTsvOrCsv(text, areaId, deckId)
        : parseAnkiBridgeMarkdown(text, areaId, deckId);
      if (parsed.length === 0) return showToast('No se detectaron tarjetas válidas.');
      store.addCards(parsed);
      document.getElementById('imp-text').value = '';
      showToast(`${parsed.length} tarjetas importadas`);
    });

    document.getElementById('imp-file').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const text = await file.text();
      if (file.name.endsWith('.json')) {
        try {
          store.importFullBackup(JSON.parse(text));
          showToast('Respaldo JSON restaurado');
        } catch (err) {
          showToast(err.message);
        }
        return;
      }
      const areaId = document.getElementById('imp-area').value;
      const deckId = document.getElementById('imp-deck').value;
      const parsed =
        file.name.endsWith('.tsv') || file.name.endsWith('.csv')
          ? parseTsvOrCsv(text, areaId, deckId)
          : parseAnkiBridgeMarkdown(text, areaId, deckId);
      if (parsed.length === 0) return showToast('No se encontraron tarjetas en el archivo.');
      store.addCards(parsed);
      showToast(`${parsed.length} tarjetas importadas desde ${file.name}`);
    });

    document.getElementById('btn-export-anki').addEventListener('click', () => {
      const tsv = exportCardsToAnkiTsv(store.state.cards, store.state.areas, store.state.decks);
      downloadTextFile(`flashfeed_anki_${todayKey()}.tsv`, tsv);
      showToast('Archivo .tsv listo para Anki / Flashka');
    });

    document.getElementById('btn-export-json').addEventListener('click', () => {
      downloadTextFile(
        `flashfeed_backup_${todayKey()}.json`,
        JSON.stringify(store.state, null, 2),
        'application/json'
      );
      showToast('Respaldo JSON descargado');
    });
  } else if (currentStudioTab === 'settings') {
    const s = store.state.settings;
    body.innerHTML = `
      <div class="form-group">
        <label class="form-label">API Key de IA (Groq gratis, Gemini u OpenRouter)</label>
        <input type="password" class="form-input" id="cfg-gemini-key" value="${escapeHtml(s.geminiApiKey || '')}" placeholder="gsk_... o AIza... o sk-or-..." />
        <p style="font-size:11.5px;color:var(--text-muted);margin:6px 0 0;">
          Recomendado (gratis y sin errores de Google Cloud): <a href="https://console.groq.com/keys" target="_blank" rel="noopener" style="color:var(--accent);">console.groq.com/keys</a> (clave <code>gsk_...</code>).
        </p>
      </div>
      <div class="form-group">
        <label class="form-label">Modelo Gemini</label>
        <select class="form-select" id="cfg-gemini-model">
          <option value="gemini-2.5-flash" ${s.geminiModel === 'gemini-2.5-flash' ? 'selected' : ''}>gemini-2.5-flash (Rápido)</option>
          <option value="gemini-2.5-pro" ${s.geminiModel === 'gemini-2.5-pro' ? 'selected' : ''}>gemini-2.5-pro (Profundo)</option>
        </select>
      </div>
      <div class="form-group">
        <label class="form-label">Meta diaria de tarjetas</label>
        <input type="number" class="form-input" id="cfg-daily-goal" value="${s.dailyGoal}" min="5" max="200" />
      </div>
      <div class="form-group">
        <label class="form-label">Retención objetivo FSRS (0.80 – 0.95)</label>
        <input type="number" step="0.01" min="0.8" max="0.97" class="form-input" id="cfg-retention" value="${s.requestRetention}" />
      </div>
      <div class="form-group" style="display:flex;align-items:center;justify-content:space-between;">
        <span class="form-label" style="margin:0;">Auto-scroll al calificar tarjeta</span>
        <input type="checkbox" id="cfg-autoscroll" ${s.autoScrollOnRate ? 'checked' : ''} style="width:20px;height:20px;" />
      </div>
      <button class="btn-primary" id="btn-save-cfg" style="margin-bottom:10px;">Guardar configuración</button>
      <button class="btn-secondary" id="btn-test-ai" style="margin-bottom:10px;">Probar conexión IA ahora</button>
      <div id="cfg-test-result" style="font-size:12px;color:var(--text-muted);margin-bottom:12px;"></div>
      <button class="btn-secondary" id="btn-reset-seed" style="color:#fca5a5;">Restaurar mazos de ejemplo</button>
      <p style="text-align:center;font-size:11px;color:var(--text-dim);margin-top:14px;">RADAR FlashFeed · v23</p>`;

    document.getElementById('btn-save-cfg').addEventListener('click', () => {
      store.updateSettings({
        geminiApiKey: document.getElementById('cfg-gemini-key').value.trim(),
        geminiModel: document.getElementById('cfg-gemini-model').value,
        dailyGoal: Math.max(5, Number(document.getElementById('cfg-daily-goal').value) || 25),
        requestRetention: Math.min(0.97, Math.max(0.8, Number(document.getElementById('cfg-retention').value) || 0.9)),
        autoScrollOnRate: document.getElementById('cfg-autoscroll').checked,
      });
      showToast('Configuración guardada');
    });

    document.getElementById('btn-test-ai').addEventListener('click', async () => {
      const key = document.getElementById('cfg-gemini-key').value.trim();
      const out = document.getElementById('cfg-test-result');
      if (!key) {
        out.textContent = 'Pega primero tu API Key arriba.';
        return;
      }
      store.updateSettings({ geminiApiKey: key });
      out.textContent = 'Probando conexión...';
      try {
        const txt = await explainCardWithAI({
          apiKey: key,
          model: store.state.settings.geminiModel,
          card: { front: 'Di solo: Conexión exitosa', back: '' },
          areaName: 'Test',
          deckName: 'Test',
          mode: 'simple',
        });
        out.style.color = '#84cc16';
        out.textContent = `OK: ${txt.slice(0, 120)}`;
      } catch (err) {
        out.style.color = '#fca5a5';
        out.textContent = err.message;
      }
    });

    document.getElementById('btn-reset-seed').addEventListener('click', () => {
      if (confirm('¿Restaurar los datos iniciales de ejemplo?')) {
        store.resetToSeed();
        showToast('Datos restaurados');
        switchView('feed');
      }
    });
  }
}

function buildLocalHint(card) {
  if (card.type === 'cloze') {
    const m = card.front.match(/\{\{c\d+::(.+?)(?:::([^}]+))?\}\}/);
    if (m) {
      if (m[2]) return m[2];
      const clean = m[1].replace(/\\\(.*?\\\)/g, '').trim();
      if (clean.length > 3) return `Empieza por "${clean.slice(0, 3)}..." (${clean.length} caracteres)`;
    }
  }
  const plainBack = (card.back || '').replace(/\\\(.*?\\\)/g, 'fórmula').replace(/[*_`]/g, '').trim();
  const words = plainBack.split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `Empieza con: "${words.slice(0, 3).join(' ')}..."`;
  }
  if ((card.tags || []).length > 0) {
    return `Relacionado con: ${card.tags.map((t) => `#${t}`).join(', ')}`;
  }
  return 'Piensa en el concepto clave del mazo antes de revelar.';
}

function renderAiFormattedText(rawText = '') {
  let html = renderMathAndFormatting(rawText);
  // Highlight keywords (**...**) with color
  html = html.replace(/<strong>([\s\S]+?)<\/strong>/g, '<strong class="ai-kw">$1</strong>');
  // Highlight inline code
  html = html.replace(/<code>([\s\S]+?)<\/code>/g, '<code class="ai-code">$1</code>');
  // Convert blockquotes (> ...) into visual callout boxes
  html = html.replace(/^&gt;\s?(.+)$/gm, '<div class="ai-callout">$1</div>');
  // Convert markdown bullets (- or *) into clean flex bullets
  html = html.replace(/^[-*]\s+(.+)$/gm, '<div class="ai-bullet"><span class="ai-bullet-dot">•</span><span>$1</span></div>');
  // Collapse excessive blank lines around block elements
  html = html
    .replace(/\n{3,}/g, '\n\n')
    .replace(/(<\/(?:h4|div)>|<hr>)\n+/g, '$1')
    .replace(/\n+(<h4|<div class="ai-|<hr>)/g, '$1');
  return html;
}

function sanitizeSvgBlock(rawSvg = '') {
  const m = rawSvg.match(/<svg[\s\S]*?<\/svg>/i);
  if (!m) return '';
  return m[0]
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');
}

function sanitizeMermaidCode(code = '') {
  let clean = code
    .replace(/\\\(|\\\)|\\\[|\\\]/g, '')
    .replace(/\\vec\{([^}]+)\}/g, '$1')
    .replace(/\\sum/g, 'Σ')
    .replace(/\\cdot/g, '·')
    .replace(/\\times/g, '×')
    .replace(/\\alpha/g, 'α')
    .replace(/\\beta/g, 'β')
    .replace(/\\theta/g, 'θ')
    .replace(/\\Delta/g, 'Δ');
  clean = clean.replace(/(\b[A-Za-z0-9_]+)\[(?!["\[(])([^\]]+)\]/g, (_, id, label) => {
    const safeLabel = label.replace(/"/g, "'").trim();
    return `${id}["${safeLabel}"]`;
  });
  return clean.trim();
}

async function fetchWikiImage(query) {
  const isBadVisual = (name = '') => /portrait|headshot|signature|flag_of|coat_of_arms|map_of|bronze|statue|bust_of|charles_|isaac_newton/i.test(name);

  const searchCommons = async (q) => {
    const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(q)}&gsrlimit=6&prop=imageinfo&iiprop=url|mime&iiurlwidth=640&format=json&origin=*`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    const pages = Object.values(data?.query?.pages || {});
    for (const pg of pages) {
      const info = pg.imageinfo?.[0];
      if (!info?.thumburl) continue;
      if (/audio|video|pdf/i.test(info.mime || '')) continue;
      if (isBadVisual(pg.title)) continue;
      const cleanTitle = (pg.title || '').replace(/^File:/i, '').replace(/\.[^.]+$/, '').replace(/_/g, ' ');
      return { url: info.thumburl, title: cleanTitle, extract: 'Diagrama / ilustración visual (Wikimedia Commons)' };
    }
    return null;
  };

  const searchWiki = async (lang) => {
    const url = `https://${lang}.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=5&prop=pageimages|extracts&piprop=thumbnail&pithumbsize=640&exintro=1&explaintext=1&exsentences=1&format=json&origin=*`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    const pages = Object.values(data?.query?.pages || {});
    const withImg = pages.find((pg) => pg.thumbnail?.source && !isBadVisual(pg.thumbnail.source));
    return withImg
      ? { url: withImg.thumbnail.source, title: withImg.title, extract: (withImg.extract || '').trim() }
      : null;
  };

  try {
    return (
      (await searchCommons(`${query} diagram OR chart OR graph`)) ||
      (await searchCommons(query)) ||
      (await searchWiki('es')) ||
      (await searchWiki('en'))
    );
  } catch {
    return null;
  }
}

async function renderRichAiTextToHtml(text, mermaidJobs, wikiImgJobs = []) {
  const parts = text.split(/(```(?:mermaid|svg)[\s\S]*?```|\[\[IMG:[^\]]+\]\])/gi);
  let html = '';

  for (const part of parts) {
    const m = part.match(/^```mermaid\s*([\s\S]*?)```$/i);
    const s = part.match(/^```svg\s*([\s\S]*?)```$/i);
    const imgM = part.match(/^\[\[IMG:\s*([^\]]+)\]\]$/i);
    if (m) {
      const id = `mmd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      html += `<div class="mermaid-box" id="${id}">Renderizando diagrama...</div>`;
      mermaidJobs.push({ id, code: sanitizeMermaidCode(m[1]) });
    } else if (s) {
      const cleanSvg = sanitizeSvgBlock(s[1]);
      if (cleanSvg) html += `<div class="svg-diagram-box">${cleanSvg}</div>`;
    } else if (imgM) {
      const id = `wimg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const query = imgM[1].trim();
      html += `<div class="ai-web-img-box" id="${id}"><span style="font-size:12px;color:var(--text-dim);">Buscando imagen: ${escapeHtml(query)}...</span></div>`;
      wikiImgJobs.push({ id, query });
    } else if (part.trim()) {
      html += `<div>${renderAiFormattedText(part.trim())}</div>`;
    }
  }
  return html || renderAiFormattedText(text);
}

async function renderAiHistory(card, container) {
  const history = card?.aiHistory || [];
  if (history.length === 0) {
    container.innerHTML =
      '<p class="ai-placeholder">Elige una acción rápida arriba o escribe tu duda abajo sobre esta tarjeta.</p>';
    return;
  }

  const mermaidJobs = [];
  const wikiImgJobs = [];
  const blocks = [];
  for (const entry of history) {
    if (entry.role === 'user') {
      blocks.push(`<div class="ai-msg-user">${escapeHtml(entry.text)}</div>`);
    } else {
      const bodyHtml = await renderRichAiTextToHtml(entry.text, mermaidJobs, wikiImgJobs);
      blocks.push(`<div class="ai-msg-ai">${bodyHtml}</div>`);
    }
  }

  container.innerHTML = `<div style="display:flex;flex-direction:column;">${blocks.join('')}</div>`;
  container.scrollTop = container.scrollHeight;

  for (const job of wikiImgJobs) {
    const el = document.getElementById(job.id);
    if (!el) continue;
    fetchWikiImage(job.query).then((found) => {
      const cur = document.getElementById(job.id);
      if (!cur) return;
      if (found) {
        cur.innerHTML = `<img src="${escapeHtml(found.url)}" alt="${escapeHtml(found.title)}" data-zoom-wiki /><div class="ai-web-img-cap"><strong>${escapeHtml(found.title)}</strong>${found.extract ? ` — ${escapeHtml(found.extract)}` : ''}</div>`;
        cur.querySelector('[data-zoom-wiki]')?.addEventListener('click', () => {
          openModal(found.title, `<div style="text-align:center;"><img src="${escapeHtml(found.url)}" style="max-width:100%;max-height:72vh;border-radius:12px;" /></div>`);
        });
      } else {
        cur.innerHTML = `<span style="font-size:12px;color:var(--text-dim);">No se encontró imagen para "${escapeHtml(job.query)}"</span>`;
      }
    });
  }

  if (mermaidJobs.length > 0 && window.mermaid) {
    window.mermaid.initialize({ startOnLoad: false, theme: 'dark', securityLevel: 'loose' });
    for (const job of mermaidJobs) {
      const el = document.getElementById(job.id);
      if (!el) continue;
      try {
        const { svg } = await window.mermaid.render(`svg-${job.id}`, job.code);
        el.innerHTML = svg;
      } catch {
        el.innerHTML = `<pre style="text-align:left;font-size:11px;overflow:auto;">${escapeHtml(job.code)}</pre>`;
      }
    }
  }
}

// ==================== AI TUTOR SHEET ====================
function openAiSheet(cardId) {
  activeAiCardId = cardId;
  const card = store.state.cards.find((c) => c.id === cardId);
  const respBox = document.getElementById('ai-sheet-response');
  renderAiHistory(card, respBox);
  document.getElementById('ai-sheet-backdrop').classList.remove('hidden');
}

async function runAiTutor(mode, customQuestion = '') {
  const targetCardId = activeAiCardId;
  if (!targetCardId || aiBusyCardIds.has(targetCardId)) return;
  const card = store.state.cards.find((c) => c.id === targetCardId);
  if (!card) return;
  const respBox = document.getElementById('ai-sheet-response');
  const apiKey = store.state.settings.geminiApiKey;

  if (!apiKey && mode !== 'image') {
    respBox.innerHTML =
      '<strong>Falta tu API Key de IA.</strong><br><br>Ve a <strong>Crear / IA → Config</strong> y pega tu clave de OpenRouter (<code>sk-or-...</code>) o Groq (<code>gsk_...</code>).';
    return;
  }

  const modeLabels = {
    simple: 'Explícalo simple',
    diagram: 'Diagrama visual',
    example: 'Dame un ejemplo',
    mnemonic: 'Regla mental',
    quiz: 'Hazme un quiz',
    image: 'Imagen web',
    custom: customQuestion,
  };

  const userLabel = modeLabels[mode] || 'Consulta';
  const prevHistory = Array.isArray(card.aiHistory) ? [...card.aiHistory] : [];
  prevHistory.push({ role: 'user', text: userLabel });
  store.updateCard(targetCardId, { aiHistory: prevHistory });
  if (activeAiCardId === targetCardId) {
    await renderAiHistory(card, respBox);
  }

  const loadingEl = document.createElement('div');
  loadingEl.className = 'ai-msg-ai';
  loadingEl.textContent = 'Pensando respuesta...';
  if (activeAiCardId === targetCardId) {
    respBox.firstElementChild?.appendChild(loadingEl);
    respBox.scrollTop = respBox.scrollHeight;
  }

  aiBusyCardIds.add(targetCardId);
  try {
    let text = '';
    if (mode === 'image') {
      const cleanQ = (card.front || '')
        .replace(/\{\{c\d+::(.*?)\}\}/g, '$1')
        .replace(/\\\(.*?\\\)/g, '')
        .replace(/[¿?¡!]/g, '')
        .replace(/^(qué es la|qué es el|qué establece la|qué significa|cuál es la|cuál es el)\s+/i, '')
        .trim()
        .slice(0, 70);
      text = `[[IMG: ${cleanQ || store.getDeck(card.deckId)?.name || 'ciencia'}]]`;
    } else {
      const areaName = store.getArea(card.areaId)?.name || 'General';
      const deckName = store.getDeck(card.deckId)?.name || 'General';
      text = await explainCardWithAI({
        apiKey,
        model: store.state.settings.geminiModel,
        card,
        areaName,
        deckName,
        mode,
        customQuestion,
      });
    }
    const latestCard = store.state.cards.find((c) => c.id === targetCardId);
    if (!latestCard) return;
    const nextHistory = [...(latestCard.aiHistory || []), { role: 'ai', text }];
    store.updateCard(targetCardId, { aiHistory: nextHistory });
    if (activeAiCardId === targetCardId) {
      await renderAiHistory(latestCard, respBox);
    }
  } catch (err) {
    if (activeAiCardId === targetCardId) {
      loadingEl.style.color = '#fca5a5';
      loadingEl.textContent = `Error: ${err.message}`;
    }
  } finally {
    aiBusyCardIds.delete(targetCardId);
  }
}

// ==================== SCRATCHPAD / DRAWING SHEET ====================
function openSketchSheet(cardId) {
  activeSketchCardId = cardId;
  const card = store.state.cards.find((c) => c.id === cardId);
  document.getElementById('sketch-sheet-backdrop').classList.remove('hidden');

  if (!sketchPad) {
    sketchPad = new SketchPad(document.getElementById('sketch-canvas'));
    sketchPad.bind();
  }
  requestAnimationFrame(() => {
    sketchPad.resize();
    sketchPad.loadDataUrl(card?.sketchDataUrl || '');
  });
}

function closeSketchSheet() {
  document.getElementById('sketch-sheet-backdrop').classList.add('hidden');
}

// ==================== MODALS (NEW AREA / DECK / EDIT / FILTER / EXAM) ====================
function openModal(title, bodyHtml) {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = bodyHtml;
  document.getElementById('modal-backdrop').classList.remove('hidden');
}

function closeModal() {
  document.getElementById('modal-backdrop').classList.add('hidden');
}

function openFsrsInspectorModal(cardId) {
  const card = store.state.cards.find((c) => c.id === cardId);
  if (!card) return;
  const deck = store.getDeck(card.deckId);
  const deckStats = deck ? store.getDeckStats(deck.id) : { total: 0, pending: 0, mastered: 0 };
  const mastery = getMasteryLevel(card);
  const mem = card.fsrs || { state: State.New, stability: 0, difficulty: 5, reps: 0, lapses: 0, due: Date.now() };
  const nowMs = Date.now();

  let nextText = 'Lista ahora (Nueva)';
  if (mem.state !== State.New) {
    if (mem.due <= nowMs) {
      nextText = 'Vencida · Lista ahora';
    } else {
      const mins = (mem.due - nowMs) / 60000;
      const dateStr = new Date(mem.due).toLocaleDateString('es-CO', { day: 'numeric', month: 'short' });
      nextText = `${formatInterval(mins)} (${dateStr})`;
    }
  }

  const retPct =
    mem.state === State.New
      ? '—'
      : `${Math.round(store.fsrs.retrievability(card, nowMs) * 100)}%`;

  openModal(
    'Estado Espaciado (FSRS)',
    `
    <div class="fsrs-stepper">
      <div class="fsrs-step ${mastery === 'new' ? 'active' : ''}">Nueva</div>
      <div class="fsrs-step ${mastery === 'learning' ? 'active' : ''}">Aprendiendo</div>
      <div class="fsrs-step ${mastery === 'young' ? 'active' : ''}">Joven</div>
      <div class="fsrs-step ${mastery === 'mastered' ? 'active' : ''}">Dominada</div>
    </div>

    <div class="fsrs-metrics-grid">
      <div class="fsrs-metric-box">
        <span class="fsrs-metric-val">${nextText}</span>
        <span class="fsrs-metric-lbl">Próximo repaso</span>
      </div>
      <div class="fsrs-metric-box">
        <span class="fsrs-metric-val">${retPct}</span>
        <span class="fsrs-metric-lbl">Retención estimada hoy</span>
      </div>
      <div class="fsrs-metric-box">
        <span class="fsrs-metric-val">${mem.stability ? `${mem.stability.toFixed(1)}d` : '—'}</span>
        <span class="fsrs-metric-lbl">Estabilidad de memoria</span>
      </div>
      <div class="fsrs-metric-box">
        <span class="fsrs-metric-val">${mem.difficulty ? `${mem.difficulty.toFixed(1)} / 10` : '—'}</span>
        <span class="fsrs-metric-lbl">Dificultad · ${mem.reps || 0} rep. / ${mem.lapses || 0} olv.</span>
      </div>
    </div>

    ${
      deck
        ? `<div class="fsrs-metric-box" style="margin-bottom:12px;">
             <span class="fsrs-metric-lbl">Progreso del tema: <strong>${escapeHtml(deck.name)}</strong></span>
             <span class="fsrs-metric-val" style="font-size:14px;margin-top:4px;">${deckStats.mastered} dominadas · ${deckStats.pending} pendientes · ${deckStats.total} totales</span>
           </div>`
        : ''
    }
    <button class="btn-primary" id="fsrs-close-btn">Entendido</button>`
  );
  document.getElementById('fsrs-close-btn').addEventListener('click', closeModal);
}

function openFilterModal() {
  const tags = store.getAllTags();
  openModal(
    'Filtros del Feed',
    `
    <div class="form-group" style="display:flex;align-items:center;justify-content:space-between;">
      <span class="form-label" style="margin:0;">Solo tarjetas favoritas</span>
      <input type="checkbox" id="flt-fav" ${feedFilter.onlyFavorites ? 'checked' : ''} style="width:20px;height:20px;" />
    </div>
    <div class="form-group" style="display:flex;align-items:center;justify-content:space-between;">
      <span class="form-label" style="margin:0;">Solo pendientes ahora</span>
      <input type="checkbox" id="flt-due" ${feedFilter.onlyDue ? 'checked' : ''} style="width:20px;height:20px;" />
    </div>
    <div class="form-group">
      <label class="form-label">Etiqueta</label>
      <select class="form-select" id="flt-tag">
        <option value="all">Todas las etiquetas</option>
        ${tags.map((t) => `<option value="${escapeHtml(t)}" ${feedFilter.tag === t ? 'selected' : ''}>#${escapeHtml(t)}</option>`).join('')}
      </select>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
      <button class="btn-secondary" id="flt-reset">Limpiar</button>
      <button class="btn-primary" id="flt-apply">Aplicar</button>
    </div>`
  );
  document.getElementById('flt-apply').addEventListener('click', () => {
    feedFilter.onlyFavorites = document.getElementById('flt-fav').checked;
    feedFilter.onlyDue = document.getElementById('flt-due').checked;
    feedFilter.tag = document.getElementById('flt-tag').value;
    closeModal();
    renderFeed();
  });
  document.getElementById('flt-reset').addEventListener('click', () => {
    feedFilter = { areaId: 'all', deckId: 'all', tag: 'all', onlyDue: false, onlyFavorites: false };
    closeModal();
    renderFeed();
  });
}

function openEditCardModal(cardId) {
  const card = store.state.cards.find((c) => c.id === cardId);
  if (!card) return;
  openModal(
    'Editar Tarjeta',
    `
    <div class="form-group">
      <label class="form-label">Frente / Pregunta</label>
      <textarea class="form-textarea" id="edit-front">${escapeHtml(card.front)}</textarea>
    </div>
    <div class="form-group">
      <label class="form-label">Reverso / Nota</label>
      <textarea class="form-textarea" id="edit-back">${escapeHtml(card.back || '')}</textarea>
    </div>
    <div class="form-group">
      <label class="form-label">Etiquetas (separadas por coma)</label>
      <input class="form-input" id="edit-tags" value="${escapeHtml((card.tags || []).join(', '))}" />
    </div>
    <div class="form-group">
      <label class="form-label">Imagen de apoyo en respuesta (opcional)</label>
      <input class="form-input" id="edit-img-url" placeholder="Pega una URL de imagen o sube una abajo..." value="${escapeHtml(card.imageDataUrl && !card.imageDataUrl.startsWith('data:') ? card.imageDataUrl : '')}" style="margin-bottom:8px;" />
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <label class="icon-btn" style="cursor:pointer;">
          Subir imagen
          <input type="file" id="edit-img-file" accept="image/*" style="display:none;" />
        </label>
        <button class="icon-btn" id="edit-clear-img" style="color:#fca5a5;${card.imageDataUrl ? '' : 'display:none;'}">Quitar imagen</button>
      </div>
      <div id="edit-img-preview" style="margin-top:8px;">
        ${card.imageDataUrl ? `<img src="${escapeHtml(card.imageDataUrl)}" style="max-width:100%;max-height:130px;border-radius:10px;border:1px solid var(--border);" />` : ''}
      </div>
    </div>
    ${
      card.sketchDataUrl
        ? `<div class="form-group" style="display:flex;align-items:center;justify-content:space-between;">
             <span class="form-label" style="margin:0;">Tiene recuerdo de dibujo guardado</span>
             <button class="icon-btn" id="edit-clear-sketch" style="color:#fca5a5;">Quitar dibujo</button>
           </div>`
        : ''
    }
    <div style="display:grid;grid-template-columns:1fr 2fr;gap:8px;">
      <button class="btn-secondary" id="edit-delete" style="color:#fca5a5;">Eliminar</button>
      <button class="btn-primary" id="edit-save">Guardar cambios</button>
    </div>`
  );

  let pendingImageDataUrl = card.imageDataUrl || '';
  document.getElementById('edit-img-file')?.addEventListener('change', (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxW = 860;
        const scale = img.width > maxW ? maxW / img.width : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        pendingImageDataUrl = canvas.toDataURL('image/jpeg', 0.78);
        document.getElementById('edit-img-preview').innerHTML = `<img src="${pendingImageDataUrl}" style="max-width:100%;max-height:130px;border-radius:10px;border:1px solid var(--border);" />`;
        document.getElementById('edit-clear-img').style.display = 'inline-flex';
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });

  document.getElementById('edit-img-url')?.addEventListener('input', (ev) => {
    const url = ev.target.value.trim();
    pendingImageDataUrl = url;
    document.getElementById('edit-img-preview').innerHTML = url
      ? `<img src="${escapeHtml(url)}" style="max-width:100%;max-height:130px;border-radius:10px;border:1px solid var(--border);" />`
      : '';
    document.getElementById('edit-clear-img').style.display = url ? 'inline-flex' : 'none';
  });

  document.getElementById('edit-clear-img')?.addEventListener('click', () => {
    pendingImageDataUrl = '';
    document.getElementById('edit-img-url').value = '';
    document.getElementById('edit-img-preview').innerHTML = '';
    document.getElementById('edit-clear-img').style.display = 'none';
  });

  document.getElementById('edit-clear-sketch')?.addEventListener('click', () => {
    store.updateCard(cardId, { sketchDataUrl: undefined });
    showToast('Dibujo quitado de la tarjeta');
    closeModal();
    if (currentView === 'feed') renderFeed();
  });

  document.getElementById('edit-delete').addEventListener('click', () => {
    if (confirm('¿Eliminar esta tarjeta definitivamente?')) {
      store.deleteCard(cardId);
      closeModal();
      showToast('Tarjeta eliminada');
      if (currentView === 'feed') renderFeed();
      if (currentView === 'library') renderLibrary();
    }
  });

  document.getElementById('edit-save').addEventListener('click', () => {
    const front = document.getElementById('edit-front').value.trim();
    const back = document.getElementById('edit-back').value.trim();
    if (!front) return showToast('El frente no puede estar vacío.');
    const tags = document
      .getElementById('edit-tags')
      .value.split(',')
      .map((t) => t.trim().replace(/^#/, ''))
      .filter(Boolean);
    store.updateCard(cardId, { front, back, tags, imageDataUrl: pendingImageDataUrl || undefined });
    closeModal();
    showToast('Tarjeta actualizada');
    if (currentView === 'feed') renderFeed();
    if (currentView === 'library') renderLibrary();
  });
}

function openDeckQuizModal(deckId) {
  const deck = store.getDeck(deckId);
  const deckCards = store.state.cards.filter((c) => c.deckId === deckId);
  if (deckCards.length < 2) {
    showToast('Necesitas al menos 2 tarjetas en este mazo para hacer un Quiz.');
    return;
  }
  const pool = [...deckCards].sort(() => Math.random() - 0.5).slice(0, 10);
  const allBacks = store.state.cards
    .map((c) => (c.back || '').replace(/\{\{c\d+::(.*?)\}\}/g, '$1').trim())
    .filter(Boolean);

  let qIdx = 0;
  let score = 0;
  let answered = false;

  const buildOptions = (card) => {
    if (card.type === 'quiz' && Array.isArray(card.options) && card.options.length >= 2) {
      return { options: card.options, correctIndex: card.correctIndex || 0 };
    }
    const correct = (card.back || '').replace(/\{\{c\d+::(.*?)\}\}/g, '$1').trim() || 'Respuesta correcta';
    const distractors = [...new Set(allBacks.filter((b) => b !== correct))]
      .sort(() => Math.random() - 0.5)
      .slice(0, 3);
    const mixed = [correct, ...distractors].sort(() => Math.random() - 0.5);
    return { options: mixed, correctIndex: mixed.indexOf(correct) };
  };

  const renderQ = () => {
    if (qIdx >= pool.length) {
      const pct = Math.round((score / pool.length) * 100);
      openModal(
        `Quiz completado · ${escapeHtml(deck?.name || 'Mazo')}`,
        `<div style="text-align:center;padding:12px 0;">
           <div style="font-size:34px;font-weight:800;color:var(--accent);">${score} / ${pool.length}</div>
           <p style="color:var(--text-dim);margin:6px 0 16px;">${pct}% de aciertos en este repaso extra</p>
           <button class="btn-primary" id="quiz-retry-btn">Repetir Quiz</button>
         </div>`
      );
      document.getElementById('quiz-retry-btn')?.addEventListener('click', () => openDeckQuizModal(deckId));
      return;
    }
    answered = false;
    const card = pool[qIdx];
    const { options, correctIndex } = buildOptions(card);
    const qText = (card.front || '').replace(/\{\{c\d+::(.*?)(?:::[^}]+)?\}\}/g, '_____');

    openModal(
      `Modo Quiz (${qIdx + 1}/${pool.length}) · ${escapeHtml(deck?.name || '')}`,
      `<div style="font-size:15px;font-weight:700;margin-bottom:14px;line-height:1.45;">${renderMathAndFormatting(qText)}</div>
       <div class="quiz-options" id="modal-quiz-opts">
         ${options.map((opt, oi) => `<button class="quiz-opt-btn" data-mq-opt="${oi}">${renderMathAndFormatting(opt)}</button>`).join('')}
       </div>
       <div id="modal-quiz-feedback" style="margin-top:12px;font-size:13px;color:var(--text-dim);"></div>
       <button class="btn-primary hidden" id="modal-quiz-next" style="margin-top:14px;">${qIdx + 1 >= pool.length ? 'Ver resultado' : 'Siguiente pregunta'}</button>`
    );

    document.querySelectorAll('[data-mq-opt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (answered) return;
        answered = true;
        const chosen = Number(btn.dataset.mqOpt);
        if (chosen === correctIndex) score += 1;
        document.querySelectorAll('[data-mq-opt]').forEach((b, bi) => {
          if (bi === correctIndex) b.classList.add('correct');
          else if (bi === chosen) b.classList.add('wrong');
        });
        const fb = document.getElementById('modal-quiz-feedback');
        if (fb) fb.innerHTML = chosen === correctIndex ? '<strong style="color:var(--accent);">¡Correcto!</strong>' : `<strong style="color:#fca5a5;">Respuesta:</strong> ${renderMathAndFormatting(options[correctIndex])}`;
        document.getElementById('modal-quiz-next')?.classList.remove('hidden');
      });
    });

    document.getElementById('modal-quiz-next')?.addEventListener('click', () => {
      qIdx += 1;
      renderQ();
    });
  };

  renderQ();
}

function openExamDateModal(deckId) {
  const deck = store.getDeck(deckId);
  if (!deck) return;
  openModal(
    'Planificar Examen',
    `
    <div class="form-group">
      <label class="form-label">Fecha de examen para "${escapeHtml(deck.name)}"</label>
      <input type="date" class="form-input" id="exam-date-input" value="${deck.examDate || ''}" />
    </div>
    <p style="font-size:12px;color:var(--text-muted);margin-bottom:14px;">
      Si el examen está a 7 días o menos, el Feed priorizará automáticamente las tarjetas de este mazo.
    </p>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
      <button class="btn-secondary" id="exam-clear">Quitar fecha</button>
      <button class="btn-primary" id="exam-save">Guardar fecha</button>
    </div>`
  );
  document.getElementById('exam-save').addEventListener('click', () => {
    store.setDeckExamDate(deckId, document.getElementById('exam-date-input').value);
    closeModal();
    renderLibrary();
    showToast('Fecha de examen guardada');
  });
  document.getElementById('exam-clear').addEventListener('click', () => {
    store.setDeckExamDate(deckId, null);
    closeModal();
    renderLibrary();
    showToast('Fecha de examen quitada');
  });
}

function openNewAreaModal() {
  openModal(
    'Nueva Área de Vida',
    `
    <div class="form-group">
      <label class="form-label">Nombre</label>
      <input class="form-input" id="new-area-name" placeholder="Ej: Finanzas, Salud, Música..." />
    </div>
    <div class="form-group">
      <label class="form-label">Icono</label>
      <select class="form-select" id="new-area-icon">
        <option value="folder">Carpeta</option>
        <option value="graduation">Universidad</option>
        <option value="cpu">Tecnología</option>
        <option value="globe">Idiomas</option>
        <option value="rocket">Negocio</option>
        <option value="brain">Mente / Hábitos</option>
      </select>
    </div>
    <div class="form-group">
      <label class="form-label">Color</label>
      <input type="color" class="form-input" id="new-area-color" value="#38bdf8" style="height:44px;padding:4px;" />
    </div>
    <button class="btn-primary" id="save-new-area">Crear Área</button>`
  );
  document.getElementById('save-new-area').addEventListener('click', () => {
    const name = document.getElementById('new-area-name').value.trim();
    if (!name) return;
    store.addArea({
      name,
      icon: document.getElementById('new-area-icon').value,
      color: document.getElementById('new-area-color').value,
    });
    closeModal();
    renderLibrary();
    showToast('Área creada');
  });
}

function openNewDeckModal(areaId) {
  openModal(
    'Nuevo Mazo',
    `
    <div class="form-group">
      <label class="form-label">Nombre del mazo</label>
      <input class="form-input" id="new-deck-name" placeholder="Ej: Ecuaciones Diferenciales" />
    </div>
    <div class="form-group">
      <label class="form-label">Icono</label>
      <select class="form-select" id="new-deck-icon">
        <option value="book">Libro</option>
        <option value="sigma">Matemáticas</option>
        <option value="atom">Física / Ciencia</option>
        <option value="code">Código</option>
        <option value="layers">Arquitectura</option>
        <option value="target">Estrategia</option>
      </select>
    </div>
    <button class="btn-primary" id="save-new-deck">Crear Mazo</button>`
  );
  document.getElementById('save-new-deck').addEventListener('click', () => {
    const name = document.getElementById('new-deck-name').value.trim();
    if (!name) return;
    store.addDeck({
      areaId,
      name,
      icon: document.getElementById('new-deck-icon').value,
    });
    closeModal();
    renderLibrary();
    showToast('Mazo creado');
  });
}

// ==================== BOOTSTRAP ====================
function init() {
  // Bottom nav
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  document.getElementById('hud-streak-btn').addEventListener('click', () => switchView('progress'));
  document.getElementById('hud-filter-btn').addEventListener('click', openFilterModal);
  document.getElementById('hud-undo-btn').addEventListener('click', () => {
    const restoredId = store.undoLastReview();
    if (restoredId) {
      haptic(10);
      revealedCardIds.delete(restoredId);
      showToast('Último repaso deshecho');
      renderFeed();
    }
  });
  document.getElementById('btn-new-area').addEventListener('click', openNewAreaModal);

  // Studio tabs
  document.querySelectorAll('.studio-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      currentStudioTab = tab.dataset.tab;
      renderStudio();
    });
  });

  // AI sheet
  document.getElementById('ai-sheet-close').addEventListener('click', () => {
    document.getElementById('ai-sheet-backdrop').classList.add('hidden');
  });
  document.getElementById('ai-sheet-expand').addEventListener('click', () => {
    const sheet = document.querySelector('.ai-sheet-floating');
    const expanded = sheet.classList.toggle('ai-sheet-expanded');
    document.getElementById('ai-sheet-expand').innerHTML = icon(expanded ? 'minimize' : 'maximize', { size: 14 });
  });
  document.getElementById('ai-sheet-clear').addEventListener('click', () => {
    if (!activeAiCardId) return;
    const card = store.state.cards.find((c) => c.id === activeAiCardId);
    if (!card) return;
    store.updateCard(card.id, { aiHistory: [] });
    renderAiHistory(card, document.getElementById('ai-sheet-response'));
    showToast('Chat de esta tarjeta limpiado');
  });
  document.getElementById('ai-sheet-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'ai-sheet-backdrop') {
      document.getElementById('ai-sheet-backdrop').classList.add('hidden');
    }
  });
  document.querySelectorAll('[data-ai-mode]').forEach((btn) => {
    btn.addEventListener('click', () => runAiTutor(btn.dataset.aiMode));
  });
  document.getElementById('ai-custom-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = document.getElementById('ai-custom-input');
    const q = input.value.trim();
    if (!q) return;
    input.value = '';
    runAiTutor('custom', q);
  });

  // Scratchpad sheet
  document.getElementById('sketch-sheet-close').addEventListener('click', closeSketchSheet);
  document.getElementById('sketch-just-close').addEventListener('click', closeSketchSheet);
  document.getElementById('sketch-sheet-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'sketch-sheet-backdrop') closeSketchSheet();
  });
  document.querySelectorAll('[data-sketch-color]').forEach((dot) => {
    dot.addEventListener('click', () => {
      document.querySelectorAll('[data-sketch-color]').forEach((d) => d.classList.remove('active'));
      dot.classList.add('active');
      sketchPad?.setColor(dot.dataset.sketchColor);
    });
  });
  document.getElementById('sketch-undo-btn').addEventListener('click', () => sketchPad?.undo());
  document.getElementById('sketch-clear-btn').addEventListener('click', () => sketchPad?.clear());
  document.getElementById('sketch-save-card').addEventListener('click', () => {
    if (!activeSketchCardId || !sketchPad) return;
    const dataUrl = sketchPad.toDataUrl();
    store.updateCard(activeSketchCardId, { sketchDataUrl: dataUrl || undefined });
    closeSketchSheet();
    showToast(dataUrl ? 'Recuerdo visual guardado en la tarjeta' : 'Dibujo vacío limpiado');
    renderFeed();
  });

  // Generic modal
  document.getElementById('modal-close').addEventListener('click', closeModal);
  document.getElementById('modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });

  // Service Worker
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  // Initial render
  renderFeed();
  window.addEventListener('load', () => renderFeed());
}

init();
