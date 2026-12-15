/**
 * Initial seed data covering all areas of Beymar's life:
 * - Ingeniería en Sistemas (Cálculo, Física 1, Programación 1)
 * - Tech, Código & IA
 * - Inglés & Idiomas
 * - ON RAD4R & Negocio
 * - Vida, Libros & Modelos Mentales
 */

export const SEED_AREAS = [
  {
    id: 'ingenieria',
    name: 'Ingeniería en Sistemas',
    icon: 'graduation',
    color: '#84cc16', // Lime
    description: 'Cálculo, Física, Programación y materias de carrera',
  },
  {
    id: 'tech',
    name: 'Tech, Código & IA',
    icon: 'cpu',
    color: '#38bdf8', // Sky
    description: 'Arquitectura, JavaScript, Linux, prompts y sistemas',
  },
  {
    id: 'ingles',
    name: 'Inglés & Idiomas',
    icon: 'globe',
    color: '#f59e0b', // Amber
    description: 'Phrasal verbs, vocabulario técnico y expresiones reales',
  },
  {
    id: 'negocio',
    name: 'ON RAD4R & Ventas',
    icon: 'rocket',
    color: '#f43f5e', // Coral
    description: 'Oferta, objeciones, catálogo, métricas y marca',
  },
  {
    id: 'personal',
    name: 'Vida & Modelos Mentales',
    icon: 'brain',
    color: '#10b981', // Emerald
    description: 'Hábitos, psicología, foco y aprendizajes clave',
  },
];

export const SEED_DECKS = [
  { id: 'calc-integral', areaId: 'ingenieria', name: 'Cálculo Integral', icon: 'sigma' },
  { id: 'fisica-1', areaId: 'ingenieria', name: 'Física 1', icon: 'atom' },
  { id: 'prog-java', areaId: 'ingenieria', name: 'Programación 1 (Java)', icon: 'code' },
  { id: 'web-arch', areaId: 'tech', name: 'Arquitectura & Web', icon: 'layers' },
  { id: 'ingles-tech', areaId: 'ingles', name: 'Inglés Práctico', icon: 'message' },
  { id: 'onrad4r-core', areaId: 'negocio', name: 'Estrategia ON RAD4R', icon: 'target' },
  { id: 'mental-models', areaId: 'personal', name: 'Modelos Mentales', icon: 'zap' },
];

