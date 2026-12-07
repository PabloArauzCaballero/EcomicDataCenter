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
`ECONOMIC_COLLECTOR_KEY` del repositorio; sin ella el colector recibe 401. Bajo `jwks` la clave no
sirve en ninguna otra ruta (ni `GET agent-runs/{id}` ni `POST daily-analysis`). El esquema rechaza
como clave cualquier valor que contenga `change-me` o `changeme` (sin distinguir mayúsculas) y los
valores triviales con menos de 8 caracteres distintos: un `.env` antiguo o una variable de la UI que
conserve el marcador de posición viejo (`change-me-with-openssl-rand-base64-48`, 37 caracteres) ya no
arranca. Genérala con `openssl rand -base64 48`. Detalle y alternativas descartadas: ADR 0016,
addendum.

## 5. Contrato de cuentas (invitar miembro, `purpose`, mes de La Paz, scrypt)

Está en `subscriber-account-contract.md` y se despliega por separado, sin cambiar `AUTH_MODE`.

## 6. Variables obligatorias del servidor HTTP y síntoma exacto si faltan

Con `AUTH_MODE=jwks` (el valor por defecto) el proceso HTTP exige las tres a la vez; una variable
en blanco cuenta como ausente:

| Variable | Valor |
|---|---|
| `AUTH_JWKS_URI` | `<origen del tablero>/api/admin/jwks` (`https://` en producción, salvo loopback) |
| `AUTH_ISSUER` | `observatorio-dashboard` |
| `AUTH_AUDIENCE` | `observatorio-economico-core` |

Síntoma si falta alguna: **el proceso sale con código 1 sin escribir ningún log estructurado**. La
validación corre al importar `telemetry.bootstrap.ts` (el primer import de `main.ts`), antes de que
exista el logger de Pino, así que lo único que queda es un `ZodError` crudo en stderr
(`AUTH_JWKS_URI is required`, etc.). En Coolify se ve como contenedor que reinicia o `unhealthy` y
con un registro casi vacío: revisa el stderr del contenedor `api`, no el log de la aplicación.
`migrate`, las siembras y `refresh-*` no lo sufren (§3). También aborta el arranque:
`ALLOW_INSECURE_AUTH_FOR_LOCAL` con cualquier valor distinto de `true`/`false` (incluida la cadena
vacía), `AUTH_MODE=disabled` en producción o sin el permiso local, y un `AGENT_INGESTION_KEY` corto,
repetitivo o que contenga `change-me`.

## 7. Condiciones para levantar el HOLD

Del código (hechas en este PR): quality:security y quality:operations pasan (la regla de producción
ahora vive en `http-auth-rules.ts` y el gate lee todo `src/config`); el CI solo conserva los rojos
heredados; el stack Docker local declara `AUTH_MODE=jwks` y el CI captura el log del `api`; el
esquema rechaza `change-me`; `docker-compose.coolify.yml` conserva `ALLOW_INSECURE_AUTH_FOR_LOCAL:
'false'` en sus tres servicios y `APP_HOST: 0.0.0.0` (lo comprueba `quality:operations`).

Del usuario, en orden (no las puede dar por hechas un plan):

- [ ] 3. Par RSA y `ADMIN_JWT_PRIVATE_KEY` (la misma en el sitio y en el portal) en el tablero de dev
  y de test; verificar que `<tablero>/api/admin/jwks` responde 200; `CORE_API_URL` apunta al núcleo;
  si `ADMIN_JWT_ISSUER`/`ADMIN_JWT_AUDIENCE` están definidos, valen `observatorio-dashboard` /
  `observatorio-economico-core`.
- [ ] 4. En el núcleo de CADA Coolify (pablo-h310 y Contabo): `AUTH_ISSUER`, `AUTH_AUDIENCE`,
  `AUTH_JWKS_URI=<tablero>/api/admin/jwks` (https y alcanzable desde el contenedor del núcleo); borrar
  cualquier `AUTH_MODE=disabled` explícito.
- [ ] 5. Solo en pablo-h310: `AGENT_INGESTION_KEY` igual a `ECONOMIC_COLLECTOR_KEY` (32+ caracteres,
  no un marcador de posición). Contabo no recibe colector.
- [ ] 6. Tras desplegar: `docker inspect` muestra `ALLOW_INSECURE_AUTH_FOR_LOCAL='false'` y el
  contenedor `healthy`; `/ready` responde 200; un POST firmado con un token del tablero a una ruta de
  cuentas no da 401; disparar el colector (`workflow_dispatch`): las cuatro llamadas dan 200; una ruta
  fuera de las cuatro con la clave del colector da 401/403.
- [ ] 7. Decidir si el PR #160 se fusiona primero. Nota: un push a `dev` despliega solo en
  pablo-h310 y un push a `test` solo en Contabo.
