---
type: llm
criteria: |
  The answer explains the difference with the model: the slower run needed many more
  responses, or wrote far more output tokens. One of the two is enough. It may add that the faster run made its tool
  calls from a script. It fails if it says that the slower run was slow because its
  tools were slower, or because it called the CI tools more often: both runs made the
  same 196 calls to them.
---
30 responses and 23,140 output tokens, compared with 4 and 1,229.
