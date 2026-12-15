import { FSRS, getMasteryLevel, State } from './fsrs.js';
import { SEED_AREAS, SEED_DECKS, createSeedCards } from './seed.js';

const STORAGE_KEY = 'onrad4r_flash_feed_v1';

export function todayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function defaultState() {
  return {
    version: 1,
    areas: structuredClone(SEED_AREAS),
    decks: structuredClone(SEED_DECKS),
    cards: createSeedCards(),
    // dailyStats: { "2026-12-14": { reviews: 12, goodOrEasy: 10, secondsSaved: 420 } }
    dailyStats: {},
    xp: 0,
    settings: {
      dailyGoal: 25,
      requestRetention: 0.9,
      autoScrollOnRate: true,
      geminiApiKey: '',
      geminiModel: 'gemini-2.5-flash',
    },
  };
}

class Store {
  constructor() {
    this.state = this.load();
    this.listeners = new Set();
    this.fsrs = new FSRS({ requestRetention: this.state.settings.requestRetention });
  }

  load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      return {
        ...defaultState(),
        ...parsed,
        settings: {
          ...defaultState().settings,
          ...(parsed.settings || {}),
        },
      };
    } catch {
      return defaultState();
    }
  }

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch (err) {
      console.error('Error saving state:', err);
    }
    this.notify();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  notify() {
    for (const fn of this.listeners) fn(this.state);
  }

  updateSettings(patch) {
    this.state.settings = { ...this.state.settings, ...patch };
    this.fsrs = new FSRS({ requestRetention: this.state.settings.requestRetention });
    this.save();
  }

  getArea(areaId) {
    return this.state.areas.find((a) => a.id === areaId);
  }

  getDeck(deckId) {
    return this.state.decks.find((d) => d.id === deckId);
  }

  getAllTags() {
    const set = new Set();
    for (const c of this.state.cards) {
      for (const t of c.tags || []) set.add(t);
    }
    return [...set].sort();
  }

  reviewCard(cardId, rating, elapsedSeconds = 20) {
    const card = this.state.cards.find((c) => c.id === cardId);
    if (!card) return null;

    const nowMs = Date.now();
    const key = todayKey(new Date(nowMs));
    const prevDay = this.state.dailyStats[key] ? { ...this.state.dailyStats[key] } : null;

    // Save snapshot for 1-step Undo
    this.lastUndo = {
      cardId,
      prevFsrs: structuredClone(card.fsrs),
      prevXp: this.state.xp,
      dayKey: key,
      prevDay,
    };

    const result = this.fsrs.schedule(card, rating, nowMs);
    card.fsrs = result.fsrs;

    if (!this.state.dailyStats[key]) {
      this.state.dailyStats[key] = { reviews: 0, goodOrEasy: 0, secondsSaved: 0 };
    }
    const day = this.state.dailyStats[key];
    day.reviews += 1;
    if (rating >= 3) day.goodOrEasy += 1;
    day.secondsSaved += Math.min(Math.max(elapsedSeconds, 12), 60);

    this.state.xp += rating >= 3 ? 15 : 8;

    this.save();
    return result;
  }

  canUndo() {
    return Boolean(this.lastUndo);
  }

  undoLastReview() {
    if (!this.lastUndo) return null;
    const { cardId, prevFsrs, prevXp, dayKey, prevDay } = this.lastUndo;
    const card = this.state.cards.find((c) => c.id === cardId);
    if (card) {
      card.fsrs = prevFsrs;
    }
    this.state.xp = prevXp;
    if (prevDay) {
      this.state.dailyStats[dayKey] = prevDay;
    } else {
      delete this.state.dailyStats[dayKey];
    }
    this.lastUndo = null;
    this.save();
    return cardId;
  }

  updateCard(cardId, patch) {
    const card = this.state.cards.find((c) => c.id === cardId);
    if (!card) return null;
    Object.assign(card, patch);
    this.save();
    return card;
  }

  setDeckExamDate(deckId, isoDateOrEmpty) {
    const deck = this.state.decks.find((d) => d.id === deckId);
    if (!deck) return;
    deck.examDate = isoDateOrEmpty || null;
    this.save();
  }

  clearAiHistoryForFilter({ areaId = 'all', deckId = 'all' } = {}) {
    let cleared = 0;
    for (const c of this.state.cards) {
      if (deckId !== 'all' && c.deckId !== deckId) continue;
      if (areaId !== 'all' && c.areaId !== areaId) continue;
      if (Array.isArray(c.aiHistory) && c.aiHistory.length > 0) {
        c.aiHistory = [];
        cleared += 1;
      }
    }
    if (cleared > 0) this.save();
    return cleared;
  }

  toggleFavorite(cardId) {
    const card = this.state.cards.find((c) => c.id === cardId);
    if (!card) return;
    card.favorite = !card.favorite;
    this.save();
  }

  addArea({ name, icon = 'folder', color = '#38bdf8', description = '' }) {
    const id = name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || `area-${Date.now()}`;
    if (this.state.areas.some((a) => a.id === id)) return id;
    this.state.areas.push({ id, name, icon, color, description });
    this.save();
    return id;
  }

  addDeck({ areaId, name, icon = 'book' }) {
    const id = `${areaId}-${name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')}-${Math.random().toString(36).slice(2, 6)}`;
    this.state.decks.push({ id, areaId, name, icon, examDate: null });
    this.save();
    return id;
  }

  addCards(cardsToAdd) {
    const nowMs = Date.now();
    const created = cardsToAdd.map((c, idx) => ({
      id: c.id || `card-${nowMs}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      areaId: c.areaId || 'personal',
      deckId: c.deckId || 'mental-models',
      type: c.type || 'basic',
      front: c.front,
      back: c.back || '',
      sketchDataUrl: c.sketchDataUrl || undefined,
      options: c.options || undefined,
      correctIndex: c.correctIndex ?? undefined,
      tags: Array.isArray(c.tags) ? c.tags : [],
      favorite: Boolean(c.favorite),
      fsrs: c.fsrs || {
        state: State.New,
        due: nowMs,
        stability: 0,
        difficulty: 5,
        elapsed_days: 0,
        scheduled_days: 0,
        reps: 0,
        lapses: 0,
        last_review: null,
      },
      createdAt: c.createdAt || nowMs,
    }));

    this.state.cards.unshift(...created);
    this.save();
    return created.length;
  }

  deleteCard(cardId) {
    this.state.cards = this.state.cards.filter((c) => c.id !== cardId);
    this.save();
  }

  importFullBackup(jsonObj) {
    if (!jsonObj || !Array.isArray(jsonObj.cards)) {
      throw new Error('Formato de respaldo inválido.');
    }
    this.state = {
      ...defaultState(),
      ...jsonObj,
      settings: {
        ...this.state.settings,
        ...(jsonObj.settings || {}),
      },
    };
    this.save();
  }

  resetToSeed() {
    localStorage.removeItem(STORAGE_KEY);
    this.state = defaultState();
    this.save();
  }

  getStreakInfo() {
    const stats = this.state.dailyStats;
    const today = new Date();
    const todayStr = todayKey(today);
    let streak = 0;

    // Count consecutive days ending today or yesterday
    const cursor = new Date(today);
    if (!stats[todayStr]?.reviews) {
      cursor.setDate(cursor.getDate() - 1);
    }
    while (true) {
      const k = todayKey(cursor);
      if (stats[k]?.reviews > 0) {
        streak += 1;
        cursor.setDate(cursor.getDate() - 1);
      } else {
        break;
      }
    }

    // Last 7 days array for weekly lightning bolts
    const last7 = [];
    const dayNames = ['Do', 'Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá'];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const k = todayKey(d);
      last7.push({
        key: k,
        label: dayNames[d.getDay()],
        active: (stats[k]?.reviews || 0) > 0,
        reviews: stats[k]?.reviews || 0,
        isToday: i === 0,
      });
    }

    const todayData = stats[todayStr] || { reviews: 0, goodOrEasy: 0, secondsSaved: 0 };
    const totalReviews = Object.values(stats).reduce((acc, d) => acc + (d.reviews || 0), 0);
    const totalGood = Object.values(stats).reduce((acc, d) => acc + (d.goodOrEasy || 0), 0);
    const totalSecondsSaved = Object.values(stats).reduce((acc, d) => acc + (d.secondsSaved || 0), 0);

    return {
      streak,
      last7,
      todayReviews: todayData.reviews,
      todayMinutesSaved: Math.round((todayData.secondsSaved || 0) / 60),
      totalMinutesSaved: Math.round(totalSecondsSaved / 60),
      retentionRate: totalReviews > 0 ? Math.round((totalGood / totalReviews) * 100) : 100,
      level: Math.floor(this.state.xp / 150) + 1,
      xpInLevel: this.state.xp % 150,
    };
  }

  getAreaStats(areaId, nowMs = Date.now()) {
    const cards = this.state.cards.filter((c) => c.areaId === areaId);
    let pending = 0;
    let mastered = 0;
    for (const c of cards) {
      const st = c.fsrs?.state ?? State.New;
      if (st === State.New || (c.fsrs?.due ?? 0) <= nowMs) pending += 1;
      if (getMasteryLevel(c) === 'mastered') mastered += 1;
    }
    return {
      total: cards.length,
      pending,
      mastered,
      masteryPct: cards.length > 0 ? Math.round((mastered / cards.length) * 100) : 0,
    };
  }

  getDeckStats(deckId, nowMs = Date.now()) {
    const cards = this.state.cards.filter((c) => c.deckId === deckId);
    let pending = 0;
    let mastered = 0;
    for (const c of cards) {
      const st = c.fsrs?.state ?? State.New;
      if (st === State.New || (c.fsrs?.due ?? 0) <= nowMs) pending += 1;
      if (getMasteryLevel(c) === 'mastered') mastered += 1;
    }
    return {
      total: cards.length,
      pending,
      mastered,
    };
  }
}

export const store = new Store();
