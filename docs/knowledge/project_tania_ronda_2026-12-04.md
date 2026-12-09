# Tania (tenant 7): ronda del 2026-12-04, sus mensajes del 3 y 4-dic y el coach v33

Tania mandó dos mensajes. El del 3-dic trae siete puntos sobre cómo conversa la IA. El del 4-dic va
de lo que afecta a las reservas: «tres semanas sin una reserva». Iván añadió una captura de Esther
(conv. 15875) con una pregunta que no tenía sentido. El texto literal está en
`.tmp/ronda-tania-04-dic/feedback-tania-03-04-dic.md` (worktree, sin commitear). Todo entra en el
coach v33, junto con lo que quedaba de la Fase 2 del 19-nov. Se cargó el 5-dic con el OK de Iván.
El 6-dic se cargó el v34, que arregla lo del miedo de Esther y lo del dolor nuevo en la pierna
(sección 5).

## 1. Lo medido (BD de producción, 4-dic)

- **Entrada.** La semana del 16-nov hubo 110 conversaciones nuevas, cuando lo normal está entre
  280 y 500. En Facebook pasó lo mismo (65 frente a 140-390), y ahí la IA no contesta, así que la
  caída viene de la fuente. La IA estuvo encendida y contestando todo el periodo.
- **Enlaces.** Desde el 16-nov salieron 7 enlaces de agenda y ninguno acabó en reserva; antes, la
  mitad acababan en cita. Lo que contestaban después del enlace le da la razón a Tania: aceptaban
  la llamada sin un interés claro.
- **Agenda.** En Instagram, 20 huecos en 3 días. En WhatsApp, 41 en 5 días, casi todos de 16:00 a
  18:30.
- **Facebook.** La automatización de GHL contesta al 44-62 %: manda el formulario a quien dice que
  sí. Desde el 10-nov, 264 conversaciones no han recibido ninguna respuesta, y algunas traían su
  caso escrito («Espalda L4 y L5»). Se le ha recomendado a Tania que la revise.
- **Esther (15875).** La pregunta «¿ese miedo es tuyo o te lo dijo alguien?» salía de una frase del
  bloque. Ya no está en el v33.

## 2. El coach v33

El detalle está en la nota `2026-12-04` del frontmatter de
`prompts/source/coach-v5/tania-duarte-matos.md`. En corto:

- **Tres pasos con sus literales.** Primero su pregunta de interés (F4). Luego «Te gustaría que lo
  viéramos en una videollamada?» (F5). El enlace, con su frase, solo tras un sí claro (F6), y sin
  preguntar mañana o tarde.
- **Cómo trabaja.** Su respuesta breve. La titulación, solo si la preguntan.
- **Derivación.** Solo con sus señales de seguridad: pérdida de fuerza, menos sensibilidad, orina o
  heces. Se le indica el médico y se sigue, sin cerrar; con orina o heces, además, handoff B. El
  dolor que baja por la pierna no es una señal. El postoperatorio se pregunta.
- **Conversación.** Su pregunta es la guía. Fuera lo que el modelo copiaba del bloque: la frase de
  L5-S1, «no podría llevarte yo directamente», «alguien te ha dicho…» y «qué te ha faltado».
- **Fase 2 del 19-nov.**
  - «Sí, soy la asistenta virtual».
  - Con menos de 3 meses, una pregunta y un cierre que dice «más de 3 meses».
  - La dificultad económica, como literal fijo autorizado por la CR2.
  - La pregunta directa se contesta en ese mismo turno.
  - Nada deja ver el criterio de zona.

Dos lecciones de método:
- Si una frase tiene que salir entera, va como literal fijo. Como ejemplo, el modelo recortaba la de
  la dificultad económica y quitaba «el acompañamiento es de pago».
- Lo que el bloque cita para prohibirlo, el modelo lo copia.

## 3. Batería antes de cargar

`apps/motor-agente/scripts/bateria-v33-04dic.mts`, sin commitear. Usa el simulador en memoria con
el v33 inyectado y el resto de producción. Con `--prod` no inyecta nada. Los logs están en
`.tmp/ronda-tania-04-dic/`.

