import {applyCalculatedMetrics} from './formulas.mjs';
import { readBusiness } from './business-data.mjs';
import { parseSpec } from './spec.mjs';
import { readAgentTime, resolveWindow, withReportingSnapshot } from './data.mjs';
import { readAcd } from './acd-data.mjs';
import { readOperational } from './operational-data.mjs';
import { comparisonSpec, compareResults } from './comparison.mjs';

export async function executeReport(pool, input, scope, now = new Date(), options = {}) {
  const spec = parseSpec(input);
  return withReportingSnapshot(pool, async db => {
    const window = await resolveWindow(db,spec,now), baselineSpec = comparisonSpec(spec,window);
    const read = spec.schemaVersion === 4 ? readBusiness : spec.schemaVersion === 3 ? readOperational : spec.schemaVersion === 2 ? readAcd : readAgentTime;
    const result = applyCalculatedMetrics(await read(db,spec,scope,now,options));
    if (baselineSpec) result.comparison = compareResults(result,applyCalculatedMetrics(await read(db,baselineSpec,scope,now,options)),options);
    return result;
  },options);
}
