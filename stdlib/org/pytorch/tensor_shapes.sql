-- SPDX-License-Identifier: Apache-2.0

INCLUDE PERFETTO MODULE org.pytorch.spans;

-- Shape, dtype and strides of tensor inputs, with the number of operator calls
-- that had them. An operator can have several rows per input.
CREATE PERFETTO TABLE org_pytorch_tensor_shapes(
  -- Grouped profiler span ID.
  span_id LONG,
  -- Operator name.
  operator STRING,
  -- Position of the input.
  input LONG,
  -- Position in the input if that is a list of tensors, otherwise NULL.
  tensor LONG,
  -- ScalarType without its prefix, such as BFLOAT16. NULL if not recorded.
  dtype STRING,
  -- Sizes as a JSON array of strings. [] is a scalar. NULL if not recorded.
  dims STRING,
  -- Strides as a JSON array of strings. NULL if not recorded.
  strides STRING,
  -- Number of operator calls.
  calls LONG
)
AS
WITH
  -- Few combinations of inputs repeat in many calls. Find them first, because
  -- taking the keys apart is slow.
  signatures AS MATERIALIZED (
    SELECT
      arg_set_id,
      group_concat(key || '=' || display_value, char(10)) AS signature
    FROM args
    WHERE
      key GLOB 'kineto.inputs*'
      AND value_type != 'null'
      AND (key GLOB '*.dtype' OR key GLOB '*.dims*' OR key GLOB '*.strides*')
    GROUP BY
      arg_set_id
  ),
  combinations AS MATERIALIZED (
    SELECT
      s.span_id,
      coalesce(s.name, 'Unnamed operator') AS operator,
      min(s.arg_set_id) AS arg_set_id,
      count(*) AS calls
    FROM _org_pytorch_cpu_slices AS s
    JOIN signatures AS g USING (arg_set_id)
    WHERE
      s.category = 'cpu_op'
    GROUP BY
      s.span_id,
      s.name,
      g.signature
  ),
  fields AS (
    SELECT
      c.span_id,
      c.operator,
      c.arg_set_id,
      c.calls,
      -- CAST reads the digits up to the closing bracket.
      CAST(substr(a.key, length('kineto.inputs[') + 1) AS LONG) AS input,
      CASE
        WHEN instr(a.key, '.tensors[') > 0 THEN CAST(substr(
          a.key,
          instr(a.key, '.tensors[') + 9
        ) AS LONG)
      END AS tensor,
      CASE
        WHEN a.key GLOB '*.dtype' THEN 'dtype'
        WHEN instr(a.key, '.dims') > 0 THEN 'dims'
        ELSE 'strides'
      END AS field,
      -- NULL for the "[]" of a scalar.
      CASE
        WHEN instr(a.key, '.dims[') > 0 THEN CAST(substr(
          a.key,
          instr(a.key, '.dims[') + 6
        ) AS LONG)
        WHEN instr(a.key, '.strides[') > 0 THEN CAST(substr(
          a.key,
          instr(a.key, '.strides[') + 9
        ) AS LONG)
      END AS position,
      a.display_value AS value
    FROM combinations AS c
    JOIN args AS a USING (arg_set_id)
    WHERE
      a.key GLOB 'kineto.inputs*'
      AND a.value_type != 'null'
      AND (a.key GLOB '*.dtype'
      OR a.key GLOB '*.dims*'
      OR a.key GLOB '*.strides*')
  ),
  inputs AS (
    SELECT
      span_id,
      operator,
      calls,
      input,
      tensor,
      max(CASE WHEN field = 'dtype' THEN replace(value, 'SCALAR_TYPE_', '') END) AS dtype,
      CASE
        WHEN sum(field = 'dims') > 0 THEN json_group_array(
          value ORDER BY position
        ) FILTER (WHERE field = 'dims' AND position IS NOT NULL)
      END AS dims,
      CASE
        WHEN sum(field = 'strides') > 0 THEN json_group_array(
          value ORDER BY position
        ) FILTER (WHERE field = 'strides' AND position IS NOT NULL)
      END AS strides
    FROM fields
    GROUP BY
      span_id,
      operator,
      arg_set_id,
      input,
      tensor
  )
SELECT
  span_id,
  operator,
  input,
  tensor,
  dtype,
  dims,
  strides,
  sum(calls) AS calls
FROM inputs
GROUP BY
  span_id,
  operator,
  input,
  tensor,
  dtype,
  dims,
  strides;
