/**
 * Integrated AI Tutor & Card Generator using Google Gemini REST API.
 * Runs client-side using the user's own Gemini API key stored in localStorage.
 */

async function callLLM(apiKey, model, prompt, systemInstruction = '') {
  if (!apiKey) {
    throw new Error('NO_API_KEY');
  }

  const cleanKey = apiKey.trim();

  // 1. Groq (free, fast, browser CORS friendly, gsk_...)
  if (cleanKey.startsWith('gsk_')) {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${cleanKey}`,
      },
      body: JSON.stringify({
        model: 'llama-3.3-70b-versatile',
        messages: [
          ...(systemInstruction ? [{ role: 'system', content: systemInstruction }] : []),
          { role: 'user', content: prompt },
        ],
        temperature: 0.45,
        max_tokens: 1024,
      }),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Groq API (${res.status}): ${errText.slice(0, 180)}`);
    }
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (!text) throw new Error('Respuesta vacía de Groq.');
    return text.trim();
  }

  // 2. OpenRouter (sk-or-...)
  if (cleanKey.startsWith('sk-or-')) {
    const callOR = async (orModel) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      try {
        const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
          method: 'POST',
          signal: ctrl.signal,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${cleanKey}`,
            'HTTP-Referer': window.location.origin,
            'X-Title': 'RADAR FlashFeed',
          },
          body: JSON.stringify({
            model: orModel,
            messages: [
              ...(systemInstruction ? [{ role: 'system', content: systemInstruction }] : []),
              { role: 'user', content: prompt },
            ],
            temperature: 0.45,
            max_tokens: 3072,
          }),
        });
        if (!res.ok) {
          const errText = await res.text();
          return { ok: false, status: res.status, error: `OpenRouter API (${res.status}): ${errText.slice(0, 220)}` };
        }
        const data = await res.json();
        const raw = data?.choices?.[0]?.message?.content || '';
        const text = raw.replace(/<(?:think|thought)>[\s\S]*?<\/(?:think|thought)>/gi, '').trim();
        if (!text) return { ok: false, status: 500, error: 'Respuesta vacía de OpenRouter.' };
        return { ok: true, text };
      } catch (e) {
        return { ok: false, status: 0, error: e?.name === 'AbortError' ? 'Tiempo de espera agotado en OpenRouter.' : (e?.message || 'Error de red') };
      } finally {
        clearTimeout(timer);
      }
    };

    const models = ['google/gemma-4-26b-a4b-it:free', 'nvidia/nemotron-3.5-lightning:free', 'openrouter/free', 'google/gemma-4-31b-it:free'];
    let lastErr = 'Error desconocido en OpenRouter.';
    for (const m of models) {
      const out = await callOR(m);
      if (out.ok) return out.text;
      lastErr = out.error;
      if (out.status === 401 || out.status === 403) break;
    }
    throw new Error(lastErr);
  }

  // 3. Google Gemini (AIza... or AQ....)
  const modelId = encodeURIComponent(model || 'gemini-2.5-flash');

  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: 0.45,
      maxOutputTokens: 1024,
    },
  };

  if (systemInstruction) {
    body.systemInstruction = { parts: [{ text: systemInstruction }] };
  }

  const endpoint1 = `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent`;
  let res = await fetch(endpoint1, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': cleanKey,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok && (res.status === 400 || res.status === 401) && cleanKey.startsWith('AQ.')) {
    const endpoint2 = `https://aiplatform.googleapis.com/v1/publishers/google/models/${modelId}:generateContent?key=${encodeURIComponent(cleanKey)}`;
    res = await fetch(endpoint2, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API (${res.status}): ${errText.slice(0, 180)}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    throw new Error('Respuesta vacía de Gemini.');
  }
  return text.trim();
}

export async function explainCardWithAI({ apiKey, model, card, areaName, deckName, mode = 'simple', customQuestion = '' }) {
  const sys =
    'Eres un tutor claro y directo. Responde SIEMPRE en español. Usa ### para títulos cortos, **negrita** en las palabras clave principales, viñetas (- ), > Clave: para el resumen final, fórmulas \\( ... \\) si aplica, usa ```mermaid (flowchart TD o mindmap SIN paréntesis ni LaTeX dentro de nodos, o pon comillas A["texto"]) o ```svg (viewBox="0 0 360 180", trazos claros #7dd3fc/#bef264/#f59e0b) cuando ayude a visualizar; y si existe un diagrama o foto real conocida de Wikipedia que aporte claridad visual, incluye una línea [[IMG: término corto en español o inglés]].';

  const modePrompts = {
    simple: `Explica esta flashcard de forma ultra clara y sin rodeos. Si ayuda a entenderlo mejor, incluye una analogía breve o un mini esquema.\nÁrea: ${areaName} / ${deckName}\nPregunta: ${card.front}\nRespuesta: ${card.back}`,
    diagram: `Crea un esquema visual claro que explique esta flashcard: usa \`\`\`svg (viewBox="0 0 360 180", fondo transparente, trazos y textos claros #f4f4f5, #7dd3fc, #bef264, #f59e0b) si es físico/geométrico/vectorial, o \`\`\`mermaid (flowchart TD o mindmap, máximo 7 nodos simples) si es un proceso o mapa conceptual, seguido de 2 líneas de resumen.\nÁrea: ${areaName} / ${deckName}\nPregunta: ${card.front}\nRespuesta: ${card.back}`,
    example: `Dame un ejemplo práctico y concreto (o caso real / fragmento de código si aplica) para entender esta flashcard:\nÁrea: ${areaName} / ${deckName}\nPregunta: ${card.front}\nRespuesta: ${card.back}`,
    mnemonic: `Crea una regla mnemotécnica, analogía memorable o truco mental corto para nunca olvidar esta flashcard:\nPregunta: ${card.front}\nRespuesta: ${card.back}`,
    image: `Sugiere el mejor término para buscar una imagen o diagrama educativo real en Wikipedia sobre esta flashcard usando exactamente la línea [[IMG: término de búsqueda corto]] y explica en 3 líneas qué se debe observar en esa imagen.\nÁrea: ${areaName} / ${deckName}\nPregunta: ${card.front}\nRespuesta: ${card.back}`,
    quiz: `Basado en esta flashcard, hazme 1 pregunta corta de aplicación (tipo caso real o pregunta trampa) para comprobar si de verdad lo entendí. Al final pon "Pista:" sin regalar la respuesta completa.\nPregunta: ${card.front}\nRespuesta: ${card.back}`,
    custom: `Contexto de la flashcard (${areaName} / ${deckName}):\nPregunta: ${card.front}\nRespuesta: ${card.back}\n\nPregunta del estudiante: ${customQuestion}`,
  };

  const prompt = modePrompts[mode] || modePrompts.simple;
  return callLLM(apiKey, model, prompt, sys);
}

export async function generateHintWithAI({ apiKey, model, card }) {
  const sys = 'Eres un tutor socrático. Das pistas de 1 sola línea sin revelar la respuesta directa.';
  const prompt = `Responde SOLO en español, sin razonamiento, una sola línea. Dame una pista corta (máximo 15 palabras) para ayudar al estudiante a recordar la respuesta sin decirla directamente.\nPregunta: ${card.front}\nRespuesta: ${card.back}`;
  return callLLM(apiKey, model, prompt, sys);
}

export async function generateCardsWithAI({ apiKey, model, sourceText, areaName, deckName, count = 6 }) {
  const sys =
    'Eres un experto en diseño de flashcards atómicas para repetición espaciada (FSRS/Anki). Respondes ÚNICAMENTE con un JSON válido (un array de objetos), sin markdown ni texto extra.';

  const prompt = `Genera ${count} flashcards atómicas de alta calidad en español para el área "${areaName}" y mazo "${deckName}" a partir del siguiente contenido o tema.
Reglas:
- Cada tarjeta debe evaluar UNA sola idea clara.
- Usa tipo "basic" (front/back) o "cloze" (donde front tenga {{c1::dato clave}} y back tenga una nota breve de contexto).
- Si hay fórmulas matemáticas, usa \\( ... \\).
- Incluye 1 a 2 etiquetas cortas en minúsculas en "tags".

Formato JSON exacto:
[
  {
    "type": "basic",
    "front": "...",
    "back": "...",
    "tags": ["concepto"]
  }
]

Contenido / Tema:
${sourceText}`;

  const raw = await callLLM(apiKey, model, prompt, sys);
  const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  const parsed = JSON.parse(cleaned);
  if (!Array.isArray(parsed)) {
    throw new Error('La IA no devolvió una lista de tarjetas.');
  }
  return parsed;
}
