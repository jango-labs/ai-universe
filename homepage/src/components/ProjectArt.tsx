import type { ArtKind } from "../data/projects";
import HubArt from "./art/HubArt";
import NetworkArt from "./art/NetworkArt";
import GlobeArt from "./art/GlobeArt";
import PromptArt from "./art/PromptArt";
import PhotoArt from "./art/PhotoArt";
import IntelArt from "./art/IntelArt";

// Procedural card artwork. All decorative (aria-hidden); no real data, no remote assets.
export default function ProjectArt({ kind }: { kind: ArtKind }) {
  const art = { agents: <HubArt />, aperture: <PhotoArt />, network: <NetworkArt />, ascii: <PromptArt />, intel: <IntelArt />, globe: <GlobeArt /> }[kind];
  return <div className={`art art-${kind}`} aria-hidden="true">{art}</div>;
}
