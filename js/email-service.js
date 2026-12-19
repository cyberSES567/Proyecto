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
 * Construye el resumen del ticket para el correo automatico al cliente.
 */
export function buildTicketEmailPayload(ticket) {
  const clientEmail = sanitizeText(ticket.clientEmail || "", 150);
  if (!isValidEmail(clientEmail)) {
    return null;
  }

  const subject = `[Ticket ${ticket.code}] Atencion finalizada - ${sanitizeText(ticket.title, 100)}`;
  const bodyLines = [
    `Estimado/a ${sanitizeText(ticket.clientName || "Cliente", 100)},`,
    "",
    `Le informamos que su ticket ${ticket.code} ha cambiado al estado: ${ticket.status.toUpperCase()}.`,
    "",
    `Detalle del servicio:`,
    `- Titulo: ${sanitizeText(ticket.title, 150)}`,
    `- Tecnico asignado: ${sanitizeText(ticket.assignedTechName || "No especificado", 100)}`,
    `- Hora de arribo: ${formatDateTime(ticket.arrivalTime)}`,
    `- Inicio de atencion: ${formatDateTime(ticket.startTime)}`,
    `- Fin de atencion: ${formatDateTime(ticket.endTime)}`,
    ticket.ritUrl ? `- Reporte RIT: ${ticket.ritUrl}` : "- Reporte RIT: No adjunto",
    ticket.signatureUrl ? `- Firma digital: ${ticket.signatureUrl}` : "",
    "",
    "Puede consultar la trazabilidad completa y las fotografias ingresando al portal con su cuenta de cliente.",
    "",
    "Atentamente,",
    "Equipo de Soporte Tecnico"
  ].filter(Boolean);

  return {
    to: clientEmail,
    subject,
    text: bodyLines.join("\n"),
    ticketCode: ticket.code,
    ticketStatus: ticket.status
  };
}

/**
 * Envia el correo via EmailJS si esta configurado en el cliente.
 * (Ademas, firebase-service.js siempre encola en Firestore `mail_queue` para backend/Cloud Functions).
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
