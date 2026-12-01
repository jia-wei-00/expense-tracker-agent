import { z } from "zod";

/** A `feature_flags.value` object, e.g. `{"gallery": false, "mic": true}`. */
export const featureFlagValueSchema = z.record(z.string(), z.unknown());
