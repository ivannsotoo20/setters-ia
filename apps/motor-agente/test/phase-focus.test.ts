import { describe, it, expect } from 'vitest';
import { buildPhaseFocusInstruction, parseCoachOwnsPhases } from '../src/lib/phase-focus.js';

// =============================================================================
// Focal de fase y focal de cierre por zona (2026-09-26).
//
// La focal es el ÚLTIMO bloque del prompt y el modelo la lee como la orden
// vigente. En la conv 12203 (+57, Instagram) la directiva de zona mandaba cerrar
// y la focal decía "FASE 1… no extraer datos de cualificación": ganó la focal y
// el setter siguió 24 mensajes. Con `zoneClose`, la focal ES el cierre.
// =============================================================================

describe('buildPhaseFocusInstruction — cierre por zona', () => {
  const zoneFocus = buildPhaseFocusInstruction(1, false, { zoneClose: true });

  it('sustituye a la focal de la fase: no habla de fase ni de seguir cualificando', () => {
    expect(zoneFocus).not.toMatch(/FASE \d/);
    expect(zoneFocus).not.toContain('NO extraer datos de cualificación');
    expect(zoneFocus).toContain('PRIORIDAD ABSOLUTA');
    expect(zoneFocus).toContain('ESTE TURNO CIERRA POR RESIDENCIA');
  });

  it('manda el cierre del bloque tal cual, sin país, motivo, preguntas, propuesta ni enlace', () => {
    expect(zoneFocus).toContain('coach_qualification_doesnt');
    expect(zoneFocus).toContain('tal cual');
    expect(zoneFocus).toContain('sin nombrar el país ni el motivo');
    expect(zoneFocus).toContain('sin preguntas');
    expect(zoneFocus).toContain('sin propuesta de videollamada');
    expect(zoneFocus).toContain('sin ningún enlace');
    expect(zoneFocus).toContain('conversation_status="disqualified"');
  });

  it('única excepción: residencia declarada en zona → handoff B_derivacion', () => {
    expect(zoneFocus).toContain('en el formulario o en el chat');
    expect(zoneFocus).toContain('conversation_status="handoff"');
    expect(zoneFocus).toContain('handoff_cause="B_derivacion"');
    expect(zoneFocus).toContain('le escribe la entrenadora');
  });

  it('no lleva literales del coach (el literal lo pone el bloque)', () => {
    expect(zoneFocus).not.toContain('En mi perfil');
    expect(zoneFocus).not.toContain('Tania');
    expect(zoneFocus).not.toMatch(/https?:\/\//);
  });

  it('es la misma en cualquier fase: la zona manda sobre la fase', () => {
    for (const phase of [1, 2, 3, 4, 5, 6, 7]) {
      expect(buildPhaseFocusInstruction(phase, false, { zoneClose: true })).toBe(zoneFocus);
    }
  });

  it('manda también sobre el modo handoff', () => {
    expect(buildPhaseFocusInstruction(3, true, { zoneClose: true })).toBe(zoneFocus);
  });
});

describe('buildPhaseFocusInstruction — sin cierre por zona, nada cambia', () => {
  it('sin opciones, zoneClose false o undefined, devuelve la focal de la fase', () => {
    const f1 = buildPhaseFocusInstruction(1, false);
    expect(f1).toContain('AHORA ESTÁS EN FASE 1');
    expect(buildPhaseFocusInstruction(1, false, {})).toBe(f1);
    expect(buildPhaseFocusInstruction(1, false, { zoneClose: false })).toBe(f1);
    expect(f1).not.toContain('CIERRA POR RESIDENCIA');
  });

  it('las fases 2 a 6 siguen con su objetivo', () => {
    expect(buildPhaseFocusInstruction(2)).toContain('FASE 2');
    expect(buildPhaseFocusInstruction(5)).toContain('FASE 5');
    expect(buildPhaseFocusInstruction(6)).toContain('FASE 6');
  });

  it('el modo handoff sigue igual', () => {
    expect(buildPhaseFocusInstruction(3, true)).toContain('AHORA ESTÁS EN HANDOFF');
  });
});

describe('buildPhaseFocusInstruction — paso a la entrenadora por zona (D1, 2026-09-26)', () => {
  // +502 con "En Canadá" en el formulario: en la batería del 26-09, con la
  // excepción solo explicada dentro de la focal de cierre, el modelo la cerró.
  const handoffFocus = buildPhaseFocusInstruction(1, false, { zoneClose: true, zoneHandoff: true });

  it('manda sobre la de cierre: pasa a la entrenadora con handoff B, no cierra', () => {
    expect(handoffFocus).toContain('PASA A LA ENTRENADORA');
    expect(handoffFocus).toContain('handoff_cause="B_derivacion"');
    expect(handoffFocus).not.toContain('conversation_status="disqualified"');
  });

  it('sin enlace ni propuesta', () => {
    expect(handoffFocus).toContain('Sin propuesta de videollamada y sin enlace');
  });
});

describe('buildPhaseFocusInstruction — el bloque coach manda sobre el resumen del Core (2026-10-03)', () => {
  // El documento de Tania (tenant 7) prohíbe el resumen de confirmación y la
  // pregunta de prioridad, y la F4 y la F3 de la focal los pedían en cada turno:
  // la focal es el último bloque del prompt y ganaba al coach.
  const COACH_CLAUSE = 'Si tu bloque coach define cómo se hace esta fase';

  it('F1 a F5 dicen que manda el coach, justo después del título y antes del resumen', () => {
    for (const phase of [1, 2, 3, 4, 5]) {
      const focus = buildPhaseFocusInstruction(phase);
      expect(focus).toContain(COACH_CLAUSE);
      expect(focus.indexOf(COACH_CLAUSE)).toBeLessThan(focus.indexOf('Objetivo:'));
    }
  });

  it('F6 no lleva la cláusula: el enlace se pega entero y literal en cualquier cuenta', () => {
    const f6 = buildPhaseFocusInstruction(6);
    expect(f6).not.toContain(COACH_CLAUSE);
    expect(f6).toContain('ENTERO y literal');
  });

  it('F5: el enlace va ya salvo un paso previo del coach, y nunca si ella ya pidió reservar', () => {
    const f5 = buildPhaseFocusInstruction(5);
    expect(f5).toContain('le das el enlace ya, salvo que tu bloque coach');
    expect(f5).toContain('pida un paso antes del enlace que aún no has dado');
    expect(f5).toContain('a no ser que ella ya haya pedido día, horario o reservar');
    expect(f5).toContain('URL se pega entera');
  });

  it('las focales de zona no cambian: mandan sobre la fase y sobre el coach', () => {
    const zoneFocus = buildPhaseFocusInstruction(4, false, { zoneClose: true });
    expect(zoneFocus).not.toContain(COACH_CLAUSE);
    expect(zoneFocus).toContain('ESTE TURNO CIERRA POR RESIDENCIA');
  });
});

describe('buildPhaseFocusInstruction — el coach marca las fases (coach_owns_phases, 2026-12-04)', () => {
  // Con la cláusula de arriba, en la batería de Tania del 4-dic el modelo seguía
  // haciendo el resumen-puente de la F4 ("Voy bien o se me escapa algo?") que su
  // coach quita: el resumen del Core era la última orden del prompt. Con el
  // opt-in, F1 a F5 solo dicen la fase y que la marca el coach.
  const CORE_TEMPLATES = [
    'microaportes',
    'TEMA PRINCIPAL',
    'Cuando dices',
    'disposición a cambiar',
    'resumen-puente',
    'Voy bien',
    'beneficio analítico',
    'argumentos',
    'Hard cap',
    'Objetivo:',
  ];

  it('F1 a F5 no repiten el resumen del Core y remiten a la fase del coach', () => {
    for (const phase of [1, 2, 3, 4, 5]) {
      const focus = buildPhaseFocusInstruction(phase, false, { coachOwnsPhases: true });
      expect(focus).toContain(`AHORA ESTÁS EN FASE ${phase}.`);
      expect(focus).toContain(`coach_phase_massage_fase${phase}`);
      expect(focus).toContain('coach_structural_modifications_phases');
      for (const t of CORE_TEMPLATES) expect(focus).not.toContain(t);
    }
  });

  it('F1 a F4 dicen que el enlace es de la F6; la F5 conserva la mecánica del enlace al aceptar', () => {
    for (const phase of [1, 2, 3, 4]) {
      expect(buildPhaseFocusInstruction(phase, false, { coachOwnsPhases: true })).toContain(
        'El enlace de agenda pertenece a la F6',
      );
    }
    const f5 = buildPhaseFocusInstruction(5, false, { coachOwnsPhases: true });
    expect(f5).toContain('le das el enlace ya, salvo que tu bloque coach');
    expect(f5).toContain('URL se pega entera');
  });

  it('F6, handoff y zona no cambian con el opt-in', () => {
    expect(buildPhaseFocusInstruction(6, false, { coachOwnsPhases: true })).toBe(buildPhaseFocusInstruction(6));
    expect(buildPhaseFocusInstruction(3, true, { coachOwnsPhases: true })).toBe(buildPhaseFocusInstruction(3, true));
    expect(buildPhaseFocusInstruction(2, false, { coachOwnsPhases: true, zoneClose: true })).toBe(
      buildPhaseFocusInstruction(2, false, { zoneClose: true }),
    );
  });

  it('sin el opt-in, la focal de F1 a F5 es la de siempre', () => {
    for (const phase of [1, 2, 3, 4, 5]) {
      expect(buildPhaseFocusInstruction(phase, false, { coachOwnsPhases: false })).toBe(
        buildPhaseFocusInstruction(phase),
      );
    }
  });

  it('parseCoachOwnsPhases: solo un true explícito', () => {
    expect(parseCoachOwnsPhases({ coach_owns_phases: true })).toBe(true);
    for (const v of [null, undefined, {}, { coach_owns_phases: 'true' }, { coach_owns_phases: 1 }, 'x']) {
      expect(parseCoachOwnsPhases(v)).toBe(false);
    }
  });
});
