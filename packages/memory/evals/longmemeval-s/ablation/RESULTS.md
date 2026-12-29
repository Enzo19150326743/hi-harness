# Paired product measurements

Each arm uses all 20 questions, 65 sessions, 414 messages and 401 raw chunks. Generation produced 30 notes across 10 questions. See [protocol and limits](README.md).

## Quality

| Arm | All sources in top 5 | All sources injected | Correct / 20 | Correct on 10 with notes | Graph returned candidates | Fallback |
| --- | -------------------- | -------------------- | ------------ | ------------------------ | ------------------------- | -------- |
| A   | 18                   | 17                   | 14           | 5                        | 0                         | 3        |
| B   | 19                   | 18                   | 14           | 5                        | 0                         | 5        |
| C   | 18                   | 18                   | 13           | 5                        | 19                        | 3        |
| D   | 18                   | 17                   | 14           | 5                        | 9                         | 6        |
| E   | 18                   | 18                   | 15           | 7                        | 19                        | 4        |

Changed inputs count distinct ordered recall payloads. Gains and losses list questions that changed answer correctness.

| Change | Changed inputs | Changed reader prompts | Different fallback status | Gains              | Losses             | Net |
| ------ | -------------- | ---------------------- | ------------------------- | ------------------ | ------------------ | --- |
| A → B  | 6              | 6                      | 2                         | 06f04340           | 195a1a1b           | 0   |
| A → C  | 17             | 14                     | 4                         | 06f04340           | a40e080f, 195a1a1b | -1  |
| B → D  | 9              | 8                      | 3                         | –                  | –                  | 0   |
| B → E  | 18             | 14                     | 7                         | 195a1a1b, 46a3abf7 | a40e080f           | 1   |
| C → E  | 5              | 4                      | 3                         | 195a1a1b, 46a3abf7 | –                  | 2   |
| D → E  | 18             | 15                     | 8                         | 195a1a1b, 46a3abf7 | a40e080f           | 1   |
| A → E  | 18             | 15                     | 7                         | 06f04340, 46a3abf7 | a40e080f           | 1   |

Pairs without fallback in either arm help separate the relevance decision from the local fallback. The subsets can differ between comparisons.

| Change | Pairs | Correct before | Correct after |
| ------ | ----- | -------------- | ------------- |
| A → B  | 15    | 10             | 10            |
| A → C  | 15    | 11             | 10            |
| B → D  | 13    | 9              | 9             |
| B → E  | 12    | 9              | 8             |
| C → E  | 15    | 11             | 11            |
| D → E  | 11    | 9              | 8             |
| A → E  | 13    | 9              | 9             |

## Construction across 20 stores

Raw indexing without graphs took 116.7 s summed across stores, including startup and queue polling. The model times below sum observed calls and exclude local indexing. Cached tokens are included in input.

| Arm | Calls | Input   | Cached  | Output | Model ms |
| --- | ----- | ------- | ------- | ------ | -------- |
| A   | 0     | 0       | 0       | 0      | 0        |
| B   | 20    | 429745  | 184960  | 8454   | 269242   |
| C   | 395   | 5857249 | 3876480 | 29848  | 2498791  |
| D   | 32    | 611474  | 307456  | 15214  | 481123   |
| E   | 415   | 6286994 | 4061440 | 38302  | 2768033  |

| Graph source | Stores with facts | Facts | Ready docs | Failed | Skipped | Calls | Input   | Cached  | Output | Model ms |
| ------------ | ----------------- | ----- | ---------- | ------ | ------- | ----- | ------- | ------- | ------ | -------- |
| raw          | 19                | 248   | 65         | 0      | 0       | 395   | 5857249 | 3876480 | 29848  | 2498791  |
| generated    | 9                 | 50    | 28         | 2      | 0       | 12    | 181729  | 122496  | 6760   | 211881   |

- 9d25d4e0 · generated · graph_invalid_response × 2 documents

## Query costs

Medians are per query. Token totals cover only metered assessments in each arm. The combined median uses the sum of search and injection times per question.

