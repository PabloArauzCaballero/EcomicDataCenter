# ADR 0033 — Un «ya pagué» es un reclamo que una persona verifica

- **Estado**: aceptada
- **Fecha**: 2026-12-06
- **Relacionada con**: migración 0110 (libro de pagos, PR #155), migración 0111

## Contexto

El único medio de pago es el QR de Yape. Yape no avisa al sitio cuando alguien paga: el cliente paga con
el código de pedido (`DB-XXXX-XXXX`) como glosa y monto exacto, y tiene que decirlo. Si «Ya pagué»
activara el plan, bastaría tocar el botón para tener el servicio sin pagar.

## Decisión

1. **Un reclamo no es un pago.** «Ya pagué» crea una fila en `operations.subscriber_payment_claim` y nada
   más: no escribe en `subscriber_payment`, no toca `subscriber_account` ni `paid_until`. Solo el operador,
   tras mirar su app de Yape, lo verifica o lo rechaza.
2. **Tabla aparte, no el libro.** Guardar el número de operación en `subscriber_payment.reference` chocaría
   con la unicidad de #155 (una referencia, un pago vigente) y mezclaría lo que alguien dice con lo que se
   recibió. El reclamo guarda el número y su clave normalizada con la **misma función** que el libro
   (`referenceKey`), así que se comparan.
3. **Verificar = el pago de #155, en la misma transacción.** `verify` llama a
   `SubscriberPaymentRepository.recordPayment` dentro de su propia transacción (parámetro
   `inTransaction`), de modo que el periodo, los 409/422 y el historial son los de siempre y no una copia.
   Si el pago falla, el reclamo sigue `OPEN`.
4. **Sin comprobante.** No se admite imagen: no hay archivos que guardar ni validar, y el número de operación
   es lo que el operador contrasta en su app. Decirlo evita que el sitio ofrezca subirlo.
5. **Un abierto por pedido, repetidos señalados y no ocultos.** Índice único parcial sobre `order_code`
   `WHERE status = 'OPEN'`: un segundo reclamo del mismo pedido es `409 CLAIM_ALREADY_OPEN` y la carrera la
   decide la base. Un número de operación que ya tiene un pago vigente u otro reclamo abierto/verificado
   **no** se rechaza: se acepta marcado (`duplicate_of_*`) para que el operador lo vea; rechazarlo le diría
   a quien reclama en falso qué números ya están usados. Los rechazados no cuentan, y se puede volver a
   reclamar.
6. **Cuenta nullable.** El pedido puede existir antes que la cuenta, así que `subscriber_account_id` es
   opcional; para verificar tiene que haber cuenta (el reclamo o el operador, con `subscriberAccountId`) y
   su plan y periodo deben ser los del reclamo (`CLAIM_PLAN_MISMATCH`): el núcleo no cambia el plan de la
   cuenta al verificar.
7. **Topes en cubos separados y reclamos anclados.** El núcleo no puede buscar el código `DB-` (lo deriva
   el sitio), así que todo reclamo debe nombrar una cuenta o una consulta que el núcleo tiene (id uuid, `404`
   si no existe): no hay reclamos anónimos. Un reclamo con cuenta solo está limitado por su cuenta (3
   abiertos) y su pedido (5 en 24 h); **no hay tope global** que otros puedan llenar. Los reclamos sin cuenta
   van en su propio cubo: 3 abiertos por consulta, 10 por `origin` (prefijo de red que pasa el sitio) y 100
   en total. Llenar ese cubo nunca bloquea a un cliente con cuenta. El `origin` es el prefijo canónico (IPv4
   /24, IPv6 /64) que calcula el **servidor** del tablero desde la dirección que ya trata como confiable, y
   es obligatorio sin cuenta (esquema y `CHECK`): un `NULL` no es igual a nada y evadiría el tope. Los
   filings que comparten un cubo se serializan con `pg_advisory_xact_lock` por cubo, tomados en orden de
   clave, antes de contar (sin eso una ráfaga lee el mismo conteo y lo excede). El límite de 5 al día por IP y por cuenta
   lo aplica el tablero; estos son respaldo (`429 CLAIM_LIMIT_REACHED`, `details.limit`).
   El correo al operador no debe poder inundarse: el núcleo expone `newSince` y `counts.OPEN` para que el
   tablero mande un resumen agrupado pasado su tope diario de avisos individuales. Límites conocidos: el
   `origin` lo declara el sitio; los topes cuentan filas, no personas.
8. **Lo que el sitio lee es suyo, y lo prueba.** El núcleo no confía en que el tablero aplique siempre la
   compuerta: el estado de un reclamo solo se devuelve a quien nombra la cuenta dueña o, sin cuenta, la
   consulta a la que está anclado (el tablero la verifica con `orderCode(id) === código`); el código de
   pedido solo no prueba nada. «No existe», «no es tuyo» y «no probaste nada» dan el mismo `null`. El `409`
   de «ya hay un reclamo abierto» da id, fecha y `sameOperationNumber` solo al dueño probado; a los demás,
   un `409` desnudo idéntico, porque ese booleano sería un oráculo de números de operación ya usados.
9. **El lector ve dos columnas de la cuenta.** El tablero, con `backend_reader`, comprueba a qué consulta
   pertenece una cuenta antes de aceptar un reclamo: la 0111 concede
   `GRANT SELECT (subscriber_account_id, service_inquiry_id) ON operations.subscriber_account TO backend_reader`
   y nada más; `down()` lo revoca. Si el tablero usa otro rol, ese es el `GRANT` exacto que necesita.
10. **Mínimos privilegios.** El escritor inserta y lee, y actualiza solo las columnas de resolución; un
   disparador impide cambiar un reclamo resuelto. El precio del reclamo es el de lista del núcleo, nunca el
   que manda el navegador.

## Consecuencias

- El tablero necesita estas rutas (ver `docs/endpoints/endpoints.md`) y se despliega después del núcleo.
- El código de pedido es del sitio: el núcleo solo comprueba su forma. Si el sitio cambia el alfabeto, hay
  que cambiar `ORDER_CODE_ALPHABET` en `payment-claim-rules.ts`.
- Anular el pago de un reclamo verificado no revierte el reclamo; queda como historia.
