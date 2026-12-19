-- Mag3Lab read models (applied to the project as migration "mag3lab_read_models").
-- These functions run with the caller's session (security invoker) and filter
-- by auth.uid(), so RLS-style owner isolation also applies inside the query.

create or replace function public.get_equity_curve(
  p_account_id uuid,
  p_from timestamp with time zone default null,
  p_to timestamp with time zone default null,
  p_buckets integer default 300
)
returns table(captured_at timestamp with time zone, balance numeric, equity numeric, profit numeric)
language sql
stable
as $function$
  with bounds as (
    select
      coalesce(p_from, (select min(s.captured_at) from public.account_snapshots s where s.account_id = p_account_id and s.owner_id = auth.uid())) as from_ts,
      coalesce(p_to, (select max(s.captured_at) from public.account_snapshots s where s.account_id = p_account_id and s.owner_id = auth.uid())) as to_ts
  ), params as (
    select from_ts, greatest(to_ts, from_ts + interval '1 second') as to_ts, least(greatest(coalesce(p_buckets, 300), 1), 1000) as buckets from bounds where from_ts is not null
  ), ranked as (
    select s.captured_at, s.balance, s.equity, s.profit,
      width_bucket(extract(epoch from (s.captured_at - p.from_ts)), 0, greatest(extract(epoch from (p.to_ts - p.from_ts)), 1), p.buckets) as bucket
    from public.account_snapshots s cross join params p
    where s.account_id = p_account_id and s.owner_id = auth.uid() and s.captured_at >= p.from_ts and s.captured_at <= p.to_ts
  ), picked as (
    select distinct on (bucket) bucket, captured_at, balance, equity, profit from ranked order by bucket, captured_at desc
  )
  select captured_at, balance, equity, profit from picked order by captured_at;
$function$;

create or replace function public.get_drawdown_analysis(
  p_account_id uuid,
  p_from timestamp with time zone default null,
  p_to timestamp with time zone default null
)
returns jsonb
language plpgsql
stable
as $function$
declare
  rec record;
  v_count integer := 0;
  v_first timestamptz;
  v_last timestamptz;
  v_peak numeric;
  v_peak_at timestamptz;
  v_bal_peak numeric;
  v_bal_peak_at timestamptz;
  v_current numeric;
  v_current_bal numeric;
  v_in_episode boolean := false;
  ep record;
  v_dd_abs numeric;
  v_dd_pct numeric;
  v_episodes jsonb := '[]'::jsonb;
  v_ep_count integer := 0;
  v_largest jsonb;
