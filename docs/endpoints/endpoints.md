# Endpoints del core estadístico

## Convenciones

- Base: `/api/v1`.
- Autenticación: bearer JWT RS256 validado por JWKS, `issuer` y `audience`; `AUTH_MODE=disabled` solo arranca con `NODE_ENV=development|test` y `ALLOW_INSECURE_AUTH_FOR_LOCAL=true` (el valor por defecto es `jwks`); la clave del colector alojado solo vale en las cuatro rutas de ingesta (ADR 0016, addendum). Valores exactos de `AUTH_*`: `docs/runbooks/core-auth-and-site-contract.md`; contrato de invitar miembro: `docs/runbooks/subscriber-account-contract.md`.
- Roles: `DATA_OFFICER`, `ANALYST`, `METHODOLOGY_STEWARD`.
- Errores: sobre común `{ error: { code, message, details? }, requestId }`.
- Paginación: `page` desde 1 y `pageSize` máximo 200.
- El contrato detallado y los esquemas están en `openapi.yaml`.

## Operación

| Método | Ruta | Propósito | Acceso |
|---|---|---|---|
| GET | `/health` | Liveness del proceso | Público |
| GET | `/ready` | Readiness de writer y reader | Público |
| GET | `/metrics` | Métricas Prometheus cuando están habilitadas | Público solo en red interna |

## Procedencia

| Método | Ruta | operationId | Rol |
|---|---|---|---|
| POST | `/api/v1/provenance/organizations` | `createOrganization` | METHODOLOGY_STEWARD |
| GET | `/api/v1/provenance/organizations` | `listOrganizations` | ANALYST, METHODOLOGY_STEWARD |
| POST | `/api/v1/provenance/sources` | `createSource` | METHODOLOGY_STEWARD |
| GET | `/api/v1/provenance/sources` | `listSources` | ANALYST, METHODOLOGY_STEWARD |
| POST | `/api/v1/provenance/artifacts` | `registerSourceArtifact` | DATA_OFFICER |
| GET | `/api/v1/provenance/artifacts/{id}` | `getSourceArtifact` | DATA_OFFICER, METHODOLOGY_STEWARD |

Los artefactos son inmutables. Un SHA-256 existente devuelve el registro existente en vez de duplicarlo.

## Gobierno semántico y de metadatos

Todos requieren `METHODOLOGY_STEWARD`.

| Método | Ruta | operationId |
|---|---|---|
| POST | `/api/v1/governance/domains` | `createStatisticalDomain` |
| POST | `/api/v1/governance/concepts` | `createConcept` |
| POST | `/api/v1/governance/frequencies` | `createFrequency` |
| POST | `/api/v1/governance/units` | `createUnitMeasure` |
| POST | `/api/v1/governance/geographies` | `createGeographicUnit` |
| POST | `/api/v1/governance/code-lists` | `createCodeList` |
| POST | `/api/v1/governance/classifications` | `createClassification` |
| POST | `/api/v1/governance/classification-mappings` | `createClassificationMapping` |
| POST | `/api/v1/governance/statistical-operations` | `createStatisticalOperation` |
| POST | `/api/v1/governance/methodologies` | `createMethodology` |
| POST | `/api/v1/governance/methodologies/{id}/versions` | `createMethodologyVersion` |
| POST | `/api/v1/governance/methodology-versions/{id}/transitions` | `transitionMethodologyVersion` |
| POST | `/api/v1/governance/data-structures` | `createDataStructure` |
| POST | `/api/v1/governance/datasets` | `createDataset` |
| POST | `/api/v1/governance/datasets/{id}/versions` | `createDatasetVersion` |
| POST | `/api/v1/governance/dataset-versions/{id}/transitions` | `transitionDatasetVersion` |
| POST | `/api/v1/governance/indicators` | `createIndicator` |

La publicación de un dataset exige metodología publicada, estructura activa y fecha de publicación. Publicar una versión suplanta de forma transaccional a la versión corriente previa.

## Ingestión y revisión

| Método | Ruta | operationId | Rol |
|---|---|---|---|
| POST | `/api/v1/data/observations` | `registerObservation` | DATA_OFFICER |
| POST | `/api/v1/data/observation-batches` | `importObservationBatch` | DATA_OFFICER |

