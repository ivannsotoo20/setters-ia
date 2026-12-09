import { describe, it, expect } from 'vitest';
import { asksForCountry } from '@fyzon/agent-pipeline';
import {
  buildConfusionDirective,
  detectConfusion,
  dropRepeatedBubbles,
  parseConfusionMovesOn,
  parseDropRepeatedBubbles,
} from '../src/lib/turn-context.js';

// 2026-12-06 — Guardas de Tania: «no te entiendo» / «no lo sé» no se repregunta, y
// ninguna burbuja que ya salió (la apertura repetida). Ver lib/turn-context.ts.

describe('detectConfusion', () => {
  it.each([
    ['No te entiendo', 'no_entiende'],
    ['no entiendo', 'no_entiende'],
    ['Perdona, no te entendí', 'no_entiende'],
    ['No sé a qué te refieres', 'no_entiende'],
    ['a qué te refieres?', 'no_entiende'],
    ['Qué quieres decir', 'no_entiende'],
    ['No lo sé', 'no_sabe'],
    ['no se', 'no_sabe'],
    ['Pues no sé 🤷‍♀️', 'no_sabe'],
    ['La verdad es que no lo sé', 'no_sabe'],
    ['no sé muy bien', 'no_sabe'],
  ])('«%s» → %s', (msg, kind) => {
    expect(detectConfusion(msg)).toBe(kind);
  });

  it.each([
    'No sé si podré ir por las tardes',
    'Me duele desde hace dos años, no sé por qué',
    'Sí, me gustaría',
    '',
    'No sé qué decirte, empezó hace tres años cuando me cambié de trabajo y desde entonces no he parado de tener molestias en la zona lumbar y en la cadera',
  ])('«%s» → null', (msg) => {
    expect(detectConfusion(msg)).toBeNull();
  });
});

describe('buildConfusionDirective', () => {
  it('pide dejar la pregunta y seguir con otra', () => {
    const d = buildConfusionDirective('no_entiende', 'Qué crees que te ha frenado hasta ahora?', asksForCountry)!;
    expect(d).toMatch(/No se la repitas ni se la expliques con otras palabras/);
    expect(d).toMatch(/no entiende tu última pregunta/);
    expect(buildConfusionDirective('no_sabe', null, asksForCountry)).toMatch(/no lo sabe/);
  });

  it('no salta sin confusión ni con la pregunta del país (esa se vuelve a hacer)', () => {
    expect(buildConfusionDirective(null, 'Qué te frena?', asksForCountry)).toBeNull();
    expect(buildConfusionDirective('no_entiende', 'Por cierto, desde dónde me escribes?', asksForCountry)).toBeNull();
  });
});

describe('dropRepeatedBubbles', () => {
  it('quita la apertura que ya salió dentro de otro mensaje', () => {
    const out = dropRepeatedBubbles(
      ['Ya estoy por aquí 😊', 'Cuatro años es bastante tiempo. Por cierto, desde dónde me escribes?'],
      ['Buenas, ya estoy por aquí 😊\n\nCuéntame qué te ocurre con la espalda'],
    );
    expect(out.parts).toEqual(['Cuatro años es bastante tiempo. Por cierto, desde dónde me escribes?']);
    expect(out.dropped).toEqual(['Ya estoy por aquí 😊']);
  });

  it('no quita preguntas, enlaces ni burbujas nuevas', () => {
    const prev = ['Te gustaría que lo viéramos en una videollamada?', 'Aquí tienes: https://x.test/cal'];
    const parts = ['Te gustaría que lo viéramos en una videollamada?', 'Aquí tienes: https://x.test/cal', 'Gracias por contármelo'];
    expect(dropRepeatedBubbles(parts, prev).parts).toEqual(parts);
  });

  it('nunca deja el turno vacío', () => {
    expect(dropRepeatedBubbles(['Ya estoy por aquí 😊'], ['Ya estoy por aquí 😊']).parts).toEqual(['Ya estoy por aquí 😊']);
  });

  it('no cuenta coincidencias dentro de una palabra ni burbujas muy cortas', () => {
    expect(dropRepeatedBubbles(['Vale', 'Qué tal?'], ['Vale, gracias']).parts).toEqual(['Vale', 'Qué tal?']);
  });
});

describe('flags por tenant', () => {
  it('solo un true explícito las enciende', () => {
    expect(parseConfusionMovesOn({ confusion_moves_on: true })).toBe(true);
    expect(parseConfusionMovesOn({ confusion_moves_on: 'true' })).toBe(false);
    expect(parseConfusionMovesOn(null)).toBe(false);
    expect(parseDropRepeatedBubbles({ drop_repeated_bubbles: true })).toBe(true);
    expect(parseDropRepeatedBubbles({})).toBe(false);
  });
});
