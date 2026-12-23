import { STATUS_FLOW } from "./config.js";
import {
  el,
  formatDateTime,
  sanitizeText,
  isSafeAssetUrl,
  getCurrentLocation,
  isValidCoordinates,
  checkLoginRateLimit,
  recordLoginFailure,
  resetLoginFailures,
  startInactivityWatcher
} from "./security.js";
import {
  getCloudinarySettings,
  saveCloudinarySettings,
  uploadToCloudinary,
  dataUrlToPngBlob
} from "./cloudinary-service.js";
import { getEmailSettings, saveEmailSettings, buildTicketEmailPayload, buildGmailComposeUrl } from "./email-service.js";
import {
  loginUser,
  logoutUser,
  observeAuth,
  listUsersByRole,
  adminCreateUser,
  adminUpdateUserRole,
  adminDeleteUser,
  adminDeleteTicket,
  changeOwnPassword,
  createTicket,
  subscribeTickets,
  subscribeTimeline,
  assignTechnician,
  markArrival,
  startAttention,
  setTicketPending,
  resumeAttention,
  finishAttention,
  closeTicket,
  attachTicketPhoto,
  attachTicketRit,
  attachTicketSignature,
  generateAppSyncLink,
  validateAndConsumeAppSyncToken,
  db
} from "./firebase-service.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

// --- Estado global ---
const state = {
  user: null,
  tickets: [],
  users: [],
  selectedTicketId: null,
  unsubTickets: null,
  unsubTimeline: null,
  stopInactivity: null
};

// --- Elementos DOM ---
const loginView = document.getElementById("loginView");
const appShell = document.getElementById("appShell");
const appSyncView = document.getElementById("appSyncView");
const loginForm = document.getElementById("loginForm");
const logoutBtn = document.getElementById("logoutBtn");
const userNameDisplay = document.getElementById("userNameDisplay");
const userRoleBadge = document.getElementById("userRoleBadge");
const searchInput = document.getElementById("searchInput");
const statusFilter = document.getElementById("statusFilter");
const ticketsTableBody = document.getElementById("ticketsTableBody");
const emptyTicketsState = document.getElementById("emptyTicketsState");
const statsGrid = document.getElementById("statsGrid");
const ticketModal = document.getElementById("ticketModal");
const closeModalBtn = document.getElementById("closeModalBtn");
const modalBody = document.getElementById("modalBody");
const modalTicketCode = document.getElementById("modalTicketCode");
const modalTicketStatus = document.getElementById("modalTicketStatus");
const modalRetentionBadge = document.getElementById("modalRetentionBadge");

function showToast(msg, type = "info") {
  const container = document.getElementById("toastContainer");
  const t = el("div", { className: `toast ${type}`, text: msg });
  container.appendChild(t);
  setTimeout(() => t.remove(), 4200);
}

// --- Detectar Modo App Sync ---
const urlParams = new URLSearchParams(window.location.search);
const isAppSyncMode = urlParams.get("mode") === "app-sync";

// --- Autenticacion ---
loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("loginBtn");
  btn.disabled = true;
  try {
    checkLoginRateLimit();
    const email = document.getElementById("loginEmail").value;
    const pass = document.getElementById("loginPassword").value;
    await loginUser(email, pass);
    resetLoginFailures();
    showToast("Sesión iniciada correctamente.", "success");
  } catch (err) {
    if (!err.message.includes("Demasiados intentos")) {
      recordLoginFailure();
    }
    showToast(err.message || "Error al iniciar sesión.", "error");
  } finally {
    btn.disabled = false;
  }
});

logoutBtn.addEventListener("click", async () => {
  if (state.unsubTickets) state.unsubTickets();
  if (state.unsubTimeline) state.unsubTimeline();
  if (state.stopInactivity) state.stopInactivity();
  await logoutUser();
});

observeAuth(async (profile) => {
  state.user = profile;

  if (isAppSyncMode) {
    loginView.classList.add("hidden");
    appShell.classList.add("hidden");
    appSyncView.classList.remove("hidden");
    renderAppSyncMode(profile);
    return;
  }

  if (!profile) {
    if (state.stopInactivity) {
      state.stopInactivity();
      state.stopInactivity = null;
    }
    appShell.classList.add("hidden");
    loginView.classList.remove("hidden");
    return;
  }

  if (state.stopInactivity) state.stopInactivity();
  state.stopInactivity = startInactivityWatcher(async () => {
    showToast("Sesión cerrada por inactividad (30 min).", "error");
    await logoutUser();
  }, 30 * 60 * 1000);

  loginView.classList.add("hidden");
  appShell.classList.remove("hidden");
  userNameDisplay.textContent = profile.name || profile.email;
  userRoleBadge.textContent = profile.role;

  // Mostrar/ocultar elementos solo para admin
  document.querySelectorAll(".admin-only").forEach((node) => {
    node.classList.toggle("hidden", profile.role !== "admin");
  });

  if (state.unsubTickets) state.unsubTickets();
  state.unsubTickets = subscribeTickets(
    profile,
    (tickets) => {
      state.tickets = tickets;
      renderStats();
      renderTicketsTable();
      // Restaurar modal abierto tras recarga movil (por ejemplo al volver de la camara nativa)
      if (!state.selectedTicketId) {
        const savedId = sessionStorage.getItem("tickets_open_modal_id");
        if (savedId) {
          const found = tickets.find((t) => t.id === savedId);
          if (found) openTicketModal(found);
        }
      } else {
        const current = tickets.find((t) => t.id === state.selectedTicketId);
        if (current) renderTicketModal(current);
      }
    },
    (err) => showToast(`Error cargando tickets: ${err.message}`, "error")
  );

  if (profile.role === "admin") {
    await refreshUsersAndDropdowns();
    loadSettingsForms();
  }
});