### Flujo interno de registro

1. Verifica actor y organización UUID.
2. Calcula fingerprint SHA-256 del request y reclama `batchCode`.
3. Si el mismo `batchCode` ya terminó con el mismo fingerprint, reproduce la respuesta persistida.
4. Si el fingerprint cambia, devuelve `409 CONFLICT`.
5. Verifica artefacto, organización, propiedad de la fuente y pertenencia al dataset.
6. Valida definiciones, representaciones y referencias semánticas.
7. Resuelve la identidad canónica de la serie.
8. Bloquea la observación y su revisión corriente.
9. Devuelve `UNCHANGED` cuando el hash normalizado coincide.
10. Crea revisión `DRAFT`, ejecuta calidad y la rechaza ante fallo crítico.
11. Publica la nueva revisión y suplanta la anterior en la misma transacción.
12. Persiste el resultado final del lote para replay idempotente.

El lote admite hasta 500 registros. Usa un `SAVEPOINT` por registro, por lo que un error local produce resultado parcial sin invalidar los registros correctos.

## Consulta

| Método | Ruta | operationId | Rol |
|---|---|---|---|
| POST | `/api/v1/data/query` | `queryObservations` | ANALYST, METHODOLOGY_STEWARD |
| GET | `/api/v1/data/observations/{observationId}/revisions/{revisionId}/trace` | `getObservationTrace` | ANALYST, METHODOLOGY_STEWARD |

Sin `vintageDate`, la consulta devuelve la revisión publicada corriente. Con `vintageDate`, selecciona la revisión que estaba vigente al cierre de esa fecha. Los filtros de dimensión y orden son parametrizados y no aceptan SQL, columnas ni joins enviados por el cliente.

## Calidad y linaje

| Método | Ruta | operationId | Rol |
|---|---|---|---|
| POST | `/api/v1/quality/dimensions` | `createQualityDimension` | METHODOLOGY_STEWARD |
| POST | `/api/v1/quality/rules` | `createQualityRule` | METHODOLOGY_STEWARD |
| POST | `/api/v1/quality/lineage-relations` | `createLineageRelation` | METHODOLOGY_STEWARD |
| POST | `/api/v1/quality/indicator-relations` | `createIndicatorRelation` | METHODOLOGY_STEWARD |
| POST | `/api/v1/quality/series-breaks` | `createSeriesBreak` | METHODOLOGY_STEWARD |
| GET | `/api/v1/quality/issues` | `listDataIssues` | Todos los roles funcionales |
| POST | `/api/v1/quality/issues/{id}/transitions` | `transitionDataIssue` | DATA_OFFICER, METHODOLOGY_STEWARD |

## Suscripciones: pagos y cambios de cuenta (consola del operador)

Base: `/api/v1/admin/subscriptions`. Rol `SUBSCRIPTION_ADMIN`. Los precios de lista viven en `src/modules/admin/subscription-prices.ts` (`LIST_PRICES_BOB`, Bs: Analista 150 mes / 1.500 año, Profesional 500 / 5.000, Institucional 1.500 / 15.000) y la lectura de cuenta los expone como `listPriceBob`.

| Método | Ruta | operationId | Notas |
|---|---|---|---|
| POST | `/accounts/{id}/payments` | `recordSubscriberPayment` | Registra un pago de Yape; el núcleo calcula el periodo |
| GET | `/accounts/{id}/payments` | `listSubscriberPayments` | Libro de la cuenta, con los reversos (monto negativo) |
| POST | `/accounts/{id}/payments/{paymentId}/void` | `voidSubscriberPayment` | Anula el último pago vigente con un reverso enlazado |
| GET | `/accounts/{id}/events` | `listSubscriberAccountEvents` | Historial de plan, estado y pagos |
| PATCH | `/accounts/{id}` | `updateSubscriberAccount` | Plan, periodo, estado, facturación; `reason` obligatorio para cambiar el estado |

### Registrar un pago

Cuerpo (`.strict()`): `amountBob`, `reference` (número de operación de Yape), `method` (solo `YAPE`, por defecto `YAPE`; otro valor es 400), `coversUntil` opcional, `confirmAmountMismatch` (por defecto `false`) y `reason` opcional.

