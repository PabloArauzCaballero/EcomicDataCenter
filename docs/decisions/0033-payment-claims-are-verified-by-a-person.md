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
7. **Topes de respaldo en el núcleo**: 3 abiertos por cuenta, 5 reclamos por pedido en 24 h, 500 abiertos en
   total (`429 CLAIM_LIMIT_REACHED`). El límite de 5 al día por IP y por cuenta lo aplica el tablero.
8. **Mínimos privilegios.** El escritor inserta y lee, y actualiza solo las columnas de resolución; un
   disparador impide cambiar un reclamo resuelto. El precio del reclamo es el de lista del núcleo, nunca el
   que manda el navegador.

## Consecuencias

- El tablero necesita estas rutas (ver `docs/endpoints/endpoints.md`) y se despliega después del núcleo.
- El código de pedido es del sitio: el núcleo solo comprueba su forma. Si el sitio cambia el alfabeto, hay
  que cambiar `ORDER_CODE_ALPHABET` en `payment-claim-rules.ts`.
- Anular el pago de un reclamo verificado no revierte el reclamo; queda como historia.
