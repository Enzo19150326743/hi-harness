# Luna with completed assessments

All 57 distinct inputs received a decision. Reused 42 previous successes and replaced 15 fallbacks. The completed set used 842761 input tokens (including 573952 cached) and 1833 output tokens. This excludes aborted attempts.

New assessment times in ms (min / median / max) were 4577 / 5436 / 16054. These are fresh calls for previously timed-out inputs. They cannot recover the original requests' completion times.

Both policies share one blind grading pass per question. Compared with the published five-second run, 2 of 100 original verdicts changed under joint grading. Coverage means all reference sessions are represented. See [protocol](README.md).

| Arm | Injected at 5 s | Injected completed | Correct at 5 s | Correct completed | Multi-session correct / 3 | Median injection ms | Mean input |
| --- | --------------- | ------------------ | -------------- | ----------------- | ------------------------- | ------------------- | ---------- |
| A   | 17              | 17                 | 14             | 14                | 0                         | 4651.5              | 14783      |
| B   | 18              | 17                 | 15             | 15                | 0                         | 4661                | 14860      |
| C   | 18              | 17                 | 14             | 15                | 1                         | 4606                | 14713      |
| D   | 17              | 17                 | 14             | 14                | 0                         | 4739.5              | 14835      |
| E   | 18              | 17                 | 15             | 15                | 1                         | 4646.5              | 14720      |

| Completed comparison | Gains              | Losses   | Net |
| -------------------- | ------------------ | -------- | --- |
| A → B                | 06f04340           | –        | 1   |
| A → C                | 06f04340, 46a3abf7 | a40e080f | 1   |
| B → D                | –                  | 195a1a1b | -1  |
| B → E                | 46a3abf7           | a40e080f | 0   |
| C → E                | –                  | –        | 0   |
| D → E                | 195a1a1b, 46a3abf7 | a40e080f | 1   |
| A → E                | 06f04340, 46a3abf7 | a40e080f | 1   |

Only questions with at least one original fallback are shown below. Each cell gives answer correctness at five seconds and after completion. A dagger marks a replaced fallback.

| Question | A      | B      | C      | D      | E      |
| -------- | ------ | ------ | ------ | ------ | ------ |
| 195a1a1b | 1 → 1  | 1 → 1  | 1 → 1  | 0 → 0  | 1 → 1† |
| fea54f57 | 1 → 1  | 1 → 1  | 1 → 1† | 1 → 1† | 1 → 1† |
| e3fc4d6e | 1 → 1† | 1 → 1† | 1 → 1  | 1 → 1† | 1 → 1  |
| 0862e8bf | 1 → 1† | 1 → 1† | 1 → 1  | 1 → 1† | 1 → 1  |
| 4fd1909e | 1 → 1  | 1 → 1† | 1 → 1  | 1 → 1  | 1 → 1† |
| 38146c39 | 0 → 0  | 0 → 0  | 0 → 0  | 0 → 0† | 0 → 0  |
| 07b6f563 | 1 → 1  | 1 → 1† | 1 → 1  | 1 → 1† | 1 → 1  |
| 46a3abf7 | 0 → 0† | 0 → 0† | 0 → 1† | 0 → 0† | 1 → 1  |
| ba358f49 | 0 → 0  | 0 → 0  | 0 → 0† | 0 → 0  | 0 → 0† |
