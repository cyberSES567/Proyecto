# Seguimiento técnico (RIT) – GitHub + Firebase

## Arquitectura de seguridad
- **El navegador nunca escribe en Firestore** (`allow write: if false`). Todo cambio pasa por Cloud Functions que validan rol, estado y entradas (A01, A05, A06).
- Roles por *custom claims* (`admin`, `supervisor`, `tecnico`, `cliente`). Registro público desactivado; solo el admin crea cuentas y asigna rol (A07).
- **MFA obligatorio** para admin/supervisor (requiere Identity Platform).
- **App Check** (reCAPTCHA Enterprise) forzado en todas las funciones.
- Reglas de Storage: solo imágenes/PDF con tipo y tamaño validados, **inmutables** (sin update/delete).
- Cabeceras CSP, HSTS, X-Frame-Options, nosniff en `firebase.json` (A02).
- Tiempos de arribo/inicio/fin con **reloj del servidor**; historial append-only en `tickets/{id}/events` (A09).
- CI con `npm audit` y gitleaks (A03). Activa Dependabot y *branch protection* en GitHub.

## Estados
abierto → asignado → en_proceso ⇄ pendiente → atendido → cerrado (cierra operador/supervisor).
`atendido` exige RIT (PDF), firma (PNG) y fotos de inicio y fin. Al pasar a `atendido` se encola el correo al cliente.

## Retención de 2 años
1. Sin TTL en Firestore y sin permiso de borrado desde la app.
2. Activa PITR y backups programados de Firestore.
3. Bucket: `gcloud storage buckets update gs://TU_BUCKET --retention-period=63072000s` (2 años) y versionado.
   No uses *lock* hasta estar seguro: es irreversible.

## Puesta en marcha
1. `firebase init` (proyecto, Firestore, Storage, Functions, Hosting) y `firebase use TU_PROYECTO`.
2. Auth: desactiva registro público, activa Identity Platform + MFA.
3. Instala la extensión **Trigger Email** (colección `mail`) con tu SMTP.
4. `cd functions && npm install && cd ..`
5. `node scripts/make-admin.js tu@correo.com` (cuenta creada en consola).
6. `firebase deploy`

## Correlativo
`SL00001, SK00002…` = prefijo de 2 letras + contador global atómico (`counters/tickets`).