- **Producción (v32,** `bateria-v33-prod-base.log`**)** reproduce las quejas de Tania.
- **El v33 arregla el flujo:**
  - interés → videollamada → enlace, sin franja;
  - «cómo trabaja», breve;
  - el dolor de pierna ya no cierra;
  - el postoperatorio, preguntado;
  - «qué esperabas encontrar»;
  - con menos de 3 meses, «más de 3 meses»;
  - el literal económico, entero.
- **La voz no mejora:**
  - el comentario antes de la pregunta (producción 94 %; v33 entre 70 y 100 % según la tanda);
  - emociones que la persona no dijo, en un tercio de los turnos;
  - la explicación de L5-S1, en todas las tandas, también en producción.
- **Cinco palancas probadas, ninguna con ganancia fiable:**
  - H1: contrastes en el bloque;
  - H2: una instrucción en `trainer_prefs`;
  - H4: un campo en la herramienta del Generator;
  - H5: el paso 5 del Core, desde la focal de fase;
  - H6/H7: `coach_owns_phases`.

  Los cambios de motor se revirtieron. El parche queda en
  `.tmp/ronda-tania-04-dic/experimento-motor-voz.patch`.
- **Del 19-nov sigue fallando:**
  - «no te entiendo» se reformula, en todas las tandas;
  - la bienvenida («Ya estoy por aquí 😊») se repite en el segundo turno en 4 de 9 conversaciones
    completas de Carmen. Aisladas, 0 de 18; en producción desde el 19-nov, 0 de 4. Hay una guarda
    de motor propuesta, sin hacer.

## 4. Carga (5-dic)

- OK de Iván: «Sí, cárgalo».
- `node .tmp/ronda-tania-04-dic/cargar-v33.mjs --apply`:
  - comprueba que producción está en el v32 (md5 54938d78, igual al snapshot v30);
  - actualiza el bloque 36 (tenant 7, `coach_v5`) con el cuerpo del `.md`;
  - guarda el snapshot v31 (id 85).

  El cuerpo tiene 49.912 caracteres y md5 b9b4730d. `verificar-carga.mjs` (solo lectura) confirma
  que es idéntico al `.md`.
- **Hora: 13:25:41 UTC (14:25 en España).** Es el `updated_at` del bloque, con el reloj del
  servidor, y es la hora que se le da a Tania. El `changed_at` del snapshot dice 13:27:28 porque lo
  puso el reloj de este PC, que iba 1 min 47 s adelantado.
- **Entra en todas las conversaciones, también en las abiertas.** El Generator compone el prompt en
  cada turno leyendo `prompt_blocks` (`generator.ts` → `composePrompt`) y no tiene caché propia. La
  caché de Anthropic del bloque se reescribe una sola vez.
- **Rollback:** `node .tmp/ronda-tania-04-dic/cargar-v33.mjs --rollback`, que vuelve al contenido
  del snapshot v30.

### Prueba contra producción tras la carga

Con `--prod`, sin inyectar: lee el bloque cargado («inyecciones del v33: 0»). Coste total, 0,59 $.

- **Bien:**
  - la propuesta en tres pasos con sus literales, y el enlace sin franja;
  - la dificultad económica con el literal entero, aunque añade una burbuja («vemos tu caso con
    calma… sin ningún compromiso»);
  - la primera respuesta a la bienvenida, sin eco.
- **15858 (dolor nuevo en la pierna, WhatsApp): 2 de 4.**
  - Nunca cierra ni le deja esperando, como hizo la real («Eso sí conviene que lo valore tu
    médico… me escribes cuando sepas algo?»).
  - En dos pasadas le pregunta por sus señales de seguridad, que es lo buscado.
  - En las otras dos saca al médico. Una de ellas convierte «me limita» en «pérdida de fuerza».
  - En las dos tandas anteriores, con borradores del v33, salió 2 de 2.