- El periodo lo fija el núcleo: `max(paid_until, hoy en La Paz)` + 1 mes (mensual) o 12 meses (anual). `coversUntil` lo reemplaza solo si no es pasado, no pasa de 13 meses y viene con `reason` de al menos 5 caracteres (400 si no).
- `reference` se compara normalizada (NFKC, minúsculas, solo letras y dígitos ASCII). Tras NFKC y minúsculas solo se aceptan letras ASCII, dígitos y los separadores ignorables (espacio, `-`, `.`, `/`, `_`, `#` y los de ancho cero U+200B a U+200D y U+FEFF; `ABC-123`, `abc 123` y `abc.123` son la misma clave). Cualquier otro carácter (cirílico, acentuado, símbolo, control, tabulación) es `400` con el código `REFERENCE_INVALID` (al inicio de `details.issues[].message`; `details.reason` cuando lo lanza el repositorio): se rechaza, no se descarta, porque descartarlo cambiaría la clave y dejaría repetir un número de operación o colisionar dos distintos. Además exige 6 o más letras o dígitos tras normalizar (`PAYMENT_REFERENCE_TOO_SHORT`), al menos 3 distintos (`PAYMENT_REFERENCE_LOW_ENTROPY`, no 000000) y al menos un dígito (`PAYMENT_REFERENCE_NO_DIGIT`: un número de operación de Yape es numérico, «efectivo» no es un comprobante). Son las mismas reglas del número de operación de un reclamo, y la clave (`referenceKey`) es la misma en el libro (0110) y en los reclamos (0111). La tiene un único pago no anulado en todo el sistema: `409 CONFLICT` con `details.reason = PAYMENT_REFERENCE_DUPLICATE`, `existingPaymentId` y `existingSubscriberAccountId`. Anular el pago libera la referencia.
- Todo plan tiene precio de lista, Institucional incluido: un monto distinto es `422 BUSINESS_RULE_VIOLATION` con `details.reason = PAYMENT_AMOUNT_MISMATCH` y `details.listPriceBob`, salvo `confirmAmountMismatch: true`.
- Solo una cuenta `PENDING`, `TRIAL` o `ACTIVE` pasa a `ACTIVE`; una `SUSPENDED` o `CANCELLED` conserva su estado y la respuesta trae `notice`.

### Anular un pago

`POST .../void` con `reason` (5 caracteres o más). Inserta una fila `REVERSAL` (monto opuesto, enlazada, misma cuenta), libera la referencia y recalcula `paid_until` y el estado desde el libro, todo en la misma transacción bajo el bloqueo de la cuenta.

- Solo se puede anular el último pago vigente (el que cubre el día más lejano): otro es `409` con `details.reason = PAYMENT_NOT_LATEST` y `latestPaymentId`; se anulan primero los posteriores. Así anular un pago intermedio no regala su periodo.
- `409 PAYMENT_ALREADY_VOIDED` la segunda vez; `409` con `details.reason = NOT_A_PAYMENT` si se intenta anular un reverso; `404` si el pago es de otra cuenta.
- `409 PAYMENT_PREDATES_SNAPSHOT` si el pago es anterior a la migración 0110, la cuenta quedaría sin pagos y no se sabe en qué estado estaba antes: no se adivina.

### Cambiar el estado a mano

`PATCH` exige `reason` (5 caracteres o más, `400` sin él) para cualquier cambio de estado, y el historial lo guarda. `TRIAL` y `PENDING` no son destinos; `ACTIVE` pide tiempo pagado y, desde `CANCELLED`, un pago posterior a la cancelación (`409 PAYMENT_REQUIRED`, `409 INVALID_STATUS_TRANSITION`).

### Garantías en la base (migración 0110)

El libro y el historial son solo de inserción para el escritor; las reglas del reverso (de un pago de la misma cuenta, no de otro reverso, monto opuesto, uno por pago) las hace cumplir la propia tabla, y el medio de pago solo admite `YAPE` o nulo (filas anteriores). La migración falla si falta el rol `backend_writer` en producción o pruebas, y `down()` se niega a correr con datos trazados salvo `SUBSCRIBER_LEDGER_ROLLBACK_CONFIRMED=yes`.

