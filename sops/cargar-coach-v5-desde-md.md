# SOP — Cargar un `coach_v5` desde su `.md` a producción

**Origen:** 2026-09-12. La v22 del coach de Tania se cargó bien, pero la regresión en el
simulador enseñó dos cosas que a ojo no se veían: el cierre de fuera de zona explicaba el
motivo ("por zona no puedo llevar tu caso") y un "sí" a secas a la validación del tiempo se
repreguntaba dos veces. Hicieron falta la v23 y la v24 el mismo día. Sin la batería, ambas
habrían salido a producción.

**Actualizado el 2026-12-06** con las cargas del v32 al v34 de Tania (4-nov a 6-dic). Se prueba
antes de cargar y no después, con un control de lo que ya corre, varias pasadas por caso y las
respuestas leídas. Y se comprueba que lo que se carga es exactamente lo que se probó.

## Trigger

Cualquier cambio en `prompts/source/coach-v5/<slug>.md` que tenga que llegar al tenant
(ronda de feedback, corrección de un caso real, ajuste de voz). Vale también para un coach
nuevo ya cargado por seed que después se edita.

## Pasos

1. **Diagnóstico antes de editar.** Si el cambio nace de un caso real, tener la conversación
   localizada en la BD (ver `queja-produccion-setter.md`) y saber qué regla no prendió o no
   existía. El ejemplar ❌→✅ del bloque sale de ahí, con los literales reales.
2. **Editar el `.md`, no la BD.** Marcos y ejemplos, una regla en un sitio, y pasada adversarial
   antes de cargar: buscar en el bloque las listas de "qué NO descualifica jamás", "ante la
   duda…" y los "nunca" que puedan contradecir lo nuevo. El 12-09 la regla nueva del tiempo
   chocaba con el "no sé" de `coach_qualification_special` y el modelo obedeció a la lista.
   Dos trampas medidas en Tania:
   - lo que el bloque cita, aunque sea para prohibirlo, el modelo lo copia;
   - una excepción escrita detrás de una cláusula genérica de una lista se pierde. El 5-dic,
     «un cambio importante y reciente de sus síntomas» mandaba al médico un dolor de pierna
     nuevo aunque la frase siguiente dijera que no. La excepción va en párrafo propio y con su
     literal.
3. **Nota fechada en el frontmatter** (`notes:`) con qué cambia y por qué. El frontmatter no
   viaja a la BD; el body sí, recortado con `trim()`.
4. **Probar antes de cargar.** La batería en memoria es
   `apps/motor-agente/scripts/bateria-<ronda>.mts`: se copia la última, `bateria-v33-04dic.mts`,
   que aún no está en el repo.
   - Monta `/internal/simulate` en un Fastify en memoria y sustituye solo el `coach_v5` por el
     body candidato (`--body <fichero>`). Core, contrato y `trainer_prefs` son los de producción.
   - Los casos reales reproducen el historial hasta un corte, con la fase y el formulario de
     ese momento. Se añade el caso real que motivó el cambio, con los mensajes literales de la
     persona.

   Cómo se pasa:
   - **Control en la misma tanda:** `--prod` (sin inyectar, lo que corre hoy). Sin control se
     culpa a la versión nueva de lo que ya hacía la anterior. El 6-dic, el comentario antes de
     la pregunta en la bienvenida parecía nuevo y el v33 lo hacía igual.
   - **Varias pasadas:** 4 en los casos que motivan el cambio. Con una o dos no se ve: el v33
     daba 2 de 2 con Esther en las tandas previas y 0 de 8 al repetir.
   - **Casos caros, una vez:** los de historial largo. El 5-dic, 40 pasadas costaron 5,14 $ y
     casi todo era un solo caso.
   - **Leer las respuestas, no solo el OK.** La batería dio verdes falsos: el freno dicho con
     otras palabras («le tiene algo de respeto») o una explicación clínica con «puede dar». Si
     un check deja pasar algo así, se corrige el check.

   Si un caso falla, se corrige el `.md` y se vuelve a pasar antes de cargar nada. Al final,
   una pasada de regresión (los literales y las rutas de siempre) sobre la versión definitiva.
