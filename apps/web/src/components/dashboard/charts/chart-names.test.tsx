import { render } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';

import { CostTrendWidget } from './cost-trend-widget';
import { InventoryBreakdownWidget } from './inventory-breakdown-widget';
import { InventoryValueWidget } from './inventory-value-widget';
import { MovementVolumeWidget } from './movement-volume-widget';

/**
 * B8: with its accessibility layer on, a chart is a keyboard stop with
 * role="application", and it had no name: a screen reader announced an
 * unnamed application. Each chart now carries its spoken name. The charts are
 * drawn for real here (no stand-in for the chart library), so the name is
 * read off the element that has the role.
 */

beforeAll(() => {
  // jsdom lays nothing out: give the chart's container a size so it draws.
  class Observer {
    constructor(private readonly cb: ResizeObserverCallback) {}
    observe(target: Element) {
      this.cb(
        [{ target, contentRect: { width: 640, height: 304 } } as unknown as ResizeObserverEntry],
        this as unknown as ResizeObserver,
      );
    }
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = Observer as unknown as typeof ResizeObserver;
  Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      width: 640,
      height: 304,
      top: 0,
      left: 0,
      right: 640,
      bottom: 304,
      x: 0,
      y: 0,
    }),
  });
});

const application = (container: HTMLElement) => container.querySelector('[role="application"]');

describe('the dashboard charts are named for a screen reader', () => {
  it('Movement volume', () => {
    const { container } = render(
      <MovementVolumeWidget
        bars={[
          { type: 'remove', label: 'Remove', count: 12 },
          { type: 'adjust', label: 'Adjust', count: 7 },
        ]}
      />,
    );
    const chart = application(container);
    expect(chart).not.toBeNull();
    expect(chart).toHaveAttribute('aria-label', 'Movement volume chart');
    expect(chart).toHaveAttribute('tabindex', '0');
  });

  it('Cost trend', () => {
    const { container } = render(
      <CostTrendWidget
        series={[
          {
            supplierId: 's1',
            supplierName: 'Northwind Supply',
            points: [
              { date: '2026-01-05', unitCost: 4.5, source: 'purchase_order' },
              { date: '2026-02-05', unitCost: 4.75, source: 'receipt' },
            ],
          },
        ]}
      />,
    );
    const chart = application(container);
    expect(chart).not.toBeNull();
    expect(chart).toHaveAttribute('aria-label', 'Cost trend chart');
  });
});

/**
 * C6: three Tab stops on Overview had no name. The value chart answers the
 * arrow keys (it shows its tooltip), so it keeps its stop and takes the name
 * of its card ("Inventory value over time", analytics-grid.tsx). The ring
 * chart offers no keyboard interaction (its numbers are in the list under
 * it), so neither its svg nor its pie layer is a Tab stop.
 */
describe('the Overview charts have no unnamed Tab stops', () => {
  const tabStops = (c: HTMLElement) =>
    Array.from(c.querySelectorAll('[tabindex]')).filter((e) => e.getAttribute('tabindex') === '0');

  it('Inventory value keeps a stop and it is named', () => {
    const { container } = render(
      <InventoryValueWidget
        series={{
          30: [
            { day: 'D-1', value: 100 },
            { day: 'Today', value: 120 },
          ],
        }}
      />,
    );
    const chart = application(container);
    expect(chart).not.toBeNull();
    expect(chart).toHaveAttribute('aria-label', 'Inventory value over time');
  });

  it('the ring chart has no Tab stop at all', () => {
    const { container } = render(
      <InventoryBreakdownWidget
        byCategory={[
          { key: 'a', name: 'Apparel', value: 300 },
          { key: 'b', name: 'Books', value: 200 },
        ]}
        byWarehouse={[]}
      />,
    );
    expect(container.querySelector('svg.recharts-surface')).not.toBeNull();
    expect(tabStops(container)).toEqual([]);
    expect(application(container)).toBeNull();
  });
});