begin
  for rec in
    select s.captured_at, s.equity, s.balance from public.account_snapshots s
    where s.account_id = p_account_id and s.owner_id = auth.uid()
      and (p_from is null or s.captured_at >= p_from) and (p_to is null or s.captured_at <= p_to)
    order by s.captured_at asc, s.received_at asc
  loop
    v_count := v_count + 1;
    v_last := rec.captured_at;
    if v_count = 1 then
      v_first := rec.captured_at; v_peak := rec.equity; v_peak_at := rec.captured_at; v_bal_peak := rec.balance; v_bal_peak_at := rec.captured_at;
    end if;
    if rec.balance > v_bal_peak then v_bal_peak := rec.balance; v_bal_peak_at := rec.captured_at; end if;
    if v_in_episode then
      if rec.equity >= ep.peak_equity then
        v_ep_count := v_ep_count + 1;
        v_episodes := v_episodes || jsonb_build_array(jsonb_build_object(
          'id', 'dd-' || v_ep_count, 'peakAt', ep.peak_at, 'peakEquity', ep.peak_equity, 'troughAt', ep.trough_at, 'troughEquity', ep.trough_equity,
          'recoveryAt', rec.captured_at, 'recovered', true, 'drawdownAbs', ep.trough_dd_abs, 'drawdownPct', ep.trough_dd_pct,
          'durationSeconds', greatest(0, extract(epoch from (ep.trough_at - ep.peak_at))),
          'recoverySeconds', greatest(0, extract(epoch from (rec.captured_at - ep.trough_at))),
          'totalSeconds', greatest(0, extract(epoch from (rec.captured_at - ep.peak_at)))));
        v_in_episode := false;
        if rec.equity > v_peak then v_peak := rec.equity; v_peak_at := rec.captured_at; end if;
      else
        v_dd_abs := ep.peak_equity - rec.equity;
        v_dd_pct := case when ep.peak_equity > 0 then v_dd_abs / ep.peak_equity * 100 else 0 end;
        if v_dd_abs > ep.trough_dd_abs then ep.trough_at := rec.captured_at; ep.trough_equity := rec.equity; ep.trough_dd_abs := v_dd_abs; ep.trough_dd_pct := v_dd_pct; end if;
      end if;
    elsif rec.equity >= v_peak then
      if rec.equity > v_peak then v_peak := rec.equity; v_peak_at := rec.captured_at; end if;
    else
      v_in_episode := true;
      ep.peak_at := v_peak_at; ep.peak_equity := v_peak; ep.trough_at := rec.captured_at; ep.trough_equity := rec.equity;
      ep.trough_dd_abs := v_peak - rec.equity; ep.trough_dd_pct := case when v_peak > 0 then (v_peak - rec.equity) / v_peak * 100 else 0 end;
    end if;
    v_current := rec.equity; v_current_bal := rec.balance;
  end loop;
  if v_count = 0 then
    return jsonb_build_object('summary', jsonb_build_object('snapshotCount', 0, 'currentDrawdownAbs', 0, 'currentDrawdownPct', 0, 'largestDrawdownAbs', 0, 'largestDrawdownPct', 0, 'balanceDrawdownAbs', 0, 'balanceDrawdownPct', 0), 'episodes', '[]'::jsonb);
  end if;
  if v_in_episode then
    v_ep_count := v_ep_count + 1;
    v_episodes := v_episodes || jsonb_build_array(jsonb_build_object(
      'id', 'dd-' || v_ep_count, 'peakAt', ep.peak_at, 'peakEquity', ep.peak_equity, 'troughAt', ep.trough_at, 'troughEquity', ep.trough_equity,
      'recoveryAt', null, 'recovered', false, 'drawdownAbs', ep.trough_dd_abs, 'drawdownPct', ep.trough_dd_pct,
      'durationSeconds', greatest(0, extract(epoch from (ep.trough_at - ep.peak_at))),
      'recoverySeconds', null, 'totalSeconds', greatest(0, extract(epoch from (v_last - ep.peak_at)))));
  end if;
  select e into v_largest from jsonb_array_elements(v_episodes) e order by (e->>'drawdownPct')::numeric desc, (e->>'drawdownAbs')::numeric desc limit 1;
  return jsonb_build_object(
    'summary', jsonb_build_object(
      'from', v_first, 'to', v_last, 'snapshotCount', v_count, 'peakEquity', v_peak, 'peakEquityAt', v_peak_at, 'currentEquity', v_current,
      'currentDrawdownAbs', greatest(0, v_peak - v_current),
      'currentDrawdownPct', case when v_peak > 0 then greatest(0, v_peak - v_current) / v_peak * 100 else 0 end,
      'largestDrawdownAbs', coalesce((v_largest->>'drawdownAbs')::numeric, 0),
      'largestDrawdownPct', coalesce((v_largest->>'drawdownPct')::numeric, 0),
      'largestPeakAt', v_largest->>'peakAt', 'largestTroughAt', v_largest->>'troughAt', 'largestRecoveryAt', v_largest->>'recoveryAt',
      'balancePeak', v_bal_peak, 'balancePeakAt', v_bal_peak_at, 'currentBalance', v_current_bal,
      'balanceDrawdownAbs', greatest(0, v_bal_peak - v_current_bal),
      'balanceDrawdownPct', case when v_bal_peak > 0 then greatest(0, v_bal_peak - v_current_bal) / v_bal_peak * 100 else 0 end
    ),
    'episodes', v_episodes
  );
end;
$function$;

revoke all on function public.get_equity_curve(uuid, timestamptz, timestamptz, integer) from public;
revoke all on function public.get_drawdown_analysis(uuid, timestamptz, timestamptz) from public;
grant execute on function public.get_equity_curve(uuid, timestamptz, timestamptz, integer) to authenticated;
grant execute on function public.get_drawdown_analysis(uuid, timestamptz, timestamptz) to authenticated;