export function createSeedCards(nowMs = Date.now()) {
  const newFsrs = () => ({
    state: 0,
    due: nowMs,
    stability: 0,
    difficulty: 5,
    elapsed_days: 0,
    scheduled_days: 0,
    reps: 0,
    lapses: 0,
    last_review: null,
  });

  return [
    {
      id: 'seed-1',
      areaId: 'ingenieria',
      deckId: 'calc-integral',
      type: 'basic',
      front: '¿Qué representa \\(\\Delta x\\)?',
      back: 'El cambio real (incremento) de la variable independiente \\(x\\): \\(\\Delta x = x_2 - x_1\\).',
      tags: ['formula', 'calculo'],
      favorite: false,
      fsrs: newFsrs(),
      createdAt: nowMs,
    },
    {
      id: 'seed-2',
      areaId: 'ingenieria',
      deckId: 'calc-integral',
      type: 'cloze',
      front: 'La fórmula de integración por partes es: {{c1::\\(\\int u\\,dv = u\\cdot v - \\int v\\,du\\)}}.',
      back: 'Regla ILATE para elegir \\(u\\): Inversa, Logarítmica, Algebraica, Trigonométrica, Exponencial.',
      tags: ['formula', 'examen'],
      favorite: true,
      fsrs: newFsrs(),
      createdAt: nowMs,
    },
    {
      id: 'seed-3',
      areaId: 'tech',
      deckId: 'web-arch',
      type: 'basic',
      front: '¿Por qué FSRS supera al algoritmo clásico SM-2 de Anki?',
      back: 'FSRS modela dos variables independientes: **Estabilidad (S)** y **Dificultad (D)** con una curva de olvido potencial, logrando misma retención con ~20–30% menos repasos.',
      tags: ['arquitectura', 'srs'],
      favorite: false,
      fsrs: newFsrs(),
      createdAt: nowMs,
    },
    {
      id: 'seed-4',
      areaId: 'ingles',
      deckId: 'ingles-tech',
      type: 'basic',
      front: '¿Qué significa el phrasal verb **"to narrow down"** en tecnología o negocio?',
      back: '**Reducir / acotar opciones** hasta llegar a la causa o mejor alternativa.\nEj: *"Let’s narrow down the bug to the auth module."*',
      tags: ['vocabulario', 'phrasal-verb'],
      favorite: false,
      fsrs: newFsrs(),
      createdAt: nowMs,
    },
    {
      id: 'seed-5',
      areaId: 'negocio',
      deckId: 'onrad4r-core',
      type: 'basic',
      front: 'En una tienda online (como ON RAD4R), ¿qué importa más en los primeros 3 segundos en móvil?',
      back: '1. **Propuesta de valor clara** (qué vendes y para quién).\n2. **Prueba visual inmediata** del producto.\n3. **Un único CTA obvio** sin fricción.',
      tags: ['conversion', 'ecommerce'],
      favorite: false,
      fsrs: newFsrs(),
      createdAt: nowMs,
    },
    {
      id: 'seed-6',
      areaId: 'personal',
      deckId: 'mental-models',
      type: 'cloze',
      front: 'Para romper un hábito de scroll automático, aplica **Fricción + Sustitución**: pon el nuevo hábito en el {{c1::primer toque de pantalla}} y aumenta la fricción de la app distractora.',
      back: 'El cerebro busca estímulo rápido (variable reward). Un feed de flashcards con swipe vertical satisface la misma necesidad motora pero con retorno compuesto.',
      tags: ['habitos', 'anti-scroll'],
      favorite: true,
      fsrs: newFsrs(),
      createdAt: nowMs,
    },
    {
      id: 'seed-7',
      areaId: 'ingenieria',
      deckId: 'fisica-1',
      type: 'basic',
      front: '¿Qué establece la Segunda Ley de Newton en forma vectorial?',
      back: '\\(\\sum \\vec{F} = m \\cdot \\vec{a}\\)\nLa aceleración es directamente proporcional a la fuerza neta e inversamente proporcional a la masa.',
      tags: ['formula', 'dinamica'],
      favorite: false,
      fsrs: newFsrs(),
      createdAt: nowMs,
    },
    {
      id: 'seed-8',
      areaId: 'ingenieria',
      deckId: 'prog-java',
      type: 'quiz',
      front: 'En Java, ¿qué palabra clave impide que una clase sea heredada por otras?',
      options: ['static', 'final', 'private', 'abstract'],
      correctIndex: 1,
      back: '`final` en una clase impide la herencia (ej. `String` es `final`). En un método impide sobrescritura, y en una variable la vuelve constante.',
      tags: ['java', 'poo'],
      favorite: false,
      fsrs: newFsrs(),
      createdAt: nowMs,
    },
    {
      id: 'seed-9',
      areaId: 'ingles',
      deckId: 'ingles-tech',
      type: 'cloze',
      front: 'Trade-off: *"There is always a {{c1::trade-off}} between speed and accuracy."*',
      back: '**Trade-off** = compensación / equilibrio entre dos ventajas que no puedes maximizar a la vez.',
      tags: ['vocabulario'],
      favorite: false,
      fsrs: newFsrs(),
      createdAt: nowMs,
    },
    {
      id: 'seed-10',
      areaId: 'personal',
      deckId: 'mental-models',
      type: 'basic',
      front: '¿Qué es la **Ley de Goodhart**?',
      back: '*"Cuando una medida se convierte en un objetivo, deja de ser una buena medida."*\nEjemplo: estudiar solo para sumar tarjetas vistas sin entender el concepto.',
      tags: ['mental-model'],
      favorite: false,
      fsrs: newFsrs(),
      createdAt: nowMs,
    },
  ];
}
