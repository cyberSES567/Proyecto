import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAnalytics } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-analytics.js";
import {
  getAuth,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  initializeFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  runTransaction,
  serverTimestamp,
  Timestamp,
  arrayUnion
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

import { firebaseConfig, ticketConfig, authConfig } from "./config.js";
import { sanitizeText, hasInjectionSignature, isValidEmail, isValidCoordinates, validateStrongPassword } from "./security.js";
import { buildTicketEmailPayload, sendEmailViaEmailJS } from "./email-service.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = initializeFirestore(app, {
  experimentalForceLongPolling: true,
  useFetchStreams: false
});

let analytics = null;
try {
  analytics = getAnalytics(app);
} catch {
  // Analytics puede ser bloqueado por extensiones de privacidad
}

export { auth, db, analytics };

// --- Autenticacion y Perfil RBAC ---

export async function loginUser(email, password) {
  const cleanEmail = sanitizeText(email, 150);
  if (!isValidEmail(cleanEmail)) {
    throw new Error("Correo electronico invalido.");
  }
  const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
  const profile = await getUserProfile(cred.user.uid, cred.user.email);
  if (!profile || profile.active === false) {
    await signOut(auth);
    throw new Error("Tu cuenta no tiene un perfil activo asignado. Contacta al administrador.");
  }
  return profile;
}

export async function logoutUser() {
  await signOut(auth);
}

