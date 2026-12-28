# Tania (tenant 7): ronda del 2026-12-28, la caída de Instagram y tres errores

Tania avisó de que la IA no contestaba desde el lunes 21-dic y de tres errores. El motor y el coach v36 de
esta ronda están **escritos y probados, sin desplegar ni cargar** hasta el OK de Iván. Lo único cambiado en
producción es la clave de GHL del VPS.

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

- Desplegar el motor y cargar el v36 con `identity_reply` (`.tmp/ronda-tania-28-dic/cargar-v36.mjs`, con
  `--rollback`). Sin `identity_reply`, V25 no actúa. Las versiones en portugués, inglés y francés son nuestras:
  falta que Tania las valide.
- Lo escrito hace más de 24 h se guarda y no se contesta solo (ventana de Meta): va a mano.
- La 16401 contó hormigueo, menos fuerza y atrofia del glúteo, y la IA contestó «me quedo tranquila con eso».
  Sin corregir en esta ronda.