// --- Navegacion de vistas ---
document.getElementById("mainNav").addEventListener("click", (e) => {
  const btn = e.target.closest(".nav-btn");
  if (!btn) return;
  const targetId = btn.getAttribute("data-view");
  document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
  btn.classList.add("active");
  document.querySelectorAll(".view-section").forEach((sec) => {
    sec.classList.toggle("hidden", sec.id !== targetId);
  });
});

// --- Stats y Tabla de Tickets ---
function renderStats() {
  const counts = {
    total: state.tickets.length,
    abierto: 0,
    en_proceso: 0,
    pendiente: 0,
    atendido: 0,
    cerrado: 0
  };
  for (const t of state.tickets) {
    if (counts[t.status] !== undefined) counts[t.status] += 1;
  }

  statsGrid.replaceChildren(
    statCard("Total Casos", counts.total),
    statCard("Abiertos", counts.abierto),
    statCard("En Proceso", counts.en_proceso),
    statCard("Pendientes", counts.pendiente),
    statCard("Atendidos", counts.atendido),
    statCard("Cerrados", counts.cerrado)
  );
}

function statCard(label, value) {
  return el("div", { className: "stat-card" }, [
    el("div", { className: "stat-label", text: label }),
    el("div", { className: "stat-value", text: String(value) })
  ]);
}

searchInput.addEventListener("input", renderTicketsTable);
statusFilter.addEventListener("change", renderTicketsTable);

function renderTicketsTable() {
  const q = sanitizeText(searchInput.value, 100).toLowerCase();
  const statusVal = statusFilter.value;

  const filtered = state.tickets.filter((t) => {
    if (statusVal !== "all" && t.status !== statusVal) return false;
    if (!q) return true;
    return (
      (t.code || "").toLowerCase().includes(q) ||
      (t.title || "").toLowerCase().includes(q) ||
      (t.clientName || "").toLowerCase().includes(q) ||
      (t.assignedTechName || "").toLowerCase().includes(q)
    );
  });

  ticketsTableBody.replaceChildren();
  emptyTicketsState.classList.toggle("hidden", filtered.length > 0);

  const isAdmin = state.user?.role === "admin";
  for (const ticket of filtered) {
    const st = STATUS_FLOW[ticket.status] || { label: ticket.status, color: "status-open" };
    const actionBtns = [
      el(
        "button",
        {
          type: "button",
          className: "btn btn-outline btn-sm",
          onClick: () => openTicketModal(ticket)
        },
        "Ver / Gestionar"
      )
    ];
    if (isAdmin) {
      actionBtns.push(
        el(
          "button",
          {
            type: "button",
            className: "btn btn-danger btn-sm",
            onClick: () =>
              requestSecureDelete(
                `¿Estás seguro que quieres eliminar el ticket ${ticket.code} ("${ticket.title}")?`,
                async (adminPass) => {
                  await adminDeleteTicket(ticket, adminPass, state.user);
                  if (state.selectedTicketId === ticket.id) closeTicketModal();
                  showToast(`Ticket ${ticket.code} eliminado.`, "success");
                }
              )
          },
          "🗑 Eliminar"
        )
      );
    }

    const row = el("tr", {}, [
      el("td", { "data-label": "Código" }, el("span", { className: "code-pill", text: ticket.code })),
      el("td", { "data-label": "Título / Caso" }, [
        el("div", { style: "font-weight:600;", text: ticket.title }),
        el("div", { className: "muted", text: `Abierto por: ${ticket.openedByName || "—"}` })
      ]),
      el("td", { "data-label": "Cliente", text: ticket.clientName || "—" }),
      el("td", { "data-label": "Técnico", text: ticket.assignedTechName || "Sin asignar" }),
      el("td", { "data-label": "Estado" }, el("span", { className: `status-badge ${st.color}`, text: st.label })),
      el("td", { "data-label": "Arribo / Fin" }, [
        el("div", { className: "muted", text: `Arribo: ${formatDateTime(ticket.arrivalTime)}` }),
        el("div", { className: "muted", text: `Fin: ${formatDateTime(ticket.endTime)}` })
      ]),
      el("td", { "data-label": "Acciones" }, el("div", { className: "action-bar" }, actionBtns))
    ]);
    ticketsTableBody.appendChild(row);
  }
}

// --- Modal de Detalle y Trazabilidad ---
closeModalBtn.addEventListener("click", closeTicketModal);
ticketModal.addEventListener("click", (e) => {
  if (e.target === ticketModal) closeTicketModal();
});

function closeTicketModal() {
  state.selectedTicketId = null;
  sessionStorage.removeItem("tickets_open_modal_id");
  if (state.unsubTimeline) {
    state.unsubTimeline();
    state.unsubTimeline = null;
  }
  ticketModal.classList.add("hidden");
}

function openTicketModal(ticket) {
  state.selectedTicketId = ticket.id;
  sessionStorage.setItem("tickets_open_modal_id", ticket.id);
  renderTicketModal(ticket);
  ticketModal.classList.remove("hidden");
}

