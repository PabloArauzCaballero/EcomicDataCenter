# Contrato de cuentas de suscriptores con el tablero

Fecha: 2026-12-06. Cubre SEG-04, SEG-05, SEG-06, SEG-07, SEG-12, SEG-16 y DIN-06. Es el contrato que
el tablero (`observatorio-dashboard`) consume y se despliega **sin** cambiar `AUTH_MODE` ni exigir
variables `AUTH_*` nuevas; la autenticación por JWKS y sus valores exactos van en un PR aparte
(`core-auth-and-site-contract.md`, en espera).

## 1. Contrato de «agregar miembro» (SEG-07) — lo consume `app/api/cuenta/miembros/route.ts` del tablero

`POST /api/v1/site/subscriptions/accounts/{subscriberAccountId}/members` (rol `SITE_SUBSCRIPTIONS`).

Petición: `{ "email": string, "fullName": string }`. `maxMembers` es opcional y se **ignora**.

Respuesta de éxito: **202 Accepted**, siempre con el mismo cuerpo, exista o no el correo como cliente:

```json
{
  "data": {
    "accepted": true,
    "inviteToken": "<43 caracteres base64url = 32 bytes aleatorios>",
    "inviteExpiresAt": "<ISO-8601, 7 días desde ahora>"
  },
  "meta": { "environmentId": "...", "observedAt": "...", "generatedAt": "...", "evidenceState": "known", "requestId": "..." }
}
```

- `inviteToken` es **real** si se creó el miembro (sirve en `POST .../activations`); es un **señuelo
  aleatorio nunca guardado** si el correo ya es cliente (titular o miembro activo). La respuesta HTTP es
  idéntica en los dos casos; el tablero envía la invitación con ese token en los dos casos. En el caso señuelo el
  destinatario recibe un enlace que no abre nada.
- Ya **no** hay `member`, `activationToken` ni `activationExpiresAt` en esta respuesta. Para mostrar al
  miembro, el tablero lee `GET .../members` después.
- Igualdad de tiempo: la rama «ya es cliente» ejecuta la **misma secuencia de sentencias** que el alta
  (INSERT de miembro, UPDATE y INSERT de token) pero como no-ops (`WHERE false`): mismos verbos y
  número, sin escribir nada. Como una escritura real cuesta más (commit, E/S), el controlador además
  retiene **toda** respuesta 202 hasta un piso fijo de 250 ms más un jitter acotado de 0 a 50 ms
  (`subscriber-invite-timing.ts`). Se eligió el piso en vez de intentar igualar dos trabajos distintos
  (no hay tabla de invitaciones descartables sin migración, ni cola de tareas posteriores); su coste es
  una fracción de segundo en una operación rara y limitada. El piso queda muy por encima de la rama
  más lenta; los errores 404/409/422/429 no dependen del correo y no se retienen.
- **El tablero no debe depender del 409 para mostrar «correo en uso»**: ese caso ya no existe (responde
  202). El mensaje de la interfaz debe ser neutro, p. ej. «si el correo puede invitarse, le llegará la
  invitación». El 409 que queda significa únicamente `LIMIT_REACHED` (sin plaza).

Respuestas de error (todas con `{ error: { code, message, details? }, requestId }` y ninguna depende
de si el correo existe):

| HTTP | `error.code` | `details` | Cuándo |
|---|---|---|---|
| 404 | `NOT_FOUND` | | cuenta desconocida |
| 409 | `CONFLICT` | `reason: "LIMIT_REACHED"`, `active`, `maxMembers` | el plan no tiene plaza libre |
| 422 | `ACCOUNT_NOT_ENTITLED` | `reason: "ACCOUNT_NOT_ENTITLED"` | la cuenta no tiene derecho vigente (pendiente, suspendida, cancelada, vencida pasada la gracia) |
| 429 | `RATE_LIMITED` | `reason: "INVITE_RATE_LIMIT"`, `limit: 10`, `windowHours: 24` | más de 10 invitaciones por cuenta en 24 h |

