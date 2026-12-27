import axios from "axios";
import { getAuthToken, getAuthRevision, clearAuthToken } from "./authSession";

// Vite exposes REACT_APP_* for backward compatibility and VITE_* for new deployments.
// Preview origins are protected and are not necessarily allowed by the Render CORS policy.
// Route preview REST requests through the same-origin rewrite in vercel.json.
// Keep the absolute backend URL separate for WebSocket connections and local development.
export function resolveRestApiBase(hostname, backendUrl) {
  return /^ai-stock-platform-[a-z0-9-]+-suraj13\.vercel\.app$/i.test(hostname)
    ? "/api"
    : backendUrl;
}

const hostname = typeof window === "undefined" ? "" : window.location.hostname;
const configuredApiUrl =
  import.meta.env.REACT_APP_API_URL ||
  import.meta.env.VITE_API_URL ||
  (resolveRestApiBase(hostname, "") === "/api"
    ? "https://tradesight-ai-backend.onrender.com"
    : "http://127.0.0.1:8000");

export const API_BASE_URL = configuredApiUrl.replace(/\/$/, "");

const API = axios.create({
  baseURL: resolveRestApiBase(hostname, API_BASE_URL),
  timeout: 30000,
  headers: { Accept: "application/json" },
});

API.interceptors.request.use((config) => {
  const token = getAuthToken();
  if (token) {
    config.headers = config.headers || {};
    config.headers.Authorization = `Bearer ${token}`;
    config.tradeSightAuthRevision = getAuthRevision();
  }
  return config;
});

API.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401 && error.config?.tradeSightAuthRevision !== undefined) {
      clearAuthToken(error.config.tradeSightAuthRevision);
    }
    return Promise.reject(error);
  }
);

export default API;