function renderTicketModal(ticket) {
  const role = state.user.role;
  const canEditTech = role === "tecnico" || role === "admin";
  const isAdmin = role === "admin";
  const isClosed = ticket.status === "cerrado";

  const st = STATUS_FLOW[ticket.status] || { label: ticket.status, color: "status-open" };
  modalTicketCode.textContent = ticket.code;
  modalTicketStatus.className = `status-badge ${st.color}`;
  modalTicketStatus.textContent = st.label;
  modalRetentionBadge.textContent = `Retención hasta: ${formatDateTime(ticket.retentionUntil)}`;

  modalBody.replaceChildren();

  // 1. Resumen e informacion general
  modalBody.appendChild(
    el("div", { className: "detail-section" }, [
      el("h3", { text: ticket.title }),
      el("p", { className: "muted", text: ticket.description || "Sin descripción adicional." }),
      el("div", { className: "times-grid", style: "margin-top:12px;" }, [
        timeBox("Abierto por", ticket.openedByName || "—"),
        timeBox("Cliente", `${ticket.clientName || "—"} (${ticket.clientEmail || ""})`),
        timeBox("Técnico asignado", ticket.assignedTechName || "Sin asignar"),
        timeBox("Tiempo de arribo", formatDateTime(ticket.arrivalTime)),
        ...(ticket.arrivalLocation && isValidCoordinates(ticket.arrivalLocation)
          ? [
              el("div", { className: "time-box" }, [
                el("div", { className: "label", text: "Ubicación de arribo" }),
                el("a", {
                  className: "gps-link",
                  href: `https://www.google.com/maps?q=${ticket.arrivalLocation.lat},${ticket.arrivalLocation.lng}`,
                  target: "_blank",
                  rel: "noopener noreferrer",
                  text: `📍 ${ticket.arrivalLocation.lat}, ${ticket.arrivalLocation.lng}`
                })
              ])
            ]
          : []),
        timeBox("Inicio de atención", formatDateTime(ticket.startTime)),
        timeBox("Fin de atención", formatDateTime(ticket.endTime)),
        timeBox("Cerrado por", ticket.closedByName ? `${ticket.closedByName} (${formatDateTime(ticket.closedAt)})` : "Pendiente de cierre")
      ])
    ])
  );

  // Motivo de pendiente si aplica
  if (ticket.status === "pendiente" && ticket.pendingReason) {
    modalBody.appendChild(
      el("div", { className: "pending-banner" }, [
        el("strong", { text: "Caso en Pendiente — Motivo registrado: " }),
        el("span", { text: ticket.pendingReason })
      ])
    );
  }

  // Motivo de inicio tardio (+60 min desde arribo)
  if (ticket.lateStartReason) {
    modalBody.appendChild(
      el("div", { className: "late-banner" }, [
        el("strong", {
          text: `Inicio de atención tardío (+${ticket.lateStartMinutes || 60} min desde arribo) — Motivo: `
        }),
        el("span", { text: ticket.lateStartReason })
      ])
    );
  }

  // 2. Acciones de flujo (Tecnico y Admin)
  if ((canEditTech || isAdmin) && !isClosed) {
    const actionsSection = el("div", { className: "detail-section" }, [
      el("h3", { text: "Control de Atención y Estados" })
    ]);
    const bar = el("div", { className: "action-bar" });

    if (canEditTech) {
      if (!ticket.arrivalTime) {
        bar.appendChild(
          actionBtn("📍 Registrar Arribo", "btn-primary", async () => {
            showToast("Obteniendo ubicación GPS de arribo...");
            let loc = null;
            try {
              loc = await getCurrentLocation();
            } catch (geoErr) {
              showToast(geoErr.message, "error");
              return;
            }
            await markArrival(ticket, state.user, loc);
            showToast("Arribo y ubicación registrados.", "success");
          })
        );
        bar.appendChild(
          el("span", {
            className: "muted",
            text: "Primero debes registrar el tiempo de arribo para habilitar el inicio de atención."
          })
        );
      } else if (ticket.status === "abierto" || ticket.status === "asignado") {
        bar.appendChild(
          actionBtn("▶ Iniciar Atención", "btn-primary", async () => {
            const arrivalMs =
              typeof ticket.arrivalTime.toMillis === "function"
                ? ticket.arrivalTime.toMillis()
                : new Date(ticket.arrivalTime).getTime();
            const diffMin = Math.floor((Date.now() - arrivalMs) / 60000);
            let lateReason = "";
            if (diffMin >= 60) {
              const input = window.prompt(
                `Han transcurrido ${diffMin} minutos desde el arribo (+60 min). Indique el motivo del inicio tardío:`
              );
              if (input === null) return;
              lateReason = input;
            }
            await startAttention(ticket, state.user, lateReason);
            showToast("Atención iniciada.", "success");
          })
        );
      }
      if (ticket.status === "en_proceso") {
        bar.appendChild(
          actionBtn("⏸ Poner en Pendiente", "btn-warning", async () => {
            const reason = window.prompt("Indique el motivo del imprevisto para poner en pendiente:");
            if (reason === null) return;
            await setTicketPending(ticket, reason, state.user);
          })
        );
        bar.appendChild(
          actionBtn("✔ Finalizar Atención (Atendido)", "btn-success", async () => {
            const mailRes = await finishAttention(ticket, state.user);
            if (mailRes?.sent) {
              showToast("Atención finalizada y correo enviado al cliente.", "success");
            } else {
              showToast("Atención finalizada. Correo encolado en Firestore.", "success");
            }
          })
        );
      }
      if (ticket.status === "pendiente") {
        bar.appendChild(actionBtn("▶ Reanudar Atención", "btn-primary", () => resumeAttention(ticket, state.user)));
      }
    }

    if (isAdmin) {
      // Asignar tecnico
      const techs = state.users.filter((u) => u.role === "tecnico" && u.active !== false);
      if (techs.length > 0) {
        const sel = el("select", { style: "width:auto; min-width:190px;" }, [
          el("option", { value: "", text: "Reasignar técnico..." }),
          ...techs.map((t) => el("option", { value: t.uid, text: t.name }))
        ]);
        sel.addEventListener("change", async () => {
          const chosen = techs.find((t) => t.uid === sel.value);
          if (!chosen) return;
          await assignTechnician(ticket, chosen, state.user);
          showToast(`Asignado a ${chosen.name}`, "success");
        });
        bar.appendChild(sel);
      }

      if (ticket.status === "atendido") {
        bar.appendChild(
          actionBtn("🔒 Cerrar Ticket (Supervisor)", "btn-danger", async () => {
            const note = window.prompt("Nota de cierre (opcional):", "Cierre conforme.");
            if (note === null) return;
            const mailRes = await closeTicket(ticket, note, state.user);
            if (mailRes?.sent) {
              showToast("Ticket cerrado y correo enviado automáticamente al Gmail del cliente.", "success");
            } else {
              showToast("Ticket cerrado. Abriendo borrador en Gmail para notificar al cliente...", "success");
              if (mailRes?.payload) {
                const gmailUrl = buildGmailComposeUrl(mailRes.payload);
                if (gmailUrl) window.open(gmailUrl, "_blank", "noopener,noreferrer");
              }
            }
          })
        );
      }
    }

    actionsSection.appendChild(bar);
    modalBody.appendChild(actionsSection);
  }

  if (isAdmin) {
    const adminBtns = [];
    if (ticket.status === "cerrado" && ticket.clientEmail) {
      const closedPayload = buildTicketEmailPayload(ticket, {
        fromEmail: state.user.email,
        fromName: state.user.name || "Administrador"
      });
      if (closedPayload) {
        adminBtns.push(
          el(
            "a",
            {
              className: "btn btn-outline btn-sm",
              href: buildGmailComposeUrl(closedPayload),
              target: "_blank",
              rel: "noopener noreferrer"
            },
            "✉ Enviar por Gmail"
          )
        );
      }
    }
    adminBtns.push(
      el(
        "button",
        {
          type: "button",
          className: "btn btn-danger btn-sm",
          onClick: () =>
            requestSecureDelete(
              `¿Estás seguro que quieres eliminar el ticket ${ticket.code} ("${ticket.title}")?`,
              async (adminPass) => {
                await adminDeleteTicket(ticket, adminPass, state.user);
                closeTicketModal();
                showToast(`Ticket ${ticket.code} eliminado.`, "success");
              }
            )
        },
        "🗑 Eliminar Registro"
      )
    );

    modalBody.appendChild(
      el("div", { className: "detail-section", style: "display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;" }, [
        el("span", { className: "muted", text: "Zona de Administración: notificación y eliminación segura." }),
        el("div", { className: "action-bar" }, adminBtns)
      ])
    );
  }

  // 3. Evidencia Fotografica (Inicio, Desarrollo, Fin)
  const photosSection = el("div", { className: "detail-section" }, [
    el("h3", { text: "Evidencia Fotográfica del Trabajo" })
  ]);
  const stagesGrid = el("div", { className: "photos-stages" });
  const stages = [
    { key: "inicio", label: "1. Inicio de trabajos" },
    { key: "desarrollo", label: "2. Desarrollo de trabajos" },
    { key: "fin", label: "3. Finalización del trabajo" }
  ];

  for (const stg of stages) {
    const stageCard = el("div", { className: "stage-card" }, [el("h4", { text: stg.label })]);
    const list = (ticket.photos && ticket.photos[stg.key]) || [];

    if (canEditTech && !isClosed) {
      const handleStageFileUpload = async (file) => {
        if (!file) return;
        try {
          showToast("Obteniendo ubicación GPS del técnico...");
          const location = await getCurrentLocation();
          showToast("Subiendo foto a Cloudinary...");
          const asset = await uploadToCloudinary(file, {
            kind: "image",
            ticketCode: ticket.code,
            stage: stg.key
          });
          await attachTicketPhoto(ticket, stg.key, asset, state.user, location);
          showToast("Foto y ubicación GPS cargadas correctamente.", "success");
        } catch (err) {
          showToast(err.message, "error");
        }
      };

      const fileInput = el("input", {
        type: "file",
        accept: "image/jpeg,image/png,image/webp",
        className: "hidden"
      });
      fileInput.addEventListener("change", async () => {
        const file = fileInput.files[0];
        fileInput.value = "";
        await handleStageFileUpload(file);
      });

      const nativeCamInput = el("input", {
        type: "file",
        accept: "image/*",
        capture: "environment",
        className: "hidden"
      });
      nativeCamInput.addEventListener("change", async () => {
        const file = nativeCamInput.files[0];
        nativeCamInput.value = "";
        await handleStageFileUpload(file);
      });

      const camBtn = el(
        "button",
        {
          type: "button",
          className: "btn btn-primary btn-sm",
          onClick: () => openInAppCamera(stg.label, handleStageFileUpload, () => nativeCamInput.click())
        },
        "📷 Cámara"
      );

      const uploadBtn = el(
        "button",
        {
          type: "button",
          className: "btn btn-outline btn-sm",
          onClick: () => fileInput.click()
        },
        "📁 Archivo"
      );

      stageCard.appendChild(el("div", { className: "action-bar" }, [camBtn, uploadBtn]));
      stageCard.appendChild(fileInput);
      stageCard.appendChild(nativeCamInput);
    }

    const thumbs = el("div", { className: "photo-thumbs" });
    if (list.length === 0) {
      thumbs.appendChild(el("span", { className: "muted", text: "Sin fotos aún." }));
    } else {
      for (const item of list) {
        if (!isSafeAssetUrl(item.url)) continue;
        const cardChildren = [
          el("img", {
            className: "photo-thumb",
            src: item.url,
            alt: stg.label,
            title: `Subida por ${item.uploadedBy || ""}`,
            onClick: () => window.open(item.url, "_blank", "noopener,noreferrer")
          })
        ];
        if (item.location && isValidCoordinates(item.location)) {
          cardChildren.push(
            el("a", {
              className: "gps-link",
              href: `https://www.google.com/maps?q=${item.location.lat},${item.location.lng}`,
              target: "_blank",
              rel: "noopener noreferrer",
              text: `📍 ${item.location.lat}, ${item.location.lng}`
            })
          );
        } else {
          cardChildren.push(el("span", { className: "gps-missing", text: "Sin GPS" }));
        }
        thumbs.appendChild(el("div", { className: "photo-card" }, cardChildren));
      }
    }
    stageCard.appendChild(thumbs);
    stagesGrid.appendChild(stageCard);
  }
  photosSection.appendChild(stagesGrid);
  modalBody.appendChild(photosSection);

  // 4. RIT (Reporte de Intervencion Tecnica) + Firma Digital / App Sync
  const docsSection = el("div", { className: "detail-section grid-2" });

  // RIT Box
  const ritBox = el("div", {}, [el("h3", { text: "RIT (Reporte de Intervención Técnica)" })]);
  if (ticket.ritUrl && isSafeAssetUrl(ticket.ritUrl)) {
    ritBox.appendChild(
      el("p", {}, [
        el("a", {
          href: ticket.ritUrl,
          target: "_blank",
          rel: "noopener noreferrer",
          className: "btn btn-outline btn-sm",
          text: `📄 Ver RIT: ${ticket.ritFilename || "Documento"}`
        })
      ])
    );
  } else {
    ritBox.appendChild(el("p", { className: "muted", text: "No se ha cargado el RIT todavía." }));
  }

  if (canEditTech && !isClosed) {
    const ritInput = el("input", { type: "file", accept: "application/pdf,image/jpeg,image/png,image/webp" });
    ritInput.addEventListener("change", async () => {
      const file = ritInput.files[0];
      if (!file) return;
      try {
        showToast("Subiendo RIT...");
        const asset = await uploadToCloudinary(file, {
          kind: "rit",
          ticketCode: ticket.code,
          stage: "rit"
        });
        await attachTicketRit(ticket, asset, state.user);
        showToast("RIT cargado correctamente.", "success");
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        ritInput.value = "";
      }
    });
    ritBox.appendChild(ritInput);
  }
  docsSection.appendChild(ritBox);

  // Firma Digital + Interfaz App Movil
  const sigBox = el("div", {}, [el("h3", { text: "Firma Digital e Interfaz App" })]);
  if (ticket.signatureUrl && isSafeAssetUrl(ticket.signatureUrl)) {
    sigBox.appendChild(el("img", { className: "sig-preview", src: ticket.signatureUrl, alt: "Firma registrada" }));
    sigBox.appendChild(
      el("p", {
        className: "muted",
        text: `Firmado por: ${ticket.signerName || "—"} (${ticket.signatureSource === "app_sync" ? "App Externa" : "Web"})`
      })
    );
  }

  if (canEditTech && !isClosed) {
    const signerInput = el("input", {
      type: "text",
      placeholder: "Nombre de quien firma (Cliente/Responsable)",
      value: ticket.clientName || ""
    });
    const canvas = el("canvas", { className: "sig-pad", width: "440", height: "160" });
    const pad = initSignaturePad(canvas);

    const sigBtns = el("div", { className: "action-bar", style: "margin-top:8px;" }, [
      el("button", { type: "button", className: "btn btn-outline btn-sm", onClick: () => pad.clear() }, "Limpiar"),
      el(
        "button",
        {
          type: "button",
          className: "btn btn-primary btn-sm",
          onClick: async () => {
            try {
              if (pad.isEmpty()) throw new Error("Dibuja una firma antes de guardar.");
              const blob = dataUrlToPngBlob(canvas.toDataURL("image/png"));
              showToast("Subiendo firma...");
              const asset = await uploadToCloudinary(blob, {
                kind: "image",
                ticketCode: ticket.code,
                stage: "firma"
              });
              await attachTicketSignature(
                ticket,
                { signatureUrl: asset.url, signerName: signerInput.value, source: "web" },
                state.user
              );
              showToast("Firma guardada en el ticket.", "success");
            } catch (err) {
              showToast(err.message, "error");
            }
          }
        },
        "Guardar Firma Web"
      ),
      el(
        "button",
        {
          type: "button",
          className: "btn btn-outline btn-sm",
          onClick: async () => {
            try {
              const { url } = await generateAppSyncLink(ticket, state.user);
              await navigator.clipboard?.writeText(url).catch(() => {});
              window.prompt("Enlace de sincronización para App del Técnico (copiado):", url);
            } catch (err) {
              showToast(err.message, "error");
            }
          }
        },
        "📱 Generar Enlace App Firma"
      )
    ]);

    sigBox.appendChild(signerInput);
    sigBox.appendChild(canvas);
    sigBox.appendChild(sigBtns);
  }
  docsSection.appendChild(sigBox);
  modalBody.appendChild(docsSection);

  // 5. Trazabilidad en Tiempo Real
  const timelineSection = el("div", { className: "detail-section" }, [
    el("h3", { text: "Trazabilidad Completa del Caso" })
  ]);
  const timelineList = el("ul", { className: "timeline-list" }, [
    el("li", { className: "muted", text: "Cargando historial..." })
  ]);
  timelineSection.appendChild(timelineList);
  modalBody.appendChild(timelineSection);

  if (state.unsubTimeline) state.unsubTimeline();
  state.unsubTimeline = subscribeTimeline(ticket.id, (entries) => {
    timelineList.replaceChildren();
    if (entries.length === 0) {
      timelineList.appendChild(el("li", { className: "muted", text: "Sin eventos registrados." }));
      return;
    }
    for (const entry of entries) {
      timelineList.appendChild(
        el("li", { className: "timeline-item" }, [
          el("div", { className: "timeline-head", text: entry.action }),
          el("div", {
            className: "timeline-meta",
            text: `${formatDateTime(entry.timestamp)} · ${entry.actorName || ""} (${entry.actorRole || ""})`
          }),
          el("div", { className: "timeline-detail", text: entry.detail || "" })
        ])
      );
    }
  });
}

