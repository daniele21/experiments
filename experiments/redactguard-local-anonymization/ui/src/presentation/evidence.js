/* Allowlisted aggregates projected from the reviewed public snapshot; no case-level data. */
export const evidence = {
  "sourceBlob": "4b4fc980fe42e5f626d5dd3fb836d1216c70e216",
  "sourcePath": "experiments/redactguard-local-anonymization/results/published/portfolio-summary.json",
  "sourceRef": "dev",
  "runId": "20261013T082146Z-suite-6c00207c-quality",
  "benchmarkCommit": "63fef2c84fa148b78c6fe3d343d116afad04446a",
  "cohortId": "1d6ee30831076cf4",
  "cases": 46,
  "rows": [
    {
      "model": "nemotron-nano-4b",
      "leakage": 0.24548192771084337,
      "precision": 0.825,
      "recall": 0.7333333333333333
    },
    {
      "model": "nemotron-nano-4b-q8",
      "leakage": 0.11897590361445783,
      "precision": 0.9069767441860465,
      "recall": 0.8666666666666667
    },
    {
      "model": "qwen3.5-4b-q4km",
      "leakage": 0.07981927710843373,
      "precision": 0.8076923076923077,
      "recall": 0.9333333333333333
    },
    {
      "model": "qwen3.5-9b-q4km",
      "leakage": 0,
      "precision": 0.75,
      "recall": 1
    }
  ],
  "limitations": "Synthetic semantic challenge; not independently human-reviewed. Same-run exploratory measurements; zero leakage is not a guarantee."
};
