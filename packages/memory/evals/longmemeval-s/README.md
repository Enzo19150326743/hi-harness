# LongMemEval_S Evaluation Harness

Reproducible 7-arm evaluation suite for `@hh/memory` on [LongMemEval](https://github.com/xiaowu0162/LongMemEval) (`longmemeval_s_cleaned.json`), supporting both:

- **End-to-end `codex-cli` Agent Reader** (`--reader codex`, default): simulates `hi-harness` product memory reading via `<system-reminder><memory source="recall">` pre-injection (`apps/runtime-service/src/bootstrap/memory/memory-context.ts` format) **plus** live `memory_search` and `memory_get` MCP tools (`packages/memory-access/src/index.ts` contract) backed by the question's isolated SQLite store.
- **Fixed-context OpenAI Reader** (`--reader openai`): single-turn Reader (`gpt-4.1-2025-04-14`, `temperature=0`) for pure retrieval-budget comparisons without multi-turn tool calls.

See the [20-question paired ablation](ablation/README.md) for product retrieval with raw sessions, generated notes, two graph sources and per-query costs. Its frozen summary runs offline.

## Control Arms

| Arm                 | Index Content                  | Retrieval / Gate                                                                                          | Reader Context                                                      |
| ------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `arm1_no_memory`    | None                           | None                                                                                                      | Question + `question_date` only                                     |
| `arm2_full_context` | None                           | None                                                                                                      | Full chronological `haystack_sessions` (~104k tokens)               |
| `arm3_bm25`         | Raw sessions                   | Official `BM25Okapi` (top sessions, ≤12k chars)                                                           | Retrieved sessions                                                  |
| `arm4_raw_hybrid`   | Raw session chunks             | `hybrid` (keyword + vector), `includeGraph: false`, `disableAgeWeight: true`, `maxContentChars: 12000`    | Pre-recall + `memory_search` / `memory_get`                         |
| `arm5_gen_nograph`  | Raw + `memory.organize@1.19.0` | `hybrid`, `includeGraph: false`, `disableAgeWeight: true`, `maxContentChars: 12000`                       | Pre-recall + `memory_search` / `memory_get`                         |
| `arm6_gen_graph`    | Arm 5 + graph facts            | `hybrid`, `includeGraph: 'stored'`, `disableAgeWeight: true`, `maxContentChars: 12000`                    | Pre-recall + `memory_search` / `memory_get`                         |
| `arm7_product`      | Arm 6                          | `hybrid`, `includeGraph: 'stored'`, `rerank: true` (JEV `>0.7` + Top3 + dedup), `disableAgeWeight: false` | Product `<memory source="recall">` + `memory_search` / `memory_get` |

## Smaller Stratified Subsets

Official LongMemEval only ships 500-question files (`_s`, `_m`, `_oracle`). Use `sample.py` to generate smaller stratified subsets (`seed=42`, covering all 7 strata: `single-session-user`, `single-session-assistant`, `single-session-preference`, `multi-session`, `temporal-reasoning`, `knowledge-update`, and `*_abs` abstention):

- `probe10-ids.json` (frozen 10 questions, ~1.03M raw tokens)
- `python3 sample.py --in_file <longmemeval_s_cleaned.json> --n 20 --out_dir ./local` (recommended compact 20-question set)

## Usage

```bash
# 1. Sample & run offline BM25 baseline ($0)
python3 packages/memory/evals/longmemeval-s/sample.py \
  --in_file /path/to/longmemeval_s_cleaned.json \
  --n 10 \
  --out_dir packages/memory/evals/longmemeval-s/local

# 2. Run 7-arm evaluation (codex-cli for memory.organize + end-to-end Reader; OpenAI API for embeddings/graph/JEV)
OPENAI_API_KEY=... node packages/memory/evals/longmemeval-s/run.mjs \
  --data packages/memory/evals/longmemeval-s/local/probe10_data.json \
  --bm25 packages/memory/evals/longmemeval-s/local/probe10_bm25.json \
  --out packages/memory/evals/longmemeval-s/local/run_probe10 \
  --reader codex \
  --repeats 3

# 3. Grade with official LongMemEval evaluate_qa.py (gpt-4o) & summarize
OPENAI_API_KEY=... python3 packages/memory/evals/longmemeval-s/summarize.py \
  --lme_dir /path/to/LongMemEval \
  --ref packages/memory/evals/longmemeval-s/local/probe10_data.json \
  --run_dir packages/memory/evals/longmemeval-s/local/run_probe10
```
