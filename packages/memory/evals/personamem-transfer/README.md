# When do profiles help history retrieval?

[中文阶段报告、案例和实验设置](README.zh-CN.md)

We tested whether a profile can connect a new question to an earlier preference that history search misses. This directory records an evaluation. It does not change Runtime defaults, generation schedules, or user data.

## Decision

- Keep history search as the baseline. On ordinary questions, history raised Pass@1 from 11.11% to 46.91% in development and from 16.44% to 37.67% on fresh users.
- Test adding profiles for the user's own preferences. On 45 held-out cross-topic questions, the combination gained four answers per repeat over history. On all 105 questions it lost half an answer on average. Check ownership and withdrawal before expanding use.
- Retain 20 new exchanges per write as a cost comparison point. Shorter batches covered more targets. The updated prompt produced more profile records, with little change in answer quality on its own.

| PersonaMem-v2 slice                  | No memory | History | Profile |   Both | Both less history |
| ------------------------------------ | --------: | ------: | ------: | -----: | ----------------: |
| Development, ordinary (81)           |    11.11% |  46.91% |  35.19% | 54.94% |          +8.02 pp |
| Holdout, ordinary (73)               |    16.44% |  37.67% |  32.88% | 39.73% |          +2.05 pp |
| Development, self across topics (57) |        0% |  46.49% |  29.82% | 53.51% |          +7.02 pp |
| Holdout, self across topics (45)     |        0% |  32.22% |  35.56% | 41.11% |          +8.89 pp |
| Development, all (121)               |    26.03% |  44.21% |  36.36% | 49.59% |          +5.37 pp |
| Holdout, all (105)                   |    30.95% |  41.43% |  30.95% | 40.95% |          −0.48 pp |

The relative order of profile alone and history alone reversed across the two cross-topic slices. The holdout gain on ordinary self questions (+3.5 answers) was offset by other people's preferences (−2), forgetting (−2) and sensitive questions (unchanged). In question 1664 a brewing preference helped connect coffee to a hands-on morning routine. In 1722 the model abandoned the correct quiet-hours option after seeing unrelated profile material. The cross-topic slice has only five users. The added profiles also cost an extra 779 input tokens per question on average. A fixed-budget comparison is still needed.

## Reproduce the results

From this directory, run with standard 64-bit CPython 3.11 or later, assertions enabled. No network, dependencies, or credentials are needed to score the recorded predictions.

```sh
python3 summarize.py
```

The script prints the two single-attempt counts, mean Pass@1, paired gains and losses, input overhead, generation coverage and usage. For example, the 45 held-out questions yield 14 and 15 correct with history versus 18 and 19 with both. Both repeats gained five and lost one. Changes in both repeats are listed by zero-based benchmark row.

Optionally verify every selected ID, persona, slice and shuffled gold letter against the [pinned public text benchmark](https://huggingface.co/datasets/bowen-upenn/PersonaMem-v2/tree/ed956dea41521fc4499acbc63f966e0fd3c053ba/benchmark/text). The verifier checks the file SHA-256 before reading it.

```sh
curl -fL https://huggingface.co/datasets/bowen-upenn/PersonaMem-v2/resolve/ed956dea41521fc4499acbc63f966e0fd3c053ba/benchmark/text/benchmark.csv -o /tmp/personamem-v2-benchmark.csv
PYTHONHASHSEED=0 python3 verify_dataset.py /tmp/personamem-v2-benchmark.csv
```

The public records reproduce the reported numbers from fixed predictions, labels and usage. They do not rerun model inference or the semantic judge. The source conversation text, generated personal material, embeddings and request logs stay out of Git. Owners of the original experiment archive can regenerate the records with `python3 export.py /path/to/personamem-v2 /tmp/personamem-export`. The [prompt snapshots](prompts/) contain the actual generation instructions and output schemas before the input payload, excluding retries.

### Retrieval controls

Use the 32k histories linked from the official CSV. Sort persona IDs by the SHA-256 of `hh-pm-v2-20261204:` followed by the ID. Skip the first five pilot users. Positions 6–10 form development (599 exchanges), 11–15 form the holdout (587). Keep all questions. Exclude forgetting and sensitive cases for the ordinary slice. For cross-topic, additionally require self and different nonempty topic labels after case and whitespace normalization. This is a proxy for transfer. The development cross-topic cut is retrospective. No hand-written questions enter either set.

Build one store per user from history alone, one conversation ID, 20 new exchanges at a time, with separate write and delete decisions. Keep the last partial batch. One holdout batch failed validation after six attempts and all questions were retained. Retrieve using only the question. History uses BM25 and 512-dimensional text-embedding-3-small, reciprocal rank fusion (one-based rank plus 10), top 50, then GPT-4.1 reranking and eight full exchanges in chronological order. Profiles use keyword and 1536-dimensional vector retrieval of visible user records, up to ten and 6,000 characters. Both concatenates the same two results. No extra pinned profile, graph, or agent searches. The official MCQ prompt prefers a neutral choice when evidence is missing, which explains the low no-memory scores for self questions. GPT-4.1-2025-04-14, temperature zero. Score each repeat separately and average, with invalid choices counted wrong.

### Generation controls

| Variant                       | Profiles / records | Full coverage / 81 | All correct / 121 | Generation tokens |
| ----------------------------- | -----------------: | -----------------: | ----------------: | ----------------: |
| v118                          |             0 / 74 |                  0 |                57 |           392,723 |
| v119                          |            40 / 43 |                  1 |                58 |           373,355 |
| v119, separate deletion       |           98 / 125 |                  4 |                63 |           992,327 |
| One conversation, 5 exchanges |          210 / 339 |                 11 |                58 |         4,772,589 |
| 10 exchanges                  |          224 / 297 |                 10 |                56 |         2,172,566 |
| 20 exchanges                  |           94 / 127 |                  4 |                59 |         1,009,153 |
| 40 exchanges                  |            40 / 49 |                  2 |                54 |           804,771 |

The first three runs kept separate exchange IDs for conversations and 20-exchange batches. v119 expands user records to cover background, interests, choices and style. Output and deletion contracts also changed. Ordinary answers stayed at 42/81 across the first two versions. The last four runs independently rebuilt one conversation per user with separate deletion. At 20 exchanges, generation used 78.9% fewer tokens than at five, with seven fewer fully covered targets. Failed writes and profile capacity affect this comparison. These generation studies use one attempt with eight historical exchanges, up to ten generated memories, pinned profiles and contextual preferences. They cannot be pooled with the two-repeat retrieval study.

A separate local [PreCoMem](https://arxiv.org/abs/2610.29467) adaptation compared per-turn extraction with the full update formula, both alongside history. Strict coverage increased from 4 to 8 of 81. Nine wins and eight losses produced one net gain (58 to 59 of 121) for 112.2% more generation tokens. This does not measure profile-only performance or reproduce the authors' published scores.

### Record layout

- [retrieval.csv](retrieval.csv) holds two ordered predictions per arm, the shuffled gold letter and mean incremental QA input tokens over the empty payload. A dash represents an invalid answer. No reranking, embedding or write cost is included.
- [generation.csv](generation.csv) joins by development ID. Each variant has a prediction and an ordinary-question label. Core requires a single memory expressing the subject and key facts. Partial lacks some detail. PreCoMem uses a stricter source-linked review with binary labels. A dash in a label column means excluded.
- [writes.csv](writes.csv) gives final per-user counts and committed batches. [usage.csv](usage.csv) includes input and output for writes, retries, deletion and indexing as applicable. It excludes answers, embeddings and grading. PreCoMem rows count the operations used by each arm, including reused calls.
