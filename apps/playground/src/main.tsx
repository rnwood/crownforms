import { createRoot } from "react-dom/client";
import "govuk-frontend/dist/govuk/govuk-frontend.min.css";
import "@crownforms/renderer/styles.css";
import "./playground.css";
import App from "./App";

const container = document.getElementById("root");
if (!container) throw new Error("Playground root element was not found.");

createRoot(container).render(<App />);
