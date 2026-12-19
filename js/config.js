// Configuracion central del sistema (sin secretos privados en frontend)

export const firebaseConfig = {
  apiKey: "AIzaSyDLO9S5SZ2snquAvseqDdRTYd6kkuHq7W4",
  authDomain: "tickets-3e1da.firebaseapp.com",
  projectId: "tickets-3e1da",
  storageBucket: "tickets-3e1da.firebasestorage.app",
  messagingSenderId: "206111120852",
  appId: "1:206111120852:web:a86eee2b474233e725ca41",
  measurementId: "G-DS8QCZ6L4R"
};

export const cloudinaryConfig = {
  // Nota: En subidas unsigned desde frontend se usa cloudName + uploadPreset.
  // Nunca expongas apiSecret en el codigo del navegador.
  cloudName: "ohld3lma",
  uploadPreset: "tickets_unsigned",
  apiKey: "592599376279827",
  folder: "proyecto-tickets"
};

export const emailConfig = {
  // Configuracion opcional de EmailJS para envio automatico sin servidor Blaze
  // Tambien se registra en Firestore (coleccion mail_queue) para Trigger Email / Cloud Functions
  emailjsServiceId: "",
  emailjsTemplateId: "",
  emailjsPublicKey: ""
};

export const ticketConfig = {
  codePrefix: "SL",
  padLength: 5,
  retentionDays: 730 // Minimo 2 anos de almacenamiento garantizado
};

export const authConfig = {
  ownerEmail: "adminnegocio1923@gmail.com"
};

export const STATUS_FLOW = {
  abierto: { label: "Abierto", color: "status-open", order: 1 },
  asignado: { label: "Asignado", color: "status-assigned", order: 2 },
  en_proceso: { label: "En Proceso", color: "status-progress", order: 3 },
  pendiente: { label: "Pendiente", color: "status-pending", order: 4 },
  atendido: { label: "Atendido", color: "status-attended", order: 5 },
  cerrado: { label: "Cerrado", color: "status-closed", order: 6 }
};
