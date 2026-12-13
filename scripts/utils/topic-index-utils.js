/**
 * Encode a UTF-8 string to Base64 (MV3 service-worker and Node.js safe).
 *
 * @param {string} str - UTF-8 input string
 * @returns {string} Base64-encoded string
 */
export function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(String(str ?? ""));
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Decode a GitHub Base64 string (which may contain newlines) into UTF-8 text.
 *
 * @param {string} base64 - Base64-encoded string
 * @returns {string} Decoded UTF-8 string
 */
export function base64ToUtf8(base64) {
  const cleaned = String(base64 ?? "").replace(/\s+/g, "");
  if (!cleaned) {
    return "";
  }
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}
