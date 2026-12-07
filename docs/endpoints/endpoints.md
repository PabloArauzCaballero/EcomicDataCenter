# Endpoints del core estadístico

## Convenciones

- Base: `/api/v1`.
- Autenticación: bearer JWT RS256 validado por JWKS, `issuer` y `audience`; `AUTH_MODE=disabled` solo es admisible en desarrollo y pruebas.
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

## Transacciones, idempotencia y límites

- Artefactos: idempotencia por SHA-256.
- Registro individual: `batchCode` + fingerprint del payload; reintento idéntico reproduce la respuesta y un payload distinto devuelve conflicto.
- Lotes: la misma regla se aplica al lote completo; el resultado parcial se conserva en `result_json`.
- Revisiones: un payload estadístico normalizado idéntico no crea otra revisión.
- Versiones y publicación: transacciones con bloqueo de fila.
- Ingestión: aislamiento serializable con reintentos limitados solo para conflictos transitorios.
- No existe una clave genérica de idempotencia HTTP porque los tres comandos reintentables ya tienen identidad de dominio explícita.
