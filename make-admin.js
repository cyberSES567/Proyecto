// Uso (una sola vez, local): GOOGLE_APPLICATION_CREDENTIALS=key.json node scripts/make-admin.js correo@dominio.com
const admin = require('../functions/node_modules/firebase-admin');
admin.initializeApp();
(async () => {
  const u = await admin.auth().getUserByEmail(process.argv[2]);
  await admin.auth().setCustomUserClaims(u.uid, { role: 'admin', clientId: null });
  console.log('Admin asignado a', u.uid);
})();
