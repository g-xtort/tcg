// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 同率順位には同じ順位ポイント。総合も同点なら同率とし、氏名は表示順にのみ使用。
export function aggregateSeries(rows, points) {
  const totals = new Map();
  for (const row of rows) {
    let entry = totals.get(row.competitorId);
    if (!entry) { entry = { competitorId: row.competitorId, name: row.name, points: 0, events: [] }; totals.set(row.competitorId, entry); }
    const award = points[row.rank - 1] ?? 0;
    entry.points += award;
    entry.events.push({ eventId: row.eventId, eventName: row.eventName, rank: row.rank, points: award });
  }
  const result = [...totals.values()].sort((a, b) => b.points - a.points || a.name.localeCompare(b.name) || a.competitorId.localeCompare(b.competitorId));
  result.forEach((e, i) => { e.rank = i && result[i - 1].points === e.points ? result[i - 1].rank : i + 1; });
  return result;
}