function timeBox(label, val) {
  return el("div", { className: "time-box" }, [
    el("div", { className: "label", text: label }),
    el("div", { className: "val", text: val })
  ]);
}

function actionBtn(label, cls, handler) {
  const btn = el("button", { type: "button", className: `btn ${cls} btn-sm`, text: label });
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      await handler();
    } catch (err) {
      showToast(err.message || "Error al ejecutar acción.", "error");
    } finally {
      btn.disabled = false;
    }
  });
  return btn;
}

// --- Canvas Firma Digital ---
function initSignaturePad(canvas) {
  const ctx = canvas.getContext("2d");
  ctx.strokeStyle = "#0f172a";
  ctx.lineWidth = 2.4;
  ctx.lineCap = "round";

  let drawing = false;
  let hasDrawn = false;

  const getPos = (e) => {
    const rect = canvas.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return {
      x: ((clientX - rect.left) / rect.width) * canvas.width,
      y: ((clientY - rect.top) / rect.height) * canvas.height
    };
  };

  const start = (e) => {
    drawing = true;
    hasDrawn = true;
    const p = getPos(e);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  };
  const move = (e) => {
    if (!drawing) return;
    if (e.cancelable) e.preventDefault();
    const p = getPos(e);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  };
  const end = () => {
    drawing = false;
  };

  canvas.addEventListener("mousedown", start);
  canvas.addEventListener("mousemove", move);
  window.addEventListener("mouseup", end);
  canvas.addEventListener("touchstart", start, { passive: false });
  canvas.addEventListener("touchmove", move, { passive: false });
  canvas.addEventListener("touchend", end);

  return {
    clear: () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      hasDrawn = false;
    },
    isEmpty: () => !hasDrawn
  };
}

