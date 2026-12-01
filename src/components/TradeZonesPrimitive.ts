import type {
  ISeriesPrimitive,
  ISeriesPrimitivePaneView,
  ISeriesPrimitivePaneRenderer,
  SeriesAttachedParameter,
  Time,
  UTCTimestamp,
} from 'lightweight-charts';

export interface ActiveTradeZoneData {
  entryTime?: number;
  entrySpot: number;
  currentSpot?: number;
  tpPrice?: number;
  slPrice?: number;
  stopOutPrice?: number;
  dateExpiry?: number;
  isInProfit: boolean;
}

export interface ClosedTradeRayData {
  entryTime: number;
  entrySpot: number;
  exitTime: number;
  exitSpot: number;
  won: boolean;
}

export interface PreviewTradeZoneData {
  entrySpot: number;
  tpPrice?: number;
  slPrice?: number;
  isPending?: boolean;
}

export interface PendingOrderOverlayData {
  id: string;
  targetPrice: number;
  orderType: string;
  tpPrice?: number;
  slPrice?: number;
}

export interface TradeZonesState {
  active: ActiveTradeZoneData | null;
  closedRays: ClosedTradeRayData[];
  preview?: PreviewTradeZoneData | null;
  pendingOrders?: PendingOrderOverlayData[];
}

export class TradeZonesPrimitive implements ISeriesPrimitive<Time> {
  private _param: SeriesAttachedParameter<Time> | null = null;
  private _state: TradeZonesState = { active: null, closedRays: [], preview: null, pendingOrders: [] };
  private _paneViews: readonly ISeriesPrimitivePaneView[];

