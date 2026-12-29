import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import LiveBackground from "./components/LiveBackground.jsx";
import "./styles.css";

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <LiveBackground />
    <App />
  </StrictMode>,
);
