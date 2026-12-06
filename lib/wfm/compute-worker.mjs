import { parentPort, workerData } from 'node:worker_threads';
import { validateHistory, sampleRows } from './history.mjs';
import { buildForecast } from './forecast.mjs';
import { generateSchedule } from './scheduling.mjs';
try {
  const {
    kind,
    unit,
    input,
    facts,
    agents,
    forecast,
    context
  } = workerData;
  const result = kind === 'import' ? validateHistory(input, unit) : kind === 'sample' ? validateHistory({
    rows: sampleRows(unit),
    metadata: {
      source: 'synthetic',
      generator: 'wfm-v1'
    }
  }, unit) : kind === 'forecast' ? buildForecast(unit, facts, input) : generateSchedule(unit, agents, forecast, input, context);
  parentPort.postMessage({
    result
  });
} catch (error) {
  parentPort.postMessage({
    error: {
      message: error.message,
      code: error.code,
      status: error.status,
      details: error.details
    }
  });
}
