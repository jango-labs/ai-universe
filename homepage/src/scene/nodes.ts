// Static fallback positions (fractions of the hero) for the six project links if canvas is unavailable.
// Order matches PROJECTS and the six clusters in flow.ts.
export interface NodeSlot { projectId: string; fx: number; fy: number; mx: number; my: number }
export const NODE_SLOTS: NodeSlot[] = [
  { projectId: "personal-ai-hub",     fx: 0.52, fy: 0.42, mx: 0.14, my: 0.2 },
  { projectId: "ai-photovault",       fx: 0.6,  fy: 0.3,  mx: 0.3,  my: 0.14 },
  { projectId: "second-brain",        fx: 0.7,  fy: 0.5,  mx: 0.5,  my: 0.24 },
  { projectId: "prompt-library",      fx: 0.8,  fy: 0.36, mx: 0.68, my: 0.18 },
  { projectId: "govcon-intelligence", fx: 0.86, fy: 0.58, mx: 0.82, my: 0.3 },
  { projectId: "geofusion",           fx: 0.92, fy: 0.4,  mx: 0.9,  my: 0.2 },
];