El tablero debe distinguir 409 de 429 y de 422; antes trataba todo no-409 como `CORE_REFUSED`/503.

Límite de invitaciones (sin migración nueva): cuenta los miembros creados o reinstalados en las
últimas 24 h (`created_at`, durable) y, además, los intentos en memoria por proceso (incluidos los
señuelo, que no crean fila). Se evalúa **antes** de mirar el correo, de modo que esas respuestas no dependen del correo.
La clave del contador es el `subscriber_account_id::text` que devuelve el SELECT con bloqueo (forma
canónica de Postgres), no el texto de la ruta: el mismo UUID en mayúsculas o con llaves cuenta contra
el mismo cupo.
Con varias réplicas del núcleo el tope efectivo sería `10 × réplicas` para los señuelo.

Misma regla de derecho vigente para crear llaves: `POST .../api-keys` responde 422 con
`error.code = "ACCOUNT_NOT_ENTITLED"` (antes `BUSINESS_RULE_VIOLATION`; `details.reason` no cambia) y
409 al llegar al límite de llaves del plan. `maxActiveKeys` es opcional y se ignora.

### Riesgo residual aceptado (SEG-07)

El diseño **reduce** la enumeración de correos, no la elimina. La respuesta HTTP es idéntica y hay un
piso de tiempo, pero un titular autenticado puede inferir si un correo ya era cliente mirando
`GET .../members` y los asientos libres: tras una invitación real el miembro aparece en el listado y
ocupa un asiento; tras un señuelo no aparece. Cerrarlo exigiría una tabla de invitaciones pendientes
(migración) y se descartó (decisión del orquestador, 2026-12-06). El riesgo queda acotado por el tope
de 10 invitaciones por cuenta y 24 h, y por exigir derecho vigente. El mensaje de la interfaz del tablero
debe ser neutro («si el correo puede invitarse, le llegará la invitación») y **no** prometer que no se
revela si el correo ya es cliente.

## 2. Anotaciones para el tablero (no son cambios del núcleo)

- SEG-06: `activateAccount` (`lib/cuenta/servidor.ts`) debe enviar `purpose` (`ACTIVATE` o `RESET`);
  el núcleo lo acepta opcional. El texto del correo de recuperación dice «vence en unos días»
  (`avisos-puro.ts`), pero un enlace `RESET` vive 1 h y uno `ACTIVATE`, 7 días.
