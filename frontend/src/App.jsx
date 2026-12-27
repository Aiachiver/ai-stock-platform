import React, { useEffect, useSyncExternalStore } from "react";
import Dashboard from "./pages/Dashboard";
import Login from "./pages/Login";
import { clearAuthToken, clearLegacyAuthStorage, getAuthToken, subscribeAuth } from "./services/authSession";

function App() {
  const token = useSyncExternalStore(subscribeAuth, getAuthToken, () => null);

  useEffect(() => {
    clearLegacyAuthStorage();
    // Browsers can restore a previously authenticated document from the
    // back/forward cache without remounting React. Require sign-in then too.
    const restore = event => { if (event.persisted) clearAuthToken(); };
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  return token ? <Dashboard /> : <Login />;
}

export default App;
