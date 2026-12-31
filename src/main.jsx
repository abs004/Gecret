import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import LiveBackground from "./components/LiveBackground.jsx";
import { captureInstallPrompt, clearInstallPrompt } from "./lib/installPrompt.js";
import "./styles.css";

// Capture the install prompt before the lazy inbox chunk loads so an early event is
// not lost. Only the inbox renders install UI; sender pages never show it.
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  captureInstallPrompt(event);
});
window.addEventListener("appinstalled", clearInstallPrompt);

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <LiveBackground />
    <App />
  </StrictMode>,
);
