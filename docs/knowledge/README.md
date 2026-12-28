# Conocimiento del proyecto — Setters IA

Base de conocimiento **versionada** del proyecto. Antes vivía solo en la memoria local de
Claude Code (`~/.claude/projects/C--Users-sotob-setters-ia/memory/`), que está indexada por
la ruta del proyecto en **una máquina concreta** y por tanto no viajaba a otro equipo ni a
otro clon del repo. Desde 2026-07-15 vive aquí para que cualquier máquina que clone el repo
(Windows, Mac, Linux) arranque con el mismo contexto.

## Cómo leer esta carpeta

**Esto son observaciones puntuales, no estado vigente.** Cada fichero se escribió en una
fecha y refleja lo que era cierto ese día. El código evoluciona por debajo. La jerarquía de
autoridad cuando algo se contradice:

1. **El código** — lo que hay en el repo hoy. Manda siempre.
2. **`git log`** — la historia real de qué entró, qué se revirtió y cuándo.
3. **`CLAUDE.md`** (raíz) — la doctrina operativa vigente: arquitectura, las 4 capas del
   Cerebro v5, reglas de MCP, seguridad, hitos cerrados.
4. **Esta carpeta** — el porqué de las decisiones, los loops abiertos con cada coach y el
   contexto que no se deduce del código ni del historial.

Si un fichero de aquí menciona un fichero, una función o un flag: **verificar que sigue
existiendo antes de construir encima**. Ya ha pasado (ver el aviso del Hito 12.2).

## Credenciales: nunca

La memoria original tenía **credenciales vivas en claro** (la API key de ManyChat del tenant 2
y 3 tokens de webhook). Se redactaron al portarla — verificado que **nunca llegaron a
commitearse** al repo ni a su historial. Donde había un valor ahora hay `[REDACTADO — …]`
indicando dónde vive el real (`tenant_tokens` / `integration_accounts.credentials_encrypted`).

Esto importa más de lo que parece: según `CLAUDE.md`, el token aleatorio de la URL es la
**única** autenticación de los webhooks de ManyChat ("deuda asumida" — ManyChat no firma).
Filtrar ese token es filtrar el acceso.

**Al añadir notas aquí: cero tokens, cero API keys, cero PEM.** Se referencia dónde vive el
valor, nunca el valor. Escanear antes de commitear.

## Índice

### Estado y arquitectura

- [Proyecto SaaS Setters IA](project_saas_setters_ia.md) — estado base + arquitectura.
  Es el documento más largo y el más antiguo (2026-05-09): úsalo para **contexto histórico
  de los Hitos 1-9**, no como estado actual. El estado vigente se lee del `git log` + `CLAUDE.md`.
- [Cerebro v5 — consolidación CORE+COACH](project_cerebro_v5_consolidation.md) — Sprint Iota
  2026-05-18: big-bang de 11 bloques v4 → 2 v5 shared + `coach_v5` monolítico. Marker dinámico
  de fase activa. Sin compat v4.
- [Workflow editar prompts + MCP](reference_prompts_mcp_workflow.md) — puntero a la sección de
  `CLAUDE.md` donde vive la operativa de las 4 capas, versionado, placeholders y MCP.
  **Leer antes de tocar `prompt_blocks` o `trainer_preferences`.**
- [Helpers de seguridad (hardening 2026-05-15)](reference_security_helpers.md) — punteros a
  `isValidBearer`, `safeLogBody`, `assertEncryptionKey`, `assertHttpsUrl` + scripts E2E.

### Hitos con estado peculiar

- ⚠️ [Hito 12.2 — nombre del lead + filtro género](project_hito_12_2_name_gender_prefs.md) —
  **REVERTIDO, no está en el código.** Se conserva como diseño cerrado por si se retoma.
  Ver el aviso dentro del fichero antes de asumir nada.