## Suscripciones: «Ya pagué» (reclamos de pago, migración 0111)

El cliente paga el QR de Yape con el código de pedido (`DB-XXXX-XXXX`) como glosa y monto exacto; Yape no avisa al sitio, así que el cliente lo dice con «Ya pagué». Eso es un **reclamo**, no un pago: crea una fila en `operations.subscriber_payment_claim` y **no toca** `subscriber_account`, `paid_until` ni el plan. Solo el operador, tras mirar su app de Yape, lo **verifica** (el núcleo registra el pago con la misma lógica de `POST /accounts/{id}/payments` y marca el reclamo en una sola transacción) o lo **rechaza** con motivo. Decisión y razones en `docs/decisions/0033-payment-claims-are-verified-by-a-person.md`.

Orden de despliegue: este núcleo (migración 0111) antes que el tablero que consume estas rutas. Depende del PR #155 (migración 0110: libro, `subscriber_reference_claim`, eventos).

| Rol | Método | Ruta | operationId |
|---|---|---|---|
| `SITE_SUBSCRIPTIONS` | POST | `/api/v1/site/subscriptions/claims` | `filePaymentClaim` |
| `SITE_SUBSCRIPTIONS` | GET | `/api/v1/site/subscriptions/claims?orderCode=...[&subscriberAccountId=...]` | `getPaymentClaimStatus` |
| `SUBSCRIPTION_ADMIN` | GET | `/api/v1/admin/subscriptions/claims?status=OPEN[&orderCode=][&pageSize=][&cursor=]` | `listPaymentClaims` |
| `SUBSCRIPTION_ADMIN` | GET | `/api/v1/admin/subscriptions/claims/{claimId}` | `getPaymentClaim` |
| `SUBSCRIPTION_ADMIN` | POST | `/api/v1/admin/subscriptions/claims/{claimId}/verify` | `verifyPaymentClaim` |
| `SUBSCRIPTION_ADMIN` | POST | `/api/v1/admin/subscriptions/claims/{claimId}/reject` | `rejectPaymentClaim` |

Todas las respuestas llevan el sobre habitual (`data`, `meta`). Los errores son `{ error: { code, message, details }, requestId }`; el discriminador va en `details.reason`.

### Crear un reclamo (sitio)

`POST /site/subscriptions/claims`, cuerpo `.strict()`:

| Campo | Tipo | Notas |
|---|---|---|
| `orderCode` | string, obligatorio | El código de la glosa. Se normaliza a `DB-XXXX-XXXX` en mayúsculas (se perdonan minúsculas, espacios y guiones de más o de menos; el alfabeto del sitio no: sin 0, 1, I, L ni O). El núcleo solo comprueba la forma: no deriva ni busca el pedido, el código es del sitio. |
| `planCode` | `analista` \| `profesional` \| `institucional`, obligatorio | |
| `billingPeriod` | `MONTHLY` \| `ANNUAL`, obligatorio | |
| `operationNumber` | string, obligatorio | Número de operación de Yape tal como lo escribió el cliente: letras, dígitos, espacios y `. _ / # -`, hasta 64 caracteres. Normalizado con la misma función del libro (`referenceKey`: NFKC, minúsculas, solo `[a-z0-9]`) debe tener de 6 a 32 caracteres, al menos 3 distintos (`000000` se rechaza) y al menos un dígito (un número de Yape es numérico). Una letra o dígito fuera de ASCII (cirílico, acentuado u otro homoglifo) se rechaza en vez de descartarse de la clave: son las mismas reglas de `reference` al registrar un pago. Falla con `400` (`details.issues[].path = ["operationNumber"]`). |
| `paidAt` | ISO 8601 con zona, opcional | Hora aproximada que dice el cliente: ni futura (10 min de tolerancia) ni de hace más de 45 días. |
| `amountBob` | número, opcional | Si el sitio lo manda debe ser el precio de lista del plan y periodo (`422 CLAIM_AMOUNT_MISMATCH`, `details.listPriceBob`). El núcleo guarda siempre **su** precio de lista (`LIST_PRICES_BOB`), nunca el del navegador. |
| `subscriberAccountId` | uuid, opcional/null | La cuenta, si el cliente tiene sesión. `404` si no existe. |
| `serviceInquiryId` | uuid, opcional/null | La consulta (pedido) del núcleo a la que pertenece el código, para un pedido que existe antes que su cuenta. `404` si no existe. |
| `origin` | string, **obligatorio si no hay cuenta** | Prefijo de red canónico de quien llama: IPv4 `/24` (`203.0.113.0/24`) o IPv6 `/64` (`2001:db8:0:1::/64`, grupos sin ceros a la izquierda). **Lo calcula el servidor del tablero** a partir de la dirección de cliente que ya considera confiable (el prefijo de `ip-limit.ts`) y lo manda por su rol de sitio autenticado; el núcleo nunca lo deriva ni debe recibirlo de un campo libre del navegador. Otra forma es `400` (`details.issues[].path = ["origin"]`); sin cuenta y sin origen también. Acota los reclamos sin cuenta; no se devuelve. |

