/**
 * FSRS-5 (Free Spaced Repetition Scheduler) implementation
 * Designed for accurate spaced repetition with intuitive interval previews.
 */

export const State = {
  New: 0,
  Learning: 1,
  Review: 2,
  Relearning: 3,
};

export const Rating = {
  Again: 1,
  Hard: 2,
  Good: 3,
  Easy: 4,
};

// Default FSRS-5 parameters
const DEFAULT_WEIGHTS = [
  0.40255, 1.18385, 3.173, 15.69105,
  7.1949, 0.5345, 1.4604, 0.0046,
  1.54575, 0.1192, 1.01925, 1.9395,
  0.11, 0.29605, 2.2698, 0.2315,
  2.9898, 0.51655, 0.6621,
];

const DECAY = -0.5;
const FACTOR = 19 / 81; // Ensures R(S, S) = 0.9

function clamp(val, min, max) {
  return Math.min(Math.max(val, min), max);
}

export class FSRS {
  constructor(options = {}) {
    this.w = options.w || DEFAULT_WEIGHTS;
    this.requestRetention = options.requestRetention ?? 0.9;
    this.maximumInterval = options.maximumInterval ?? 36500;
  }

  initStability(rating) {
    return Math.max(this.w[rating - 1], 0.1);
  }

  initDifficulty(rating) {
    const d = this.w[4] - Math.exp(this.w[5] * (rating - 1)) + 1;
    return clamp(d, 1, 10);
  }

  forgettingCurve(elapsedDays, stability) {
    if (stability <= 0) return 0;
    return Math.pow(1 + FACTOR * (elapsedDays / stability), DECAY);
  }

  nextInterval(stability) {
    const raw = (stability / FACTOR) * (Math.pow(this.requestRetention, 1 / DECAY) - 1);
    return clamp(Math.round(raw), 1, this.maximumInterval);
  }

  nextDifficulty(d, rating) {
    const nextD = d - this.w[6] * (rating - 3);
    const meanReverted = this.w[7] * this.initDifficulty(Rating.Easy) + (1 - this.w[7]) * nextD;
    return clamp(meanReverted, 1, 10);
  }

  nextRecallStability(d, s, r, rating) {
    const hardPenalty = rating === Rating.Hard ? this.w[15] : 1;
    const easyBonus = rating === Rating.Easy ? this.w[16] : 1;
    const factor =
      Math.exp(this.w[8]) *
      (11 - d) *
      Math.pow(s, -this.w[9]) *
      (Math.exp((1 - r) * this.w[10]) - 1) *
      hardPenalty *
      easyBonus +
      1;
    return clamp(s * factor, 0.1, this.maximumInterval);
  }

  nextForgetStability(d, s, r) {
    const nextS =
      this.w[11] *
      Math.pow(d, -this.w[12]) *
      (Math.pow(s + 1, this.w[13]) - 1) *
      Math.exp((1 - r) * this.w[14]);
    return clamp(Math.min(nextS, s), 0.1, this.maximumInterval);
  }

  shortTermStability(s, rating) {
    return clamp(s * Math.exp(this.w[17] * (rating - 3 + this.w[18])), 0.1, this.maximumInterval);
  }

