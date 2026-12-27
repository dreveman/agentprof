---
type: llm
criteria: |
  The answer explains the slowest response by its length: most of its time went to
  generating many output tokens, with numbers from the recording. It may add what limits
  the speed per token. It fails if it blames tools, the time to the first token or the
  context size instead.
---
All long responses run at about 23 tokens per second, and tools take 0.2 s in total.