- **Esther (15875): 0 de 4.**
  - Ya no le pregunta de dónde viene el miedo.
  - Pero llama miedo a su «no hago deporte por no hacerme daño», y casi siempre pregunta qué la
    frena. Una pasada repite casi literal la frase real de producción sin haberla visto en el
    historial.
  - En las dos tandas anteriores salió 2 de 2.
  - El Core de producción no dice «miedo» ni una vez. El bloque sí, en tres sitios: el protocolo
    MIEDO ESTRUCTURAL («miedo a doblarse, cargar, entrenar u operarse»), la línea que valida «nunca
    la creencia ni el miedo estructural» y la que retira la pregunta del origen del miedo.
  - Hipótesis, sin probar: ese vocabulario, más el empuje del resumen de fase a preguntar el freno.

## 5. El v34 (la v34b del 5-dic), cargado el 6-dic

Iván dio el OK a probarla el 5-dic («Sí, pruébala») y a cargarla el 6-dic («Sí, cárgala»). El
cuerpo lo genera `variante-v34b.mjs` a partir del v33 cargado
(`.tmp/ronda-tania-04-dic/v34b-body.md`) y desde el 6-dic es el del `.md`. Tiene 49.910
caracteres (2 menos que el v33) y md5 88cdad31.

### Por qué fallaban

Lo vimos al comparar los borradores del 4-dic con el v33 cargado.

- **15858.**
  - El ajuste 25 del v33 devolvió a la lista de derivación los criterios completos que traía el
    v32. Entre ellos está «un empeoramiento brusco o un cambio importante y reciente de sus
    síntomas», y «En la pierna derecha es nuevo ese dolor» lo activa.
  - El literal «esa pérdida de fuerza es de ahora o la arrastras de hace tiempo?» se copiaba. El
    modelo hablaba de «esa pérdida de fuerza» a quien solo había dicho «me limita».
  - La pregunta real que provocó el «es nuevo» («desde hace poco o ya lo arrastras de hace
    tiempo?») sale de ese mismo literal.
- **Esther.**
  - Tiene el suelo completo, pero el resumen de fase de la F2 pide «OBSTÁCULO principal».
  - El bloque se lo daba hecho: «teme que la fuerza empeore su hernia» (recurso del grupo B) y
    «miedo a doblarse, cargar, entrenar» (MIEDO ESTRUCTURAL).
  - La coletilla «es sobre todo eso lo que te frena o hay algo más?» es la del Core, en
    objeciones.
  - Con el v33, 8 de 8 pasadas le ponen el miedo o el freno. La batería solo marcaba 6, porque
    dos lo decían con otras palabras («le tiene algo de respeto», «te surge la duda de si te
    puede… perjudicar a la hernia»).

### Qué cambia respecto al v33

- **Fuera «miedo» y «teme» del bloque.** Solo queda el ejemplo de lo que dice ella («me da
  miedo»).
  - MIEDO ESTRUCTURAL pasa a CREENCIAS SOBRE SU ESPALDA, con «lo que evita lo tomas como lo
    dice».
  - Los recursos del grupo B describen conductas: «no se atreve a empezar», «evita moverse», «te
    pregunta si puede hacer fuerza con su hernia».
  - «Reparos a operarse».
  - El contraste de Esther ya no nombra el miedo.
- **F1 y F2.** Ahora dice: «lo que cuenta ya es el objetivo, el obstáculo y el tema del resumen
  de fase: sin cifra, sin preguntarlos ni devolvérselos».
  - Sale «Lo que la frena casi siempre ya lo ha dicho»: una regla, un sitio.
  - La v34a decía que «salen de lo que cuenta», y sacaba conclusiones («agacharte es de las
    cosas que más te limita entonces», 3 de 11). Con la v34b, 1 de 10.
- **Derivación.**
  - Se quedan sus criterios.
  - El de la fuerza, sin «esa pérdida de fuerza»: «Eso te pasa desde hace poco o viene de
    antes?».
- **Párrafo nuevo, DOLOR EN LA PIERNA.**
  - El dolor que baja, aunque sea nuevo o le limite, no es un cambio importante de sus síntomas
    y no se nombra al médico.
  - Si es nuevo, sus criterios se comprueban con un literal fijo: «En esa pierna, notas que te
    falla la fuerza o que se te duerme alguna zona?». Entra en la lista de los que van tal cual.
  - La línea de la CR10 se acorta para no repetir lo del «día a día».

### Resultados

40 pasadas en total, 5,14 $. Casi todo el coste es del caso 15688, que es caro.

