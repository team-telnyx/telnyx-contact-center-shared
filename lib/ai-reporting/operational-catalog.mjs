import { handledInteractions } from './service-metrics.mjs';
import {chartMetricUnit} from './formulas.mjs';
// Browser-safe semantic definitions. SQL and authorization stay on the server.
export const OPERATIONAL_DATASETS = [
  {id:'interaction_outcomes',label:'Unique interactions',description:'One work item created in the selected period, counted once. Outcomes are observed at execution time; transfers do not create another interaction.'},
  {id:'agent_handling',label:'Agent handling segments',description:'Agent segments ending in the selected period. Durations are measured separately; missing answer or after-call evidence is unavailable, not zero. Concurrent segments may overlap.'},
  {id:'routing_offers',label:'Routing offers',description:'Offers created in the selected period, counted once per offer. Retained acceptance events take precedence over later cancellation. Missing event history limits outcome evidence.'},
];
const count=(id,label,description)=>({id,label,description,unit:'count'});
const seconds=(id,label,description)=>({id,label,description,unit:'seconds'});
export const OPERATIONAL_METRICS = {
  interaction_outcomes:[
    count('completed','Completed interactions','Created work items with a completed terminal outcome at execution time.'),
    count('abandoned','Abandoned interactions','Created work items with an abandoned terminal outcome at execution time.'),
    count('failed','Failed interactions','Created work items with a failed terminal outcome at execution time.'),
    count('pending','Open interactions','Created work items without a terminal timestamp at execution time.'),
    count('unavailable','Unclassified interactions','Terminal work items with inconsistent timestamps or an unsupported terminal state.'),
  ],
  agent_handling:[
    seconds('segmentSeconds','Assigned segment time','Recorded segment end minus start. Includes pre-answer time; not talk time or occupancy.'),
    seconds('connectedSeconds','Connected time','Voice/video segment end minus recorded answer time. Includes holds; unavailable without valid answer evidence.'),
    seconds('wrapupSeconds','Recorded after-call time','Recorded after-call end minus segment end. Missing or unfinished after-call evidence is unavailable.'),
    seconds('handlingSeconds','Complete handling time','Assigned segment time plus recorded after-call time, only for segments with both measurements. Not unique-interaction AHT.'),
  ],
  routing_offers:[
    count('accepted','Accepted offers','Retained acceptance event, or an offer currently in accepted state. Later cancellation does not erase retained acceptance evidence.'),
    count('rejected','Rejected offers','Offer ended as rejected, with no retained acceptance evidence.'),
    count('no_answer','Unanswered offers','Offer ended as no-answer, with no retained acceptance evidence.'),
    count('cancelled','Cancelled offers without acceptance evidence','Cancelled offers without a retained acceptance event. Earlier acceptance cannot be ruled out when events were pruned.'),
    count('pending','Open offers','Offers still created or ringing at execution time.'),
    count('unavailable','Unclassified offers','Offer outcome cannot be established from the retained state and timestamps.'),
  ],
};
export const HANDLING_MEASURES = [...OPERATIONAL_METRICS.agent_handling];
OPERATIONAL_METRICS.agent_handling.push(handledInteractions, ...HANDLING_MEASURES.map(m=>({id:m.id+'Average',label:'Average '+m.label.toLowerCase(),
  description:'Sum of measured seconds divided by valid measurements, not by all segments.',unit:'seconds',aggregation:'weightedMean',source:m.id})));
for(const m of HANDLING_MEASURES)for(const [suffix,label,quantile]of [['P50','Median',.5],['P90','90th percentile',.9],['P95','95th percentile',.95]])OPERATIONAL_METRICS.agent_handling.push({id:m.id+suffix,label:label+' '+m.label.toLowerCase(),description:'Exact percentile of valid source measurements, using linear interpolation. Not a percentile of group averages; unavailable without measured source durations.',unit:'seconds',aggregation:'percentile',source:m.id,quantile});
export const OPERATIONAL_NOTES = {
  scope:'Only authorized evidence is included. Interaction access follows work-item participation; segment and offer access is checked on each attributed row.',
  history:'Source retention does not prove complete historical coverage. Empty periods are not proof of zero activity.',
  handling:'Time measures overlap and have separate measurement counts. Average handling uses only complete handling measurements. Durations are not agent occupancy, pure talk time or unique-interaction AHT.',
  offers:'Offer queue attribution uses the queue visit active when the offer was created, never the current queue. Cancelled offers can have missing earlier acceptance evidence after event retention.',
  teams:'Agent and team filters use current membership, not historical team membership.',
};
export const operational = spec => OPERATIONAL_DATASETS.some(d=>d.id===spec.dataset);
export const durationDataset = spec => chartMetricUnit(spec)==='seconds';
export function operationalDerived(spec) {
  if(spec.dataset==='agent_handling')return [
    count('total','Closed agent segments','Number of agent segments in the ending cohort.'),
    ...HANDLING_MEASURES.flatMap(m=>[
      count(m.id+'Count',m.label+' measurements','Number of valid measurements used for this duration.'),
      seconds(m.id+'Average','Average '+m.label.toLowerCase(),'Sum of measured seconds divided by valid measurements, not by all segments.'),
    ]),
  ];
  return [count('total',spec.dataset==='interaction_outcomes'?'Unique interactions':'Total offers','Number of records in the selected cohort.'),
    ...(spec.dataset==='routing_offers'?[count('acceptanceEvents','Retained acceptance events','Offers with a retained timestamped acceptance event.')]:[])];
}
export function operationalColumns(spec) {
  const selected=[...OPERATIONAL_METRICS[spec.dataset],...(spec.calculatedMetrics||[])].filter(m=>spec.metrics.includes(m.id));
  return [
    {id:'agent',label:'Agent'}, {id:'queue',label:'Queue'}, {id:'channel',label:'Channel'}, {id:'direction',label:'Direction'}, {id:'date',label:'Local date'},
    ...selected,...operationalDerived(spec).filter(m=>!selected.some(s=>s.id===m.id)),
  ];
}
export function operationalSummary(result) {
  const ids=result.spec.dataset==='agent_handling'?['total','handlingSecondsCount','handlingSecondsAverage','wrapupSecondsCount']
    :result.spec.dataset==='interaction_outcomes'?['total','completed','abandoned','pending']:['total','accepted','no_answer','acceptanceEvents'];
  const metrics=[...OPERATIONAL_METRICS[result.spec.dataset],...operationalDerived(result.spec)];
  return ids.map(id=>({...metrics.find(m=>m.id===id),value:result.totals[id]}));
}
