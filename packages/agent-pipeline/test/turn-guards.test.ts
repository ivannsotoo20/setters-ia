import { describe, expect, it } from 'vitest';
import {
  answersIdentity,
  identityQuestionIn,
  stripZoneCriteria,
  withIdentityReply,
  zoneCriteriaLeak,
  type ZoneGuard,
} from '../src/turn-guards.js';

/** Mensajes reales de Tania (tenant 7), del corpus medido el 2026-12-28. */
const GUARD: ZoneGuard = {
  places: [
    ['espana', 'spain'], ['estados unidos', 'eeuu', 'usa'], ['canada'], ['australia'], ['nueva zelanda'],
    ['mexico'], ['chile'], ['francia'], ['europa', 'europe'],
  ],
  rejectTerms: ['Cuba', 'Perú', 'Puerto Rico', 'Argentina', 'Panamá'],
};

describe('zoneCriteriaLeak', () => {
  it('la lista de países que recibió Eulalia (conv 16304) y las otras dos veces que salió', () => {
    for (const text of [
      'Gracias por contármelo. Por lo que me cuentas, yo en estos momentos solo puedo ayudar con la videollamada a personas que residan en Europa, Estados Unidos, Canadá, Australia, Nueva Zelanda, México o Chile',
      'Lo que pasa es que por ahora solo trabajo con personas que viven en Europa, Estados Unidos, Canadá, Australia, Nueva Zelanda, México o Chile, así que no podría acompañarte yo directamente.',
      'De momento solo trabajo videollamadas con personas de España, Europa, Estados Unidos, Canadá, Australia, Nueva Zelanda, México o Chile, así que por tu zona no podría llevarte yo el caso directamente',
    ]) {
      expect(zoneCriteriaLeak(text, GUARD), text).toBe('lists_places');
    }
  });

  it('contar con quién se trabaja, sin la lista', () => {
    for (const text of [
      'Ahora mismo no puedo llevar casos fuera de las zonas donde trabajo, así que no podría ofrecerte un acompañamiento individualizado',
      'Te cuento, al final la videollamada solo la puedo ofrecer a personas que viven en ciertos países y Argentina no entra ahí',
      'Panamá es un país al que no puedo llevar tu caso directamente',
      'La verdad es que por el momento no puedo llevar casos de Puerto Rico de forma directa.',
      "Right now I don't work with people who live in Argentina",
      'Por lo que me cuentas, ahora mismo no llego hasta tu zona, así que no puedo ofrecerte la videollamada.',
      'Neste momento não posso acompanhar pessoas que moram em outros países',
    ]) {
      expect(zoneCriteriaLeak(text, GUARD), text).toBe('eligibility');
    }
  });

  it('lo normal de una conversación no es una fuga', () => {
    for (const text of [
      'Por cierto, desde dónde me escribes?',
      'Eres de Chile o de México?',
      'Soy de Barcelona, pero el acompañamiento es 100% online',
      'No trabajo presencial en España, es 100% online 😊',
      'No puedo decirte qué tienes en esa zona sin conocer tu caso',
      'Es justo la zona donde más carga la espalda, no puedes hacer fuerza?',
      'Tú resides en Ecuador o estás ahí de paso?',
      'No puedo darte un diagnóstico, pero en tu zona lumbar hay margen de mejora',
      'No puedo hacer milagros, cuéntame dónde te duele',
      'No llevo prisa, cuéntame con calma cómo vives esto en tu día a día',
      'Te gustaría que lo viéramos en una videollamada?',
    ]) {
      expect(zoneCriteriaLeak(text, GUARD), text).toBeNull();
    }
  });
});

describe('stripZoneCriteria', () => {
  it('quita solo la frase que lo cuenta y respeta las burbujas', () => {
    expect(
      stripZoneCriteria(
        'Entiendo que quieras algo más concreto para tu caso\n\nAhora mismo no puedo llevar casos fuera de las zonas donde trabajo, así que no podría ofrecértelo\n\nEn mi perfil tienes contenido para ir avanzando https://youtu.be/abc?t=1',
        GUARD,
      ),
    ).toBe('Entiendo que quieras algo más concreto para tu caso\n\nEn mi perfil tienes contenido para ir avanzando https://youtu.be/abc?t=1');
  });
  it('sin nada más que decir, queda vacío', () => {
    expect(stripZoneCriteria('Solo trabajo con personas que viven en Europa, Canadá o Chile', GUARD)).toBe('');
  });
});

