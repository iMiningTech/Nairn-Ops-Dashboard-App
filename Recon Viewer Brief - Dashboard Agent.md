# Brief: Weekly and Monthly Reconciliation Viewer (Reconciliation tab)

## Purpose
Add a weekly and monthly explosive component reconciliation view to the top of the existing Reconciliation tab, above the current explosive pools table. The goal is to catch variances within the week they happen, not at month end, so the plant can check every week that every blasting cap and AXXIS shell is accounted for.

Blasting caps must balance to zero. There is no acceptable tolerance.

## Why we need it (what happened in November 2026)
At month end the 25ms and 500ms caps were each 19 short and the Riotronic X shells were 133 short. It took a full day of manual work with three item history exports to find the cause. What we learned:

1. **Holding bay contents are invisible to the recon.** 19 x MS Dual 18m assemblies were parked in the ViperDet holding bay on 10 Nov at 15:32 and never signed out. Their caps had left the Component Room but were not production, destruction or on-hand, so they showed as missing. The AXXIS holding bay held 200 assemblies parked during November (320 in total, some dating back to August).
2. **Holding bay items are not signed out when they leave.** Assemblies held over a shift are meant to go into a case the next day, but nothing forces a sign-out, so the bay list is not trustworthy.
3. **The variance only shows up at month end.** Tracing it back required working day by day through Component Room issues, floor returns, backflush, NDT entries and manual corrections.
4. **Floor leftovers are booked back as manual corrections instead of returns.** For example, on 5 Nov roughly 210 of each cap were not returned at end of shift and were booked back on 9 Nov as "Correction: Missed entry" on the Component Room pool. The floor pool was never reduced, so it built up phantom balances (443 for 25ms and 221 for 500ms by 30 Nov, which were then zeroed).
5. **Edits hide what really happened.** NDT entries were added, removed and re-entered on 9 Nov. Pool transfers were double booked (2 Nov, 217 x 25ms). Boxes were moved between M1 and the Component Room without the pool changing (19 to 24 Nov copper shells).
6. **Finished goods got mixed into component destruction.** 5 finished MS Dual 25m units used for QC were added to an NDT batch as 25ms and 500ms caps, which double counted them.
7. **Historical stock destructions distort the recon.** 281 x 200ms and 281 x 5000ms destroyed in November were old stock, not plant inventory, and must be excluded.

## The reconciliation equation (per item, per period)
```
Opening balance
+ Received (raw material deliveries)
- Production use (components consumed by stickered production, via BOM)
- Destruction (NDT batches, waste, QC samples)
- Net added to holding bay (assemblies parked minus assemblies released, converted to components)
= Expected closing
Variance = Actual on-hand (all rooms incl. Production Floor) - Expected closing
```
Variance must be 0 for every blasting cap. Show any non-zero value in orange or red.

## Items in scope
- All blasting caps (Detonator - 17ms, 25ms, 33ms, 42ms, 67ms, 100ms, 200ms, 500ms, 4000ms, 5000ms, 5500ms, 8000ms, plus the MS and LP series)
- Detonator - Electronic - Copper Shell: Riotronic X Inst. and Copper Shell 1.4S (as separate rows)
- Optional later: shock tube (metres), e-boards, connectors, coils

## Component mapping for production and holding bay
- MS Dual: 1 x 25ms + 1 x 500ms per unit (shock tube by length)
- QS: 1 cap of its delay per unit
- AXXIS Titanium and Silver: 1 Riotronic X shell per unit (plus e-board, connector and coil)

Use the same BOM the backflush already uses, so the holding bay converts to components exactly like production does.

## Layout (top of the Reconciliation tab)
1. **Period selector:** This week / Last week / This month / Last month / Custom range. Weeks run Monday to Sunday.
2. **Summary strip:** items in scope, items balanced, items with a variance, and net variance. The strip goes green when everything balances.
3. **Recon table**, one row per item, with columns:
   Item | Financial no. | Opening | Received | Production use | Destruction | Holding bay (net) | Expected | On-hand | Variance | Status
4. **Drill-down:** clicking a row opens a day-by-day trace for that item:
   Day | Issued to floor | Returned from floor | Production use | NDT / waste | Holding bay in / out | Manual corrections | Day variance | Running variance
   This is the view that would have found November's problem in minutes. The day the running variance changes is the day to investigate.
5. **Holding bay panel:** both bays (ViperDet and AXXIS) with each item's age in days, who logged it and notes, plus a converted component total per bay. Anything older than 1 production day is flagged as not signed out.
6. **Flags list** for the selected period (see below).
7. **Sign-off:** reviewer, date and comment for each week, plus an export of the table and trace to Excel.

The existing pools table stays below, unchanged.

## Opening balances
- **Monthly:** the opening is the previous month's submitted count, entered and locked as an anchor. Do not use a live system snapshot.
- **Weekly:** the opening is the previous week's expected closing, rolled forward from the last locked anchor.
- Allow an admin to lock a count as a new anchor (month end or a mid-month physical count).

## Automatic flags to raise
- Caps issued to the floor and not returned or consumed by end of shift (the floor pool is not net zero at day end)
- Manual changes on component pools with the reasons Correction, Missed entry or Reconcile (show who made them, when and how much)
- NDT entries removed or credited ("NDT batch entry removed")
- Finished goods units added to an NDT batch as components
- Box moved between rooms with no matching pool change (pool before = pool after)
- Duplicate transfers of the same quantity within a minute
- Negative pool balances
- Holding bay items not signed out after 1 production day
- Destructions flagged as historical stock (excluded from the recon but listed)

## Process changes the app should enforce
- Holding bay sign-out when assemblies leave the bay (into a case, to destruction or to rework), with quantity and destination.
- End-of-shift floor return must be a return transfer, not a manual correction on the Component Room pool.
- A "historical stock" tick box on NDT destruction entries so they are excluded from the plant recon.
- Finished goods used for QC must be destroyed as finished goods, not as components.

## Acceptance test (November 2026 must reproduce)
Using October's submitted count as the anchor:
- 25ms: 126,098 opening, 0 received, 4,240 production, 58 destruction, 19 holding bay, 121,781 on hand: variance 0
- 500ms: 125,808 opening, 1,800 received, 4,240 production, 64 destruction, 19 holding bay, 123,285 on hand: variance 0
- Riotronic X: 76,169 opening, 0 received, 1,696 production, 473 destruction, 200 holding bay (parked in November), 73,867 on hand: variance +67 (still under investigation; the tool should show it and its daily trace)
- The drill-down for 25ms and 500ms should show the running variance appearing on 9 Nov (30) and settling at 19 on 10 Nov.
