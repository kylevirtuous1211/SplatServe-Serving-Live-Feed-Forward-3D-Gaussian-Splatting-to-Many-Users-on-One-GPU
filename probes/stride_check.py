#!/usr/bin/env python
"""G32's bug check for --policy wfq (bench/capacity.py Stride), on the CPU.

  python probes/stride_check.py              fixed cases, then a simulated batch-1 server
  python probes/stride_check.py <run-dir>... each real run's served count per user against its weighted share

Simulated cases:
  1. 12 users always backlogged, weights 1, 2, 4 (4 each): over 2,800 services every user's count is within one
     service of its weighted share.
  2. Equal weights reduce to taking turns: with all users backlogged, no user is served twice in a row while
     another waits.
  3. A user idle for a while gets no credit: once it releases again it is served within one round, and in the
     next 100 services it gets no more than its weighted share plus one.
"""
import json, sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "bench"))
from capacity import Stride


def simulate(weights, steps, idle=None):
    """Every user always has a released update, except idle = (rank, from, to) which has none in [from, to)."""
    stride, order = Stride(weights), []
    for step in range(steps):
        released = [rank for rank in range(len(weights)) if not (idle and rank == idle[0] and idle[1] <= step < idle[2])]
        rank = stride.order(released)[0]
        stride.served(rank)
        order.append(rank)
    return order


def check_simulated():
    weights = [1.0] * 4 + [2.0] * 4 + [4.0] * 4
    order = simulate(weights, 2800)
    for rank, weight in enumerate(weights):
        share = 2800 * weight / sum(weights)
        assert abs(order.count(rank) - share) <= 1, (rank, order.count(rank), share)
    order = simulate([1.0] * 5, 500)
    assert all(a != b for a, b in zip(order, order[1:])), "equal weights served a user twice in a row"
    order = simulate(weights, 1500, idle=(11, 200, 1000))
    after = order[1000:]
    assert 11 in after[:len(weights)], "the returning user waited more than a round"
    share = 100 * weights[11] / sum(weights)
    assert after[:100].count(11) <= share + 1, ("burst after idling", after[:100].count(11), share)
    print("stride simulated cases OK")


def check_run(run):
    """Served counts against the weighted max-min fair shares of the run's own total: returns the worst ratio."""
    users = json.loads((run / "summary.json").read_text())["users"]
    weights, demand, served = {}, {}, {}
    for user in users:
        ready = json.loads(next(line for line in (run / f"user{user['rank']}.jsonl").read_text().splitlines() if '"ready"' in line))
        weights[user["rank"]], demand[user["rank"]], served[user["rank"]] = ready["weight"], user["expected"], user["updates"]
    shares, left, open_ = {}, sum(served.values()), set(served)
    while open_:  # weighted water-filling: users asking less than their weighted part get what they ask
        per_weight = left / sum(weights[rank] for rank in open_)
        capped = {rank for rank in open_ if demand[rank] <= per_weight * weights[rank]}
        if not capped:
            shares.update({rank: per_weight * weights[rank] for rank in open_})
            break
        for rank in capped:
            shares[rank] = demand[rank]
            left -= demand[rank]
        open_ -= capped
    return min(served[rank] / shares[rank] for rank in served), max(served[rank] / shares[rank] for rank in served)


if __name__ == "__main__":
    if len(sys.argv) > 1:
        for path in sys.argv[1:]:
            low, high = check_run(Path(path))
            print(f"{path} served / weighted share {low:.3f} {high:.3f}")
    else:
        check_simulated()
        print("STRIDE_OK")
