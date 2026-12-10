#!/usr/bin/env node
/**
 * Regenerates src/shared/ai-models.json: every file Veyra may download for an AI feature,
 * pinned to a Hugging Face commit with its size and SHA-256. Run it after changing MODELS
 * below; the app never downloads anything that is not listed in the generated file.
 *
 *   node scripts/model-catalog.mjs
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// id, Hugging Face repo, files to fetch (transformers.js layout keeps its folder names).
const MODELS = [
  { id: 'whisper-base', repo: 'onnx-community/whisper-base_timestamped', files: ['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx'] },
  { id: 'whisper-small', repo: 'onnx-community/whisper-small_timestamped', files: ['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx'] },
  { id: 'whisper-turbo', repo: 'onnx-community/whisper-large-v3-turbo_timestamped', files: ['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/encoder_model_q4f16.onnx', 'onnx/decoder_model_merged_q4f16.onnx'] },
  { id: 'slimsam', repo: 'Xenova/slimsam-77-uniform', files: ['config.json', 'preprocessor_config.json', 'onnx/vision_encoder_quantized.onnx', 'onnx/prompt_encoder_mask_decoder_quantized.onnx'] },
  { id: 'modnet', repo: 'Xenova/modnet', files: ['config.json', 'preprocessor_config.json', 'onnx/model_quantized.onnx'] },
  { id: 'birefnet-lite', repo: 'onnx-community/BiRefNet_lite-ONNX', files: ['config.json', 'preprocessor_config.json', 'onnx/model_fp16.onnx'] },
  { id: 'migan', repo: 'anyisalin/migan-onnx', files: ['onnx/migan_pipeline.onnx'] },
  { id: 'lama', repo: 'opencv/inpainting_lama', files: ['inpainting_lama_2025jan.onnx'] },
  { id: 'realesrgan-x4', repo: 'TheGuy444/Real-ESRGAN-ONNX', files: ['onnx/model.onnx', 'onnx/model.data'] },
  { id: 'depth-small', repo: 'onnx-community/depth-anything-v2-small', files: ['config.json', 'preprocessor_config.json', 'onnx/model_quantized.onnx'] },
];

async function json(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

const out = {};
for (const m of MODELS) {
  const info = await json(`https://huggingface.co/api/models/${m.repo}`);
  const tree = await json(`https://huggingface.co/api/models/${m.repo}/tree/${info.sha}?recursive=true`);
  const byPath = new Map(tree.map((f) => [f.path, f]));
  const files = [];
  for (const path of m.files) {
    const f = byPath.get(path);
    if (!f) throw new Error(`${m.repo} has no ${path}`);
    let sha256 = f.lfs?.oid;
    if (!sha256) {
      // Small files are stored in git, not LFS: hash the bytes.
      const r = await fetch(`https://huggingface.co/${m.repo}/resolve/${info.sha}/${path}`);
      if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
      sha256 = createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex');
    }
    files.push({ path, size: f.lfs?.size ?? f.size, sha256 });
  }
  out[m.id] = { repo: m.repo, revision: info.sha, files };
  console.log(`${m.id}: ${(files.reduce((a, f) => a + f.size, 0) / 1e6).toFixed(1)} MB`);
}
writeFileSync(join(ROOT, 'src/shared/ai-models.json'), `${JSON.stringify(out, null, 1)}\n`);
