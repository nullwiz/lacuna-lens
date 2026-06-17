import { env, pipeline } from "@huggingface/transformers";

env.allowLocalModels = false;
env.useBrowserCache = true;

const DEFAULT_MODEL = "Xenova/all-MiniLM-L6-v2";
let extractorPromise = null;

export async function embedQuestion(text, model = DEFAULT_MODEL) {
  const value = String(text || "").trim();
  if (!value) throw new Error("Question is empty.");
  if (!extractorPromise) {
    extractorPromise = pipeline("feature-extraction", model);
  }
  const extractor = await extractorPromise;
  const output = await extractor(value, { pooling: "mean", normalize: true });
  return Array.from(output.data, Number);
}

export { DEFAULT_MODEL };
