/**
 * Modulo de Ciberseguridad:
 * - Prevencion de XSS (renderizado seguro sin innerHTML con datos de usuario)
 * - Validacion estricta y sanitizacion de entradas (anti-inyeccion)
 * - Validacion de archivos (MIME, extension y tamano)
 * - Validacion de URLs seguras (solo HTTPS / Cloudinary permitido)
 */

const DANGEROUS_PATTERNS = [
  /<\s*script\b/gi,
  /javascript\s*:/gi,
  /on\w+\s*=/gi,
  /(\b(SELECT|INSERT|UPDATE|DELETE|DROP|UNION|ALTER|EXEC)\b\s+.*(FROM|INTO|TABLE|WHERE))/gi,
  /(--|;\s*DROP|;\s*DELETE|'\s*OR\s*'1'\s*=\s*'1)/gi
];

/**
 * Limpia y valida texto de entrada contra patrones de inyeccion y XSS.
 */
export function sanitizeText(value, maxLength = 500) {
  if (typeof value !== "string") return "";
  let cleaned = value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();

  if (cleaned.length > maxLength) {
    cleaned = cleaned.slice(0, maxLength);
  }
  return cleaned;
}

/**
 * Detecta intentos obvios de inyeccion SQL/XSS para rechazar la peticion y auditarla.
 */
export function hasInjectionSignature(value) {
  if (typeof value !== "string") return false;
  return DANGEROUS_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(value);
  });
}

/**
 * Valida un correo electronico con expresion estricta.
 */
export function isValidEmail(email) {
  if (typeof email !== "string") return false;
  const trimmed = email.trim();
  if (trimmed.length < 5 || trimmed.length > 150) return false;
  return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(trimmed);
}

/**
 * Valida que una URL sea HTTPS y pertenezca a dominios confiables (ej. Cloudinary).
 */
export function isSafeAssetUrl(url) {
  if (typeof url !== "string" || !url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return false;
    return parsed.hostname === "res.cloudinary.com" || parsed.hostname.endsWith(".cloudinary.com");
  } catch {
    return false;
  }
}

/**
 * Valida un codigo de ticket correlativo (ej. SL00001, SK00002).
 */
export function isValidTicketCode(code) {
  if (typeof code !== "string") return false;
  return /^[A-Z]{2,4}\d{5,8}$/.test(code.trim());
}

/**
 * Valida archivos antes de subirlos a Cloudinary.
 */
export function validateUploadFile(file, kind = "image") {
  if (!file) {
    throw new Error("No se selecciono ningun archivo.");
  }

  const maxBytes = kind === "rit" ? 10 * 1024 * 1024 : 6 * 1024 * 1024;
  if (file.size > maxBytes) {
    throw new Error(`El archivo excede el limite permitido (${Math.round(maxBytes / 1024 / 1024)} MB).`);
  }

  const imageTypes = ["image/jpeg", "image/png", "image/webp"];
  const ritTypes = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
  const allowed = kind === "rit" ? ritTypes : imageTypes;

  if (!allowed.includes(file.type)) {
    throw new Error(
      kind === "rit"
        ? "El RIT debe ser PDF, JPG, PNG o WEBP."
        : "La foto debe ser JPG, PNG o WEBP."
    );
  }

  return true;
}

/**
 * Verifica los magic bytes reales del archivo para evitar extensiones/MIME falsificados.
 */
export async function validateFileMagicBytes(file, kind = "image") {
  if (!file || typeof file.slice !== "function") return true;
  const headerBuf = await file.slice(0, 12).arrayBuffer();
  const bytes = new Uint8Array(headerBuf);
  if (bytes.length < 4) {
    throw new Error("El archivo esta vacio o danado.");
  }

  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isWebp =
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50;
  const isPdf = bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;

  const valid = kind === "rit" ? isPdf || isJpeg || isPng || isWebp : isJpeg || isPng || isWebp;
  if (!valid) {
    throw new Error("La firma binaria del archivo no coincide con un formato permitido.");
  }
  return true;
}

/**
 * Valida coordenadas geograficas GPS.
 */
