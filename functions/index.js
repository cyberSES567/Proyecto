/**
 * Cloud Functions (Opcional - requiere plan Blaze en Firebase)
 * 1) sendMailOnQueue: Envia automaticamente el correo al cliente cuando se crea un doc en `mail_queue`.
 * 2) appSignatureWebhook: Endpoint HTTPS para que una app movil nativa envie firma automatica al ticket.
 */
const { onDocumentCreated, onDocumentDeleted } = require("firebase-functions/v2/firestore");
const { onRequest } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");
const nodemailer = require("nodemailer");

admin.initializeApp();
const db = admin.firestore();

// Configura tus credenciales SMTP en variables de entorno de Firebase Functions:
// SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS
exports.sendMailOnQueue = onDocumentCreated("mail_queue/{mailId}", async (event) => {
  const data = event.data?.data();
  if (!data || !data.to || !data.message) return;

  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
    console.log("SMTP no configurado; correo registrado solo en mail_queue:", event.params.mailId);
    return;
  }

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });

  await transporter.sendMail({
    from: `"Soporte Tecnico" <${process.env.SMTP_USER}>`,
    to: data.to,
    subject: data.message.subject,
    text: data.message.text
  });
});

exports.appSignatureWebhook = onRequest({ cors: true }, async (req, res) => {
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method Not Allowed" });
    return;
  }

  try {
    const { ticketId, token, signatureUrl, signerName } = req.body || {};
    if (!ticketId || !token || !signatureUrl) {
      res.status(400).json({ error: "Faltan campos requeridos (ticketId, token, signatureUrl)." });
      return;
    }

    if (!String(signatureUrl).startsWith("https://res.cloudinary.com/")) {
      res.status(400).json({ error: "URL de firma no permitida." });
      return;
    }

    const tokenRef = db.collection("app_sync_tokens").doc(String(token));
    const tokenSnap = await tokenRef.get();
    if (!tokenSnap.exists) {
      res.status(403).json({ error: "Token invalido." });
      return;
    }
    const tokenData = tokenSnap.data();
    if (tokenData.used || tokenData.ticketId !== ticketId || tokenData.expiresAt.toDate() < new Date()) {
      res.status(403).json({ error: "Token expirado o ya utilizado." });
      return;
    }

    await db.collection("tickets").doc(ticketId).update({
      signatureUrl: String(signatureUrl),
      signerName: String(signerName || "Cliente").slice(0, 100),
      signatureSource: "app_sync",
      signedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    await tokenRef.update({
      used: true,
      usedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    res.status(200).json({ ok: true, message: "Firma sincronizada correctamente." });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Error interno del servidor." });
  }
});

// Elimina tambien la cuenta en Firebase Auth cuando el Admin borra users/{uid}
exports.deleteAuthUserOnUserDeleted = onDocumentDeleted("users/{uid}", async (event) => {
  const uid = event.params.uid;
  try {
    await admin.auth().deleteUser(uid);
    console.log("Usuario eliminado de Firebase Auth:", uid);
  } catch (err) {
    if (err.code !== "auth/user-not-found") {
      console.error("Error eliminando usuario de Auth:", err);
    }
  }
});