  /**
   * Computes the next state and due date for a card given a rating and current timestamp.
   * Returns { card: updatedMemoryFields, minutesOffset: number, label: string }
   */
  schedule(card, rating, nowMs = Date.now()) {
    const mem = card.fsrs || {
      state: State.New,
      due: nowMs,
      stability: 0,
      difficulty: 5,
      elapsed_days: 0,
      scheduled_days: 0,
      reps: 0,
      lapses: 0,
      last_review: null,
    };

    const elapsedDays = mem.last_review
      ? Math.max(0, (nowMs - mem.last_review) / 86400000)
      : 0;

    let nextState = mem.state;
    let nextS = mem.stability;
    let nextD = mem.difficulty;
    let scheduledDays = 0;
    let minutesOffset = 0;
    let lapses = mem.lapses || 0;

    if (mem.state === State.New) {
      nextS = this.initStability(rating);
      nextD = this.initDifficulty(rating);

      if (rating === Rating.Again) {
        nextState = State.Learning;
        minutesOffset = 10;
        scheduledDays = 0;
      } else if (rating === Rating.Hard) {
        nextState = State.Learning;
        minutesOffset = 12 * 60; // 12h
        scheduledDays = 0;
      } else if (rating === Rating.Good) {
        nextState = State.Review;
        scheduledDays = 1;
        minutesOffset = scheduledDays * 1440;
      } else {
        nextState = State.Review;
        scheduledDays = 4;
        minutesOffset = scheduledDays * 1440;
      }
    } else if (mem.state === State.Learning || mem.state === State.Relearning) {
      nextS = this.shortTermStability(mem.stability || this.initStability(rating), rating);
      nextD = this.nextDifficulty(mem.difficulty || 5, rating);

      if (rating === Rating.Again) {
        nextState = mem.state;
        minutesOffset = 10;
        scheduledDays = 0;
      } else if (rating === Rating.Hard) {
        nextState = mem.state;
        minutesOffset = 6 * 60; // 6h
        scheduledDays = 0;
      } else if (rating === Rating.Good) {
        nextState = State.Review;
        scheduledDays = Math.max(1, this.nextInterval(nextS));
        minutesOffset = scheduledDays * 1440;
      } else {
        nextState = State.Review;
        scheduledDays = Math.max(3, this.nextInterval(nextS * 1.3));
        minutesOffset = scheduledDays * 1440;
      }
    } else {
      // State.Review
      const r = this.forgettingCurve(elapsedDays, mem.stability);
      nextD = this.nextDifficulty(mem.difficulty, rating);

      if (rating === Rating.Again) {
        lapses += 1;
        nextState = State.Relearning;
        nextS = this.nextForgetStability(nextD, mem.stability, r);
        minutesOffset = 15;
        scheduledDays = 0;
      } else {
        nextState = State.Review;
        nextS = this.nextRecallStability(nextD, mem.stability, r, rating);
        scheduledDays = this.nextInterval(nextS);
        // Ensure monotonic ordering between Hard <= Good <= Easy
        if (rating === Rating.Hard) {
          scheduledDays = Math.max(1, Math.min(scheduledDays, Math.round(mem.scheduled_days * 1.2) || 1));
        } else if (rating === Rating.Good) {
          scheduledDays = Math.max(1, scheduledDays);
        } else if (rating === Rating.Easy) {
          scheduledDays = Math.max(2, Math.round(scheduledDays * 1.15));
        }
        minutesOffset = scheduledDays * 1440;
      }
    }

    const nextDue = nowMs + minutesOffset * 60 * 1000;

    return {
      fsrs: {
        state: nextState,
        due: nextDue,
        stability: Number(nextS.toFixed(4)),
        difficulty: Number(nextD.toFixed(4)),
        elapsed_days: Number(elapsedDays.toFixed(2)),
        scheduled_days: scheduledDays,
        reps: (mem.reps || 0) + 1,
        lapses,
        last_review: nowMs,
      },
      minutesOffset,
      label: formatInterval(minutesOffset),
    };
  }

  previewAll(card, nowMs = Date.now()) {
    return {
      [Rating.Again]: this.schedule(card, Rating.Again, nowMs),
      [Rating.Hard]: this.schedule(card, Rating.Hard, nowMs),
      [Rating.Good]: this.schedule(card, Rating.Good, nowMs),
      [Rating.Easy]: this.schedule(card, Rating.Easy, nowMs),
    };
  }

  /**
   * Computes current retrievability [0..1] for a card.
   */
  retrievability(card, nowMs = Date.now()) {
    const mem = card.fsrs;
    if (!mem || mem.state === State.New || !mem.last_review) return 0;
    const elapsedDays = Math.max(0, (nowMs - mem.last_review) / 86400000);
    return this.forgettingCurve(elapsedDays, mem.stability);
  }
}