  constructor() {
    const self = this;
    const renderer: ISeriesPrimitivePaneRenderer = {
      draw(target) {
        const param = self._param;
        if (!param) return;
        const { chart, series } = param;
        const timeScale = chart.timeScale();
        const { active, closedRays, preview, pendingOrders = [] } = self._state;
        if (!active && closedRays.length === 0 && !preview && pendingOrders.length === 0) return;

        target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
          const W = mediaSize.width;
          const H = mediaSize.height;
          ctx.save();

          // 0a. Pre-trade / Pending Entry Multiplier preview TP & SL shaded bands
          if (preview && Number.isFinite(preview.entrySpot)) {
            const pEntryY = series.priceToCoordinate(preview.entrySpot);
            if (pEntryY != null) {
              if (preview.tpPrice != null) {
                const pTpY = series.priceToCoordinate(preview.tpPrice);
                if (pTpY != null) {
                  ctx.fillStyle = 'rgba(34, 197, 94, 0.06)';
                  ctx.fillRect(0, Math.min(pEntryY, pTpY), W, Math.abs(pTpY - pEntryY));
                }
              }
              if (preview.slPrice != null) {
                const pSlY = series.priceToCoordinate(preview.slPrice);
                if (pSlY != null) {
                  ctx.fillStyle = 'rgba(239, 68, 68, 0.06)';
                  ctx.fillRect(0, Math.min(pEntryY, pSlY), W, Math.abs(pSlY - pEntryY));
                }
              }
              if (preview.isPending) {
                ctx.strokeStyle = 'rgba(245, 158, 11, 0.88)';
                ctx.lineWidth = 1.6;
                ctx.setLineDash([6, 4]);
                ctx.beginPath();
                ctx.moveTo(0, pEntryY);
                ctx.lineTo(W, pEntryY);
                ctx.stroke();
                ctx.setLineDash([]);
              }
            }
          }

          // 0b. Active server-side pending entry order horizontal lines
          for (const po of pendingOrders) {
            const py = series.priceToCoordinate(po.targetPrice);
            if (py == null) continue;
            const isBuy = po.orderType.startsWith('BUY');
            ctx.strokeStyle = isBuy ? 'rgba(56, 189, 248, 0.85)' : 'rgba(245, 158, 11, 0.85)';
            ctx.lineWidth = 1.4;
            ctx.setLineDash([5, 4]);
            ctx.beginPath();
            ctx.moveTo(0, py);
            ctx.lineTo(W, py);
            ctx.stroke();
            ctx.setLineDash([]);
          }

          // 1. Closed-trade Entry -> Exit connecting rays
          for (const ray of closedRays) {
            const x1 = timeScale.timeToCoordinate(ray.entryTime as UTCTimestamp);
            const x2 = timeScale.timeToCoordinate(ray.exitTime as UTCTimestamp);
            const y1 = series.priceToCoordinate(ray.entrySpot);
            const y2 = series.priceToCoordinate(ray.exitSpot);
            if (x1 == null || x2 == null || y1 == null || y2 == null) continue;
            if ((x1 < -20 && x2 < -20) || (x1 > W + 20 && x2 > W + 20)) continue;

            const color = ray.won ? 'rgba(34, 197, 94, 0.72)' : 'rgba(239, 68, 68, 0.72)';
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.4;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();

            ctx.setLineDash([]);
            ctx.fillStyle = color;
            ctx.beginPath();
            ctx.arc(x1, y1, 2.5, 0, Math.PI * 2);
            ctx.arc(x2, y2, 3.2, 0, Math.PI * 2);
            ctx.fill();
          }

          // 2. Active trade shaded TP/SL & live P&L zones + vertical Entry/Expiry lines
          if (active) {
            const entryY = series.priceToCoordinate(active.entrySpot);
            const rawEntryX = active.entryTime ? timeScale.timeToCoordinate(active.entryTime as UTCTimestamp) : null;
            const startX = rawEntryX == null ? 0 : Math.max(0, Math.min(W, rawEntryX));

            if (entryY != null) {
              // TP shaded zone (translucent green)
              if (active.tpPrice != null) {
                const tpY = series.priceToCoordinate(active.tpPrice);
                if (tpY != null) {
                  const top = Math.min(entryY, tpY);
                  const height = Math.abs(tpY - entryY);
                  ctx.fillStyle = 'rgba(34, 197, 94, 0.08)';
                  ctx.fillRect(startX, top, W - startX, height);
                }
              }

              // SL (or Stop-out) shaded zone (translucent red)
              const riskPrice = active.slPrice ?? active.stopOutPrice;
              if (riskPrice != null) {
                const slY = series.priceToCoordinate(riskPrice);
                if (slY != null) {
                  const top = Math.min(entryY, slY);
                  const height = Math.abs(slY - entryY);
                  ctx.fillStyle = 'rgba(239, 68, 68, 0.08)';
                  ctx.fillRect(startX, top, W - startX, height);
                }
              }

              // Live P&L band between Entry and Current Spot
              if (active.currentSpot != null) {
                const curY = series.priceToCoordinate(active.currentSpot);
                if (curY != null) {
                  const top = Math.min(entryY, curY);
                  const height = Math.abs(curY - entryY);
                  ctx.fillStyle = active.isInProfit
                    ? 'rgba(34, 197, 94, 0.14)'
                    : 'rgba(239, 68, 68, 0.14)';
                  ctx.fillRect(startX, top, W - startX, height);
                }
              }
            }

            // Vertical dotted Entry line
            if (rawEntryX != null && rawEntryX >= 0 && rawEntryX <= W) {
              ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
              ctx.lineWidth = 1;
              ctx.setLineDash([2, 3]);
              ctx.beginPath();
              ctx.moveTo(rawEntryX, 0);
              ctx.lineTo(rawEntryX, H);
              ctx.stroke();
            }

            // Vertical dashed Expiry line
            if (active.dateExpiry) {
              const expX = timeScale.timeToCoordinate(active.dateExpiry as UTCTimestamp);
              if (expX != null && expX >= 0 && expX <= W) {
                ctx.strokeStyle = 'rgba(245, 158, 11, 0.72)';
                ctx.lineWidth = 1.2;
                ctx.setLineDash([5, 4]);
                ctx.beginPath();
                ctx.moveTo(expX, 0);
                ctx.lineTo(expX, H);
                ctx.stroke();

                ctx.setLineDash([]);
                ctx.fillStyle = 'rgba(245, 158, 11, 0.9)';
                ctx.font = '600 10px monospace';
                ctx.fillText('EXPIRY', Math.min(W - 48, expX + 4), 46);
              }
            }
          }

          ctx.restore();
        });
      },
    };

    this._paneViews = [
      {
        zOrder: () => 'bottom',
        renderer: () => renderer,
      },
    ];
  }

  attached(param: SeriesAttachedParameter<Time>): void {
    this._param = param;
  }

  detached(): void {
    this._param = null;
  }

  setData(state: TradeZonesState): void {
    this._state = state;
    this._param?.requestUpdate();
  }

  paneViews(): readonly ISeriesPrimitivePaneView[] {
    return this._paneViews;
  }
}
