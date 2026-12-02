import { MotionProvider } from "./lib/motion";
import { Agents, Closing, Connects, Footer, Hero, Nav, Suite } from "./components/Home";

export default function App() {
  return (
    <MotionProvider>
      <a className="skip" href="#suite">Skip to the suite</a>
      <Nav />
      <main>
        <Hero />
        <Suite />
        <Connects />
        <Agents />
        <Closing />
      </main>
      <Footer />
    </MotionProvider>
  );
}
