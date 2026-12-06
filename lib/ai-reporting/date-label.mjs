// Calendar-only preview; completed results always use the server's pinned dates.
export function reportDateLabel(spec,window,now=new Date()) {
  const shift=(value,days)=>new Date(Date.parse(value+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
  if(window)return window.fromDate+' – '+shift(window.toDateExclusive,-1);
  if(spec.period==='custom')return spec.fromDate&&spec.toDateExclusive?spec.fromDate+' – '+shift(spec.toDateExclusive,-1):'—';
  const parts=new Intl.DateTimeFormat('en',{timeZone:spec.timezone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
  const part=type=>parts.find(p=>p.type===type).value,today=part('year')+'-'+part('month')+'-'+part('day');
  const weekday=(new Date(today+'T00:00:00Z').getUTCDay()+6)%7,monday=shift(today,-weekday);
  if(spec.period==='last_week')return shift(monday,-7)+' – '+shift(monday,-1);
  if(spec.period==='last_7_days')return shift(today,-7)+' – '+shift(today,-1);
  return (spec.period==='this_week'?monday:today)+' – '+today;
}
