import { APPROVAL_CARD_FEATURE, GATED_WRITE_TOOLS } from "@/constants/ai";

/** Parses the `X-Client-Features` header: comma-separated, trimmed, lower-case. */
export const parseClientFeatures = (
  header: string | undefined,
): ReadonlySet<string> =>
  new Set(
    (header ?? "")
      .split(",")
      .map((token) => token.trim().toLowerCase())
      .filter((token) => token !== ""),
  );

/**
 * The tool names to offer the model. The gated write tools need a client that
 * can render approval cards; every other tool is always offered.
 */
export const offeredToolNames = (
  all: readonly string[],
  features: ReadonlySet<string>,
): string[] => {
  const gated: readonly string[] = GATED_WRITE_TOOLS;
  if (features.has(APPROVAL_CARD_FEATURE)) return [...all];
  return all.filter((name) => !gated.includes(name));
};
