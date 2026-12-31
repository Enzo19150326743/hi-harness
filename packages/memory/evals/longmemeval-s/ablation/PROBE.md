# LongMemEval-S paired probe with completed Luna assessments

See [method and reproduction](README.md) and [per-question measurements](scores.jsonl). Each score is a count of correct answers. The pilot and extension are disjoint. Answerable questions exclude the official abstention cases.

| Arm               | Pilot / 20 | New / 40 | Total / 60 | New answerable / 31 | Answerable / 51 | Abstention / 9 | Answerable multi-session / 12 | Sensitivity / 47 |
| ----------------- | ---------- | -------- | ---------- | ------------------- | --------------- | -------------- | ----------------------------- | ---------------- |
| Z Empty evidence  | 0          | 9        | 9          | 0                   | 0               | 9              | 0                             | 0                |
| N No history      | 3          | 10       | 13         | 1                   | 4               | 9              | 1                             | 4                |
| A Raw             | 14         | 26       | 40         | 17                  | 31              | 9              | 3                             | 30               |
| B Raw + notes     | 14         | 28       | 42         | 19                  | 33              | 9              | 3                             | 30               |
| C Raw + raw graph | 14         | 26       | 40         | 17                  | 31              | 9              | 5                             | 30               |
| D B + note graph  | 15         | 28       | 43         | 19                  | 34              | 9              | 4                             | 30               |
| E B + raw graph   | 14         | 27       | 41         | 18                  | 32              | 9              | 5                             | 31               |

Sensitivity excludes answerable questions with extra votes in any retrieval arm. Across 249 distinct question-answer pairs, 7 had five votes. The others had three. Repeated votes measure consistency. They cannot rule out shared grading errors.

## Answerable questions by category

| Category                  | Questions | Z   | N   | A   | B   | C   | D   | E   |
| ------------------------- | --------- | --- | --- | --- | --- | --- | --- | --- |
| knowledge-update          | 8         | 0   | 0   | 6   | 6   | 5   | 6   | 5   |
| multi-session             | 12        | 0   | 1   | 3   | 3   | 5   | 4   | 5   |
| single-session-assistant  | 7         | 0   | 3   | 6   | 6   | 5   | 6   | 5   |
| single-session-preference | 5         | 0   | 0   | 3   | 3   | 3   | 4   | 3   |
| single-session-user       | 7         | 0   | 0   | 7   | 7   | 6   | 7   | 7   |
| temporal-reasoning        | 12        | 0   | 0   | 6   | 8   | 7   | 7   | 7   |

## Paired changes

| Change | New wins / losses | All wins / losses | Answerable wins / losses | Candidate inputs changed | Reader inputs changed | Gained IDs                                                 | Lost IDs                                                             |
| ------ | ----------------- | ----------------- | ------------------------ | ------------------------ | --------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------- |
| Z to A | 17 / 0            | 31 / 0            | 31 / 0                   | N/A                      | 48                    | See scores.jsonl                                           | None                                                                 |
| A to B | 3 / 1             | 3 / 1             | 3 / 1                    | 30                       | 25                    | 80ec1f4f, cc6d1ec1, gpt4_d31cdae3                          | a4996e51                                                             |
| A to C | 3 / 3             | 4 / 4             | 4 / 4                    | 55                       | 32                    | 46a3abf7, dd2973ad, gpt4_a2d1d1f6, 08f4fc43                | a40e080f, 25e5aa4f, gpt4_61e13b3c, 1cea1afa                          |
| B to D | 1 / 1             | 2 / 1             | 2 / 1                    | 27                       | 13                    | 06f04340, dd2973ad                                         | gpt4_61e13b3c                                                        |
| B to E | 4 / 5             | 5 / 6             | 5 / 6                    | 57                       | 34                    | 46a3abf7, a4996e51, dd2973ad, gpt4_a2d1d1f6, 08f4fc43      | a40e080f, 80ec1f4f, gpt4_2d58bcd6, cc6d1ec1, gpt4_2487a7cb, 1cea1afa |
| C to E | 3 / 2             | 3 / 2             | 3 / 2                    | 24                       | 20                    | 25e5aa4f, gpt4_61e13b3c, gpt4_d31cdae3                     | gpt4_2d58bcd6, gpt4_2487a7cb                                         |
| A to E | 4 / 3             | 5 / 4             | 5 / 4                    | 57                       | 38                    | 46a3abf7, dd2973ad, gpt4_a2d1d1f6, gpt4_d31cdae3, 08f4fc43 | a40e080f, gpt4_2d58bcd6, gpt4_2487a7cb, 1cea1afa                     |