// --- Modo App Sync (para App Movil Externa) ---
async function renderAppSyncMode(profile) {
  const container = document.getElementById("appSyncContent");
  const subtitle = document.getElementById("appSyncSubtitle");
  const ticketId = urlParams.get("ticketId") || "";
  const code = urlParams.get("code") || "";
  const token = urlParams.get("token") || "";

  container.replaceChildren();

  if (!profile) {
    subtitle.textContent = `Inicia sesión como técnico para sincronizar la firma del ticket ${code}.`;
    const form = el("form", { className: "stack-form" }, [
      el("input", { id: "syncEmail", type: "email", required: "true", placeholder: "Correo del técnico" }),
      el("input", { id: "syncPass", type: "password", required: "true", placeholder: "Contraseña" }),
      el("button", { type: "submit", className: "btn btn-primary" }, "Autenticar App")
    ]);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await loginUser(document.getElementById("syncEmail").value, document.getElementById("syncPass").value);
      } catch (err) {
        showToast(err.message, "error");
      }
    });
    container.appendChild(form);
    return;
  }

  if (profile.role !== "tecnico" && profile.role !== "admin") {
    subtitle.textContent = "Acceso denegado.";
    container.appendChild(el("p", { className: "muted", text: "Solo técnicos o administradores pueden subir firmas desde la app." }));
    return;
  }

  subtitle.textContent = `Ticket ${code} · Técnico: ${profile.name}`;
  const snap = await getDoc(doc(db, "tickets", ticketId));
  if (!snap.exists()) {
    container.appendChild(el("p", { className: "muted", text: "Ticket no encontrado." }));
    return;
  }
  const ticket = { id: snap.id, ...snap.data() };

  const signerInput = el("input", { type: "text", value: ticket.clientName || "", placeholder: "Nombre del firmante" });
  const canvas = el("canvas", { className: "sig-pad", width: "440", height: "180" });
  const pad = initSignaturePad(canvas);

  const submitBtn = el("button", { type: "button", className: "btn btn-success btn-full" }, "Enviar Firma Automática al Ticket");
  submitBtn.addEventListener("click", async () => {
    submitBtn.disabled = true;
    try {
      if (pad.isEmpty()) throw new Error("Por favor capture la firma en el recuadro.");
      if (token) await validateAndConsumeAppSyncToken(token, ticketId);
      const blob = dataUrlToPngBlob(canvas.toDataURL("image/png"));
      const asset = await uploadToCloudinary(blob, { kind: "image", ticketCode: ticket.code, stage: "firma-app" });
      await attachTicketSignature(
        ticket,
        { signatureUrl: asset.url, signerName: signerInput.value, source: "app_sync" },
        profile
      );
      showToast("Firma sincronizada correctamente con el ticket.", "success");
      container.replaceChildren(
        el("div", { className: "pending-banner", style: "background:#dcfce7;border-color:#86efac;color:#166534;" }, [
          el("strong", { text: `✔ Firma sincronizada en ${ticket.code}. ` }),
          el("span", { text: "Ya puedes cerrar esta ventana de la app." })
        ])
      );
    } catch (err) {
      showToast(err.message, "error");
      submitBtn.disabled = false;
    }
  });

  container.appendChild(
    el("div", { className: "stack-form" }, [
      el("label", { text: "Nombre del firmante" }),
      signerInput,
      el("label", { text: "Firma táctil" }),
      canvas,
      el("div", { className: "action-bar" }, [
        el("button", { type: "button", className: "btn btn-outline btn-sm", onClick: () => pad.clear() }, "Limpiar")
      ]),
      submitBtn
    ])
  );
}