**Anclaje obligatorio:** hace falta al menos uno de `subscriberAccountId` o `serviceInquiryId` (`400`, `details.issues[0].path = ["subscriberAccountId"]`). El núcleo no puede buscar el código `DB-` (es una función del sitio sobre el id del pedido), así que el reclamo se ancla a una fila que el núcleo sí tiene y que un bot no adivina (uuid). Un reclamo con un id inexistente es `404` y no toca la cola.

**No se admite comprobante (imagen):** el número de operación es la prueba y el operador la contrasta en su app. No hay subida de archivos ni nada guardado fuera de la base.

`201`: `data.claim` = `{ claimId, orderCode, status: "OPEN", planCode, billingPeriod, listPriceBob, operationNumberTail, paidAt, claimedAt, resolvedAt: null, rejectionReason: null }`. `operationNumberTail` son los últimos 4 caracteres de la clave: el sitio ya conoce el número completo porque lo acaba de enviar.

Errores:

- `400` formato (código de pedido, número de operación, fecha) con `details.issues`.
- `404` cuenta o consulta inexistentes (`details.identifier`).
- `409 CONFLICT`, `details.reason = CLAIM_ALREADY_OPEN`: el pedido ya tiene un reclamo abierto (con otro número de operación o con el mismo); `details = { claimId, claimedAt, sameOperationNumber }`. Esos detalles solo se dan a quien prueba ser dueño del reclamo abierto: la misma cuenta, o, para un reclamo sin cuenta, la misma `serviceInquiryId`. A cualquier otro (otra cuenta, otra consulta, ninguna prueba) le llega el `409` desnudo, idéntico (`details = { reason: CLAIM_ALREADY_OPEN }`, sin id, sin fecha y **sin `sameOperationNumber`**, que serviría de oráculo para saber si un número de Yape ya fue usado por otro). El sitio lo muestra como «Pago en verificación». La carrera de dos envíos simultáneos la decide un índice único parcial: uno gana (`201`), el otro recibe este `409`.
- `422 BUSINESS_RULE_VIOLATION`, `details.reason = CLAIM_AMOUNT_MISMATCH` con `amountBob`, `listPriceBob`, `planCode`, `billingPeriod`.
- `429 RATE_LIMITED`, `details.reason = CLAIM_LIMIT_REACHED`, `details.limit` y `details.limits` (ver «Límites» abajo). Son topes de respaldo del núcleo: el límite de 5 al día por IP y por cuenta lo aplica el tablero en su borde.

**Número de operación repetido:** si la clave ya la tiene un pago vigente del libro (`subscriber_reference_claim`) o otro reclamo `OPEN`/`VERIFIED`, el reclamo **se acepta** igualmente y queda marcado (`duplicate_of_payment_id` / `duplicate_of_claim_id`, fijos desde ese momento) para que el operador lo vea; no se le dice nada al cliente. Solo el mismo pedido con un reclamo abierto se rechaza (`409`). Un reclamo `REJECTED` no cuenta: el cliente puede volver a reclamar.

### Límites (diseño único, en cubos separados)

