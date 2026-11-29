"""Runs (depot → depot) materialized as events + crew relief points."""
from base import *
from vsched import mins, km

RELIEF_INBOUND_LINES = {"308"}   # the only line whose crew may change at the start of the VOLTA


def materialize(units, run):
    """Events of a run: trips, deadruns, intervals — as the app persists them."""
    us = [units[i] for i in run["units"]]
    out, inn = run["out"], run["inn"]
    ev_trips, ev_dr, ev_iv = [], [], []
    def add_unit(u):
        ev_trips.extend(u["trips"])
        ev_dr.extend(u["rows_d"]); ev_iv.extend(u["rows_i"])
    f = us[0]
    if f["o"] != out:
        m = mins(out, f["o"])
        ev_dr.append(dict(type="ACCESS", o=out, d=f["o"], dep=f["dep"] - DEADRUN_GAP - m, arr=f["dep"] - DEADRUN_GAP, bundle=None))
    for k, u in enumerate(us):
        add_unit(u)
        if k + 1 == len(us): break
        n = us[k + 1]
        at, bt = u["last"], n["first"]
        if u["d"] == n["o"]:
            g = n["dep"] - u["arr"]
            if g >= STAND_THRESHOLD:
                ev_iv.append(dict(it=DEFAULT_IT, dep=u["arr"], arr=n["dep"], bundle=None))
        elif u["d"] == out:
            # a line closing at the garage itself: it leaves again right away (ACCESS glued to
            # the arrival — no depot stay, so the driver goes on)
            m = mins(u["d"], n["o"])
            g = n["dep"] - u["arr"] - m
            ev_dr.append(dict(type="ACCESS", o=u["d"], d=n["o"], dep=u["arr"], arr=u["arr"] + m, bundle=None))
            if g >= STAND_THRESHOLD: ev_iv.append(dict(it=DEFAULT_IT, dep=u["arr"] + m, arr=n["dep"], bundle=None))
        elif n["o"] == out:
            # the next trip leaves from the garage: RETURN glued to its departure
            m = mins(u["d"], n["o"])
            g = n["dep"] - u["arr"] - m
            ev_dr.append(dict(type="RETURN", o=u["d"], d=n["o"], dep=n["dep"] - m, arr=n["dep"], bundle=None))
            if g >= STAND_THRESHOLD: ev_iv.append(dict(it=DEFAULT_IT, dep=u["arr"], arr=n["dep"] - m, bundle=None))
        else:
            m = mins(u["d"], n["o"])
            g = n["dep"] - u["arr"] - m - DEADRUN_GAP
            if stand_ok(at, bt) and f'{at["route"]}:{at["d"]}' in STAND:
                # stand where it arrived, displacement right before the next trip
                ev_dr.append(dict(type="DISPLACEMENT", o=u["d"], d=n["o"], dep=n["dep"] - DEADRUN_GAP - m, arr=n["dep"] - DEADRUN_GAP, bundle=None))
                if g >= STAND_THRESHOLD: ev_iv.append(dict(it=DEFAULT_IT, dep=u["arr"], arr=n["dep"] - DEADRUN_GAP - m, bundle=None))
            else:
                ev_dr.append(dict(type="DISPLACEMENT", o=u["d"], d=n["o"], dep=u["arr"] + DEADRUN_GAP, arr=u["arr"] + DEADRUN_GAP + m, bundle=None))
                if g >= STAND_THRESHOLD: ev_iv.append(dict(it=DEFAULT_IT, dep=u["arr"] + DEADRUN_GAP + m, arr=n["dep"], bundle=None))
    l = us[-1]
    if l["d"] != inn:
        m = mins(l["d"], inn)
        ev_dr.append(dict(type="RETURN", o=l["d"], d=inn, dep=l["arr"] + DEADRUN_GAP, arr=l["arr"] + DEADRUN_GAP + m, bundle=None))
    return dict(trips=ev_trips, deadruns=ev_dr, intervals=ev_iv)


def relief(units, run, ev):
    """Relief points of a run, in time order: (minutes, locality, can_start, can_end, kind).
    A piece runs between two of them, never across a vehicle interval."""
    us = [units[i] for i in run["units"]]
    pts = []
    start = min([d["dep"] for d in ev["deadruns"]] + [us[0]["dep"]])
    end = max([d["arr"] for d in ev["deadruns"]] + [us[-1]["arr"]])
    pts.append([start, run["out"], True, False, "PULL_OUT", None])
    ivs = sorted(ev["intervals"], key=lambda x: x["dep"])
    for k, u in enumerate(us):
        t = u["first"]
        ok = t["dir"] == "OUTBOUND" or t["line"] in RELIEF_INBOUND_LINES or t["line"] in SPECIAL
        if k > 0 and ok:
            pts.append([u["dep"], u["o"], True, True, "TRIP_ORIGIN", k])
    for iv in ivs:
        if iv["bundle"]: continue
        # arrival before the interval (end), departure after it (start)
        prev = max([x for x in ev["trips"] + ev["deadruns"] if x["arr"] <= iv["dep"]], key=lambda x: x["arr"])
        nxt = min([x for x in ev["trips"] + ev["deadruns"] if x["dep"] >= iv["arr"]], key=lambda x: x["dep"])
        pts.append([prev["arr"], prev["d"], False, True, "IV_IN", None])
        pts.append([nxt["dep"], nxt["o"], True, False, "IV_OUT", None])
    pts.append([end, run["inn"], False, True, "PULL_IN", None])
    pts.sort(key=lambda p: (p[0], 0 if p[3] and not p[2] else 1))
    # merge duplicates at same minute+place
    merged = []
    for p in pts:
        if merged and merged[-1][0] == p[0] and merged[-1][1] == p[1]:
            q = merged[-1]; q[2] |= p[2]; q[3] |= p[3]
            if p[4] == "IV_OUT": q[4] = "IV_OUT"
            if p[5] is not None: q[5] = p[5]
        else: merged.append(p)
    # service spans: a span breaks at each interval (IV_IN … IV_OUT)
    span = 0; spans = []
    for k, p in enumerate(merged):
        if p[4] == "IV_OUT" and k > 0: span += 1
        spans.append(span)
    return merged, spans