// --- Admin: Crear Ticket, Usuarios y Configuracion ---
async function refreshUsersAndDropdowns() {
  state.users = await listUsersByRole();
  const clientSelect = document.getElementById("ticketClientSelect");
  const techSelect = document.getElementById("ticketTechSelect");
  const usersBody = document.getElementById("usersTableBody");

  clientSelect.replaceChildren(el("option", { value: "", text: "Seleccionar cliente..." }));
  techSelect.replaceChildren(el("option", { value: "", text: "Dejar abierto (sin asignar)" }));
  usersBody.replaceChildren();

  for (const u of state.users) {
    if (u.role === "cliente" && u.active !== false) {
      clientSelect.appendChild(el("option", { value: u.uid, text: `${u.name} (${u.email})` }));
    }
    if (u.role === "tecnico" && u.active !== false) {
      techSelect.appendChild(el("option", { value: u.uid, text: `${u.name} (${u.email})` }));
    }

    const toggleBtn = el(
      "button",
      {
        type: "button",
        className: "btn btn-outline btn-sm",
        onClick: async () => {
          await adminUpdateUserRole(u.uid, { role: u.role, active: u.active === false });
          await refreshUsersAndDropdowns();
          showToast("Estado de usuario actualizado.", "success");
        }
      },
      u.active === false ? "Activar" : "Desactivar"
    );

    const userActions = [toggleBtn];
    if (u.uid !== state.user?.uid) {
      userActions.push(
        el(
          "button",
          {
            type: "button",
            className: "btn btn-danger btn-sm",
            onClick: () =>
              requestSecureDelete(
                `¿Estás seguro que quieres eliminar al usuario "${u.name}" (${u.email})?`,
                async (adminPass) => {
                  await adminDeleteUser(u, adminPass, state.user);
                  await refreshUsersAndDropdowns();
                  showToast(`Usuario ${u.email} eliminado.`, "success");
                }
              )
          },
          "🗑"
        )
      );
    }

    usersBody.appendChild(
      el("tr", {}, [
        el("td", { "data-label": "Nombre", text: u.name }),
        el("td", { "data-label": "Correo", text: u.email }),
        el("td", { "data-label": "Rol", text: u.role }),
        el("td", { "data-label": "Acciones" }, el("div", { className: "action-bar" }, userActions))
      ])
    );
  }
}

