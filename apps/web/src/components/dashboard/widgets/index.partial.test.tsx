import { render, screen, within } from '@testing-library/react';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

// Each widget is a stub that says its own id: this file is about which ones
// are drawn, and what stands in for one whose data did not load.
for (const [file, id] of [
  ['analytics', 'analytics'],
  ['get-started', 'get-started'],
  ['movements-breakdown', 'movements-breakdown'],
  ['needs-attention', 'needs-attention'],
  ['recent-activity', 'recent-activity'],
  ['shift-command', 'shift-command'],
  ['stat-row', 'stat-row'],
  ['trends-header', 'trends-header'],
  ['value-chart', 'value-chart'],
] as const) {
  vi.doMock(`./${file}`, () => {
    const Stub = () => <p data-testid={`widget-${id}`}>{id} loaded</p>;
    const names: Record<string, string> = {
      analytics: 'AnalyticsWidget',
      'get-started': 'GetStartedWidget',
      'movements-breakdown': 'MovementsBreakdownWidget',
      'needs-attention': 'NeedsAttentionWidget',
      'recent-activity': 'RecentActivityWidget',
      'shift-command': 'ShiftCommandWidget',
      'stat-row': 'StatRowWidget',
      'trends-header': 'TrendsHeaderWidget',
      'value-chart': 'ValueChartWidget',
    };
    return { [names[id]!]: Stub };
  });
}

const SENTENCE = 'This part of the overview could not be loaded. Reload the page to try again.';
const props = {} as never;

async function draw(ids: string[], failed?: ReadonlySet<never>) {
  vi.resetModules();
  const { renderDashboardWidgets } = await import('./index');
  return render(<>{renderDashboardWidgets(ids, props, failed as never)}</>);
}

describe('renderDashboardWidgets when a part did not load', () => {
  it('draws every widget as before when nothing failed', async () => {
    await draw(['needs-attention', 'analytics']);
    expect(screen.getByTestId('widget-needs-attention')).toBeInTheDocument();
    expect(screen.getByTestId('widget-analytics')).toBeInTheDocument();
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it('shows what loaded, and the sentence in place of the widget that needed the missing part', async () => {
    await draw(['needs-attention', 'analytics', 'recent-activity'], new Set(['valuation']) as never);
    expect(screen.getByTestId('widget-needs-attention')).toBeInTheDocument();
    expect(screen.getByTestId('widget-recent-activity')).toBeInTheDocument();
    expect(screen.queryByTestId('widget-analytics')).toBeNull();
    expect(screen.getByText(SENTENCE)).toBeInTheDocument();
    expect(screen.getAllByText(SENTENCE)).toHaveLength(1);
  });

  it('keeps the chart row together when one of its two cards failed', async () => {
    await draw(['value-chart', 'movements-breakdown'], new Set(['metrics']) as never);
    const row = document.querySelector('[data-slot="chart-row"]') as HTMLElement;
    expect(row).not.toBeNull();
    expect(row).toHaveAttribute('data-paired', 'true');
    expect(within(row).getByTestId('widget-value-chart')).toBeInTheDocument();
    expect(within(row).getByText(SENTENCE)).toBeInTheDocument();
    expect(within(row).queryByTestId('widget-movements-breakdown')).toBeNull();
  });
});