- [Hito 9 — OAuth Marketplace: CERRADO](project_hito_9_oauth_cerrado.md) — cerrado 2026-05-12,
  smoke E2E validado (DM desde IG móvil nativa → motor → respuesta entregada). **No hacen falta
  las env vars OAuth ni tocar el VPS por SSH**: bastó 1 UPDATE por MCP añadiendo `auth_type='oauth'`.
  Onboarding de un trainer nuevo = 1 click "Install" en su sub-cuenta GHL.
  *Residual*: pasar `GHL_WEBHOOK_VERIFY_MODE` de `warn` a `enforce` sí requiere pegar la PEM RSA
  en el `.env.local` del VPS, y **eso** sigue bloqueado por el acceso SSH.

### Bugs abiertos

- 🐛 [`captured_lead_name` captura nombres ajenos](project_motor_bug_captured_lead_name.md) —
  **afecta a TODOS los tenants**. La IA agarra un nombre de una plantilla o de un tercero que
  esté en el historial y lo persiste a `leads.first_name` sin guarda de procedencia. Verificado
  abierto el 2026-07-30. El fix es de código + deploy del motor, no de `coach_block`.

### Tenant 7 — Tania (clienta propia, SaaS en producción)

- [Ronda 2026-09-12: zona por prefijo, tiempo del dolor, citas reales, inbound](project_tania_ronda_2026-09-12.md) —
  cuatro quejas de Tania medidas en su BD y resueltas: el país del teléfono decide la zona
  (zone-policy + V20), un dolor de 15 días ya no llega a la llamada (coach v22), "Citas
  agendadas" son reservas reales del calendario (calendar-sync cada 10 min, migrations 078/079)
  y "Inbound" es solo quien escribe primero (`direction`). Incluye lo pendiente (cancelar la
  cita del +502) y el estado del deploy.
- [Ronda 2026-09-26: zona en lista blanca (Perú y el resto de Latinoamérica fuera)](project_tania_ronda_2026-09-26.md) —
  un abogado de Perú aprobado por el formulario ("Zona D") llegó al enlace. Lista blanca en una
  sola fuente (`zone_allowlist`), la regla de país del formulario que nunca funcionó (leía el
  WhatsApp), cierre por zona obligatorio y con el literal exacto (V21), D1 (+502 "En Canadá" →
  Tania) y la fase 2b pendiente (tener el contexto sin preguntar).
- [Ronda 2026-10-03: su documento "Objetivo de la IA" aplicado al coach](project_tania_ronda_2026-10-03.md) —
  37 puntos de Tania: el objetivo es el siguiente paso adecuado, no la llamada. Coach reescrito
  (−10 %): fuera recap, "no lo des por normal", preguntas que pescan un sí y presión tras el
  enlace; dentro rutas A-F, suelo único, explicar cómo trabaja antes de proponer, país preguntado,
  ruta de recurso, franja antes del enlace. Las focales F1-F5 ceden al coach y el Judge ya no borra
  los vídeos de recurso en F1-F3. Zona por canal (decisión de Iván): WhatsApp decide el prefijo y
  nunca se pregunta; Instagram pregunta el país al principio; fuera de zona, cierre directo.
  Pendiente: dos URLs de recursos, "¿sería en casa?", precio y seguimiento post-enlace.
- [Ronda 2026-10-07: cerrojo de la videollamada, Tally por prefijo, precio, bienvenidas](project_tania_ronda_2026-10-07.md) —
  "llevamos meses": V22 no deja salir propuesta ni enlace sin país de zona y 3 meses de dolor
  declarados; un +598 pasó el Tally por la excepción D1 (ahora el prefijo decide, D1 solo con
  `residence_overrides_prefix`); precio en dos literales (Core v7 + Judge + V11 con
  `allowed_price_text`); videollamada "para valorar si puedo ayudarte", nunca "armar la
  progresión"; bienvenidas con nombre o emoji distintos ya casan. Orden de despliegue y SQL dentro.
- [Ronda 2026-10-20: caída de Redis, plan por fases, inbound y país a tiempo](project_tania_ronda_2026-10-20.md) —
  la IA muda tres días por un Redis expuesto a internet (ataques `REPLICAOF`, ELF como
  `dump.rdb`), restaurado con el puerto en loopback. Diagnóstico medido: sin bienvenidas a
  seguidores desde el 8 oct, 21 inbound sin respuesta y país en Instagram de media en el 10.º
  mensaje. Decisiones D1-D4 de Iván. Hecho en rama: tarjetas de inbound y V23 (país a tiempo).