document.getElementById("createTicketForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const clientUid = document.getElementById("ticketClientSelect").value;
    const techUid = document.getElementById("ticketTechSelect").value;
    const client = state.users.find((u) => u.uid === clientUid);
    const tech = state.users.find((u) => u.uid === techUid);

    const res = await createTicket(
      {
        prefix: document.getElementById("ticketPrefix").value,
        title: document.getElementById("ticketTitle").value,
        description: document.getElementById("ticketDesc").value,
        clientId: client?.uid,
        clientName: client?.name,
        clientEmail: client?.email,
        assignedTechId: tech?.uid || "",
        assignedTechName: tech?.name || ""
      },
      state.user
    );

    e.target.reset();
    showToast(`Ticket ${res.code} creado correctamente.`, "success");
    document.querySelector('[data-view="ticketsView"]').click();
  } catch (err) {
    showToast(err.message, "error");
  }
});

document.getElementById("createUserForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const pass = document.getElementById("newUserPassword").value;
    const confirmPass = document.getElementById("newUserPasswordConfirm").value;
    if (pass !== confirmPass) {
      throw new Error("Las contraseñas no coinciden. Verifica e intenta de nuevo.");
    }
    await adminCreateUser({
      name: document.getElementById("newUserName").value,
      email: document.getElementById("newUserEmail").value,
      password: pass,
      role: document.getElementById("newUserRole").value
    });
    e.target.reset();
    await refreshUsersAndDropdowns();
    showToast("Usuario registrado correctamente.", "success");
  } catch (err) {
    showToast(err.message, "error");
  }
});

// --- Boton Ver / Ocultar Contrasena (ojito) ---
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-toggle-password]");
  if (!btn) return;
  const inputId = btn.getAttribute("data-toggle-password");
  const input = document.getElementById(inputId);
  if (!input) return;
  const isPass = input.type === "password";
  input.type = isPass ? "text" : "password";
  btn.textContent = isPass ? "🙈" : "👁";
});

function loadSettingsForms() {
  const cld = getCloudinarySettings();
  document.getElementById("cfgCloudName").value = cld.cloudName;
  document.getElementById("cfgUploadPreset").value = cld.uploadPreset;

  const eml = getEmailSettings();
  document.getElementById("cfgEmailService").value = eml.serviceId;
  document.getElementById("cfgEmailTemplate").value = eml.templateId;
  document.getElementById("cfgEmailKey").value = eml.publicKey;
}

document.getElementById("cloudinarySettingsForm").addEventListener("submit", (e) => {
  e.preventDefault();
  saveCloudinarySettings({
    cloudName: document.getElementById("cfgCloudName").value,
    uploadPreset: document.getElementById("cfgUploadPreset").value
  });
  showToast("Configuración de Cloudinary guardada.", "success");
});

document.getElementById("emailSettingsForm").addEventListener("submit", (e) => {
  e.preventDefault();
  saveEmailSettings({
    serviceId: document.getElementById("cfgEmailService").value,
    templateId: document.getElementById("cfgEmailTemplate").value,
    publicKey: document.getElementById("cfgEmailKey").value
  });
  showToast("Configuración de correo guardada.", "success");
});

