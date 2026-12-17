'use strict';
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { setGlobalOptions } = require('firebase-functions/v2');
const admin = require('firebase-admin');

admin.initializeApp();
const db = admin.firestore();
const { FieldValue } = admin.firestore;
setGlobalOptions({ region: 'southamerica-east1', maxInstances: 10 });
const CALL = { enforceAppCheck: true };           // solo tu app legítima puede llamar
const STAFF = ['admin', 'supervisor'];
const ROLES = ['admin', 'supervisor', 'tecnico', 'cliente'];

// ---------- helpers ----------
function caller(req, roles) {
  const a = req.auth;
  if (!a) throw new HttpsError('unauthenticated', 'Inicia sesión.');
  const role = a.token.role;
  if (!roles.includes(role)) throw new HttpsError('permission-denied', 'Sin permiso.');
  if (STAFF.includes(role) && !a.token.firebase?.sign_in_second_factor)
    throw new HttpsError('permission-denied', 'MFA requerido.');
  return { uid: a.uid, role };
}
function str(v, name, min, max) {
  if (typeof v !== 'string' || v.trim().length < min || v.length > max)
    throw new HttpsError('invalid-argument', `${name} inválido`);
  return v.trim();
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ev = (type, by, extra = {}, visibility = 'cliente') =>
  ({ type, by, visibility, at: FieldValue.serverTimestamp(), ...extra });
const TID = /^[A-Za-z0-9]{10,30}$/;

// ---------- crear ticket (correlativo SL00001, SK00002...) ----------
exports.createTicket = onCall(CALL, async (req) => {
  const c = caller(req, STAFF);
  const d = req.data || {};
  const prefix = str(d.prefix, 'prefix', 2, 2).toUpperCase();
  if (!/^[A-Z]{2}$/.test(prefix)) throw new HttpsError('invalid-argument', 'prefix inválido');
  const clientEmail = str(d.clientEmail, 'clientEmail', 5, 120);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clientEmail)) throw new HttpsError('invalid-argument', 'email inválido');
  const data = {
    clientId: str(d.clientId, 'clientId', 3, 64), clientEmail,
    title: str(d.title, 'title', 3, 120), description: str(d.description, 'description', 3, 2000),
    status: 'abierto', createdBy: c.uid, createdAt: FieldValue.serverTimestamp(),
    assignedTo: null, arrivalAt: null, startAt: null, endAt: null, pendingReason: null,
    ritPath: null, firmaPath: null, photos: { inicio: 0, desarrollo: 0, fin: 0 },
  };
  const ref = db.collection('tickets').doc();
  const code = await db.runTransaction(async (t) => {
    const cref = db.doc('counters/tickets');
    const snap = await t.get(cref);
    const n = (snap.exists ? snap.data().last : 0) + 1;     // contador global atómico
    const code = prefix + String(n).padStart(5, '0');
    t.set(cref, { last: n });
    t.set(ref, { ...data, code });
    t.set(ref.collection('events').doc(), ev('abierto', c.uid));
    return code;
  });
  return { id: ref.id, code };
});

// ---------- asignar técnico ----------
exports.assignTicket = onCall(CALL, async (req) => {
  const c = caller(req, STAFF);
  const id = str(req.data?.ticketId, 'ticketId', 10, 30);
  const techUid = str(req.data?.techUid, 'techUid', 5, 128);
  if (!TID.test(id)) throw new HttpsError('invalid-argument', 'ticketId inválido');
  const tech = await admin.auth().getUser(techUid);
  if (tech.customClaims?.role !== 'tecnico') throw new HttpsError('failed-precondition', 'No es técnico.');
  const ref = db.doc(`tickets/${id}`);
  await db.runTransaction(async (t) => {
    const s = await t.get(ref);
    if (!s.exists || !['abierto', 'asignado'].includes(s.data().status))
      throw new HttpsError('failed-precondition', 'Estado no permite asignar.');
    t.update(ref, { status: 'asignado', assignedTo: techUid });
    t.set(ref.collection('events').doc(), ev('asignado', c.uid, { techUid }));
  });
  return { ok: true };
});

