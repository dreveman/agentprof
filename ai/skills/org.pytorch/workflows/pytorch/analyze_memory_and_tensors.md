---
requires: [query]
---
# Analyze PyTorch tensor memory and input shapes

Use this workflow to inspect PyTorch `[memory]` allocator peaks/events and
`kineto.inputs[*]` tensor shape, dtype, and stride signatures. Start with
[investigate a PyTorch Profiler span]($SKILL_ROOT/workflows/pytorch/investigate_pytorch_span.md).

## 1. Summarize peak allocated/reserved tensor memory and timeline events

Load `org.pytorch.memory` (mirrors the **Memory** tab):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.memory;
  SELECT * FROM org_pytorch_memory_summary ORDER BY span_id, device_type, device_id;
  SELECT * FROM org_pytorch_memory_timeline ORDER BY span_id, device_type, device_id, ts LIMIT 200;
"
```

- `device_type` maps to `0=CPU`, `1=CUDA`, `10=XLA`, `12=XPU`, `13=MPS`,
  `19=HPU`.
- In `org_pytorch_memory_timeline`, positive `delta_bytes > 0` rows are
  allocations attributed to the enclosing `operator` (`cpu_op`); negative
  `delta_bytes < 0` rows are frees.

## 2. Inspect operator tensor input shapes, dtypes, and strides

Load `org.pytorch.tensors` (mirrors the **Tensors** tab):

```bash
trace_processor query --remote SESSION "
  INCLUDE PERFETTO MODULE org.pytorch.tensors;
  SELECT * FROM org_pytorch_tensor_input_fields LIMIT 200;
"
```

- Rows are keyed by `(span_id, id, name, key, value)` where `id` is the `cpu_op`
  slice ID and `key` encodes
  `kineto.inputs[<i>].(dtype|type_name|dims[<d>]|strides[<s>])`.
- `dtype` is a `ScalarType` enum name, such as `SCALAR_TYPE_BFLOAT16`; an input
  whose type the enum does not have, such as a non-tensor `Scalar`, has
  `type_name` instead.
