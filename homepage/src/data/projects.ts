// Public showcase data ONLY. Nothing here may contain launch URLs, hostnames, ports, paths or live data.
// Private launch metadata belongs to the Phase 2 portal config, which is served only after server-side auth.

export type Maturity = "production" | "beta" | "prototype" | "planned";
export type ArtKind = "agents" | "aperture" | "network" | "ascii" | "intel" | "globe";

export interface PublicProject {
  id: string;
  title: string;
  category: string;
  maturity: Maturity;
  tagline: string;
  /** One plain-language line for the gallery card. The fuller `summary` appears in the project dialog. */
  blurb: string;
  summary: string;
  capabilities: string[];
  tags: string[];
  art: ArtKind;
  /** Optional authentic image under /public/projects. Absent ⇒ procedural art. Never a stock photo. */
  image?: string;
  /** Bento placement on the 12-column grid (desktop). */
  span: 3 | 4 | 5 | 7 | 8 | 12;
  featured?: boolean;
  /** Shown on the card and in the dialog when the artwork is a stand-in. */
  artNote?: string;
  /** Only set when a safe, public demo exists. None do today. */
  publicDemoUrl?: string;
}

export const MATURITY_LABEL: Record<Maturity, string> = {
  production: "In daily use",
  beta: "Beta",
  prototype: "Prototype",
  planned: "Planned",
};

export const PROJECTS: PublicProject[] = [
  {
    id: "personal-ai-hub",
    title: "Personal AI Hub",
    category: "Agents",
    maturity: "production",
    tagline: "Eleven specialist agents, one orchestrator.",
    blurb: "Everyday requests run on a local model; harder reasoning goes to Claude.",
    summary:
      "A private home for personal agents and workflows. A central orchestrator routes each request to a specialist; everyday inference runs on a local model, and harder reasoning is escalated to Claude.",
    capabilities: [
      "Central orchestrator that hands work to specialist agents",
      "Local-first inference, with Claude for complex reasoning",
      "Permissioned actions with a review queue and audit trail",
    ],
    tags: ["agents", "orchestration", "local-first"],
    art: "agents",
    span: 7,
    featured: true,
  },
  {
    id: "ai-photovault",
    title: "AI PhotoVault",
    category: "Photography",
    maturity: "production",
    tagline: "A photography library that helps me choose.",
    blurb: "Curation and Instagram planning, with your originals kept safe.",
    summary:
      "A library for my photography with intelligent curation and planning for Instagram publishing workflows. Built to keep the originals safe while the thinking happens around them.",
    capabilities: ["Library and intelligent curation", "Instagram planning workflows", "Originals stay put"],
    tags: ["photography", "curation", "library"],
    art: "aperture",
    span: 5,
  },
  {
    id: "second-brain",
    title: "Second Brain",
    category: "Knowledge",
    maturity: "production",
    tagline: "Notes that remember how they connect.",
    blurb: "Plain Markdown in Obsidian, with local AI to search and connect ideas.",
    summary:
      "An Obsidian-based knowledge system where durable knowledge stays as plain Markdown, indexes are rebuildable, and local AI helps search and relate ideas.",
    capabilities: ["Plain-Markdown vault, open in Obsidian", "Local AI search and linking", "Snapshots and recovery procedures"],
    tags: ["knowledge", "obsidian", "research"],
    art: "network",
    span: 7,
  },
  {
    id: "prompt-library",
    title: "Prompt Library",
    category: "Prompts",
    maturity: "production",
    tagline: "Every good prompt, findable.",
    blurb: "Search, favorite and reuse the prompts that already worked.",
    summary: "A searchable collection of reusable prompts with favorites and import/export, so a prompt that worked once can work again.",
    capabilities: ["Search and favorites", "Import and export"],
    tags: ["prompts", "search"],
    art: "ascii",
    span: 5,
  },
  {
    id: "govcon-intelligence",
    title: "GovCon Intelligence",
    category: "Research",
    maturity: "production",
    tagline: "Government contracting, read closely.",
    blurb: "Research and briefings for government contracting. Abstract art only; the data stays private.",
    summary:
      "A research and executive-briefing platform for government contracting. This showcase uses abstract motifs only; the real data stays private.",
    capabilities: ["Research and briefing workflows", "Runs as Agent 11 inside the Hub"],
    tags: ["govcon", "research", "briefings"],
    art: "intel",
    span: 5,
  },
  {
    id: "geofusion",
    title: "GeoFusion",
    category: "Geospatial",
    maturity: "beta",
    tagline: "Many free signals, one map.",
    blurb: "Free public feeds, live aviation and weather, and a trace of how each answer was made.",
    summary:
      "A geospatial intelligence demo that fuses free public feeds, including live aviation and weather overlays, with an AI execution trace that shows how each answer was produced.",
    capabilities: ["Live aviation and weather overlays", "Population, electoral and infrastructure layers", "AI execution trace for every answer"],
    tags: ["geospatial", "osint", "maps"],
    art: "globe",
    span: 7,
  },
];