## Where evidence survived

Counts below exclude abstention cases. Coverage requires every labeled session at least once. Two-hop groups are counted before assessment. Multiple groups can share facts. Only groups spanning distinct source conversations count as cross-session.

| Arm | Top five / 51 | Injected / 51 | Multi-session top five / 12 | Multi-session injected / 12 | Multi-session correct with all sources | Multi-session questions with cross-session groups | Two-hop groups | Cross-session groups | Questions with cross-session groups |
| --- | ------------- | ------------- | --------------------------- | --------------------------- | -------------------------------------- | ------------------------------------------------- | -------------- | -------------------- | ----------------------------------- |
| A   | 45            | 32            | 7                           | 1                           | 1                                      | 0                                                 | 0              | 0                    | 0                                   |
| B   | 46            | 33            | 8                           | 1                           | 1                                      | 0                                                 | 0              | 0                    | 0                                   |
| C   | 46            | 31            | 7                           | 1                           | 1                                      | 0                                                 | 122            | 14                   | 6                                   |
| D   | 46            | 34            | 8                           | 2                           | 2                                      | 3                                                 | 96             | 25                   | 11                                  |
| E   | 47            | 33            | 8                           | 2                           | 2                                      | 0                                                 | 126            | 14                   | 6                                   |

## Construction and recall cost

Across 228 session instances and 1665 messages, the stores contained 1729 raw chunks and 164 notes. 19 questions produced no notes. There were 195 distinct assessments.

Construction totals cover all 60 private corpora. Each component is counted once. Times sum model calls and exclude local indexing. Inputs include cached tokens. A has no model construction cost. B adds notes, C adds raw graph, D adds notes and note graph, E adds notes and raw graph.

| Component  | Calls | Input    | Cached   | Output | Call seconds | Facts | Failed jobs |
| ---------- | ----- | -------- | -------- | ------ | ------------ | ----- | ----------- |
| Notes      | 60    | 1428610  | 598272   | 44401  | 1165         | N/A   | N/A         |
| Raw graph  | 1705  | 25292420 | 17133952 | 142542 | 10959        | 1163  | 1           |
| Note graph | 58    | 880741   | 591744   | 36763  | 1018         | 284   | 8           |

Local recall uses the median of three warm searches per question. Assessment cost is attributed to each standalone arm even when an identical payload was shared. Latencies are nearest-rank percentiles under variable machine load. Reader and grading calls are excluded.

| Arm | Recall p50 ms | Recall p95 ms | Assessment p50 ms | Assessment p95 ms | Mean input | Mean cached | Mean output |
| --- | ------------- | ------------- | ----------------- | ----------------- | ---------- | ----------- | ----------- |
| A   | 12.05         | 30.87         | 4725              | 6284              | 14691      | 10321       | 30          |
| B   | 10.92         | 24.38         | 4725              | 6311              | 14776      | 10217       | 33          |
| C   | 13.98         | 25.96         | 4697              | 6064              | 14686      | 10191       | 30          |
| D   | 12.46         | 22.7          | 4746              | 6311              | 14740      | 10189       | 33          |
| E   | 14.3          | 26.16         | 4750              | 6267              | 14726      | 10129       | 31          |
