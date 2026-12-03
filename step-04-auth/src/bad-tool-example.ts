import { z } from "zod";

// Deliberately weak on purpose. This tool is NOT registered on the server; it
// exists only to contrast with the notes tools. See tool-design-comparison.md.
// `data: z.any()` is the point: a loose schema lets any input through, so the
// model has no guardrail and bad calls fail late instead of being prevented.
export const badNoteTool = {
  name: "note",
  description: "Does stuff with notes.",
  inputSchema: z.object({
    data: z.any(),
    action: z.string(),
  }),
};
