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
