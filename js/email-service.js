import { emailConfig } from "./config.js";
import { isValidEmail, sanitizeText, formatDateTime } from "./security.js";

const EMAIL_STORAGE_KEY = "tickets_emailjs_override";

export function getEmailSettings() {
  try {
    const raw = localStorage.getItem(EMAIL_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        serviceId: parsed.serviceId || emailConfig.emailjsServiceId,
        templateId: parsed.templateId || emailConfig.emailjsTemplateId,
        publicKey: parsed.publicKey || emailConfig.emailjsPublicKey
      };
    }
  } catch {
    // Ignorar
  }
  return {
    serviceId: emailConfig.emailjsServiceId,
    templateId: emailConfig.emailjsTemplateId,
    publicKey: emailConfig.emailjsPublicKey
  };
}

export function saveEmailSettings({ serviceId, templateId, publicKey }) {
  localStorage.setItem(
    EMAIL_STORAGE_KEY,
    JSON.stringify({
      serviceId: String(serviceId || "").trim(),
      templateId: String(templateId || "").trim(),
      publicKey: String(publicKey || "").trim()
    })
  );
}

/**
 * Construye el resumen del ticket para el correo automatico al cliente (Atendido o Cerrado).
 */
export function buildTicketEmailPayload(ticket, options = {}) {
  const clientEmail = sanitizeText(ticket.clientEmail || "", 150);
  if (!isValidEmail(clientEmail)) {
    return null;
  }

  const isClosed = ticket.status === "cerrado";
  const fromEmail = sanitizeText(options.fromEmail || "", 150);
  const fromName = sanitizeText(options.fromName || "Administración / Soporte Técnico", 100);
  const closeNote = sanitizeText(options.closeNote || "", 400);

  const subject = isClosed
    ? `[Ticket ${ticket.code}] Caso Cerrado - ${sanitizeText(ticket.title, 100)}`
    : `[Ticket ${ticket.code}] Atención finalizada - ${sanitizeText(ticket.title, 100)}`;

  const portalUrl =
    typeof window !== "undefined" && window.location
      ? `${window.location.origin}${window.location.pathname}`
      : "";

  const bodyLines = [
    `Estimado/a ${sanitizeText(ticket.clientName || "Cliente", 100)},`,
    "",
    isClosed
      ? `Le informamos que su ticket ${ticket.code} ha sido CERRADO oficialmente por el Administrador/Supervisor (${fromName}).`
      : `Le informamos que su ticket ${ticket.code} ha pasado al estado: ${ticket.status.toUpperCase()}.`,
    closeNote && isClosed ? `Observación de cierre: ${closeNote}` : "",
    "",
    `Detalle del servicio:`,
    `- Código de ticket: ${ticket.code}`,
    `- Título: ${sanitizeText(ticket.title, 150)}`,
    `- Técnico asignado: ${sanitizeText(ticket.assignedTechName || "No especificado", 100)}`,
    `- Hora de arribo: ${formatDateTime(ticket.arrivalTime)}`,
    `- Inicio de atención: ${formatDateTime(ticket.startTime)}`,
    `- Fin de atención: ${formatDateTime(ticket.endTime)}`,
    isClosed ? `- Fecha de cierre: ${formatDateTime(ticket.closedAt || new Date())}` : "",
    ticket.ritUrl
      ? "- Reporte RIT: Adjunto — disponible en el portal de clientes (requiere inicio de sesión)"
      : "- Reporte RIT: No adjunto",
    ticket.signatureUrl
      ? "- Firma digital: Registrada — disponible en el portal de clientes (requiere inicio de sesión)"
      : "",
    "",
    portalUrl
      ? `Puede consultar la trazabilidad completa, fotografías, RIT y firma digital iniciando sesión en su portal de cliente: ${portalUrl}`
      : "Puede consultar la trazabilidad completa, fotografías, RIT y firma digital ingresando al portal con su cuenta de cliente.",
    "",
    "Atentamente,",
    fromName,
    fromEmail ? `(${fromEmail})` : ""
  ].filter(Boolean);

  return {
    to: clientEmail,
    fromEmail,
    fromName,
    subject,
    text: bodyLines.join("\n"),
    ticketCode: ticket.code,
    ticketStatus: ticket.status
  };
}

/**
 * Envia el correo via EmailJS si esta configurado en el cliente.
 */
export async function sendEmailViaEmailJS(payload) {
  if (!payload) return { sent: false, reason: "Correo de cliente no valido" };
  const { serviceId, templateId, publicKey } = getEmailSettings();

  if (!serviceId || !templateId || !publicKey) {
    return {
      sent: false,
      queuedOnly: true,
      reason: "EmailJS no configurado; correo encolado en Firestore (mail_queue)."
    };
  }

  const res = await fetch("https://api.emailjs.com/api/v1.0/email/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      service_id: serviceId,
      template_id: templateId,
      user_id: publicKey,
      template_params: {
        to_email: payload.to,
        from_email: payload.fromEmail || "",
        from_name: payload.fromName || "Administrador",
        reply_to: payload.fromEmail || "",
        subject: payload.subject,
        message: payload.text,
        ticket_code: payload.ticketCode
      }
    })
  });

  if (!res.ok) {
    throw new Error(`Error EmailJS (${res.status})`);
  }

  return { sent: true };
}

/**
 * Genera enlace directo a Gmail Web para envio manual en caso de no tener EmailJS configurado.
 */
export function buildGmailComposeUrl(payload) {
  if (!payload) return "";
  const params = new URLSearchParams({
    view: "cm",
    fs: "1",
    to: payload.to,
    su: payload.subject,
    body: payload.text
  });
  return `https://mail.google.com/mail/?${params.toString()}`;
}