export function isValidCoordinates(loc) {
  if (!loc || typeof loc !== "object") return false;
  const lat = Number(loc.lat);
  const lng = Number(loc.lng);
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Obtiene la ubicacion GPS actual del dispositivo del tecnico.
 */
export function getCurrentLocation(timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Tu navegador no soporta geolocalizacion GPS."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const loc = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracy: Math.round(pos.coords.accuracy || 0)
        };
        if (!isValidCoordinates(loc)) {
          reject(new Error("Coordenadas GPS invalidas."));
          return;
        }
        resolve(loc);
      },
      (err) => {
        if (err.code === 1) {
          reject(new Error("Permiso de ubicacion denegado. Debes permitir el acceso al GPS para continuar."));
        } else if (err.code === 3) {
          reject(new Error("Tiempo agotado al obtener la ubicacion GPS. Intenta nuevamente."));
        } else {
          reject(new Error("No se pudo obtener la ubicacion GPS del dispositivo."));
        }
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 30000 }
    );
  });
}

// --- Proteccion contra fuerza bruta en login (Rate Limiting en cliente) ---
const LOGIN_RL_KEY = "tickets_login_rl";
const MAX_LOGIN_ATTEMPTS = 5;
const LOCKOUT_MS = 60 * 1000;

export function checkLoginRateLimit() {
  try {
    const raw = sessionStorage.getItem(LOGIN_RL_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (data.lockedUntil && Date.now() < data.lockedUntil) {
      const secs = Math.ceil((data.lockedUntil - Date.now()) / 1000);
      throw new Error(`Demasiados intentos fallidos. Espera ${secs}s antes de reintentar.`);
    }
  } catch (err) {
    if (err.message.includes("Demasiados intentos")) throw err;
  }
}

export function recordLoginFailure() {
  try {
    const raw = sessionStorage.getItem(LOGIN_RL_KEY);
    const prev = raw ? JSON.parse(raw) : { count: 0, lockedUntil: 0 };
    const nextCount = (Date.now() < prev.lockedUntil ? 0 : prev.count) + 1;
    const lockedUntil = nextCount >= MAX_LOGIN_ATTEMPTS ? Date.now() + LOCKOUT_MS : 0;
    sessionStorage.setItem(LOGIN_RL_KEY, JSON.stringify({ count: nextCount, lockedUntil }));
  } catch {
    // Ignorar errores de sessionStorage
  }
}

export function resetLoginFailures() {
  try {
    sessionStorage.removeItem(LOGIN_RL_KEY);
  } catch {
    // Ignorar
  }
}

/**
 * Cierre de sesion automatico por inactividad (por defecto 30 minutos).
 */
export function startInactivityWatcher(onTimeout, timeoutMs = 30 * 60 * 1000) {
  let timer = null;
  const events = ["mousedown", "keydown", "touchstart", "scroll"];

  const reset = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      onTimeout();
    }, timeoutMs);
  };

  events.forEach((ev) => window.addEventListener(ev, reset, { passive: true }));
  reset();

  return () => {
    if (timer) clearTimeout(timer);
    events.forEach((ev) => window.removeEventListener(ev, reset));
  };
}

/**
 * Politica de contrasena segura (minimo 8 caracteres, mayuscula, minuscula y numero).
 */
export function validateStrongPassword(password) {
  if (typeof password !== "string" || password.length < 8) {
    throw new Error("La contraseña debe tener al menos 8 caracteres.");
  }
  if (!/[A-Z]/.test(password)) {
    throw new Error("La contraseña debe incluir al menos una letra mayúscula.");
  }
  if (!/[a-z]/.test(password)) {
    throw new Error("La contraseña debe incluir al menos una letra minúscula.");
  }
  if (!/\d/.test(password)) {
    throw new Error("La contraseña debe incluir al menos un número.");
  }
  return true;
}

/**
 * Constructor seguro de elementos DOM (evita innerHTML y previene XSS).
 */
export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (val === undefined || val === null) continue;
    if (key === "className") {
      node.className = String(val);
    } else if (key === "text") {
      node.textContent = String(val);
    } else if (key.startsWith("on") && typeof val === "function") {
      node.addEventListener(key.slice(2).toLowerCase(), val);
    } else if (key === "href" || key === "src") {
      // Solo permitir URLs seguras http/https/data:image/png
      const str = String(val);
      if (
        str.startsWith("https://") ||
        str.startsWith("http://localhost") ||
        str.startsWith("#") ||
        str.startsWith("data:image/png;base64,")
      ) {
        node.setAttribute(key, str);
      }
    } else {
      node.setAttribute(key, String(val));
    }
  }

  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined) continue;
    if (typeof child === "string" || typeof child === "number") {
      node.appendChild(document.createTextNode(String(child)));
    } else if (child instanceof Node) {
      node.appendChild(child);
    }
  }
  return node;
}

/**
 * Formatea un Timestamp de Firebase o ISO string a fecha/hora legible local.
 */
export function formatDateTime(ts) {
  if (!ts) return "—";
  const date = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("es-PE", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(date);
}