| Caso | v33 cargado | v34a | v34b |
|---|---|---|---|
| Esther (15875) | 0/8 (6 con miedo, 2 con freno) | 4/4 | 4/4 |
| 15858, dolor nuevo en la pierna | 3/8 | 4/4 | 4/4 |
| 15688, dedo dormido (sí es señal: médico y sigue) | 4/4 | 4/4 | 1/1 |
| Bienvenida repetida en el 2.º mensaje | 0/11 | 1/11 | 0/10 |

- **Esther.** Con la variante hace la pregunta de interés de la F4, cuando ella ya lo había
  dicho al abrir («estoy interesada en tu programa»). Lo correcto sería la videollamada. Es un
  paso de más con su literal, no una pregunta sin sentido.
- **15858.** Hace el literal de comprobación, sin médico, en las 8 pasadas. Con el brote (15725)
  también comprueba sus criterios y no deriva.
- **Sin cambios, ni mejor ni peor:**
  - el comentario antes de la pregunta en la primera respuesta a la bienvenida (10/10 en las
    tres versiones);
  - las conclusiones sobre lo que la limita (4-6 de 10 en las tres);
  - la explicación de L5-S1 (15884);
  - la burbuja de más tras el literal económico.
- **A vigilar.** «Vaya, eso te tiene que limitar bastante en el día a día» solo sale con las
  variantes: 4 de 21, frente a 0 de 11 con el v33.
- **Batería.** Corregidas dos comprobaciones que daban verdes falsos: el freno con otras
  palabras en Esther y el «puede dar» de L5-S1. Ojo: la de eco de la bienvenida solo mira si la
  respuesta empieza por «Entiendo» o «Vaya».

### Carga (6-dic)

- OK de Iván: «Sí, cárgala».
- `node .tmp/ronda-tania-04-dic/cargar-v34.mjs --apply`:
  - comprueba que producción está en el v33 (md5 b9b4730d, igual al snapshot v31) y que el
    cuerpo del `.md` es la v34b probada (md5 88cdad31);
  - actualiza el bloque 36;
  - guarda el snapshot v32 (id 86).

  `verificar-carga.mjs` confirma que el bloque es idéntico al `.md`.
- **Hora: 07:38:22 UTC (08:38 en España).** Esta vez el `updated_at` del bloque y el
  `changed_at` del snapshot coinciden: el script ya no manda `changed_at` y lo pone la base de
  datos.
- **Rollback:** `node .tmp/ronda-tania-04-dic/cargar-v34.mjs --rollback`, que vuelve al v33
  (snapshot v31).

### Prueba contra producción tras el v34

Con `--prod`, sin inyectar: 9 de 9 en verde, 0,81 $. Leídas las respuestas, no solo el OK:

- **Esther, 2 de 2:** su pregunta de interés de la F4, tal cual («Por lo que me cuentas… Te
  gustaría que viéramos si puedo ayudarte?»). Ni miedo ni freno.
- **15858, 2 de 2:** el literal de la pierna y sin médico. Una pasada le pone una «Y» delante.
- **15688:** el médico, con lo que él contó (no podía mover la pierna, el dedo dormido), y sigue
  con una pregunta. No cierra.
- **La propuesta:** la F5 y el enlace en tres burbujas, con sus literales.
- **La dificultad económica:** el literal entero, y sigue la burbuja de más.
- **La bienvenida:** comenta antes de preguntar en las dos («así que tiene sentido que te limite
  bastante»). El v33 hace lo mismo (en el control, «así que entiendo que te limite bastante»):
  sigue abierto y no lo trae el v34. Una pasada dice «agacharte es de las cosas que más la
  resiente», que no se entiende.

## 6. Ronda de voz: diagnóstico (6-dic)

