/**
 * Importer & Exporter supporting:
 * 1. Beymar's anki_bridge Markdown format (Q? / A, c? {{c1::...}}, cl)
 * 2. Anki TSV / CSV (Front<TAB>Back<TAB>Tags)
 * 3. Full JSON backup
 */

export function parseAnkiBridgeMarkdown(mdText, areaId, deckId, defaultTags = []) {
  const blocks = mdText
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);

  const cards = [];

  for (const block of blocks) {
    // Skip markdown headings or metadata lines
    if (block.startsWith('#') || block.startsWith('---')) continue;

    const lines = block.split('\n').map((l) => l.trimEnd());
    const first = lines[0].trim();

    if (first.startsWith('c?') || first.startsWith('C?')) {
      const front = first.slice(2).trim();
      const extra = lines.slice(1).join('\n').trim();
      if (front) {
        cards.push({
          areaId,
          deckId,
          type: 'cloze',
          front,
          back: extra,
          tags: [...defaultTags, 'cloze'],
        });
      }
    } else if (first.startsWith('Q?') || first.startsWith('q?')) {
      const front = first.slice(2).trim();
      const back = lines.slice(1).join('\n').trim();
      if (front && back) {
        cards.push({
          areaId,
          deckId,
          type: 'basic',
          front,
          back,
          tags: [...defaultTags],
        });
      }
    } else if (lines.length >= 2) {
      // Generic 2+ line block: first line = front, rest = back
      const front = first.replace(/^[-*]\s+/, '').trim();
      const back = lines.slice(1).join('\n').trim();
      if (front && back) {
        cards.push({
          areaId,
          deckId,
          type: front.includes('{{c1::') ? 'cloze' : 'basic',
          front,
          back,
          tags: [...defaultTags],
        });
      }
    }
  }

  return cards;
}

export function parseTsvOrCsv(text, areaId, deckId, defaultTags = []) {
  const lines = text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const cards = [];
  for (const line of lines) {
    const sep = line.includes('\t') ? '\t' : ';';
    const parts = line.split(sep);
    if (parts.length < 2) continue;

    const front = parts[0].trim();
    const back = parts[1].trim();
    const rawTags = parts[2] ? parts[2].trim().split(/\s+/).filter(Boolean) : [];

    if (!front || !back) continue;
    cards.push({
      areaId,
      deckId,
      type: front.includes('{{c1::') ? 'cloze' : 'basic',
      front,
      back,
      tags: [...new Set([...defaultTags, ...rawTags])],
    });
  }
  return cards;
}

export function exportCardsToAnkiTsv(cards, areas, decks) {
  const areaMap = new Map(areas.map((a) => [a.id, a.name]));
  const deckMap = new Map(decks.map((d) => [d.id, d.name]));

  const header = [
    '#separator:tab',
    '#html:true',
    '#deck column:1',
    '#tags column:4',
  ];

  const rows = cards.map((c) => {
    const areaName = (areaMap.get(c.areaId) || 'General').replace(/\s+/g, '_');
    const deckName = (deckMap.get(c.deckId) || 'Default').replace(/\s+/g, '_');
    const fullDeck = `${areaName}::${deckName}`;
    const front = (c.front || '').replace(/\t/g, ' ').replace(/\n/g, '<br>');
    const back = (c.back || '').replace(/\t/g, ' ').replace(/\n/g, '<br>');
    const tags = (c.tags || []).join(' ');
    return `${fullDeck}\t${front}\t${back}\t${tags}`;
  });

  return [...header, ...rows].join('\n');
}

export function downloadTextFile(filename, content, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
