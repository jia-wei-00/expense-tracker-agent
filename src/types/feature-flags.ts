import type { z } from "zod";
import type { featureFlagValueSchema } from "@/schemas/feature-flags";

/** One `feature_flags.value`: flag name → setting. */
export type TFeatureFlagValue = z.infer<typeof featureFlagValueSchema>;

/** Chat inputs the `chat_assistant` row can switch off. */
export type TChatAssistantFlags = {
  gallery: boolean;
  camera: boolean;
  mic: boolean;
};