| Arm | Warm search ms | Injection ms | Combined ms | Metered / called | Input  | Cached | Output |
| --- | -------------- | ------------ | ----------- | ---------------- | ------ | ------ | ------ |
| A   | 8.29           | 4739.5       | 4749.59     | 17 / 20          | 251179 | 176512 | 541    |
| B   | 8.96           | 4739.5       | 4749.19     | 15 / 20          | 222574 | 155648 | 495    |
| C   | 12.59          | 4606         | 4618.26     | 17 / 20          | 250214 | 169088 | 511    |
| D   | 10.09          | 4829.5       | 4839.88     | 14 / 20          | 207547 | 134912 | 466    |
| E   | 10.29          | 4646.5       | 4662.02     | 16 / 20          | 235654 | 158848 | 494    |

Counting shared requests once, 42 of 57 assessment requests reported usage. Missing usage is unknown. The reader and grader are evaluation overhead.

| Stage               | Calls | Input   | Cached  | Output | Model ms |
| ------------------- | ----- | ------- | ------- | ------ | -------- |
| All builds          | 427   | 6468723 | 4183936 | 45062  | 2979914  |
| Metered assessments | 42    | 620621  | 418304  | 1338   | 192814   |
| Reader              | 51    | 673550  | 524032  | 2014   | 237475   |
| Judge               | 20    | 253555  | 203520  | 205    | 85652    |

## Per question

Cells show full coverage before injection, full coverage after injection and answer correctness, in that order. A 1 means success. A dagger (†) indicates fallback.

| Question | Type                      | Notes | Raw facts | Note facts | A    | B    | C    | D    | E    |
| -------- | ------------------------- | ----- | --------- | ---------- | ---- | ---- | ---- | ---- | ---- |
| a40e080f | single-session-assistant  | 0     | 7         | 0          | 111  | 111  | 110  | 111  | 110  |
| 195a1a1b | single-session-preference | 6     | 8         | 9          | 111  | 110  | 110  | 110  | 111† |
| b86304ba | single-session-user       | 3     | 8         | 5          | 111  | 111  | 111  | 111  | 111  |
| 3f1e9474 | single-session-user       | 0     | 12        | 0          | 111  | 111  | 111  | 111  | 111  |
| 1b9b7252 | single-session-assistant  | 0     | 0         | 0          | 111  | 111  | 111  | 111  | 111  |
| fea54f57 | single-session-assistant  | 2     | 10        | 5          | 111  | 111  | 111† | 111† | 111† |
| 1d4da289 | single-session-assistant  | 0     | 2         | 0          | 111  | 111  | 111  | 111  | 111  |
| e3fc4d6e | single-session-assistant  | 0     | 9         | 0          | 111† | 111† | 111  | 111† | 111  |
| 06878be2 | single-session-preference | 0     | 21        | 0          | 111  | 111  | 111  | 111  | 111  |
| 0862e8bf | single-session-user       | 0     | 9         | 0          | 111† | 111† | 111  | 111† | 111  |
| 4fd1909e | single-session-user       | 3     | 19        | 5          | 111  | 111† | 111  | 111  | 111† |
| 38146c39 | single-session-preference | 2     | 3         | 2          | 110  | 110  | 110  | 110† | 110  |
| 3d86fd0a | single-session-user       | 0     | 12        | 0          | 111  | 111  | 111  | 111  | 111  |
| 9d25d4e0 | multi-session             | 2     | 31        | 0          | 000  | 000  | 000  | 000  | 000  |
| 07b6f563 | single-session-preference | 3     | 5         | 5          | 111  | 111† | 111  | 111† | 111  |
| 06f04340 | single-session-preference | 1     | 7         | 3          | 110  | 111  | 111  | 111  | 111  |
| faba32e5 | single-session-user       | 0     | 2         | 0          | 111  | 111  | 111  | 111  | 111  |
| cc539528 | single-session-assistant  | 0     | 6         | 0          | 110  | 110  | 110  | 110  | 110  |
| 46a3abf7 | multi-session             | 4     | 59        | 5          | 000† | 110† | 000† | 000† | 001  |
| ba358f49 | multi-session             | 4     | 18        | 11         | 100  | 100  | 110† | 100  | 110† |
