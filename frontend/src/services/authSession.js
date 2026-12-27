// Authentication is deliberately scoped to the current loaded document.
// A navigation, reload, new tab or restored page requires a fresh sign-in.
// Paper wallets and display preferences remain in their existing storage keys.
let token = null;
let revision = 0;
const listeners = new Set();

export const getAuthToken = () => token;
export const getAuthRevision = () => revision;

export function clearLegacyAuthStorage() {
  for (const storageName of ["localStorage", "sessionStorage"]) {
    try { window[storageName].removeItem("token"); }
    catch { /* Private browsing or restricted storage must not bypass sign-in. */ }
  }
}

function publish() {
  for (const listener of listeners) listener();
}

export function subscribeAuth(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setAuthToken(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("The server did not provide a valid session token.");
  }
  clearLegacyAuthStorage();
  token = value;
  revision += 1;
  publish();
}

export function clearAuthToken(expectedRevision) {
  // A late 401 from an earlier request must not terminate a newer sign-in.
  if (expectedRevision !== undefined && expectedRevision !== revision) return;
  clearLegacyAuthStorage();
  if (token === null) return;
  token = null;
  revision += 1;
  publish();
}