// --- Cambiar Propia Contrasena (Todos los roles) ---
const changePasswordModal = document.getElementById("changePasswordModal");
const changePasswordForm = document.getElementById("changePasswordForm");

document.getElementById("openChangePassBtn").addEventListener("click", () => {
  changePasswordForm.reset();
  changePasswordModal.classList.remove("hidden");
});
document.getElementById("closeChangePassBtn").addEventListener("click", () => {
  changePasswordModal.classList.add("hidden");
});
changePasswordModal.addEventListener("click", (e) => {
  if (e.target === changePasswordModal) changePasswordModal.classList.add("hidden");
});

changePasswordForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = document.getElementById("cpSubmitBtn");
  btn.disabled = true;
  try {
    const cur = document.getElementById("cpCurrent").value;
    const nw = document.getElementById("cpNew").value;
    const conf = document.getElementById("cpConfirm").value;
    if (nw !== conf) throw new Error("La nueva contraseña y su confirmación no coinciden.");
    await changeOwnPassword(cur, nw, state.user);
    changePasswordForm.reset();
    changePasswordModal.classList.add("hidden");
    showToast("Contraseña actualizada correctamente.", "success");
  } catch (err) {
    showToast(err.message || "Error al cambiar la contraseña.", "error");
  } finally {
    btn.disabled = false;
  }
});

// --- Confirmacion Segura en 2 Pasos + Clave Admin ---
const confirmDeleteModal = document.getElementById("confirmDeleteModal");
const deleteStep1 = document.getElementById("deleteStep1");
const deleteStep2Form = document.getElementById("deleteStep2Form");
const deleteConfirmText = document.getElementById("deleteConfirmText");
const deleteAdminPasswordInput = document.getElementById("deleteAdminPassword");
let pendingDeleteAction = null;

function closeDeleteModal() {
  pendingDeleteAction = null;
  deleteStep2Form.reset();
  confirmDeleteModal.classList.add("hidden");
}

function requestSecureDelete(message, onConfirmWithPassword) {
  pendingDeleteAction = onConfirmWithPassword;
  deleteConfirmText.textContent = message;
  deleteStep1.classList.remove("hidden");
  deleteStep2Form.classList.add("hidden");
  deleteAdminPasswordInput.value = "";
  confirmDeleteModal.classList.remove("hidden");
}

document.getElementById("deleteProceedBtn").addEventListener("click", () => {
  deleteStep1.classList.add("hidden");
  deleteStep2Form.classList.remove("hidden");
  deleteAdminPasswordInput.focus();
});

document.getElementById("closeDeleteModalBtn").addEventListener("click", closeDeleteModal);
document.getElementById("deleteCancelBtn1").addEventListener("click", closeDeleteModal);
document.getElementById("deleteCancelBtn2").addEventListener("click", closeDeleteModal);
confirmDeleteModal.addEventListener("click", (e) => {
  if (e.target === confirmDeleteModal) closeDeleteModal();
});

deleteStep2Form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!pendingDeleteAction) return;
  const btn = document.getElementById("deleteConfirmFinalBtn");
  btn.disabled = true;
  try {
    const pass = deleteAdminPasswordInput.value;
    await pendingDeleteAction(pass);
    closeDeleteModal();
  } catch (err) {
    showToast(err.message || "No se pudo eliminar el registro.", "error");
  } finally {
    btn.disabled = false;
  }
});

// --- Camara en Vivo (sin perder avance en movil) ---
const cameraModal = document.getElementById("cameraModal");
const cameraVideo = document.getElementById("cameraVideo");
const cameraCanvas = document.getElementById("cameraCanvas");
const cameraModalTitle = document.getElementById("cameraModalTitle");
const capturePhotoBtn = document.getElementById("capturePhotoBtn");
let cameraStream = null;
let cameraOnCapture = null;

function stopCameraStream() {
  if (cameraStream) {
    cameraStream.getTracks().forEach((t) => t.stop());
    cameraStream = null;
  }
  cameraVideo.srcObject = null;
  cameraModal.classList.add("hidden");
}

document.getElementById("closeCameraBtn").addEventListener("click", stopCameraStream);
cameraModal.addEventListener("click", (e) => {
  if (e.target === cameraModal) stopCameraStream();
});

async function openInAppCamera(stageLabel, onCaptureFile, fallbackNativeClick) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    fallbackNativeClick();
    return;
  }
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" } },
      audio: false
    });
    cameraVideo.srcObject = cameraStream;
    cameraModalTitle.textContent = `📷 Cámara — ${stageLabel}`;
    cameraOnCapture = onCaptureFile;
    cameraModal.classList.remove("hidden");
  } catch {
    // Si el navegador/dispositivo bloquea WebRTC, usar camara nativa (con estado preservado)
    fallbackNativeClick();
  }
}

capturePhotoBtn.addEventListener("click", async () => {
  if (!cameraStream || !cameraOnCapture) return;
  capturePhotoBtn.disabled = true;
  try {
    const w = cameraVideo.videoWidth || 1280;
    const h = cameraVideo.videoHeight || 720;
    cameraCanvas.width = w;
    cameraCanvas.height = h;
    const ctx = cameraCanvas.getContext("2d");
    ctx.drawImage(cameraVideo, 0, 0, w, h);

    const blob = await new Promise((resolve) => cameraCanvas.toBlob(resolve, "image/jpeg", 0.9));
    if (!blob) throw new Error("No se pudo capturar la imagen.");
    const file = new File([blob], `captura-${Date.now()}.jpg`, { type: "image/jpeg" });

    const cb = cameraOnCapture;
    stopCameraStream();
    await cb(file);
  } catch (err) {
    showToast(err.message || "Error al capturar foto.", "error");
  } finally {
    capturePhotoBtn.disabled = false;
  }
});
