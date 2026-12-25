import { createRoot } from "react-dom/client";
import "../../../docs/brand/tokens.css";
import "./app.css";
import { App } from "./App";

// Without StrictMode: it runs effects twice in development, which would open two sessions per link.
createRoot(document.getElementById("root")!).render(<App />);