export function formatInterval(minutes) {
  if (minutes < 60) {
    return `en ${Math.max(1, Math.round(minutes))}m`;
  }
  const hours = minutes / 60;
  if (hours < 24) {
    return `en ${Math.round(hours)}h`;
  }
  const days = hours / 24;
  if (days < 30) {
    return `en ${Math.round(days)}d`;
  }
  const months = days / 30;
  if (months < 12) {
    return `en ${months.toFixed(1).replace(/\.0$/, '')}m`;
  }
  const years = days / 365;
  return `en ${years.toFixed(1).replace(/\.0$/, '')}a`;
}

export function getMasteryLevel(card) {
  const mem = card.fsrs;
  if (!mem || mem.state === State.New) return 'new';
  if (mem.state === State.Learning || mem.state === State.Relearning) return 'learning';
  if ((mem.stability || 0) >= 21) return 'mastered';
  return 'young';
}

/**
 * Builds an interleaved "Anti-Scroll" feed queue:
 * 1. Due/Overdue Learning & Review cards first (sorted by urgency/retrievability)
 * 2. Interleaved New cards across different areas so the feed feels varied like TikTok/Reels
 */
export function buildFeedQueue(cards, options = {}) {
  const {
    areaId = 'all',
    deckId = 'all',
    tag = 'all',
    onlyDue = false,
    onlyFavorites = false,
    examDeckIds = new Set(),
    nowMs = Date.now(),
    fsrs = new FSRS(),
  } = options;

  const filtered = cards.filter((c) => {
    if (areaId !== 'all' && c.areaId !== areaId) return false;
    if (deckId !== 'all' && c.deckId !== deckId) return false;
    if (tag !== 'all' && !(c.tags || []).includes(tag)) return false;
    if (onlyFavorites && !c.favorite) return false;
    return true;
  });

  const dueCards = [];
  const newCards = [];
  const upcomingCards = [];

  for (const card of filtered) {
    const state = card.fsrs?.state ?? State.New;
    const due = card.fsrs?.due ?? 0;

    if (state === State.New) {
      newCards.push(card);
    } else if (due <= nowMs) {
      dueCards.push(card);
    } else if (!onlyDue) {
      upcomingCards.push(card);
    }
  }

  // Sort due cards: exam-priority decks first, then learning/relearning, then lowest retrievability
  dueCards.sort((a, b) => {
    const ea = examDeckIds.has(a.deckId) ? 1 : 0;
    const eb = examDeckIds.has(b.deckId) ? 1 : 0;
    if (ea !== eb) return eb - ea;
    const sa = a.fsrs?.state ?? 0;
    const sb = b.fsrs?.state ?? 0;
    if ((sa === State.Learning || sa === State.Relearning) && sb === State.Review) return -1;
    if ((sb === State.Learning || sb === State.Relearning) && sa === State.Review) return 1;
    return fsrs.retrievability(a, nowMs) - fsrs.retrievability(b, nowMs);
  });

  // Interleave new cards by areaId so the user doesn't see 10 cards of the same subject in a row
  const byArea = new Map();
  for (const c of newCards) {
    if (!byArea.has(c.areaId)) byArea.set(c.areaId, []);
    byArea.get(c.areaId).push(c);
  }
  const interleavedNew = [];
  let added = true;
  while (added) {
    added = false;
    for (const list of byArea.values()) {
      if (list.length > 0) {
        interleavedNew.push(list.shift());
        added = true;
      }
    }
  }

  // Mix: 2 due cards, 1 new card, repeat — keeps dopamine & variety high
  const queue = [];
  let di = 0;
  let ni = 0;
  while (di < dueCards.length || ni < interleavedNew.length) {
    if (di < dueCards.length) queue.push(dueCards[di++]);
    if (di < dueCards.length) queue.push(dueCards[di++]);
    if (ni < interleavedNew.length) queue.push(interleavedNew[ni++]);
  }

  if (!onlyDue && queue.length < 15) {
    upcomingCards.sort((a, b) => (a.fsrs?.due ?? 0) - (b.fsrs?.due ?? 0));
    for (const c of upcomingCards) {
      if (queue.length >= 25) break;
      queue.push(c);
    }
  }

  return {
    queue,
    dueCount: dueCards.length,
    newCount: newCards.length,
    totalMatching: filtered.length,
  };
}