- [Ronda 2026-11-04: su respuesta por número, recursos A/B y plan por fases](project_tania_ronda_2026-11-04.md) —
  la causa raíz de lo que veía: el v30/v31 y su configuración nunca se cargaron (producción
  seguía en el v29). Medido: 49 inbound de Instagram de varias palabras con 30 sin respuesta, 24 %
  de mensajes con «??», la alerta «esperando respuesta» calculada sobre 1.000 filas arbitrarias de
  4.181. Decisiones D5-D8 (cierre fuera de zona en texto libre, profesionales solo en la apertura,
  «Mis textos» antes que velocidad, normalizador de «??»). Fase 1: coach v32 + configuración.
- [Ronda 2026-11-19: sus siete puntos y la Fase 1 de motor](project_tania_ronda_2026-11-19.md) —
  causa nº1 medida: el 15 % de los turnos caducaba (la IA mandaba lo que tenía preparado aunque la
  persona hubiera escrito en el hueco). Fase 1 desplegada el 19-nov (`c31ba17`): turnos caducados,
  envío doble, residencia frente a nacionalidad, Ceuta y Melilla; idioma y reserva confirmada por el
  calendario, activados para el tenant 7. Lo del coach quedó para el v33.
- [Ronda 2026-12-04: sus mensajes del 3 y 4-dic y el coach v33](project_tania_ronda_2026-12-04.md) —
  tres semanas sin reservas: la entrada cayó en la fuente (también en Facebook, donde la IA no
  contesta) y los 7 enlaces desde el 16-nov no acabaron en cita. Coach v33 cargado el 5-dic:
  interés, videollamada y enlace como tres pasos con sus literales, derivación solo con sus señales
  de seguridad, fuera lo que el modelo copiaba del bloque. Coach v34 cargado el 6-dic: fuera el
  vocabulario de miedo (Esther) y el dolor nuevo en la pierna ya no manda al médico. Abierto: la
  voz (comentario antes de la pregunta, emociones que no dijo, L5-S1), «no te entiendo» y la
  bienvenida repetida. **6 al 9-dic:** las baterías gastaron el saldo de la clave de Tania y 13
  personas se quedaron sin respuesta; desde `600633c` el simulador paga con la clave de plataforma
  con tope diario, los turnos caídos por saldo se reintentan solos y hay parte diario (§6c).
- [Ronda 2026-12-28: la caída de Instagram y tres errores](project_tania_ronda_2026-12-28.md) —
  GHL cambió su clave de firma y el motor rechazó Instagram y Facebook una semana. Clave por `kid`, aviso
  de canal mudo, V24 (criterio de zona), V25 (identidad) y coach v36, en producción desde el 28-dic.

### Autoría de coaches (coach-engineering)

- [KB de autoría de coaches](project_coach_authoring_kb.md) — la base en
  `prompts/coach-engineering/` (doctrina + avatares + formato SaaS + checklist + postmortems).
  Consultar al generar o reconciliar cualquier `coach_v5`.
- [Sistema de autoría coach_v5](reference_coach_authoring_system.md) — las 6 reglas de formato
  SaaS + pipeline de carga + loop de aprendizaje cuando entra un entrenador nuevo.
- [Estándar mínimo de autoría (baseline)](feedback_coach_authoring_baseline.md) — al **abrir**
  cualquier conversación de coach-authoring, tener presente todo lo anterior. No arrancar de cero.
- [Dirección de la conversación (feedback Rubén)](feedback_coach_direccion_bloqueos.md) —
  reunión 2026-06-18: el tono ya está bien, lo que falla es la **dirección**. Doctrina §19–§25.
- [Fase 2 — modo cómo-no-qué](feedback_coach_fase2_como_no_que.md) — directiva del 29-jun para
  autorar/reconciliar la Fase 2 de cualquier coach.
