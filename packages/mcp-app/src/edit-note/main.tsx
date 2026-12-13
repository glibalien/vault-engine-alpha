/**
 * Iframe entry for the edit-note MCP App UI (#802): the shared NoteEditor from @vault/viz-ui, given
 * the note the tool call names. Mount sequence as query-nodes': assign handlers, connectHost,
 * read the target from ontoolinput, ignore ontoolresult (always fresh: the editor reads the note
 * itself and saves through update-node), render.
 */
import { createRoot } from "react-dom/client";
import { NoteEditor, VizClientProvider } from "@vault/viz-ui";
import "@vault/viz-ui/styles.css";
import "../shared/tokens.css";
import { createHostApp, connectHost } from "../shared/host.js";
import { targetFromToolInput, type EditNoteTarget } from "./target-from-input.js";

const app = createHostApp({ name: "vault-engine edit-note UI", version: "1.0.0" });

/** Plain-DOM fatal renderer — must work even when React never mounts. */
function renderFatal(message: string): void {
  const root = document.getElementById("root");
  if (root) root.textContent = `edit-note UI: ${message}`;
}

async function main(): Promise<void> {
  const seeded = new Promise<EditNoteTarget>((resolve, reject) => {
    app.ontoolinput = (params) => {
      const target = targetFromToolInput(params.arguments ?? {});
      if (target) resolve(target);
      else reject(new Error("the tool call names no note (node_id, file_path or title)"));
    };
  });
  // Always fresh: the editor reads the note itself.
  app.ontoolresult = () => { /* intentionally ignored */ };
  app.ontoolcancelled = (params) => {
    console.info("[edit-note-ui] Tool call cancelled:", params.reason);
  };

  await connectHost(app);
  const target = await Promise.race([
    seeded,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("no tool input received from host after 10s")), 10_000),
    ),
  ]);

  createRoot(document.getElementById("root")!).render(
    <VizClientProvider call={app.callServerTool.bind(app)}>
      <NoteEditor target={target} />
    </VizClientProvider>,
  );
}

main().catch((err: unknown) => {
  renderFatal(err instanceof Error ? err.message : String(err));
});
