# Sistema Web de Seguimiento Técnico y Trazabilidad de Tickets

Aplicación web conectada a **Firebase** (Auth + Firestore) y **Cloudinary** para el seguimiento completo de actividades técnicas, evidencias fotográficas, RIT, firma digital desde app móvil y trazabilidad en tiempo real.

## Funcionalidades Implementadas

1. **Tiempos y Estados del Ticket**:
   - Estados: `abierto`, `asignado`, `en_proceso`, `pendiente` (con motivo obligatorio de imprevisto), `atendido` y `cerrado` (solo por Administrador/Supervisor).
   - Registro automático de **tiempo de arribo**, **inicio de atención**, **finalización de atención** y **cierre**.
2. **Trazabilidad en Tiempo Real**:
   - Historial cronológico inmutable (`tickets/{id}/timeline`) visible para el cliente en modo lectura.
3. **Evidencias en Cloudinary**:
   - Fotografías por etapa: **Inicio de trabajos**, **Desarrollo de trabajos** y **Finalización del trabajo**.
   - Carga del **RIT (Reporte de Intervención Técnica)** en PDF o imagen.
4. **Firma Digital e Interfaz para App Móvil**:
   - Pad de firma digital integrado en web.
   - Modo **App Sync** (`?mode=app-sync&ticketId=...&code=...&token=...`) con tokens de un solo uso y expiración de 24 h para que el técnico desde su app móvil suba la firma automática al ticket.
   - Incluye también `functions/index.js` con el endpoint `appSignatureWebhook` para apps nativas.
5. **Roles de Acceso (RBAC)**:
   - **Administrador / Supervisor (`admin`)**: todos los privilegios (crear tickets correlativos, asignar técnicos, cerrar tickets atendidos, gestionar usuarios e integraciones).
   - **Técnico (`tecnico`)**: actualizar tiempos, estados, motivo de pendiente, subir fotos, RIT y firma.
   - **Cliente (`cliente`)**: solo lectura de sus tickets y trazabilidad.
6. **Nomenclatura Correlativa y Retención de 2 Años**:
   - Generación atómica mediante transacción en Firestore (`SL00001`, `SL00002`, etc., prefijo configurable).
   - Campo `retentionUntil` (creación + 730 días) protegido en `firestore.rules` para impedir eliminaciones antes de 2 años.
7. **Correo Automático al Cliente**:
   - Al pasar a estado `atendido`, se encola en Firestore (`mail_queue`) y se envía mediante **EmailJS** (si está configurado en la pestaña *Integraciones*) o mediante Firebase Cloud Functions (`functions/index.js`).
8. **Ciberseguridad**:
   - Sin base SQL (Firestore NoSQL + Reglas estrictas `firestore.rules` con validación de esquema y RBAC).
   - Prevención de XSS (construcción segura del DOM sin `innerHTML` con datos de usuario + `Content-Security-Policy` en `index.html`).
   - Validación de patrones de inyección, MIME types, tamaños de archivo y URLs HTTPS de Cloudinary.

---

## Puesta en Marcha Rápida

### 1. Configurar Firebase Console
1. En **Authentication → Sign-in method**, habilita **Correo electrónico/contraseña**.
2. En **Firestore Database**, crea la base de datos y publica las reglas del archivo `firestore.rules`.
3. Crea el primer usuario **Administrador**:
   - En **Authentication → Users**, agrega un usuario (ej. `admin@tuempresa.com`) y copia su **UID**.
   - En **Firestore Database**, crea la colección `users` y un documento con ID = `<UID>` y campos:
     ```json
     {
       "name": "Administrador Principal",
       "email": "admin@tuempresa.com",
       "role": "admin",
       "active": true
     }
     ```
4. A partir de ahí, inicia sesión en la web y crea los usuarios **Técnico** y **Cliente** desde la pestaña **Usuarios**.

### 2. Configurar Cloudinary (Subida Unsigned)
1. Ingresa a tu panel de Cloudinary (`ohld3lma` configurado por defecto en `js/config.js`).
2. Ve a **Settings → Upload → Upload presets** y crea un preset **Unsigned** (ej. `tickets_unsigned`).
3. Si `ohld3lma` es tu *Upload Preset* en lugar de tu *Cloud Name*, actualízalo directamente desde la pestaña **Integraciones** en la web o en `js/config.js`.

### 3. Probar en Local (sin Node.js requerido)
Puedes levantar un servidor local con Python:
```powershell
python -m http.server 8080
```
Luego abre `http://localhost:8080` en tu navegador.

### 4. Desplegar en GitHub Pages
1. Sube este repositorio a GitHub en la rama `main`.
2. En **Settings → Pages → Source**, selecciona **GitHub Actions**.
3. El flujo `.github/workflows/deploy.yml` publicará la aplicación automáticamente.
4. Agrega tu dominio de GitHub Pages (`tuusuario.github.io`) en **Firebase Console → Authentication → Settings → Authorized domains**.