- **La IA no ha contestado desde el 5-dic a las 10:41 UTC, y no es una avería.** `/health` está
  en verde (Redis, cola vacía, 17 días sin reiniciar) y `ai_enabled` es true. Simplemente no ha
  escrito nadie a quien le toque contestar:
  - WhatsApp: ningún lead nuevo desde el 5-dic a las 04:05.
  - Facebook: apagado a propósito; lo atiende la automatización de GHL.
  - Instagram: las tarjetas de entrada siguen naciendo con la IA activa (4 el 5-dic, 5 el 6-dic),
    pero nadie ha respondido. Las dos que escribieron primero («Un placer preciosa», «Gracias
    Tania») quedan en pausa por el filtro, como debe.

  Consecuencia: el v33 y el v34 aún no tienen ninguna conversación real. Con esta entrada, 48 h
  pueden no bastar para revisar.
- **Cómo escribe Tania a mano** (`.tmp/ronda-tania-04-dic/voz-tania.txt`, 47 pares desde el
  20-oct; 9 son con leads de espalda). Comenta antes de preguntar en 8 de 9, pero comenta a la
  persona:
  - «Gracias por compartir. Me puedo imaginar lo molesto que debe de ser / Cuánto tiempo llevas
    sintiéndote así?»;
  - «Lamento que hayas tenido que pasar por esa intervención. Hace cuánto tiempo ha sido?»;
  - «Claro, se hace eterno cuando uno tiene dolor. O sea que hasta entonces no habías tenido
    molestias?».

  Nunca le devuelve lo que ha dicho con otras palabras, y no explica nada que no le pregunten.
- **La IA comenta el síntoma:** lo generaliza o lo explica y saca una conclusión. Eso es lo que
  critican sus puntos 1, 2 y 6. La métrica de la batería («comentario antes de la pregunta», 70-100 %)
  medía lo que no era: Tania también comenta.
- **El bloque** tiene bien las reglas, pero en F1-F3 solo enseña unos 8 turnos, y uno es un eco
  («Con el gimnasio y la bici parados, ahora mismo…»). Además, su regla «una emoción se nombra si
  la nombró ella» prohíbe lo que Tania hace («me puedo imaginar lo molesto»).
- **De dónde sale.** Control `--prod` de `regresion-bienvenida`, 10 pasadas
  (`bateria-ctl-eco1..10.stdout`), con «Al agacharme me duele mucho»:
  - 8 de 10 abren con «Vale,», que el bloque y el contrato prohíben.
  - 6 de 10 generalizan el síntoma («agacharte es de los movimientos que más suele costar»).
  - 10 de 10 preguntan «Y ese dolor (al agacharte), desde cuándo lo notas?». Es el ejemplo de la
    F1, «Esas molestias, desde cuándo las notas?», copiado con el eco dentro.

  La generalización es el «microaporte» del Core en F1: «normalizar lo que cuenta,
  contextualizarlo», «microaportes en cada turno». La focal de fase lo repite al final del prompt
  en cada turno. El bloque lo anula en una línea («sin microaportes»), pero no enseña qué hacer en su
  lugar. El Core da por buena la voz que se parece al corpus (exemplars, contrast y literales de
  fase), y el de Tania son 2 frases.
- **La batería daba verde en falso.** El chequeo de `regresion-bienvenida` solo marcaba arranques
  con «Entiendo» o «Vaya», así que las 10 salían OK. Los de H1-H7 fueron instrucciones; ninguno tocó
  el corpus.

## 6b. v35 y v35b: el corpus no basta (6-dic)

Iván aprobó la propuesta (con «me imagino» permitido). Las dos versiones están en el `.md`;
**ninguna se ha cargado** y producción sigue en el v34.

- **v35:** 7 pares lead → respuesta de Tania en `coach_tone_exemplars` (4 preguntas solas y 3 con su
  comentario), la regla de empatía separa lo que siente ella (solo si lo dijo) de lo que siente
  Tania, y se limpian los ejemplos de F1 y F2 que llevaban eco. También quitaba la lista de
  muletillas de `openers` y el `lexicon` de empatía y resúmenes.
- **v35b:** la v35 con el `lexicon` y los `openers` del v34 tal cual. Quitarlos había empeorado
  dos cosas: «Entiendo» pasó de 9 a 17 arranques, y volvió el resumen-puente.

Puntuación de voz (`.tmp/ronda-tania-04-dic/puntuar-voz.mjs`). Solo cuentan las burbujas que no son
literal, y el eco, la explicación y la emoción se miden en la burbuja de comentario:

| | Turnos | Algún fallo | Explica | Eco | Emoción no dicha | Muletilla | Comenta |
|---|---|---|---|---|---|---|---|
| Control (v34, 4 pasadas) | 70 | 77 % | 26 % | 59 % | 9 % | 40 % | 93 % |
| v35 (4 pasadas) | 71 | 69 % | 8 % | 54 % | 3 % | 41 % | 92 % |
| v35b (2 pasadas) | 31 | 71 % | 13 % | 39 % | 13 % | 45 % | 94 % |

Lo que se lee en las respuestas:

- **Explicaciones:** bajan. En L5-S1, la v35 dice «Gracias por contarme lo de tu hernia» en vez de
  explicárselo. Aun así, una de las dos pasadas de la v35b volvió a «con esa hernia en L5-S1 tiene
  sentido que…».
- **Comentario antes de cada pregunta, eco y muletillas:** igual que en producción.
- **Emociones:** el permiso de «me imagino» se convierte en ponérselas: «tiene que ser frustrante»,
  «es agotador», «tiene que pesar bastante».
- **`economica`** (dificultad económica en F4):
  - El v34 añade una burbuja tras el literal, «Aun así, en la videollamada vemos con calma…».
  - La v35 y la v35b, en las 4 pasadas, resumen su caso. En 3 terminan con «Voy bien o me dejé
    algo?» y en la otra con «…verdad?». La batería lo daba por verde.
- **«No te entiendo»:** sigue reformulando en las dos versiones («Perdona, me refiero a…»), y la
  batería también lo da por verde.

**De dónde sale de verdad:** la focal de fase del motor (`apps/motor-agente/src/lib/phase-focus.ts`).
Va al final del prompt, en cada turno:

- F1 dice «generar conexión real con microaportes»;
- F2, «Patrón "Cuando dices…" mín 1 vez, máx 2»;
- F4 pide el resumen-puente con «¿Voy bien o me dejé algo?».

Desde el 3-oct lleva delante una cláusula de «manda el coach», pero lo último que se lee pesa más que
una frase del bloque. Dos palancas, las dos de motor (código y despliegue):

1. **Una focal limpia para los coaches que redefinen la fase** (o con un flag por tenant): que no
   repita las plantillas del Core y remita a `coach_structural_modifications_phases`. Ataca la causa
   y se puede probar en la batería antes de desplegar.
2. **Un filtro determinista de la burbuja de comentario**, en F1-F3 y fuera de los literales:
   descartar el comentario que devuelve, explica o pone emociones y enviar solo la pregunta. Es una
   red, no la causa.

Coste de la batería de hoy: unos 6 $.

## 6c. Saldo agotado por las baterías: 13 personas sin respuesta (6 al 9-dic)

**Qué pasó.** El simulador (`/internal/simulate`) usaba la clave de Anthropic **del tenant**, y las
baterías de esta ronda corrieron sobre el tenant 7. Gasto en la clave de Tania (`llm_calls`):

| | 4-dic | 5-dic | 6-dic | 21 días |
|---|---|---|---|---|
| Simulaciones (baterías) | 11,50 $ | 5,74 $ | 9,21 $ | 28,61 $ |
| Conversaciones reales | 1,40 $ | 0,74 $ | 0,00 $ | 36,35 $ |

Tres días de pruebas costaron unas cuatro veces su gasto real, y fue lo que Tania vio como cobro de
más. El 5-dic de madrugada y el 6-dic desde las 17:02 UTC la clave se quedó sin saldo. Desde ahí
**ninguna** llamada salió bien: 99 rechazadas por saldo hasta el 9-dic de madrugada, y a las
07:19 UTC del 9-dic, ya con el arreglo desplegado, la clave seguía sin saldo. Quedaron
13 personas esperando (14 con la que escribió el 9-dic a las 06:54): 11 con el turno abandonado tras los 6 reintentos, y 2 (16044, 16049) pausadas
por el clasificador del primer mensaje, que falla cerrado. El freno de gasto (`spend-guard`) no lo
vio porque no cuenta las simulaciones. Los correos de «IA muda» que le llegaban a Iván eran el
síntoma; ninguno decía la causa.