// ---------- máquina de estados (tiempos con reloj del servidor) ----------
const FLOW = {
  arribo:    { roles: ['tecnico'], from: ['asignado'] },
  iniciar:   { roles: ['tecnico'], from: ['asignado'] },
  pendiente: { roles: ['tecnico'], from: ['asignado', 'en_proceso'] },
  reanudar:  { roles: ['tecnico'], from: ['pendiente'] },
  finalizar: { roles: ['tecnico'], from: ['en_proceso'] },
  cerrar:    { roles: STAFF,       from: ['atendido'] },
};
exports.transition = onCall(CALL, async (req) => {
  const action = req.data?.action;
  const rule = FLOW[action];
  if (!rule) throw new HttpsError('invalid-argument', 'Acción inválida.');
  const c = caller(req, rule.roles);
  const id = req.data?.ticketId;
  if (typeof id !== 'string' || !TID.test(id)) throw new HttpsError('invalid-argument', 'ticketId inválido');
  const reason = action === 'pendiente' ? str(req.data?.reason, 'reason', 5, 500) : null;
  const ref = db.doc(`tickets/${id}`);
  await db.runTransaction(async (t) => {
    const s = await t.get(ref);
    if (!s.exists) throw new HttpsError('not-found', 'Ticket no existe.');
    const k = s.data();
    if (c.role === 'tecnico' && k.assignedTo !== c.uid) throw new HttpsError('permission-denied', 'No asignado a ti.');
    if (!rule.from.includes(k.status)) throw new HttpsError('failed-precondition', `No válido desde ${k.status}.`);
    const now = FieldValue.serverTimestamp();
    let upd, visibility = 'cliente';
    switch (action) {
      case 'arribo':
        if (k.arrivalAt) throw new HttpsError('failed-precondition', 'Arribo ya registrado.');
        upd = { arrivalAt: now }; break;
      case 'iniciar':
        if (!k.arrivalAt) throw new HttpsError('failed-precondition', 'Registra el arribo primero.');
        upd = { status: 'en_proceso', startAt: k.startAt || now, pendingReason: null }; break;
      case 'pendiente':
        upd = { status: 'pendiente', prevStatus: k.status, pendingReason: reason }; break;
      case 'reanudar':
        upd = { status: k.prevStatus || 'en_proceso', pendingReason: null }; break;
      case 'finalizar':
        if (!k.ritPath || !k.firmaPath || k.photos.inicio < 1 || k.photos.fin < 1)
          throw new HttpsError('failed-precondition', 'Faltan RIT, firma o fotos de inicio/fin.');
        upd = { status: 'atendido', endAt: now }; break;
      case 'cerrar':
        upd = { status: 'cerrado', closedBy: c.uid, closedAt: now }; break;
    }
    t.update(ref, upd);
    t.set(ref.collection('events').doc(), ev(action, c.uid, reason ? { reason } : {}, visibility));
  });
  return { ok: true };
});

// ---------- adjuntos: fotos, RIT, firma (el archivo ya fue subido a Storage bajo reglas) ----------
const KINDS = {
  foto_inicio:     { dir: 'inicio',     types: ['image/jpeg', 'image/png', 'image/webp'], counter: 'photos.inicio' },
  foto_desarrollo: { dir: 'desarrollo', types: ['image/jpeg', 'image/png', 'image/webp'], counter: 'photos.desarrollo' },
  foto_fin:        { dir: 'fin',        types: ['image/jpeg', 'image/png', 'image/webp'], counter: 'photos.fin' },
  rit:             { dir: 'rit',        types: ['application/pdf'], field: 'ritPath' },
  firma:           { dir: 'firma',      types: ['image/png'],       field: 'firmaPath' },
};
exports.attachFile = onCall(CALL, async (req) => {
  const c = caller(req, ['tecnico']);
  const id = req.data?.ticketId;
  const kind = KINDS[req.data?.kind];
  const path = req.data?.path;
  if (typeof id !== 'string' || !TID.test(id) || !kind || typeof path !== 'string')
    throw new HttpsError('invalid-argument', 'Datos inválidos.');
  if (!new RegExp(`^tickets/${id}/${kind.dir}/[A-Za-z0-9_-]{8,64}\\.(jpg|png|webp|pdf)$`).test(path))
    throw new HttpsError('invalid-argument', 'Ruta inválida.');
  const file = admin.storage().bucket().file(path);
  const [exists] = await file.exists();
  if (!exists) throw new HttpsError('not-found', 'Archivo no subido.');
  const [meta] = await file.getMetadata();
  if (!kind.types.includes(meta.contentType)) throw new HttpsError('invalid-argument', 'Tipo no permitido.');
  const ref = db.doc(`tickets/${id}`);
  await db.runTransaction(async (t) => {
    const s = await t.get(ref);
    const k = s.data();
    if (!s.exists || k.assignedTo !== c.uid || !['en_proceso', 'pendiente'].includes(k.status))
      throw new HttpsError('permission-denied', 'No permitido.');
    t.update(ref, kind.counter ? { [kind.counter]: FieldValue.increment(1) } : { [kind.field]: path });
    t.set(ref.collection('events').doc(), ev('adjunto', c.uid, { kind: req.data.kind, path }));
  });
  return { ok: true };
});

// ---------- roles (solo admin). Cuentas creadas por admin; registro público DESACTIVADO ----------
exports.setRole = onCall(CALL, async (req) => {
  caller(req, ['admin']);
  const uid = str(req.data?.uid, 'uid', 5, 128);
  const role = req.data?.role;
  if (!ROLES.includes(role)) throw new HttpsError('invalid-argument', 'Rol inválido.');
  const clientId = role === 'cliente' ? str(req.data?.clientId, 'clientId', 3, 64) : null;
  await admin.auth().setCustomUserClaims(uid, { role, clientId });
  await admin.auth().revokeRefreshTokens(uid);
  await db.doc(`users/${uid}`).set({ role, clientId, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return { ok: true };
});

// ---------- correo automático al cliente (extensión "Trigger Email" lee /mail) ----------
exports.notifyClient = onDocumentUpdated('tickets/{id}', async (event) => {
  const b = event.data.before.data(), a = event.data.after.data();
  if (b.status === a.status || a.status !== 'atendido') return;
  const f = (ts) => (ts ? ts.toDate().toLocaleString('es-PE', { timeZone: 'America/Lima' }) : '-');
  await db.doc(`mail/${event.params.id}_atendido`).set({   // id fijo = sin duplicados
    to: [a.clientEmail],
    message: {
      subject: `Ticket ${a.code} atendido`,
      html: `<h3>Ticket ${esc(a.code)} – ${esc(a.title)}</h3>
<p>Arribo: ${f(a.arrivalAt)}<br>Inicio: ${f(a.startAt)}<br>Fin: ${f(a.endAt)}</p>
<p>Ingresa al portal para ver trazabilidad, fotos y RIT.</p>`,
    },
  });
});