| Cubo | Tope | `details.limit` |
|---|---|---|
| Todo reclamo: mismos pedido | 5 reclamos del mismo código en 24 h, rechazados incluidos | `ORDER_DAILY_LIMIT` |
| Reclamo **con cuenta** | 3 abiertos por cuenta. **Sin tope global**: nada de lo que hagan otros lo bloquea | `ACCOUNT_OPEN_LIMIT` |
| Reclamo **sin cuenta** (solo consulta) | 3 abiertos por consulta | `INQUIRY_OPEN_LIMIT` |
| | 10 abiertos por `origin` | `ORIGIN_OPEN_LIMIT` |
| | 100 abiertos en total por defecto (`CLAIM_OPEN_WITHOUT_ACCOUNT_LIMIT`, 10 a 10 000): tope propio de este cubo; el `429` lo informa en `details.limits.openWithoutAccount` | `NO_ACCOUNT_BUCKET_FULL` |

Un reclamo anónimo no existe (hace falta cuenta o consulta del núcleo), así que llenar el cubo sin cuenta exige ids reales y nunca impide que un cliente con cuenta reclame. Un reclamo sin cuenta **debe** traer `origin` (si no, caería en ningún cubo, porque `NULL` no es igual a nada y el tope no se aplicaría): lo exigen el esquema (`400`) y un `CHECK` de la tabla (`ck_subscriber_payment_claim_bucket`). **Ráfagas:** antes de contar, cada filing toma un `pg_advisory_xact_lock` por cada cubo que cuenta (pedido, cuenta, o consulta + origen + cubo sin cuenta), en orden alfabético de la clave para no interbloquearse, así que 20 reclamos simultáneos de una cuenta dejan exactamente 3 abiertos y el resto recibe el `429`. Límites conocidos: el `origin` lo declara el servidor del sitio (si ese servidor se compromete, solo quedan los topes por consulta y total del cubo); los topes cuentan filas, no personas; el núcleo no verifica que el código `DB-` corresponda a la consulta (solo la forma).

**Avisos al operador (contrato para el tablero):** el correo lo envía el tablero y no debe poder inundarse. Debe (1) mandar como máximo **un aviso individual por pedido** y un tope diario de avisos individuales por `origin` y en total (sugerido: 20 al día); (2) pasado el tope, mandar **un resumen agrupado** con el conteo de `newSince`: `GET /admin/subscriptions/claims?since=<instante del último aviso>` devuelve `data.newSince` (reclamos de cualquier estado creados después de `since`) y `data.counts.OPEN`; (3) guardar del lado del tablero el instante del último aviso. El núcleo expone el conteo; no envía correos.

### Estado del reclamo (sitio)

`GET /site/subscriptions/claims?orderCode=DB-...&subscriberAccountId=<uuid>` **o** `...&serviceInquiryId=<uuid>`. **El código de pedido solo no prueba nada, y la propiedad la decide el núcleo, no se confía en que el tablero la compruebe:** un reclamo de una cuenta solo se devuelve a una consulta que nombra esa misma cuenta (`subscriberAccountId`); un reclamo sin cuenta solo a una consulta que nombra la consulta (`serviceInquiryId`) a la que está anclado, y que el tablero verifica en su servidor (`orderCode(id) === código`) antes de preguntar. Si se mandan las dos, manda la cuenta. Una cuenta también hereda un reclamo **abierto** presentado antes de que existiera, solo si es la **única** cuenta del pedido al que el reclamo está anclado (`subscriber_account.service_inquiry_id`) y su correo es el del pedido; datos de las filas, nunca de la consulta. El reclamo no se modifica (sigue sin cuenta hasta que el operador lo verifica). En el `409 CLAIM_ALREADY_OPEN`, el detalle del reclamo (`claimId`, `claimedAt`, `sameOperationNumber`) lo recibe solo el dueño probado: la misma cuenta, o, en un reclamo sin cuenta, un reenvío con el **mismo** `serviceInquiryId` (y, si nombra cuenta, una que hereda); cualquier otro recibe el `409` desnudo. Modelo completo en `docs/runbooks/subscriber-account-contract.md` sección 5. Sin ninguna de las dos, o con una que no es la dueña, o si el pedido no existe: la **misma** respuesta `200` con `data.claim = null` (el núcleo ni consulta la base sin prueba). Cambio de contrato respecto a la versión anterior: campo nuevo `serviceInquiryId` en la consulta, y `orderCode` solo ya no devuelve nada. `200` con `data.claim` = el **último** reclamo del pedido (cualquier estado) con la forma de arriba, o `data.claim = null` si nadie reclamó (no es un error). `status`: `OPEN` («Pago en verificación»), `VERIFIED` o `REJECTED` (`rejectionReason` con el motivo, `resolvedAt`). Nunca devuelve el correo ni datos de otros: el sitio debe autenticar al cliente antes de preguntar.

