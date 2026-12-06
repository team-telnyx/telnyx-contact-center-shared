'use client';
import { useMemo, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { useUiText } from '@/components/i18n/use-ui-text';
import { periods, calendarRange } from '@/lib/admin-chat/report-templates.mjs';
import { VISUALIZATIONS, visualizationReason } from '@/lib/ai-reporting/visualizations.mjs';
import { queueReportTemplates } from "@/lib/admin-chat/report-templates.mjs";
import { VisualizationPreview, sampleReport } from '@/components/ai-reporting/VisualizationPreview';

export function DateParameter({ onChoose }) {
  const tUi = useUiText();
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  return (
    <div className="grid gap-3 p-3">
      <div className="flex flex-wrap gap-1">
        {Object.entries(periods).map(([id, label]) => (
          <Button
            key={id}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onChoose({ id, name: tUi(label) })}
          >
            {tUi(label)}
          </Button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-2">
        {[
          [tUi('Start date'), start, setStart],
          [tUi('End date'), end, setEnd],
        ].map(([label, value, set], i) => (
          <label key={label} className="text-xs">
            {label}
            <Input
              type="date"
              value={value}
              min={i ? start : undefined}
              onChange={(e) => set(e.target.value)}
            />
          </label>
        ))}
      </div>
      <Button
        type="button"
        size="sm"
        disabled={!calendarRange(start, end)}
        onClick={() => onChoose({ id: start + '/' + end, name: start + ' – ' + end })}
      >
        {tUi('Apply')}
      </Button>
    </div>
  );
}

export function ChartParameter({ template, onChoose }) {
  const tUi = useUiText();
  const [search, setSearch] = useState('');
  const preview = useMemo(() => sampleReport(template || queueReportTemplates[0]), [template]);
  const matches = VISUALIZATIONS.filter(
    (v) =>
      (!template || !visualizationReason(template, v.id)) &&
      [v.label, v.category, v.description].some((s) =>
        tUi(s).toLocaleLowerCase().includes(search.toLocaleLowerCase()),
      ),
  );
  return (
    <div className="p-2">
      <Input
        aria-label={tUi('Search visualizations…')}
        placeholder={tUi('Search visualizations…')}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <div className="mt-2 grid max-h-[43vh] grid-cols-2 gap-2 overflow-auto">
        {matches.map((v) => (
          <button
            type="button"
            key={v.id}
            data-visualization={v.id}
            className="min-w-0 rounded-lg border bg-background p-2 text-start hover:bg-accent"
            onClick={() => onChoose({ id: v.id, name: tUi(v.label) })}
          >
            <VisualizationPreview visualization={v} preview={preview} />
          </button>
        ))}
        {!matches.length && <p className="p-2 text-sm">{tUi('No results')}</p>}
      </div>
    </div>
  );
}
