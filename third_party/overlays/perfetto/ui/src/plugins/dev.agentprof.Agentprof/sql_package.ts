// SPDX-License-Identifier: Apache-2.0
import type {SqlPackage} from '../../public/extra_sql_packages';
import activitySql from '../../../../../../../stdlib/dev/agentprof/activity.sql?raw';
import capturesSql from '../../../../../../../stdlib/dev/agentprof/captures.sql?raw';
import contextSql from '../../../../../../../stdlib/dev/agentprof/context.sql?raw';
import inferenceSql from '../../../../../../../stdlib/dev/agentprof/inference.sql?raw';
import inferenceLinksSql from '../../../../../../../stdlib/dev/agentprof/inference_links.sql?raw';
import inferenceProfileSql from '../../../../../../../stdlib/dev/agentprof/inference_profile.sql?raw';
import inferenceStagesSql from '../../../../../../../stdlib/dev/agentprof/inference_stages.sql?raw';
import kernelWorkersSql from '../../../../../../../stdlib/dev/agentprof/kernel_workers.sql?raw';
import modelsSql from '../../../../../../../stdlib/dev/agentprof/models.sql?raw';
import recordingSql from '../../../../../../../stdlib/dev/agentprof/recording.sql?raw';
import runtimeSql from '../../../../../../../stdlib/dev/agentprof/runtime.sql?raw';
import sessionsSql from '../../../../../../../stdlib/dev/agentprof/sessions.sql?raw';
import systemSql from '../../../../../../../stdlib/dev/agentprof/system.sql?raw';
import toolsSql from '../../../../../../../stdlib/dev/agentprof/tools.sql?raw';
import turnSystemSql from '../../../../../../../stdlib/dev/agentprof/turn_system.sql?raw';
import turnsSql from '../../../../../../../stdlib/dev/agentprof/turns.sql?raw';

export const AGENTPROF_SQL_PACKAGE: SqlPackage = {
  name: 'dev.agentprof',
  modules: [
    {name: 'dev.agentprof.activity', sql: activitySql},
    {name: 'dev.agentprof.captures', sql: capturesSql},
    {name: 'dev.agentprof.context', sql: contextSql},
    {name: 'dev.agentprof.inference', sql: inferenceSql},
    {name: 'dev.agentprof.inference_links', sql: inferenceLinksSql},
    {name: 'dev.agentprof.inference_profile', sql: inferenceProfileSql},
    {name: 'dev.agentprof.inference_stages', sql: inferenceStagesSql},
    {name: 'dev.agentprof.kernel_workers', sql: kernelWorkersSql},
    {name: 'dev.agentprof.models', sql: modelsSql},
    {name: 'dev.agentprof.recording', sql: recordingSql},
    {name: 'dev.agentprof.runtime', sql: runtimeSql},
    {name: 'dev.agentprof.sessions', sql: sessionsSql},
    {name: 'dev.agentprof.system', sql: systemSql},
    {name: 'dev.agentprof.tools', sql: toolsSql},
    {name: 'dev.agentprof.turn_system', sql: turnSystemSql},
    {name: 'dev.agentprof.turns', sql: turnsSql},
  ],
};