- [El feedback va DENTRO del esquema](feedback_coach_reglas_dentro_del_esquema.md) — directiva del
  25-jul: lo nuevo se traduce a su sección canónica, **nunca** como "reglas duras" antepuestas al
  principio del bloque. Incluye el mapa de destinos.
- [Export al Claude de la empresa](project_coach_authoring_export.md) — skill distribuible
  `coach-authoring`. Incluye la **regla dura de exclusión** en entregables al jefe.
- [Bloques coach sin pendientes](feedback_coach_blocks_sin_pendientes.md) — los bloques coach son
  producción que ven otros profesionales: quedan **limpios y terminados**, cero placeholders,
  pendientes o notas de decisión dentro del `<coach_block>`. Van al conocimiento o al chat.
- [Parar una conversación: `manual_attention` + `skip_reply`](feedback_coach_parada_manual_attention.md)
  — directiva del 31-jul: en la academia toda parada emite **los dos criterios juntos** + `motivo:`,
  nunca `handoff_to_human` ni Tipo A/B/C/D (Automatía no consume ese vocabulario). Incluye la
  frontera con el SaaS, donde el contrato es justo el contrario. Doctrina §30.

### Loops abiertos por coach

> Todos son de **academia/Automatía** salvo Nani, que es un tenant del SaaS de este repo.
>
> ⚠️ **Roberto, Beatriz y Pepe existen en los DOS sistemas**, y la versión del SaaS
> (`prompts/source/coach-v5/`) va por detrás de la de academia en los tres. La de Pepe arrastra
> además sus dos fallos P0, y el seed `012` está compilado de ella. Mapa y regla en el
> [README de academia](../../prompts/coach-engineering/academia/README.md).

- [Alfonso](project_alfonso_coach_feedback.md) — hombres pérdida de peso. Última ronda
  **2026-07-31b** (feedback #64: `<coach_discovery_gate>` como suelo vinculante de 4 elementos antes
  de proponer F5, cierre de las 4 puertas traseras, una pregunta por mensaje, y el preámbulo suelto
  repartido dentro del esquema XML → doctrina §31). Antes ese mismo día: mecanismo de parada →
  `manual_attention` + `skip_reply`. **La copia del repo va por delante del `.rtf` de origen.**
- [Roberto](project_roberto_coach_feedback.md) — hombres +100kg. Ronda 2026-07-13, número de
  Rober **pendiente**. Ojo: hay **dos ficheros del mismo Rober** (una persona, dos sistemas) —
  el vivo en `academia/roberto.md` y el draft del SaaS `source/coach-v5/roberto-cordobilla.md`,
  que va por detrás. Ver la tabla en el [README de academia](../../prompts/coach-engineering/academia/README.md).
- [Frodo](project_frodo_coach_feedback.md) — hombres recomposición, sin emojis ni minúsculas.
  Última ronda **2026-07-29**: regla dura de señal de compra, guerra a la "y" de pegamento y
  banco de preguntas clave con tope de 2 en toda la conversación.
- [Chema](project_chema_coach_feedback_loop.md) — Programa Fénix. Llega feedback en `.docx`.
- [Luis Royán — menopausia](project_luis_royan_coach_menopausia.md) — avatar nuevo (el 4º).
  **Ronda 2026-07-31**: son **5 tandas de feedback**, no 2, y las 4 primeras juzgan el mismo bloque.
  Dice que va a PEOR y la causa nº1 está confirmada: **se desplegó una copia truncada** a la que le
  faltaban las 589 palabras de apertura, justo la directiva anti-repetición de la que se queja.
  Causa nº2: le quitamos cuatro movimientos y solo le añadimos prohibiciones. Bloque reescrito
  (precheck R1-R8, conversación dorada, banco de movimientos). ⚠️ Y **el feedback nunca se le
  devolvió marcado**, que es por qué re-pide cosas y concluye que empeora.
