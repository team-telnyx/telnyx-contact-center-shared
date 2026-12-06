'use client';

import { useUiText } from '@/components/i18n/use-ui-text';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function ConversationMeasurements({ report }) {
  const tUi = useUiText();
  const number = new Intl.NumberFormat(tUi.locale);
  const date = new Intl.DateTimeFormat(tUi.locale, { dateStyle: 'medium', timeStyle: 'medium' });
  const latency = ms => ms == null ? tUi('No measurements') : number.format(ms) + ' ms';
  return (
    <details className="max-w-full rounded-lg border px-3 py-2 text-sm">
      <summary className="cursor-pointer font-medium">{tUi('Conversation measurements')} ({number.format(report.conversations)})</summary>
      <Table className="mt-2 tabular-nums">
        <TableHeader><TableRow>
          <TableHead>{tUi('Started at')}</TableHead>
          <TableHead>{tUi('Channel')}</TableHead>
          <TableHead>{tUi('Measured turns')}</TableHead>
          <TableHead>{tUi('Mean end-user latency')}</TableHead>
          <TableHead>{tUi('P95 end-user latency')}</TableHead>
        </TableRow></TableHeader>
        <TableBody>{report.items.map(item => (
          <TableRow key={item.id}>
            <TableCell title={item.id}><time dateTime={item.createdAt}>{date.format(new Date(item.createdAt))}</time></TableCell>
            <TableCell>{item.channel || tUi('Unknown')}</TableCell>
            <TableCell>{number.format(item.latency.samples)}</TableCell>
            <TableCell>{latency(item.latency.meanMs)}</TableCell>
            <TableCell>{latency(item.latency.p95Ms)}</TableCell>
          </TableRow>
        ))}</TableBody>
        <TableFooter><TableRow>
          <TableCell colSpan={2}>{tUi('Overall')}</TableCell>
          <TableCell>{number.format(report.latency.samples)}</TableCell>
          <TableCell>{latency(report.latency.meanMs)}</TableCell>
          <TableCell>{latency(report.latency.p95Ms)}</TableCell>
        </TableRow></TableFooter>
      </Table>
    </details>
  );
}