- DIN-06: el núcleo cuenta el mes en La Paz (`America/La_Paz`, UTC−4). `api-v1/contrato.ts` y
  `cuenta/avisos-puro.ts` del tablero lo calculaban en UTC (los PR del tablero #25 y #27 ya usan La Paz): entre las 20:00 y las 24:00 de La Paz del
  último día calculaban el mes siguiente.

## 3. Parámetros de scrypt (SEG-12)

Hashes nuevos: `N=2^15, r=8, p=3` (32 MiB por derivación; OWASP lo lista como equivalente a
`2^17/8/1`, que son 128 MiB). Medido en el PC de desarrollo, mediana de cinco: 86 ms (`2^15/8/1`),
246 ms (`2^15/8/3`), 418 ms (`2^17/8/1`). Los hashes viejos se siguen verificando (los parámetros
viajan en el hash) y se reescriben en el siguiente inicio de sesión correcto; mientras tanto la
verificación rellena trabajo hasta igualar el coste actual para no delatar qué correos tienen cuenta.

### Tope de derivaciones simultáneas y `UV_THREADPOOL_SIZE`

Cada derivación cuesta ~250 ms de un hilo y corre en el pool de libuv (4 hilos por defecto, compartido con
ficheros y DNS). `verifyPassword` deriva en **todo** intento (correo desconocido o cuenta bloqueada
incluidos: es lo que iguala el tiempo) y el relleno de hashes viejos puede encadenar varias, así que
~16 intentos por segundo bastaban para saturar el pool. Desde esta rama todas las derivaciones pasan por
un tope en proceso (`scrypt-gate.ts`):

- **3** derivaciones a la vez (`SCRYPT_MAX_CONCURRENT`); una comprobación y su relleno ocupan **una**
  plaza, tomada antes de empezar.
- **16** esperando como máximo (`SCRYPT_MAX_QUEUED`, ~1,5 s de espera). Pasado eso, la petición falla
  cerrada **de inmediato** con **503** `INFRASTRUCTURE_ERROR` y `details.reason = "SCRYPT_BUSY"` (el
  mismo error de servicio ocupado que usa el núcleo), sin derivar nada. Afecta al inicio de sesión, al
  cambio de contraseña, a la activación/recuperación y al alta de miembro. El tablero debe tratarlo como
  «reintente en un momento», no como contraseña incorrecta.
- El tope es por proceso: con varias réplicas el máximo efectivo es `3 × réplicas`.

**Recomendación (no aplicada por esta rama, no se tocó compose ni variables de entorno):** arrancar el
núcleo con `UV_THREADPOOL_SIZE=8` (valor sugerido; el máximo de libuv es 1024) para que, con 3 hilos
ocupados por scrypt, queden hilos libres para DNS y ficheros. Va en el entorno del proceso, no en
`.env`: libuv lo lee al iniciar. Decisión y despliegue del operador.

## 4. Cubo global de reclamos sin cuenta (límite configurable)

Un cliente que acaba de pagar aún no tiene cuenta: su «ya pagué» va al cubo de reclamos **sin cuenta**, que
comparte toda la cola. Antes el tope global estaba fijo en 100; con 10 prefijos /24 o /64 y pedidos del
formulario público se podía llenar y todo cliente nuevo recibía `429 NO_ACCOUNT_BUCKET_FULL` hasta que el
operador resolviera reclamos. Los clientes con cuenta no se ven afectados (su cubo es aparte).

- Variable: **`CLAIM_OPEN_WITHOUT_ACCOUNT_LIMIT`**, entero entre 10 y 10 000, **por defecto 100** (el valor
  con el que salió; sin variable nada cambia). Se valida con Zod al arrancar: un valor fuera de rango o no
  entero impide arrancar. El `429` informa el tope vigente en `details.limits.openWithoutAccount`.
- Aviso al operador: a partir del **70 %** del tope (contando el reclamo que se presenta) el núcleo escribe un
  registro `warn` estructurado `{ bucket: "claims-without-account", level: "warning", open, limit }` y, con el
  cubo lleno, `level: "full"`. No hay un punto natural en las respuestas (la cola del operador y la del
  sitio no llevan ese dato) y no se añadió campo de contrato: la señal es solo el registro.
- **Decisión del USUARIO pendiente: el valor definitivo.** Debe salir del volumen real de pedidos sin cuenta
  y de cuánto tarda el operador en verificar. Referencia: 100 alcanza si el operador verifica a diario y
  llegan menos de unos 30 pedidos sin cuenta por día; con picos de campaña, 300 a 500 sigue acotando el
  daño de un inundador (el tope por origen, 10, y por pedido, 3, no cambian). Fijarlo es poner la variable en
  el entorno del núcleo y reiniciar; esta rama **no** la fija en ningún servidor.

## 5. Propiedad de un reclamo «ya pagué» (modelo único; D)

Está escrito una sola vez en la cabecera de `src/modules/admin/payment-claim-ownership.ts`; la lectura
(`GET .../claims`) y la respuesta de conflicto (`409 CLAIM_ALREADY_OPEN`) lo siguen y nada más.

1. Un reclamo **con cuenta** es de esa cuenta, en cualquier estado: solo lo ve una consulta (o un reenvío)
   que nombra esa misma cuenta.
2. Un reclamo **sin cuenta** está anclado a un pedido (`service_inquiry_id`) y se ve por dos puertas que **no**
   filtran igual:
   a. Por el **pedido**: una consulta que nombra ese pedido (el tablero verifica antes que el pedido es del
      código) lo ve en **cualquier estado**; esta lectura no filtra por estado. Verificar nombra la cuenta, así que
      un reclamo verificado deja de ser «sin cuenta» y rige la regla 1; rechazar **no** la nombra, así que un
      reclamo rechazado sigue sin cuenta y sigue visible por esta puerta.
   b. Por una **cuenta** que lo hereda (regla 3): solo mientras está `OPEN`. Rechazado, la cuenta que heredaba ya
      no lo ve.
3. Una cuenta **hereda** la regla 2 solo si, leído de las filas de la cuenta y del pedido (nunca de lo que envía
   el llamador): (a) su `service_inquiry_id` es el del reclamo, (b) es la **única** cuenta con ese pedido, y
   (c) su correo es el del pedido (sin distinguir mayúsculas). Con dos cuentas en un mismo pedido ninguna hereda.
4. El `409` por segundo reclamo de un pedido da el detalle (`claimId`, `claimedAt`, `sameOperationNumber`) solo al
   dueño probado: la misma cuenta (regla 1) o, en un reclamo sin cuenta, un reenvío que lleva el **mismo**
   `serviceInquiryId` del reclamo abierto y, si nombra cuenta, esa cuenta hereda (regla 3). Cualquier otro caso:
   el `409` pelado, idéntico se guarde lo que se guarde. Un reenvío que nombra la cuenta pero no el pedido del
   reclamo no prueba nada.
5. El código de pedido solo no prueba nada y «no es tuyo» y «no hay» dan la misma respuesta.

**Contrato con el tablero:** no cambia ningún campo ni código de error. Cambia qué ve cada llamada: para ver el
detalle del `409` de un reclamo sin cuenta con una cuenta ya abierta, el tablero debe mandar **también**
`serviceInquiryId` (el del pedido) además de `subscriberAccountId`; sin él recibe el `409` pelado. La consulta
`GET .../claims?subscriberAccountId=` devuelve el reclamo abierto del pedido de la cuenta si hereda (regla 3).

**Decisiones y límites (honestos):**
- La unicidad de la regla 3(b) se aplica **al leer** (falla cerrado: una segunda cuenta en el mismo pedido hace
  perder la herencia a la primera, nunca la comparte), no con un índice único parcial ni una migración 0112: no
  se pudo ejecutar Postgres localmente para verificar una migración, el CI es el único oráculo y el índice
  habría exigido tratar los duplicados existentes (no hay forma segura de elegir cuenta). Si se quiere impedir
  el duplicado al crear, es una migración 0112 aparte (la 0111 puede estar aplicada ya; no hay colisión de
  número en ninguna rama remota: la última es la 0111).
- No se rellena `subscriber_account_id` de los reclamos al crear la cuenta (exigiría el privilegio `UPDATE` de esa
  columna al escritor y cambiaría el cubo de topes).
- Los `409` **no cuentan** contra el límite diario por pedido: ese límite cuenta filas y un `409` no escribe
  ninguna; contarlos exige una tabla (migración). Tampoco hace falta para el oráculo: un extraño recibe siempre
  el `409` pelado.

## 6. Invitación a un miembro que no activó (limitación conocida y solución operativa)

Con el 202 uniforme (SEG-07), volver a invitar un correo que ya es **miembro ACTIVO** devuelve 202 con un
token señuelo: **no reenvía nada** y el correo que parte del tablero lleva un enlace que no abre nada.
Si el correo original de un miembro se perdió, reinvitarlo no lo arregla. No se añadió endpoint nuevo (decisión
de alcance). Solución operativa, sin cambios de código:

1. **Recuperar la contraseña con el correo del miembro** (`POST .../password-resets`, la pantalla «olvidé mi
   contraseña» del sitio): el núcleo acepta a un miembro ACTIVO y emite un token `RESET` de 1 hora; el
   miembro fija su contraseña con él. Es el camino recomendado.
2. Alternativa: el titular **quita** al miembro (`.../members/{memberId}/remove`) y lo **vuelve a invitar**
   (cuenta contra el tope de 10 invitaciones por cuenta y 24 h).

Texto del tablero: no prometer que la reinvitación reenvía el correo. (Descrito desde el código; no verificado
en vivo.)
