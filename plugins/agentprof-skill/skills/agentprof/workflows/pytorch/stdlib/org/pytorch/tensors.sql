-- SPDX-License-Identifier: Apache-2.0

INCLUDE PERFETTO MODULE org.pytorch.spans;

-- Recorded operator input shape, dtype, type name, stride, and scalar value
-- fields ("kineto.inputs[*]") per profiler span.
CREATE PERFETTO TABLE org_pytorch_tensor_input_fields(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Operator slice ID.
  id LONG,
  -- Operator name.
  name STRING,
  -- Argument key (e.g. "kineto.inputs[0].dims[0]", "kineto.inputs[0].dtype",
  -- "kineto.inputs[1].type_name" for a type that dtype does not have, or
  -- "kineto.inputs[1].scalar_value.int_value" for a non-tensor input).
  key STRING,
  -- Argument display value.
  value STRING
)
AS
WITH
  tensor_args AS MATERIALIZED (
    SELECT arg_set_id, key, display_value AS value
    FROM args
    WHERE
      value_type != 'null'
      AND key GLOB 'kineto.inputs*'
      AND (key LIKE '%.dims[%]'
      OR key LIKE '%.strides[%]'
      OR key GLOB '*.dtype'
      OR key GLOB '*.type_name'
      OR key GLOB '*.scalar_value.*'
      OR key GLOB '*.dims'
      OR key GLOB '*.strides')
  )
SELECT
  s.span_id,
  s.id,
  coalesce(s.name, 'Unnamed operator') AS name,
  a.key,
  a.value
FROM tensor_args AS a
JOIN _org_pytorch_cpu_slices AS s ON s.arg_set_id = a.arg_set_id
WHERE
  s.category = 'cpu_op'
ORDER BY
  s.span_id,
  s.id,
  a.key;
