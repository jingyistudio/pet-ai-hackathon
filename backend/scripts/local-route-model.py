"""Offline inference for a prepared Qwen checkpoint; input consists of public route rules only."""
import json
import sys
from pathlib import Path

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer

sys.stdout.reconfigure(encoding="utf-8")
checkpoint, system, user = sys.argv[1:]
cuda = torch.cuda.is_available() and torch.cuda.mem_get_info()[0] > 1_800_000_000
device = "cuda" if cuda else "cpu"
if not cuda:
    torch.set_num_threads(min(4, torch.get_num_threads()))
tokenizer = AutoTokenizer.from_pretrained(checkpoint, local_files_only=True)
model = AutoModelForCausalLM.from_pretrained(
    checkpoint, local_files_only=True, use_safetensors=True,
    torch_dtype=torch.float16 if cuda else torch.float32,
).to(device).eval()
messages = [{"role": "system", "content": system}, {"role": "user", "content": user}]
inputs = tokenizer.apply_chat_template(messages, add_generation_prompt=True, return_tensors="pt").to(device)
with torch.inference_mode():
    output = model.generate(inputs, attention_mask=torch.ones_like(inputs), do_sample=False, max_new_tokens=125)
answer = tokenizer.decode(output[0, inputs.shape[1]:], skip_special_tokens=True).strip()
if not answer:
    raise ValueError("Empty model output")
print(json.dumps({"text": answer, "model": Path(checkpoint).resolve().name}, ensure_ascii=False))
