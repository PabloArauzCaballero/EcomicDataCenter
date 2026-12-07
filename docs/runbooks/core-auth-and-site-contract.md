# Autenticación del núcleo frente al tablero

Fecha: 2026-12-06. Cubre la auditoría B1 y CON-07. El PR que lo introduce
sigue en espera (HOLD) hasta que se fijen las variables `AUTH_*` en Coolify.

## 1. Valores exactos de `AUTH_*` (CON-07)

El tablero (`observatorio-dashboard`) firma RS256 con `ADMIN_JWT_PRIVATE_KEY` y publica su clave
pública en `GET /api/admin/jwks` (responde 503 si no hay clave). El núcleo solo confía si estos tres
valores coinciden **al carácter** con lo que el tablero firma:

| Variable del núcleo | Valor | Corresponde en el tablero |
|---|---|---|
| `AUTH_MODE` | `jwks` (es el valor por defecto) | |
| `AUTH_ISSUER` | `observatorio-dashboard` | `ADMIN_JWT_ISSUER` (por defecto ese mismo valor) |
| `AUTH_AUDIENCE` | `observatorio-economico-core` | `ADMIN_JWT_AUDIENCE` (por defecto ese mismo valor) |
| `AUTH_JWKS_URI` | `<origen del tablero>/api/admin/jwks` | debe ser alcanzable **desde el contenedor del núcleo** |

Reglas del esquema (`src/config/environment.ts`):

- `AUTH_JWKS_URI` con `http://` se rechaza si `NODE_ENV=production` y el host no es loopback. Fuera
  de producción (el despliegue de desarrollo de Coolify corre con `NODE_ENV=development`) se acepta
  `http://` hacia una red interna; aun así conviene `https://`.
- El token debe traer `kid`, `exp` y `sub`; se acepta una tolerancia de reloj de 5 s.
- Los valores de ejemplo de `.env.example` y `scripts/create-local-env.cjs` ya son estos (antes
  traían `observatorio-economico-api` / `identity.example.test`, que dan 401).

Misma `ADMIN_JWT_PRIVATE_KEY` en el sitio y en el portal: una sola clave firma todos los roles.

## 2. Cuándo vale `ALLOW_INSECURE_AUTH_FOR_LOCAL=true`

Solo para `AUTH_MODE=disabled` (todos los roles). El esquema la acepta únicamente si se cumplen
**todas**: `NODE_ENV` es `development` o `test` (nunca `production`, ni siquiera con `CI=true`); no
hay variables de plataforma (`COOLIFY_*`, `SERVICE_FQDN_*`, `SERVICE_URL_*`, `RENDER`,
`FLY_APP_NAME`, `K_SERVICE`, `DYNO`, `KUBERNETES_SERVICE_HOST`, `RAILWAY_ENVIRONMENT`, `VERCEL`); y
`APP_HOST` es loopback (`127.0.0.1`, `localhost`, `::1`). El stack Docker local escucha en
`0.0.0.0` dentro de su contenedor y lo declara con `ALLOW_INSECURE_AUTH_NON_LOOPBACK=true` (lo escribe
`yarn local:env`; nada de despliegue lo declara, y no anula la detección de plataforma).
`docker-compose.coolify.yml` fija además `ALLOW_INSECURE_AUTH_FOR_LOCAL: 'false'` como literal en sus
tres servicios.

## 3. Comandos por lotes

`migrate`, las siembras, `refresh-*` y los scripts de `scripts/` usan `getBatchEnvironment()`: mismas
variables y mismas reglas de seguridad, **sin** exigir `AUTH_JWKS_URI/ISSUER/AUDIENCE` ni
`AGENT_INGESTION_KEY`. Solo el servidor HTTP (`getEnvironment()`) las exige. Así un `migrate` fallido
por una variable de identidad ya no tumba el despliegue de la API.

## 4. Colector diario con `AUTH_MODE=jwks`

El colector envía `Authorization: Bearer <ECONOMIC_COLLECTOR_KEY>`. Con `jwks` esa clave no es un JWT.
Si el núcleo tiene `AGENT_INGESTION_KEY` (32+ caracteres; opcional), la acepta **solo** en las cuatro
rutas de ingesta marcadas con `@AcceptsCollectorKey()`:

- `POST /api/v1/provenance/artifacts`
- `POST /api/v1/intelligence/agent-runs`
- `POST /api/v1/intelligence/agent-runs/:id/submissions`
- `POST /api/v1/intelligence/agent-runs/:id/completion`

y concede la identidad mínima `hosted-collector` con el rol `INGESTION_AGENT`. En cuentas, pagos,
revisión y gobierno no existe esa marca (lo comprueba `collector-key-routes.spec.ts`). Para el
despliegue: poner `AGENT_INGESTION_KEY` en Coolify con el mismo valor que el secreto
`ECONOMIC_COLLECTOR_KEY` del repositorio; sin ella el colector recibe 401. Detalle y alternativas
descartadas: ADR 0016, addendum.

## 5. Contrato de cuentas (invitar miembro, `purpose`, mes de La Paz, scrypt)

Está en `subscriber-account-contract.md` y se despliega por separado, sin cambiar `AUTH_MODE`.
