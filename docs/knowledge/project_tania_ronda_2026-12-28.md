# Tania (tenant 7): ronda del 2026-12-28, la caída de Instagram y tres errores

Tania avisó de que la IA no contestaba desde el lunes 21-dic y de tres errores. Motor **desplegado** el
28-dic (`5da8d27`) y coach v36 con `identity_reply` **cargados** a las 16:24 UTC (bloque 36, snapshot v33, md5
bd96d485). Falta verlos en conversaciones reales antes de decir «corregido».

## 1. La caída (21-dic 08:47 UTC a 28-dic 15:26 UTC)

- **Causa.** GHL cambió su clave pública Ed25519 el 21-dic a las 07:30 UTC. El motor solo conocía la
  anterior y, en `enforce`, contestó 401 a todo Instagram y Facebook: 4.850 rechazos contando reintentos.
  WhatsApp (YCloud) siguió igual. No fue saldo ni el servidor. El tenant 2 comparte webhook y también cayó.
- **Arreglo inmediato.** Clave nueva en `GHL_WEBHOOK_ED25519_PUBLIC_KEY_PEM` del VPS (copia:
  `/opt/fyzon/.env.local.bak-20261228-ghlkey`), sin bajar de `enforce`.
- **Arreglo de fondo.** `ghl-signing-keys.ts` pide a GHL la clave que nombra `X-GHL-Signature-Kid`.
- **Por qué nadie lo vio.** El parte diario dijo «todo en orden» tres días y otros tres no salió, por falta
  de actividad. Ahora avisa si un canal con movimiento lleva 24 h a cero (`findMuteChannels`), y cinco
  rechazos de firma seguidos mandan un correo con la causa (`webhook-rejected-alert.ts`).
- **Los otros correos** («turno abandonado», «IA muda») venían de la conv 16408: tras la despedida mandó un
  🙏, la IA calló con razón y el motor reintentó seis veces. Ahora ese silencio es un final válido
  (`isFarewellAcknowledgement`).

## 2. Los tres errores

- **4916 (conv 16401).** Ciática de un mes y «la espalda ya varios años», pero de la espalda dijo «podía hacer
  de todo, solo rigidez o cansancio». Contó como dolor antiguo y le llegó la agenda. Filtro 2 del coach (v36)
  y V22: el episodio anterior necesita la frase de la persona que lo cuenta.
- **Eulalia (conv 16304, Cuba).** Su respuesta con errata no se detectó y la IA acabó enumerando los países.
  La lista completa había salido tres veces (15374, 15511 y 16304). Detección nueva en `zone-policy.ts` y V24.
- **«Soy Tânia, te escribo yo».** Esa conversación no aparece en la BD desde agosto ni en GHL desde la caída:
  hay que pedirle a Tania el nombre o la captura. V25 contesta con su literal cuando preguntan si es una IA.

## 3. Medido

- Detectores sobre 22.593 mensajes reales: 17 fugas de zona y 14 preguntas de identidad, todas verdaderas.
- Zona: cambian 3 de 4.319 conversaciones, las tres bien. Tiempo de dolor: cambia 1 de 4.474, la 16401.
- Modelo real (coach v36, unos 1,9 $): 4916, 0 agendas en los 4 últimos intentos del turno en que se la
  mandó (3 cierran, 1 se para y avisa). Un brote con episodio anterior y un dolor de dos años pasan.
- En la 16304, el primer mensaje con «provincia de cuba» sigue explorando (margen `zone_explore_turns`) y el
  siguiente cierra sin nombrar países.

## 4. Abierto

- **Saludos perdidos: registrados el 28-dic.** 75 personas de Instagram recibieron la bienvenida durante la
  caída y no constaba en la BD. Sin ella, una respuesta corta deja la IA en pausa (visto en la 16413). Se
  registraron con `routeGhlOutbound`, sin envíos ni cambios en GHL, y se quitó la pausa a la 16413. Los ids están
  en `.tmp/ronda-tania-28-dic/saludos-recuperados-*.json`. Fuera quedaron dos personas a las que Tania ya escribe.
- `cargar-v36.mjs --rollback` vuelve al v34 y quita `identity_reply`. Las versiones en portugués, inglés y
  francés son nuestras: falta que Tania las valide.
- Lo escrito hace más de 24 h se guarda y no se contesta solo (ventana de Meta): va a mano.
- **Avisos a Tania, ACTIVADOS el 28-dic a las 17:16 UTC** (`9c47bd5`, OK de Iván). Hasta ese día no le llegaba
  ninguno: su `trainer_preferences` no tenía `trainerEmail` y todo salía `skipped`. Ahora tiene su correo, la
  suscripción solo a `handoff` y el aviso de chats sin respuesta a los 60 min (`trainer-unanswered-alert.ts`). El
  primero se entregó a las 17:17 UTC. Se quita borrando esas tres claves.
- **Avisos de cita repetidos (arreglado el 28-dic).** GHL redondea la ventana a días enteros y devolvía cada cita
  hasta la medianoche del tercer día; las nuestras se buscaban con `start_at >= startIso` exacto, así que en ese
  hueco parecía nueva y se aplicaba y avisaba en cada tick: 1.155 de los 1.189 `appointment_booked`, sin mensajes
  a la persona. `calendar-sync` busca ahora por id lo que no está en la ventana y actualiza las citas que cambian
  de fecha o de calendario. Tania sigue sin suscripción a ese aviso (decisión de Iván).
- El correo de `handoff` dice «Handoff a humano» y «Causa: (no especificada)»: pendiente de escribirlo en llano.
- La 16401 contó hormigueo, menos fuerza y atrofia del glúteo, y la IA contestó «me quedo tranquila con eso».
  Sin corregir en esta ronda.
