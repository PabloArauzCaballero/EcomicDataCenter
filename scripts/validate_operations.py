#!/usr/bin/env python3
from pathlib import Path
import sys
import yaml

ROOT = Path(__file__).resolve().parents[1]


def fail(message: str) -> None:
    print(f'FAIL: {message}')
    sys.exit(1)


compose_path = ROOT / 'docker-compose.yml'
compose = yaml.safe_load(compose_path.read_text(encoding='utf-8'))
services = compose.get('services', {})
nginx_service = services.get('nginx', {})
api_service = services.get('api', {})
backup_service = services.get('backup', {})
networks = compose.get('networks', {})

dockerfile = (ROOT / 'Dockerfile').read_text(encoding='utf-8')
nginx = (ROOT / 'infra/nginx/nginx.conf').read_text(encoding='utf-8')
# The environment rules live in more than one module (`environment.ts` declares
# the variables; `http-auth-rules.ts` holds the authentication rules). Read every
# non-test file of `src/config` so moving a rule between them is not a regression.
environment = '\n'.join(
    path.read_text(encoding='utf-8')
    for path in sorted((ROOT / 'src/config').glob('*.ts'))
)
metrics = (ROOT / 'src/common/observability/metrics.service.ts').read_text(encoding='utf-8')
backup = (ROOT / 'infra/backup/run-backup.sh').read_text(encoding='utf-8')
backup_grants = (ROOT / 'src/database/migrations/0016-grant-backup-operator.ts').read_text(encoding='utf-8')
restore = (ROOT / 'infra/backup/restore-drill.sh').read_text(encoding='utf-8')

public_port_services = [
    service_name
    for service_name, service in services.items()
    if service.get('ports')
]

checks = {
    'single public service': public_port_services == ['nginx']
    and '8080:8080' in nginx_service.get('ports', [])
    and '3000' in api_service.get('expose', []),
    'internal app network': networks.get('app', {}).get('internal') is True,
    'non-root runtime': 'USER observatory' in dockerfile,
    'read-only API': api_service.get('read_only') is True and 'ALL' in api_service.get('cap_drop', []),
    'metrics hidden at edge': 'location = /metrics' in nginx and 'return 404' in nginx,
    'backup isolated': 'operations' in backup_service.get('profiles', [])
    and 'run-backup.sh' in ' '.join(backup_service.get('entrypoint', [])),
    'backup checksum': 'sha256sum' in backup,
    'backup read grants': all(
        token in backup_grants for token in ['GRANT SELECT ON ALL TABLES', 'REVOKE CREATE ON SCHEMA']
    ),
    'restore checksum': 'sha256sum -c' in restore,
    'restore smoke': 'BEGIN READ ONLY' in restore,
    'backup env validation': all(
        token in environment
        for token in ['BACKUP_ENABLED', 'BACKUP_STRATEGY', 'BACKUP_RETENTION_DAYS']
    ),
    'operational ingestion metric': 'observatory_ingestion_records_total' in metrics,
}
# The Coolify stack is the only deployment where the platform injects UI
# variables the file never declared. The literal `false` below beats an injected
# ALLOW_INSECURE_AUTH_FOR_LOCAL, and APP_HOST=0.0.0.0 makes the schema refuse the
# opt-in even if that literal were ever removed (it honours it on loopback only).
coolify = yaml.safe_load((ROOT / 'docker-compose.coolify.yml').read_text(encoding='utf-8'))
coolify_services = coolify.get('services', {})
auth_services = ['migrate', 'seed', 'api']
checks['coolify insecure-auth literal false'] = all(
    (coolify_services.get(name, {}).get('environment') or {}).get('ALLOW_INSECURE_AUTH_FOR_LOCAL') == 'false'
    for name in auth_services
)
checks['coolify api binds 0.0.0.0'] = (
    (coolify_services.get('api', {}).get('environment') or {}).get('APP_HOST') == '0.0.0.0'
)
missing = [name for name, passed in checks.items() if not passed]
if missing:
    fail('missing operational controls: ' + ', '.join(missing))
if not (ROOT / 'test/load/query-baseline.k6.js').exists():
    fail('k6 baseline is missing')
lock_status = 'present' if (ROOT / 'yarn.lock').exists() else 'BLOCKED: yarn.lock missing'
print(f"PASS: {len(checks)} operational controls validated; release reproducibility is {lock_status}.")