- [Nani](project_nani_coach_feedback.md) — ⚠️ **tenant del SaaS, no academia**: es `coach_v5` de
  verdad, en [`prompts/source/coach-v5/nani.md`](../../prompts/source/coach-v5/nani.md). Mujeres,
  hinchazón/ciclo, programa "Confía en Ti". **4º REGISTRO del avatar mujeres**: hombre experto
  no-afectivo (firma "señorita"). 3 rondas (23 y 24-jul) + validado en prueba real; la garantía
  solo como último recurso en F5+. `status: draft`, tenant `nani` sin alta.
- [Pepe Jiménez — HYROX](project_pepe_coach_feedback.md) — primer avatar de **OBJETIVO** puro.
  Ronda 1 aplicada 2026-07-25. La llamada la atiende su equipo de admisiones, no él. Trae el
  hallazgo del canal de autoridad por **reconocimiento** (candidato a §30 de la doctrina).
- [Beatriz Juan — madres postparto](project_beatriz_coach_feedback.md) — ronda 1 aplicada
  2026-07-28. **Reclamó el bloque de método que la doctrina §19 le había quitado** y se le
  devolvió con 5 blindajes: hay que enseñárselo a Rubén antes de desplegar, porque desde fuera
  parece la regresión de lo que se corrigió en Frodo.
- [Miguel Aguado — mujeres 35-70 sin dietas](project_miguel_coach_feedback.md) — ronda 1 aplicada
  **2026-07-31**. Las conversaciones morían en el tramo final porque **el bloque tenía escrito el
  techo** (tope de 2 preguntas de cambio, F3 y F4 compartiéndolo, y la pregunta de necesidad gastada
  dentro del literal de handoff). Trae la **ESCALERA DE CAMBIO** de 4 escalones en F4 (impacto →
  importancia → urgencia → necesidad), candidata a doctrina si mide bien. Su banco de objeciones ya
  es la referencia externa de §27.
- [Gonzalo Camacho — oncología](project_gonzalo_coach_feedback.md) — **avatar nuevo (el 5º) y el
  primero clínico**: personas con cáncer en tratamiento activo. Ronda 0 el **2026-08-05**, escrito
  desde cero sobre el §1 del doc de nichos de Rubén (PATOLOGÍAS, que incluye cáncer literalmente).
  Ningún otro coach de la flota atiende oncología activa: todos la paran. Trae tres cosas nuevas:
  la **frontera genérico/su-caso** para la parada clínica (sin ella el bloque se apaga en el mensaje
  1), el **canal de claridad con permiso** heredado de Luis, y **§32 traducida al registro
  sanitario** (*la reacción que valora es el reconocimiento clínico; la energía la da la precisión,
  no el adjetivo*) — candidata a §33. ⚠️ **Compuerta de dominio: es sanitario y el bloque habla en
  su nombre, así que firma los literales antes de desplegar.**
- [Andrea Oliver — fuerza sin restricción](project_andrea_oliver_coach_feedback.md) — mujeres 35-45
  sanas; trabaja **sola y se auto-cierra**. Ronda **25-08**: la queja doble que separa dos problemas —
  *"dolores muy superficiales"* (el bloque tenía cuatro techos y ningún suelo → nace su
  `<coach_discovery_gate>`) y *"me cancelan a último momento porque piensan que es solo nutrición"*,
  que NO se arregla cualificando más hondo. Su imán son **recetas** y la explicación de cómo trabaja
  estaba condicionada a que la lead preguntara — y la que llega con el marco equivocado es justo la
  que no pregunta. De ahí el **elemento de ENCAJE**, que no existía en ningún coach del corpus y que
  se destiló a **doctrina §34**. ⚠️ **No es Andrea SOP.** Compuertas abiertas: el literal con el
  entrenamiento delante (el orden actual es suyo, de julio), el imán, y la métrica a mirar
  (asistencia, no agendas).