describe('identityQuestionIn', () => {
  it('las preguntas reales de las leads', () => {
    const cases: Array<[string, string]> = [
      ['Eres IA?', 'ai'],
      ['Hablo con IA, no??', 'ai'],
      ['Eres una máquina?', 'ai'],
      ['Estoy hablando con AI?', 'ai'],
      ['una pregunta . estoy hablando con una I.A', 'ai'],
      ['eres un bot? podrías darme toda la información que necesito?', 'ai'],
      ['Porque me parece que estoy hablando con una máquina o con ChatGPT', 'ai'],
      ['Ya te he pillado, eres IA', 'ai'],
      ['Eres la propia Tania Duarte ?', 'human'],
      ['¿Eres Tânia?', 'human'],
      ['eres una persona real?', 'human'],
      ['Estoy hablando con Tania o con IA 🤖?', 'both'],
      ['Estoy hablando con una persona o con IA?', 'both'],
      ['are you a bot?', 'ai'],
      ['Você é um robô?', 'ai'],
    ];
    for (const [text, kind] of cases) expect(identityQuestionIn(text, 'Tania'), text).toBe(kind);
  });

  it('la ve aunque venga con otros mensajes en la misma tanda', () => {
    expect(identityQuestionIn('Me duele la espalda\nPerdona, eres una IA?', 'Tania')).toBe('ai');
  });

  it('lo que se le parece y no lo es', () => {
    for (const text of [
      'De donde es usted tania',
      'Hola Tania, eres muy amable',
      'Cuando me levanto parezco un robot escacharrado',
      'despierto como robot en la mañana',
      'Pilates, máquina, gym',
      'Hago ejercicios de pierna con máquina con poco peso',
      'Tengo una inmobiliaria y tengo respuestas automáticas',
      'Este es un mensaje automático de Meta.',
      '[Imagen del lead]: captura del perfil de Tania, eres una IA?',
      'Me operaron con un robot hace dos años',
    ]) {
      expect(identityQuestionIn(text, 'Tania'), text).toBeNull();
    }
  });
});

describe('respuesta de identidad', () => {
  const reply = {
    es: [
      'Sí, soy la asistenta virtual de Tania, estoy aquí porque ella recibe muchos mensajes cada día',
      'Aunque, si en algún momento quieres hablar con ella, dímelo',
    ],
    en: ["Yes, I'm Tania's virtual assistant"],
  };

  it('«Soy Tânia, te escribo yo» no vale; tampoco negarlo a quien pregunta si es una IA', () => {
    expect(answersIdentity('Soy Tânia, te escribo yo', 'ai', 'Tania')).toBe(false);
    expect(answersIdentity('No, soy la asistenta virtual de Tania', 'ai', 'Tania')).toBe(false);
    expect(answersIdentity('Soy la asistenta virtual de Tania. Te escribo yo, Tania', 'ai', 'Tania')).toBe(false);
    expect(answersIdentity('Cuéntame, desde cuándo te duele?', 'ai', 'Tania')).toBe(false);
  });

  it('la frase de la entrenadora vale, y a «eres Tania?» también con el no', () => {
    expect(answersIdentity(reply.es.join('\n\n'), 'ai', 'Tania')).toBe(true);
    expect(answersIdentity('No, soy la asistenta virtual de Tania', 'human', 'Tania')).toBe(true);
  });

  it('sale la frase entera y detrás la pregunta con la que seguía', () => {
    const out = withIdentityReply({
      text: 'Soy Tânia, te escribo yo 😊\n\nY esto, desde cuándo te pasa?',
      question: 'ai',
      reply,
      trainerName: 'Tania',
    });
    expect(out).toBe([...reply.es, 'Y esto, desde cuándo te pasa?'].join('\n\n'));
    expect(answersIdentity(out, 'ai', 'Tania')).toBe(true);
  });

  it('a «eres Tania?» empieza por el no; con la duda, sin sí ni no; y en su idioma', () => {
    const human = withIdentityReply({ text: 'Soy yo', question: 'human', reply, trainerName: 'Tania' });
    expect(human.startsWith('No, soy la asistenta virtual')).toBe(true);
    const both = withIdentityReply({ text: 'Soy yo', question: 'both', reply, trainerName: 'Tania' });
    expect(both.startsWith('Soy la asistenta virtual')).toBe(true);
    expect(withIdentityReply({ text: 'Hi', question: 'ai', reply, language: 'en' })).toBe("Yes, I'm Tania's virtual assistant");
    expect(withIdentityReply({ text: 'Salut', question: 'ai', reply, language: 'fr' }).startsWith('Sí,')).toBe(true);
  });
});
