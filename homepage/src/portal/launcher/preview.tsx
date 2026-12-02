import { createRoot } from "react-dom/client";
import Launcher, { type Avail, type LauncherApp } from "./Launcher";

// Synthetic metadata and placeholder destinations only. Nothing here is real, private or connected to the gateway.
const P = "https://example.invalid/";
const APPS: LauncherApp[] = [
  { id: "hub", title: "Personal AI Hub", blurb: "Eleven agents for the day.", mark: "agents", launchUrl: P + "hub", appAuth: "Device pairing with a one-time code shown on the Mac; approvals need the Mac." },
  { id: "photo", title: "AI PhotoVault", blurb: "Your photography library.", mark: "aperture", launchUrl: P + "photo", appAuth: "Own sign-in with password and two-step verification." },
  { id: "brain", title: "Second Brain", blurb: "Notes that connect.", mark: "network", launchUrl: P + "brain", appAuth: "Own sign-in screen with a PIN; tailnet-only access." },
  { id: "prompts", title: "Prompt Library", blurb: "Every good prompt, findable.", mark: "ascii", launchUrl: P + "prompts", appAuth: "No sign-in of its own: protected only by tailnet access. The gateway login does not add protection here." },
  { id: "govcon", title: "GovCon Intelligence", blurb: "Federal contracting, read closely.", mark: "intel", launchUrl: P + "govcon", appAuth: "Opens inside Personal AI Hub (GovCon tab) and uses the Hub's device pairing. The standalone app is not published on the tailnet (removed on purpose 2026-10-15)." },
  { id: "geo", title: "GeoFusion AI", blurb: "Many signals, one map.", mark: "globe", launchUrl: P + "geo", appAuth: "No sign-in of its own: protected only by tailnet access." },
];
const q = new URLSearchParams(location.search);
const status: Record<string, Avail> = Object.fromEntries(APPS.map((a) => [a.id, "available" as Avail]));
if (q.get("demo") === "mixed") { status.geo = "unreachable"; status.govcon = "not-configured"; APPS[4] = { ...APPS[4], launchUrl: undefined }; }

createRoot(document.getElementById("root")!).render(
  <Launcher apps={APPS} status={status} checked="08:41" username="owner" onSignOut={() => alert("Preview: sign out")} homeHref="#" />,
);
