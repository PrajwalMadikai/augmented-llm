import ResearchApp from "@/components/research-app";

// Server Component: reads the configured model name (env stays on the server)
// and hands it to the interactive client UI.
export default function Home() {
  return <ResearchApp model={process.env.LLM_MODEL ?? "not configured"} />;
}
