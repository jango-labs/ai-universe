import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "@fontsource-variable/inter-tight";
import "./portal.css";
import Portal from "./Portal";

createRoot(document.getElementById("root")!).render(<StrictMode><Portal /></StrictMode>);