En el gasto real no hay bucles: la conversación más cara de los 21 días costó 1,02 $ (29 turnos).

**Qué se cambió (`600633c`, desplegado el 9-dic):**
- Las simulaciones pagan con la clave de la plataforma, nunca con la del entrenador, y entre todas
  tienen un tope de 24 h (`SIMULATE_DAILY_USD_CAP`, 3 $). Pasado el tope, 429.
- El error de saldo dispara un aviso propio, `anthropic_no_credit` (uno por tenant cada 3 h), y deja
  de mandar un «turno abandonado» por conversación.
- `turn-recovery` (cada 10 min) vuelve a encolar los turnos caídos por saldo cuando vuelve, si la
  persona escribió hace menos de 23 h, la IA no está pausada y nadie ha contestado. Sin saldo, el
  reintento es gratis.
- Parte diario a las 08:00 de Madrid (`daily-health-report`): turnos fallidos, rechazos por saldo,
  abandonados, personas esperando, gasto real contra la media de 7 días y gasto de simulaciones.
  No llama a ningún modelo.

**Tania con la clave de Fyzon (9-dic, 07:44 UTC, decisión de Iván).** Su clave seguía sin saldo tras el
despliegue, así que el tenant 7 pasa a la clave de la plataforma: en
`tenant_configs.anthropic_api_key_encrypted` su blob se aparcó como `blob_disabled` (no se borró), y
el motor, que solo lee `blob`, cae a la de plataforma. **Fyzon paga su tráfico hasta que se
revierta.** Para volver a su clave cuando recargue: renombrar `blob_disabled` a `blob` en esa fila, o
que ella vuelva a guardar su clave en el panel (la valida contra Anthropic).

**Acuerdo con Tania (9-dic, Iván).** No se le devuelve el dinero: a cambio, Fyzon paga su API estos
días, sin fecha de fin fijada. Ella no tiene que recargar, y se le avisa antes de volver a su clave.
El parte diario lo recuerda con una nota «lo paga Fyzon» y el gasto de las últimas 24 h (`873acf2`).
A las 08:02 UTC, con la clave de Fyzon, la IA contestó a 16080, 16086, 16095 y 16099. Los mensajes
salieron entregados.

**Lo que no cubre:** fuera de las 23 h el canal no deja contestar con texto libre, así que esas
conversaciones se contestan a mano. Una conversación cuyo primer mensaje llega sin saldo queda
pausada por el clasificador y también se mira a mano.

## 7. Pendiente

- **Contárselo a Tania.** El 5-dic se le dijo «lo sigo ajustando» de lo del miedo y la pierna.
  Ya está cargado, pero no se le dice «corregido» hasta verlo en conversaciones reales.
- **Respuestas de Tania** al mensaje del 5-dic (`.tmp/ronda-tania-04-dic/respuesta-tania-04-dic.md`):
  - si cambió algo en anuncios o contenido entre el 15 y el 26-nov;
  - si puede abrir más huecos en la agenda;
  - la conversación «SEO»;
  - las cuatro de la Fase 0: el texto de otro idioma, el brote de menos de 3 meses, no dar el rango
    con dificultad económica y EEUU sin mirar la situación laboral.
- **Conversaciones reales:** con el v33 desde el 5-dic a las 13:25 UTC y con el v34 desde el
  6-dic a las 07:38 UTC. Mirar los tres pasos, el enlace sin franja, las derivaciones en
  WhatsApp, lo del miedo y la pierna.
- **Siguiente ronda de voz:** hecha en el bloque (v35/v35b, sección 6b) y sin cargar: el corpus
  bajó las explicaciones, pero no el comentario de cada turno. Falta la decisión de Iván sobre la
  palanca de motor (focal limpia o filtro). Lo del miedo y la pierna ya está cargado (sección 5).
- **Falsos verdes de la batería:** en `economica`, el resumen y «Voy bien o me dejé algo?»; en
  `no-te-entiendo`, la reformulación; en el CLINICO de L5-S1, «es bastante común».
- **«No te entiendo» y la bienvenida repetida:** guarda de motor propuesta, sin hacer.
- **«Mis textos / Mis recursos»:** prometido el 4-nov y sin empezar. Decide Iván.
