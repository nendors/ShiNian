import React, { useMemo } from 'react';
import HistoryModel from '../../shared/task-history.js';

export const ActivityHeatmap = React.memo(function ActivityHeatmap({ history, today, selected, onSelect }) {
  const { cells, months, total, counts } = useMemo(() => {
    const now = new Date();
    const counts = HistoryModel.activity(history);
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - 364);
    start.setDate(start.getDate() - start.getDay());

    const nextCells = [];
    const nextMonths = [];
    let lastMonth = -1;
    let totalCount = 0;

    const date = new Date(start);
    for (let index = 0; date <= now; index++, date.setDate(date.getDate() + 1)) {
      const day = HistoryModel.dayKey(date);
      const count = counts.get(day) || 0;
      const column = Math.floor(index / 7);
      const row = index % 7;
      totalCount += count;

      if (row === 0 && date.getMonth() !== lastMonth) {
        nextMonths.push({ x: 29 + column * 13, label: `${date.getMonth() + 1}月` });
        lastMonth = date.getMonth();
      }
      const level = count === 0 ? 0 : count === 1 ? 1 : count < 4 ? 2 : count < 8 ? 3 : 4;
      nextCells.push({ day, count, column, row, level });
    }

    return {
      cells: nextCells,
      months: nextMonths,
      total: totalCount,
      counts,
    };
  }, [history,today]);
  const selectedCount=selected?(counts.get(selected)||0):0;

  const toggleDay = day => onSelect(selected === day ? '' : day);

  return (
    <article className="panel activity-heatmap">
      <div className="row">
        <h3>整理任务活跃度</h3>
        <button id="clearActivityDay" hidden={!selected} onClick={() => onSelect('')}>清除日期筛选</button>
      </div>
      <p id="activityDayStatus" role="status">
        {selected
          ? `${selected} · ${selectedCount} 个任务，正在筛选当天记录`
          : `近一年共 ${total} 个任务 · 点击日期查看当天记录`}
      </p>
      <div className="heatmap-scroll" id="activityCalendar">
        <svg viewBox="0 0 730 130" role="group" aria-label="近一年整理任务热力图，点击日期筛选活动记录">
          {[[1, '一'], [3, '三'], [5, '五']].map(([day, label]) => (
            <text key={day} x={4} y={27 + day * 13}>{label}</text>
          ))}
          {months.map((m, i) => (
            <text key={i} x={m.x} y={12}>{m.label}</text>
          ))}
          {cells.map(cell => (
            <rect
              key={cell.day}
              x={29 + cell.column * 13}
              y={19 + cell.row * 13}
              width={10}
              height={10}
              rx={2}
              className={`heat-cell heat-level-${cell.level}${cell.day === selected ? ' selected' : ''}`}
              tabIndex={0}
              role="button"
              aria-label={`${cell.day}：${cell.count} 个任务`}
              aria-pressed={String(cell.day === selected)}
              data-day={cell.day}
              onClick={() => toggleDay(cell.day)}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  toggleDay(cell.day);
                }
              }}
            >
              <title>{`${cell.day} · ${cell.count} 个任务`}</title>
            </rect>
          ))}
        </svg>
      </div>
      <div className="heatmap-legend">
        <small>近一年 · 仅统计保留的历史，旧版逐项记录单独计数</small>
        <span>
          少 <i className="heat-level-0"></i><i className="heat-level-1"></i><i className="heat-level-2"></i><i className="heat-level-3"></i><i className="heat-level-4"></i> 多
        </span>
      </div>
    </article>
  );
});
