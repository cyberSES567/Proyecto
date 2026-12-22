import { cloudinaryConfig } from "./config.js";
import { validateUploadFile, validateFileMagicBytes, isSafeAssetUrl } from "./security.js";

const STORAGE_KEY = "tickets_cloudinary_override";

export function getCloudinarySettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        cloudName: parsed.cloudName || cloudinaryConfig.cloudName,
        uploadPreset: parsed.uploadPreset || cloudinaryConfig.uploadPreset,
        folder: parsed.folder || cloudinaryConfig.folder
      };
    }
  } catch {
    // Ignorar error de localStorage
  }
  return {
    cloudName: cloudinaryConfig.cloudName,
    uploadPreset: cloudinaryConfig.uploadPreset,
    folder: cloudinaryConfig.folder
  };
}

export function saveCloudinarySettings({ cloudName, uploadPreset }) {
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      cloudName: String(cloudName || "").trim(),
      uploadPreset: String(uploadPreset || "").trim(),
      folder: cloudinaryConfig.folder
    })
  );
}

/**
 * Sube una imagen, firma PNG o documento RIT a Cloudinary (Unsigned Upload).
 */
export async function uploadToCloudinary(fileOrBlob, { kind = "image", ticketCode = "general", stage = "general" } = {}) {
  validateUploadFile(fileOrBlob, kind);
  await validateFileMagicBytes(fileOrBlob, kind);

  const { cloudName, uploadPreset, folder } = getCloudinarySettings();
  if (!cloudName || !uploadPreset) {
    throw new Error("Falta configurar Cloud Name o Upload Preset de Cloudinary.");
  }

  const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/auto/upload`;
  const formData = new FormData();
  formData.append("file", fileOrBlob);
  formData.append("upload_preset", uploadPreset);
  formData.append("folder", `${folder}/${ticketCode}/${stage}`);
  formData.append("tags", `${ticketCode},${stage},${kind}`);

  const response = await fetch(endpoint, {
    method: "POST",
    body: formData
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new Error(`Error al subir a Cloudinary (${response.status}): ${errText || response.statusText}`);
  }

  const data = await response.json();
  if (!isSafeAssetUrl(data.secure_url)) {
    throw new Error("La URL devuelta por Cloudinary no paso la validacion de seguridad.");
  }

  return {
    url: data.secure_url,
    publicId: data.public_id,
    format: data.format,
    bytes: data.bytes,
    originalFilename: data.original_filename || stage
  };
}

/**
 * Convierte un DataURL (canvas de firma) a Blob PNG seguro.
 */
export function dataUrlToPngBlob(dataUrl) {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/png;base64,")) {
    throw new Error("Formato de firma invalido.");
  }
  const base64 = dataUrl.split(",")[1];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: "image/png" });
}