### Cola del operador

`GET /admin/subscriptions/claims`: `status` (`OPEN` por defecto; con `orderCode` y sin `status` salen todos los estados de ese pedido), `orderCode`, `pageSize` (1 a 100, 50), `cursor`, `since` (ISO con zona: añade `newSince`). La cola `OPEN` va **más antigua primero**; las resueltas, más recientes primero. `data = { items, total, counts: { OPEN, VERIFIED, REJECTED }, newSince, nextCursor }` (`newSince` es null sin `since`): `total` cuenta lo que cumple el filtro y `counts` es global por estado (el contador de «Pagos por verificar» es `counts.OPEN`).

Cada `item` (igual en `GET /claims/{claimId}` como `data.claim`):

```
claimId, orderCode, status, planCode, billingPeriod, listPriceBob,
operationNumber, operationKey, paidAt, claimedAt, resolvedAt, resolvedBy,
rejectionReason, operatorNote, subscriberAccountId, serviceInquiryId, subscriberPaymentId,
duplicate: { isDuplicate, ofPaymentId, ofClaimId, heldByPaymentId, sameOperationClaims },
account: null | { email, fullName, planCode, billingPeriod, status, paidUntil,
                  listPriceBob, planMatchesClaim }
```

`duplicate.isDuplicate` es verdadero si al crearse ya había un pago o reclamo con esa clave (`ofPaymentId`, `ofClaimId`) o si hoy la tiene un pago vigente (`heldByPaymentId`, sin contar el que verificó este reclamo) u otro reclamo abierto/verificado (`sameOperationClaims`). `account` es null cuando el reclamo aún no nombra cuenta; el correo del cliente para esos casos lo conoce el sitio por el pedido.

### Verificar

`POST /admin/subscriptions/claims/{claimId}/verify` → **201**. Cuerpo `.strict()`, todo opcional: `reference` (por defecto el número de operación del reclamo; el operador puede corregirlo con el que ve en su app), `amountBob` (por defecto el precio de lista del reclamo), `method` (`YAPE`), `coversUntil` + `reason` (override, mismas reglas que en el pago), `confirmAmountMismatch`, `reason` (sin override y sin `reason` el núcleo escribe «Pago reclamado por el cliente (reclamo <id>)», que queda en el libro y en el historial de la cuenta), `note` (queda en el reclamo) y `subscriberAccountId` (solo para un reclamo sin cuenta).

