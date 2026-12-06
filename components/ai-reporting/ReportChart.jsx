'use client';
import { useEffect, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import { Skeleton } from '@/components/ui/skeleton';
import { useUiText } from '@/components/i18n/use-ui-text';
import { chartOptions, staticChartKind } from '@/lib/ai-reporting/charts.mjs';
import { visualization } from '@/lib/ai-reporting/visualizations.mjs';

export default function ReportChart({ result, kind, preview = false }) {
  const ref = useRef(null), { resolvedTheme } = useTheme(), tUi = useUiText();
  const [loading, setLoading] = useState(true), [error, setError] = useState(false), [fallback,setFallback]=useState(false);
  useEffect(() => {
    let disposed = false, chart, observer,intersection;
    async function render(){
    setLoading(true);
    const echarts=await import('echarts');
    let resolvedKind=kind;
    if(visualization(kind)?.fallback){
      try {
        if(preview)throw new Error('Static preview');
        const canvas=document.createElement('canvas');
        const gl=canvas.getContext('webgl2')||canvas.getContext('webgl');
        if(!gl)throw new Error('WebGL unavailable');
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        await import('echarts-gl');
      }catch{resolvedKind=staticChartKind(kind);}
    }
      if (disposed) return;
      setFallback(resolvedKind!==kind);
      chart = echarts.init(ref.current, null, { renderer: resolvedKind.endsWith('3d') ? 'canvas' : 'svg' });
      const options = chartOptions(result, resolvedKind, resolvedTheme === 'dark', tUi);
      if (preview) {
        options.legend.show = false; options.tooltip.show = false; options.textStyle.fontSize = 9;
        if (options.grid && options.xAxis && options.yAxis) {
          options.grid = { top: 16, left: 28, right: 10, bottom: 25 };
          options.yAxis.axisLabel ||= {};options.xAxis.axisLabel ||= {};
          options.yAxis.name = ''; options.yAxis.splitNumber = 2; options.yAxis.axisLabel.fontSize = 9;
          options.xAxis.axisLabel.fontSize = 9;
        }
        for(const series of options.series)series.label={...series.label,show:false};
      }
      chart.setOption(options);
      observer = new ResizeObserver(() => chart.resize()); observer.observe(ref.current);
      setError(false); setLoading(false);
    }
    const start=()=>render().catch(()=>{if(!disposed){setError(true);setLoading(false);}});
    if(preview){intersection=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)){intersection.disconnect();start();}});intersection.observe(ref.current);}
    else start();
    return () => { disposed = true; observer?.disconnect(); intersection?.disconnect(); chart?.dispose(); };
  }, [result, kind, resolvedTheme, preview, tUi]);
  return <div className="relative w-full" data-chart-kind={kind} data-chart-fallback={fallback} style={{ height: preview ? 150 : kind==='calendar'?440:370 }}>
    {loading && <Skeleton className="absolute inset-0" />}
    {error && <p role="alert">{tUi('The chart could not load. The report data is available in the table.')}</p>}
    {!preview&&fallback&&<p className="absolute right-1 top-1 z-10 rounded border bg-background p-1 text-xs">{tUi('2D projection — WebGL unavailable')}</p>}
    <div ref={ref} className="h-full w-full" role="img" aria-label={tUi(visualization(kind)?.label||'Report chart')} />
  </div>;
}
