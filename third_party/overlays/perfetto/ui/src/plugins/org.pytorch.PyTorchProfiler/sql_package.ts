// SPDX-License-Identifier: Apache-2.0
import type {SqlPackage} from '../../public/extra_sql_packages';
import acceleratorsSql from '../../../../../../../stdlib/org/pytorch/accelerators.sql?raw';
import kernelsSql from '../../../../../../../stdlib/org/pytorch/kernels.sql?raw';
import memorySql from '../../../../../../../stdlib/org/pytorch/memory.sql?raw';
import operatorsSql from '../../../../../../../stdlib/org/pytorch/operators.sql?raw';
import ranksSql from '../../../../../../../stdlib/org/pytorch/ranks.sql?raw';
import spansSql from '../../../../../../../stdlib/org/pytorch/spans.sql?raw';
import stepsSql from '../../../../../../../stdlib/org/pytorch/steps.sql?raw';
import tensorShapesSql from '../../../../../../../stdlib/org/pytorch/tensor_shapes.sql?raw';
import tensorsSql from '../../../../../../../stdlib/org/pytorch/tensors.sql?raw';
import workloadSql from '../../../../../../../stdlib/org/pytorch/workload.sql?raw';

export const PYTORCH_SQL_PACKAGE: SqlPackage = {
  name: 'org.pytorch',
  modules: [
    {name: 'org.pytorch.spans', sql: spansSql},
    {name: 'org.pytorch.accelerators', sql: acceleratorsSql},
    {name: 'org.pytorch.kernels', sql: kernelsSql},
    {name: 'org.pytorch.memory', sql: memorySql},
    {name: 'org.pytorch.operators', sql: operatorsSql},
    {name: 'org.pytorch.ranks', sql: ranksSql},
    {name: 'org.pytorch.steps', sql: stepsSql},
    {name: 'org.pytorch.tensor_shapes', sql: tensorShapesSql},
    {name: 'org.pytorch.tensors', sql: tensorsSql},
    {name: 'org.pytorch.workload', sql: workloadSql},
  ],
};