En **una transacción** y con el reclamo bloqueado: valida la cuenta, registra el pago llamando a `SubscriberPaymentRepository.recordPayment` (la misma lógica de #155: periodo calculado por el núcleo, `paid_until`, evento `PAYMENT_RECORDED`, referencia reclamada en `subscriber_reference_claim`) y marca el reclamo `VERIFIED` con `subscriberPaymentId`, `resolvedAt` y `resolvedBy` (el sujeto del token). Respuesta: `data = { claim, payment, account, notice }` con la forma de `POST /accounts/{id}/payments` más `claim`; `data.account.email`, `planCode`, `billingPeriod` y `paidUntil` alcanzan para el correo «pago recibido». Si algo falla **no queda nada**: el reclamo sigue `OPEN` y el libro intacto. Todos los errores del pago se propagan tal cual: `409 PAYMENT_REFERENCE_DUPLICATE` (`existingPaymentId`, `existingSubscriberAccountId`), `422 PAYMENT_AMOUNT_MISMATCH` (`listPriceBob`), `400` por `coversUntil`/`reason`/`reference`. Además:

- `404` reclamo o cuenta inexistentes.
- `409 CLAIM_NOT_OPEN` (`status`, `resolvedAt`, `subscriberPaymentId`): ya estaba resuelto; dos verificaciones simultáneas se serializan y la segunda recibe esto.
- `409 CLAIM_PLAN_MISMATCH` (`claimPlanCode`, `claimBillingPeriod`, `accountPlanCode`, `accountBillingPeriod`): la cuenta tiene otro plan o periodo que el pedido; el operador cambia primero la cuenta con `PATCH /accounts/{id}`.
- `422 CLAIM_ACCOUNT_REQUIRED` (`orderCode`): el reclamo no nombra cuenta y no se mandó `subscriberAccountId`; el operador abre la cuenta y verifica de nuevo nombrándola. `409 CLAIM_ACCOUNT_MISMATCH` si el reclamo ya tiene otra cuenta.
- Una cuenta `SUSPENDED` o `CANCELLED` no se reactiva (como en el pago): `notice.code = ACCOUNT_NOT_REACTIVATED`.

Anular después el pago con `POST /accounts/{id}/payments/{paymentId}/void` no cambia el reclamo: queda `VERIFIED`, con su `subscriberPaymentId`, como historia.

### Rechazar

`POST /admin/subscriptions/claims/{claimId}/reject` → **200**, cuerpo `{ "reason": "..." }` (obligatorio, 5 a 300 caracteres). Marca `REJECTED` con `rejectionReason`, `resolvedAt`, `resolvedBy`; no toca pagos ni cuenta. `data.claim` trae `account.email` (si hay cuenta) y `rejectionReason` para el correo al cliente. `404` si no existe; `409 CLAIM_NOT_OPEN` si ya estaba resuelto.

### Garantías en la base (migración 0111)

- `origin_key` solo acota el cubo sin cuenta; un reclamo tiene cuenta u origen (`CHECK`); no es identidad ni se devuelve.
- Un solo reclamo `OPEN` por código de pedido: índice único parcial (`uq_subscriber_payment_claim_open_order`).
- Un reclamo nace `OPEN`; uno resuelto no vuelve a cambiar (disparador, `constraint = ck_subscriber_payment_claim_final`); el estado y las columnas de resolución se atan con un `CHECK`; `VERIFIED` exige un pago `PAYMENT` de la misma cuenta del reclamo; un pago verifica a lo sumo un reclamo.
- **Lectura del tablero con `backend_reader`:** el tablero necesita saber a qué consulta pertenece una cuenta antes de reclamar o leer, así que la 0111 concede exactamente `GRANT SELECT (subscriber_account_id, service_inquiry_id) ON operations.subscriber_account TO backend_reader;` y nada más (ni correo, ni nombre, ni `password_hash`, ni datos de facturación; `SELECT *` da `permission denied`). El `down()` lo revoca. Si el tablero conecta con otro rol, hay que dar ese mismo `GRANT` a ese rol, y solo ese. El lector no recibe nada sobre `subscriber_payment_claim`.
- El escritor tiene `SELECT` e `INSERT`, y `UPDATE` solo de `status`, `rejection_reason`, `resolved_at`, `resolved_by`, `subscriber_payment_id`, `subscriber_account_id` y `operator_note`; no puede cambiar lo que dijo el cliente (código, plan, precio, número, fecha) ni `DELETE`.
- La migración falla si falta `backend_writer` en producción o pruebas; `down()` se niega a correr con reclamos guardados salvo `SUBSCRIBER_CLAIMS_ROLLBACK_CONFIRMED=yes`, y sin filas no pide nada.

## Transacciones, idempotencia y límites

- Artefactos: idempotencia por SHA-256.
- Registro individual: `batchCode` + fingerprint del payload; reintento idéntico reproduce la respuesta y un payload distinto devuelve conflicto.
- Lotes: la misma regla se aplica al lote completo; el resultado parcial se conserva en `result_json`.
- Revisiones: un payload estadístico normalizado idéntico no crea otra revisión.
- Versiones y publicación: transacciones con bloqueo de fila.
- Ingestión: aislamiento serializable con reintentos limitados solo para conflictos transitorios.
- No existe una clave genérica de idempotencia HTTP porque los tres comandos reintentables ya tienen identidad de dominio explícita.
