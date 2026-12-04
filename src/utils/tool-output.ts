import { sortKeys, toJson } from "@/utils/json";

/** Best-effort human-readable message from an unknown thrown value. */
export const toMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * A tool result as the model sees it, keys sorted. Replayed history comes from
 * `chat_message` (`jsonb`, which reorders keys), and the provider's prompt
 * cache misses once an earlier tool result's text changes, so the live run
 * and every replay must render the same text.
 */
export const toModelOutput = ({ output }: { output: unknown }) => ({
  type: "json" as const,
  value: sortKeys(toJson(output)),
});

/**
 * Runs a tool body and turns a thrown error (network, client) into the
 * `{ ok: false, error }` envelope, so no `execute` path ends in a bare throw.
 */
export const withEnvelope = async <R>(
  run: () => Promise<R>,
): Promise<R | { ok: false; error: string }> => {
  try {
    return await run();
  } catch (error) {
    return { ok: false, error: toMessage(error) };
  }
};