5. **md5 del bloque actual en BD**, para no pisar una edición que no conoces:
   ```sql
   SELECT id, md5(content), length(content)
   FROM prompt_blocks WHERE tenant_id = <X> AND block_key = 'coach_v5' AND is_active;
   ```
   El md5 se compara con el body tal y como lo lee el script en la máquina que carga: si la
   carga se hace desde Windows, el `.md` puede llegar con saltos CRLF y la BD los guarda así. Un md5
   calculado en Linux (LF) no casa aunque el contenido sea el mismo (pasó el 2026-10-04 con el
   v28 de Tania): sácalo de la BD con la query de arriba, no del `.md` en otra máquina.
   Y la última versión: `SELECT max(version_number) FROM prompt_block_versions WHERE prompt_block_id = <id>;`

   **Y que el body del `.md` sea el probado.** Este es el md5 del body tal y como lo carga el
   script; tiene que ser igual al del fichero que se pasó con `--body`:
   ```bash
   node -e "const s=require('fs').readFileSync(process.argv[1],'utf8');const m=s.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);console.log(require('crypto').createHash('md5').update(s.slice(m[0].length).trim()).digest('hex'))" prompts/source/coach-v5/<slug>.md
   node -e "console.log(require('crypto').createHash('md5').update(require('fs').readFileSync(process.argv[1],'utf8').trim()).digest('hex'))" <fichero probado>
   ```
6. **Cargar con el script**, que hace UPDATE + snapshot y verifica por md5:
   ```bash
   node scripts/load-coach-v5-version.mjs --tenant <X> --file prompts/source/coach-v5/<slug>.md --version <N+1> --expect-md5 <md5 del paso 5> --summary "<qué cambia>"
   ```
   Aborta si el md5 de la BD no es el esperado o si la última versión no es N. No tiene
   simulacro: con el `--expect-md5` bueno, carga en el momento. Nunca `UPDATE prompt_blocks` a
   mano: sin snapshot no hay rollback.

   **La hora de la carga es el `updated_at` del bloque**, que pone el servidor. El script
   escribe el `changed_at` del snapshot con el reloj de la máquina, y el 5-dic el del PC iba
   1 min 47 s adelantado.
7. **Prueba corta contra producción** con `--prod` (en el resumen, «inyecciones: 0»). Basta con
   los casos del cambio dos veces y la regresión una. Confirma que lo que corre es lo que se
   probó. Se leen también las respuestas.
8. **Documentar:** la nota de la ronda en `docs/knowledge/` (hora, snapshot, md5, batería antes y
   después y lo que sigue abierto). Commit del `.md` y de `docs/knowledge/` cuando Iván lo pida;
   el push, aparte.
9. **Al entrenador no se le dice «corregido»** hasta verlo en sus conversaciones reales, a las
   ~48 h. Tania pierde confianza cuando se le dice y no lo está (21-oct).
10. **Rollback** si hace falta:
    ```sql
    UPDATE prompt_blocks SET content = (SELECT content FROM prompt_block_versions
      WHERE prompt_block_id = <id> AND version_number = <N>) WHERE id = <id>;
    ```
    Después, el md5 del bloque tiene que ser el del snapshot N.

## Output esperado

- `md5(prompt_blocks.content)` igual al del body del `.md`, que es el probado.
- Snapshot `v<N+1>` en `prompt_block_versions`.
- Batería con los casos del cambio en verde en todas las pasadas, la regresión no peor que el
  control y la prueba contra producción en verde, con las respuestas leídas.
- La nota de la ronda con la hora del `updated_at`.

## Errores que evita

- Editar la BD sin snapshot (se pierde el rollback y el `pnpm core:build-seed` no aplica aquí,
  pero un `build-coach-v5-seed.mjs` posterior sí pisaría lo que no esté en el `.md`).
- Cargar y probar después: el 12-sep hicieron falta la v23 y la v24 el mismo día.
- Cargar un body distinto del que se probó.
- Dar una versión por buena con una o dos pasadas, o por el OK de la batería sin leer las
  respuestas.
- Culpar a la versión nueva de un tic que ya tenía la anterior.
- Pegar 40 KB de markdown en una query del MCP con las comillas a mano.
- Una pregunta de validación que lleva el "sí" dentro ("¿aunque fuera leve?"): el modelo copia
  lo que el bloque demuestra, así que el ejemplar ❌ tiene que estar escrito.

## Próxima revisión

Cuando ocurra cualquiera de estas tres cosas:
- `/admin/cerebro` cargue desde el `.md`;
- la batería entre al repo;
- el cargador haga lo que hacían los scripts sueltos de `.tmp/ronda-tania-04-dic/`
  (`cargar-v33.mjs`, `cargar-v34.mjs`), con los que se cargaron el v33 y el v34: simulacro por
  defecto, comprobación del body probado, `--rollback` y `changed_at` puesto por la BD.

## Relacionado

- `prompts/coach-engineering/README.md` (doctrina, checklist de auditoría, formato SaaS).
- `CLAUDE.md` → "Editar prompts — Cerebro v5 (consolidado, 4 capas)".
- `docs/knowledge/project_tania_ronda_2026-12-04.md` (las cargas del v33 y el v34).
- Memorias: `feedback_coach_parada_se_comprueba_antes_de_enviar`,
  `feedback_coach_ronda_verificacion_adversarial`, `feedback_coach_regla_sin_corpus_no_prende`.