export async function getUserProfile(uid, email = "") {
  const userRef = doc(db, "users", uid);
  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      // Auto-inicializar perfil de administrador para la cuenta dueno configurada
      if (email && email.toLowerCase() === authConfig.ownerEmail.toLowerCase()) {
        const ownerProfile = {
          name: "Administrador Principal",
          email: email.toLowerCase(),
          role: "admin",
          active: true,
          createdAt: serverTimestamp()
        };
        await setDoc(userRef, ownerProfile);
        return { uid, ...ownerProfile };
      }
      return null;
    }
    return { uid: snap.id, ...snap.data() };
  } catch (err) {
    // Fallback via Firestore REST API si WebChannel falla en la red/navegador
    if (auth.currentUser) {
      try {
        const token = await auth.currentUser.getIdToken();
        const restUrl = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents/users/${encodeURIComponent(uid)}`;
        const res = await fetch(restUrl, {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.ok) {
          const data = await res.json();
          const f = data.fields || {};
          return {
            uid,
            name: f.name?.stringValue || "Usuario",
            email: f.email?.stringValue || email,
            role: f.role?.stringValue || "cliente",
            active: f.active?.booleanValue !== false
          };
        }
        if (res.status === 404 && email && email.toLowerCase() === authConfig.ownerEmail.toLowerCase()) {
          const createRes = await fetch(restUrl, {
            method: "PATCH",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify({
              fields: {
                name: { stringValue: "Administrador Principal" },
                email: { stringValue: email.toLowerCase() },
                role: { stringValue: "admin" },
                active: { booleanValue: true }
              }
            })
          });
          if (createRes.ok) {
            return {
              uid,
              name: "Administrador Principal",
              email: email.toLowerCase(),
              role: "admin",
              active: true
            };
          }
          console.error("Firestore REST create error:", createRes.status, await createRes.text());
        } else {
          console.error("Firestore REST error:", res.status, await res.text());
        }
      } catch (restErr) {
        console.error("Firestore REST fallback error:", restErr);
      }
    }
    throw err;
  }
}

export function observeAuth(callback) {
  return onAuthStateChanged(auth, async (user) => {
    if (!user) {
      callback(null);
      return;
    }
    try {
      const profile = await getUserProfile(user.uid, user.email || "");
      callback(profile);
    } catch (err) {
      console.error("Error cargando perfil:", err);
      callback(null);
    }
  });
}

// --- Gestion de Usuarios (Solo Admin) ---

export async function listUsersByRole(role = null) {
  const usersRef = collection(db, "users");
  const q = role ? query(usersRef, where("role", "==", role)) : usersRef;
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
}

/**
 * Crea un usuario en Firebase Auth usando una instancia secundaria
 * para no cerrar la sesion del Administrador actual, y guarda su rol en Firestore.
 */
export async function adminCreateUser({ name, email, password, role }) {
  const cleanName = sanitizeText(name, 100);
  const cleanEmail = sanitizeText(email, 150);
  if (hasInjectionSignature(cleanName) || hasInjectionSignature(cleanEmail)) {
    throw new Error("Entrada rechazada por validacion de seguridad.");
  }
  if (!cleanName || cleanName.length < 2) throw new Error("Nombre invalido.");
  if (!isValidEmail(cleanEmail)) throw new Error("Correo invalido.");
  if (!["admin", "tecnico", "cliente"].includes(role)) throw new Error("Rol invalido.");
  validateStrongPassword(password);

  const secondaryName = "SecondaryUserCreator";
  const existing = getApps().find((a) => a.name === secondaryName);
  const secondaryApp = existing || initializeApp(firebaseConfig, secondaryName);
  const secondaryAuth = getAuth(secondaryApp);

  let uid = "";
  try {
    const cred = await createUserWithEmailAndPassword(secondaryAuth, cleanEmail, password);
    uid = cred.user.uid;
  } catch (err) {
    if (err.code === "auth/email-already-in-use") {
      // Si el usuario fue eliminado de Firestore pero sigue en Firebase Auth,
      // intentamos validar con su contraseña para restaurar su perfil en Firestore.
      try {
        const existingCred = await signInWithEmailAndPassword(secondaryAuth, cleanEmail, password);
        uid = existingCred.user.uid;
      } catch {
        throw new Error(
          "Este correo ya existe en Firebase Authentication con otra contraseña. Elimínalo primero en Firebase Console → Authentication → Users o ingresa su contraseña anterior para restaurarlo."
        );
      }
    } else {
      throw err;
    }
  } finally {
    await signOut(secondaryAuth).catch(() => {});
  }

  await setDoc(doc(db, "users", uid), {
    name: cleanName,
    email: cleanEmail,
    role,
    active: true,
    createdAt: serverTimestamp()
  });

  return { uid, name: cleanName, email: cleanEmail, role, active: true };
}

export async function adminUpdateUserRole(uid, { role, active }) {
  if (!["admin", "tecnico", "cliente"].includes(role)) throw new Error("Rol invalido.");
  await updateDoc(doc(db, "users", uid), {
    role,
    active: Boolean(active)
  });
}

// --- Auditoria de Seguridad y Re-autenticacion ---

export async function logSecurityEvent(event, detail, actor) {
  if (!actor || !actor.uid) return;
  try {
    await addDoc(collection(db, "security_logs"), {
      event: sanitizeText(event, 100),
      detail: sanitizeText(detail || "", 500),
      actorId: actor.uid,
      actorEmail: sanitizeText(actor.email || "", 150),
      actorRole: actor.role || "",
      timestamp: serverTimestamp()
    });
  } catch (err) {
    console.warn("No se pudo registrar evento de seguridad:", err);
  }
}

export async function reauthenticateCurrentUser(password) {
  const user = auth.currentUser;
  if (!user || !user.email) {
    throw new Error("No hay sesion activa para verificar identidad.");
  }
  if (!password) {
    throw new Error("Debes ingresar tu contraseña actual.");
  }
  const cred = EmailAuthProvider.credential(user.email, password);
  try {
    await reauthenticateWithCredential(user, cred);
  } catch (err) {
    if (err.code === "auth/wrong-password" || err.code === "auth/invalid-credential") {
      throw new Error("Contraseña incorrecta. Operación cancelada.");
    }
    throw err;
  }
}

export async function changeOwnPassword(currentPassword, newPassword, actor) {
  validateStrongPassword(newPassword);
  if (currentPassword === newPassword) {
    throw new Error("La nueva contraseña debe ser diferente a la actual.");
  }
  await reauthenticateCurrentUser(currentPassword);
  await updatePassword(auth.currentUser, newPassword);
  await logSecurityEvent("PASSWORD_CHANGED", `El usuario ${actor.email} cambio su propia contraseña.`, actor);
}

export async function adminDeleteTicket(ticket, adminPassword, actor) {
  if (actor.role !== "admin") {
    throw new Error("Solo el Administrador puede eliminar registros de tickets.");
  }
  await reauthenticateCurrentUser(adminPassword);

  // Eliminar subcoleccion timeline en lotes
  const timelineSnap = await getDocs(collection(db, "tickets", ticket.id, "timeline"));
  if (!timelineSnap.empty) {
    const batch = writeBatch(db);
    timelineSnap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }

  await deleteDoc(doc(db, "tickets", ticket.id));

  // Si ya no quedan tickets, reiniciar correlativo a 0 para empezar desde SL00001
  const remaining = await getDocs(query(collection(db, "tickets"), limit(1)));
  if (remaining.empty) {
    await setDoc(doc(db, "counters", "tickets"), { seq: 0, updatedAt: serverTimestamp() }, { merge: true });
  }

  await logSecurityEvent(
    "TICKET_DELETED",
    `Ticket ${ticket.code} (${ticket.title}) eliminado por ${actor.email}.`,
    actor
  );
}

export async function adminDeleteUser(targetUser, adminPassword, actor) {
  if (actor.role !== "admin") {
    throw new Error("Solo el Administrador puede eliminar usuarios.");
  }
  if (targetUser.uid === actor.uid) {
    throw new Error("No puedes eliminar tu propia cuenta de administrador.");
  }
  await reauthenticateCurrentUser(adminPassword);
  await deleteDoc(doc(db, "users", targetUser.uid));
  await logSecurityEvent(
    "USER_DELETED",
    `Usuario ${targetUser.email} (${targetUser.role}) eliminado del sistema por ${actor.email}.`,
    actor
  );
}

// --- Trazabilidad ---

async function addTimelineEntry(ticketId, { action, detail, actor }) {
  await addDoc(collection(db, "tickets", ticketId, "timeline"), {
    action: sanitizeText(action, 100),
    detail: sanitizeText(detail || "", 1000),
    actorId: actor.uid,
    actorName: sanitizeText(actor.name || actor.email, 100),
    actorRole: actor.role,
    timestamp: serverTimestamp()
  });
}

export function subscribeTimeline(ticketId, callback) {
  const q = query(
    collection(db, "tickets", ticketId, "timeline"),
    orderBy("timestamp", "asc")
  );
  return onSnapshot(q, (snap) => {
    const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    callback(items);
  });
}

// --- Generacion Correlativa y Creacion de Tickets ---

export async function createTicket({ title, description, clientId, clientName, clientEmail, assignedTechId, assignedTechName, prefix }, actor) {
  const cleanTitle = sanitizeText(title, 200);
  const cleanDesc = sanitizeText(description, 2000);
  const cleanPrefix = sanitizeText(prefix || ticketConfig.codePrefix, 4).toUpperCase() || "SL";

  if (hasInjectionSignature(cleanTitle) || hasInjectionSignature(cleanDesc)) {
    throw new Error("Contenido rechazado por politicas anti-inyeccion.");
  }
  if (cleanTitle.length < 3) throw new Error("El titulo debe tener al menos 3 caracteres.");
  if (!clientId || !isValidEmail(clientEmail || "")) {
    throw new Error("Selecciona un cliente valido con correo electronico.");
  }

  const counterRef = doc(db, "counters", "tickets");
  const ticketRef = doc(collection(db, "tickets"));

  // Si no existe ningun ticket en la base de datos, asegurar que el correlativo empiece desde 1 (SL00001)
  const existingTickets = await getDocs(query(collection(db, "tickets"), limit(1)));
  if (existingTickets.empty) {
    await setDoc(counterRef, { seq: 0, updatedAt: serverTimestamp() }, { merge: true });
  }

  const retentionDate = new Date(Date.now() + ticketConfig.retentionDays * 24 * 60 * 60 * 1000);
  const retentionUntil = Timestamp.fromDate(retentionDate);
  const initialStatus = assignedTechId ? "asignado" : "abierto";

  const generatedCode = await runTransaction(db, async (tx) => {
    const counterSnap = await tx.get(counterRef);
    const currentSeq = counterSnap.exists() ? Number(counterSnap.data().seq || 0) : 0;
    const nextSeq = currentSeq + 1;
    const code = `${cleanPrefix}${String(nextSeq).padStart(ticketConfig.padLength, "0")}`;

    tx.set(counterRef, { seq: nextSeq, updatedAt: serverTimestamp() }, { merge: true });
    tx.set(ticketRef, {
      code,
      title: cleanTitle,
      description: cleanDesc,
      status: initialStatus,
      openedById: actor.uid,
      openedByName: sanitizeText(actor.name || actor.email, 100),
      clientId,
      clientName: sanitizeText(clientName, 100),
      clientEmail: sanitizeText(clientEmail, 150),
      assignedTechId: assignedTechId || "",
      assignedTechName: sanitizeText(assignedTechName || "", 100),
      arrivalTime: null,
      arrivalLocation: null,
      startTime: null,
      lateStartReason: "",
      lateStartMinutes: 0,
      endTime: null,
      closedAt: null,
      closedById: "",
      closedByName: "",
      pendingReason: "",
      photos: {
        inicio: [],
        desarrollo: [],
        fin: []
      },
      ritUrl: "",
      ritFilename: "",
      signatureUrl: "",
      signerName: "",
      signatureSource: "",
      signedAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      retentionUntil
    });

    return code;
  });

  await addTimelineEntry(ticketRef.id, {
    action: "Ticket creado",
    detail: `Caso ${generatedCode} abierto por ${actor.name}${assignedTechName ? ` y asignado a ${assignedTechName}` : ""}.`,
    actor
  });

  return { id: ticketRef.id, code: generatedCode };
}

// --- Suscripcion a Tickets por Rol ---

export function subscribeTickets(userProfile, callback, onError) {
  const ticketsRef = collection(db, "tickets");
  let q;

  if (userProfile.role === "admin") {
    q = query(ticketsRef, orderBy("createdAt", "desc"));
  } else if (userProfile.role === "tecnico") {
    q = query(ticketsRef, where("assignedTechId", "==", userProfile.uid));
  } else {
    q = query(ticketsRef, where("clientId", "==", userProfile.uid));
  }

  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      // Ordenar en cliente cuando la query tiene where sin indice compuesto
      list.sort((a, b) => {
        const ta = a.createdAt?.toMillis?.() || 0;
        const tb = b.createdAt?.toMillis?.() || 0;
        return tb - ta;
      });
      callback(list);
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

// --- Transiciones de Estado y Tiempos ---

export async function assignTechnician(ticket, tech, actor) {
  const nextStatus = ticket.status === "abierto" ? "asignado" : ticket.status;
  await updateDoc(doc(db, "tickets", ticket.id), {
    assignedTechId: tech.uid,
    assignedTechName: sanitizeText(tech.name, 100),
    status: nextStatus,
    updatedAt: serverTimestamp()
  });

  await addTimelineEntry(ticket.id, {
    action: "Tecnico asignado",
    detail: `Asignado a ${tech.name} (${tech.email}).`,
    actor
  });
}

export async function markArrival(ticket, actor, location = null) {
  const payload = {
    arrivalTime: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
  let locText = "";
  if (location && isValidCoordinates(location)) {
    payload.arrivalLocation = {
      lat: Number(location.lat),
      lng: Number(location.lng),
      accuracy: Number(location.accuracy || 0)
    };
    locText = ` (GPS: ${payload.arrivalLocation.lat}, ${payload.arrivalLocation.lng})`;
  }
  await updateDoc(doc(db, "tickets", ticket.id), payload);
  await addTimelineEntry(ticket.id, {
    action: "Arribo registrado",
    detail: `El tecnico ${actor.name} registro su llegada al sitio${locText}.`,
    actor
  });
}

export async function startAttention(ticket, actor, lateReason = "") {
  if (!ticket.arrivalTime) {
    throw new Error("Primero debes registrar el tiempo de arribo antes de iniciar la atencion.");
  }

  const arrivalMs = typeof ticket.arrivalTime.toMillis === "function"
    ? ticket.arrivalTime.toMillis()
    : new Date(ticket.arrivalTime).getTime();
  const diffMinutes = Math.floor((Date.now() - arrivalMs) / 60000);

  const cleanLateReason = sanitizeText(lateReason, 500);
  if (hasInjectionSignature(cleanLateReason)) {
    throw new Error("Motivo de inicio tardio rechazado por validacion de seguridad.");
  }
  if (diffMinutes >= 60 && cleanLateReason.length < 5) {
    throw new Error("Han pasado 60 minutos o mas desde el arribo. Debes indicar el motivo del inicio tardio (minimo 5 caracteres).");
  }

  const payload = {
    startTime: ticket.startTime || serverTimestamp(),
    status: "en_proceso",
    pendingReason: "",
    updatedAt: serverTimestamp()
  };

  if (diffMinutes >= 60) {
    payload.lateStartReason = cleanLateReason;
    payload.lateStartMinutes = diffMinutes;
  }

  await updateDoc(doc(db, "tickets", ticket.id), payload);
  await addTimelineEntry(ticket.id, {
    action: diffMinutes >= 60 ? "Inicio de atencion (tardio +60 min)" : "Inicio de atencion",
    detail: diffMinutes >= 60
      ? `Atencion iniciada por ${actor.name} tras ${diffMinutes} min del arribo. Motivo: ${cleanLateReason}`
      : `Atencion iniciada por ${actor.name}. Estado: En Proceso.`,
    actor
  });
}

export async function setTicketPending(ticket, reason, actor) {
  const cleanReason = sanitizeText(reason, 500);
  if (hasInjectionSignature(cleanReason)) {
    throw new Error("Motivo rechazado por validacion de seguridad.");
  }
  if (cleanReason.length < 3) {
    throw new Error("Debes indicar el motivo del imprevisto para poner el ticket en pendiente.");
  }

  await updateDoc(doc(db, "tickets", ticket.id), {
    status: "pendiente",
    pendingReason: cleanReason,
    updatedAt: serverTimestamp()
  });

  await addTimelineEntry(ticket.id, {
    action: "Caso en Pendiente",
    detail: `Motivo: ${cleanReason}`,
    actor
  });
}

export async function resumeAttention(ticket, actor) {
  await updateDoc(doc(db, "tickets", ticket.id), {
    status: "en_proceso",
    updatedAt: serverTimestamp()
  });
  await addTimelineEntry(ticket.id, {
    action: "Atencion reanudada",
    detail: `El caso paso nuevamente a En Proceso.`,
    actor
  });
}

export async function finishAttention(ticket, actor) {
  const nowTs = Timestamp.now();
  await updateDoc(doc(db, "tickets", ticket.id), {
    endTime: serverTimestamp(),
    status: "atendido",
    updatedAt: serverTimestamp()
  });

  await addTimelineEntry(ticket.id, {
    action: "Atencion finalizada (Atendido)",
    detail: `Trabajo finalizado por ${actor.name}. Pendiente de cierre por supervisor/administrador.`,
    actor
  });

  // Enviar / encolar correo automatico al cliente
  const updatedTicket = { ...ticket, status: "atendido", endTime: nowTs };
  return await triggerClientEmail(updatedTicket, actor);
}

export async function closeTicket(ticket, note, actor) {
  if (actor.role !== "admin") {
    throw new Error("Solo el Administrador o Supervisor puede cerrar un ticket.");
  }
  const nowTs = Timestamp.now();
  const cleanNote = sanitizeText(note || "Cierre conforme por supervision.", 500);
  await updateDoc(doc(db, "tickets", ticket.id), {
    status: "cerrado",
    closedAt: serverTimestamp(),
    closedById: actor.uid,
    closedByName: sanitizeText(actor.name || actor.email, 100),
    updatedAt: serverTimestamp()
  });

  await addTimelineEntry(ticket.id, {
    action: "Ticket cerrado",
    detail: `Cerrado por ${actor.name}. ${cleanNote}`,
    actor
  });

  const closedTicket = {
    ...ticket,
    status: "cerrado",
    closedAt: nowTs,
    closedByName: actor.name || actor.email
  };
  return await triggerClientEmail(closedTicket, actor, {
    fromEmail: actor.email,
    fromName: actor.name || "Administrador",
    closeNote: cleanNote
  });
}

// --- Evidencias: Fotos, RIT y Firma ---

export async function attachTicketPhoto(ticket, stage, asset, actor, location = null) {
  if (!["inicio", "desarrollo", "fin"].includes(stage)) {
    throw new Error("Etapa de foto invalida.");
  }
  if (!location || !isValidCoordinates(location)) {
    throw new Error("Se requiere la ubicacion GPS valida del tecnico para adjuntar la foto.");
  }

  const cleanLoc = {
    lat: Number(location.lat),
    lng: Number(location.lng),
    accuracy: Number(location.accuracy || 0)
  };

  const photoItem = {
    url: asset.url,
    publicId: asset.publicId || "",
    uploadedAt: Timestamp.now(),
    uploadedBy: sanitizeText(actor.name || actor.email, 100),
    location: cleanLoc
  };

  await updateDoc(doc(db, "tickets", ticket.id), {
    [`photos.${stage}`]: arrayUnion(photoItem),
    updatedAt: serverTimestamp()
  });

  const stageLabels = {
    inicio: "Inicio de trabajos",
    desarrollo: "Desarrollo de trabajos",
    fin: "Finalizacion de trabajos"
  };

  await addTimelineEntry(ticket.id, {
    action: `Foto cargada (${stageLabels[stage]})`,
    detail: `Evidencia fotografica agregada en etapa: ${stageLabels[stage]} (GPS: ${cleanLoc.lat}, ${cleanLoc.lng}).`,
    actor
  });
}

export async function attachTicketRit(ticket, asset, actor) {
  const filename = sanitizeText(asset.originalFilename || "RIT", 120);
  await updateDoc(doc(db, "tickets", ticket.id), {
    ritUrl: asset.url,
    ritPublicId: asset.publicId || "",
    ritFilename: filename,
    updatedAt: serverTimestamp()
  });

  await addTimelineEntry(ticket.id, {
    action: "RIT cargado",
    detail: `Reporte de Intervencion Tecnica adjuntado (${filename}).`,
    actor
  });
}

export async function attachTicketSignature(ticket, { signatureUrl, signaturePublicId = "", signerName, source = "web" }, actor) {
  const cleanSigner = sanitizeText(signerName || "Cliente", 100);
  await updateDoc(doc(db, "tickets", ticket.id), {
    signatureUrl,
    signaturePublicId: sanitizeText(signaturePublicId, 200),
    signerName: cleanSigner,
    signatureSource: source,
    signedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });

  await addTimelineEntry(ticket.id, {
    action: "Firma digital registrada",
    detail: `Firmado por ${cleanSigner} (Origen: ${source === "app_sync" ? "App Movil Externa" : "Portal Web"}).`,
    actor
  });
}

// --- Envio de Correo Automatico ---

async function triggerClientEmail(ticket, actor, options = {}) {
  const payload = buildTicketEmailPayload(ticket, options);
  if (!payload) return { sent: false, reason: "El ticket no tiene un correo de cliente valido." };

  // 1) Guardar siempre en mail_queue (para Firebase Trigger Email / Cloud Functions)
  await addDoc(collection(db, "mail_queue"), {
    to: payload.to,
    fromEmail: payload.fromEmail || actor.email || "",
    subject: payload.subject,
    message: {
      subject: payload.subject,
      text: payload.text
    },
    ticketId: ticket.id,
    ticketCode: ticket.code,
    triggeredBy: actor.uid,
    createdAt: serverTimestamp()
  });

  // 2) Intentar envio directo con EmailJS si esta configurado
  try {
    const res = await sendEmailViaEmailJS(payload);
    return { ...res, payload };
  } catch (err) {
    console.warn("Fallo EmailJS, pero quedo encolado en mail_queue:", err);
    return { sent: false, queuedOnly: true, reason: err.message, payload };
  }
}

// --- Interfaz de Sincronizacion con App Movil Externa ---

export async function generateAppSyncLink(ticket, actor) {
  const token = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const expiresAt = Timestamp.fromDate(new Date(Date.now() + 24 * 60 * 60 * 1000));

  await setDoc(doc(db, "app_sync_tokens", token), {
    ticketId: ticket.id,
    ticketCode: ticket.code,
    createdBy: actor.uid,
    used: false,
    expiresAt,
    createdAt: serverTimestamp()
  });

  const url = new URL(window.location.href);
  url.search = `?mode=app-sync&ticketId=${encodeURIComponent(ticket.id)}&code=${encodeURIComponent(ticket.code)}&token=${encodeURIComponent(token)}`;
  return { token, url: url.toString() };
}

export async function validateAndConsumeAppSyncToken(token, ticketId) {
  const ref = doc(db, "app_sync_tokens", sanitizeText(token, 100));
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("Token de sincronizacion invalido.");
  const data = snap.data();
  if (data.ticketId !== ticketId) throw new Error("El token no corresponde a este ticket.");
  if (data.used) throw new Error("Este token de firma ya fue utilizado.");
  if (data.expiresAt && data.expiresAt.toDate() < new Date()) {
    throw new Error("El token de sincronizacion ha expirado.");
  }
  await updateDoc(ref, { used: true, usedAt: serverTimestamp() });
  return data;
}