- [Andrea — Conquista tu SOP](project_andrea_sop_coach_feedback.md) — **avatar nuevo (el 6º) y el
  segundo clínico**: mujeres 18-55 con SOP. Ronda 0 el **2026-08-07**, traducción de su prompt en
  formato antiguo (`coach_v3` + `nicho_v3`) al esquema XML. ⚠️ **No es Andrea Oliver** (`andrea.md`),
  son dos coaches con el mismo nombre de pila. Trae el **canal 4 de complicidad vivida** con cuota
  (la setter tuvo SOP: nadie más en la flota puede validar desde "a mí me pasaba"), la **PREGUNTA-T**
  de tonificación y la **lista de reconocimiento de F1**, única excepción legítima a CERO OPCIONES del
  corpus. ✅ **La videollamada la atiende el equipo, no Andrea** (confirmado 07-08; era el mismo P0
  que Pepe) y ✅ **la setter es "Andrea" a secas**, sin apellido y sin nombrar al entrenador: por eso
  el slug va por nicho, única excepción a la convención por entrenador. **Sin compuertas abiertas.**
- [Bea — embarazo y posparto](project_bea_coach_embarazo.md) — **avatar nuevo (el 7º) y el tercero
  clínico**. Entrenadora que llega **quemada de la competencia** (Scalex + la app de un freelance)
  porque le ha caído la **asistencia** a llamada. Ronda 0 el **2026-08-22**: destilado del análisis de
  Rubén sobre sus dos IAs + la lección de contexto de la reunión de Alfonso, **antes** de tener su
  documentación. El delta del nicho: la conciencia del problema es ALTA (los objetivos se eliminan) y
  lo que falta es el **permiso** — la conversación se dirige a **miedos, intención y brecha
  expectativa-realidad**, y el problema **lo nombra ella**. Principios en
  [`avatares/embarazo-posparto/principios.md`](../../prompts/coach-engineering/avatares/embarazo-posparto/principios.md).
  ⚠️ **Compuertas abiertas**: si es o no Beatriz Juan, el runtime, el alcance y la frontera clínica.
- [Ángel Martínez — hombres 30-50 recomposición](project_angel_coach_feedback.md) — **4º coach del
  avatar hombres y el que le da la vuelta al marco.** Ronda 0 el **2026-08-24**, escrito desde cero
  con su formulario. Su lead no es el que no empieza: es **el que YA se esfuerza** (entrena, come
  bien, y no ve resultados proporcionales), así que decirle que le falta constancia le insulta.
  Tres deltas: el bloqueo se nombra en **lenguaje de progreso** y la causa se coloca en la
  **planificación**, **reconocerle el esfuerzo sustituye a la validación** como canal de autoridad,
  y la **expectativa vs realidad (§23) pasa a ser el movimiento central del descubrimiento** en vez
  de un extra. Es también el bloque con la densidad de prohibiciones más baja del corpus, escrito ya
  bajo la directiva del 24-ago. ⚠️ **Compuertas: notia, "jaja", emojis en contexto, la dos-puertas de
  su primera pregunta, y corpus de voz corto (5 literales verificados).**
- [Roadmap academia: validar Roberto → overhaul CORE](project_academia_core_overhaul.md) —
  **ojo: sistema Automatía/n8n+Anthropic, NO este repo.** Despliega Iván.

### Cómo trabajar en este proyecto

- [SOPs del proyecto](../../sops/README.md) — queja de producción sobre el setter, cargar un
  `coach_v5` desde su `.md` (con regresión en el simulador), volcar y vigilar las citas GHL de
  un tenant (los tres nacen de la ronda de Tania del 2026-09-12), y qué revisar cuando la IA
  deja de contestar o Tally avisa de timeouts (de la caída de Redis del 2026-10-17).
- [Proactividad al detectar bugs colaterales](feedback_proactive_bug_detection.md) — levantar
  bugs fuera del scope durante smokes y auditorías.
- ["Actualizar todo" = commit + push](feedback_actualizar_todo_significa_push.md).
- [Banner impersonate descartado](feedback_impersonate_banner_rejected.md) — Hito 11.1.

## Mantenimiento

Cuando una de estas notas quede obsoleta, **corregir el fichero** (o marcarlo como el del
Hito 12.2) en vez de dejar que conviva con el código. Una nota que afirma algo falso hace
más daño que su ausencia: se lee como autoridad.

No duplicar aquí lo que ya está en `CLAUDE.md`, en el código o en el `git log`.
